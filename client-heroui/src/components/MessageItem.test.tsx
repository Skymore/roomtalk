// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Message, RoomPermissions } from '../utils/types';
import { getSenderColorTheme } from '../utils/userProfile';
import * as mediaCache from '../utils/mediaCache';
import { cancelRegisteredMediaUpload, clearRegisteredMediaUploadsForTests, registerMediaUploadTask } from '../utils/mediaUploadTasks';
import { MediaViewerModal } from './MediaViewerModal';
import { MessageItem } from './MessageItem';

const getMediaDownloadUrlMock = vi.hoisted(() => vi.fn());
const getMediaThumbnailUrlMock = vi.hoisted(() => vi.fn());
const getRoomMediaHistoryMock = vi.hoisted(() => vi.fn());
const getAudioTranscriptionMock = vi.hoisted(() => vi.fn());
const requestAudioTranscriptionMock = vi.hoisted(() => vi.fn());
const saveUrlAsFileMock = vi.hoisted(() => vi.fn());
const downloadMediaUrlMock = vi.hoisted(() => vi.fn());
const downloadMediaBlobMock = vi.hoisted(() => vi.fn());
const sendA2UIActionMock = vi.hoisted(() => vi.fn());

vi.mock('../utils/socket', () => ({
  clientId: 'viewer',
  getAudioTranscription: getAudioTranscriptionMock,
  getMediaDownloadUrl: getMediaDownloadUrlMock,
  getMediaThumbnailUrl: getMediaThumbnailUrlMock,
  getRoomMediaHistory: getRoomMediaHistoryMock,
  requestAudioTranscription: requestAudioTranscriptionMock,
  sendA2UIAction: sendA2UIActionMock,
}));

vi.mock('../utils/mediaDownload', () => ({
  buildMediaFilename: (message: Message) => message.mediaAsset?.filename || 'download.bin',
  saveUrlAsFile: saveUrlAsFileMock,
  downloadMediaUrl: downloadMediaUrlMock,
  downloadMediaBlob: downloadMediaBlobMock,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) => values?.name ? `${key}:${values.name}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('./MarkdownContent', () => ({
  MarkdownContent: ({ content }: { content: string }) => <span>{content}</span>,
}));

vi.mock('../hooks/useStickers', () => ({
  useStickerUrl: (id?: string) => id ? `https://stickers.example/${id}.webp` : undefined,
  useStickerName: (id?: string) => id ? '开心小狐' : undefined,
}));

vi.mock('@pierre/diffs/react', () => ({
  FileDiff: ({ fileDiff }: { fileDiff: { name?: string } }) => (
    <div data-testid="file-diff">{fileDiff.name}</div>
  ),
}));

vi.mock('./A2UIRenderer', () => ({
  A2UIRenderer: ({ onAction }: any) => (
    <button
      type="button"
      onClick={() => onAction?.({
        name: 'refresh',
        surfaceId: 'surface-1',
        sourceComponentId: 'refresh_btn',
        timestamp: '2026-05-03T10:00:00.000Z',
        context: { followUp: true },
      })}
    >
      a2ui-action
    </button>
  ),
}));

const openMenu = () => fireEvent.contextMenu(screen.getByTestId('message-item'));
const action = (name: string) => screen.getByRole('menuitem', { name });

const message = {
  id: 'reply',
  clientId: 'sender',
  username: 'Grace',
  content: 'follow up',
  roomId: 'room-1',
  timestamp: '2026-05-03T10:00:00.000Z',
  messageType: 'text',
  replyTo: {
    messageId: 'quoted',
    username: 'Ada',
    messageType: 'text',
    preview: 'original question',
  },
} as Message;

describe('MessageItem replies', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, 'CSS', {
      configurable: true,
      value: {
        ...(window.CSS || {}),
        escape: window.CSS?.escape || ((value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&')),
      },
    });
    Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', {
      configurable: true,
      value: vi.fn(),
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [],
      hasMore: false,
      nextCursor: null,
    });
    getMediaThumbnailUrlMock.mockImplementation(({ assetId }: { assetId: string }) => Promise.resolve({
      url: `https://thumbnail.example/${assetId}.webp`,
      expiresAt: '2026-05-03T11:15:00.000Z',
    }));
    getAudioTranscriptionMock.mockResolvedValue({
      assetId: 'audio-1',
      roomId: 'room-1',
      messageId: 'audio-message',
      status: 'not_requested',
    });
  });

  afterEach(() => {
    cleanup();
    clearRegisteredMediaUploadsForTests();
    vi.useRealTimers();
    document.getElementById('roomtalk-pierre-file-icon-sprite')?.remove();
    getMediaDownloadUrlMock.mockReset();
    getMediaThumbnailUrlMock.mockReset();
    getRoomMediaHistoryMock.mockReset();
    getAudioTranscriptionMock.mockReset();
    requestAudioTranscriptionMock.mockReset();
    saveUrlAsFileMock.mockReset();
    downloadMediaUrlMock.mockReset();
    downloadMediaBlobMock.mockReset();
    sendA2UIActionMock.mockReset();
    vi.unstubAllGlobals();
    document.getElementById('root')?.remove();
  });

  it('keeps actions off the timeline and opens them by long press or keyboard', async ({ onTestFinished }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('pointer: coarse'),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
    }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    onTestFinished(() => {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    });
    const onReply = vi.fn();
    const props = { roomPermissions: null, onStartEdit: vi.fn(), onDeleteMessage: vi.fn(), onReply };
    const { rerender } = render(<MessageItem message={message} {...props} />);
    const body = screen.getByText('follow up');
    expect(screen.queryByRole('button', { name: 'copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'replyToMessage' })).toBeNull();
    vi.useFakeTimers();
    try {
      fireEvent.touchStart(body, { touches: [{ clientX: 70, clientY: 70 }] });
      act(() => vi.advanceTimersByTime(400));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.touchMove(body, { touches: [{ clientX: 70, clientY: 46 }] });
      act(() => vi.advanceTimersByTime(100));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.touchStart(body, { touches: [{ clientX: 70, clientY: 70 }] });
      act(() => vi.advanceTimersByTime(450));
      fireEvent.touchEnd(body);
      expect(action('replyToMessage')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    fireEvent.click(action('copy'));
    expect(writeText).toHaveBeenCalledWith(message.content);
    await screen.findByText('copied');
    expect(screen.queryByRole('menu')).toBeNull();
    rerender(<MessageItem message={{ ...message, reactions: [{ type: 'like', clientId: 'other' }] }} {...props} />);
    fireEvent.keyDown(screen.getByRole('article'), { key: 'F10', shiftKey: true });
    fireEvent.click(action('replyToMessage'));
    expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ id: message.id }));
  });

  it.each(['pending', 'failed'] as const)('hides Reply for a %s local message until saved', state => {
    const onReply = vi.fn();
    const props = { roomPermissions: null, onStartEdit: vi.fn(), onDeleteMessage: vi.fn(), onReply };
    const { rerender } = render(<MessageItem {...props} message={{ ...message, id: 'temp-local', deliveryStatus: state }} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'replyToMessage' })).toBeNull();
    expect(onReply).not.toHaveBeenCalled();
    rerender(<MessageItem {...props} message={message} />);
    fireEvent.click(action('replyToMessage'));
    expect(onReply).toHaveBeenCalledWith(message);
  });

  it('ignores a queued scroll after right click and closes when the message actually moves', () => {
    const { container } = render(<MessageItem message={message} roomPermissions={null} onReply={vi.fn()} />);
    const body = container.querySelector<HTMLElement>('[data-message-body]')!;
    const bounds = vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 100, 200, 80));
    openMenu();
    fireEvent.scroll(container);
    expect(screen.getByRole('menu')).toBeTruthy();
    bounds.mockReturnValue(new DOMRect(20, 80, 200, 80));
    fireEvent.scroll(container);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('ignores WebKit auto-selection on right click but preserves an existing selection', () => {
    render(<MessageItem message={message} roomPermissions={null} onReply={vi.fn()} />);
    const target = screen.getByText('follow up');
    const selection = window.getSelection()!;
    fireEvent.mouseDown(target, { button: 2 });
    selection.selectAllChildren(target);
    fireEvent.contextMenu(target);
    expect(selection.toString()).toBe('');
    fireEvent.keyDown(action('copy'), { key: 'Escape' });
    selection.selectAllChildren(target);
    fireEvent.mouseDown(target, { button: 2 });
    fireEvent.contextMenu(target);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(selection.toString()).toBe('follow up');
    selection.removeAllRanges();
  });

  it('shows the quoted text as a link without a redundant sender line', () => {
    const onReply = vi.fn();
    const onJumpToMessage = vi.fn();
    render(
      <MessageItem
        message={message}
        onJumpToMessage={onJumpToMessage}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={onReply}
      />
    );

    expect(screen.queryByText('replyingTo:Ada')).toBeNull();
    expect(screen.getByRole('button', { name: /jumpToOriginal · Ada.*original question/ })).toBeTruthy();
    fireEvent.click(screen.getByText('original question'));
    expect(onJumpToMessage).toHaveBeenCalledWith('quoted');
    expect(onReply).not.toHaveBeenCalled();

    openMenu();
    fireEvent.click(action('replyToMessage'));
    expect(onReply).toHaveBeenCalledWith(message);
  });

  it('allows a deliberate right swipe to reply without capturing scroll or quoted links', () => {
    const onReply = vi.fn();
    render(<MessageItem message={message} roomPermissions={null} onStartEdit={vi.fn()} onDeleteMessage={vi.fn()} onReply={onReply} />);
    const body = screen.getByText('follow up');
    const swipe = (target: HTMLElement, x: number, y: number) => {
      fireEvent.touchStart(target, { touches: [{ clientX: 65, clientY: 56 }] });
      fireEvent.touchEnd(target, { touches: [], changedTouches: [{ clientX: x, clientY: y }] });
    };
    swipe(body, 125, 144);
    swipe(body, 79, 58);
    swipe(screen.getByTitle('jumpToOriginal'), 147, 59);
    expect(onReply).not.toHaveBeenCalled();
    swipe(body, 147, 59);
    expect(onReply).toHaveBeenCalledExactlyOnceWith(message);
  });

  it.each([false, true])('keeps AI in the sender column without repeating the question (grouped=%s)', turnGrouped => {
    render(<MessageItem
      turnGrouped={turnGrouped}
      message={{ ...message, clientId: 'ai_assistant', messageType: 'ai', username: 'Codex' }}
      roomPermissions={null} onStartEdit={vi.fn()} onDeleteMessage={vi.fn()} onReply={vi.fn()}
    />);
    expect(screen.queryAllByText('aiBadge')).toHaveLength(turnGrouped ? 0 : 1);
    expect(screen.getByText('follow up').closest('.roomtalk-bubble.roomtalk-answer')).toBeTruthy();
    expect(screen.queryByTitle('jumpToOriginal')).toBeNull();
  });

  it('offers read aloud for ordinary text and completed AI replies and lets the reader stop it', async () => {
    class Utterance {
      lang = '';
      constructor(public text: string) {}
    }
    const synthesis = { cancel: vi.fn(), speak: vi.fn(), getVoices: () => [] };
    vi.stubGlobal('speechSynthesis', synthesis);
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    const props = {
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };
    const rendered = render(<MessageItem {...props} message={message} />);
    openMenu();
    expect(action('copy')).toBeTruthy();
    fireEvent.click(action('readAloud'));
    expect(synthesis.speak.mock.calls[0][0].text).toBe(message.content);
    act(() => synthesis.speak.mock.calls[0][0].onerror({ error: 'not-allowed' }));
    expect(screen.getByRole('alert').textContent).toBe('readAloudError_blocked');
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect(synthesis.speak.mock.calls[1][0].text).toBe(message.content);
    expect(screen.queryByRole('alert')).toBeNull();
    rendered.unmount();
    synthesis.speak.mockClear();
    synthesis.cancel.mockClear();

    const reply = { ...message, messageType: 'ai' as const, content: '你好。Hello.' };
    const ai = render(<MessageItem {...props} message={{ ...reply, status: 'streaming' }} />);
    openMenu();
    expect(screen.queryByText('readAloud')).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    ai.rerender(<MessageItem {...props} message={reply} />);
    openMenu();
    fireEvent.click(await screen.findByText('readAloud'));
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
    expect(screen.getByText('readAloudStarting')).toBeTruthy();
    act(() => synthesis.speak.mock.calls[0][0].onstart());
    expect(screen.getByText('readAloudPlaying')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'stopReadingAloud' }));
    expect(screen.queryByText('readAloudPlaying')).toBeNull();
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    openMenu();
    fireEvent.click(action('readAloud'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('stopReadingAloud'));
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it('renders the referenced sticker image', () => {
    render(
      <MessageItem
        message={{
          ...message,
          replyTo: {
            messageId: 'quoted-sticker',
            username: 'Ada',
            messageType: 'sticker',
            stickerId: 'fox/happy',
            preview: '[Sticker]',
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const sticker = screen.getByRole('img', { name: '开心小狐' });
    expect(sticker.getAttribute('src')).toBe('https://stickers.example/fox/happy.webp');
  });

  it('renders durable reaction counts and routes like toggles through the parent', async () => {
    const onSetReaction = vi.fn();
    const rendered = render(
      <MessageItem
        message={message}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onSetReaction={onSetReaction}
        onReply={vi.fn()}
      />
    );

    openMenu();
    fireEvent.click(await screen.findByText('like'));
    expect(onSetReaction).toHaveBeenLastCalledWith(message.id, 'like');

    rendered.rerender(
      <MessageItem
        message={{
          ...message,
          reactions: [
            { clientId: 'viewer', type: 'like' },
            { clientId: 'another-client', type: 'like' },
          ],
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onSetReaction={onSetReaction}
        onReply={vi.fn()}
      />
    );

    const visibleReaction = screen.getByTestId(`message-reaction-like-${message.id}`);
    expect(visibleReaction.textContent).toContain('2');
    openMenu();
    fireEvent.click(action('cancelLike'));
    expect(onSetReaction).toHaveBeenLastCalledWith(message.id, null);
  });

  it('exposes sender, time, and delivery state on the message article', () => {
    render(
      <MessageItem
        message={{ ...message, deliveryStatus: 'pending' }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const article = screen.getByRole('article', { name: /Grace.*messageSending/ });
    expect(article.getAttribute('aria-busy')).toBe('true');
  });

  it.each([
    { kind: 'file', filename: 'report.pdf', mimeType: 'application/pdf', previewUrl: undefined },
    { kind: 'image', filename: 'local.png', mimeType: 'image/png', previewUrl: 'blob:local-image' },
  ] as const)('offers retry only for a failed $kind upload with a registered task', ({ kind, filename, mimeType, previewUrl }) => {
    const file = new File(['data'], filename, { type: mimeType });
    const clientMessageId = 'client-upload';
    registerMediaUploadTask({ clientMessageId, roomId: message.roomId, file, kind, mimeType, filename });
    const pending: Message = {
      ...message,
      id: 'temp-client-upload',
      clientId: 'viewer',
      clientMessageId,
      messageType: 'media',
      content: '',
      deliveryStatus: 'pending',
      localMediaPending: true,
      localMediaPreviewUrl: previewUrl,
      mediaAsset: { id: 'local-client-upload', kind, mimeType, byteSize: file.size, filename },
    };
    const props = {
      roomPermissions: { canPost: true } as RoomPermissions,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
      onRetryDelivery: vi.fn(),
    };
    const { rerender } = render(<MessageItem {...props} message={pending} />);
    if (kind === 'image') {
      expect(screen.getByRole('img', { name: 'sharedImage' }).getAttribute('src')).toBe(previewUrl);
      expect(screen.getByRole('status', { name: 'messageSending' })).toBeTruthy();
    } else {
      expect(screen.getByText(filename)).toBeTruthy();
    }
    expect(screen.queryByLabelText('retry')).toBeNull();

    const failed: Message = { ...pending, deliveryStatus: 'failed', deliveryError: 'upload failed' };
    rerender(<MessageItem {...props} message={failed} />);
    openMenu();
    fireEvent.click(action('retry'));
    expect(props.onRetryDelivery).toHaveBeenCalledWith(failed);

    cancelRegisteredMediaUpload(clientMessageId);
    rerender(<MessageItem {...props} message={{ ...failed }} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'retry' })).toBeNull();
    expect(getMediaDownloadUrlMock).not.toHaveBeenCalled();
  });

  it('keeps the local preview visible without a second loading state after send completes', () => {
    getMediaDownloadUrlMock.mockReturnValue(new Promise(() => {}));
    render(
      <MessageItem
        message={{
          ...message,
          id: 'saved-image',
          clientId: 'viewer',
          clientMessageId: 'client-image',
          messageType: 'media',
          content: '',
          deliveryStatus: 'sent',
          localMediaPreviewUrl: 'blob:local-image',
          mediaAsset: {
            id: 'saved-image-asset',
            kind: 'image',
            mimeType: 'image/png',
            byteSize: 123,
            filename: 'local.png',
          },
        }}
        roomPermissions={{ canPost: true } as any}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const image = screen.getByRole('img', { name: 'sharedImage' });
    const shell = image.closest('.relative.inline-block') as HTMLElement;
    expect(image.getAttribute('src')).toBe('blob:local-image');
    expect(shell.getAttribute('aria-busy')).toBe('false');
    expect(screen.queryByText('loadingMedia')).toBeNull();
    expect(screen.queryByRole('status', { name: 'messageSending' })).toBeNull();
  });

  it('leaves delivery and AI lifecycle announcements to the message list', () => {
    const rendered = render(
      <MessageItem
        message={{ ...message, deliveryStatus: 'failed', deliveryError: 'network down' }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.getByRole('article', { name: /network down/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    rendered.rerender(
      <MessageItem
        message={{ ...message, clientId: 'ai_assistant', messageType: 'ai', status: 'complete', content: 'final answer' }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );
    expect(screen.getByRole('article')).toBeTruthy();
    expect(screen.queryAllByRole('status').every(status => status.textContent === '')).toBe(true);
  });

  it('disables room mutations while the restored room session is unverified', () => {
    render(
      <MessageItem
        message={{ ...message, clientId: 'viewer', messageType: 'ai', status: 'complete' }}
        roomPermissions={null}
        isInteractionDisabled
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onRefreshAI={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.queryByLabelText('edit')).toBeNull();
    expect(screen.queryByLabelText('delete')).toBeNull();
    openMenu();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('applies a stable sender outline to text message bubbles from clientId', () => {
    render(
      <MessageItem
        message={message}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const bubble = screen.getByText('follow up').closest('.roomtalk-sender-outline') as HTMLElement | null;
    const theme = getSenderColorTheme('sender');

    expect(bubble).toBeTruthy();
    expect(bubble?.style.getPropertyValue('--roomtalk-sender-outline-light')).toBe(theme.outlineLight);
    expect(bubble?.style.getPropertyValue('--roomtalk-sender-outline-dark')).toBe(theme.outlineDark);
  });

  it('treats messageType ai as an assistant message even when clientId differs', async () => {
    const onRefreshAI = vi.fn();
    render(
      <MessageItem
        message={{
          ...message,
          id: 'ai-message',
          clientId: 'provider-worker',
          username: 'Coco',
          content: 'assistant response',
          messageType: 'ai',
          status: 'complete',
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onRefreshAI={onRefreshAI}
        onReply={vi.fn()}
      />
    );

    const item = screen.getByTestId('message-item');
    expect(item.getAttribute('data-message-id')).toBe('ai-message');
    expect(screen.getByText('Coco')).toBeTruthy();
    expect(screen.getByText('assistant response')).toBeTruthy();
    openMenu();
    expect(await screen.findByText('retry')).toBeTruthy();
  });

  it('renders the legacy CodexApp assistant name as Codex', () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'legacy-codex-app-message',
          clientId: 'ai_assistant',
          username: 'CodexApp',
          content: 'legacy assistant response',
          messageType: 'ai',
          status: 'complete',
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.getByText('Codex')).toBeTruthy();
    expect(screen.queryByText('CodexApp')).toBeNull();
  });

  it('renders T3 review comment contexts as structured cards instead of raw tags', async () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'review-comment-message',
          content: [
            'Please apply this.',
            '<review_comment sectionId="turn:2" sectionTitle="Turn 2" filePath="src/app.ts" startIndex="1" endIndex="2" rangeLabel="+2 to +3">',
            'Keep this configurable.',
            '```diff',
            '@@ -2,1 +2,2 @@',
            '-old',
            '+new',
            '+extra',
            '```',
            '</review_comment>',
          ].join('\n'),
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const card = await screen.findByTestId('code-agent-review-comment-card');
    expect(within(card).getByText('workspace/src/app.ts')).toBeTruthy();
    const chip = within(card).getByTestId('code-agent-review-comment-file-chip');
    expect(within(chip).getByText('workspace/src/app.ts')).toBeTruthy();
    expect(chip.querySelector('[data-pierre-icon]')).toBeTruthy();
    expect(card.textContent).toContain('Turn 2 · +2 to +3');
    expect(within(card).getByText('Keep this configurable.')).toBeTruthy();
    expect(screen.getByTestId('file-diff').textContent).toBe('src/app.ts');
    expect(document.body.textContent).not.toContain('<review_comment');
    expect(document.body.textContent).not.toContain('</review_comment>');
  });

  it('renders file review comments as source code cards', async () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'file-review-comment-message',
          content: [
            '<review_comment sectionId="file:docs/plan.md" sectionTitle="File comment" filePath="docs/plan.md" startIndex="0" endIndex="1" rangeLabel="L1 to L2">',
            'Clarify this.',
            '```md',
            '# Plan',
            '- Step one',
            '```',
            '</review_comment>',
          ].join('\n'),
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(await screen.findByTestId('code-agent-review-comment-card')).toBeTruthy();
    expect(screen.getByText('workspace/docs/plan.md')).toBeTruthy();
    expect(screen.getByText('File comment · L1 to L2')).toBeTruthy();
    expect(document.body.textContent).toContain('# Plan');
    expect(document.body.textContent).toContain('- Step one');
    expect(screen.queryByTestId('file-diff')).toBeNull();
    expect(document.body.textContent).not.toContain('<review_comment');
  });

  it('formats absolute sandbox paths in T3 review comment cards', async () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'absolute-review-comment-message',
          content: [
            '<review_comment sectionId="file:/workspace/package.json" sectionTitle="File comment" filePath="/workspace/package.json" startIndex="0" endIndex="1" rangeLabel="L1 to L2">',
            'Clarify this.',
            '```json',
            '{ "name": "roomtalk" }',
            '```',
            '</review_comment>',
          ].join('\n'),
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const card = await screen.findByTestId('code-agent-review-comment-card');
    const chip = within(card).getByTestId('code-agent-review-comment-file-chip');
    expect(within(chip).getByText('workspace/package.json')).toBeTruthy();
    expect(chip.getAttribute('title')).toBe('/workspace/package.json');
    expect(chip.querySelector('[data-pierre-icon="t3-file-icon-package-json"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('/workspace/package.json');
  });

  it('keeps code-agent tool events addressable as normal message items', () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'tool-call-message',
          clientId: 'code_agent_runner',
          content: '',
          messageType: 'tool_call',
          toolName: 'Read',
          toolArgs: { file_path: 'README.md' },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const item = screen.getByTestId('message-item');
    expect(item.getAttribute('data-message-id')).toBe('tool-call-message');
    expect(within(item).getByText('Read')).toBeTruthy();
    expect(within(item).getByText(/README\.md/)).toBeTruthy();
  });

  it('renders quoted image, video, and audio media references', async () => {
    getMediaDownloadUrlMock.mockImplementation(({ assetId }: { assetId: string }) => Promise.resolve({
      url: `https://signed.example/${assetId}`,
      expiresAt: '2026-05-03T10:15:00.000Z',
    }));

    const imageReply = {
      ...message,
      id: 'reply-to-image',
      replyTo: {
        messageId: 'quoted-image',
        username: 'Ada',
        messageType: 'media',
        mediaKind: 'image',
        preview: '[Image attachment]',
        mediaAsset: {
          id: 'asset-image',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
          width: 12,
          height: 12,
        },
      },
    } as Message;
    const videoReply = {
      ...message,
      id: 'reply-to-video',
      replyTo: {
        messageId: 'quoted-video',
        username: 'Ada',
        messageType: 'media',
        mediaKind: 'video',
        preview: '[Video attachment]',
        mediaAsset: {
          id: 'asset-video',
          kind: 'video',
          mimeType: 'video/mp4',
          byteSize: 456,
          filename: 'clip.mp4',
        },
      },
    } as Message;
    const audioReply = {
      ...message,
      id: 'reply-to-audio',
      replyTo: {
        messageId: 'quoted-audio',
        username: 'Ada',
        messageType: 'media',
        mediaKind: 'audio',
        preview: '[Audio attachment]',
        mediaAsset: {
          id: 'asset-audio',
          kind: 'audio',
          mimeType: 'audio/webm',
          byteSize: 789,
          durationMs: 1200,
        },
      },
    } as Message;

    render(
      <>
        {[imageReply, videoReply, audioReply].map(item => (
          <MessageItem
            key={item.id}
            message={item}
            roomPermissions={null}
            onStartEdit={vi.fn()}
            onDeleteMessage={vi.fn()}
            onReply={vi.fn()}
          />
        ))}
      </>
    );

    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'asset-image' });
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'asset-video' });
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'asset-audio' });
    });

    await waitFor(() => {
      expect(screen.getByAltText('sharedImage').getAttribute('src')).toBe('https://signed.example/asset-image');
      const video = document.querySelector('video[src="https://signed.example/asset-video"]') as HTMLVideoElement | null;
      const audio = document.querySelector('audio[src="https://signed.example/asset-audio"]') as HTMLAudioElement | null;
      expect(video?.controls).toBe(true);
      expect(audio?.controls).toBe(true);
    });
  });

  it('hides edit and delete menu actions unless the viewer owns the message or can manage all messages', async () => {
    const { rerender } = render(
      <MessageItem
        message={message}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.queryByLabelText('edit')).toBeNull();
    expect(screen.queryByLabelText('delete')).toBeNull();

    rerender(
      <MessageItem
        message={{ ...message, timestamp: new Date().toISOString() }}
        roomPermissions={{
          roomId: 'room-1',
          clientId: 'viewer',
          role: 'owner',
          canPost: true,
          canEditAnyMessage: true,
          canDeleteAnyMessage: true,
          canClearHistory: true,
          canManageRoom: true,
          canManageAdmins: true,
          canManageMembers: true,
          canTransferOwnership: true,
          canUseCodeAgent: true,
        }}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    openMenu();
    expect(await screen.findByText('edit')).toBeTruthy();
    expect(await screen.findByText('delete')).toBeTruthy();
  });

  it('allows the room owner to delete an AI reply while it is streaming', async () => {
    const onDeleteMessage = vi.fn();
    render(
      <MessageItem
        message={{ ...message, clientId: 'ai_assistant', messageType: 'ai', status: 'streaming', timestamp: new Date().toISOString() }}
        roomPermissions={{ roomId: 'room-1', clientId: 'viewer', role: 'owner', canDeleteAnyMessage: true } as any}
        onStartEdit={vi.fn()}
        onDeleteMessage={onDeleteMessage}
        onReply={vi.fn()}
      />
    );
    openMenu();
    fireEvent.click(await screen.findByText('delete'));
    expect(onDeleteMessage).toHaveBeenCalledWith(message.id);
    expect(screen.queryByText('edit')).toBeNull();
  });

  it('hides editing and deletion after 24 hours', () => {
    render(
      <MessageItem
        message={{
          ...message,
          clientId: 'viewer',
          timestamp: new Date(Date.now() - 24 * 60 * 60 * 1000 - 1).toISOString(),
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    openMenu();
    expect(screen.queryByText('edit')).toBeNull();
    expect(screen.queryByText('delete')).toBeNull();
  });

  it('shows queued state and routes queued message actions separately', async () => {
    const onEditQueuedMessage = vi.fn();
    const onSteerQueuedMessage = vi.fn();
    const onCancelQueuedMessage = vi.fn();

    render(
      <MessageItem
        message={{
          ...message,
          id: 'queued-1',
          clientId: 'viewer',
          codeAgentQueuedInput: {
            state: 'queued',
            queuedAt: '2026-07-10T00:00:00.000Z',
            updatedAt: '2026-07-10T00:00:00.000Z',
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onEditQueuedMessage={onEditQueuedMessage}
        onSteerQueuedMessage={onSteerQueuedMessage}
        onCancelQueuedMessage={onCancelQueuedMessage}
        onReply={vi.fn()}
      />
    );

    expect(screen.getByText('codeAgentQueued')).toBeTruthy();
    expect(screen.queryByLabelText('edit')).toBeNull();
    expect(screen.queryByLabelText('delete')).toBeNull();

    openMenu();
    fireEvent.click(await screen.findByText('edit'));
    expect(onEditQueuedMessage).toHaveBeenCalledWith('queued-1');

    await waitFor(() => expect(screen.queryByText('codeAgentSteerInstead')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('codeAgentSteerInstead'));
    expect(onSteerQueuedMessage).toHaveBeenCalledWith('queued-1');

    await waitFor(() => expect(screen.queryByText('codeAgentCancelQueued')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('codeAgentCancelQueued'));
    expect(onCancelQueuedMessage).toHaveBeenCalledWith('queued-1');
  });

  it('does not expose queued actions while the restored room session is unverified', () => {
    const onEditQueuedMessage = vi.fn();
    const onSteerQueuedMessage = vi.fn();
    const onCancelQueuedMessage = vi.fn();

    render(
      <MessageItem
        message={{
          ...message,
          id: 'cached-queued-1',
          clientId: 'viewer',
          codeAgentQueuedInput: {
            state: 'queued',
            queuedAt: '2026-07-10T00:00:00.000Z',
            updatedAt: '2026-07-10T00:00:00.000Z',
          },
        }}
        roomPermissions={null}
        isInteractionDisabled
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onEditQueuedMessage={onEditQueuedMessage}
        onSteerQueuedMessage={onSteerQueuedMessage}
        onCancelQueuedMessage={onCancelQueuedMessage}
        onReply={vi.fn()}
      />
    );

    openMenu();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onEditQueuedMessage).not.toHaveBeenCalled();
    expect(onSteerQueuedMessage).not.toHaveBeenCalled();
    expect(onCancelQueuedMessage).not.toHaveBeenCalled();
  });

  it('shows optimistic pending and failed delivery states', () => {
    const { rerender } = render(
      <MessageItem
        message={{ ...message, clientId: 'viewer', deliveryStatus: 'pending' }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.getAllByText(/messageSending/).length).toBeGreaterThan(0);

    rerender(
      <MessageItem
        message={{
          ...message,
          clientId: 'viewer',
          deliveryStatus: 'failed',
          deliveryError: 'network down',
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.getAllByText(/network down/).length).toBeGreaterThan(0);
  });

  it('offers Retry for a failed owned text message and locks it with the room session', () => {
    const failedMessage: Message = {
      ...message,
      id: 'temp-client-message',
      clientId: 'viewer',
      clientMessageId: 'client-message-1',
      deliveryStatus: 'failed',
      deliveryError: 'network down',
    };
    const onRetryDelivery = vi.fn();
    const roomPermissions = {
      roomId: 'room-1',
      clientId: 'viewer',
      role: 'member' as const,
      canPost: true,
      canEditAnyMessage: false,
      canDeleteAnyMessage: false,
      canClearHistory: false,
      canManageRoom: false,
      canManageAdmins: false,
      canManageMembers: false,
      canTransferOwnership: false,
      canUseCodeAgent: true,
    };
    const rendered = render(
      <MessageItem
        message={failedMessage}
        roomPermissions={roomPermissions}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onRetryDelivery={onRetryDelivery}
        onReply={vi.fn()}
      />
    );

    openMenu();
    fireEvent.click(action('retry'));
    expect(onRetryDelivery).toHaveBeenCalledWith(failedMessage);

    rendered.rerender(
      <MessageItem
        message={failedMessage}
        roomPermissions={roomPermissions}
        isInteractionDisabled
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onRetryDelivery={onRetryDelivery}
        onReply={vi.fn()}
      />
    );
    openMenu();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onRetryDelivery).toHaveBeenCalledTimes(1);

    rendered.rerender(
      <MessageItem
        message={{ ...failedMessage, deliveryAction: 'ask-ai' }}
        roomPermissions={roomPermissions}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onRetryDelivery={onRetryDelivery}
        onReply={vi.fn()}
      />
    );
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'retry' })).toBeNull();
  });

  it('sends current room AI settings with A2UI actions', async () => {
    localStorage.setItem('aiRoles', JSON.stringify([
      {
        id: 'default',
        name: 'Assistant',
        systemPrompt: 'You are helpful',
        color: 'secondary',
        icon: 'lucide:bot',
      },
      {
        id: 'a2ui-demo',
        name: 'A2UI Demo',
        systemPrompt: 'Use A2UI',
        color: 'warning',
        icon: 'lucide:layout-dashboard',
      },
    ]));
    localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'a2ui-demo',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 1,
    }));
    sendA2UIActionMock.mockResolvedValue(undefined);

    render(
      <MessageItem
        message={{
          ...message,
          id: 'ai-message',
          messageType: 'ai',
          uiPayload: {
            format: 'a2ui',
            version: 'v0.9',
            messages: [],
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('a2ui-action'));

    await waitFor(() => {
      expect(sendA2UIActionMock).toHaveBeenCalledWith({
        roomId: 'room-1',
        messageId: 'ai-message',
        action: {
          name: 'refresh',
          surfaceId: 'surface-1',
          sourceComponentId: 'refresh_btn',
          timestamp: '2026-05-03T10:00:00.000Z',
          context: { followUp: true },
        },
        systemPrompt: 'Use A2UI',
        roleName: 'A2UI Demo',
        model: 'deepseek-v4-pro',
        maxContextMessages: 1,
      });
    });
  });

  it('omits chat role settings from code-agent A2UI actions', async () => {
    localStorage.setItem('aiRoles', JSON.stringify([
      {
        id: 'default',
        name: 'Assistant',
        systemPrompt: 'You are helpful',
        color: 'secondary',
        icon: 'lucide:bot',
      },
      {
        id: 'a2ui-demo',
        name: 'A2UI Demo',
        systemPrompt: 'Use A2UI',
        color: 'warning',
        icon: 'lucide:layout-dashboard',
      },
    ]));
    localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'a2ui-demo',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 1,
    }));
    sendA2UIActionMock.mockResolvedValue(undefined);

    render(
      <MessageItem
        message={{
          ...message,
          id: 'ai-message',
          messageType: 'ai',
          uiPayload: {
            format: 'a2ui',
            version: 'v0.9',
            messages: [],
          },
        }}
        aiRequestRoomKind="codeAgent"
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('a2ui-action'));

    await waitFor(() => {
      expect(sendA2UIActionMock).toHaveBeenCalledTimes(1);
    });
    const payload = sendA2UIActionMock.mock.calls[0][0];
    expect(payload).toMatchObject({
      roomId: 'room-1',
      messageId: 'ai-message',
      action: {
        name: 'refresh',
        surfaceId: 'surface-1',
        sourceComponentId: 'refresh_btn',
        timestamp: '2026-05-03T10:00:00.000Z',
        context: { followUp: true },
      },
      model: 'deepseek-v4-pro',
      maxContextMessages: 1,
    });
    expect(payload).not.toHaveProperty('systemPrompt');
    expect(payload).not.toHaveProperty('roleName');
  });

  it('makes restored-shell A2UI surfaces inert and blocks their action handler', () => {
    render(
      <MessageItem
        message={{
          ...message,
          id: 'cached-a2ui-message',
          messageType: 'ai',
          uiPayload: { format: 'a2ui', version: 'v0.9', messages: [] },
        }}
        roomPermissions={null}
        isInteractionDisabled
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const action = screen.getByText('a2ui-action');
    expect(action.parentElement?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(action);
    expect(sendA2UIActionMock).not.toHaveBeenCalled();
  });

  it('waits for room recovery before sending a retained A2UI action', async () => {
    let resolveRecovery!: () => void;
    const ensureRoomOperationReady = vi.fn(() => new Promise<void>(resolve => {
      resolveRecovery = resolve;
    }));
    sendA2UIActionMock.mockResolvedValue(undefined);
    render(
      <MessageItem
        message={{
          ...message,
          id: 'retained-a2ui-message',
          messageType: 'ai',
          uiPayload: { format: 'a2ui', version: 'v0.9', messages: [] },
        }}
        roomPermissions={null}
        ensureRoomOperationReady={ensureRoomOperationReady}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('a2ui-action'));
    await waitFor(() => expect(ensureRoomOperationReady).toHaveBeenCalledTimes(1));
    expect(sendA2UIActionMock).not.toHaveBeenCalled();

    await act(async () => resolveRecovery());
    await waitFor(() => expect(sendA2UIActionMock).toHaveBeenCalledWith(expect.objectContaining({
      roomId: 'room-1',
      messageId: 'retained-a2ui-message',
    })));
  });

  it('waits for restored room verification before requesting a signed media URL', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/verified.webp' });
    const mediaMessage: Message = {
      ...message,
      id: 'cached-image-message',
      content: '',
      messageType: 'media',
      mediaAsset: { id: 'cached-image', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
    };
    const props = {
      message: mediaMessage,
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };
    const rendered = render(<MessageItem {...props} isInteractionDisabled />);

    await act(async () => {});
    expect(getMediaDownloadUrlMock).not.toHaveBeenCalled();

    rendered.rerender(<MessageItem {...props} isInteractionDisabled={false} />);
    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(1);
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'cached-image' });
    });
  });

  it('does not reload unchanged media when history reconciliation replaces the media asset object', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/stable-history.webp' });
    const mediaMessage: Message = {
      ...message,
      id: 'stable-history-image-message',
      content: '',
      messageType: 'media',
      mediaAsset: { id: 'stable-history-image', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
    };
    const props = {
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };
    const rendered = render(<MessageItem {...props} message={mediaMessage} />);

    const image = await screen.findByAltText('sharedImage');
    fireEvent.load(image);
    expect(screen.queryByText('loadingMedia')).toBeNull();
    expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(1);

    rendered.rerender(
      <MessageItem
        {...props}
        message={{ ...mediaMessage, mediaAsset: { ...mediaMessage.mediaAsset! } }}
      />
    );
    await act(async () => {});

    expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('loadingMedia')).toBeNull();
  });

  it('loads signed URLs for asset-backed images without using legacy base64 content', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
            width: 10,
            height: 20,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'asset-1' });
    });
    await waitFor(() => {
      const primaryImage = screen.getAllByAltText('sharedImage')
        .find(element => element.getAttribute('aria-hidden') !== 'true');
      expect(primaryImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-1.webp');
    });
  });

  it('renders a verified room image from persistent cache without requesting a signed URL', async () => {
    localStorage.setItem('clientId', 'viewer');
    vi.stubGlobal('caches', {
      open: vi.fn(async (name: string) => ({
        match: vi.fn(async (key: string) => (
          name === 'roomtalk-media-body-v2:viewer'
          && key === '/roomtalk-media-cache/body/persisted-image'
            ? new Response(new Blob(['cached'], { type: 'image/webp' }))
            : null
        )),
      })),
    });
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:persisted-image');

    render(
      <MessageItem
        message={{
          ...message,
          id: 'persisted-image-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'persisted-image', kind: 'image', mimeType: 'image/webp', byteSize: 6 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByAltText('sharedImage').getAttribute('src')).toBe('blob:persisted-image');
    });
    expect(getMediaDownloadUrlMock).not.toHaveBeenCalled();
    createObjectUrl.mockRestore();
  });

  it('keeps a visible image loading skeleton until the media element loads', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/loading.webp' });
    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-loading-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'image-loading', kind: 'image', mimeType: 'image/webp', byteSize: 123 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const image = await screen.findByAltText('sharedImage');
    const shell = image.closest('.relative.inline-block') as HTMLElement;
    expect(shell.className).toContain('h-24');
    expect(shell.className).toContain('w-36');
    expect(screen.getByText('loadingMedia')).toBeTruthy();

    fireEvent.load(image);

    expect(shell.className).not.toContain('h-24');
    expect(screen.queryByText('loadingMedia')).toBeNull();
  });

  it('times out a stalled signed URL, offers retry, and ignores the late stale response', async () => {
    vi.useFakeTimers();
    let resolveStale!: (value: { url: string }) => void;
    getMediaDownloadUrlMock
      .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
      .mockResolvedValueOnce({ url: 'https://signed.example/retried.webp' });
    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-timeout-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'image-timeout', kind: 'image', mimeType: 'image/webp', byteSize: 123 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => { vi.advanceTimersByTime(12000); });
    expect(screen.getByRole('alert').textContent).toContain('mediaLoadFailed');

    fireEvent.click(screen.getByLabelText('retryMedia'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const retriedImage = screen.getByAltText('sharedImage');
    expect(retriedImage.getAttribute('src')).toBe('https://signed.example/retried.webp');

    await act(async () => {
      resolveStale({ url: 'https://signed.example/stale.webp' });
      await Promise.resolve();
    });
    expect(screen.getByAltText('sharedImage').getAttribute('src')).toBe('https://signed.example/retried.webp');
  });

  it('times out a signed media element that never loads', async () => {
    vi.useFakeTimers();
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/hanging.webp' });
    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-element-timeout-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'image-element-timeout', kind: 'image', mimeType: 'image/webp', byteSize: 123 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByAltText('sharedImage')).toBeTruthy();

    await act(async () => { vi.advanceTimersByTime(15000); });

    expect(screen.getByRole('alert').textContent).toContain('mediaLoadFailed');
    expect(screen.getByLabelText('retryMedia')).toBeTruthy();
  });

  it('renders file attachments as a download card', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/file-1?token=abc',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'file-message',
          content: '',
          messageType: 'media',
          mimeType: 'text/markdown',
          mediaAsset: {
            id: 'file-1',
            kind: 'file',
            mimeType: 'text/markdown',
            byteSize: 2048,
            filename: 'notes.md',
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    expect(screen.getByText('notes.md')).toBeTruthy();
    expect(screen.getByText('2 KB')).toBeTruthy();
    const fileCard = screen.getByText('notes.md').closest('.roomtalk-sender-outline') as HTMLElement | null;
    expect(fileCard?.style.getPropertyValue('--roomtalk-sender-outline-light')).toBe(getSenderColorTheme('sender').outlineLight);
    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'file-1' });
    });

    fireEvent.click(screen.getByLabelText('downloadFile'));
    await waitFor(() => {
      expect(saveUrlAsFileMock).toHaveBeenCalledWith('https://signed.example/rooms/room-1/file-1?token=abc', 'notes.md');
    });
    const success = await screen.findByText('downloadSucceeded');
    expect(success.getAttribute('role')).toBe('status');
    expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
  });

  it('announces a file download in progress and keeps a visible failure result', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/failure.txt' });
    let rejectDownload!: (error: Error) => void;
    saveUrlAsFileMock.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectDownload = reject;
    }));
    render(
      <MessageItem
        message={{
          ...message,
          id: 'failed-file-download',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'failed-file', kind: 'file', mimeType: 'text/plain', byteSize: 100, filename: 'failure.txt' },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const downloadButton = await screen.findByLabelText('downloadFile');
    fireEvent.click(downloadButton);
    expect((await screen.findByText('downloadStarted')).getAttribute('role')).toBe('status');

    await act(async () => rejectDownload(new Error('network failed')));
    expect((await screen.findByText('downloadFailed')).getAttribute('role')).toBe('alert');
    expect(screen.getByLabelText('downloadFailed')).toBeTruthy();
  });

  it('opens asset-backed images in the full-screen media viewer', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-viewer-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
            width: 10,
            height: 20,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    expect(screen.queryByLabelText('downloadMedia')).toBeNull();
    expect(screen.queryByLabelText('shareMedia')).toBeNull();

    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);

    expect(screen.getByRole('dialog', { name: 'mediaViewer' })).toBeTruthy();
    expect(screen.getAllByLabelText('downloadMedia').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('openMediaHistory').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('shareMedia').length).toBeGreaterThan(0);

    const stage = screen.getByTestId('media-viewer-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 500 });
    const activeViewerImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
    expect(activeViewerImage).toBeTruthy();
    fireEvent.doubleClick(stage, { clientX: 200, clientY: 220 });
    await waitFor(() => {
      expect((activeViewerImage as HTMLElement).style.transform).toContain('scale(2)');
    });
    fireEvent.mouseDown(stage, { button: 0, clientX: 200, clientY: 220 });
    fireEvent.mouseUp(stage, { button: 0, clientX: 200, clientY: 220 });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
    });
  });

  it('toggles controls on image tap and keeps a downward pan inside the zoomed photo', async () => {
    const close = vi.fn();
    render(<MediaViewerModal isOpen roomId="room-1" src="https://signed.example/test.jpg"
      title="viewer" alt="photo" kind="image" onClose={close} />);
    const stage = await screen.findByTestId('media-viewer-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 500 });
    const image = within(stage).getByAltText('photo');
    const tap = () => {
      fireEvent.mouseDown(image, { button: 0, clientX: 150, clientY: 250 });
      fireEvent.mouseUp(image, { button: 0, clientX: 150, clientY: 250 });
    };
    tap();
    await waitFor(() => expect(screen.queryByLabelText('close')).toBeNull());
    tap();
    fireEvent.click(await screen.findByLabelText('zoomMedia'));
    expect(image.style.transform).toContain('scale(2)');
    fireEvent.mouseDown(image, { button: 0, clientX: 150, clientY: 250 });
    fireEvent.mouseMove(image, { buttons: 1, clientX: 150, clientY: 365 });
    fireEvent.mouseUp(image, { button: 0, clientX: 150, clientY: 365 });
    expect(close).not.toHaveBeenCalled();
    expect(image.style.transform).toContain('115px');
    fireEvent.click(screen.getByLabelText('resetMediaZoom'));
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.keyDown(window, { key: '+', ctrlKey: true });
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.keyDown(window, { key: '+' });
    expect(image.style.transform).toContain('scale(1.5)');
    fireEvent.keyDown(window, { key: '0' });
    expect(image.style.transform).toContain('scale(1)');
  });

  it('opens the media viewer from the displayed blob URL while the signed URL is unresolved', async () => {
    getMediaDownloadUrlMock.mockReturnValue(new Promise(() => {}));
    const appRoot = document.createElement('div');
    appRoot.id = 'root';
    document.body.appendChild(appRoot);

    render(
      <MessageItem
        message={{
          ...message,
          id: 'cached-image-viewer-message',
          content: '',
          messageType: 'media',
          localMediaPreviewUrl: 'blob:cached-image',
          mediaAsset: {
            id: 'cached-image-asset',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await screen.findByLabelText('openMediaViewer');
    openMenu();
    expect(action('copyImage').hasAttribute('disabled')).toBe(false);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.click(await screen.findByLabelText('openMediaViewer'));

    const dialog = await screen.findByRole('dialog', { name: 'mediaViewer' });
    const activeImage = dialog.querySelector('[data-active-media="true"] img');
    expect(activeImage?.getAttribute('src')).toBe('blob:cached-image');
    expect(appRoot.inert).toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBe('true');

    fireEvent.click(within(dialog).getByLabelText('close'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull());
    expect(appRoot.inert).not.toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBeNull();
    appRoot.remove();
  });

  it('does not isolate the application when an open viewer has no renderable media', async () => {
    const appRoot = document.createElement('div');
    appRoot.id = 'root';
    document.body.appendChild(appRoot);

    render(
      <MediaViewerModal
        isOpen
        src={null}
        kind="image"
        title="mediaViewer"
        alt="sharedImage"
        roomId="room-1"
        onClose={vi.fn()}
      />
    );
    await act(async () => {});

    expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
    expect(appRoot.inert).not.toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBeNull();
    appRoot.remove();
  });

  it('keeps already displayed media and its viewer open when the room session locks', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/session-locked.webp' });
    const props = {
      message: {
        ...message,
        id: 'image-session-lock-message',
        content: '',
        messageType: 'media' as const,
        mediaAsset: { id: 'session-lock-asset', kind: 'image' as const, mimeType: 'image/webp', byteSize: 123 },
      },
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };
    const rendered = render(<MessageItem {...props} />);
    const openViewer = await screen.findByLabelText('openMediaViewer');
    fireEvent.click(openViewer);
    expect(screen.getByRole('dialog', { name: 'mediaViewer' })).toBeTruthy();

    rendered.rerender(<MessageItem {...props} isInteractionDisabled />);

    expect(await screen.findByRole('dialog', { name: 'mediaViewer' })).toBeTruthy();
    expect(screen.getByLabelText('openMediaViewer').querySelector('img')?.getAttribute('src'))
      .toBe('https://signed.example/session-locked.webp');
    expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(1);
  });

  it('shrinks the media and fades viewer chrome while dragging down to dismiss', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-drag-dismiss-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
            width: 10,
            height: 20,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);

    const dialog = screen.getByRole('dialog', { name: 'mediaViewer' });
    const stage = screen.getByTestId('media-viewer-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 500 });

    fireEvent.mouseDown(stage, { button: 0, clientX: 200, clientY: 220 });
    fireEvent.mouseMove(stage, { buttons: 1, clientX: 202, clientY: 340 });

    await waitFor(() => {
      expect(stage.style.transform).toContain('translate3d(0, 120px, 0) scale(');
      expect(stage.style.transform).not.toBe('translate3d(0, 0, 0) scale(1)');
      expect(dialog.style.backgroundColor).toContain('rgba(8, 8, 7');
      expect(dialog.style.getPropertyValue('--media-viewer-chrome-opacity')).not.toBe('1');
    });

    fireEvent.mouseUp(stage, { button: 0, clientX: 202, clientY: 340 });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
    });
  });

  it('opens recent room media history and returns from preview to the grid', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [{
        assetId: 'asset-2',
        messageId: 'media-message-2',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 456,
        createdAt: '2026-06-01T10:00:00.000Z',
        url: 'https://signed.example/rooms/room-1/asset-2.webp',
      }],
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-history-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    fireEvent.click(screen.getByLabelText('openMediaHistory'));

    await waitFor(() => {
      expect(getRoomMediaHistoryMock).toHaveBeenCalledWith({ roomId: 'room-1', around: 'asset-1', limit: 36 });
    });
    expect(screen.getByRole('heading', { name: 'mediaHistory' })).toBeTruthy();
    expect(screen.getByLabelText('openMediaItem')).toBeTruthy();
    expect(screen.getByLabelText('closeMediaHistory')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('openMediaItem'));
    const historySection = screen.getByRole('region', { name: 'mediaHistory' });
    await waitFor(() => {
      expect(within(historySection).getAllByLabelText('backToMediaHistory').length).toBeGreaterThan(0);
    });
    expect(within(historySection).getAllByLabelText('downloadMedia').length).toBeGreaterThan(0);
    expect(within(historySection).getAllByLabelText('shareMedia').length).toBeGreaterThan(0);
    const viewerImages = screen.getAllByAltText('sharedImage');
    expect(viewerImages.some(element => element.getAttribute('src') === 'https://signed.example/rooms/room-1/asset-2.webp')).toBe(true);

    const historyStage = screen.getByTestId('history-media-stage');
    Object.defineProperty(historyStage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(historyStage, 'clientHeight', { configurable: true, value: 500 });
    fireEvent.pointerDown(historyStage, { pointerId: 1, pointerType: 'touch', clientX: 160, clientY: 160 });
    fireEvent.pointerMove(historyStage, { pointerId: 1, pointerType: 'touch', clientX: 164, clientY: 250 });
    expect(within(historySection).getAllByLabelText('backToMediaHistory').length).toBeGreaterThan(0);
    fireEvent.pointerUp(historyStage, { pointerId: 1, pointerType: 'touch', clientX: 164, clientY: 250 });
    await waitFor(() => {
      expect(within(historySection).queryAllByLabelText('backToMediaHistory')).toHaveLength(0);
    });
    expect(screen.getByRole('heading', { name: 'mediaHistory' })).toBeTruthy();

    expect(screen.queryByLabelText('closeMediaHistory')).toBeNull();
    fireEvent.click(within(historySection).getByLabelText('close'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
    });
  });

  it('loads the next media history page when the top sentinel intersects without duplicate requests', async () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    let observerOptions: IntersectionObserverInit | undefined;
    let observedElement: Element | null = null;
    class TestIntersectionObserver {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        observerCallback = callback;
        observerOptions = options;
      }
      observe = (element: Element) => { observedElement = element; };
      unobserve = vi.fn();
      disconnect = vi.fn();
      takeRecords = () => [];
      root = null;
      rootMargin = '0px';
      thresholds = [0];
    }
    vi.stubGlobal('IntersectionObserver', TestIntersectionObserver);

    let resolveNextPage!: (page: {
      roomId: string;
      items: Array<{
        assetId: string;
        messageId: string;
        kind: 'image';
        mimeType: string;
        byteSize: number;
        createdAt: string;
        url: string;
      }>;
      hasMore: boolean;
      nextCursor: string | null;
    }) => void;
    const nextPage = new Promise<Parameters<typeof resolveNextPage>[0]>(resolve => {
      resolveNextPage = resolve;
    });
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/current.webp' });
    getRoomMediaHistoryMock
      .mockResolvedValueOnce({
        roomId: 'room-1',
        items: [{
          assetId: 'history-newer',
          messageId: 'history-newer-message',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 100,
          createdAt: '2026-06-02T10:00:00.000Z',
          url: 'https://signed.example/history-newer.webp',
        }],
        hasMore: true,
        nextCursor: 'cursor-1',
      })
      .mockReturnValueOnce(nextPage);

    render(
      <MessageItem
        message={{
          ...message,
          id: 'observer-history-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'observer-current', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByLabelText('openMediaViewer'));
    await waitFor(() => expect(getRoomMediaHistoryMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('openMediaHistory'));

    const scrollContainer = await screen.findByTestId('media-history-scroll-container');
    const sentinel = await screen.findByTestId('media-history-load-more-sentinel');
    await waitFor(() => expect(observedElement).toBe(sentinel));
    expect(observerOptions?.root).toBe(scrollContainer);
    expect(observerOptions?.rootMargin).toBe('240px 0px');
    expect(screen.queryByText('loadMoreMedia')).toBeNull();

    Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: 600 });
    scrollContainer.scrollTop = -560;
    act(() => {
      observerCallback?.(
        [{ isIntersecting: true, target: sentinel } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      observerCallback?.(
        [{ isIntersecting: true, target: sentinel } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    await waitFor(() => expect(getRoomMediaHistoryMock).toHaveBeenCalledTimes(2));
    expect(getRoomMediaHistoryMock).toHaveBeenLastCalledWith({
      roomId: 'room-1',
      before: 'cursor-1',
      limit: 36,
    });

    scrollContainer.scrollTop = -475; // The user kept scrolling while the page was in flight.
    Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: 900 });
    resolveNextPage({
      roomId: 'room-1',
      items: [{
        assetId: 'history-older',
        messageId: 'history-older-message',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 100,
        createdAt: '2026-05-02T10:00:00.000Z',
        url: 'https://signed.example/history-older.webp',
      }],
      hasMore: false,
      nextCursor: null,
    });

    await waitFor(() => expect(screen.getAllByLabelText('openMediaItem')).toHaveLength(2));
    // The native scroll origin is the bottom. Prepending must not write a new scroll position.
    expect(scrollContainer.scrollTop).toBe(-475);
  });

  it('keeps the current gallery and retries the failed cursor when loading earlier media', async () => {
    const item = {
      assetId: 'latest', messageId: 'msg', kind: 'image', mimeType: 'image/jpeg',
      byteSize: 100, createdAt: '2026-06-01T10:00:00.000Z', url: 'https://signed.example/latest.jpg',
    };
    getRoomMediaHistoryMock
      .mockResolvedValueOnce({ items: [item], hasMore: true, nextCursor: 'earlier' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [{ ...item, assetId: 'older' }], hasMore: false });
    render(<MediaViewerModal isOpen roomId="room-1" src={item.url} assetId="latest"
      title="viewer" alt="photo" kind="image" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText('openMediaHistory'));
    await screen.findByLabelText('openMediaItem');
    fireEvent.scroll(screen.getByTestId('media-history-scroll-container'));
    const retry = await screen.findByText('retry');
    expect(screen.getAllByLabelText('openMediaItem')).toHaveLength(1);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByLabelText('openMediaItem')).toHaveLength(2));
    expect(getRoomMediaHistoryMock).toHaveBeenLastCalledWith({ roomId: 'room-1', before: 'earlier', limit: 36 });
    expect(screen.queryByText('mediaHistoryLoadFailed')).toBeNull();
  });

  it('isolates the app, removes covered viewer controls, and restores the original trigger after nested history closes', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/focus-current.webp' });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [{
        assetId: 'focus-history',
        messageId: 'focus-history-message',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 100,
        createdAt: '2026-06-01T10:00:00.000Z',
        url: 'https://signed.example/focus-history.webp',
      }],
      hasMore: false,
      nextCursor: null,
    });
    const appRoot = document.createElement('div');
    appRoot.id = 'root';
    document.body.appendChild(appRoot);
    const rendered = render(
      <MessageItem
        message={{
          ...message,
          id: 'focus-viewer-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'focus-current', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />,
      { container: appRoot },
    );

    const trigger = await screen.findByLabelText('openMediaViewer');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'mediaViewer' });
    await waitFor(() => expect(appRoot.getAttribute('aria-hidden')).toBe('true'));
    expect(appRoot.inert).toBe(true);

    const viewerButtons = within(dialog).getAllByRole('button');
    viewerButtons[0].focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(viewerButtons[viewerButtons.length - 1]);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(viewerButtons[0]);

    fireEvent.click(within(dialog).getByLabelText('openMediaHistory'));
    await screen.findByLabelText('openMediaItem');
    expect(within(dialog).queryByLabelText('openMediaHistory')).toBeNull();
    const gallery = screen.getByTestId('media-history-scroll-container');
    gallery.scrollTop = 530;
    fireEvent.click(screen.getByLabelText('openMediaItem'));
    expect(within(dialog).getAllByLabelText('backToMediaHistory').length).toBeGreaterThan(0);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByLabelText('openMediaItem')).toBeTruthy();
    expect(screen.getByTestId('media-history-scroll-container').scrollTop).toBe(530);
    expect(getMediaThumbnailUrlMock).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(appRoot.hasAttribute('aria-hidden')).toBe(false);
    expect(appRoot.inert).toBe(false);
    rendered.unmount();
    appRoot.remove();
  });

  it('shows visible and announced media action results, with the latest action taking precedence', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/action.webp' });
    downloadMediaUrlMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('share unavailable')),
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    render(
      <MessageItem
        message={{
          ...message,
          id: 'action-viewer-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'action-current', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByLabelText('openMediaViewer'));
    const dialog = screen.getByRole('dialog', { name: 'mediaViewer' });
    fireEvent.click(within(dialog).getByLabelText('downloadMedia'));
    const downloadStatus = await within(dialog).findByText('downloadSucceeded');
    expect(downloadStatus.getAttribute('role')).toBe('status');

    fireEvent.click(within(dialog).getByLabelText('shareMedia'));
    const shareStatus = await within(dialog).findByText('shareFailed');
    expect(shareStatus.getAttribute('role')).toBe('alert');
    expect(within(dialog).queryByText('downloadSucceeded')).toBeNull();
    expect(within(dialog).getByLabelText('shareFailed')).toBeTruthy();

    fireEvent.click(within(dialog).getByLabelText('close'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull());
    fireEvent.click(screen.getByLabelText('openMediaViewer'));
    const reopenedDialog = await screen.findByRole('dialog', { name: 'mediaViewer' });
    expect(within(reopenedDialog).queryByText('shareFailed')).toBeNull();
    expect(within(reopenedDialog).getByLabelText('shareMedia')).toBeTruthy();
  });

  it('orders media history from oldest to newest so latest appears last', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-current.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [
        {
          assetId: 'asset-new',
          messageId: 'media-message-new',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-06-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-new.webp',
        },
        {
          assetId: 'asset-middle',
          messageId: 'media-message-middle',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-05-03T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-middle.webp',
        },
        {
          assetId: 'asset-old',
          messageId: 'media-message-old',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-05-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-old.webp',
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-history-order-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-current',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    fireEvent.click(screen.getByLabelText('openMediaHistory'));

    await waitFor(() => {
      const images = Array.from(document.body.querySelectorAll('[aria-label="openMediaItem"] img'));
      expect(images.map(image => image.getAttribute('src'))).toEqual([
        'https://thumbnail.example/asset-old.webp',
        'https://thumbnail.example/asset-middle.webp',
        'https://thumbnail.example/asset-new.webp',
      ]);
    });
  });

  it('requests thumbnails for every loaded media grid cell without a viewport observer', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/current.webp' });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: Array.from({ length: 8 }, (_, index) => ({
        assetId: `viewport-asset-${index}`,
        messageId: `viewport-message-${index}`,
        kind: 'image' as const,
        mimeType: 'image/webp',
        byteSize: 1024,
        createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, index)).toISOString(),
        url: `https://signed.example/viewport-${index}.webp`,
      })).reverse(),
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'viewport-current-message',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'viewport-current', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByLabelText('openMediaViewer'));
    fireEvent.click(screen.getByLabelText('openMediaHistory'));
    await screen.findAllByLabelText('openMediaItem');

    await waitFor(() => expect(getMediaThumbnailUrlMock).toHaveBeenCalledTimes(8));
    expect(getMediaThumbnailUrlMock.mock.calls.map(([params]) => params.assetId)).toEqual([
      'viewport-asset-0',
      'viewport-asset-1',
      'viewport-asset-2',
      'viewport-asset-3',
      'viewport-asset-4',
      'viewport-asset-5',
      'viewport-asset-6',
      'viewport-asset-7',
    ]);
    await waitFor(() => {
      expect(document.body.querySelectorAll('[aria-label="openMediaItem"] img')).toHaveLength(8);
    });
  });

  it('mounts only the active and adjacent full-size carousel media', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/bounded-current.webp' });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: Array.from({ length: 12 }, (_, index) => ({
        assetId: `bounded-asset-${index}`,
        messageId: `bounded-message-${index}`,
        kind: 'image' as const,
        mimeType: 'image/webp',
        byteSize: 1024,
        createdAt: new Date(Date.UTC(2026, 4, 1, 0, 0, index)).toISOString(),
        url: `https://signed.example/bounded-${index}.webp`,
      })).reverse(),
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'bounded-message-11',
          content: '',
          messageType: 'media',
          mediaAsset: { id: 'bounded-asset-11', kind: 'image', mimeType: 'image/webp', byteSize: 100 },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByLabelText('openMediaViewer'));
    await waitFor(() => expect(getRoomMediaHistoryMock).toHaveBeenCalled());
    const stage = screen.getByTestId('media-viewer-stage');
    await waitFor(() => expect(stage.querySelectorAll('[data-active-media]').length).toBe(1));
    expect(stage.querySelectorAll('[data-testid="media-carousel-track"] > div')).toHaveLength(2);
    expect(stage.querySelectorAll('img').length).toBeLessThanOrEqual(3);
    const activeImage = () => stage.querySelector<HTMLImageElement>('[data-active-media] img')!;
    fireEvent.error(activeImage());
    getMediaDownloadUrlMock.mockResolvedValueOnce({ url: 'https://signed.example/fresh.webp' });
    fireEvent.click(await screen.findByText('retry'));
    await waitFor(() => expect(activeImage().src).toBe('https://signed.example/fresh.webp'));
    fireEvent.load(activeImage());
    expect(stage.querySelector('[role="status"]')).toBeNull();
  });

  it('filters media history by video and uses cached posters instead of inline players', async () => {
    const poster = vi.spyOn(mediaCache, 'getCachedVideoPosterUrl').mockResolvedValue('blob:poster');
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-current.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock
      .mockResolvedValueOnce({
        roomId: 'room-1',
        items: [{
          assetId: 'asset-image',
          messageId: 'media-message-image',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-06-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-image.webp',
        }],
        hasMore: false,
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        roomId: 'room-1',
        items: [{
          assetId: 'asset-video',
          messageId: 'media-message-video',
          kind: 'video',
          mimeType: 'video/mp4',
          byteSize: 789,
          createdAt: '2026-06-02T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-video.mp4?token=abc',
        }],
        hasMore: false,
        nextCursor: null,
      });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-history-filter-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-current',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    fireEvent.click(screen.getByLabelText('openMediaHistory'));

    await waitFor(() => {
      expect(getRoomMediaHistoryMock).toHaveBeenCalledWith({ roomId: 'room-1', around: 'asset-current', limit: 36 });
    });

    expect(screen.getByRole('button', { name: 'mediaHistoryFilterAll' }).getAttribute('aria-pressed')).toBe('true');
    const videos = screen.getByRole('button', { name: 'mediaHistoryFilterVideos' });
    fireEvent.click(videos);
    expect(videos.getAttribute('aria-pressed')).toBe('true');

    await waitFor(() => {
      expect(getRoomMediaHistoryMock).toHaveBeenCalledWith({ roomId: 'room-1', limit: 36, kind: 'video' });
    });
    const cell = await screen.findByLabelText('openMediaItem');
    expect(cell.querySelector('video')).toBeNull();
    await waitFor(() => expect(cell.querySelector('img')?.src).toBe('blob:poster'));
    expect(poster).toHaveBeenCalledWith({
      roomId: 'room-1', assetId: 'asset-video', videoUrl: 'https://signed.example/rooms/room-1/asset-video.mp4?token=abc',
    });
    poster.mockRestore();
  });

  it('swipes between room media from a single expanded image', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [
        {
          assetId: 'asset-3',
          messageId: 'media-message-3',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-06-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-3.webp',
        },
        {
          assetId: 'asset-1',
          messageId: 'media-message-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
          createdAt: '2026-05-03T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-1.webp',
        },
        {
          assetId: 'asset-2',
          messageId: 'media-message-2',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-05-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-2.webp',
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-swipe-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    await waitFor(() => {
      expect(getRoomMediaHistoryMock).toHaveBeenCalledWith({ roomId: 'room-1', around: 'asset-1', limit: 36 });
    });
    await waitFor(() => {
      expect(screen.getByLabelText('nextMedia')).toBeTruthy();
    });

    const stage = screen.getByTestId('media-viewer-stage');
    const track = screen.getByTestId('media-carousel-track');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 300 });

    fireEvent.mouseDown(stage, { clientX: 320, clientY: 220 });
    fireEvent.mouseMove(stage, { clientX: 20, clientY: 224 });
    await waitFor(() => {
      expect(track.getAttribute('style')).toContain('translate3d(-600px, 0, 0)');
    });
    fireEvent.mouseUp(stage, { clientX: 20, clientY: 224 });
    await waitFor(() => {
      const activeImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
      expect(activeImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-3.webp');
    });

    fireEvent.mouseDown(stage, { clientX: 120, clientY: 220 });
    fireEvent.mouseUp(stage, { clientX: 320, clientY: 224 });
    await waitFor(() => {
      const activeImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
      expect(activeImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-1.webp');
    });

    const activeImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
    fireEvent.doubleClick(stage, { clientX: 150, clientY: 220 });
    await waitFor(() => {
      expect((activeImage as HTMLElement).style.transform).toContain('scale(2)');
    });

    fireEvent.mouseDown(stage, { clientX: 250, clientY: 220 });
    fireEvent.mouseMove(stage, { clientX: 150, clientY: 221 });
    await waitFor(() => {
      expect(track.getAttribute('style')).toContain('translate3d(-300px, 0, 0)');
    });
    fireEvent.mouseMove(stage, { clientX: 80, clientY: 222 });
    fireEvent.mouseMove(stage, { clientX: -100, clientY: 224 });
    fireEvent.mouseUp(stage, { clientX: -100, clientY: 224 });
    await waitFor(() => {
      const nextImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
      expect(nextImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-3.webp');
    });
  });

  it('reopens a media viewer on the clicked image after swiping away', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/asset-1.webp',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [
        {
          assetId: 'asset-3',
          messageId: 'media-message-3',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          createdAt: '2026-06-01T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-3.webp',
        },
        {
          assetId: 'asset-1',
          messageId: 'media-message-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
          createdAt: '2026-05-03T10:00:00.000Z',
          url: 'https://signed.example/rooms/room-1/asset-1.webp',
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'image-reopen-message',
          content: '',
          messageType: 'media',
          mimeType: 'image/webp',
          mediaAsset: {
            id: 'asset-1',
            kind: 'image',
            mimeType: 'image/webp',
            byteSize: 123,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    await waitFor(() => {
      expect(screen.getByLabelText('nextMedia')).toBeTruthy();
    });

    const stage = screen.getByTestId('media-viewer-stage');
    const track = screen.getByTestId('media-carousel-track');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 300 });

    fireEvent.mouseDown(stage, { clientX: 280, clientY: 220 });
    fireEvent.mouseMove(stage, { clientX: 20, clientY: 224 });
    fireEvent.mouseUp(stage, { clientX: 20, clientY: 224 });

    await waitFor(() => {
      const activeImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
      expect(activeImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-3.webp');
    });

    fireEvent.click(screen.getByLabelText('close'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'mediaViewer' })).toBeNull();
    });

    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    await waitFor(() => {
      const activeImage = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] img');
      expect(activeImage?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/asset-1.webp');
    });
  });

  it('swipes between room media while a full-screen video is active', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/video-1.mp4?X-Amz-Signature=abc123',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getRoomMediaHistoryMock.mockResolvedValue({
      roomId: 'room-1',
      items: [{
        assetId: 'video-2',
        messageId: 'media-message-video-2',
        kind: 'video',
        mimeType: 'video/mp4',
        byteSize: 456,
        createdAt: '2026-06-01T10:00:00.000Z',
        url: 'https://signed.example/rooms/room-1/video-2.mp4',
      }, {
        assetId: 'video-1',
        messageId: 'video-swipe-message',
        kind: 'video',
        mimeType: 'video/mp4',
        byteSize: 456,
        createdAt: '2026-05-03T10:00:00.000Z',
        url: 'https://signed.example/rooms/room-1/video-1.mp4',
      }],
      hasMore: false,
      nextCursor: null,
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'video-swipe-message',
          content: '',
          messageType: 'media',
          mediaAsset: {
            id: 'video-1',
            kind: 'video',
            mimeType: 'video/mp4',
            byteSize: 789,
            durationMs: 2400,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);
    await waitFor(() => {
      expect(screen.getByLabelText('nextMedia')).toBeTruthy();
    });

    const stage = screen.getByTestId('media-viewer-stage');
    const track = screen.getByTestId('media-carousel-track');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 300 });

    const activeVideo = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] video');
    expect(activeVideo?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/video-1.mp4?X-Amz-Signature=abc123');

    fireEvent.mouseDown(stage, { clientX: 280, clientY: 220 });
    fireEvent.mouseMove(stage, { clientX: 20, clientY: 222 });
    fireEvent.mouseUp(stage, { clientX: 20, clientY: 222 });

    await waitFor(() => {
      const nextVideo = document.body.querySelector('[data-testid="media-viewer-stage"] [data-active-media="true"] video');
      expect(nextVideo?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/video-2.mp4');
    });
  });

  it('renders audio media messages through signed URLs', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/audio-1.webm',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    const { container } = render(
      <MessageItem
        message={{
          ...message,
          id: 'audio-message',
          content: '',
          messageType: 'media',
          mediaAsset: {
            id: 'audio-1',
            kind: 'audio',
            mimeType: 'audio/webm',
            byteSize: 456,
            durationMs: 1200,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'audio-1' });
    });
    const audio = container.querySelector('audio.roomtalk-audio-player');
    expect(audio).toBeTruthy();
    await waitFor(() => {
      expect(audio?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/audio-1.webm');
    });
    expect(audio?.parentElement?.className).toContain('w-fit max-w-full');
    await waitFor(() => {
      expect(getAudioTranscriptionMock).toHaveBeenCalledWith({ roomId: 'room-1', messageId: 'audio-message' });
    });
    expect(screen.getByText('transcribeAudio')).toBeTruthy();
  });

  it('requests and displays persisted audio transcriptions with hide and show controls', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/audio-1.webm',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });
    getAudioTranscriptionMock.mockResolvedValue({
      assetId: 'audio-1',
      roomId: 'room-1',
      messageId: 'audio-message',
      status: 'not_requested',
    });
    requestAudioTranscriptionMock.mockResolvedValue({
      assetId: 'audio-1',
      roomId: 'room-1',
      messageId: 'audio-message',
      status: 'completed',
      transcript: '你好 hello',
      languageCode: 'zh',
      updatedAt: '2026-05-03T10:16:00.000Z',
      completedAt: '2026-05-03T10:16:00.000Z',
    });

    render(
      <MessageItem
        message={{
          ...message,
          id: 'audio-message',
          content: '',
          messageType: 'media',
          mediaAsset: {
            id: 'audio-1',
            kind: 'audio',
            mimeType: 'audio/webm',
            byteSize: 456,
            durationMs: 1200,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByText('transcribeAudio'));
    await waitFor(() => {
      expect(requestAudioTranscriptionMock).toHaveBeenCalledWith({ roomId: 'room-1', messageId: 'audio-message' });
    });
    expect(await screen.findByText('你好 hello')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('hideAudioTranscript'));
    await waitFor(() => {
      expect(screen.queryByText('你好 hello')).toBeNull();
    });

    fireEvent.click(screen.getByText('showAudioTranscript'));
    expect(await screen.findByText('你好 hello')).toBeTruthy();
  });

  it('disables audio transcription when a ready room returns to restoring', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/rooms/room-1/audio-locked.webm' });
    const audioMessage: Message = {
      ...message,
      id: 'audio-locked-message',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'audio-locked',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
      },
    };
    const props = {
      message: audioMessage,
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };
    const rendered = render(<MessageItem {...props} />);
    await screen.findByText('transcribeAudio');

    rendered.rerender(<MessageItem {...props} isInteractionDisabled />);
    const lockedTranscribe = await screen.findByText('transcribeAudio');
    expect(lockedTranscribe.closest('button')?.hasAttribute('disabled')).toBe(true);
    fireEvent.click(lockedTranscribe);

    expect(requestAudioTranscriptionMock).not.toHaveBeenCalled();
    expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(1);
  });

  it('delays transcription reads until ready and stops pending polling when the session locks again', async () => {
    vi.useFakeTimers();
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/rooms/room-1/audio-poll.webm' });
    getAudioTranscriptionMock.mockResolvedValue({
      assetId: 'audio-poll',
      roomId: 'room-1',
      messageId: 'audio-poll-message',
      status: 'pending',
    });
    const audioMessage: Message = {
      ...message,
      id: 'audio-poll-message',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'audio-poll',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
      },
    };
    const props = {
      message: audioMessage,
      roomPermissions: null,
      onStartEdit: vi.fn(),
      onDeleteMessage: vi.fn(),
      onReply: vi.fn(),
    };

    const rendered = render(<MessageItem {...props} isInteractionDisabled />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getAudioTranscriptionMock).not.toHaveBeenCalled();

    rendered.rerender(<MessageItem {...props} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAudioTranscriptionMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(2500);
      await Promise.resolve();
    });
    expect(getAudioTranscriptionMock).toHaveBeenCalledTimes(2);

    rendered.rerender(<MessageItem {...props} isInteractionDisabled />);
    await act(async () => {
      vi.advanceTimersByTime(7500);
      await Promise.resolve();
    });
    expect(getAudioTranscriptionMock).toHaveBeenCalledTimes(2);
  });

  it('renders videos as tap-to-open previews and plays them inside the media viewer', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/video-1.mp4?X-Amz-Signature=abc123',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    const { container } = render(
      <MessageItem
        message={{
          ...message,
          id: 'video-message',
          content: '',
          messageType: 'media',
          mediaAsset: {
            id: 'video-1',
            kind: 'video',
            mimeType: 'video/mp4',
            byteSize: 789,
            durationMs: 2400,
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledWith({ roomId: 'room-1', assetId: 'video-1' });
    });

    const inlineVideo = container.querySelector('video');
    expect(inlineVideo?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/video-1.mp4?X-Amz-Signature=abc123#t=0.001');
    expect(inlineVideo?.hasAttribute('controls')).toBe(false);

    fireEvent.click(screen.getAllByLabelText('openMediaViewer')[0]);

    const viewerVideo = await waitFor(() => {
      const video = document.body.querySelector('[role="dialog"] video');
      expect(video).toBeTruthy();
      return video;
    });
    expect(viewerVideo?.getAttribute('src')).toBe('https://signed.example/rooms/room-1/video-1.mp4?X-Amz-Signature=abc123');
    expect(viewerVideo?.hasAttribute('controls')).toBe(true);
    expect(viewerVideo?.hasAttribute('autoplay')).toBe(false);
    expect(viewerVideo?.hasAttribute('muted')).toBe(false);

    fireEvent.error(viewerVideo as HTMLVideoElement);
    expect(await screen.findByText('videoPreviewUnsupported')).toBeTruthy();
  });

  it('shows a download fallback when the browser cannot preview a video', async () => {
    getMediaDownloadUrlMock.mockResolvedValue({
      url: 'https://signed.example/rooms/room-1/video-1.mov?X-Amz-Signature=abc123',
      expiresAt: '2026-05-03T10:15:00.000Z',
    });

    const { container } = render(
      <MessageItem
        message={{
          ...message,
          id: 'mov-message',
          content: '',
          messageType: 'media',
          mediaAsset: {
            id: 'video-1',
            kind: 'video',
            mimeType: 'video/quicktime',
            byteSize: 789,
            filename: 'clip.mov',
          },
        }}
        roomPermissions={null}
        onStartEdit={vi.fn()}
        onDeleteMessage={vi.fn()}
        onReply={vi.fn()}
      />
    );

    const firstVideo = await waitFor(() => {
      const video = container.querySelector('video');
      expect(video).toBeTruthy();
      return video as HTMLVideoElement;
    });
    fireEvent.error(firstVideo);

    await waitFor(() => {
      expect(getMediaDownloadUrlMock).toHaveBeenCalledTimes(2);
    });
    const retriedVideo = await waitFor(() => {
      const video = container.querySelector('video');
      expect(video).toBeTruthy();
      return video as HTMLVideoElement;
    });
    fireEvent.error(retriedVideo);

    expect(await screen.findByText(/videoPreviewUnsupported/)).toBeTruthy();
    expect(screen.getByLabelText('downloadMedia')).toBeTruthy();
    expect(screen.getAllByLabelText('openMediaViewer').length).toBeGreaterThan(0);
  });
});
