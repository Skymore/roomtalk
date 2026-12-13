// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonalAgentFiles } from './PersonalAgentFiles';

const api = vi.hoisted(() => ({ readPersonalAgentFiles: vi.fn(), readPersonalAgentFile: vi.fn() }));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('@iconify/react', () => ({ Icon: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:preview');
    static revokeObjectURL = vi.fn();
  });
  api.readPersonalAgentFiles.mockImplementation(async (_clientId: string, _offset: number, id: string) => ({
    files: id ? [{ id, name: id + '.pdf', fields: [] }] : [], total: id ? 1 : 0,
  }));
  api.readPersonalAgentFile.mockResolvedValue(new Blob());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('discards an older PDF response when switching detail views', async () => {
  let release!: (value: Blob) => void;
  api.readPersonalAgentFile.mockReturnValueOnce(new Promise<Blob>(resolve => { release = resolve; }));
  const props = { clientId: 'owner', showError: vi.fn(), detailOnly: true };
  const view = render(<PersonalAgentFiles {...props} initialFileId="old" />);
  await waitFor(() => expect(api.readPersonalAgentFile).toHaveBeenCalledWith('owner', 'old'));
  view.rerender(<PersonalAgentFiles {...props} initialFileId="new" />);
  await screen.findByTitle('new.pdf');
  await act(async () => { release(new Blob()); });
  expect(screen.queryByTitle('old.pdf')).toBeNull();
  expect(screen.getByTitle('new.pdf')).toBeTruthy();
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(2);
});

it('releases the current preview before the next PDF loads', async () => {
  const props = { clientId: 'owner', showError: vi.fn(), detailOnly: true };
  const view = render(<PersonalAgentFiles {...props} initialFileId="old" />);
  await screen.findByTitle('old.pdf');
  api.readPersonalAgentFile.mockReturnValueOnce(new Promise(() => {}));
  view.rerender(<PersonalAgentFiles {...props} initialFileId="new" />);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  await waitFor(() => expect(screen.queryByTitle('old.pdf')).toBeNull());
});
