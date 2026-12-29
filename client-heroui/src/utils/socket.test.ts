// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Message, Room } from './types';
import { getStoredRoomAISettings } from './aiSettings';
import * as cacheLifecycle from './persistentCacheLifecycle';
import { subscribePersonalAgentUpdates } from './personalAgentUpdates';

type AckResponse = Record<string, unknown>;

const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();
  const managerHandlers = new Map<string, Set<(...args: any[]) => void>>();
  const ackResponses = new Map<string, AckResponse>();
  let nextSocketId = 1;
  function defaultEmit(event: string, _payload?: unknown, callback?: (response: AckResponse) => void) {
    if (typeof callback === 'function') {
      callback(ackResponses.get(event) || { success: true });
    }
    return socket;
  }

  const socket = {
    id: 'socket-1',
    connected: true,
    active: true,
    io: {
      engine: { transport: { name: 'websocket' } },
      on: vi.fn((event: string, handler: (...args: any[]) => void) => {
        const eventHandlers = managerHandlers.get(event) || new Set();
        eventHandlers.add(handler);
        managerHandlers.set(event, eventHandlers);
      }),
    },
    handlers,
    managerHandlers,
    ackResponses,
    on: vi.fn((event: string, handler: (...args: any[]) => void) => {
      const eventHandlers = handlers.get(event) || new Set();
      eventHandlers.add(handler);
      handlers.set(event, eventHandlers);
      return socket;
    }),
    once: vi.fn((event: string, handler: (...args: any[]) => void) => {
      const onceHandler = (...args: any[]) => {
        handlers.get(event)?.delete(onceHandler);
        handler(...args);
      };
      const eventHandlers = handlers.get(event) || new Set();
      eventHandlers.add(onceHandler);
      handlers.set(event, eventHandlers);
      return socket;
    }),
    off: vi.fn((event: string, handler: (...args: any[]) => void) => {
      handlers.get(event)?.delete(handler);
      return socket;
    }),
    emit: vi.fn(defaultEmit),
    disconnect: vi.fn(() => {
      socket.active = false;
      if (!socket.connected) return socket;
      socket.connected = false;
      handlers.get('disconnect')?.forEach(handler => handler('io client disconnect'));
      return socket;
    }),
    connect: vi.fn(() => {
      socket.active = true;
      socket.connected = true;
      handlers.get('connect')?.forEach(handler => handler());
      return socket;
    }),
    reset: () => {
      const agentSignals = handlers.get('personal_agent_update');
      handlers.clear();
      if (agentSignals) handlers.set('personal_agent_update', agentSignals);
      ackResponses.clear();
      nextSocketId += 1;
      socket.id = `socket-${nextSocketId}`;
      socket.connected = true;
      socket.active = true;
      socket.emit.mockImplementation(defaultEmit);
    },
  };

  return socket;
});
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('socket.io-client', () => ({
  default: vi.fn(() => socketMock),
  Socket: class SocketMock {},
}));

vi.mock('uuid', () => ({
  v4: () => 'client-uuid',
}));

const {
  ensureRoomJoined,
  ensureRegisteredSocket,
  disconnectGoogleAccount,
  getAuthConfig,
  getAudioTranscription,
  getClientAccountStatus,
  getClientAuthStatus,
  getMediaDownloadUrl,
  getMediaThumbnailUrl,
  getRoomMediaHistory,
  getRoomMemberCount,
  getRoomMembers,
  getRoomRoleMembers,
  getSavedRoomsFromServer,
  getRoomsFromServer,
  joinRoom,
  leaveRoom,
  loginWithClientPassword,
  loginWithGoogleCredential,
  onUsernameAdopted,
  removeRoomMember,
  saveRoomToServer,
  sendMessage,
  sendMessageAndAskAI,
  requestAudioTranscription,
  requestCodeWorkspaceEntries,
  requestCodeWorkspaceEntrySearch,
  requestResolveCodeWorkspaceFilePreview,
  requestResolveCodeWorkspacePreviewTarget,
  requestCodeWorkspaceRefs,
  resetRoomJoinStateForTests,
  roomSessionController,
  logoutClientPasswordSession,
  setClientPassword,
  setClientAuthToken,
  setUsername,
  unsaveRoomFromServer,
  uploadMediaMessage,
} = await import('./socket');

const {
  completeRegisteredMediaUpload,
  hasRegisteredMediaUpload,
  registerMediaUploadTask,
  retryRegisteredMediaUpload,
} = await import('./mediaUploadTasks');

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  clientId: 'client-uuid',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-03T10:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T10:00:00.000Z',
  creatorId: 'client-uuid',
  ...overrides,
});

const deferRoomJoinAcknowledgements = () => {
  const joins: Array<{
    payload: { roomId: string; password?: string };
    acknowledge: (response: AckResponse) => void;
  }> = [];
  const leaves: string[] = [];
  socketMock.emit.mockImplementation((event: string, payload?: unknown, callback?: (response: AckResponse) => void) => {
    if (event === 'register') {
      callback?.({ success: true });
    } else if (event === 'join_room' && callback) {
      joins.push({
        payload: payload as { roomId: string; password?: string },
        acknowledge: callback,
      });
    } else if (event === 'leave_room') {
      leaves.push(payload as string);
    }
    return socketMock;
  });
  return { joins, leaves };
};

describe('socket message acknowledgement helpers', () => {
  beforeEach(() => {
    socketMock.reset();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.clearAllMocks();
    localStorage.setItem('clientId', 'client-uuid');
    localStorage.removeItem('clientAuthToken');
    localStorage.removeItem('roomtalk_username');
    resetRoomJoinStateForTests();
  });

  it('coalesces private hints after registration and refreshes after reconnect without adding socket listeners', async () => {
    vi.useFakeTimers();
    const refresh=vi.fn(),other=vi.fn();
    const stop=subscribePersonalAgentUpdates('client-uuid', refresh);
    const stopOther=subscribePersonalAgentUpdates('other', other);
    try {
      await ensureRegisteredSocket();
      expect(socketMock.handlers.get('personal_agent_update')?.size).toBe(1);
      const signal = (payload: unknown) => socketMock.handlers.get('personal_agent_update')?.forEach(handler=>handler(payload));
      signal({});
      signal({notificationId:'first'});
      signal({notificationId:'second'});
      await vi.advanceTimersByTimeAsync(300);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledWith();
      socketMock.disconnect();
      socketMock.id='replacement';
      socketMock.connect();
      await ensureRegisteredSocket();
      await vi.advanceTimersByTimeAsync(300);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(socketMock.handlers.get('personal_agent_update')?.size).toBe(1);
      signal({});
      localStorage.setItem('clientId','other');
      await vi.advanceTimersByTimeAsync(300);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(other).not.toHaveBeenCalled();
    } finally {
      stop();
      stopOther();
      vi.useRealTimers();
    }
  });

  it.each(['password', 'google', 'logout'])('releases the previous room and its password on %s account change', async mode => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk.personalAgent.activeChat', 'other-private-chat');
    await joinRoom('room-1', 'room-password');
    socketMock.emit.mockClear();
    fetchMock.mockResolvedValueOnce(Response.json({ clientId: 'client-2', clientAuthToken: 'token-2', hasPassword: true }));
    if (mode === 'google') await loginWithGoogleCredential('credential');
    else if (mode === 'logout') await logoutClientPasswordSession();
    else await loginWithClientPassword('client-2', 'password');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(socketMock.emit.mock.calls.filter(([event]) => event === 'join_room')).toEqual([]);
    expect(roomSessionController.getSnapshot().roomId).toBeNull();
    expect(socketMock.connected).toBe(false);
    expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    expect(localStorage.getItem('roomtalk.personalAgent.activeChat')).toBeNull();
  });

  it.each(['password', 'google', 'change password', 'logout'])('ignores a stale %s response after another tab switched accounts', async mode => {
    setClientAuthToken('first-token');
    let respond!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { respond = resolve; }));
    const pending = mode === 'google' ? loginWithGoogleCredential('credential')
      : mode === 'password' ? loginWithClientPassword('login-target', 'password')
        : mode === 'logout' ? logoutClientPasswordSession()
          : setClientPassword('new-password');

    localStorage.setItem('clientId', 'other-account');
    setClientAuthToken('other-token');
    localStorage.setItem('roomtalk_username', 'Other');
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room({ id: 'other-room' })));
    respond(Response.json({
      clientId: mode === 'change password' ? 'client-uuid' : 'login-target',
      nickname: 'Old user', clientAuthToken: 'stale-token', hasPassword: true,
    }));

    const result = await pending.catch(error => error);
    expect(localStorage.getItem('clientAuthToken')).toBe('other-token');
    expect(localStorage.getItem('clientId')).toBe('other-account');
    expect(localStorage.getItem('roomtalk_username')).toBe('Other');
    expect(localStorage.getItem('roomtalk_current_room')).toBe(JSON.stringify(room({ id: 'other-room' })));
    expect(socketMock.disconnect).not.toHaveBeenCalled();
    expect(result).toEqual(new Error('Account changed'));
    localStorage.removeItem('roomtalk_current_room');
  });

  it('does not replace a newer token for the same client with a delayed password change', async () => {
    setClientAuthToken('old-token');
    fetchMock.mockResolvedValueOnce(Response.json({ clientId: 'client-uuid', clientAuthToken: 'stale-token' }));
    const pending = setClientPassword('new-password');
    setClientAuthToken('newer-token');
    const result = await pending.catch(error => error);
    expect(localStorage.getItem('clientAuthToken')).toBe('newer-token');
    expect(result).toEqual(new Error('Account changed'));
  });

  it('keeps unread legacy AI settings with the previous account on first switch', async () => {
    localStorage.clear();
    localStorage.setItem('clientId', 'client-uuid');
    localStorage.setItem('roomtalk:ai-settings:shared-room', JSON.stringify({ selectedModel: 'mine' }));
    fetchMock.mockResolvedValueOnce(Response.json({ clientId: 'client-2', clientAuthToken: 'token-2' }));
    await loginWithClientPassword('client-2', 'password');
    expect(getStoredRoomAISettings('shared-room').selectedModel).toBe('');
    localStorage.setItem('clientId', 'client-uuid');
    expect(getStoredRoomAISettings('shared-room').selectedModel).toBe('mine');
    localStorage.removeItem('roomtalk:ai-settings:shared-room');
  });

  it('rechecks the account after asynchronous cache cleanup before applying a login', async () => {
    const cleanup = vi.spyOn(cacheLifecycle, 'clearPersistentCachesForClient').mockImplementationOnce(async () => {
      localStorage.setItem('clientId', 'other-account');
      setClientAuthToken('other-token');
      localStorage.setItem('roomtalk_current_room', 'other-room');
    });
    try {
      fetchMock.mockResolvedValueOnce(Response.json({ clientId: 'client-2', clientAuthToken: 'token-2' }));
      const result = await loginWithClientPassword('client-2', 'password').catch(error => error);
      expect(localStorage.getItem('clientId')).toBe('other-account');
      expect(localStorage.getItem('clientAuthToken')).toBe('other-token');
      expect(localStorage.getItem('roomtalk_current_room')).toBe('other-room');
      expect(result).toEqual(new Error('Account changed'));
    } finally {
      cleanup.mockRestore();
      localStorage.removeItem('roomtalk_current_room');
    }
  });

  it('preserves a protected room on sign-in to the same account', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    await joinRoom('room-1', 'room-password');
    fetchMock.mockResolvedValueOnce(Response.json({ clientId: 'client-uuid', clientAuthToken: 'new-token', hasPassword: true }));
    await loginWithClientPassword('client-uuid', 'password');
    await vi.waitFor(() => expect(roomSessionController.isReady('room-1')).toBe(true));
    expect(localStorage.getItem('roomtalk_current_room')).toBeTruthy();
    expect(socketMock.disconnect).not.toHaveBeenCalled();
    localStorage.removeItem('roomtalk_current_room');
  });

  it('never registers a replacement socket with another tab’s account before reload', async () => {
    await joinRoom('room-1', 'room-password');
    socketMock.emit.mockClear();
    localStorage.setItem('clientId', 'client-2');
    socketMock.disconnect();
    socketMock.id = 'replacement';
    socketMock.connect();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(socketMock.emit.mock.calls.filter(([event]) => event === 'register' || event === 'join_room')).toEqual([]);
  });

  it.each([false, true])('restarts exhausted reconnects on resume (already waiting: %s)', async waiting => {
    socketMock.ackResponses.set('join_room', { success: true, room: room() });
    await joinRoom('room-1');
    socketMock.connected = false;
    socketMock.handlers.get('disconnect')?.forEach(handler => handler('ping timeout'));
    const pending = waiting ? roomSessionController.resume('visibility') : null;
    expect(socketMock.connect).not.toHaveBeenCalled();

    // Socket.IO keeps active=true after the manager stops retrying.
    socketMock.managerHandlers.get('reconnect_failed')?.forEach(handler => handler());
    socketMock.id = 'socket-resumed';
    const resumed = roomSessionController.resume('online');
    expect(socketMock.connect).toHaveBeenCalledTimes(1);
    await Promise.all([pending, resumed]);
    expect(roomSessionController.isReady('room-1')).toBe(true);
    expect(socketMock.emit.mock.calls.map(([event]) => event)).toEqual([
      'register', 'join_room', 'register', 'join_room',
    ]);
  });

  it('listens for reconnect lifecycle events on the Socket.IO manager', () => {
    expect(Array.from(socketMock.managerHandlers.keys())).toEqual(expect.arrayContaining([
      'reconnect',
      'reconnect_attempt',
      'reconnect_error',
      'reconnect_failed',
    ]));
    expect(socketMock.handlers.has('reconnect')).toBe(false);
    expect(socketMock.handlers.has('reconnect_attempt')).toBe(false);
  });

  it('returns the saved message from send_message acknowledgements', async () => {
    const savedMessage = message({ id: 'server-message-1', clientMessageId: 'client-message-1' });
    socketMock.ackResponses.set('send_message', {
      success: true,
      message: savedMessage,
    });

    await expect(
      sendMessage(
        'hello',
        'room-1',
        'text',
        'Ada',
        { text: 'A', color: '#123456' },
        'reply-1',
        'client-message-1',
        { id: 'mixed-batch', index: 1 },
      )
    ).resolves.toEqual(savedMessage);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'send_message',
      {
        content: 'hello',
        roomId: 'room-1',
        messageType: 'text',
        username: 'Ada',
        avatar: { text: 'A', color: '#123456' },
        replyToMessageId: 'reply-1',
        clientMessageId: 'client-message-1',
        clientBatchId: 'mixed-batch',
        clientBatchIndex: 1,
      },
      expect.any(Function)
    );
  });

  it('registers the socket before emitting acknowledged room operations', async () => {
    const savedMessage = message({ id: 'registered-message' });
    socketMock.ackResponses.set('send_message', {
      success: true,
      message: savedMessage,
    });

    await expect(sendMessage('hello', 'room-1')).resolves.toEqual(savedMessage);

    expect(socketMock.emit.mock.calls[0]).toEqual([
      'register',
      { clientId: 'client-uuid', browserInstanceId: 'client-uuid', username: undefined, clientAuthToken: undefined },
      expect.any(Function),
    ]);
    expect(socketMock.emit.mock.calls[1]).toEqual([
      'send_message',
      {
        content: 'hello',
        roomId: 'room-1',
        messageType: 'text',
        username: undefined,
        avatar: undefined,
        replyToMessageId: undefined,
        clientMessageId: undefined,
      },
      expect.any(Function),
    ]);
  });

  it('does not emit the room operation when registration fails', async () => {
    socketMock.ackResponses.set('register', {
      success: false,
      error: 'register failed',
    });

    await expect(sendMessage('hello', 'room-1')).rejects.toThrow('register failed');

    expect(socketMock.emit).toHaveBeenCalledTimes(3);
    expect(socketMock.emit).toHaveBeenCalledWith(
      'register',
      { clientId: 'client-uuid', browserInstanceId: 'client-uuid', username: undefined, clientAuthToken: undefined },
      expect.any(Function),
    );
    expect(socketMock.emit).not.toHaveBeenCalledWith(
      'send_message',
      expect.anything(),
      expect.any(Function),
    );
  });

  it('connects before registering when the socket is disconnected', async () => {
    socketMock.connected = false;
    socketMock.active = false;
    const savedMessage = message({ id: 'after-reconnect' });
    socketMock.ackResponses.set('send_message', {
      success: true,
      message: savedMessage,
    });

    await expect(sendMessage('hello', 'room-1')).resolves.toEqual(savedMessage);

    expect(socketMock.connect).toHaveBeenCalledTimes(1);
    expect(socketMock.emit.mock.calls[0]).toEqual([
      'register',
      { clientId: 'client-uuid', browserInstanceId: 'client-uuid', username: undefined, clientAuthToken: undefined },
      expect.any(Function),
    ]);
  });

  it('does not spend the registration acknowledgement budget while the transport is still connecting', async () => {
    vi.useFakeTimers();
    try {
      socketMock.connected = false;
      socketMock.active = true;

      let settled = false;
      const registration = ensureRegisteredSocket().finally(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(15001);
      expect(settled).toBe(false);
      expect(socketMock.connect).not.toHaveBeenCalled();
      expect(socketMock.emit).not.toHaveBeenCalledWith('register', expect.anything(), expect.any(Function));

      socketMock.connected = true;
      socketMock.id = 'socket-after-slow-connect';
      Array.from(socketMock.handlers.get('connect') || []).forEach(handler => handler());

      await expect(registration).resolves.toBeUndefined();
      expect(socketMock.emit).toHaveBeenCalledWith(
        'register',
        { clientId: 'client-uuid', browserInstanceId: 'client-uuid', username: undefined, clientAuthToken: undefined },
        expect.any(Function),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds a transport connection wait independently from registration acknowledgement time', async () => {
    vi.useFakeTimers();
    try {
      socketMock.connected = false;
      socketMock.active = true;

      const registration = ensureRegisteredSocket();
      const rejection = expect(registration).rejects.toThrow('Timed out while connecting to server');
      await vi.advanceTimersByTimeAsync(45000);
      await rejection;
      expect(socketMock.emit).not.toHaveBeenCalledWith('register', expect.anything(), expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the registration acknowledgement timeout after a transport is connected', async () => {
    vi.useFakeTimers();
    try {
      socketMock.emit.mockImplementation((event: string) => {
        expect(event).toBe('register');
        return socketMock;
      });

      const registration = ensureRegisteredSocket();
      const rejection = expect(registration).rejects.toThrow('Timed out while registering client');
      await vi.advanceTimersByTimeAsync(14999);
      expect(socketMock.emit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(socketMock.emit).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(15250);
      expect(socketMock.emit).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(15000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries registration when the socket disconnects before the register acknowledgement', async () => {
    const savedMessage = message({ id: 'after-register-retry' });
    let registerAttempts = 0;

    socketMock.emit
      .mockImplementationOnce((event: string) => {
        expect(event).toBe('register');
        registerAttempts += 1;
        socketMock.connected = false;
        socketMock.active = false;
        socketMock.id = 'socket-reconnected';
        Array.from(socketMock.handlers.get('disconnect') || []).forEach(handler => handler('transport close'));
        return socketMock;
      })
      .mockImplementationOnce((event: string, _payload?: unknown, callback?: (response: AckResponse) => void) => {
        expect(event).toBe('register');
        registerAttempts += 1;
        callback?.({ success: true });
        return socketMock;
      })
      .mockImplementationOnce((event: string, _payload?: unknown, callback?: (response: AckResponse) => void) => {
        expect(event).toBe('send_message');
        callback?.({ success: true, message: savedMessage });
        return socketMock;
      });

    await expect(sendMessage('hello', 'room-1')).resolves.toEqual(savedMessage);

    expect(registerAttempts).toBe(2);
    expect(socketMock.connect).toHaveBeenCalledTimes(1);
  });

  it('retries read-only workspace requests after a socket disconnect while waiting for acknowledgement', async () => {
    socketMock.emit
      .mockImplementationOnce((event: string, _payload?: unknown, callback?: (response: AckResponse) => void) => {
        expect(event).toBe('register');
        callback?.({ success: true });
        return socketMock;
      })
      .mockImplementationOnce((event: string) => {
        expect(event).toBe('list_code_workspace_entries');
        socketMock.connected = false;
        socketMock.active = false;
        socketMock.id = 'socket-reconnected';
        Array.from(socketMock.handlers.get('disconnect') || []).forEach(handler => handler('transport close'));
        return socketMock;
      })
      .mockImplementationOnce((event: string, _payload?: unknown, callback?: (response: AckResponse) => void) => {
        expect(event).toBe('register');
        callback?.({ success: true });
        return socketMock;
      })
      .mockImplementationOnce((event: string, _payload?: unknown, callback?: (response: AckResponse) => void) => {
        expect(event).toBe('list_code_workspace_entries');
        callback?.({
          success: true,
          entries: [{ path: 'src/App.tsx', name: 'App.tsx', type: 'file' }],
          truncated: false,
        });
        return socketMock;
      });

    await expect(requestCodeWorkspaceEntries('room-1')).resolves.toEqual({
      entries: [{ path: 'src/App.tsx', name: 'App.tsx', type: 'file' }],
      truncated: false,
    });

    const listCalls = socketMock.emit.mock.calls.filter(([event]) => event === 'list_code_workspace_entries');
    expect(listCalls).toHaveLength(2);
  });

  it('searches workspace entries through the socket request', async () => {
    socketMock.ackResponses.set('search_code_workspace_entries', {
      success: true,
      entries: [{ path: 'src/components/Composer.tsx', name: 'Composer.tsx', type: 'file' }],
      truncated: true,
    });

    await expect(requestCodeWorkspaceEntrySearch('room-1', '@cmp', 25)).resolves.toEqual({
      entries: [{ path: 'src/components/Composer.tsx', name: 'Composer.tsx', type: 'file' }],
      truncated: true,
    });

    expect(socketMock.emit).toHaveBeenCalledWith(
      'search_code_workspace_entries',
      { roomId: 'room-1', query: '@cmp', limit: 25 },
      expect.any(Function),
    );
  });

  it('loads workspace refs through the socket request', async () => {
    socketMock.ackResponses.set('list_code_workspace_refs', {
      success: true,
      refs: {
        available: true,
        headRef: 'feature/search',
        refs: [
          { name: 'main', kind: 'local' },
          { name: 'origin/main', kind: 'remote', remoteName: 'origin' },
        ],
      },
    });

    await expect(requestCodeWorkspaceRefs('room-1', { query: 'main', limit: 25 })).resolves.toEqual({
      available: true,
      headRef: 'feature/search',
      refs: [
        { name: 'main', kind: 'local' },
        { name: 'origin/main', kind: 'remote', remoteName: 'origin' },
      ],
    });

    expect(socketMock.emit).toHaveBeenCalledWith(
      'list_code_workspace_refs',
      { roomId: 'room-1', query: 'main', limit: 25 },
      expect.any(Function),
    );
  });

  it('allows workspace file preview resolution to wait up to ten minutes', async () => {
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    socketMock.ackResponses.set('resolve_code_workspace_file_preview', {
      success: true,
      preview: {
        kind: 'static-file',
        asset: { relativeUrl: '/api/code-agent/workspace-assets/token/index.html' },
      },
    });

    await expect(
      requestResolveCodeWorkspaceFilePreview('room-1', 'index.html', { startDevServer: true })
    ).resolves.toEqual({
      kind: 'static-file',
      asset: { relativeUrl: '/api/code-agent/workspace-assets/token/index.html' },
    });

    expect(socketMock.emit).toHaveBeenCalledWith(
      'resolve_code_workspace_file_preview',
      { roomId: 'room-1', path: 'index.html', startDevServer: true },
      expect.any(Function),
    );
    expect(setTimeoutSpy.mock.calls.map((call) => call[1])).toContain(600_000);
    setTimeoutSpy.mockRestore();
  });

  it('resolves workspace preview targets through the socket request', async () => {
    socketMock.ackResponses.set('resolve_code_workspace_preview_target', {
      success: true,
      target: {
        requestedUrl: 'http://localhost:5173/app',
        resolvedUrl: 'https://5173-sandbox.e2b.dev/app',
        resolutionKind: 'e2b-port-host',
      },
    });

    await expect(requestResolveCodeWorkspacePreviewTarget({
      roomId: 'room-1',
      target: { kind: 'environment-port', port: 5173, path: '/app' },
    })).resolves.toEqual({
      requestedUrl: 'http://localhost:5173/app',
      resolvedUrl: 'https://5173-sandbox.e2b.dev/app',
      resolutionKind: 'e2b-port-host',
    });

    expect(socketMock.emit).toHaveBeenCalledWith(
      'resolve_code_workspace_preview_target',
      {
        roomId: 'room-1',
        target: { kind: 'environment-port', port: 5173, path: '/app' },
      },
      expect.any(Function),
    );
  });

  it('includes the stored client auth token when registering the socket', async () => {
    localStorage.setItem('clientAuthToken', 'auth-token-1');
    const savedMessage = message({ id: 'registered-message' });
    socketMock.ackResponses.set('send_message', {
      success: true,
      message: savedMessage,
    });

    await expect(sendMessage('hello', 'room-1')).resolves.toEqual(savedMessage);

    expect(socketMock.emit.mock.calls[0]).toEqual([
      'register',
      { clientId: 'client-uuid', browserInstanceId: 'client-uuid', username: undefined, clientAuthToken: 'auth-token-1' },
      expect.any(Function),
    ]);
  });

  it('reuses registration for later operations on the same socket', async () => {
    const savedMessage = message({ id: 'first-operation' });
    socketMock.ackResponses.set('send_message', {
      success: true,
      message: savedMessage,
    });
    socketMock.ackResponses.set('get_saved_rooms', {
      success: true,
      rooms: [],
    });

    await sendMessage('hello', 'room-1');
    await getSavedRoomsFromServer();

    const registerCalls = socketMock.emit.mock.calls.filter(([event]) => event === 'register');
    expect(registerCalls).toHaveLength(1);
  });

  it('adopts the server nickname returned by register acknowledgements', async () => {
    const adopted = vi.fn();
    const unsubscribe = onUsernameAdopted(adopted);
    socketMock.ackResponses.set('register', {
      success: true,
      nickname: 'Server Ada',
    });
    socketMock.ackResponses.set('get_saved_rooms', {
      success: true,
      rooms: [],
    });

    try {
      await getSavedRoomsFromServer();
    } finally {
      unsubscribe();
    }

    expect(localStorage.getItem('roomtalk_username')).toBe('Server Ada');
    expect(adopted).toHaveBeenCalledWith('Server Ada');
  });

  it('returns the saved user message and AI message id from send_message_and_ask_ai', async () => {
    const savedMessage = message({ id: 'server-message-2', clientMessageId: 'client-message-2' });
    socketMock.ackResponses.set('send_message_and_ask_ai', {
      success: true,
      userMessage: savedMessage,
      aiMessageId: 'ai-message-1',
    });

    await expect(
      sendMessageAndAskAI({
        roomId: 'room-1',
        content: 'ask this',
        username: 'Ada',
        avatar: { text: 'A', color: '#123456' },
        replyToMessageId: 'reply-1',
        clientMessageId: 'client-message-2',
        systemPrompt: 'be concise',
        roleName: 'Assistant',
        model: 'model-a',
        maxContextMessages: 25,
      })
    ).resolves.toEqual({
      userMessage: savedMessage,
      aiMessageId: 'ai-message-1',
      aiStarted: true,
      aiError: undefined,
    });

    expect(socketMock.emit).toHaveBeenCalledWith(
      'send_message_and_ask_ai',
      {
        roomId: 'room-1',
        content: 'ask this',
        username: 'Ada',
        avatar: { text: 'A', color: '#123456' },
        replyToMessageId: 'reply-1',
        clientMessageId: 'client-message-2',
        systemPrompt: 'be concise',
        roleName: 'Assistant',
        model: 'model-a',
        maxContextMessages: 25,
      },
      expect.any(Function)
    );
  });

  it('resolves with the saved user message when AI startup fails after saving', async () => {
    const savedMessage = message({ id: 'server-message-2', clientMessageId: 'client-message-2' });
    socketMock.ackResponses.set('send_message_and_ask_ai', {
      success: true,
      userMessage: savedMessage,
      aiStarted: false,
      aiError: 'Unable to start a durable AI response',
    });

    await expect(
      sendMessageAndAskAI({
        roomId: 'room-1',
        content: 'ask this',
        clientMessageId: 'client-message-2',
      })
    ).resolves.toEqual({
      userMessage: savedMessage,
      aiMessageId: undefined,
      aiStarted: false,
      aiError: 'Unable to start a durable AI response',
    });
  });

  it('returns signed media download URLs from the media API', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      url: 'https://signed.example/media.webp',
      expiresAt: '2026-05-03T00:15:00.000Z',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(getMediaDownloadUrl({ roomId: 'room-1', assetId: 'asset-1' })).resolves.toEqual({
      url: 'https://signed.example/media.webp',
      expiresAt: '2026-05-03T00:15:00.000Z',
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/media/asset-1/download-url?roomId=room-1', { headers: { 'X-Client-Id': 'client-uuid' } });
  });

  it('appends the client auth token to signed media URL requests', async () => {
    setClientAuthToken('auth-token-1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      url: 'https://signed.example/media.webp',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(getMediaDownloadUrl({ roomId: 'room-1', assetId: 'asset-1' })).resolves.toEqual({
      url: 'https://signed.example/media.webp',
      expiresAt: undefined,
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/media/asset-1/download-url?roomId=room-1', { headers: { 'X-Client-Id': 'client-uuid', 'X-Client-Auth-Token': 'auth-token-1' } });
  });

  it('returns authenticated thumbnail URLs from the media API', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      url: 'https://signed.example/thumbnail.webp',
      expiresAt: '2026-05-03T11:15:00.000Z',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expect(getMediaThumbnailUrl({ roomId: 'room-1', assetId: 'asset-1' })).resolves.toEqual({
      url: 'https://signed.example/thumbnail.webp',
      expiresAt: '2026-05-03T11:15:00.000Z',
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/media/asset-1/thumbnail-url?roomId=room-1', {
      headers: { 'X-Client-Id': 'client-uuid' },
    });
  });

  it('loads, sets, and logs in with User ID password auth', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ clientId: 'client-uuid', hasPassword: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clientId: 'client-uuid', hasPassword: true, clientAuthToken: 'new-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clientId: 'client-other', hasPassword: true, clientAuthToken: 'login-token', nickname: 'Alice' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(getClientAuthStatus()).resolves.toEqual({ clientId: 'client-uuid', hasPassword: false });
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/client-auth/client-uuid/status', { cache: 'no-store' });

    setClientAuthToken('old-token');
    await expect(setClientPassword('password-1', 'current-password')).resolves.toEqual({ clientId: 'client-uuid', hasPassword: true });
    expect(localStorage.getItem('clientAuthToken')).toBe('new-token');
    const setPasswordRequest = fetchMock.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(setPasswordRequest.body as string)).toEqual({
      clientId: 'client-uuid',
      password: 'password-1',
      currentPassword: 'current-password',
      clientAuthToken: 'old-token',
    });

    const adopted = vi.fn();
    const unsubscribe = onUsernameAdopted(adopted);
    try {
      await expect(loginWithClientPassword('client-other', 'password-2')).resolves.toEqual({ clientId: 'client-other', hasPassword: true });
    } finally {
      unsubscribe();
    }
    expect(localStorage.getItem('clientId')).toBe('client-other');
    expect(localStorage.getItem('clientAuthToken')).toBe('login-token');
    expect(localStorage.getItem('roomtalk_username')).toBe('Alice');
    expect(adopted).toHaveBeenCalledWith('Alice');
    const loginRequest = fetchMock.mock.calls[2][1] as RequestInit;
    expect(JSON.parse(loginRequest.body as string)).toEqual({
      clientId: 'client-other',
      password: 'password-2',
    });
  });

  it('clears the cached username when User ID password login has no server nickname', async () => {
    localStorage.setItem('roomtalk_username', 'Stale Bob');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      clientId: 'client-other',
      hasPassword: true,
      clientAuthToken: 'login-token',
      nickname: null,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(loginWithClientPassword('client-other', 'password-2')).resolves.toEqual({ clientId: 'client-other', hasPassword: true });

    expect(localStorage.getItem('clientId')).toBe('client-other');
    expect(localStorage.getItem('clientAuthToken')).toBe('login-token');
    expect(localStorage.getItem('roomtalk_username')).toBeNull();
  });

  it('loads account status and adopts Google login responses', async () => {
    setClientAuthToken('old-token');
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        clientId: 'client-uuid',
        hasPassword: false,
        googleConfigured: true,
        account: null,
        roles: [],
        entitlement: null,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        clientId: 'client-google',
        hasPassword: false,
        clientAuthToken: 'google-token',
        nickname: 'Ada',
        account: {
          accountId: 'account-1',
          primaryClientId: 'client-google',
          provider: 'google',
          email: 'ada@example.com',
          emailVerified: true,
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        clientId: 'client-google',
        hasPassword: true,
        googleConfigured: true,
        account: {
          accountId: 'account-1',
          primaryClientId: 'client-google',
          provider: 'password',
          googleLinked: false,
        },
        roles: ['admin'],
        entitlement: null,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(getClientAccountStatus()).resolves.toEqual({
      clientId: 'client-uuid',
      hasPassword: false,
      googleConfigured: true,
      account: null,
      roles: [],
      entitlement: null,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/auth/account', { cache: 'no-store', headers: { 'X-Client-Id': 'client-uuid', 'X-Client-Auth-Token': 'old-token' } });

    await expect(loginWithGoogleCredential('google-credential')).resolves.toEqual({
      clientId: 'client-google',
      hasPassword: false,
      clientAuthToken: 'google-token',
      nickname: 'Ada',
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-google',
        provider: 'google',
        email: 'ada@example.com',
        emailVerified: true,
      },
    });
    const googleRequest = fetchMock.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(googleRequest.body as string)).toEqual({
      clientId: 'client-uuid',
      credential: 'google-credential',
      intent: 'sign_in',
      clientAuthToken: 'old-token',
    });
    expect(localStorage.getItem('clientId')).toBe('client-google');
    expect(localStorage.getItem('clientAuthToken')).toBe('google-token');
    expect(localStorage.getItem('roomtalk_username')).toBe('Ada');

    await expect(disconnectGoogleAccount()).resolves.toMatchObject({
      clientId: 'client-google',
      hasPassword: true,
      roles: ['admin'],
      account: { googleLinked: false },
    });
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/auth/google', {
      method: 'DELETE',
      headers: { 'X-Client-Id': 'client-google', 'X-Client-Auth-Token': 'google-token' },
    });
  });

  it('loads public authentication configuration without client credentials', async () => {
    setClientAuthToken('old-token');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ googleConfigured: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(getAuthConfig()).resolves.toEqual({ googleConfigured: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/config', { cache: 'no-store' });
  });

  it('treats unauthorized account status as signed out without hiding service failures', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'User ID password login is required' }), {
      status: 401,
    }));
    await expect(getClientAccountStatus()).resolves.toBeNull();

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Authentication service temporarily unavailable' }), {
      status: 503,
    }));
    await expect(getClientAccountStatus()).rejects.toThrow('Authentication service temporarily unavailable');
  });

  it('passes a voice draft ID to the completion request after the audio PUT', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ assetId: 'clip-id', uploadUrl: '/api/media/local-objects/clip', objectKey: 'audio/clip' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(message({ clientMessageId: 'voice-id', messageType: 'media' })));
    await uploadMediaMessage({
      file: new Blob(['audio'], { type: 'audio/mp4' }),
      roomId: 'room-1', kind: 'audio', clientMessageId: 'voice-id', durationMs: 3500,
    });
    expect(fetchMock.mock.calls[2][0]).toBe('/api/media/uploads/clip-id/complete');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({
      clientMessageId: 'voice-id', roomId: 'room-1', kind: 'audio', durationMs: 3500,
    });
  });

  it('uploads media objects through relative local media URLs', async () => {
    const onUploadAllocated = vi.fn();
    const savedMessage = message({
      id: 'media-message-1',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'asset-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 11,
      },
    });

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        assetId: 'asset-1',
        uploadUrl: '/api/media/local-objects/local-key',
        objectKey: 'rooms/room-1/media/image/asset-1',
        expiresAt: '2026-05-03T00:15:00.000Z',
      }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(savedMessage), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(uploadMediaMessage({
      file: new Blob(['image-bytes'], { type: 'image/webp' }),
      roomId: 'room-1',
      kind: 'image',
      mimeType: 'image/webp',
      onUploadAllocated,
    })).resolves.toEqual(savedMessage);

    expect(onUploadAllocated).toHaveBeenCalledWith({
      assetId: 'asset-1',
      objectKey: 'rooms/room-1/media/image/asset-1',
      roomId: 'room-1',
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 11,
      filename: undefined,
    });
    expect(onUploadAllocated.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[1]);
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/media/local-objects/local-key', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: expect.any(Blob),
    });
  });

  it.each([
    { failure: 'explicit restart', code: 'MEDIA_UPLOAD_RESTART_REQUIRED', restart: true },
    { failure: 'unknown server code', code: 'OTHER_ERROR', restart: false },
    { failure: 'expiry text alone', code: undefined, restart: false },
    { failure: 'lost response', code: null, restart: false },
  ])('retries a registered file only on request after a failed completion ($failure)', async ({ code, restart }) => {
    const put = vi.fn();
    vi.stubGlobal('XMLHttpRequest', class {
      upload = {};
      status = 204;
      onload?: () => void;
      open = vi.fn();
      setRequestHeader = vi.fn();
      send(file: File) {
        put(file);
        this.onload?.();
      }
    });
    const allocate = (assetId: string) => Response.json({
      assetId, uploadUrl: `/upload/${assetId}`, objectKey: `files/${assetId}`,
    }, { status: 201 });
    const clientMessageId = 'file-retry';
    const file = new File(['report'], 'report.pdf', { type: 'application/pdf' });
    registerMediaUploadTask({
      clientMessageId, roomId: 'room-1', kind: 'file', file, mimeType: file.type, filename: file.name,
    });
    fetchMock.mockResolvedValueOnce(allocate('first'));
    if (code === null) fetchMock.mockRejectedValueOnce(new TypeError('Network error'));
    else fetchMock.mockResolvedValueOnce(Response.json({ error: 'Upload expired', code }, { status: 410 }));

    await expect(completeRegisteredMediaUpload(clientMessageId)).rejects.toThrow(code === null ? 'Network error' : 'Upload expired');
    expect(hasRegisteredMediaUpload(clientMessageId)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(1);

    if (restart) fetchMock.mockResolvedValueOnce(allocate('second'));
    const saved = message({ clientMessageId, messageType: 'media' });
    fetchMock.mockResolvedValueOnce(Response.json(saved, { status: 201 }));
    const retried = await retryRegisteredMediaUpload(clientMessageId);

    const assetId = restart ? 'second' : 'first';
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      '/api/media/uploads', '/api/media/uploads/first/complete',
      ...(restart ? ['/api/media/uploads'] : []), `/api/media/uploads/${assetId}/complete`,
    ]);
    expect(put).toHaveBeenCalledTimes(restart ? 2 : 1);
    for (const [body] of put.mock.calls) expect(body).toBe(file);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).clientMessageId).toBe(clientMessageId);
    expect(JSON.parse(fetchMock.mock.lastCall?.[1].body)).toMatchObject({ clientMessageId, objectKey: `files/${assetId}` });
    expect(retried).toEqual(saved);
    expect(hasRegisteredMediaUpload(clientMessageId)).toBe(false);
  });

  it('reports object upload progress and completes after the XHR upload', async () => {
    const progress = vi.fn();
    const savedMessage = message({ id: 'media-progress-1', messageType: 'media', content: '' });
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        assetId: 'asset-progress-1',
        uploadUrl: '/api/media/local-objects/progress-key',
        objectKey: 'rooms/room-1/media/file/asset-progress-1',
      }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(savedMessage), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }));

    class ProgressXMLHttpRequest {
      upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
      status = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open = vi.fn();
      setRequestHeader = vi.fn();
      abort = vi.fn(() => this.onabort?.());
      send = vi.fn(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
        this.status = 204;
        this.onload?.();
      });
    }
    vi.stubGlobal('XMLHttpRequest', ProgressXMLHttpRequest);

    await expect(uploadMediaMessage({
      file: new Blob(['0123456789'], { type: 'text/plain' }),
      roomId: 'room-1',
      kind: 'file',
      filename: 'progress.txt',
      onUploadProgress: progress,
    })).resolves.toEqual(savedMessage);

    expect(progress).toHaveBeenNthCalledWith(1, 50);
    expect(progress).toHaveBeenLastCalledWith(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts during upload creation without starting the object PUT or completion request', async () => {
    const send = vi.fn();
    class AbortXMLHttpRequest {
      upload = { onprogress: null };
      open = vi.fn();
      setRequestHeader = vi.fn();
      send = send;
      abort = vi.fn();
    }
    vi.stubGlobal('XMLHttpRequest', AbortXMLHttpRequest);
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const controller = new AbortController();

    const uploadPromise = uploadMediaMessage({
      file: new Blob(['cancel me'], { type: 'text/plain' }),
      roomId: 'room-1',
      kind: 'file',
      filename: 'cancel.txt',
      signal: controller.signal,
      onUploadProgress: vi.fn(),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    controller.abort();

    await expect(uploadPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a signal that becomes aborted before the object PUT is opened', async () => {
    const xhrConstructed = vi.fn();
    class UnexpectedXMLHttpRequest {
      constructor() {
        xhrConstructed();
      }
    }
    vi.stubGlobal('XMLHttpRequest', UnexpectedXMLHttpRequest);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      assetId: 'asset-cancelled-before-put',
      uploadUrl: '/api/media/local-objects/cancelled-before-put',
      objectKey: 'rooms/room-1/media/file/asset-cancelled-before-put',
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }));

    let abortedReads = 0;
    const stagedSignal = {
      get aborted() {
        abortedReads += 1;
        return abortedReads >= 2;
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as AbortSignal;

    await expect(uploadMediaMessage({
      file: new Blob(['cancel before PUT'], { type: 'text/plain' }),
      roomId: 'room-1',
      kind: 'file',
      filename: 'cancel-before-put.txt',
      signal: stagedSignal,
      onUploadProgress: vi.fn(),
    })).rejects.toMatchObject({ name: 'AbortError' });

    expect(xhrConstructed).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('includes the client auth token when creating and completing media uploads', async () => {
    setClientAuthToken('auth-token-1');
    const savedMessage = message({
      id: 'media-message-1',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'asset-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 11,
      },
    });

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        assetId: 'asset-1',
        uploadUrl: '/api/media/local-objects/local-key',
        objectKey: 'rooms/room-1/media/image/asset-1',
        expiresAt: '2026-05-03T00:15:00.000Z',
      }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(savedMessage), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(uploadMediaMessage({
      file: new Blob(['image-bytes'], { type: 'image/webp' }),
      roomId: 'room-1',
      kind: 'image',
      mimeType: 'image/webp',
    })).resolves.toEqual(savedMessage);

    const createRequest = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(createRequest.body as string)).toEqual({
      clientId: 'client-uuid',
      roomId: 'room-1',
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 11,
      clientAuthToken: 'auth-token-1',
    });
    const completeRequest = fetchMock.mock.calls[2][1] as RequestInit;
    expect(JSON.parse(completeRequest.body as string)).toMatchObject({
      clientId: 'client-uuid',
      roomId: 'room-1',
      clientAuthToken: 'auth-token-1',
    });
  });

  it('sends filenames when uploading generic file messages', async () => {
    const savedMessage = message({
      id: 'file-message-1',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'asset-file-1',
        kind: 'file',
        mimeType: 'text/markdown',
        byteSize: 7,
        filename: 'notes.md',
      },
    });

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        assetId: 'asset-file-1',
        uploadUrl: '/api/media/local-objects/file-key',
        objectKey: 'rooms/room-1/media/file/asset-file-1',
        expiresAt: '2026-05-03T00:15:00.000Z',
      }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(savedMessage), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }));

    const file = new Blob(['# notes'], { type: 'text/markdown' });
    await expect(uploadMediaMessage({
      file,
      roomId: 'room-1',
      kind: 'file',
      mimeType: 'text/markdown',
      filename: 'notes.md',
    })).resolves.toEqual(savedMessage);

    const createRequest = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(createRequest.body as string)).toMatchObject({
      clientId: 'client-uuid',
      roomId: 'room-1',
      kind: 'file',
      mimeType: 'text/markdown',
      byteSize: 7,
      filename: 'notes.md',
    });
    const completeRequest = fetchMock.mock.calls[2][1] as RequestInit;
    expect(JSON.parse(completeRequest.body as string)).toMatchObject({
      clientId: 'client-uuid',
      roomId: 'room-1',
      kind: 'file',
      mimeType: 'text/markdown',
      byteSize: 7,
      objectKey: 'rooms/room-1/media/file/asset-file-1',
      filename: 'notes.md',
    });
  });

  it('returns room media history and normalizes local media URLs', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      roomId: 'room-1',
      items: [{
        assetId: 'asset-1',
        messageId: 'message-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        createdAt: '2026-06-01T00:00:00.000Z',
        url: '/api/media/local-objects/local-key',
      }],
      hasMore: true,
      nextCursor: 'cursor-1',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(getRoomMediaHistory({ roomId: 'room-1', before: 'cursor-0', limit: 24, kind: 'video' })).resolves.toEqual({
      roomId: 'room-1',
      items: [{
        assetId: 'asset-1',
        messageId: 'message-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        createdAt: '2026-06-01T00:00:00.000Z',
        url: '/api/media/local-objects/local-key',
      }],
      hasMore: true,
      nextCursor: 'cursor-1',
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room-1/media-history?before=cursor-0&limit=24&kind=video', { headers: { 'X-Client-Id': 'client-uuid' } });
  });

  it('requests an anchored media window and follows the newer cursor', async () => {
    const page = { roomId: 'room-1', items: [], hasMore: false, newerCursor: 'next+page' };
    fetchMock.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json({ ...page, newerCursor: null }));
    const first = await getRoomMediaHistory({ roomId: 'room-1', around: 'asset-1', limit: 36 });
    await getRoomMediaHistory({ roomId: 'room-1', after: first.newerCursor, limit: 36 });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/rooms/room-1/media-history?around=asset-1&limit=36',
      '/api/rooms/room-1/media-history?after=next%2Bpage&limit=36',
    ]);
  });

  it('appends the client auth token to media history requests', async () => {
    setClientAuthToken('auth-token-1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      roomId: 'room-1',
      items: [],
      hasMore: false,
      nextCursor: null,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(getRoomMediaHistory({ roomId: 'room-1' })).resolves.toEqual({
      roomId: 'room-1',
      items: [],
      hasMore: false,
      nextCursor: null,
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room-1/media-history', { headers: { 'X-Client-Id': 'client-uuid', 'X-Client-Auth-Token': 'auth-token-1' } });
  });

  it('loads and requests audio transcriptions with client auth', async () => {
    setClientAuthToken('auth-token-1');
    const transcription = {
      assetId: 'audio-asset-1',
      roomId: 'room-1',
      messageId: 'message-1',
      status: 'completed',
      transcript: 'hello',
      languageCode: 'en',
      updatedAt: '2026-05-03T10:16:00.000Z',
      completedAt: '2026-05-03T10:16:00.000Z',
    };
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify(transcription), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...transcription, status: 'processing', transcript: undefined }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(getAudioTranscription({ roomId: 'room-1', messageId: 'message-1' })).resolves.toEqual(transcription);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/rooms/room-1/messages/message-1/audio-transcription',
      { cache: 'no-store', headers: { 'X-Client-Id': 'client-uuid', 'X-Client-Auth-Token': 'auth-token-1' } },
    );

    await expect(requestAudioTranscription({ roomId: 'room-1', messageId: 'message-1' })).resolves.toMatchObject({
      assetId: 'audio-asset-1',
      status: 'processing',
    });
    const request = fetchMock.mock.calls[1][1] as RequestInit;
    expect(fetchMock.mock.calls[1][0]).toBe('/api/rooms/room-1/messages/message-1/audio-transcription');
    expect(request.method).toBe('POST');
    expect(JSON.parse(request.body as string)).toEqual({
      clientId: 'client-uuid',
      clientAuthToken: 'auth-token-1',
    });
  });

  it('returns saved rooms from get_saved_rooms acknowledgements', async () => {
    const savedRooms = [room()];
    socketMock.ackResponses.set('get_saved_rooms', {
      success: true,
      rooms: savedRooms,
    });

    await expect(getSavedRoomsFromServer()).resolves.toEqual(savedRooms);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'get_saved_rooms',
      {},
      expect.any(Function)
    );
  });

  it('loads the owned room list through a registration-aware acknowledgement', async () => {
    const ownedRooms = [room()];
    socketMock.ackResponses.set('get_rooms', {
      success: true,
      rooms: ownedRooms,
    });

    await expect(getRoomsFromServer()).resolves.toEqual(ownedRooms);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'get_rooms',
      {},
      expect.any(Function),
    );
  });

  it('saves rooms through save_room acknowledgements', async () => {
    const savedRoom = room({ id: 'room-2', name: 'Saved Room' });
    socketMock.ackResponses.set('save_room', {
      success: true,
      room: savedRoom,
    });

    await expect(saveRoomToServer('room-2')).resolves.toEqual(savedRoom);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'save_room',
      { roomId: 'room-2' },
      expect.any(Function)
    );
  });

  it('removes saved rooms through unsave_room acknowledgements', async () => {
    socketMock.ackResponses.set('unsave_room', {
      success: true,
    });

    await expect(unsaveRoomFromServer('room-2')).resolves.toBeUndefined();

    expect(socketMock.emit).toHaveBeenCalledWith(
      'unsave_room',
      { roomId: 'room-2' },
      expect.any(Function)
    );
  });

  it('returns online members from get_room_members acknowledgements', async () => {
    const members = [
      { clientId: 'client-uuid', nickname: 'Ada' },
      { clientId: 'client-2', nickname: 'Grace' },
    ];
    socketMock.ackResponses.set('get_room_members', {
      success: true,
      members,
    });

    await expect(getRoomMembers('room-1')).resolves.toEqual(members);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'get_room_members',
      { roomId: 'room-1' },
      expect.any(Function)
    );
  });

  it('returns persistent role members from get_room_role_members acknowledgements', async () => {
    const members = [
      { roomId: 'room-1', clientId: 'client-uuid', role: 'owner', joinedAt: '2026-05-03T10:00:00.000Z', nickname: 'Ada' },
      { roomId: 'room-1', clientId: 'client-2', role: 'member', joinedAt: '2026-05-03T10:01:00.000Z', nickname: 'Grace' },
    ];
    socketMock.ackResponses.set('get_room_role_members', {
      success: true,
      members,
    });

    await expect(getRoomRoleMembers('room-1')).resolves.toEqual(members);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'get_room_role_members',
      { roomId: 'room-1' },
      expect.any(Function)
    );
  });

  it('removes persistent room members through remove_room_member acknowledgements', async () => {
    socketMock.ackResponses.set('remove_room_member', {
      success: true,
    });

    await expect(removeRoomMember('room-1', 'client-2')).resolves.toBeUndefined();

    expect(socketMock.emit).toHaveBeenCalledWith(
      'remove_room_member',
      { roomId: 'room-1', targetClientId: 'client-2' },
      expect.any(Function)
    );
  });

  it('emits set_username when a username is set while connected', async () => {
    setUsername('Ada');

    await vi.waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith('set_username', 'Ada');
    });
  });

  it('does not overwrite a server nickname with a generated name waiting for registration', async () => {
    socketMock.ackResponses.set('register', { success: true, nickname: 'City' });
    setUsername('Generated', 'initialize');
    await ensureRegisteredSocket();
    expect(localStorage.getItem('roomtalk_username')).toBe('City');
    expect(socketMock.emit).not.toHaveBeenCalledWith('set_username', 'Generated');
  });

  it('does not resend the generated name when registration already stored it', async () => {
    socketMock.ackResponses.set('register', { success: true, nickname: 'Generated' });
    setUsername('Generated', 'initialize');
    await ensureRegisteredSocket();
    expect(socketMock.emit).not.toHaveBeenCalledWith('set_username', 'Generated');
  });

  it('keeps an explicit save made during registration when the previous name arrives', async () => {
    socketMock.ackResponses.set('register', { success: true, nickname: 'River' });
    localStorage.setItem('roomtalk_username', 'North');
    setUsername('North');
    await ensureRegisteredSocket();
    expect(localStorage.getItem('roomtalk_username')).toBe('North');
    expect(socketMock.emit.mock.calls.filter(([event]) => event === 'set_username')).toEqual([['set_username', 'North']]);
  });

  it('uses only the latest saved name on reconnect and then accepts later changes from another device', async () => {
    socketMock.disconnect();
    setUsername('North');
    setUsername('East');
    socketMock.ackResponses.set('register', { success: true, nickname: 'River' });
    socketMock.connect();
    await ensureRegisteredSocket();
    expect(socketMock.emit.mock.calls.filter(([event]) => event === 'set_username')).toEqual([['set_username', 'East']]);
    socketMock.disconnect();
    socketMock.ackResponses.set('register', { success: true, nickname: 'West' });
    socketMock.connect();
    await ensureRegisteredSocket();
    expect(localStorage.getItem('roomtalk_username')).toBe('West');
    expect(socketMock.emit.mock.calls.filter(([event]) => event === 'set_username')).toHaveLength(1);
  });

  it('rejoins the active room through ensureRoomJoined', async () => {
    const joinedRoom = room();
    socketMock.ackResponses.set('join_room', {
      success: true,
      room: joinedRoom,
      memberCount: 3,
    });

    await expect(ensureRoomJoined(joinedRoom.id)).resolves.toEqual({
      room: joinedRoom,
      permissions: undefined,
      memberCount: 3,
    });
    expect(getRoomMemberCount(joinedRoom.id)).toBe(3);

    expect(socketMock.emit).toHaveBeenCalledWith(
      'join_room',
      { roomId: joinedRoom.id, password: undefined },
      expect.any(Function)
    );
  });

  it('reuses the active room password after a socket replacement', async () => {
    const joinedRoom = room();
    socketMock.ackResponses.set('join_room', {
      success: true,
      room: joinedRoom,
      memberCount: 3,
    });

    await joinRoom(joinedRoom.id, 'secret');
    socketMock.emit.mockClear();

    socketMock.connected = false;
    Array.from(socketMock.handlers.get('disconnect') || []).forEach(handler => handler('transport close'));
    socketMock.id = 'socket-reconnected-with-password';
    socketMock.connected = true;
    socketMock.active = true;
    Array.from(socketMock.handlers.get('connect') || []).forEach(handler => handler());

    await vi.waitFor(() => {
      expect(socketMock.emit).toHaveBeenCalledWith(
        'join_room',
        { roomId: joinedRoom.id, password: 'secret' },
        expect.any(Function)
      );
    });
  });

  it('supersedes an older room target without issuing a repair join', async () => {
    const { joins, leaves } = deferRoomJoinAcknowledgements();
    const roomA = room({ id: 'room-a', name: 'Room A' });
    const roomB = room({ id: 'room-b', name: 'Room B' });

    const joinA = joinRoom(roomA.id, 'a-secret');
    await vi.waitFor(() => expect(joins).toHaveLength(1));
    const joinB = joinRoom(roomB.id, 'b-secret');
    await expect(joinA).rejects.toThrow('superseded');
    await vi.waitFor(() => expect(joins).toHaveLength(2));

    joins[1].acknowledge({ success: true, room: roomB, memberCount: 2 });
    await expect(joinB).resolves.toMatchObject({ room: roomB });
    joins[0].acknowledge({ success: true, room: roomA, memberCount: 1 });

    await vi.waitFor(() => expect(leaves).toEqual([roomA.id]));
    expect(joins).toHaveLength(2);
    expect(getRoomMemberCount(roomB.id)).toBe(2);
  });

  it('cleans up a late successful join after the room was left', async () => {
    const { joins, leaves } = deferRoomJoinAcknowledgements();
    const roomA = room({ id: 'room-a', name: 'Room A' });

    const pendingJoin = joinRoom(roomA.id);
    await vi.waitFor(() => expect(joins).toHaveLength(1));
    leaveRoom(roomA.id);
    await expect(pendingJoin).rejects.toThrow('superseded');
    expect(leaves).toEqual([roomA.id]);

    joins[0].acknowledge({ success: true, room: roomA });
    await vi.waitFor(() => expect(leaves).toEqual([roomA.id, roomA.id]));
  });
});
