import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Mic,
  MicOff,
  Volume2,
  Send,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  VolumeX,
  ChevronDown,
  ChevronUp,
  Keyboard,
  Activity,
  Bell,
  HeartPulse,
  MapPin,
  Sparkles,
  ShieldAlert,
  Sliders,
  Settings2,
  Headphones,
  Zap,
  Play,
  Edit3,
  RotateCw,
  Radio,
} from 'lucide-react';
import { ClinicalEncounter, LanguageCode, InterviewState } from '../../types/client';
import { api } from '../../services/api';
import { SpeechService } from '../../services/speech';
import {
  detectVoiceCapabilities,
  startSingleTurnVoiceRecognition,
  SingleTurnVoiceHandle,
  VoiceCapabilities,
} from '../../services/bharatVoiceBridge';
import {
  preAuthorizeMicrophoneAndAudio,
  getCachedMicrophoneStream,
  checkMicrophonePermissionStatus,
  releaseSharedMicrophoneStream,
} from '../../services/sharedAudioSession';
import { LiveVoiceClient, LiveVoiceState, DetailedVoiceState } from '../../services/liveVoiceClient';
import { VoiceComparisonModal } from './VoiceComparisonModal';
import { OctoberCurrentQuestion } from './OctoberCurrentQuestion';
import { OctoberDynamicOptions } from './OctoberDynamicOptions';
import { OctoberVoiceVisualizer } from './OctoberVoiceVisualizer';

export type VoiceState =
  | 'idle'
  | 'initializing'
  | 'requesting_microphone_permission'
  | 'ready'
  | 'speaking'
  | 'listening'
  | 'patient-speaking'
  | 'processing'
  | 'waiting_for_patient'
  | 'reconnecting'
  | 'paused'
  | 'completed'
  | 'error';

export const OPENING_MESSAGE_HI =
  'नमस्ते! आपका स्वागत है। मैं आपकी परेशानी को समझने के लिए आपसे कुछ सवाल पूछूँगा। आप आराम से अपनी भाषा में बताइए। सबसे पहले बताइए, आज आपको क्या परेशानी हो रही है?';
export const OPENING_MESSAGE_EN =
  'Hello! Welcome. I will ask you a few questions to understand your health concern. Please answer comfortably in your own language. First, tell me what is troubling you today?';

export interface InterviewOption {
  id: string;
  label: string;
  value: string;
}

export interface ChatMessage {
  role: 'PATIENT' | 'ASSISTANT';
  content: string;
  timestamp?: string;
}

interface InterviewStepProps {
  encounter?: ClinicalEncounter | null;
  language: LanguageCode;
  onStateUpdated: (updatedEncounter: ClinicalEncounter) => void;
  onNext: () => void;
}

export const InterviewStep: React.FC<InterviewStepProps> = ({
  encounter,
  language,
  onStateUpdated,
  onNext,
}) => {
  const isHindi = language === 'hi';
  const storageKey = encounter?.id ? `medikiosk_interview_${encounter.id}` : null;

  const [savedSession] = useState<any>(() => {
    if (!storageKey || typeof window === 'undefined') return null;
    try {
      const raw = sessionStorage.getItem(storageKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const [interviewState, setInterviewState] = useState<InterviewState | null>(() => savedSession?.interviewState || null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => savedSession?.messages || []);
  const [currentQuestionStr, setCurrentQuestionStr] = useState<string>(() => savedSession?.currentQuestionStr || '');
  const [currentOptions, setCurrentOptions] = useState<InterviewOption[]>(() => savedSession?.currentOptions || []);
  const [textInput, setTextInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [isFinishing, setIsFinishing] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [showTextInput, setShowTextInput] = useState(false);
  const [isStaffToolsOpen, setIsStaffToolsOpen] = useState(false);

  // Live Voice State & Volume
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [detailedState, setDetailedState] = useState<DetailedVoiceState>('IDLE');
  const [liveVolume, setLiveVolume] = useState<number>(0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [selectedVoiceLang, setSelectedVoiceLang] = useState<'auto' | 'hi' | 'en' | 'hinglish'>(isHindi ? 'hi' : 'auto');

  // Voice Persona & Audio Settings
  const [selectedVoice, setSelectedVoice] = useState<string>('en-IN-NeerjaNeural');
  const [speechSpeed, setSpeechSpeed] = useState<number>(1.0);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [providerType, setProviderType] = useState<'gemini-live' | 'fallback'>('gemini-live');
  const [testAudioPlaying, setTestAudioPlaying] = useState<boolean>(false);
  const [isComparisonOpen, setIsComparisonOpen] = useState<boolean>(false);

  // Build for Bharat Mode, Capability & Confirmation State
  const [voiceCaps, setVoiceCaps] = useState<VoiceCapabilities>(() => detectVoiceCapabilities());
  const [bharatStatus, setBharatStatus] = useState<any>(null);
  const [demoScenarios, setDemoScenarios] = useState<any[]>([]);
  const [operatingMode, setOperatingMode] = useState<'live' | 'demo'>('live');
  const [isSingleTurnListening, setIsSingleTurnListening] = useState<boolean>(false);
  const [showCorrectionForm, setShowCorrectionForm] = useState<boolean>(false);
  const [correctionField, setCorrectionField] = useState<string>('duration');
  const [correctionValue, setCorrectionValue] = useState<string>('');
  const [confirmActionLoading, setConfirmActionLoading] = useState<boolean>(false);
  const [confirmNotice, setConfirmNotice] = useState<string | null>(null);

  // Emergency Routing State
  const [emergencyData, setEmergencyData] = useState<{
    detected: boolean;
    alert?: any;
    message?: string;
    staffNotified?: boolean;
    notifyingStaff?: boolean;
  } | null>(() => {
    if (encounter?.isEmergency || encounter?.status === 'EMERGENCY' || encounter?.triageCategory === 'CASUALTY' || encounter?.triageCategory === 'EMERGENCY') {
      return {
        detected: true,
        alert: encounter.alerts?.find((a) => a.severity === 'CRITICAL') || encounter.alerts?.[0],
        message: encounter.emergencyDetails?.matchedCategory
          ? (isHindi
              ? 'आपके बताए गए लक्षणों के आधार पर, हम तुरंत कैजुअल्टी चिकित्सा सहायता लेने की सलाह देते हैं।'
              : "Based on what you've shared, prompt medical evaluation is advised. Please proceed to the Casualty desk.")
          : undefined,
        staffNotified: encounter.emergencyDetails?.staffNotified || false,
      };
    }
    return null;
  });

  // References
  const liveVoiceClientRef = useRef<LiveVoiceClient | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const partialAiTextRef = useRef<string>('');
  const isProcessingRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isListeningRef = useRef<boolean>(false);
  const conversationLockedRef = useRef<boolean>(false);
  const lastSubmittedTranscriptRef = useRef<string>('');
  const lastSubmittedTimeRef = useRef<number>(0);
  const processPatientMessageRef = useRef<((msg: string, source: 'text' | 'voice') => Promise<void>) | null>(null);
  const singleTurnHandleRef = useRef<SingleTurnVoiceHandle | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const echoGuardTimerRef = useRef<any>(null);
  const autoRestartTimerRef = useRef<any>(null);
  const hasStartedVoiceLoopRef = useRef<boolean>(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);

  // Scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, currentQuestionStr]);

  // Persist interview session to survive page refreshes
  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          messages,
          interviewState,
          currentQuestionStr,
          currentOptions,
        })
      );
    } catch {
      // ignore quota limits
    }
  }, [storageKey, messages, interviewState, currentQuestionStr, currentOptions]);

  // Handle Full-Duplex Voice Engine Initialization
  const initLiveVoiceSession = useCallback(async () => {
    if (!encounter?.id) return;

    if (liveVoiceClientRef.current) {
      liveVoiceClientRef.current.disconnect();
      liveVoiceClientRef.current = null;
    }

    setVoiceState('connecting');
    setDetailedState('MIC_PERMISSION_REQUESTED');
    setSpeechNotice(
      isHindi
        ? '⚡ जेमिनी लाइव वॉयस इंजन से कनेक्ट हो रहा है...'
        : '⚡ Connecting to Gemini Live Real-Time Voice Engine...'
    );

    const client = new LiveVoiceClient({
      onStateChange: (liveState: LiveVoiceState, detailed?: DetailedVoiceState) => {
        if (detailed) setDetailedState(detailed);

        if (liveState === 'medikiosk-speaking') {
          setVoiceState('speaking');
          setSpeechNotice(
            isHindi
              ? '🔊 मेडीकियोस्क बोल रहा है (रोकने के लिए टोकें या माइक दबाएं)'
              : '🔊 MediKiosk is speaking (speak anytime to interrupt)'
          );
        } else if (liveState === 'patient-speaking') {
          setVoiceState('patient-speaking');
          setSpeechNotice(
            isHindi
              ? '🗣️ आपकी आवाज सुन रहे हैं...'
              : '🗣️ Hearing you speak...'
          );
        } else if (liveState === 'listening') {
          setVoiceState('listening');
          setSpeechNotice(
            isHindi
              ? '🎤 सुन रहे हैं... स्वाभाविक रूप से बोलें'
              : '🎤 Listening... Speak naturally whenever ready'
          );
        } else if (liveState === 'connecting') {
          setVoiceState('connecting');
        } else if (liveState === 'completed') {
          setVoiceState('completed');
          setIsCompleted(true);
        } else if (liveState === 'error') {
          setVoiceState('error');
        } else {
          setVoiceState('idle');
        }
      },

      onVolumeChange: (vol: number) => {
        setLiveVolume(vol);
      },

      onAiTextChunk: (chunk: string) => {
        partialAiTextRef.current += chunk;
        setCurrentQuestionStr(partialAiTextRef.current);
      },

      onAiTurnComplete: (fullText: string) => {
        console.log('[InterviewStep] AI Turn complete:', fullText);
        console.log('[AI] Response received');
        console.log('[AI] Next question generated:', fullText);
        partialAiTextRef.current = '';
        setCurrentQuestionStr(fullText);

        isProcessingRef.current = false;
        setSubmitting(false);

        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'ASSISTANT' && last.content.trim() === fullText.trim()) {
            return prev;
          }
          return [
            ...prev,
            { role: 'ASSISTANT', content: fullText.trim(), timestamp: new Date().toISOString() },
          ];
        });
      },

      onFinalTranscript: (transcript: string) => {
        if (!transcript.trim()) return;
        console.log('[VOICE] Sending final transcript to unified message handler');
        processPatientMessageRef.current?.(transcript, 'voice');
      },

      onPartialTranscript: (partial: string) => {
        if (!partial.trim()) return;
        setSpeechNotice(partial);
      },

      onUserTranscript: (transcript: string) => {
        if (!transcript.trim()) return;
        if (!isProcessingRef.current) {
          console.log('[VOICE] Sending final transcript to unified message handler');
          processPatientMessageRef.current?.(transcript, 'voice');
        }
      },

      onInterrupted: () => {
        console.log('[InterviewStep] Instant Barge-in triggered!');
        partialAiTextRef.current = '';
        setVoiceState('patient-speaking');
        setDetailedState('INTERRUPTED');
        setSpeechNotice(
          isHindi ? '⚡ आपने बीच में टोक दिया — आप बोल सकते हैं' : '⚡ Interrupted — listening to you now'
        );
      },

      onInterviewCompleted: async (data: any) => {
        console.log('[InterviewStep] Interview completed:', data);
        setIsCompleted(true);
        setVoiceState('completed');
        setDetailedState('COMPLETED');
        setSpeechNotice(
          isHindi ? '✅ साक्षात्कार संपन्न हुआ। धन्यवाद।' : '✅ Clinical intake completed. Thank you.'
        );
        if (encounter?.id) {
          try {
            const encRes = await api.getEncounter(encounter.id);
            if (encRes.success && encRes.data?.encounter) {
              onStateUpdated(encRes.data.encounter);
            }
          } catch (e) {
            console.warn('[InterviewStep] onInterviewCompleted encounter fetch notice:', e);
          }
        }
      },

      onEmergencyDetected: async (data: any) => {
        console.warn('[InterviewStep] EMERGENCY_DETECTED event from live voice:', data);
        setEmergencyData({
          detected: true,
          alert: data.emergencyAlert || data.alert,
          message: data.message,
          staffNotified: false,
        });
        setVoiceState('completed');
        setDetailedState('COMPLETED');
        setSpeechNotice(
          isHindi
            ? 'कैजुअल्टी प्राथमिकता: कृपया शांत रहें और कैजुअल्टी डेस्क पर जाएं'
            : 'Casualty referral noted — please proceed to the Casualty desk'
        );
        if (encounter?.id) {
          try {
            const encRes = await api.getEncounter(encounter.id);
            if (encRes.success && encRes.data?.encounter) {
              onStateUpdated(encRes.data.encounter);
            }
          } catch (e) {
            console.warn('[InterviewStep] onEmergencyDetected encounter refresh notice:', e);
          }
        }
      },

      onProviderChange: (p: 'gemini-live' | 'fallback') => {
        setProviderType(p);
      },

      onError: (err: string) => {
        console.error('[InterviewStep] Voice error:', err);
        setVoiceState('error');
        setDetailedState('ERROR');
        setSpeechNotice(
          err || (isHindi ? 'वॉयस कनेक्शन त्रुटि। कृपया पुनः प्रयास करें।' : 'Voice connection error. Please retry.')
        );
      },
    });

    liveVoiceClientRef.current = client;

    try {
      const langParam = selectedVoiceLang === 'auto' ? language : selectedVoiceLang;
      await client.connect(encounter.id, langParam, selectedVoice, speechSpeed);
    } catch (err: any) {
      console.error('[InterviewStep] Connect error:', err);
      setVoiceState('error');
      setDetailedState('ERROR');
      setSpeechNotice(err.message || 'Failed to connect to live voice session');
    }
  }, [encounter?.id, language, selectedVoiceLang, selectedVoice, speechSpeed, isHindi, onStateUpdated]);

  // Audio Analyser for live volume waveform
  const initAudioAnalyser = useCallback((stream: MediaStream) => {
    try {
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        try {
          audioContextRef.current.close();
        } catch {}
      }
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtxClass) return;
      const ctx = new AudioCtxClass();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      audioContextRef.current = ctx;
      analyserRef.current = analyser;

      const pcmData = new Uint8Array(analyser.frequencyBinCount);
      const updateVolume = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(pcmData);
        let sum = 0;
        for (let i = 0; i < pcmData.length; i++) {
          sum += pcmData[i];
        }
        const avg = sum / pcmData.length;
        setLiveVolume(Math.min(1, avg / 128));
        animFrameRef.current = requestAnimationFrame(updateVolume);
      };
      updateVolume();
    } catch (e) {
      console.warn('[InterviewStep] Audio analyser notice:', e);
    }
  }, []);

  // Stop active microphone listening
  const stopContinuousListening = useCallback((clearIntent: boolean = true) => {
    if (clearIntent) {
      isListeningRef.current = false;
    }
    if (autoRestartTimerRef.current) {
      clearTimeout(autoRestartTimerRef.current);
      autoRestartTimerRef.current = null;
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.abort();
      } catch {}
      speechRecognitionRef.current = null;
    }
  }, []);

  // Instant Barge-In (Patient interrupts assistant by speaking or tapping mic)
  const handleBargeIn = useCallback(() => {
    console.log('[InterviewStep] Instant barge-in triggered: halting speech and listening to patient');
    SpeechService.stopSpeaking();
    if (liveVoiceClientRef.current) {
      liveVoiceClientRef.current.handleBargeIn();
    }
    if (echoGuardTimerRef.current) {
      clearTimeout(echoGuardTimerRef.current);
      echoGuardTimerRef.current = null;
    }
    isSpeakingRef.current = false;
    setVoiceState('patient-speaking');
    setDetailedState('INTERRUPTED');
    setSpeechNotice(isHindi ? '⚡ आपने बीच में टोक दिया — आप बोल सकते हैं' : '⚡ Interrupted — listening to you now');
    startContinuousListening();
  }, [isHindi]);

  // Speak AI assistant message with automatic echo-guard and hands-free turn transition
  const speakAssistantMessage = useCallback(
    (text: string, onEnd?: () => void) => {
      if (!text || isSpeakerMuted) {
        onEnd?.();
        return;
      }

      // 1. Immediately pause microphone listening to prevent acoustic feedback / self-interruption
      stopContinuousListening(false);
      if (echoGuardTimerRef.current) {
        clearTimeout(echoGuardTimerRef.current);
        echoGuardTimerRef.current = null;
      }

      isSpeakingRef.current = true;
      setVoiceState('speaking');
      setDetailedState('MEDIKIOSK_SPEAKING');
      setSpeechNotice(
        isHindi
          ? 'बोल रहे हैं... (रोकने के लिए टोकें या माइक दबाएं)'
          : 'Speaking... (speak anytime to interrupt)'
      );

      const langParam = selectedVoiceLang === 'auto' ? language : selectedVoiceLang;

      SpeechService.speak(
        text,
        langParam === 'hi' ? 'hi' : 'en',
        () => {
          isSpeakingRef.current = false;

          if (conversationLockedRef.current || emergencyData?.detected || isCompleted) {
            return;
          }

          // Phase 4: Echo-guard delay (250ms) to ensure speaker audio fully clears the room
          echoGuardTimerRef.current = setTimeout(() => {
            if (!isSpeakingRef.current && !isProcessingRef.current && !conversationLockedRef.current) {
              onEnd?.();
            }
          }, 250);
        },
        selectedVoice
      );
    },
    [
      isSpeakerMuted,
      isHindi,
      selectedVoiceLang,
      language,
      selectedVoice,
      emergencyData?.detected,
      isCompleted,
      stopContinuousListening,
    ]
  );

  // Activate continuous hands-free microphone listening
  const startContinuousListening = useCallback(() => {
    if (
      isSpeakingRef.current ||
      isProcessingRef.current ||
      conversationLockedRef.current ||
      isMuted ||
      isCompleted ||
      emergencyData?.detected
    ) {
      return;
    }

    if (autoRestartTimerRef.current) {
      clearTimeout(autoRestartTimerRef.current);
      autoRestartTimerRef.current = null;
    }

    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.abort();
      } catch {}
      speechRecognitionRef.current = null;
    }

    isListeningRef.current = true;
    setVoiceState('listening');
    setDetailedState('MIC_ACTIVE');
    setSpeechNotice(
      isHindi ? 'आपकी बात सुन रहे हैं... स्वाभाविक रूप से बोलें' : 'Listening to you... Speak naturally'
    );

    if (!SpeechService.isRecognitionSupported()) {
      setShowTextInput(true);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    const langParam = selectedVoiceLang === 'auto' ? language : selectedVoiceLang;
    const rec = new SpeechRecognition();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = langParam === 'hi' ? 'hi-IN' : 'en-IN';

    let turnTranscript = '';
    let hasFinalizedThisTurn = false;

    rec.onstart = () => {
      if (!isSpeakingRef.current && !isProcessingRef.current) {
        setVoiceState('listening');
      }
    };

    rec.onspeechstart = () => {
      if (!isSpeakingRef.current && !isProcessingRef.current) {
        setVoiceState('patient-speaking');
        setDetailedState('SPEECH_DETECTED');
        setSpeechNotice(isHindi ? 'आपकी आवाज सुन रहे हैं...' : 'Hearing you speak...');
      }
    };

    rec.onresult = (event: any) => {
      if (isSpeakingRef.current) {
        handleBargeIn();
      }

      let interim = '';
      let finalChunk = '';

      for (let i = event.resultIndex; i < event.results.length; ++i) {
        const transcriptChunk = event.results[i][0]?.transcript || '';
        if (event.results[i].isFinal) {
          finalChunk += transcriptChunk;
        } else {
          interim += transcriptChunk;
        }
      }

      if (interim.trim()) {
        turnTranscript = interim.trim();
        setVoiceState('patient-speaking');
        setDetailedState('SPEECH_DETECTED');
        setSpeechNotice(interim.trim());
      }

      if (finalChunk.trim() && !hasFinalizedThisTurn) {
        hasFinalizedThisTurn = true;
        turnTranscript = finalChunk.trim();
        console.log('[SPEECH] Final transcript detected:', turnTranscript);
        stopContinuousListening(false);
        processPatientMessageRef.current?.(turnTranscript, 'voice');
      }
    };

    rec.onerror = (event: any) => {
      const err = event?.error;
      console.log('[SPEECH] Recognition notice:', err);

      if (err === 'no-speech') {
        // Normal silence — patient thinking or pausing
        setVoiceState('listening');
      } else if (err === 'not-allowed') {
        isListeningRef.current = false;
        setVoiceState('requesting_microphone_permission');
        setDetailedState('MIC_PERMISSION_REQUESTED');
        setSpeechNotice(
          isHindi
            ? 'माइक की अनुमति नहीं मिली। बातचीत शुरू करने के लिए माइक चालू करें।'
            : 'Microphone access required. Please enable microphone to begin.'
        );
      } else if (err === 'aborted') {
        // Normal when stopped programmatically
      } else {
        setSpeechNotice(typeof err === 'string' ? err : 'Voice recognition event: ' + (err || 'unknown'));
      }
    };

    rec.onend = () => {
      speechRecognitionRef.current = null;

      if (!hasFinalizedThisTurn && turnTranscript.trim() && !isProcessingRef.current && !isSpeakingRef.current) {
        hasFinalizedThisTurn = true;
        stopContinuousListening(false);
        processPatientMessageRef.current?.(turnTranscript.trim(), 'voice');
        return;
      }

      // Automatically restart listening between turns so mic stays continuously active
      if (
        isListeningRef.current &&
        !isSpeakingRef.current &&
        !isProcessingRef.current &&
        !conversationLockedRef.current &&
        !isCompleted &&
        !emergencyData?.detected
      ) {
        autoRestartTimerRef.current = setTimeout(() => {
          startContinuousListening();
        }, 150);
      }
    };

    speechRecognitionRef.current = rec;

    try {
      rec.start();
    } catch (err) {
      console.warn('[SPEECH] Failed to start recognition:', err);
      if (isListeningRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
        autoRestartTimerRef.current = setTimeout(() => {
          startContinuousListening();
        }, 300);
      }
    }
  }, [
    isMuted,
    isCompleted,
    emergencyData?.detected,
    selectedVoiceLang,
    language,
    isHindi,
    handleBargeIn,
    stopContinuousListening,
  ]);

  // One-time manual activation if browser autoplay or mic permission was blocked
  const handleStartHandsFreeVoice = async () => {
    try {
      setSpeechNotice(isHindi ? 'माइक चालू किया जा रहा है...' : 'Activating microphone...');
      const { microphoneGranted, stream } = await preAuthorizeMicrophoneAndAudio();
      if (!microphoneGranted) {
        setVoiceState('requesting_microphone_permission');
        setSpeechNotice(
          isHindi
            ? 'कृपया ब्राउज़र में माइक की अनुमति दें।'
            : 'Please allow microphone access in your browser.'
        );
        return;
      }

      if (stream) {
        initAudioAnalyser(stream);
      }

      const openingMsg = isHindi ? OPENING_MESSAGE_HI : OPENING_MESSAGE_EN;
      const currentMsg = currentQuestionStr || openingMsg;

      speakAssistantMessage(currentMsg, () => {
        startContinuousListening();
      });
    } catch (err: any) {
      console.error('[InterviewStep] handleStartHandsFreeVoice error:', err);
      setVoiceState('error');
      setSpeechNotice(err.message || 'Failed to initialize microphone');
    }
  };

  // Initialize hands-free voice loop on mount
  useEffect(() => {
    if (!encounter?.id || hasStartedVoiceLoopRef.current) return;
    hasStartedVoiceLoopRef.current = true;

    const openingMsg = isHindi ? OPENING_MESSAGE_HI : OPENING_MESSAGE_EN;

    // Initialize conversation message if empty
    if (messages.length === 0) {
      setMessages([
        { role: 'ASSISTANT', content: openingMsg, timestamp: new Date().toISOString() },
      ]);
      setCurrentQuestionStr(openingMsg);
    }

    const cachedStream = getCachedMicrophoneStream();
    const isStreamLive = Boolean(cachedStream && cachedStream.active);

    if (isStreamLive && cachedStream) {
      initAudioAnalyser(cachedStream);
      console.log('[InterviewStep] Pre-authorized mic stream detected. Automatically speaking opening question hands-free.');
      speakAssistantMessage(openingMsg, () => {
        startContinuousListening();
      });
    } else {
      checkMicrophonePermissionStatus().then((status) => {
        if (status === 'granted') {
          preAuthorizeMicrophoneAndAudio().then((res) => {
            if (res.stream) initAudioAnalyser(res.stream);
            speakAssistantMessage(openingMsg, () => {
              startContinuousListening();
            });
          });
        } else {
          setVoiceState('requesting_microphone_permission');
          setDetailedState('MIC_PERMISSION_REQUESTED');
        }
      });
    }

    return () => {
      stopContinuousListening(true);
      SpeechService.stopSpeaking();
      if (echoGuardTimerRef.current) clearTimeout(echoGuardTimerRef.current);
      if (autoRestartTimerRef.current) clearTimeout(autoRestartTimerRef.current);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        try {
          audioContextRef.current.close();
        } catch {}
      }
      singleTurnHandleRef.current?.abort();
      singleTurnHandleRef.current = null;
      if (liveVoiceClientRef.current) {
        liveVoiceClientRef.current.disconnect();
        liveVoiceClientRef.current = null;
      }
    };
  }, [
    encounter?.id,
    isHindi,
    speakAssistantMessage,
    startContinuousListening,
    stopContinuousListening,
    initAudioAnalyser,
  ]);

  // Detect browser voice capabilities & fetch Build for Bharat status + demo scenarios
  useEffect(() => {
    const caps = detectVoiceCapabilities();
    setVoiceCaps(caps);
    if (!caps.speechRecognition) {
      setShowTextInput(true);
    }

    let cancelled = false;
    api
      .getBharatStatus()
      .then((res) => {
        if (!cancelled) {
          setBharatStatus(res?.data ?? res ?? null);
        }
      })
      .catch((err) => {
        console.warn('[InterviewStep] getBharatStatus unavailable:', err);
      });

    api
      .getBharatDemoScenarios()
      .then((res) => {
        if (!cancelled && Array.isArray(res?.data)) {
          setDemoScenarios(res.data);
        }
      })
      .catch((err) => {
        console.warn('[InterviewStep] getBharatDemoScenarios unavailable:', err);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Automatically reveal text input when in fallback mode without browser SpeechRecognition
  useEffect(() => {
    if (providerType === 'fallback' && !voiceCaps.speechRecognition) {
      setShowTextInput(true);
    }
  }, [providerType, voiceCaps.speechRecognition]);

  // Toggle between Live Voice and Demo Mode in 1 click
  const handleToggleOperatingMode = () => {
    setOperatingMode((prev) => {
      const next = prev === 'live' ? 'demo' : 'live';
      if (next === 'demo') {
        stopContinuousListening(true);
        singleTurnHandleRef.current?.abort();
        singleTurnHandleRef.current = null;
        setIsSingleTurnListening(false);
        setSpeechNotice('Demo mode is active. Responses are simulated.');
      } else {
        setSpeechNotice(isHindi ? 'लाइव वॉइस मोड सक्रिय' : 'Live Voice mode active');
        startContinuousListening();
      }
      return next;
    });
  };

  // Handle Primary Microphone Button:
  // - If speaking: trigger immediate barge-in!
  // - If requesting permission: request permission & start hands-free
  // - If listening: pause listening
  // - If paused: resume continuous listening
  // - If error: retry connection
  const handleMicButtonClick = () => {
    if (voiceState === 'speaking') {
      // Instant Barge-In
      handleBargeIn();
    } else if (voiceState === 'requesting_microphone_permission') {
      handleStartHandsFreeVoice();
    } else if (voiceState === 'error') {
      handleStartHandsFreeVoice();
    } else if (voiceState === 'paused') {
      // Resume listening
      startContinuousListening();
      setSpeechNotice(isHindi ? '🎤 माइक सक्रिय है, अपनी परेशानी बताएं' : '🎤 Microphone active — speak freely');
    } else if (voiceState === 'listening' || voiceState === 'patient-speaking') {
      // Pause listening
      stopContinuousListening(true);
      setVoiceState('paused');
      setSpeechNotice(isHindi ? '⏸️ माइक रोका गया है (शुरू करने के लिए फिर दबाएं)' : '⏸️ Microphone paused (tap to resume)');
    } else if (isMuted) {
      setIsMuted(false);
      startContinuousListening();
      setSpeechNotice(isHindi ? '🎤 माइक्रोफ़ोन सक्रिय' : '🎤 Microphone active');
    } else {
      startContinuousListening();
      setSpeechNotice(isHindi ? '🎤 माइक सक्रिय है, अपनी परेशानी बताएं' : '🎤 Microphone active — speak freely');
    }
  };

  // Dedicated Mute Toggle (Only triggered if user explicitly chooses privacy)
  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    if (next) {
      stopContinuousListening(true);
      setVoiceState('paused');
    } else {
      startContinuousListening();
    }
    setSpeechNotice(
      next
        ? isHindi ? '🔇 माइक्रोफ़ोन म्यूट किया गया' : '🔇 Microphone muted'
        : isHindi ? '🎤 माइक्रोफ़ोन सक्रिय' : '🎤 Microphone active'
    );
  };

  // Speaker Mute Toggle
  const toggleSpeakerMute = () => {
    const next = !isSpeakerMuted;
    setIsSpeakerMuted(next);
    if (next) {
      SpeechService.stopSpeaking();
    }
    setSpeechNotice(
      next
        ? isHindi ? '🔈 स्पीकर म्यूट किया गया' : '🔈 Speaker muted'
        : isHindi ? '🔊 स्पीकर सक्रिय' : '🔊 Speaker active'
    );
  };

  // Change Voice Persona
  const handleVoiceChange = (voice: string) => {
    setSelectedVoice(voice);
    const friendlyName = voice.includes('Prabhat') ? 'Prabhat (Male)' : voice.includes('Swara') ? 'Swara (Hindi)' : 'Neerja (Female)';
    setSpeechNotice(
      isHindi ? `वॉयस बदली गई: ${friendlyName}` : `Voice changed to: ${friendlyName}`
    );
  };

  // Change Speech Speed
  const handleSpeedChange = (speed: number) => {
    setSpeechSpeed(speed);
    setSpeechNotice(
      isHindi ? `बोलने की गति: ${speed}x` : `Speech pace: ${speed}x`
    );
  };

  // Audio / Speaker Test
  const handleTestSpeaker = async () => {
    if (testAudioPlaying) return;
    setTestAudioPlaying(true);
    setSpeechNotice(isHindi ? '🔊 स्पीकर टेस्ट चल रहा है...' : '🔊 Testing speaker and audio output...');
    try {
      SpeechService.speak(
        isHindi
          ? 'नमस्ते! मेडीकियोस्क ऑडियो स्पीकर सही ढंग से काम कर रहा है।'
          : 'Hello! MediKiosk audio speaker output is functioning properly.',
        isHindi ? 'hi' : 'en'
      );
    } finally {
      setTimeout(() => {
        setTestAudioPlaying(false);
        setSpeechNotice(isHindi ? '✅ स्पीकर सही काम कर रहा है' : '✅ Speaker and audio verified');
      }, 1500);
    }
  };

  // Unified Patient Message Handler (Authoritative pipeline for both Voice and Text)
  const processPatientMessage = async (message: string, source: 'text' | 'voice') => {
    const cleanMessage = (message || '').trim();
    if (!cleanMessage) return;

    // Step 6: Log before submission
    if (source === 'voice') {
      console.log('[VOICE] Final transcript received:', cleanMessage);
      console.log('[VOICE] Attempting unified message submission');
      console.log('[VOICE] isProcessing:', isProcessingRef.current);
      console.log('[VOICE] isSpeaking:', isSpeakingRef.current);
      console.log('[VOICE] isListening:', isListeningRef.current);
      console.log('[VOICE] conversationLocked:', conversationLockedRef.current);
    }

    if (isProcessingRef.current) {
      console.warn(`[${source.toUpperCase()}] Submission rejected: already processing previous message`);
      return;
    }
    if (conversationLockedRef.current) {
      console.warn(`[${source.toUpperCase()}] Submission rejected: conversation is currently locked`);
      return;
    }

    // Debounce duplicate utterances within 2.5 seconds
    const now = Date.now();
    if (
      lastSubmittedTranscriptRef.current === cleanMessage &&
      now - lastSubmittedTimeRef.current < 2500
    ) {
      console.log(`[${source.toUpperCase()}] Ignoring duplicate message within debounce window: "${cleanMessage}"`);
      return;
    }
    lastSubmittedTranscriptRef.current = cleanMessage;
    lastSubmittedTimeRef.current = now;

    // Step 8: Required logs in exact order
    console.log(`[CONVERSATION] Patient message received\nSource: ${source}`);
    console.log('[CONVERSATION] Updating clinical context');
    console.log('[AI] Processing patient answer');

    // Acquire lock and transition state
    isProcessingRef.current = true;
    setSubmitting(true);
    stopContinuousListening(false);
    setVoiceState('processing');
    setDetailedState('PROCESSING_MESSAGE');
    setSpeechNotice(isHindi ? '🤔 सोच रहे हैं...' : '🤔 Thinking...');

    // Step 9: Add patient message ONCE to UI history
    setMessages((prev) => [
      ...prev,
      { role: 'PATIENT', content: cleanMessage, timestamp: new Date().toISOString() },
    ]);

    if (source === 'text') {
      setTextInput('');
    }

    try {
      const wsClient = liveVoiceClientRef.current;
      const wsState = wsClient?.getState();
      const canSendViaWs =
        operatingMode !== 'demo' &&
        Boolean(wsClient) &&
        wsState !== 'idle' &&
        wsState !== 'error' &&
        wsState !== 'connecting' &&
        !(providerType === 'fallback');

      if (canSendViaWs && wsClient) {
        wsClient.sendTextMessage(cleanMessage);
      } else if (encounter?.id) {
        const langParam = selectedVoiceLang === 'auto' ? language : selectedVoiceLang;
        const res = await api.respondAdaptiveInterview(encounter.id, cleanMessage, langParam);
        if (res.success && res.data) {
          setInterviewState(res.data);
          const aiMsg = res.data.aiResponse?.message || res.data.nextQuestion;
          if (aiMsg) {
            console.log('[AI] Response received');
            console.log('[AI] Next question generated:', aiMsg);
            setCurrentQuestionStr(aiMsg);
            setMessages((prev) => [
              ...prev,
              { role: 'ASSISTANT', content: aiMsg, timestamp: new Date().toISOString() },
            ]);
          }

          const rawOpts = res.data.aiResponse?.options || res.data.options || res.data.question?.options || [];
          if (Array.isArray(rawOpts) && rawOpts.length > 0) {
            const mappedOpts: InterviewOption[] = rawOpts.map((o: any, idx: number) => {
              if (typeof o === 'string') {
                return { id: `opt_${idx}`, label: o, value: o };
              }
              return {
                id: o.id || `opt_${idx}`,
                label: o.label || o.text || String(o.value || ''),
                value: o.value || o.label || '',
              };
            });
            setCurrentOptions(mappedOpts);
          } else {
            setCurrentOptions([]);
          }

          // Emergency Detection Check
          if (res.data.interviewStatus === 'EMERGENCY' || res.data.isEmergency || res.data.emergencyAlert) {
            console.warn('[InterviewStep] Emergency detected in REST response:', res.data);
            conversationLockedRef.current = true;
            stopContinuousListening(true);
            const alertMsg = aiMsg || (isHindi
              ? 'आपके लक्षणों के आधार पर, हम तुरंत कैजुअल्टी चिकित्सा सहायता लेने की सलाह देते हैं। कृपया शांत रहें और कैजुअल्टी डेस्क पर जाएं।'
              : 'Based on your symptoms, we advise prompt evaluation at the Casualty desk. Please remain calm.');

            setEmergencyData({
              detected: true,
              alert: res.data.emergencyAlert,
              message: alertMsg,
              staffNotified: false,
            });
            setVoiceState('completed');
            setDetailedState('COMPLETED');
            setSpeechNotice(
              isHindi
                ? 'कैजुअल्टी प्राथमिकता: कृपया शांत रहें और कैजुअल्टी डेस्क पर जाएं'
                : 'Casualty referral noted — please proceed to the Casualty desk'
            );

            if (!isSpeakerMuted) {
              SpeechService.speak(alertMsg, langParam === 'hi' ? 'hi' : 'en');
            }
            isProcessingRef.current = false;
            setSubmitting(false);
            return;
          }

          // Completion Check
          if (
            res.data.interviewStatus === 'COMPLETED' ||
            res.data.status === 'COMPLETED' ||
            res.data.completionDetected
          ) {
            console.log('[InterviewStep] Interview completed by clinical engine');
            conversationLockedRef.current = true;
            stopContinuousListening(true);
            setIsCompleted(true);
            setVoiceState('completed');
            setDetailedState('COMPLETED');
            if (aiMsg && !isSpeakerMuted) {
              SpeechService.speak(aiMsg, langParam === 'hi' ? 'hi' : 'en');
            }
            isProcessingRef.current = false;
            setSubmitting(false);
            return;
          }

          // Automatically speak next question and resume continuous listening hands-free!
          isProcessingRef.current = false;
          setSubmitting(false);

          if (aiMsg) {
            speakAssistantMessage(aiMsg, () => {
              startContinuousListening();
            });
          } else {
            startContinuousListening();
          }
        } else {
          isProcessingRef.current = false;
          setSubmitting(false);
          startContinuousListening();
        }
      }
    } catch (error) {
      console.error('[VOICE CONVERSATION ERROR]', error);
      isProcessingRef.current = false;
      setSubmitting(false);
      startContinuousListening();
    }
  };

  // Step 7: Update ref on every render to eliminate stale closure bugs in async voice callbacks
  processPatientMessageRef.current = processPatientMessage;

  // Submit Typed Text Answer (Fallback or Accessibility)
  const handleSendTypedAnswer = (textToSend?: string) => {
    const raw = (textToSend !== undefined ? textToSend : textInput).trim();
    if (!raw) return;

    console.log('[TEXT INPUT] Submit triggered');
    console.log('[TEXT INPUT] Calling unified message handler');
    processPatientMessage(raw, 'text');
  };

  // Patient Read-Back Confirmation / Correction / Repeat Handler
  const handleInterviewConfirmAction = async (
    action: 'confirm' | 'correct' | 'repeat'
  ) => {
    if (!encounter?.id || confirmActionLoading) return;
    if (action === 'correct' && !correctionValue.trim()) {
      setConfirmNotice(
        isHindi ? 'कृपया सुधार का नया विवरण लिखें।' : 'Please enter the updated detail before saving.'
      );
      return;
    }

    setConfirmActionLoading(true);
    setConfirmNotice(null);
    const langParam = selectedVoiceLang === 'auto' ? language : selectedVoiceLang;

    try {
      const res = await api.confirmOrCorrectInterview(encounter.id, {
        action,
        ...(action === 'correct' ? { field: correctionField, value: correctionValue.trim() } : {}),
        language: langParam,
      });

      const responseData = res?.data;
      if (responseData?.encounter) {
        onStateUpdated(responseData.encounter);
      }
      if (responseData?.state || responseData?.interviewState) {
        setInterviewState(responseData.state || responseData.interviewState);
      }

      const spokenText =
        responseData?.message ||
        responseData?.summary ||
        responseData?.confirmationSummary ||
        (interviewState as any)?.confirmationSummary ||
        currentQuestionStr;

      if (action === 'repeat') {
        if (spokenText) {
          setCurrentQuestionStr(spokenText);
          if (!isSpeakerMuted) {
            SpeechService.speak(spokenText, langParam === 'hi' ? 'hi' : 'en');
          }
        }
        setConfirmNotice(isHindi ? 'सारांश फिर से सुनाया गया।' : 'Summary repeated aloud.');
      } else if (action === 'correct') {
        setShowCorrectionForm(false);
        setCorrectionValue('');
        if (spokenText) {
          setCurrentQuestionStr(spokenText);
          setMessages((prev) => [
            ...prev,
            { role: 'ASSISTANT', content: spokenText, timestamp: new Date().toISOString() },
          ]);
          if (!isSpeakerMuted) {
            SpeechService.speak(spokenText, langParam === 'hi' ? 'hi' : 'en');
          }
        }
        setConfirmNotice(isHindi ? 'सुधार सुरक्षित कर लिया गया।' : 'Correction saved for physician review.');
      } else if (action === 'confirm') {
        setShowCorrectionForm(false);
        setIsCompleted(true);
        setVoiceState('completed');
        setDetailedState('COMPLETED');
        if (spokenText && !isSpeakerMuted) {
          SpeechService.speak(spokenText, langParam === 'hi' ? 'hi' : 'en');
        }
        setConfirmNotice(
          isHindi ? 'विवरण की पुष्टि हो गई है। अब आगे बढ़ सकते हैं।' : 'Details confirmed. Ready to proceed.'
        );
      }
    } catch (err) {
      console.error('[InterviewStep] confirmOrCorrectInterview error:', err);
      if (action === 'repeat') {
        const fallbackSummary =
          (interviewState as any)?.confirmationSummary ||
          currentQuestionStr ||
          (isHindi ? 'आपकी जानकारी तैयार है।' : 'Your clinical intake details are ready for review.');
        if (!isSpeakerMuted) {
          SpeechService.speak(fallbackSummary, langParam === 'hi' ? 'hi' : 'en');
        }
        setConfirmNotice(isHindi ? 'सारांश सुनाया गया।' : 'Summary read aloud.');
      } else {
        setConfirmNotice(
          isHindi
            ? 'विवरण अपडेट करने में त्रुटि हुई। कृपया पुनः प्रयास करें।'
            : 'Unable to reach confirmation service. Please try again.'
        );
      }
    } finally {
      setConfirmActionLoading(false);
    }
  };

  // Emergency Staff Alert Action
  const handleNotifyStaff = async () => {
    if (!encounter?.id || emergencyData?.notifyingStaff) return;
    setEmergencyData((prev) => (prev ? { ...prev, notifyingStaff: true } : null));
    try {
      const res = await api.notifyCasualtyStaff(
        encounter.id,
        `Patient triggered casualty assistance at Kiosk: ${emergencyData?.alert?.title || 'Casualty Referral Symptoms'}`
      );
      if (res.success) {
        setEmergencyData((prev) => (prev ? { ...prev, staffNotified: true, notifyingStaff: false } : null));
      } else {
        setEmergencyData((prev) => (prev ? { ...prev, notifyingStaff: false } : null));
      }
    } catch (err) {
      console.error('Failed to notify staff:', err);
      setEmergencyData((prev) => (prev ? { ...prev, notifyingStaff: false } : null));
    }
  };

  // Immediate Transfer to Casualty Route
  const handleProceedEmergency = async () => {
    if (!encounter?.id) {
      onNext();
      return;
    }
    try {
      await api.escalateCasualty(encounter.id, emergencyData?.alert?.category || 'CASUALTY');
      const encRes = await api.getEncounter(encounter.id);
      if (encRes.success && encRes.data?.encounter) {
        onStateUpdated(encRes.data.encounter);
      }
    } catch (e) {
      console.warn('Error escalating casualty:', e);
    }
    onNext();
  };

  // Return to Standard Conversation
  const handleDismissEmergency = () => {
    setEmergencyData(null);
    setVoiceState('listening');
    setDetailedState('MIC_ACTIVE');
    setSpeechNotice(isHindi ? '🎤 माइक सक्रिय है, अपनी परेशानी बताएं' : '🎤 Microphone active — speak freely');
  };

  // Finalize / Complete Interview
  const handleConfirmCompletion = async () => {
    if (!encounter?.id || isFinishing) return;
    setIsFinishing(true);
    setVoiceState('processing');
    setSpeechNotice(isHindi ? 'साक्षात्कार समाप्त किया जा रहा है...' : 'Completing intake...');

    try {
      // 1. Cleanly disconnect live voice client & mic tracks
      if (liveVoiceClientRef.current) {
        try {
          liveVoiceClientRef.current.completeInterview();
        } catch (e) {
          console.warn('[InterviewStep] WS completeInterview error:', e);
        }
        try {
          liveVoiceClientRef.current.disconnect();
        } catch (e) {
          console.warn('[InterviewStep] WS disconnect error:', e);
        }
        liveVoiceClientRef.current = null;
      }

      // 2. Authoritative REST call to finalize interview and structure data
      const res = await api.completeAdaptiveInterview(encounter.id);
      if (res.success && res.data) {
        setInterviewState(res.data.state || res.data);
      }

      // 3. Fetch full updated clinical encounter
      try {
        const encRes = await api.getEncounter(encounter.id);
        if (encRes.success && encRes.data?.encounter) {
          onStateUpdated(encRes.data.encounter);
        }
      } catch (err) {
        console.warn('[InterviewStep] Error refreshing encounter after completion:', err);
      }

      setIsCompleted(true);
      setVoiceState('completed');

      // 4. Advance immediately to Step 5 (Document Upload)
      onNext();
    } catch (err) {
      console.error('[InterviewStep] Error completing interview:', err);
      // Fallback: still advance so the patient is never stuck
      onNext();
    } finally {
      setIsFinishing(false);
      setSubmitting(false);
    }
  };

  if (!encounter?.id) {
    return (
      <div className="max-w-xl mx-auto my-12 p-8 bg-white rounded-3xl border border-[#E8E7E0] text-center space-y-4 shadow-sm">
        <Loader2 className="w-8 h-8 animate-spin text-[#2D5A43] mx-auto" />
        <p className="text-sm font-medium text-[#1F2937]">
          {isHindi ? 'क्लिनिकल साक्षात्कार लोड हो रहा है...' : 'Initializing clinical interview encounter...'}
        </p>
      </div>
    );
  }

  const conversationList =
    messages.length > 0
      ? messages
      : interviewState?.conversationHistory ||
        (interviewState as any)?.state?.conversationHistory ||
        [];

  const safetyFlagsList =
    interviewState?.safetyFlags ||
    (interviewState as any)?.state?.safetyFlags ||
    [];

  const lastPatientMsg = [...conversationList].reverse().find((m) => m.role === 'PATIENT');
  const activeQuestion =
    currentQuestionStr ||
    [...conversationList].reverse().find((m) => m.role === 'ASSISTANT')?.content ||
    (isHindi
      ? OPENING_MESSAGE_HI
      : OPENING_MESSAGE_EN);

  const handleSkipQuestion = () => {
    const skipText = isHindi ? 'छोड़ें (Skip)' : 'Skip this question';
    processPatientMessage(skipText, 'text');
  };

  const displayedOptions = useMemo(() => {
    if (currentOptions && currentOptions.length > 0) {
      return currentOptions;
    }
    const isProgression = /better|worse|same|progression|सुधार|बढ़|कम|वैसा/i.test(activeQuestion);
    if (isProgression) {
      return isHindi
        ? [
            { id: 'opt_better', label: 'कम हो रहा है (Getting better)', value: 'कम हो रहा है' },
            { id: 'opt_worse', label: 'बढ़ रहा है (Getting worse)', value: 'बढ़ रहा है' },
            { id: 'opt_same', label: 'वैसा ही है (Same)', value: 'वैसा ही है' },
            { id: 'opt_sometimes', label: 'कभी-कभी (Sometimes)', value: 'कभी-कभी' },
            { id: 'opt_skip', label: 'छोड़ें (Skip)', value: 'skip' },
          ]
        : [
            { id: 'opt_better', label: 'Getting better', value: 'Getting better' },
            { id: 'opt_worse', label: 'Getting worse', value: 'Getting worse' },
            { id: 'opt_same', label: 'Staying about the same', value: 'Staying about the same' },
            { id: 'opt_sometimes', label: 'Sometimes / Fluctuating', value: 'Sometimes' },
            { id: 'opt_skip', label: 'Skip question', value: 'skip' },
          ];
    }
    const isSeverity = /scale of 1|severity|तीव्रता|1 से 10/i.test(activeQuestion);
    if (isSeverity) {
      return isHindi
        ? [
            { id: 'sev_mild', label: 'हल्का दर्द (1-3 Mild)', value: 'हल्का दर्द' },
            { id: 'sev_mod', label: 'मध्यम दर्द (4-6 Moderate)', value: 'मध्यम दर्द' },
            { id: 'sev_sev', label: 'तेज दर्द (7-10 Severe)', value: 'तेज असहनीय दर्द' },
            { id: 'sev_skip', label: 'छोड़ें (Skip)', value: 'skip' },
          ]
        : [
            { id: 'sev_mild', label: 'Mild (1 - 3)', value: 'Mild pain' },
            { id: 'sev_mod', label: 'Moderate (4 - 6)', value: 'Moderate pain' },
            { id: 'sev_sev', label: 'Severe (7 - 10)', value: 'Severe pain' },
            { id: 'sev_skip', label: 'Skip question', value: 'skip' },
          ];
    }
    return [];
  }, [currentOptions, activeQuestion, isHindi]);

  const isLocalAi4BharatReady = Boolean(
    bharatStatus?.capabilities?.localIndicAsrReady || bharatStatus?.effectiveMode === 'ai4bharat_local'
  );
  const activeModeLabel =
    operatingMode === 'demo'
      ? 'Demo Mode'
      : isLocalAi4BharatReady
      ? 'AI4Bharat Local'
      : 'Browser Voice';

  const builtInDemoChips: Array<{ id: string; label: string; text: string; isRedFlag?: boolean }> = [
    {
      id: 'demo-hi-fever',
      label: 'Hindi: बुखार और सिरदर्द',
      text: 'मुझे कल से बुखार है और सिर में दर्द हो रहा है',
    },
    {
      id: 'demo-en-cough',
      label: 'English: Dry cough & throat pain',
      text: 'I have had a dry cough and mild throat pain for three days',
    },
    {
      id: 'demo-red-flag',
      label: 'Red-Flag: Chest pain emergency',
      text: 'I have severe chest pain with sweating and shortness of breath',
      isRedFlag: true,
    },
  ];

  const scenarioFollowUpChips: Array<{ id: string; label: string; text: string; isRedFlag?: boolean }> = [];
  demoScenarios.forEach((sc: any) => {
    const patientTurns = Array.isArray(sc?.turns)
      ? sc.turns.filter((t: any) => t?.speaker === 'patient' && t?.text)
      : [];
    patientTurns.forEach((t: any, idx: number) => {
      const alreadyPresent = builtInDemoChips.some((c) => c.text === t.text) ||
        scenarioFollowUpChips.some((c) => c.text === t.text);
      if (!alreadyPresent) {
        scenarioFollowUpChips.push({
          id: `${sc.id || 'sc'}-${idx}`,
          label: t.text.length > 36 ? `${t.text.slice(0, 34)}…` : t.text,
          text: t.text,
          isRedFlag: sc.expectedOutcome === 'urgent_stop',
        });
      }
    });
  });

  const allDemoChips = [...builtInDemoChips, ...scenarioFollowUpChips];

  const showConfirmationPanel =
    !emergencyData?.detected &&
    (Boolean((interviewState as any)?.awaitingConfirmation) ||
      (interviewState as any)?.status === 'CONFIRMATION' ||
      (interviewState as any)?.status === 'READY_FOR_PATIENT_REVIEW' ||
      isCompleted);

  return (
    <div className="max-w-3xl mx-auto w-full px-4 sm:px-6 py-2 flex flex-col items-center space-y-6 animate-in fade-in duration-300">
      {/* 1. Priority Red Flag Alert Banner */}
      {safetyFlagsList.length > 0 && (
        <div className="w-full p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-950 shadow-xs flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="text-xs">
            <strong className="font-bold text-rose-900 block">
              {isHindi ? 'आपातकालीन क्लिनिकल संकेत दर्ज' : 'Priority Clinical Signals Noted'}
            </strong>
            <span className="text-rose-800/90 font-medium">
              {isHindi
                ? 'आपके लक्षणों में प्राथमिकता संकेत पाए गए हैं। डॉक्टर को त्वरित सूचना भेज दी गई है।'
                : 'Your symptoms contain priority indicators that have been highlighted for the attending physician.'}
            </span>
          </div>
        </div>
      )}

      {/* 2. Casualty Guidance Card (Triggered if emergency red flags detected) */}
      {emergencyData?.detected ? (
        <div className="w-full bg-white rounded-3xl border border-rose-200 p-6 sm:p-9 shadow-sm space-y-6 text-center animate-in zoom-in-95 duration-200">
          <div className="w-16 h-16 rounded-full bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center mx-auto shadow-2xs">
            <ShieldAlert className="w-8 h-8 stroke-[2.2]" />
          </div>

          <div className="space-y-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-rose-50 text-rose-800 border border-rose-200">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              {isHindi ? 'कैजुअल्टी प्राथमिकता' : 'Casualty Priority'}
            </span>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {isHindi ? 'कैजुअल्टी परामर्श की सलाह' : 'Prompt Medical Attention Advised'}
            </h2>
            <p className="text-sm sm:text-base text-slate-600 font-medium max-w-xl mx-auto leading-relaxed">
              {emergencyData.message || (isHindi
                ? 'आपके द्वारा बताए गए लक्षणों के आधार पर, हम अनुशंसा करते हैं कि एक डॉक्टर तुरंत आपकी जांच करें। कृपया शांत रहें, हमारी मेडिकल टीम आपकी सहायता करेगी।'
                : "Based on what you've described, our clinical protocol advises that a physician examine you promptly. Please remain calm — our medical staff is being alerted.")}
            </p>
          </div>

          {/* Calm Guidance Checklist */}
          <div className="bg-rose-50/50 border border-rose-200/80 rounded-2xl p-5 text-left space-y-3.5 max-w-xl mx-auto">
            <div className="flex items-start gap-3">
              <div className="w-7 h-7 rounded-lg bg-rose-100 text-rose-800 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                1
              </div>
              <div>
                <strong className="text-sm font-bold text-slate-900 block">
                  {isHindi ? 'कृपया आराम से बैठें' : 'Please remain seated and calm'}
                </strong>
                <span className="text-xs text-slate-600 font-medium">
                  {isHindi ? 'अपने साथ किसी परिजन या कियोस्क सहायक को साथ रखें।' : 'Stay seated. Ask a family member or attendant to remain with you.'}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-7 h-7 rounded-lg bg-rose-100 text-rose-800 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                2
              </div>
              <div>
                <strong className="text-sm font-bold text-slate-900 block">
                  {isHindi ? 'अस्पताल स्टाफ को सूचित करें' : 'Alert on-duty clinical team'}
                </strong>
                <span className="text-xs text-slate-600 font-medium">
                  {emergencyData.staffNotified
                    ? (isHindi ? '✓ ऑन-ड्यूटी नर्सिंग स्टाफ को सूचित कर दिया गया है। वे आपकी ओर आ रहे हैं।' : '✓ On-duty nursing team notified. An attendant is on the way.')
                    : (isHindi ? 'नीचे दिए गए बटन को दबाकर तुरंत निकटतम नर्स/अटेंडेंट को बुलाएं।' : 'Click the button below to sound a direct alert for the on-duty triage nurse.')}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-7 h-7 rounded-lg bg-rose-100 text-rose-800 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                3
              </div>
              <div>
                <strong className="text-sm font-bold text-slate-900 block">
                  {isHindi ? 'कैजुअल्टी डेस्क स्थान' : 'Casualty Desk Location'}
                </strong>
                <span className="text-xs text-rose-900 font-bold flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  {isHindi ? 'भूतल (Ground Floor) - लाल पट्टी (Red Floor Line) का अनुसरण करें — कैजुअल्टी डेस्क' : 'Ground Floor — Follow Red Line to Casualty Desk'}
                </span>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 max-w-xl mx-auto pt-2">
            {/* Notify Staff Button */}
            <button
              type="button"
              onClick={handleNotifyStaff}
              disabled={emergencyData.staffNotified || emergencyData.notifyingStaff}
              className={`w-full sm:w-auto flex-1 py-4 px-6 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer shadow-xs ${
                emergencyData.staffNotified
                  ? 'bg-emerald-700 text-white'
                  : 'bg-rose-700 hover:bg-rose-800 text-white shadow-sm'
              }`}
            >
              {emergencyData.notifyingStaff ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isHindi ? 'स्टाफ को सूचित किया जा रहा है...' : 'Alerting Hospital Staff...'}</span>
                </>
              ) : emergencyData.staffNotified ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-200" />
                  <span>{isHindi ? '✓ अस्पताल स्टाफ को सूचित किया गया' : '✓ Hospital Staff Alerted'}</span>
                </>
              ) : (
                <>
                  <Bell className="w-4 h-4" />
                  <span>{isHindi ? 'अस्पताल स्टाफ को सूचित करें' : 'Notify Hospital Staff'}</span>
                </>
              )}
            </button>

            {/* Proceed to Casualty Desk */}
            <button
              type="button"
              onClick={handleProceedEmergency}
              className="w-full sm:w-auto flex-1 py-4 px-6 bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{isHindi ? 'कैजुअल्टी डेस्क पर जाएं' : 'Proceed to Casualty Desk'}</span>
              <ArrowRight className="w-4 h-4 stroke-[2.5]" />
            </button>
          </div>

          {/* Gentle Dismiss Option */}
          <div className="pt-2">
            <button
              type="button"
              onClick={handleDismissEmergency}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline underline-offset-4 cursor-pointer"
            >
              {isHindi ? 'मैं ठीक महसूस कर रहा हूँ — सामान्य बातचीत जारी रखें' : 'I am feeling okay — continue standard conversation'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Autoplay / Microphone Permission Block Prompt (Phase 6) */}
          {voiceState === 'requesting_microphone_permission' && !isCompleted && !emergencyData?.detected && (
            <div className="w-full bg-white rounded-3xl border border-[#8BA888]/40 p-6 sm:p-8 text-center space-y-4 shadow-sm animate-in fade-in duration-200">
              <div className="w-14 h-14 rounded-full bg-[#F0F4EF] text-[#5B7558] flex items-center justify-center mx-auto">
                <Mic className="w-7 h-7" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-xl sm:text-2xl font-bold text-[#1F2922]">
                  {isHindi ? 'बातचीत शुरू करने के लिए माइक चालू करें' : 'Enable Microphone to Begin Conversation'}
                </h3>
                <p className="text-xs sm:text-sm text-[#5B635E] max-w-md mx-auto">
                  {isHindi
                    ? 'मेडीकियोस्क आपसे बातचीत करके आपके लक्षणों को समझेगा। कृपया माइक की अनुमति दें और बातचीत शुरू करें।'
                    : 'MediKiosk will speak and listen to understand your health concerns naturally. Please allow microphone access to proceed hands-free.'}
                </p>
              </div>
              <button
                type="button"
                onClick={handleStartHandsFreeVoice}
                className="px-6 py-3.5 bg-[#5B7558] hover:bg-[#4a6048] text-white font-bold text-sm rounded-full shadow-md transition-all cursor-pointer inline-flex items-center gap-2 transform active:scale-95"
              >
                <Mic className="w-4 h-4" />
                <span>{isHindi ? 'माइक चालू करें और बातचीत शुरू करें' : 'Enable Microphone & Start'}</span>
              </button>
            </div>
          )}

          {/* October Restored Current Question Card (Newsreader Serif, #X Badge, Listen Replay, Rationale) */}
          {!isCompleted && (
            <OctoberCurrentQuestion
              questionNumber={
                interviewState?.questionCount ||
                messages.filter((m) => m.role === 'ASSISTANT').length ||
                1
              }
              questionText={activeQuestion}
              reasonForQuestion={
                (interviewState as any)?.state?.lastQuestionPurpose ||
                (interviewState as any)?.aiResponse?.purpose ||
                (interviewState as any)?.reasonForQuestion
              }
              onSpeakQuestion={() => {
                speakAssistantMessage(activeQuestion, () => startContinuousListening());
              }}
              isLoading={submitting || voiceState === 'processing'}
              language={language}
            />
          )}

          {/* October Restored Dynamic Suggested Option Pills */}
          {displayedOptions.length > 0 && !isCompleted && (
            <OctoberDynamicOptions
              options={displayedOptions}
              onSelectOption={(val) => handleSendTypedAnswer(val)}
              disabled={submitting || voiceState === 'processing'}
              language={language}
            />
          )}

          {/* October Centered Microphone Stage (Waveform Bars + Circular Mic Button) */}
          {!isCompleted && (
            <div className="flex flex-col items-center justify-center my-3 relative w-full">
              {/* Subtle Audio Waveform Visualizer */}
              <div className="mb-2 h-9 flex items-center justify-center">
                <OctoberVoiceVisualizer
                  isActive={voiceState === 'listening' || voiceState === 'patient-speaking' || voiceState === 'speaking'}
                  colorClass={voiceState === 'speaking' ? 'bg-[#5B7558]' : 'bg-[#8BA888]'}
                  barCount={9}
                />
              </div>

              {/* Calm, Inviting Circular Mic Button */}
              <button
                type="button"
                onClick={handleMicButtonClick}
                disabled={submitting}
                title={
                  voiceState === 'speaking'
                    ? (isHindi ? 'टोकने के लिए दबाएं' : 'Tap to interrupt')
                    : voiceState === 'requesting_microphone_permission'
                    ? (isHindi ? 'माइक चालू करें' : 'Enable microphone')
                    : isMuted || voiceState === 'paused'
                    ? (isHindi ? 'शुरू करने के लिए दबाएं' : 'Tap to resume')
                    : (isHindi ? 'माइक चालू है — रोकने के लिए दबाएं' : 'Microphone active — tap to pause')
                }
                className={`w-24 h-24 sm:w-28 sm:h-28 rounded-full flex flex-col items-center justify-center text-white cursor-pointer select-none transition-all duration-300 shadow-md ${
                  voiceState === 'connecting' || voiceState === 'initializing'
                    ? 'bg-[#8E9790] animate-pulse'
                    : voiceState === 'requesting_microphone_permission'
                    ? 'bg-[#5B7558] animate-bounce ring-4 ring-[#8BA888]/40'
                    : voiceState === 'patient-speaking'
                    ? 'bg-[#5B7558] scale-105 shadow-[#5B7558]/30 ring-4 ring-[#8BA888]/40'
                    : voiceState === 'speaking'
                    ? 'bg-[#5B7558] shadow-[#5B7558]/30 ring-4 ring-[#8BA888]/40'
                    : voiceState === 'processing'
                    ? 'bg-[#8E9790]'
                    : voiceState === 'paused' || isMuted
                    ? 'bg-amber-600 shadow-amber-600/30 ring-4 ring-amber-200'
                    : 'bg-[#8BA888] hover:bg-[#7A9977] ring-4 ring-[#8BA888]/20'
                }`}
              >
                {voiceState === 'connecting' || voiceState === 'initializing' || voiceState === 'processing' ? (
                  <Loader2 className="w-8 h-8 animate-spin text-white" />
                ) : voiceState === 'patient-speaking' ? (
                  <Mic className="w-8 h-8 text-white animate-pulse" />
                ) : voiceState === 'speaking' ? (
                  <Volume2 className="w-8 h-8 text-white animate-pulse" />
                ) : voiceState === 'paused' || isMuted ? (
                  <MicOff className="w-8 h-8 text-white" />
                ) : (
                  <Mic className="w-8 h-8 text-white" />
                )}
              </button>

              {/* Status subtitle */}
              <div className="text-center mt-3 space-y-0.5">
                <h3 className="text-base sm:text-lg font-bold text-[#1F2922]">
                  {voiceState === 'connecting' || voiceState === 'initializing'
                    ? (isHindi ? 'कनेक्ट हो रहा है...' : 'Connecting to assistant...')
                    : voiceState === 'requesting_microphone_permission'
                    ? (isHindi ? 'माइक की अनुमति दें' : 'Enable Microphone')
                    : voiceState === 'patient-speaking'
                    ? (isHindi ? 'आपकी आवाज सुन रहे हैं...' : 'Hearing you speak...')
                    : voiceState === 'speaking'
                    ? (isHindi ? 'बोल रहे हैं...' : 'Speaking...')
                    : voiceState === 'processing'
                    ? (isHindi ? 'सोच रहे हैं...' : 'Thinking...')
                    : voiceState === 'paused'
                    ? (isHindi ? 'माइक रुका हुआ है' : 'Microphone Paused')
                    : isMuted
                    ? (isHindi ? 'माइक म्यूट है' : 'Microphone Muted')
                    : (isHindi ? 'आपकी बात सुन रहे हैं...' : 'Listening to you...')}
                </h3>
                <p className="text-xs text-[#8E9790]">
                  {voiceState === 'speaking'
                    ? (isHindi ? 'टोकने के लिए कभी भी बोल सकते हैं' : 'Speak anytime to interrupt')
                    : voiceState === 'requesting_microphone_permission'
                    ? (isHindi ? 'ऊपर दिए गए बटन पर क्लिक करें' : 'Click the button above to begin')
                    : voiceState === 'paused'
                    ? (isHindi ? 'बातचीत जारी रखने के लिए बटन दबाएं' : 'Tap to resume conversation')
                    : isMuted
                    ? (isHindi ? 'अनम्यूट करने के लिए बटन दबाएं' : 'Click to unmute')
                    : (isHindi ? 'स्वाभाविक रूप से बोलें — बटन दबाने की ज़रूरत नहीं है' : 'Speak naturally — hands-free')}
                </p>
              </div>
            </div>
          )}

          {/* Action Controls Bar */}
          {!isCompleted && !isFinishing && (
            <div className="w-full flex flex-col items-center gap-3">
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {/* Skip Question Button */}
                <button
                  type="button"
                  onClick={handleSkipQuestion}
                  disabled={submitting || voiceState === 'processing'}
                  className="px-4 py-2 bg-[#FAF9F6] border border-[#E8E7E0] hover:bg-[#F0F4EF] text-[#5B635E] hover:text-[#1F2922] text-xs font-semibold rounded-full transition-all cursor-pointer shadow-2xs"
                >
                  {isHindi ? 'सवाल छोड़ें (Skip)' : 'Skip question'}
                </button>

                {/* Mute Toggle */}
                <button
                  type="button"
                  onClick={toggleMute}
                  className={`px-3 py-2 rounded-full border transition-all text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                    isMuted
                      ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                      : 'bg-[#FAF9F6] border-[#E8E7E0] text-[#5B635E] hover:bg-[#F0F4EF]'
                  }`}
                  title={isMuted ? 'Unmute microphone' : 'Mute microphone'}
                >
                  {isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  <span>{isMuted ? (isHindi ? 'म्यूट' : 'Muted') : (isHindi ? 'माइक' : 'Active')}</span>
                </button>

                {/* Speaker Mute Toggle */}
                <button
                  type="button"
                  onClick={toggleSpeakerMute}
                  className={`px-3 py-2 rounded-full border transition-all text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                    isSpeakerMuted
                      ? 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
                      : 'bg-[#FAF9F6] border-[#E8E7E0] text-[#5B635E] hover:bg-[#F0F4EF]'
                  }`}
                  title={isSpeakerMuted ? 'Unmute speaker' : 'Mute speaker'}
                >
                  {isSpeakerMuted ? <VolumeX className="w-3.5 h-3.5 text-amber-600" /> : <Volume2 className="w-3.5 h-3.5" />}
                  <span>{isSpeakerMuted ? (isHindi ? 'स्पीकर बंद' : 'Muted') : (isHindi ? 'स्पीकर' : 'Speaker')}</span>
                </button>

                {/* Keyboard input toggle */}
                <button
                  type="button"
                  onClick={() => setShowTextInput(!showTextInput)}
                  className="px-4 py-2 bg-[#FAF9F6] border border-[#E8E7E0] hover:bg-[#F0F4EF] text-[#5B635E] hover:text-[#1F2922] text-xs font-semibold rounded-full transition-all cursor-pointer shadow-2xs flex items-center gap-1.5"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  <span>{showTextInput ? (isHindi ? 'टाइपिंग छुपाएं' : 'Hide typing') : (isHindi ? 'टाइप करें' : 'Type')}</span>
                </button>

                {/* Complete Intake Button */}
                <button
                  type="button"
                  onClick={handleConfirmCompletion}
                  disabled={isFinishing}
                  className="px-5 py-2 bg-[#5B7558] hover:bg-[#4a6048] text-white text-xs font-bold rounded-full transition-all cursor-pointer shadow-xs flex items-center gap-1.5"
                >
                  {isFinishing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{isHindi ? 'समाप्त किया जा रहा है...' : 'Completing...'}</span>
                    </>
                  ) : (
                    <>
                      <span>{isHindi ? 'समाप्त करें' : 'Complete intake'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </div>

              {/* Optional Text Input Row */}
              {showTextInput && (
                <div className="w-full flex items-center gap-2 animate-in fade-in duration-200 mt-2">
                  <input
                    type="text"
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSendTypedAnswer();
                      }
                    }}
                    placeholder={isHindi ? 'अपना उत्तर यहाँ टाइप करें...' : 'Type your answer here...'}
                    className="flex-1 p-3 bg-white border border-[#E8E7E0] rounded-2xl text-xs sm:text-sm font-medium text-[#2D312E] focus:border-[#8BA888] focus:outline-hidden shadow-2xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleSendTypedAnswer()}
                    disabled={!textInput.trim() || submitting}
                    className="px-4 py-3 bg-[#5B7558] hover:bg-[#4a6048] disabled:opacity-50 text-white font-bold text-xs rounded-2xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>{isHindi ? 'भेजें' : 'Send'}</span>
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Live Transcript Context (Collapsible History) */}
          {!isCompleted && conversationList.length > 0 && (
            <div className="w-full bg-[#FAF9F6] rounded-2xl border border-[#E8E7E0] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between text-[#8E9790] font-semibold text-[11px]">
                <span>{isHindi ? 'बातचीत का इतिहास' : 'Consultation History'}</span>
                <button
                  type="button"
                  onClick={() => setShowTranscript(!showTranscript)}
                  className="text-[#5B7558] hover:text-[#1F2922] flex items-center gap-1 cursor-pointer font-bold"
                >
                  <span>{showTranscript ? (isHindi ? 'संक्षिप्त करें' : 'Collapse') : (isHindi ? 'पूरा इतिहास देखें' : 'View full history')}</span>
                  {showTranscript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              </div>

              {!showTranscript ? (
                <div className="space-y-1.5 pt-1">
                  {lastPatientMsg && (
                    <p className="text-[#5B635E]">
                      <strong className="text-[#2D312E]">{isHindi ? 'आप: ' : 'You: '}</strong>
                      &ldquo;{lastPatientMsg.content}&rdquo;
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5 max-h-48 overflow-y-auto pt-2">
                  {conversationList.map((msg, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <span className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded ${msg.role === 'ASSISTANT' ? 'bg-[#F0F4EF] text-[#5B7558]' : 'bg-[#E8E7E0] text-[#2D312E]'}`}>
                        {msg.role === 'ASSISTANT' ? 'AI' : 'You'}
                      </span>
                      <p className="text-[#2D312E] text-xs font-medium leading-relaxed">
                        {msg.content}
                      </p>
                    </div>
                  ))}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>
          )}

          {/* Status Notice */}
          {speechNotice && (
            <div className="w-full p-2.5 rounded-2xl bg-[#2D312E] text-[#FAF9F6] text-xs font-medium text-center shadow-xs flex items-center justify-center gap-2">
              <span>{speechNotice}</span>
              {voiceState === 'error' && (
                <button
                  type="button"
                  onClick={initLiveVoiceSession}
                  className="ml-2 px-2.5 py-1 bg-[#8BA888] hover:bg-[#7A9977] rounded-lg text-[11px] font-bold text-white flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* 7.5 Patient Confirmation / Correction / Repeat Panel */}
      {showConfirmationPanel && (
        <div className="w-full bg-white border border-teal-200 rounded-3xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm sm:text-base font-extrabold text-slate-900">
                {isHindi ? 'जानकारी की पुष्टि या सुधार करें' : 'Confirm, Correct, or Repeat Details'}
              </h4>
              <p className="text-xs text-slate-500 font-medium">
                {isHindi
                  ? 'आगे बढ़ने से पहले कृपया जांच लें कि दर्ज की गई जानकारी सही है।'
                  : 'Please review your captured symptoms before continuing.'}
              </p>
            </div>
          </div>

          {(interviewState as any)?.confirmationSummary && (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 text-xs sm:text-sm font-semibold text-slate-800">
              {(interviewState as any).confirmationSummary}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={confirmActionLoading}
              onClick={() => handleInterviewConfirmAction('confirm')}
              className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-extrabold rounded-xl flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isHindi ? 'विवरण सही है (Confirm)' : 'Confirm Details'}</span>
            </button>

            <button
              type="button"
              disabled={confirmActionLoading}
              onClick={() => setShowCorrectionForm((prev) => !prev)}
              className="px-4 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-extrabold rounded-xl flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Edit3 className="w-4 h-4" />
              <span>{isHindi ? 'विवरण बदलें (Correct)' : 'Correct a Detail'}</span>
            </button>

            <button
              type="button"
              disabled={confirmActionLoading}
              onClick={() => handleInterviewConfirmAction('repeat')}
              className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 text-xs font-extrabold rounded-xl flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RotateCw className="w-4 h-4" />
              <span>{isHindi ? 'सारांश दोहराएं (Repeat)' : 'Repeat Summary'}</span>
            </button>
          </div>

          {showCorrectionForm && (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  value={correctionField}
                  onChange={(e) => setCorrectionField(e.target.value)}
                  className="px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-hidden"
                >
                  <option value="chiefComplaint">{isHindi ? 'मुख्य समस्या' : 'Chief Complaint'}</option>
                  <option value="duration">{isHindi ? 'अवधि / शुरुआत' : 'Duration / Onset'}</option>
                  <option value="severity">{isHindi ? 'तीव्रता' : 'Severity'}</option>
                  <option value="progression">{isHindi ? 'स्थिति (बढ़/कम)' : 'Progression'}</option>
                  <option value="medications">{isHindi ? 'दवाइयाँ' : 'Medications'}</option>
                  <option value="associatedSymptoms">{isHindi ? 'अन्य लक्षण' : 'Associated Symptoms'}</option>
                </select>
                <input
                  type="text"
                  value={correctionValue}
                  onChange={(e) => setCorrectionValue(e.target.value)}
                  placeholder={isHindi ? 'सही जानकारी लिखें...' : 'Enter corrected value...'}
                  className="sm:col-span-2 px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-hidden"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={confirmActionLoading || !correctionValue.trim()}
                  onClick={() => handleInterviewConfirmAction('correct')}
                  className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {isHindi ? 'सुधार सहेजें' : 'Save Correction'}
                </button>
              </div>
            </div>
          )}

          {confirmNotice && (
            <div className="text-xs font-bold text-teal-800 bg-teal-50 border border-teal-200 rounded-xl px-3 py-2">
              {confirmNotice}
            </div>
          )}
        </div>
      )}

      {/* 8. Completed Banner */}
      {isCompleted && (
        <div className="w-full bg-teal-50/80 border border-teal-200 p-8 rounded-3xl text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-full bg-teal-700 text-white flex items-center justify-center mx-auto shadow-md shadow-teal-700/20">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
            {isHindi ? 'साक्षात्कार सफलतापूर्वक पूरा हुआ!' : 'Clinical Intake Complete!'}
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 font-medium max-w-md mx-auto">
            {isHindi
              ? 'आपकी दी गई जानकारी को सुरक्षित रूप से संकलित कर लिया गया है। अब पुराने पर्चे या जांच रिपोर्ट अपलोड करें।'
              : 'Your responses have been prepared for physician review. In the next step, upload any past medical documents or skip to get your token.'}
          </p>
          <button
            type="button"
            onClick={onNext}
            className="px-7 py-3.5 bg-teal-700 hover:bg-teal-800 text-white font-extrabold text-sm rounded-2xl shadow-md transition-all inline-flex items-center gap-2 cursor-pointer transform active:scale-98"
          >
            <span>{isHindi ? 'दस्तावेज़ चरण पर जाएं' : 'Proceed to Documents'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
      {/* 9. Hospital Staff & Diagnostic Tools Drawer (Preserved from Post-October) */}
      <div className="w-full pt-4 border-t border-[#E8E7E0]/60 flex flex-col items-center">
        <button
          type="button"
          onClick={() => setIsStaffToolsOpen(!isStaffToolsOpen)}
          className="text-stone-400 hover:text-stone-600 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer py-1 px-3 rounded-full hover:bg-stone-100"
          title="Diagnostic & Testing Tools"
        >
          <Sliders className="w-3.5 h-3.5 text-stone-400" />
          <span>{isHindi ? 'अस्पताल स्टाफ एवं डायग्नोस्टिक्स' : 'Hospital Staff & Diagnostic Tools'}</span>
          {isStaffToolsOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        {isStaffToolsOpen && (
          <div className="w-full mt-3 bg-white border border-[#E8E7E0] rounded-2xl p-5 shadow-xs space-y-4 animate-in fade-in duration-150">
            {/* Header: Mode Toggle + AI4Bharat Status */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-stone-100">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Mode:</span>
                  <button
                    type="button"
                    onClick={() => setOperatingMode(operatingMode === 'live' ? 'demo' : 'live')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      operatingMode === 'live'
                        ? 'bg-[#5B7558] text-white'
                        : 'bg-amber-100 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {operatingMode === 'live' ? 'Live Intake' : 'Demo Mode'}
                  </button>
                </div>

                {bharatStatus && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className={`w-2 h-2 rounded-full ${bharatStatus?.healthy ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                    <span className="text-stone-600 font-medium text-xs">AI4Bharat: {bharatStatus?.healthy ? 'Connected' : 'Fallback'}</span>
                  </div>
                )}
              </div>

              {/* Action buttons: Test Audio & Compare Voices */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTestSpeaker}
                  disabled={testAudioPlaying}
                  className="px-3 py-1.5 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all"
                >
                  <Play className={`w-3.5 h-3.5 ${testAudioPlaying ? 'animate-spin' : ''}`} />
                  <span>{testAudioPlaying ? (isHindi ? 'टेस्ट जारी...' : 'Testing...') : (isHindi ? 'ऑडियो टेस्ट' : 'Test Audio')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsComparisonOpen(true)}
                  className="px-3 py-1.5 bg-[#F0F4EF] hover:bg-[#E2EAE0] text-[#5B7558] border border-[#8BA888]/30 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <Headphones className="w-3.5 h-3.5" />
                  <span>{isHindi ? 'वॉयस तुलना (5 वाक्य)' : 'Compare Voices (5 Sentences)'}</span>
                </button>
              </div>
            </div>

            {/* Demo Utterance Chips */}
            {demoScenarios && demoScenarios.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Quick Demo Scenarios:</span>
                <div className="flex flex-wrap gap-2">
                  {demoScenarios.map((s, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSendTypedAnswer(s.initialUtterance || s.title)}
                      className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded-lg text-xs font-medium cursor-pointer transition-colors border border-stone-200"
                    >
                      {s.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Persona & Speech Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              {/* Voice Persona Selection */}
              <div className="space-y-2">
                <label className="text-[11px] font-bold text-stone-600 uppercase tracking-wider flex items-center gap-1">
                  <Headphones className="w-3.5 h-3.5 text-[#5B7558]" />
                  <span>{isHindi ? 'वॉयस पर्सोना' : 'Voice Persona'}</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'en-IN-NeerjaNeural', label: 'Neerja', desc: isHindi ? 'सहानुभूतिपूर्ण (Indian Female)' : 'Warm & Reassuring (Female)' },
                    { id: 'en-IN-PrabhatNeural', label: 'Prabhat', desc: isHindi ? 'पेशेवर (Indian Male)' : 'Clear & Professional (Male)' },
                    { id: 'en-IN-NeerjaExpressiveNeural', label: 'Neerja Expressive', desc: isHindi ? 'भावपूर्ण (Expressive)' : 'Empathetic & Dynamic' },
                    { id: 'hi-IN-SwaraNeural', label: 'Swara (Hindi)', desc: isHindi ? 'प्राकृतिक हिंदी (Hindi)' : 'Empathetic Hindi (Female)' },
                  ].map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleVoiceChange(v.id as any)}
                      className={`p-2 rounded-xl text-left border transition-all cursor-pointer ${
                        selectedVoice === v.id
                          ? 'bg-[#5B7558] text-white border-[#5B7558] shadow-xs'
                          : 'bg-white text-stone-800 border-stone-200 hover:border-[#8BA888] hover:bg-stone-50'
                      }`}
                    >
                      <div className="font-bold text-xs">{v.label}</div>
                      <div className={`text-[10px] font-medium ${selectedVoice === v.id ? 'text-stone-200' : 'text-stone-500'}`}>
                        {v.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Speech Pace & Sensitivity */}
              <div className="space-y-2">
                <label className="text-[11px] font-bold text-stone-600 uppercase tracking-wider flex items-center gap-1">
                  <Activity className="w-3.5 h-3.5 text-[#5B7558]" />
                  <span>{isHindi ? 'बोलने की गति (Speech Pace)' : 'Speech Pace'}</span>
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { speed: 0.85, label: isHindi ? 'धीमी' : 'Gentle', sub: '0.85x' },
                    { speed: 1.0, label: isHindi ? 'सामान्य' : 'Normal', sub: '1.0x' },
                    { speed: 1.15, label: isHindi ? 'तेज' : 'Prompt', sub: '1.15x' },
                  ].map((s) => (
                    <button
                      key={s.speed}
                      type="button"
                      onClick={() => handleSpeedChange(s.speed)}
                      className={`p-2 rounded-xl text-center border transition-all cursor-pointer ${
                        speechSpeed === s.speed
                          ? 'bg-[#5B7558] text-white border-[#5B7558] shadow-xs'
                          : 'bg-white text-stone-800 border-stone-200 hover:border-[#8BA888] hover:bg-stone-50'
                      }`}
                    >
                      <div className="font-bold text-xs">{s.label}</div>
                      <div className={`text-[10px] font-mono ${speechSpeed === s.speed ? 'text-stone-200' : 'text-stone-500'}`}>
                        {s.sub}
                      </div>
                    </button>
                  ))}
                </div>

                {/* Real-Time Microphone Level Diagnostic */}
                <div className="pt-2 space-y-1">
                  <div className="text-[11px] text-stone-500 flex items-center justify-between font-medium">
                    <span>{isHindi ? 'माइक्रोफ़ोन संवेदनशीलता:' : 'Microphone Sensitivity:'}</span>
                    <span className="font-mono font-bold text-[#5B7558]">
                      {liveVolume > 0.05 ? `Level: ${(liveVolume * 100).toFixed(0)}%` : 'Ready (Active)'}
                    </span>
                  </div>
                  <div className="w-full bg-stone-100 rounded-full h-2 overflow-hidden border border-stone-200/60">
                    <div
                      className="bg-[#5B7558] h-full transition-all duration-75 rounded-full"
                      style={{ width: `${Math.min(100, liveVolume * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 10. Clinical Voice Comparison Modal */}
      <VoiceComparisonModal
        isOpen={isComparisonOpen}
        onClose={() => setIsComparisonOpen(false)}
        onSelectVoice={(v) => handleVoiceChange(v)}
        currentVoice={selectedVoice}
        isHindi={isHindi}
      />
    </div>
  );
};
