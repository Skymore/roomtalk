// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LivePhoto } from './LivePhoto';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../utils/livePhoto', () => ({
  displayCover: async (cover: Blob) => cover,
  readLivePhoto: async (_file: Blob, _limit?: number, coverOnly = false) => ({
    cover: new Blob(['photo']),
    video: coverOnly ? undefined : new Blob(['movie']),
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Live Photo preview', () => {
  it('keeps only the still for a quoted photo and releases all object URLs when switching modes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('live')));
    let counter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:photo-${counter++}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const { rerender, unmount } = render(<LivePhoto src="blob:original" coverOnly />);
    await screen.findByRole('img');
    expect(URL.createObjectURL).toHaveBeenCalledOnce();

    rerender(<LivePhoto src="blob:original" />);
    const player = await screen.findByRole('button');
    expect(player.querySelector('video')?.src).toBe('blob:photo-2');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:photo-0');
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  });
});
