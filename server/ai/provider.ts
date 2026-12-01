/**
 * Unified AI Provider Abstraction
 *
 * Supports:
 * 1. Groq Free Developer API (OpenAI-compatible REST endpoint, default in cloud mode)
 * 2. Google Gemini API (AI Studio API key, optional)
 * 3. Local Ollama (Hospital LAN / local dev fallback)
 * 4. Deterministic Clinical Fallback (returns null cleanly when external AI is unavailable)
 */

import { GoogleGenAI } from '@google/genai';
import { generateJSON as generateOllamaJSON, checkOllamaHealth, parseJSONFromText } from './ollama';

export type AIProviderName = 'auto' | 'groq' | 'gemini' | 'ollama' | 'deterministic';

export interface UnifiedGenerateOptions {
  prompt: string;
  systemPrompt?: string;
  temperature?: number;
  imageBase64?: string;
  imageMimeType?: string;
  timeoutMs?: number;
  preferredModel?: string;
}

export interface UnifiedGenerateResult<T> {
  data: T | null;
  provider: 'groq' | 'gemini' | 'ollama' | 'deterministic';
  model?: string;
  error?: string;
}

export function isRealApiKey(key?: string): boolean {
  const k = (key || '').trim();
  if (!k || k.length < 10) return false;
  const lower = k.toLowerCase();
  return (
    !lower.includes('placeholder') &&
    !lower.includes('your_gemini_api_key') &&
    !lower.includes('your_groq_api_key') &&
    !lower.includes('replace_with')
  );
}

export function getConfiguredAIProvider(): AIProviderName {
  const raw = (process.env.AI_PROVIDER || 'auto').trim().toLowerCase();
  if (raw === 'groq' || raw === 'gemini' || raw === 'ollama' || raw === 'deterministic') {
    return raw;
  }
  return 'auto';
}

export function isGroqConfigured(): boolean {
  return isRealApiKey(process.env.GROQ_API_KEY);
}

export function isGeminiConfigured(): boolean {
  return isRealApiKey(process.env.GEMINI_API_KEY);
}

export function isOllamaEnabled(): boolean {
  if (getConfiguredAIProvider() === 'ollama') return true;
  if (process.env.OLLAMA_BASE_URL?.trim()) return true;
  // Never probe localhost:11434 in cloud deployments unless explicitly configured
  const mode = (process.env.DEPLOYMENT_MODE || '').toUpperCase();
  return mode !== 'CLOUD' && mode !== 'CENTRAL_CLOUD' && process.env.RENDER !== 'true';
}

function getGroqCandidateModels(hasImage: boolean, preferred?: string): string[] {
  if (hasImage) {
    return Array.from(
      new Set([
        process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct',
      ])
    );
  }
  return Array.from(
    new Set(
      [
        preferred,
        process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        'openai/gpt-oss-120b',
        'llama-3.1-8b-instant',
      ].filter((m): m is string => Boolean(m && m.trim()))
    )
  );
}

async function callGroqJSON<T>(options: UnifiedGenerateOptions): Promise<{ data: T; model: string } | null> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!isRealApiKey(apiKey)) return null;

  const hasImage = Boolean(options.imageBase64);
  const models = getGroqCandidateModels(hasImage, options.preferredModel);
  const timeoutMs = options.timeoutMs || Number(process.env.AI_TIMEOUT) || 25000;

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const userContent: any = hasImage
        ? [
            { type: 'text', text: options.prompt },
            {
              type: 'image_url',
              image_url: {
                url: options.imageBase64!.startsWith('data:')
                  ? options.imageBase64!
                  : `data:${options.imageMimeType || 'image/jpeg'};base64,${options.imageBase64!}`,
              },
            },
          ]
        : options.prompt;

      const messages: any[] = [];
      if (options.systemPrompt) {
        messages.push({ role: 'system', content: options.systemPrompt });
      }
      messages.push({ role: 'user', content: userContent });

      const bodyPayload: any = {
        model,
        messages,
        temperature: options.temperature ?? 0.2,
      };
      // Use strict JSON object mode for text calls; vision models may reject response_format on some endpoints
      if (!hasImage) {
        bodyPayload.response_format = { type: 'json_object' };
      }

      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[AI Provider: Groq] Model ${model} returned HTTP ${res.status}: ${errText.slice(0, 200)}`);
        continue;
      }

      const payload: any = await res.json();
      const rawText = payload?.choices?.[0]?.message?.content;
      if (!rawText || typeof rawText !== 'string') {
        console.warn(`[AI Provider: Groq] Model ${model} returned empty content.`);
        continue;
      }

      const parsed = parseJSONFromText<T>(rawText);
      if (parsed) {
        return { data: parsed, model };
      }
    } catch (err: any) {
      clearTimeout(timer);
      console.warn(`[AI Provider: Groq] Model ${model} failed: ${err?.message || err}`);
    }
  }

  return null;
}

let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey: string = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!isRealApiKey(apiKey)) return null;
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiKey = apiKey;
    cachedGeminiClient = new GoogleGenAI({ apiKey });
  }
  return cachedGeminiClient;
}

async function callGeminiJSON<T>(options: UnifiedGenerateOptions): Promise<{ data: T; model: string } | null> {
  const ai = getGeminiClient();
  if (!ai) return null;

  const candidateModels = Array.from(
    new Set(
      [
        process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
      ].filter(Boolean)
    )
  );
  const timeoutMs = options.timeoutMs || 25000;

  for (const model of candidateModels) {
    try {
      const contents: any = options.imageBase64
        ? [
            {
              inlineData: {
                mimeType: options.imageMimeType || 'image/jpeg',
                data: options.imageBase64.replace(/^data:[^;]+;base64,/, ''),
              },
            },
            options.prompt,
          ]
        : options.prompt;

      const reqPromise = ai.models.generateContent({
        model,
        contents,
        config: {
          ...(options.systemPrompt ? { systemInstruction: options.systemPrompt } : {}),
          responseMimeType: 'application/json',
          temperature: options.temperature ?? 0.2,
        },
      });

      const response = await Promise.race([
        reqPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Gemini ${model} timed out after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);

      const parsed = parseJSONFromText<T>(response.text || '');
      if (parsed) {
        return { data: parsed, model };
      }
    } catch (err: any) {
      console.warn(`[AI Provider: Gemini] Model ${model} failed: ${err?.message || err}`);
    }
  }

  return null;
}

export async function generateUnifiedJSON<T>(options: UnifiedGenerateOptions): Promise<UnifiedGenerateResult<T>> {
  const configured = getConfiguredAIProvider();

  if (configured === 'deterministic') {
    return { data: null, provider: 'deterministic' };
  }

  const order: Array<'groq' | 'gemini' | 'ollama'> =
    configured === 'gemini'
      ? ['gemini', 'groq', 'ollama']
      : configured === 'ollama'
      ? ['ollama', 'groq', 'gemini']
      : ['groq', 'gemini', 'ollama'];

  for (const provider of order) {
    if (provider === 'groq' && isGroqConfigured()) {
      const res = await callGroqJSON<T>(options);
      if (res) {
        return { data: res.data, provider: 'groq', model: res.model };
      }
    }

    if (provider === 'gemini' && isGeminiConfigured()) {
      const res = await callGeminiJSON<T>(options);
      if (res) {
        return { data: res.data, provider: 'gemini', model: res.model };
      }
    }

    if (provider === 'ollama' && isOllamaEnabled()) {
      const ollamaModel = options.preferredModel || process.env.MEDICAL_MODEL || process.env.CONVERSATION_MODEL || 'qwen2.5:7b';
      const parsed = await generateOllamaJSON<T>({
        model: ollamaModel,
        prompt: options.prompt,
        systemPrompt: options.systemPrompt,
        imageBase64: options.imageBase64,
        temperature: options.temperature,
      });
      if (parsed) {
        return { data: parsed, provider: 'ollama', model: ollamaModel };
      }
    }
  }

  return {
    data: null,
    provider: 'deterministic',
    error: 'External AI providers unavailable or unconfigured; deterministic clinical fallback active.',
  };
}

export async function getAIProviderStatus() {
  const configuredProvider = getConfiguredAIProvider();
  const groqReady = isGroqConfigured();
  const geminiReady = isGeminiConfigured();
  const ollamaHealth = isOllamaEnabled() ? await checkOllamaHealth() : null;

  let activeProvider: string = 'deterministic';
  if (configuredProvider === 'groq' && groqReady) activeProvider = 'groq';
  else if (configuredProvider === 'gemini' && geminiReady) activeProvider = 'gemini';
  else if (configuredProvider === 'ollama' && ollamaHealth?.ollamaReachable) activeProvider = 'ollama';
  else if (configuredProvider === 'auto') {
    if (groqReady) activeProvider = 'groq';
    else if (geminiReady) activeProvider = 'gemini';
    else if (ollamaHealth?.ollamaReachable) activeProvider = 'ollama';
  }

  return {
    status: activeProvider === 'deterministic' ? 'fallback_only' : 'ok',
    configuredProvider,
    activeProvider,
    providers: {
      groq: { configured: groqReady, model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile' },
      gemini: { configured: geminiReady, model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' },
      ollama: ollamaHealth || { status: 'disabled', ollamaReachable: false },
      deterministic: { available: true },
    },
  };
}
