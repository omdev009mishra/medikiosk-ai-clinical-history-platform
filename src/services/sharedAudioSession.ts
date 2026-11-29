import { unlockAudioOutput } from './reliableTtsEngine';

/**
 * Shared Audio & Microphone Session Manager
 * 
 * Pre-authorizes microphone access and unlocks Web Audio output during
 * user gesture interactions (such as the Consent step) so that subsequent
 * interview steps can speak and listen hands-free without browser autoplay blocks.
 */

let cachedMicrophoneStream: MediaStream | null = null;
let isAudioOutputUnlocked: boolean = false;
let isPreAuthorizationInProgress: boolean = false;

export async function preAuthorizeMicrophoneAndAudio(): Promise<{
  audioUnlocked: boolean;
  microphoneGranted: boolean;
  stream: MediaStream | null;
  error?: string;
}> {
  if (isPreAuthorizationInProgress) {
    return {
      audioUnlocked: isAudioOutputUnlocked,
      microphoneGranted: Boolean(cachedMicrophoneStream?.active),
      stream: cachedMicrophoneStream,
    };
  }

  isPreAuthorizationInProgress = true;
  let audioUnlocked = isAudioOutputUnlocked;
  let microphoneGranted = false;
  let errorMsg: string | undefined;

  try {
    // 1. Prime and unlock audio output inside this user gesture handler
    try {
      audioUnlocked = await unlockAudioOutput();
      isAudioOutputUnlocked = audioUnlocked;
    } catch (e) {
      console.warn('[SharedAudioSession] Audio output unlock notice:', e);
    }

    // 2. Pre-authorize microphone access directly from user click
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      if (cachedMicrophoneStream && cachedMicrophoneStream.active) {
        microphoneGranted = true;
      } else {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              sampleRate: 16000,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          cachedMicrophoneStream = stream;
          microphoneGranted = true;
          console.log('[SharedAudioSession] Microphone pre-authorized successfully from user gesture.');
        } catch (err: any) {
          console.warn('[SharedAudioSession] Microphone pre-authorization denied or dismissed:', err);
          errorMsg = err?.message || 'Microphone permission dismissed';
        }
      }
    }
  } finally {
    isPreAuthorizationInProgress = false;
  }

  return {
    audioUnlocked,
    microphoneGranted,
    stream: cachedMicrophoneStream,
    error: errorMsg,
  };
}

export function getCachedMicrophoneStream(): MediaStream | null {
  if (cachedMicrophoneStream && cachedMicrophoneStream.active) {
    return cachedMicrophoneStream;
  }
  return null;
}

export function releaseSharedMicrophoneStream(): void {
  if (cachedMicrophoneStream) {
    try {
      cachedMicrophoneStream.getTracks().forEach((track) => track.stop());
    } catch {}
    cachedMicrophoneStream = null;
  }
}

export async function checkMicrophonePermissionStatus(): Promise<'granted' | 'prompt' | 'denied' | 'unsupported'> {
  if (typeof navigator === 'undefined' || !navigator.permissions) {
    return 'unsupported';
  }
  try {
    const result = await navigator.permissions.query({ name: 'microphone' as any });
    return result.state;
  } catch {
    return 'unsupported';
  }
}
