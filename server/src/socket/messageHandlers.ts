import { v4 as uuidv4 } from 'uuid';
import {
  createReplyReference,
  createStickerMessage,
  createUserMessage,
  parseClientMessageBatch,
} from '../services/messageDomain';
import { notifyRoomMessageBestEffort } from '../services/pushNotifications';
import { isValidStickerId } from '../stickers/catalog';
import { A2UIActionEvent, Message, MessageReactionType, RoomAICostTotal, RoomEventPage, RoomSnapshot } from '../types';
import { RoomEventCursorAheadError, RoomEventCursorExpiredError, RoomEventPayloadInvalidError, RoomEventTooLargeError, RoomPaginationBoundaryExpiredError } from '../repositories/store';
import { hasRoomAccess } from './roomAccess';
import { authorizeRoomAction, getRoomMessage } from './roomAuthorization';
import { SocketConnectionContext } from './types';
import {
  createSocketEventRateLimiter,
  isBoundedJsonObject,
  isBoundedSocketIdentifier,
  MAX_A2UI_ACTION_STRING_LENGTH,
  MAX_A2UI_CONTEXT_BYTES,
  MAX_MESSAGE_AVATAR_COLOR_LENGTH,
  MAX_MESSAGE_AVATAR_TEXT_LENGTH,
  MAX_MESSAGE_TEXT_BYTES,
  MAX_MESSAGE_USERNAME_LENGTH,
  utf8ByteLength,
} from './socketPayloadValidation';

const MAX_CLIENT_MESSAGE_ID_LENGTH = 128;

const parseClientMessageId = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_CLIENT_MESSAGE_ID_LENGTH) {
    return undefined;
  }
  return value;
};

const parseClearRoomPayload = (payload: unknown): { roomId: string | null; confirmation?: string } => {
  if (typeof payload === 'string') {
    return { roomId: payload };
  }

  if (payload && typeof payload === 'object') {
    const data = payload as { roomId?: unknown; confirmation?: unknown };
    return {
      roomId: typeof data.roomId === 'string' ? data.roomId : null,
      confirmation: typeof data.confirmation === 'string' ? data.confirmation : undefined,
    };
  }

  return { roomId: null };
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isA2UIActionEvent = (value: unknown): value is A2UIActionEvent => (
  isRecord(value) &&
  typeof value.name === 'string' &&
  value.name.trim().length > 0 && value.name.length <= MAX_A2UI_ACTION_STRING_LENGTH &&
  typeof value.surfaceId === 'string' &&
  value.surfaceId.trim().length > 0 && value.surfaceId.length <= MAX_A2UI_ACTION_STRING_LENGTH &&
  typeof value.sourceComponentId === 'string' &&
  value.sourceComponentId.trim().length > 0 && value.sourceComponentId.length <= MAX_A2UI_ACTION_STRING_LENGTH &&
  typeof value.timestamp === 'string' && value.timestamp.length <= 64 &&
  (!('context' in value) || value.context === undefined || isBoundedJsonObject(value.context, {
    maxBytes: MAX_A2UI_CONTEXT_BYTES,
    maxDepth: 6,
    maxEntries: 256,
  }))
);

const isValidMessageProfile = (username: unknown, avatar: unknown): boolean => (
  (username === undefined || (typeof username === 'string' && username.length <= MAX_MESSAGE_USERNAME_LENGTH)) &&
  (avatar === undefined || (
    isRecord(avatar) &&
    typeof avatar.text === 'string' &&
    avatar.text.length <= MAX_MESSAGE_AVATAR_TEXT_LENGTH &&
    typeof avatar.color === 'string' &&
    avatar.color.length <= MAX_MESSAGE_AVATAR_COLOR_LENGTH
  ))
);

export function registerMessageHandlers({ io, socket, store, socketLogger, resolveClientId, now: getNow }: SocketConnectionContext) {
  const allowMessageMutation = createSocketEventRateLimiter(30, 10_000);
  const allowA2UIAction = createSocketEventRateLimiter(60, 10_000);
  const reactionMutationQueues = new Map<string, Promise<void>>();
  socket.on('get_room_messages', (_request: unknown, callback?: (response: {
    success: false;
    code: 'UPGRADE_REQUIRED';
    error: string;
  }) => void) => {
    callback?.({
      success: false,
      code: 'UPGRADE_REQUIRED',
      error: 'This client uses the retired message-version sync protocol. Reload to upgrade.',
    });
  });

  socket.on('get_room_ai_cost', async (request: { roomId: string }, callback?: (response: {
    success: boolean;
    code?: string;
    error?: string;
    cost?: RoomAICostTotal;
  }) => void) => {
    if (!isRecord(request) || !isBoundedSocketIdentifier(request.roomId)) {
      callback?.({ success: false, code: 'INVALID_COST_REQUEST', error: 'Invalid room cost request' });
      return;
    }
    const userId = await resolveClientId();
    if (!userId) {
      callback?.({ success: false, code: 'NOT_REGISTERED', error: 'You are not registered' });
      return;
    }
    let canReadCost = false;
    try {
      canReadCost = store.readRoomMemberClientIds
        ? (await store.readRoomMemberClientIds(request.roomId, [userId])).has(userId)
        : await hasRoomAccess(store, request.roomId, userId);
    } catch (error) {
      socketLogger.warn('Room cost authorization is temporarily unavailable', {
        socketId: socket.id,
        userId,
        roomId: request.roomId,
        error,
      });
      callback?.({ success: false, code: 'ROOM_AUTH_UNAVAILABLE', error: 'Room authorization is temporarily unavailable' });
      return;
    }
    if (!canReadCost) {
      callback?.({ success: false, code: 'ROOM_ACCESS_DENIED', error: 'You are not authorized to access this room' });
      return;
    }
    try {
      callback?.({ success: true, cost: await store.readRoomAICost(request.roomId) });
    } catch (error) {
      socketLogger.error('Failed to load room AI cost', {
        socketId: socket.id,
        userId,
        roomId: request.roomId,
        error,
      });
      callback?.({ success: false, code: 'COST_READ_FAILED', error: 'Failed to load room cost' });
    }
  });

  socket.on('get_room_snapshot', async (request: {
    requestId: string;
    roomId: string;
    beforeMessageId?: string;
    limit?: number;
  }, callback?: (response: {
    success: boolean;
    code?: string;
    error?: string;
    snapshot?: RoomSnapshot & {
      requestId: string;
      mode: 'replace' | 'prepend';
    };
  }) => void) => {
    if (
      !isRecord(request)
      || !isBoundedSocketIdentifier(request.requestId)
      || !isBoundedSocketIdentifier(request.roomId)
      || (request.beforeMessageId !== undefined && !isBoundedSocketIdentifier(request.beforeMessageId))
      || (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 200))
    ) {
      callback?.({ success: false, code: 'INVALID_SNAPSHOT_REQUEST', error: 'Invalid room snapshot request' });
      return;
    }
    const roomId = request?.roomId;
    const beforeMessageId = request?.beforeMessageId;
    const limit = request?.limit;
    const userId = await resolveClientId();
    socketLogger.debug('Client requested room snapshot', { socketId: socket.id, userId, roomId, beforeMessageId, limit });

    if (!userId) {
      socket.emit('error', { message: 'You are not registered' });
      callback?.({ success: false, code: 'NOT_REGISTERED', error: 'You are not registered' });
      return;
    }

    let canReadSnapshot = false;
    try {
      canReadSnapshot = store.readRoomMemberClientIds
        ? (await store.readRoomMemberClientIds(roomId, [userId])).has(userId)
        : await hasRoomAccess(store, roomId, userId);
    } catch (error) {
      socketLogger.warn('Room snapshot authorization is temporarily unavailable', {
        socketId: socket.id,
        userId,
        roomId,
        error,
      });
      callback?.({ success: false, code: 'ROOM_AUTH_UNAVAILABLE', error: 'Room authorization is temporarily unavailable' });
      return;
    }
    if (!roomId || !canReadSnapshot) {
      socket.emit('error', { message: 'You are not authorized to access this room' });
      callback?.({ success: false, code: 'ROOM_ACCESS_DENIED', error: 'You are not authorized to access this room' });
      return;
    }

    try {
      if (!store.readRoomSnapshot) {
        callback?.({ success: false, code: 'EVENT_SYNC_UNAVAILABLE', error: 'Room event sync is unavailable' });
        return;
      }
      const snapshot = await store.readRoomSnapshot(roomId, { beforeMessageId, limit });
      callback?.({
        success: true,
        snapshot: {
          requestId: request.requestId,
          ...snapshot,
          mode: beforeMessageId ? 'prepend' : 'replace',
        },
      });
    } catch (error) {
      if (error instanceof RoomPaginationBoundaryExpiredError) {
        callback?.({ success: false, code: error.code, error: 'The message pagination boundary no longer exists' });
        return;
      }
      socketLogger.error('Failed to load room snapshot', { socketId: socket.id, userId, roomId, error });
      callback?.({ success: false, code: 'SNAPSHOT_READ_FAILED', error: 'Failed to load room snapshot' });
      return;
    }

    try {
      socket.emit('ai_cost_total', await store.readRoomAICost(roomId));
    } catch (error) {
      socketLogger.error('Failed to load room AI cost after message history', { socketId: socket.id, userId, roomId, error });
    }
  });

  socket.on('get_room_events', async (request: {
    requestId: string;
    roomId: string;
    afterSeq: number;
    limit?: number;
    maxBytes?: number;
  }, callback?: (response: {
    success: boolean;
    code?: string;
    error?: string;
    minAvailableSeq?: number;
    events?: RoomEventPage & { requestId: string };
  }) => void) => {
    if (
      !isRecord(request)
      || !isBoundedSocketIdentifier(request.requestId)
      || !isBoundedSocketIdentifier(request.roomId)
      || !Number.isSafeInteger(request.afterSeq)
      || request.afterSeq < 0
      || (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 500))
      || (request.maxBytes !== undefined && (!Number.isSafeInteger(request.maxBytes) || request.maxBytes < 16 * 1024 || request.maxBytes > 1024 * 1024))
    ) {
      callback?.({ success: false, code: 'INVALID_EVENT_REQUEST', error: 'Invalid room event request' });
      return;
    }

    const userId = await resolveClientId();
    if (!userId) {
      callback?.({ success: false, code: 'NOT_REGISTERED', error: 'You are not registered' });
      return;
    }
    let canReadEvents = false;
    try {
      canReadEvents = store.canReadRoomEvents
        ? await store.canReadRoomEvents(request.roomId, userId)
        : await hasRoomAccess(store, request.roomId, userId);
    } catch (error) {
      socketLogger.warn('Room event authorization is temporarily unavailable', {
        socketId: socket.id,
        userId,
        roomId: request.roomId,
        error,
      });
      callback?.({ success: false, code: 'ROOM_AUTH_UNAVAILABLE', error: 'Room authorization is temporarily unavailable' });
      return;
    }
    if (!canReadEvents) {
      callback?.({ success: false, code: 'ROOM_ACCESS_DENIED', error: 'You are not authorized to access this room' });
      return;
    }
    if (!store.readRoomEvents) {
      callback?.({ success: false, code: 'EVENT_SYNC_UNAVAILABLE', error: 'Room event sync is unavailable' });
      return;
    }

    try {
      const events = await store.readRoomEvents(request.roomId, {
        afterSeq: request.afterSeq,
        limit: request.limit,
        maxBytes: request.maxBytes,
      });
      callback?.({ success: true, events: { requestId: request.requestId, ...events } });
    } catch (error) {
      if (error instanceof RoomEventCursorExpiredError) {
        callback?.({
          success: false,
          code: error.code,
          error: 'The retained room event window no longer contains this cursor',
          minAvailableSeq: error.minAvailableSeq,
        });
        return;
      }
      if (error instanceof RoomEventCursorAheadError) {
        callback?.({
          success: false,
          code: error.code,
          error: 'The room event cursor is ahead of the current stream and must be reset',
        });
        return;
      }
      if (error instanceof RoomEventPayloadInvalidError) {
        socketLogger.error('Rejected invalid stored room event payload', {
          socketId: socket.id,
          userId,
          roomId: error.roomId,
          seq: error.seq,
          reason: error.reason,
        });
        callback?.({
          success: false,
          code: error.code,
          error: 'A stored room event is invalid; reload from a canonical snapshot',
        });
        return;
      }
      if (error instanceof RoomEventTooLargeError) {
        callback?.({
          success: false,
          code: error.code,
          error: 'The next room event exceeds the replay byte limit; load a canonical snapshot',
        });
        return;
      }
      socketLogger.error('Failed to load room events', {
        socketId: socket.id,
        userId,
        roomId: request.roomId,
        afterSeq: request.afterSeq,
        error,
      });
      callback?.({ success: false, code: 'EVENT_READ_FAILED', error: 'Failed to load room events' });
    }
  });

  socket.on('send_message', async (
    messageData: {
      roomId: string;
      content: string;
      messageType?: 'text' | 'media' | 'image' | 'voice' | 'sticker';
      username?: string;
      avatar?: {
        text: string;
        color: string;
      };
      replyToMessageId?: string;
      clientMessageId?: string;
      clientBatchId?: string;
      clientBatchIndex?: number;
    },
    callback?: (response: { success: boolean; message?: Message; error?: string }) => void,
  ) => {
    if (!allowMessageMutation()) {
      callback?.({ success: false, error: 'Too many message requests' });
      return;
    }
    if (!isRecord(messageData)) {
      callback?.({ success: false, error: 'Invalid message payload' });
      return;
    }
    const clientId = await resolveClientId();
    if (!clientId) {
      socketLogger.warn('Unregistered client tried to send message', { socketId: socket.id });
      socket.emit('error', { message: 'You are not registered' });
      callback?.({ success: false, error: 'You are not registered' });
      return;
    }

    if (!isBoundedSocketIdentifier(messageData.roomId)) {
      socketLogger.warn('Client tried to send message without room ID', { socketId: socket.id, clientId });
      socket.emit('error', { message: 'Room ID is required' });
      callback?.({ success: false, error: 'Room ID is required' });
      return;
    }

    if (!isValidMessageProfile(messageData.username, messageData.avatar)) {
      callback?.({ success: false, error: 'Invalid message profile' });
      return;
    }
    if (messageData.replyToMessageId !== undefined && !isBoundedSocketIdentifier(messageData.replyToMessageId)) {
      callback?.({ success: false, error: 'Invalid quoted message ID' });
      return;
    }

    const clientMessageId = parseClientMessageId(messageData.clientMessageId);
    if (messageData.clientMessageId !== undefined && !clientMessageId) {
      callback?.({ success: false, error: 'Invalid client message ID' });
      return;
    }
    const clientBatch = parseClientMessageBatch(messageData.clientBatchId, messageData.clientBatchIndex);
    if (clientBatch === null) {
      callback?.({ success: false, error: 'Invalid client message batch' });
      return;
    }

    if (!(await hasRoomAccess(store, messageData.roomId, clientId))) {
      socketLogger.warn('Client tried to send message without room access', { socketId: socket.id, clientId, roomId: messageData.roomId });
      socket.emit('error', { message: 'You are not authorized to access this room' });
      callback?.({ success: false, error: 'You are not authorized to access this room' });
      return;
    }

    const postAuth = await authorizeRoomAction({
      store,
      roomId: messageData.roomId,
      clientId,
      action: { type: 'message.post' },
    });
    if (!postAuth.ok) {
      callback?.({ success: false, error: postAuth.message });
      return;
    }

    const messageType = messageData.messageType ?? 'text';
    if (messageType === 'text' && postAuth.actor.room.personalAgentOwnerId) {
      callback?.({ success: false, error: 'Send this message through the personal agent' });
      return;
    }
    if (messageType !== 'text' && messageType !== 'sticker') {
      socketLogger.warn('Client tried to send media through text message socket path', { socketId: socket.id, clientId, roomId: messageData.roomId, messageType: messageData.messageType });
      callback?.({ success: false, error: 'Media messages must use the media upload API' });
      return;
    }

    if (messageType === 'sticker') {
      // Stickers carry only a stable catalog reference; reject anything not in the catalog.
      if (!isValidStickerId(messageData.content)) {
        socketLogger.warn('Client tried to send an unknown sticker', { socketId: socket.id, clientId, roomId: messageData.roomId, stickerId: messageData.content });
        callback?.({ success: false, error: 'Unknown sticker' });
        return;
      }
    } else if (typeof messageData.content !== 'string' || !messageData.content.trim()) {
      callback?.({ success: false, error: 'Message content is required' });
      return;
    } else if (utf8ByteLength(messageData.content) > MAX_MESSAGE_TEXT_BYTES) {
      callback?.({ success: false, error: 'Message content is too large' });
      return;
    }

    let replyTo;
    if (messageData.replyToMessageId) {
      const quotedMessage = await getRoomMessage(store, messageData.roomId, messageData.replyToMessageId);
      if (!quotedMessage) {
        callback?.({ success: false, error: 'Quoted message not found' });
        return;
      }
      replyTo = createReplyReference(quotedMessage);
    }

    const roomUsername = postAuth.actor.member.nickname || messageData.username;
    const message = messageType === 'sticker'
      ? createStickerMessage({
          id: uuidv4(),
          clientId,
          stickerId: messageData.content,
          roomId: messageData.roomId,
          username: roomUsername,
          avatar: messageData.avatar,
          replyTo,
          clientMessageId,
        })
      : createUserMessage({
          id: uuidv4(),
          clientId,
          content: messageData.content,
          roomId: messageData.roomId,
          username: roomUsername,
          avatar: messageData.avatar,
          replyTo,
          clientMessageId,
          clientBatch,
        });

    const loggableMessage = socketLogger.formatMessageForLog(message);
    socketLogger.info('Received WebSocket message', loggableMessage);

    const appendResult = await store.appendMessageIdempotent(message);
    if (!appendResult || 'removed' in appendResult) {
      socketLogger.error('Failed to append WebSocket message', { messageId: message.id, roomId: message.roomId, clientId });
      socket.emit('error', { message: 'Failed to save message' });
      callback?.({ success: false, error: 'Failed to save message' });
      return;
    }

    const persistedMessage = appendResult.message;
    if (appendResult.inserted) {
      io.to(appendResult.room.creatorId).emit('room_updated', appendResult.room);
      notifyRoomMessageBestEffort({ store, room: appendResult.room, message: persistedMessage, logger: socketLogger });
    }
    callback?.({ success: true, message: persistedMessage });
  });

  socket.on('edit_message', async (data: { roomId: string; messageId: string; newContent: string }, callback?: (response: { success: boolean; updatedMessage?: Message; error?: string }) => void) => {
    if (!allowMessageMutation()) {
      return callback?.({ success: false, error: 'Too many message requests' });
    }
    const clientId = await resolveClientId();
    if (!clientId) {
      return callback?.({ success: false, error: 'Not registered' });
    }

    if (!isBoundedSocketIdentifier(data?.roomId) || !isBoundedSocketIdentifier(data?.messageId) || typeof data.newContent !== 'string') {
      return callback?.({ success: false, error: 'Missing required fields' });
    }
    if (utf8ByteLength(data.newContent) > MAX_MESSAGE_TEXT_BYTES) {
      return callback?.({ success: false, error: 'Message content is too large' });
    }

    if (!(await hasRoomAccess(store, data.roomId, clientId))) {
      return callback?.({ success: false, error: 'You are not authorized to access this room' });
    }

    const targetMessage = await getRoomMessage(store, data.roomId, data.messageId);
    if (!targetMessage) {
      return callback?.({ success: false, error: 'Message not found' });
    }
    if (targetMessage.codeAgentQueuedInput) {
      return callback?.({ success: false, error: 'Use queued agent input controls to edit this message' });
    }

    const auth = await authorizeRoomAction({
      store,
      roomId: data.roomId,
      clientId,
      action: { type: 'message.edit', message: targetMessage, now: getNow?.() },
    });
    if (!auth.ok) {
      return callback?.({ success: false, error: auth.message });
    }

    if (auth.actor.room.personalAgentOwnerId) {
      return callback?.({ success: false, error: 'Personal agent messages cannot be edited in place' });
    }

    socketLogger.info('Received edit message request', { ...data, editorClientId: clientId });

    try {
      const editResult = await store.updateMessageContent(data.roomId, data.messageId, data.newContent);
      if (!editResult) {
        socketLogger.error('Failed to persist edited message', { ...data, editorClientId: clientId });
        return callback?.({ success: false, error: 'Failed to save edited message' });
      }

      if (!editResult.found || !editResult.updatedMessage) {
        return callback?.({ success: false, error: 'Message not found' });
      }

      io.to(editResult.room.creatorId).emit('room_updated', editResult.room);
      socketLogger.info('Message edited successfully', { messageId: data.messageId, roomId: data.roomId, editorClientId: clientId });

      callback?.({ success: true, updatedMessage: editResult.updatedMessage });
    } catch (error) {
      socketLogger.error('Error editing message', { error, ...data, editorClientId: clientId });
      callback?.({ success: false, error: 'Server error while editing message' });
    }
  });

  socket.on('set_message_reaction', (
    data: { roomId: string; messageId: string; reaction: MessageReactionType | null },
    callback?: (response: { success: boolean; updatedMessage?: Message; error?: string }) => void,
  ) => {
    if (!allowMessageMutation()) {
      return callback?.({ success: false, error: 'Too many message requests' });
    }
    if (
      !isBoundedSocketIdentifier(data?.roomId)
      || !isBoundedSocketIdentifier(data?.messageId)
      || ![null, 'like', 'dislike'].includes(data?.reaction)
    ) {
      return callback?.({ success: false, error: 'Invalid reaction request' });
    }

    const mutationKey = `${data.roomId}\u0000${data.messageId}`;
    const previousMutation = reactionMutationQueues.get(mutationKey) || Promise.resolve();
    let queuedMutation: Promise<void>;
    queuedMutation = previousMutation.catch(() => undefined).then(async () => {
      const clientId = await resolveClientId();
      if (!clientId) {
        callback?.({ success: false, error: 'Not registered' });
        return;
      }
      if (!(await hasRoomAccess(store, data.roomId, clientId))) {
        callback?.({ success: false, error: 'You are not authorized to access this room' });
        return;
      }
      if (!(await getRoomMessage(store, data.roomId, data.messageId))) {
        callback?.({ success: false, error: 'Message not found' });
        return;
      }
      if (!store.setMessageReaction) {
        callback?.({ success: false, error: 'Message reactions are unavailable' });
        return;
      }

      try {
        const result = await store.setMessageReaction(
          data.roomId,
          data.messageId,
          clientId,
          data.reaction,
        );
        if (!result) {
          callback?.({ success: false, error: 'Failed to save message reaction' });
          return;
        }
        if (!result.found || !result.updatedMessage) {
          callback?.({ success: false, error: 'Message not found' });
          return;
        }
        socketLogger.info('Message reaction updated', {
          roomId: data.roomId,
          messageId: data.messageId,
          clientId,
          reaction: data.reaction,
        });
        callback?.({ success: true, updatedMessage: result.updatedMessage });
      } catch (error) {
        socketLogger.error('Error updating message reaction', {
          error,
          roomId: data.roomId,
          messageId: data.messageId,
          clientId,
        });
        callback?.({ success: false, error: 'Server error while updating message reaction' });
      }
    }).finally(() => {
      if (reactionMutationQueues.get(mutationKey) === queuedMutation) {
        reactionMutationQueues.delete(mutationKey);
      }
    });
    reactionMutationQueues.set(mutationKey, queuedMutation);
    return queuedMutation;
  });

  socket.on('delete_message', async (data: { roomId: string; messageId: string }, callback?: (response: { success: boolean; error?: string }) => void) => {
    const clientId = await resolveClientId();
    if (!clientId) {
      return callback?.({ success: false, error: 'Not registered' });
    }

    if (!data.roomId || !data.messageId) {
      return callback?.({ success: false, error: 'Missing required fields' });
    }

    if (!(await hasRoomAccess(store, data.roomId, clientId))) {
      return callback?.({ success: false, error: 'You are not authorized to access this room' });
    }

    const targetMessage = await getRoomMessage(store, data.roomId, data.messageId);
    if (!targetMessage) {
      socketLogger.warn('Attempted to delete message not found', { ...data, deleterClientId: clientId });
      return callback?.({ success: true });
    }
    if (targetMessage.codeAgentQueuedInput) {
      return callback?.({ success: false, error: 'Use queued agent input controls to cancel this message' });
    }

    const auth = await authorizeRoomAction({
      store,
      roomId: data.roomId,
      clientId,
      action: { type: 'message.delete', message: targetMessage, now: getNow?.() },
    });
    if (!auth.ok) {
      return callback?.({ success: false, error: auth.message });
    }

    socketLogger.info('Received delete message request', { ...data, deleterClientId: clientId });

    try {
      const deleteResult = await store.deleteMessageById(data.roomId, data.messageId);
      if (!deleteResult) {
        socketLogger.error('Failed to persist deleted message', { ...data, deleterClientId: clientId });
        return callback?.({ success: false, error: 'Failed to delete message' });
      }

      if (!deleteResult.deleted) {
        socketLogger.warn('Attempted to delete message not found', { ...data, deleterClientId: clientId });
        return callback?.({ success: true });
      }

      io.to(deleteResult.room.creatorId).emit('room_updated', deleteResult.room);
      socketLogger.info('Message deleted successfully', { messageId: data.messageId, roomId: data.roomId, deleterClientId: clientId });

      callback?.({ success: true });
    } catch (error) {
      socketLogger.error('Error deleting message', { error, ...data, deleterClientId: clientId });
      callback?.({ success: false, error: 'Server error while deleting message' });
    }
  });

  socket.on('clear_room_messages', async (payload: unknown, callback?: (response: { success: boolean; error?: string }) => void) => {
    const { roomId, confirmation } = parseClearRoomPayload(payload);
    const clientId = await resolveClientId();
    if (!clientId) {
      socketLogger.warn('Unregistered client tried to clear messages', { socketId: socket.id, roomId });
      socket.emit('error', { message: 'You are not registered' });
      callback?.({ success: false, error: 'You are not registered' });
      return;
    }

    if (!roomId) {
      socketLogger.warn('Client tried to clear messages without room ID', { socketId: socket.id, clientId });
      socket.emit('error', { message: 'Room ID is required' });
      callback?.({ success: false, error: 'Room ID is required' });
      return;
    }

    const auth = await authorizeRoomAction({
      store,
      roomId,
      clientId,
      action: { type: 'room.clearHistory', confirmation },
    });
    if (!auth.ok) {
      socketLogger.warn('Client tried to clear messages without owner permission or confirmation', { socketId: socket.id, clientId, roomId, code: auth.code });
      socket.emit('error', { message: auth.message });
      callback?.({ success: false, error: auth.message });
      return;
    }

    try {
      const result = await store.clearRoomMessages(roomId);
      if (result > 0) {
        socketLogger.info('Cleared room messages from store', { socketId: socket.id, clientId, roomId });
      } else {
        socketLogger.debug('No messages to clear or key did not exist', { socketId: socket.id, clientId, roomId });
      }
    } catch (error) {
      socketLogger.error('Error clearing room messages from store', { error, socketId: socket.id, clientId, roomId });
      socket.emit('error', { message: 'Failed to clear room messages' });
      callback?.({ success: false, error: 'Failed to clear room messages' });
      return;
    }

    callback?.({ success: true });
    try {
      io.to(roomId).emit('ai_cost_total', await store.readRoomAICost(roomId));
    } catch (error) {
      socketLogger.error('Failed to load room AI cost after clearing messages', { error, socketId: socket.id, clientId, roomId });
    }
  });

  socket.on('a2ui_action', async (
    payload: unknown,
    callback?: (response: { success: boolean; error?: string }) => void,
  ) => {
    if (!allowA2UIAction()) {
      callback?.({ success: false, error: 'Too many A2UI action requests' });
      return;
    }
    const clientId = await resolveClientId();
    if (!clientId) {
      callback?.({ success: false, error: 'You are not registered' });
      return;
    }

    if (!isRecord(payload) || !isBoundedSocketIdentifier(payload.roomId) || !isBoundedSocketIdentifier(payload.messageId) || !isA2UIActionEvent(payload.action)) {
      callback?.({ success: false, error: 'Invalid A2UI action payload' });
      return;
    }

    const { roomId, messageId, action } = payload;
    if (!(await hasRoomAccess(store, roomId, clientId))) {
      callback?.({ success: false, error: 'You are not authorized to access this room' });
      return;
    }

    const message = await getRoomMessage(store, roomId, messageId);
    if (!message || message.uiPayload?.format !== 'a2ui') {
      callback?.({ success: false, error: 'A2UI message not found' });
      return;
    }

    socketLogger.info('Received A2UI action', {
      roomId,
      messageId,
      clientId,
      actionName: action.name,
      surfaceId: action.surfaceId,
      sourceComponentId: action.sourceComponentId,
    });

    io.to(roomId).emit('a2ui_action', {
      roomId,
      messageId,
      clientId,
      action,
    });
    callback?.({ success: true });
  });
}
