import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  doesRoomSessionErrorInvalidateRetainedAccess,
  RoomSessionController,
  RoomSessionJoinAck,
  RoomSessionProtocolError,
  RoomSessionRegisterAck,
  RoomSessionSupersededError,
  RoomSessionTransport,
} from './roomSessionController';
import type { Room } from './types';

const room = (id: string): Room => ({
  id,
  name: id,
  description: '',
  createdAt: '2026-07-13T00:00:00.000Z',
  creatorId: 'client-1',
});

class FakeRoomSessionTransport implements RoomSessionTransport {
  connected = false;
  active = false;
  socketId: string | null = null;
  registerCallbacks: Array<(response: RoomSessionRegisterAck) => void> = [];
  joins: Array<{
    roomId: string;
    password?: string;
    callback: (response: RoomSessionJoinAck) => void;
  }> = [];
  leaves: string[] = [];
  connectCalls = 0;
  private readonly connectListeners = new Set<() => void>();
  private readonly disconnectListeners = new Set<(reason: string) => void>();

  isConnected = () => this.connected;
  isActive = () => this.active;
  getSocketId = () => this.socketId;
  connect = () => {
    this.connectCalls += 1;
    this.active = true;
  };
  onConnect = (callback: () => void) => {
    this.connectListeners.add(callback);
    return () => this.connectListeners.delete(callback);
  };
  onDisconnect = (callback: (reason: string) => void) => {
    this.disconnectListeners.add(callback);
    return () => this.disconnectListeners.delete(callback);
  };
  emitRegister = (callback: (response: RoomSessionRegisterAck) => void) => {
    this.registerCallbacks.push(callback);
  };
  emitJoin = (
    roomId: string,
    password: string | undefined,
    callback: (response: RoomSessionJoinAck) => void,
  ) => {
    this.joins.push({ roomId, password, callback });
  };
  emitLeave = (roomId: string) => {
    this.leaves.push(roomId);
  };

  establish(socketId: string) {
    this.connected = true;
    this.active = true;
    this.socketId = socketId;
    this.connectListeners.forEach(listener => listener());
  }

  disconnect(reason = 'transport close') {
    this.connected = false;
    this.active = true;
    this.socketId = null;
    this.disconnectListeners.forEach(listener => listener(reason));
  }
}

const flushPromises = async () => {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
};

describe('retained room access classification', () => {
  it('keeps acknowledged access for transport failures and timeouts', () => {
    expect(doesRoomSessionErrorInvalidateRetainedAccess(new Error('transport close'))).toBe(false);
    expect(doesRoomSessionErrorInvalidateRetainedAccess(new Error('Timed out while joining room'))).toBe(false);
    expect(doesRoomSessionErrorInvalidateRetainedAccess(
      new RoomSessionProtocolError('JOIN_FAILED', 'Unable to join room'),
    )).toBe(false);
  });

  it.each([
    'INVALID_CLIENT_ID',
    'INVALID_CLIENT_AUTH_TOKEN',
    'CLIENT_LOGIN_REQUIRED',
    'ROOM_NOT_FOUND',
    'ROOM_ACCESS_REMOVED',
    'ROOM_PASSWORD_REQUIRED_OR_INCORRECT',
    'WORKSPACE_UNAVAILABLE',
  ] as const)('invalidates acknowledged access for %s', (code) => {
    expect(doesRoomSessionErrorInvalidateRetainedAccess(
      new RoomSessionProtocolError(code, code),
    )).toBe(true);
  });
});

describe('RoomSessionController', () => {
  let transport: FakeRoomSessionTransport;
  let controller: RoomSessionController;

  beforeEach(() => {
    transport = new FakeRoomSessionTransport();
    controller = new RoomSessionController(transport, {
      connectionTimeoutMs: 1000,
      registrationTimeoutMs: 1000,
      joinTimeoutMs: 1000,
      retryDelaysMs: [0],
      messageSyncCoalesceMs: 10,
    });
    controller.start();
  });

  afterEach(() => {
    controller.stop();
    vi.useRealTimers();
  });

  it('drives disconnected -> connecting -> registering -> joining -> ready', async () => {
    const joining = controller.selectRoom({ roomId: 'room-1', source: 'manual' });
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'connecting',
      roomId: 'room-1',
      sessionEpoch: 1,
      messageSyncRequestId: 0,
    });
    expect(transport.connectCalls).toBe(1);

    transport.establish('socket-1');
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(1);
    expect(controller.getSnapshot().phase).toBe('registering');

    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);
    expect(transport.joins[0]).toMatchObject({ roomId: 'room-1' });
    expect(controller.getSnapshot().phase).toBe('joining');

    transport.joins[0].callback({ success: true, room: room('room-1'), memberCount: 2 });
    await expect(joining).resolves.toMatchObject({ room: { id: 'room-1' }, memberCount: 2 });
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      roomId: 'room-1',
      socketId: 'socket-1',
      sessionEpoch: 1,
      messageSyncRequestId: 1,
    });
  });

  it('coalesces lifecycle resumes into the initial disconnected storage restore', async () => {
    const joining = controller.selectRoom({ roomId: 'room-1', source: 'storage' });
    const pageShown = controller.resume('pageshow');
    const visible = controller.resume('visibility');

    expect(pageShown).toBe(joining);
    expect(visible).toBe(joining);
    expect(transport.connectCalls).toBe(1);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'connecting',
      roomId: 'room-1',
      source: 'storage',
      sessionEpoch: 1,
    });

    transport.establish('socket-1');
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(1);
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    transport.joins[0].callback({ success: true, room: room('room-1') });
    await expect(Promise.all([joining, pageShown, visible])).resolves.toHaveLength(3);
    expect(transport.registerCallbacks).toHaveLength(1);
    expect(transport.joins).toHaveLength(1);
    expect(transport.leaves).toHaveLength(0);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      roomId: 'room-1',
      source: 'storage',
      sessionEpoch: 1,
      messageSyncRequestId: 1,
    });
  });

  it('restarts registration and join on a new socket after disconnecting before register ack', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' });
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(1);

    transport.disconnect();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'retrying',
      roomId: 'room-1',
      sessionEpoch: 1,
    });

    transport.establish('socket-2');
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(2);
    expect(controller.getSnapshot().sessionEpoch).toBe(2);

    transport.registerCallbacks[1]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);
    transport.joins[0].callback({ success: true, room: room('room-1') });
    await expect(joining).resolves.toMatchObject({ room: { id: 'room-1' } });

    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      socketId: 'socket-2',
      sessionEpoch: 2,
      messageSyncRequestId: 1,
    });
  });

  it('does not accept a stale registration promise from the previous socket', async () => {
    transport.establish('socket-2');

    // Model the production race: the old transport's promise is settling while
    // the new socket already needs its own registration acknowledgement.
    (controller as any).registeredSocketId = 'socket-1';
    let staleRegistration!: Promise<void>;
    staleRegistration = Promise.resolve().finally(() => {
      if ((controller as any).registrationPromise === staleRegistration) {
        (controller as any).registrationPromise = null;
      }
    });
    (controller as any).registrationPromise = staleRegistration;

    const ensuring = controller.ensureRegistered();
    await flushPromises();

    expect(transport.registerCallbacks).toHaveLength(1);
    transport.registerCallbacks[0]({ success: true });
    await expect(ensuring).resolves.toBeUndefined();
    expect((controller as any).registeredSocketId).toBe('socket-2');
  });

  it('restarts the full session on a new socket after disconnecting during join', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    transport.disconnect();
    transport.establish('socket-2');
    await flushPromises();
    transport.registerCallbacks[1]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(2);
    transport.joins[1].callback({ success: true, room: room('room-1') });

    await expect(joining).resolves.toMatchObject({ room: { id: 'room-1' } });
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      socketId: 'socket-2',
      sessionEpoch: 2,
    });
  });

  it.each(['register', 'join'])('settles a pending %s when reconnect never succeeds and can still resume', async stage => {
    vi.useFakeTimers();
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' }).catch(error => error);
    await flushPromises();
    if (stage === 'join') {
      transport.registerCallbacks[0]({ success: true });
      await flushPromises();
    }
    transport.disconnect();
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getSnapshot().phase).toBe('unavailable');
    expect(await joining).toMatchObject({ message: 'Timed out while connecting to server' });

    transport.establish('socket-2');
    await flushPromises();
    transport.registerCallbacks[1]({ success: true });
    await flushPromises();
    transport.joins.at(-1)!.callback({ success: true, room: room('room-1') });
    await flushPromises();
    expect(controller.isReady('room-1')).toBe(true);
  });

  it('limits re-registration to the remaining join attempts and allows retry', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' }).catch(error => error);
    await flushPromises();
    for (let attempt = 0; attempt < 3; attempt++) {
      transport.registerCallbacks[attempt]({ success: true });
      await flushPromises();
      transport.joins[attempt].callback({ success: false, code: 'NOT_REGISTERED', error: 'You are not registered' });
      await flushPromises();
    }
    expect(transport.registerCallbacks).toHaveLength(3);
    expect(controller.getSnapshot().phase).toBe('unavailable');
    expect(await joining).toMatchObject({ code: 'NOT_REGISTERED' });

    const retry = controller.ensureRoom('room-1');
    await flushPromises();
    transport.registerCallbacks[3]({ success: true });
    await flushPromises();
    transport.joins[3].callback({ success: true, room: room('room-1') });
    await expect(retry).resolves.toMatchObject({ room: { id: 'room-1' } });
  });

  it('keeps the current room joined when an older same-room acknowledgement arrives after a switch back', async () => {
    transport.establish('socket-1');
    const first = controller.selectRoom({ roomId: 'room-1' }).catch(error => error);
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    const second = controller.selectRoom({ roomId: 'room-2' }).catch(error => error);
    await flushPromises();
    const current = controller.selectRoom({ roomId: 'room-1' });
    await flushPromises();
    transport.joins[2].callback({ success: true, room: room('room-1') });
    await current;
    transport.joins[0].callback({ success: true, room: room('room-1') });
    transport.joins[1].callback({ success: true, room: room('room-2') });
    await flushPromises();
    expect(transport.leaves).toEqual(['room-2']);
    expect(await first).toBeInstanceOf(RoomSessionSupersededError);
    expect(await second).toBeInstanceOf(RoomSessionSupersededError);
  });

  it('keeps the active registration drive alive when a same-room resume arrives before its ack', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1', source: 'storage' });
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(1);

    const resumed = controller.resume('pageshow');
    expect(resumed).toBe(joining);

    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.registerCallbacks).toHaveLength(1);
    expect(transport.joins).toHaveLength(1);

    transport.joins[0].callback({ success: true, room: room('room-1') });
    await expect(Promise.all([joining, resumed])).resolves.toHaveLength(2);
    expect(transport.leaves).toHaveLength(0);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      roomId: 'room-1',
      sessionEpoch: 1,
      messageSyncRequestId: 1,
    });
  });

  it('accepts a pending join ack after a same-room resume without leaving the room', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1', source: 'storage' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    const resumed = controller.resume('visibility');
    expect(resumed).toBe(joining);

    transport.joins[0].callback({ success: true, room: room('room-1') });
    await expect(Promise.all([joining, resumed])).resolves.toHaveLength(2);
    expect(transport.joins).toHaveLength(1);
    expect(transport.leaves).toHaveLength(0);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      roomId: 'room-1',
      sessionEpoch: 1,
      messageSyncRequestId: 1,
    });
  });

  it('treats same-room navigation as navigation instead of a new session epoch', async () => {
    transport.establish('socket-1');
    const firstJoin = controller.selectRoom({ roomId: 'room-1', source: 'manual' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    transport.joins[0].callback({ success: true, room: room('room-1') });
    await firstJoin;

    const before = controller.getSnapshot();
    await expect(controller.selectRoom({ roomId: 'room-1', source: 'manual' })).resolves.toMatchObject({
      room: { id: 'room-1' },
    });

    expect(transport.registerCallbacks).toHaveLength(1);
    expect(transport.joins).toHaveLength(1);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      sessionEpoch: before.sessionEpoch,
      messageSyncRequestId: before.messageSyncRequestId,
    });
  });

  it('coalesces foreground signals into one message sync request without joining again', async () => {
    vi.useFakeTimers();
    transport.establish('socket-1');
    const firstJoin = controller.selectRoom({ roomId: 'room-1' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    transport.joins[0].callback({ success: true, room: room('room-1') });
    await firstJoin;

    const requestId = controller.getSnapshot().messageSyncRequestId;
    await controller.resume('pageshow');
    await controller.resume('visibility');
    await controller.resume('online');
    await vi.advanceTimersByTimeAsync(10);

    expect(controller.getSnapshot().messageSyncRequestId).toBe(requestId + 1);
    expect(transport.joins).toHaveLength(1);
  });

  it('ignores a superseded room result and lets the newer serialized join own readiness', async () => {
    transport.establish('socket-1');
    const joinA = controller.selectRoom({ roomId: 'room-a', password: 'a' });
    const joinAOutcome = joinA.catch(error => error);
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    const joinB = controller.selectRoom({ roomId: 'room-b', password: 'b' });
    await expect(joinAOutcome).resolves.toBeInstanceOf(RoomSessionSupersededError);
    await flushPromises();
    expect(transport.joins).toHaveLength(2);

    transport.joins[0].callback({ success: true, room: room('room-a') });
    await flushPromises();
    expect(controller.getSnapshot()).toMatchObject({ roomId: 'room-b' });
    expect(transport.leaves).toContain('room-a');

    transport.joins[1].callback({ success: true, room: room('room-b') });
    await expect(joinB).resolves.toMatchObject({ room: { id: 'room-b' } });
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      roomId: 'room-b',
      sessionEpoch: 2,
    });
  });

  it('retries a timed-out join within the same epoch and advances the message sync request only on ready', async () => {
    vi.useFakeTimers();
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(transport.joins).toHaveLength(2);
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'retrying',
      sessionEpoch: 1,
      messageSyncRequestId: 0,
    });

    transport.joins[1].callback({ success: true, room: room('room-1') });
    await expect(joining).resolves.toMatchObject({ room: { id: 'room-1' } });
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'ready',
      sessionEpoch: 1,
      messageSyncRequestId: 1,
    });
  });

  it('forgets a rejected password without reporting departure from a room never joined', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1', password: 'wrong' });
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    transport.joins[0].callback({ success: false, code: 'ROOM_PASSWORD_REQUIRED_OR_INCORRECT', error: 'Wrong password' });
    await expect(joining).rejects.toMatchObject({ code: 'ROOM_PASSWORD_REQUIRED_OR_INCORRECT' });
    controller.leaveRoom('room-1');
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', roomId: null });
    expect(transport.leaves).toEqual([]);
    await controller.resume('online');
    expect(transport.joins).toHaveLength(1);
  });

  it('cleans up a late successful join after leaving while it is pending', async () => {
    transport.establish('socket-1');
    const joining = controller.selectRoom({ roomId: 'room-1' });
    const joiningOutcome = joining.catch(error => error);
    await flushPromises();
    transport.registerCallbacks[0]({ success: true });
    await flushPromises();
    expect(transport.joins).toHaveLength(1);

    controller.leaveRoom('room-1');
    await expect(joiningOutcome).resolves.toBeInstanceOf(RoomSessionSupersededError);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', roomId: null, sessionEpoch: 2 });

    transport.joins[0].callback({ success: true, room: room('room-1') });
    await flushPromises();
    expect(transport.leaves.filter(roomId => roomId === 'room-1')).toHaveLength(2);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', roomId: null });
  });
});
