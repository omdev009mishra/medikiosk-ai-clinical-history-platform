/**
 * AI4Bharat IndicTrans2 Translation Adapter (TypeScript)
 *
 * Calls INDICTRANS2_ENDPOINT or `${SPEECH_SERVICE_URL}/ai4bharat/translate`.
 * Includes a deterministic Hindi <-> English clinical phrase fallback that
 * ALWAYS preserves the original patient text (`isFallback: true`, `preservedOriginal: true`).
 */

import type { ProviderStatus, TranslationProvider, TranslationResult } from './types';

function getSpeechServiceUrl(): string {
  return (process.env.SPEECH_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
}

function getIndicTrans2Endpoint(): string {
  return (process.env.INDICTRANS2_ENDPOINT || '').trim();
}

function normalizeLang(lang: string): string {
  const cleaned = (lang || 'hi').trim().toLowerCase();
  if (cleaned === 'hinglish' || cleaned === 'hi-en') return 'hinglish';
  return cleaned.split('-')[0].split('_')[0] || 'hi';
}

const HI_TO_EN_CLINICAL_PHRASES: Array<[string, string]> = [
  ['छाती में दर्द', 'chest pain'],
  ['सीने में दर्द', 'chest pain'],
  ['सांस लेने में तकलीफ', 'difficulty breathing'],
  ['सांस फूलना', 'shortness of breath'],
  ['सिर में दर्द', 'headache'],
  ['सिरदर्द', 'headache'],
  ['पेट में दर्द', 'stomach pain'],
  ['पेट दर्द', 'stomach pain'],
  ['बुखार', 'fever'],
  ['खांसी', 'cough'],
  ['खाँसी', 'cough'],
  ['पसीना', 'sweating'],
  ['चक्कर', 'dizziness'],
  ['उल्टी', 'vomiting'],
  ['कमजोरी', 'weakness'],
  ['कल से', 'since yesterday'],
  ['आज सुबह से', 'since this morning'],
  ['तेज दर्द', 'severe pain'],
  ['हल्का दर्द', 'mild pain'],
  ['कोई दवाई नहीं', 'no medications'],
];

const EN_TO_HI_CLINICAL_PHRASES: Array<[string, string]> = [
  ['chest pain', 'छाती में दर्द'],
  ['difficulty breathing', 'सांस लेने में तकलीफ'],
  ['shortness of breath', 'सांस फूलना'],
  ['headache', 'सिरदर्द'],
  ['stomach pain', 'पेट दर्द'],
  ['fever', 'बुखार'],
  ['cough', 'खांसी'],
  ['sweating', 'पसीना'],
  ['dizziness', 'चक्कर'],
  ['vomiting', 'उल्टी'],
  ['weakness', 'कमजोरी'],
  ['since yesterday', 'कल से'],
  ['since this morning', 'आज सुबह से'],
  ['severe', 'तेज'],
  ['mild', 'हल्का'],
  ['no medications', 'कोई दवाई नहीं'],
];

function buildClinicalBilingualFallback(
  originalText: string,
  sourceLanguage: string,
  targetLanguage: string
): TranslationResult {
  const src = normalizeLang(sourceLanguage);
  const tgt = normalizeLang(targetLanguage);
  const lowered = originalText.toLowerCase();
  const matched: string[] = [];

  if ((src === 'hi' || src === 'hinglish') && tgt === 'en') {
    for (const [srcTerm, tgtTerm] of HI_TO_EN_CLINICAL_PHRASES) {
      if (originalText.includes(srcTerm) || lowered.includes(srcTerm.toLowerCase())) {
        if (!matched.includes(tgtTerm)) matched.push(tgtTerm);
      }
    }
  } else if (src === 'en' && (tgt === 'hi' || tgt === 'hinglish')) {
    for (const [srcTerm, tgtTerm] of EN_TO_HI_CLINICAL_PHRASES) {
      if (lowered.includes(srcTerm) && !matched.includes(tgtTerm)) {
        matched.push(tgtTerm);
      }
    }
  }

  const translatedText =
    matched.length > 0
      ? `${matched.join(', ')} [Original (${src}): ${originalText}]`
      : originalText;

  return {
    success: true,
    translatedText,
    originalText,
    sourceLanguage: src,
    targetLanguage: tgt,
    provider: 'ai4bharat_indictrans2_clinical_fallback',
    isFallback: true,
    preservedOriginal: true,
    matchedClinicalTerms: matched,
  };
}

export class IndicTrans2Adapter implements TranslationProvider {
  readonly name = 'ai4bharat_indictrans2';

  async getStatus(): Promise<ProviderStatus> {
    const endpoint = getIndicTrans2Endpoint();
    const speechUrl = getSpeechServiceUrl();

    if (endpoint) {
      return {
        name: 'AI4Bharat IndicTrans2',
        provider: this.name,
        configured: true,
        available: true,
        mode: 'endpoint',
        endpoint,
        notes: 'Configured via INDICTRANS2_ENDPOINT.',
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${speechUrl}/ai4bharat/status`, {
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data: any = await res.json();
        const trStatus = data?.translation || {};
        return {
          name: 'AI4Bharat IndicTrans2',
          provider: this.name,
          configured: Boolean(trStatus.configured),
          available: Boolean(trStatus.configured),
          mode: trStatus.configured ? 'speech_service' : 'clinical_fallback',
          endpoint: `${speechUrl}/ai4bharat/translate`,
          notes: trStatus.configured
            ? 'Available via speech-service IndicTrans2.'
            : 'Using deterministic Hindi<->English clinical phrase fallback preserving original patient text.',
          details: trStatus,
        };
      }
    } catch {
      // Speech service offline
    }

    return {
      name: 'AI4Bharat IndicTrans2',
      provider: this.name,
      configured: false,
      available: true,
      mode: 'clinical_fallback',
      notes: 'IndicTrans2 model not configured; bilingual clinical fallback active preserving original text.',
    };
  }

  async translate(
    text: string,
    sourceLanguage: string,
    targetLanguage: string
  ): Promise<TranslationResult> {
    const originalText = (text || '').trim();
    const src = normalizeLang(sourceLanguage);
    const tgt = normalizeLang(targetLanguage);

    if (!originalText) {
      return {
        success: false,
        translatedText: '',
        originalText: '',
        sourceLanguage: src,
        targetLanguage: tgt,
        provider: this.name,
        isFallback: false,
        preservedOriginal: true,
        error: 'Text is required for translation.',
      };
    }

    if (src === tgt) {
      return {
        success: true,
        translatedText: originalText,
        originalText,
        sourceLanguage: src,
        targetLanguage: tgt,
        provider: this.name,
        isFallback: false,
        preservedOriginal: true,
      };
    }

    const endpoint = getIndicTrans2Endpoint();
    if (endpoint) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            text: originalText,
            sourceLanguage: src,
            targetLanguage: tgt,
          }),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        const data: any = await res.json().catch(() => ({}));
        if (res.ok && data?.translatedText) {
          return {
            success: true,
            translatedText: String(data.translatedText),
            originalText,
            sourceLanguage: src,
            targetLanguage: tgt,
            provider: this.name,
            isFallback: false,
            preservedOriginal: true,
          };
        }
      } catch {
        // Fall back safely
      }
    }

    const speechUrl = getSpeechServiceUrl();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${speechUrl}/ai4bharat/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          text: originalText,
          sourceLanguage: src,
          targetLanguage: tgt,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data: any = await res.json().catch(() => ({}));
        if (data?.translatedText) {
          return {
            success: true,
            translatedText: String(data.translatedText),
            originalText: String(data.originalText || originalText),
            sourceLanguage: src,
            targetLanguage: tgt,
            provider: data.provider || this.name,
            isFallback: Boolean(data.isFallback),
            preservedOriginal: data.preservedOriginal !== false,
            matchedClinicalTerms: Array.isArray(data.matchedClinicalTerms)
              ? data.matchedClinicalTerms
              : undefined,
          };
        }
      }
    } catch {
      // Offline -> local clinical fallback
    }

    return buildClinicalBilingualFallback(originalText, src, tgt);
  }
}
