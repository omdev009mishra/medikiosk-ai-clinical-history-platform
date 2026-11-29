import { InterviewQuestion, InterviewState } from '../types/interview';

/**
 * Question Deduplication & Prioritization Service
 * Ensures no duplicate questions are asked and checks if information is already known.
 */
export const questionDeduplicationService = {
  isDuplicateOrKnown(
    candidateQuestion: string,
    state: InterviewState,
    candidateCategory?: string
  ): boolean {
    const candidateLower = candidateQuestion.toLowerCase().trim();
    if (!candidateLower) return false;

    // 0. Check against conversationHistory assistant turns as well
    const assistantTurns = (state.conversationHistory || [])
      .filter((m) => m.role === 'ASSISTANT')
      .map((m) => m.content.toLowerCase().trim());

    for (const pastAssistantMsg of assistantTurns) {
      if (pastAssistantMsg === candidateLower) return true;
    }

    // 1. Check if exact or semantically similar question was already asked
    const askedList = state.askedQuestions || [];
    for (const q of askedList) {
      const qLower = (typeof q === 'string' ? q : (q?.question || '')).toLowerCase().trim();
      if (!qLower) continue;
      if (qLower === candidateLower) return true;

      // Semantic onset check
      if (
        (candidateLower.includes('when did') || candidateLower.includes('कब') || candidateLower.includes('कितनी देर') || candidateLower.includes('how long')) &&
        (qLower.includes('when did') || qLower.includes('कब') || qLower.includes('कितनी देर') || qLower.includes('how long'))
      ) {
        return true;
      }

      // Semantic location check
      if (
        (candidateLower.includes('where') || candidateLower.includes('किस जगह') || candidateLower.includes('कहाँ') || candidateLower.includes('कहा')) &&
        (qLower.includes('where') || qLower.includes('किस जगह') || qLower.includes('कहाँ') || qLower.includes('कहा'))
      ) {
        return true;
      }

      // Semantic character/nature check
      if (
        (candidateLower.includes('feel like') || candidateLower.includes('nature') || candidateLower.includes('कैसा महसूस') || candidateLower.includes('दर्द कैसा') || candidateLower.includes('किस तरह')) &&
        (qLower.includes('feel like') || qLower.includes('nature') || qLower.includes('कैसा महसूस') || qLower.includes('दर्द कैसा') || qLower.includes('किस तरह'))
      ) {
        return true;
      }

      // Semantic severity check
      if (
        (candidateLower.includes('scale') || candidateLower.includes('0 से 10') || candidateLower.includes('1 से 10') || candidateLower.includes('पैमाने') || candidateLower.includes('how severe') || candidateLower.includes('हल्की, मध्यम')) &&
        (qLower.includes('scale') || qLower.includes('0 से 10') || qLower.includes('1 से 10') || qLower.includes('पैमाने') || qLower.includes('how severe') || qLower.includes('हल्की, मध्यम'))
      ) {
        return true;
      }

      // Semantic progression check (better / worse / same)
      if (
        (candidateLower.includes('better') || candidateLower.includes('worse') || candidateLower.includes('बढ़') || candidateLower.includes('कम हो') || candidateLower.includes('progression')) &&
        (qLower.includes('better') || qLower.includes('worse') || qLower.includes('बढ़') || qLower.includes('कम हो') || qLower.includes('progression'))
      ) {
        return true;
      }

      // Semantic associated symptoms check
      if (
        (candidateLower.includes('associated') || candidateLower.includes('अन्य लक्षण') || candidateLower.includes('पसीना') || candidateLower.includes('उल्टी')) &&
        (qLower.includes('associated') || qLower.includes('अन्य लक्षण') || qLower.includes('पसीना') || qLower.includes('उल्टी'))
      ) {
        return true;
      }

      // Semantic medications check
      if (
        (candidateLower.includes('medication') || candidateLower.includes('medicine') || candidateLower.includes('दवाई') || candidateLower.includes('दवा')) &&
        (qLower.includes('medication') || qLower.includes('medicine') || qLower.includes('दवाई') || qLower.includes('दवा'))
      ) {
        return true;
      }
    }

    // 2. Check if information is already in knownInformation, socrates, or completedStages
    const known = state.knownInformation || {};
    const socrates = known.socrates || {};
    const completedStages: string[] = Array.isArray(known.completedStages) ? known.completedStages : [];

    // Progression / better / worse check
    if (
      (candidateLower.includes('better') || candidateLower.includes('worse') || candidateLower.includes('बढ़') || candidateLower.includes('कम हो') || candidateLower.includes('progression')) &&
      (known.progression || known._progressionChecked || socrates.progression || socrates.exacerbating_relieving || completedStages.includes('progression'))
    ) {
      return true;
    }

    if (candidateCategory === 'SYMPTOM_DETAILS' || !candidateCategory) {
      if ((candidateLower.includes('how long') || candidateLower.includes('when did') || candidateLower.includes('कब')) && (known.duration || known.onset || socrates.onset || completedStages.includes('onset'))) {
        return true;
      }
      if ((candidateLower.includes('where') || candidateLower.includes('किस जगह') || candidateLower.includes('कहाँ')) && (known.location || socrates.site || completedStages.includes('location'))) {
        return true;
      }
      if ((candidateLower.includes('scale') || candidateLower.includes('severe') || candidateLower.includes('पैमाने') || candidateLower.includes('कितना गंभीर') || candidateLower.includes('हल्की, मध्यम')) && (known.severity !== undefined || socrates.severity !== undefined || completedStages.includes('severity'))) {
        return true;
      }
      if ((candidateLower.includes('feel like') || candidateLower.includes('nature') || candidateLower.includes('कैसा महसूस') || candidateLower.includes('दर्द कैसा') || candidateLower.includes('किस तरह')) && (known.character || socrates.character || completedStages.includes('character'))) {
        return true;
      }
      if ((candidateLower.includes('associated') || candidateLower.includes('अन्य लक्षण') || candidateLower.includes('पसीना') || candidateLower.includes('सांस फूलना')) && (known._associatedSymptomsChecked || completedStages.includes('associatedSymptoms'))) {
        return true;
      }
      if ((candidateLower.includes('medication') || candidateLower.includes('medicine') || candidateLower.includes('दवाई') || candidateLower.includes('दवा')) && (known._medicationsChecked || completedStages.includes('medications') || (Array.isArray(known.medications) && known.medications.length > 0))) {
        return true;
      }
    }

    // 3. Check if chief complaint was already asked and established
    if (candidateCategory === 'CHIEF_COMPLAINT' && (state.chiefComplaint || known.chief_complaint || completedStages.includes('chiefComplaint'))) {
      return true;
    }

    return false;
  },
};
