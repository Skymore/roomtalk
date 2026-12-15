import { useEffect, useRef, useState } from 'react';
import { getMessageSpeechParts, getMessageSpeechText } from '../utils/messageSpeech';

// Speech synthesis has one queue for the page; starting a reply replaces the last.
let activePlayback: { stop: () => void } | null = null;

export function useMessageSpeech(messageId: string, content: string) {
  const [status, setStatus] = useState<'idle' | 'starting' | 'speaking'>('idle');
  const [error, setError] = useState<'unsupported' | 'empty' | 'failed' | 'timeout' | null>(null);
  const playbackRef = useRef<typeof activePlayback>(null);
  const utterancesRef = useRef<SpeechSynthesisUtterance[]>([]);

  useEffect(() => () => playbackRef.current?.stop(), [messageId, content]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  const toggleSpeech = (selectedText?: string) => {
    setError(null);
    if (playbackRef.current && selectedText === undefined) {
      playbackRef.current.stop();
      return;
    }
    const synthesis = window.speechSynthesis;
    if (!synthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
      setError('unsupported');
      return;
    }
    const parts = getMessageSpeechParts(selectedText ?? getMessageSpeechText(content));
    if (!parts.length) {
      setError('empty');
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
        setError('timeout');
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
        utterance.onerror = () => {
          // An explicit stop releases ownership before calling cancel().
          if (activePlayback !== playback) return;
          playback.stop();
          setError('failed');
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
    } catch {
      playback.stop();
      setError('failed');
    }
  };

  return { status, error, toggleSpeech, dismissError: () => setError(null) };
}
