import { default as io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { bindLegacyAIStorage, clearStoredUsername, getStoredUsername, saveCurrentRoom, saveUsername } from './appPersistence';
import { apiPath } from './apiBase';
import {
  A2UIActionEvent,
  AudioTranscription,
  CodeAgentBackend,
  CodeAgentMode,
  MediaKind,
  Message,
  MessageReactionType,
  Room,
  RoomClientLookup,
  RoomMediaHistoryKindFilter,
  RoomMediaHistoryPage,
  RoomMemberEvent,
  RoomEventPagePayload,
  RoomOnlineMember,
  RoomPermissions,
  RoomPostingSchedule,
  AICostTotalEvent,
  RoomRoleMember,
  RoomSnapshotPayload,
  RoomType,
} from './types';
import type { CodexPermissionMode, CodexReasoningEffort, CodexServiceTier } from './codexSettings';
import { clearPersistentCachesForClient } from './persistentCacheLifecycle';
import { logRoomSessionDiagnostic } from './roomDiagnostics';
import { signalPersonalAgentUpdate } from './personalAgentUpdates';
import {
  RoomSessionController,
  type RoomSessionRegisterAck,
  type RoomSessionResult,
  type RoomSessionSource,
} from './roomSessionController';

// Get client ID from local storage or create a new one
// This ID persists across browser sessions and uniquely identifies the user
const getClientId = (): string => {
  let clientId = localStorage.getItem('clientId');
  if (!clientId) {
    clientId = uuidv4();
    localStorage.setItem('clientId', clientId);
  }
  return clientId;
};

export const getCurrentClientId = (): string => getClientId();

const getBrowserInstanceId = (): string => {
  let id = localStorage.getItem('browserInstanceId');
  if (!id) {
    id = uuidv4();
    localStorage.setItem('browserInstanceId', id);
  }
  return id;
};

// Store room member counts
const roomMemberCounts = new Map<string, number>();

// Store callbacks for room member change events
const roomMemberChangeCallbacks: ((event: RoomMemberEvent) => void)[] = [];
const usernameAdoptedCallbacks: ((username: string) => void)[] = [];
// Store the latest username so it can be re-sent on every (re)connection
let currentUsername = getStoredUsername();
type UsernameChange = 'initialize' | 'save';
let pendingUsernameChange: UsernameChange | null = null;
const SEND_MESSAGE_ACK_TIMEOUT_MS = 15000;
const SOCKET_CONNECT_WAIT_TIMEOUT_MS = 45000;
const WORKSPACE_FILE_PREVIEW_ACK_TIMEOUT_MS = 10 * 60 * 1000;
const WORKSPACE_REVISION_RESTORE_ACK_TIMEOUT_MS = 15 * 60 * 1000;
const ROOM_LOOKUP_TIMEOUT_MS = 30000;
const CLIENT_AUTH_TOKEN_KEY = 'clientAuthToken';
export type RoomJoinResult = RoomSessionResult;

type SocketAckResponse = {
  success: boolean;
  code?: string;
  error?: string;
  message?: unknown;
};

export class SocketRequestError extends Error {
  constructor(
    public readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'SocketRequestError';
  }
}

type CreateRoomAckResponse = SocketAckResponse & {
  roomId?: string;
};

export type CreateRoomOptions = {
  password?: string;
  postingSchedule?: RoomPostingSchedule | null;
  type?: RoomType;
  codeAgentBackend?: CodeAgentBackend;
};

type SendMessageAckResponse = SocketAckResponse & {
  message?: Message;
};

type EditMessageAckResponse = SocketAckResponse & {
  updatedMessage?: Message;
};

type RoomSnapshotAckResponse = SocketAckResponse & {
  snapshot?: RoomSnapshotPayload;
};

type RoomEventsAckResponse = SocketAckResponse & {
  events?: RoomEventPagePayload;
};

type RoomAICostAckResponse = SocketAckResponse & {
  cost?: AICostTotalEvent;
};

type SendMessageAndAskAIAckResponse = SocketAckResponse & {
  userMessage?: Message;
  aiMessageId?: string;
  aiStarted?: boolean;
  aiError?: string;
};

type CodeAgentWorkspaceSnapshotAckResponse = SocketAckResponse & {
  snapshot?: unknown;
};

type CodeWorkspaceEntriesAckResponse = SocketAckResponse & {
  entries?: unknown[];
  truncated?: boolean;
};

type CodeWorkspaceFileAckResponse = SocketAckResponse & {
  file?: unknown;
};

type CodeWorkspaceDiffAckResponse = SocketAckResponse & {
  diff?: unknown;
};

type CodeWorkspaceRefsAckResponse = SocketAckResponse & {
  refs?: unknown;
};

type CodeWorkspaceEntryAckResponse = SocketAckResponse & {
  entry?: unknown;
};

export type CodeAgentCheckpointRestoreResponse = SocketAckResponse & {
  restoredPaths?: string[];
  conflictPaths?: string[];
  unavailablePaths?: string[];
  sessionId?: string;
  sourceRevisionId?: string;
  targetRevisionId?: string;
  resultRevisionId?: string;
  alreadyAtTarget?: boolean;
};

type CodeWorkspaceAssetUrlAckResponse = SocketAckResponse & {
  asset?: unknown;
};

type CodeWorkspaceFilePreviewAckResponse = SocketAckResponse & {
  preview?: unknown;
};

type CodeWorkspacePreviewSessionAckResponse = SocketAckResponse & {
  session?: unknown;
  sessions?: unknown[];
};

type CodeWorkspacePreviewTargetAckResponse = SocketAckResponse & {
  target?: unknown;
};

type CodeWorkspacePreviewServersAckResponse = SocketAckResponse & {
  servers?: unknown[];
};

type CodeWorkspaceTerminalSessionAckResponse = SocketAckResponse & {
  session?: unknown;
  sessions?: unknown[];
};

type CodexThreadListAckResponse = SocketAckResponse & {
  threads?: unknown[];
  nextCursor?: string | null;
  backwardsCursor?: string | null;
};

type CodexThreadReadAckResponse = SocketAckResponse & {
  thread?: unknown;
};

type RoomAckResponse = SocketAckResponse & {
  room?: Room;
};

type RoomListAckResponse = SocketAckResponse & {
  rooms?: Room[];
};

export type ClientAuthStatus = {
  clientId: string;
  hasPassword: boolean;
  hasAccount?: boolean;
};

type ClientAuthResponse = ClientAuthStatus & {
  clientAuthToken: string;
  nickname?: string | null;
};

export type ClientAccountInfo = {
  accountId: string;
  primaryClientId: string;
  provider: 'google' | 'password';
  googleLinked: boolean;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  avatarUrl?: string;
  lastLoginAt?: string;
};

export type AccountEntitlementInfo = {
  accountId?: string;
  tier: 'guest' | 'free' | 'pro' | 'priority';
  status: 'active' | 'past_due' | 'cancelled';
  effectiveTier: 'guest' | 'free' | 'pro' | 'priority';
  creditBalanceUsd: number;
  lifetimeUsageUsd: number;
  creditState: 'available' | 'exhausted';
  queuePriority: number;
  creditUnlimited?: boolean;
  monthlyCreditAllowanceUsd?: number;
  monthlyCreditRemainingUsd?: number;
  monthlyCreditPeriodStart?: string;
  monthlyCreditPeriodEnd?: string;
  priorityOverride?: number;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  externalProvider?: string;
  updatedAt: string;
};

export type ClientAccountStatus = {
  clientId: string;
  hasPassword: boolean;
  googleConfigured: boolean;
  account: ClientAccountInfo | null;
  roles: Array<'admin'>;
  entitlement: AccountEntitlementInfo | null;
};

export type AuthConfig = {
  googleConfigured: boolean;
};

type GoogleAuthResponse = ClientAuthResponse & {
  account: ClientAccountInfo;
};

type RoomPermissionsAckResponse = SocketAckResponse & {
  permissions?: RoomPermissions;
};

type RoomRoleMembersAckResponse = SocketAckResponse & {
  members?: RoomRoleMember[];
};

type RoomClientLookupAckResponse = SocketAckResponse & {
  client?: RoomClientLookup;
};

export const sendA2UIAction = (payload: {
  roomId: string;
  messageId: string;
  action: A2UIActionEvent;
  systemPrompt?: string;
  roleName?: string;
  model?: string;
  maxContextMessages?: number;
}): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'a2ui_action',
    payload,
    'Timed out while sending UI action',
    'Failed to send UI action',
  ).then(() => undefined)
);

// Get current member count for a room
export const getRoomMemberCount = (roomId: string): number | null => {
  return roomMemberCounts.get(roomId) ?? null;
};

const sendPendingUsername = () => {
  if (!pendingUsernameChange || !socket.connected || localStorage.getItem('clientId') !== clientId) return;
  pendingUsernameChange = null;
  socket.emit('set_username', currentUsername);
};

export const setUsername = (username: string, change: UsernameChange = 'save'): void => {
  if (!username || localStorage.getItem('clientId') !== clientId) return;
  currentUsername = username;
  pendingUsernameChange = change;
  if (socket.connected) {
    ensureRegisteredSocket()
      .then(sendPendingUsername)
      .catch((error) => {
        console.error('Failed to register socket before updating username:', error);
      });
  }
};

// Fetch the list of online members (with nicknames) for a room
export const getRoomMembers = (roomId: string): Promise<RoomOnlineMember[]> => {
  return emitWithAck<SocketAckResponse & { members?: RoomOnlineMember[] }>(
    'get_room_members',
    { roomId },
    'Timed out while getting room members',
    'Failed to get room members',
  ).then((response) => response.members || []);
};

export const getRoomRoleMembers = (roomId: string): Promise<RoomRoleMember[]> => {
  return emitWithAck<RoomRoleMembersAckResponse>(
    'get_room_role_members',
    { roomId },
    'Timed out while getting room administrators',
    'Failed to get room administrators',
  ).then((response) => response.members || []);
};

export const lookupRoomClient = (roomId: string, targetClientId: string): Promise<RoomClientLookup> => {
  return emitWithAck<RoomClientLookupAckResponse>(
    'lookup_room_client',
    { roomId, targetClientId },
    'Timed out while checking user',
    'Failed to check user',
  ).then((response) => {
    if (!response.client) {
      throw new Error('Server did not return user details');
    }
    return response.client;
  });
};

export const getClientAuthToken = (): string | null => {
  const token = localStorage.getItem(CLIENT_AUTH_TOKEN_KEY)?.trim();
  return token || null;
};

export const setClientAuthToken = (token: string): void => {
  localStorage.setItem(CLIENT_AUTH_TOKEN_KEY, token);
};

export const clearClientAuthToken = (): void => {
  localStorage.removeItem(CLIENT_AUTH_TOKEN_KEY);
};

export const withClientAuthBody = <TBody extends Record<string, unknown>>(body: TBody): TBody & { clientAuthToken?: string } => {
  const token = getClientAuthToken();
  return token ? { ...body, clientAuthToken: token } : body;
};

// clientId acts as a bearer secret, so send it (and the auth token) as request
// headers instead of query params — query strings leak into browser history,
// proxy/CDN access logs, and the Referer header. The server reads X-Client-Id
// (falling back to ?clientId= for older clients) and X-Client-Auth-Token.
const clientAuthHeaders = (id: string = getClientId()): Record<string, string> => {
  const headers: Record<string, string> = { 'X-Client-Id': id };
  const token = getClientAuthToken();
  if (token) {
    headers['X-Client-Auth-Token'] = token;
  }
  return headers;
};

// Create and configure Socket connection
const createSocketConnection = (): Socket => {
  const socketUrl = import.meta.env.VITE_SOCKET_URL;
  // 强化的Socket.io配置，添加自动重连和超时设置
  const socket = io(socketUrl, {
    reconnection: true,          // 启用自动重连
    reconnectionAttempts: 10,    // 最大重连尝试次数
    reconnectionDelay: 1000,     // 初始重连延迟(ms)
    reconnectionDelayMax: 5000,  // 最大重连延迟(ms)
    timeout: 20000,              // 连接超时时间(ms)
    autoConnect: true,           // 创建实例时自动连接
    transports: ['websocket'],   // 强制使用WebSocket
    upgrade: false,              // 禁用自动升级
  });
  
  // Register client ID when socket connection is established
  // This associates the persistent clientId with the temporary socket.id
  socket.on('connect', () => {
    logRoomSessionDiagnostic('transport-connected', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      transport: socket.io.engine?.transport?.name ?? null,
      clientId: getClientId(),
      browserInstanceId: getBrowserInstanceId(),
    });
  });
  
  // Handle connection errors
  socket.on('connect_error', (error: Error) => {
    console.error('Socket connection error:', error);
    logRoomSessionDiagnostic('transport-connect-error', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      error: error.message,
    });
  });
  
  // Handle disconnection
  socket.on('disconnect', (reason: string) => {
    logRoomSessionDiagnostic('transport-disconnected', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      reason,
    });
  });

  // Handle reconnection events
  socket.io.on('reconnect', (attemptNumber: number) => {
    logRoomSessionDiagnostic('transport-reconnected', {
      attemptNumber,
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
    });
  });

  socket.io.on('reconnect_attempt', (attemptNumber: number) => {
    logRoomSessionDiagnostic('transport-reconnect-attempt', {
      attemptNumber,
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
    });
  });

  socket.io.on('reconnect_error', (error: Error) => {
    logRoomSessionDiagnostic('transport-reconnect-error', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      error: error.message,
    });
  });

  socket.io.on('reconnect_failed', () => {
    // Exhausting retries leaves socket.active true. Release the stopped
    // manager subscription so the next room operation can reconnect.
    socket.disconnect();
    logRoomSessionDiagnostic('transport-reconnect-failed', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
    });
  });

  // Handle room member changes (join/leave events)
  socket.on('room_member_change', (event: RoomMemberEvent) => {
    roomMemberCounts.set(event.roomId, event.count);
    
    roomMemberChangeCallbacks.forEach(callback => callback(event));
  });
  
  return socket;
};

export const ensureRegisteredSocket = (timeoutMs = SEND_MESSAGE_ACK_TIMEOUT_MS): Promise<void> => (
  roomSessionController.ensureRegistered(timeoutMs)
);

type EmitWithAckOptions = {
  retryOnSocketReconnect?: boolean;
  retryOnNotRegistered?: boolean;
  timeoutMs?: number;
  onLateResponse?: (response: SocketAckResponse) => void;
};

const isRetryableSocketDisconnectError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message === 'Socket disconnected before sending message' ||
    error.message === 'Socket disconnected while waiting for server acknowledgement'
  );
};

const emitWithAck = <TResponse extends SocketAckResponse>(
  event: string,
  payload: unknown,
  timeoutMessage: string,
  fallbackError: string,
  options: EmitWithAckOptions = {},
): Promise<TResponse> => {
  const emitOnce = (): Promise<TResponse> => ensureRegisteredSocket().then(() => new Promise<TResponse>((resolve, reject) => {
    if (!socket.connected) {
      reject(new Error('Socket disconnected before sending message'));
      return;
    }

    let settled = false;
    let timeoutId: number;

    function cleanup() {
      window.clearTimeout(timeoutId);
      socket.off('disconnect', handleDisconnect);
    }

    function settle(fn: () => void) {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      fn();
    }

    function handleDisconnect() {
      settle(() => reject(new Error('Socket disconnected while waiting for server acknowledgement')));
    }

    timeoutId = window.setTimeout(() => {
      settle(() => reject(new Error(timeoutMessage)));
    }, options.timeoutMs ?? SEND_MESSAGE_ACK_TIMEOUT_MS);

    socket.once('disconnect', handleDisconnect);
    socket.emit(event, payload, (response: TResponse) => {
      if (settled) {
        options.onLateResponse?.(response);
        return;
      }
      settle(() => {
        if (response?.success) {
          resolve(response);
          return;
        }
        const message = typeof response?.message === 'string' ? response.message : undefined;
        reject(new SocketRequestError(response?.code || null, response?.error || message || fallbackError));
      });
    });
  }));

  return emitOnce().catch((error) => {
    if (options.retryOnSocketReconnect && isRetryableSocketDisconnectError(error)) {
      return emitOnce();
    }
    if (
      options.retryOnNotRegistered
      && error instanceof SocketRequestError
      && error.code === 'NOT_REGISTERED'
    ) {
      roomSessionController.refreshRegistration();
      return emitOnce();
    }
    throw error;
  });
};

export const joinRoom = (
  roomId: string,
  password?: string,
  source: RoomSessionSource = 'manual',
): Promise<RoomJoinResult> => roomSessionController.selectRoom({ roomId, password, source });

export const ensureRoomJoined = (
  roomId: string,
  source: RoomSessionSource = 'retry',
): Promise<RoomJoinResult> => roomSessionController.ensureRoom(roomId, source);

export const leaveRoom = (roomId: string) => roomSessionController.leaveRoom(roomId);

export const resetRoomJoinStateForTests = () => roomSessionController.resetForTests();

// Create a new room
export const createRoom = (
  roomName: string,
  description?: string,
  optionsOrPassword?: CreateRoomOptions | string,
  legacyPostingSchedule?: RoomPostingSchedule | null,
): Promise<string> => {
  const options: CreateRoomOptions = typeof optionsOrPassword === 'string'
    ? { password: optionsOrPassword, postingSchedule: legacyPostingSchedule }
    : (optionsOrPassword || {});

  return ensureRegisteredSocket().then(() => new Promise<string>((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Timed out while creating room'));
    }, SEND_MESSAGE_ACK_TIMEOUT_MS);

    socket.emit('create_room', {
      name: roomName,
      description,
      password: options.password,
      postingSchedule: options.postingSchedule,
      type: options.type || 'chat',
      codeAgentBackend: options.codeAgentBackend,
    }, (response: string | CreateRoomAckResponse) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);

      if (typeof response === 'string' && response) {
        resolve(response);
        return;
      }

      if (typeof response === 'object' && response?.success && response.roomId) {
        resolve(response.roomId);
        return;
      }

      const error = typeof response === 'object' && response ? response.error : undefined;
      reject(new Error(error || 'Failed to create room'));
    });
  }));
};

export const renameRoom = (roomId: string, name: string): Promise<Room> => {
  return emitWithAck<RoomAckResponse>(
    'rename_room',
    { roomId, name },
    'Timed out while renaming room',
    'Failed to rename room',
  ).then((response) => {
    if (!response.room) {
      throw new Error('Failed to rename room');
    }
    return response.room;
  });
};

export const saveRoomToServer = (roomId: string): Promise<Room> => {
  return emitWithAck<RoomAckResponse>(
    'save_room',
    { roomId },
    'Timed out while saving room',
    'Failed to save room',
  ).then((response) => {
    if (!response.room) {
      throw new Error('Server did not return saved room');
    }
    return response.room;
  });
};

export const unsaveRoomFromServer = (roomId: string): Promise<void> => {
  return emitWithAck<SocketAckResponse>(
    'unsave_room',
    { roomId },
    'Timed out while removing saved room',
    'Failed to remove saved room',
  ).then(() => undefined);
};

export const getSavedRoomsFromServer = (): Promise<Room[]> => {
  return emitWithAck<RoomListAckResponse>(
    'get_saved_rooms',
    {},
    'Timed out while getting saved rooms',
    'Failed to get saved rooms',
  ).then((response) => response.rooms || []);
};

export const getRoomsFromServer = (): Promise<Room[]> => {
  return emitWithAck<RoomListAckResponse>(
    'get_rooms',
    {},
    'Timed out while getting rooms',
    'Failed to get rooms',
  ).then((response) => response.rooms || []);
};

export const getRoomPermissions = (roomId: string): Promise<RoomPermissions> => {
  return emitWithAck<RoomPermissionsAckResponse>(
    'get_room_permissions',
    { roomId },
    'Timed out while getting room permissions',
    'Failed to get room permissions',
  ).then((response) => {
    if (!response.permissions) {
      throw new Error('Server did not return room permissions');
    }
    return response.permissions;
  });
};

export const clearRoomMessages = (roomId: string, confirmation: string): Promise<void> => {
  return emitWithAck<SocketAckResponse>(
    'clear_room_messages',
    { roomId, confirmation },
    'Timed out while clearing room history',
    'Failed to clear room history',
  ).then(() => undefined);
};

export const updateRoomSettings = (params: {
  roomId: string;
  password?: string;
  clearPassword?: boolean;
  postingSchedule?: RoomPostingSchedule | null;
  codeAgentAccess?: Room['codeAgentAccess'] | null;
  codeAgentMode?: Room['codeAgentMode'] | null;
  codeAgentBackend?: Room['codeAgentBackend'] | null;
}): Promise<Room> => {
  return emitWithAck<RoomAckResponse>(
    'update_room_settings',
    params,
    'Timed out while updating room settings',
    'Failed to update room settings',
  ).then((response) => {
    if (!response.room) {
      throw new Error('Server did not return updated room');
    }
    return response.room;
  });
};

export const setRoomAdmin = (roomId: string, targetClientId: string): Promise<void> => {
  return emitWithAck<SocketAckResponse>(
    'set_room_admin',
    { roomId, targetClientId },
    'Timed out while adding administrator',
    'Failed to add administrator',
  ).then(() => undefined);
};

export const removeRoomAdmin = (roomId: string, targetClientId: string): Promise<void> => {
  return emitWithAck<SocketAckResponse>(
    'remove_room_admin',
    { roomId, targetClientId },
    'Timed out while removing administrator',
    'Failed to remove administrator',
  ).then(() => undefined);
};

export const removeRoomMember = (roomId: string, targetClientId: string): Promise<void> => {
  return emitWithAck<SocketAckResponse>(
    'remove_room_member',
    { roomId, targetClientId },
    'Timed out while removing room member',
    'Failed to remove room member',
  ).then(() => undefined);
};

export const transferRoomOwnership = (roomId: string, targetClientId: string): Promise<Room> => {
  return emitWithAck<RoomAckResponse>(
    'transfer_room_ownership',
    { roomId, targetClientId },
    'Timed out while transferring ownership',
    'Failed to transfer ownership',
  ).then((response) => {
    if (!response.room) {
      throw new Error('Server did not return updated room');
    }
    return response.room;
  });
};

// Send message to a specific room
export const sendMessage = (
  content: string,
  roomId: string,
  messageType: 'text' = 'text',
  username?: string,
  avatar?: { text: string; color: string },
  replyToMessageId?: string,
  clientMessageId?: string,
  clientBatch?: { id: string; index: number },
): Promise<Message> => {
  return emitWithAck<SendMessageAckResponse>(
    'send_message',
    {
      content,
      roomId,
      messageType,
      username,
      avatar,
      replyToMessageId,
      clientMessageId,
      clientBatchId: clientBatch?.id,
      clientBatchIndex: clientBatch?.index,
    },
    'Timed out while saving message',
    'Failed to save message',
  ).then((response) => {
    if (!response.message) {
      throw new Error('Server did not return saved message');
    }

    return response.message;
  });
};

// Send a sticker as a message. Unlike media, this never uploads bytes: it sends a
// stable catalog reference (stickerId) over the same send_message channel.
export const sendSticker = (
  stickerId: string,
  roomId: string,
  username?: string,
  avatar?: { text: string; color: string },
  replyToMessageId?: string,
  clientMessageId?: string,
): Promise<Message> => {
  return emitWithAck<SendMessageAckResponse>(
    'send_message',
    { content: stickerId, roomId, messageType: 'sticker', username, avatar, replyToMessageId, clientMessageId },
    'Timed out while sending sticker',
    'Failed to send sticker',
  ).then((response) => {
    if (!response.message) {
      throw new Error('Server did not return saved sticker message');
    }
    return response.message;
  });
};

export const editMessage = (roomId: string, messageId: string, newContent: string): Promise<Message> => (
  emitWithAck<EditMessageAckResponse>(
    'edit_message',
    { roomId, messageId, newContent },
    'Timed out while editing message',
    'Failed to edit message',
  ).then(response => {
    if (!response.updatedMessage) {
      throw new SocketRequestError('INVALID_EDIT_RESPONSE', 'Server did not return the edited message');
    }
    return response.updatedMessage;
  })
);

export const setMessageReaction = (
  roomId: string,
  messageId: string,
  reaction: MessageReactionType | null,
): Promise<Message> => (
  emitWithAck<EditMessageAckResponse>(
    'set_message_reaction',
    { roomId, messageId, reaction },
    'Timed out while updating message reaction',
    'Failed to update message reaction',
  ).then(response => {
    if (!response.updatedMessage) {
      throw new SocketRequestError('INVALID_REACTION_RESPONSE', 'Server did not return the updated message');
    }
    return response.updatedMessage;
  })
);

export const deleteMessage = (roomId: string, messageId: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'delete_message',
    { roomId, messageId },
    'Timed out while deleting message',
    'Failed to delete message',
  ).then(() => undefined)
);

export const requestRoomSnapshot = (request: {
  requestId: string;
  roomId: string;
  beforeMessageId?: string;
  limit?: number;
}): Promise<RoomSnapshotPayload> => (
  emitWithAck<RoomSnapshotAckResponse>(
    'get_room_snapshot',
    request,
    'Timed out while loading the room snapshot',
    'Failed to load the room snapshot',
  ).then(response => {
    if (
      !response.snapshot
      || response.snapshot.requestId !== request.requestId
      || response.snapshot.roomId !== request.roomId
      || response.snapshot.room?.id !== request.roomId
    ) {
      throw new SocketRequestError('INVALID_SNAPSHOT_RESPONSE', 'Server returned an invalid room snapshot response');
    }
    return response.snapshot;
  })
);

export const requestRoomAICost = (roomId: string): Promise<AICostTotalEvent> => (
  emitWithAck<RoomAICostAckResponse>(
    'get_room_ai_cost',
    { roomId },
    'Timed out while loading room cost',
    'Failed to load room cost',
  ).then(response => {
    if (
      !response.cost
      || response.cost.roomId !== roomId
      || response.cost.currency !== 'USD'
      || !Number.isFinite(response.cost.totalUsd)
    ) {
      throw new SocketRequestError('INVALID_COST_RESPONSE', 'Server returned an invalid room cost response');
    }
    return response.cost;
  })
);

export const requestRoomEvents = (request: {
  requestId: string;
  roomId: string;
  afterSeq: number;
  limit?: number;
  maxBytes?: number;
}): Promise<RoomEventPagePayload> => (
  emitWithAck<RoomEventsAckResponse>(
    'get_room_events',
    request,
    'Timed out while loading room events',
    'Failed to load room events',
  ).then(response => {
    if (
      !response.events
      || response.events.requestId !== request.requestId
      || response.events.roomId !== request.roomId
    ) {
      throw new SocketRequestError('INVALID_EVENT_RESPONSE', 'Server returned an invalid room event response');
    }
    return response.events;
  })
);

type CreateMediaUploadResponse = {
  assetId: string;
  uploadUrl: string;
  objectKey: string;
  expiresAt: string;
};

export type PreparedMediaUpload = {
  assetId: string;
  objectKey: string;
  roomId: string;
  kind: MediaKind;
  mimeType: string;
  byteSize: number;
  filename?: string;
};

export { apiPath };

const readApiError = async (response: Response, fallback: string): Promise<{ error: string; code?: string }> => {
  try {
    const payload = await response.json();
    if (typeof payload?.error === 'string') {
      return payload;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return { error: fallback };
};

const parseApiError = async (response: Response, fallback: string) => (await readApiError(response, fallback)).error;

const postJson = async <T>(path: string, body: unknown, options: { signal?: AbortSignal } = {}): Promise<T> => {
  const response = await fetch(apiPath(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const { error, code } = await readApiError(response, 'Request failed');
    throw Object.assign(new Error(error), typeof code === 'string' ? { code } : {});
  }
  return response.json() as Promise<T>;
};

export const getClientAuthStatus = async (targetClientId = getClientId()): Promise<ClientAuthStatus> => {
  const response = await fetch(apiPath(`/api/client-auth/${encodeURIComponent(targetClientId)}/status`), {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load User ID login status'));
  }
  return response.json() as Promise<ClientAuthStatus>;
};

export const getAuthConfig = async (): Promise<AuthConfig> => {
  const response = await fetch(apiPath('/api/auth/config'), { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load authentication configuration'));
  }
  return response.json() as Promise<AuthConfig>;
};

export const getClientAccountStatus = async (targetClientId = getClientId()): Promise<ClientAccountStatus | null> => {
  const response = await fetch(apiPath('/api/auth/account'), {
    cache: 'no-store',
    headers: clientAuthHeaders(targetClientId),
  });
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load account status'));
  }
  return response.json() as Promise<ClientAccountStatus>;
};

export const disconnectGoogleAccount = async (
  targetClientId = getClientId(),
): Promise<ClientAccountStatus> => {
  const response = await fetch(apiPath('/api/auth/google'), {
    method: 'DELETE',
    headers: clientAuthHeaders(targetClientId),
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to disconnect Google account'));
  }
  return response.json() as Promise<ClientAccountStatus>;
};

// The room controller can replay a protected join, including the password, on reconnect.
// A different account must start with a new socket and no pending room selection.
const disconnectAccount = () => {
  const { roomId } = roomSessionController.getSnapshot();
  if (roomId) roomSessionController.leaveRoom(roomId);
  socket.disconnect();
  roomMemberCounts.clear();
};

// The browser may have switched accounts in another tab before a response
// or local cache cleanup finishes. Only mutate the session that started it.
const assertCurrentAccount = (expectedToken?: string | null) => {
  const token = getClientAuthToken();
  if (localStorage.getItem('clientId') !== clientId || (expectedToken !== undefined && token !== expectedToken)) {
    throw new Error('Account changed');
  }
  return token;
};

const clearAccountSession = () => {
  disconnectAccount();
  saveCurrentRoom(null);
  localStorage.removeItem('roomtalk.personalAgent.activeChat');
};

const adoptAuthenticatedClient = async (response: ClientAuthResponse, token: string | null) => {
  assertCurrentAccount(token);
  if (clientId !== response.clientId) {
    await clearPersistentCachesForClient(clientId);
    assertCurrentAccount(token);
    bindLegacyAIStorage(clientId);
    clearAccountSession();
  }
  const nickname = typeof response.nickname === 'string' ? response.nickname.trim() : '';
  pendingUsernameChange = null;
  if (nickname) {
    currentUsername = nickname;
    saveUsername(nickname);
    usernameAdoptedCallbacks.forEach(callback => callback(nickname));
  } else {
    currentUsername = '';
    clearStoredUsername();
  }
  setClientAuthToken(response.clientAuthToken);
  // Changing clientId tells other tabs to reload with the new credentials.
  localStorage.setItem('clientId', response.clientId);
  if (clientId === response.clientId) roomSessionController.refreshRegistration();
};

export const setClientPassword = async (password: string, currentPassword?: string): Promise<ClientAuthStatus> => {
  const token = assertCurrentAccount();
  const response = await postJson<ClientAuthResponse>('/api/client-auth/password', withClientAuthBody({
    clientId,
    password,
    currentPassword: currentPassword || undefined,
  }));
  assertCurrentAccount(token);
  setClientAuthToken(response.clientAuthToken);
  return { clientId: response.clientId, hasPassword: response.hasPassword };
};

export const loginWithClientPassword = async (targetClientId: string, password: string): Promise<ClientAuthStatus> => {
  const token = assertCurrentAccount();
  const response = await postJson<ClientAuthResponse>('/api/client-auth/login', {
    clientId: targetClientId,
    password,
  });
  await adoptAuthenticatedClient(response, token);
  return { clientId: response.clientId, hasPassword: response.hasPassword };
};

export const loginWithGoogleCredential = async (credential: string): Promise<GoogleAuthResponse> => {
  const token = assertCurrentAccount();
  const response = await postJson<GoogleAuthResponse>('/api/auth/google', withClientAuthBody({
    clientId,
    credential,
    intent: 'sign_in',
  }));
  await adoptAuthenticatedClient(response, token);
  return response;
};

export const logoutClientPasswordSession = async (): Promise<void> => {
  const token = assertCurrentAccount();
  if (token) {
    await postJson('/api/client-auth/logout', {
      clientId,
      clientAuthToken: token,
    }).catch(() => undefined);
  }
  assertCurrentAccount(token);
  clearClientAuthToken();
  clearAccountSession();
  await clearPersistentCachesForClient(clientId);
};

const putMediaObject = async (
  uploadUrl: string,
  file: Blob,
  mimeType: string,
  options: { signal?: AbortSignal; onUploadProgress?: (progress: number) => void } = {},
) => {
  if (options.onUploadProgress || options.signal) {
    await new Promise<void>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new DOMException('Media upload cancelled', 'AbortError'));
        return;
      }
      const request = new XMLHttpRequest();
      const handleAbort = () => request.abort();
      request.open('PUT', apiPath(uploadUrl));
      request.setRequestHeader('Content-Type', mimeType);
      request.upload.onprogress = (event) => {
        if (!event.lengthComputable || event.total <= 0) return;
        options.onUploadProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      };
      request.onload = () => {
        options.signal?.removeEventListener('abort', handleAbort);
        if (request.status >= 200 && request.status < 300) {
          options.onUploadProgress?.(100);
          resolve();
        } else {
          reject(new Error('Failed to upload media object'));
        }
      };
      request.onerror = () => {
        options.signal?.removeEventListener('abort', handleAbort);
        reject(new Error('Failed to upload media object'));
      };
      request.onabort = () => {
        options.signal?.removeEventListener('abort', handleAbort);
        reject(new DOMException('Media upload cancelled', 'AbortError'));
      };
      options.signal?.addEventListener('abort', handleAbort, { once: true });
      request.send(file);
    });
    return;
  }

  const response = await fetch(apiPath(uploadUrl), {
    method: 'PUT',
    headers: { 'Content-Type': mimeType },
    body: file,
  });
  if (!response.ok) {
    throw new Error('Failed to upload media object');
  }
};

export type PrepareMediaUploadParams = {
  file: Blob;
  roomId: string;
  kind: MediaKind;
  mimeType?: string;
  filename?: string;
  signal?: AbortSignal;
  onUploadProgress?: (progress: number) => void;
  onUploadAllocated?: (upload: PreparedMediaUpload) => void;
};

export const prepareMediaUpload = async (params: PrepareMediaUploadParams): Promise<PreparedMediaUpload> => {
  const mimeType = (params.mimeType || params.file.type || `${params.kind}/octet-stream`).toLowerCase();
  const byteSize = params.file.size;
  const upload = await postJson<CreateMediaUploadResponse>('/api/media/uploads', withClientAuthBody({
    clientId,
    roomId: params.roomId,
    kind: params.kind,
    mimeType,
    byteSize,
    filename: params.filename,
  }), { signal: params.signal });

  if (params.signal?.aborted) {
    throw new DOMException('Media upload cancelled', 'AbortError');
  }
  const preparedUpload = {
    assetId: upload.assetId,
    objectKey: upload.objectKey,
    roomId: params.roomId,
    kind: params.kind,
    mimeType,
    byteSize,
    filename: params.filename,
  };
  params.onUploadAllocated?.(preparedUpload);
  await putMediaObject(upload.uploadUrl, params.file, mimeType, {
    signal: params.signal,
    onUploadProgress: params.onUploadProgress,
  });
  if (params.signal?.aborted) {
    throw new DOMException('Media upload cancelled', 'AbortError');
  }

  return preparedUpload;
};

export type CompleteMediaUploadParams = {
  upload: PreparedMediaUpload;
  username?: string;
  avatar?: { text: string; color: string };
  replyToMessageId?: string;
  clientMessageId?: string;
  clientBatchId?: string;
  clientBatchIndex?: number;
  caption?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  signal?: AbortSignal;
};

export const completeMediaUpload = async (params: CompleteMediaUploadParams): Promise<Message> => {
  const { upload } = params;
  return postJson<Message>(`/api/media/uploads/${encodeURIComponent(upload.assetId)}/complete`, withClientAuthBody({
    clientId,
    roomId: upload.roomId,
    kind: upload.kind,
    mimeType: upload.mimeType,
    byteSize: upload.byteSize,
    objectKey: upload.objectKey,
    username: params.username,
    avatar: params.avatar,
    replyToMessageId: params.replyToMessageId,
    clientMessageId: params.clientMessageId,
    clientBatchId: params.clientBatchId,
    clientBatchIndex: params.clientBatchIndex,
    caption: params.caption,
    filename: upload.filename,
    width: params.width,
    height: params.height,
    durationMs: params.durationMs,
  }), { signal: params.signal });
};

export const uploadMediaMessage = async (params: PrepareMediaUploadParams & Omit<CompleteMediaUploadParams, 'upload'>): Promise<Message> => {
  const upload = await prepareMediaUpload(params);
  return completeMediaUpload({ ...params, upload });
};

export const requestAIResponse = (data: {
  roomId: string;
  systemPrompt?: string;
  roleName?: string;
  model?: string;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  codexPermissionMode?: CodexPermissionMode;
  codexServiceTier?: CodexServiceTier;
  editedMessageId?: string;
  retryForMessageId?: string;
  maxContextMessages?: number;
  codeAgentMode?: CodeAgentMode;
}) => {
  return emitWithAck('ask_ai', data, 'Timed out while starting AI response', 'Failed to start AI response')
    .then(() => undefined);
};

export const requestCodeAgentWorkspaceSnapshot = (roomId: string): Promise<unknown> => (
  emitWithAck<CodeAgentWorkspaceSnapshotAckResponse>(
    'get_code_workspace_snapshot',
    { roomId },
    'Timed out while refreshing workspace',
    'Failed to refresh workspace',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.snapshot) {
      throw new Error('Server did not return workspace snapshot');
    }

    return response.snapshot;
  })
);

export const requestCodeWorkspaceEntries = (roomId: string): Promise<{ entries: unknown[]; truncated: boolean }> => (
  emitWithAck<CodeWorkspaceEntriesAckResponse>(
    'list_code_workspace_entries',
    { roomId },
    'Timed out while loading workspace files',
    'Failed to load workspace files',
    { retryOnSocketReconnect: true },
  ).then((response) => ({
    entries: response.entries || [],
    truncated: Boolean(response.truncated),
  }))
);

export const requestCodeWorkspaceEntrySearch = (
  roomId: string,
  query: string,
  limit = 200,
): Promise<{ entries: unknown[]; truncated: boolean }> => (
  emitWithAck<CodeWorkspaceEntriesAckResponse>(
    'search_code_workspace_entries',
    { roomId, query, limit },
    'Timed out while searching workspace files',
    'Failed to search workspace files',
    { retryOnSocketReconnect: true },
  ).then((response) => ({
    entries: response.entries || [],
    truncated: Boolean(response.truncated),
  }))
);

export const requestCodeWorkspaceRefs = (
  roomId: string,
  options: { query?: string; limit?: number } = {},
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceRefsAckResponse>(
    'list_code_workspace_refs',
    {
      roomId,
      query: typeof options.query === 'string' ? options.query : '',
      limit: options.limit,
    },
    'Timed out while loading workspace refs',
    'Failed to load workspace refs',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.refs) {
      throw new Error('Server did not return workspace refs');
    }

    return response.refs;
  })
);

export const requestCodeWorkspaceFile = (roomId: string, path: string): Promise<unknown> => (
  emitWithAck<CodeWorkspaceFileAckResponse>(
    'read_code_workspace_file',
    { roomId, path },
    'Timed out while reading workspace file',
    'Failed to read workspace file',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.file) {
      throw new Error('Server did not return workspace file');
    }

    return response.file;
  })
);

export const requestCodeWorkspaceAssetUrl = (roomId: string, path: string): Promise<unknown> => (
  emitWithAck<CodeWorkspaceAssetUrlAckResponse>(
    'create_code_workspace_asset_url',
    { roomId, path },
    'Timed out while preparing workspace file preview',
    'Failed to prepare workspace file preview',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.asset) {
      throw new Error('Server did not return workspace asset URL');
    }

    return response.asset;
  })
);

export const requestResolveCodeWorkspaceFilePreview = (
  roomId: string,
  path: string,
  options: { startDevServer?: boolean } = {},
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceFilePreviewAckResponse>(
    'resolve_code_workspace_file_preview',
    { roomId, path, ...(options.startDevServer ? { startDevServer: true } : {}) },
    'Timed out while resolving workspace file preview',
    'Failed to resolve workspace file preview',
    { retryOnSocketReconnect: true, timeoutMs: WORKSPACE_FILE_PREVIEW_ACK_TIMEOUT_MS },
  ).then((response) => {
    if (!response.preview) {
      throw new Error('Server did not return workspace file preview');
    }

    return response.preview;
  })
);

export type CodeWorkspacePreviewEvent = {
  type: 'opened' | 'navigated' | 'resized' | 'status' | 'refreshed' | 'closed';
  roomId: string;
  tabId: string;
  createdAt: string;
  snapshot?: unknown;
};

export type CodeWorkspaceTerminalEvent = {
  type: 'opened' | 'data' | 'resized' | 'closed' | 'exited';
  roomId: string;
  terminalId: string;
  createdAt: string;
  data?: string;
  snapshot?: unknown;
};

export type CodeWorkspacePreviewNavigationTarget =
  | { kind: 'url'; url: string }
  | { kind: 'environment-port'; port: number; protocol?: 'http' | 'https'; path?: string };

export type CodeWorkspacePreviewResolvedTarget = {
  requestedUrl: string;
  resolvedUrl: string;
  resolutionKind: 'direct' | 'e2b-port-host';
};

export type CodeWorkspacePreviewServerSnapshot = {
  host: string;
  port: number;
  url: string;
  processName?: string | null;
  pid?: number | null;
};

export const requestResolveCodeWorkspacePreviewTarget = (
  payload: { roomId: string; target: CodeWorkspacePreviewNavigationTarget },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewTargetAckResponse>(
    'resolve_code_workspace_preview_target',
    payload,
    'Timed out while resolving workspace preview target',
    'Failed to resolve workspace preview target',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.target) {
      throw new Error('Server did not return workspace preview target');
    }
    return response.target;
  })
);

export const requestCodeWorkspacePreviewServers = (roomId: string): Promise<unknown[]> => (
  emitWithAck<CodeWorkspacePreviewServersAckResponse>(
    'list_code_workspace_preview_servers',
    { roomId },
    'Timed out while loading workspace preview servers',
    'Failed to load workspace preview servers',
    { retryOnSocketReconnect: true },
  ).then((response) => response.servers || [])
);

export const requestOpenCodeWorkspacePreviewSession = (
  payload: {
    roomId: string;
    tabId?: string;
    url?: string | null;
    title?: string;
    viewport?: unknown;
  },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'open_code_workspace_preview_session',
    payload,
    'Timed out while opening workspace preview',
    'Failed to open workspace preview',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace preview session');
    }
    return response.session;
  })
);

export const requestNavigateCodeWorkspacePreviewSession = (
  payload: { roomId: string; tabId: string; url: string; title?: string },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'navigate_code_workspace_preview_session',
    payload,
    'Timed out while navigating workspace preview',
    'Failed to navigate workspace preview',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace preview session');
    }
    return response.session;
  })
);

export const requestResizeCodeWorkspacePreviewSession = (
  payload: { roomId: string; tabId: string; viewport: unknown },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'resize_code_workspace_preview_session',
    payload,
    'Timed out while resizing workspace preview',
    'Failed to resize workspace preview',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace preview session');
    }
    return response.session;
  })
);

export const requestReportCodeWorkspacePreviewSession = (
  payload: {
    roomId: string;
    tabId: string;
    navStatus: unknown;
    renderedViewport?: { width: number; height: number };
  },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'report_code_workspace_preview_session',
    payload,
    'Timed out while reporting workspace preview status',
    'Failed to report workspace preview status',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace preview session');
    }
    return response.session;
  })
);

export const requestRefreshCodeWorkspacePreviewSession = (
  payload: { roomId: string; tabId: string },
): Promise<unknown> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'refresh_code_workspace_preview_session',
    payload,
    'Timed out while refreshing workspace preview',
    'Failed to refresh workspace preview',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace preview session');
    }
    return response.session;
  })
);

export const requestCodeWorkspacePreviewSessions = (roomId: string): Promise<unknown[]> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'list_code_workspace_preview_sessions',
    { roomId },
    'Timed out while loading workspace previews',
    'Failed to load workspace previews',
    { retryOnSocketReconnect: true },
  ).then((response) => response.sessions || [])
);

export const requestCloseCodeWorkspacePreviewSession = (
  payload: { roomId: string; tabId?: string },
): Promise<unknown[]> => (
  emitWithAck<CodeWorkspacePreviewSessionAckResponse>(
    'close_code_workspace_preview_session',
    payload,
    'Timed out while closing workspace preview',
    'Failed to close workspace preview',
    { retryOnSocketReconnect: true },
  ).then((response) => response.sessions || [])
);

export const requestOpenCodeWorkspaceTerminalSession = (
  payload: { roomId: string; terminalId?: string; cols?: number; rows?: number },
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceTerminalSessionAckResponse>(
    'open_code_workspace_terminal_session',
    payload,
    'Timed out while opening workspace terminal',
    'Failed to open workspace terminal',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace terminal session');
    }
    return response.session;
  })
);

export const requestInputCodeWorkspaceTerminalSession = (
  payload: { roomId: string; terminalId: string; data: string },
): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'input_code_workspace_terminal_session',
    payload,
    'Timed out while writing workspace terminal input',
    'Failed to write workspace terminal input',
  ).then(() => undefined)
);

export const requestResizeCodeWorkspaceTerminalSession = (
  payload: { roomId: string; terminalId: string; cols: number; rows: number },
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceTerminalSessionAckResponse>(
    'resize_code_workspace_terminal_session',
    payload,
    'Timed out while resizing workspace terminal',
    'Failed to resize workspace terminal',
  ).then((response) => {
    if (!response.session) {
      throw new Error('Server did not return workspace terminal session');
    }
    return response.session;
  })
);

export const requestCloseCodeWorkspaceTerminalSession = (
  payload: { roomId: string; terminalId: string },
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceTerminalSessionAckResponse>(
    'close_code_workspace_terminal_session',
    payload,
    'Timed out while closing workspace terminal',
    'Failed to close workspace terminal',
  ).then((response) => response.session || null)
);

export const requestCodeWorkspaceTerminalSessions = (roomId: string): Promise<unknown[]> => (
  emitWithAck<CodeWorkspaceTerminalSessionAckResponse>(
    'list_code_workspace_terminal_sessions',
    { roomId },
    'Timed out while loading workspace terminals',
    'Failed to load workspace terminals',
    { retryOnSocketReconnect: true },
  ).then((response) => response.sessions || [])
);

export const requestCodeWorkspaceDiff = (
  roomId: string,
  options: { ignoreWhitespace?: boolean; scope?: 'branch' | 'unstaged'; baseRef?: string } = {},
): Promise<unknown> => (
  emitWithAck<CodeWorkspaceDiffAckResponse>(
    'read_code_workspace_diff',
    {
      roomId,
      ignoreWhitespace: options.ignoreWhitespace === true,
      scope: options.scope === 'unstaged' ? 'unstaged' : 'branch',
      baseRef: typeof options.baseRef === 'string' && options.baseRef.trim() ? options.baseRef.trim() : undefined,
    },
    'Timed out while reading workspace diff',
    'Failed to read workspace diff',
    { retryOnSocketReconnect: true },
  ).then((response) => {
    if (!response.diff) {
      throw new Error('Server did not return workspace diff');
    }

    return response.diff;
  })
);

export const requestWriteCodeWorkspaceFile = (params: {
  roomId: string;
  path: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
}): Promise<unknown> => (
  emitWithAck<CodeWorkspaceEntryAckResponse>(
    'write_code_workspace_file',
    params,
    'Timed out while writing workspace file',
    'Failed to write workspace file',
  ).then((response) => {
    if (!response.entry) {
      throw new Error('Server did not return workspace entry');
    }

    return response.entry;
  })
);

export const requestCreateCodeWorkspaceDirectory = (roomId: string, path: string): Promise<unknown> => (
  emitWithAck<CodeWorkspaceEntryAckResponse>(
    'create_code_workspace_directory',
    { roomId, path },
    'Timed out while creating workspace directory',
    'Failed to create workspace directory',
  ).then((response) => {
    if (!response.entry) {
      throw new Error('Server did not return workspace entry');
    }

    return response.entry;
  })
);

export const requestRenameCodeWorkspaceEntry = (roomId: string, fromPath: string, toPath: string): Promise<unknown> => (
  emitWithAck<CodeWorkspaceEntryAckResponse>(
    'rename_code_workspace_entry',
    { roomId, fromPath, toPath },
    'Timed out while renaming workspace entry',
    'Failed to rename workspace entry',
  ).then((response) => {
    if (!response.entry) {
      throw new Error('Server did not return workspace entry');
    }

    return response.entry;
  })
);

export const requestDeleteCodeWorkspaceEntry = (roomId: string, path: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'delete_code_workspace_entry',
    { roomId, path },
    'Timed out while deleting workspace entry',
    'Failed to delete workspace entry',
  ).then(() => undefined)
);

export const interruptCodeAgentTurn = (roomId: string, reason?: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'interrupt_code_agent_turn',
    { roomId, reason },
    'Timed out while interrupting the running agent',
    'Failed to interrupt the running agent',
  ).then(() => undefined)
);

export const restoreCodeAgentCheckpoint = (
  roomId: string,
  turnId: string,
  targetBoundary: 'before' | 'after' = 'before',
): Promise<CodeAgentCheckpointRestoreResponse> => (
  emitWithAck<CodeAgentCheckpointRestoreResponse>(
    'restore_code_agent_checkpoint',
    { roomId, turnId, targetBoundary },
    'Timed out while restoring the workspace checkpoint',
    'Failed to restore the workspace checkpoint',
    {
      // A cross-branch restore can traverse several archived revisions. Keep
      // waiting for the single fenced server operation instead of reporting a
      // false failure while it is still rolling the workspace forward/back.
      timeoutMs: WORKSPACE_REVISION_RESTORE_ACK_TIMEOUT_MS,
      // An explicit NOT_REGISTERED response proves the restore did not begin,
      // so this one retry is safe. Do not retry an ambiguous timeout/disconnect.
      retryOnNotRegistered: true,
    },
  )
);

export const steerCodeAgentTurn = (roomId: string, prompt: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'steer_code_agent_turn',
    { roomId, prompt },
    'Timed out while steering the running agent',
    'Failed to steer the running agent',
  ).then(() => undefined)
);

export const queueCodeAgentInput = (params: {
  roomId: string;
  content: string;
  username?: string;
  avatar?: { text: string; color: string };
  replyToMessageId?: string;
  clientMessageId?: string;
  imageMessageIds?: string[];
  model?: string;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  codexPermissionMode?: CodexPermissionMode;
  codexServiceTier?: CodexServiceTier;
  maxContextMessages?: number;
  codeAgentMode?: CodeAgentMode;
}): Promise<Message> => (
  emitWithAck<SendMessageAckResponse>(
    'queue_code_agent_input',
    params,
    'Timed out while queueing agent input',
    'Failed to queue agent input',
  ).then((response) => {
    if (!response.message) {
      throw new Error('Server did not return queued message');
    }
    return response.message;
  })
);

export const editQueuedCodeAgentInput = (roomId: string, messageId: string, content: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'edit_queued_code_agent_input',
    { roomId, messageId, content },
    'Timed out while editing queued agent input',
    'Failed to edit queued agent input',
  ).then(() => undefined)
);

export const steerQueuedCodeAgentInput = (roomId: string, messageId: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'steer_queued_code_agent_input',
    { roomId, messageId },
    'Timed out while steering with queued agent input',
    'Failed to steer with queued agent input',
  ).then(() => undefined)
);

export const cancelQueuedCodeAgentInput = (roomId: string, messageId: string): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'cancel_queued_code_agent_input',
    { roomId, messageId },
    'Timed out while cancelling queued agent input',
    'Failed to cancel queued agent input',
  ).then(() => undefined)
);

export const respondCodeAgentApproval = (
  roomId: string,
  approvalId: string,
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
): Promise<void> => (
  emitWithAck<SocketAckResponse>(
    'respond_code_agent_approval',
    { roomId, approvalId, decision },
    'Timed out while responding to approval',
    'Failed to respond to approval',
  ).then(() => undefined)
);

export const requestCodexThreads = (
  roomId: string,
  options: { cursor?: string | null; limit?: number; searchTerm?: string } = {},
): Promise<{ threads: unknown[]; nextCursor?: string | null; backwardsCursor?: string | null }> => (
  emitWithAck<CodexThreadListAckResponse>(
    'list_codex_threads',
    { roomId, ...options },
    'Timed out while loading Codex threads',
    'Failed to load Codex threads',
  ).then((response) => ({
    threads: response.threads || [],
    nextCursor: response.nextCursor,
    backwardsCursor: response.backwardsCursor,
  }))
);

export const requestCodexThread = (
  roomId: string,
  threadId: string,
  options: { includeTurns?: boolean } = {},
): Promise<unknown> => (
  emitWithAck<CodexThreadReadAckResponse>(
    'read_codex_thread',
    { roomId, threadId, ...options },
    'Timed out while loading Codex thread',
    'Failed to load Codex thread',
  ).then((response) => response.thread)
);

export const sendMessageAndAskAI = (params: {
  roomId: string;
  content: string;
  username?: string;
  avatar?: { text: string; color: string };
  replyToMessageId?: string;
  clientMessageId?: string;
  imageMessageIds?: string[];
  systemPrompt?: string;
  roleName?: string;
  model?: string;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  codexPermissionMode?: CodexPermissionMode;
  codexServiceTier?: CodexServiceTier;
  maxContextMessages?: number;
  codeAgentMode?: CodeAgentMode;
}): Promise<{ userMessage: Message; aiMessageId?: string; aiStarted: boolean; aiError?: string }> => {
  return emitWithAck<SendMessageAndAskAIAckResponse>(
    'send_message_and_ask_ai',
    params,
    'Timed out while saving message and starting AI',
    'Failed to save message and start AI',
  ).then((response) => {
    if (!response.userMessage) {
      throw new Error('Server did not return userMessage');
    }

    return {
      userMessage: response.userMessage,
      aiMessageId: response.aiMessageId,
      aiStarted: response.aiStarted !== false && !!response.aiMessageId,
      aiError: response.aiError,
    };
  });
};

export const requestEditMessageAndAIResponse = (data: {
  roomId: string;
  messageId: string;
  newContent: string;
  expectedTurnId?: string | null;
  systemPrompt?: string;
  roleName?: string;
  model?: string;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  codexPermissionMode?: CodexPermissionMode;
  codexServiceTier?: CodexServiceTier;
  maxContextMessages?: number;
  codeAgentMode?: CodeAgentMode;
}) => {
  return emitWithAck('edit_message_and_ask_ai', data, 'Timed out while starting AI response', 'Failed to start AI response')
    .then(() => undefined);
};

export const getMediaDownloadUrl = async (params: {
  roomId: string;
  assetId: string;
}): Promise<{ url: string; expiresAt?: string }> => {
  const query = new URLSearchParams({ roomId: params.roomId });
  const headers = clientAuthHeaders();
  const response = await fetch(apiPath(`/api/media/${encodeURIComponent(params.assetId)}/download-url?${query.toString()}`), {
    headers,
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to get media URL'));
  }
  const payload = await response.json();
  if (!payload?.url) {
    throw new Error('Server did not return media URL');
  }
  const url = typeof payload.url === 'string' ? apiPath(payload.url) : payload.url;
  return {
    url,
    expiresAt: payload.expiresAt,
  };
};

export const getMediaThumbnailUrl = async (params: {
  roomId: string;
  assetId: string;
}): Promise<{ url: string; expiresAt?: string }> => {
  const query = new URLSearchParams({ roomId: params.roomId });
  const response = await fetch(apiPath(`/api/media/${encodeURIComponent(params.assetId)}/thumbnail-url?${query.toString()}`), {
    headers: clientAuthHeaders(),
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to get media thumbnail URL'));
  }
  const payload = await response.json();
  if (!payload?.url) {
    throw new Error('Server did not return a media thumbnail URL');
  }
  return {
    url: typeof payload.url === 'string' ? apiPath(payload.url) : payload.url,
    expiresAt: payload.expiresAt,
  };
};

export interface MessageContext {
  messages: Message[];
  turns?: import('./types').RoomAgentTurn[];
  anchorId?: string;
  hasMore: boolean;
  hasNewer: boolean;
}

type MessageHistoryCursor = { date: string } | { before: string } | { after: number };

export function getRoomCalendar(roomId: string, signal: AbortSignal): Promise<{ dates: string[] }>;
export function getRoomCalendar(roomId: string, signal: AbortSignal, cursor: MessageHistoryCursor): Promise<MessageContext>;
export async function getRoomCalendar(roomId: string, signal: AbortSignal, cursor?: MessageHistoryCursor) {
  const query = new URLSearchParams({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  if (cursor) Object.entries(cursor).forEach(([key, value]) => query.set(key, String(value)));
  const response = await fetch(apiPath(`/api/rooms/${encodeURIComponent(roomId)}/message-calendar?${query}`), {
    headers: clientAuthHeaders(), cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error(await parseApiError(response, 'Failed to load room history'));
  return response.json();
}

export const getRoomMessagesForExport = async (roomId: string): Promise<Message[]> => {
  const response = await fetch(apiPath(`/api/rooms/${encodeURIComponent(roomId)}/messages`), {
    cache: 'no-store',
    headers: {
      'cache-control': 'no-cache',
      ...clientAuthHeaders(),
    },
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to export room messages'));
  }
  return response.json() as Promise<Message[]>;
};

export const getRoomMediaHistory = async (params: {
  roomId: string;
  before?: string | null;
  around?: string;
  after?: string | null;
  limit?: number;
  kind?: RoomMediaHistoryKindFilter;
}): Promise<RoomMediaHistoryPage> => {
  const query = new URLSearchParams();
  if (params.around) query.set('around', params.around);
  if (params.after) query.set('after', params.after);
  if (params.before) {
    query.set('before', params.before);
  }
  if (params.limit) {
    query.set('limit', String(params.limit));
  }
  if (params.kind) {
    query.set('kind', params.kind);
  }

  const suffix = query.toString();
  const response = await fetch(
    apiPath(`/api/rooms/${encodeURIComponent(params.roomId)}/media-history${suffix ? `?${suffix}` : ''}`),
    { headers: clientAuthHeaders() },
  );
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to get media history'));
  }

  const payload = await response.json() as RoomMediaHistoryPage;
  return {
    ...payload,
    items: (payload.items || []).map(item => ({
      ...item,
      url: apiPath(item.url),
    })),
  };
};

export const getAudioTranscription = async (params: {
  roomId: string;
  messageId: string;
}): Promise<AudioTranscription> => {
  const response = await fetch(apiPath(`/api/rooms/${encodeURIComponent(params.roomId)}/messages/${encodeURIComponent(params.messageId)}/audio-transcription`), {
    cache: 'no-store',
    headers: clientAuthHeaders(),
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load audio transcription'));
  }
  return response.json() as Promise<AudioTranscription>;
};

export const requestAudioTranscription = async (params: {
  roomId: string;
  messageId: string;
}): Promise<AudioTranscription> => (
  postJson<AudioTranscription>(
    `/api/rooms/${encodeURIComponent(params.roomId)}/messages/${encodeURIComponent(params.messageId)}/audio-transcription`,
    withClientAuthBody({ clientId })
  )
);

// Mint a short-lived AssemblyAI streaming token (server keeps the API key)
export const createTranscriptionToken = (): Promise<{ token: string }> => {
  return emitWithAck<SocketAckResponse & { token?: string }>(
    'create_transcription_token',
    {},
    'Timed out while getting transcription token',
    'Failed to get transcription token',
  ).then((response) => {
    if (!response.token) {
      throw new Error('Server did not return transcription token');
    }
    return { token: response.token };
  });
};

// Get a room by ID (for joining rooms by ID)
export const getRoomById = (roomId: string): Promise<Room | null> => {
  return ensureRegisteredSocket(ROOM_LOOKUP_TIMEOUT_MS).then(() => new Promise<Room | null>((resolve, reject) => {
    if (!socket.connected) {
      reject(new Error('Socket disconnected before getting room'));
      return;
    }

    let settled = false;
    let timeoutId: number;

    function cleanup() {
      window.clearTimeout(timeoutId);
      socket.off('disconnect', handleDisconnect);
    }

    function settle(fn: () => void) {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      fn();
    }

    function handleDisconnect() {
      settle(() => reject(new Error('Socket disconnected while getting room')));
    }

    timeoutId = window.setTimeout(() => {
      settle(() => reject(new Error('Timed out while getting room')));
    }, ROOM_LOOKUP_TIMEOUT_MS);

    socket.once('disconnect', handleDisconnect);
    socket.emit('get_room_by_id', roomId, (room: Room | null) => {
      settle(() => resolve(room));
    });
  }));
};

// Register a callback for room member changes
export const onRoomMemberChange = (callback: (event: RoomMemberEvent) => void) => {
  roomMemberChangeCallbacks.push(callback);
  return () => {
    const index = roomMemberChangeCallbacks.indexOf(callback);
    if (index !== -1) {
      roomMemberChangeCallbacks.splice(index, 1);
    }
  };
};

export const onUsernameAdopted = (callback: (username: string) => void) => {
  usernameAdoptedCallbacks.push(callback);
  return () => {
    const index = usernameAdoptedCallbacks.indexOf(callback);
    if (index !== -1) {
      usernameAdoptedCallbacks.splice(index, 1);
    }
  };
};

export const onCodeWorkspacePreviewEvent = (
  callback: (event: CodeWorkspacePreviewEvent) => void,
) => {
  socket.on('code_workspace_preview_event', callback);
  return () => {
    socket.off('code_workspace_preview_event', callback);
  };
};

export const onCodeWorkspaceTerminalEvent = (
  callback: (event: CodeWorkspaceTerminalEvent) => void,
) => {
  socket.on('code_workspace_terminal_event', callback);
  return () => {
    socket.off('code_workspace_terminal_event', callback);
  };
};

export const socket = createSocketConnection();
const refreshPersonalAgent = () => signalPersonalAgentUpdate(clientId);
socket.on('personal_agent_update', refreshPersonalAgent);
import.meta.hot?.dispose(() => {
  socket.off('personal_agent_update', refreshPersonalAgent);
});

export const roomSessionController = new RoomSessionController({
  isConnected: () => socket.connected,
  isActive: () => socket.active,
  getSocketId: () => socket.id || null,
  connect: () => {
    if (!socket.connected && !socket.active) socket.connect();
  },
  onConnect: (callback) => {
    socket.on('connect', callback);
    return () => socket.off('connect', callback);
  },
  onDisconnect: (callback) => {
    socket.on('disconnect', callback);
    return () => socket.off('disconnect', callback);
  },
  emitRegister: (callback) => {
    const registeringClientId = clientId;
    const registeringBrowserInstanceId = getBrowserInstanceId();
    logRoomSessionDiagnostic('registration-emitted', {
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      clientId: registeringClientId,
      browserInstanceId: registeringBrowserInstanceId,
    });
    if (getClientId() !== clientId) {
      callback({ success: false, code: 'CLIENT_LOGIN_REQUIRED', error: 'Account changed' });
      return;
    }
    socket.emit('register', {
      clientId: registeringClientId,
      browserInstanceId: registeringBrowserInstanceId,
      username: currentUsername || undefined,
      clientAuthToken: getClientAuthToken() || undefined,
    }, callback);
  },
  emitJoin: (roomId, password, callback) => {
    logRoomSessionDiagnostic('join-emitted', {
      roomId,
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      hasPassword: Boolean(password),
    });
    socket.emit('join_room', { roomId, password }, callback);
  },
  emitLeave: roomId => socket.emit('leave_room', roomId),
}, {
  registrationTimeoutMs: SEND_MESSAGE_ACK_TIMEOUT_MS,
  joinTimeoutMs: SEND_MESSAGE_ACK_TIMEOUT_MS,
  connectionTimeoutMs: SOCKET_CONNECT_WAIT_TIMEOUT_MS,
  onRegistered: (response: RoomSessionRegisterAck) => {
    if (localStorage.getItem('clientId') !== clientId) return;
    // Catch up only after the new transport has joined its account channel.
    refreshPersonalAgent();
    const adopted = typeof response.nickname === 'string' ? response.nickname.trim() : '';
    // An existing nickname wins over a generated one. An explicit edit wins
    // over an older registration response, including after a reconnect.
    if (adopted && (adopted === currentUsername || pendingUsernameChange === 'initialize')) {
      pendingUsernameChange = null;
    }
    if (pendingUsernameChange) {
      sendPendingUsername();
      return;
    }
    if (adopted && adopted !== currentUsername) {
      currentUsername = adopted;
      saveUsername(adopted);
      usernameAdoptedCallbacks.forEach(callback => callback(adopted));
    }
  },
  onJoinResult: (roomId, result) => {
    if (typeof result.memberCount === 'number') {
      roomMemberCounts.set(roomId, result.memberCount);
    }
    logRoomSessionDiagnostic('join-acknowledged', {
      roomId,
      socketId: socket.id ?? null,
      socketConnected: socket.connected,
      memberCount: result.memberCount ?? null,
      hasPermissions: Boolean(result.permissions),
    });
  },
  onDiagnostic: (event, details) => logRoomSessionDiagnostic(event, details),
});
roomSessionController.start();

export const clientId = getClientId();
export const browserInstanceId = getBrowserInstanceId();

window.addEventListener('storage', event => {
  if (event.key === 'clientId' && event.newValue !== clientId) {
    disconnectAccount();
    window.location.reload();
  }
});
