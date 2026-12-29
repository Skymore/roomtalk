// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { MessagePage } from './MessagePage';
import { Room, RoomPermissions } from '../utils/types';
import { RoomSessionProtocolError } from '../utils/roomSessionController';
import { saveCurrentRoomPermissions } from '../utils/appPersistence';

const roomSessionMock = vi.hoisted(() => {
  type Result = { room?: Room; permissions?: RoomPermissions; memberCount?: number };
  type Snapshot = {
    phase: 'idle' | 'connecting' | 'registering' | 'joining' | 'ready' | 'retrying' | 'unavailable';
    roomId: string | null;
    socketId: string | null;
    sessionEpoch: number;
    messageSyncRequestId: number;
    result: Result | null;
    source: string | null;
    attempt: number;
    error: Error | null;
  };
  const idleSnapshot = (): Snapshot => ({
    phase: 'idle',
    roomId: null,
    socketId: 'socket-1',
    sessionEpoch: 0,
    messageSyncRequestId: 0,
    result: null,
    source: null,
    attempt: 0,
    error: null,
  });
  let snapshot = idleSnapshot();
  let operationVersion = 0;
  let inFlight: { roomId: string; promise: Promise<Result> } | null = null;
  let performJoin: (roomId: string, password?: string) => Promise<Result> = async () => ({});
  const listeners = new Set<() => void>();
  const publish = (update: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...update };
    listeners.forEach(listener => listener());
  };
  const superseded = () => {
    const error = new Error('Room session request was superseded');
    error.name = 'RoomSessionSupersededError';
    return error;
  };

  const selectRoom = vi.fn((input: { roomId: string; password?: string; source?: string }) => {
    if (snapshot.phase === 'ready' && snapshot.roomId === input.roomId && snapshot.result) {
      return Promise.resolve(snapshot.result);
    }
    if (inFlight?.roomId === input.roomId) return inFlight.promise;

    const version = ++operationVersion;
    const roomChanged = snapshot.roomId !== input.roomId;
    publish({
      phase: 'joining',
      roomId: input.roomId,
      sessionEpoch: snapshot.sessionEpoch + (roomChanged ? 1 : 0),
      result: roomChanged ? null : snapshot.result,
      source: input.source || 'manual',
      error: null,
    });
    let promise: Promise<Result>;
    promise = Promise.resolve()
      .then(() => performJoin(input.roomId, input.password))
      .then(result => {
        if (version !== operationVersion || snapshot.roomId !== input.roomId) throw superseded();
        publish({
          phase: 'ready',
          result,
          messageSyncRequestId: snapshot.messageSyncRequestId + 1,
          error: null,
        });
        return result;
      })
      .catch(error => {
        if (version === operationVersion && snapshot.roomId === input.roomId && error?.name !== 'RoomSessionSupersededError') {
          publish({ phase: 'unavailable', error: error instanceof Error ? error : new Error(String(error)) });
        }
        throw error;
      })
      .finally(() => {
        if (inFlight?.promise === promise) inFlight = null;
      });
    inFlight = { roomId: input.roomId, promise };
    return promise;
  });

  const controller = {
    selectRoom,
    ensureRoom: vi.fn((roomId: string, source = 'retry') => selectRoom({ roomId, source })),
    resume: vi.fn((source: string) => {
      if (!snapshot.roomId) return Promise.resolve(null);
      if (snapshot.phase === 'ready' && snapshot.result) {
        publish({ source, messageSyncRequestId: snapshot.messageSyncRequestId + 1 });
        return Promise.resolve(snapshot.result);
      }
      return selectRoom({ roomId: snapshot.roomId, source });
    }),
    leaveRoom: vi.fn((roomId: string) => {
      if (snapshot.roomId !== roomId) return;
      operationVersion += 1;
      inFlight = null;
      publish({
        phase: 'idle',
        roomId: null,
        result: null,
        source: 'manual',
        sessionEpoch: snapshot.sessionEpoch + 1,
        error: null,
      });
    }),
    isReady: vi.fn((roomId: string) => snapshot.roomId === roomId && snapshot.phase === 'ready'),
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    disconnect: () => {
      if (!snapshot.roomId) return;
      operationVersion += 1;
      inFlight = null;
      publish({ phase: 'retrying', socketId: null, source: 'socket-disconnect', error: null });
    },
    reconnect: () => {
      if (!snapshot.roomId) return;
      const roomId = snapshot.roomId;
      publish({
        phase: 'registering',
        socketId: 'socket-reconnected',
        sessionEpoch: snapshot.sessionEpoch + 1,
        source: 'socket-connect',
        error: null,
      });
      void selectRoom({ roomId, source: 'socket-connect' });
    },
    fail: (error: Error, source = 'socket-connect') => publish({ phase: 'unavailable', source, error }),
    reset: () => {
      operationVersion += 1;
      inFlight = null;
      snapshot = idleSnapshot();
      listeners.forEach(listener => listener());
    },
    setJoinImplementation: (implementation: typeof performJoin) => {
      performJoin = implementation;
    },
  };
  return controller;
});

const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();

  const socket = {
    handlers,
    id: 'socket-1',
    connected: true,
    active: true,
    on: vi.fn((event: string, handler: (...args: any[]) => void) => {
      const eventHandlers = handlers.get(event) || new Set();
      eventHandlers.add(handler);
      handlers.set(event, eventHandlers);
      return socket;
    }),
    off: vi.fn((event: string, handler: (...args: any[]) => void) => {
      handlers.get(event)?.delete(handler);
      return socket;
    }),
    emit: vi.fn(),
    trigger: (event: string, ...args: any[]) => {
      if (event === 'disconnect') {
        socket.connected = false;
        socket.active = true;
      }
      if (event === 'connect') {
        socket.connected = true;
        socket.active = true;
        socket.id = 'socket-reconnected';
      }
      handlers.get(event)?.forEach(handler => handler(...args));
      if (event === 'disconnect') roomSessionMock.disconnect();
      if (event === 'connect') roomSessionMock.reconnect();
    },
    reset: () => {
      handlers.clear();
      socket.id = 'socket-1';
      socket.connected = true;
      socket.active = true;
      socket.emit.mockImplementation(() => socket);
    },
  };

  return socket;
});

const socketApiMock = vi.hoisted(() => ({
  joinRoom: vi.fn(),
  leaveRoom: vi.fn(),
  getRoomById: vi.fn(),
  getRoomMemberCount: vi.fn(),
  onRoomMemberChange: vi.fn(),
  onUsernameAdopted: vi.fn(),
  setUsername: vi.fn(),
  renameRoom: vi.fn(),
  saveRoomToServer: vi.fn(),
  unsaveRoomFromServer: vi.fn(),
  getRoomsFromServer: vi.fn(),
  getSavedRoomsFromServer: vi.fn(),
  getRoomPermissions: vi.fn(),
  clearRoomMessages: vi.fn(),
  requestInputCodeWorkspaceTerminalSession: vi.fn().mockResolvedValue(undefined),
}));

const messageCacheMock = vi.hoisted(() => ({
  deleteCachedRoomMessageWindow: vi.fn().mockResolvedValue(undefined),
  invalidateCachedRoomMessageWindow: vi.fn().mockResolvedValue(undefined),
  reactivateCachedRoomMessageWindow: vi.fn(),
}));

vi.mock('../utils/socket', () => ({
  socket: socketMock,
  roomSessionController: roomSessionMock,
  clientId: 'client-1',
  ...socketApiMock,
}));

vi.mock('../utils/messageHistoryCache', () => messageCacheMock);
vi.mock('../utils/features', async () => {
  const features = await vi.importActual<typeof import('../utils/features')>('../utils/features');
  return { ...features, fetchFeatureFlags: async () => features.FALLBACK_FEATURE_FLAGS };
});

vi.mock('@heroui/use-theme', () => ({
  useTheme: () => ({ theme: 'light', setTheme: vi.fn() }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

const sharedInput = { shared: true, isCurrent: vi.fn(() => true), clear: vi.fn(), reportError: vi.fn() };
vi.mock('../components/RoomList', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    RoomList: ({ rooms, onRoomSelect, onRoomSelectById, onModalTaskStart }: {
      rooms: Room[];
      onRoomSelect: (room: Room) => void;
      onRoomSelectById: (roomId: string, input?: typeof sharedInput) => void;
      onModalTaskStart?: () => void;
    }) => React.createElement(
      'div',
      { 'data-testid': 'room-list', 'data-room-ids': rooms.map(room => room.id).join(',') },
      React.createElement('button', {
        'data-testid': 'select-room-1',
        onClick: () => onRoomSelect({
          id: 'room-1',
          name: 'Room 1',
          description: '',
          createdAt: '2026-05-03T00:00:00.000Z',
          creatorId: 'client-1',
        }),
      }),
      React.createElement('button', {
        'data-testid': 'select-room-2',
        onClick: () => onRoomSelect({
          id: 'room-2',
          name: 'Room 2',
          description: '',
          createdAt: '2026-05-03T00:00:00.000Z',
          creatorId: 'client-1',
        }),
      }),
      React.createElement('button', {
        'data-testid': 'select-missing-room',
        onClick: () => onRoomSelectById('missing-room'),
      }),
      React.createElement('button', {
        'data-testid': 'lookup-room-a',
        onClick: () => onRoomSelectById('lookup-room-a'),
      }),
      React.createElement('button', {
        'data-testid': 'lookup-room-b',
        onClick: () => onRoomSelectById('lookup-room-b'),
      }),
      React.createElement('button', {
        'data-testid': 'paste-room-link',
        onClick: () => onRoomSelectById('lookup-room-a', sharedInput),
      }),
      React.createElement('button', {
        'data-testid': 'open-room-task',
        onClick: onModalTaskStart,
      }),
    ),
  };
});

vi.mock('../components/SavedRoomList', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    SavedRoomList: ({ rooms }: { rooms: Room[] }) => React.createElement('div', {
      'data-testid': 'saved-room-list',
      'data-room-ids': rooms.map(room => room.id).join(','),
    }),
  };
});

vi.mock('../components/SettingsView', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    SettingsView: ({ username, handleSaveUsername }: { username: string; handleSaveUsername: (name: string) => void }) =>
      React.createElement('button', {
        'data-testid': 'settings-view',
        onClick: () => handleSaveUsername('North'),
      }, username),
  };
});

vi.mock('../components/PersonalAgentView', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return { PersonalAgentView: ({ selectedRoomId, conversation, onRoomSelect }: {
    selectedRoomId?: string; conversation?: unknown; onRoomSelect: (room: Room) => void;
  }) => React.createElement('div', {
    'data-testid': 'personal-agent-view',
    'data-selected-room-id': selectedRoomId,
    'data-conversation-ready': String(Boolean(conversation)),
  }, React.createElement('button', {
    'data-testid': 'select-personal-side',
    onClick: () => onRoomSelect(room({ id: 'personal-side', personalAgentOwnerId: 'client-1' })),
  })) };
});

vi.mock('../components/PersonalAgentNotificationTarget', () => ({
  PersonalAgentNotificationTarget: ({ notificationId, onConsumed, onClose }: {
    notificationId: string; onConsumed: () => void; onClose: () => void;
  }) => <div role="dialog">
    <button onClick={onConsumed}>{notificationId}</button>
    <button onClick={onClose}>dismiss update</button>
  </div>,
}));

vi.mock('../components/RoomJoinModal', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    RoomJoinModal: ({ roomToJoin, requiresPassword, passwordRejected, handleConfirmJoin }: {
      roomToJoin: Room;
      requiresPassword: boolean;
      passwordRejected?: boolean;
      handleConfirmJoin: (confirmed: boolean, password?: string) => void;
    }) => React.createElement(
      'div',
      { 'data-testid': 'room-join-modal', 'data-room-id': roomToJoin.id, 'data-password': String(requiresPassword), 'data-rejected': String(!!passwordRejected) },
      React.createElement('button', {
        'data-testid': 'confirm-join',
        onClick: () => handleConfirmJoin(true, requiresPassword ? 'secret' : undefined),
      }),
      React.createElement('button', {
        'data-testid': 'cancel-join',
        onClick: () => handleConfirmJoin(false),
      }),
    ),
  };
});

vi.mock('../components/BottomNav', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return { BottomNav: ({setView}:{setView:(view:string)=>void}) => React.createElement('nav', { 'data-testid': 'bottom-nav' },
    React.createElement('button',{'data-testid':'go-to-settings',onClick:()=>setView('settings')})) };
});

vi.mock('../components/DesktopSidebar', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    DesktopSidebar: ({ rooms, savedRooms, onRoomSelect }: {
      rooms: Room[];
      savedRooms: Room[];
      onRoomSelect?: (room: Room) => void;
    }) => React.createElement(
      'aside',
      {
        'data-testid': 'desktop-sidebar',
        'data-room-ids': rooms.map(room => room.id).join(','),
        'data-saved-room-ids': savedRooms.map(room => room.id).join(','),
        'data-saved-room-names': savedRooms.map(room => room.name).join(','),
      },
      React.createElement('button', {
        'data-testid': 'sidebar-select-room-1',
        onClick: () => onRoomSelect?.({
          id: 'room-1',
          name: 'Room 1',
          description: '',
          createdAt: '2026-05-03T00:00:00.000Z',
          creatorId: 'client-1',
        }),
      }),
      React.createElement('button', {
        'data-testid': 'sidebar-select-room-2',
        onClick: () => onRoomSelect?.({
          id: 'room-2',
          name: 'Room 2',
          description: '',
          createdAt: '2026-05-03T00:00:00.000Z',
          creatorId: 'client-1',
        }),
      }),
    ),
  };
});

vi.mock('../components/WelcomeView', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return { WelcomeView: () => React.createElement('div', { 'data-testid': 'welcome-view' }) };
});

vi.mock('../components/ChatRoomView', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    ChatRoomView: ({ currentRoom, memberCount, isRestoringRoom, showRoomSessionSpinner, isRoomSessionReady, canUseRetainedRoomAccess, ensureRoomSessionReady, messageSyncRequestId, roomPermissions, handleShareRoom, handleCopyToClipboard, handleToggleSave, handleDeleteRoom, onRetryRoomSession, setView, onRoomUpdated }: {
      currentRoom: Room;
      memberCount: number | null;
      isRestoringRoom: boolean;
      showRoomSessionSpinner?: boolean;
      isRoomSessionReady: boolean;
      canUseRetainedRoomAccess: boolean;
      ensureRoomSessionReady?: (roomId: string) => Promise<void>;
      messageSyncRequestId?: number;
      roomPermissions?: RoomPermissions | null;
      handleShareRoom?: () => void;
      handleCopyToClipboard: (text: string) => void;
      handleToggleSave?: () => void;
      handleDeleteRoom?: (roomId: string) => void;
      onRetryRoomSession?: () => void;
      setView?: (view: 'settings') => void;
      onRoomUpdated?: (room: Room) => void;
    }) => React.createElement(
      'div',
      {
        'data-testid': 'chat-room-view',
        'data-room-id': currentRoom.id,
        'data-member-count': memberCount == null ? 'unknown' : String(memberCount),
        'data-restoring': String(showRoomSessionSpinner ?? isRestoringRoom),
        'data-session-restoring': String(isRestoringRoom),
        'data-session-ready': String(isRoomSessionReady),
        'data-retained-access': String(canUseRetainedRoomAccess),
        'data-message-sync-request-id': String(messageSyncRequestId ?? 0),
        'data-permission-room-id': roomPermissions?.roomId || 'none',
        'data-can-post': String(Boolean(roomPermissions?.canPost)),
        'data-posting-enabled': String(Boolean(currentRoom.postingSchedule?.enabled)),
      },
      currentRoom.name,
      React.createElement('textarea', { 'data-testid': 'draft' }),
      React.createElement('button', {
        'data-testid': 'share-room',
        disabled: !canUseRetainedRoomAccess,
        onClick: handleShareRoom,
      }),
      React.createElement('button', {
        'data-testid': 'copy-room-id',
        onClick: () => handleCopyToClipboard(currentRoom.id),
      }),
      React.createElement('button', {
        'data-testid': 'ensure-room-operation',
        disabled: !canUseRetainedRoomAccess,
        onClick: () => void ensureRoomSessionReady?.(currentRoom.id),
      }),
      React.createElement('button', {
        'data-testid': 'toggle-save-room',
        disabled: !canUseRetainedRoomAccess,
        onClick: handleToggleSave,
      }),
      React.createElement('button', {
        'data-testid': 'delete-current-room',
        onClick: () => handleDeleteRoom?.(currentRoom.id),
      }),
      React.createElement('button', {
        'data-testid': 'retry-room-session',
        onClick: onRetryRoomSession,
      }),
      React.createElement('button', {
        'data-testid': 'navigate-settings',
        onClick: () => setView?.('settings'),
      }),
      React.createElement('button', {
        'data-testid': 'apply-settings-ack',
        onClick: () => onRoomUpdated?.({
          id: currentRoom.id,
          name: currentRoom.name,
          description: '',
          createdAt: '2026-05-03T00:00:00.000Z',
          creatorId: 'client-1',
        }),
      }),
    ),
  };
});

vi.mock('../components/CodeAgentRoomView', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    CodeAgentRoomView: ({ currentRoom, isRoomSessionReady, canUseRetainedRoomAccess }: {
      currentRoom: Room;
      isRoomSessionReady: boolean;
      canUseRetainedRoomAccess: boolean;
    }) => React.createElement('div', {
      'data-testid': 'code-agent-room-view',
      'data-room-id': currentRoom.id,
      'data-session-ready': String(isRoomSessionReady),
      'data-retained-access': String(canUseRetainedRoomAccess),
    }),
  };
});

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T00:00:00.000Z',
  creatorId: 'client-1',
  ...overrides,
});

const permissions = (overrides: Partial<RoomPermissions> = {}): RoomPermissions => ({
  roomId: 'room-1',
  clientId: 'client-1',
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
  ...overrides,
});

const TestNavigation = () => {
  const navigate = useNavigate();
  const location = useLocation();
  return <>
    <span data-testid="current-search">{location.search}</span>
    <button data-testid="navigate-home" onClick={() => navigate('/')} />
    <button data-testid="navigate-url-room-a" onClick={() => navigate('/?room=url-room-a')} />
    <button data-testid="navigate-url-room-b" onClick={() => navigate('/?room=url-room-b')} />
  </>;
};

const renderPage = (initialEntries = ['/']) => render(
  <MemoryRouter initialEntries={initialEntries}>
    <TestNavigation />
    <MessagePage />
  </MemoryRouter>
);

const dispatchPageShow = (persisted = true) => {
  const event = new Event('pageshow') as Event & { persisted: boolean };
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
};

const checkRoomNavigation = (worker: EventTarget) => {
  const postMessage = vi.fn();
  const event = new MessageEvent('message', { origin: window.location.origin, data: { type: 'room_navigation_ready' } });
  Object.defineProperty(event, 'ports', { value: [{ postMessage }] });
  worker.dispatchEvent(event);
  return postMessage;
};

describe('MessagePage room session restore', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('clientId', 'client-1');
    socketMock.reset();
    roomSessionMock.reset();
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    socketApiMock.joinRoom.mockImplementation(async () => ({
      room: room(),
      permissions: permissions(),
      memberCount: 5,
    }));
    roomSessionMock.setJoinImplementation((roomId, password) => socketApiMock.joinRoom(roomId, password));
    socketApiMock.leaveRoom.mockImplementation((roomId: string) => roomSessionMock.leaveRoom(roomId));
    socketApiMock.getRoomById.mockResolvedValue(room());
    socketApiMock.getRoomMemberCount.mockReturnValue(null);
    socketApiMock.onRoomMemberChange.mockReturnValue(vi.fn());
    socketApiMock.onUsernameAdopted.mockReturnValue(vi.fn());
    socketApiMock.getRoomsFromServer.mockResolvedValue([]);
    socketApiMock.getSavedRoomsFromServer.mockResolvedValue([]);
    socketApiMock.getRoomPermissions.mockResolvedValue(permissions());
  });

  afterEach(() => {
    cleanup();
  });

  it('sends a saved username once without echoing a stored or adopted name', async () => {
    localStorage.setItem('roomtalk_username', 'River');
    localStorage.setItem('roomtalk_current_view', 'settings');
    renderPage();
    const settings = await screen.findByTestId('settings-view');
    expect(settings.textContent).toBe('River');
    act(() => socketApiMock.onUsernameAdopted.mock.calls[0][0]('City'));
    expect(settings.textContent).toBe('City');
    expect(socketApiMock.setUsername).not.toHaveBeenCalled();

    fireEvent.click(settings);
    expect(settings.textContent).toBe('North');
    expect(localStorage.getItem('roomtalk_username')).toBe('North');
    expect(socketApiMock.setUsername).toHaveBeenCalledTimes(1);
    expect(socketApiMock.setUsername).toHaveBeenCalledWith('North');
  });

  it('initializes a nickname when the device does not have one yet', async () => {
    await act(async () => { renderPage(); });
    const generated = localStorage.getItem('roomtalk_username');
    expect(generated).toBeTruthy();
    expect(socketApiMock.setUsername).toHaveBeenCalledTimes(1);
    expect(socketApiMock.setUsername).toHaveBeenCalledWith(generated, 'initialize');
  });

  it('does not save a draft into another account while waiting for the login page reload', async () => {
    localStorage.setItem('roomtalk_username', 'River');
    localStorage.setItem('roomtalk_current_view', 'settings');
    renderPage();
    const settings = await screen.findByTestId('settings-view');
    localStorage.setItem('clientId', 'client-2');
    localStorage.removeItem('roomtalk_username');
    fireEvent.click(settings);
    expect(localStorage.getItem('roomtalk_username')).toBeNull();
    expect(socketApiMock.setUsername).not.toHaveBeenCalled();
  });

  it('replays room deltas that arrive while list snapshots are in flight', async () => {
    let resolveOwnedRooms: (rooms: Room[]) => void = () => {};
    let resolveSavedRooms: (rooms: Room[]) => void = () => {};
    socketApiMock.getRoomsFromServer.mockReturnValue(new Promise<Room[]>(resolve => {
      resolveOwnedRooms = resolve;
    }));
    socketApiMock.getSavedRoomsFromServer.mockReturnValue(new Promise<Room[]>(resolve => {
      resolveSavedRooms = resolve;
    }));
    renderPage();

    await waitFor(() => {
      expect(socketApiMock.getRoomsFromServer).toHaveBeenCalledTimes(1);
      expect(socketApiMock.getSavedRoomsFromServer).toHaveBeenCalledTimes(1);
    });
    act(() => {
      socketMock.trigger('new_room', room({ id: 'room-2', name: 'Room 2' }));
      socketMock.trigger('room_removed', 'room-1');
      socketMock.trigger('saved_room_added', room({ id: 'room-2', name: 'Room 2' }));
      socketMock.trigger('saved_room_removed', 'room-1');
    });
    await act(async () => {
      resolveOwnedRooms([room()]);
      resolveSavedRooms([room()]);
      await Promise.resolve();
    });

    await waitFor(() => {
      const sidebar = screen.getByTestId('desktop-sidebar');
      expect(sidebar.getAttribute('data-room-ids')).toBe('room-2');
      expect(sidebar.getAttribute('data-saved-room-ids')).toBe('room-2');
    });
  });

  it.each(['before', 'after'])('keeps joined metadata when the saved list arrives %s the join', async order => {
    const old = room({ name: 'Previous', creatorId: 'someone-else', updatedAt: '2026-05-03T00:00:00Z' });
    const recent = room({ id: 'room-2', name: 'Recent', lastActivityAt: '2026-05-04T00:00:00Z' });
    const joined = { ...old, name: 'Renamed', updatedAt: '2026-05-05T00:00:00Z', lastActivityAt: '2026-05-05T00:00:00Z' };
    let finishList!: () => void;
    let finishJoin!: () => void;
    socketApiMock.getSavedRoomsFromServer.mockImplementationOnce(() => new Promise(resolve => {
      finishList = () => resolve([recent, old]);
    }));
    socketApiMock.joinRoom.mockImplementationOnce(() => new Promise(resolve => {
      finishJoin = () => resolve({ room: joined, permissions: permissions() });
    }));
    localStorage.setItem('roomtalk_current_room', JSON.stringify(old));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalled());
    if (order === 'before') await act(async () => finishList());
    await act(async () => finishJoin());
    if (order === 'after') await act(async () => finishList());
    expect((await screen.findByTestId('chat-room-view')).textContent).toContain('Renamed');
    const sidebar = screen.getByTestId('desktop-sidebar');
    expect(sidebar.getAttribute('data-saved-room-names')).toBe('Renamed,Recent');
    expect(sidebar.getAttribute('data-room-ids')).toBe('');
  });

  it('keeps the saved list in activity order after both the broadcast and save acknowledgement', async () => {
    const recent = room({ id: 'room-2', name: 'Recent', lastActivityAt: '2026-05-04T00:00:00Z' });
    socketApiMock.getSavedRoomsFromServer.mockResolvedValue([recent]);
    socketApiMock.saveRoomToServer.mockImplementationOnce(async () => {
      socketMock.trigger('saved_room_added', room());
      return room();
    });
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
    await act(async () => { fireEvent.click(screen.getByTestId('toggle-save-room')); });
    expect(socketApiMock.saveRoomToServer).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('desktop-sidebar').getAttribute('data-saved-room-ids')).toBe('room-2,room-1');
  });

  it('keeps ownership on a stale room update but accepts a newer transfer', async () => {
    const owned = room({ updatedAt: '2026-05-05T00:00:00Z' });
    socketApiMock.getRoomsFromServer.mockResolvedValue([owned]);
    await act(async () => { renderPage(); });
    const list = screen.getByTestId('desktop-sidebar');
    expect(list.getAttribute('data-room-ids')).toBe('room-1');
    act(() => socketMock.trigger('room_updated', room({ creatorId: 'other', updatedAt: '2026-05-04T00:00:00Z' })));
    expect(list.getAttribute('data-room-ids')).toBe('room-1');
    act(() => socketMock.trigger('room_updated', room({ creatorId: 'other', updatedAt: '2026-05-06T00:00:00Z' })));
    expect(list.getAttribute('data-room-ids')).toBe('');
  });

  it('does not revive a missing room from a late list snapshot after a failed restore', async () => {
    let finish!: (value: Room[]) => void;
    const pending = new Promise<Room[]>(resolve => { finish = resolve; });
    socketApiMock.getRoomsFromServer.mockReturnValueOnce(pending);
    socketApiMock.getSavedRoomsFromServer.mockReturnValueOnce(pending);
    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError('ROOM_NOT_FOUND', 'Room not found'));
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await screen.findByText('errorRoomNoLongerExists');
    await act(async () => finish([room()]));
    const list = screen.getByTestId('desktop-sidebar');
    expect(list.getAttribute('data-room-ids')).toBe('');
    expect(list.getAttribute('data-saved-room-ids')).toBe('');
  });

  it('refreshes list snapshots after the socket reconnects', async () => {
    renderPage();
    await waitFor(() => expect(socketApiMock.getRoomsFromServer).toHaveBeenCalledTimes(1));

    act(() => socketMock.trigger('connect'));

    await waitFor(() => {
      expect(socketApiMock.getRoomsFromServer).toHaveBeenCalledTimes(2);
      expect(socketApiMock.getSavedRoomsFromServer).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['/', '/?personal=1'])('restores the selected personal side chat when another tab saved its main room at %s', async url => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room({id:'personal-main',personalAgentOwnerId:'client-1',personalAgentThreadKind:'main'})));
    localStorage.setItem('roomtalk_current_view', 'personal');
    localStorage.setItem('roomtalk.personalAgent.activeChat', 'personal-side');
    socketApiMock.joinRoom.mockResolvedValue({room:room({id:'personal-side',personalAgentOwnerId:'client-1',personalAgentThreadKind:'task'}),permissions:permissions({roomId:'personal-side'}),memberCount:1});
    renderPage([url]);
    await waitFor(()=>expect(screen.getByTestId('personal-agent-view').getAttribute('data-conversation-ready')).toBe('true'));
    expect(screen.getByTestId('personal-agent-view').getAttribute('data-selected-room-id')).toBe('personal-side');
    expect(socketApiMock.joinRoom).toHaveBeenCalledWith('personal-side', undefined);
    expect(socketApiMock.joinRoom).not.toHaveBeenCalledWith('personal-main', undefined);
  });

  it('consumes a notification deep link after resolving it, keeping unrelated parameters', async () => {
    renderPage(['/?personal=1&notification=task%3A123&keep=1']);
    const resolved = await screen.findByText('task:123');
    expect(screen.getByTestId('current-search').textContent).toContain('notification=task%3A123');
    fireEvent.click(resolved);
    await waitFor(() => expect(screen.getByTestId('current-search').textContent).toBe('?keep=1'));
    expect(screen.getByTestId('personal-agent-view')).toBeTruthy();
    fireEvent.click(screen.getByText('dismiss update'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
  });

  it('keeps a cold-start notification claimed until it closes, even for a legacy delivery without a port', async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    try {
      localStorage.setItem('clientId', 'client-1');
      renderPage(['/?personal=1&notification=task%3A123']);
      expect(checkRoomNavigation(worker)).toHaveBeenCalledExactlyOnceWith('busy');
      const current = await screen.findByText('task:123');
      fireEvent.click(current);
      const send = () => act(() => {
        worker.dispatchEvent(new MessageEvent('message', {
          origin: window.location.origin, data: { type: 'personal_agent_notification', notificationId: 'task:456' },
        }));
      });
      send();
      expect(screen.getByText('task:123')).toBe(current);
      fireEvent.click(screen.getByText('dismiss update'));
      expect(checkRoomNavigation(worker)).toHaveBeenCalledExactlyOnceWith('ready');
      send();
      expect(await screen.findByText('task:456')).toBeTruthy();
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });

  it('only reports whether a task form or a local copy of a conflicting reply needs the page', () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    const answer = document.createElement('form');
    try {
      localStorage.setItem('clientId', 'client-1');
      renderPage();
      answer.setAttribute('data-personal-answer', '');
      answer.textContent = 'private reply';
      document.body.append(answer);
      expect(checkRoomNavigation(worker)).toHaveBeenCalledExactlyOnceWith('busy');
      answer.remove();
      expect(checkRoomNavigation(worker)).toHaveBeenCalledExactlyOnceWith('ready');
    } finally {
      answer.remove();
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });

  it('opens one task over an existing chat and restores the editor without losing its draft', async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    const send = (data: unknown, origin = window.location.origin) => {
      const postMessage = vi.fn();
      const event = new MessageEvent('message', { data, origin });
      Object.defineProperty(event, 'ports', { value: [{ postMessage }] });
      act(() => { worker.dispatchEvent(event); });
      return postMessage;
    };
    try {
      localStorage.setItem('roomtalk_current_view', 'chat');
      localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
      renderPage();
      const editor = await screen.findByTestId('draft') as HTMLTextAreaElement;
      editor.focus();
      fireEvent.change(editor, { target: { value: 'unfinished note' } });
      const update = { type: 'personal_agent_notification', notificationId: 'task:1' };
      expect(send(update, 'https://other.example')).not.toHaveBeenCalled();
      expect(send({ type: 'room_navigation_ready' }, 'https://other.example')).not.toHaveBeenCalled();
      expect(send({ ...update, notificationId: '' })).not.toHaveBeenCalled();
      localStorage.setItem('clientId', 'other');
      expect(send(update)).not.toHaveBeenCalled();
      expect(checkRoomNavigation(worker)).not.toHaveBeenCalled();
      localStorage.setItem('clientId', 'client-1');
      expect(send({ type: 'personal_agent_notification_ready' })).toHaveBeenCalledWith('accepted');
      expect(screen.queryByRole('dialog')).toBeNull();
      const probe = { type: 'personal_agent_notification_ready', confirm: true };
      expect(send(probe)).toHaveBeenCalledWith({ confirm: true, open: null });
      act(() => {
        expect(send(update)).toHaveBeenCalledWith('accepted');
        expect(checkRoomNavigation(worker)).toHaveBeenCalledExactlyOnceWith('busy');
        expect(send({ ...update, notificationId: 'task:2' })).toHaveBeenCalledWith('busy');
        expect(send(probe)).toHaveBeenCalledWith({ confirm: true, open: 'task:1' });
      });
      const close = await screen.findByText('dismiss update');
      close.focus();
      expect(send({ type: 'personal_agent_notification_ready' })).toHaveBeenCalledWith({ open: 'task:1' });
      expect(send(update)).toHaveBeenCalledWith('accepted');
      expect(send({ ...update, notificationId: 'task:2' })).toHaveBeenCalledWith('busy');
      expect(screen.getByText('task:1')).toBeTruthy();
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      expect(screen.getByText('dismiss update')).toBe(close);
      fireEvent.click(close);
      await waitFor(() => expect(document.activeElement).toBe(editor));
      expect(send(probe)).toHaveBeenCalledWith({ confirm: true, open: null });
      expect(screen.getByTestId('draft')).toBe(editor);
      expect(editor.value).toBe('unfinished note');
      expect(socketApiMock.joinRoom).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });

  it('resumes the previous personal chat if a side chat is unavailable', async () => {
    const main = room({ id: 'personal-main', personalAgentOwnerId: 'client-1', personalAgentThreadKind: 'main' });
    localStorage.setItem('roomtalk_current_view', 'personal');
    localStorage.setItem('roomtalk.personalAgent.activeChat', main.id);
    socketApiMock.joinRoom.mockImplementation(async id => {
      if (id === 'personal-side') throw new RoomSessionProtocolError('ROOM_NOT_FOUND', 'Chat missing');
      return { room: main, permissions: permissions({ roomId: main.id }), memberCount: 1 };
    });
    renderPage();
    const view = await screen.findByTestId('personal-agent-view');
    await waitFor(() => expect(view.getAttribute('data-conversation-ready')).toBe('true'));
    fireEvent.click(screen.getByTestId('select-personal-side'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(3));
    expect(view.getAttribute('data-selected-room-id')).toBe(main.id);
    expect(view.getAttribute('data-conversation-ready')).toBe('true');
  });

  it('forgets a deleted personal chat instead of trying to restore it every time', async () => {
    localStorage.setItem('roomtalk_current_view', 'personal');
    localStorage.setItem('roomtalk.personalAgent.activeChat', 'gone');
    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError('ROOM_NOT_FOUND', 'Chat missing'));
    renderPage();
    await waitFor(() => expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('gone'));
    expect(localStorage.getItem('roomtalk.personalAgent.activeChat')).toBeNull();
  });

  it('restores ordinary chat independently of the saved personal conversation', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    localStorage.setItem('roomtalk.personalAgent.activeChat', 'personal-side');
    renderPage();
    await waitFor(()=>expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
    expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined);
    expect(socketApiMock.joinRoom).not.toHaveBeenCalledWith('personal-side', undefined);
  });

  it('restores a stored room through the join acknowledgement', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await waitFor(() => {
      expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined);
    });
    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-member-count')).toBe('5');
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('roomtalk_current_room_permissions') || '{}')).toEqual(permissions());
  });

  it('joins a protected room created by this account without repeating the password', async()=>{
    const target=room({id:'lookup-room-a',hasPassword:true});
    socketApiMock.getRoomById.mockResolvedValueOnce(target);
    socketApiMock.joinRoom.mockResolvedValueOnce({room:target,permissions:permissions({roomId:target.id})});
    renderPage();
    fireEvent.click(await screen.findByTestId('lookup-room-a'));
    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-room-id')).toBe(target.id);
    expect(socketApiMock.joinRoom).toHaveBeenCalledWith(target.id,undefined);
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(JSON.parse(localStorage.getItem('roomtalk_current_room')!).hasPassword).toBe(true);
  });

  it.each(['client-1', 'guest-host'])('confirms a pasted link to a protected room by %s before joining', async creatorId => {
    const target=room({id:'lookup-room-a',creatorId,hasPassword:true});
    socketApiMock.getRoomById.mockResolvedValueOnce(target);
    socketApiMock.joinRoom.mockResolvedValueOnce({room:target,permissions:permissions({roomId:target.id})});
    renderPage();
    fireEvent.click(await screen.findByTestId('paste-room-link'));
    const prompt=await screen.findByTestId('room-join-modal');
    expect(prompt.getAttribute('data-password')).toBe(String(creatorId!=='client-1'));
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    expect(sharedInput.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('confirm-join'));
    await screen.findByTestId('chat-room-view');
    expect(socketApiMock.joinRoom).toHaveBeenCalledExactlyOnceWith(target.id,creatorId==='client-1'?undefined:'secret');
    expect(sharedInput.clear).toHaveBeenCalledOnce();
  });

  it('ignores a pasted link response after editing the join input', async () => {
    let finish!: (value: Room) => void;
    socketApiMock.getRoomById.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    renderPage();
    fireEvent.click(await screen.findByTestId('paste-room-link'));
    sharedInput.isCurrent.mockReturnValueOnce(false);
    await act(async()=>finish(room({id:'lookup-room-a'})));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    expect(sharedInput.clear).not.toHaveBeenCalled();
  });

  it('keeps the room input after a failed lookup and after cancelling a retry', async () => {
    socketApiMock.getRoomById.mockResolvedValueOnce(null).mockResolvedValueOnce(room({id:'lookup-room-a'}));
    renderPage();
    const submit = await screen.findByTestId('paste-room-link');
    fireEvent.click(submit);
    await waitFor(() => expect(sharedInput.reportError).toHaveBeenCalledWith('errorRoomNotFound'));
    expect(screen.queryByText('errorRoomNotFound')).toBeNull();
    expect(sharedInput.clear).not.toHaveBeenCalled();
    fireEvent.click(submit);
    fireEvent.click(await screen.findByTestId('cancel-join'));
    expect(screen.queryByText('errorRoomNotFound')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    expect(sharedInput.clear).not.toHaveBeenCalled();
  });

  it('still confirms a shared link for its creator and honors a server password challenge',async()=>{
    const target=room({id:'url-room-a',hasPassword:true});
    socketApiMock.getRoomById.mockResolvedValueOnce(target);
    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError('ROOM_PASSWORD_REQUIRED_OR_INCORRECT','Password required'));
    renderPage(['/?room=url-room-a']);
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-password')).toBe('false');
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('confirm-join'));
    await waitFor(()=>expect(screen.getByTestId('room-join-modal').getAttribute('data-password')).toBe('true'));
    expect(socketApiMock.joinRoom).toHaveBeenCalledWith(target.id,undefined);
    expect(screen.getByTestId('room-join-modal').getAttribute('data-rejected')).toBe('false');
    expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    fireEvent.click(screen.getByTestId('cancel-join'));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);
  });

  it('drops a shared confirmation when navigation removes the room parameter',async()=>{
    socketApiMock.getRoomById.mockResolvedValueOnce(room({id:'url-room-a',creatorId:'other',hasPassword:true}));
    renderPage(['/?room=url-room-a']);
    await screen.findByTestId('room-join-modal');
    fireEvent.click(screen.getByTestId('navigate-home'));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
  });

  it.each(['open-room-task','go-to-settings'])('ignores an older room lookup after %s',async button=>{
    let resolve!: (value:Room)=>void;
    socketApiMock.getRoomById.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
    renderPage();
    fireEvent.click(await screen.findByTestId('lookup-room-a'));
    fireEvent.click(screen.getByTestId(button));
    await act(async()=>resolve(room({id:'lookup-room-a',hasPassword:true})));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
  });

  it('prioritizes URL joins over stale stored rooms and passes the confirmed password', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room({ id: 'old-room', name: 'Old Room' })));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.getRoomById.mockResolvedValue(room({ id: 'shared-room', name: 'Shared Room', creatorId:'guest-host', hasPassword: true }));
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ id: 'shared-room', name: 'Shared Room', creatorId:'guest-host', hasPassword: true }),
      permissions: permissions({ roomId: 'shared-room' }),
      memberCount: 2,
    });

    renderPage(['/?room=shared-room']);

    await waitFor(() => {
      expect(socketApiMock.getRoomById).toHaveBeenCalledWith('shared-room');
    });
    expect(socketApiMock.joinRoom).not.toHaveBeenCalledWith('old-room', undefined);

    fireEvent.click(await screen.findByTestId('confirm-join'));

    await waitFor(() => {
      expect(socketApiMock.joinRoom).toHaveBeenCalledWith('shared-room', 'secret');
    });
    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-room-id')).toBe('shared-room');
  });

  it('keeps the newest URL room lookup when an older response arrives last', async () => {
    let resolveRoomA: (value: Room | null) => void = () => {};
    let resolveRoomB: (value: Room | null) => void = () => {};
    const roomARequest = new Promise<Room | null>((resolve) => {
      resolveRoomA = resolve;
    });
    const roomBRequest = new Promise<Room | null>((resolve) => {
      resolveRoomB = resolve;
    });
    socketApiMock.getRoomById.mockImplementation((roomId: string) => (
      roomId === 'url-room-a' ? roomARequest : roomBRequest
    ));

    renderPage(['/?room=url-room-a']);
    await waitFor(() => expect(socketApiMock.getRoomById).toHaveBeenCalledWith('url-room-a'));
    fireEvent.click(screen.getByTestId('navigate-url-room-b'));
    await waitFor(() => expect(socketApiMock.getRoomById).toHaveBeenCalledWith('url-room-b'));

    await act(async () => {
      resolveRoomB(room({ id: 'url-room-b', name: 'URL Room B', hasPassword: true }));
      await roomBRequest;
    });
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('url-room-b');

    await act(async () => {
      resolveRoomA(room({ id: 'url-room-a', name: 'URL Room A', hasPassword: true }));
      await roomARequest;
    });
    expect(screen.getByTestId('room-join-modal').getAttribute('data-room-id')).toBe('url-room-b');
  });

  it('opens a different URL room intent while another room is active', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.getRoomById.mockResolvedValue(
      room({ id: 'url-room-b', name: 'URL Room B', hasPassword: true }),
    );

    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });

    fireEvent.click(screen.getByTestId('navigate-url-room-b'));

    await waitFor(() => expect(socketApiMock.getRoomById).toHaveBeenCalledWith('url-room-b'));
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('url-room-b');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
  });

  it.each([false, true])('reopens a rejected password prompt without persisting an unverified room (stored chat: %s)', async stored => {
    const target = room({ id: 'url-room-a', creatorId: 'other', hasPassword: true });
    const chatKey = 'roomtalk.chat.activeRoom.client-1';
    if (stored) {
      localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
      localStorage.setItem(chatKey, 'room-1');
    }
    socketApiMock.getRoomById.mockResolvedValueOnce(target);
    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError('ROOM_PASSWORD_REQUIRED_OR_INCORRECT', 'Incorrect password'));
    renderPage(['/?room=url-room-a']);
    await screen.findByTestId('room-join-modal');
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-join')); });
    expect(localStorage.getItem('roomtalk_current_room')).toBe(stored ? JSON.stringify(room()) : null);
    expect(localStorage.getItem(chatKey)).toBe(stored ? 'room-1' : null);
    expect(screen.getByTestId('room-join-modal').getAttribute('data-password')).toBe('true');
    expect(screen.getByTestId('room-join-modal').getAttribute('data-rejected')).toBe('true');
    expect(screen.queryByText('Incorrect password')).toBeNull();
    expect(roomSessionMock.getSnapshot().roomId).toBeNull();
    act(() => window.dispatchEvent(new Event('online')));
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);

    socketApiMock.joinRoom.mockResolvedValueOnce({ room: target, permissions: permissions({ roomId: target.id }) });
    fireEvent.click(screen.getByTestId('confirm-join'));
    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-room-id')).toBe(target.id);
    expect(localStorage.getItem(chatKey)).toBe(target.id);
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(2);
  });

  it.each(['navigate-home', 'go-to-settings'])('ignores a delayed password rejection after %s', async button => {
    let rejectJoin!: (error: Error) => void;
    socketApiMock.getRoomById.mockResolvedValueOnce(room({ id: 'url-room-a', creatorId: 'other', hasPassword: true }));
    socketApiMock.joinRoom.mockImplementationOnce(() => new Promise((_, reject) => { rejectJoin = reject; }));
    renderPage(['/?room=url-room-a']);
    fireEvent.click(await screen.findByTestId('confirm-join'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId(button));
    await act(async () => rejectJoin(new RoomSessionProtocolError('ROOM_PASSWORD_REQUIRED_OR_INCORRECT', 'Incorrect password')));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(screen.getByTestId('current-search').textContent).toBe('');
    expect(roomSessionMock.getSnapshot().roomId).toBeNull();
  });

  it('closes the retry prompt when leaving a shared link', async () => {
    socketApiMock.getRoomById.mockResolvedValueOnce(room({ id: 'url-room-a', creatorId: 'other', hasPassword: true }));
    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError('ROOM_PASSWORD_REQUIRED_OR_INCORRECT', 'Incorrect password'));
    renderPage(['/?room=url-room-a']);
    fireEvent.click(await screen.findByTestId('confirm-join'));
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-rejected')).toBe('true');
    fireEvent.click(screen.getByTestId('navigate-home'));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
  });

  it('keeps the next shared link intact when an earlier join succeeds', async () => {
    const first = room({ id: 'url-room-a' });
    let resolveJoin!: (result: { room: Room }) => void;
    socketApiMock.getRoomById.mockImplementation(async id => room({ id }));
    socketApiMock.joinRoom.mockImplementationOnce(() => new Promise(resolve => { resolveJoin = resolve; }));
    renderPage(['/?room=url-room-a']);
    fireEvent.click(await screen.findByTestId('confirm-join'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('navigate-url-room-b'));
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('url-room-b');
    await act(async () => resolveJoin({ room: first }));
    expect(screen.getByTestId('current-search').textContent).toBe('?room=url-room-b');
    expect(screen.getByTestId('room-join-modal').getAttribute('data-room-id')).toBe('url-room-b');
    expect(socketApiMock.getRoomById).toHaveBeenCalledTimes(2);
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);
  });

  it('ignores an outstanding room lookup after the account changes', async () => {
    let resolve!: (value: Room) => void;
    socketApiMock.getRoomById.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    renderPage();
    fireEvent.click(await screen.findByTestId('lookup-room-a'));
    localStorage.setItem('clientId', 'other');
    await act(async () => resolve(room({ id: 'lookup-room-a', hasPassword: true })));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
  });

  it('does not let a delayed password rejection replace a newer join prompt', async () => {
    let rejectJoin!: (error: Error) => void;
    socketApiMock.getRoomById.mockImplementation(async id => room({ id, creatorId: 'other', hasPassword: true }));
    socketApiMock.joinRoom.mockImplementationOnce(() => new Promise((_, reject) => { rejectJoin = reject; }));
    renderPage(['/?room=url-room-a']);
    fireEvent.click(await screen.findByTestId('confirm-join'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('navigate-url-room-b'));
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('url-room-b');
    await act(async () => rejectJoin(new RoomSessionProtocolError('ROOM_PASSWORD_REQUIRED_OR_INCORRECT', 'Incorrect password')));
    expect(screen.getByTestId('room-join-modal').getAttribute('data-room-id')).toBe('url-room-b');
  });

  it('dismisses a removed room’s join prompt without interrupting the active chat', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
    socketApiMock.getRoomById.mockResolvedValueOnce(room({ id: 'url-room-a', hasPassword: true }));
    fireEvent.click(screen.getByTestId('navigate-url-room-a'));
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('url-room-a');
    act(() => socketMock.trigger('room_removed', 'unrelated-room'));
    expect(screen.getByTestId('room-join-modal')).toBeTruthy();
    act(() => socketMock.trigger('room_removed', 'url-room-a'));
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
    expect(socketApiMock.leaveRoom).not.toHaveBeenCalled();
  });

  it.each([true, false])('ignores a late lookup of a removed room (password required: %s)', async hasPassword => {
    let finish!: () => void;
    socketApiMock.getRoomById.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(room({ id: 'lookup-room-a', hasPassword }));
    }));
    renderPage();
    fireEvent.click(await screen.findByTestId('lookup-room-a'));
    act(() => socketMock.trigger('room_removed', 'lookup-room-a'));
    await act(async () => finish());
    expect(screen.queryByTestId('room-join-modal')).toBeNull();
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
  });

  it('keeps the newest manual room lookup when an older response arrives last', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    let resolveRoomA: (value: Room | null) => void = () => {};
    let resolveRoomB: (value: Room | null) => void = () => {};
    const roomARequest = new Promise<Room | null>((resolve) => {
      resolveRoomA = resolve;
    });
    const roomBRequest = new Promise<Room | null>((resolve) => {
      resolveRoomB = resolve;
    });
    socketApiMock.getRoomById.mockImplementation((roomId: string) => (
      roomId === 'lookup-room-a' ? roomARequest : roomBRequest
    ));

    renderPage();
    fireEvent.click(await screen.findByTestId('lookup-room-a'));
    fireEvent.click(screen.getByTestId('lookup-room-b'));

    await act(async () => {
      resolveRoomB(room({ id: 'lookup-room-b', name: 'Lookup Room B', creatorId:'guest-host', hasPassword: true }));
      await roomBRequest;
    });
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('lookup-room-b');

    await act(async () => {
      resolveRoomA(room({ id: 'lookup-room-a', name: 'Lookup Room A', hasPassword: true }));
      await roomARequest;
    });
    expect(screen.getByTestId('room-join-modal').getAttribute('data-room-id')).toBe('lookup-room-b');
  });

  it('starts a fresh workspace when switching directly between two code rooms', async () => {
    const workspace = (id: string) => room({ id, type: 'codeAgent', codeAgentBackend: 'codex-app-server' });
    localStorage.setItem('roomtalk_current_room', JSON.stringify(workspace('room-1')));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockImplementation(async (roomId: string) => ({
      room: workspace(roomId),
      permissions: permissions({ roomId }),
      memberCount: 2,
    }));
    renderPage();
    const initial = await screen.findByTestId('code-agent-room-view');
    await waitFor(() => expect(initial.getAttribute('data-session-ready')).toBe('true'));
    expect(initial.getAttribute('data-room-id')).toBe('room-1');
    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));
    await waitFor(() => expect(screen.getByTestId('code-agent-room-view').getAttribute('data-room-id')).toBe('room-2'));
    expect(screen.getByTestId('code-agent-room-view')).not.toBe(initial);
  });

  it('does not clear a newly joined room when an older room delete ack arrives late', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockImplementation(async (roomId: string) => ({
      room: room({ id: roomId, name: roomId === 'room-2' ? 'Room 2' : 'Room 1' }),
      permissions: permissions({ roomId }),
      memberCount: roomId === 'room-2' ? 3 : 2,
    }));
    let deleteAck: ((response: { success: boolean; message?: string }) => void) | null = null;
    socketMock.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'delete_room') {
        deleteAck = args[1] as (response: { success: boolean; message?: string }) => void;
      }
      return socketMock;
    });

    renderPage();
    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-room-id')).toBe('room-1');
    fireEvent.click(screen.getByTestId('delete-current-room'));
    expect(deleteAck).not.toBeNull();

    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
    });

    act(() => {
      deleteAck?.({ success: true });
    });
    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
  });

  it('reports focus changes and restores background notification state on reconnect', async ({ onTestFinished }) => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    onTestFinished(() => { focus.mockRestore(); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    renderPage();
    const activeReports = () => socketMock.emit.mock.calls.filter(([event]) => event === 'room_view_active').map(([, active]) => active);
    await waitFor(() => expect(activeReports().at(-1)).toBe(true));
    focus.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(activeReports().at(-1)).toBe(false);
    const count = activeReports().length;
    act(() => socketMock.trigger('disconnect', 'transport close'));
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(activeReports()).toHaveLength(count);
    act(() => socketMock.trigger('connect'));
    expect(activeReports().at(-1)).toBe(false);
    expect(activeReports().length).toBeGreaterThan(count);
    focus.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(activeReports().at(-1)).toBe(true);
  });

  it('routes resume signals through the controller without duplicating an in-flight initial join', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    let resolveInitialRestore: (value: unknown) => void = () => {};
    const initialRestore = new Promise((resolve) => {
      resolveInitialRestore = resolve;
    });
    socketApiMock.joinRoom.mockImplementation(() => initialRestore);

    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      dispatchPageShow();
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(roomSessionMock.resume).toHaveBeenCalledTimes(2);
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveInitialRestore({ room: room(), permissions: permissions(), memberCount: 5 });
      await initialRestore;
    });
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).toHaveBeenCalledTimes(1);
  });

  it('ignores the ordinary non-BFCache pageshow fired during initial load', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    roomSessionMock.resume.mockClear();

    act(() => dispatchPageShow(false));
    await act(async () => {
      await Promise.resolve();
    });

    expect(roomSessionMock.resume).not.toHaveBeenCalled();
  });

  it('routes mobile, BFCache, and online resume signals without issuing another join', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));

    socketApiMock.joinRoom.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    document.dispatchEvent(new Event('visibilitychange'));
    dispatchPageShow();
    window.dispatchEvent(new Event('online'));

    await waitFor(() => expect(roomSessionMock.resume).toHaveBeenCalledTimes(3));
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).toHaveBeenCalledTimes(1);
  });

  it('rejoins the current room on socket connect after transport recovery', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));

    socketApiMock.joinRoom.mockClear();
    socketMock.trigger('connect');

    await waitFor(() => {
      expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined);
    });
    await waitFor(() => {
      expect(messageCacheMock.reactivateCachedRoomMessageWindow).toHaveBeenCalledTimes(2);
    });
  });

  it('advances the independent message sync request after a foreground resume', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-message-sync-request-id')).toBe('1');
    });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-message-sync-request-id')).toBe('2');
    });
  });

  it('treats navigation back to an already verified room as navigation rather than another join', async () => {
    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-message-sync-request-id')).toBe('1');
    });
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('navigate-settings'));
    expect(await screen.findByTestId('settings-view')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-select-room-1'));

    expect(await screen.findByTestId('chat-room-view')).toBeTruthy();
    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-message-sync-request-id')).toBe('1');
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);
  });

  it('keeps acknowledged access on disconnect while the new socket rejoins', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    let resolveReconnect: (value: unknown) => void = () => {};
    const reconnect = new Promise(resolve => {
      resolveReconnect = resolve;
    });
    socketApiMock.joinRoom.mockImplementation(() => reconnect);
    socketApiMock.joinRoom.mockClear();

    act(() => {
      socketMock.trigger('disconnect', 'transport close');
    });
    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('true');

    act(() => {
      socketMock.trigger('connect');
    });
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined));
    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('true');

    await act(async () => {
      resolveReconnect({ room: room(), permissions: permissions(), memberCount: 4 });
      await reconnect;
    });
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
  });

  it('marks the room unavailable when the new socket cannot rejoin', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    socketApiMock.joinRoom.mockRejectedValueOnce(new Error('temporary rejoin failure'));
    act(() => {
      socketMock.trigger('disconnect', 'transport close');
      socketMock.trigger('connect');
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('true');
    });
    expect(localStorage.getItem('roomtalk_current_room')).not.toBeNull();

    socketApiMock.joinRoom.mockResolvedValueOnce({
      room: room(),
      permissions: permissions(),
      memberCount: 3,
    });
    fireEvent.click(screen.getByTestId('retry-room-session'));
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
  });

  it('returns to the room list on native history back without leaving the room', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await screen.findByTestId('chat-room-view');

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('room-list')).toBeTruthy();
    });
    expect(screen.queryByTestId('chat-room-view')).toBeNull();
    expect(socketApiMock.leaveRoom).not.toHaveBeenCalled();
    expect(localStorage.getItem('roomtalk_current_room')).not.toBeNull();
  });

  it('clears the stored room when restore reports the room no longer exists', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockRejectedValue(new RoomSessionProtocolError('ROOM_NOT_FOUND', 'Room not found'));

    renderPage();

    await waitFor(() => {
      expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    });
    expect(socketApiMock.leaveRoom).toHaveBeenCalledWith('room-1');
    expect(socketApiMock.leaveRoom).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('chat-room-view')).toBeNull();
    expect(screen.getByTestId('room-list')).toBeTruthy();
    expect(await screen.findByText('errorRoomNoLongerExists')).toBeTruthy();
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
  });

  it('clears the active room when the server removes this client from the room', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();
    await screen.findByTestId('chat-room-view');

    act(() => {
      socketMock.trigger('room_removed', 'room-1');
    });

    await waitFor(() => {
      expect(screen.queryByTestId('chat-room-view')).toBeNull();
    });
    expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    expect(screen.getByTestId('room-list')).toBeTruthy();
    expect(await screen.findByText('roomAccessRemoved')).toBeTruthy();
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
  });

  it('does not revive a removed pending room when its join acknowledgement arrives late', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    let resolveRoomTwoJoin: (value: {
      room: Room;
      permissions: RoomPermissions;
      memberCount: number;
    }) => void = () => {};
    const roomTwoJoin = new Promise<{
      room: Room;
      permissions: RoomPermissions;
      memberCount: number;
    }>((resolve) => {
      resolveRoomTwoJoin = resolve;
    });
    socketApiMock.joinRoom.mockImplementation((roomId: string) => {
      if (roomId === 'room-2') return roomTwoJoin;
      return Promise.resolve({
        room: room(),
        permissions: permissions(),
        memberCount: 5,
      });
    });

    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });

    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-2', undefined));

    act(() => {
      socketMock.trigger('room_removed', 'room-2');
    });
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined));

    await act(async () => {
      resolveRoomTwoJoin({
        room: room({ id: 'room-2', name: 'Room 2' }),
        permissions: permissions({ roomId: 'room-2' }),
        memberCount: 2,
      });
      await roomTwoJoin;
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });
    expect(socketApiMock.leaveRoom).toHaveBeenCalledWith('room-2');
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('room-2');
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).not.toHaveBeenCalledWith('room-2');
    expect(JSON.parse(localStorage.getItem('roomtalk_current_room') || '{}').id).toBe('room-1');
    expect(await screen.findByText('roomAccessRemoved')).toBeTruthy();
  });

  it('clears an initial pending room when removal wins before its join acknowledgement', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    let resolveJoin: (value: {
      room: Room;
      permissions: RoomPermissions;
      memberCount: number;
    }) => void = () => {};
    const pendingJoin = new Promise<{
      room: Room;
      permissions: RoomPermissions;
      memberCount: number;
    }>((resolve) => {
      resolveJoin = resolve;
    });
    socketApiMock.joinRoom.mockReturnValue(pendingJoin);

    renderPage();
    fireEvent.click(await screen.findByTestId('select-room-1'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined));

    act(() => {
      socketMock.trigger('room_removed', 'room-1');
    });
    await act(async () => {
      resolveJoin({
        room: room(),
        permissions: permissions(),
        memberCount: 2,
      });
      await pendingJoin;
    });

    await waitFor(() => expect(screen.getByTestId('room-list')).toBeTruthy());
    expect(screen.queryByTestId('chat-room-view')).toBeNull();
    expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    expect(socketApiMock.leaveRoom).toHaveBeenCalledWith('room-1');
    expect(messageCacheMock.reactivateCachedRoomMessageWindow).not.toHaveBeenCalledWith('room-1');
    expect(await screen.findByText('roomAccessRemoved')).toBeTruthy();
  });

  it('ignores a late permissions event from the previously active room', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    renderPage();

    fireEvent.click(await screen.findByTestId('select-room-1'));
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    socketApiMock.joinRoom.mockResolvedValueOnce({
      room: room({ id: 'room-2', name: 'Room 2' }),
      memberCount: 2,
    });
    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-permission-room-id')).toBe('none');
    });

    act(() => {
      socketMock.trigger('room_permissions', permissions({ roomId: 'room-1', canPost: false }));
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-permission-room-id')).toBe('none');
  });

  it('retains acknowledged room access when reconnect retries are exhausted', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();

    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
    act(() => {
      roomSessionMock.fail(new Error('reconnect failed'));
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('true');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-permission-room-id')).toBe('room-1');
    expect(await screen.findByText('errorRestoringRoom')).toBeTruthy();
  });

  it('invalidates retained access after an explicit server denial', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();

    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('true'));
    act(() => {
      roomSessionMock.fail(new RoomSessionProtocolError('WORKSPACE_UNAVAILABLE', 'Workspace unavailable'));
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-permission-room-id')).toBe('none');
    expect((screen.getByTestId('share-room') as HTMLButtonElement).disabled).toBe(true);
    expect(localStorage.getItem('roomtalk_current_room_permissions')).toBeNull();
  });

  it('waits for room recovery before updating the saved-room state', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    act(() => {
      roomSessionMock.fail(new Error('reconnect failed'));
    });
    let resolveRecovery!: (value: { room: Room; permissions: RoomPermissions; memberCount: number }) => void;
    socketApiMock.joinRoom.mockImplementationOnce(() => new Promise(resolve => {
      resolveRecovery = resolve;
    }));
    socketApiMock.saveRoomToServer.mockResolvedValueOnce(room());
    socketApiMock.joinRoom.mockClear();

    fireEvent.click(screen.getByTestId('toggle-save-room'));
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined));
    expect(socketApiMock.saveRoomToServer).not.toHaveBeenCalled();

    await act(async () => resolveRecovery({ room: room(), permissions: permissions(), memberCount: 1 }));
    await waitFor(() => expect(socketApiMock.saveRoomToServer).toHaveBeenCalledWith('room-1'));
  });

  it('atomically clears the active room when the controller confirms it is missing', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    act(() => {
      roomSessionMock.fail(new RoomSessionProtocolError('ROOM_NOT_FOUND', 'Room not found'));
    });

    await waitFor(() => expect(screen.queryByTestId('chat-room-view')).toBeNull());
    expect(screen.getByTestId('room-list')).toBeTruthy();
    expect(localStorage.getItem('roomtalk_current_room')).toBeNull();
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).toHaveBeenCalledWith('room-1');
    expect(socketApiMock.leaveRoom).toHaveBeenCalledWith('room-1');
    expect(await screen.findByText('errorRoomNoLongerExists')).toBeTruthy();
  });

  it('rolls back to the verified room and reopens password entry after a rejected switch', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    renderPage();
    fireEvent.click(await screen.findByTestId('select-room-1'));
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1'));

    socketApiMock.joinRoom.mockRejectedValueOnce(new RoomSessionProtocolError(
      'ROOM_PASSWORD_REQUIRED_OR_INCORRECT',
      'Room password is required or incorrect',
    ));
    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });
    expect((await screen.findByTestId('room-join-modal')).getAttribute('data-room-id')).toBe('room-2');
    expect(screen.getByTestId('room-join-modal').getAttribute('data-password')).toBe('true');
    expect(screen.getByTestId('room-join-modal').getAttribute('data-rejected')).toBe('false');
    expect(screen.queryByText('Room password is required or incorrect')).toBeNull();
  });

  it('does not let a stale permissions fetch overwrite a newer permissions push', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockResolvedValueOnce({ room: room(), memberCount: 2 });
    let resolvePermissions: (value: RoomPermissions) => void = () => {};
    const pendingPermissions = new Promise<RoomPermissions>((resolve) => {
      resolvePermissions = resolve;
    });
    socketApiMock.getRoomPermissions.mockReturnValueOnce(pendingPermissions);

    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));
    act(() => {
      socketMock.trigger('room_permissions', permissions({ canPost: false }));
    });
    expect(screen.getByTestId('chat-room-view').getAttribute('data-can-post')).toBe('false');

    await act(async () => {
      resolvePermissions(permissions({ canPost: true }));
      await pendingPermissions;
    });
    expect(screen.getByTestId('chat-room-view').getAttribute('data-can-post')).toBe('false');
  });

  it('keeps the room shell when restore fails due to a transient network error', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockRejectedValue(new Error('Timed out while joining room'));

    renderPage();

    expect((await screen.findByTestId('chat-room-view')).getAttribute('data-room-id')).toBe('room-1');
    await waitFor(() => {
      expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined);
    });
    expect(localStorage.getItem('roomtalk_current_room')).not.toBeNull();
    expect(await screen.findByText('errorRestoringRoom')).toBeTruthy();
    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-retained-access')).toBe('false');
    expect(messageCacheMock.invalidateCachedRoomMessageWindow).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('share-room'));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    socketApiMock.joinRoom.mockResolvedValue({
      room: room(),
      permissions: permissions(),
      memberCount: 5,
    });
    fireEvent.click(screen.getByTestId('retry-room-session'));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });
  });

  it('restores saved access immediately while a cold-start rejoin is pending', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    saveCurrentRoomPermissions(permissions());
    let resolveJoin: (value: unknown) => void = () => {};
    const pendingJoin = new Promise((resolve) => {
      resolveJoin = resolve;
    });
    socketApiMock.joinRoom.mockReturnValue(pendingJoin);

    renderPage();

    const roomView = await screen.findByTestId('chat-room-view');
    expect(roomView.getAttribute('data-session-ready')).toBe('false');
    expect(roomView.getAttribute('data-session-restoring')).toBe('true');
    expect(roomView.getAttribute('data-retained-access')).toBe('true');
    expect(roomView.getAttribute('data-can-post')).toBe('true');
    fireEvent.click(screen.getByTestId('share-room'));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());

    await act(async () => {
      resolveJoin({ room: room(), permissions: permissions({ canPost: false }), memberCount: 2 });
      await pendingJoin;
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
      expect(screen.getByTestId('chat-room-view').getAttribute('data-can-post')).toBe('false');
    });
  });

  it('keeps saved access after a transient cold-start restore failure', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    saveCurrentRoomPermissions(permissions());
    socketApiMock.joinRoom.mockRejectedValue(new Error('Timed out while joining room'));

    renderPage();

    const roomView = await screen.findByTestId('chat-room-view');
    await waitFor(() => expect(screen.getByText('errorRestoringRoom')).toBeTruthy());
    expect(roomView.getAttribute('data-session-ready')).toBe('false');
    expect(roomView.getAttribute('data-retained-access')).toBe('true');
    expect(roomView.getAttribute('data-can-post')).toBe('true');
    expect(localStorage.getItem('roomtalk_current_room_permissions')).not.toBeNull();
  });

  it('does not restore a permission snapshot owned by another client', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    saveCurrentRoomPermissions(permissions({ clientId: 'client-2' }));
    socketApiMock.joinRoom.mockReturnValue(new Promise(() => {}));

    renderPage();

    const roomView = await screen.findByTestId('chat-room-view');
    expect(roomView.getAttribute('data-session-ready')).toBe('false');
    expect(roomView.getAttribute('data-retained-access')).toBe('false');
    expect(roomView.getAttribute('data-can-post')).toBe('false');
    expect(localStorage.getItem('roomtalk_current_room_permissions')).toBeNull();
  });

  it('renders a stored room immediately but keeps actions locked until rejoin succeeds', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    let resolveJoin: (value: unknown) => void = () => {};
    const pendingJoin = new Promise((resolve) => {
      resolveJoin = resolve;
    });
    socketApiMock.joinRoom.mockReturnValue(pendingJoin);

    renderPage();

    const roomView = await screen.findByTestId('chat-room-view');
    expect(roomView.getAttribute('data-session-ready')).toBe('false');
    expect(roomView.getAttribute('data-restoring')).toBe('true');
    expect(roomView.getAttribute('data-retained-access')).toBe('false');
    fireEvent.click(screen.getByTestId('share-room'));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    await act(async () => {
      resolveJoin({ room: room(), permissions: permissions(), memberCount: 2 });
      await pendingJoin;
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true');
    });
    fireEvent.click(screen.getByTestId('share-room'));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
  });

  it('clears a stale page error when the user navigates to another primary view', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockRejectedValue(new Error('Timed out while joining room'));

    renderPage();

    expect(await screen.findByText('errorRestoringRoom')).toBeTruthy();
    fireEvent.click(screen.getByTestId('navigate-settings'));

    expect(await screen.findByTestId('settings-view')).toBeTruthy();
    expect(screen.queryByText('errorRestoringRoom')).toBeNull();
  });

  it('automatically dismisses a non-blocking page error after eight seconds', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockRejectedValue(new Error('Timed out while joining room'));
    vi.useFakeTimers();

    try {
      renderPage();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.queryByText('errorRestoringRoom')).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      expect(screen.queryByText('errorRestoringRoom')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears a stale global error when a room modal task starts', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    socketApiMock.getRoomById.mockResolvedValue(null);
    renderPage();

    fireEvent.click(await screen.findByTestId('select-missing-room'));
    expect(await screen.findByText('errorRoomNotFound')).toBeTruthy();

    fireEvent.click(screen.getByTestId('open-room-task'));
    expect(screen.queryByText('errorRoomNotFound')).toBeNull();
  });

  it('names the main landmark with the current primary-view heading', async () => {
    localStorage.setItem('roomtalk_current_view', 'rooms');
    renderPage();

    const main = screen.getByRole('main');
    const heading = screen.getByRole('heading', { level: 1, name: 'chatRooms' });
    expect(main.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  it('shows success messages from page actions', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await waitFor(() => expect(screen.getByTestId('share-room')).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByTestId('share-room'));

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalled();
    });
    expect(await screen.findByText('shareSuccess')).toBeTruthy();
  });

  it.each([
    ['share-room', 'shareFailed', 'shareSuccess'],
    ['copy-room-id', 'copyFailed', 'copyRoomIdSuccess'],
  ])('reports only the confirmed outcome for %s and handles a missing clipboard', async (button, failure, success) => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    const write = vi.mocked(navigator.clipboard.writeText);
    let reject!: (error: Error) => void;
    write.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId(button)).toHaveProperty('disabled', false));
    const control = screen.getByTestId(button);
    fireEvent.click(control);
    expect(write).toHaveBeenCalledExactlyOnceWith(button === 'share-room'
      ? window.location.origin + window.location.pathname + '?room=room-1' : room().id);
    expect(screen.queryByText(success)).toBeNull();
    await act(async () => reject(new Error('Clipboard blocked')));
    expect(screen.getByRole('alert').textContent).toContain(failure);
    fireEvent.click(control);
    await screen.findByText(success);
    expect(screen.queryByText(failure)).toBeNull();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await act(async () => { fireEvent.click(control); });
    expect(screen.getByRole('alert').textContent).toContain(failure);
    expect(screen.queryByText(success)).toBeNull();
  });

  it('ignores stale clipboard completion and keeps unrelated errors visible', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    let finish!: () => void;
    vi.mocked(navigator.clipboard.writeText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    socketApiMock.saveRoomToServer.mockRejectedValueOnce(new Error('Could not save this room'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('toggle-save-room')).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByTestId('share-room'));
    fireEvent.click(screen.getByTestId('toggle-save-room'));
    await screen.findByText('Could not save this room');
    expect(socketApiMock.saveRoomToServer).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('copy-room-id'));
    await screen.findByText('copyRoomIdSuccess');
    await act(async () => finish());
    expect(screen.queryByText('shareSuccess')).toBeNull();
    expect(screen.getByText('copyRoomIdSuccess')).toBeTruthy();
    expect(screen.getByText('Could not save this room')).toBeTruthy();
  });

  it('does not bring a late clipboard failure into another view', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    let reject!: (error: Error) => void;
    vi.mocked(navigator.clipboard.writeText).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    renderPage();
    fireEvent.click(await screen.findByTestId('copy-room-id'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(room().id);
    fireEvent.click(screen.getByTestId('navigate-settings'));
    await screen.findByTestId('settings-view');
    await act(async () => reject(new Error('Clipboard blocked')));
    expect(screen.queryByText('copyFailed')).toBeNull();
  });

  it('keeps member count stable and hides the header spinner during a foreground message synchronization', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5'));
    expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');

    socketApiMock.joinRoom.mockClear();
    socketApiMock.getRoomMemberCount.mockReturnValue(null);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => expect(roomSessionMock.resume).toHaveBeenCalledWith('visibility'));
    expect(socketApiMock.joinRoom).not.toHaveBeenCalled();
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
  });

  it('keeps the current member count when a reconnect acknowledgement omits it', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5');

    socketApiMock.joinRoom.mockClear();
    socketApiMock.joinRoom.mockResolvedValue({ room: room(), permissions: permissions() });
    socketApiMock.getRoomMemberCount.mockReturnValue(null);

    act(() => {
      socketMock.trigger('disconnect', 'transport close');
      socketMock.trigger('connect');
    });
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledWith('room-1', undefined));
    await waitFor(() => expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('true'));

    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
  });

  it('keeps the verified room shell locked until an uncached manual switch succeeds', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');

    renderPage();

    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5');

    let resolveManualSwitch: (value: unknown) => void = () => {};
    const manualSwitch = new Promise((resolve) => {
      resolveManualSwitch = resolve;
    });
    socketApiMock.joinRoom.mockClear();
    socketApiMock.joinRoom.mockImplementation(() => manualSwitch);
    socketApiMock.getRoomMemberCount.mockReturnValue(null);

    fireEvent.click(screen.getByTestId('sidebar-select-room-2'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('true');
    });
    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-1');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('5');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-session-ready')).toBe('false');

    await act(async () => {
      resolveManualSwitch({
        room: room({ id: 'room-2', name: 'Room 2' }),
        permissions: permissions({ roomId: 'room-2' }),
        memberCount: 8,
      });
      await manualSwitch;
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('8');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
  });

  it('ignores stale restore results after the user switches to another room', async () => {
    let resolveFirstJoin: (value: unknown) => void = () => {};
    const firstJoin = new Promise((resolve) => {
      resolveFirstJoin = resolve;
    });
    socketApiMock.joinRoom.mockImplementation((roomId: string) => {
      if (roomId === 'room-1') {
        return firstJoin;
      }
      return Promise.resolve({
        room: room({ id: 'room-2', name: 'Room 2' }),
        permissions: permissions({ roomId: 'room-2' }),
        memberCount: 8,
      });
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));
    fireEvent.click(screen.getByTestId('select-room-2'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
    });

    await act(async () => {
      resolveFirstJoin({
        room: room({ id: 'room-1', name: 'Room 1' }),
        permissions: permissions(),
        memberCount: 3,
      });
      await firstJoin;
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-room-id')).toBe('room-2');
    expect(screen.getByTestId('chat-room-view').getAttribute('data-member-count')).toBe('8');
  });

  const enabledSchedule = () => ({
    enabled: true,
    timezone: 'UTC',
    windows: [{ days: [1, 2, 3], start: '09:00', end: '17:00' }],
  });

  it('removes the posting schedule when room_updated arrives without one', async () => {
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ postingSchedule: enabledSchedule() }),
      permissions: permissions(),
      memberCount: 2,
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('true');
    });

    // 服务端关闭排期后,广播的房间对象不携带 postingSchedule 键
    act(() => {
      socketMock.trigger('room_updated', room());
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });
  });

  it('drops a stale stored posting schedule when the rejoin ack omits it', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room({ postingSchedule: enabledSchedule() })));
    localStorage.setItem('roomtalk_current_view', 'chat');
    socketApiMock.joinRoom.mockResolvedValue({
      room: room(),
      permissions: permissions(),
      memberCount: 1,
    });

    renderPage();

    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });
  });

  it('ignores a stale room_updated broadcast that arrives after a newer update', async () => {
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ postingSchedule: enabledSchedule(), updatedAt: '2026-06-08T10:00:00.000Z' }),
      permissions: permissions(),
      memberCount: 2,
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('true');
    });

    // 较新的更新:排期已被关闭
    act(() => {
      socketMock.trigger('room_updated', room({ updatedAt: '2026-06-08T10:05:00.000Z' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });

    // 乱序到达的旧广播不得回踩
    act(() => {
      socketMock.trigger('room_updated', room({ postingSchedule: enabledSchedule(), updatedAt: '2026-06-08T10:01:00.000Z' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });
  });

  it('keeps the newer room when a stale rejoin ack resolves after a broadcast', async () => {
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ postingSchedule: enabledSchedule(), updatedAt: '2026-06-08T10:00:00.000Z' }),
      permissions: permissions(),
      memberCount: 2,
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('true');
    });

    act(() => {
      socketMock.trigger('room_updated', room({ updatedAt: '2026-06-08T10:05:00.000Z' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });

    // Socket replacement's join ack carries a room snapshot read before the
    // newer broadcast; it must not roll metadata back.
    let resolveStaleReconnect: (value: unknown) => void = () => {};
    socketApiMock.joinRoom.mockImplementation(() => new Promise(resolve => {
      resolveStaleReconnect = resolve;
    }));
    act(() => {
      socketMock.trigger('disconnect', 'transport close');
      socketMock.trigger('connect');
    });
    await waitFor(() => expect(socketApiMock.joinRoom.mock.calls.length).toBeGreaterThanOrEqual(2));
    await act(async () => {
      resolveStaleReconnect({
        room: room({ postingSchedule: enabledSchedule(), updatedAt: '2026-06-08T10:02:00.000Z' }),
        permissions: permissions(),
        memberCount: 2,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });
  });

  it('keeps the header spinner hidden for fast background rejoins', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
    });

    vi.useFakeTimers();
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        // 健康场景:rejoin 在宽限期内完成
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a reconnecting spinner when a background rejoin stays pending past the grace period', async () => {
    localStorage.setItem('roomtalk_current_room', JSON.stringify(room()));
    localStorage.setItem('roomtalk_current_view', 'chat');
    renderPage();
    await waitFor(() => expect(socketApiMock.joinRoom).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
    });

    let resolveSlowJoin: (value: unknown) => void = () => {};
    socketApiMock.joinRoom.mockImplementation(() => new Promise((resolve) => {
      resolveSlowJoin = resolve;
    }));

    vi.useFakeTimers();
    try {
      act(() => {
        socketMock.trigger('disconnect', 'transport close');
        socketMock.trigger('connect');
      });
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(399);
      });
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('true');

      await act(async () => {
        resolveSlowJoin({ room: room(), permissions: permissions(), memberCount: 2 });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByTestId('chat-room-view').getAttribute('data-restoring')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the newer broadcast when a stale rejoin ack resolves before React commits', async () => {
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ postingSchedule: enabledSchedule(), updatedAt: '2026-04-08T00:00:01.000Z' }),
      permissions: permissions(),
      memberCount: 2,
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));
    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('true');
    });

    // 启动一个后台恢复,ack 挂起
    let resolveStaleRejoin: (value: unknown) => void = () => {};
    socketApiMock.joinRoom.mockImplementation(() => new Promise((resolve) => {
      resolveStaleRejoin = resolve;
    }));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // 同一批次(React commit 之前):先到 room_updated(v3, 排期已关),
    // 再 resolve 携带 v2 旧状态的 rejoin ack —— v3 不得被回踩
    await act(async () => {
      socketMock.trigger('room_updated', room({ updatedAt: '2026-04-08T00:00:03.000Z' }));
      resolveStaleRejoin({
        room: room({ postingSchedule: enabledSchedule(), updatedAt: '2026-04-08T00:00:02.000Z' }),
        permissions: permissions(),
        memberCount: 2,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
  });

  it('applies the settings ack room without waiting for the broadcast', async () => {
    socketApiMock.joinRoom.mockResolvedValue({
      room: room({ postingSchedule: enabledSchedule() }),
      permissions: permissions(),
      memberCount: 2,
    });

    renderPage();
    fireEvent.click(screen.getByTestId('select-room-1'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('true');
    });

    // RoomSettingsModal 保存成功后用 ack 房间直接更新本地状态(read-your-write)
    fireEvent.click(screen.getByTestId('apply-settings-ack'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-view').getAttribute('data-posting-enabled')).toBe('false');
    });
  });
});
