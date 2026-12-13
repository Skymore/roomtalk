// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaViewerModal } from './MediaViewerModal';

const { history, download } = vi.hoisted(() => ({ history: vi.fn(), download: vi.fn() }));
vi.mock('../utils/socket', () => ({
  getRoomMediaHistory: history,
  getMediaDownloadUrl: download,
  getMediaThumbnailUrl: async ({ assetId }: { assetId: string }) => ({ url: 'https://thumb.example/' + assetId }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const photo = (assetId: string, day: number) => ({
  assetId, kind: 'image', mimeType: 'image/jpeg',
  createdAt: new Date(2026, 0, day, 12).toISOString(), url: 'https://media.example/' + assetId,
});
const props = {
  isOpen: true, roomId: 'room', assetId: 'one', src: 'blob:cached', kind: 'image' as const,
  title: 'Viewer', alt: 'Photo', onClose: vi.fn(),
};

describe('Media viewer', () => {
  beforeEach(() => {
    history.mockResolvedValue({ items: [photo('one', 1)], hasMore: false });
    download.mockResolvedValue({ url: 'https://media.example/fresh' });
  });

  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it('drops stale filters and reloads new photos when the same viewer reopens', async () => {
    const { rerender } = render(<MediaViewerModal {...props} />);
    fireEvent.click(await screen.findByLabelText('openMediaHistory'));
    await screen.findByLabelText('openMediaItem');
    history.mockResolvedValueOnce({ items: [], hasMore: false });
    fireEvent.click(screen.getByText('mediaHistoryFilterVideos'));
    await screen.findByText('noMediaHistory');
    rerender(<MediaViewerModal {...props} isOpen={false} />);
    history.mockResolvedValueOnce({ items: [photo('two', 2), photo('one', 1)], hasMore: false });
    rerender(<MediaViewerModal {...props} />);
    await screen.findByLabelText('nextMedia');
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', before: null, limit: 36 });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    expect(screen.getByText('mediaHistoryFilterAll').closest('button')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('preserves the visible cell when older photos reflow a partially filled row', async () => {
    history.mockResolvedValueOnce({
      items: [photo('four', 4), photo('three', 3), photo('two', 2), photo('one', 1)],
      hasMore: true, nextCursor: 'previous',
    });
    let finishPage!: () => void;
    history.mockImplementationOnce(() => new Promise(resolve => {
      finishPage = () => resolve({ items: [{ ...photo('zero', 1), createdAt: new Date(2026, 0, 1, 0).toISOString() }], hasMore: false });
    }));
    render(<MediaViewerModal {...props} />);
    fireEvent.click(await screen.findByLabelText('openMediaHistory'));
    const grid = await screen.findByTestId('media-history-scroll-container');
    const [first] = await within(grid).findAllByLabelText('openMediaItem');
    // Prepending one item can add a whole row at the bottom without moving the first row.
    Object.defineProperty(grid, 'scrollHeight', { configurable: true, value: 600 });
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 88 - grid.scrollTop, 80, 80));
    grid.scrollTop = 40;
    fireEvent.scroll(grid);
    grid.scrollTop = 60;
    Object.defineProperty(grid, 'scrollHeight', { configurable: true, value: 680 });
    await act(async () => finishPage());
    expect(grid.scrollTop).toBe(60);
  });

  it('allows paging a new filter while the old filter is still pending', async () => {
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: true, nextCursor: 'old' })
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce({ items: [photo('two', 2)], hasMore: true, nextCursor: 'new' });
    render(<MediaViewerModal {...props} />);
    fireEvent.click(await screen.findByLabelText('openMediaHistory'));
    const grid = await screen.findByTestId('media-history-scroll-container');
    await within(grid).findByLabelText('openMediaItem');
    fireEvent.scroll(grid);
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ before: 'old' }));
    fireEvent.click(screen.getByText('mediaHistoryFilterImages'));
    await within(grid).findByLabelText('openMediaItem');
    fireEvent.scroll(grid);
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ before: 'new', kind: 'image' }));
  });

  it('can request a fresh video source after a loading error', async () => {
    render(<MediaViewerModal {...props} historyEnabled={false} kind="video" />);
    const stage = await screen.findByTestId('media-viewer-stage');
    const video = stage.querySelector('video')!;
    fireEvent.loadedMetadata(video);
    fireEvent.error(video);
    expect(within(stage).getByText('downloadMedia')).toBeTruthy();
    fireEvent.click(within(stage).getByText('retry'));
    await waitFor(() => expect(stage.querySelector('video')?.getAttribute('src')).toBe('https://media.example/fresh'));
  });

  it('continues panning from the remaining finger when a pinch ends', async () => {
    render(<MediaViewerModal {...props} historyEnabled={false} />);
    const stage = await screen.findByTestId('media-viewer-stage');
    const image = within(stage).getByAltText('Photo');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 500 });
    const touch = (type: string, pointerId: number, clientX: number, clientY = 250) => {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
      Object.defineProperty(event, 'pointerId', { value: pointerId });
      fireEvent(image, event);
    };
    touch('pointerdown', 1, 100);
    touch('pointerdown', 2, 200);
    touch('pointermove', 2, 300);
    touch('pointerup', 2, 300);
    expect(image.style.transform).toContain('scale(2)');
    touch('pointermove', 1, 100, 340);
    touch('pointerup', 1, 100, 340);
    expect(image.style.transform).toContain('50px, 90px');
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('copies a fresh network URL when a cached photo cannot be shared as a file', async () => {
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<MediaViewerModal {...props} />);
    fireEvent.click(await screen.findByLabelText('shareMedia'));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith('https://media.example/fresh');
    expect(download).toHaveBeenCalledWith({ roomId: 'room', assetId: 'one' });
  });
});
