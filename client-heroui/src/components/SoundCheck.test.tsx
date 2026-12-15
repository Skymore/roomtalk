import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SoundCheck from './SoundCheck';
import { savedVoiceId, saveVoiceId } from '../utils/speechVoices';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  cleanup();
  saveVoiceId('en', '');
  vi.unstubAllGlobals();
});

it('offers late local voices and saves only a confirmed preview for chat', () => {
  const local = { voiceURI: 'local', name: 'Local', lang: 'en-US', localService: true };
  const remote = { ...local, voiceURI: 'network', name: 'Network', localService: false };
  const getVoices = vi.fn(() => [local, remote]).mockReturnValueOnce([]).mockReturnValueOnce([]);
  const synth = Object.assign(new EventTarget(), { getVoices, speak: vi.fn(), cancel: vi.fn() });
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  render(<SoundCheck />);
  expect(screen.queryByRole('combobox')).toBeNull();
  act(() => { synth.dispatchEvent(new Event('voiceschanged')); });
  expect(screen.getAllByRole('option')).toHaveLength(2);
  const choose = screen.getByRole('combobox');
  fireEvent.change(choose, { target: { value: 'local' } });
  fireEvent.click(screen.getByText('english'));
  const utterance = synth.speak.mock.calls[0][0];
  expect(utterance.voice).toBe(local);
  act(() => { utterance.onstart(); utterance.onend(); });
  expect(screen.getByRole('status').textContent).toMatch(/soundEnded · \d+ ms/);
  fireEvent.click(screen.getByText('soundNo'));
  expect(savedVoiceId('en')).toBe('');
  fireEvent.click(screen.getByText('soundYes'));
  expect(savedVoiceId('en')).toBe('local');
  fireEvent.change(choose, { target: { value: '' } });
  expect(screen.queryByText('soundYes')).toBeNull();
  expect(savedVoiceId('en')).toBe('local');
});
