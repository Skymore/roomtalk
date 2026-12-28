// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useIsTouchDevice } from './useIsTouchDevice';
import { useStickerName, useStickerUrl } from './useStickers';
import { loadStickerCatalog } from '../utils/stickerCatalog';

vi.mock('../utils/stickerCatalog', () => ({
  getStickerCatalogSync: () => null,
  loadStickerCatalog: vi.fn(async () => ({
    stickers: { smile: { keywords: ['笑'], url: '/smile.webp' } },
  })),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('chat row subscriptions', () => {
  it('shares one touch query and releases it when the last message unmounts', () => {
    const query = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal('matchMedia', matchMedia);
    const Row = () => <span>{useIsTouchDevice() ? 'touch' : 'mouse'}</span>;
    const { unmount } = render(<>{Array.from({ length: 240 }, (_, i) => <Row key={i} />)}</>);
    expect(matchMedia).toHaveBeenCalledOnce();
    expect(query.addEventListener).toHaveBeenCalledOnce();
    const change = query.addEventListener.mock.calls[0][1];
    query.matches = true;
    act(() => change());
    expect(screen.getAllByText('touch')).toHaveLength(240);
    unmount();
    expect(query.removeEventListener).toHaveBeenCalledExactlyOnceWith('change', change);
  });

  it('does not subscribe plain messages to the sticker catalog and loads it when needed', async () => {
    const Row = ({ id }: { id?: string }) => <span>{useStickerName(id)}{useStickerUrl(id)}</span>;
    const { rerender } = render(<>{Array.from({ length: 240 }, (_, i) => <Row key={i} />)}</>);
    expect(loadStickerCatalog).not.toHaveBeenCalled();
    rerender(<><Row key={0} id="smile" /></>);
    await waitFor(() => expect(screen.getByText(/笑.*smile.webp/)).toBeTruthy());
  });
});
