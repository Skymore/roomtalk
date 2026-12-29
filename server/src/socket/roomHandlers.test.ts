import assert from 'assert/strict';
import { describe, it } from 'node:test';
import { registerRoomHandlers } from './roomHandlers';
import { CodeAgentBackend, Message, Room, RoomAICostTotal, RoomMemberRole } from '../types';
import { hashClientAuthToken } from '../services/clientAuth';
import { createCodeAgentAccessControl } from '../services/codeAgentAccessControl';
import { hashRoomPassword } from '../services/roomSecurity';

type SocketEmit = {
  event: string;
  args: unknown[];
};

type RoomEmit = {
  roomId: string;
  event: string;
  args: unknown[];
};

class FakeSocket {
  id = 'socket-1';
  data: Record<string, unknown> = {};
  rooms = new Set<string>([this.id]);
  handlers = new Map<string, (...args: any[]) => unknown>();
  emitted: SocketEmit[] = [];
  roomEmits: RoomEmit[] = [];
  joined: string[] = [];
  left: string[] = [];

  on(event: string, handler: (...args: any[]) => unknown) {
    this.handlers.set(event, handler);
  }

  emit(event: string, ...args: unknown[]) {
    this.emitted.push({ event, args });
  }

  join(roomId: string) {
    this.joined.push(roomId);
    this.rooms.add(roomId);
  }

  leave(roomId: string) {
    this.left.push(roomId);
    this.rooms.delete(roomId);
  }

  to(target: string | string[]) {
    return {
      emit: (event: string, ...args: unknown[]) => {
        for (const roomId of Array.isArray(target) ? target : [target]) {
          this.roomEmits.push({ roomId, event, args });
        }
      },
    };
  }

  async invoke(event: string, ...args: unknown[]) {
    const handler = this.handlers.get(event);
    assert.ok(handler, `Expected handler for ${event}`);
    return handler(...args);
  }
}

class FakeIo {
  roomEmits: RoomEmit[] = [];
  socketsByRoom = new Map<string, Set<string>>();
  socketsLeaveCalls: Array<{ socketId: string; roomId: string }> = [];

  to(target: string | string[]) {
    return {
      emit: (event: string, ...args: unknown[]) => {
        for (const roomId of Array.isArray(target) ? target : [target]) {
          this.roomEmits.push({ roomId, event, args });
        }
      },
    };
  }

  in(roomId: string) {
    return {
      allSockets: async () => this.socketsByRoom.get(roomId) || new Set<string>(),
      socketsLeave: (targetRoomId: string) => {
        this.socketsLeaveCalls.push({ socketId: roomId, roomId: targetRoomId });
      },
    };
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

const roomCost = (roomId = 'room-1'): RoomAICostTotal => ({
  roomId,
  currency: 'USD',
  totalUsd: 0.5,
});

type HarnessOptions = {
  codeAgentAvailableBackends?: CodeAgentBackend[];
  codeAgentDefaultBackend?: CodeAgentBackend;
  publishedStaticSiteService?: {
    deleteSitesForRoom(roomId: string): Promise<{ slugCount: number; objectCount: number }>;
  };
};

const createHarness = (
  clientId: string | null = 'client-1',
  codeAgentAccess = createCodeAgentAccessControl({ enabled: true }),
  options: HarnessOptions = {},
) => {
  const socket = new FakeSocket();
  const io = new FakeIo();
  const memberKey = (roomId: string, memberClientId: string) => `${roomId}:${memberClientId}`;
  const store = {
    clientId,
    rooms: [room()],
    messages: [message()],
    socketRooms: [] as string[],
    browserInstanceId: null as string | null,
    browserPresenceUpdates: [] as Array<{ roomId: string; browserInstanceId: string; socketId: string; isJoining: boolean }>,
    members: new Set([memberKey('room-1', 'client-1')]),
    memberRoles: new Map<string, RoomMemberRole>([[memberKey('room-1', 'client-1'), 'owner']]),
    addedMembers: [] as Array<{ roomId: string; clientId: string; role: RoomMemberRole }>,
    savedRooms: [] as Room[],
    userSavedRooms: new Map<string, Set<string>>(),
    deletedRooms: [] as Array<{ roomId: string; creatorId: string }>,
    accessMutationLocks: [] as string[],
    removedSessions: [] as string[],
    nicknames: new Map<string, string>(),
    nicknameWrites: [] as Array<{ clientId: string; nickname: string }>,
    presenceEvents: [] as Array<{ clientId: string; socketId: string; action: 'online' | 'offline'; browserInstanceId?: string; reason?: string }>,
    memberCountUpdates: [] as Array<{ roomId: string; userId: string; socketId: string; isJoining: boolean }>,
    roomPasswordHashes: new Map<string, string>(),
    clientPasswords: new Map<string, string>(),
    clientAccounts: new Set<string>(),
    clientAuthTokens: new Map<string, { clientId: string; tokenHash: string; createdAt: string }>(),
    async withRoomAccessMutationLock<T>(roomId: string, operation: () => Promise<T>) {
      this.accessMutationLocks.push(roomId);
      return operation();
    },
    async storeClientSession(_socketId: string, userId: string, browserInstanceId?: string) {
      this.clientId = userId;
      this.browserInstanceId = browserInstanceId || null;
    },
    async getBrowserInstanceId() {
      return this.browserInstanceId;
    },
    async setClientPasswordHash(clientId: string, passwordHash: string) {
      this.clientPasswords.set(clientId, passwordHash);
    },
    async getClientPasswordHash(clientId: string) {
      return this.clientPasswords.get(clientId) || null;
    },
    async getAccountByClientId(clientId: string) {
      return this.clientAccounts.has(clientId)
        ? {
            accountId: 'account-1',
            primaryClientId: clientId,
            provider: 'google' as const,
            providerSubject: 'google-subject-1',
            createdAt: '2026-05-03T00:00:00.000Z',
            updatedAt: '2026-05-03T00:00:00.000Z',
          }
        : null;
    },
    async saveClientAuthToken(token: { clientId: string; tokenHash: string; createdAt: string }) {
      this.clientAuthTokens.set(token.tokenHash, token);
    },
    async isClientAuthTokenValid(clientId: string, tokenHash: string) {
      return this.clientAuthTokens.get(tokenHash)?.clientId === clientId;
    },
    async deleteClientAuthToken(clientId: string, tokenHash: string) {
      const token = this.clientAuthTokens.get(tokenHash);
      if (!token || token.clientId !== clientId) {
        return false;
      }
      this.clientAuthTokens.delete(tokenHash);
      return true;
    },
    async deleteClientAuthTokens(clientId: string) {
      for (const [tokenHash, token] of this.clientAuthTokens.entries()) {
        if (token.clientId === clientId) {
          this.clientAuthTokens.delete(tokenHash);
        }
      }
    },
    async setClientNickname(clientId: string, nickname: string) {
      this.nicknameWrites.push({ clientId, nickname });
      this.nicknames.set(clientId, nickname);
    },
    async getClientNicknames(clientIds: string[]) {
      return Object.fromEntries(
        clientIds
          .map(clientId => [clientId, this.nicknames.get(clientId)])
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    },
    async recordClientPresenceEvent(event: { clientId: string; socketId: string; action: 'online' | 'offline'; browserInstanceId?: string; reason?: string }) {
      this.presenceEvents.push(event);
    },
    async getRoomOnlineMembers(roomId: string) {
      return [...this.members]
        .filter(key => key.startsWith(`${roomId}:`))
        .map(key => {
          const memberClientId = key.split(':')[1];
          return { clientId: memberClientId, nickname: this.nicknames.get(memberClientId) };
        });
    },
    async getClientId() {
      return this.clientId;
    },
    async readRoomsByUser(clientIdForRooms: string) {
      return this.rooms.filter(item => item.creatorId === clientIdForRooms);
    },
    async generateUniqueRoomId() {
      return 'generated-room';
    },
    async saveRoom(newRoom: Room) {
      this.savedRooms.push(newRoom);
      this.rooms.push(newRoom);
      this.members.add(memberKey(newRoom.id, newRoom.creatorId));
      this.memberRoles.set(memberKey(newRoom.id, newRoom.creatorId), 'owner');
      return newRoom;
    },
    async addRoomMember(roomId: string, memberClientId: string, role: RoomMemberRole) {
      this.members.add(memberKey(roomId, memberClientId));
      const key = memberKey(roomId, memberClientId);
      this.memberRoles.set(key, this.memberRoles.get(key) === 'owner' || role === 'owner' ? 'owner' : 'member');
      this.addedMembers.push({ roomId, clientId: memberClientId, role });
      return { roomId, clientId: memberClientId, role, joinedAt: '2026-05-03T00:00:00.000Z' };
    },
    async removeRoomMember(roomId: string, memberClientId: string) {
      const key = memberKey(roomId, memberClientId);
      if (this.memberRoles.get(key) === 'owner') {
        return false;
      }
      this.memberRoles.delete(key);
      return this.members.delete(key);
    },
    async getRoomMember(roomId: string, memberClientId: string) {
      const key = memberKey(roomId, memberClientId);
      return this.members.has(key)
        ? { roomId, clientId: memberClientId, role: this.memberRoles.get(key) || 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }
        : null;
    },
    async isRoomMember(roomId: string, memberClientId: string) {
      return this.members.has(memberKey(roomId, memberClientId));
    },
    async readRoomMembers(roomId: string) {
      return [...this.members]
        .filter(key => key.startsWith(`${roomId}:`))
        .map(key => ({ roomId, clientId: key.split(':')[1], role: this.memberRoles.get(key) || 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }));
    },
    async updateRoomMemberRole(roomId: string, memberClientId: string, role: RoomMemberRole) {
      const key = memberKey(roomId, memberClientId);
      this.members.add(key);
      this.memberRoles.set(key, role);
      return { roomId, clientId: memberClientId, role, joinedAt: '2026-05-03T00:00:00.000Z' };
    },
    async transferRoomOwnership(roomId: string, newOwnerClientId: string, previousOwnerRole: Exclude<RoomMemberRole, 'owner'> = 'admin') {
      const existingRoom = this.rooms.find(item => item.id === roomId);
      if (!existingRoom) {
        return null;
      }

      const oldOwnerId = existingRoom.creatorId;
      const oldOwnerKey = memberKey(roomId, oldOwnerId);
      if (this.memberRoles.get(oldOwnerKey) === 'owner') {
        this.memberRoles.set(oldOwnerKey, previousOwnerRole);
      }
      const newOwnerKey = memberKey(roomId, newOwnerClientId);
      this.members.add(newOwnerKey);
      this.memberRoles.set(newOwnerKey, 'owner');
      const updatedRoom = { ...existingRoom, creatorId: newOwnerClientId };
      this.rooms = this.rooms.map(item => item.id === roomId ? updatedRoom : item);
      return updatedRoom;
    },
    async saveRoomForUser(roomId: string, savedClientId: string) {
      const savedRoom = this.rooms.find(item => item.id === roomId) || null;
      if (!savedRoom) {
        return null;
      }

      const savedRoomIds = this.userSavedRooms.get(savedClientId) || new Set<string>();
      savedRoomIds.add(roomId);
      this.userSavedRooms.set(savedClientId, savedRoomIds);
      return savedRoom;
    },
    async removeSavedRoomForUser(roomId: string, savedClientId: string) {
      return this.userSavedRooms.get(savedClientId)?.delete(roomId) || false;
    },
    async readRoomSaverClientIds(roomId: string) {
      return [...this.userSavedRooms].filter(([, ids]) => ids.has(roomId)).map(([id]) => id);
    },
    async readSavedRoomsByUser(savedClientId: string) {
      const savedRoomIds = this.userSavedRooms.get(savedClientId) || new Set<string>();
      return [...savedRoomIds]
        .map(roomId => this.rooms.find(item => item.id === roomId))
        .filter((item): item is Room => !!item);
    },
    async getUserRooms() {
      return this.socketRooms;
    },
    async storeUserRooms(_socketId: string, roomIds: string[]) {
      this.socketRooms = roomIds;
    },
    async updateRoomMemberCount(roomId: string, userId: string, socketId: string, isJoining: boolean) {
      this.memberCountUpdates.push({ roomId, userId, socketId, isJoining });
      return isJoining ? 2 : 1;
    },
    async updateRoomBrowserPresence(roomId: string, browserInstanceId: string, socketId: string, isJoining: boolean) {
      this.browserPresenceUpdates.push({ roomId, browserInstanceId, socketId, isJoining });
    },
    async updateRoomSettings(roomId: string, updates: { passwordHash?: string | null; postingSchedule?: Room['postingSchedule'] | null }) {
      const target = this.rooms.find(item => item.id === roomId);
      if (!target) {
        return null;
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'postingSchedule')) {
        if (updates.postingSchedule) {
          target.postingSchedule = updates.postingSchedule;
        } else {
          delete target.postingSchedule;
        }
      }
      target.updatedAt = new Date().toISOString();
      return { ...target };
    },
    async getRoomById(roomId: string) {
      return this.rooms.find(item => item.id === roomId) || null;
    },
    async readRoomPasswordHash(roomId: string) {
      return this.roomPasswordHashes.get(roomId) || null;
    },
    async updateRoomName(roomId: string, creatorId: string, name: string) {
      const index = this.rooms.findIndex(item => item.id === roomId && item.creatorId === creatorId);
      if (index === -1) {
        return null;
      }
      this.rooms[index] = { ...this.rooms[index], name };
      return this.rooms[index];
    },
    async readMessagesByRoom(roomId: string) {
      return this.messages.filter(item => item.roomId === roomId);
    },
    async readRoomAICost(roomId: string) {
      return roomCost(roomId);
    },
    async deleteRoom(roomId: string, creatorId: string) {
      this.deletedRooms.push({ roomId, creatorId });
      this.rooms = this.rooms.filter(item => item.id !== roomId);
      for (const ids of this.userSavedRooms.values()) ids.delete(roomId);
      return true;
    },
    async removeClientSession(socketId: string) {
      this.removedSessions.push(socketId);
      this.clientId = null;
    },
  };

  registerRoomHandlers({
    io: io as any,
    socket: socket as any,
    store: store as any,
    socketLogger: logger as any,
    codeAgentAccess,
    codeAgentAvailableBackends: options.codeAgentAvailableBackends,
    codeAgentDefaultBackend: options.codeAgentDefaultBackend,
    publishedStaticSiteService: options.publishedStaticSiteService as any,
    resolveClientId: () => store.getClientId(),
  } as any);

  return { io, socket, store };
};

describe('room socket handlers', () => {
  it('uses room focus for push suppression without changing socket membership', async () => {
    const { socket, store } = createHarness('client-1');
    await socket.invoke('room_view_active', false);
    await socket.invoke('register', { clientId: 'client-1', browserInstanceId: 'browser-1' });
    await socket.invoke('join_room', 'room-1', () => {});
    assert.deepEqual(store.browserPresenceUpdates.filter(update => update.isJoining), []);
    const count = store.memberCountUpdates.length;
    store.browserPresenceUpdates.length = 0;
    await socket.invoke('room_view_active', true);
    await socket.invoke('room_view_active', true);
    await socket.invoke('room_view_active', { roomId: 'unrelated' });
    await socket.invoke('room_view_active', false);
    assert.deepEqual(store.browserPresenceUpdates, [true, false].map(isJoining => ({
      roomId: 'room-1', browserInstanceId: 'browser-1', socketId: socket.id, isJoining,
    })));
    assert.equal(store.memberCountUpdates.length, count);
    assert.deepEqual(store.socketRooms, ['room-1']);
    await socket.invoke('leave_room', 'room-1', () => {});
    store.browserPresenceUpdates.length = 0;
    await socket.invoke('room_view_active', true);
    assert.deepEqual(store.browserPresenceUpdates, []);
  });

  it('registers clients and joins their private socket room without pushing list snapshots', async () => {
    const { socket, store } = createHarness(null);
    let response: unknown;

    await socket.invoke('register', 'client-1', (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-1');
    assert.equal(socket.data.roomtalkClientId, 'client-1');
    assert.deepEqual(response, { success: true, clientId: 'client-1' });
    assert.deepEqual(socket.joined, ['client-1']);
    assert.deepEqual(socket.emitted, []);
    assert.deepEqual(store.presenceEvents, [{ clientId: 'client-1', socketId: 'socket-1', action: 'online' }]);
  });

  it('does not read room lists during registration', async () => {
    const { socket, store } = createHarness(null);
    store.readRoomsByUser = async () => {
      throw new Error('register must not read owned rooms');
    };
    store.readSavedRoomsByUser = async () => {
      throw new Error('register must not read saved rooms');
    };

    let response: unknown;
    await socket.invoke('register', 'client-1', (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: true, clientId: 'client-1' });
    assert.deepEqual(socket.joined, ['client-1']);
    assert.deepEqual(socket.emitted, []);
  });

  it('records one online event when a client repeats registration on the same socket', async () => {
    const { socket, store } = createHarness(null);

    await socket.invoke('register', 'client-1', () => {});
    await socket.invoke('register', 'client-1', () => {});

    assert.deepEqual(store.presenceEvents, [{ clientId: 'client-1', socketId: 'socket-1', action: 'online' }]);
  });

  it('rejects malformed or oversized client identities during registration', async () => {
    const invalid = createHarness(null);
    const responses: unknown[] = [];

    await invalid.socket.invoke('register', '../invalid', (result: unknown) => responses.push(result));
    await invalid.socket.invoke('register', { clientId: 'x'.repeat(129) }, (result: unknown) => responses.push(result));
    await invalid.socket.invoke('register', {
      clientId: 'client-1',
      clientAuthToken: 'x'.repeat(4097),
    }, (result: unknown) => responses.push(result));

    assert.deepEqual(responses, [
      { success: false, code: 'INVALID_CLIENT_ID', error: 'Invalid user ID' },
      { success: false, code: 'INVALID_CLIENT_ID', error: 'Invalid user ID' },
      { success: false, code: 'INVALID_CLIENT_AUTH_TOKEN', error: 'Invalid client auth token' },
    ]);
    assert.equal(invalid.store.clientId, null);
  });

  it('seeds the nickname when registering with a username payload for a new client', async () => {
    const { socket, store } = createHarness(null);
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-9', username: '  Ada  ', browserInstanceId: 'browser-1' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-9');
    assert.equal(store.browserInstanceId, 'browser-1');
    assert.equal(store.nicknames.get('client-9'), 'Ada');
    assert.deepEqual(store.nicknameWrites, [{ clientId: 'client-9', nickname: 'Ada' }]);
    assert.deepEqual(response, { success: true, clientId: 'client-9', nickname: 'Ada' });
  });

  it('keeps the server nickname when registering with a stale local username', async () => {
    const { socket, store } = createHarness(null);
    await store.setClientNickname('client-9', 'Server Ada');
    store.nicknameWrites = [];
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-9', username: 'Stale Bob' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-9');
    assert.equal(store.nicknames.get('client-9'), 'Server Ada');
    assert.deepEqual(store.nicknameWrites, []);
    assert.deepEqual(response, { success: true, clientId: 'client-9', nickname: 'Server Ada' });
  });

  it('keeps complete code points within the 40 UTF-16 unit nickname limit on register and set_username', async () => {
    const prefix = 'a'.repeat(38);
    for (const [username, nickname] of [
      [`  ${prefix}a🚆A  `, `${prefix}a`],
      [`${prefix}🚆A`, `${prefix}🚆`],
      [`${prefix} 𠮷野`, prefix],
      [`${prefix}abc`, `${prefix}ab`],
    ]) {
      const { socket, store } = createHarness(null);
      const clientId = 'client-9';
      let response: unknown;
      await socket.invoke('register', { clientId, username }, (result: unknown) => { response = result; });
      assert.deepEqual(response, { success: true, clientId, nickname });
      assert.deepEqual(store.nicknameWrites, [{ clientId, nickname }]);

      const registered = createHarness(clientId);
      await registered.socket.invoke('set_username', username);
      assert.deepEqual(registered.store.nicknameWrites, [{ clientId, nickname }]);
    }
  });

  it('clears previous room presence when a registered socket switches client IDs', async () => {
    const { io, socket, store } = createHarness('client-old');
    store.socketRooms = ['room-1'];
    store.browserInstanceId = 'browser-1';
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-new', browserInstanceId: 'browser-1' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-new');
    assert.deepEqual(store.socketRooms, []);
    assert.deepEqual(store.memberCountUpdates, [
      { roomId: 'room-1', userId: 'client-old', socketId: 'socket-1', isJoining: false },
    ]);
    assert.deepEqual(store.browserPresenceUpdates, [
      { roomId: 'room-1', browserInstanceId: 'browser-1', socketId: 'socket-1', isJoining: false },
    ]);
    assert.deepEqual(socket.left, ['room-1', 'client-old']);
    assert.deepEqual(socket.joined, ['client-new']);
    assert.equal(io.roomEmits[0].roomId, 'room-1');
    assert.equal(io.roomEmits[0].event, 'room_member_change');
    const leaveEvent = io.roomEmits[0].args[0] as {
      roomId: string;
      user: { id: string };
      count: number;
      action: string;
      timestamp: string;
    };
    assert.equal(leaveEvent.roomId, 'room-1');
    assert.deepEqual(leaveEvent.user, { id: 'client-old' });
    assert.equal(leaveEvent.count, 1);
    assert.equal(leaveEvent.action, 'leave');
    assert.match(leaveEvent.timestamp, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(response, { success: true, clientId: 'client-new' });
    assert.deepEqual(store.presenceEvents, [
      {
        clientId: 'client-old',
        socketId: 'socket-1',
        action: 'offline',
        browserInstanceId: 'browser-1',
        reason: 'client_identity_switched',
      },
      { clientId: 'client-new', socketId: 'socket-1', action: 'online', browserInstanceId: 'browser-1' },
    ]);
  });

  it('rejects socket registration for password-protected User IDs without a valid token', async () => {
    const { socket, store } = createHarness(null);
    await store.setClientPasswordHash('client-locked', 'stored-password-hash');
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-locked' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, null);
    assert.deepEqual(response, { success: false, code: 'CLIENT_LOGIN_REQUIRED', error: 'User ID password login is required' });
    assert.deepEqual(socket.joined, []);
    assert.deepEqual(socket.emitted, []);
  });

  it('allows socket registration for password-protected User IDs with a valid token', async () => {
    const { socket, store } = createHarness(null);
    await store.setClientPasswordHash('client-locked', 'stored-password-hash');
    await store.saveClientAuthToken({
      clientId: 'client-locked',
      tokenHash: hashClientAuthToken('valid-token'),
      createdAt: '2026-05-03T00:00:00.000Z',
    });
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-locked', clientAuthToken: 'valid-token' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-locked');
    assert.deepEqual(response, { success: true, clientId: 'client-locked' });
    assert.deepEqual(socket.joined, ['client-locked']);
  });

  it('requires valid socket registration tokens for Google-linked User IDs', async () => {
    const { socket, store } = createHarness(null);
    store.clientAccounts.add('client-google');
    let response: unknown;

    await socket.invoke('register', { clientId: 'client-google' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, null);
    assert.deepEqual(response, { success: false, code: 'CLIENT_LOGIN_REQUIRED', error: 'User ID password login is required' });

    await store.saveClientAuthToken({
      clientId: 'client-google',
      tokenHash: hashClientAuthToken('valid-google-token'),
      createdAt: '2026-05-03T00:00:00.000Z',
    });
    await socket.invoke('register', { clientId: 'client-google', clientAuthToken: 'valid-google-token' }, (result: unknown) => {
      response = result;
    });

    assert.equal(store.clientId, 'client-google');
    assert.deepEqual(response, { success: true, clientId: 'client-google' });
    assert.deepEqual(socket.joined, ['client-google']);
  });

  it('stores the nickname for a registered client via set_username', async () => {
    const { socket, store } = createHarness('client-1');

    await socket.invoke('set_username', 'Grace');
    assert.equal(store.nicknames.get('client-1'), 'Grace');

    // Blank names are ignored
    await socket.invoke('set_username', '   ');
    assert.equal(store.nicknames.get('client-1'), 'Grace');
  });

  it('ignores set_username from unregistered clients', async () => {
    const { socket, store } = createHarness(null);

    await socket.invoke('set_username', 'Nobody');
    assert.equal(store.nicknames.size, 0);
  });

  it('returns online room members with their nicknames', async () => {
    const { socket, store } = createHarness('client-1');
    await store.setClientNickname('client-1', 'Ada');

    let response: { success: boolean; members?: Array<{ clientId: string; nickname?: string; displayId?: string }> } | undefined;
    await socket.invoke('get_room_members', { roomId: 'room-1' }, (result: typeof response) => {
      response = result;
    });

    assert.deepEqual(response, { success: true, members: [{ clientId: 'client-1', nickname: 'Ada', displayId: 'Ada#nt-1' }] });
  });

  it('rejects get_room_members without a room id', async () => {
    const { socket } = createHarness('client-1');

    let response: unknown;
    await socket.invoke('get_room_members', {}, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: false, error: 'Room ID is required' });
  });

  it('rejects get_room_members without room access', async () => {
    const unregistered = createHarness(null);
    let unregisteredResponse: unknown;
    await unregistered.socket.invoke('get_room_members', { roomId: 'room-1' }, (result: unknown) => {
      unregisteredResponse = result;
    });
    assert.deepEqual(unregisteredResponse, { success: false, error: 'You are not registered' });

    const unauthorized = createHarness('client-2');
    let unauthorizedResponse: unknown;
    await unauthorized.socket.invoke('get_room_members', { roomId: 'room-1' }, (result: unknown) => {
      unauthorizedResponse = result;
    });
    assert.deepEqual(unauthorizedResponse, { success: false, error: 'You are not authorized to access this room' });
  });

  it('returns room role members with nicknames for owners', async () => {
    const { socket, store } = createHarness('client-1');
    store.members.add('room-1:client-2');
    store.memberRoles.set('room-1:client-2', 'admin');
    store.members.add('room-1:client-3');
    store.memberRoles.set('room-1:client-3', 'member');
    await store.setClientNickname('client-1', 'Owner');
    await store.setClientNickname('client-2', 'Ada');
    await store.setClientNickname('client-3', 'Grace');

    let response: unknown;
    await socket.invoke('get_room_role_members', { roomId: 'room-1' }, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, {
      success: true,
      members: [
        { roomId: 'room-1', clientId: 'client-1', role: 'owner', joinedAt: '2026-05-03T00:00:00.000Z', nickname: 'Owner', displayId: 'Owner#nt-1' },
        { roomId: 'room-1', clientId: 'client-2', role: 'admin', joinedAt: '2026-05-03T00:00:00.000Z', nickname: 'Ada', displayId: 'Ada#nt-2' },
        { roomId: 'room-1', clientId: 'client-3', role: 'member', joinedAt: '2026-05-03T00:00:00.000Z', nickname: 'Grace', displayId: 'Grace#nt-3' },
      ],
    });
  });

  it('allows administrators to view persistent room members', async () => {
    const { socket, store } = createHarness('client-2');
    store.members.add('room-1:client-2');
    store.memberRoles.set('room-1:client-2', 'admin');
    store.members.add('room-1:client-3');
    store.memberRoles.set('room-1:client-3', 'member');

    let response: { success: boolean; members?: Array<{ clientId: string; role: RoomMemberRole }> } | undefined;
    await socket.invoke('get_room_role_members', { roomId: 'room-1' }, (result: typeof response) => {
      response = result;
    });

    assert.equal(response?.success, true);
    assert.deepEqual(response?.members?.map(member => [member.clientId, member.role]), [
      ['client-1', 'owner'],
      ['client-2', 'admin'],
      ['client-3', 'member'],
    ]);
  });

  it('rejects persistent member listing for regular members', async () => {
    const { socket, store } = createHarness('client-2');
    store.members.add('room-1:client-2');
    store.memberRoles.set('room-1:client-2', 'member');

    let response: unknown;
    await socket.invoke('get_room_role_members', { roomId: 'room-1' }, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: false, error: 'Only room owners and administrators can manage members' });
  });

  it('removes persistent members according to owner and administrator roles', async () => {
    const admin = createHarness('client-2');
    admin.store.members.add('room-1:client-2');
    admin.store.memberRoles.set('room-1:client-2', 'admin');
    admin.store.members.add('room-1:client-3');
    admin.store.memberRoles.set('room-1:client-3', 'member');
    admin.io.socketsByRoom.set('client-3', new Set(['socket-target']));
    admin.store.socketRooms = ['room-1'];

    let adminResponse: unknown;
    await admin.socket.invoke('remove_room_member', { roomId: 'room-1', targetClientId: 'client-3' }, (result: unknown) => {
      adminResponse = result;
    });

    assert.deepEqual(adminResponse, { success: true });
    assert.deepEqual(admin.store.accessMutationLocks, ['room-1']);
    assert.equal(await admin.store.isRoomMember('room-1', 'client-3'), false);
    assert.deepEqual(admin.io.socketsLeaveCalls, [{ socketId: 'socket-target', roomId: 'room-1' }]);
    assert.deepEqual(admin.io.roomEmits.map(item => item.event), [
      'room_removed',
      'room_permissions_invalidated',
      'room_member_change',
      'room_permissions_invalidated',
      'room_role_members_updated',
    ]);

    const adminCannotRemoveAdmin = createHarness('client-2');
    adminCannotRemoveAdmin.store.members.add('room-1:client-2');
    adminCannotRemoveAdmin.store.memberRoles.set('room-1:client-2', 'admin');
    adminCannotRemoveAdmin.store.members.add('room-1:client-3');
    adminCannotRemoveAdmin.store.memberRoles.set('room-1:client-3', 'admin');
    let adminBlockedResponse: unknown;
    await adminCannotRemoveAdmin.socket.invoke('remove_room_member', { roomId: 'room-1', targetClientId: 'client-3' }, (result: unknown) => {
      adminBlockedResponse = result;
    });
    assert.deepEqual(adminBlockedResponse, { success: false, error: 'Administrators can only remove members' });

    const owner = createHarness('client-1');
    owner.store.members.add('room-1:client-2');
    owner.store.memberRoles.set('room-1:client-2', 'admin');
    let ownerResponse: unknown;
    await owner.socket.invoke('remove_room_member', { roomId: 'room-1', targetClientId: 'client-2' }, (result: unknown) => {
      ownerResponse = result;
    });
    assert.deepEqual(ownerResponse, { success: true });
    assert.equal(await owner.store.isRoomMember('room-1', 'client-2'), false);

    const ownerCannotRemoveOwner = createHarness('client-1');
    let ownerBlockedResponse: unknown;
    await ownerCannotRemoveOwner.socket.invoke('remove_room_member', { roomId: 'room-1', targetClientId: 'client-1' }, (result: unknown) => {
      ownerBlockedResponse = result;
    });
    assert.deepEqual(ownerBlockedResponse, { success: false, error: 'The room owner cannot be removed' });
  });

  it('invalidates every target socket even before a provisional join is tracked', async () => {
    const harness = createHarness('client-1');
    harness.store.members.add('room-1:client-2');
    harness.store.memberRoles.set('room-1:client-2', 'member');
    harness.io.socketsByRoom.set('client-2', new Set(['socket-pending-join']));
    harness.store.socketRooms = [];

    let response: unknown;
    await harness.socket.invoke('remove_room_member', {
      roomId: 'room-1',
      targetClientId: 'client-2',
    }, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: true });
    assert.deepEqual(harness.store.memberCountUpdates, [{
      roomId: 'room-1',
      userId: 'client-2',
      socketId: 'socket-pending-join',
      isJoining: false,
    }]);
    assert.deepEqual(harness.io.socketsLeaveCalls, [{
      socketId: 'socket-pending-join',
      roomId: 'room-1',
    }]);
    assert.deepEqual(
      harness.io.roomEmits
        .filter(item => item.roomId === 'socket-pending-join')
        .map(item => item.event),
      ['room_removed', 'room_permissions_invalidated'],
    );
    assert.deepEqual(harness.store.socketRooms, []);
  });

  it('checks target users before adding administrators', async () => {
    const unknown = createHarness('client-1');
    let unknownResponse: unknown;
    await unknown.socket.invoke('set_room_admin', { roomId: 'room-1', targetClientId: 'client-2' }, (result: unknown) => {
      unknownResponse = result;
    });
    assert.deepEqual(unknownResponse, { success: false, error: 'Target user was not found' });
    assert.equal(await unknown.store.getRoomMember('room-1', 'client-2'), null);

    const known = createHarness('client-1');
    await known.store.setClientNickname('client-2', 'Ada');
    let knownResponse: unknown;
    await known.socket.invoke('set_room_admin', { roomId: 'room-1', targetClientId: 'client-2' }, (result: unknown) => {
      knownResponse = result;
    });

    assert.deepEqual(knownResponse, { success: true });
    assert.deepEqual(known.store.accessMutationLocks, ['room-1']);
    assert.equal((await known.store.getRoomMember('room-1', 'client-2'))?.role, 'admin');
    assert.equal(known.io.roomEmits.at(-1)?.event, 'room_role_members_updated');
  });

  it('checks target users before transferring ownership', async () => {
    const unknown = createHarness('client-1');
    let unknownResponse: unknown;
    await unknown.socket.invoke('transfer_room_ownership', { roomId: 'room-1', targetClientId: 'client-2' }, (result: unknown) => {
      unknownResponse = result;
    });
    assert.deepEqual(unknownResponse, { success: false, error: 'Target user was not found' });
    assert.equal(unknown.store.rooms[0].creatorId, 'client-1');

    const known = createHarness('client-1');
    await known.store.setClientNickname('client-2', 'Ada');
    await known.store.saveRoomForUser('room-1', 'client-2');
    await known.store.saveRoomForUser('room-1', 'viewer');
    let knownResponse: { success: boolean; room?: Room } | undefined;
    await known.socket.invoke('transfer_room_ownership', { roomId: 'room-1', targetClientId: 'client-2' }, (result: typeof knownResponse) => {
      knownResponse = result;
    });

    assert.equal(knownResponse?.success, true);
    assert.deepEqual(known.store.accessMutationLocks, ['room-1']);
    assert.equal(knownResponse?.room?.creatorId, 'client-2');
    const notified = known.io.roomEmits.filter(item => item.event === 'room_updated');
    assert.deepEqual(notified.map(item => item.roomId).sort(), ['client-1', 'client-2', 'viewer']);
    assert.ok(notified.every(item => (item.args[0] as Room).creatorId === 'client-2'));
    assert.equal((await known.store.getRoomMember('room-1', 'client-2'))?.role, 'owner');
    assert.equal((await known.store.getRoomMember('room-1', 'client-1'))?.role, 'admin');
  });

  it('returns rooms only for registered clients', async () => {
    const unregistered = createHarness(null);
    let unregisteredResponse: unknown;
    await unregistered.socket.invoke('get_rooms', {}, (response: unknown) => {
      unregisteredResponse = response;
    });
    assert.deepEqual(unregisteredResponse, { success: false, error: 'You are not registered' });
    assert.deepEqual(unregistered.socket.emitted, [{ event: 'error', args: [{ message: 'You are not registered' }] }]);

    const registered = createHarness('client-1');
    let registeredResponse: unknown;
    await registered.socket.invoke('get_rooms', {}, (response: unknown) => {
      registeredResponse = response;
    });
    assert.deepEqual(registeredResponse, { success: true, rooms: [room()] });
    assert.deepEqual(registered.socket.emitted, []);
  });

  it('distinguishes a room list read failure from an empty list', async () => {
    const { socket, store } = createHarness('client-2');
    const replies: unknown[] = [];
    const receive = (reply: unknown) => replies.push(reply);
    await socket.invoke('get_rooms', {}, receive);
    await socket.invoke('get_saved_rooms', receive);

    const failRead = async () => {
      throw new Error('Database unavailable');
    };
    store.readRoomsByUser = failRead;
    store.readSavedRoomsByUser = failRead;
    await socket.invoke('get_rooms', {}, receive);
    await socket.invoke('get_saved_rooms', receive);

    assert.deepEqual(replies, [
      { success: true, rooms: [] },
      { success: true, rooms: [] },
      { success: false, error: 'Failed to get rooms' },
      { success: false, error: 'Failed to get saved rooms' },
    ]);
  });

  it('distinguishes a failed save from a missing room without announcing either', async () => {
    const { socket, store, io } = createHarness('client-2');
    const replies: unknown[] = [];
    const receive = (reply: unknown) => replies.push(reply);
    await socket.invoke('save_room', { roomId: 'missing-room' }, receive);
    store.saveRoomForUser = async () => {
      throw new Error('Database unavailable');
    };
    await socket.invoke('save_room', { roomId: 'room-1' }, receive);
    assert.deepEqual(replies, [
      { success: false, error: 'Room not found' },
      { success: false, error: 'Failed to save room' },
    ]);
    assert.deepEqual(io.roomEmits, []);
  });

  it('does not announce a saved room removal if the write fails', async () => {
    const { socket, store, io } = createHarness('client-2');
    await store.saveRoomForUser('room-1', 'client-2');
    store.removeSavedRoomForUser = async () => {
      throw new Error('Database unavailable');
    };
    const replies: unknown[] = [];
    await socket.invoke('unsave_room', { roomId: 'room-1' }, (reply: unknown) => replies.push(reply));
    assert.deepEqual(replies, [{ success: false, error: 'Failed to remove saved room' }]);
    assert.deepEqual(io.roomEmits, []);
    assert.deepEqual(await store.readSavedRoomsByUser('client-2'), [room()]);
  });

  it('acknowledges an already removed saved room as a successful unsave', async () => {
    const { socket } = createHarness('client-2');
    const replies: unknown[] = [];
    await socket.invoke('unsave_room', 'room-1', (reply: unknown) => replies.push(reply));
    assert.deepEqual(replies, [{ success: true }]);
  });

  it('returns and updates saved rooms only for registered clients', async () => {
    const unregistered = createHarness(null);
    let unregisteredResponse: unknown;
    await unregistered.socket.invoke('get_saved_rooms', (response: unknown) => {
      unregisteredResponse = response;
    });
    assert.deepEqual(unregisteredResponse, { success: false, error: 'You are not registered' });
    assert.deepEqual(unregistered.socket.emitted, [{ event: 'error', args: [{ message: 'You are not registered' }] }]);

    const valid = createHarness('client-2');
    let saveResponse: unknown;
    await valid.socket.invoke('save_room', { roomId: 'room-1' }, (response: unknown) => {
      saveResponse = response;
    });
    assert.deepEqual(saveResponse, { success: true, room: room() });
    assert.deepEqual(valid.io.roomEmits, [
      { roomId: 'client-2', event: 'saved_room_added', args: [room()] },
    ]);
    assert.deepEqual(await valid.store.readRoomsByUser('client-2'), []);
    assert.deepEqual(await valid.store.readSavedRoomsByUser('client-2'), [room()]);

    let listResponse: unknown;
    await valid.socket.invoke('get_saved_rooms', (response: unknown) => {
      listResponse = response;
    });
    assert.deepEqual(listResponse, { success: true, rooms: [room()] });

    let unsaveResponse: unknown;
    await valid.socket.invoke('unsave_room', 'room-1', (response: unknown) => {
      unsaveResponse = response;
    });
    assert.deepEqual(unsaveResponse, { success: true });
    assert.deepEqual(await valid.store.readSavedRoomsByUser('client-2'), []);
    assert.deepEqual(valid.io.roomEmits.at(-1), {
      roomId: 'client-2',
      event: 'saved_room_removed',
      args: ['room-1'],
    });
  });

  it('creates rooms and emits them to the creator room', async () => {
    const invalid = createHarness(null);
    await invalid.socket.invoke('create_room', { name: 'No session' });
    assert.deepEqual(invalid.socket.emitted, [{ event: 'error', args: [{ message: 'You are not registered or room name is required' }] }]);

    const valid = createHarness('client-1');
    let createdRoomId: string | undefined;
    await valid.socket.invoke('create_room', { name: 'Created', description: 'Room' }, (result: { success: boolean; roomId?: string }) => {
      assert.equal(result.success, true);
      createdRoomId = result.roomId;
    });

    assert.equal(createdRoomId, 'generated-room');
    assert.equal(valid.store.savedRooms[0].name, 'Created');
    assert.deepEqual(valid.io.roomEmits, [{ roomId: 'client-1', event: 'new_room', args: [valid.store.savedRooms[0]] }]);
  });

  it('creates code-agent rooms with initial sandbox state and rejects rollout-denied users', async () => {
    const valid = createHarness('client-1');

    let createdResult: { success: boolean; roomId?: string } | undefined;
    await valid.socket.invoke('create_room', { name: 'Code Agent', description: 'Code work', type: 'codeAgent' }, (result: { success: boolean; roomId?: string }) => {
      createdResult = result;
    });

    const savedRoom = valid.store.savedRooms[0];
    assert.deepEqual(createdResult, { success: true, roomId: 'generated-room' });
    assert.equal(savedRoom.type, 'codeAgent');
    assert.equal(savedRoom.sandboxStatus, 'none');
    assert.equal(savedRoom.codeAgentStatus, 'idle');
    assert.ok(savedRoom.sandboxUpdatedAt);
    assert.deepEqual(valid.io.roomEmits, [{ roomId: 'client-1', event: 'new_room', args: [savedRoom] }]);

    const disabled = createHarness('client-1', createCodeAgentAccessControl({ enabled: false }));
    let disabledResult: { success: boolean; error?: string } | undefined;
    await disabled.socket.invoke('create_room', { name: 'Code Agent', type: 'codeAgent' }, (result: { success: boolean; error?: string }) => {
      disabledResult = result;
    });
    assert.deepEqual(disabledResult, { success: false, error: 'Workspace is disabled' });
    assert.equal(disabled.store.savedRooms.length, 0);

    const notAllowed = createHarness('client-2', createCodeAgentAccessControl({ enabled: true, allowedClientIds: ['client-1'] }));
    let notAllowedResult: { success: boolean; error?: string } | undefined;
    await notAllowed.socket.invoke('create_room', { name: 'Code Agent', type: 'codeAgent' }, (result: { success: boolean; error?: string }) => {
      notAllowedResult = result;
    });
    assert.deepEqual(notAllowedResult, { success: false, error: 'Workspace is not enabled for this user' });
    assert.equal(notAllowed.store.savedRooms.length, 0);
  });

  it('persists the configured default backend and rejects unavailable client selections', async () => {
    const valid = createHarness(
      'client-1',
      createCodeAgentAccessControl({ enabled: true }),
      {
        codeAgentAvailableBackends: ['code-agent', 'codex-app-server'],
        codeAgentDefaultBackend: 'codex-app-server',
      },
    );

    await valid.socket.invoke('create_room', { name: 'Codex default', type: 'codeAgent' });
    assert.equal(valid.store.savedRooms[0].codeAgentBackend, 'codex-app-server');

    await valid.socket.invoke('create_room', {
      name: 'Bad backend',
      type: 'codeAgent',
      codeAgentBackend: 'opencode',
    }, (result: { success: boolean; error?: string }) => {
      assert.deepEqual(result, { success: false, error: 'Selected Workspace backend is not enabled' });
    });
    assert.equal(valid.store.savedRooms.length, 1);
  });

  it('joins existing rooms and leaves previous rooms without sending message history', async () => {
    const unregistered = createHarness(null);
    let unregisteredJoinResponse: unknown;
    await unregistered.socket.invoke('join_room', 'room-1', (result: unknown) => {
      unregisteredJoinResponse = result;
    });
    assert.deepEqual(unregistered.socket.emitted, [{ event: 'error', args: [{ message: 'You are not registered' }] }]);
    assert.deepEqual(unregisteredJoinResponse, { success: false, code: 'NOT_REGISTERED', error: 'You are not registered' });

    const missing = createHarness('client-1');
    let missingJoinResponse: unknown;
    await missing.socket.invoke('join_room', 'missing', (result: unknown) => {
      missingJoinResponse = result;
    });
    assert.deepEqual(missing.socket.emitted, [{ event: 'error', args: [{ message: 'Room not found' }] }]);
    assert.deepEqual(missingJoinResponse, { success: false, code: 'ROOM_NOT_FOUND', error: 'Room not found' });

    const valid = createHarness('client-1');
    valid.store.socketRooms = ['old-room'];
    valid.store.rooms.push(room({ id: 'old-room', name: 'Old Room' }));
    let joinResponse: unknown;
    await valid.socket.invoke('join_room', 'room-1', (result: unknown) => {
      joinResponse = result;
    });

    assert.deepEqual(valid.socket.left, ['old-room']);
    assert.deepEqual(valid.socket.joined, ['room-1']);
    assert.deepEqual(valid.store.socketRooms, ['room-1']);
    assert.deepEqual(valid.store.addedMembers, []);
    assert.deepEqual(valid.store.accessMutationLocks, ['room-1']);
    assert.equal(valid.socket.roomEmits[0].roomId, 'old-room');
    assert.equal(valid.socket.roomEmits[0].event, 'room_member_change');
    assert.equal(valid.io.roomEmits[0].roomId, 'room-1');
    assert.equal(valid.io.roomEmits[0].event, 'room_member_change');
    assert.equal(valid.io.roomEmits.length, 1);
    assert.equal(valid.socket.emitted[0].event, 'room_permissions');
    assert.deepEqual(joinResponse, {
      success: true,
      room: room(),
      permissions: {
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
        canUseCodeAgent: false,
        postingRestrictionReason: undefined,
      },
      memberCount: 2,
    });
  });

  it('serializes overlapping joins through their final acknowledgement', async () => {
    const valid = createHarness('client-1');
    const roomA = room({ id: 'room-a', name: 'Room A' });
    const roomB = room({ id: 'room-b', name: 'Room B' });
    valid.store.rooms.push(roomA, roomB);

    let releaseFirstJoin = () => {};
    let markFirstJoinStalled = () => {};
    const firstJoinGate = new Promise<void>((resolve) => {
      releaseFirstJoin = resolve;
    });
    const firstJoinStalled = new Promise<void>((resolve) => {
      markFirstJoinStalled = resolve;
    });
    const updateRoomMemberCount = valid.store.updateRoomMemberCount.bind(valid.store);
    let didStallFirstJoin = false;
    valid.store.updateRoomMemberCount = async (roomId, userId, socketId, isJoining) => {
      if (roomId === roomA.id && isJoining && !didStallFirstJoin) {
        didStallFirstJoin = true;
        markFirstJoinStalled();
        await firstJoinGate;
      }
      return updateRoomMemberCount(roomId, userId, socketId, isJoining);
    };

    const acknowledgements: string[] = [];
    const joinA = valid.socket.invoke('join_room', roomA.id, () => acknowledgements.push(roomA.id));
    const joinB = valid.socket.invoke('join_room', roomB.id, () => acknowledgements.push(roomB.id));

    await firstJoinStalled;
    await Promise.resolve();
    assert.deepEqual(acknowledgements, []);
    assert.deepEqual(valid.store.socketRooms, []);
    assert.equal(valid.socket.rooms.has(roomA.id), true);
    assert.equal(valid.socket.rooms.has(roomB.id), false);

    releaseFirstJoin();
    await Promise.all([joinA, joinB]);

    assert.deepEqual(acknowledgements, [roomA.id, roomB.id]);
    assert.deepEqual(valid.store.socketRooms, [roomB.id]);
    assert.equal(valid.socket.rooms.has(roomA.id), false);
    assert.equal(valid.socket.rooms.has(roomB.id), true);
  });

  it('cleans an untracked Socket.IO room while repairing the desired room', async () => {
    const valid = createHarness('client-1');
    const staleRoom = room({ id: 'room-a', name: 'Room A' });
    const desiredRoom = room({ id: 'room-b', name: 'Room B' });
    valid.store.rooms.push(staleRoom, desiredRoom);
    valid.store.socketRooms = [desiredRoom.id];
    valid.socket.rooms.add(staleRoom.id);
    valid.socket.rooms.add(desiredRoom.id);

    await valid.socket.invoke('join_room', desiredRoom.id, () => {});

    assert.deepEqual(valid.store.socketRooms, [desiredRoom.id]);
    assert.equal(valid.socket.rooms.has(staleRoom.id), false);
    assert.equal(valid.socket.rooms.has(desiredRoom.id), true);
    assert.ok(valid.socket.left.includes(staleRoom.id));
  });

  it('keeps the current room when a password-protected join is rejected', async () => {
    const valid = createHarness('client-2');
    const currentRoom = room({ id: 'room-a', name: 'Room A', creatorId: 'client-2' });
    const protectedRoom = room({ id: 'room-b', name: 'Room B', creatorId: 'client-1', hasPassword: true });
    valid.store.rooms.push(currentRoom, protectedRoom);
    valid.store.socketRooms = [currentRoom.id];
    valid.socket.rooms.add(currentRoom.id);
    valid.store.roomPasswordHashes.set(protectedRoom.id, await hashRoomPassword('correct'));
    let joinResponse: unknown;

    await valid.socket.invoke('join_room', { roomId: protectedRoom.id, password: 'wrong' }, (result: unknown) => {
      joinResponse = result;
    });

    assert.deepEqual(joinResponse, {
      success: false,
      code: 'ROOM_PASSWORD_REQUIRED_OR_INCORRECT',
      error: 'Room password is required or incorrect',
    });
    assert.deepEqual(valid.store.socketRooms, [currentRoom.id]);
    assert.equal(valid.socket.rooms.has(currentRoom.id), true);
    assert.equal(valid.socket.rooms.has(protectedRoom.id), false);
    assert.deepEqual(valid.socket.left, []);
  });

  it('rejoining the current room is idempotent and returns the member count', async () => {
    const valid = createHarness('client-1');
    valid.store.socketRooms = ['room-1'];
    let joinResponse: unknown;

    await valid.socket.invoke('join_room', { roomId: 'room-1' }, (result: unknown) => {
      joinResponse = result;
    });

    assert.deepEqual(valid.socket.left, []);
    assert.deepEqual(valid.socket.joined, ['room-1']);
    assert.deepEqual(valid.store.socketRooms, ['room-1']);
    assert.equal(valid.io.roomEmits[0].roomId, 'room-1');
    assert.equal(valid.io.roomEmits[0].event, 'room_member_change');
    assert.deepEqual((joinResponse as { memberCount?: number }).memberCount, 2);
  });

  it('rejects joining code-agent rooms when rollout controls deny access before leaving the current room', async () => {
    const denied = createHarness('client-2', createCodeAgentAccessControl({ enabled: true, allowedClientIds: ['client-1'] }));
    denied.store.rooms.push(room({ id: 'code-agent-room', name: 'Code Agent Room', type: 'codeAgent' }));
    denied.store.socketRooms = ['room-1'];

    let joinResponse: unknown;
    await denied.socket.invoke('join_room', 'code-agent-room', (result: unknown) => {
      joinResponse = result;
    });

    assert.deepEqual(joinResponse, {
      success: false,
      code: 'WORKSPACE_UNAVAILABLE',
      error: 'Workspace is not enabled for this user',
    });
    assert.deepEqual(denied.socket.emitted, [{ event: 'error', args: [{ message: 'Workspace is not enabled for this user' }] }]);
    assert.deepEqual(denied.socket.joined, []);
    assert.deepEqual(denied.socket.left, []);
    assert.deepEqual(denied.store.socketRooms, ['room-1']);
    assert.deepEqual(denied.io.roomEmits, []);
  });

  it('leaves rooms and updates stored socket memberships', async () => {
    const { io, socket, store } = createHarness('client-2');
    store.socketRooms = ['room-1', 'room-2'];
    store.members.add('room-1:client-2');
    store.memberRoles.set('room-1:client-2', 'member');

    await socket.invoke('leave_room', 'room-1');

    assert.deepEqual(socket.left, ['room-1']);
    assert.deepEqual(store.socketRooms, ['room-2']);
    assert.equal(await store.isRoomMember('room-1', 'client-2'), true);
    assert.equal(io.roomEmits[0].roomId, 'room-1');
    assert.equal(io.roomEmits[0].event, 'room_member_change');
  });

  it('serializes leave after an in-flight join so leave is the final state', async () => {
    const valid = createHarness('client-1');
    const joinedRoom = room({ id: 'room-a', name: 'Room A' });
    valid.store.rooms.push(joinedRoom);

    let releaseJoin = () => {};
    let markJoinStalled = () => {};
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve;
    });
    const joinStalled = new Promise<void>((resolve) => {
      markJoinStalled = resolve;
    });
    const updateRoomMemberCount = valid.store.updateRoomMemberCount.bind(valid.store);
    let stalled = false;
    valid.store.updateRoomMemberCount = async (roomId, userId, socketId, isJoining) => {
      if (roomId === joinedRoom.id && isJoining && !stalled) {
        stalled = true;
        markJoinStalled();
        await joinGate;
      }
      return updateRoomMemberCount(roomId, userId, socketId, isJoining);
    };

    const join = valid.socket.invoke('join_room', joinedRoom.id, () => {});
    const leave = valid.socket.invoke('leave_room', joinedRoom.id);
    await joinStalled;
    assert.deepEqual(valid.socket.left, []);

    releaseJoin();
    await Promise.all([join, leave]);

    assert.deepEqual(valid.store.socketRooms, []);
    assert.equal(valid.socket.rooms.has(joinedRoom.id), false);
    assert.deepEqual(
      valid.store.memberCountUpdates.filter(update => update.roomId === joinedRoom.id).map(update => update.isJoining),
      [true, false],
    );
  });

  it('keeps owner membership when owners leave rooms', async () => {
    const { socket, store } = createHarness('client-1');
    store.socketRooms = ['room-1'];

    await socket.invoke('leave_room', 'room-1');

    assert.equal(await store.isRoomMember('room-1', 'client-1'), true);
  });

  it('deletes owned rooms and rejects invalid delete attempts', async () => {
    const unregistered = createHarness(null);
    let unregisteredResponse: unknown;
    await unregistered.socket.invoke('delete_room', 'room-1', (response: unknown) => {
      unregisteredResponse = response;
    });
    assert.deepEqual(unregisteredResponse, { success: false, message: 'You are not registered' });

    const unauthorized = createHarness('client-2');
    let unauthorizedResponse: unknown;
    await unauthorized.socket.invoke('delete_room', 'room-1', (response: unknown) => {
      unauthorizedResponse = response;
    });
    assert.deepEqual(unauthorizedResponse, { success: false, message: 'You are not authorized to delete this room' });

    const deletedStaticSiteRooms: string[] = [];
    const valid = createHarness('client-1', createCodeAgentAccessControl({ enabled: true }), {
      publishedStaticSiteService: {
        async deleteSitesForRoom(roomId: string) {
          deletedStaticSiteRooms.push(roomId);
          return { slugCount: 1, objectCount: 3 };
        },
      },
    });
    valid.io.socketsByRoom.set('client-1', new Set(['socket-1', 'socket-2']));
    valid.io.socketsByRoom.set('room-1', new Set(['socket-1', 'socket-member']));
    valid.store.socketRooms = ['room-1'];
    let response: unknown;
    await valid.socket.invoke('delete_room', 'room-1', (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: true });
    assert.deepEqual(deletedStaticSiteRooms, ['room-1']);
    assert.deepEqual(valid.store.deletedRooms, [{ roomId: 'room-1', creatorId: 'client-1' }]);
    assert.deepEqual(valid.store.accessMutationLocks, ['room-1']);
    assert.deepEqual(valid.io.roomEmits, [
      { roomId: 'room-1', event: 'room_removed', args: ['room-1'] },
      { roomId: 'client-1', event: 'room_removed', args: ['room-1'] },
      { roomId: 'room-1', event: 'room_permissions_invalidated', args: ['room-1'] },
      { roomId: 'client-1', event: 'saved_room_removed', args: ['room-1'] },
    ]);
    assert.deepEqual(valid.io.socketsLeaveCalls, [{ socketId: 'room-1', roomId: 'room-1' }]);
    assert.deepEqual(valid.store.socketRooms, []);
  });

  it('does not let a join commit from a room snapshot after another socket deletes the room', async () => {
    const harness = createHarness('client-1');
    const joiningSocket = new FakeSocket();
    joiningSocket.id = 'socket-joining';
    joiningSocket.rooms = new Set([joiningSocket.id]);
    registerRoomHandlers({
      io: harness.io as any,
      socket: joiningSocket as any,
      store: harness.store as any,
      socketLogger: logger as any,
      codeAgentAccess: createCodeAgentAccessControl({ enabled: true }),
      resolveClientId: () => harness.store.getClientId(),
    } as any);

    let releaseDelete = () => {};
    let markDeleteStalled = () => {};
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const deleteStalled = new Promise<void>((resolve) => {
      markDeleteStalled = resolve;
    });
    const deleteRoom = harness.store.deleteRoom.bind(harness.store);
    harness.store.deleteRoom = async (roomId: string, creatorId: string) => {
      markDeleteStalled();
      await deleteGate;
      return deleteRoom(roomId, creatorId);
    };

    let joinResponse: unknown;
    const deleting = harness.socket.invoke('delete_room', 'room-1', () => {});
    await deleteStalled;
    const joining = joiningSocket.invoke('join_room', 'room-1', (response: unknown) => {
      joinResponse = response;
    });
    await Promise.resolve();
    assert.equal(joinResponse, undefined);

    releaseDelete();
    await Promise.all([deleting, joining]);

    assert.deepEqual(joinResponse, { success: false, code: 'ROOM_NOT_FOUND', error: 'Room not found' });
    assert.equal(joiningSocket.rooms.has('room-1'), false);
    assert.equal(harness.store.rooms.some(item => item.id === 'room-1'), false);
  });

  it('keeps a committed room deletion when published static site cleanup fails', async () => {
    const harness = createHarness('client-1', createCodeAgentAccessControl({ enabled: true }), {
      publishedStaticSiteService: {
        async deleteSitesForRoom() {
          throw new Error('static cleanup failed');
        },
      },
    });
    let response: unknown;

    await harness.socket.invoke('delete_room', 'room-1', (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: true });
    assert.deepEqual(harness.store.deletedRooms, [{ roomId: 'room-1', creatorId: 'client-1' }]);
    assert.equal(harness.store.rooms.some(item => item.id === 'room-1'), false);
  });

  it('sends room changes and removal to saved lists even outside the live chat', async () => {
    const { io, socket, store } = createHarness('client-1');
    for (const id of ['client-1', 'saver', 'unsaved']) await store.saveRoomForUser('room-1', id);
    await store.removeSavedRoomForUser('room-1', 'unsaved');
    store.userSavedRooms.set('another-room', new Set(['room-2']));

    await socket.invoke('rename_room', { roomId: 'room-1', name: 'New name' });
    await socket.invoke('update_room_settings', {
      roomId: 'room-1',
      postingSchedule: { enabled: true, timezone: 'UTC', windows: [{ days: [1], start: '09:00', end: '17:00' }] },
    });
    await socket.invoke('delete_room', 'room-1');
    const listEvents = io.roomEmits.filter(item => item.roomId !== 'room-1');
    for (const id of ['client-1', 'saver']) {
      const updates = listEvents.filter(item => item.roomId === id);
      assert.deepEqual(updates.map(item => item.event), [
        'room_updated', 'room_updated', 'room_removed', 'saved_room_removed',
      ]);
      assert.equal((updates[0].args[0] as Room).name, 'New name');
      assert.equal((updates[1].args[0] as Room).postingSchedule?.enabled, true);
    }
    assert.equal(listEvents.length, 8);
  });

  it('does not notify stale savers about private personal conversations', async () => {
    const { io, socket, store } = createHarness('client-1');
    store.rooms[0] = room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' });
    store.userSavedRooms.set('legacy', new Set(['room-1']));
    await socket.invoke('rename_room', { roomId: 'room-1', name: 'Private' });
    await socket.invoke('delete_room', 'room-1');
    assert.equal(io.roomEmits.some(item => item.roomId === 'legacy'), false);
    assert.equal(io.roomEmits.some(item => item.roomId === 'client-1' && item.event === 'room_updated'), true);
  });

  it('keeps committed changes successful if saver lookup or notification fails', async () => {
    const { io, socket, store } = createHarness('client-1');
    store.readRoomSaverClientIds = async () => { throw new Error('lookup failed'); };
    const replies: boolean[] = [];
    const ack = ({ success }: { success: boolean }) => replies.push(success);
    await socket.invoke('rename_room', { roomId: 'room-1', name: 'Renamed' }, ack);
    assert.deepEqual(io.roomEmits.map(item => item.roomId), ['client-1']);

    io.to = () => { throw new Error('notification failed'); };
    await socket.invoke('update_room_settings', { roomId: 'room-1', clearPassword: true }, ack);
    await socket.invoke('delete_room', 'room-1', ack);
    assert.deepEqual(replies, [true, true, true]);
    assert.equal(store.rooms.length, 0);
  });

  it('does not add a saved room while another socket is deleting it', async () => {
    const { io, socket, store } = createHarness('client-1');
    const saver = new FakeSocket();
    registerRoomHandlers({
      io, socket: saver, store, socketLogger: logger, resolveClientId: async () => 'saver',
    } as any);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const remove = store.deleteRoom.bind(store);
    store.deleteRoom = async (roomId, creatorId) => {
      entered();
      await gate;
      return remove(roomId, creatorId);
    };

    const deleting = socket.invoke('delete_room', 'room-1');
    await started;
    const replies: unknown[] = [];
    const saving = saver.invoke('save_room', 'room-1', (reply: unknown) => replies.push(reply));
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    await Promise.all([saving, deleting]);
    assert.deepEqual(replies, [{ success: false, error: 'Room not found' }]);
    assert.equal(io.roomEmits.some(item => item.event === 'saved_room_added'), false);
  });

  it('updates posting schedules and keeps room_updated user-scoped', async () => {
    const { io, socket } = createHarness('client-1');
    let response: unknown;

    await socket.invoke('update_room_settings', {
      roomId: 'room-1',
      postingSchedule: { enabled: true, timezone: 'UTC', windows: [{ days: [1], start: '09:00', end: '17:00' }] },
    }, (result: unknown) => {
      response = result;
    });

    const ack = response as { success: boolean; room?: Room };
    assert.equal(ack.success, true);
    assert.equal(typeof ack.room?.updatedAt, 'string');
    assert.equal(ack.room?.postingSchedule?.enabled, true);
    const updateEmits = io.roomEmits.filter(item => item.event === 'room_updated');
    assert.deepEqual(updateEmits.map(item => item.roomId), ['client-1']);
    assert.equal(io.roomEmits.some(item => item.event === 'room_permissions_invalidated'), true);
  });

  it('rejects code-agent access setting updates from administrators', async () => {
    const { socket, store } = createHarness('client-2');
    store.rooms[0] = { ...store.rooms[0], type: 'codeAgent' };
    store.members.add('room-1:client-2');
    store.memberRoles.set('room-1:client-2', 'admin');
    let response: unknown;

    await socket.invoke('update_room_settings', {
      roomId: 'room-1',
      codeAgentAccess: 'member',
    }, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: false, error: 'Only the room owner can manage Workspace access' });
    assert.equal(store.rooms[0].codeAgentAccess, undefined);
  });

  it('rejects selecting a code-agent backend that is not enabled', async () => {
    const { socket, store } = createHarness(
      'client-1',
      createCodeAgentAccessControl({ enabled: true }),
      { codeAgentAvailableBackends: ['code-agent'] },
    );
    store.rooms[0] = { ...store.rooms[0], type: 'codeAgent' };
    let response: unknown;

    await socket.invoke('update_room_settings', {
      roomId: 'room-1',
      codeAgentBackend: 'opencode',
    }, (result: unknown) => {
      response = result;
    });

    assert.deepEqual(response, { success: false, error: 'Selected Workspace backend is not enabled' });
    assert.equal(store.rooms[0].codeAgentBackend, undefined);
  });

  it('returns the room without writing or broadcasting for empty settings updates', async () => {
    const { io, socket } = createHarness('client-1');
    let response: unknown;

    await socket.invoke('update_room_settings', { roomId: 'room-1' }, (result: unknown) => {
      response = result;
    });

    const ack = response as { success: boolean; room?: Room };
    assert.equal(ack.success, true);
    assert.equal(ack.room?.id, 'room-1');
    // 空更新不得 bump updatedAt,也不得广播
    assert.equal(ack.room?.updatedAt, undefined);
    assert.deepEqual(io.roomEmits, []);
  });

  it('renames owned rooms and broadcasts updated room state', async () => {
    const unregistered = createHarness(null);
    let unregisteredResponse: unknown;
    await unregistered.socket.invoke('rename_room', { roomId: 'room-1', name: 'Renamed' }, (response: unknown) => {
      unregisteredResponse = response;
    });
    assert.deepEqual(unregisteredResponse, { success: false, error: 'You are not registered' });

    const invalid = createHarness('client-1');
    let invalidResponse: unknown;
    await invalid.socket.invoke('rename_room', { roomId: 'room-1', name: '   ' }, (response: unknown) => {
      invalidResponse = response;
    });
    assert.deepEqual(invalidResponse, { success: false, error: 'Room name is required' });

    const tooLong = createHarness('client-1');
    let tooLongResponse: unknown;
    await tooLong.socket.invoke('rename_room', { roomId: 'room-1', name: 'a'.repeat(21) }, (response: unknown) => {
      tooLongResponse = response;
    });
    assert.deepEqual(tooLongResponse, { success: false, error: 'Room name cannot exceed 20 characters' });

    const missing = createHarness('client-1');
    let missingResponse: unknown;
    await missing.socket.invoke('rename_room', { roomId: 'missing', name: 'Renamed' }, (response: unknown) => {
      missingResponse = response;
    });
    assert.deepEqual(missingResponse, { success: false, error: 'Room not found' });

    const unauthorized = createHarness('client-2');
    let unauthorizedResponse: unknown;
    await unauthorized.socket.invoke('rename_room', { roomId: 'room-1', name: 'Renamed' }, (response: unknown) => {
      unauthorizedResponse = response;
    });
    assert.deepEqual(unauthorizedResponse, { success: false, error: 'You are not authorized to rename this room' });

    const valid = createHarness('client-1');
    let response: { success: boolean; room?: Room } | undefined;
    await valid.socket.invoke('rename_room', { roomId: 'room-1', name: '  Renamed Room  ' }, (result: typeof response) => {
      response = result;
    });

    assert.equal(response?.success, true);
    assert.equal(response?.room?.name, 'Renamed Room');
    assert.equal(valid.store.rooms[0].name, 'Renamed Room');
    assert.deepEqual(valid.io.roomEmits, [
      { roomId: 'client-1', event: 'room_updated', args: [valid.store.rooms[0]] },
    ]);
  });

  it('cleans up memberships on disconnect and resolves room lookup callbacks', async () => {
    const { io, socket, store } = createHarness('client-1');
    store.socketRooms = ['room-1', 'room-2'];
    store.rooms.push(room({ id: 'room-2', name: 'Room 2' }));

    await socket.invoke('disconnect', 'transport close');

    assert.deepEqual(store.removedSessions, ['socket-1']);
    assert.deepEqual(store.socketRooms, []);
    assert.deepEqual(io.roomEmits.map(item => item.event), ['room_member_change', 'room_member_change']);
    assert.deepEqual(store.presenceEvents, [{
      clientId: 'client-1',
      socketId: 'socket-1',
      action: 'offline',
      reason: 'transport close',
    }]);

    const lookup = createHarness('client-1');
    let foundRoom: Room | null | undefined;
    await lookup.socket.invoke('get_room_by_id', 'room-1', (result: Room | null) => {
      foundRoom = result;
    });
    assert.deepEqual(foundRoom, room());

    let missingRoom: Room | null | undefined;
    await lookup.socket.invoke('get_room_by_id', 'missing', (result: Room | null) => {
      missingRoom = result;
    });
    assert.equal(missingRoom, null);

    const denied = createHarness('client-2', createCodeAgentAccessControl({ enabled: true, allowedClientIds: ['client-1'] }));
    denied.store.rooms.push(room({ id: 'code-agent-room', name: 'Code Agent Room', type: 'codeAgent' }));
    let deniedRoom: Room | null | undefined;
    await denied.socket.invoke('get_room_by_id', 'code-agent-room', (result: Room | null) => {
      deniedRoom = result;
    });
    assert.equal(deniedRoom, null);
  });

  it('rejects private personal room lookup, joining and saving for a second user', async () => {
    const other = createHarness('client-2');
    other.store.rooms[0] = room({ type: 'codeAgent', codeAgentBackend: 'codex-app-server', codeAgentAccess: 'owner', personalAgentOwnerId: 'client-1' });
    let lookup: Room | null | undefined;
    await other.socket.invoke('get_room_by_id', 'room-1', (value: Room | null) => { lookup = value; });
    assert.equal(lookup, null);
    let joined: any;
    await other.socket.invoke('join_room', 'room-1', (value: unknown) => { joined = value; });
    assert.equal(joined.success, false);
    assert.equal(joined.code, 'ROOM_ACCESS_REMOVED');
    assert.deepEqual(other.store.addedMembers, []);
    assert.deepEqual(other.socket.joined, []);
    let saved: any;
    await other.socket.invoke('save_room', 'room-1', (value: unknown) => { saved = value; });
    assert.equal(saved.success, false);
    assert.deepEqual(other.store.userSavedRooms.size, 0);
  });

  it('runs disconnect cleanup after an in-flight join and uses the disconnecting room snapshot', async () => {
    const valid = createHarness('client-1');
    const joinedRoom = room({ id: 'room-a', name: 'Room A' });
    valid.store.rooms.push(joinedRoom);

    let releaseJoin = () => {};
    let markJoinStalled = () => {};
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve;
    });
    const joinStalled = new Promise<void>((resolve) => {
      markJoinStalled = resolve;
    });
    const updateRoomMemberCount = valid.store.updateRoomMemberCount.bind(valid.store);
    let stalled = false;
    valid.store.updateRoomMemberCount = async (roomId, userId, socketId, isJoining) => {
      if (roomId === joinedRoom.id && isJoining && !stalled) {
        stalled = true;
        markJoinStalled();
        await joinGate;
      }
      return updateRoomMemberCount(roomId, userId, socketId, isJoining);
    };

    const join = valid.socket.invoke('join_room', joinedRoom.id, () => {});
    await joinStalled;
    await valid.socket.invoke('disconnecting');
    valid.socket.rooms.clear();
    const disconnect = valid.socket.invoke('disconnect', 'transport close');

    releaseJoin();
    await Promise.all([join, disconnect]);

    assert.deepEqual(valid.store.removedSessions, ['socket-1']);
    assert.deepEqual(valid.store.socketRooms, []);
    assert.deepEqual(
      valid.store.memberCountUpdates.filter(update => update.roomId === joinedRoom.id).map(update => update.isJoining),
      [true, false],
    );
  });
});
