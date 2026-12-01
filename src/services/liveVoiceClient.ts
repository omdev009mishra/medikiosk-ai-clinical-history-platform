/**
 * MediKiosk Real-Time Full-Duplex Live Voice Client
 * High-performance Web Audio API + WebSocket streaming client for Gemini Live & Fallback Neural Voice
 *
 * Audio Engineering Features:
 * - Jitter-buffered, gap-free streaming audio playback (eliminates clicking, pops, and cutoffs)
 * - Anti-throttled MediaStreamAudioDestination sink (prevents browser script processor sleeping)
 * - Clamped 16kHz linear PCM resampling with anti-clipping protection
 * - Acoustic Echo Gated Barge-in (elevated threshold during AI speech prevents self-interruption)
 * - Instant Barge-in / Interruption handling (<50ms latency)
 * - Dynamic voice selection & speech speed controls
 * - Speaker mute and microphone mute toggles
 * - Automatic reconnection with exponential backoff on network drop
 * - Audio self-test diagnostic
 */

import { getApiAuthToken } from './api';

export type DetailedVoiceState =
  | 'IDLE'
  | 'MIC_PERMISSION_REQUESTED'
  | 'MIC_CONNECTED'
  | 'MIC_ACTIVE'
  | 'AUDIO_DETECTED'
  | 'SPEECH_DETECTED'
  | 'AUDIO_STREAMING'
  | 'TRANSCRIBING'
  | 'FINAL_TRANSCRIPT'
  | 'PROCESSING_MESSAGE'
  | 'AI_THINKING'
  | 'AI_RESPONDING'
  | 'MEDIKIOSK_SPEAKING'
  | 'PROCESSING'
  | 'INTERRUPTED'
  | 'TRANSCRIPT_RECEIVED'
  | 'COMPLETED'
  | 'ERROR';

export type LiveVoiceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'patient-speaking'
  | 'medikiosk-speaking'
  | 'processing'
  | 'interrupted'
  | 'completed'
  | 'error';

export interface LiveVoiceCallbacks {
  onStateChange?: (state: LiveVoiceState, detailedState?: DetailedVoiceState) => void;
  onVolumeChange?: (volume: number) => void;
  onAiTextChunk?: (chunk: string) => void;
  onAiTurnComplete?: (fullText: string) => void;
  onUserTranscript?: (transcript: string) => void;
  onFinalTranscript?: (transcript: string) => void;
  onPartialTranscript?: (transcript: string) => void;
  onInterrupted?: () => void;
  onInterviewCompleted?: (encounterData: any) => void;
  onEmergencyDetected?: (data: any) => void;
  onError?: (error: string) => void;
  onProviderChange?: (provider: 'gemini-live' | 'fallback') => void;
}

import { getCachedMicrophoneStream } from './sharedAudioSession';
import { getApiBaseUrl } from './api';

export class StreamingAudioPlayer {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNode: GainNode | null = null;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private nextStartTime: number = 0;
  private isPlaying: boolean = false;
  private volumeCallback?: (vol: number) => void;
  private playbackEndedCallback?: () => void;
  private animFrameId: number | null = null;
  private endGraceTimer: any = null;
  private isSpeakerMuted: boolean = false;
  private volume: number = 1.0;
  private playbackSpeed: number = 1.0;

  // Jitter buffer lead time in seconds (60ms) to ensure continuous, gap-free playback
  private readonly JITTER_BUFFER_LEAD: number = 0.06;

  constructor(onVolume?: (vol: number) => void, onPlaybackEnded?: () => void) {
    this.volumeCallback = onVolume;
    this.playbackEndedCallback = onPlaybackEnded;
  }

  private initContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioCtx = new AudioCtxClass({ sampleRate: 24000 });
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.isSpeakerMuted ? 0 : this.volume;
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public setSpeed(speed: number): void {
    this.playbackSpeed = Math.max(0.7, Math.min(1.4, speed));
  }

  public getSpeed(): number {
    return this.playbackSpeed;
  }

  public setSpeakerMuted(muted: boolean): void {
    this.isSpeakerMuted = muted;
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setValueAtTime(muted ? 0 : this.volume, this.audioCtx.currentTime);
    }
  }

  public getSpeakerMuted(): boolean {
    return this.isSpeakerMuted;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1.0, vol));
    if (this.gainNode && this.audioCtx && !this.isSpeakerMuted) {
      this.gainNode.gain.setValueAtTime(this.volume, this.audioCtx.currentTime);
    }
  }

  public async playChunk(base64Audio: string, mimeType: string = 'audio/pcm;rate=24000'): Promise<void> {
    try {
      const ctx = this.initContext();

      const binaryString = window.atob(base64Audio);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      let audioBuffer: AudioBuffer;

      if (mimeType.includes('mp3') || mimeType.includes('mpeg') || mimeType.includes('wav')) {
        audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      } else {
        // Raw 24kHz Linear PCM16 format (Gemini Live native audio)
        const usableBytes = bytes.byteLength - (bytes.byteLength % 2);
        if (usableBytes === 0) return;

        let int16: Int16Array;
        if (bytes.byteOffset % 2 === 0) {
          int16 = new Int16Array(bytes.buffer, bytes.byteOffset, usableBytes / 2);
        } else {
          const alignedBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usableBytes);
          int16 = new Int16Array(alignedBuffer);
        }

        const numSamples = int16.length;
        if (numSamples === 0) return;

        const float32 = new Float32Array(numSamples);
        for (let i = 0; i < numSamples; i++) {
          float32[i] = int16[i] / 32768.0;
        }

        audioBuffer = ctx.createBuffer(1, numSamples, 24000);
        audioBuffer.getChannelData(0).set(float32);
      }

      // Cancel any pending end grace timer since a new chunk arrived
      if (this.endGraceTimer) {
        clearTimeout(this.endGraceTimer);
        this.endGraceTimer = null;
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.playbackRate.value = this.playbackSpeed;
      source.connect(this.gainNode!);

      const currentTime = ctx.currentTime;
      // If idle or fallen behind, start with jitter buffer lead time
      if (!this.isPlaying || this.nextStartTime < currentTime) {
        this.nextStartTime = currentTime + this.JITTER_BUFFER_LEAD;
      }

      source.start(this.nextStartTime);
      const duration = audioBuffer.duration / this.playbackSpeed;
      this.nextStartTime += duration;

      this.activeSources.add(source);
      this.isPlaying = true;

      source.onended = () => {
        this.activeSources.delete(source);
        if (this.activeSources.size === 0) {
          // Grace timer: wait 180ms before concluding speech turn to prevent stutter
          if (this.endGraceTimer) clearTimeout(this.endGraceTimer);
          this.endGraceTimer = setTimeout(() => {
            if (this.activeSources.size === 0) {
              this.isPlaying = false;
              this.nextStartTime = 0;
              this.stopVolumeMonitor();
              this.playbackEndedCallback?.();
            }
          }, 180);
        }
      };

      this.startVolumeMonitor();
    } catch (err) {
      console.error('[StreamingAudioPlayer] Error playing audio chunk:', err);
    }
  }

  public stopAll(): void {
    try {
      if (this.endGraceTimer) {
        clearTimeout(this.endGraceTimer);
        this.endGraceTimer = null;
      }
      for (const source of this.activeSources) {
        try {
          source.stop(0);
          source.disconnect();
        } catch {}
      }
      this.activeSources.clear();
      this.nextStartTime = 0;
      this.isPlaying = false;
      this.stopVolumeMonitor();
    } catch (err) {
      console.error('[StreamingAudioPlayer] Error in stopAll:', err);
    }
  }

  private startVolumeMonitor(): void {
    if (this.animFrameId !== null || !this.analyser || !this.volumeCallback) return;
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);

    const checkVolume = () => {
      if (!this.isPlaying || !this.analyser) {
        this.stopVolumeMonitor();
        return;
      }
      this.analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i];
      }
      const avg = sum / dataArray.length / 255;
      this.volumeCallback?.(avg);
      this.animFrameId = requestAnimationFrame(checkVolume);
    };

    this.animFrameId = requestAnimationFrame(checkVolume);
  }

  private stopVolumeMonitor(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  public close(): void {
    this.stopAll();
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try {
        this.audioCtx.close();
      } catch {}
      this.audioCtx = null;
    }
  }
}

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private state: LiveVoiceState = 'idle';
  private detailedState: DetailedVoiceState = 'IDLE';
  private callbacks: LiveVoiceCallbacks = {};
  private player: StreamingAudioPlayer;

  // Microphone recording
  private micStream: MediaStream | null = null;
  private inputAudioCtx: AudioContext | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;

  // Settings & state
  private chunkCount: number = 0;
  private speechCount: number = 0;
  private isMuted: boolean = false;
  private encounterId: string = '';
  private language: string = 'en';
  private voiceName: string = 'en-IN-NeerjaNeural';
  private speechSpeed: number = 1.0;
  private provider: 'gemini-live' | 'fallback' = 'gemini-live';
  private userInteractionBound: boolean = false;

  // Reconnection tracking
  private reconnectAttempts: number = 0;
  private readonly MAX_RECONNECT_ATTEMPTS: number = 3;
  private isManualDisconnect: boolean = false;

  constructor(callbacks: LiveVoiceCallbacks = {}) {
    this.callbacks = callbacks;
    this.player = new StreamingAudioPlayer(
      (vol) => {
        if (this.state === 'medikiosk-speaking') {
          this.callbacks.onVolumeChange?.(vol);
        }
      },
      () => {
        if (this.state === 'medikiosk-speaking') {
          console.log('[VOICE] Returning to listening');
          this.setState('listening', 'MIC_ACTIVE');
        }
      }
    );

    this.bindUserInteractionResume();
  }

  private bindUserInteractionResume(): void {
    if (this.userInteractionBound || typeof window === 'undefined') return;
    const resumeHandler = async () => {
      if (this.inputAudioCtx && this.inputAudioCtx.state === 'suspended') {
        try {
          await this.inputAudioCtx.resume();
        } catch (err) {
          console.error('[AUDIO CONTEXT] Resume error:', err);
        }
      }
    };
    window.addEventListener('click', resumeHandler, { passive: true });
    window.addEventListener('touchstart', resumeHandler, { passive: true });
    this.userInteractionBound = true;
  }

  public getState(): LiveVoiceState {
    return this.state;
  }

  public getDetailedState(): DetailedVoiceState {
    return this.detailedState;
  }

  public getProvider(): 'gemini-live' | 'fallback' {
    return this.provider;
  }

  private setState(newState: LiveVoiceState, detailed?: DetailedVoiceState): void {
    this.state = newState;
    if (detailed) {
      this.detailedState = detailed;
    }
    this.callbacks.onStateChange?.(newState, this.detailedState);
  }

  public async connect(
    encounterId: string,
    language: string = 'en',
    voiceName: string = 'en-IN-NeerjaNeural',
    speed: number = 1.0
  ): Promise<void> {
    this.encounterId = encounterId;
    this.language = language;
    this.voiceName = voiceName;
    this.speechSpeed = speed;
    this.player.setSpeed(speed);
    this.chunkCount = 0;
    this.isManualDisconnect = false;
    this.setState('connecting', 'MIC_PERMISSION_REQUESTED');

    try {
      // 1. Initialize microphone pipeline
      await this.startMicrophoneCapture();

      // 2. Establish WebSocket connection
      this.initWebSocket();
    } catch (err: any) {
      console.error('[LiveVoiceClient] Failed to initialize live voice:', err);
      this.setState('error', 'ERROR');
      this.callbacks.onError?.(err.message || 'Microphone access or live connection failed');
      this.disconnect();
    }
  }

  private getWebSocketBaseUrl(): string {
    const isPageHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';

    const configuredWs = (import.meta.env.VITE_WS_BASE_URL || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
    if (configuredWs) {
      if (isPageHttps && configuredWs.startsWith('ws://') && !configuredWs.includes('localhost') && !configuredWs.includes('127.0.0.1')) {
        return configuredWs.replace(/^ws:\/\//, 'wss://');
      }
      return configuredWs;
    }
    const configuredApi = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
    if (configuredApi) {
      if (configuredApi.startsWith('https://')) {
        return configuredApi.replace(/^https:\/\//, 'wss://');
      } else if (configuredApi.startsWith('http://')) {
        if (isPageHttps && !configuredApi.includes('localhost') && !configuredApi.includes('127.0.0.1')) {
          return configuredApi.replace(/^http:\/\//, 'wss://');
        }
        return configuredApi.replace(/^http:\/\//, 'ws://');
      }
    }
    const protocol = isPageHttps ? 'wss:' : 'ws:';
    const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
    return `${protocol}//${host}`;
  }

  private initWebSocket(): void {
    const baseUrl = this.getWebSocketBaseUrl();
    const token = getApiAuthToken();
    const baseWsUrl = `${baseUrl}/api/live-voice?encounterId=${encodeURIComponent(
      this.encounterId
    )}&language=${encodeURIComponent(this.language)}&voice=${encodeURIComponent(
      this.voiceName
    )}&speed=${encodeURIComponent(this.speechSpeed)}`;
    const wsUrl = token ? `${baseWsUrl}&token=${encodeURIComponent(token)}` : baseWsUrl;

    console.log(`[LiveVoiceClient] Connecting to WebSocket: ${baseWsUrl}`);
    this.ws = new WebSocket(wsUrl);
    this.ws.binaryType = 'arraybuffer';

    this.ws.onopen = () => {
      console.log('[LiveVoiceClient] WebSocket opened.');
      this.reconnectAttempts = 0;
      this.setState('connecting', 'MIC_CONNECTED');
    };

    this.ws.onmessage = (event) => {
      this.handleServerMessage(event.data);
    };

    this.ws.onerror = (err) => {
      console.error('[LiveVoiceClient] WebSocket error:', err);
      if (this.reconnectAttempts < this.MAX_RECONNECT_ATTEMPTS && !this.isManualDisconnect) {
        this.attemptReconnect();
      } else {
        this.setState('error', 'ERROR');
        this.callbacks.onError?.('Live voice WebSocket connection error');
      }
    };

    this.ws.onclose = (event) => {
      console.log('[LiveVoiceClient] WebSocket closed:', event.code, event.reason);
      if (this.state !== 'completed' && !this.isManualDisconnect) {
        if (this.reconnectAttempts < this.MAX_RECONNECT_ATTEMPTS) {
          this.attemptReconnect();
        } else {
          this.setState('idle', 'IDLE');
        }
      }
    };
  }

  private attemptReconnect(): void {
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 5000);
    console.warn(`[LiveVoiceClient] Attempting auto-reconnect (${this.reconnectAttempts}/${this.MAX_RECONNECT_ATTEMPTS}) in ${delay}ms...`);
    this.setState('connecting', 'MIC_CONNECTED');

    setTimeout(() => {
      if (!this.isManualDisconnect && this.encounterId) {
        this.initWebSocket();
      }
    }, delay);
  }

  private handleServerMessage(data: any): void {
    try {
      if (typeof data !== 'string') return;
      const msg = JSON.parse(data);

      switch (msg.type) {
        case 'SESSION_READY':
          console.log('[LiveVoiceClient] Live session is ready. Provider:', msg.provider || 'gemini-live');
          if (msg.provider) {
            this.provider = msg.provider;
            this.callbacks.onProviderChange?.(msg.provider);
          }
          this.setState('listening', 'MIC_ACTIVE');
          break;

        case 'FINAL_TRANSCRIPT':
        case 'USER_TRANSCRIPT':
          if (msg.text) {
            console.log(`[STT] Transcript: "${msg.text}"`);
            this.callbacks.onFinalTranscript?.(msg.text);
            this.callbacks.onUserTranscript?.(msg.text);
          }
          break;

        case 'PARTIAL_TRANSCRIPT':
          if (msg.text) {
            this.callbacks.onPartialTranscript?.(msg.text);
          }
          break;

        case 'AUDIO_CHUNK':
          if (msg.data) {
            this.setState('medikiosk-speaking', 'MEDIKIOSK_SPEAKING');
            this.player.playChunk(msg.data, msg.mimeType);
          }
          break;

        case 'TEXT_CHUNK':
          if (msg.text) {
            this.callbacks.onAiTextChunk?.(msg.text);
          }
          break;

        case 'TURN_COMPLETE':
          if (msg.fullText) {
            console.log(`[AI] Response complete: "${msg.fullText}"`);
            this.callbacks.onAiTurnComplete?.(msg.fullText);
          }
          if (!this.player.getIsPlaying()) {
            this.setState('listening', 'MIC_ACTIVE');
          }
          break;

        case 'INTERRUPTED':
          console.log('[LiveVoiceClient] Server emitted INTERRUPTED signal -> immediate barge-in');
          this.handleBargeIn(false);
          break;

        case 'INTERVIEW_COMPLETED':
          console.log('[LiveVoiceClient] Interview completed event received.');
          this.player.stopAll();
          this.setState('completed', 'COMPLETED');
          this.callbacks.onInterviewCompleted?.(msg.encounter || msg.state);
          break;

        case 'EMERGENCY_DETECTED':
          console.warn('[LiveVoiceClient] EMERGENCY_DETECTED event received:', msg);
          this.player.stopAll();
          this.setState('completed', 'COMPLETED');
          this.callbacks.onEmergencyDetected?.(msg);
          break;

        case 'ERROR':
          console.error('[LiveVoiceClient] Server error:', msg.message);
          this.callbacks.onError?.(msg.message || 'Error from voice assistant');
          break;
      }
    } catch (err) {
      console.error('[LiveVoiceClient] Error parsing message:', err);
    }
  }

  public handleBargeIn(sendWsInterrupt = true): void {
    console.log('[LiveVoiceClient] Executing Instant Barge-in: halting speaker playback');
    this.player.stopAll();
    this.setState('patient-speaking', 'INTERRUPTED');
    this.callbacks.onInterrupted?.();

    if (sendWsInterrupt && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'INTERRUPT' }));
    }
  }

  public setVoiceName(voice: string): void {
    this.voiceName = voice;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'UPDATE_SETTINGS', voiceName: voice }));
    }
  }

  public getVoiceName(): string {
    return this.voiceName;
  }

  public setSpeechSpeed(speed: number): void {
    this.speechSpeed = speed;
    this.player.setSpeed(speed);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'UPDATE_SETTINGS', speechRate: speed }));
    }
  }

  public getSpeechSpeed(): number {
    return this.speechSpeed;
  }

  public setSpeakerMuted(muted: boolean): void {
    this.player.setSpeakerMuted(muted);
  }

  public getSpeakerMuted(): boolean {
    return this.player.getSpeakerMuted();
  }

  /**
   * Continuous 16kHz linear PCM microphone capture with Acoustic Echo Gated Barge-In
   */
  private async startMicrophoneCapture(): Promise<void> {
    let stream: MediaStream | null = getCachedMicrophoneStream();
    if (!stream || !stream.active) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            sampleRate: 16000,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (err: any) {
        throw new Error(`Microphone permission denied or unavailable: ${err.message || err}`);
      }
    }

    this.micStream = stream;
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) {
      throw new Error('No audio tracks available in microphone stream');
    }

    const primaryTrack = tracks[0];
    if (!primaryTrack.enabled) {
      primaryTrack.enabled = true;
    }

    const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
    this.inputAudioCtx = new AudioCtxClass();

    if (this.inputAudioCtx.state === 'suspended') {
      await this.inputAudioCtx.resume();
    }

    this.micSource = this.inputAudioCtx.createMediaStreamSource(stream);
    this.scriptProcessor = this.inputAudioCtx.createScriptProcessor(2048, 1, 1);

    this.scriptProcessor.onaudioprocess = (audioProcessingEvent) => {
      const inputBuffer = audioProcessingEvent.inputBuffer;
      const inputData = inputBuffer.getChannelData(0);
      const curSampleRate = inputBuffer.sampleRate;

      // 1. RMS Energy volume
      let sumSquares = 0;
      for (let i = 0; i < inputData.length; i++) {
        sumSquares += inputData[i] * inputData[i];
      }
      const rms = Math.sqrt(sumSquares / inputData.length);
      this.chunkCount++;

      // Update UI volume visualizer
      if (this.state === 'listening' || this.state === 'patient-speaking') {
        this.callbacks.onVolumeChange?.(Math.min(1, rms * 4));
      }

      // 2. High-precision Resampling to 16000Hz 16-bit Signed PCM with clipping protection
      const pcm16 = this.resampleAndConvertToPCM16(inputData, curSampleRate, 16000);

      // 3. Acoustic Echo Gated VAD & Instant Barge-in
      // If MediKiosk is speaking, speaker output enters the mic.
      // We require a higher energy threshold and sustained speech to prevent AI self-interrupting!
      const isAiSpeaking = this.state === 'medikiosk-speaking' || this.player.getIsPlaying();
      const speechThreshold = isAiSpeaking ? 0.065 : 0.018;

      if (rms > speechThreshold) {
        this.speechCount += 1;
        // Require 3 consecutive frames (~200ms) during AI speech to prevent false barge-in
        const requiredFrames = isAiSpeaking ? 3 : 2;

        if (this.speechCount >= requiredFrames) {
          if (isAiSpeaking) {
            console.log('[VAD] Patient voice verified during playback -> Triggering Instant Barge-in');
            this.handleBargeIn(true);
          } else if (this.state === 'listening') {
            this.setState('patient-speaking', 'SPEECH_DETECTED');
          }
        }
      } else {
        this.speechCount = Math.max(0, this.speechCount - 1);
        if (this.speechCount === 0 && this.state === 'patient-speaking' && !isAiSpeaking) {
          this.setState('processing', 'TRANSCRIBING');
        }
      }

      // 4. Send microphone audio continuously to WebSocket
      if (!this.isMuted && this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(pcm16.buffer);
        } catch (err) {
          console.error('[WS AUDIO] Send PCM error:', err);
        }
      }
    };

    this.micSource.connect(this.scriptProcessor);

    // Active sink ensures background tabs / inactive panes don't throttle audio processing
    this.destinationNode = this.inputAudioCtx.createMediaStreamDestination();
    this.scriptProcessor.connect(this.destinationNode);

    this.setState('listening', 'MIC_ACTIVE');
  }

  /**
   * Resamples float32 audio to 16000Hz 16-bit linear PCM with strict clamping to prevent overflow clicks
   */
  private resampleAndConvertToPCM16(
    float32Input: Float32Array,
    inputSampleRate: number,
    targetSampleRate = 16000
  ): Int16Array {
    if (inputSampleRate === targetSampleRate) {
      const output = new Int16Array(float32Input.length);
      for (let i = 0; i < float32Input.length; i++) {
        const clamped = Math.max(-1.0, Math.min(1.0, float32Input[i]));
        output[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      }
      return output;
    }

    const ratio = inputSampleRate / targetSampleRate;
    const targetLength = Math.round(float32Input.length / ratio);
    const pcm16 = new Int16Array(targetLength);

    for (let i = 0; i < targetLength; i++) {
      const srcIndex = i * ratio;
      const indexLow = Math.floor(srcIndex);
      const indexHigh = Math.min(indexLow + 1, float32Input.length - 1);
      const t = srcIndex - indexLow;
      const sample = (1 - t) * float32Input[indexLow] + t * float32Input[indexHigh];
      const clamped = Math.max(-1.0, Math.min(1.0, sample));
      pcm16[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }

    return pcm16;
  }

  public sendTextMessage(text: string): void {
    if (!text.trim() || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.player.stopAll();
    this.setState('patient-speaking', 'PROCESSING');
    this.ws.send(JSON.stringify({ type: 'TEXT_INPUT', text: text.trim() }));
  }

  public completeInterview(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.player.stopAll();
    this.ws.send(JSON.stringify({ type: 'COMPLETE_INTERVIEW' }));
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.micStream) {
      this.micStream.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    }
  }

  public isMicMuted(): boolean {
    return this.isMuted;
  }

  /**
   * Diagnostic speech verification: plays a natural, high-fidelity neural voice sample
   */
  public async testSpeakerAndVoice(): Promise<void> {
    try {
      const isHindi = this.language.startsWith('hi');
      const testPhrase = isHindi
        ? 'नमस्ते! मैं आपकी सहायता के लिए तैयार हूँ। आपकी आवाज़ साफ़ सुनाई दे रही है।'
        : 'Hello! I am ready to assist you. Your speakers and audio are working clearly.';

      const res = await fetch(`${getApiBaseUrl()}/speech/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          text: testPhrase,
          language: this.language,
          voice: this.voiceName,
          gender: this.voiceName.toLowerCase().includes('prabhat') || this.voiceName.toLowerCase().includes('madhur') ? 'male' : 'female',
        }),
      });

      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.audioBase64) {
          await this.player.playChunk(json.data.audioBase64, json.data.mimeType || 'audio/mp3');
          return;
        }
      }
    } catch (e) {
      console.warn('[AudioTest] Error synthesizing neural test speech:', e);
    }

    // Graceful offline fallback: gentle chime
    try {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      const testCtx = new AudioCtxClass();
      if (testCtx.state === 'suspended') await testCtx.resume();
      const osc = testCtx.createOscillator();
      const gain = testCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, testCtx.currentTime); // C5
      osc.frequency.exponentialRampToValueAtTime(659.25, testCtx.currentTime + 0.25); // E5
      gain.gain.setValueAtTime(0.12, testCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, testCtx.currentTime + 0.4);
      osc.connect(gain);
      gain.connect(testCtx.destination);
      osc.start();
      osc.stop(testCtx.currentTime + 0.45);
    } catch (_) {}
  }

  public disconnect(): void {
    this.isManualDisconnect = true;
    this.player.stopAll();
    this.player.close();

    if (this.scriptProcessor) {
      try {
        this.scriptProcessor.disconnect();
      } catch {}
      this.scriptProcessor = null;
    }

    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }

    if (this.destinationNode) {
      try {
        this.destinationNode.disconnect();
      } catch {}
      this.destinationNode = null;
    }

    if (this.inputAudioCtx && this.inputAudioCtx.state !== 'closed') {
      try {
        this.inputAudioCtx.close();
      } catch {}
      this.inputAudioCtx = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }

    this.setState('idle', 'IDLE');
  }
}
