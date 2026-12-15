import { useEffect, useRef, useState } from 'react';
import { getMessageSpeechParts, getMessageSpeechText } from '../utils/messageSpeech';
import { chatVoices } from '../utils/speechVoices';

// Speech synthesis has one queue for the page; starting a reply replaces the last.
let activePlayback: { stop: () => void } | null = null;

type SpeechError = 'unsupported' | 'empty' | 'failed' | 'timeout' | 'blocked' | 'audio' | 'voice';

function speechError(code: string): SpeechError {
  if (code === 'not-allowed' || code === 'NotAllowedError') return 'blocked';
  if (code === 'audio-busy' || code === 'audio-hardware') return 'audio';
  if (code === 'language-unavailable' || code === 'voice-unavailable') return 'voice';
  return 'failed';
}

export type SpeechPhase = 'requested' | 'started' | 'ended' | 'stopped' | SpeechError;
const lastSpeechKey = 'roomtalk-last-speech';

function recordSpeech(phase: SpeechPhase) {
  // Keep just the last playback event. Never store the message, room or voice.
  try {
    localStorage.setItem(lastSpeechKey, JSON.stringify({ phase, at: Date.now() }));
  } catch { /* Storage may be disabled. Playback should still work. */ }
}

export function lastChatSpeech(): { phase: SpeechPhase; at: number } | null {
  try {
    const event = JSON.parse(localStorage.getItem(lastSpeechKey) || 'null');
    return event && Date.now() - event.at < 30 * 60_000 ? event : null;
  } catch { return null; }
}

export function useMessageSpeech(messageId: string, content: string, report = recordSpeech, previewVoice?: SpeechSynthesisVoice | null) {
  const [status, setStatus] = useState<'idle' | 'starting' | 'speaking'>('idle');
  const [failure, setFailure] = useState<{ reason: SpeechError; selectedText?: string } | null>(null);
  const error = failure?.reason ?? null;
  const playbackRef = useRef<typeof activePlayback>(null);
  const utterancesRef = useRef<SpeechSynthesisUtterance[]>([]);

  useEffect(() => () => playbackRef.current?.stop(), [messageId, content]);
  useEffect(() => {
    if (!failure) return;
    const timer = window.setTimeout(() => setFailure(null), 6000);
    return () => window.clearTimeout(timer);
  }, [failure]);

  const toggleSpeech = (selectedText?: string) => {
    setFailure(null);
    if (playbackRef.current && selectedText === undefined) {
      playbackRef.current.stop();
      return;
    }
    const fail = (reason: SpeechError) => {
      report(reason);
      setFailure({ reason, selectedText });
    };
    activePlayback?.stop();
    report('requested');
    const synthesis = window.speechSynthesis;
    if (!synthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
      fail('unsupported');
      return;
    }
    const parts = getMessageSpeechParts(selectedText ?? getMessageSpeechText(content));
    if (!parts.length) {
      fail('empty');
      return;
    }

    let startTimer: number;
    const finish = (cancel: boolean) => {
      if (activePlayback !== playback) return;
      window.clearTimeout(startTimer);
      activePlayback = null;
      playbackRef.current = null;
      utterancesRef.current = [];
      setStatus('idle');
      if (cancel) synthesis.cancel();
    };
    const playback = { stop: () => {
      finish(true);
      report('stopped');
    } };
    activePlayback = playback;
    playbackRef.current = playback;
    setStatus('starting');
    const waitForStart = () => {
      startTimer = window.setTimeout(() => {
        if (activePlayback !== playback) return;
        finish(true);
        fail('timeout');
      }, 8000);
    };

    try {
      // null explicitly previews the system default, even if a voice is saved.
      const voices: Record<string, SpeechSynthesisVoice | undefined> = previewVoice === undefined ? chatVoices() : {};
      utterancesRef.current = parts.map((part, index) => {
        const utterance = new SpeechSynthesisUtterance(part.text);
        const voice = previewVoice ?? voices[part.lang];
        utterance.lang = voice?.lang ?? part.lang;
        if (voice) utterance.voice = voice;
        utterance.onstart = () => {
          if (activePlayback !== playback) return;
          window.clearTimeout(startTimer);
          if (index === 0) report('started');
          setStatus('speaking');
        };
        utterance.onend = () => {
          if (activePlayback !== playback) return;
          window.clearTimeout(startTimer);
          if (index === parts.length - 1) {
            finish(false);
            report('ended');
          } else waitForStart();
        };
        utterance.onerror = event => {
          // An explicit stop releases ownership before calling cancel().
          if (activePlayback !== playback) return;
          finish(true);
          fail(speechError(event.error));
        };
        return utterance;
      });
      if (synthesis.paused) synthesis.resume();
      waitForStart();
      // Keep speak synchronous with the menu press for browsers requiring activation.
      for (const utterance of utterancesRef.current) {
        if (activePlayback !== playback) break;
        synthesis.speak(utterance);
      }
    } catch (cause) {
      finish(true);
      fail(speechError(cause instanceof Error ? cause.name : ''));
    }
  };

  // Retry from a fresh user gesture, preserving the original selection.
  const retry = failure && error !== 'unsupported' && error !== 'empty'
    ? () => toggleSpeech(failure.selectedText)
    : undefined;
  return { status, error, toggleSpeech, retry, dismissError: () => setFailure(null) };
}
