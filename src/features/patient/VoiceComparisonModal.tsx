import React, { useState, useEffect, useRef } from 'react';
import { X, Play, Square, Volume2, CheckCircle2, AlertCircle, Headphones } from 'lucide-react';
import { getApiBaseUrl } from '../../services/api';

interface AudioSample {
  voice_key: string;
  voice_name: string;
  voice_label: string;
  file: string;
  path: string;
  size_bytes: number;
}

interface ClinicalSentenceComparison {
  sentence_id: string;
  title: string;
  text: string;
  samples: AudioSample[];
}

interface VoiceComparisonModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectVoice?: (voiceName: string) => void;
  currentVoice?: string;
  isHindi?: boolean;
}

export const VoiceComparisonModal: React.FC<VoiceComparisonModalProps> = ({
  isOpen,
  onClose,
  onSelectVoice,
  currentVoice = 'en-IN-NeerjaNeural',
  isHindi = false,
}) => {
  const [manifest, setManifest] = useState<ClinicalSentenceComparison[]>([]);
  const [loading, setLoading] = useState(true);
  const [playingFile, setPlayingFile] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setPlayingFile(null);
      return;
    }

    setLoading(true);
    fetch(`${getApiBaseUrl()}/speech/audio-samples`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data.success && Array.isArray(data.samples)) {
          setManifest(data.samples);
        }
      })
      .catch((err) => console.warn('Failed to load audio samples manifest:', err))
      .finally(() => setLoading(false));
  }, [isOpen]);

  const handlePlaySample = (samplePath: string) => {
    if (playingFile === samplePath) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setPlayingFile(null);
      return;
    }

    if (audioRef.current) {
      audioRef.current.pause();
    }

    const audio = new Audio(samplePath);
    audioRef.current = audio;
    setPlayingFile(samplePath);

    audio.onended = () => {
      setPlayingFile(null);
      audioRef.current = null;
    };

    audio.onerror = () => {
      console.warn('Error playing audio sample:', samplePath);
      setPlayingFile(null);
      audioRef.current = null;
    };

    audio.play().catch((e) => {
      console.warn('Playback blocked or failed:', e);
      setPlayingFile(null);
    });
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200/80 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-linear-to-r from-teal-50 to-emerald-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shadow-md shadow-teal-600/20">
              <Headphones className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-800">
                {isHindi ? 'क्लिनिकल वॉयस क्वालिटी तुलना' : 'Clinical AI Voice Evaluation & Comparison'}
              </h2>
              <p className="text-xs text-slate-500 font-medium">
                {isHindi
                  ? '5 मानक क्लिनिकल वाक्यों को वास्तविक न्यूरल आवाज़ों में सुनें'
                  : 'Listen to 5 standardized clinical sentences generated across candidate neural voices'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-xl hover:bg-slate-200/70 text-slate-400 hover:text-slate-600 flex items-center justify-center transition-all cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {loading ? (
            <div className="py-12 text-center text-slate-400 font-medium flex items-center justify-center gap-2">
              <div className="w-4 h-4 border-2 border-teal-600 border-t-transparent rounded-full animate-spin" />
              <span>Loading clinical voice comparison samples...</span>
            </div>
          ) : manifest.length === 0 ? (
            <div className="py-12 text-center text-slate-400 font-medium">
              No audio samples found. Please run the sample generation script.
            </div>
          ) : (
            manifest.map((item, idx) => (
              <div key={item.sentence_id} className="bg-slate-50 border border-slate-200/80 rounded-2xl p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <span className="inline-block px-2.5 py-0.5 bg-teal-100 text-teal-800 text-[11px] font-bold rounded-lg mb-1.5">
                      Sentence {idx + 1}
                    </span>
                    <h3 className="font-bold text-sm text-slate-800">{item.title}</h3>
                    <p className="text-xs text-slate-600 mt-1 italic bg-white/80 p-2.5 rounded-xl border border-slate-200/50">
                      "{item.text}"
                    </p>
                  </div>
                </div>

                {/* Candidate Voice Cards */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                  {item.samples.map((sample) => {
                    const isPlaying = playingFile === sample.path;
                    const isSelected = currentVoice === sample.voice_name;
                    const isBaseline = sample.voice_key.includes('robotic');

                    return (
                      <div
                        key={sample.voice_key}
                        className={`p-3 rounded-xl border transition-all flex flex-col justify-between ${
                          isBaseline
                            ? 'bg-amber-50/60 border-amber-200/70 text-amber-900'
                            : isSelected
                            ? 'bg-teal-50 border-teal-400 shadow-xs ring-1 ring-teal-400/30'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <span
                              className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded ${
                                isBaseline
                                  ? 'bg-amber-200/70 text-amber-800'
                                  : 'bg-teal-100 text-teal-800'
                              }`}
                            >
                              {isBaseline ? 'Old Baseline' : 'Neural Voice'}
                            </span>
                            {isSelected && (
                              <span className="flex items-center gap-0.5 text-[10px] font-bold text-teal-700">
                                <CheckCircle2 className="w-3 h-3" /> Active
                              </span>
                            )}
                          </div>
                          <div className="font-bold text-xs text-slate-800 leading-tight">
                            {sample.voice_label.split('(')[0].trim()}
                          </div>
                          <div className="text-[10px] text-slate-500 font-medium line-clamp-1">
                            {sample.voice_label.includes('(')
                              ? sample.voice_label.substring(sample.voice_label.indexOf('('))
                              : sample.voice_name}
                          </div>
                        </div>

                        <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => handlePlaySample(sample.path)}
                            className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                              isPlaying
                                ? 'bg-rose-600 text-white shadow-xs animate-pulse'
                                : 'bg-slate-900 hover:bg-slate-800 text-white'
                            }`}
                          >
                            {isPlaying ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                            <span>{isPlaying ? 'Stop' : 'Listen'}</span>
                          </button>

                          {!isBaseline && onSelectVoice && (
                            <button
                              type="button"
                              onClick={() => onSelectVoice(sample.voice_name)}
                              disabled={isSelected}
                              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                                isSelected
                                  ? 'bg-teal-100 text-teal-800 cursor-default'
                                  : 'bg-slate-100 hover:bg-teal-100 text-slate-600 hover:text-teal-800'
                              }`}
                              title="Set as active voice"
                            >
                              Select
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between text-xs text-slate-500">
          <div className="flex items-center gap-1.5 text-teal-700 font-semibold">
            <Volume2 className="w-4 h-4" />
            <span>High-Fidelity Edge Neural TTS (en-IN-NeerjaNeural / en-IN-PrabhatNeural)</span>
          </div>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl cursor-pointer transition-all"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
