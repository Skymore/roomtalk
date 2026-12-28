import assert from 'assert/strict';
import { describe, it } from 'node:test';
import { AICost, MediaAsset, Message, Room, RoomMemberRole } from '../types';
import { getMediaThumbnailObjectKey } from '../services/mediaThumbnail';
import { PostgresClient, PostgresPool, PostgresQueryResult, PostgresStore } from './postgresStore';
import { RedisStore } from './redisStore';
import { DurableRoomStore } from './store';

class MemoryRedis {
  hashes = new Map<string, Map<string, string>>();
  lists = new Map<string, string[]>();
  sets = new Map<string, Set<string>>();
  zsets = new Map<string, Map<string, number>>();
  strings = new Map<string, string>();

  private hash(key: string) {
    if (!this.hashes.has(key)) this.hashes.set(key, new Map());
    return this.hashes.get(key)!;
  }

  private set(key: string) {
    if (!this.sets.has(key)) this.sets.set(key, new Set());
    return this.sets.get(key)!;
  }

  private zset(key: string) {
    if (!this.zsets.has(key)) this.zsets.set(key, new Map());
    return this.zsets.get(key)!;
  }

  private rebuildClientMessageIds(messageKey: string, clientMessageIdsKey?: string) {
    if (!clientMessageIdsKey) return;
    this.hashes.delete(clientMessageIdsKey);
    const index = this.hash(clientMessageIdsKey);
    index.set('__roomtalk_index_ready__', '1');
    for (const payload of this.lists.get(messageKey) || []) {
      try {
        const item = JSON.parse(payload) as Message;
        if (item.clientMessageId) {
          const field = `${item.clientId.length}:${item.clientId}${item.clientMessageId}`;
          if (!index.has(field)) index.set(field, item.id);
        }
      } catch {
        // Invalid legacy list entries do not participate in idempotency.
      }
    }
  }

  private updateRoomActivity(roomId: string, lastActivityAt: string, useGreatest: boolean) {
    const roomJson = this.hash('rooms').get(roomId);
    if (!roomJson) return null;

    const parsedRoom = JSON.parse(roomJson);
    const updatedRoom = {
      ...parsedRoom,
      lastActivityAt: useGreatest ? latest(parsedRoom.lastActivityAt || parsedRoom.createdAt, lastActivityAt) : lastActivityAt,
    };
    this.hash('rooms').set(roomId, JSON.stringify(updatedRoom));
    return updatedRoom;
  }

  async hExists(key: string, field: string) {
    return this.hash(key).has(field);
  }

  async hSet(key: string, field: string, value: string) {
    this.hash(key).set(field, value);
  }

  async hGet(key: string, field: string) {
    return this.hash(key).get(field);
  }

  async hDel(key: string, field: string) {
    return this.hash(key).delete(field) ? 1 : 0;
  }

  async hLen(key: string) {
    return this.hash(key).size;
  }

  async hKeys(key: string) {
    return Array.from(this.hash(key).keys());
  }

  async hVals(key: string) {
    return Array.from(this.hash(key).values());
  }

  async rPush(key: string, value: string | string[]) {
    const list = this.lists.get(key) || [];
    if (Array.isArray(value)) {
      list.push(...value);
    } else {
      list.push(value);
    }
    this.lists.set(key, list);
  }

  async lRange(key: string, start: number, stop: number) {
    const list = this.lists.get(key) || [];
    const end = stop === -1 ? list.length : stop + 1;
    return list.slice(start, end);
  }

  async del(key: string | string[]) {
    const keys = Array.isArray(key) ? key : [key];
    let deletedCount = 0;
    for (const item of keys) {
      const deleted = [
        this.hashes.delete(item),
        this.lists.delete(item),
        this.sets.delete(item),
        this.zsets.delete(item),
        this.strings.delete(item),
      ].some(Boolean);
      if (deleted) deletedCount++;
    }
    return deletedCount;
  }

  async sAdd(key: string, value: string) {
    this.set(key).add(value);
  }

  async sRem(key: string, value: string) {
    return this.set(key).delete(value) ? 1 : 0;
  }

  async sMembers(key: string) {
    return Array.from(this.set(key));
  }

  async sCard(key: string) {
    return this.set(key).size;
  }

  async zAdd(key: string, memberOrMembers: { score: number; value: string } | Array<{ score: number; value: string }>) {
    const members = Array.isArray(memberOrMembers) ? memberOrMembers : [memberOrMembers];
    const zset = this.zset(key);
    for (const member of members) {
      zset.set(member.value, member.score);
    }
    return members.length;
  }

  async zCard(key: string) {
    return this.zset(key).size;
  }

  async zRange(key: string, start: number | string, stop: number | string, options?: { REV?: true; LIMIT?: { offset: number; count: number } }) {
    const toScore = (value: number | string) => {
      if (value === '+inf') return Number.POSITIVE_INFINITY;
      if (value === '-inf') return Number.NEGATIVE_INFINITY;
      return Number(value);
    };
    const startScore = toScore(start);
    const stopScore = toScore(stop);
    const minScore = Math.min(startScore, stopScore);
    const maxScore = Math.max(startScore, stopScore);
    const sorted = Array.from(this.zset(key).entries())
      .filter(([, score]) => score >= minScore && score <= maxScore)
      .sort((first, second) => options?.REV
        ? second[1] - first[1] || second[0].localeCompare(first[0])
        : first[1] - second[1] || first[0].localeCompare(second[0]))
      .map(([value]) => value);
    const offset = options?.LIMIT?.offset ?? 0;
    const count = options?.LIMIT?.count ?? sorted.length;
    return sorted.slice(offset, offset + count);
  }

  async zRem(key: string, value: string) {
    return this.zset(key).delete(value) ? 1 : 0;
  }

  async get(key: string) {
    return this.strings.get(key);
  }

  async setEx(key: string, _seconds: number, value: string) {
    this.strings.set(key, value);
  }

  async incrByFloat(key: string, value: number) {
    const current = Number.parseFloat(this.strings.get(key) || '0');
    const next = current + value;
    this.strings.set(key, String(next));
    return next;
  }

  async eval(script: string, options: { keys: string[]; arguments: string[] }) {
    // WRITE_ROOM_RECORD_SCRIPT atomically replaces the Redis migration record.
    if (script.includes('local incomingJson')) {
      const [roomId, incomingJson] = options.arguments;
      const room = JSON.parse(incomingJson);
      const encoded = JSON.stringify(room);
      this.hash('rooms').set(roomId, encoded);
      return encoded;
    }

    if (script.includes("room['sandboxArtifactVersion']")) {
      const [roomId, expectedSandboxId, sandboxId, sandboxStatus, sandboxUpdatedAt, artifactVersion, codeAgentSourceRef, updatedAt] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return '';
      const room = JSON.parse(roomJson);
      if ((room.sandboxId || '') !== expectedSandboxId) return '';
      const updatedRoom = {
        ...room,
        sandboxId,
        sandboxStatus,
        sandboxUpdatedAt,
        updatedAt,
      };
      delete updatedRoom.codeAgentSessionId;
      delete updatedRoom.codeAgentLastTurnId;
      if (artifactVersion) {
        updatedRoom.sandboxArtifactVersion = artifactVersion;
      } else {
        delete updatedRoom.sandboxArtifactVersion;
      }
      if (codeAgentSourceRef) {
        updatedRoom.sandboxCodeAgentSourceRef = codeAgentSourceRef;
      } else {
        delete updatedRoom.sandboxCodeAgentSourceRef;
      }
      const encoded = JSON.stringify(updatedRoom);
      this.hash('rooms').set(roomId, encoded);
      return encoded;
    }

    if (script.includes('local passwordMode = ARGV[3]')) {
      const [roomId, updatedAt, passwordMode, passwordHash, postingScheduleMode, postingScheduleJson] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return '';
      const room = JSON.parse(roomJson);
      if (passwordMode === 'set') {
        this.strings.set(options.keys[1], passwordHash);
        room.hasPassword = true;
      } else if (passwordMode === 'clear') {
        this.strings.delete(options.keys[1]);
        delete room.hasPassword;
      }
      if (postingScheduleMode === 'set') {
        room.postingSchedule = JSON.parse(postingScheduleJson);
      } else if (postingScheduleMode === 'clear') {
        delete room.postingSchedule;
      }
      const updatedRoom = {
        ...room,
        updatedAt,
      };
      const encoded = JSON.stringify(updatedRoom);
      this.hash('rooms').set(roomId, encoded);
      return encoded;
    }

    if (script.includes('local expectedCreatorId = ARGV[2]')) {
      const [roomId, creatorId, name, updatedAt] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, ''];
      const room = JSON.parse(roomJson);
      if (room.creatorId !== creatorId) {
        return [2, room.creatorId || ''];
      }
      const updatedRoom = {
        ...room,
        name,
        updatedAt,
      };
      const encoded = JSON.stringify(updatedRoom);
      this.hash('rooms').set(roomId, encoded);
      return [1, encoded];
    }

    if (script.includes('local clientId = ARGV[1]')) {
      const [roomMembersKey, clientSocketsKey] = options.keys;
      const [clientId, socketId, isJoining] = options.arguments;
      if (isJoining === '1') {
        this.set(clientSocketsKey).add(socketId);
        this.set(roomMembersKey).add(clientId);
      } else {
        this.set(clientSocketsKey).delete(socketId);
        if (this.set(clientSocketsKey).size === 0) {
          await this.del(clientSocketsKey);
          this.set(roomMembersKey).delete(clientId);
        }
      }
      return this.set(roomMembersKey).size;
    }

    if (script.includes('local dedupeField = ARGV[4]')) {
      const [roomsKey, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, messagePayload, lastActivityAt, dedupeField, messageId] = options.arguments;
      const roomJson = this.hash(roomsKey).get(roomId);
      if (!roomJson) return [0, '', ''];

      if (dedupeField) {
        const index = this.hash(clientMessageIdsKey);
        const existingMessageId = index.get(dedupeField);
        if (!existingMessageId && !index.has('__roomtalk_index_ready__')) {
          this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
        }
        const indexedMessageId = this.hash(clientMessageIdsKey).get(dedupeField);
        if (indexedMessageId) {
          const existingPayload = (this.lists.get(messageKey) || []).find(item => {
            try {
              return JSON.parse(item).id === indexedMessageId;
            } catch {
              return false;
            }
          });
          if (existingPayload) return [2, roomJson, existingPayload];
          this.hash(clientMessageIdsKey).delete(dedupeField);
        }
      }

      const room = JSON.parse(roomJson);
      const updatedRoom = {
        ...room,
        lastActivityAt: latest(room.lastActivityAt || room.createdAt, lastActivityAt),
      };
      this.hash(roomsKey).set(roomId, JSON.stringify(updatedRoom));
      const list = this.lists.get(messageKey) || [];
      list.push(messagePayload);
      this.lists.set(messageKey, list);
      if (dedupeField) {
        this.hash(clientMessageIdsKey).set(dedupeField, messageId);
        this.hash(clientMessageIdsKey).set('__roomtalk_index_ready__', '1');
      }
      return [1, JSON.stringify(updatedRoom), messagePayload];
    }

    if (script.includes("redis.call('ZADD', KEYS[5]")) {
      const [, messageKey, mediaAssetsKey, roomMediaAssetsKey, roomMediaAssetsTimelineKey] = options.keys;
      const [roomId, messagePayload, lastActivityAt, assetId, assetPayload, assetScore] = options.arguments;
      const updatedRoom = this.updateRoomActivity(roomId, lastActivityAt, true);
      if (!updatedRoom) return [0, ''];
      const list = this.lists.get(messageKey) || [];
      list.push(messagePayload);
      this.lists.set(messageKey, list);
      this.hash(mediaAssetsKey).set(assetId, assetPayload);
      this.set(roomMediaAssetsKey).add(assetId);
      this.zset(roomMediaAssetsTimelineKey).set(assetId, Number(assetScore));
      return [1, JSON.stringify(updatedRoom)];
    }

    if (script.includes('local mediaMessageId')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, messageId, mimeType] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, 0, '', ''];
      const list = this.lists.get(messageKey) || [];
      const index = list.findIndex(item => {
        try {
          const parsed = JSON.parse(item);
          return parsed.id === messageId && parsed.messageType === 'media';
        } catch {
          return false;
        }
      });
      if (index === -1) return [1, 0, roomJson, ''];
      const updatedMessage = { ...JSON.parse(list[index]), content: '', messageType: 'media', mimeType };
      delete updatedMessage.mediaAsset;
      list[index] = JSON.stringify(updatedMessage);
      this.lists.set(messageKey, list);
      return [1, 1, roomJson, list[index]];
    }

    if (script.includes('local messagePayload')) {
      const [, messageKey] = options.keys;
      const [roomId, payload, lastActivityAt] = options.arguments;
      const updatedRoom = this.updateRoomActivity(roomId, lastActivityAt, true);
      if (!updatedRoom) return [0, ''];
      const list = this.lists.get(messageKey) || [];
      list.push(payload);
      this.lists.set(messageKey, list);
      return [1, JSON.stringify(updatedRoom)];
    }

    if (script.includes('redis.call(\'LSET\'')) {
      const [, messageKey] = options.keys;
      const [roomId, messageId, newContent, updatedAt] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, 0, '', ''];
      const list = this.lists.get(messageKey) || [];
      const index = list.findIndex(item => {
        try {
          return JSON.parse(item).id === messageId;
        } catch {
          return false;
        }
      });
      if (index === -1) return [1, 0, roomJson, ''];
      const updatedMessage = { ...JSON.parse(list[index]), content: newContent, updatedAt };
      list[index] = JSON.stringify(updatedMessage);
      this.lists.set(messageKey, list);
      const room = JSON.parse(roomJson);
      const updatedRoom = { ...room };
      this.hash('rooms').set(roomId, JSON.stringify(updatedRoom));
      return [1, 1, JSON.stringify(updatedRoom), list[index]];
    }

    if (script.includes('return { 1, found, #remaining, cjson.encode(room) }')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, messageId] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, 0, 0, ''];
      const list = this.lists.get(messageKey) || [];
      const remaining = list.filter(item => {
        try {
          return JSON.parse(item).id !== messageId;
        } catch {
          return true;
        }
      });
      const found = remaining.length !== list.length;
      if (!found) return [1, 0, list.length, roomJson];
      const latestTimestamp = getLatestMessageTimestamp(remaining.map(item => JSON.parse(item)));
      const room = JSON.parse(roomJson);
      const updatedRoom = {
        ...room,
        lastActivityAt: latestTimestamp || room.createdAt,
      };
      this.hash('rooms').set(roomId, JSON.stringify(updatedRoom));
      this.lists.set(messageKey, remaining);
      this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
      return [1, 1, remaining.length, JSON.stringify(updatedRoom)];
    }

    if (script.includes('local mode = ARGV[3]')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, messageId, mode] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, 0, 0, ''];
      const list = this.lists.get(messageKey) || [];
      const targetIndex = list.findIndex(item => {
        try {
          return JSON.parse(item).id === messageId;
        } catch {
          return false;
        }
      });
      if (targetIndex === -1) return [1, 0, list.length, roomJson, ...list];
      const keepCount = mode === 'before' ? targetIndex : targetIndex + 1;
      const remaining = list.slice(0, keepCount);
      const latestTimestamp = getLatestMessageTimestamp(remaining.map(item => JSON.parse(item)));
      const room = JSON.parse(roomJson);
      const updatedRoom = {
        ...room,
        lastActivityAt: latestTimestamp || room.createdAt,
      };
      this.hash('rooms').set(roomId, JSON.stringify(updatedRoom));
      this.lists.set(messageKey, remaining);
      this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
      return [1, 1, remaining.length, JSON.stringify(updatedRoom), ...remaining];
    }

    if (script.includes('cjson.encode(room), updatedPayload')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, messageId, newContent, updatedAt] = options.arguments;
      const roomJson = this.hash('rooms').get(roomId);
      if (!roomJson) return [0, 0, 0, '', ''];
      const list = this.lists.get(messageKey) || [];
      const targetIndex = list.findIndex(item => {
        try {
          return JSON.parse(item).id === messageId;
        } catch {
          return false;
        }
      });
      if (targetIndex === -1) return [1, 0, list.length, roomJson, '', ...list];
      const updatedMessage = { ...JSON.parse(list[targetIndex]), content: newContent, updatedAt };
      const remaining = [...list.slice(0, targetIndex), JSON.stringify(updatedMessage)];
      const latestTimestamp = getLatestMessageTimestamp(remaining.map(item => JSON.parse(item)));
      const room = JSON.parse(roomJson);
      const updatedRoom = {
        ...room,
        lastActivityAt: latestTimestamp || room.createdAt,
      };
      this.hash('rooms').set(roomId, JSON.stringify(updatedRoom));
      this.lists.set(messageKey, remaining);
      this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
      return [1, 1, remaining.length, JSON.stringify(updatedRoom), JSON.stringify(updatedMessage), ...remaining];
    }

    if (script.includes('local payload = ARGV[3]')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, targetId, payload, lastActivityAt] = options.arguments;
      const updatedRoom = this.updateRoomActivity(roomId, lastActivityAt, true);
      if (!updatedRoom) return [0, 0, 0, ''];
      const list = this.lists.get(messageKey) || [];
      const index = list.findIndex(item => {
        try {
          return JSON.parse(item).id === targetId;
        } catch {
          return false;
        }
      });
      if (index === -1) {
        list.push(payload);
        this.lists.set(messageKey, list);
        this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
        return [1, 0, list.length, JSON.stringify(updatedRoom)];
      }
      list[index] = payload;
      this.lists.set(messageKey, list);
      this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
      return [1, 1, list.length, JSON.stringify(updatedRoom)];
    }

    if (script.includes('return { 1, #ARGV - 1 }')) {
      const [, messageKey, clientMessageIdsKey] = options.keys;
      const [roomId, ...messages] = options.arguments;
      if (!this.hash('rooms').has(roomId)) return [0, 0];
      this.lists.set(messageKey, messages);
      this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
      return [1, messages.length];
    }

    const [, messageKey, clientMessageIdsKey] = options.keys;
    const [roomId, lastActivityAt, ...messages] = options.arguments;
    const updatedRoom = this.updateRoomActivity(roomId, lastActivityAt, false);
    if (!updatedRoom) return [0, 0, ''];
    this.lists.set(messageKey, messages);
    this.rebuildClientMessageIds(messageKey, clientMessageIdsKey);
    return [1, messages.length, JSON.stringify(updatedRoom)];
  }

  async flushDb() {
    this.hashes.clear();
    this.lists.clear();
    this.sets.clear();
    this.zsets.clear();
    this.strings.clear();
  }
}

type RoomRow = {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  last_activity_at: string;
  creator_id: string;
  updated_at?: string;
  type?: Room['type'] | null;
  sandbox_id?: string | null;
  sandbox_status?: Room['sandboxStatus'] | null;
  sandbox_updated_at?: string | null;
  sandbox_artifact_version?: string | null;
  sandbox_code_agent_source_ref?: string | null;
  code_agent_session_id?: string | null;
  code_agent_status?: Room['codeAgentStatus'] | null;
  code_agent_access?: Room['codeAgentAccess'] | null;
  code_agent_mode?: Room['codeAgentMode'] | null;
  code_agent_backend?: Room['codeAgentBackend'] | null;
};

type MessageRow = {
  id: string;
  room_id: string;
  client_id: string;
  client_message_id?: string | null;
  client_batch_id?: string | null;
  client_batch_index?: number | null;
  content: string;
  timestamp: string;
  updated_at: string | null;
  message_type: Message['messageType'];
  username: string | null;
  avatar: unknown;
  mime_type: string | null;
  status: Message['status'] | null;
  turn_id?: string | null;
  model_step_id?: string | null;
  model_step_sequence?: number | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  tool_args?: unknown;
  tool_output_preview?: string | null;
  exit_code?: number | null;
  is_error?: boolean | null;
  ai_model: unknown;
  usage: unknown;
  cost: unknown;
  reply_to: unknown;
  ui_payload: unknown;
  ai_stream_owner_id: string | null;
  ai_stream_fence: number;
  code_agent_mode?: string | null;
  code_agent_queued_input?: unknown;
  code_agent_image_message_ids?: unknown;
  position: number;
};

type RoomMemberRow = {
  room_id: string;
  client_id: string;
  role: RoomMemberRole;
  joined_at: string;
};

type MediaAssetRow = {
  id: string;
  room_id: string;
  message_id: string | null;
  object_key: string;
  kind: MediaAsset['kind'];
  mime_type: string;
  byte_size: number;
  filename: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  uploaded_by_client_id: string | null;
  created_at: string;
};

const toTime = (value: string) => Date.parse(value) || 0;
const latest = (first: string, second: string) => toTime(first) >= toTime(second) ? first : second;
function getLatestMessageTimestamp(messages: Message[]): string | undefined {
  return messages.reduce<string | undefined>((currentLatest, item) => (
    !currentLatest || toTime(item.timestamp) > toTime(currentLatest)
      ? item.timestamp
      : currentLatest
  ), undefined);
}
const jsonValue = (value: unknown) => value === null || value === undefined ? null : value;

class StatefulPostgresPool implements PostgresPool, PostgresClient {
  rooms = new Map<string, RoomRow>();
  messages = new Map<string, MessageRow[]>();
  roomMembers = new Map<string, Map<string, RoomMemberRow>>();
  roomSaves = new Map<string, Map<string, string>>();
  mediaAssets = new Map<string, MediaAssetRow>();
  costs = new Map<string, number>();
  clientProfiles = new Map<string, string>();
  released = false;

  async connect(): Promise<PostgresClient> {
    this.released = false;
    return this;
  }

  release() {
    this.released = true;
  }

  async query<T = any>(sql: string, params: unknown[] = []): Promise<PostgresQueryResult<T>> {
    const compactSql = sql.replace(/\s+/g, ' ').trim();

    if (compactSql === 'BEGIN' || compactSql === 'COMMIT' || compactSql === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }

    if (/INSERT INTO client_profiles/.test(compactSql)) {
      this.clientProfiles.set(String(params[0]), String(params[1]));
      return { rows: [], rowCount: 1 };
    }

    if (/SELECT client_id, nickname FROM client_profiles WHERE client_id = ANY\(\$1\)/.test(compactSql)) {
      const ids = (params[0] as string[]) || [];
      const rows = ids
        .filter(id => this.clientProfiles.has(id))
        .map(id => ({ client_id: id, nickname: this.clientProfiles.get(id) }));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/SELECT 1 FROM rooms WHERE id = \$1 LIMIT 1/.test(compactSql)) {
      return { rows: (this.rooms.has(String(params[0])) ? [{}] : []) as T[], rowCount: this.rooms.has(String(params[0])) ? 1 : 0 };
    }

    if (/INSERT INTO rooms/.test(compactSql)) {
      const [
        id,
        name,
        description,
        createdAt,
        lastActivityAt,
        creatorId,
        roomType,
        sandboxId,
        sandboxStatus,
        sandboxUpdatedAt,
        sandboxArtifactVersion,
        sandboxCodeAgentSourceRef,
        codeAgentSessionId,
        codeAgentStatus,
        codeAgentAccess,
        codeAgentMode,
        codeAgentBackend,
        shouldUpdateType,
      ] = params;
      const roomId = String(id);
      const existing = this.rooms.get(roomId);
      const saved: RoomRow = existing
        ? {
          ...existing,
          name: String(name),
          description: description === null || description === undefined ? null : String(description),
          last_activity_at: latest(existing.last_activity_at, String(lastActivityAt)),
          type: shouldUpdateType ? roomType as Room['type'] : existing.type,
          sandbox_id: sandboxId === null || sandboxId === undefined ? existing.sandbox_id : String(sandboxId),
          sandbox_status: sandboxStatus === null || sandboxStatus === undefined ? existing.sandbox_status : sandboxStatus as Room['sandboxStatus'],
          sandbox_updated_at: sandboxUpdatedAt === null || sandboxUpdatedAt === undefined ? existing.sandbox_updated_at : String(sandboxUpdatedAt),
          sandbox_artifact_version: sandboxArtifactVersion === null || sandboxArtifactVersion === undefined ? existing.sandbox_artifact_version : String(sandboxArtifactVersion),
          sandbox_code_agent_source_ref: sandboxCodeAgentSourceRef === null || sandboxCodeAgentSourceRef === undefined ? existing.sandbox_code_agent_source_ref : String(sandboxCodeAgentSourceRef),
          code_agent_session_id: codeAgentSessionId === null || codeAgentSessionId === undefined ? existing.code_agent_session_id : String(codeAgentSessionId),
          code_agent_status: codeAgentStatus === null || codeAgentStatus === undefined ? existing.code_agent_status : codeAgentStatus as Room['codeAgentStatus'],
          code_agent_access: codeAgentAccess === null || codeAgentAccess === undefined ? existing.code_agent_access : codeAgentAccess as Room['codeAgentAccess'],
          code_agent_mode: codeAgentMode === null || codeAgentMode === undefined ? existing.code_agent_mode : codeAgentMode as Room['codeAgentMode'],
          code_agent_backend: codeAgentBackend === null || codeAgentBackend === undefined ? existing.code_agent_backend : codeAgentBackend as Room['codeAgentBackend'],
          updated_at: new Date().toISOString(),
        }
        : {
          id: roomId,
          name: String(name),
          description: description === null || description === undefined ? null : String(description),
          created_at: String(createdAt),
          last_activity_at: String(lastActivityAt),
          creator_id: String(creatorId),
          type: roomType as Room['type'],
          sandbox_id: sandboxId === null || sandboxId === undefined ? null : String(sandboxId),
          sandbox_status: sandboxStatus === null || sandboxStatus === undefined ? null : sandboxStatus as Room['sandboxStatus'],
          sandbox_updated_at: sandboxUpdatedAt === null || sandboxUpdatedAt === undefined ? null : String(sandboxUpdatedAt),
          sandbox_artifact_version: sandboxArtifactVersion === null || sandboxArtifactVersion === undefined ? null : String(sandboxArtifactVersion),
          sandbox_code_agent_source_ref: sandboxCodeAgentSourceRef === null || sandboxCodeAgentSourceRef === undefined ? null : String(sandboxCodeAgentSourceRef),
          code_agent_session_id: codeAgentSessionId === null || codeAgentSessionId === undefined ? null : String(codeAgentSessionId),
          code_agent_status: codeAgentStatus === null || codeAgentStatus === undefined ? null : codeAgentStatus as Room['codeAgentStatus'],
          code_agent_access: codeAgentAccess === null || codeAgentAccess === undefined ? null : codeAgentAccess as Room['codeAgentAccess'],
          code_agent_mode: codeAgentMode === null || codeAgentMode === undefined ? null : codeAgentMode as Room['codeAgentMode'],
          code_agent_backend: codeAgentBackend === null || codeAgentBackend === undefined ? null : codeAgentBackend as Room['codeAgentBackend'],
          updated_at: new Date().toISOString(),
        };
      this.rooms.set(roomId, saved);
      return { rows: [saved] as T[], rowCount: 1 };
    }

    if (/INSERT INTO room_members/.test(compactSql)) {
      const roomId = String(params[0]);
      const clientId = String(params[1]);
      const role = (params.length >= 4 ? String(params[2]) : 'owner') as RoomMemberRole;
      const joinedAt = String(params.length >= 4 ? params[3] : params[2]);
      const roomMembers = this.roomMembers.get(roomId) || new Map<string, RoomMemberRow>();
      const existing = roomMembers.get(clientId);
      const member: RoomMemberRow = {
        room_id: roomId,
        client_id: clientId,
        role: existing?.role === 'owner' || role === 'owner' ? 'owner' : 'member',
        joined_at: existing?.joined_at || joinedAt,
      };
      roomMembers.set(clientId, member);
      this.roomMembers.set(roomId, roomMembers);
      return { rows: [member] as T[], rowCount: 1 };
    }

    if (/DELETE FROM room_members WHERE room_id = \$1 AND client_id = \$2 AND role <> 'owner'/.test(compactSql)) {
      const roomId = String(params[0]);
      const clientId = String(params[1]);
      const roomMembers = this.roomMembers.get(roomId);
      const existing = roomMembers?.get(clientId);
      if (!roomMembers || !existing || existing.role === 'owner') {
        return { rows: [], rowCount: 0 };
      }
      roomMembers.delete(clientId);
      return { rows: [], rowCount: 1 };
    }

    if (/SELECT 1 FROM room_members WHERE room_id = \$1 AND client_id = \$2 LIMIT 1/.test(compactSql)) {
      const member = this.roomMembers.get(String(params[0]))?.get(String(params[1]));
      return { rows: (member ? [{}] : []) as T[], rowCount: member ? 1 : 0 };
    }

    if (/FROM room_members WHERE room_id = \$1 AND client_id = \$2/.test(compactSql)) {
      const member = this.roomMembers.get(String(params[0]))?.get(String(params[1]));
      return { rows: (member ? [member] : []) as T[], rowCount: member ? 1 : 0 };
    }

    if (/FROM room_members WHERE room_id = \$1 ORDER BY joined_at ASC/.test(compactSql)) {
      const rows = [...(this.roomMembers.get(String(params[0]))?.values() || [])]
        .sort((first, second) => toTime(first.joined_at) - toTime(second.joined_at));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/FROM rooms WHERE id = \$1 FOR UPDATE/.test(compactSql)) {
      const room = this.rooms.get(String(params[0]));
      return { rows: (room ? [room] : []) as T[], rowCount: room ? 1 : 0 };
    }

    if (/FROM room_messages WHERE room_id = \$1 AND client_id = \$2 AND client_message_id = \$3 LIMIT 1/.test(compactSql)) {
      const [roomId, clientId, clientMessageId] = params.map(String);
      const existing = (this.messages.get(roomId) || []).find(row => (
        row.client_id === clientId && row.client_message_id === clientMessageId
      ));
      return { rows: (existing ? [existing] : []) as T[], rowCount: existing ? 1 : 0 };
    }

    if (/SELECT COALESCE\(MAX\(position\), -1\) \+ 1 AS position FROM room_messages WHERE room_id = \$1/.test(compactSql)) {
      const rows = this.messages.get(String(params[0])) || [];
      const maxPosition = rows.reduce((max, row) => Math.max(max, row.position), -1);
      return { rows: [{ position: maxPosition + 1 }] as T[], rowCount: 1 };
    }

    if (/INSERT INTO room_messages/.test(compactSql)) {
      const [
        id,
        roomId,
        clientId,
        content,
        timestamp,
        updatedAt,
        messageType,
        username,
        avatar,
        mimeType,
        status,
        turnId,
        toolCallId,
        toolName,
        toolArgs,
        toolOutputPreview,
        exitCode,
        isError,
        aiModel,
        usage,
        cost,
        replyTo,
        uiPayload,
        aiStreamOwnerId,
        aiStreamFence,
        codeAgentMode,
        codeAgentQueuedInput,
        codeAgentImageMessageIds,
        position,
        modelStepId,
        modelStepSequence,
        clientMessageId,
        clientBatchId,
        clientBatchIndex,
      ] = params;
      const roomMessages = this.messages.get(String(roomId)) || [];
      const existingIndex = roomMessages.findIndex(message => message.id === id);
      const existingPosition = existingIndex === -1 ? Number(position) : roomMessages[existingIndex].position;
      const row: MessageRow = {
        id: String(id),
        room_id: String(roomId),
        client_id: String(clientId),
        client_message_id: clientMessageId === null || clientMessageId === undefined ? null : String(clientMessageId),
        client_batch_id: clientBatchId === null || clientBatchId === undefined ? null : String(clientBatchId),
        client_batch_index: clientBatchIndex === null || clientBatchIndex === undefined ? null : Number(clientBatchIndex),
        content: String(content),
        timestamp: String(timestamp),
        updated_at: updatedAt === null || updatedAt === undefined ? null : String(updatedAt),
        message_type: messageType as Message['messageType'],
        username: username === null || username === undefined ? null : String(username),
        avatar: jsonValue(avatar),
        mime_type: mimeType === null || mimeType === undefined ? null : String(mimeType),
        status: status === null || status === undefined ? null : status as Message['status'],
        turn_id: turnId === null || turnId === undefined ? null : String(turnId),
        model_step_id: modelStepId === null || modelStepId === undefined ? null : String(modelStepId),
        model_step_sequence: modelStepSequence === null || modelStepSequence === undefined ? null : Number(modelStepSequence),
        tool_call_id: toolCallId === null || toolCallId === undefined ? null : String(toolCallId),
        tool_name: toolName === null || toolName === undefined ? null : String(toolName),
        tool_args: jsonValue(toolArgs),
        tool_output_preview: toolOutputPreview === null || toolOutputPreview === undefined ? null : String(toolOutputPreview),
        exit_code: exitCode === null || exitCode === undefined ? null : Number(exitCode),
        is_error: isError === null || isError === undefined ? null : Boolean(isError),
        ai_model: jsonValue(aiModel),
        usage: jsonValue(usage),
        cost: jsonValue(cost),
        reply_to: jsonValue(replyTo),
        ui_payload: jsonValue(uiPayload),
        ai_stream_owner_id: aiStreamOwnerId === null || aiStreamOwnerId === undefined ? null : String(aiStreamOwnerId),
        ai_stream_fence: aiStreamFence === null || aiStreamFence === undefined ? 0 : Number(aiStreamFence),
        code_agent_mode: codeAgentMode === null || codeAgentMode === undefined ? null : String(codeAgentMode),
        code_agent_queued_input: jsonValue(codeAgentQueuedInput),
        code_agent_image_message_ids: jsonValue(codeAgentImageMessageIds),
        position: existingPosition,
      };
      if (existingIndex === -1) {
        roomMessages.push(row);
      } else {
        roomMessages[existingIndex] = row;
      }
      this.messages.set(String(roomId), roomMessages);
      return {
        rows: (/\bRETURNING\b/.test(compactSql) ? [row] : []) as T[],
        rowCount: 1,
      };
    }

    if (/INSERT INTO media_assets/.test(compactSql)) {
      const [id, roomId, messageId, objectKey, kind, mimeType, byteSize, filename, width, height, durationMs, uploadedByClientId, createdAt] = params;
      const row: MediaAssetRow = {
        id: String(id),
        room_id: String(roomId),
        message_id: messageId === null || messageId === undefined ? null : String(messageId),
        object_key: String(objectKey),
        kind: kind as MediaAsset['kind'],
        mime_type: String(mimeType),
        byte_size: Number(byteSize),
        filename: filename === null || filename === undefined ? null : String(filename),
        width: width === null || width === undefined ? null : Number(width),
        height: height === null || height === undefined ? null : Number(height),
        duration_ms: durationMs === null || durationMs === undefined ? null : Number(durationMs),
        uploaded_by_client_id: uploadedByClientId === null || uploadedByClientId === undefined ? null : String(uploadedByClientId),
        created_at: String(createdAt),
      };
      this.mediaAssets.set(row.id, row);
      return { rows: [row] as T[], rowCount: 1 };
    }

    if (/^SELECT .* FROM media_assets WHERE id = \$1/.test(compactSql)) {
      const row = this.mediaAssets.get(String(params[0]));
      return { rows: (row ? [row] : []) as T[], rowCount: row ? 1 : 0 };
    }

    if (/^SELECT .* FROM media_assets WHERE message_id = \$1/.test(compactSql)) {
      const row = [...this.mediaAssets.values()].find(asset => asset.message_id === params[0]);
      return { rows: (row ? [row] : []) as T[], rowCount: row ? 1 : 0 };
    }

    if (/^SELECT .* FROM media_assets WHERE room_id = \$1 AND kind = ANY\(\$2::text\[\]\)/.test(compactSql)) {
      const roomId = String(params[0]);
      const kinds = new Set((params[1] as string[]) || []);
      const sinceIndex = /created_at >= \$3/.test(compactSql) ? 2 : -1;
      const beforeIndex = /created_at < \$\d+ OR \(created_at = \$\d+ AND id < \$\d+\)/.test(compactSql)
        ? (sinceIndex === -1 ? 2 : 3)
        : -1;
      const sinceTime = sinceIndex === -1 ? Number.NEGATIVE_INFINITY : toTime(String(params[sinceIndex]));
      const beforeTime = beforeIndex === -1 ? Number.POSITIVE_INFINITY : toTime(String(params[beforeIndex]));
      const beforeId = beforeIndex === -1 ? null : String(params[beforeIndex + 1]);
      const limit = Number(params[params.length - 1]) || 40;
      const rows = [...this.mediaAssets.values()]
        .filter(asset => asset.room_id === roomId)
        .filter(asset => kinds.has(asset.kind))
        .filter(asset => toTime(asset.created_at) >= sinceTime)
        .filter(asset => {
          const createdAt = toTime(asset.created_at);
          return beforeIndex === -1 || createdAt < beforeTime || (createdAt === beforeTime && asset.id < beforeId!);
        })
        .sort((first, second) => toTime(second.created_at) - toTime(first.created_at) || second.id.localeCompare(first.id))
        .slice(0, limit);
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/^SELECT .* FROM media_assets WHERE room_id = \$1 ORDER BY created_at ASC/.test(compactSql)) {
      const rows = [...this.mediaAssets.values()]
        .filter(asset => asset.room_id === params[0])
        .sort((first, second) => toTime(first.created_at) - toTime(second.created_at));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/DELETE FROM media_assets WHERE room_id = \$1 AND message_id = \$2 RETURNING object_key/.test(compactSql)) {
      const [roomId, messageId] = params.map(String);
      const removed = [...this.mediaAssets.values()].filter(asset => asset.room_id === roomId && asset.message_id === messageId);
      removed.forEach(asset => this.mediaAssets.delete(asset.id));
      return { rows: removed.map(asset => ({ object_key: asset.object_key })) as T[], rowCount: removed.length };
    }

    const mediaByPositionMatch = compactSql.match(/DELETE FROM media_assets WHERE room_id = \$1 AND message_id IN \( SELECT id FROM room_messages WHERE room_id = \$1 AND position (>=|>) \$2 \) RETURNING object_key/);
    if (mediaByPositionMatch) {
      const operator = mediaByPositionMatch[1];
      const roomId = String(params[0]);
      const position = Number(params[1]);
      const roomMessages = this.messages.get(roomId) || [];
      const targetIds = new Set(
        roomMessages
          .filter(row => operator === '>=' ? Number(row.position) >= position : Number(row.position) > position)
          .map(row => row.id)
      );
      const removed = [...this.mediaAssets.values()].filter(asset => asset.room_id === roomId && asset.message_id !== null && targetIds.has(asset.message_id));
      removed.forEach(asset => this.mediaAssets.delete(asset.id));
      return { rows: removed.map(asset => ({ object_key: asset.object_key })) as T[], rowCount: removed.length };
    }

    if (/DELETE FROM media_assets WHERE room_id = \$1 RETURNING object_key/.test(compactSql)) {
      const roomId = String(params[0]);
      const removed = [...this.mediaAssets.values()].filter(asset => asset.room_id === roomId);
      removed.forEach(asset => this.mediaAssets.delete(asset.id));
      return { rows: removed.map(asset => ({ object_key: asset.object_key })) as T[], rowCount: removed.length };
    }

    if (/DELETE FROM media_assets WHERE id = \$1/.test(compactSql)) {
      const deleted = this.mediaAssets.delete(String(params[0]));
      return { rows: [], rowCount: deleted ? 1 : 0 };
    }

    if (/UPDATE rooms SET last_activity_at = GREATEST/.test(compactSql)) {
      const roomId = String(params[0]);
      const timestamp = String(params[1]);
      const room = this.rooms.get(roomId);
      if (!room) return { rows: [], rowCount: 0 };
      const updated = {
        ...room,
        last_activity_at: latest(room.last_activity_at, timestamp),
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE rooms SET last_activity_at = \$2, updated_at = NOW\(\) WHERE id = \$1 RETURNING/.test(compactSql)) {
      const roomId = String(params[0]);
      const timestamp = String(params[1]);
      const room = this.rooms.get(roomId);
      if (!room) return { rows: [], rowCount: 0 };
      const updated = {
        ...room,
        last_activity_at: timestamp,
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE rooms SET last_activity_at = created_at, updated_at = NOW\(\) WHERE id = \$1/.test(compactSql)) {
      const roomId = String(params[0]);
      const room = this.rooms.get(roomId);
      if (!room) return { rows: [], rowCount: 0 };
      const updated = {
        ...room,
        last_activity_at: room.created_at,
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE rooms SET name = \$3, updated_at = NOW\(\) WHERE id = \$1 AND creator_id = \$2 RETURNING/.test(compactSql)) {
      const [roomId, creatorId, name] = params.map(String);
      const room = this.rooms.get(roomId);
      if (!room || room.creator_id !== creatorId) return { rows: [], rowCount: 0 };
      const updated = { ...room, name, updated_at: new Date().toISOString() };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE rooms SET sandbox_id = \$3/.test(compactSql)) {
      const roomId = String(params[0]);
      const expectedSandboxId = String(params[1]);
      const room = this.rooms.get(roomId);
      if (!room || (room.sandbox_id || '') !== expectedSandboxId) return { rows: [], rowCount: 0 };
      const updated = {
        ...room,
        sandbox_id: String(params[2]),
        sandbox_status: params[3] as Room['sandboxStatus'],
        sandbox_updated_at: String(params[4]),
        sandbox_artifact_version: params[5] === null || params[5] === undefined ? null : String(params[5]),
        sandbox_code_agent_source_ref: params[6] === null || params[6] === undefined ? null : String(params[6]),
        code_agent_session_id: null,
        code_agent_last_turn_id: null,
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE rooms SET sandbox_status = \$3/.test(compactSql)) {
      const roomId = String(params[0]);
      const expectedStatuses = params[1] as string[];
      const nextStatus = params[2] as Room['sandboxStatus'];
      const updatedAt = String(params[3]);
      const expectedSandboxId = params[4] === null || params[4] === undefined ? undefined : String(params[4]);
      const room = this.rooms.get(roomId);
      if (!room) return { rows: [], rowCount: 0 };
      const currentStatus = room.sandbox_status || 'none';
      if (!expectedStatuses.includes(currentStatus)) return { rows: [], rowCount: 0 };
      if (expectedSandboxId !== undefined && (room.sandbox_id || '') !== expectedSandboxId) {
        return { rows: [], rowCount: 0 };
      }
      const updated = {
        ...room,
        sandbox_status: nextStatus,
        sandbox_updated_at: updatedAt,
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, updated);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE room_messages SET content = \$3, message_type = 'media', mime_type = \$4 WHERE room_id = \$1 AND id = \$2 AND message_type = 'media' RETURNING/.test(compactSql)) {
      const [roomId, messageId, content, mimeType] = params.map(String);
      const rows = this.messages.get(roomId) || [];
      const index = rows.findIndex(row => row.id === messageId && row.message_type === 'media');
      if (index === -1) return { rows: [], rowCount: 0 };
      const updated = { ...rows[index], content, message_type: 'media' as const, mime_type: mimeType };
      rows[index] = updated;
      this.messages.set(roomId, rows);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE room_messages SET content = \$3, updated_at = \$4, ui_payload = NULL WHERE room_id = \$1 AND id = \$2 RETURNING/.test(compactSql)) {
      const [roomId, messageId, content, updatedAt] = params.map(String);
      const rows = this.messages.get(roomId) || [];
      const index = rows.findIndex(row => row.id === messageId);
      if (index === -1) return { rows: [], rowCount: 0 };
      const updated = { ...rows[index], content, updated_at: updatedAt, ui_payload: null };
      rows[index] = updated;
      this.messages.set(roomId, rows);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/UPDATE room_messages SET content = \$3 WHERE room_id = \$1 AND id = \$2 RETURNING/.test(compactSql)) {
      const [roomId, messageId, content] = params.map(String);
      const rows = this.messages.get(roomId) || [];
      const index = rows.findIndex(row => row.id === messageId);
      if (index === -1) return { rows: [], rowCount: 0 };
      const updated = { ...rows[index], content };
      rows[index] = updated;
      this.messages.set(roomId, rows);
      return { rows: [updated] as T[], rowCount: 1 };
    }

    if (/DELETE FROM room_messages WHERE room_id = \$1 AND id = \$2 RETURNING id/.test(compactSql)) {
      const [roomId, messageId] = params.map(String);
      const rows = this.messages.get(roomId) || [];
      const remaining = rows.filter(row => row.id !== messageId);
      const deleted = remaining.length !== rows.length;
      this.messages.set(roomId, remaining);
      return { rows: (deleted ? [{ id: messageId }] : []) as T[], rowCount: deleted ? 1 : 0 };
    }

    if (/^SELECT id, room_id, client_id, .+, position, reactions FROM room_messages WHERE room_id = \$1 AND id = \$2$/.test(compactSql)) {
      const [roomId, messageId] = params.map(String);
      const row = (this.messages.get(roomId) || []).find(item => item.id === messageId);
      return { rows: (row ? [row] : []) as T[], rowCount: row ? 1 : 0 };
    }

    if (/SELECT position(?:, turn_id, client_id, client_batch_id)? FROM room_messages WHERE room_id = \$1 AND id = \$2/.test(compactSql)) {
      const [roomId, messageId] = params.map(String);
      const row = (this.messages.get(roomId) || []).find(item => item.id === messageId);
      return { rows: (row ? [{ position: row.position, turn_id: row.turn_id, client_id: row.client_id, client_batch_id: row.client_batch_id }] : []) as T[], rowCount: row ? 1 : 0 };
    }

    if (/SELECT MIN\(position\) AS position FROM room_messages WHERE room_id = \$1 AND turn_id = \$2/.test(compactSql)) {
      const rows = (this.messages.get(String(params[0])) || []).filter(row => row.turn_id === params[1]);
      const position = rows.length ? Math.min(...rows.map(row => row.position)) : null;
      return { rows: [{ position }] as T[], rowCount: 1 };
    }

    if (/SELECT MIN\(position\) AS position FROM room_messages WHERE room_id = \$1 AND client_id = \$2 AND client_batch_id = \$3/.test(compactSql)) {
      const rows = (this.messages.get(String(params[0])) || []).filter(row => (
        row.client_id === params[1] && row.client_batch_id === params[2]
      ));
      const position = rows.length ? Math.min(...rows.map(row => row.position)) : null;
      return { rows: [{ position }] as T[], rowCount: 1 };
    }

    if (compactSql.startsWith('WITH history AS NOT MATERIALIZED (') && compactSql.includes('recent_units AS (')) {
      const boundary = params[1] === null ? Number.POSITIVE_INFINITY : Number(params[1]);
      const candidates = [...(this.messages.get(String(params[0])) || [])]
        .filter(row => row.position < boundary)
        .filter(row => !params[3] || (row.status !== 'streaming' &&
          (!row.code_agent_queued_input || JSON.parse(String(row.code_agent_queued_input)).state === 'started')))
        .sort((a, b) => b.position - a.position);
      const selected = new Set<string>();
      let length = 0;
      for (const [index, row] of candidates.entries()) {
        const key = row.turn_id
          ? `turn:${row.turn_id}`
          : row.client_batch_id
            ? `batch:${row.client_id}:${row.client_batch_id}`
            : `message:${row.id}`;
        if (selected.size < Number(params[2])) selected.add(key);
        if (selected.has(key)) length = index + 1;
      }
      const rows = candidates.slice(0, length).reverse().map(row => ({
        ...row, has_more: length < candidates.length,
      }));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/DELETE FROM room_messages WHERE room_id = \$1 AND position (>=|>) \$2/.test(compactSql)) {
      const roomId = String(params[0]);
      const position = Number(params[1]);
      const deleteAtOrAfter = /position >= \$2/.test(compactSql);
      const rows = this.messages.get(roomId) || [];
      const remaining = rows.filter(row => deleteAtOrAfter ? row.position < position : row.position <= position);
      const deletedCount = rows.length - remaining.length;
      this.messages.set(roomId, remaining);
      return { rows: [], rowCount: deletedCount };
    }

    if (/SELECT timestamp FROM room_messages WHERE room_id = \$1 ORDER BY timestamp DESC LIMIT 1/.test(compactSql)) {
      const rows = [...(this.messages.get(String(params[0])) || [])]
        .sort((first, second) => toTime(second.timestamp) - toTime(first.timestamp));
      return { rows: (rows[0] ? [{ timestamp: rows[0].timestamp }] : []) as T[], rowCount: rows[0] ? 1 : 0 };
    }

    if (/DELETE FROM room_messages WHERE room_id = \$1/.test(compactSql)) {
      const roomId = String(params[0]);
      const count = this.messages.get(roomId)?.length || 0;
      this.messages.delete(roomId);
      return { rows: [], rowCount: count };
    }

    if (/SELECT DISTINCT workspace_checkpoint->>'objectKey' AS object_key FROM room_agent_turns WHERE room_id = \$1/.test(compactSql)) {
      return { rows: [], rowCount: 0 };
    }

    if (/UPDATE rooms SET code_agent_workspace_revision_id = NULL WHERE id = \$1/.test(compactSql)) {
      return { rows: [], rowCount: 1 };
    }

    if (/DELETE FROM personal_agent_browser_sessions WHERE room_id = \$1/.test(compactSql)) {
      return { rows: [], rowCount: 0 };
    }

    if (/DELETE FROM code_agent_workspace_revisions WHERE room_id = \$1/.test(compactSql)) {
      return { rows: [], rowCount: 0 };
    }

    if (/DELETE FROM room_agent_turns WHERE room_id = \$1/.test(compactSql)) {
      return { rows: [], rowCount: 0 };
    }

    if (/FROM room_agent_turns WHERE room_id = \$1(?: AND id = ANY\(\$2::text\[\]\))? ORDER BY started_at ASC/.test(compactSql)) {
      return { rows: [], rowCount: 0 };
    }

    if (/FROM room_messages WHERE room_id = \$1 AND position < \$2 ORDER BY position DESC LIMIT \$3/.test(compactSql)) {
      const [roomId, position, limit] = params;
      const rows = [...(this.messages.get(String(roomId)) || [])]
        .filter(row => row.position < Number(position))
        .sort((first, second) => second.position - first.position || toTime(second.timestamp) - toTime(first.timestamp))
        .slice(0, Number(limit));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/FROM room_messages WHERE room_id = \$1 ORDER BY position DESC LIMIT \$2/.test(compactSql)) {
      const [roomId, limit] = params;
      const rows = [...(this.messages.get(String(roomId)) || [])]
        .sort((first, second) => second.position - first.position || toTime(second.timestamp) - toTime(first.timestamp))
        .slice(0, Number(limit));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/FROM room_messages WHERE room_id = \$1 ORDER BY position ASC/.test(compactSql)) {
      const rows = [...(this.messages.get(String(params[0])) || [])]
        .sort((first, second) => first.position - second.position || toTime(first.timestamp) - toTime(second.timestamp));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/SELECT total_usd FROM room_ai_cost_totals WHERE room_id = \$1/.test(compactSql)) {
      const total = this.costs.get(String(params[0]));
      return { rows: (total === undefined ? [] : [{ total_usd: String(total) }]) as T[], rowCount: total === undefined ? 0 : 1 };
    }

    if (/INSERT INTO room_ai_cost_totals/.test(compactSql)) {
      const roomId = String(params[0]);
      const amount = Number(params[1]);
      const next = /room_ai_cost_totals\.total_usd \+ EXCLUDED\.total_usd/.test(compactSql)
        ? (this.costs.get(roomId) || 0) + amount
        : amount;
      this.costs.set(roomId, next);
      return { rows: [{ total_usd: String(next) }] as T[], rowCount: 1 };
    }

    if (/INSERT INTO room_saves/.test(compactSql)) {
      const roomId = String(params[0]);
      const clientId = String(params[1]);
      const savedAt = String(params[2]);
      const room = this.rooms.get(roomId);
      if (!room) {
        return { rows: [], rowCount: 0 };
      }

      const roomSaves = this.roomSaves.get(clientId) || new Map<string, string>();
      roomSaves.set(roomId, savedAt);
      this.roomSaves.set(clientId, roomSaves);
      return { rows: [room] as T[], rowCount: 1 };
    }

    if (/SELECT client_id FROM room_saves WHERE room_id = \$1/.test(compactSql)) {
      const rows = [...this.roomSaves]
        .filter(([, saves]) => saves.has(String(params[0])))
        .map(([client_id]) => ({ client_id }));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/DELETE FROM room_saves WHERE room_id = \$1 AND client_id = \$2/.test(compactSql)) {
      const roomId = String(params[0]);
      const clientId = String(params[1]);
      const deleted = this.roomSaves.get(clientId)?.delete(roomId) || false;
      return { rows: [], rowCount: deleted ? 1 : 0 };
    }

    if (/DELETE FROM room_ai_cost_totals WHERE room_id = \$1/.test(compactSql)) {
      const deleted = this.costs.delete(String(params[0]));
      return { rows: [], rowCount: deleted ? 1 : 0 };
    }

    if (/FROM rooms WHERE creator_id = \$1/.test(compactSql)) {
      const clientId = String(params[0]);
      const rows = [...this.rooms.values()]
        .filter(room => room.creator_id === clientId)
        .sort((first, second) => toTime(second.last_activity_at) - toTime(first.last_activity_at) || toTime(second.created_at) - toTime(first.created_at));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/FROM rooms WHERE type = 'codeAgent'/.test(compactSql)) {
      const rows = [...this.rooms.values()]
        .filter(room => room.type === 'codeAgent' && (room.sandbox_status === 'creating' || room.code_agent_status === 'running'));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/FROM rooms r INNER JOIN room_saves rs ON rs.room_id = r.id WHERE rs.client_id = \$1/.test(compactSql)) {
      const clientId = String(params[0]);
      const saves = this.roomSaves.get(clientId) || new Map<string, string>();
      const rows = [...saves.entries()]
        .map(([roomId, savedAt]) => ({ room: this.rooms.get(roomId), savedAt }))
        .filter((item): item is { room: RoomRow; savedAt: string } => !!item.room)
        .sort((first, second) => (
          toTime(second.savedAt) - toTime(first.savedAt)
          || toTime(second.room.last_activity_at) - toTime(first.room.last_activity_at)
          || toTime(second.room.created_at) - toTime(first.room.created_at)
        ))
        .map(item => item.room);
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/SELECT 1 FROM rooms WHERE id = \$1 AND creator_id = \$2/.test(compactSql)) {
      const room = this.rooms.get(String(params[0]));
      const owned = !!room && room.creator_id === params[1];
      return { rows: (owned ? [{ '?column?': 1 }] : []) as T[], rowCount: owned ? 1 : 0 };
    }

    if (/SELECT .* FROM rooms WHERE id = \$1/.test(compactSql)) {
      const row = this.rooms.get(String(params[0]));
      return { rows: (row ? [row] : []) as T[], rowCount: row ? 1 : 0 };
    }

    if (/FROM room_messages call WHERE call\.message_type = 'tool_call'/.test(compactSql)) {
      const rows = [...this.messages.values()]
        .flat()
        .filter(row => {
          if (row.message_type !== 'tool_call' || !row.tool_call_id) return false;
          const roomRows = this.messages.get(row.room_id) || [];
          return !roomRows.some(candidate => candidate.message_type === 'tool_result' && candidate.tool_call_id === row.tool_call_id);
        })
        .sort((first, second) => toTime(first.timestamp) - toTime(second.timestamp));
      return { rows: rows as T[], rowCount: rows.length };
    }

    if (/DELETE FROM rooms WHERE id = \$1 AND creator_id = \$2/.test(compactSql)) {
      const roomId = String(params[0]);
      const room = this.rooms.get(roomId);
      if (!room || room.creator_id !== params[1]) {
        return { rows: [], rowCount: 0 };
      }
      this.rooms.delete(roomId);
      this.messages.delete(roomId);
      this.roomMembers.delete(roomId);
      for (const saves of this.roomSaves.values()) {
        saves.delete(roomId);
      }
      for (const [assetId, asset] of this.mediaAssets.entries()) {
        if (asset.room_id === roomId) {
          this.mediaAssets.delete(assetId);
        }
      }
      this.costs.delete(roomId);
      return { rows: [], rowCount: 1 };
    }

    if (/SELECT COUNT\(\*\) AS count FROM rooms/.test(compactSql)) {
      return { rows: [{ count: String(this.rooms.size) }] as T[], rowCount: 1 };
    }

    if (/TRUNCATE room_ai_cost_totals, pending_media_uploads, media_assets, room_messages, room_saves, room_members, rooms/.test(compactSql)) {
      this.rooms.clear();
      this.messages.clear();
      this.roomMembers.clear();
      this.roomSaves.clear();
      this.mediaAssets.clear();
      this.costs.clear();
      this.clientProfiles.clear();
      return { rows: [], rowCount: 0 };
    }

    if (/UPDATE room_messages SET status = 'error'/.test(compactSql)) {
      let updatedCount = 0;
      const updatedAt = new Date().toISOString();
      const aiStreamOwnerId = params[1] === null || params[1] === undefined ? null : String(params[1]);
      for (const [roomId, messages] of this.messages.entries()) {
        this.messages.set(roomId, messages.map(message => {
          if (message.status !== 'streaming') {
            return message;
          }
          if (aiStreamOwnerId && message.ai_stream_owner_id !== aiStreamOwnerId) {
            return message;
          }
          updatedCount++;
          return {
            ...message,
            status: 'error',
            content: String(params[0]),
            updated_at: updatedAt,
          };
        }));
      }
      return { rows: [], rowCount: updatedCount };
    }

    throw new Error(`Unhandled stateful PostgreSQL query: ${compactSql}`);
  }
}

const logger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T00:00:00.000Z',
  lastActivityAt: '2026-05-03T00:00:00.000Z',
  creatorId: 'client-1',
  ...overrides,
});

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'message-1',
  clientId: 'client-1',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-03T00:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

// Room write paths stamp updatedAt; shape assertions peel it off separately.
const stripRoomStamp = <T extends { updatedAt?: string }>(value: T | null | undefined) => {
  if (!value) {
    return value;
  }
  const { updatedAt: _updatedAt, ...rest } = value;
  return rest;
};

const cost = (totalUsd: number): AICost => ({
  currency: 'USD',
  inputUsd: totalUsd,
  outputUsd: 0,
  totalUsd,
  inputPerMillion: 1,
  outputPerMillion: 1,
  estimated: false,
});

type StoreFixture = {
  store: DurableRoomStore;
};

type DurableRoomStoreWithMessageMutations = DurableRoomStore & {
  updateMessageContent(roomId: string, messageId: string, newContent: string, updatedAt?: string): Promise<{ room: Room; found: boolean; updatedMessage?: Message } | null>;
  deleteMessageById(roomId: string, messageId: string): Promise<{ room: Room; deleted: boolean } | null>;
  truncateBeforeMessage(roomId: string, messageId: string): Promise<{ room: Room; messages: Message[]; targetFound: boolean } | null>;
  truncateAfterMessage(roomId: string, messageId: string): Promise<{ room: Room; messages: Message[]; targetFound: boolean } | null>;
  updateMessageAndTruncateAfter(roomId: string, messageId: string, newContent: string, updatedAt?: string): Promise<{ room: Room; targetFound: boolean; updatedMessage?: Message; messages: Message[] } | null>;
};

async function appendExistingOrNew(store: DurableRoomStore, input: Message) {
  const result = await store.appendMessageIdempotent(input);
  assert.ok(result && !('removed' in result));
  return result;
}

const storeFactories: Array<[string, () => StoreFixture]> = [
  ['RedisStore', () => ({ store: new RedisStore(new MemoryRedis() as any, logger as any) })],
  ['PostgresStore', () => ({ store: new PostgresStore(new StatefulPostgresPool(), logger as any) })],
];

for (const [storeName, createFixture] of storeFactories) {
  describe(`${storeName} durable contract`, () => {
    const expectedPersistedMessages = (messages: Message[]) => (
      storeName === 'PostgresStore'
        ? messages.map((item, position) => ({ ...item, position }))
        : messages
    );

    it('persists client nicknames and reads them back in batch', async () => {
      const { store } = createFixture();

      assert.deepEqual(await store.getClientNicknames([]), {});

      await store.setClientNickname('client-1', 'Ada');
      await store.setClientNickname('client-2', 'Grace');
      // Later writes overwrite the stored nickname.
      await store.setClientNickname('client-1', 'Ada Lovelace');

      assert.deepEqual(await store.getClientNicknames(['client-1', 'client-2', 'client-missing']), {
        'client-1': 'Ada Lovelace',
        'client-2': 'Grace',
      });
    });

    it('preserves room, message, metadata, ordering, and clear semantics', async () => {
      const { store } = createFixture();
      const initialRoom = room();
      const first = message({
        id: 'm1',
        content: 'first',
        timestamp: '2026-05-03T00:00:01.000Z',
        username: 'User',
        avatar: { text: 'U', color: '#123456' },
        codeAgentImageMessageIds: ['image-message-1'],
      });
      const second = message({
        id: 'm2',
        content: 'second',
        timestamp: '2026-05-03T00:00:02.000Z',
        messageType: 'ai',
        clientId: 'ai_assistant',
        status: 'streaming',
        aiModel: { id: 'deepseek-v4-pro', apiModel: 'deepseek-v4-pro', provider: 'deepseek', label: 'DeepSeek V4 Pro' },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, source: 'reported' },
        cost: cost(0.01),
      });
      const third = message({
        id: 'm3',
        content: 'third',
        timestamp: '2026-05-03T00:00:03.000Z',
      });
      const updatedSecond = {
        ...second,
        content: 'updated second',
        status: 'complete' as const,
        timestamp: '2026-05-03T00:00:04.000Z',
      };
      const replacement = message({
        id: 'replacement',
        content: 'replacement',
        timestamp: '2026-05-03T00:00:05.000Z',
      });

      assert.deepEqual(stripRoomStamp(await store.saveRoom(initialRoom)), initialRoom);
      assert.equal(await store.countRooms(), 1);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(initialRoom.id)), initialRoom);

      await store.appendMessage(first);
      await store.appendMessage(second);
      await store.upsertMessage(updatedSecond);
      await store.upsertMessage(third);

      assert.deepEqual(
        await store.readMessagesByRoom(initialRoom.id),
        expectedPersistedMessages([first, updatedSecond, third]),
      );
      assert.deepEqual((await store.readRoomsByUser(initialRoom.creatorId)).map(item => item.id), [initialRoom.id]);

      const savedHistoryRoom = await store.saveMessageHistory(initialRoom.id, [replacement]);
      assert.equal(savedHistoryRoom?.id, initialRoom.id);
      assert.equal(savedHistoryRoom?.lastActivityAt, replacement.timestamp);
      assert.deepEqual(
        await store.readMessagesByRoom(initialRoom.id),
        expectedPersistedMessages([replacement]),
      );
      assert.equal(await store.clearRoomMessages(initialRoom.id), 1);
      assert.deepEqual(await store.readMessagesByRoom(initialRoom.id), []);
      assert.deepEqual((await store.readMessagePageByRoom(initialRoom.id)).messages, []);
    });

    it('appends client messages idempotently without changing canonical state twice', async () => {
      const { store } = createFixture();
      const initialRoom = room();
      await store.saveRoom(initialRoom);

      const first = message({
        id: 'canonical-message',
        clientId: 'client-1',
        clientMessageId: 'client-message-1',
        content: 'first write wins',
      });
      const duplicate = message({
        id: 'duplicate-server-id',
        clientId: 'client-1',
        clientMessageId: 'client-message-1',
        content: 'must not overwrite',
      });

      const firstResult = await appendExistingOrNew(store, first);
      const duplicateResult = await appendExistingOrNew(store, duplicate);

      assert.equal(firstResult?.inserted, true);
      assert.equal(duplicateResult?.inserted, false);
      assert.equal(duplicateResult?.message.id, first.id);
      assert.equal(duplicateResult?.message.content, first.content);
      assert.deepEqual(duplicateResult?.room, firstResult?.room);
      assert.deepEqual(
        await store.readMessagesByRoom(initialRoom.id),
        expectedPersistedMessages([first]),
      );

      const otherClient = message({
        id: 'other-client-message',
        clientId: 'client-2',
        clientMessageId: 'client-message-1',
      });
      assert.equal((await appendExistingOrNew(store, otherClient))?.inserted, true);

      const withoutKeyOne = message({ id: 'without-key-1', clientMessageId: undefined });
      const withoutKeyTwo = message({ id: 'without-key-2', clientMessageId: undefined });
      assert.equal((await appendExistingOrNew(store, withoutKeyOne))?.inserted, true);
      assert.equal((await appendExistingOrNew(store, withoutKeyTwo))?.inserted, true);
      assert.equal((await store.readMessagesByRoom(initialRoom.id)).length, 4);
    });

    it('persists a client batch and returns every member in its declared order', async () => {
      const { store } = createFixture();
      const baseRoom = room();
      await store.saveRoom(baseRoom);
      const text = message({
        id: 'batch-text',
        clientMessageId: 'batch-text-client',
        clientBatchId: 'mixed-batch',
        clientBatchIndex: 1,
        content: 'caption',
      });
      const image = message({
        id: 'batch-image',
        clientMessageId: 'batch-image-client',
        clientBatchId: 'mixed-batch',
        clientBatchIndex: 0,
        content: '[image]',
      });

      await store.appendMessageIdempotent(text);
      await store.appendMessageIdempotent(image);

      const history = await store.readMessagesByRoom(baseRoom.id);
      const expectedIds = storeName === 'PostgresStore'
        ? ['batch-text', 'batch-image']
        : ['batch-image', 'batch-text'];
      assert.deepEqual(history.map(item => item.id), expectedIds);
      assert.deepEqual(
        history.map(item => item.clientBatchIndex),
        storeName === 'PostgresStore' ? [1, 0] : [0, 1],
      );
      if (storeName === 'PostgresStore') {
        assert.deepEqual(history.map(item => item.position), [0, 1]);
      }
      const page = await store.readMessagePageByRoom(baseRoom.id, { limit: 1 });
      assert.deepEqual(page.messages.map(item => item.id), expectedIds);
    });

    it('reads latest message windows and older pages in durable order', async () => {
      const { store } = createFixture();
      const baseRoom = room();
      const messages = [1, 2, 3, 4, 5].map(index => message({
        id: `m${index}`,
        content: `message ${index}`,
        timestamp: `2026-05-03T00:00:0${index}.000Z`,
      }));

      await store.saveRoom(baseRoom);
      for (const item of messages) {
        await store.appendMessage(item);
      }

      const latestPage = await store.readMessagePageByRoom(baseRoom.id, { limit: 2 });
      assert.deepEqual(latestPage.messages.map(item => item.id), ['m4', 'm5']);
      assert.equal(latestPage.hasMore, true);
      assert.equal(latestPage.oldestMessageId, 'm4');

      const previousPage = await store.readMessagePageByRoom(baseRoom.id, { limit: 2, beforeMessageId: 'm4' });
      assert.deepEqual(previousPage.messages.map(item => item.id), ['m2', 'm3']);
      assert.equal(previousPage.hasMore, true);
      assert.equal(previousPage.oldestMessageId, 'm2');

      const firstPage = await store.readMessagePageByRoom(baseRoom.id, { limit: 2, beforeMessageId: 'm2' });
      assert.deepEqual(firstPage.messages.map(item => item.id), ['m1']);
      assert.equal(firstPage.hasMore, false);
      assert.equal(firstPage.oldestMessageId, 'm1');
    });

    it('limits agent history to delivered messages without hiding the queue from chat', async () => {
      const { store } = createFixture();
      const base = room();
      await store.saveRoom(base);
      const queue = { queuedAt: base.createdAt, updatedAt: base.createdAt,
        selectedModel: { id: 'test', apiModel: 'test', provider: 'openai' as const, label: 'Test', description: '' } };
      for (const state of ['started', 'queued', 'starting', 'steering'] as const) {
        await store.appendMessage(message({ id: state, content: state, codeAgentQueuedInput: { ...queue, state } }));
      }
      const chat = await store.readMessagePageByRoom(base.id, { limit: 1 });
      assert.deepEqual(chat.messages.map(item => item.id), ['steering']);
      const context = await store.readMessagePageByRoom(base.id, { limit: 1, agentContext: true });
      assert.deepEqual(context.messages.map(item => item.id), ['started']);
      assert.equal(context.hasMore, false);
    });

    it('counts complete agent turns and standalone messages as pagination units', async () => {
      const { store } = createFixture();
      const baseRoom = room();
      const messages = [
        message({ id: 'user-1', content: 'first prompt', timestamp: '2026-05-03T00:00:01.000Z' }),
        message({ id: 'turn-1-ai-1', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'checking', timestamp: '2026-05-03T00:00:02.000Z' }),
        message({ id: 'turn-1-tool', clientId: 'code_agent_runner', messageType: 'tool_call', turnId: 'turn-1', toolCallId: 'tool-1', content: 'Read file', timestamp: '2026-05-03T00:00:03.000Z' }),
        message({ id: 'turn-1-ai-2', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-1', content: 'done', timestamp: '2026-05-03T00:00:04.000Z' }),
        message({ id: 'user-2', content: 'second prompt', timestamp: '2026-05-03T00:00:05.000Z' }),
        message({ id: 'ordinary-ai', clientId: 'ai_assistant', messageType: 'ai', content: 'ordinary answer', timestamp: '2026-05-03T00:00:06.000Z' }),
        message({ id: 'turn-2-tool', clientId: 'code_agent_runner', messageType: 'tool_call', turnId: 'turn-2', toolCallId: 'tool-2', content: 'Run tests', timestamp: '2026-05-03T00:00:07.000Z' }),
        message({ id: 'turn-2-ai', clientId: 'ai_assistant', messageType: 'ai', turnId: 'turn-2', content: 'tests passed', timestamp: '2026-05-03T00:00:08.000Z' }),
      ];

      await store.saveRoom(baseRoom);
      for (const item of messages) await store.appendMessage(item);

      const latestPage = await store.readMessagePageByRoom(baseRoom.id, { limit: 3 });
      assert.deepEqual(latestPage.messages.map(item => item.id), ['user-2', 'ordinary-ai', 'turn-2-tool', 'turn-2-ai']);
      assert.equal(latestPage.hasMore, true);

      const olderPage = await store.readMessagePageByRoom(baseRoom.id, { limit: 3, beforeMessageId: latestPage.oldestMessageId });
      assert.deepEqual(olderPage.messages.map(item => item.id), ['user-1', 'turn-1-ai-1', 'turn-1-tool', 'turn-1-ai-2']);
      assert.equal(olderPage.hasMore, false);
    });

    it('tracks durable room membership and saved rooms separately from owned rooms', async () => {
      const { store } = createFixture();
      const initialRoom = room();

      assert.deepEqual(stripRoomStamp(await store.saveRoom(initialRoom)), initialRoom);
      assert.deepEqual(await store.getRoomMember(initialRoom.id, initialRoom.creatorId), {
        roomId: initialRoom.id,
        clientId: initialRoom.creatorId,
        role: 'owner',
        joinedAt: initialRoom.createdAt,
      });
      assert.equal(await store.isRoomMember(initialRoom.id, initialRoom.creatorId), true);

      assert.deepEqual(await store.addRoomMember(initialRoom.id, 'client-2', 'member', '2026-05-03T00:01:00.000Z'), {
        roomId: initialRoom.id,
        clientId: 'client-2',
        role: 'member',
        joinedAt: '2026-05-03T00:01:00.000Z',
      });

      assert.deepEqual((await store.readRoomMembers(initialRoom.id)).map(member => member.clientId), [initialRoom.creatorId, 'client-2']);
      assert.deepEqual((await store.readRoomsByUser('client-2')).map(item => item.id), []);
      assert.equal(await store.isRoomMember(initialRoom.id, 'missing-client'), false);
      assert.equal(await store.removeRoomMember(initialRoom.id, initialRoom.creatorId), false);
      assert.equal(await store.removeRoomMember(initialRoom.id, 'client-2'), true);
      assert.equal(await store.isRoomMember(initialRoom.id, 'client-2'), false);

      assert.deepEqual(stripRoomStamp(await store.saveRoomForUser(initialRoom.id, 'client-2', '2026-05-03T00:02:00.000Z')), initialRoom);
      assert.deepEqual((await store.readSavedRoomsByUser('client-2')).map(item => item.id), [initialRoom.id]);
      assert.deepEqual(await store.readRoomSaverClientIds(initialRoom.id), ['client-2']);
      assert.deepEqual((await store.readRoomsByUser('client-2')).map(item => item.id), []);
      assert.equal(await store.removeSavedRoomForUser(initialRoom.id, 'client-2'), true);
      assert.deepEqual(await store.readSavedRoomsByUser('client-2'), []);
      assert.deepEqual(await store.readRoomSaverClientIds(initialRoom.id), []);
    });

    it('preserves media asset metadata without storing binary media payload in messages', async () => {
      const { store } = createFixture();
      const initialRoom = room();
      const asset: MediaAsset = {
        id: 'asset-1',
        roomId: initialRoom.id,
        messageId: 'media-message',
        objectKey: 'rooms/room-1/media/image/asset-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        filename: 'photo.webp',
        width: 10,
        height: 20,
        createdAt: '2026-05-03T00:00:00.000Z',
      };
      const imageMessage = message({
        id: 'media-message',
        content: '',
        messageType: 'media',
        mimeType: 'image/webp',
      });

      await store.saveRoom(initialRoom);
      assert.deepEqual(await store.saveMediaAsset(asset), asset);
      assert.deepEqual(await store.getMediaAsset(asset.id), asset);
      assert.deepEqual(await store.getMediaAssetByMessageId(imageMessage.id), asset);
      assert.deepEqual(await store.readMediaAssetsByRoom(initialRoom.id), [asset]);
      assert.deepEqual(await store.readMediaHistoryPageByRoom(initialRoom.id, {
        limit: 1,
        since: '2026-01-01T00:00:00.000Z',
        kinds: ['image', 'video'],
      }), { assets: [asset], hasMore: false });

      await store.appendMessage(imageMessage);

      assert.deepEqual(await store.readMessagesByRoom(initialRoom.id), expectedPersistedMessages([{
        ...imageMessage,
        mediaAsset: {
          id: asset.id,
          kind: asset.kind,
          mimeType: asset.mimeType,
          byteSize: asset.byteSize,
          filename: asset.filename,
          width: asset.width,
          height: asset.height,
        },
      }]));
      await store.deleteMediaAsset(asset.id);
      assert.equal(await store.getMediaAsset(asset.id), null);
      assert.deepEqual(await store.readMediaAssetsByRoom(initialRoom.id), []);
    });

    it('replaces legacy base64 image payloads with media asset metadata without changing message time or room activity', async () => {
      const { store } = createFixture();
      const initialRoom = room({ lastActivityAt: '2026-05-03T00:00:10.000Z' });
      const legacyImage = message({
        id: 'legacy-image',
        content: '',
        messageType: 'media',
        mimeType: 'image/png',
        timestamp: '2026-05-03T00:00:02.000Z',
      });
      const asset: MediaAsset = {
        id: 'asset-legacy',
        roomId: initialRoom.id,
        messageId: legacyImage.id,
        objectKey: 'rooms/room-1/media/image/asset-legacy',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 456,
        width: 12,
        height: 14,
        createdAt: '2026-05-03T00:00:11.000Z',
      };

      await store.saveRoom(initialRoom);
      await store.appendMessage(legacyImage);

      const result = await store.replaceMessageMediaAsset(initialRoom.id, legacyImage.id, asset);

      assert.equal(result?.found, true);
      assert.deepEqual(stripRoomStamp(result?.room), initialRoom);
      assert.deepEqual(result?.updatedMessage, expectedPersistedMessages([{
        ...legacyImage,
        content: '',
        messageType: 'media',
        mimeType: asset.mimeType,
        mediaAsset: {
          id: asset.id,
          kind: asset.kind,
          mimeType: asset.mimeType,
          byteSize: asset.byteSize,
          width: asset.width,
          height: asset.height,
        },
      }])[0]);
      assert.deepEqual(await store.readMessagesByRoom(initialRoom.id), [result?.updatedMessage]);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(initialRoom.id)), initialRoom);
      assert.deepEqual(await store.getMediaAsset(asset.id), asset);

      const missingResult = await store.replaceMessageMediaAsset(initialRoom.id, 'missing-image', {
        ...asset,
        id: 'missing-asset',
        objectKey: 'rooms/room-1/media/image/missing-asset',
      });
      assert.equal(missingResult?.found, false);
      assert.equal(await store.getMediaAsset('missing-asset'), null);
      assert.deepEqual(await store.readMessagesByRoom(initialRoom.id), [result?.updatedMessage]);
    });

    it('renames rooms only for the creator without changing room activity', async () => {
      const { store } = createFixture();
      const initialRoom = room({
        name: 'Original Room',
        createdAt: '2026-05-03T00:00:00.000Z',
        lastActivityAt: '2026-05-03T00:00:10.000Z',
      });

      await store.saveRoom(initialRoom);

      assert.equal(await store.updateRoomName(initialRoom.id, 'client-2', 'Unauthorized Rename'), null);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(initialRoom.id)), initialRoom);

      const renamedRoom = await store.updateRoomName(initialRoom.id, initialRoom.creatorId, 'Renamed Room');

      // Rename stamps updatedAt while preserving every other room field.
      const expectRenamed = (actual: Awaited<ReturnType<typeof store.getRoomById>>) => {
        assert.ok(actual);
        const { updatedAt, ...rest } = actual;
        assert.equal(typeof updatedAt, 'string');
        assert.deepEqual(rest, { ...initialRoom, name: 'Renamed Room' });
      };
      expectRenamed(renamedRoom);
      expectRenamed(await store.getRoomById(initialRoom.id));
      const ownedRooms = await store.readRoomsByUser(initialRoom.creatorId);
      assert.equal(ownedRooms.length, 1);
      expectRenamed(ownedRooms[0]);
    });

    it('does not expose retired room or message version fields across mixed writes', async () => {
      const { store } = createFixture();
      const initialRoom = room();

      const saved = await store.saveRoom(initialRoom);
      const renamed = await store.updateRoomName(initialRoom.id, initialRoom.creatorId, 'Renamed Room');
      const afterAppend = await store.appendMessage(message({ id: 'mv-1', timestamp: '2026-05-03T00:00:01.000Z' }));
      const mutableStore = store as DurableRoomStoreWithMessageMutations;
      const afterEdit = await mutableStore.updateMessageContent(initialRoom.id, 'mv-1', 'edited');
      const afterDelete = await mutableStore.deleteMessageById(initialRoom.id, 'mv-1');
      const readBack = await store.getRoomById(initialRoom.id);

      [saved, renamed, afterAppend, afterEdit?.room, afterDelete?.room, readBack].forEach(value => {
        assert.ok(value);
        assert.equal('messageVersion' in value, false);
        assert.equal('roomVersion' in value, false);
      });
    });

    it('keeps retry and edit-and-ask truncation semantics consistent', async () => {
      const { store } = createFixture();
      const mutableStore = store as DurableRoomStoreWithMessageMutations;
      const baseRoom = room();
      const userOne = message({ id: 'u1', content: 'first prompt', timestamp: '2026-05-03T00:00:01.000Z' });
      const aiOne = message({ id: 'ai1', clientId: 'ai_assistant', content: 'first answer', messageType: 'ai', status: 'complete', timestamp: '2026-05-03T00:00:02.000Z' });
      const userTwo = message({ id: 'u2', content: 'second prompt', timestamp: '2026-05-03T00:00:03.000Z' });
      const aiTwo = message({ id: 'ai2', clientId: 'ai_assistant', content: 'second answer', messageType: 'ai', status: 'complete', timestamp: '2026-05-03T00:00:04.000Z' });
      const tail = message({ id: 'tail', content: 'tail', timestamp: '2026-05-03T00:00:05.000Z' });
      const retryPlaceholder = message({ id: 'retry-ai', clientId: 'ai_assistant', content: '', messageType: 'ai', status: 'streaming', timestamp: '2026-05-03T00:00:06.000Z' });
      const editPlaceholder = message({ id: 'edit-ai', clientId: 'ai_assistant', content: '', messageType: 'ai', status: 'streaming', timestamp: '2026-05-03T00:00:07.000Z' });
      const missingTargetPlaceholder = message({ id: 'missing-target-ai', clientId: 'ai_assistant', content: '', messageType: 'ai', status: 'streaming', timestamp: '2026-05-03T00:00:08.000Z' });
      const fullHistory = [userOne, aiOne, userTwo, aiTwo, tail];

      await store.saveRoom(baseRoom);

      await store.saveMessageHistory(baseRoom.id, fullHistory);
      const retryTruncation = await mutableStore.truncateBeforeMessage(baseRoom.id, 'ai2');
      assert.equal(retryTruncation?.targetFound, true);
      assert.deepEqual(retryTruncation?.messages.map(item => item.id), ['u1', 'ai1', 'u2']);
      await store.upsertMessage(retryPlaceholder);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['u1', 'ai1', 'u2', 'retry-ai']);

      await store.saveMessageHistory(baseRoom.id, fullHistory);
      const editAndTruncate = await mutableStore.updateMessageAndTruncateAfter(baseRoom.id, 'u2', 'edited second prompt', '2026-05-03T00:00:09.000Z');
      assert.equal(editAndTruncate?.targetFound, true);
      assert.ok(editAndTruncate?.updatedMessage);
      assert.equal(editAndTruncate.updatedMessage.content, 'edited second prompt');
      assert.equal(editAndTruncate.updatedMessage.timestamp, userTwo.timestamp);
      assert.equal(editAndTruncate.updatedMessage.updatedAt, '2026-05-03T00:00:09.000Z');
      assert.deepEqual(editAndTruncate?.messages.map(item => item.id), ['u1', 'ai1', 'u2']);
      await store.upsertMessage(editPlaceholder);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['u1', 'ai1', 'u2', 'edit-ai']);
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[2].content, 'edited second prompt');
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[2].timestamp, userTwo.timestamp);
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[2].updatedAt, '2026-05-03T00:00:09.000Z');

      await store.saveMessageHistory(baseRoom.id, fullHistory);
      const missingRetryTruncation = await mutableStore.truncateBeforeMessage(baseRoom.id, 'missing');
      assert.equal(missingRetryTruncation?.targetFound, false);
      assert.deepEqual(missingRetryTruncation?.messages.map(item => item.id), ['u1', 'ai1', 'u2', 'ai2', 'tail']);
      await store.upsertMessage(missingTargetPlaceholder);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['u1', 'ai1', 'u2', 'ai2', 'tail', 'missing-target-ai']);

      await store.saveMessageHistory(baseRoom.id, fullHistory);
      const lastTargetTruncation = await mutableStore.truncateAfterMessage(baseRoom.id, 'tail');
      assert.equal(lastTargetTruncation?.targetFound, true);
      assert.deepEqual(lastTargetTruncation?.messages.map(item => item.id), ['u1', 'ai1', 'u2', 'ai2', 'tail']);
      await store.upsertMessage(message({ id: 'after-last-target', clientId: 'ai_assistant', content: '', messageType: 'ai', status: 'streaming', timestamp: '2026-05-03T00:00:10.000Z' }));
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['u1', 'ai1', 'u2', 'ai2', 'tail', 'after-last-target']);
    });

    it('keeps client-message idempotency indexes aligned with truncated history', async () => {
      const { store } = createFixture();
      const mutableStore = store as DurableRoomStoreWithMessageMutations;
      const baseRoom = room();
      const first = message({ id: 'indexed-first', clientMessageId: 'client-first', content: 'first' });
      const target = message({ id: 'indexed-target', clientMessageId: 'client-target', content: 'target' });
      const removed = message({ id: 'indexed-removed', clientMessageId: 'client-removed', content: 'removed' });
      await store.saveRoom(baseRoom);
      await store.saveMessageHistory(baseRoom.id, [first, target, removed]);

      await mutableStore.truncateAfterMessage(baseRoom.id, target.id);
      assert.equal((await appendExistingOrNew(store, message({
        ...target,
        id: 'target-retry',
      })))?.inserted, false);
      assert.equal((await appendExistingOrNew(store, message({
        ...removed,
        id: 'removed-retry',
      })))?.inserted, true);

      await store.saveMessageHistory(baseRoom.id, [first, target, removed]);
      await mutableStore.updateMessageAndTruncateAfter(baseRoom.id, first.id, 'edited first');
      assert.equal((await appendExistingOrNew(store, message({
        ...first,
        id: 'first-retry',
      })))?.inserted, false);
      assert.equal((await appendExistingOrNew(store, message({
        ...target,
        id: 'target-after-edit-retry',
      })))?.inserted, true);
    });

    it('updates and deletes individual messages without replacing whole histories', async () => {
      const { store } = createFixture();
      const mutableStore = store as DurableRoomStoreWithMessageMutations;
      const baseRoom = room();
      const first = message({ id: 'first', content: 'first', timestamp: '2026-05-03T00:00:01.000Z' });
      const second = message({ id: 'second', content: 'second', timestamp: '2026-05-03T00:00:02.000Z' });
      const third = message({ id: 'third', content: 'third', timestamp: '2026-05-03T00:00:03.000Z' });

      await store.saveRoom(baseRoom);
      await store.saveMessageHistory(baseRoom.id, [first, second, third]);

      const editResult = await mutableStore.updateMessageContent(baseRoom.id, 'second', 'edited second', '2026-05-03T00:00:04.000Z');
      assert.equal(editResult?.found, true);
      assert.ok(editResult?.updatedMessage);
      assert.equal(editResult.updatedMessage.content, 'edited second');
      assert.equal(editResult.updatedMessage.timestamp, second.timestamp);
      assert.equal(editResult.updatedMessage.updatedAt, '2026-05-03T00:00:04.000Z');
      assert.equal(editResult.room.lastActivityAt, third.timestamp);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['first', 'second', 'third']);
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[1].content, 'edited second');
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[1].timestamp, second.timestamp);
      assert.equal((await store.readMessagesByRoom(baseRoom.id))[1].updatedAt, '2026-05-03T00:00:04.000Z');

      const missingEditResult = await mutableStore.updateMessageContent(baseRoom.id, 'missing', 'missing edit', '2026-05-03T00:00:05.000Z');
      assert.equal(missingEditResult?.found, false);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['first', 'second', 'third']);

      const deleteResult = await mutableStore.deleteMessageById(baseRoom.id, 'second');
      assert.equal(deleteResult?.deleted, true);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['first', 'third']);

      const missingDeleteResult = await mutableStore.deleteMessageById(baseRoom.id, 'missing');
      assert.equal(missingDeleteResult?.deleted, false);
      assert.deepEqual((await store.readMessagesByRoom(baseRoom.id)).map(item => item.id), ['first', 'third']);
    });

    it('rejects message mutations for missing rooms without creating orphan histories', async () => {
      const { store } = createFixture();
      const missingRoomMessage = message({ roomId: 'missing-room' });

      assert.equal(await store.appendMessage(missingRoomMessage), null);
      assert.equal(await store.appendMessageWithAtomicPosition(missingRoomMessage), null);
      assert.equal(await store.upsertMessage(missingRoomMessage), null);
      assert.equal(await store.saveMessageHistory('missing-room', [missingRoomMessage]), null);
      assert.deepEqual(await store.readMessagesByRoom('missing-room'), []);
    });

    it('preserves code-agent room fields and tool message metadata', async () => {
      const { store } = createFixture();
      const codeAgentRoom = room({
        type: 'codeAgent',
        sandboxId: 'sandbox-1',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: '2026-05-03T00:01:00.000Z',
        sandboxArtifactVersion: 'artifact-v1',
        sandboxCodeAgentSourceRef: 'source-ref-1',
        codeAgentSessionId: 'code-agent-session-1',
        codeAgentStatus: 'idle',
      });
      const toolCall = message({
        id: 'tool-call-1',
        messageType: 'tool_call',
        turnId: 'turn-1',
        modelStepId: 'turn-1:step:1',
        modelStepSequence: 1,
        toolCallId: 'tool-1',
        toolName: 'Shell',
        toolArgs: { command: 'npm test' },
        content: 'Shell npm test',
      });
      const toolResult = message({
        id: 'tool-result-1',
        messageType: 'tool_result',
        turnId: 'turn-1',
        modelStepId: 'turn-1:step:1',
        modelStepSequence: 1,
        toolCallId: 'tool-1',
        toolName: 'Shell',
        toolOutputPreview: '122 tests passed',
        exitCode: 0,
        isError: false,
        content: '122 tests passed',
        timestamp: '2026-05-03T00:00:01.000Z',
      });
      const sandboxStatus = message({
        id: 'sandbox-status-1',
        messageType: 'sandbox_status',
        content: 'Sandbox ready',
        timestamp: '2026-05-03T00:00:02.000Z',
      });

      assert.deepEqual(stripRoomStamp(await store.saveRoom(codeAgentRoom)), codeAgentRoom);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(codeAgentRoom.id)), codeAgentRoom);

      const legacyRoomSave = room({ id: codeAgentRoom.id, name: 'Legacy save' });
      const preservedCodeAgentRoom = { ...codeAgentRoom, name: 'Legacy save' };
      assert.deepEqual(stripRoomStamp(await store.saveRoom(legacyRoomSave)), preservedCodeAgentRoom);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(codeAgentRoom.id)), preservedCodeAgentRoom);

      await store.appendMessageWithAtomicPosition(toolCall);
      await store.appendMessageWithAtomicPosition(toolResult);
      await store.upsertMessage(sandboxStatus);

      assert.deepEqual(
        await store.readMessagesByRoom(codeAgentRoom.id),
        expectedPersistedMessages([toolCall, toolResult, sandboxStatus]),
      );
    });

    it('compares sandbox status and finds code-agent recovery work', async () => {
      const { store } = createFixture();
      const readyRoom = room({
        id: 'ready-room',
        type: 'codeAgent',
        sandboxId: 'ready-sandbox',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: '2026-05-03T00:00:00.000Z',
      });
      const replaceRoom = room({
        id: 'replace-room',
        type: 'codeAgent',
        sandboxId: 'old-sandbox',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: '2026-05-03T00:00:00.000Z',
        sandboxArtifactVersion: 'artifact-old',
        sandboxCodeAgentSourceRef: 'source-old',
        codeAgentSessionId: 'acp:hermes-agent:old-session',
        codeAgentLastTurnId: 'old-turn',
      });
      const creatingRoom = room({ id: 'creating-room', type: 'codeAgent', sandboxStatus: 'creating' });
      const runningRoom = room({ id: 'running-room', type: 'codeAgent', sandboxStatus: 'ready', codeAgentStatus: 'running' });
      const legacyNoneRoom = room({ id: 'legacy-none-room', type: 'codeAgent' });
      const chatRoom = room({ id: 'chat-room', type: 'chat' });
      const statusChangedAt = '2026-05-03T00:02:00.000Z';
      const danglingCall = message({
        id: 'dangling-call',
        roomId: readyRoom.id,
        messageType: 'tool_call',
        toolCallId: 'dangling-tool',
        timestamp: '2026-05-03T00:00:01.000Z',
      });
      const fulfilledCall = message({
        id: 'fulfilled-call',
        roomId: readyRoom.id,
        messageType: 'tool_call',
        toolCallId: 'fulfilled-tool',
        timestamp: '2026-05-03T00:00:02.000Z',
      });
      const fulfilledResult = message({
        id: 'fulfilled-result',
        roomId: readyRoom.id,
        messageType: 'tool_result',
        toolCallId: 'fulfilled-tool',
        timestamp: '2026-05-03T00:00:03.000Z',
      });

      await store.saveRoom(readyRoom);
      await store.saveRoom(replaceRoom);
      await store.saveRoom(creatingRoom);
      await store.saveRoom(runningRoom);
      await store.saveRoom(legacyNoneRoom);
      await store.saveRoom(chatRoom);
      await store.appendMessageWithAtomicPosition(danglingCall);
      await store.appendMessageWithAtomicPosition(fulfilledCall);
      await store.appendMessageWithAtomicPosition(fulfilledResult);

      assert.equal(await store.compareAndSetRoomSandboxStatus(readyRoom.id, [], 'error', statusChangedAt), null);
      assert.equal(await store.compareAndSetRoomSandboxStatus('missing-room', ['none'], 'creating', statusChangedAt), null);
      assert.deepEqual(stripRoomStamp(await store.compareAndSetRoomSandboxStatus(legacyNoneRoom.id, ['none'], 'creating', statusChangedAt)), {
        ...legacyNoneRoom,
        sandboxStatus: 'creating',
        sandboxUpdatedAt: statusChangedAt,
      });
      assert.deepEqual(stripRoomStamp(await store.compareAndSetRoomSandboxStatus(legacyNoneRoom.id, ['creating'], 'ready', statusChangedAt)), {
        ...legacyNoneRoom,
        sandboxStatus: 'ready',
        sandboxUpdatedAt: statusChangedAt,
      });
      assert.equal(await store.compareAndSetRoomSandboxStatus(
        readyRoom.id,
        ['ready'],
        'expired',
        statusChangedAt,
        'different-sandbox',
      ), null);
      assert.deepEqual(stripRoomStamp(await store.compareAndSetRoomSandboxStatus(
        readyRoom.id,
        ['ready'],
        'expired',
        statusChangedAt,
        readyRoom.sandboxId,
      )), {
        ...readyRoom,
        lastActivityAt: fulfilledResult.timestamp,
        sandboxStatus: 'expired',
        sandboxUpdatedAt: statusChangedAt,
      });
      assert.equal(await store.compareAndSetRoomSandboxStatus(readyRoom.id, ['ready'], 'error', statusChangedAt), null);

      assert.equal(await store.replaceRoomSandbox(replaceRoom.id, 'wrong-sandbox', {
        sandboxId: 'new-sandbox',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: statusChangedAt,
        sandboxArtifactVersion: 'artifact-new',
        sandboxCodeAgentSourceRef: 'source-new',
      }), null);
      const {
        codeAgentSessionId: _replacedSessionId,
        codeAgentLastTurnId: _replacedLastTurnId,
        ...replaceRoomWithoutSessionContinuity
      } = replaceRoom;
      assert.deepEqual(stripRoomStamp(await store.replaceRoomSandbox(replaceRoom.id, 'old-sandbox', {
        sandboxId: 'new-sandbox',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: statusChangedAt,
        sandboxArtifactVersion: 'artifact-new',
        sandboxCodeAgentSourceRef: 'source-new',
      })), {
        ...replaceRoomWithoutSessionContinuity,
        sandboxId: 'new-sandbox',
        sandboxStatus: 'ready',
        sandboxUpdatedAt: statusChangedAt,
        sandboxArtifactVersion: 'artifact-new',
        sandboxCodeAgentSourceRef: 'source-new',
      });

      const interruptedIds = (await store.findInterruptedCodeAgentRooms()).map(item => item.id).sort();
      assert.deepEqual(interruptedIds, ['creating-room', 'running-room']);
      assert.ok(await store.compareAndSetRoomSandboxStatus(creatingRoom.id, ['creating'], 'error', statusChangedAt));
      assert.deepEqual((await store.findInterruptedCodeAgentRooms()).map(item => item.id), ['running-room']);

      assert.deepEqual((await store.findDanglingToolCalls()).map(item => item.id), ['dangling-call']);
    });

    it('does not roll back room activity when append or upsert receives older message timestamps', async () => {
      const { store } = createFixture();
      const activeRoom = room({ lastActivityAt: '2026-05-03T00:00:10.000Z' });
      const olderAppend = message({ id: 'old-append', timestamp: '2026-05-03T00:00:01.000Z' });
      const olderUpsert = message({ id: 'old-upsert', timestamp: '2026-05-03T00:00:02.000Z' });

      await store.saveRoom(activeRoom);

      assert.deepEqual(stripRoomStamp(await store.appendMessage(olderAppend)), activeRoom);
      assert.deepEqual(stripRoomStamp(await store.upsertMessage(olderUpsert)), activeRoom);
      assert.deepEqual(stripRoomStamp(await store.getRoomById(activeRoom.id)), activeRoom);
      assert.deepEqual((await store.readMessagesByRoom(activeRoom.id)).map(item => item.id), ['old-append', 'old-upsert']);
    });

    it('tracks AI costs and recovers interrupted streaming messages', async () => {
      const { store } = createFixture();
      const streamingMessage = message({ id: 'streaming', clientId: 'ai_assistant', messageType: 'ai', status: 'streaming', content: '', timestamp: '2026-05-03T00:00:01.000Z' });
      const completeMessage = message({ id: 'complete', clientId: 'ai_assistant', messageType: 'ai', status: 'complete', content: 'done', timestamp: '2026-05-03T00:00:02.000Z' });

      await store.saveRoom(room());
      await store.saveMessageHistory('room-1', [streamingMessage, completeMessage]);

      assert.deepEqual(await store.readRoomAICost('room-1'), { roomId: 'room-1', currency: 'USD', totalUsd: 0 });
      assert.deepEqual(await store.incrementRoomAICost('room-1', null), { roomId: 'room-1', currency: 'USD', totalUsd: 0 });
      assert.deepEqual(await store.incrementRoomAICost('room-1', cost(-1)), { roomId: 'room-1', currency: 'USD', totalUsd: 0 });
      assert.deepEqual(await store.incrementRoomAICost('room-1', cost(0.25)), { roomId: 'room-1', currency: 'USD', totalUsd: 0.25 });
      assert.deepEqual(await store.incrementRoomAICost('room-1', cost(0.5)), { roomId: 'room-1', currency: 'USD', totalUsd: 0.75 });

      assert.equal(await store.failInterruptedStreamingMessages?.('Response interrupted.'), 1);
      const recoveredMessages = await store.readMessagesByRoom('room-1');
      assert.equal(recoveredMessages[0].status, 'error');
      assert.equal(recoveredMessages[0].content, 'Response interrupted.');
      assert.equal(recoveredMessages[1].status, 'complete');
      assert.equal(recoveredMessages[1].content, 'done');
    });
  });
}

describe('PostgresStore media object cleanup', () => {
  const buildMediaStore = () => {
    const deleted: string[] = [];
    const mediaObjectStorage = {
      isConfigured: () => true,
      putMediaObject: async () => {},
      createWriteUrl: async () => ({ url: '', expiresAt: '' }),
      createReadUrl: async () => ({ url: '', expiresAt: '' }),
      headObject: async () => ({ exists: true }),
      deleteMediaObject: async (objectKey: string) => { deleted.push(objectKey); },
    };
    const store = new PostgresStore(new StatefulPostgresPool(), logger as any, mediaObjectStorage as any);
    return { store, deleted };
  };

  const seedMediaMessage = async (store: PostgresStore, messageId: string, assetId: string) => {
    const asset: MediaAsset = {
      id: assetId,
      roomId: 'room-1',
      messageId,
      objectKey: `rooms/room-1/media/image/${assetId}`,
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 1,
      createdAt: '2026-05-03T00:00:00.000Z',
    };
    await store.appendMediaMessageWithAsset(
      message({ id: messageId, content: '', messageType: 'media', mimeType: 'image/webp' }),
      asset
    );
    return asset.objectKey;
  };

  it('deletes the backing S3 object when a media message is deleted', async () => {
    const { store, deleted } = buildMediaStore();
    await store.saveRoom(room());
    const objectKey = await seedMediaMessage(store, 'media-1', 'asset-1');

    const result = await store.deleteMessageById('room-1', 'media-1');

    assert.equal(result?.deleted, true);
    assert.deepEqual(deleted, [objectKey, getMediaThumbnailObjectKey(objectKey)]);
    assert.equal(await store.getMediaAsset('asset-1'), null);
  });

  it('does not touch storage when the deleted message is not found', async () => {
    const { store, deleted } = buildMediaStore();
    await store.saveRoom(room());
    await seedMediaMessage(store, 'media-1', 'asset-1');

    const result = await store.deleteMessageById('room-1', 'missing');

    assert.equal(result?.deleted, false);
    assert.deepEqual(deleted, []);
    assert.notEqual(await store.getMediaAsset('asset-1'), null);
  });

  it('deletes every room media object when the room is cleared', async () => {
    const { store, deleted } = buildMediaStore();
    await store.saveRoom(room());
    const objectKey = await seedMediaMessage(store, 'media-1', 'asset-1');

    await store.clearRoomMessages('room-1');

    assert.deepEqual(deleted, [objectKey, getMediaThumbnailObjectKey(objectKey)]);
  });

  it('deletes every room media object when the room is deleted by its owner', async () => {
    const { store, deleted } = buildMediaStore();
    await store.saveRoom(room());
    const objectKey = await seedMediaMessage(store, 'media-1', 'asset-1');

    assert.equal(await store.deleteRoom('room-1', 'client-1'), true);
    assert.deepEqual(deleted, [objectKey, getMediaThumbnailObjectKey(objectKey)]);
  });

  it('leaves storage untouched when a non-owner attempts room deletion', async () => {
    const { store, deleted } = buildMediaStore();
    await store.saveRoom(room());
    await seedMediaMessage(store, 'media-1', 'asset-1');

    assert.equal(await store.deleteRoom('room-1', 'intruder'), false);

    assert.deepEqual(deleted, []);
    assert.notEqual(await store.getMediaAsset('asset-1'), null);
  });
});
