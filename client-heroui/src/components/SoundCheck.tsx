import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Play, Square, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { lastChatSpeech, useMessageSpeech, type SpeechPhase } from '../hooks/useMessageSpeech';
import { localSpeechVoices, savedVoiceId, saveVoiceId } from '../utils/speechVoices';

const tests = ['tone', 'zh', 'en'] as const;
type Test = typeof tests[number];
type Result = { phase: SpeechPhase; started?: number; duration?: number; heard?: boolean; saved?: boolean; voice?: string };

export default function SoundCheck() {
  const { t } = useTranslation();
  const [last, setLast] = useState(lastChatSpeech);
  const [results, setResults] = useState<Partial<Record<Test, Result>>>({});
  const [copied, setCopied] = useState(false);
  const [voices, setVoices] = useState(localSpeechVoices);
  const [selected, setSelected] = useState(() => ({ zh: savedVoiceId('zh'), en: savedVoiceId('en') }));
  const preview = {
    zh: voices.zh.find(v => v.voiceURI === selected.zh) ?? null,
    en: voices.en.find(v => v.voiceURI === selected.en) ?? null,
  };
  const audio = useRef<HTMLAudioElement>(null);
  const active = tests.find(id => ['started', 'requested'].includes(results[id]?.phase ?? ''));
  const report = (id: Test, phase: SpeechPhase, voice?: SpeechSynthesisVoice | null) => {
    setCopied(false);
    const now = performance.now();
    setResults(previous => {
      const started = previous[id]?.started;
      const duration = phase === 'ended' && started !== undefined ? Math.round(now - started) : undefined;
      return { ...previous, [id]: { phase, started: phase === 'started' ? now : undefined, duration, voice: voice?.voiceURI } };
    });
  };
  const zh = useMessageSpeech('zh', t('soundSample', { lng: 'zh' }), phase => report('zh', phase, preview.zh), preview.zh);
  const en = useMessageSpeech('en', t('soundSample', { lng: 'en' }), phase => report('en', phase, preview.en), preview.en);

  useEffect(() => {
    const synth = window.speechSynthesis;
    const refresh = () => setVoices(localSpeechVoices());
    synth?.addEventListener?.('voiceschanged', refresh);
    refresh();
    return () => synth?.removeEventListener?.('voiceschanged', refresh);
  }, []);
  useEffect(() => {
    const update = () => setLast(lastChatSpeech());
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);
  useEffect(() => {
    if (active !== 'tone') return;
    const player = audio.current!;
    const timeout = window.setTimeout(() => {
      player.pause();
      report('tone', 'timeout');
    }, 8000);
    return () => {
      window.clearTimeout(timeout);
      player.pause();
    };
  }, [active]);

  const play = (id: Test) => {
    if (id === 'zh') return zh.toggleSpeech();
    if (id === 'en') return en.toggleSpeech();
    const player = audio.current!;
    if (active === 'tone') {
      player.pause();
      report(id, 'stopped');
      return;
    }
    report(id, 'requested');
    player.currentTime = 0;
    player.play().catch(error => {
      if (error.name !== 'AbortError') report(id, error.name === 'NotAllowedError' ? 'blocked' : 'failed');
    });
  };

  const phaseLabel = (phase: SpeechPhase) => {
    switch (phase) {
      case 'requested': return t('soundRequested');
      case 'started': return t('soundStarted');
      case 'ended': return t('soundEnded');
      case 'stopped': return t('soundStopped');
      default: return t(`readAloudError_${phase}`);
    }
  };
  const labels = { tone: t('soundTone'), zh: t('chinese'), en: t('english') };
  const { tone, zh: chinese, en: english } = results;
  const answered = tests.every(id => results[id]?.heard !== undefined);
  const conclusion = !answered ? '' :
    tests.some(id => results[id]?.phase === 'blocked') ? t('readAloudError_blocked') :
    !tone?.heard && !chinese?.heard && !english?.heard ? t('soundOutputHint') :
    chinese?.heard !== english?.heard ? t('soundLanguageHint') :
    !chinese?.heard ? t('soundVoiceHint') :
    !tone?.heard ? t('soundMediaHint') : t('soundChatHint');
  const summary = [
    last && `chat ${new Date(last.at).toLocaleTimeString()} · ${last.phase}`,
    ...tests.map(id => {
      const result = results[id];
      if (!result) return null;
      const duration = result.duration === undefined ? '' : `${result.duration} ms`;
      const mode = id === 'tone' ? '' : result.voice ? 'local' : 'default';
      return [labels[id], result.phase, duration, mode, result.heard === undefined ? '' : result.heard ? t('soundYes') : t('soundNo')].filter(Boolean).join(' · ');
    }),
  ].filter(Boolean).join('\n');

  return (
    <section className="space-y-4 text-sm text-[#292824] dark:text-[#faf9f5]">
      <audio ref={audio} preload="none" src="/sound-check.mp3"
        onPlaying={() => report('tone', 'started')}
        onEnded={() => report('tone', 'ended')} />
      <header className="space-y-1.5">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Volume2 size={21} />{t('soundCheck')}</h1>
        <p className="leading-5 text-default-600">{t('soundIntro')}</p>
      </header>
      <div className="rounded-xl bg-default-100 px-3 py-2.5 text-xs leading-5">
        <span className="font-medium">{t('soundLast')}</span>
        <div>{last ? <>{new Date(last.at).toLocaleTimeString()} · {phaseLabel(last.phase)}</> : t('soundNoRecord')}</div>
      </div>
      <div className="divide-y divide-default-200 rounded-2xl border border-default-200 bg-content1 px-3">
        {tests.map(id => {
          const result = results[id];
          const playing = active === id;
          return (
            <div key={id} className="py-2">
              <div className="flex items-center gap-3">
                <button type="button" disabled={!!active && !playing} onClick={() => play(id)}
                  className="flex min-h-11 flex-1 items-center gap-3 text-left font-medium disabled:opacity-40">
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#a5482e] text-white">
                    {playing ? <Square size={13} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
                  </span>
                  {labels[id]}
                </button>
                {result && !playing && result.phase !== 'stopped' && [true, false].map(heard => (
                  <button key={String(heard)} type="button" aria-pressed={result.heard === heard}
                    className="min-h-11 rounded-lg px-2.5 text-xs text-default-600 aria-pressed:bg-secondary/15 aria-pressed:text-secondary"
                    onClick={() => {
                      const saved = id !== 'tone' && heard && result.phase === 'ended'
                        ? saveVoiceId(id, result.voice ?? '') : undefined;
                      setResults(previous => ({ ...previous, [id]: { ...result, heard, saved } }));
                      setCopied(false);
                    }}
                  >{t(heard ? 'soundYes' : 'soundNo')}</button>
                ))}
              </div>
              {id !== 'tone' && voices[id].length > 0 && (
                <div className="relative ml-12 mb-1">
                  <select disabled={!!active} aria-label={t('soundChooseVoice', { language: labels[id] })}
                    className="h-11 w-full appearance-none truncate rounded-lg bg-default-100 pl-3 pr-8 text-base"
                    value={preview[id]?.voiceURI ?? ''}
                    onChange={event => {
                      setSelected({ ...selected, [id]: event.target.value });
                      setResults(previous => ({ ...previous, [id]: undefined }));
                      setCopied(false);
                    }}>
                    <option value="">{t('soundDefaultVoice')}</option>
                    {voices[id].map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
                  </select>
                  <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-2 top-3.5" />
                </div>
              )}
              {result && <div role="status" className="pb-1 pl-12 text-xs text-default-600">
                {phaseLabel(result.phase)}{result.duration !== undefined && ` · ${result.duration} ms`}
                {result.saved && <span className="block">{t('soundVoiceSaved')}</span>}
              </div>}
            </div>
          );
        })}
      </div>
      {(voices.zh.length > 0 || voices.en.length > 0) && <p className="text-xs leading-5 text-default-600">{t('soundVoicePreview')}</p>}
      {conclusion && <p role="status" className="rounded-xl bg-secondary/10 p-3 leading-6">{conclusion}</p>}
      {summary && (
        <button className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-default-100 font-medium" type="button"
          onClick={async () => {
            try { await navigator.clipboard.writeText(summary); setCopied(true); }
            catch { window.prompt(t('soundCopy'), summary); }
          }}>
          {copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? 'copied' : 'soundCopy')}
        </button>
      )}
    </section>
  );
}
