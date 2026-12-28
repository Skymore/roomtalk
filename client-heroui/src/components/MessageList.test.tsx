// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import * as personalApi from '../utils/personalAgent';
import * as personalChoices from '../utils/personalChoiceTranscript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Message, Room, RoomPermissions } from '../utils/types';
import { buildMessageTimeline, MessageList, MessageListHandle } from './MessageList';
import { PersonalAgentConversation, type PersonalRoomDelivery } from './PersonalAgentConversation';
import { clearCachedRoomMessageWindow, writeCachedRoomMessageWindow } from '../utils/messageHistoryCache';

const messageRenderMock = vi.hoisted(() => vi.fn());
const personalSend = vi.hoisted(() => vi.fn());
const personalUpload = vi.hoisted(() => vi.fn());
const personalQueue = vi.hoisted(() => vi.fn());
const requestAIResponseMock = vi.hoisted(() => vi.fn());
const requestEditMessageAndAIResponseMock = vi.hoisted(() => vi.fn());
const requestRoomAICostMock = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
const editQueuedCodeAgentInputMock = vi.hoisted(() => vi.fn());
const steerQueuedCodeAgentInputMock = vi.hoisted(() => vi.fn());
const cancelQueuedCodeAgentInputMock = vi.hoisted(() => vi.fn());
const loadCodeAgentWorkspaceSnapshotMock = vi.hoisted(() => vi.fn());
const getRoomMessagesForExportMock = vi.hoisted(() => vi.fn());
const getMediaDownloadUrlMock = vi.hoisted(() => vi.fn());
const downloadTranscriptHtmlMock = vi.hoisted(() => vi.fn());
const downloadTranscriptZipMock = vi.hoisted(() => vi.fn());
const sendMessageMock = vi.hoisted(() => vi.fn());
const sendStickerMock = vi.hoisted(() => vi.fn());
const editMessageMock = vi.hoisted(() => vi.fn());
const deleteMessageMock = vi.hoisted(() => vi.fn());
const setMessageReactionMock = vi.hoisted(() => vi.fn());
const getRoomRoleMembersMock = vi.hoisted(() => vi.fn());
const setRoomAdminMock = vi.hoisted(() => vi.fn());
const removeRoomAdminMock = vi.hoisted(() => vi.fn());
const removeRoomMemberMock = vi.hoisted(() => vi.fn());
const transferRoomOwnershipMock = vi.hoisted(() => vi.fn());
const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();
  const pendingHistory: Array<{
    request: Record<string, any>;
    resolve: (history: Record<string, any>) => void;
  }> = [];
  const queuedHistory: Array<Record<string, any>> = [];
  const eventLog: Array<Record<string, any>> = [];
  let headSeq = 0;

  class MockSocketRequestError extends Error {
    constructor(readonly code: string | null, message: string) {
      super(message);
    }
  }

  const resolveHistory = (pending: typeof pendingHistory[number], history: Record<string, any>) => {
    const snapshotSeq = Number(history.snapshotSeq ?? headSeq);
    headSeq = Math.max(headSeq, snapshotSeq);
    pending.resolve({
      ...history,
      requestId: history.requestId || pending.request.requestId,
      snapshotSeq,
    });
  };

  const publishEvent = (roomId: string, type: string, payload: Record<string, any>, notify = true) => {
    headSeq += 1;
    eventLog.push({
      id: `${roomId}:${headSeq}`,
      roomId,
      seq: headSeq,
      schemaVersion: 1,
      type,
      payload,
      createdAt: '2026-07-20T00:00:00.000Z',
    });
    if (notify) handlers.get('room_event_available')?.forEach(handler => handler({ roomId, headSeq }));
  };

  const api = {
    id: 'socket-1',
    handlers,
    publishEvent,
    on: vi.fn((event: string, handler: (...args: any[]) => void) => {
      const eventHandlers = handlers.get(event) || new Set();
      eventHandlers.add(handler);
      handlers.set(event, eventHandlers);
    }),
    off: vi.fn((event: string, handler: (...args: any[]) => void) => {
      handlers.get(event)?.delete(handler);
    }),
    emit: vi.fn(),
    trigger: (event: string, ...args: any[]) => {
      if (event === 'message_history') {
        const history = args[0] as Record<string, any>;
        const pending = pendingHistory.shift();
        if (pending) resolveHistory(pending, history);
        else queuedHistory.push(history);
        return;
      }
      handlers.get(event)?.forEach(handler => handler(...args));
    },
    requestHistory: vi.fn((request: Record<string, any>) => {
      const { requestId: _requestId, ...loggedRequest } = request;
      api.emit('get_room_snapshot', Object.fromEntries(
        Object.entries(loggedRequest).filter(([, value]) => value !== undefined),
      ));
      return new Promise<Record<string, any>>(resolve => {
        const pending = { request, resolve };
        const queued = queuedHistory.shift();
        if (queued) resolveHistory(pending, queued);
        else pendingHistory.push(pending);
      });
    }),
    requestEvents: vi.fn(async (request: Record<string, any>) => ({
      requestId: request.requestId,
      roomId: request.roomId,
      events: eventLog.filter(event => event.roomId === request.roomId && event.seq > request.afterSeq),
      headSeq: Math.max(headSeq, request.afterSeq),
      minAvailableSeq: 1,
      hasMore: false,
    })),
    SocketRequestError: MockSocketRequestError,
    reset: () => {
      handlers.clear();
      pendingHistory.splice(0);
      queuedHistory.splice(0);
      eventLog.splice(0);
      headSeq = 0;
    },
  };
  return api;
});

describe('buildMessageTimeline', () => {
  it('groups one full agent turn while keeping standalone AI and user messages separate', () => {
    const messages = [
      message({ id: 'user-1', content: 'prompt' }),
      message({ id: 'turn-ai-1', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'working' }),
      message({ id: 'turn-tool', clientId: 'code_agent_runner', messageType: 'tool_call', turnId: 'turn-1', content: 'Reading' }),
      message({ id: 'turn-ai-2', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'done' }),
      message({ id: 'ordinary-ai', clientId: 'ai_assistant', messageType: 'ai', content: 'ordinary answer' }),
    ];

    const timeline = buildMessageTimeline(messages, []);

    expect(timeline.map(item => item.kind)).toEqual(['message', 'agent-turn', 'message']);
    expect(timeline[1].kind === 'agent-turn' ? timeline[1].messages.map(item => item.id) : []).toEqual([
      'turn-ai-1',
      'turn-tool',
      'turn-ai-2',
    ]);
  });

  it('infers the Codex backend for legacy turns without persisted metadata', () => {
    const timeline = buildMessageTimeline([
      message({
        id: 'codex-ai',
        clientId: 'ai_assistant',
        messageType: 'ai',
        turnId: 'turn-codex',
        username: 'CodexApp',
      }),
    ], []);

    expect(timeline[0].kind === 'agent-turn' ? timeline[0].turn.backend : null).toBe('codex-app-server');
    expect(timeline[0].kind === 'agent-turn' ? timeline[0].turn.assistantName : null).toBe('Codex');
  });

  it('keeps pending queued prompts out of the canonical history timeline', () => {
    const messages = [
      message({ id: 'turn-1-ai', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'working' }),
      message({
        id: 'queued-next',
        content: 'do this next',
        codeAgentQueuedInput: {
          state: 'queued',
          queuedAt: '2026-07-10T00:00:01.000Z',
          updatedAt: '2026-07-10T00:00:03.000Z',
        },
      }),
      message({ id: 'turn-1-final', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'done' }),
      message({ id: 'turn-2-ai', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-2', content: 'next work' }),
    ];

    const timeline = buildMessageTimeline(messages, []);

    expect(timeline.map(item => item.kind)).toEqual(['agent-turn', 'agent-turn']);
    expect(timeline[0].kind === 'agent-turn' ? timeline[0].messages.map(item => item.id) : []).toEqual([
      'turn-1-ai',
      'turn-1-final',
    ]);
    expect(timeline[1].kind === 'agent-turn' ? timeline[1].turn.id : null).toBe('turn-2');
  });
});

vi.mock('../utils/socket', () => ({
  socket: socketMock,
  clientId: 'client-1',
  sendMessageAndAskAI: personalSend,
  uploadMediaMessage: personalUpload,
  queueCodeAgentInput: personalQueue,
  requestAIResponse: requestAIResponseMock,
  requestEditMessageAndAIResponse: requestEditMessageAndAIResponseMock,
  editQueuedCodeAgentInput: editQueuedCodeAgentInputMock,
  steerQueuedCodeAgentInput: steerQueuedCodeAgentInputMock,
  cancelQueuedCodeAgentInput: cancelQueuedCodeAgentInputMock,
  getRoomMessagesForExport: getRoomMessagesForExportMock,
  getMediaDownloadUrl: getMediaDownloadUrlMock,
  sendMessage: sendMessageMock,
  sendSticker: sendStickerMock,
  editMessage: editMessageMock,
  deleteMessage: deleteMessageMock,
  setMessageReaction: setMessageReactionMock,
  getRoomRoleMembers: getRoomRoleMembersMock,
  setRoomAdmin: setRoomAdminMock,
  removeRoomAdmin: removeRoomAdminMock,
  removeRoomMember: removeRoomMemberMock,
  transferRoomOwnership: transferRoomOwnershipMock,
  requestRoomAICost: requestRoomAICostMock,
  requestRoomSnapshot: socketMock.requestHistory,
  requestRoomEvents: socketMock.requestEvents,
  SocketRequestError: socketMock.SocketRequestError,
}));

vi.mock('../utils/chatExport', () => ({
  downloadTranscriptHtml: downloadTranscriptHtmlMock,
  downloadTranscriptZip: downloadTranscriptZipMock,
}));

vi.mock('../utils/codeAgentWorkspace', async () => {
  const actual = await vi.importActual<typeof import('../utils/codeAgentWorkspace')>('../utils/codeAgentWorkspace');
  return {
    ...actual,
    loadCodeAgentWorkspaceSnapshot: loadCodeAgentWorkspaceSnapshotMock,
  };
});

vi.mock('react-i18next', () => {
  const t = (key: string, values?: { message?: string }) => values?.message ? `${key}:${values.message}` : key;
  return { useTranslation: () => ({ t }) };
});

vi.mock('@iconify/react', () => ({
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} />,
}));

const modalMocks = vi.hoisted(() => ({
  onConfirmDelete: undefined as (() => void) | undefined,
  onSaveAndAskAI: undefined as ((messageId: string, content: string) => void) | undefined,
}));

vi.mock('./MessageItem', () => ({
  MessageItem: ({
    message,
    continuesSender,
    aiRequestRoomKind,
    onRefreshAI,
    onRetryDelivery,
    onJumpToMessage,
    onStartEdit,
    onEditQueuedMessage,
    onSteerQueuedMessage,
    onCancelQueuedMessage,
    onDeleteMessage,
    onSetReaction,
    onOpenWorkspaceFile,
    onUserAction,
    isInteractionDisabled,
  }: {
    message: Message;
    continuesSender?: boolean;
    aiRequestRoomKind?: string;
    onRefreshAI?: (messageId: string) => void;
    onRetryDelivery?: (message: Message) => void;
    onJumpToMessage?: (messageId: string) => void;
    onStartEdit?: (messageId: string) => void;
    onEditQueuedMessage?: (messageId: string) => void;
    onSteerQueuedMessage?: (messageId: string) => void;
    onCancelQueuedMessage?: (messageId: string) => void;
    onDeleteMessage?: (messageId: string) => void;
    onSetReaction?: (messageId: string, reaction: 'like' | 'dislike' | null) => void;
    onOpenWorkspaceFile?: (path: string) => void;
    onUserAction?: (action: 'transferOwnership', message: Message) => void;
    isInteractionDisabled?: boolean;
  }) => {
    messageRenderMock(message.id);
    const originalId = message.replyTo?.messageId;
    return (
    <div
      data-testid="message-item"
      data-message-id={message.id}
      tabIndex={-1}
      data-continuation={continuesSender || undefined}
      data-client-message-id={message.clientMessageId || ''}
      data-delivery-status={message.deliveryStatus || ''}
      data-delivery-error={message.deliveryError || ''}
      data-delivery-action={message.deliveryAction || ''}
      data-ai-request-room-kind={aiRequestRoomKind || ''}
      data-interaction-disabled={String(Boolean(isInteractionDisabled))}
      data-reactions={JSON.stringify(message.reactions || [])}
    >
      {message.content}
      {originalId && <button type="button" onClick={() => onJumpToMessage?.(originalId)}>jump-{message.id}</button>}
      <button type="button" onClick={() => onRefreshAI?.(message.id)}>retry-{message.id}</button>
      <button type="button" onClick={() => onRetryDelivery?.(message)}>retry-delivery-{message.id}</button>
      <button type="button" onClick={() => onStartEdit?.(message.id)}>edit-{message.id}</button>
      <button type="button" onClick={() => onEditQueuedMessage?.(message.id)}>edit-queued-{message.id}</button>
      <button type="button" onClick={() => onSteerQueuedMessage?.(message.id)}>steer-queued-{message.id}</button>
      <button type="button" onClick={() => onCancelQueuedMessage?.(message.id)}>cancel-queued-{message.id}</button>
      <button type="button" onClick={() => onDeleteMessage?.(message.id)}>delete-{message.id}</button>
      <button type="button" onClick={() => onSetReaction?.(message.id, 'like')}>react-{message.id}</button>
      <button type="button" onClick={() => onSetReaction?.(message.id, 'dislike')}>dislike-{message.id}</button>
      <button type="button" onClick={() => onOpenWorkspaceFile?.('src/App.tsx#L42')}>open-workspace-{message.id}</button>
      <button type="button" onClick={() => onUserAction?.('transferOwnership', message)}>transfer-{message.id}</button>
    </div>
    );
  },
  preloadMarkdownContent: () => {},
}));

vi.mock('./DeleteConfirmationModal', () => ({
  DeleteConfirmationModal: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm?: () => void }) => {
    modalMocks.onConfirmDelete = onConfirm;
    return isOpen ? <button type="button" onClick={onConfirm}>confirm-delete</button> : null;
  },
}));

vi.mock('./EditMessageModal', () => ({
  EditMessageModal: ({ message, onSave, onSaveAndAskAI, showSaveAndAskAI = true }: { message?: Message | null; onSave?: (messageId: string, content: string) => void; onSaveAndAskAI?: (messageId: string, content: string) => void; showSaveAndAskAI?: boolean }) => {
    modalMocks.onSaveAndAskAI = onSaveAndAskAI;
    return message ? <>
      <button type="button" onClick={() => onSave?.(message.id, 'edited content')}>save-edit</button>
      {showSaveAndAskAI && <button type="button" onClick={() => onSaveAndAskAI?.(message.id, 'edited content')}>edit-and-ask</button>}
    </> : null;
  },
}));

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  clientId: 'client-1',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-03T10:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const postingPermissions: RoomPermissions = {
  roomId: 'room-1',
  clientId: 'client-1',
  role: 'member',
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

const createLocalStorageMock = (): Storage => {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
};

const resolveNextHistory = async (history: Record<string, unknown>) => {
  await act(async () => {
    socketMock.trigger('message_history', history);
    await Promise.resolve();
  });
};

describe('MessageList optimistic messages', () => {
  beforeEach(async () => {
    cleanup();
    const localStorageMock = createLocalStorageMock();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: localStorageMock });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorageMock });
    socketMock.reset();
    vi.clearAllMocks();
    modalMocks.onConfirmDelete = undefined;
    modalMocks.onSaveAndAskAI = undefined;
    window.localStorage.clear();
    await clearCachedRoomMessageWindow('room-1');
    requestAIResponseMock.mockResolvedValue(undefined);
    requestEditMessageAndAIResponseMock.mockResolvedValue(undefined);
    editQueuedCodeAgentInputMock.mockResolvedValue(undefined);
    steerQueuedCodeAgentInputMock.mockResolvedValue(undefined);
    cancelQueuedCodeAgentInputMock.mockResolvedValue(undefined);
    getRoomMessagesForExportMock.mockResolvedValue([]);
    getMediaDownloadUrlMock.mockResolvedValue({ url: 'https://signed.example/media' });
    downloadTranscriptHtmlMock.mockResolvedValue(undefined);
    downloadTranscriptZipMock.mockResolvedValue(undefined);
    sendMessageMock.mockReset();
    sendStickerMock.mockReset();
    editMessageMock.mockResolvedValue(message({ content: 'edited content' }));
    deleteMessageMock.mockResolvedValue(undefined);
    setMessageReactionMock.mockReset();
    getRoomRoleMembersMock.mockResolvedValue([]);
    setRoomAdminMock.mockResolvedValue(undefined);
    removeRoomAdminMock.mockResolvedValue(undefined);
    removeRoomMemberMock.mockResolvedValue(undefined);
    transferRoomOwnershipMock.mockResolvedValue(undefined);
    loadCodeAgentWorkspaceSnapshotMock.mockResolvedValue({
      roomId: 'room-1',
      backend: 'code-agent',
      source: 'sandbox',
      generatedAt: '2026-05-29T00:00:00.000Z',
      status: { sandboxStatus: 'ready', agentStatus: 'idle', hasSession: false },
      summary: {
        toolCalls: 0,
        toolResults: 0,
        toolErrors: 0,
        lastToolName: null,
      },
      artifacts: [],
      changes: { available: false, changedFiles: [], changedFileStats: [], diffSummary: null },
      commands: [],
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not parse the choice history for each ordinary personal chat row', async ({ onTestFinished }) => {
    const transcript = vi.spyOn(personalChoices, 'personalChoiceTranscript');
    onTestFinished(() => { transcript.mockRestore(); });
    const messages = Array.from({ length: 80 }, (_, index) => message({ id: `m-${index}`, content: `Text ${index}` }));
    render(<MessageList roomId="room-1" presentation="personal-agent" />);
    await resolveNextHistory({ roomId: 'room-1', messages, snapshotSeq: 0, hasMore: false, mode: 'replace' });
    await screen.findByText('Text 79');
    expect(transcript).not.toHaveBeenCalled();
  });

  it('loads saved results and browser history only as past turns approach the viewport', async ({ onTestFinished }) => {
    const results = vi.spyOn(personalApi, 'readPersonalAgentResults').mockResolvedValue({ results: [], total: 0 });
    const visits = vi.spyOn(personalApi, 'readPersonalBrowserObservations').mockResolvedValue({ observations: [], total: 0 });
    onTestFinished(() => { results.mockRestore(); visits.mockRestore(); });
    const observers = new Map<Element, (visible: boolean) => void>();
    vi.stubGlobal('IntersectionObserver', class {
      private callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) { this.callback = callback; }
      observe(target: Element) {
        observers.set(target, isIntersecting => this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
      }
      disconnect() {}
    });
    const messages = ['old', 'running'].map(id => message({ id, turnId: id, content: id }));
    const turns = messages.map(item => ({
      id: item.id, roomId: 'room-1', status: item.id === 'old' ? 'complete' : 'running',
      backend: 'codex-app-server', assistantName: 'Codex', startedAt: item.timestamp, updatedAt: item.timestamp,
    }));
    render(<MessageList roomId="room-1" presentation="personal-agent" />);
    await resolveNextHistory({ roomId: 'room-1', messages, turns, snapshotSeq: 0, hasMore: false, mode: 'replace' });
    const first = screen.getAllByTestId('personal-agent-turn')[0];
    for (const api of [results, visits]) expect(api.mock.calls.map(call => call[2])).toEqual(['running']);
    act(() => observers.get(first)!(false));
    expect(results).toHaveBeenCalledTimes(1);
    await act(async () => observers.get(first)!(true));
    for (const api of [results, visits]) expect(api.mock.calls.map(call => call[2])).toEqual(['running', 'old']);
  });

  it('does not rerender completed agent turns when another message changes', async () => {
    const first = message({ id: 'first-final', turnId: 'first-turn', messageType: 'ai', content: 'Completed first response' });
    const second = message({ id: 'second-final', turnId: 'second-turn', messageType: 'ai', content: 'Second response' });
    const turns = [first, second].map(item => ({
      id: item.turnId!, roomId: 'room-1', status: 'complete', backend: 'codex-app-server',
      assistantName: 'Codex', startedAt: item.timestamp, completedAt: item.timestamp,
      updatedAt: item.timestamp, finalMessageId: item.id,
    }));
    render(<MessageList roomId="room-1" />);
    await resolveNextHistory({ roomId: 'room-1', messages: [first, second], turns, snapshotSeq: 0, hasMore: false, mode: 'replace' });
    await screen.findByText('Completed first response');
    messageRenderMock.mockClear();
    const updated = { ...second, content: 'Updated second response' };
    act(() => socketMock.publishEvent('room-1', 'messages.upserted', { messageIds: [updated.id], messages: [updated] }));
    await screen.findByText('Updated second response');
    expect(messageRenderMock.mock.calls.filter(([id]) => id === first.id)).toHaveLength(0);
    expect(messageRenderMock).toHaveBeenCalledWith(second.id);
  });

  it('centers time at the first message, after a five-minute gap and at local midnight regardless of sender', async () => {
    const { container } = render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    const messages = ['23:45:00', '23:49:59', '23:54:59', '23:58:00', '00:00:05'].map((time, index) => message({
      id: 'time-' + index, clientId: index === 1 ? 'another' : 'sender',
      timestamp: new Date((index < 4 ? '2026-06-01' : '2026-06-02') + 'T' + time).toISOString(),
    }));
    await resolveNextHistory({ roomId: 'room-1', messages, snapshotSeq: 5, hasMore: false, mode: 'replace' });
    await waitFor(() => expect(Array.from(container.querySelectorAll<HTMLTimeElement>('.roomtalk-timeline > time'), el => el.dateTime))
      .toEqual([messages[0].timestamp, messages[2].timestamp, messages[4].timestamp]));
  });

  it('shows pending messages and replaces matching server messages without duplicates', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });

    const pending = message({
      id: 'temp-client-message-1',
      content: 'pending text',
      clientMessageId: 'client-message-1',
      deliveryStatus: 'pending',
    });

    act(() => {
      ref.current?.addOptimisticMessage(pending);
      ref.current?.addOptimisticMessage(pending);
    });

    expect(await screen.findByText('pending text')).toBeTruthy();
    expect(screen.getAllByTestId('message-item')).toHaveLength(1);
    expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('pending');

    const saved = message({
      id: 'server-message-1',
      content: 'saved text',
      clientMessageId: 'client-message-1',
    });

    act(() => {
      socketMock.publishEvent(saved.roomId, 'messages.upserted', { messageIds: [saved.id], messages: [saved] });
      socketMock.publishEvent(saved.roomId, 'messages.upserted', { messageIds: [saved.id], messages: [saved] });
    });

    await waitFor(() => {
      expect(screen.getByText('saved text')).toBeTruthy();
    });
    expect(screen.queryByText('pending text')).toBeNull();
    expect(screen.getAllByTestId('message-item')).toHaveLength(1);
    expect(screen.getByTestId('message-item').getAttribute('data-message-id')).toBe('server-message-1');
    expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('sent');
  });

  it('rolls back only the current client reaction without dropping newer messages', async () => {
    let rejectReaction: (error: Error) => void = () => {};
    setMessageReactionMock.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectReaction = reject;
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({
      id: 'reaction-target',
      reactions: [{ clientId: 'client-2', type: 'dislike' }],
    });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-target'));
    await waitFor(() => expect(setMessageReactionMock).toHaveBeenCalledWith('room-1', 'reaction-target', 'like'));

    const newer = message({ id: 'newer-message', content: 'arrived while reaction was saving' });
    act(() => {
      socketMock.publishEvent(newer.roomId, 'messages.upserted', { messageIds: [newer.id], messages: [newer] });
    });
    expect(await screen.findByText(newer.content)).toBeTruthy();

    await act(async () => {
      rejectReaction(new Error('reaction write failed'));
      await Promise.resolve();
    });

    expect(screen.getByText(newer.content)).toBeTruthy();
    const targetItem = screen.getAllByTestId('message-item')
      .find(item => item.getAttribute('data-message-id') === target.id);
    expect(targetItem?.getAttribute('data-reactions')).toBe(JSON.stringify(target.reactions));
  });

  it('keeps a newer canonical same-client reaction when an older local mutation fails', async () => {
    let rejectReaction: (error: Error) => void = () => {};
    setMessageReactionMock.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectReaction = reject;
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({ id: 'reaction-same-client-event-race' });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-same-client-event-race'));
    await waitFor(() => expect(setMessageReactionMock).toHaveBeenCalledTimes(1));

    act(() => {
      socketMock.publishEvent(target.roomId, 'messages.upserted', {
        messageIds: [target.id],
        messages: [{
          ...target,
          reactions: [{ clientId: 'client-1', type: 'dislike' }],
        }],
      });
    });
    await waitFor(() => expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-1', type: 'dislike' },
    ])));

    await act(async () => {
      rejectReaction(new Error('older like failed'));
      await Promise.resolve();
    });

    expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-1', type: 'dislike' },
    ]));
  });

  it('ignores stale reaction acknowledgements and rollbacks after a newer toggle', async () => {
    const requests: Array<{
      resolve: (message: Message) => void;
      reject: (error: Error) => void;
    }> = [];
    setMessageReactionMock.mockImplementation(() => new Promise<Message>((resolve, reject) => {
      requests.push({ resolve, reject });
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({ id: 'reaction-race' });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-race'));
    fireEvent.click(screen.getByText('dislike-reaction-race'));
    await waitFor(() => expect(requests).toHaveLength(2));

    await act(async () => {
      requests[1].resolve(message({
        id: target.id,
        reactions: [{ clientId: 'client-1', type: 'dislike' }],
      }));
      await Promise.resolve();
    });
    fireEvent.click(screen.getByText('react-reaction-race'));
    await waitFor(() => expect(requests).toHaveLength(3));
    await act(async () => {
      requests[0].reject(new Error('stale like failed'));
      await Promise.resolve();
    });
    await act(async () => {
      requests[2].resolve(message({
        id: target.id,
        reactions: [{ clientId: 'client-1', type: 'like' }],
      }));
      await Promise.resolve();
    });

    const targetItem = screen.getByTestId('message-item');
    expect(targetItem.getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-1', type: 'like' },
    ]));
  });

  it('rolls overlapping failed reaction toggles back to the last confirmed state', async () => {
    const requests: Array<{ reject: (error: Error) => void }> = [];
    setMessageReactionMock.mockImplementation(() => new Promise<Message>((_resolve, reject) => {
      requests.push({ reject });
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({ id: 'reaction-double-failure' });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-double-failure'));
    fireEvent.click(screen.getByText('dislike-reaction-double-failure'));
    await waitFor(() => expect(requests).toHaveLength(2));

    await act(async () => {
      requests[0].reject(new Error('like failed'));
      await Promise.resolve();
    });
    await act(async () => {
      requests[1].reject(new Error('dislike failed'));
      await Promise.resolve();
    });

    expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe('[]');
  });

  it('rolls the latest failed reaction back to an earlier successful stale acknowledgement', async () => {
    const requests: Array<{
      resolve: (message: Message) => void;
      reject: (error: Error) => void;
    }> = [];
    setMessageReactionMock.mockImplementation(() => new Promise<Message>((resolve, reject) => {
      requests.push({ resolve, reject });
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({ id: 'reaction-success-then-failure' });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-success-then-failure'));
    fireEvent.click(screen.getByText('dislike-reaction-success-then-failure'));
    await waitFor(() => expect(requests).toHaveLength(2));

    await act(async () => {
      requests[0].resolve(message({
        id: target.id,
        reactions: [{ clientId: 'client-1', type: 'like' }],
      }));
      await Promise.resolve();
    });
    expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-1', type: 'dislike' },
    ]));

    await act(async () => {
      requests[1].reject(new Error('dislike failed'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-1', type: 'like' },
    ]));
  });

  it('merges a reaction acknowledgement without overwriting a newer peer reaction event', async () => {
    let resolveOwnReaction: (message: Message) => void = () => {};
    setMessageReactionMock.mockImplementation(() => new Promise<Message>(resolve => {
      resolveOwnReaction = resolve;
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const target = message({ id: 'reaction-peer-race' });
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [target],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    fireEvent.click(await screen.findByText('react-reaction-peer-race'));
    await waitFor(() => expect(setMessageReactionMock).toHaveBeenCalledTimes(1));
    act(() => {
      socketMock.publishEvent(target.roomId, 'messages.upserted', {
        messageIds: [target.id],
        messages: [{
          ...target,
          reactions: [
            { clientId: 'client-1', type: 'like' },
            { clientId: 'client-2', type: 'dislike' },
          ],
        }],
      });
    });

    await act(async () => {
      resolveOwnReaction({
        ...target,
        reactions: [{ clientId: 'client-1', type: 'like' }],
      });
      await Promise.resolve();
    });

    expect(screen.getByTestId('message-item').getAttribute('data-reactions')).toBe(JSON.stringify([
      { clientId: 'client-2', type: 'dislike' },
      { clientId: 'client-1', type: 'like' },
    ]));
  });

  it('wires queued edit, steer, and cancel actions to their dedicated APIs', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} presentation="code-agent" />);
    const queuedMessage = message({
      id: 'queued-1',
      codeAgentQueuedInput: {
        state: 'queued',
        queuedAt: '2026-07-10T00:00:00.000Z',
        updatedAt: '2026-07-10T00:00:00.000Z',
      },
    });

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [queuedMessage],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    expect((await screen.findByTestId('code-agent-pending-queue')).closest('[role="log"]')).toBeNull();

    fireEvent.click(await screen.findByText('steer-queued-queued-1'));
    await waitFor(() => expect(steerQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1', 'queued-1'));

    fireEvent.click(screen.getByText('cancel-queued-queued-1'));
    await waitFor(() => expect(cancelQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1', 'queued-1'));

    fireEvent.click(screen.getByText('edit-queued-queued-1'));
    expect(screen.queryByText('edit-and-ask')).toBeNull();
    fireEvent.click(await screen.findByText('save-edit'));
    await waitFor(() => expect(editQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1', 'queued-1', 'edited content'));
  });

  describe('personal conversation delivery', () => {
    const room = {id:'room-1', creatorId:'client-1', name:'Agent', createdAt:message().timestamp, personalAgentOwnerId:'client-1', personalAgentThreadKind:'main' as const};
    const showError = vi.fn();
    const open = async (messages: Message[] = [], codeAgentStatus: 'running' | 'idle' = 'idle') => {
      const deliveries = new Map<string, PersonalRoomDelivery>();
      const conversation=(active:boolean,permissions=postingPermissions)=><PersonalAgentConversation deliveries={deliveries} active={active} room={{...room, codeAgentStatus}} clientId="client-1" username="Owner" roomPermissions={permissions}
        isRoomSessionReady canUseRetainedRoomAccess ensureRoomSessionReady={vi.fn().mockResolvedValue(undefined)}
        onRoomUpdated={vi.fn()} onRoomDeleted={vi.fn()} onRoomAccessDenied={vi.fn()} onBack={vi.fn()} onComputer={vi.fn()} showError={showError}/>;
      const {rerender}=render(conversation(true));
      await resolveNextHistory({roomId:room.id, messages, snapshotSeq:0, hasMore:false, mode:'replace'});
      return (active:boolean|'leave',permissions=postingPermissions)=>rerender(active==='leave' ? <></> : conversation(active,permissions));
    };
    const type = (text: string) => {
      const editor = screen.getByRole('textbox');
      Object.defineProperty(editor,'innerText',{configurable:true,value:text});
      editor.textContent = text;
      fireEvent.input(editor);
    };
    const send = (text: string) => {
      type(text);
      fireEvent.keyDown(screen.getByRole('textbox'),{key:'Enter'});
    };
    const image = async () => {
      personalUpload.mockResolvedValue({id:'picture',mediaAsset:{kind:'image',filename:'picture.jpg'}});
      const file = screen.getByTestId('personal-agent-conversation').querySelector('input[type=file]')!;
      fireEvent.change(file,{target:{files:[new File(['image'],'picture.jpg',{type:'image/jpeg'})]}});
      await screen.findByText('picture.jpg');
    };
    const queued = (clientMessageId:string, content:string, codeAgentImageMessageIds?:string[]) => message({
      id:'saved', clientMessageId, content, codeAgentImageMessageIds,
      codeAgentQueuedInput:{state:'queued',queuedAt:message().timestamp,updatedAt:message().timestamp},
    });
    beforeEach(({onTestFinished})=>{
      personalSend.mockReset();
      personalQueue.mockReset();
      showError.mockClear();
      const results = vi.spyOn(personalApi, 'readPersonalAgentResults').mockResolvedValue({ results: [], total: 0 });
      const visits = vi.spyOn(personalApi, 'readPersonalBrowserObservations').mockResolvedValue({ observations: [], total: 0 });
      onTestFinished(() => { results.mockRestore(); visits.mockRestore(); });
    });

    it('does not confirm an aiError and keeps the original image and ID on retry', async () => {
      personalSend.mockImplementationOnce(async ({clientMessageId,content})=>({
        userMessage:message({clientMessageId,content}),aiStarted:false,aiError:'Resume this task',
      })).mockImplementationOnce(async ({clientMessageId,content,imageMessageIds})=>({
        userMessage:queued(clientMessageId,content,imageMessageIds),aiStarted:false,
      }));
      await open();
      await image();
      send('Read this picture');
      const retry = await screen.findByRole('button',{name:'retry'});
      expect(screen.getByText('Resume this task')).toBeTruthy();
      expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toContain('Read this picture');
      fireEvent.click(retry);
      await screen.findByTestId('personal-pending-message');
      expect(personalSend.mock.calls[1]).toEqual(personalSend.mock.calls[0]);
      expect(personalSend.mock.calls[1][0].imageMessageIds).toEqual(['picture']);
      expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toBeNull();
      expect(screen.queryByText('picture.jpg')).toBeNull();
    });

    it('identifies each retry and disables it without posting permission or during another send', async () => {
      let reject!: (error:Error)=>void;
      personalSend.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(new Error('Offline'))
        .mockImplementationOnce(()=>new Promise((_,fail)=>{ reject=fail; }));
      const update=await open();
      const retry=(description:string)=>screen.getByRole('button',{name:'retry',description}) as HTMLButtonElement;
      send('First image');
      await screen.findByRole('button',{name:'retry'});
      send('Second image');
      await waitFor(()=>expect(screen.getAllByRole('button',{name:'retry'})).toHaveLength(2));
      update(true,{...postingPermissions,canPost:false});
      expect(retry('First image').disabled).toBe(true);
      expect(retry('Second image').disabled).toBe(true);
      update(true);
      fireEvent.click(retry('First image'));
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(3));
      expect(retry('Second image').disabled).toBe(true);
      await act(async()=>reject(new Error('Offline')));
      expect(retry('Second image').disabled).toBe(false);
      expect(personalSend.mock.calls[2]).toEqual(personalSend.mock.calls[0]);
    });

    it('keeps the failed image, next draft and its own attachment across tabs without listening while away', async () => {
      personalSend.mockRejectedValueOnce(new Error('Paused')).mockImplementationOnce(async ({clientMessageId,content,imageMessageIds})=>
        ({userMessage:queued(clientMessageId,content,imageMessageIds),aiStarted:false}));
      const setActive=await open();
      await image();
      send('Read this picture');
      await screen.findByRole('button',{name:'retry'});
      type('Another draft');
      personalUpload.mockResolvedValue({id:'next',mediaAsset:{kind:'image',filename:'next.jpg'}});
      fireEvent.change(screen.getByTestId('personal-agent-conversation').querySelector('input[type=file]')!,
        {target:{files:[new File(['image'],'next.jpg',{type:'image/jpeg'})]}});
      await screen.findByText('next.jpg');
      setActive(false);
      expect(socketMock.handlers.get('room_event_available')?.size).toBe(0);
      setActive(true);
      await resolveNextHistory({roomId:room.id,messages:[],snapshotSeq:0,hasMore:false,mode:'replace'});
      fireEvent.click(await screen.findByRole('button',{name:'retry'}));
      await screen.findByTestId('personal-pending-message');
      expect(personalSend).toHaveBeenCalledTimes(2);
      expect(personalSend.mock.calls[1]).toEqual(personalSend.mock.calls[0]);
      expect(personalSend.mock.calls[1][0].imageMessageIds).toEqual(['picture']);
      expect(screen.getByText('next.jpg')).toBeTruthy();
      expect(screen.getByRole('textbox').textContent).toBe('Another draft');
    });

    it.each(['tab','room'])('reconciles a send accepted while away from the %s before a lost acknowledgement can create a retry', async mode => {
      let timeout!: (error: Error)=>void;
      personalSend.mockImplementationOnce(()=>new Promise((_,reject)=>{timeout=reject;}));
      const setActive=await open();
      send('In transit');
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(1));
      if(mode==='tab')type('Another draft');
      setActive(mode==='tab' ? false : 'leave');
      expect(socketMock.handlers.get('room_event_available')?.size).toBe(0);
      const saved=queued(personalSend.mock.calls[0][0].clientMessageId,'In transit');
      await act(async()=>socketMock.publishEvent('room-1','messages.upserted',{messageIds:[saved.id],messages:[saved]}));
      setActive(true);
      await resolveNextHistory({roomId:room.id,messages:[saved],snapshotSeq:1,hasMore:false,mode:'replace'});
      await screen.findByTestId('personal-pending-message');
      await act(async()=>timeout(new Error('Timed out')));
      expect(screen.getAllByText('In transit')).toHaveLength(1);
      expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
      expect(screen.getByRole('textbox').textContent).toBe(mode==='tab' ? 'Another draft' : '');
      if(mode==='room')expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toBeNull();
      expect(personalSend).toHaveBeenCalledTimes(1);
    });

    it.each(['timeout first','replay first','other image'])('settles only matching personal sends inserted and deleted in one replay (%s)', async mode => {
      let timeout!: (error: Error)=>void;
      personalSend.mockImplementationOnce(()=>new Promise((_,reject)=>{timeout=reject;}));
      await open();
      await image();
      send('Read this picture');
      await waitFor(()=>expect(personalSend).toHaveBeenCalledOnce());
      const saved=queued(personalSend.mock.calls[0][0].clientMessageId,'Read this picture',[mode==='other image'?'other':'picture']);
      const reject=()=>act(async()=>timeout(new Error('Timed out')));
      if(mode==='timeout first')await reject();
      await act(async()=>{
        socketMock.publishEvent(room.id,'messages.upserted',{messageIds:[saved.id],messages:[saved]},false);
        socketMock.publishEvent(room.id,'messages.deleted',{messageIds:[saved.id]});
      });
      if(mode!=='timeout first')await reject();
      const unrelated=mode==='other image';
      expect(screen.queryAllByRole('button',{name:'retry'})).toHaveLength(unrelated?1:0);
      expect(screen.queryAllByText('Read this picture')).toHaveLength(unrelated?1:0);
      expect(Boolean(localStorage.getItem('roomtalk.textDraft.client-1.room-1'))).toBe(unrelated);
    });

    it('keeps text recoverable until a matching queued or started message is confirmed', async () => {
      personalSend.mockImplementationOnce(async ({clientMessageId,content})=>({
        userMessage:message({clientMessageId,content}), aiStarted:false,
      })).mockImplementationOnce(async ({clientMessageId,content})=>({
        userMessage:{...queued(clientMessageId, content),roomId:'different'}, aiStarted:false,
      })).mockImplementationOnce(async ({clientMessageId,content})=>({
        userMessage:message({clientMessageId,content,turnId:'started'}),aiStarted:false,
      }));
      await open();
      send('Keep me');
      fireEvent.click(await screen.findByRole('button',{name:'retry'}));
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(2));
      const retry = await screen.findByRole('button',{name:'retry'});
      expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toContain('Keep me');
      fireEvent.click(retry);
      await waitFor(()=>expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toBeNull());
      expect(screen.getAllByText('Keep me')).toHaveLength(1);
      expect(personalSend.mock.calls[2]).toEqual(personalSend.mock.calls[0]);
    });

    it('accepts a starting queue receipt while another turn runs', async () => {
      personalQueue.mockImplementationOnce(async ({clientMessageId,content}) => message({clientMessageId,content,
        codeAgentQueuedInput:{state:'starting',queuedAt:message().timestamp,updatedAt:message().timestamp},
      }));
      await open([], 'running');
      send('Add this');
      await waitFor(()=>expect(personalQueue).toHaveBeenCalledTimes(1));
      expect(personalSend).not.toHaveBeenCalled();
      expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toBeNull();
      expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
    });

    it('lets the next draft send after a confirmed event even when the original ACK times out', async () => {
      let timeout!: (error: Error)=>void;
      personalSend.mockImplementationOnce(()=>new Promise((_,reject)=>{timeout=reject;}))
        .mockImplementationOnce(async ({clientMessageId,content})=>({userMessage:queued(clientMessageId,content),aiStarted:false}));
      await open();
      await image();
      send('Read this picture');
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(1));
      type('Another draft');
      const saved = queued(personalSend.mock.calls[0][0].clientMessageId,'Read this picture',['picture']);
      await act(async()=>socketMock.publishEvent('room-1','messages.upserted',{messageIds:[saved.id],messages:[saved]}));
      await screen.findByTestId('personal-pending-message');
      expect(screen.getByRole('textbox').textContent).toBe('Another draft');
      expect(screen.queryByText('picture.jpg')).toBeNull();
      send('Another draft');
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(2));
      expect(personalSend.mock.calls[1][0].imageMessageIds).toEqual([]);
      await act(async()=>timeout(new Error('ACK lost')));
      expect(showError).not.toHaveBeenCalled();
      expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
    });

    it.each([
      ['other text', 'Other device', ['picture']],
      ['another image', 'First draft', ['different']],
    ] as const)('does not settle a draft on a matching ID with %s', async (_label,content,images) => {
      let reject!: (error:Error)=>void;
      personalSend.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
      await open();
      await image();
      send('First draft');
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(1));
      const saved = queued(personalSend.mock.calls[0][0].clientMessageId,content,[...images]);
      await act(async()=>socketMock.publishEvent('room-1','messages.upserted',{messageIds:[saved.id],messages:[saved]}));
      await act(async()=>reject(new Error('Different request')));
      expect(localStorage.getItem('roomtalk.textDraft.client-1.room-1')).toContain('First draft');
      expect(screen.getByTestId('personal-pending-message').textContent).toContain(content);
      expect(screen.getByTestId('personal-user-message').textContent).toContain('First draft');
      expect(screen.getByText('Different request')).toBeTruthy();
      expect(screen.getByRole('button',{name:'retry'})).toBeTruthy();
    });

    it('visibly retries once, then updates the failure reason without touching a newer draft', async () => {
      let fail!: (error:Error)=>void;
      personalSend.mockRejectedValueOnce(new Error('Disconnected')).mockImplementationOnce(()=>new Promise((_,reject)=>{fail=reject;}));
      await open();
      send('Please retry');
      fireEvent.click(await screen.findByRole('button',{name:'retry'}));
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(2));
      type('Unsent work');
      expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
      expect(screen.getByText('messageSending')).toBeTruthy();
      await act(async()=>fail(Object.assign(new Error('Still paused'), { code: 'PERSONAL_TASK_PAUSED' })));
      expect(screen.getByText('personalSendPaused')).toBeTruthy();
      expect(screen.getByRole('button',{name:'retry'})).toBeTruthy();
      expect(screen.getByRole('textbox').textContent).toBe('Unsent work');
      expect(personalSend.mock.calls[1]).toEqual(personalSend.mock.calls[0]);
    });

    it('waits for a validated choice and retries only through the original selection', async () => {
      let reject!: (error:Error)=>void;
      personalSend.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}))
        .mockImplementationOnce(async ({clientMessageId,content})=>({
          // The socket wrapper returns false on an accepted replay without an AI placeholder.
          userMessage:message({id:'chosen',clientMessageId,content,turnId:'selected'}),aiStarted:false,
        }));
      const panel = {id:'panel',threadId:room.id,turnId:'turn',candidateSetVersion:1,type:'clarification',
        title:'Choose a stop',mode:'sample',options:[{id:'north',label:'North',details:[],sources:[]}]};
      const call = {turnId:'turn', toolCallId:'ask', toolName:'present_choices'};
      const history = [
        message({...call,id:'call',messageType:'tool_call'}),
        message({...call,id:'result',messageType:'tool_result',content:JSON.stringify({panel})}),
      ];
      const setActive=await open(history);
      type('Draft behind the choice');
      fireEvent.click(await screen.findByRole('button',{name:'North'}));
      await waitFor(()=>expect(personalSend).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('personal-user-message')).toBeNull();
      expect(screen.queryByText('personalChoicesEarlier')).toBeNull();
      await act(async()=>reject(new Error('Choice unavailable')));
      expect(screen.getByText('Choice unavailable')).toBeTruthy();
      expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
      setActive(false);
      setActive(true);
      await resolveNextHistory({roomId:room.id,messages:history,snapshotSeq:0,hasMore:false,mode:'replace'});
      expect(screen.getByText('Choice unavailable')).toBeTruthy();
      fireEvent.click(screen.getByRole('button',{name:'personalChoicesRetry'}));
      await screen.findByText('personalChoicesSubmitted');
      expect(screen.queryByText('personalChoicesEarlier')).toBeNull();
      expect(screen.getByTestId('personal-user-message').textContent).toBe('North');
      expect(personalQueue).not.toHaveBeenCalled();
      expect(personalSend.mock.calls[1]).toEqual(personalSend.mock.calls[0]);
      expect(screen.getByRole('textbox').textContent).toBe('Draft behind the choice');
      const saved = message({id:'chosen',turnId:'selected',timestamp:'2026-05-03T10:01:00.000Z',
        clientMessageId:personalSend.mock.calls[1][0].clientMessageId,content:personalSend.mock.calls[1][0].content});
      setActive(false);
      setActive(true);
      await resolveNextHistory({roomId:room.id,messages:[...history,saved],snapshotSeq:0,hasMore:false,mode:'replace'});
      expect(screen.getByRole('button',{name:'North'}).getAttribute('aria-pressed')).toBe('true');
      const failedReply=message({id:'response',turnId:'selected',timestamp:'2026-05-03T10:01:01.000Z',messageType:'ai',status:'error',content:'Assistant interrupted'});
      await act(async()=>socketMock.publishEvent(room.id,'messages.upserted',{messageIds:[failedReply.id],messages:[failedReply]}));
      await screen.findByText('Assistant interrupted');
      expect(screen.getByText('personalChoicesSubmitted')).toBeTruthy();
      expect(screen.queryByText('personalChoicesEarlier')).toBeNull();
      expect(personalSend).toHaveBeenCalledTimes(2);
    });
  });

  it('shows the source personal queue with a remove action without workspace edit controls',async()=>{
    render(<MessageList roomId="room-1" presentation="personal-agent" roomPermissions={{canPost:true,canUseCodeAgent:true} as RoomPermissions}/>);
    const queued=message({id:'queued-personal',content:'Next personal task',codeAgentQueuedInput:{state:'queued',queuedAt:'2026-10-06T10:00:00Z',updatedAt:'2026-10-06T10:00:00Z'}});
    await resolveNextHistory({roomId:'room-1',messages:[queued],snapshotSeq:1,hasMore:false,mode:'replace'});
    expect(await screen.findByTestId('personal-pending-message')).toBeTruthy();
    expect(screen.queryByText('edit-queued-queued-personal')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalQueueRemove:Next personal task'}));
    await waitFor(()=>expect(cancelQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1','queued-personal'));
  });

  it('expands clipped queue text without removing the message or adding a toggle for short text', async ({onTestFinished}) => {
    const content = 'A long request ending with the destination';
    const height=vi.spyOn(Element.prototype,'scrollHeight','get').mockImplementation(function (this: Element) {
      return this.textContent===content ? 60 : 0;
    });
    onTestFinished(()=>{height.mockRestore();});
    const queue = {state:'queued',queuedAt:message().timestamp,updatedAt:message().timestamp} as const;
    render(<MessageList roomId="room-1" presentation="personal-agent" roomPermissions={postingPermissions}/>);
    await resolveNextHistory({roomId:'room-1', messages:[
      message({id:'long',content,codeAgentQueuedInput:queue}),
      message({id:'short',content:'Short request',codeAgentQueuedInput:queue}),
    ], snapshotSeq:1,hasMore:false,mode:'replace'});
    const toggle=await screen.findByRole('button',{name:content});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('button',{name:'Short request'})).toBeNull();
    expect(cancelQueuedCodeAgentInputMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'personalQueueRemove:'+content}));
    await waitFor(()=>expect(cancelQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1','long'));
  });

  it('keeps manual follow-ups removable without exposing automatic task continuations', async () => {
    const queued = {state: 'queued', queuedAt: message().timestamp, updatedAt: message().timestamp} as const;
    const content = 'Reviewed action 123 succeeded.';
    const messages = [
      message({id:'manual', position:1, content, codeAgentQueuedInput:queued}),
      message({id:'receipt', position:2, content, codeAgentQueuedInput:{...queued, personalAgentContinuation:true}}),
      message({id:'later', position:3, content:'Second follow-up', codeAgentQueuedInput:queued}),
    ];
    render(<MessageList roomId="room-1" presentation="personal-agent" roomPermissions={postingPermissions}/>);
    await resolveNextHistory({roomId:'room-1', messages, snapshotSeq:1, hasMore:false, mode:'replace'});
    const queue = await screen.findByTestId('code-agent-pending-queue');
    expect(queue.querySelector('[role="status"]')?.textContent).toBe('personalContinuationQueued');
    expect(screen.getAllByTestId('personal-pending-message').map(row=>row.textContent)).toEqual([content, 'Second follow-up']);
    fireEvent.click(screen.getByRole('button',{name:'personalQueueRemove:'+content}));
    await waitFor(()=>expect(cancelQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1','manual'));
  });

  it('reports a starting continuation without exposing its content or a remove button', async () => {
    const automatic = message({content:'Internal answer fields', codeAgentQueuedInput:{
      state:'starting', queuedAt:message().timestamp, updatedAt:message().timestamp, personalAgentContinuation:true,
    }});
    render(<MessageList roomId="room-1" presentation="personal-agent" roomPermissions={postingPermissions}/>);
    await resolveNextHistory({roomId:'room-1', messages:[automatic], snapshotSeq:1, hasMore:false, mode:'replace'});
    const queue = await screen.findByTestId('code-agent-pending-queue');
    expect(queue.querySelector('[role="status"]')?.textContent).toBe('personalContinuationStarting');
    expect(queue.textContent).not.toContain(automatic.content);
    expect(queue.querySelector('button')).toBeNull();
  });

  it('keeps the conversation, one task link and the reply when a continuation starts', async ({ onTestFinished }) => {
    const results = vi.spyOn(personalApi, 'readPersonalAgentResults').mockResolvedValue({ results: [], total: 0 });
    const visits = vi.spyOn(personalApi, 'readPersonalBrowserObservations').mockResolvedValue({ observations: [], total: 0 });
    onTestFinished(() => { results.mockRestore(); visits.mockRestore(); });
    const openTask = vi.fn();
    const messages = [
      message({id:'history', position:1, content:'Earlier conversation'}),
      message({id:'attachment', position:2, messageType:'media', content:'trip.pdf'}),
      message({id:'prior', position:3, turnId:'earlier', content:'Internal instructions', codeAgentQueuedInput:{
        state:'started', turnId:'earlier', queuedAt:message().timestamp, updatedAt:message().timestamp, personalAgentContinuation:true,
      }}),
      message({id:'prior-reply', position:4, turnId:'earlier', messageType:'ai', content:'Earlier response'}),
      message({id:'continuation', position:5, turnId:'run', content:'Internal instructions', codeAgentQueuedInput:{
        state:'started', turnId:'run', queuedAt:message().timestamp, updatedAt:message().timestamp, personalAgentContinuation:true,
      }}),
      message({id:'reply', position:6, turnId:'run', messageType:'ai', content:'Finished the task'}),
    ];
    render(<MessageList roomId="room-1" presentation="personal-agent" onOpenPersonalTask={openTask}/>);
    await resolveNextHistory({roomId:'room-1', messages, snapshotSeq:2, hasMore:false, mode:'replace'});
    expect(await screen.findByText('Earlier conversation')).toBeTruthy();
    expect(screen.getByText('trip.pdf')).toBeTruthy();
    expect(await screen.findByText('Earlier response')).toBeTruthy();
    expect(await screen.findByText('Finished the task')).toBeTruthy();
    expect(screen.queryByText('Internal instructions')).toBeNull();
    expect(screen.queryByTestId('code-agent-pending-queue')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalTaskDetail'}));
    expect(openTask).toHaveBeenCalledTimes(1);
  });

  it('can mark pending messages as failed', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    act(() => {
      ref.current?.addOptimisticMessage(message({
        id: 'temp-client-message-2',
        content: 'will fail',
        clientMessageId: 'client-message-2',
        deliveryStatus: 'pending',
      }));
    });

    act(() => {
      ref.current?.markOptimisticMessageFailed('client-message-2', 'network down');
    });

    expect(await screen.findByText('will fail')).toBeTruthy();
    expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('failed');
    expect(screen.getByTestId('message-item').getAttribute('data-delivery-error')).toBe('network down');
  });

  it('retries a failed text message with its original id, content, reply, and avatar', async () => {
    let resolveRetry: (message: Message) => void = () => {};
    sendMessageMock.mockImplementation(() => new Promise<Message>((resolve) => {
      resolveRetry = resolve;
    }));
    const ref = createRef<MessageListHandle>();
    render(
      <MessageList
        ref={ref}
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        isRoomSessionReady
      />,
    );

    const failed = message({
      id: 'temp-client-message-3',
      content: 'retry this text',
      clientMessageId: 'client-message-3',
      deliveryStatus: 'failed',
      deliveryError: 'network down',
      username: 'Ada',
      avatar: { text: 'A', color: 'primary' },
      replyTo: { messageId: 'quoted-1', messageType: 'text', preview: 'quoted' },
    });
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    act(() => {
      ref.current?.addOptimisticMessage(failed);
    });

    fireEvent.click(await screen.findByText('retry-delivery-temp-client-message-3'));

    await waitFor(() => {
      expect(sendMessageMock).toHaveBeenCalledWith(
        'retry this text',
        'room-1',
        'text',
        'Ada',
        { text: 'A', color: 'primary' },
        'quoted-1',
        'client-message-3',
        undefined,
      );
    });
    expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('pending');

    const saved = message({
      id: 'server-message-3',
      content: failed.content,
      clientMessageId: failed.clientMessageId,
      username: failed.username,
      avatar: failed.avatar,
      replyTo: failed.replyTo,
    });
    await act(async () => resolveRetry(saved));

    await waitFor(() => {
      expect(screen.getByTestId('message-item').getAttribute('data-message-id')).toBe('server-message-3');
      expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('sent');
    });
  });

  it('retains caption ordering in a mixed-media batch when retrying after a disconnect', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={postingPermissions} isRoomSessionReady />);
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    const failed = message({
      id: 'temp-caption', clientMessageId: 'caption', content: 'caption', deliveryStatus: 'failed',
      clientBatchId: 'images-caption', clientBatchIndex: 2,
    });
    const key = 'roomtalk.textDraft.client-1.room-1';
    localStorage.setItem(key, JSON.stringify({ text: 'caption', updatedAt: 1, clientMessageId: 'caption' }));
    sendMessageMock.mockResolvedValueOnce(message({ id: 'saved-caption', clientMessageId: 'caption' }));
    act(() => ref.current?.addOptimisticMessage(failed));
    fireEvent.click(await screen.findByText('retry-delivery-temp-caption'));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    expect(sendMessageMock.mock.calls[0][7]).toEqual({ id: 'images-caption', index: 2 });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('retries a failed sticker and keeps a retry failure visible', async () => {
    sendStickerMock.mockRejectedValueOnce(new Error('still offline'));
    const ref = createRef<MessageListHandle>();
    render(
      <MessageList
        ref={ref}
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        isRoomSessionReady
      />,
    );
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    act(() => {
      ref.current?.addOptimisticMessage(message({
        id: 'temp-sticker-1',
        content: 'xiaokumao/001/01',
        messageType: 'sticker',
        clientMessageId: 'client-sticker-1',
        deliveryStatus: 'failed',
        deliveryError: 'offline',
        username: 'Ada',
        avatar: { text: 'A', color: 'primary' },
      }));
    });

    fireEvent.click(await screen.findByText('retry-delivery-temp-sticker-1'));

    await waitFor(() => {
      expect(sendStickerMock).toHaveBeenCalledWith(
        'xiaokumao/001/01',
        'room-1',
        'Ada',
        { text: 'A', color: 'primary' },
        undefined,
        'client-sticker-1',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('message-item').getAttribute('data-delivery-status')).toBe('failed');
      expect(screen.getByTestId('message-item').getAttribute('data-delivery-error')).toBe('still offline');
    });
  });

  it('does not retry delivery while posting is unavailable', async () => {
    const ref = createRef<MessageListHandle>();
    render(
      <MessageList
        ref={ref}
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={{ ...postingPermissions, canPost: false }}
        isRoomSessionReady
      />,
    );
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    act(() => {
      ref.current?.addOptimisticMessage(message({
        id: 'temp-locked',
        clientMessageId: 'client-locked',
        deliveryStatus: 'failed',
      }));
    });

    fireEvent.click(await screen.findByText('retry-delivery-temp-locked'));
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('does not downgrade Ask AI to ordinary delivery retry when a committed room event arrives before a failed ack', async () => {
    const ref = createRef<MessageListHandle>();
    render(
      <MessageList
        ref={ref}
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        isRoomSessionReady
      />,
    );
    const clientMessageId = 'ask-ai-client-message';
    const draftKey = 'roomtalk.textDraft.client-1.room-1';
    localStorage.setItem(draftKey, JSON.stringify({ text: 'hello', updatedAt: 1, clientMessageId }));

    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 0, hasMore: false, mode: 'replace' });
    act(() => {
      ref.current?.addOptimisticMessage(message({
        id: 'temp-ask-ai',
        clientMessageId,
        deliveryStatus: 'pending',
        deliveryAction: 'ask-ai',
      }));
    });
    act(() => {
      const saved = message({
        id: 'canonical-ask-ai',
        clientMessageId,
      });
      socketMock.publishEvent(saved.roomId, 'messages.upserted', { messageIds: [saved.id], messages: [saved] });
    });
    act(() => {
      ref.current?.markOptimisticMessageFailed(clientMessageId, 'ack timeout');
    });

    await waitFor(() => {
      expect(screen.getByTestId('message-item').getAttribute('data-message-id')).toBe('canonical-ask-ai');
    });
    const item = screen.getByTestId('message-item');
    expect(item.getAttribute('data-message-id')).toBe('canonical-ask-ai');
    expect(item.getAttribute('data-delivery-status')).toBe('sent');
    expect(item.getAttribute('data-delivery-action')).toBe('ask-ai');
    expect(localStorage.getItem(draftKey)).toBeNull();
    fireEvent.click(screen.getByText('retry-delivery-canonical-ask-ai'));
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('passes workspace file link openings down to rendered messages', async () => {
    const onOpenWorkspaceFile = vi.fn();
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
      />,
    );

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'm-workspace-link', content: 'See [App](src/App.tsx#L42)' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('open-workspace-m-workspace-link'));

    expect(onOpenWorkspaceFile).toHaveBeenCalledWith('src/App.tsx#L42');
  });

  it('automatically loads older messages when the user reaches the top', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const history = Array.from({ length: 85 }, (_, index) => {
      const messageNumber = index + 1;
      return message({
        id: `m-${messageNumber}`,
        content: `message ${messageNumber}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      });
    });

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: history.slice(5),
        snapshotSeq: 1,
        hasMore: true,
        oldestMessageId: 'm-6',
        mode: 'replace',
      });
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('message-item')).toHaveLength(80);
    });
    expect(screen.queryByText('message 1')).toBeNull();
    expect(screen.getByText('message 6')).toBeTruthy();
    expect(screen.getByText('message 85')).toBeTruthy();

    fireEvent.scroll(screen.getByTestId('message-list-scroll'));
    await waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith('get_room_snapshot', {
        roomId: 'room-1',
        beforeMessageId: 'm-6',
        limit: 80,
      });
    });

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: history.slice(0, 5),
        snapshotSeq: 1,
        hasMore: false,
        oldestMessageId: 'm-1',
        mode: 'prepend',
      });
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('message-item')).toHaveLength(85);
    });
    expect(screen.getByText('message 1')).toBeTruthy();
  });

  const renderQuotedConversation = async (hasMore: boolean) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    render(<MessageList roomId="room-1" />);
    const container = screen.getByTestId('message-list-scroll');
    const layout = { height: hasMore ? 2000 : 400, offset: 36 };
    let top = 0;
    Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => layout.height });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    // Browsers clamp jumps to the scrollable range and emit no scroll event if unchanged.
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: value => { top = Math.min(layout.height - 400, Math.max(0, value)); },
    });
    await resolveNextHistory({
      roomId: 'room-1', snapshotSeq: 3, hasMore, oldestMessageId: 'original', mode: 'replace',
      messages: [message({ id: 'original', position: 2 }), message({
        id: 'reply', position: 3, replyTo: { messageId: 'original', username: 'Ada', preview: 'quoted', messageType: 'text' },
      })],
    });
    const original = screen.getAllByTestId('message-item')[0];
    vi.spyOn(original, 'getBoundingClientRect').mockImplementation(() => (
      new DOMRect(0, layout.offset - container.scrollTop, 400, 120)
    ));
    return { container, original, layout };
  };

  it('anchors the first message when prepending removes its visible time separator', async () => {
    const { container, original, layout } = await renderQuotedConversation(true);
    const separator = container.querySelector('.roomtalk-timeline > time')!;
    vi.spyOn(separator, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 12, 100, 20));
    container.scrollTop = 0;
    fireEvent.scroll(container);
    await waitFor(() => expect(socketMock.requestHistory).toHaveBeenCalledTimes(2));
    layout.offset += 550;
    layout.height += 550;
    await resolveNextHistory({
      roomId: 'room-1', snapshotSeq: 3, mode: 'prepend', hasMore: false,
      messages: [message({ id: 'older', position: 1 })],
    });
    expect(separator.isConnected).toBe(false);
    expect(original.getBoundingClientRect().top).toBe(36);
  });

  it('unlocks the next cursor when a fast history page finishes in the same render batch', async () => {
    const { container } = await renderQuotedConversation(true);
    container.scrollTop = 0;
    await act(async () => {
      socketMock.trigger('message_history', {
        roomId: 'room-1', snapshotSeq: 3, mode: 'prepend', hasMore: true, oldestMessageId: 'older',
        messages: [message({ id: 'older', position: 1, content: 'first older page' })],
      });
      fireEvent.scroll(container);
      fireEvent.scroll(container);
    });
    expect(screen.getByText('first older page')).toBeTruthy();
    expect(socketMock.requestHistory).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.scroll(container); });
    expect(socketMock.requestHistory).toHaveBeenLastCalledWith(expect.objectContaining({ beforeMessageId: 'older' }));
  });

  it('waits for an explicit retry after a failed older page while the sentinel stays visible', async () => {
    const observed: Array<() => void> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        observed.push(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
      }
      disconnect() {}
    });
    const { container } = await renderQuotedConversation(true);
    let fail!: (error: Error) => void;
    socketMock.requestHistory.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await act(async () => observed.at(-1)!());
    expect(socketMock.requestHistory).toHaveBeenCalledTimes(2);
    const beforeFailure = observed.length;
    await act(async () => fail(new Error('offline')));
    // A new observer gets one initial callback even if the reader did not move.
    if (observed.length > beforeFailure) await act(async () => observed.at(-1)!());
    container.scrollTop = 12;
    fireEvent.scroll(container);
    await act(async () => {});
    expect(socketMock.requestHistory).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'loadMoreHistory' }));
    await waitFor(() => expect(socketMock.requestHistory).toHaveBeenCalledTimes(3));
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'older', position: 1, content: 'recovered' })], snapshotSeq: 3,
      hasMore: false, oldestMessageId: 'older', mode: 'prepend',
    });
    expect(screen.getByText('recovered')).toBeTruthy();
  });

  it('does not reattach the history sentinel on each streamed chunk', async () => {
    const observe = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      observe = observe;
      disconnect() {}
    });
    render(<MessageList roomId="room-1" />);
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'answer', position: 2, messageType: 'ai', status: 'streaming', content: '' })],
      snapshotSeq: 2, hasMore: true, oldestMessageId: 'answer', mode: 'replace',
    });
    expect(observe).toHaveBeenCalledTimes(1);
    for (const chunk of ['a', 'b', 'c']) {
      act(() => socketMock.trigger('ai_chunk', { roomId: 'room-1', messageId: 'answer', chunk }));
    }
    expect(screen.getByText('abc')).toBeTruthy();
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it.each(['read earlier', 'stay put'])('respects reader intent during a pending AI retry: %s', async intent => {
    render(<MessageList roomId="room-1" />);
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'answer', position: 2, messageType: 'ai', content: 'answer' })],
      snapshotSeq: 2, hasMore: false, oldestMessageId: 'answer', mode: 'replace',
    });
    const container = screen.getByTestId('message-list-scroll');
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    let ack!: () => void;
    requestAIResponseMock.mockImplementationOnce(() => new Promise<void>(resolve => { ack = resolve; }));
    container.scrollTop = 780;
    fireEvent.scroll(container);
    await act(async () => { fireEvent.click(screen.getByText('retry-answer')); });
    if (intent === 'read earlier') {
      container.scrollTop = 480;
      fireEvent.scroll(container);
    }
    vi.useFakeTimers();
    await act(async () => ack());
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(container.scrollTop).toBe(intent === 'read earlier' ? 480 : 2000);
  });

  it('keeps following a short room when a quote jump cannot move the viewport', async () => {
    const { container, original, layout } = await renderQuotedConversation(false);
    fireEvent.click(screen.getByText('jump-reply'));
    expect(document.activeElement).toBe(original);
    expect(container.scrollTop).toBe(0);
    layout.height = 900;
    act(() => socketMock.publishEvent('room-1', 'messages.upserted', {
      messages: [message({ id: 'third', position: 4, content: 'long message' })], messageIds: ['third'],
    }));
    await screen.findByText('long message');
    expect(container.scrollTop).toBe(500);
  });

  it('keeps the reader on the quoted original when a pending older page arrives', async () => {
    const { container, original, layout } = await renderQuotedConversation(true);
    container.scrollTop = 140;
    fireEvent.scroll(container);
    await waitFor(() => expect(socketMock.requestHistory).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText('jump-reply'));
    fireEvent.scroll(container);
    expect(original.getBoundingClientRect().top).toBe(36);
    layout.offset += 600;
    layout.height += 600;
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'older', position: 1 })], snapshotSeq: 3,
      hasMore: false, oldestMessageId: 'older', mode: 'prepend',
    });
    expect(original.getBoundingClientRect().top).toBe(36);
  });

  it('tracks the visible row through prepend and delayed markdown layout until the reader scrolls', async () => {
    let resize!: ResizeObserverCallback;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        if (element.getAttribute('data-testid') === 'message-list-content') resize = this.callback;
      }
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'anchor', position: 2 })], snapshotSeq: 2,
      hasMore: true, oldestMessageId: 'anchor', mode: 'replace',
    });
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());
    const container = screen.getByTestId('message-list-scroll');
    const anchor = screen.getByTestId('message-item');
    let rowOffset = 92;
    let height = 1000;
    Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => (
      new DOMRect(0, rowOffset - container.scrollTop, 400, 210)
    ));
    container.scrollTop = 0;
    fireEvent.scroll(container);
    await waitFor(() => expect(socketMock.requestHistory).toHaveBeenCalledWith(expect.objectContaining({ beforeMessageId: 'anchor' })));

    // The new page adds 600px above the anchor while existing rows grow 300px below it.
    rowOffset += 600;
    height += 900;
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'older', position: 1 })], snapshotSeq: 2,
      hasMore: false, oldestMessageId: 'older', mode: 'prepend',
    });
    expect(container.scrollTop).toBe(600);
    fireEvent.scroll(container);
    rowOffset += 120;
    height += 120;
    act(() => resize([], {} as ResizeObserver));
    expect(container.scrollTop).toBe(720);

    container.scrollTop = 450;
    fireEvent.scroll(container);
    rowOffset += 50;
    height += 50;
    act(() => resize([], {} as ResizeObserver));
    expect(container.scrollTop).toBe(450);
  });

  it('uses the server pagination cursor instead of the timestamp-sorted first message', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [
          message({
            id: 'position-oldest',
            content: 'position oldest',
            timestamp: '2026-01-01T00:02:00.000Z',
          }),
          message({
            id: 'timestamp-oldest',
            content: 'timestamp oldest',
            timestamp: '2026-01-01T00:01:00.000Z',
          }),
        ],
        snapshotSeq: 1,
        hasMore: true,
        oldestMessageId: 'position-oldest',
        mode: 'replace',
      });
    });

    await screen.findByText('timestamp oldest');
    fireEvent.scroll(screen.getByTestId('message-list-scroll'));

    await waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith('get_room_snapshot', {
        roomId: 'room-1',
        beforeMessageId: 'position-oldest',
        limit: 80,
      });
    });
  });

  it('honors scrolling away before the initial bottom scroll runs, but follows an explicit send', async () => {
    vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextId, callback);
      return nextId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const flushFrame = () => act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback(0));
    });

    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" />);
    const container = screen.getByTestId('message-list-scroll');
    const scrollTo = vi.fn();
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(container, 'scrollTo', { configurable: true, value: scrollTo });
    await resolveNextHistory({
      roomId: 'room-1', messages: [message({ id: 'latest' })], snapshotSeq: 1, hasMore: false, mode: 'replace',
    });
    expect(screen.getByTestId('message-item')).toBeTruthy();
    container.scrollTop = 400;
    fireEvent.scroll(container);
    act(() => { vi.advanceTimersByTime(1); });
    expect(scrollTo).not.toHaveBeenCalled();
    flushFrame();
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => ref.current?.addOptimisticMessage(message({ id: 'mine', deliveryStatus: 'pending' })));
    flushFrame();
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'auto' });
  });

  it('keeps the room entry view pinned to the bottom when message content grows', async () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const observedElements: Element[] = [];
    class ResizeObserverMock {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe(element: Element) {
        observedElements.push(element);
      }

      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'image-message', content: 'image loaded later' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });
    await screen.findByText('image loaded later');

    const container = screen.getByTestId('message-list-scroll') as HTMLDivElement;
    const content = screen.getByTestId('message-list-content');
    expect(content.className).toContain('shrink-0');
    let scrollHeight = 1000;
    let scrollTop = 900;
    Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(container, 'scrollTo', {
      configurable: true,
      value: vi.fn((options: ScrollToOptions) => {
        scrollTop = Number(options.top || 0);
      }),
    });

    expect(observedElements).toContain(content);

    const menuButton = document.createElement('button');
    menuButton.dataset.messageMenu = '';
    document.body.append(menuButton);
    menuButton.focus();
    act(() => {
      scrollHeight = 1500;
      resizeCallbacks.forEach(callback => callback([], {} as ResizeObserver));
    });
    menuButton.remove();
    expect(scrollTop).toBe(900);

    act(() => resizeCallbacks.forEach(callback => callback([], {} as ResizeObserver)));
    expect(scrollTop).toBe(1500);
  });

  it('renders composer clearance as a single in-flow bottom inset', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} bottomInsetPx={124} />);

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'last-message', content: 'last visible message' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });
    await screen.findByText('last visible message');

    const inset = screen.getByTestId('message-list-scroll-end-inset');
    expect(inset.getAttribute('style')).toContain('height: 124px');
    expect(screen.getByTestId('message-list-scroll').className).toContain('pt-3');
    expect(screen.getByTestId('message-list-scroll').className).not.toContain('p-3');
    expect(screen.getByText('last visible message').parentElement?.className).not.toContain('pb-4');
  });

  it('keeps standalone export controls out of the room header', () => {
    const header = document.createElement('header');
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} headerActionsContainer={header} />);

    expect(header.querySelector('[aria-label="exportChat"]')).toBeNull();
    expect(screen.queryByText('exportChat')).toBeNull();
    expect(screen.getByTestId('message-list-scroll').className).toContain('pt-3');
  });

  it('keeps export busy through generation and reports success or format-specific failure without alert()', async () => {
    let resolveHtml!: () => void;
    downloadTranscriptHtmlMock.mockImplementationOnce(() => new Promise<void>(resolve => { resolveHtml = resolve; }));
    const nativeAlert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    act(() => ref.current?.openExport());
    fireEvent.click(await screen.findByText('exportHtml'));
    await waitFor(() => expect(downloadTranscriptHtmlMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText('exportingChat').getAttribute('aria-busy')).toBe('true');

    await act(async () => resolveHtml());
    expect((await screen.findByRole('status')).textContent).toContain('exportSucceeded');

    downloadTranscriptZipMock.mockRejectedValueOnce(new Error('zip failed'));
    act(() => ref.current?.openExport());
    fireEvent.click(await screen.findByText('exportZip'));
    expect((await screen.findByRole('alert')).textContent).toContain('exportFormatFailed');
    expect(nativeAlert).not.toHaveBeenCalled();
    nativeAlert.mockRestore();
  });

  it('keeps initial history hydration silent, then enables the realtime chat log', async () => {
    const animationFrames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrames.push(callback);
      return animationFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const log = screen.getByRole('log', { name: 'messageLog' });
    expect(log.getAttribute('aria-live')).toBe('off');
    expect(log.getAttribute('aria-relevant')).toBe('additions');

    await resolveNextHistory({
      roomId: 'room-1',
      messages: [message({ id: 'historical-message', content: 'existing history' })],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });
    expect(log.getAttribute('aria-live')).toBe('off');

    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect(log.getAttribute('aria-live')).toBe('polite');
  });

  it('distinguishes loading session cost from an unavailable total', async () => {
    vi.useFakeTimers();
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    expect(screen.getByText('loadingSessionCost')).toBeTruthy();
    expect(screen.queryByText('costUnavailable')).toBeNull();

    await act(async () => { vi.advanceTimersByTime(8000); });

    expect(document.body.textContent).toContain('costUnavailable');
    vi.useRealTimers();
  });

  it('does not announce a historical failed message as a fresh delivery failure', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'old-failure', deliveryStatus: 'failed', deliveryError: 'old network error' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    await screen.findByText('hello');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces delivery failures and AI completion transitions', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [
        message({ id: 'streaming-ai', clientId: 'ai_assistant', messageType: 'ai', status: 'streaming', content: '' }),
      ],
      snapshotSeq: 1,
      hasMore: false,
      mode: 'replace',
    });

    act(() => ref.current?.addOptimisticMessage(message({
      id: 'pending-message',
      clientMessageId: 'pending-client',
      deliveryStatus: 'pending',
    })));

    act(() => ref.current?.markOptimisticMessageFailed('pending-client', 'network down'));
    const deliveryAlert = await screen.findByRole('alert');
    expect(deliveryAlert.textContent).toContain('messageDeliveryFailedAnnouncement');
    expect(deliveryAlert.getAttribute('aria-live')).toBeNull();
    expect(deliveryAlert.getAttribute('aria-atomic')).toBe('true');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    act(() => {
      socketMock.trigger('ai_stream_end', {
        roomId: 'room-1',
        messageId: 'streaming-ai',
        content: '## Finished\n[answer](https://example.com) with `code`',
      });
    });
    const completionStatus = await screen.findByRole('status');
    expect(completionStatus.textContent).toContain('aiResponseCompleteSummaryAnnouncement');
    expect(completionStatus.textContent).toContain('Finished answer with code');
    expect(completionStatus.textContent).not.toContain('https://example.com');
    expect(completionStatus.getAttribute('aria-live')).toBeNull();
    expect(completionStatus.getAttribute('aria-atomic')).toBe('true');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('uses instant scrolling when reduced motion is requested', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    const container = screen.getByTestId('message-list-scroll');
    const scrollTo = vi.fn();
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 500 });
    Object.defineProperty(container, 'scrollTo', { configurable: true, value: scrollTo });

    act(() => ref.current?.scrollToBottom('smooth'));

    expect(scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'auto' });
  });

  it('locks queued message actions while a restored room shell is unverified', async () => {
    await writeCachedRoomMessageWindow({
      roomId: 'room-1',
      messages: [message({
        codeAgentQueuedInput: {
          state: 'queued',
          queuedAt: '2026-07-10T00:00:00.000Z',
          updatedAt: '2026-07-10T00:00:00.000Z',
        },
      })],
      lastAppliedSeq: 1,
      hasMore: false,
      cachedAt: Date.now(),
    });
    render(<MessageList
      roomId="room-1"
      onReply={vi.fn()}
      roomPermissions={null}
      presentation="code-agent"
      currentRoom={{
        id: 'room-1',
        name: 'Code Agent',
        createdAt: '2026-05-26T00:00:00.000Z',
        creatorId: 'client-1',
        type: 'codeAgent',
        sandboxStatus: 'ready',
        codeAgentStatus: 'idle',
      }}
      isRoomSessionReady={false}
    />);
    const item = await screen.findByTestId('message-item');
    expect(item.getAttribute('data-interaction-disabled')).toBe('true');
    fireEvent.click(screen.getByText('edit-queued-m1'));
    fireEvent.click(screen.getByText('steer-queued-m1'));
    fireEvent.click(screen.getByText('cancel-queued-m1'));
    expect(editQueuedCodeAgentInputMock).not.toHaveBeenCalled();
    expect(steerQueuedCodeAgentInputMock).not.toHaveBeenCalled();
    expect(cancelQueuedCodeAgentInputMock).not.toHaveBeenCalled();
  });

  it('keeps acknowledged queued actions visible and recovers before mutating', async () => {
    let resolveRecovery!: () => void;
    const ensureRoomSessionReady = vi.fn(() => new Promise<void>(resolve => {
      resolveRecovery = resolve;
    }));
    await writeCachedRoomMessageWindow({
      roomId: 'room-1',
      messages: [message({
        codeAgentQueuedInput: {
          state: 'queued',
          queuedAt: '2026-07-10T00:00:00.000Z',
          updatedAt: '2026-07-10T00:00:00.000Z',
        },
      })],
      lastAppliedSeq: 1,
      hasMore: false,
      cachedAt: Date.now(),
    });
    render(<MessageList
      roomId="room-1"
      onReply={vi.fn()}
      roomPermissions={postingPermissions}
      presentation="code-agent"
      isRoomSessionReady={false}
      canUseRetainedRoomAccess
      ensureRoomSessionReady={ensureRoomSessionReady}
    />);

    const item = await screen.findByTestId('message-item');
    expect(item.getAttribute('data-interaction-disabled')).toBe('false');
    fireEvent.click(screen.getByText('steer-queued-m1'));

    await waitFor(() => expect(ensureRoomSessionReady).toHaveBeenCalledWith('room-1'));
    expect(steerQueuedCodeAgentInputMock).not.toHaveBeenCalled();

    await act(async () => resolveRecovery());
    await waitFor(() => expect(steerQueuedCodeAgentInputMock).toHaveBeenCalledWith('room-1', 'm1'));
  });

  it('does not request message history until the restored room session is verified', async () => {
    const rendered = render(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady={false} />
    );
    await act(async () => {});
    expect(socketMock.emit).not.toHaveBeenCalledWith(
      'get_room_snapshot',
      expect.objectContaining({ roomId: 'room-1' }),
    );

    rendered.rerender(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady />
    );
    await waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith('get_room_snapshot', {
        roomId: 'room-1',
        limit: 80,
      });
    });
  });

  it('does not auto-load cached history until the restored room session is verified', async () => {
    await writeCachedRoomMessageWindow({
      roomId: 'room-1',
      messages: [message({ id: 'cached-oldest' })],
      lastAppliedSeq: 1,
      hasMore: true,
      oldestMessageId: 'cached-oldest',
      cachedAt: Date.now(),
    });
    const rendered = render(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady={false} />
    );
    await screen.findByTestId('history-load-sentinel');
    socketMock.emit.mockClear();
    fireEvent.scroll(screen.getByTestId('message-list-scroll'));
    expect(socketMock.emit).not.toHaveBeenCalled();

    rendered.rerender(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady />
    );
    await waitFor(() => expect(socketMock.requestHistory).toHaveBeenCalled());
    await resolveNextHistory({
      roomId: 'room-1',
      messages: [message({ id: 'cached-oldest' })],
      snapshotSeq: 1,
      hasMore: true,
      oldestMessageId: 'cached-oldest',
      mode: 'replace',
    });
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());
    socketMock.emit.mockClear();
    fireEvent.scroll(screen.getByTestId('message-list-scroll'));
    await waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith('get_room_snapshot', {
        roomId: 'room-1',
        beforeMessageId: 'cached-oldest',
        limit: 80,
      });
    });
  });

  it.each(['save-edit', 'edit-and-ask'])('never rolls back a newer conversation after %s fails', async action => {
    const request = action === 'save-edit' ? editMessageMock : requestEditMessageAndAIResponseMock;
    let reject!: (error: Error) => void;
    request.mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={postingPermissions} isRoomSessionReady />);
    const original = message({ id: 'original', content: 'initial' });
    await resolveNextHistory({ roomId: 'room-1', messages: [original], snapshotSeq: 1, hasMore: false, mode: 'replace' });
    fireEvent.click(await screen.findByText('edit-original'));
    fireEvent.click(screen.getByText(action));
    await waitFor(() => expect(request).toHaveBeenCalled());
    const updated = { ...original, content: 'updated elsewhere', updatedAt: '2026-05-03T10:02:00.000Z' };
    const incoming = message({ id: 'newer', content: 'arrived after edit' });
    act(() => socketMock.publishEvent('room-1', 'messages.upserted', {
      messageIds: [updated.id, incoming.id], messages: [updated, incoming],
    }));
    await screen.findByText('updated elsewhere');
    await act(async () => { reject(new Error('edit failed')); });
    expect(screen.queryByText('updated elsewhere')).toBeTruthy();
    expect(screen.queryByText('arrived after edit')).toBeTruthy();
  });

  it.each(['retry', 'delete'])('retains visible history when a %s action is rejected without room events', async action => {
    const request = action === 'retry' ? requestAIResponseMock : deleteMessageMock;
    request.mockRejectedValueOnce(new Error('action denied'));
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={postingPermissions} isRoomSessionReady />);
    const answer = message({ id: 'reply', messageType: 'ai', content: 'still valid' });
    await resolveNextHistory({ roomId: 'room-1', messages: [answer], snapshotSeq: 1, hasMore: false, mode: 'replace' });
    act(() => ref.current?.addOptimisticMessage(message({
      id: 'temp-pending', content: 'sending', deliveryStatus: 'pending', clientMessageId: 'pending',
    })));
    fireEvent.click(await screen.findByText(action + '-reply'));
    if (action === 'delete') fireEvent.click(screen.getByText('confirm-delete'));
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(screen.queryByText('still valid')).toBeTruthy();
    expect(screen.queryByText('sending')).toBeTruthy();
  });

  it('forwards deleted IDs during a pending personal send and discards only that local delivery', async () => {
    const ref = createRef<MessageListHandle>();
    const onDelivery = vi.fn();
    render(<MessageList ref={ref} roomId="room-1" onPersonalDelivery={onDelivery} roomPermissions={postingPermissions} isRoomSessionReady />);
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 1, hasMore: false, mode: 'replace' });
    const input = message({ id: 'local', content: 'personal input', deliveryStatus: 'pending', clientMessageId: 'input' });
    act(() => {
      ref.current?.addOptimisticMessage(input);
      ref.current?.addOptimisticMessage({ ...input, id: 'next', clientMessageId: 'next', content: 'other input' });
    });
    await act(async () => socketMock.publishEvent('room-1', 'messages.deleted', { messageIds: ['removed'] }));
    expect(onDelivery).toHaveBeenCalledWith([], new Set(['removed']));
    act(() => ref.current?.discardOptimisticMessage({ ...input, clientId: 'other' }));
    expect(screen.queryByText('personal input')).toBeTruthy();
    act(() => ref.current?.markOptimisticMessageFailed('input', 'Timeout'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    act(() => ref.current?.discardOptimisticMessage(input));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('personal input')).toBeNull();
    expect(screen.queryByText('other input')).toBeTruthy();
  });

  it('keeps an acknowledged send visible until its room event, then respects deletion', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={postingPermissions} isRoomSessionReady />);
    await resolveNextHistory({ roomId: 'room-1', messages: [], snapshotSeq: 1, hasMore: false, mode: 'replace' });
    const saved = message({ id: 'saved', content: 'already sent', clientMessageId: 'client-msg' });
    act(() => ref.current?.addOptimisticMessage({ ...saved, id: 'temp-send', deliveryStatus: 'pending' }));
    const pendingItem = screen.getByTestId('message-item');
    act(() => ref.current?.replaceOptimisticMessage('client-msg', saved));
    // An open message menu belongs to this element and must survive acknowledgement.
    expect(screen.getByTestId('message-item')).toBe(pendingItem);
    expect(pendingItem.dataset.messageId).toBe('saved');
    expect(screen.getByTestId('message-item').dataset.deliveryStatus).toBe('sent');
    await act(async () => socketMock.publishEvent('room-1', 'members.changed', {}));
    expect(screen.queryByText('already sent')).toBeTruthy();
    await act(async () => socketMock.publishEvent('room-1', 'messages.upserted', { messageIds: [saved.id], messages: [saved] }));
    expect(screen.getAllByTestId('message-item')).toHaveLength(1);
    await act(async () => socketMock.publishEvent('room-1', 'messages.deleted', { messageIds: [saved.id] }));
    expect(screen.queryByText('already sent')).toBeNull();
  });

  it.each(['first', undefined])('uses the original personal turn %s when another device replaces the answer during editing', async turnId => {
    const currentRoom: Room = {id:'room-1', creatorId:'client-1', name:'Agent', createdAt:message().timestamp,
      type:'codeAgent', personalAgentOwnerId:'client-1'};
    render(<MessageList roomId="room-1" currentRoom={currentRoom} presentation="code-agent" isRoomSessionReady />);
    const original=message({id:'original',turnId});
    await resolveNextHistory({roomId:'room-1',messages:[original],snapshotSeq:1,hasMore:false,mode:'replace'});
    fireEvent.click(await screen.findByText('edit-original'));
    act(()=>socketMock.trigger('message_history_invalidated', {roomId:'room-1'}));
    await resolveNextHistory({roomId:'room-1',messages:[{...original,turnId:'new',content:'changed'}],
      snapshotSeq:2,hasMore:false,mode:'replace'});
    await screen.findByText('changed');
    fireEvent.click(screen.getByText('edit-and-ask'));
    await waitFor(()=>expect(requestEditMessageAndAIResponseMock).toHaveBeenCalledWith(expect.objectContaining({
      messageId:'original',expectedTurnId:turnId ?? null,
    })));
  });

  it('uses the acknowledged message ID when a prompt is confirmed while its edit window is open', async () => {
    const ref = createRef<MessageListHandle>();
    render(<MessageList ref={ref} roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady />);
    await resolveNextHistory({roomId: 'room-1', messages: [], snapshotSeq: 1, hasMore: false, mode: 'replace'});
    act(() => ref.current?.addOptimisticMessage(message({id: 'temp-edit', clientMessageId: 'draft-edit', deliveryStatus: 'pending'})));
    fireEvent.click(await screen.findByText('edit-temp-edit'));
    act(() => ref.current?.replaceOptimisticMessage('draft-edit', message({id: 'saved-edit', clientMessageId: 'draft-edit'})));
    fireEvent.click(screen.getByText('edit-and-ask'));
    await waitFor(() => expect(requestEditMessageAndAIResponseMock).toHaveBeenCalledWith(expect.objectContaining({messageId: 'saved-edit'})));
  });

  it('closes open edit and delete modals and rejects their stale callbacks when the session becomes unverified', async () => {
    const rendered = render(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady />
    );
    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'modal-message', content: 'editable' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('edit-modal-message'));
    expect(screen.getByText('edit-and-ask')).toBeTruthy();
    const staleEdit = modalMocks.onSaveAndAskAI;

    fireEvent.click(screen.getByText('delete-modal-message'));
    expect(screen.getByText('confirm-delete')).toBeTruthy();
    const staleDelete = modalMocks.onConfirmDelete;

    rendered.rerender(
      <MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} isRoomSessionReady={false} />
    );

    await waitFor(() => {
      expect(screen.queryByText('edit-and-ask')).toBeNull();
      expect(screen.queryByText('confirm-delete')).toBeNull();
    });
    act(() => {
      staleEdit?.('modal-message', 'late edit');
      staleDelete?.();
    });

    expect(requestEditMessageAndAIResponseMock).not.toHaveBeenCalled();
    expect(socketMock.emit).not.toHaveBeenCalledWith(
      'delete_message',
      expect.anything(),
      expect.anything(),
    );
  });

  it('keeps open message actions during a transient reconnect and validates before delete', async () => {
    let resolveRecovery!: () => void;
    const ensureRoomSessionReady = vi.fn(() => new Promise<void>(resolve => {
      resolveRecovery = resolve;
    }));
    const rendered = render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        isRoomSessionReady
        canUseRetainedRoomAccess
        ensureRoomSessionReady={ensureRoomSessionReady}
      />
    );
    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'modal-message', content: 'editable' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('edit-modal-message'));
    fireEvent.click(screen.getByText('delete-modal-message'));
    expect(screen.getByText('edit-and-ask')).toBeTruthy();
    expect(screen.getByText('confirm-delete')).toBeTruthy();

    rendered.rerender(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        isRoomSessionReady={false}
        canUseRetainedRoomAccess
        ensureRoomSessionReady={ensureRoomSessionReady}
      />
    );
    expect(screen.getByText('edit-and-ask')).toBeTruthy();
    expect(screen.getByText('confirm-delete')).toBeTruthy();

    fireEvent.click(screen.getByText('confirm-delete'));
    await waitFor(() => expect(ensureRoomSessionReady).toHaveBeenCalledWith('room-1'));
    expect(deleteMessageMock).not.toHaveBeenCalled();

    await act(async () => resolveRecovery());
    await waitFor(() => expect(deleteMessageMock).toHaveBeenCalledWith('room-1', 'modal-message'));
  });

  it('confirms ownership transfer inside the app before mutating the room', async () => {
    const ownerPermissions: RoomPermissions = {
      ...postingPermissions,
      role: 'owner',
      canManageRoom: true,
      canManageAdmins: true,
      canManageMembers: true,
      canTransferOwnership: true,
    };
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={ownerPermissions}
      />
    );
    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'target-message', clientId: 'client-2', username: 'Alex' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('transfer-target-message'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(transferRoomOwnershipMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'transferOwnership' }));
    await waitFor(() => {
      expect(transferRoomOwnershipMock).toHaveBeenCalledWith('room-1', 'client-2');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('keeps the code workspace panel outside the message scroll container', () => {
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={{
          id: 'room-1',
          name: 'Code Agent',
          createdAt: '2026-05-26T00:00:00.000Z',
          creatorId: 'client-1',
          type: 'codeAgent',
          sandboxStatus: 'ready',
          codeAgentStatus: 'idle',
        }}
      />
    );

    expect(screen.getByTestId('message-list-shell').className).toContain('min-h-0');
    expect(screen.getByTestId('message-list-shell').className).toContain('overflow-hidden');
    expect(screen.getByTestId('code-agent-workspace').closest('[data-testid="message-list-scroll"]')).toBeNull();
    expect(screen.getByTestId('code-agent-workspace').className).toContain('sticky');
    expect(screen.getByTestId('code-agent-workspace').className).toContain('top-0');
  });

  it('groups only adjacent notes from the same sender, separating new speakers, quotes and time gaps', async () => {
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);
    const messages = [
      message({ id: 'a' }),
      message({ id: 'b' }),
      message({ id: 'c', clientId: 'client-2' }),
      message({ id: 'd' }),
      message({ id: 'e', replyTo: { messageId: 'c', messageType: 'text', preview: 'hello' } }),
      message({ id: 'f', timestamp: '2026-05-03T10:05:00.000Z' }),
      message({ id: 'g', timestamp: '2026-05-03T10:05:02.000Z', messageType: 'ai' }),
    ];
    await resolveNextHistory({ roomId: 'room-1', messages, snapshotSeq: 1, hasMore: false, mode: 'replace' });
    const rows = await screen.findAllByTestId('message-item');
    expect(rows).toHaveLength(7);
    expect(rows.filter(row => row.dataset.continuation).map(row => row.dataset.messageId)).toEqual(['b']);
  });

  it('defers code workspace requests and refresh UI until the room session is verified', async () => {
    const currentRoom = {
      id: 'room-1',
      name: 'Code Agent',
      createdAt: '2026-05-26T00:00:00.000Z',
      creatorId: 'client-1',
      type: 'codeAgent' as const,
      sandboxStatus: 'ready' as const,
      codeAgentStatus: 'idle' as const,
    };
    const rendered = render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={currentRoom}
        isRoomSessionReady={false}
      />
    );
    await act(async () => {});
    expect(loadCodeAgentWorkspaceSnapshotMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('code-agent-workspace-toggle'));
    expect(screen.queryByTestId('code-agent-refresh-workspace')).toBeNull();

    rendered.rerender(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={currentRoom}
        isRoomSessionReady
      />
    );
    await waitFor(() => expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('code-agent-refresh-workspace')).toBeTruthy();
  });

  it('retains the acknowledged workspace snapshot while the room reconnects', async () => {
    const onWorkspaceRootChange = vi.fn();
    loadCodeAgentWorkspaceSnapshotMock.mockResolvedValueOnce({
      roomId: 'room-1',
      backend: 'code-agent',
      source: 'sandbox',
      generatedAt: '2026-05-29T00:00:00.000Z',
      workspaceRoot: '/workspace',
      status: { sandboxStatus: 'ready', agentStatus: 'idle', hasSession: false },
      summary: { toolCalls: 0, toolResults: 0, toolErrors: 0, lastToolName: null },
      artifacts: [],
      changes: { available: false, changedFiles: [], changedFileStats: [], diffSummary: null },
      commands: [],
    });
    const currentRoom = {
      id: 'room-1',
      name: 'Code Agent',
      createdAt: '2026-05-26T00:00:00.000Z',
      creatorId: 'client-1',
      type: 'codeAgent' as const,
      sandboxStatus: 'ready' as const,
      codeAgentStatus: 'idle' as const,
    };
    const rendered = render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        presentation="code-agent"
        currentRoom={currentRoom}
        isRoomSessionReady
        canUseRetainedRoomAccess
        onWorkspaceRootChange={onWorkspaceRootChange}
      />
    );
    await waitFor(() => expect(onWorkspaceRootChange).toHaveBeenCalledWith('/workspace'));
    onWorkspaceRootChange.mockClear();

    rendered.rerender(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={postingPermissions}
        presentation="code-agent"
        currentRoom={currentRoom}
        isRoomSessionReady={false}
        canUseRetainedRoomAccess
        onWorkspaceRootChange={onWorkspaceRootChange}
      />
    );

    await act(async () => {});
    expect(onWorkspaceRootChange).not.toHaveBeenCalledWith(null);
    expect(screen.getByTestId('code-agent-workspace')).toBeTruthy();
    expect(screen.queryByTestId('code-agent-refresh-workspace')).toBeNull();
  });

  it('does not expose code-agent mode switching to non-managers', () => {
    const onCodeAgentModeChange = vi.fn();
    const memberPermissions: RoomPermissions = {
      roomId: 'room-1',
      clientId: 'member-1',
      role: 'member',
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

    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={memberPermissions}
        presentation="code-agent"
        currentRoom={{
          id: 'room-1',
          name: 'Code Agent',
          createdAt: '2026-05-26T00:00:00.000Z',
          creatorId: 'client-1',
          type: 'codeAgent',
          sandboxStatus: 'ready',
          codeAgentStatus: 'idle',
        }}
        codeAgentMode="plan"
        codeAgentAvailableModes={['plan', 'edit']}
        onCodeAgentModeChange={onCodeAgentModeChange}
      />
    );

    fireEvent.click(screen.getByTestId('code-agent-mode-toggle'));

    expect(onCodeAgentModeChange).not.toHaveBeenCalled();
  });

  it('refreshes the code workspace snapshot when the sandbox becomes ready', async () => {
    const baseRoom = {
      id: 'room-1',
      name: 'Code Agent',
      createdAt: '2026-05-26T00:00:00.000Z',
      creatorId: 'client-1',
      type: 'codeAgent' as const,
      codeAgentStatus: 'idle' as const,
    };

    const { rerender } = render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={{
          ...baseRoom,
          sandboxStatus: 'none',
        }}
      />
    );

    await waitFor(() => {
      expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(1);
    });

    rerender(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={{
          ...baseRoom,
          sandboxStatus: 'ready',
          sandboxUpdatedAt: '2026-06-30T10:00:00.000Z',
        }}
      />
    );

    await waitFor(() => {
      expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(2);
    });
  });

  it('refreshes the code workspace snapshot when a code-agent turn settles', async () => {
    await writeCachedRoomMessageWindow({
      roomId: 'room-1',
      messages: [
        message({
          id: 'ai-message-1',
          clientId: 'ai_assistant',
          messageType: 'ai',
          content: '',
          status: 'streaming',
        }),
        message({
          id: 'ai-message-2',
          clientId: 'ai_assistant',
          messageType: 'ai',
          content: '',
          status: 'streaming',
        }),
      ],
      lastAppliedSeq: 2,
      hasMore: false,
      cachedAt: Date.now(),
    });
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        currentRoom={{
          id: 'room-1',
          name: 'Code Agent',
          createdAt: '2026-05-26T00:00:00.000Z',
          creatorId: 'client-1',
          type: 'codeAgent',
          sandboxStatus: 'ready',
          sandboxUpdatedAt: '2026-06-30T10:00:00.000Z',
          codeAgentStatus: 'running',
        }}
      />
    );

    await waitFor(() => {
      expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      socketMock.trigger('ai_stream_end', {
        roomId: 'room-1',
        messageId: 'ai-message-1',
        content: 'done',
      });
    });

    await waitFor(() => {
      expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(2);
    });

    act(() => {
      socketMock.trigger('ai_stream_error', {
        roomId: 'room-1',
        messageId: 'ai-message-2',
        error: 'failed',
      });
    });

    await waitFor(() => {
      expect(loadCodeAgentWorkspaceSnapshotMock).toHaveBeenCalledTimes(3);
    });
  });

  it('uses current room AI settings when retrying an AI message', async () => {
    window.localStorage.setItem('aiRoles', JSON.stringify([
      { id: 'default', name: 'Assistant', systemPrompt: 'You are helpful', color: 'secondary', icon: 'lucide:bot' },
      { id: 'coder', name: 'Code Expert', systemPrompt: 'Review code', color: 'primary', icon: 'lucide:code' },
    ]));
    window.localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'coder',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 1,
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'ai-1', messageType: 'ai', content: 'old answer' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('retry-ai-1'));

    await waitFor(() => {
      expect(requestAIResponseMock).toHaveBeenCalledWith({
        roomId: 'room-1',
        retryForMessageId: 'ai-1',
        systemPrompt: 'Review code',
        roleName: 'Code Expert',
        model: 'deepseek-v4-pro',
        maxContextMessages: 1,
      });
    });
  });

  it('uses code-agent AI request settings when retrying in a code-agent room', async () => {
    window.localStorage.setItem('aiRoles', JSON.stringify([
      { id: 'default', name: 'Assistant', systemPrompt: 'You are helpful', color: 'secondary', icon: 'lucide:bot' },
      { id: 'coder', name: 'Code Expert', systemPrompt: 'Review code', color: 'primary', icon: 'lucide:code' },
    ]));
    window.localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'coder',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 1,
    }));
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        codeAgentMode="acceptEdits"
      />
    );

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'ai-1', messageType: 'ai', content: 'old answer' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    expect((await screen.findByTestId('message-item')).dataset.aiRequestRoomKind).toBe('codeAgent');
    fireEvent.click(screen.getByText('retry-ai-1'));

    await waitFor(() => {
      expect(requestAIResponseMock).toHaveBeenCalledWith({
        roomId: 'room-1',
        retryForMessageId: 'ai-1',
        model: 'deepseek-v4-pro',
        maxContextMessages: 1,
      });
    });
  });

  it('uses current room AI settings when editing and asking AI', async () => {
    window.localStorage.setItem('aiRoles', JSON.stringify([
      { id: 'default', name: 'Assistant', systemPrompt: 'You are helpful', color: 'secondary', icon: 'lucide:bot' },
      { id: 'a2ui-demo', name: 'A2UI Demo', systemPrompt: 'Use A2UI', color: 'warning', icon: 'lucide:layout-dashboard' },
    ]));
    window.localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'a2ui-demo',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 2,
    }));
    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'm-edit', content: 'original' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('edit-m-edit'));
    fireEvent.click(screen.getByText('edit-and-ask'));

    await waitFor(() => {
      expect(requestEditMessageAndAIResponseMock).toHaveBeenCalledWith({
        roomId: 'room-1',
        messageId: 'm-edit',
        newContent: 'edited content',
        systemPrompt: 'Use A2UI',
        roleName: 'A2UI Demo',
        model: 'deepseek-v4-pro',
        maxContextMessages: 2,
      });
    });
  });

  it('uses code-agent AI request settings when editing and asking in a code-agent room', async () => {
    window.localStorage.setItem('aiRoles', JSON.stringify([
      { id: 'default', name: 'Assistant', systemPrompt: 'You are helpful', color: 'secondary', icon: 'lucide:bot' },
      { id: 'a2ui-demo', name: 'A2UI Demo', systemPrompt: 'Use A2UI', color: 'warning', icon: 'lucide:layout-dashboard' },
    ]));
    window.localStorage.setItem('roomtalk:ai-settings:room-1', JSON.stringify({
      selectedRoleId: 'a2ui-demo',
      selectedModel: 'deepseek-v4-pro',
      maxContextMessages: 2,
    }));
    render(
      <MessageList
        roomId="room-1"
        onReply={vi.fn()}
        roomPermissions={null}
        presentation="code-agent"
        codeAgentMode="acceptEdits"
      />
    );

    act(() => {
      socketMock.trigger('message_history', {
        roomId: 'room-1',
        messages: [message({ id: 'm-edit', content: 'original' })],
        snapshotSeq: 1,
        hasMore: false,
        mode: 'replace',
      });
    });

    fireEvent.click(await screen.findByText('edit-m-edit'));
    fireEvent.click(screen.getByText('edit-and-ask'));

    await waitFor(() => {
      expect(requestEditMessageAndAIResponseMock).toHaveBeenCalledWith({
        roomId: 'room-1',
        messageId: 'm-edit',
        newContent: 'edited content',
        model: 'deepseek-v4-pro',
        maxContextMessages: 2,
      });
    });
    expect(screen.getByTestId('message-item').dataset.aiRequestRoomKind).toBe('codeAgent');
  });

  it('does not force the room back to the bottom after the user scrolls away', () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    class ResizeObserverMock {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    render(<MessageList roomId="room-1" onReply={vi.fn()} roomPermissions={null} />);

    const container = screen.getByTestId('message-list-scroll') as HTMLDivElement;
    let scrollHeight = 1500;
    let scrollTop = 0;
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      scrollTop = Number(options.top || 0);
    });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(container, 'scrollTo', { configurable: true, value: scrollTo });

    fireEvent.scroll(container);
    act(() => {
      scrollHeight = 1800;
      resizeCallbacks.forEach(callback => callback([], {} as ResizeObserver));
    });

    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollTop).toBe(0);
  });
});
