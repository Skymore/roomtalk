import { useEffect, useRef, useState } from 'react';
import { getMessageSpeechParts, getMessageSpeechText } from '../utils/messageSpeech';

// Speech synthesis has one queue for the page; starting a reply replaces the last.
let activePlayback: { stop: () => void } | null = null;

type SpeechError = 'unsupported' | 'empty' | 'failed' | 'timeout' | 'blocked' | 'audio' | 'voice';

function speechError(code: string): SpeechError {
  if (code === 'not-allowed' || code === 'NotAllowedError') return 'blocked';
  if (code === 'audio-busy' || code === 'audio-hardware') return 'audio';
  if (code === 'language-unavailable' || code === 'voice-unavailable') return 'voice';
  return 'failed';
}

export function useMessageSpeech(messageId: string, content: string) {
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
    const synthesis = window.speechSynthesis;
    if (!synthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
      setFailure({ reason: 'unsupported' });
      return;
    }
    const parts = getMessageSpeechParts(selectedText ?? getMessageSpeechText(content));
    if (!parts.length) {
      setFailure({ reason: 'empty' });
      return;
    }

    activePlayback?.stop();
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
    const playback = { stop: () => finish(true) };
    activePlayback = playback;
    playbackRef.current = playback;
    setStatus('starting');
    const waitForStart = () => {
      startTimer = window.setTimeout(() => {
        if (activePlayback !== playback) return;
        playback.stop();
        setFailure({ reason: 'timeout', selectedText });
      }, 8000);
    };

    try {
      utterancesRef.current = parts.map((part, index) => {
        const utterance = new SpeechSynthesisUtterance(part.text);
        // Let the OS choose the user's voice for this language. List order
        // varies by browser and may start with a novelty voice.
        utterance.lang = part.lang;
        utterance.onstart = () => {
          if (activePlayback !== playback) return;
          window.clearTimeout(startTimer);
          setStatus('speaking');
        };
        utterance.onend = () => {
          if (activePlayback !== playback) return;
          window.clearTimeout(startTimer);
          if (index === parts.length - 1) finish(false);
          else waitForStart();
        };
        utterance.onerror = event => {
          // An explicit stop releases ownership before calling cancel().
          if (activePlayback !== playback) return;
          playback.stop();
          setFailure({ reason: speechError(event.error), selectedText });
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
      playback.stop();
      setFailure({ reason: speechError(cause instanceof Error ? cause.name : ''), selectedText });
    }
  };

  // Retry from a fresh user gesture, preserving the original selection.
  const retry = failure && error !== 'unsupported' && error !== 'empty'
    ? () => toggleSpeech(failure.selectedText)
    : undefined;
  return { status, error, toggleSpeech, retry, dismissError: () => setFailure(null) };
}
