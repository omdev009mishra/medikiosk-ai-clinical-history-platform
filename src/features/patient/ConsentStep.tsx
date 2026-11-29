import React, { useState, useEffect, useRef } from 'react';
import {
  Volume2,
  CheckCircle2,
  ArrowRight,
  VolumeX,
  Mic,
  MicOff,
  AlertTriangle,
  Keyboard,
  Send,
  Sparkles,
} from 'lucide-react';
import { LanguageCode } from '../../types/client';
import { SpeechService } from '../../services/speech';
import { api } from '../../services/api';
import {
  detectVoiceCapabilities,
  startSingleTurnVoiceRecognition,
  SingleTurnVoiceHandle,
} from '../../services/bharatVoiceBridge';
import { preAuthorizeMicrophoneAndAudio } from '../../services/sharedAudioSession';

interface ConsentStepProps {
  language: LanguageCode;
  patientName: string;
  encounterId?: string;
  onConsentGranted: () => void;
}

type ConsentEvalStatus = 'GRANTED' | 'REVOKED' | 'UNCLEAR';

/**
 * Evaluates explicit affirmative or negative consent locally when an encounterId
 * is not yet available or if the backend consent endpoint is unreachable.
 * Never infers consent from silence, fillers, or ambiguous phrases.
 */
function evaluateVoiceConsentLocally(transcript: string): ConsentEvalStatus {
  const raw = (transcript || '').trim();
  const lowered = raw.toLowerCase();

  if (!raw || raw.length < 2 || /^[.\s,!?-]+$/.test(raw)) {
    return 'UNCLEAR';
  }

  const fillerPatterns = [
    /^(um+|uh+|hmm+|erm+|ah+|hmmm+|ok+ay\??)$/i,
    /^(अं+|उम्+|हम्म+|क्या\??)$/u,
    /\b(maybe|not sure|don'?t know|repeat|pata nahi|samajh nahi|what)\b/i,
    /(शायद|पता नहीं|समझ नहीं|फिर से बता|दोबारा)/u,
  ];
  if (fillerPatterns.some((re) => re.test(raw))) {
    return 'UNCLEAR';
  }

  const refusalPatterns = [
    /\b(no|nope|nah|nahi|nahin|cancel|stop|refuse|disagree|decline|reject|mat karo)\b/i,
    /\b(do not consent|don'?t consent|do not agree|don'?t agree)\b/i,
    /(नहीं|ना|असहमत|मना|रुकिए|बंद करो|सहमति नहीं|मंजूर नहीं)/u,
  ];
  if (refusalPatterns.some((re) => re.test(lowered) || re.test(raw))) {
    return 'REVOKED';
  }

  const grantPatterns = [
    /\b(yes|yeah|yep|i agree|i consent|consent|agreed|accept|haan|han|ji haan|ji|ha|ho|hoy|aam|avunu)\b/i,
    /(जी हाँ|जी हां|हाँ|हां|सहमत|मैं सहमत हूँ|मंजूर|स्वीकार|सहमति है|हाँ बिल्कुल)/u,
  ];
  if (grantPatterns.some((re) => re.test(lowered) || re.test(raw))) {
    return 'GRANTED';
  }

  return 'UNCLEAR';
}

export const ConsentStep: React.FC<ConsentStepProps> = ({
  language,
  patientName,
  encounterId,
  onConsentGranted,
}) => {
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [voiceCaps] = useState(() => detectVoiceCapabilities());
  const [isListeningConsent, setIsListeningConsent] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [consentTranscript, setConsentTranscript] = useState('');
  const [evaluatingConsent, setEvaluatingConsent] = useState(false);
  const [manualConsentInput, setManualConsentInput] = useState('');
  const [showManualConsent, setShowManualConsent] = useState(!voiceCaps.speechRecognition);
  const [consentFeedback, setConsentFeedback] = useState<{
    status: ConsentEvalStatus;
    message: string;
  } | null>(null);

  const voiceHandleRef = useRef<SingleTurnVoiceHandle | null>(null);
  const isHindi = language === 'hi';

  useEffect(() => {
    return () => {
      voiceHandleRef.current?.abort();
      voiceHandleRef.current = null;
    };
  }, []);

  const consentSpeechText = isHindi
    ? `नमस्ते ${patientName} जी। आपके स्वास्थ्य इतिहास और पुराने पर्चों की जानकारी केवल डॉक्टर के परामर्श और आयुष्मान भारत ई-हॉस्पिटल रिकॉर्ड के लिए सुरक्षित रखी जाएगी। क्या आप सहमति देते हैं?`
    : `Hello ${patientName}. Your clinical history and uploaded documents will be securely processed solely for your consultation with the physician and Ayushman Bharat health records. Do you grant consent?`;

  const handlePlayVoice = () => {
    if (isPlayingAudio) {
      SpeechService.stopSpeaking();
      setIsPlayingAudio(false);
      return;
    }
    setIsPlayingAudio(true);
    SpeechService.speak(consentSpeechText, isHindi ? 'hi' : 'en', () => {
      setIsPlayingAudio(false);
    });
  };

  const handleGrantAndProceed = async () => {
    try {
      await preAuthorizeMicrophoneAndAudio();
    } catch (e) {
      console.warn('[ConsentStep] Audio pre-authorization error:', e);
    }
    onConsentGranted();
  };

  const handleEvaluateConsent = async (rawTranscript: string) => {
    const trimmed = (rawTranscript || '').trim();
    setConsentTranscript(trimmed);
    setInterimTranscript('');

    if (!trimmed) {
      setConsentFeedback({
        status: 'UNCLEAR',
        message: 'Consent was not clear. Please say Yes / Haan to agree or No / Nahi to decline.',
      });
      return;
    }

    setEvaluatingConsent(true);
    try {
      let resolvedStatus: ConsentEvalStatus | null = null;

      if (encounterId) {
        try {
          const res = await api.submitVoiceConsent(encounterId, trimmed, language);
          const serverStatus = (
            res?.data?.consentStatus ||
            res?.data?.status ||
            res?.data?.evaluation?.status ||
            res?.data?.encounter?.consent?.status ||
            ''
          )
            .toString()
            .toUpperCase();

          if (serverStatus === 'GRANTED' || serverStatus === 'REVOKED' || serverStatus === 'UNCLEAR') {
            resolvedStatus = serverStatus as ConsentEvalStatus;
          } else if (res?.success && res?.data?.granted === true) {
            resolvedStatus = 'GRANTED';
          }
        } catch (err) {
          console.warn('[ConsentStep] submitVoiceConsent fallback to local check:', err);
        }
      }

      if (!resolvedStatus) {
        resolvedStatus = evaluateVoiceConsentLocally(trimmed);
      }

      if (resolvedStatus === 'GRANTED') {
        setConsentFeedback({
          status: 'GRANTED',
          message: isHindi ? 'सहमति दर्ज की गई। आगे बढ़ रहे हैं...' : 'Consent granted. Proceeding...',
        });
        await handleGrantAndProceed();
      } else if (resolvedStatus === 'REVOKED') {
        setConsentFeedback({
          status: 'REVOKED',
          message: 'Consent declined. No health information was recorded.',
        });
      } else {
        setConsentFeedback({
          status: 'UNCLEAR',
          message: 'Consent was not clear. Please say Yes / Haan to agree or No / Nahi to decline.',
        });
      }
    } finally {
      setEvaluatingConsent(false);
    }
  };

  const handleToggleSpeakConsent = () => {
    if (isListeningConsent) {
      voiceHandleRef.current?.stop();
      setIsListeningConsent(false);
      return;
    }

    if (!voiceCaps.speechRecognition) {
      setShowManualConsent(true);
      setConsentFeedback({
        status: 'UNCLEAR',
        message: 'Browser voice input is unavailable in this browser.',
      });
      return;
    }

    setIsPlayingAudio(false);
    setInterimTranscript('');
    setConsentFeedback(null);
    setIsListeningConsent(true);

    const handle = startSingleTurnVoiceRecognition(
      language,
      (interim) => {
        setInterimTranscript(interim);
      },
      (finalText) => {
        setIsListeningConsent(false);
        voiceHandleRef.current = null;
        handleEvaluateConsent(finalText);
      },
      (errorMsg) => {
        setIsListeningConsent(false);
        voiceHandleRef.current = null;
        setShowManualConsent(true);
        setConsentFeedback({
          status: 'UNCLEAR',
          message: errorMsg || 'Consent was not clear. Please say Yes / Haan to agree or No / Nahi to decline.',
        });
      }
    );

    if (!handle) {
      setIsListeningConsent(false);
      setShowManualConsent(true);
    } else {
      voiceHandleRef.current = handle;
    }
  };

  const handleManualSubmit = () => {
    if (!manualConsentInput.trim()) {
      setConsentFeedback({
        status: 'UNCLEAR',
        message: 'Consent was not clear. Please say Yes / Haan to agree or No / Nahi to decline.',
      });
      return;
    }
    const text = manualConsentInput;
    setManualConsentInput('');
    handleEvaluateConsent(text);
  };

  return (
    <div className="max-w-2xl mx-auto w-full px-4 sm:px-6 py-4 flex flex-col items-center animate-in fade-in duration-300">
      {/* Title */}
      <div className="text-center mb-6">
        <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
          {isHindi ? 'क्लिनिकल डेटा संग्रह सहमति' : 'Data Processing Consent'}
        </h2>
        <p className="text-sm text-slate-500 font-medium mt-1">
          {isHindi
            ? `नागरिक: ${patientName} • डिजिटल व्यक्तिगत डेटा संरक्षण (DPDP)`
            : `Patient: ${patientName} • DPDP Act 2023 & ABDM Compliant`}
        </p>
      </div>

      {/* Main Consent Card */}
      <div className="w-full bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm mb-6 space-y-6">
        {/* Audio Guidance Pill */}
        <div className="flex items-center justify-between bg-teal-50/70 border border-teal-200/70 rounded-2xl p-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center">
              <Volume2 className={`w-5 h-5 ${isPlayingAudio ? 'animate-pulse' : ''}`} />
            </div>
            <div>
              <div className="text-xs font-bold text-slate-900">
                {isHindi ? 'ऑडियो सहमति विवरण सुनें' : 'Listen to Spoken Consent'}
              </div>
              <div className="text-[11px] text-slate-500">
                {isHindi ? 'आपकी चुनी हुई भाषा में' : 'Read aloud in your language'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handlePlayVoice}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
              isPlayingAudio
                ? 'bg-teal-800 text-white shadow-xs'
                : 'bg-white text-teal-800 border border-teal-300/80 hover:bg-teal-100/50 shadow-2xs'
            }`}
          >
            {isPlayingAudio ? (
              <>
                <VolumeX className="w-3.5 h-3.5" />
                <span>{isHindi ? 'रोकें' : 'Stop'}</span>
              </>
            ) : (
              <>
                <Volume2 className="w-3.5 h-3.5" />
                <span>{isHindi ? 'सुनाएं' : 'Play'}</span>
              </>
            )}
          </button>
        </div>

        {/* Voice Consent Control */}
        <div className="bg-slate-50/90 border border-slate-200/80 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-slate-900">
                {isHindi ? 'आवाज़ से सहमति दें (Voice Consent)' : 'Speak Your Consent'}
              </div>
              <div className="text-[11px] text-slate-500">
                {isHindi
                  ? 'बोलें: "हाँ / जी हाँ" (सहमति) या "नहीं" (अस्वीकार)'
                  : 'Say "Yes / Haan" to agree or "No / Nahi" to decline'}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleSpeakConsent}
                disabled={evaluatingConsent}
                className={`px-4 py-2 text-xs font-extrabold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  isListeningConsent
                    ? 'bg-rose-600 hover:bg-rose-700 text-white animate-pulse shadow-xs'
                    : voiceCaps.speechRecognition
                    ? 'bg-teal-700 hover:bg-teal-800 text-white shadow-2xs'
                    : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                }`}
              >
                {isListeningConsent ? (
                  <>
                    <MicOff className="w-3.5 h-3.5" />
                    <span>{isHindi ? 'सुनना रोकें' : 'Stop Listening'}</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5" />
                    <span>{isHindi ? 'सहमति बोलें' : 'Speak Consent'}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowManualConsent((prev) => !prev)}
                className="px-3 py-2 text-xs font-bold rounded-xl bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 transition-colors flex items-center gap-1 cursor-pointer"
                title={isHindi ? 'टाइप या डेमो विकल्प' : 'Type or Demo response'}
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span>{isHindi ? 'टाइप / डेमो' : 'Type / Demo'}</span>
              </button>
            </div>
          </div>

          {!voiceCaps.speechRecognition && (
            <div className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
              Browser voice input is unavailable in this browser.
            </div>
          )}

          {(interimTranscript || consentTranscript) && (
            <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2">
              <strong className="text-slate-900">{isHindi ? 'आपने कहा: ' : 'Heard: '}</strong>
              <span>{interimTranscript || consentTranscript}</span>
            </div>
          )}

          {showManualConsent && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={manualConsentInput}
                  onChange={(e) => setManualConsentInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleManualSubmit();
                    }
                  }}
                  placeholder={isHindi ? 'हाँ / नहीं लिखें...' : 'Type Yes / Haan or No / Nahi...'}
                  className="flex-1 px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-hidden"
                />
                <button
                  type="button"
                  onClick={handleManualSubmit}
                  disabled={evaluatingConsent}
                  className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isHindi ? 'जमा करें' : 'Submit'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleEvaluateConsent(isHindi ? 'हाँ, मैं सहमत हूँ' : 'Yes, I agree')}
                  disabled={evaluatingConsent}
                  className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold rounded-xl flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isHindi ? 'डेमो: हाँ कहें' : 'Say Yes'}</span>
                </button>
              </div>
            </div>
          )}

          {consentFeedback && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs font-bold flex items-start gap-2 border ${
                consentFeedback.status === 'GRANTED'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : consentFeedback.status === 'REVOKED'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div>{consentFeedback.message}</div>
                {isHindi && consentFeedback.status === 'UNCLEAR' && (
                  <div className="text-[11px] font-medium mt-0.5">
                    सहमति स्पष्ट नहीं थी। कृपया सहमति के लिए &ldquo;हाँ&rdquo; या अस्वीकार के लिए &ldquo;नहीं&rdquo; बोलें।
                  </div>
                )}
                {isHindi && consentFeedback.status === 'REVOKED' && (
                  <div className="text-[11px] font-medium mt-0.5">
                    सहमति अस्वीकार की गई। कोई भी स्वास्थ्य जानकारी दर्ज नहीं की गई है।
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Purpose Points */}
        <div className="space-y-3">
          <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-50/80 border border-slate-100">
            <CheckCircle2 className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 leading-relaxed">
              <strong className="text-slate-900 font-bold block mb-0.5">
                {isHindi ? '1. क्लिनिकल इतिहास संकलन (Clinical History)' : '1. Clinical History Preparation'}
              </strong>
              {isHindi
                ? 'आपकी वर्तमान तकलीफ, दर्द व लक्षणों की जानकारी तैयार करके डॉक्टर के वर्कस्टेशन पर भेजी जाएगी।'
                : 'Your symptoms and health details will be organized for your attending physician.'}
            </div>
          </div>

          <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-50/80 border border-slate-100">
            <CheckCircle2 className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 leading-relaxed">
              <strong className="text-slate-900 font-bold block mb-0.5">
                {isHindi ? '2. सुरक्षित दस्तावेज पठन (Secure Document OCR)' : '2. Medical Document Analysis'}
              </strong>
              {isHindi
                ? 'अपलोड किए गए पुराने पर्चों या जांच रिपोर्टों से दवाइयों की जानकारी सुरक्षित रूप से निकाली जाएगी।'
                : 'Uploaded prescriptions or lab reports will be extracted to verify past medications.'}
            </div>
          </div>

          <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-50/80 border border-slate-100">
            <CheckCircle2 className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 leading-relaxed">
              <strong className="text-slate-900 font-bold block mb-0.5">
                {isHindi ? '3. गोपनीयता व सुरक्षा (Privacy Guarantee)' : '3. Privacy & ABDM Integration'}
              </strong>
              {isHindi
                ? 'यह जानकारी केवल आपके इलाज के लिए उपयोग होगी और किसी तीसरे पक्ष से साझा नहीं की जाएगी।'
                : 'Your health data is encrypted, strictly confidential, and protected under the DPDP Act.'}
            </div>
          </div>
        </div>

        {/* Primary Agreement Button */}
        <button
          type="button"
          onClick={handleGrantAndProceed}
          className="w-full py-4 px-6 bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white font-extrabold text-base rounded-2xl shadow-md shadow-teal-700/20 transition-all flex items-center justify-center gap-2 cursor-pointer transform active:scale-98"
        >
          <span>{isHindi ? 'मैं सहमति देता/देती हूँ • आगे बढ़ें' : 'I Agree & Continue'}</span>
          <ArrowRight className="w-5 h-5 stroke-[2.5]" />
        </button>
      </div>
    </div>
  );
};
