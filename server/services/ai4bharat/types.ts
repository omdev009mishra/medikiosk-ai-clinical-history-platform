/**
 * AI4Bharat Adapter Layer Type Definitions
 * Pure TypeScript interfaces for ASR, TTS, Translation, and Clinical Language Understanding.
 */

import type { GeminiResponse } from '../medicalInterrogation/types';

export type OperatingMode = 'ai4bharat_local' | 'browser_voice' | 'demo';

export interface ProviderStatus {
  name: string;
  provider: string;
  configured: boolean;
  available: boolean;
  mode: string;
  endpoint?: string;
  modelId?: string;
  notes?: string;
  details?: Record<string, any>;
}

export interface ASRResult {
  success: boolean;
  text: string;
  transcript?: string;
  language?: string;
  detectedLanguage?: string;
  confidence?: number;
  modelId?: string;
  provider: string;
  configured?: boolean;
  processingTimeMs?: number;
  error?: string;
  errorCode?: string;
}

export interface TTSResult {
  success: boolean;
  audioBase64?: string;
  mimeType?: string;
  voice?: string;
  language?: string;
  provider: string;
  useBrowserFallback?: boolean;
  message?: string;
  processingTimeMs?: number;
  error?: string;
}

export interface TranslationResult {
  success: boolean;
  translatedText: string;
  originalText: string;
  sourceLanguage: string;
  targetLanguage: string;
  provider: string;
  isFallback: boolean;
  preservedOriginal: boolean;
  matchedClinicalTerms?: string[];
  error?: string;
}

export interface ConsentEvaluationResult {
  status: 'GRANTED' | 'REVOKED' | 'UNCLEAR';
  confidence: number;
  reason: string;
}

export interface LUResult {
  success: boolean;
  provider: string;
  response: GeminiResponse;
  isFallback?: boolean;
  error?: string;
}

export interface ASRProvider {
  readonly name: string;
  getStatus(): Promise<ProviderStatus>;
  transcribe(
    audioBuffer: Buffer,
    options?: {
      language?: string;
      filename?: string;
      mimeType?: string;
    }
  ): Promise<ASRResult>;
}

export interface TTSProvider {
  readonly name: string;
  getStatus(): Promise<ProviderStatus>;
  synthesize(
    text: string,
    options?: {
      language?: string;
      gender?: 'female' | 'male';
      speaker?: string;
    }
  ): Promise<TTSResult>;
}

export interface TranslationProvider {
  readonly name: string;
  getStatus(): Promise<ProviderStatus>;
  translate(
    text: string,
    sourceLanguage: string,
    targetLanguage: string
  ): Promise<TranslationResult>;
}

export interface LanguageUnderstandingProvider {
  readonly name: string;
  getStatus(): Promise<ProviderStatus>;
  evaluateConsent(transcript: string, language: string): ConsentEvaluationResult;
  processTurn(params: {
    history: Array<{ role: string; message?: string; content?: string }>;
    latestAnswer: string;
    questionNumber: number;
    structuredHistory: Record<string, any>;
    language: string;
    isInitial?: boolean;
    mode?: OperatingMode;
  }): Promise<LUResult>;
}
