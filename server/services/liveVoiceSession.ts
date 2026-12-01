import WebSocket from 'ws';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, Modality } from '@google/genai';
import { clinicalStore } from '../db/store';
import { adaptiveInterviewService } from './adaptiveInterviewService';
import { detectInterviewCompletion } from './interviewCompletionService';
import { transcribeAudio, synthesizeSpeech } from './speechService';
import { interviewSafetyService } from './interviewSafetyService';

interface LiveVoiceClientMessage {
  type: 'AUDIO_CHUNK' | 'TEXT_INPUT' | 'INTERRUPT' | 'COMPLETE_INTERVIEW' | 'PING' | 'UPDATE_SETTINGS';
  data?: string; // base64 PCM
  text?: string;
  source?: 'text' | 'voice';
  sampleRate?: number;
  voiceName?: string;
  speechRate?: number;
  language?: string;
}

interface SessionConfig {
  encounterId: string;
  language?: string;
  patientName?: string;
  chiefComplaint?: string;
  voiceName?: string;
  speechRate?: number;
}

/**
 * Creates a valid 44-byte RIFF WAV header for 16-bit 16000Hz mono linear PCM
 */
function createWavHeader(dataByteLength: number, sampleRate = 16000, numChannels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // Subchunk1Size for PCM
  header.writeUInt16LE(1, 20);  // AudioFormat 1 = PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataByteLength, 40);

  return header;
}

export class LiveVoiceSession {
  private ws: WebSocket;
  private encounterId: string;
  private language: string;
  private voiceName: string;
  private speechRate: number;
  private ai: GoogleGenAI;
  private session: any = null;
  private isConnected: boolean = false;
  private isGeminiLiveActive: boolean = false;
  private currentAiTurnText: string = '';
  private currentUserTurnText: string = '';
  private incomingChunkCount: number = 0;

  // Turn deduplication tracking
  private lastProcessedTurnText: string = '';
  private lastProcessedTurnTime: number = 0;

  // Diagnostic WAV recording
  private diagnosticPcmChunks: Buffer[] = [];
  private diagnosticPcmBytes: number = 0;
  private diagnosticWavSaved: boolean = false;

  // Turn-based speech buffering for optional local Whisper transcription
  private turnPcmChunks: Buffer[] = [];
  private turnPcmBytes: number = 0;
  private turnSilenceCount: number = 0;
  private hasDetectedSpeechInTurn: boolean = false;
  private isTranscribingTurn: boolean = false;

  constructor(ws: WebSocket, config: SessionConfig) {
    this.ws = ws;
    this.encounterId = config.encounterId;
    this.language = config.language || 'en';
    this.voiceName = config.voiceName || process.env.VOICE_NAME || 'en-IN-NeerjaNeural';
    this.speechRate = config.speechRate || 1.0;

    const apiKey = process.env.GEMINI_API_KEY || '';
    if (!apiKey) {
      console.warn('[LiveVoiceSession] No GEMINI_API_KEY found. Operating in local/hybrid fallback mode.');
    }
    this.ai = new GoogleGenAI({ apiKey });
  }

  public async start(): Promise<void> {
    const encounter = clinicalStore.getEncounter(this.encounterId);
    const patient = encounter ? clinicalStore.getPatient(encounter.patientId) : null;
    const patientName = patient?.name || 'Patient';
    const knownComplaint = encounter?.history?.chiefComplaint?.value || '';

    const systemInstructionText = `You are MediKiosk AI, an outpatient clinical history-taking assistant in an Indian hospital.
You are conversing in real-time with ${patientName}.${knownComplaint ? ` Primary reported reason for visit: ${knownComplaint}.` : ''}

VOICE & CLINICAL PERSONA:
1. Warm, Reassuring & Polite: Speak like a caring, attentive Indian hospital intake nurse. Ensure the patient feels respected, reassured, and safe.
2. Natural Indian English / Hinglish: Speak clear, gentle Indian English (or Hindi if the patient speaks in Hindi). Use natural conversational transitions ("I understand.", "Thank you for explaining that.", "Let me note that down for your doctor.").
3. Concise & Focused (ONE QUESTION AT A TIME): Speak strictly 1 to 2 short sentences per turn. Ask only ONE clear question at a time so the patient can speak naturally without feeling overwhelmed. Never ask multi-part or compound questions.
4. Patient & Unrushed: Maintain a relaxed, deliberate speaking pace. Never rush the patient or interrupt when they pause to think.
5. Simple Everyday Phrasing: Strictly avoid intimidating clinical jargon. For example:
   - Say "shortness of breath" instead of "dyspnea".
   - Say "does the pain spread to your left arm or neck" instead of "radiation".
   - Say "nausea or throwing up" instead of "emesis".
6. Medical & Indian Phonetic Recognition: Accurately understand Indian accents, Indian names (e.g. Ramesh, Priya, Sunita, Verma, Patel), and common Indian outpatient terms:
   - Medications: Paracetamol, Dolo 650, Crocin, Calpol, Pantocid, Pan-D, Omez, Metrogyl, Augmentin, Azithral, Telma, Amlodipine, Glycomet, Shelcal, Cetirizine.
   - Symptoms: loose motions, gas, acidity, chest heaviness, ghabrahat, chakkar, jalan, weakness, body pain, fever, cough.
7. Unclear Speech Clarification: If the patient's words are faint, muffled, or unclear, do NOT guess or invent symptoms. Politely ask: "I'm sorry, I could not hear that clearly. Could you please repeat that for me?"
8. STRICT SAFETY & NON-DIAGNOSIS:
   - NEVER diagnose a disease (do NOT say "You are having an angina attack" or "You have typhoid").
   - NEVER advise changing, stopping, or starting medications.
   - RED FLAG EMERGENCY: If the patient reports acute red-flag symptoms (severe crushing chest pain or tightness, pain radiating to left arm or jaw, sudden numbness or weakness on one side, difficulty speaking, severe breathing distress, uncontrolled bleeding, severe head trauma with vomiting), calmly and urgently state:
     "Based on what you've described, prompt emergency medical evaluation is advised. Please remain calm, and proceed directly to the Emergency / Casualty desk on the ground floor."
9. Completion: When the patient indicates they are done sharing information (e.g., "that is all", "nothing else", "bas itna hi"), warmly acknowledge and let them know their chart has been prepared for the doctor.`;

    const modelName = (process.env.GEMINI_LIVE_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash').replace(/^models\//, '');
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const hasValidApiKey = apiKey.length > 10 && !apiKey.includes('placeholder') && !apiKey.includes('your_gemini_api_key');

    if (!hasValidApiKey) {
      console.log(`[LiveVoiceSession] No valid GEMINI_API_KEY configured for ${this.encounterId}. Operating instantly in local/hybrid voice engine.`);
      this.isConnected = true;
      this.isGeminiLiveActive = false;

      this.sendToClient({
        type: 'SESSION_READY',
        encounterId: this.encounterId,
        language: this.language,
        voiceName: this.voiceName,
        provider: 'fallback',
      });

      await this.sendFallbackGreeting();
      return;
    }

    try {
      console.log(`[LiveVoiceSession] Initializing Gemini Live (${modelName}, voice: ${this.voiceName}) for encounter ${this.encounterId}...`);

      let initialReject: ((err: any) => void) | null = null;
      const initialErrorPromise = new Promise((_, reject) => {
        initialReject = reject;
      });

      const connectPromise = this.ai.live.connect({
        model: modelName,
        callbacks: {
          onmessage: (msg: any) => this.handleGeminiMessage(msg),
          onerror: (err: any) => {
            console.error(`[LiveVoiceSession] Gemini Live Error [${this.encounterId}]:`, err);
            this.isGeminiLiveActive = false;
            if (initialReject) initialReject(err);
          },
          onclose: (e: any) => {
            console.log(`[LiveVoiceSession] Gemini Live Closed [${this.encounterId}]:`, e?.code, e?.reason);
            this.isGeminiLiveActive = false;
            this.session = null;
            if (initialReject) initialReject(new Error(`Gemini Live closed: code ${e?.code} ${e?.reason || ''}`));
          },
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: { parts: [{ text: systemInstructionText }] },
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: ['Aoede', 'Charon', 'Fenrir', 'Kore', 'Puck', 'Sulafat'].includes(this.voiceName)
                  ? this.voiceName
                  : (this.voiceName.toLowerCase().includes('prabhat') ? 'Charon' : 'Sulafat')
              },
            },
          },
        },
      });

      // Allow up to 8s timeout for WebSocket handshake
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Gemini Live connect timeout (8000ms)')), 8000)
      );

      this.session = (await Promise.race([connectPromise, initialErrorPromise, timeoutPromise])) as any;
      initialReject = null; // Successfully connected

      this.isConnected = true;
      this.isGeminiLiveActive = true;
      console.log(`[LiveVoiceSession] Gemini Live connected successfully for encounter ${this.encounterId} with voice: ${this.voiceName}`);

      // Notify client that connection is live and ready
      this.sendToClient({
        type: 'SESSION_READY',
        encounterId: this.encounterId,
        language: this.language,
        voiceName: this.voiceName,
        provider: 'gemini-live',
      });

      // Send initial opening prompt to prompt Gemini to greet the patient
      const greetingPrompt = this.language === 'hi'
        ? 'Namaste! Patient has entered the kiosk. Give this exact warm, reassuring Hindi greeting: "नमस्ते! आपका स्वागत है। मैं आपकी परेशानी को समझने के लिए आपसे कुछ सवाल पूछूँगा। आप आराम से अपनी भाषा में बताइए। सबसे पहले बताइए, आज आपको क्या परेशानी हो रही है?"'
        : 'Hello! Patient has entered the kiosk. Give this exact warm, reassuring greeting: "Hello! Welcome to MediKiosk. I will ask you a few questions to understand your health concern. Please answer comfortably in your own language. First, tell me what is troubling you today?"';

      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: greetingPrompt }] }],
        turnComplete: true,
      });

    } catch (err: any) {
      console.warn(`[LiveVoiceSession] Gemini Live initial connection warning for ${this.encounterId}: ${err.message}. Activating local/neural fallback engine.`);
      this.isConnected = true;
      this.isGeminiLiveActive = false;

      this.sendToClient({
        type: 'SESSION_READY',
        encounterId: this.encounterId,
        language: this.language,
        voiceName: this.voiceName,
        provider: 'fallback',
      });

      await this.sendFallbackGreeting();
    }
  }

  private async sendFallbackGreeting(): Promise<void> {
    try {
      const greetingText = this.language === 'hi'
        ? 'नमस्ते! आपका स्वागत है। मैं आपकी परेशानी को समझने के लिए आपसे कुछ सवाल पूछूँगा। आप आराम से अपनी भाषा में बताइए। सबसे पहले बताइए, आज आपको क्या परेशानी हो रही है?'
        : "Hello! Welcome to MediKiosk. I will ask you a few questions to understand your health concern. Please answer comfortably in your own language. First, tell me what is troubling you today?";

      console.log(`[LiveVoiceSession] Sending initial fallback greeting: "${greetingText}"`);
      await this.recordTurn('ASSISTANT', greetingText);

      this.sendToClient({ type: 'TEXT_CHUNK', text: greetingText });
      this.sendToClient({ type: 'TURN_COMPLETE', fullText: greetingText });

      // Synthesize audio greeting via TTS
      const synthRes = await synthesizeSpeech(
        greetingText,
        this.language,
        this.voiceName.toLowerCase().includes('prabhat') || this.voiceName.toLowerCase().includes('madhur') ? 'male' : 'female',
        this.voiceName
      );
      if (synthRes.success && synthRes.audioBase64) {
        this.sendToClient({
          type: 'AUDIO_CHUNK',
          data: synthRes.audioBase64,
          mimeType: synthRes.mimeType || 'audio/mp3',
        });
      }
    } catch (err) {
      console.error('[LiveVoiceSession] Error sending fallback greeting:', err);
    }
  }

  public async handleClientMessage(raw: WebSocket.RawData, isBinary: boolean): Promise<void> {
    if (!this.isConnected) return;

    try {
      // 1. Binary PCM audio stream (High Performance)
      if (isBinary) {
        const buffer = Buffer.isBuffer(raw)
          ? raw
          : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw as ArrayBuffer);

        this.processIncomingPcmAudio(buffer);
        return;
      }

      // 2. Text / JSON message
      const text = raw.toString('utf8');
      if (text.startsWith('{')) {
        const msg: LiveVoiceClientMessage = JSON.parse(text);

        if (msg.type === 'AUDIO_CHUNK' && msg.data) {
          const buf = Buffer.from(msg.data, 'base64');
          this.processIncomingPcmAudio(buf);
        } else if (msg.type === 'UPDATE_SETTINGS') {
          if (msg.voiceName && msg.voiceName !== this.voiceName) {
            this.voiceName = msg.voiceName;
            console.log(`[LiveVoiceSession] Voice updated to: ${this.voiceName}`);
          }
          if (msg.speechRate) {
            this.speechRate = msg.speechRate;
          }
          if (msg.language) {
            this.language = msg.language;
          }
        } else if (msg.type === 'TEXT_INPUT' && msg.text) {
          const patientText = msg.text.trim();
          console.log(`[CLINICAL ENGINE] Patient text input received for encounter ${this.encounterId} (chars: ${patientText.length})`);

          // Turn deduplication: avoid processing the exact same turn twice within 3.0s
          const now = Date.now();
          if (this.lastProcessedTurnText === patientText && (now - this.lastProcessedTurnTime < 3000)) {
            console.log(`[CLINICAL ENGINE] Duplicate turn ignored for encounter ${this.encounterId}`);
            return;
          }

          this.currentUserTurnText = patientText;
          await this.recordTurn('PATIENT', patientText);

          if (this.isGeminiLiveActive && this.session) {
            try {
              console.log(`[GEMINI LIVE] Forwarding patient turn to Gemini Live for encounter ${this.encounterId}`);
              this.session.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: patientText }] }],
                turnComplete: true,
              });
            } catch (geminiErr) {
              console.warn('[LiveVoiceSession] Gemini Live text send failed, using fallback engine:', geminiErr);
              await this.handleFallbackTurn(patientText);
            }
          } else {
            await this.handleFallbackTurn(patientText);
          }
        } else if (msg.type === 'INTERRUPT') {
          console.log(`[LiveVoiceSession] Client triggered instant barge-in for ${this.encounterId}`);
          this.currentAiTurnText = '';
        } else if (msg.type === 'COMPLETE_INTERVIEW') {
          this.finishInterview();
        } else if (msg.type === 'PING') {
          this.sendToClient({ type: 'PONG' });
        }
      } else {
        // Fallback for non-flagged binary data
        const buf = Buffer.from(raw as any);
        this.processIncomingPcmAudio(buf);
      }
    } catch (err) {
      console.error(`[LiveVoiceSession] Error handling client message:`, err);
    }
  }

  private processIncomingPcmAudio(pcmBuffer: Buffer): void {
    if (pcmBuffer.length === 0) return;

    this.incomingChunkCount++;

    // Forward to Gemini Live via Base64 16kHz linear PCM using official SDK object syntax
    if (this.isGeminiLiveActive && this.session) {
      const base64 = pcmBuffer.toString('base64');
      try {
        this.session.sendRealtimeInput({
          audio: {
            data: base64,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch (sendErr) {
        console.error('[GEMINI INPUT ERROR] Failed to send realtime input:', sendErr);
      }
    }

    // Optional: Turn buffering & VAD endpointing for local Whisper fallback transcription (if Gemini Live is not handling audio)
    if (!this.isGeminiLiveActive) {
      // Ensure 2-byte alignment for Int16Array conversion across pooled Node buffers
      const usableBytes = pcmBuffer.byteLength - (pcmBuffer.byteLength % 2);
      const alignedBuffer = pcmBuffer.buffer.slice(pcmBuffer.byteOffset, pcmBuffer.byteOffset + usableBytes);
      const int16 = new Int16Array(alignedBuffer);
      let sum = 0;
      for (let i = 0; i < int16.length; i++) {
        const norm = int16[i] / 32768.0;
        sum += norm * norm;
      }
      const rms = Math.sqrt(sum / int16.length);

      if (rms > 0.018) {
        // Patient is speaking
        this.hasDetectedSpeechInTurn = true;
        this.turnSilenceCount = 0;
        this.turnPcmChunks.push(pcmBuffer);
        this.turnPcmBytes += pcmBuffer.length;
      } else {
        // Silence / ambient
        if (this.hasDetectedSpeechInTurn) {
          this.turnSilenceCount++;
          this.turnPcmChunks.push(pcmBuffer);
          this.turnPcmBytes += pcmBuffer.length;

          // After ~1.2s of silence following speech and at least 24000 bytes (0.75s) of speech:
          if (this.turnSilenceCount >= 9 && this.turnPcmBytes >= 24000 && !this.isTranscribingTurn) {
            this.triggerTurnTranscription();
          }
        }
      }
    }
  }

  /**
   * Triggers transcription on the completed patient speech turn (Used in local/hybrid fallback mode)
   */
  private async triggerTurnTranscription(): Promise<void> {
    if (this.isTranscribingTurn || this.turnPcmChunks.length === 0) return;
    this.isTranscribingTurn = true;

    try {
      const combinedPcm = Buffer.concat(this.turnPcmChunks);
      this.turnPcmChunks = [];
      this.turnPcmBytes = 0;
      this.turnSilenceCount = 0;
      this.hasDetectedSpeechInTurn = false;

      const wavHeader = createWavHeader(combinedPcm.length, 16000, 1, 16);
      const fullWav = Buffer.concat([wavHeader, combinedPcm]);

      const whisperResult = await transcribeAudio(fullWav, 'patient_turn.wav', 'audio/wav', this.language);
      const transcript = (whisperResult.text || whisperResult.transcript || '').trim();

      if (transcript) {
        console.log(`[FALLBACK STT] Final transcript ready for encounter ${this.encounterId} (chars: ${transcript.length})`);
        this.currentUserTurnText = transcript;

        // Send to client
        this.sendToClient({
          type: 'FINAL_TRANSCRIPT',
          text: transcript,
          isFinal: true,
        });

        this.sendToClient({
          type: 'USER_TRANSCRIPT',
          text: transcript,
          isFinal: true,
        });

        // Record turn
        await this.recordTurn('PATIENT', transcript);

        // Process turn via AI engine
        await this.handleFallbackTurn(transcript);
      }
    } catch (err) {
      console.error('[FALLBACK STT] Turn transcription error:', err);
    } finally {
      this.isTranscribingTurn = false;
    }
  }

  private async handleFallbackTurn(patientText: string): Promise<void> {
    try {
      this.lastProcessedTurnText = patientText;
      this.lastProcessedTurnTime = Date.now();

      console.log(`[AI] Processing patient turn for encounter ${this.encounterId} (chars: ${patientText.length})`);
      const turnRes = await adaptiveInterviewService.processResponse(this.encounterId, patientText, this.language);

      const nextQuestion = turnRes.aiResponse?.message || turnRes.nextQuestion || (
        this.language === 'hi' ? 'कृपया इसके बारे में थोड़ा और बताएं।' : 'Could you tell me more about that?'
      );
      console.log(`[AI] Next question generated for encounter ${this.encounterId} (chars: ${nextQuestion.length})`);

      await this.recordTurn('ASSISTANT', nextQuestion);

      this.sendToClient({ type: 'TEXT_CHUNK', text: nextQuestion });
      this.sendToClient({ type: 'TURN_COMPLETE', fullText: nextQuestion });

      // Synthesize audio
      const synthRes = await synthesizeSpeech(
        nextQuestion,
        this.language,
        this.voiceName.toLowerCase().includes('prabhat') || this.voiceName.toLowerCase().includes('madhur') ? 'male' : 'female',
        this.voiceName
      );
      if (synthRes.success && synthRes.audioBase64) {
        this.sendToClient({
          type: 'AUDIO_CHUNK',
          data: synthRes.audioBase64,
          mimeType: synthRes.mimeType || 'audio/mp3',
        });
      }

      // Check for emergency
      if (turnRes.interviewStatus === 'EMERGENCY' || turnRes.isEmergency) {
        console.warn(`[LiveVoiceSession] Emergency detected for encounter ${this.encounterId}! Emitting EMERGENCY_DETECTED`);
        this.sendToClient({
          type: 'EMERGENCY_DETECTED',
          emergencyAlert: turnRes.emergencyAlert,
          alert: turnRes.emergencyAlert,
          message: nextQuestion,
        });
        return;
      }

      // Check for completion
      if (turnRes.completionDetected || turnRes.interviewStatus === 'COMPLETED') {
        await this.finishInterview();
      }
    } catch (err) {
      console.error('[LiveVoiceSession] Error in fallback turn processing:', err);
    }
  }

  private async handleGeminiMessage(msg: any): Promise<void> {
    try {
      // 1. Barge-in / Interruption detected natively by Gemini Live server VAD
      if (msg.serverContent?.interrupted) {
        console.log(`[LiveVoiceSession] Gemini Live emitted serverContent.interrupted for ${this.encounterId}`);
        this.currentAiTurnText = '';
        this.sendToClient({ type: 'INTERRUPTED' });
        return;
      }

      // 2. Model Turn content (Audio & Text)
      if (msg.serverContent?.modelTurn?.parts) {
        for (const part of msg.serverContent.modelTurn.parts) {
          if (part.thought) continue;

          // Text transcript parts
          if (part.text) {
            this.currentAiTurnText += part.text;
            this.sendToClient({
              type: 'TEXT_CHUNK',
              text: part.text,
            });
          }

          // Audio PCM 24kHz chunks
          if (part.inlineData?.data) {
            this.sendToClient({
              type: 'AUDIO_CHUNK',
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
            });
          }
        }
      }

      // 3. User input transcription (if provided natively by Gemini Live)
      if (msg.serverContent?.inputTranscription?.text) {
        const userText = msg.serverContent.inputTranscription.text.trim();
        if (userText) {
          console.log(`[GEMINI LIVE] Patient transcript received for encounter ${this.encounterId} (chars: ${userText.length})`);
          this.currentUserTurnText = userText;
          this.sendToClient({
            type: 'USER_TRANSCRIPT',
            text: userText,
            isFinal: true,
          });
          this.sendToClient({
            type: 'FINAL_TRANSCRIPT',
            text: userText,
            isFinal: true,
          });
          this.recordTurn('PATIENT', userText);
        }
      }

      // 4. Output transcription (if provided in addition to parts)
      if (msg.serverContent?.outputTranscription?.text) {
        const outText = msg.serverContent.outputTranscription.text.trim();
        if (outText && !this.currentAiTurnText) {
          this.currentAiTurnText = outText;
          this.sendToClient({
            type: 'TEXT_CHUNK',
            text: outText,
          });
        }
      }

      // 5. Turn complete
      if (msg.serverContent?.turnComplete) {
        const fullTurn = this.currentAiTurnText.trim();
        console.log(`[LiveVoiceSession] Model turn complete for ${this.encounterId}: "${fullTurn}"`);

        if (fullTurn) {
          this.recordTurn('ASSISTANT', fullTurn);
          this.sendToClient({
            type: 'TURN_COMPLETE',
            fullText: fullTurn,
          });

          // Check for emergency red flags in turn
          const encounter = clinicalStore.getEncounter(this.encounterId);
          const emergencyCheck = interviewSafetyService.checkEmergency(this.currentUserTurnText || '', encounter);
          if (emergencyCheck.isEmergency && emergencyCheck.alert) {
            console.warn(`[LiveVoiceSession] Gemini Live turn emergency detected: ${emergencyCheck.alert.title}`);
            if (encounter) {
              encounter.status = 'EMERGENCY';
              encounter.triageCategory = 'CASUALTY';
              encounter.isEmergency = true;
              encounter.emergencyDetails = {
                detectedAt: new Date().toISOString(),
                matchedCategory: emergencyCheck.alert.category,
                matchedSymptoms: emergencyCheck.alert.matchedSymptoms,
                staffNotified: false,
                locationNotice: 'Casualty Department (Ground Floor, Red Line)',
              };
              if (!encounter.alerts.some((a) => a.id === emergencyCheck.alert!.id)) {
                encounter.alerts.push(emergencyCheck.alert);
              }
              clinicalStore.updateEncounter(this.encounterId, {
                status: encounter.status,
                triageCategory: encounter.triageCategory,
                isEmergency: true,
                emergencyDetails: encounter.emergencyDetails,
                alerts: encounter.alerts,
              });
              await clinicalStore.persistEncounter(encounter);
            }
            this.sendToClient({
              type: 'EMERGENCY_DETECTED',
              emergencyAlert: emergencyCheck.alert,
              alert: emergencyCheck.alert,
              message: this.language.startsWith('hi') ? emergencyCheck.messageHi : emergencyCheck.messageEn,
            });
            this.currentAiTurnText = '';
            this.currentUserTurnText = '';
            return;
          }

          // Check if patient provided completion signal
          const completionCheck = detectInterviewCompletion(
            this.currentUserTurnText || '',
            [],
            fullTurn
          );

          if (completionCheck.isCompletionSignal && completionCheck.confidence === 'HIGH') {
            console.log(`[LiveVoiceSession] Completion signal detected: ${completionCheck.reason}`);
            this.finishInterview();
          }
        }

        this.currentAiTurnText = '';
        this.currentUserTurnText = '';
      }
    } catch (err) {
      console.error(`[LiveVoiceSession] Error processing Gemini message:`, err);
    }
  }

  private async recordTurn(role: 'PATIENT' | 'ASSISTANT', content: string): Promise<void> {
    try {
      const state = await adaptiveInterviewService.getOrCreateState(this.encounterId, this.language);
      // Avoid duplicate consecutive entries with identical role and content
      const last = state.conversationHistory[state.conversationHistory.length - 1];
      if (last && last.role === role && last.content.trim() === content.trim()) {
        return;
      }
      state.conversationHistory.push({
        role,
        content,
        timestamp: new Date().toISOString(),
      });
      state.updatedAt = new Date().toISOString();
      if (role === 'ASSISTANT') {
        state.questionCount += 1;
      }

      const encounter = clinicalStore.getEncounter(this.encounterId);
      if (encounter) {
        (encounter as any).conversationHistory = [...state.conversationHistory];

        // Register chief complaint if mentioned in patient utterance
        const lower = content.toLowerCase();
        if (
          role === 'PATIENT' &&
          (lower.includes('pain') ||
            lower.includes('chest') ||
            lower.includes('dard') ||
            lower.includes('fever') ||
            lower.includes('cough') ||
            lower.includes('acidity') ||
            lower.includes('headache'))
        ) {
          if (!encounter.history.chiefComplaint?.value) {
            encounter.history.chiefComplaint = {
              value: content,
              duration: lower.includes('yesterday') ? 'Since yesterday' : (lower.includes('days') ? 'Multiple days' : 'Reported'),
              source: 'PATIENT_VOICE',
              confidence: 0.95,
            };
            console.log(`[CLINICAL ENGINE] Chief complaint registered: "${content}"`);
          }
        }

        clinicalStore.updateEncounter(this.encounterId, {
          history: encounter.history,
          ...({ conversationHistory: state.conversationHistory } as any),
        });
        await clinicalStore.persistEncounter(encounter);
      }
    } catch (err) {
      console.error(`[LiveVoiceSession] Error recording turn:`, err);
    }
  }

  private async finishInterview(): Promise<void> {
    try {
      console.log(`[LiveVoiceSession] Finalizing interview for ${this.encounterId}...`);
      const completedState = await adaptiveInterviewService.completeInterview(this.encounterId);
      const encounter = clinicalStore.getEncounter(this.encounterId);

      this.sendToClient({
        type: 'INTERVIEW_COMPLETED',
        state: completedState,
        encounter,
      });
    } catch (err) {
      console.error(`[LiveVoiceSession] Error finalizing interview:`, err);
    }
  }

  private sendToClient(obj: any): void {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  public close(): void {
    this.isConnected = false;
    this.isGeminiLiveActive = false;
    if (this.session) {
      try {
        this.session.close();
      } catch {}
      this.session = null;
    }
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

export class LiveVoiceSessionManager {
  private activeSessions: Map<string, LiveVoiceSession> = new Map();

  public handleConnection(ws: WebSocket, req: any): void {
    try {
      const host = req?.headers?.host || 'localhost';
      const isHttps = req?.headers?.['x-forwarded-proto'] === 'https' || req?.socket?.encrypted;
      const protocol = isHttps ? 'https' : 'http';
      const url = new URL(req.url || '', `${protocol}://${host}`);
      const encounterId = url.searchParams.get('encounterId');
      const language = url.searchParams.get('language') || 'en';
      const voiceName = url.searchParams.get('voice') || url.searchParams.get('voiceName') || 'en-IN-NeerjaNeural';
      const speechRate = parseFloat(url.searchParams.get('speed') || '1.0');

      if (!encounterId) {
        console.warn('[LiveVoiceSessionManager] Connection rejected: missing encounterId');
        ws.close(4000, 'Missing encounterId');
        return;
      }

      const existing = this.activeSessions.get(encounterId);
      if (existing) {
        console.log(`[LiveVoiceSessionManager] Replacing existing session for ${encounterId}`);
        existing.close();
        this.activeSessions.delete(encounterId);
      }

      const session = new LiveVoiceSession(ws, { encounterId, language, voiceName, speechRate });
      this.activeSessions.set(encounterId, session);

      ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        session.handleClientMessage(data, isBinary);
      });

      ws.on('close', () => {
        console.log(`[LiveVoiceSessionManager] WebSocket closed for encounter ${encounterId}`);
        session.close();
        this.activeSessions.delete(encounterId);
      });

      ws.on('error', (err) => {
        console.error(`[LiveVoiceSessionManager] WebSocket error for encounter ${encounterId}:`, err);
        session.close();
        this.activeSessions.delete(encounterId);
      });

      session.start();
    } catch (err) {
      console.error('[LiveVoiceSessionManager] Connection handler error:', err);
      ws.close(4001, 'Internal Server Error');
    }
  }

  public getSession(encounterId: string): LiveVoiceSession | undefined {
    return this.activeSessions.get(encounterId);
  }
}

export const liveVoiceSessionManager = new LiveVoiceSessionManager();
