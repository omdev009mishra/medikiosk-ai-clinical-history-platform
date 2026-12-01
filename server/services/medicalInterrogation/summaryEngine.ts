import {
  FinalMedicalSummary,
  SummaryGenerationParams,
} from './types';
import { MEDICAL_SYSTEM_INSTRUCTION } from './geminiInterrogationEngine';
import { generateUnifiedJSON } from '../../ai/provider';

/**
 * Generates structured Health Information Summary based ONLY on patient's answers
 * Ported directly from medical-history-taking-assistant.zip server.ts (/api/medical/summary)
 */
export async function generateMedicalSummary(params: SummaryGenerationParams): Promise<FinalMedicalSummary> {
  const { history = [], structuredHistory = {}, language = 'en', priorOcrContext = '' } = params;

  const prompt = `
Generate a concise, organized, and clinically formatted Health Information Summary based ONLY on the user's provided information.

Target Language for the summary: "${language}"

${priorOcrContext ? `PRIOR MEDICAL RECORDS (OCR):\n${priorOcrContext}\n` : ''}

CONVERSATION HISTORY:
${history.map((h: { role: string; message: string }) => `[${h.role.toUpperCase()}]: ${h.message}`).join('\n')}

STRUCTURED DATA (Internal standardized record):
${JSON.stringify(structuredHistory, null, 2)}

INSTRUCTIONS:
1. Do NOT invent, assume, or diagnose any disease or condition.
2. Structure the summary cleanly with sections in "${language}":
   - Chief Complaint
   - History of Present Illness (Onset, Duration, Location, Character, Severity, Aggravating/Alleviating factors)
   - Associated Symptoms & Pertinent Negatives
   - Medical History / Medications / Allergies (if reported)
   - Additional Notes
3. The title, section labels, values, and disclaimer MUST be written in "${language}".
4. Return ONLY a valid JSON object matching:
{
  "title": string,
  "chiefComplaint": string,
  "sections": [
    { "label": string, "value": string }
  ],
  "disclaimer": string
}
`;

  const aiResult = await generateUnifiedJSON<FinalMedicalSummary>({
    prompt,
    systemPrompt: MEDICAL_SYSTEM_INSTRUCTION,
    temperature: 0.1,
    preferredModel: process.env.CONVERSATION_MODEL || 'qwen2.5:7b',
  });

  if (aiResult.data && aiResult.data.sections) {
    return aiResult.data;
  }

  // Deterministic fallback summary
  const isHi = (language || '').startsWith('hi');
  return {
    title: isHi ? 'स्वास्थ्य जानकारी सारांश' : 'Health Information Summary',
    chiefComplaint: structuredHistory.chiefComplaint || (isHi ? 'स्वास्थ्य समस्या' : 'Reported issue'),
    sections: [
      {
        label: isHi ? 'मुख्य समस्या' : 'Chief Complaint',
        value: structuredHistory.chiefComplaint || (isHi ? 'उपलब्ध नहीं' : 'Not specified'),
      },
      {
        label: isHi ? 'अवधि' : 'Duration',
        value: structuredHistory.duration || (isHi ? 'उपलब्ध नहीं' : 'Not specified'),
      },
      {
        label: isHi ? 'स्थान' : 'Location',
        value: structuredHistory.location || (isHi ? 'उपलब्ध नहीं' : 'Not specified'),
      },
      {
        label: isHi ? 'गंभीरता' : 'Severity',
        value: structuredHistory.severity || (isHi ? 'उपलब्ध नहीं' : 'Not specified'),
      },
    ],
    disclaimer: isHi
      ? 'यह सारांश आपके द्वारा दी गई जानकारी पर आधारित है और यह कोई चिकित्सीय निदान नहीं है।'
      : 'This summary reflects the information you provided and is not a medical diagnosis.',
  };
}
