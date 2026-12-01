/**
 * Conversation AI Service
 * Powered by Qwen2.5:7b for patient intake dialogue and natural conversation flow.
 */

import { generateUnifiedJSON } from './provider';
import { getOllamaConfig } from './ollama';
import { CONVERSATION_SYSTEM_PROMPT, buildFollowupPrompt } from './prompts/conversationPrompts';

export interface FollowupQuestionResult {
  response: string;
  suggestedNextQuestion?: {
    en: string;
    hi: string;
  };
}

/**
 * Continues patient intake conversation using configured AI provider (Groq / Gemini / Ollama).
 * Generates an empathetic response and patient-friendly follow-up question.
 */
export async function generateConversationFollowup(
  history: Array<{ role: string; text: string }>,
  latestPatientInput: string
): Promise<FollowupQuestionResult | null> {
  const config = getOllamaConfig();

  const prompt = buildFollowupPrompt(history, latestPatientInput);

  try {
    const res = await generateUnifiedJSON<FollowupQuestionResult>({
      preferredModel: config.conversationModel,
      prompt,
      systemPrompt: CONVERSATION_SYSTEM_PROMPT,
      temperature: 0.3,
    });

    const result = res.data;
    if (!result) return null;

    return {
      response: result.response || 'Thank you for sharing that information with us.',
      suggestedNextQuestion: result.suggestedNextQuestion,
    };
  } catch (err) {
    console.error('[Conversation AI Error]:', err);
    return null;
  }
}
