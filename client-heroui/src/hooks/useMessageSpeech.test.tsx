import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lastChatSpeech, useMessageSpeech } from './useMessageSpeech';
import { getMessageSpeechParts, getMessageSpeechText } from '../utils/messageSpeech';
import { saveVoiceId } from '../utils/speechVoices';

class Utterance {
  lang = '';
  voice: unknown = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  constructor(public text: string) {}
}

const chinese = { lang: 'zh-CN', name: 'Chinese' };
const english = { lang: 'en-US', name: 'English' };
const synthesis = {
  cancel: vi.fn(),
  speak: vi.fn<(utterance: Utterance) => void>(),
  getVoices: vi.fn(() => [chinese, english]),
};

beforeEach(() => {
  vi.clearAllMocks();
  synthesis.getVoices.mockReturnValue([chinese, english]);
  vi.stubGlobal('speechSynthesis', synthesis);
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
});

afterEach(() => {
  cleanup();
  saveVoiceId('zh', '');
  saveVoiceId('en', '');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('message read aloud', () => {
  it('keeps only the last chat event and never replaces it with diagnostic speech', () => {
    vi.useFakeTimers();
    const chat = renderHook(() => useMessageSpeech('private-id', 'Private message.'));
    act(() => chat.result.current.toggleSpeech('Private selection'));
    expect(lastChatSpeech()?.phase).toBe('requested');
    const utterance = synthesis.speak.mock.calls[0][0];
    act(() => utterance.onstart?.());
    expect(lastChatSpeech()?.phase).toBe('started');
    act(() => utterance.onend?.());
    const saved = { at: Date.now(), phase: 'ended' };
    expect(lastChatSpeech()).toEqual(saved);
    const report = vi.fn();
    const sample = renderHook(() => useMessageSpeech('sample', 'Test', report));
    act(() => sample.result.current.toggleSpeech());
    act(() => synthesis.speak.mock.calls[1][0].onerror?.({ error: 'not-allowed' }));
    expect(report).toHaveBeenLastCalledWith('blocked');
    expect(lastChatSpeech()).toEqual(saved);
    act(() => vi.advanceTimersByTime(30 * 60_000));
    expect(lastChatSpeech()).toBeNull();
  });

  it('reads prose, inline code and link labels, skipping fenced code and images', () => {
    const text = getMessageSpeechText('# 你好\n\n**Hello** [world](https://example.com).\n\nUse `npm`.\n\n```js\nsecretCode()\n```\n\n![image](picture.png)');
    expect(text).toContain('你好');
    expect(text).toContain('Hello world.');
    expect(text).toContain('Use npm.');
    expect(text).not.toMatch(/secretCode|https:|picture.png|\*\*|```/);
    expect(getMessageSpeechText('```js\ncode()\n```')).toBe('');
  });

  it('chooses Chinese and English for sentences and bounds long utterances', () => {
    expect(getMessageSpeechParts('你好，RoomTalk！\nHello world.')).toEqual([
      { text: '你好，RoomTalk！', lang: 'zh-CN' },
      { text: 'Hello world.', lang: 'en-US' },
    ]);
    const longText = '长'.repeat(700);
    const parts = getMessageSpeechParts(longText);
    expect(parts.map(part => part.text).join('')).toBe(longText);
    expect(parts.every(part => part.text.length <= 181)).toBe(true);
  });

  it('waits for a real start event and respects the system voice for each language', () => {
    const { result } = renderHook(() => useMessageSpeech('one', '你好。Hello.'));
    act(() => result.current.toggleSpeech());
    expect(result.current.status).toBe('starting');
    const utterances = synthesis.speak.mock.calls.map(call => call[0] as Utterance);
    expect(utterances.map(part => [part.lang, part.voice])).toEqual([['zh-CN', null], ['en-US', null]]);
    act(() => utterances[0].onstart?.());
    expect(result.current.status).toBe('speaking');
    act(() => utterances[0].onend?.());
    act(() => utterances[1].onstart?.());
    act(() => utterances[1].onend?.());
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('uses the confirmed local voice for its language only, including selections', () => {
    const zh = { lang: 'zh-TW', name: 'Local', localService: true, voiceURI: 'zh-one' };
    const en = { ...english, localService: false, voiceURI: 'remote' };
    synthesis.getVoices.mockReturnValue([zh, en]);
    saveVoiceId('zh', zh.voiceURI);
    saveVoiceId('en', en.voiceURI);
    const { result } = renderHook(() => useMessageSpeech('one', 'Text'));
    act(() => result.current.toggleSpeech('你好。Hello.'));
    expect(synthesis.speak.mock.calls[0][0]).toMatchObject({ lang: 'zh-TW', voice: zh });
    expect(synthesis.speak.mock.calls[1][0]).toMatchObject({ lang: 'en-US', voice: null });
    synthesis.getVoices.mockReturnValue([]);
    act(() => result.current.toggleSpeech('再见。'));
    expect(synthesis.speak.mock.calls[2][0]).toMatchObject({ lang: 'zh-CN', voice: null });
  });

  it('previews the system default without replacing the saved chat voice', () => {
    const zh = { ...chinese, localService: true, voiceURI: 'zh-one' };
    synthesis.getVoices.mockReturnValue([zh]);
    saveVoiceId('zh', zh.voiceURI);
    const preview = renderHook(() => useMessageSpeech('zh', '测试。', vi.fn(), null));
    act(() => preview.result.current.toggleSpeech());
    expect(synthesis.speak.mock.calls[0][0].voice).toBeNull();
    const chat = renderHook(() => useMessageSpeech('message', '你好。'));
    act(() => chat.result.current.toggleSpeech());
    expect(synthesis.speak.mock.calls[1][0].voice).toBe(zh);
  });

  it('releases an unstarted selection and ignores late events after retry', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMessageSpeech('one', 'Entire reply.'));
    act(() => result.current.toggleSpeech('selection'));
    const old = synthesis.speak.mock.calls[0][0];
    expect(old.text).toBe('selection');
    act(() => vi.advanceTimersByTime(8000));
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBe('timeout');
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    act(() => result.current.toggleSpeech());
    act(() => old.onstart?.());
    expect(result.current.status).toBe('starting');
    act(() => synthesis.speak.mock.calls[1][0].onstart?.());
    act(() => vi.advanceTimersByTime(10000));
    expect(result.current.status).toBe('speaking');
    expect(result.current.error).toBeNull();
  });

  it('resumes a paused queue and detects a stalled second sentence', () => {
    vi.useFakeTimers();
    const resume = vi.fn();
    vi.stubGlobal('speechSynthesis', { ...synthesis, paused: true, resume });
    const { result } = renderHook(() => useMessageSpeech('one', 'First. Second.'));
    act(() => result.current.toggleSpeech());
    expect(resume).toHaveBeenCalledOnce();
    act(() => synthesis.speak.mock.calls[0][0].onstart?.());
    act(() => synthesis.speak.mock.calls[0][0].onend?.());
    act(() => vi.advanceTimersByTime(8000));
    expect(result.current.error).toBe('timeout');
    expect(result.current.status).toBe('idle');
  });

  it('stops the previous reply and ignores its late completion/error events', () => {
    const first = renderHook(() => useMessageSpeech('one', 'First.'));
    const second = renderHook(() => useMessageSpeech('two', 'Second.'));
    act(() => first.result.current.toggleSpeech());
    const oldUtterance = synthesis.speak.mock.calls[0][0] as Utterance;
    act(() => second.result.current.toggleSpeech());
    expect(first.result.current.status).toBe('idle');
    expect(second.result.current.status).toBe('starting');
    act(() => {
      oldUtterance.onend?.();
      oldUtterance.onerror?.({ error: 'interrupted' });
    });
    expect(second.result.current.status).toBe('starting');
    expect(first.result.current.error).toBeNull();
    first.unmount();
    expect(second.result.current.status).toBe('starting');
    act(() => second.result.current.toggleSpeech());
    expect(second.result.current.status).toBe('idle');
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it('cancels when a message changes or unmounts', () => {
    const { result, rerender, unmount } = renderHook(({ content }) => useMessageSpeech('one', content), {
      initialProps: { content: 'Original.' },
    });
    act(() => result.current.toggleSpeech());
    rerender({ content: 'Edited.' });
    expect(result.current.status).toBe('idle');
    act(() => result.current.toggleSpeech());
    unmount();
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it('handles unsupported browsers, empty prose and engine errors', () => {
    const { result } = renderHook(() => useMessageSpeech('one', 'Hello.'));
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    // The property can exist without a usable constructor in restricted browsers.
    vi.stubGlobal('speechSynthesis', undefined);
    act(() => result.current.toggleSpeech());
    expect(result.current.error).toBe('unsupported');
    vi.stubGlobal('speechSynthesis', synthesis);
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    const empty = renderHook(() => useMessageSpeech('empty', '```js\ncode()\n```'));
    act(() => empty.result.current.toggleSpeech());
    expect(empty.result.current.error).toBe('empty');
    act(() => result.current.toggleSpeech());
    act(() => (synthesis.speak.mock.calls[0][0] as Utterance).onerror?.({ error: 'language-unavailable' }));
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBe('voice');
  });

  it.each([['not-allowed', 'blocked'], ['audio-busy', 'audio'], ['voice-unavailable', 'voice'], ['synthesis-failed', 'failed']])(
    'explains %s and retries just the selected text',
    (code, reason) => {
      const { result } = renderHook(() => useMessageSpeech('one', 'Entire message.'));
      act(() => result.current.toggleSpeech('selection'));
      act(() => synthesis.speak.mock.calls[0][0].onerror?.({ error: code }));
      expect(result.current.error).toBe(reason);
      act(() => result.current.retry?.());
      expect(synthesis.speak.mock.calls[1][0].text).toBe('selection');
      expect(result.current.error).toBeNull();
    },
  );

  it('lets the browser select a voice when voices have not loaded yet', () => {
    synthesis.getVoices.mockReturnValue([]);
    const { result } = renderHook(() => useMessageSpeech('one', '你好。'));
    act(() => result.current.toggleSpeech());
    expect(synthesis.speak.mock.calls[0][0]).toMatchObject({ lang: 'zh-CN', voice: null });
  });
});
