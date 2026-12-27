import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCallback, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedRoomMessageWindow } from '../utils/messageHistoryCache';
import type { Message, Room, RoomAgentTurn, RoomEvent, RoomEventPagePayload, RoomSnapshotPayload } from '../utils/types';
import { useRoomMessageEvents, type RoomMessageHistoryRequest } from './useRoomMessageEvents';

const socketMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  class MockSocketRequestError extends Error {
    constructor(readonly code: string | null, message: string) {
      super(message);
    }
  }
  return {
    listeners,
    requestSnapshot: vi.fn(),
    requestEvents: vi.fn(),
    requestCost: vi.fn(),
    SocketRequestError: MockSocketRequestError,
    socket: {
      connected: true,
      id: 'socket-1',
      on: vi.fn((event: string, listener: (...args: any[]) => void) => {
        const eventListeners = listeners.get(event) || new Set();
        eventListeners.add(listener);
        listeners.set(event, eventListeners);
      }),
      off: vi.fn((event: string, listener: (...args: any[]) => void) => {
        listeners.get(event)?.delete(listener);
      }),
    },
    trigger(event: string, ...args: any[]) {
      listeners.get(event)?.forEach(listener => listener(...args));
    },
  };
});

vi.mock('../utils/socket', () => ({
  requestRoomSnapshot: socketMock.requestSnapshot,
  requestRoomEvents: socketMock.requestEvents,
  requestRoomAICost: socketMock.requestCost,
  SocketRequestError: socketMock.SocketRequestError,
  socket: socketMock.socket,
}));

const cacheMock = vi.hoisted(() => ({
  memory: null as CachedRoomMessageWindow | null,
  persistent: null as CachedRoomMessageWindow | null,
  readMemoryRoomMessageWindow: vi.fn(() => cacheMock.memory),
  readCachedRoomMessageWindow: vi.fn(async () => cacheMock.persistent),
  writeCachedRoomMessageWindow: vi.fn(async () => undefined),
  clearCachedRoomMessageWindow: vi.fn(async () => undefined),
}));

vi.mock('../utils/messageHistoryCache', () => ({
  readMemoryRoomMessageWindow: cacheMock.readMemoryRoomMessageWindow,
  readCachedRoomMessageWindow: cacheMock.readCachedRoomMessageWindow,
  writeCachedRoomMessageWindow: cacheMock.writeCachedRoomMessageWindow,
  clearCachedRoomMessageWindow: cacheMock.clearCachedRoomMessageWindow,
}));

const mediaCacheMock = vi.hoisted(() => ({
  clearCachedMediaAsset: vi.fn(async () => undefined),
  clearCachedMediaForRoom: vi.fn(async () => undefined),
}));

vi.mock('../utils/mediaCache', () => mediaCacheMock);
const diagnosticMock = vi.hoisted(() => ({ log: vi.fn() }));
vi.mock('../utils/roomDiagnostics', () => ({ logRoomMessageDiagnostic: diagnosticMock.log }));

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'message-1',
  roomId: 'room-1',
  clientId: 'client-1',
  content: 'hello',
  timestamp: '2026-07-20T00:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const turn = (overrides: Partial<RoomAgentTurn> = {}): RoomAgentTurn => ({
  id: 'turn-1',
  roomId: 'room-1',
  status: 'running',
  startedAt: '2026-07-20T00:00:00.000Z',
  backend: 'code-agent',
  assistantName: 'Coco',
  updatedAt: '2026-07-20T00:00:00.000Z',
  ...overrides,
});

const event = (seq: number, overrides: Partial<RoomEvent> = {}): RoomEvent => ({
  id: `room-1:${seq}`,
  roomId: 'room-1',
  seq,
  schemaVersion: 1,
  type: 'messages.upserted',
  payload: { messages: [message({ id: `message-${seq}` })], messageIds: [`message-${seq}`] },
  createdAt: '2026-07-20T00:00:00.000Z',
  ...overrides,
});

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-07-20T00:00:00.000Z',
  creatorId: 'client-1',
  ...overrides,
});

const snapshot = (overrides: Partial<RoomSnapshotPayload> = {}): RoomSnapshotPayload => ({
  requestId: 'filled-by-mock',
  roomId: 'room-1',
  room: room(),
  messages: [],
  turns: [],
  snapshotSeq: 0,
  hasMore: false,
  mode: 'replace',
  ...overrides,
});

const eventPage = (requestId: string, afterSeq: number, overrides: Partial<RoomEventPagePayload> = {}): RoomEventPagePayload => ({
  requestId,
  roomId: 'room-1',
  events: [],
  headSeq: afterSeq,
  minAvailableSeq: 1,
  hasMore: false,
  ...overrides,
});

type HarnessProps = {
  roomId?: string;
  isRoomSessionReady?: boolean;
  messageSyncRequestId?: number;
  initialMessages?: Message[];
  optimisticMessageToAdd?: Message;
  messageToDeleteId?: string;
  messageToEditId?: string;
  closeDeleteModal?: () => void;
  closeEditModal?: () => void;
  onRoomUpdated?: (room: Room) => void;
  onMembersChanged?: (roomId: string) => void;
  onRoomDeleted?: (roomId: string) => void;
  onRoomAccessDenied?: (roomId: string) => void;
  requestHistoryRef?: { current: RoomMessageHistoryRequest | null };
};

const noop = () => undefined;

const Harness = ({
  roomId = 'room-1',
  isRoomSessionReady = true,
  messageSyncRequestId = 0,
  initialMessages = [],
  optimisticMessageToAdd,
  messageToDeleteId,
  messageToEditId,
  closeDeleteModal = noop,
  closeEditModal = noop,
  onRoomUpdated,
  onMembersChanged,
  onRoomDeleted,
  onRoomAccessDenied,
  requestHistoryRef: externalRequestHistoryRef,
}: HarnessProps) => {
  const [messages, setMessages] = useState(initialMessages);
  const [turns, setTurns] = useState<RoomAgentTurn[]>([]);
  const [lastAppliedSeq, setLastAppliedSeq] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [oldestMessageId, setOldestMessageId] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState(false);
  const [, setIsLoadingMore] = useState(false);
  const [sessionCostUsd, setSessionCostUsd] = useState<number | null>(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const getCurrentAgentTurns = useCallback(() => turnsRef.current, []);
  const localRequestHistoryRef = useRef<RoomMessageHistoryRequest | null>(null);
  const requestHistoryRef = externalRequestHistoryRef || localRequestHistoryRef;

  useRoomMessageEvents({
    roomId,
    isRoomSessionReady,
    messageSyncRequestId,
    getCurrentAgentTurns,
    updateMessages: setMessages,
    setAgentTurns: setTurns,
    setIsLoading,
    setIsLoadingMore,
    setHasMoreMessages: setHasMore,
    setLastAppliedSeq,
    setOldestMessageId,
    setSessionCostUsd,
    closeDeleteModal,
    closeEditModal,
    messageToDeleteId,
    messageToEditId,
    onRoomUpdated,
    onMembersChanged,
    onRoomDeleted,
    onRoomAccessDenied,
    requestHistoryRef,
  });

  return <>
    <div
      data-testid="state"
      data-messages={messages.map(item => item.id).join(',')}
      data-contents={messages.map(item => item.content).join('|')}
      data-deliveries={messages.map(item => item.deliveryStatus || '').join('|')}
      data-delivery-errors={messages.map(item => item.deliveryError || '').join('|')}
      data-statuses={messages.map(item => item.status || '').join('|')}
      data-ui-messages={messages.reduce((total, item) => total + (item.uiPayload?.messages.length || 0), 0)}
      data-turns={turns.map(item => item.id).join(',')}
      data-seq={lastAppliedSeq}
      data-more={String(hasMore)}
      data-oldest={oldestMessageId || ''}
      data-loading={String(isLoading)}
      data-cost={sessionCostUsd === null ? '' : String(sessionCostUsd)}
    />
    {optimisticMessageToAdd && <button
      type="button"
      data-testid="add-optimistic"
      onClick={() => setMessages(previous => [...previous, optimisticMessageToAdd])}
    >add optimistic</button>}
  </>;
};

const installDefaultProtocolMocks = () => {
  socketMock.requestSnapshot.mockImplementation(async (request: { requestId: string; roomId: string }) => {
    const cachedWindow = cacheMock.memory || cacheMock.persistent;
    return snapshot({
      requestId: request.requestId,
      roomId: request.roomId,
      room: room({ id: request.roomId }),
      messages: cachedWindow?.messages || [],
      turns: cachedWindow?.turns || [],
      snapshotSeq: cachedWindow?.lastAppliedSeq || 0,
      hasMore: cachedWindow?.hasMore || false,
      oldestMessageId: cachedWindow?.oldestMessageId,
    });
  });
  socketMock.requestEvents.mockImplementation(async (request: { requestId: string; afterSeq: number }) => (
    eventPage(request.requestId, request.afterSeq)
  ));
  socketMock.requestCost.mockResolvedValue({ roomId: 'room-1', currency: 'USD', totalUsd: 1.25 });
};

describe('useRoomMessageEvents event-log synchronization', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    socketMock.requestSnapshot.mockReset();
    socketMock.requestEvents.mockReset();
    socketMock.requestCost.mockReset();
    socketMock.listeners.clear();
    cacheMock.memory = null;
    cacheMock.persistent = null;
    installDefaultProtocolMocks();
  });

  it('keeps the highest cumulative AI cost for this room when events arrive out of order', async () => {
    let resolveCost!: (value: { roomId: string; totalUsd: number }) => void;
    const first = new Promise<{ roomId: string; totalUsd: number }>(resolve => { resolveCost = resolve; });
    socketMock.requestCost.mockReturnValueOnce(first);
    const { rerender } = render(<Harness />);
    const state = screen.getByTestId('state').dataset;
    act(() => socketMock.trigger('ai_cost_total', { roomId: 'room-1', totalUsd: 2.5 }));
    expect(state.cost).toBe('2.5');
    await act(async () => {
      resolveCost({ roomId: 'room-1', totalUsd: 1 });
      await first;
    });
    expect(state.cost).toBe('2.5');
    act(() => socketMock.trigger('ai_cost_total', { roomId: 'room-1', totalUsd: 2 }));
    expect(state.cost).toBe('2.5');
    socketMock.requestCost.mockResolvedValueOnce({ roomId: 'room-2', totalUsd: 0.5 });
    rerender(<Harness roomId="room-2" />);
    await waitFor(() => expect(state.cost).toBe('0.5'));
  });

  it('does not let an obsolete replay replace a newer snapshot after the room effect rebuilds', async () => {
    let release!: (value: RoomEventPagePayload) => void;
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId, snapshotSeq: 1, messages: [message({ id: 'old' })],
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId, snapshotSeq: 9, messages: [message({ id: 'latest' })],
      }));
    socketMock.requestEvents.mockImplementationOnce(() => new Promise<RoomEventPagePayload>(resolve => {
      release = resolve;
    }));
    const { rerender } = render(<Harness onRoomDeleted={vi.fn()} />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));
    rerender(<Harness onRoomDeleted={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('9'));
    const writes = cacheMock.writeCachedRoomMessageWindow.mock.calls.length;
    await act(async () => release(eventPage('obsolete', 1, { headSeq: 2, events: [event(2)] })));
    expect(screen.getByTestId('state').dataset.messages).toBe('latest');
    expect(screen.getByTestId('state').dataset.seq).toBe('9');
    expect(cacheMock.writeCachedRoomMessageWindow).toHaveBeenCalledTimes(writes);
  });

  it.each(['snapshot', 'events'])('ignores late %s access denial after leaving and reopening the room', async phase => {
    const denied = vi.fn();
    let reject!: (error: Error) => void;
    const stale = phase === 'snapshot' ? socketMock.requestSnapshot : socketMock.requestEvents;
    stale.mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => {
      reject = rejectRequest;
    }));
    const previous = render(<Harness onRoomAccessDenied={denied} />);
    await waitFor(() => expect(stale).toHaveBeenCalledTimes(1));
    previous.unmount();
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId, snapshotSeq: 10, messages: [message({ id: 'reopened' })],
    }));
    render(<Harness onRoomAccessDenied={denied} />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('reopened'));
    await act(async () => reject(new socketMock.SocketRequestError('ROOM_ACCESS_DENIED', 'stale')));
    expect(denied).not.toHaveBeenCalled();
  });

  it('loads a consistent snapshot and then drains from snapshotSeq', async () => {
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [message({ id: 'snapshot-message' })],
      snapshotSeq: 4,
      hasMore: true,
      oldestMessageId: 'snapshot-message',
    }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('snapshot-message'));
    expect(screen.getByTestId('state').dataset.seq).toBe('4');
    expect(socketMock.requestEvents).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'room-1', afterSeq: 4 }));
  });

  it('restarts the initial sync when callback changes rebuild the lifecycle effect during cache hydration', async () => {
    let resolveCacheRead!: (value: CachedRoomMessageWindow | null) => void;
    const cacheRead = new Promise<CachedRoomMessageWindow | null>(resolve => {
      resolveCacheRead = resolve;
    });
    cacheMock.readCachedRoomMessageWindow
      .mockImplementationOnce(() => cacheRead)
      .mockImplementationOnce(() => cacheRead);
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [message({ id: 'history-after-effect-rebuild' })],
      snapshotSeq: 4,
    }));

    const { rerender } = render(
      <Harness onRoomDeleted={vi.fn()} onRoomAccessDenied={vi.fn()} />,
    );
    await waitFor(() => expect(cacheMock.readCachedRoomMessageWindow).toHaveBeenCalledTimes(1));

    rerender(<Harness onRoomDeleted={vi.fn()} onRoomAccessDenied={vi.fn()} />);
    await waitFor(() => expect(cacheMock.readCachedRoomMessageWindow).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveCacheRead(null);
      await cacheRead;
    });

    await waitFor(() => {
      expect(screen.getByTestId('state').dataset.messages).toBe('history-after-effect-rebuild');
    });
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
  });

  it('keeps canonical position through snapshot, replay upsert, and prepend pagination', async () => {
    const requestHistoryRef: { current: RoomMessageHistoryRequest | null } = { current: null };
    const ai = message({
      id: 'ai',
      clientId: 'ai_assistant',
      messageType: 'ai',
      status: 'complete',
      position: 10,
      timestamp: '2026-08-06T00:04:20.000Z',
    });
    const tool = message({
      id: 'tool',
      messageType: 'tool_call',
      toolCallId: 'call-1',
      position: 11,
      timestamp: '2026-08-06T00:04:13.000Z',
    });
    const result = message({
      id: 'result',
      messageType: 'tool_result',
      toolCallId: 'call-1',
      position: 12,
      timestamp: '2026-08-06T00:04:17.000Z',
    });
    socketMock.requestSnapshot.mockImplementation(async request => request.beforeMessageId
      ? snapshot({
          requestId: request.requestId,
          mode: 'prepend',
          messages: [message({ id: 'older', position: 9, timestamp: '2026-08-06T00:04:30.000Z' })],
          snapshotSeq: 5,
          hasMore: false,
          oldestMessageId: 'older',
        })
      : snapshot({
          requestId: request.requestId,
          messages: [result, ai, tool],
          snapshotSeq: 4,
          hasMore: true,
          oldestMessageId: 'ai',
        }));

    render(<Harness requestHistoryRef={requestHistoryRef} />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('ai,tool,result'));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 5,
      events: [event(5, {
        payload: {
          messageIds: ['ai'],
          messages: [{ ...ai, timestamp: '2026-08-06T00:05:00.000Z' }],
        },
      })],
    }));
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));
    expect(screen.getByTestId('state').dataset.messages).toBe('ai,tool,result');

    await act(async () => {
      await requestHistoryRef.current?.({ beforeMessageId: 'ai' });
    });
    expect(screen.getByTestId('state').dataset.messages).toBe('older,ai,tool,result');
  });

  it('renders a cached baseline immediately, revalidates it, and requests missing events', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'cached-message' })],
      turns: [],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      events: [event(6)],
      headSeq: 6,
    }));

    render(<Harness />);

    expect(screen.getByTestId('state').dataset.messages).toContain('cached-message');
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('6'));
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('state').dataset.cost).toBe('1.25'));
    expect(socketMock.requestCost).toHaveBeenCalledWith('room-1');
    expect(screen.getByTestId('state').dataset.messages).toBe('cached-message,message-6');
  });

  it.each(['memory', 'persistent'] as const)(
    'hydrates a %s cache window in canonical position order',
    async cacheSource => {
      const cachedWindow = {
        roomId: 'room-1',
        messages: [
          message({ id: 'result', position: 12, timestamp: '2026-08-06T00:04:17.000Z' }),
          message({ id: 'ai', position: 10, timestamp: '2026-08-06T00:04:20.000Z' }),
          message({ id: 'tool', position: 11, timestamp: '2026-08-06T00:04:13.000Z' }),
        ],
        turns: [],
        lastAppliedSeq: 5,
        hasMore: false,
        cachedAt: Date.now(),
      };
      cacheMock[cacheSource] = cachedWindow;

      render(<Harness />);

      await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('ai,tool,result'));
      expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['memory', 'persistent'] as const)(
    'revalidates a cursor-current %s cache and restores a silently missing durable message',
    async cacheSource => {
      const first = message({ id: 'first', position: 10 });
      const missing = message({ id: 'missing', position: 11 });
      const last = message({ id: 'last', position: 12 });
      cacheMock[cacheSource] = {
        roomId: 'room-1',
        messages: [first, last],
        turns: [],
        lastAppliedSeq: 12,
        hasMore: false,
        cachedAt: Date.now(),
      };
      let resolveSnapshot!: (value: RoomSnapshotPayload) => void;
      socketMock.requestSnapshot.mockImplementationOnce(() => new Promise(resolve => {
        resolveSnapshot = resolve;
      }));

      render(<Harness />);

      await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('first,last'));
      expect(screen.getByTestId('state').dataset.loading).toBe('false');
      expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
      expect(socketMock.requestEvents).not.toHaveBeenCalled();

      act(() => resolveSnapshot(snapshot({
        messages: [last, first, missing],
        snapshotSeq: 12,
      })));

      await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('first,missing,last'));
      expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledWith(expect.objectContaining({
        roomId: 'room-1',
        afterSeq: 12,
      })));
    },
  );

  it('preserves a pending optimistic message while revalidating a cached baseline', async () => {
    const durable = message({ id: 'durable', position: 10 });
    const pending = message({
      id: 'temp-pending',
      content: 'pending',
      deliveryStatus: 'pending',
    });
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [durable],
      turns: [],
      lastAppliedSeq: 10,
      hasMore: false,
      cachedAt: Date.now(),
    };
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [durable],
      snapshotSeq: 10,
    }));

    render(<Harness initialMessages={[pending]} />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('durable,temp-pending'));
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
  });

  it('keeps a complete cached window in canonical order after background revalidation', async () => {
    const first = message({ id: 'first', position: 20 });
    const second = message({ id: 'second', position: 21 });
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [second, first],
      turns: [],
      lastAppliedSeq: 21,
      hasMore: false,
      cachedAt: Date.now(),
    };
    let resolveSnapshot!: (value: RoomSnapshotPayload) => void;
    socketMock.requestSnapshot.mockImplementationOnce(() => new Promise(resolve => {
      resolveSnapshot = resolve;
    }));

    render(<Harness />);

    expect(screen.getByTestId('state').dataset.messages).toBe('first,second');
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1));
    act(() => resolveSnapshot(snapshot({
      messages: [second, first],
      snapshotSeq: 21,
    })));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());
    expect(screen.getByTestId('state').dataset.messages).toBe('first,second');
  });

  it('does not apply a late cache-revalidation snapshot after switching rooms', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'room-1-cached' })],
      turns: [],
      lastAppliedSeq: 1,
      hasMore: false,
      cachedAt: Date.now(),
    };
    let resolveRoomOne!: (value: RoomSnapshotPayload) => void;
    socketMock.requestSnapshot.mockImplementation(request => {
      if (request.roomId === 'room-1') {
        return new Promise(resolve => {
          resolveRoomOne = resolve;
        });
      }
      return Promise.resolve(snapshot({
        requestId: request.requestId,
        roomId: 'room-2',
        room: room({ id: 'room-2' }),
        messages: [message({ id: 'room-2-current', roomId: 'room-2' })],
        snapshotSeq: 2,
      }));
    });

    const rendered = render(<Harness roomId="room-1" />);
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      roomId: 'room-1',
    })));

    cacheMock.memory = {
      roomId: 'room-2',
      messages: [message({ id: 'room-2-cached', roomId: 'room-2' })],
      turns: [],
      lastAppliedSeq: 2,
      hasMore: false,
      cachedAt: Date.now(),
    };
    rendered.rerender(<Harness roomId="room-2" />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('room-2-current'));

    act(() => resolveRoomOne(snapshot({
      messages: [message({ id: 'room-1-late' })],
      snapshotSeq: 3,
    })));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByTestId('state').dataset.messages).toBe('room-2-current');
    expect(screen.getByTestId('state').dataset.seq).toBe('2');
  });

  it('automatically retries replay after transient socket registration loss', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockRejectedValueOnce(new socketMock.SocketRequestError('NOT_REGISTERED', 'registration index unavailable'))
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        events: [event(1)],
        headSeq: 1,
      }));

    render(<Harness />);

    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(2), { timeout: 2_000 });
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('1'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-1');
  });

  it('drains multiple bounded event pages without losing the first page', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        events: [event(2)], headSeq: 3, hasMore: true,
      }))
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        events: [event(3)], headSeq: 3, hasMore: false,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('3'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-2,message-3');
    expect(socketMock.requestEvents.mock.calls.map(call => call[0].afterSeq)).toEqual([1, 2]);
  });

  it('ignores repeated wake-up notifications after the cursor is already caught up', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementation(async request => eventPage(request.requestId, request.afterSeq, request.afterSeq === 1
      ? { events: [event(2)], headSeq: 2 }
      : { headSeq: 2 }));
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));

    act(() => {
      socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 2 });
      socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 2 });
    });

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(socketMock.requestEvents).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('state').dataset.messages).toBe('message-2');
  });

  it('applies a contiguous Socket event payload without another replay request', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 2,
      events: [event(2)],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-2');
    expect(socketMock.requestEvents).toHaveBeenCalledTimes(1);
  });

  it('records tool correlation diagnostics without retaining a durable raw tool name', async () => {
    const rawToolName = 'terminal: ROOMTALK_PRIVATE_TOKEN=fake-diagnostic-secret';
    const toolResult = message({
      id: 'tool-result-2',
      clientId: 'code_agent_runner',
      messageType: 'tool_result',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      toolName: rawToolName,
      status: 'error',
      isError: true,
    });
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 2,
      events: [event(2, {
        payload: { messageIds: [toolResult.id], messages: [toolResult] },
      })],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(diagnosticMock.log).toHaveBeenCalledWith('event-page-applied', expect.objectContaining({
      toolMessages: [{
        id: 'tool-result-2',
        messageType: 'tool_result',
        toolCallId: 'call-1',
        toolNameLength: rawToolName.length,
        turnId: 'turn-1',
      }],
    }));
    const serializedDiagnostics = JSON.stringify(diagnosticMock.log.mock.calls);
    expect(serializedDiagnostics).not.toContain(rawToolName);
    expect(serializedDiagnostics).not.toContain('ROOMTALK_PRIVATE_TOKEN');
  });

  it('replays from the durable cursor when a Socket payload has a sequence gap', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, { headSeq: 1 }))
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        events: [event(2), event(3)], headSeq: 3,
      }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 3,
      events: [event(3)],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('3'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-2,message-3');
    expect(socketMock.requestEvents.mock.calls.map(call => call[0].afterSeq)).toEqual([1, 1]);
  });

  it('does not advance past a missing seq 21 before replay supplies it', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 20, hasMore: false, cachedAt: Date.now(),
    };
    let releaseReplay!: (page: RoomEventPagePayload) => void;
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, { headSeq: 20 }))
      .mockImplementationOnce(() => new Promise(resolve => {
        releaseReplay = resolve;
      }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      deliveryId: 'delivery-gap',
      headSeq: 22,
      events: [event(22)],
    }));

    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('state').dataset.seq).toBe('20');
    expect(screen.getByTestId('state').dataset.messages).toBe('');
    expect(diagnosticMock.log).toHaveBeenCalledWith('event-sequence-gap', expect.objectContaining({
      deliveryId: 'delivery-gap',
      cursorBefore: 20,
      expectedSeq: 21,
      receivedSeq: 22,
    }));

    await act(async () => releaseReplay(eventPage('replay-21-22', 20, {
      headSeq: 22,
      events: [event(21), event(22)],
    })));
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('22'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-21,message-22');
  });

  it('keeps cursor 20 when seq 21 lacks its after-image and repairs by replay', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 20, hasMore: false, cachedAt: Date.now(),
    };
    let releaseReplay!: (page: RoomEventPagePayload) => void;
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, { headSeq: 20 }))
      .mockImplementationOnce(() => new Promise(resolve => {
        releaseReplay = resolve;
      }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      deliveryId: 'delivery-invalid-21',
      headSeq: 21,
      events: [event(21, {
        payload: { messageIds: ['tool-result-21'], messages: [] },
      })],
    }));

    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('state').dataset.seq).toBe('20');
    expect(diagnosticMock.log).toHaveBeenCalledWith('event-projection-rejected', expect.objectContaining({
      deliveryId: 'delivery-invalid-21',
      cursorBefore: 20,
      seq: 21,
      reason: 'message-after-image-missing',
      messageId: 'tool-result-21',
    }));

    const toolResult = message({
      id: 'tool-result-21',
      messageType: 'tool_result',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      toolName: 'file_change',
    });
    await act(async () => releaseReplay(eventPage('replay-valid-21', 20, {
      headSeq: 21,
      events: [event(21, {
        payload: { messageIds: [toolResult.id], messages: [toolResult] },
      })],
    })));
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('21'));
    expect(screen.getByTestId('state').dataset.messages).toBe('tool-result-21');
  });

  it('switches a large retained gap to a consistent snapshot instead of replaying every page', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'cached' })], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementation(async request => eventPage(request.requestId, request.afterSeq, request.afterSeq === 1
      ? { events: [event(2)], headSeq: 1000, hasMore: true }
      : { headSeq: 1000 }));
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [message({ id: 'snapshot-current' })],
      snapshotSeq: 1000,
    }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('1000'));
    expect(screen.getByTestId('state').dataset.messages).toBe('snapshot-current');
    expect(screen.getByTestId('state').dataset.messages).not.toContain('message-2');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
  });

  it('retries a failed large-gap snapshot when the same high-water notification arrives again', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'cached' })], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementation(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 1000,
    }));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'cached' })],
        snapshotSeq: 1,
      }))
      .mockRejectedValueOnce(new Error('temporary snapshot failure'))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'snapshot-current' })],
        snapshotSeq: 1000,
      }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));

    act(() => socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 1000 }));
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('1000'));
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('state').dataset.messages).toBe('snapshot-current');
  });

  it('resets from a snapshot when the retained cursor has expired', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'stale' })], lastAppliedSeq: 2, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockRejectedValueOnce(new socketMock.SocketRequestError('CURSOR_EXPIRED', 'expired'))
      .mockImplementation(async request => eventPage(request.requestId, request.afterSeq));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'stale' })],
        snapshotSeq: 2,
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'fresh' })],
        snapshotSeq: 10,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('10'));
    expect(screen.getByTestId('state').dataset.messages).toBe('fresh');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2);
  });

  it('resets from a snapshot when one event exceeds the replay byte budget', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'stale' })], lastAppliedSeq: 2, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockRejectedValueOnce(new socketMock.SocketRequestError('EVENT_TOO_LARGE', 'too large'))
      .mockImplementation(async request => eventPage(request.requestId, request.afterSeq));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'stale' })],
        snapshotSeq: 2,
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'fresh' })],
        snapshotSeq: 10,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('10'));
    expect(screen.getByTestId('state').dataset.messages).toBe('fresh');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2);
  });

  it('resets from a snapshot when a database restore moves the stream head behind the cached cursor', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'future' })], lastAppliedSeq: 20, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockRejectedValueOnce(new socketMock.SocketRequestError('CURSOR_AHEAD', 'ahead'))
      .mockImplementation(async request => eventPage(request.requestId, request.afterSeq));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'future' })],
        snapshotSeq: 20,
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'restored' })],
        snapshotSeq: 8,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('8'));
    expect(screen.getByTestId('state').dataset.messages).toBe('restored');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2);
  });

  it('drops a stale desired head after CURSOR_AHEAD while preserving notifications received during the snapshot', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'future' })], lastAppliedSeq: 20, hasMore: false, cachedAt: Date.now(),
    };
    let rejectInitialRequest!: (error: Error) => void;
    const initialRequest = new Promise<RoomEventPagePayload>((_resolve, reject) => {
      rejectInitialRequest = reject;
    });
    let resolveSnapshot!: (value: RoomSnapshotPayload) => void;
    const restoredSnapshot = new Promise<RoomSnapshotPayload>(resolve => {
      resolveSnapshot = resolve;
    });
    socketMock.requestEvents.mockImplementation(async request => {
      if (request.afterSeq === 20) return initialRequest;
      if (request.afterSeq === 8) {
        return eventPage(request.requestId, request.afterSeq, { events: [event(9)], headSeq: 9 });
      }
      return eventPage(request.requestId, request.afterSeq, { headSeq: 9 });
    });
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'future' })],
        snapshotSeq: 20,
      }))
      .mockImplementationOnce(async () => restoredSnapshot);

    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 30 }));
    act(() => rejectInitialRequest(new socketMock.SocketRequestError('CURSOR_AHEAD', 'ahead')));
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));

    act(() => socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 9 }));
    act(() => resolveSnapshot(snapshot({
      messages: [message({ id: 'restored' })],
      snapshotSeq: 8,
    })));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('9'));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-9,restored');
    await waitFor(() => expect(socketMock.requestEvents.mock.calls.map(call => call[0].afterSeq)).toEqual([20, 8, 9]));
  });

  it('detects a non-contiguous page and resets rather than applying it', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'baseline' })], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        events: [event(3)], headSeq: 3,
      }))
      .mockImplementation(async request => eventPage(request.requestId, request.afterSeq));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'baseline' })],
        snapshotSeq: 1,
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'canonical' })],
        snapshotSeq: 3,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('canonical'));
    expect(screen.getByTestId('state').dataset.messages).not.toContain('message-3');
  });

  it('replaces the window when a prepend pagination boundary has expired', async () => {
    const requestHistoryRef = { current: null as RoomMessageHistoryRequest | null };
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'current' })],
      lastAppliedSeq: 3,
      hasMore: true,
      oldestMessageId: 'current',
      cachedAt: Date.now(),
    };
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'current' })],
        snapshotSeq: 3,
        hasMore: true,
        oldestMessageId: 'current',
      }))
      .mockRejectedValueOnce(new socketMock.SocketRequestError('PAGINATION_BOUNDARY_EXPIRED', 'expired'))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'replacement' })],
        snapshotSeq: 4,
    }));
    render(<Harness requestHistoryRef={requestHistoryRef} />);
    await waitFor(() => expect(requestHistoryRef.current).not.toBeNull());
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    await act(async () => {
      await requestHistoryRef.current?.({ beforeMessageId: 'current' });
    });

    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(3);
    expect(socketMock.requestSnapshot.mock.calls[2][0].beforeMessageId).toBeUndefined();
    expect(screen.getByTestId('state').dataset.messages).toBe('replacement');
    expect(screen.getByTestId('state').dataset.seq).toBe('4');
  });

  it.each(['page', 'expired boundary'])('discards an in-flight prepend %s after a live deletion mutates the window', async result => {
    const requestHistoryRef = { current: null as RoomMessageHistoryRequest | null };
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'delete-me' }), message({ id: 'survivor' })],
      lastAppliedSeq: 1,
      hasMore: true,
      oldestMessageId: 'delete-me',
      cachedAt: Date.now(),
    };
    let resolvePrepend!: (value: RoomSnapshotPayload) => void;
    let rejectPrepend!: (error: Error) => void;
    let resolveInitialReplay!: () => void;
    socketMock.requestEvents.mockImplementationOnce(request => new Promise(resolve => {
      resolveInitialReplay = () => resolve(eventPage(request.requestId, request.afterSeq));
    }));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'delete-me' }), message({ id: 'survivor' })],
        snapshotSeq: 1,
        hasMore: true,
        oldestMessageId: 'delete-me',
      }))
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        resolvePrepend = resolve;
        rejectPrepend = reject;
      }));
    render(<Harness requestHistoryRef={requestHistoryRef} />);
    await waitFor(() => expect(requestHistoryRef.current).not.toBeNull());
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));
    await act(async () => resolveInitialReplay());

    let prependRequest!: Promise<void>;
    act(() => {
      prependRequest = requestHistoryRef.current!({ beforeMessageId: 'delete-me' });
    });
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 2,
      events: [event(2, {
        type: 'messages.deleted',
        payload: { messageIds: ['delete-me'] },
      })],
    }));
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('survivor'));

    await act(async () => {
      if (result === 'expired boundary') {
        rejectPrepend(new socketMock.SocketRequestError('PAGINATION_BOUNDARY_EXPIRED', 'expired'));
      } else {
        resolvePrepend(snapshot({
          mode: 'prepend',
          messages: [message({ id: 'older' }), message({ id: 'delete-me' })],
          snapshotSeq: 1,
          hasMore: false,
        }));
      }
      await prependRequest;
    });

    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('state').dataset.messages).toBe('survivor');
    expect(screen.getByTestId('state').dataset.seq).toBe('2');
  });

  it('applies edits and deletes and closes modals for the current target', async () => {
    const closeDeleteModal = vi.fn();
    const closeEditModal = vi.fn();
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [
        message({ id: 'edit-me', content: 'old' }),
        message({ id: 'delete-me', mediaAsset: { id: 'asset-1', kind: 'image', mimeType: 'image/png', byteSize: 1 } }),
      ],
      lastAppliedSeq: 1,
      hasMore: false,
      cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 3,
      events: [
        event(2, {
          payload: { messageIds: ['edit-me'], messages: [message({ id: 'edit-me', content: 'new' })] },
        }),
        event(3, {
          type: 'messages.deleted',
          payload: { messageIds: ['delete-me'] },
        }),
      ],
    }));

    render(<Harness
      messageToDeleteId="delete-me"
      messageToEditId="delete-me"
      closeDeleteModal={closeDeleteModal}
      closeEditModal={closeEditModal}
    />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('3'));
    expect(screen.getByTestId('state').dataset.contents).toBe('new');
    expect(mediaCacheMock.clearCachedMediaAsset).toHaveBeenCalledWith('asset-1');
    expect(closeDeleteModal).toHaveBeenCalled();
    expect(closeEditModal).toHaveBeenCalled();
  });

  it('does not close edit or delete UI for an upsert that merely names the message', async () => {
    const closeDeleteModal = vi.fn();
    const closeEditModal = vi.fn();
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'edit-me', content: 'old' })],
      lastAppliedSeq: 1,
      hasMore: false,
      cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, {
        type: 'messages.upserted',
        payload: { messageIds: ['edit-me'], messages: [message({ id: 'edit-me', content: 'new' })] },
      })],
    }));

    render(<Harness
      messageToDeleteId="edit-me"
      messageToEditId="edit-me"
      closeDeleteModal={closeDeleteModal}
      closeEditModal={closeEditModal}
    />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.contents).toBe('new'));
    // Mount initialization closes stale modals once; an upsert must not close
    // them a second time as if the message had been deleted.
    expect(closeDeleteModal).toHaveBeenCalledTimes(1);
    expect(closeEditModal).toHaveBeenCalledTimes(1);
  });

  it('replays agent-turn updates through the same cursor', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], turns: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, {
        type: 'agent_turns.upserted',
        payload: { turnIds: ['turn-1'], turns: [turn()] },
      })],
    }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.turns).toBe('turn-1'));
    expect(screen.getByTestId('state').dataset.seq).toBe('2');
  });

  it('replaces a cursor-current cache when a terminal turn is missing a tool result', async () => {
    const toolCall = message({
      id: 'tool-call',
      clientId: 'code_agent_runner',
      messageType: 'tool_call',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      toolName: 'file_change',
    });
    const toolResult = message({
      id: 'tool-result',
      clientId: 'code_agent_runner',
      messageType: 'tool_result',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      toolName: 'file_change',
    });
    const completedTurn = turn({ status: 'complete' });
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [toolCall],
      turns: [completedTurn],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [toolCall, toolResult],
      turns: [completedTurn],
      snapshotSeq: 5,
    }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('tool-call,tool-result'));
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
    expect(cacheMock.clearCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
    expect(screen.getByTestId('state').dataset.seq).toBe('5');
  });

  it('does not repair a missing tool result while its turn is still running', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({
        id: 'tool-call',
        clientId: 'code_agent_runner',
        messageType: 'tool_call',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        toolName: 'file_change',
      })],
      turns: [turn({ status: 'running' })],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };

    render(<Harness />);

    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
    expect(cacheMock.clearCachedRoomMessageWindow).not.toHaveBeenCalled();
  });

  it('applies canonical room metadata from the same event cursor', async () => {
    const onRoomUpdated = vi.fn();
    const updatedRoom = room({ name: 'Renamed room', updatedAt: '2026-07-20T00:01:00.000Z' });
    cacheMock.memory = {
      roomId: 'room-1', messages: [], turns: [], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, {
        type: 'room.updated',
        payload: { roomId: 'room-1', room: updatedRoom },
      })],
    }));

    render(<Harness onRoomUpdated={onRoomUpdated} />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(onRoomUpdated).toHaveBeenCalledWith(updatedRoom);
  });

  it('keeps new messages when replay clears the old history and positions restart', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'old', position: 1 })],
      lastAppliedSeq: 2, hasMore: true, oldestMessageId: 'old', cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 4,
      events: [
        event(3, { type: 'messages.deleted', payload: { messageIds: ['older', 'old'] } }),
        event(4, { payload: { messageIds: ['fresh'], messages: [message({ id: 'fresh', position: 0 })] } }),
      ],
    }));
    render(<Harness />);
    const state = screen.getByTestId('state').dataset;
    await waitFor(() => expect(state.seq).toBe('4'));
    expect(state.messages).toBe('fresh');
  });

  it.each(['live', 'replay'])('keeps the loaded history contiguous after a %s reaction outside the window', async source => {
    const requestHistoryRef: { current: RoomMessageHistoryRequest | null } = { current: null };
    const history = Array.from({ length: 240 }, (_, position) => message({ id: `m${position + 1}`, position }));
    socketMock.requestSnapshot.mockImplementation(async request => {
      const end = request.beforeMessageId
        ? history.findIndex(item => item.id === request.beforeMessageId)
        : history.length;
      const start = Math.max(0, end - request.limit);
      return snapshot({
        requestId: request.requestId,
        mode: request.beforeMessageId ? 'prepend' : 'replace',
        messages: history.slice(start, end),
        snapshotSeq: request.beforeMessageId ? 241 : 240,
        hasMore: start > 0,
        oldestMessageId: history[start].id,
      });
    });
    render(<Harness requestHistoryRef={requestHistoryRef} />);
    const state = screen.getByTestId('state').dataset;
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    // The same event updates both an unloaded row and the first visible one.
    for (const index of [9, 160]) {
      history[index] = { ...history[index], reactions: [{ clientId: 'other', type: 'like' }] };
    }
    const update = event(241, {
      payload: { messageIds: ['m10', 'm161'], messages: [history[9], history[160]] },
    });
    if (source === 'live') {
      act(() => socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 241, events: [update] }));
    } else {
      socketMock.requestEvents.mockImplementationOnce(async request => (
        eventPage(request.requestId, request.afterSeq, { headSeq: 241, events: [update] })
      ));
      act(() => socketMock.trigger('connect'));
    }
    await waitFor(() => expect(state.seq).toBe('241'));
    expect(state.oldest).toBe('m161');
    expect(cacheMock.writeCachedRoomMessageWindow).toHaveBeenLastCalledWith(expect.objectContaining({
      oldestMessageId: 'm161', messages: history.slice(160), lastAppliedSeq: 241,
    }));

    await act(async () => { await requestHistoryRef.current?.({ beforeMessageId: state.oldest }); });
    expect(state.oldest).toBe('m81');
    await act(async () => { await requestHistoryRef.current?.({ beforeMessageId: state.oldest }); });
    expect(state.messages).toBe(history.map(item => item.id).join(','));
    expect(state.more).toBe('false');
    expect(state.seq).toBe('241');
    expect(cacheMock.writeCachedRoomMessageWindow).toHaveBeenLastCalledWith(expect.objectContaining({ messages: history }));
  });

  it('paginates older history without moving the live event cursor', async () => {
    const requestHistoryRef: { current: RoomMessageHistoryRequest | null } = { current: null };
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'newest' })], lastAppliedSeq: 8, hasMore: true, oldestMessageId: 'newest', cachedAt: Date.now(),
    };
    socketMock.requestSnapshot.mockImplementation(async request => request.beforeMessageId
      ? snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'older', timestamp: '2026-07-19T00:00:00.000Z' })],
        snapshotSeq: 12,
        hasMore: false,
        oldestMessageId: 'older',
        mode: 'prepend',
      })
      : snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'newest' })],
        snapshotSeq: 8,
        hasMore: true,
        oldestMessageId: 'newest',
      }));
    render(<Harness requestHistoryRef={requestHistoryRef} />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('8'));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    await act(async () => {
      await requestHistoryRef.current?.({ beforeMessageId: 'newest', limit: 80 });
    });

    expect(screen.getByTestId('state').dataset.messages).toBe('older,newest');
    expect(screen.getByTestId('state').dataset.seq).toBe('8');
  });

  it('does not let prepend pagination cancel replacement recovery', async () => {
    const requestHistoryRef: { current: RoomMessageHistoryRequest | null } = { current: null };
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'stale' })], lastAppliedSeq: 8, hasMore: true, oldestMessageId: 'stale', cachedAt: Date.now(),
    };
    let resolveRecovery!: (value: RoomSnapshotPayload) => void;
    socketMock.requestEvents.mockRejectedValueOnce(new socketMock.SocketRequestError('CURSOR_EXPIRED', 'expired'));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'stale' })],
        snapshotSeq: 8,
        hasMore: true,
        oldestMessageId: 'stale',
      }))
      .mockImplementationOnce(async () => new Promise(resolve => {
        resolveRecovery = resolve;
      }));

    render(<Harness requestHistoryRef={requestHistoryRef} />);
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));

    await act(async () => {
      await requestHistoryRef.current?.({ beforeMessageId: 'stale', reason: 'scroll' });
    });
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2);

    act(() => resolveRecovery(snapshot({
      messages: [message({ id: 'recovered' })],
      snapshotSeq: 12,
    })));
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('recovered'));
    expect(screen.getByTestId('state').dataset.seq).toBe('12');
  });

  it('replaces an emptied live window when older history still exists', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'visible' })],
      lastAppliedSeq: 1,
      hasMore: true,
      oldestMessageId: 'visible',
      cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, {
        type: 'messages.deleted',
        payload: { messageIds: ['visible'], deletedAt: '2026-07-20T00:00:01.000Z' },
      })],
    }));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'visible' })],
        snapshotSeq: 1,
        hasMore: true,
        oldestMessageId: 'visible',
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'older' })],
        snapshotSeq: 2,
        hasMore: false,
        oldestMessageId: 'older',
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('older'));
    expect(screen.getByTestId('state').dataset.seq).toBe('2');
    expect(mediaCacheMock.clearCachedMediaForRoom).toHaveBeenCalledWith('room-1');
    expect(cacheMock.clearCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
    const cachedWindows = (
      cacheMock.writeCachedRoomMessageWindow.mock.calls as unknown as Array<[CachedRoomMessageWindow]>
    );
    expect(cachedWindows.some(([window]) => window.messages.length === 0 && window.hasMore)).toBe(false);
  });

  it('checks for missed events after reconnect and page resume', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 4, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('connect'));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(2));

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(3));
  });

  it('replays from lastAppliedSeq after PostgreSQL listener reconnect and merges a duplicate fast path', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 4, hasMore: false, cachedAt: Date.now(),
    };
    let releaseReplay: ((value: ReturnType<typeof eventPage>) => void) | undefined;
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, { headSeq: 4 }))
      .mockImplementationOnce(_request => new Promise(resolve => {
        releaseReplay = resolve;
      }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('room_sync_required', { reason: 'postgres_listener_reconnected' }));
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(2));
    expect(socketMock.requestEvents.mock.calls[1][0].afterSeq).toBe(4);

    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1', headSeq: 5, events: [event(5)],
    }));
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));

    await act(async () => {
      releaseReplay?.(eventPage('listener-reconnect', 4, { headSeq: 5, events: [event(5)] }));
    });
    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('message-5'));
    expect(screen.getByTestId('state').dataset.seq).toBe('5');
  });

  it.each(['pending', 'failed'] as const)('preserves %s sends and their errors through unrelated events and pagination', async deliveryStatus => {
    const requestHistoryRef = { current: null as RoomMessageHistoryRequest | null };
    const draft = message({
      id: 'temp-send', clientMessageId: 'send', deliveryStatus,
      deliveryError: deliveryStatus === 'failed' ? 'offline' : undefined,
    });
    socketMock.requestSnapshot.mockImplementation(async request => request.beforeMessageId
      ? snapshot({ requestId: request.requestId, mode: 'prepend', messages: [message({ id: 'older', position: 2 })] })
      : snapshot({ requestId: request.requestId, messages: [message({ id: 'first', position: 3 })], snapshotSeq: 3, hasMore: true }));
    render(<Harness requestHistoryRef={requestHistoryRef} optimisticMessageToAdd={draft} />);
    const state = screen.getByTestId('state').dataset;
    await waitFor(() => expect(state.seq).toBe('3'));
    fireEvent.click(screen.getByTestId('add-optimistic'));
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1', headSeq: 4, events: [event(4, { type: 'members.changed', payload: {} })],
    }));
    expect(state.deliveries).toBe('|' + deliveryStatus);
    expect(state.deliveryErrors).toBe('|' + (draft.deliveryError || ''));
    await act(async () => { await requestHistoryRef.current?.({ beforeMessageId: 'first' }); });
    expect(state.messages).toBe('older,first,temp-send');
    expect(state.deliveries).toBe('||' + deliveryStatus);
    expect(state.deliveryErrors).toBe('||' + (draft.deliveryError || ''));
    const writes = cacheMock.writeCachedRoomMessageWindow.mock.calls as unknown as Array<[CachedRoomMessageWindow]>;
    expect(writes.at(-1)?.[0].messages.map(item => item.id)).toEqual(['older', 'first']);
  });

  it('keeps a new optimistic send when React batches it with a durable event', async () => {
    const draft = message({ id: 'temp-new', clientMessageId: 'new', deliveryStatus: 'pending' });
    render(<Harness optimisticMessageToAdd={draft} />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());
    act(() => {
      fireEvent.click(screen.getByTestId('add-optimistic'));
      socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 1, events: [event(1)] });
    });
    expect(screen.getByTestId('state').dataset.messages).toBe('message-1,temp-new');
    const saved = message({ id: 'saved', clientMessageId: 'new' });
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1', headSeq: 2, events: [event(2, { payload: { messageIds: ['saved'], messages: [saved] } })],
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('message-1,saved');
    expect(screen.getByTestId('state').dataset.deliveries).toBe('|sent');
  });

  it('keeps browser-local optimistic messages while replacing a snapshot', async () => {
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [message({ id: 'server-message' })],
      snapshotSeq: 2,
    }));
    render(<Harness initialMessages={[message({
      id: 'temp-1',
      clientMessageId: 'client-message-1',
      deliveryStatus: 'pending',
    })]} />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(screen.getByTestId('state').dataset.messages).toContain('temp-1');
    expect(screen.getByTestId('state').dataset.messages).toContain('server-message');
  });

  it('does not restore a deleted room from an in-flight revalidation snapshot', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    let release!: (value: RoomSnapshotPayload) => void;
    socketMock.requestSnapshot.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1));
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1', headSeq: 2,
      events: [event(2, { type: 'room.deleted', payload: { roomId: 'room-1' } })],
    }));
    await act(async () => release(snapshot({ messages: [message()], snapshotSeq: 1 })));
    const state = screen.getByTestId('state').dataset;
    expect(state.seq).toBe('2');
    expect(state.messages).toBe('');
    expect(cacheMock.writeCachedRoomMessageWindow).not.toHaveBeenCalled();
    expect(socketMock.requestEvents).not.toHaveBeenCalled();
  });

  it('clears durable and media caches on a room deletion event', async () => {
    const onRoomDeleted = vi.fn();
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, { type: 'room.deleted', payload: { roomId: 'room-1' } })],
    }));

    render(<Harness onRoomDeleted={onRoomDeleted} />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(screen.getByTestId('state').dataset.messages).toBe('');
    expect(cacheMock.clearCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
    expect(mediaCacheMock.clearCachedMediaForRoom).toHaveBeenCalledWith('room-1');
    expect(onRoomDeleted).toHaveBeenCalledWith('room-1');
  });

  it('turns durable membership signals into a permission refresh callback', async () => {
    const onMembersChanged = vi.fn();
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 2,
      events: [event(2, { type: 'members.changed', payload: {} })],
    }));

    render(<Harness onMembersChanged={onMembersChanged} />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(onMembersChanged).toHaveBeenCalledWith('room-1');
  });

  it('turns an authorized replay denial into the page removal callback', async () => {
    const onRoomAccessDenied = vi.fn();
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 1, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockRejectedValueOnce(
      new socketMock.SocketRequestError('ROOM_ACCESS_DENIED', 'removed'),
    );

    render(<Harness onRoomAccessDenied={onRoomAccessDenied} />);

    await waitFor(() => expect(onRoomAccessDenied).toHaveBeenCalledWith('room-1'));
  });

  it('applies a terminal room deletion tombstone across a pruned legacy prefix', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
      headSeq: 8,
      minAvailableSeq: 8,
      events: [event(8, { type: 'room.deleted', payload: { roomId: 'room-1' } })],
    }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('8'));
    expect(screen.getByTestId('state').dataset.messages).toBe('');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
    expect(cacheMock.clearCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
  });

  it('reads a head-only large-gap hint before choosing snapshot so a terminal deletion can converge', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message()], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq))
      .mockImplementationOnce(async request => eventPage(request.requestId, request.afterSeq, {
        headSeq: 1000,
        minAvailableSeq: 1000,
        events: [event(1000, { type: 'room.deleted', payload: { roomId: 'room-1' } })],
      }));

    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));
    act(() => socketMock.trigger('room_event_available', { roomId: 'room-1', headSeq: 1000 }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('1000'));
    expect(screen.getByTestId('state').dataset.messages).toBe('');
    expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1);
  });

  describe('ordinary AI placeholder updates', () => {
    const ai = message({ id: 'ai-1', clientId: 'ai_assistant', messageType: 'ai', content: '', status: 'streaming' });
    const stream = { roomId: ai.roomId, messageId: ai.id, runId: 'run-1', generation: 1 };
    const like = { ...ai, reactions: [{ clientId: 'peer', type: 'like' as const }] };
    const reaction = event(6, { payload: { messages: [like], messageIds: [ai.id] } });

    beforeEach(() => {
      cacheMock.memory = { roomId: ai.roomId, messages: [ai], lastAppliedSeq: 5, hasMore: false, cachedAt: Date.now() };
    });

    it.each(['live reaction', 'replayed reaction', 'retry snapshot', 'cache revalidation'])(
      'keeps displayed text and UI across a %s',
      async source => {
        let release!: (value: RoomSnapshotPayload) => void;
        const delayed = new Promise<RoomSnapshotPayload>(resolve => { release = resolve; });
        if (source === 'cache revalidation') socketMock.requestSnapshot.mockReturnValueOnce(delayed);
        render(<Harness />);
        const state = screen.getByTestId('state').dataset;
        await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(1));
        if (source === 'retry snapshot') {
          socketMock.requestSnapshot.mockReturnValueOnce(delayed);
          act(() => socketMock.trigger('message_history_invalidated', { roomId: ai.roomId, reason: 'ai-retry-truncated' }));
          await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));
        }
        act(() => {
          socketMock.trigger('ai_chunk', { ...stream, chunkSeq: 1, chunk: 'first ' });
          socketMock.trigger('a2ui_update', {
            ...stream, chunkSeq: 2,
            uiPayload: { format: 'a2ui', version: 'v0.9', messages: [{ version: 'v0.9', createSurface: { surfaceId: 'one' } }] },
          });
        });
        expect(state.contents).toBe('first ');
        expect(state.uiMessages).toBe('1');

        if (source === 'live reaction') {
          act(() => socketMock.trigger('room_event_available', { roomId: ai.roomId, headSeq: 6, events: [reaction] }));
        } else if (source === 'replayed reaction') {
          socketMock.requestEvents.mockImplementationOnce(async request => (
            eventPage(request.requestId, request.afterSeq, { headSeq: 6, events: [reaction] })
          ));
          act(() => socketMock.trigger('connect'));
        } else {
          await act(async () => release(snapshot({ messages: [like], snapshotSeq: 6 })));
        }
        await waitFor(() => expect(state.seq).toBe('6'));
        act(() => socketMock.trigger('ai_chunk', { ...stream, chunkSeq: 3, chunk: 'second' }));
        expect(state.contents).toBe('first second');
        expect(state.uiMessages).toBe('1');
        expect(cacheMock.writeCachedRoomMessageWindow).toHaveBeenLastCalledWith(expect.objectContaining({
          messages: [expect.objectContaining({ reactions: like.reactions, content: 'first ' })],
        }));

        act(() => socketMock.trigger('ai_chunk', { ...stream, generation: 2, chunkSeq: 1, chunk: 'replacement' }));
        expect(state.contents).toBe('replacement');
        expect(state.uiMessages).toBe('0');
      },
    );

    it.each(['complete', 'error'] as const)('keeps an early %s reply until the durable result arrives', async status => {
      render(<Harness />);
      const state = screen.getByTestId('state').dataset;
      await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));
      const terminal = { ...ai, status, content: 'finished' };
      act(() => {
        if (status === 'complete') {
          socketMock.trigger('ai_stream_end', { ...stream, chunkSeq: 1, content: terminal.content });
        } else {
          socketMock.trigger('ai_stream_error', { ...stream, chunkSeq: 1, persisted: true, message: terminal, error: terminal.content });
        }
        socketMock.trigger('room_event_available', { roomId: ai.roomId, headSeq: 6, events: [reaction] });
      });
      expect(state.statuses).toBe(status);
      expect(state.contents).toBe(terminal.content);

      act(() => socketMock.trigger('room_event_available', {
        roomId: ai.roomId, headSeq: 7,
        events: [event(7, { payload: { messages: [{ ...terminal, content: 'durable' }], messageIds: [ai.id] } })],
      }));
      expect(state.contents).toBe('durable');
    });

    it('discards a cached partial with no stream observed in this subscription', async () => {
      cacheMock.memory!.messages = [{ ...ai, content: 'old worker' }];
      socketMock.requestSnapshot.mockImplementationOnce(async request => (
        snapshot({ requestId: request.requestId, messages: [ai], snapshotSeq: 5 })
      ));
      render(<Harness />);
      await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('state').dataset.contents).toBe('');
    });
  });

  it('keeps transient AI chunks outside the durable cursor and settles them on stream end', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({ id: 'ai-1', clientId: 'ai_assistant', content: '', status: 'streaming' })],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));

    act(() => socketMock.trigger('ai_chunk', { roomId: 'room-1', messageId: 'ai-1', chunk: 'partial' }));
    expect(screen.getByTestId('state').dataset.contents).toBe('partial');
    expect(screen.getByTestId('state').dataset.seq).toBe('5');

    act(() => socketMock.trigger('ai_stream_end', { roomId: 'room-1', messageId: 'ai-1', content: 'final' }));
    expect(screen.getByTestId('state').dataset.contents).toBe('final');
    expect(screen.getByTestId('state').dataset.seq).toBe('5');
  });

  it('resets on a replacement generation and ignores late chunks from the stale worker', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({
        id: 'ai-1',
        clientId: 'ai_assistant',
        messageType: 'ai',
        content: 'cached stale partial',
        status: 'streaming',
      })],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-1', runId: 'run-1', generation: 1, chunkSeq: 1, chunk: 'old-1',
    }));
    expect(screen.getByTestId('state').dataset.contents).toBe('old-1');

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-1', runId: 'run-1', generation: 1, chunkSeq: 1, chunk: 'duplicate',
    }));
    expect(screen.getByTestId('state').dataset.contents).toBe('old-1');

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-1', runId: 'run-1', generation: 2, chunkSeq: 1, chunk: 'replacement',
    }));
    expect(screen.getByTestId('state').dataset.contents).toBe('replacement');

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-1', runId: 'run-1', generation: 1, chunkSeq: 2, chunk: 'late-old',
    }));
    expect(screen.getByTestId('state').dataset.contents).toBe('replacement');

    act(() => socketMock.trigger('ai_stream_end', {
      roomId: 'room-1', messageId: 'ai-1', runId: 'run-1', generation: 2, chunkSeq: 2, content: 'final',
    }));
    expect(screen.getByTestId('state').dataset.contents).toBe('final');
    expect(screen.getByTestId('state').dataset.statuses).toBe('complete');
  });

  it('preserves a dynamically added optimistic message across AI transient updates', async () => {
    cacheMock.memory = {
      roomId: 'room-1',
      messages: [message({
        id: 'ai-1', clientId: 'ai_assistant', content: '', status: 'streaming', messageType: 'ai',
      })],
      lastAppliedSeq: 5,
      hasMore: false,
      cachedAt: Date.now(),
    };
    const optimistic = message({
      id: 'temp-user-1',
      content: 'pending user message',
      clientMessageId: 'client-message-1',
      deliveryStatus: 'pending',
    });
    render(<Harness optimisticMessageToAdd={optimistic} />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));

    fireEvent.click(screen.getByTestId('add-optimistic'));
    expect(screen.getByTestId('state').dataset.messages).toBe('ai-1,temp-user-1');

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-1', chunk: 'partial',
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('ai-1,temp-user-1');
    expect(screen.getByTestId('state').dataset.contents).toBe('partial|pending user message');

    act(() => socketMock.trigger('a2ui_update', {
      roomId: 'room-1',
      messageId: 'ai-1',
      uiPayload: {
        format: 'a2ui',
        version: 'v0.9',
        messages: [{ version: 'v0.9', createSurface: { surfaceId: 'surface-1' } }],
      },
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('ai-1,temp-user-1');
    expect(screen.getByTestId('state').dataset.uiMessages).toBe('1');

    act(() => socketMock.trigger('ai_stream_end', {
      roomId: 'room-1', messageId: 'ai-1', content: 'final answer',
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('ai-1,temp-user-1');
    expect(screen.getByTestId('state').dataset.contents).toBe('final answer|pending user message');
    expect(screen.getByTestId('state').dataset.statuses).toBe('complete|');
  });

  it('buffers an AI chunk that arrives before its durable placeholder event', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-early', chunk: 'early chunk',
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('');

    const placeholder = message({
      id: 'ai-early', clientId: 'ai_assistant', content: '', status: 'streaming', messageType: 'ai',
    });
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 1,
      events: [event(1, {
        payload: { messages: [placeholder], messageIds: [placeholder.id] },
      })],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('ai-early'));
    expect(screen.getByTestId('state').dataset.contents).toBe('early chunk');
    expect(screen.getByTestId('state').dataset.statuses).toBe('streaming');
    expect(screen.getByTestId('state').dataset.seq).toBe('1');
  });

  it('drains early A2UI and stream-end events in arrival order after the placeholder appears', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());

    act(() => socketMock.trigger('a2ui_update', {
      roomId: 'room-1',
      messageId: 'ai-early',
      uiPayload: {
        format: 'a2ui',
        version: 'v0.9',
        messages: [{
          version: 'v0.9',
          createSurface: { surfaceId: 'surface-1', catalogId: 'catalog-1' },
        }],
      },
    }));
    act(() => socketMock.trigger('ai_stream_end', {
      roomId: 'room-1', messageId: 'ai-early', content: 'final answer',
    }));

    const placeholder = message({
      id: 'ai-early', clientId: 'ai_assistant', content: '', status: 'streaming', messageType: 'ai',
    });
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 1,
      events: [event(1, {
        payload: { messages: [placeholder], messageIds: [placeholder.id] },
      })],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.statuses).toBe('complete'));
    expect(screen.getByTestId('state').dataset.contents).toBe('final answer');
    expect(screen.getByTestId('state').dataset.uiMessages).toBe('1');
  });

  it('buffers a persisted AI error fast path until its placeholder arrives', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());

    const errorMessage = message({
      id: 'ai-early',
      clientId: 'ai_assistant',
      content: 'The request failed.',
      status: 'error',
      messageType: 'ai',
    });
    act(() => socketMock.trigger('ai_stream_error', {
      roomId: 'room-1', messageId: errorMessage.id, error: errorMessage.content, persisted: true, message: errorMessage,
    }));
    expect(screen.getByTestId('state').dataset.messages).toBe('');

    const placeholder = { ...errorMessage, content: '', status: 'streaming' as const };
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 1,
      events: [event(1, {
        payload: { messages: [placeholder], messageIds: [placeholder.id] },
      })],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.messages).toBe('ai-early'));
    expect(screen.getByTestId('state').dataset.contents).toBe('The request failed.');
    expect(screen.getByTestId('state').dataset.statuses).toBe('error');
  });

  it.each(['socket-first', 'durable-first'] as const)(
    'converges to the same persisted AI error when events arrive %s',
    async order => {
      const placeholder = message({
        id: 'ai-error', clientId: 'ai_assistant', content: '', status: 'streaming', messageType: 'ai',
      });
      cacheMock.memory = {
        roomId: 'room-1', messages: [placeholder], lastAppliedSeq: 5, hasMore: false, cachedAt: Date.now(),
      };
      render(<Harness />);
      await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('5'));

      const errorMessage = { ...placeholder, content: 'The provider failed.', status: 'error' as const };
      const emitFastPath = () => socketMock.trigger('ai_stream_error', {
        roomId: 'room-1', messageId: errorMessage.id, error: errorMessage.content, persisted: true, message: errorMessage,
      });
      const emitDurable = () => socketMock.trigger('room_event_available', {
        roomId: 'room-1',
        headSeq: 6,
        events: [event(6, {
          payload: { messages: [errorMessage], messageIds: [errorMessage.id] },
        })],
      });

      act(() => {
        if (order === 'socket-first') {
          emitFastPath();
          emitDurable();
        } else {
          emitDurable();
          emitFastPath();
        }
      });

      await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('6'));
      expect(screen.getByTestId('state').dataset.contents).toBe('The provider failed.');
      expect(screen.getByTestId('state').dataset.statuses).toBe('error');
    },
  );

  it('terminalizes an unpersisted AI failure and keeps it terminal through recovery', async () => {
    const placeholder = message({
      id: 'ai-unsaved', clientId: 'ai_assistant', content: 'partial', status: 'streaming', messageType: 'ai',
    });
    cacheMock.memory = {
      roomId: 'room-1', messages: [placeholder], lastAppliedSeq: 5, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestSnapshot.mockImplementationOnce(async request => snapshot({
      requestId: request.requestId,
      messages: [placeholder],
      snapshotSeq: 5,
    }));
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('state').dataset.statuses).toBe('streaming'));

    act(() => socketMock.trigger('ai_stream_error', {
      roomId: 'room-1',
      messageId: placeholder.id,
      error: 'Unable to persist the final response.',
      persisted: false,
    }));
    await waitFor(() => expect(screen.getByTestId('state').dataset.statuses).toBe('error'));
    expect(screen.getByTestId('state').dataset.contents).toBe('partial');

    act(() => socketMock.trigger('message_history_invalidated', { roomId: 'room-1' }));
    await waitFor(() => expect(socketMock.requestSnapshot).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('state').dataset.statuses).toBe('error');
  });

  it('keeps a final durable after-image authoritative over an earlier buffered chunk', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [], lastAppliedSeq: 0, hasMore: false, cachedAt: Date.now(),
    };
    render(<Harness />);
    await waitFor(() => expect(socketMock.requestEvents).toHaveBeenCalled());

    act(() => socketMock.trigger('ai_chunk', {
      roomId: 'room-1', messageId: 'ai-fast', chunk: 'final answer',
    }));
    const finalMessage = message({
      id: 'ai-fast',
      clientId: 'ai_assistant',
      content: 'final answer',
      status: 'complete',
      messageType: 'ai',
    });
    act(() => socketMock.trigger('room_event_available', {
      roomId: 'room-1',
      headSeq: 2,
      events: [
        event(1, {
          payload: {
            messages: [{ ...finalMessage, content: '', status: 'streaming' }],
            messageIds: [finalMessage.id],
          },
        }),
        event(2, {
          payload: { messages: [finalMessage], messageIds: [finalMessage.id] },
        }),
      ],
    }));

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('2'));
    expect(screen.getByTestId('state').dataset.contents).toBe('final answer');
    expect(screen.getByTestId('state').dataset.statuses).toBe('complete');
  });

  it('replaces state from a snapshot when the server rejects a corrupt event payload', async () => {
    cacheMock.memory = {
      roomId: 'room-1', messages: [message({ id: 'stale' })], lastAppliedSeq: 5, hasMore: false, cachedAt: Date.now(),
    };
    socketMock.requestEvents.mockRejectedValueOnce(new socketMock.SocketRequestError(
      'EVENT_PAYLOAD_INVALID',
      'invalid event payload',
    ));
    socketMock.requestSnapshot
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'stale' })],
        snapshotSeq: 5,
      }))
      .mockImplementationOnce(async request => snapshot({
        requestId: request.requestId,
        messages: [message({ id: 'canonical' })],
        snapshotSeq: 7,
      }));

    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('state').dataset.seq).toBe('7'));
    expect(screen.getByTestId('state').dataset.messages).toBe('canonical');
    expect(socketMock.requestSnapshot).toHaveBeenCalled();
    expect(socketMock.requestEvents.mock.calls.some(call => call[0].afterSeq === 6)).toBe(false);
  });
});
