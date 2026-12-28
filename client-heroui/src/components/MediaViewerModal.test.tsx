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
vi.mock('@iconify/react', () => ({
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} aria-hidden="true" />,
}));

const photo = (assetId: string, day: number) => ({
  assetId, kind: 'image', mimeType: 'image/jpeg',
  createdAt: new Date(2026, 0, day, 12).toISOString(), url: 'https://media.example/' + assetId,
});
const props = {
  isOpen: true, roomId: 'room', assetId: 'one', src: 'blob:cached', kind: 'image' as const,
  title: 'Viewer', alt: 'Photo', onClose: vi.fn(),
};

const touch = (element: Element, type: string, pointerId: number, clientX: number, clientY = 250) => {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(element, event);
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
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', around: 'one', limit: 36 });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    expect(screen.getByText('mediaHistoryFilterAll').closest('button')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('starts at an older message and pages both ways without losing either cursor', async () => {
    history.mockResolvedValueOnce({
      items: [photo('two', 2), photo('one', 1), photo('zero', 0)],
      hasMore: true, nextCursor: 'older', newerCursor: 'newer',
    }).mockResolvedValueOnce({
      items: [photo('four', 4), photo('three', 3)], hasMore: false, newerCursor: null,
    }).mockResolvedValueOnce({
      items: [photo('minus-one', -1), photo('minus-two', -2)], hasMore: false,
    });
    render(<MediaViewerModal {...props} />);
    await screen.findByLabelText('previousMedia');
    expect(history).toHaveBeenCalledExactlyOnceWith({ roomId: 'room', around: 'one', limit: 36 });
    const active = () => document.querySelector('[data-active-media="true"] img')?.getAttribute('src');
    const navigate = async (key: string) => act(async () => { fireEvent.keyDown(window, { key }); });
    await navigate('ArrowRight');
    expect(active()).toBe(photo('two', 2).url);
    await navigate('ArrowRight');
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', after: 'newer', limit: 36 });
    expect(active()).toBe(photo('three', 3).url);
    for (let index = 0; index < 4; index++) await navigate('ArrowLeft');
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', before: 'older', limit: 36 });
    expect(active()).toBe(photo('minus-one', -1).url);
  });

  it('keeps the current slide visible while swiping beyond the loaded edge', async () => {
    let finish!: () => void;
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: false, newerCursor: 'newer' })
      .mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ items: [photo('two', 2)], hasMore: false });
      }));
    render(<MediaViewerModal {...props} />);
    await screen.findByLabelText('nextMedia');
    const stage = screen.getByTestId('media-viewer-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 390 });
    touch(stage, 'pointerdown', 1, 300);
    touch(stage, 'pointermove', 1, 65);
    touch(stage, 'pointerup', 1, 65);
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', after: 'newer', limit: 36 });
    await new Promise(requestAnimationFrame);
    expect(screen.getByTestId('media-carousel-track').style.transform).toBe('translate3d(0px, 0, 0)');
    await act(async () => finish());
    expect(stage.querySelector('[data-active-media="true"] img')?.getAttribute('src')).toBe(photo('two', 2).url);
  });

  it.each(['older', 'newer'])('honors a swipe toward %s photos while grid prefetch is pending', async edge => {
    let resolvePage!: () => void;
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: true, nextCursor: 'older', newerCursor: 'newer' })
      .mockImplementationOnce(() => new Promise(resolve => {
        resolvePage = () => resolve({ items: [photo('zero', 0)], hasMore: false });
      }))
      .mockResolvedValueOnce({ items: [photo('two', 2)], hasMore: false });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    const grid = screen.getByTestId('media-history-scroll-container');
    fireEvent.scroll(grid);
    expect(history).toHaveBeenCalledTimes(2);
    fireEvent.click(within(grid).getByLabelText('openMediaItem'));
    const stage = screen.getByTestId('history-media-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 390 });
    const older = edge === 'older';
    touch(stage, 'pointerdown', 1, older ? 65 : 300);
    touch(stage, 'pointermove', 1, older ? 300 : 65);
    touch(stage, 'pointerup', 1, older ? 300 : 65);
    await act(async () => resolvePage());
    expect(history).toHaveBeenCalledTimes(older ? 2 : 3);
    expect(stage.querySelector('[data-active-media="true"] img')?.getAttribute('src'))
      .toBe(older ? photo('zero', 0).url : photo('two', 2).url);
  });

  it('cancels a slow edge swipe if the reader has returned to the grid', async () => {
    let finish!: () => void;
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: false, newerCursor: 'newer' })
      .mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ items: [photo('two', 2)], hasMore: false });
      }));
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    const selected = screen.getByLabelText('openMediaItem');
    fireEvent.click(selected);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(history).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByLabelText('backToMediaHistory'));
    await act(async () => finish());
    expect(screen.getAllByLabelText('openMediaItem')).toHaveLength(2);
    expect(selected.getAttribute('aria-current')).toBe('true');
  });

  it.each(['back', 'escape'])('reveals an offscreen selected photo on return via %s', async exit => {
    history.mockResolvedValueOnce({ items: [photo('two', 2), photo('one', 1)], hasMore: false });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    const grid = screen.getByTestId('media-history-scroll-container');
    const [first, second] = within(grid).getAllByLabelText('openMediaItem');
    Object.defineProperty(grid, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(second, 'offsetHeight', { configurable: true, value: 80 });
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 400));
    vi.spyOn(second, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -40 - grid.scrollTop, 80, 80));
    grid.scrollTop = -1050;
    fireEvent.click(first);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    if (exit === 'back') fireEvent.click(screen.getByLabelText('backToMediaHistory'));
    else fireEvent.keyDown(window, { key: 'Escape' });
    expect(second.getAttribute('aria-current')).toBe('true');
    expect(grid.scrollTop).toBe(-200);
  });

  it('does not announce a delayed share on a different photo', async () => {
    let resolveShare!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { resolveShare = resolve; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    history.mockResolvedValueOnce({ items: [photo('two', 2), photo('one', 1)], hasMore: false });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    await act(async () => { fireEvent.click(screen.getByLabelText('shareMedia')); });
    expect(writeText).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await act(async () => resolveShare());
    expect(screen.queryByText('shareSucceeded')).toBeNull();
  });

  it('does not overwrite the clipboard with a stale share when signing finishes after a swipe', async () => {
    let finish!: () => void;
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    download.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ url: 'https://media.example/old' });
    }));
    history.mockResolvedValueOnce({ items: [photo('two', 2), photo('one', 1)], hasMore: false });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('shareMedia'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await act(async () => { fireEvent.click(screen.getByLabelText('shareMedia')); });
    await act(async () => finish());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://media.example/fresh');
  });

  it('offers retry when an active photo stalls without a load or error event', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => { render(<MediaViewerModal {...props} historyEnabled={false} />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
      expect(screen.queryByText('imageLoadFailed')).toBeTruthy();
      await act(async () => { fireEvent.click(screen.getByText('retry')); });
      expect(screen.getByAltText('Photo').getAttribute('src')).toBe('https://media.example/fresh');
      fireEvent.load(screen.getByAltText('Photo'));
      await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
      expect(screen.queryByText('imageLoadFailed')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not join a photo outside the history window to unrelated recent photos', async () => {
    history.mockResolvedValueOnce({ items: [photo('recent', 15)], hasMore: true, nextCursor: 'older' });
    await act(async () => { render(<MediaViewerModal {...props} createdAt={photo('one', 1).createdAt} />); });
    expect(screen.queryByLabelText('nextMedia')).toBeNull();
    expect(screen.queryByLabelText('previousMedia')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(history).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    expect(screen.getByLabelText('openMediaItem')).toBeTruthy();
  });

  it('loads newer photos at the bottom of the grid and preserves the current selection', async () => {
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: false, newerCursor: 'newer' })
      .mockResolvedValueOnce({ items: [photo('two', 2)], hasMore: false, newerCursor: null });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    const grid = screen.getByTestId('media-history-scroll-container');
    const selected = within(grid).getByLabelText('openMediaItem');
    Object.defineProperty(grid, 'scrollHeight', {
      configurable: true,
      get: () => grid.querySelectorAll('[data-media-cell]').length === 1 ? 900 : 1200,
    });
    grid.scrollTop = -50;
    await act(async () => { fireEvent.scroll(grid); });
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', after: 'newer', limit: 36 });
    expect(within(grid).getAllByLabelText('openMediaItem')).toHaveLength(2);
    expect(selected.getAttribute('aria-current')).toBe('true');
    expect(grid.scrollTop).toBe(-350);
  });

  it.each(['back', 'escape'])('restores the carousel when leaving an empty video filter via %s', async exit => {
    history.mockResolvedValueOnce({ items: [photo('two', 2), photo('one', 1)], hasMore: false })
      .mockResolvedValueOnce({ items: [], hasMore: false });
    render(<MediaViewerModal {...props} />);
    await screen.findByLabelText('nextMedia');
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    fireEvent.click(screen.getByText('mediaHistoryFilterVideos'));
    await screen.findByText('noMediaHistory');
    if (exit === 'back') fireEvent.click(screen.getByLabelText('closeMediaHistory'));
    else fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.querySelector('[data-active-media="true"] img')?.getAttribute('src')).toBe(photo('two', 2).url);
    expect(history).toHaveBeenCalledTimes(2);
  });

  it('centers All on the selected filtered photo even when it is outside the original page', async () => {
    history.mockResolvedValueOnce({ items: [photo('one', 1)], hasMore: false })
      .mockResolvedValueOnce({ items: [photo('far', 20), photo('one', 1)], hasMore: false })
      .mockResolvedValueOnce({ items: [photo('after', 21), photo('far', 20), photo('before', 19)], hasMore: false });
    await act(async () => { render(<MediaViewerModal {...props} />); });
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    await act(async () => { fireEvent.click(screen.getByText('mediaHistoryFilterImages')); });
    fireEvent.click(screen.getAllByLabelText('openMediaItem')[1]);
    fireEvent.click(screen.getByLabelText('backToMediaHistory'));
    await act(async () => { fireEvent.click(screen.getByText('mediaHistoryFilterAll')); });
    expect(history).toHaveBeenLastCalledWith({ roomId: 'room', around: 'far', limit: 36 });
    const selected = screen.getAllByLabelText('openMediaItem')[1];
    expect(selected.getAttribute('aria-current')).toBe('true');
    fireEvent.click(selected);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(document.querySelector('[data-active-media="true"] img')?.getAttribute('src')).toBe(photo('before', 19).url);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.querySelector('[data-active-media="true"] img')?.getAttribute('src')).toBe(photo('after', 21).url);
  });

  it('navigates local drafts without fetching room history or signed URLs', async () => {
    render(<MediaViewerModal {...props} roomId="" assetId={undefined} localItems={[
      { kind: 'image', src: props.src }, { kind: 'image', src: 'blob:next' },
    ]} />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.querySelector('[data-active-media="true"] img')?.getAttribute('src')).toBe('blob:next');
    expect(history).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('uses a fresh link after preview retry and reports rejected downloads as failures', async () => {
    const fetchMedia = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    vi.stubGlobal('fetch', fetchMedia);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<MediaViewerModal {...props} src="https://media.example/expired" />);
      fireEvent.error(screen.getByAltText('Photo'));
      fireEvent.click(screen.getByText('retry'));
      await waitFor(() => expect(screen.getByAltText('Photo').getAttribute('src')).toBe('https://media.example/fresh'));
      await act(async () => { fireEvent.click(screen.getByLabelText('downloadMedia')); });
      expect(fetchMedia).toHaveBeenCalledWith('https://media.example/fresh');
      expect(click).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toBe('downloadFailed');
      expect(screen.queryByText('downloadSucceeded')).toBeNull();
    } finally {
      click.mockRestore();
      error.mockRestore();
    }
  });

  it('keeps the same columns across month boundaries, repeated older pages and overlaps', async () => {
    history.mockResolvedValueOnce({
      items: [photo('three', 3), photo('two', 2)], hasMore: true, nextCursor: 'older',
    }).mockResolvedValueOnce({
      items: [photo('two', 2), photo('one', 1), photo('zero', 0)], hasMore: true, nextCursor: 'oldest',
    }).mockResolvedValueOnce({
      items: [photo('minus-one', -1), photo('minus-two', -2)], hasMore: false,
    });
    render(<MediaViewerModal {...props} />);
    fireEvent.click(await screen.findByLabelText('openMediaHistory'));
    const grid = await screen.findByTestId('media-history-scroll-container');
    const cells = () => within(grid).getAllByLabelText('openMediaItem');
    const [second] = await within(grid).findAllByLabelText('openMediaItem');
    const january = second.parentElement!;
    await act(async () => { fireEvent.scroll(grid); });
    expect(cells()).toHaveLength(4);
    expect(cells()[2]).toBe(second);
    expect(january.style.getPropertyValue('--start-4')).toBe('4');
    expect(january.style.getPropertyValue('--start-6')).toBe('6');
    await act(async () => { fireEvent.scroll(grid); });
    expect(cells()).toHaveLength(6);
    expect(january.style.getPropertyValue('--start-4')).toBe('4');
    expect(cells()[0].parentElement!.style.getPropertyValue('--start-4')).toBe('3');
    expect(cells()[0].parentElement!.style.getPropertyValue('--start-8')).toBe('7');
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
    touch(image, 'pointerdown', 1, 100);
    touch(image, 'pointerdown', 2, 200);
    touch(image, 'pointermove', 2, 300);
    touch(image, 'pointerup', 2, 300);
    expect(image.style.transform).toContain('scale(2)');
    touch(image, 'pointermove', 1, 100, 340);
    touch(image, 'pointerup', 1, 100, 340);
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
