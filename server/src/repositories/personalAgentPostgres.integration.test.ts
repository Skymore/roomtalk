import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createPostgresPool } from './postgresPool';
import { POSTGRES_MIGRATIONS } from './postgresSchema';
import { PostgresPool, PostgresStore } from './postgresStore';
import { PersonalAgentGoal, Room } from '../types';
import { getRoomActor } from '../socket/roomAuthorization';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';

const databaseUrl = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (databaseUrl && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(databaseUrl).pathname.slice(1))) {
  throw new Error('Personal agent integration tests require a dedicated test/e2e database');
}
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const owner = `personal-test-${randomUUID()}`;
const now = '2026-10-05T12:00:00.000Z';
const model = { id: 'test', apiModel: 'test', provider: 'openai' as const, label: 'Test', description: 'Test' };

describe('personal agent PostgreSQL persistence', { skip: !databaseUrl }, () => {
  let pool: PostgresPool;
  let store: PostgresStore;
  before(async () => {
    pool = createPostgresPool(databaseUrl!, logger as any);
    store = new PostgresStore(pool, logger as any);
    await store.initializeSchema();
    await store.createPasswordAccountForClient({ clientId: owner, accountId: owner, now });
  });
  after(async () => {
    if (pool) {
      await pool.query('DELETE FROM rooms WHERE personal_agent_owner_id = $1', [owner]);
      await pool.query('DELETE FROM rooms WHERE creator_id = $1', [owner]);
      await pool.query('DELETE FROM accounts WHERE id = $1', [owner]);
      await pool.end?.();
    }
  });

  it('persists title eligibility and never overwrites a manual name with an automatic title', async () => {
    await store.ensurePersonalAgentProfile(owner);
    const room = await store.createPersonalAgentThread(owner, 'Side chat');
    assert.equal(room.personalAgentAutoTitle, true);
    assert.equal((await store.updatePersonalAgentThread(owner, room.id, { name: '十二月滑雪', autoTitle: true }))?.personalAgentAutoTitle, false);
    assert.equal(await store.updatePersonalAgentThread(owner, room.id, { name: 'Overwrite', autoTitle: true }), null);
    const pending = await store.createPersonalAgentThread(owner, 'Side chat');
    await store.updatePersonalAgentThread(owner, pending.id, { name: 'Side chat' });
    assert.equal(await store.updatePersonalAgentThread(owner, pending.id, { name: 'Overwrite', autoTitle: true }), null);
    const manual = await store.createPersonalAgentThread(owner, 'Manual title');
    assert.equal(manual.personalAgentAutoTitle, false);
    const events = await store.readRoomEvents(room.id, { afterSeq: 0 });
    assert.equal(events.events.filter(event => event.type === 'room.updated').at(-1)?.payload.room?.personalAgentAutoTitle, false);
    await pool.query('DELETE FROM rooms WHERE id = ANY($1::text[])', [[room.id, pending.id, manual.id]]);
  });

  it('creates one main room under concurrent initialization and captures private metadata in events', async () => {
    const [first, second] = await Promise.all([store.ensurePersonalAgentProfile(owner), store.ensurePersonalAgentProfile(owner)]);
    assert.equal(first.mainRoomId, second.mainRoomId);
    assert.equal((await store.readPersonalAgentRooms(owner)).filter(room => room.personalAgentThreadKind === 'main').length, 1);
    assert.deepEqual(await store.readRoomsByUser(owner), []);
    const events = await store.readRoomEvents(first.mainRoomId, { afterSeq: 0 });
    const room = events.events.find(event => event.type === 'room.updated')!.payload.room!;
    assert.equal(room.personalAgentOwnerId, owner);
    assert.equal(room.personalAgentThreadKind, 'main');
    const ordinaryRoom: Room = { id: randomUUID(), name: 'Ordinary room', description: '', creatorId: owner, createdAt: now };
    await store.saveRoom(ordinaryRoom);
    const ordinaryEvents = await pool.query<{ payload: { roomRow: Record<string, unknown> } }>(
      "SELECT payload FROM room_events WHERE room_id = $1 AND event_type = 'room.updated'", [ordinaryRoom.id],
    );
    assert.ok(ordinaryEvents.rows.length > 0);
    for (const event of ordinaryEvents.rows) {
      assert.equal(Object.prototype.hasOwnProperty.call(event.payload.roomRow, 'personal_agent_owner_id'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(event.payload.roomRow, 'personal_agent_thread_kind'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(event.payload.roomRow, 'personal_agent_goal_id'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(event.payload.roomRow, 'personal_agent_archived_at'), false);
    }
    const restarted = new PostgresStore(pool, logger as any);
    assert.equal((await restarted.getPersonalAgentProfile(owner))!.mainRoomId, first.mainRoomId);
  });

  it('backfills existing weekly schedules using their original local creation weekday', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE SCHEMA personal_goal_migration_test`);
      await client.query('SET LOCAL search_path TO personal_goal_migration_test');
      await client.query(`CREATE TABLE personal_agent_goals (
        id TEXT PRIMARY KEY, schedule TEXT CHECK (schedule IN ('manual', 'daily', 'weekly')),
        created_at TIMESTAMPTZ, timezone TEXT
      )`);
      await client.query(`INSERT INTO personal_agent_goals VALUES ('west', 'weekly', '2026-10-06T02:00:00Z', 'America/Los_Angeles'),
        ('east', 'weekly', '2026-10-06T02:00:00Z', 'Asia/Shanghai')`);
      await client.query(POSTGRES_MIGRATIONS.find(item => item.id === '0035_personal_agent_goal_schedules')!.sql);
      const result = await client.query('SELECT id, weekday FROM personal_agent_goals ORDER BY id');
      assert.deepEqual(result.rows, [{ id: 'east', weekday: 2 }, { id: 'west', weekday: 1 }]);
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  it('persists explicit weekdays and consumes a one-time schedule in the same queue transaction', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    const runAt = '2026-10-07T16:00:00.000Z';
    const goal: PersonalAgentGoal = { id: randomUUID(), clientId: owner, title: 'Once', prompt: 'Run once',
      schedule: 'once', time: '09:00', timezone: 'America/Los_Angeles', runAt, nextRunAt: runAt,
      enabled: true, createdAt: now, updatedAt: now };
    const saved = await store.savePersonalAgentGoal(goal);
    const weekly = await store.savePersonalAgentGoal({ ...goal, id: randomUUID(), title: 'Friday', schedule: 'weekly', weekday: 5, runAt: undefined });
    assert.equal((await store.readPersonalAgentGoals(owner)).find(item => item.id === weekly.id)!.weekday, 5);
    const main = (await store.getRoomById(profile.mainRoomId))!;
    const room = { ...main, id: randomUUID(), name: 'Old name', personalAgentThreadKind: 'task' as const };
    const message = { id: randomUUID(), clientId: owner, roomId: room.id, content: goal.prompt, timestamp: now,
      messageType: 'text' as const, codeAgentQueuedInput: { state: 'queued' as const, queuedAt: now, updatedAt: now, selectedModel: model } };
    // The owner renamed the goal and cleared its description after the scheduler read it.
    const edited = await store.savePersonalAgentGoal({ ...saved, title: 'Updated report', prompt: '' }, saved.updatedAt);
    const admission = await store.startPersonalAgentGoalRun({ clientId: owner, goalId: saved.id, room, message, expectedNextRunAt: runAt });
    assert.ok(admission); assert.equal(admission.goal.nextRunAt, undefined);
    assert.equal(admission.room.name, edited.title);
    assert.equal(admission.goal.prompt, '');
    assert.deepEqual((await store.readMessagesByRoom(room.id)).map(item => item.content), [edited.title]);
    const restarted = new PostgresStore(pool, logger as any);
    assert.equal((await restarted.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!.runAt, runAt);
    const secondRoom = { ...room, id: randomUUID() };
    assert.equal(await store.startPersonalAgentGoalRun({ clientId: owner, goalId: saved.id, room: secondRoom, message: { ...message, roomId: secondRoom.id }, expectedNextRunAt: runAt }), null);
    assert.equal((await store.readDuePersonalAgentGoals('2026-10-08T00:00:00Z')).some(item => item.id === goal.id), false);
    await store.deletePersonalAgentGoal(owner, saved.id);
    await assert.rejects(store.savePersonalAgentGoal(saved, saved.updatedAt));
    assert.equal((await store.readPersonalAgentGoals(owner)).some(item => item.id === saved.id), false);
  });

  it('persists milestone outcomes and derives queue and terminal status without completing the goal', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    const goal: PersonalAgentGoal = { id: randomUUID(), clientId: owner, title: 'Outcome', prompt: 'Prepare a plan',
      schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now,
      milestones: [{ id: randomUUID(), title: 'Confirm evidence', done: false }] };
    const saved = await store.savePersonalAgentGoal(goal);
    const main = (await store.getRoomById(profile.mainRoomId))!;
    const room = { ...main, id: randomUUID(), personalAgentThreadKind: 'task' as const };
    const message = { id: randomUUID(), clientId: owner, roomId: room.id, content: goal.prompt, timestamp: now,
      messageType: 'text' as const, codeAgentQueuedInput: { state: 'queued' as const, queuedAt: now, updatedAt: now, selectedModel: model } };
    const admission = (await store.startPersonalAgentGoalRun({ clientId: owner, goalId: saved.id, expectedUpdatedAt: saved.updatedAt, room, message }))!;
    assert.equal((await store.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!.lastRun!.status, 'queued');
    const otherRoom = { ...room, id: randomUUID() };
    const repeated = await store.startPersonalAgentGoalRun({ clientId: owner, goalId: saved.id, expectedUpdatedAt: saved.updatedAt, room: otherRoom, message: { ...message, id: randomUUID(), roomId: otherRoom.id } });
    assert.equal(repeated!.room.id, admission.room.id); assert.equal(await store.getRoomById(otherRoom.id), null);
    await store.deleteCodeAgentQueuedMessage(room.id, message.id, 'queued');
    const turnId = randomUUID();
    await store.upsertRoomAgentTurn({ id: turnId, roomId: room.id, status: 'complete', startedAt: now, completedAt: now,
      backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now });
    const current = (await new PostgresStore(pool, logger as any).readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!;
    assert.equal(current.lastRun!.status, 'complete'); assert.equal(current.completedAt, undefined);
    assert.deepEqual(current.milestones, goal.milestones); assert.equal(current.enabled, true);
    const done = await store.savePersonalAgentGoal({ ...current, enabled: false, nextRunAt: undefined, completedAt: now,
      milestones: current.milestones!.map(item => ({ ...item, done: true })) }, current.updatedAt);
    await assert.rejects(store.startPersonalAgentGoalRun({ clientId: owner, goalId: done.id, expectedUpdatedAt: done.updatedAt, room: otherRoom, message: { ...message, roomId: otherRoom.id } }));
    assert.equal(await store.deletePersonalAgentGoal(owner, done.id, saved.updatedAt), false);
    assert.equal(await store.deletePersonalAgentGoal(owner, done.id, done.updatedAt), true);
    assert.equal((await store.getRoomById(room.id))!.personalAgentGoalId, undefined);
    const events = await store.readRoomEvents(room.id, { afterSeq: 0 });
    assert.equal(events.events.filter(event => event.type === 'room.updated').at(-1)!.payload.room!.personalAgentGoalId, undefined);
  });

  it('blocks another user from joining, reading and saving the private room', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    assert.equal(await store.addRoomMember(profile.mainRoomId, 'other', 'member'), null);
    assert.equal(await getRoomActor(store as any, profile.mainRoomId, 'other'), null);
    assert.equal(await store.canReadRoomEvents(profile.mainRoomId, 'other'), false);
    assert.equal(await store.saveRoomForUser(profile.mainRoomId, 'other'), null);
    assert.equal(await store.transferRoomOwnership(profile.mainRoomId, 'other'), null);
  });

  it('uses compare-and-swap so concurrent personal memory updates cannot overwrite each other', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    const results = await Promise.all([
      store.updatePersonalAgentProfile(owner, { memory: 'First memory' }, profile.updatedAt),
      store.updatePersonalAgentProfile(owner, { memory: 'Second memory' }, profile.updatedAt),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.notEqual((await store.getPersonalAgentProfile(owner))!.updatedAt, profile.updatedAt);
  });

  it('keeps renamed and archived conversations durable without losing history, memory, or immutable events', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    const room = await store.createPersonalAgentThread(owner, 'Archive test');
    const note = await store.savePersonalAgentMemory({ id: randomUUID(), clientId: owner, kind: 'topic',
      title: 'Archive handoff', content: 'Keep this topic decision', source: 'Remembered in conversation',
      sourceRoomId: room.id, createdAt: now, updatedAt: now });
    await store.appendMessage({ id: randomUUID(), clientId: owner, roomId: room.id, content: 'Keep this history', timestamp: now, messageType: 'text' });
    assert.equal(await store.updatePersonalAgentThread('another-owner', room.id, { archived: true }), null);
    assert.equal(await store.updatePersonalAgentThread(owner, profile.mainRoomId, { archived: true }), null);
    const renamed = await store.updatePersonalAgentThread(owner, room.id, { name: '旅行计划' });
    assert.equal(renamed!.name, '旅行计划');
    const archived = await store.updatePersonalAgentThread(owner, room.id, { archived: true });
    assert.ok(archived!.personalAgentArchivedAt);
    const atArchive = await store.readRoomEvents(room.id, { afterSeq: 0 });
    assert.equal(atArchive.events.filter(event => event.type === 'room.updated').at(-1)!.payload.room!.personalAgentArchivedAt, archived!.personalAgentArchivedAt);
    const restarted = new PostgresStore(pool, logger as any);
    assert.equal((await restarted.readPersonalAgentRooms(owner)).find(item => item.id === room.id)!.personalAgentArchivedAt, archived!.personalAgentArchivedAt);
    // Runtime status updates must not resurrect an archived conversation.
    await store.saveRoom({ ...renamed!, codeAgentStatus: 'running' });
    assert.equal((await store.getRoomById(room.id))!.personalAgentArchivedAt, archived!.personalAgentArchivedAt);
    const restored = await restarted.updatePersonalAgentThread(owner, room.id, { archived: false });
    assert.equal(restored!.name, '旅行计划');
    assert.equal(restored!.personalAgentArchivedAt, undefined);
    assert.equal(restored!.codeAgentStatus, 'running');
    assert.equal((await restarted.readMessagesByRoom(room.id))[0].content, 'Keep this history');
    assert.equal((await restarted.getPersonalAgentProfile(owner))!.memory, profile.memory);
    assert.deepEqual((await restarted.readPersonalAgentMemories(owner, { query: 'Archive handoff' })).memories, [note]);
    await restarted.deletePersonalAgentMemory(owner, note!.id, note!.updatedAt);
    const eventsAfterRestore = await restarted.readRoomEvents(room.id, { afterSeq: 0 });
    assert.deepEqual(eventsAfterRestore.events.slice(0, atArchive.events.length), atArchive.events);
    assert.equal(eventsAfterRestore.events.filter(event => event.type === 'room.updated').at(-1)!.payload.room!.personalAgentArchivedAt, undefined);
  });

  it('shares searchable memory across conversations with owner isolation, pagination and versioned corrections', async () => {
    const profile = await store.ensurePersonalAgentProfile(owner);
    const thread = await store.createPersonalAgentThread(owner, 'Side conversation');
    assert.equal(thread.codeAgentMode, 'fullAccess');
    assert.equal((await store.getRoomById(profile.mainRoomId))!.codeAgentMode, 'fullAccess');
    const entry = await store.savePersonalAgentMemory({ id: randomUUID(), clientId: owner, kind: 'preference',
      title: '语言与计划', content: '用中文回答，预算为 100% 确认值', source: 'Remembered in conversation',
      sourceRoomId: thread.id, sourceTurnId: 'test-turn', createdAt: now, updatedAt: now });
    assert.ok(entry);
    assert.equal((await store.readPersonalAgentMemories(owner, { query: '中文' })).total, 1);
    assert.equal((await store.readPersonalAgentMemories(owner, { query: '100%' })).total, 1);
    assert.equal((await store.readPersonalAgentMemories(owner, { query: '100_' })).total, 0);
    assert.equal((await store.readPersonalAgentMemories('another-owner')).total, 0);
    assert.equal(await store.savePersonalAgentMemory({ ...entry, clientId: 'another-owner', content: 'Overwrite' }, entry.updatedAt), null);
    const concurrent = await Promise.all(['中文和英文', '中文和日文'].map(content => store.savePersonalAgentMemory({ ...entry, content }, entry.updatedAt)));
    assert.equal(concurrent.filter(Boolean).length, 1);
    assert.equal(await store.deletePersonalAgentMemory(owner, entry.id, entry.updatedAt), false);
    const current = (await new PostgresStore(pool, logger as any).readPersonalAgentMemories(owner, { limit: 1 })).memories[0];
    assert.equal(current.sourceRoomId, thread.id);
    assert.equal((await store.readPersonalAgentMemories(owner, { offset: 1 })).memories.length, 0);
    assert.equal(await store.deletePersonalAgentMemory('another-owner', current.id, current.updatedAt), false);
    assert.equal(await store.deletePersonalAgentMemory(owner, current.id, current.updatedAt), true);
    assert.equal((await store.readPersonalAgentMemories(owner)).total, 0);
  });

  it('atomically admits exactly one scheduled run with a durable prompt and survives process recreation', async () => {
    const goal: PersonalAgentGoal = {
      id: randomUUID(), clientId: owner, title: 'Daily report', prompt: 'Prepare the report',
      schedule: 'daily', time: '12:00', timezone: 'UTC', enabled: true,
      nextRunAt: now, createdAt: now, updatedAt: now,
    };
    const savedGoal = await store.savePersonalAgentGoal(goal);
    const createInput = () => {
      const room: Room = {
        id: randomUUID(), name: goal.title, description: '', creatorId: owner, createdAt: now,
        personalAgentOwnerId: owner, personalAgentThreadKind: 'task', personalAgentGoalId: goal.id,
      };
      return {
        clientId: owner, goalId: goal.id, room, expectedNextRunAt: now, nextRunAt: '2026-10-06T12:00:00.000Z',
        message: { id: randomUUID(), clientId: owner, roomId: room.id, content: goal.prompt, timestamp: now,
          messageType: 'text' as const, codeAgentQueuedInput: { state: 'queued' as const, queuedAt: now, updatedAt: now, selectedModel: model } },
      };
    };
    // An edit after the due scan keeps the same occurrence but changes the work.
    const edited = await store.savePersonalAgentGoal({ ...savedGoal, title: 'Updated report', prompt: 'Updated instructions' }, savedGoal.updatedAt);
    const results = await Promise.all([store.startPersonalAgentGoalRun(createInput()), store.startPersonalAgentGoalRun(createInput())]);
    assert.equal(results.filter(Boolean).length, 1);
    const admitted = results.find(Boolean)!;
    const restarted = new PostgresStore(pool, logger as any);
    assert.ok((await restarted.findRoomsWithQueuedCodeAgentMessages()).includes(admitted.room.id));
    const messages = await restarted.readMessagesByRoom(admitted.room.id);
    assert.equal(admitted.room.name, edited.title);
    assert.equal(messages.length, 1); assert.equal(messages[0].content, edited.prompt);
    assert.equal(messages[0].codeAgentQueuedInput!.state, 'queued');
    assert.equal(messages[0].position, 0);
    const events = await restarted.readRoomEvents(admitted.room.id, { afterSeq: 0 });
    assert.ok(events.events.some(event => event.payload.messages?.[0]?.id === messages[0].id));
    assert.equal((await restarted.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!.lastRunRoomId, admitted.room.id);
    assert.equal((await restarted.readDuePersonalAgentGoals(now)).some(item => item.id === goal.id), false);
    await assert.rejects(store.savePersonalAgentGoal({ ...edited, prompt: 'Stale edit' }, edited.updatedAt));
    assert.equal((await store.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!.nextRunAt, '2026-10-06T12:00:00.000Z');
  });

  it('rolls back task-room creation when queued prompt persistence fails', async () => {
    const goal: PersonalAgentGoal = {
      id: randomUUID(), clientId: owner, title: 'Rollback', prompt: 'Run it', schedule: 'manual',
      time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now,
    };
    const saved = await store.savePersonalAgentGoal(goal);
    const profile = await store.ensurePersonalAgentProfile(owner);
    const duplicateId = randomUUID();
    await store.appendMessage({ id: duplicateId, clientId: owner, roomId: profile.mainRoomId, content: 'Existing message', timestamp: now, messageType: 'text' });
    const room: Room = { id: randomUUID(), name: 'Rollback', description: '', creatorId: owner, personalAgentOwnerId: owner, createdAt: now };
    await assert.rejects(store.startPersonalAgentGoalRun({
      clientId: owner, goalId: goal.id, expectedUpdatedAt: saved.updatedAt, room,
      message: { id: duplicateId, clientId: owner, roomId: room.id, content: goal.prompt, timestamp: now,
        messageType: 'text', codeAgentQueuedInput: { state: 'queued', queuedAt: now, updatedAt: now, selectedModel: model } },
    }));
    assert.equal(await store.getRoomById(room.id), null);
    assert.equal((await store.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!.lastRunAt, undefined);
    assert.ok(await store.getRoomById(profile.mainRoomId));
  });
  it('prevents normalized duplicates and atomically merges current revisions, sources and topic links', async () => {
    const suffix = randomUUID();
    const source = await store.createPersonalAgentThread(owner, 'Research source');
    const make = (title: string, content: string) => ({ id: randomUUID(), clientId: owner, kind: 'topic' as const,
      title, content, source: 'Remembered in conversation', sourceRoomId: source.id, sourceTurnId: randomUUID(), createdAt: now, updatedAt: now });
    const competing = await Promise.allSettled([
      store.savePersonalAgentMemory(make(`Topic ${suffix}`, 'Earlier decision')),
      store.savePersonalAgentMemory(make(`  ＴＯＰＩＣ   ${suffix.toUpperCase()}  `, 'Different decision')),
    ]);
    assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
    const first = (competing.find(result => result.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof store.savePersonalAgentMemory>>>).value!;
    const duplicate = competing.find(result => result.status === 'rejected') as PromiseRejectedResult;
    assert.equal(duplicate.reason.existingMemory.id, first.id);
    const second = (await store.savePersonalAgentMemory(make(`Related ${suffix}`, 'Updated confirmed decision')))!;
    const linked = await store.createPersonalAgentThread(owner, 'Continue research', second.id);
    assert.equal(linked.personalAgentMemoryId, second.id);
    assert.equal((await store.readPersonalAgentMemories('another-owner', { id: first.id })).total, 0);
    await assert.rejects(store.createPersonalAgentThread('another-owner', 'Foreign topic', second.id), /unavailable/);
    const historical = await store.readRoomEvents(linked.id, { afterSeq: 0 });
    assert.equal(historical.events.find(event => event.type === 'room.updated')!.payload.room!.personalAgentMemoryId, second.id);
    const revised = (await store.savePersonalAgentMemory({ ...second, content: 'Newer decision', source: 'Edited by you', sourceRoomId: undefined, sourceTurnId: undefined }, second.updatedAt))!;
    const mergedDraft = { ...first, content: 'Confirmed decision with sources and next steps', source: 'Edited by you', sourceRoomId: undefined, sourceTurnId: undefined };
    assert.equal(await store.mergePersonalAgentMemories(mergedDraft, [{ id: first.id, updatedAt: first.updatedAt }, { id: second.id, updatedAt: second.updatedAt }]), null);
    assert.equal((await store.readPersonalAgentMemories(owner, { id: first.id })).memories[0].content, first.content);
    assert.equal((await store.readPersonalAgentMemories(owner, { id: second.id })).total, 1);
    const merged = (await store.mergePersonalAgentMemories(mergedDraft, [{ id: first.id, updatedAt: first.updatedAt }, { id: revised.id, updatedAt: revised.updatedAt }]))!;
    assert.equal(merged.id, first.id);
    assert.equal(merged.provenance!.filter(item => item.roomId === source.id).length, 2);
    assert.ok(merged.provenance!.some(item => item.label === 'Edited by you'));
    assert.equal((await store.readPersonalAgentMemories(owner, { id: second.id })).total, 0);
    assert.equal(await store.savePersonalAgentMemory(second, revised.updatedAt), null);
    assert.equal((await store.getRoomById(linked.id))!.personalAgentMemoryId, first.id);
    // An old workspace update must not restore a superseded topic link.
    await store.saveRoom({ ...linked, sandboxStatus: 'ready' });
    assert.equal((await store.getRoomById(linked.id))!.personalAgentMemoryId, first.id);
    const rebound = await store.readRoomEvents(linked.id, { afterSeq: 0 });
    assert.deepEqual(rebound.events.slice(0, historical.events.length), historical.events);
    assert.equal(rebound.events.filter(event => event.type === 'room.updated').at(-1)!.payload.room!.personalAgentMemoryId, first.id);
    assert.equal(await store.deletePersonalAgentMemory(owner, merged.id, merged.updatedAt), true);
    assert.equal((await store.getRoomById(linked.id))!.personalAgentMemoryId, undefined);
    const forgotten = await store.readRoomEvents(linked.id, { afterSeq: 0 });
    assert.equal(forgotten.events.filter(event => event.type === 'room.updated').at(-1)!.payload.room!.personalAgentMemoryId, undefined);
  });

  it('reads complete task turns and attachments while enforcing the selected question on older pages', async () => {
    await store.ensurePersonalAgentProfile(owner);
    const { id: roomId } = await store.createPersonalAgentThread(owner, 'Older pages');
    const tasks = new PersonalAgentTaskService(store as any);
    await pool.query(`INSERT INTO room_agent_turns(id, room_id, status, started_at, backend, assistant_name, updated_at)
      SELECT $1 || '-t' || n, $1, 'complete', now() + n * interval '1 minute', 'codex-app-server', 'Agent', now()
      FROM generate_series(1, 102) n`, [roomId]);
    await pool.query(`INSERT INTO room_messages(id, room_id, client_id, content, timestamp, message_type, turn_id, position)
      SELECT $1 || '-m' || n, $1, $2, 'Step ' || n, now(), 'ai', $1 || '-t' || n, n * 2 FROM generate_series(1, 102) n`, [roomId, owner]);
    await pool.query(`INSERT INTO room_messages(id, room_id, client_id, content, timestamp, message_type, turn_id, position)
      VALUES ($1 || '-photo', $1, $2, $1 || '-asset', now(), 'media', $1 || '-t2', 5),
             ($1 || '-anchor', $1, $2, 'Follow-up', now(), 'ai', $1 || '-t102', 205)`, [roomId, owner]);
    await pool.query(`INSERT INTO media_assets(id, room_id, message_id, object_key, kind, mime_type, byte_size, created_at)
      VALUES ($1 || '-asset', $1, $1 || '-photo', $1 || '/private', 'image', 'image/png', 14, now())`, [roomId]);
    await pool.query(`INSERT INTO personal_agent_input_requests(id, client_id, room_id, turn_id, question, fields, created_at, answered_at, answer)
      SELECT $1 || '-q' || n, $2, $1, $1 || '-t' || n, 'Ready?', '[]', now(), CASE WHEN n = 1 THEN now() END,
        CASE WHEN n = 1 THEN '{"text":"yes","fields":{}}'::jsonb END
      FROM generate_series(1, 102) n`, [roomId, owner]);
    // The saved answer falls outside the 100-row window occupied by unanswered
    // questions, of which only the latest turn's question is still actionable.
    const detail = await tasks.detail(owner, roomId);
    assert.deepEqual(detail.requests.map(row => row.id), [roomId + '-q102']);
    assert.ok('savedAnswerCount' in detail);
    assert.equal(detail.savedAnswerCount, 1);
    assert.equal((await tasks.answers(owner, roomId)).answers[0].answer.text, 'yes');
    const anchor = roomId + '-anchor';
    const page = await tasks.history(owner, roomId, anchor, roomId + '-q1');
    const full = await tasks.detail(owner, roomId, anchor, roomId + '-q1');
    assert.deepEqual(page, { messages: full.messages, hasMore: true });
    assert.equal(page.messages.length, 101);
    assert.equal(page.messages[0].id, roomId + '-m2');
    assert.equal(page.messages[1].mediaAsset?.id, roomId + '-asset');
    assert.equal(page.messages.at(-1)?.id, roomId + '-m101');
    const tail = () => tasks.history(owner, roomId, page.messages[0].id, roomId + '-q102');
    assert.deepEqual((await tail()).messages.map(row => row.id), [roomId + '-m1']);
    await assert.rejects(tasks.history('other', roomId, anchor), {statusCode:404});
    await assert.rejects(tasks.history(owner, roomId, anchor, roomId + '-q101'), {statusCode:404});
    await pool.query("UPDATE room_agent_turns SET status = 'cancelled' WHERE id = $1", [roomId + '-t102']);
    await assert.rejects(tail(), {statusCode:404});
    await pool.query("UPDATE rooms SET personal_agent_resumed_turn_id = $2 WHERE id = $1", [roomId, roomId + '-t102']);
    assert.equal((await tail()).hasMore, false);
    await pool.query('DELETE FROM room_messages WHERE id = $1', [anchor]);
    await assert.rejects(tasks.history(owner, roomId, anchor), {code:'PAGINATION_BOUNDARY_EXPIRED'});
  });

  it('pages saved answers by the exact answer time through ties and late replies', async () => {
    await store.ensurePersonalAgentProfile(owner);
    const {id} = await store.createPersonalAgentThread(owner, 'Saved answers');
    const tasks = new PersonalAgentTaskService(store as any);
    await pool.query(`INSERT INTO room_agent_turns(id, room_id, status, started_at, backend, assistant_name, updated_at)
      VALUES ($1, $1, 'complete', now(), 'codex-app-server', 'Agent', now())`, [id]);
    await pool.query(`INSERT INTO personal_agent_input_requests(id, client_id, room_id, turn_id, question, fields, created_at, answered_at, answer)
      SELECT $1 || '-' || lpad(n::text,3,'0'), $2, $1, $1, 'City?', '[]', now() + n * interval '1 second',
        CASE WHEN n > 0 THEN $3::timestamptz + CASE WHEN n = 1 THEN interval '1 microsecond' ELSE interval '0' END END,
        CASE WHEN n > 0 THEN '{"text":"Tokyo","fields":{}}'::jsonb END FROM generate_series(0,100) n`, [id, owner, now]);
    const detail = await tasks.detail(owner, id);
    assert.ok('savedAnswerCount' in detail);
    assert.equal(detail.savedAnswerCount, 100);
    assert.equal(detail.requests.filter(r => r.answeredAt).length, 99);
    assert.equal('savedAnswerCount' in detail.requests[0], false);
    assert.deepEqual(detail.requests.slice(0,3).map(row => row.id), [id+'-000', id+'-100', id+'-099']);
    const first = await tasks.answers(owner, id);
    assert.equal(first.total, 100);
    assert.equal(first.answers.length, 20);
    assert.deepEqual(first.answers[0], {id:id+'-001', question:'City?', answeredAt:now, answer:{text:'Tokyo', fields:{}}});
    const other = await store.createPersonalAgentThread(owner, 'Other task');
    await assert.rejects(tasks.answers(owner, id, id+'-000'), {statusCode:409});
    await assert.rejects(tasks.answers(owner, other.id, id+'-001'), {statusCode:409});
    await assert.rejects(tasks.answers('other', id, id+'-001'), {statusCode:404});

    await pool.query(`UPDATE personal_agent_input_requests SET answer='{"text":"Paris","fields":{}}',
      answered_at=$2::timestamptz + interval '2 microseconds' WHERE id=$1`, [id+'-000', now]);
    const refreshed = await tasks.detail(owner, id);
    assert.ok('savedAnswerCount' in refreshed);
    assert.equal(refreshed.savedAnswerCount, 101);
    assert.deepEqual(refreshed.requests.slice(0,20).map(row => row.id), first.answers.map(row => row.id));
    assert.equal((await tasks.answers(owner, id)).answers[0].id, id+'-000');
    const seen = first.answers.map(row => row.id);
    for (let i=1; i<=4; i++) {
      const page = await tasks.answers(owner, id, seen.at(-1));
      assert.equal(page.hasMore, i<4);
      seen.push(...page.answers.map(row => row.id));
    }
    assert.deepEqual(seen, [id+'-001', ...Array.from({length:99}, (_,i) => id+'-'+String(100-i).padStart(3,'0'))]);
    assert.deepEqual(await tasks.answers(owner, id, seen.at(-1)), {answers:[],total:101,hasMore:false});
    await pool.query('DELETE FROM personal_agent_input_requests WHERE id=$1', [seen[0]]);
    await assert.rejects(tasks.answers(owner, id, seen[0]), {statusCode:409});
  });

  it('pages newest task results across turns, timestamp ties and inserts without losing microseconds', async () => {
    await store.ensurePersonalAgentProfile(owner);
    const { id: roomId } = await store.createPersonalAgentThread(owner, 'Result history');
    const turns = [randomUUID(), randomUUID()];
    for (const [index, id] of turns.entries()) {
      const startedAt = new Date(Date.parse(now) + index * 1000).toISOString();
      await store.upsertRoomAgentTurn({ id, roomId, startedAt, updatedAt: startedAt,
        backend: 'codex-app-server', assistantName: 'Codex', status: 'complete' });
    }
    const insert = (first: number, last: number) => pool.query(`
      INSERT INTO personal_agent_results (id, client_id, room_id, turn_id, kind, title, summary, filename, mime_type, byte_size, object_key)
      SELECT $1 || '-' || lpad(n::text, 2, '0'), $2, $1, CASE WHEN n <= 50 THEN $3 ELSE $4 END,
        'plan', 'Route ' || n, '', 'route.md', 'text/markdown', 10, $1 || '/route/' || n
      FROM generate_series($5::int, $6::int) n`, [roomId, owner, ...turns, first, last]);
    const id = (n: number) => `${roomId}-${String(n).padStart(2, '0')}`;
    const read = (cursor: { beforeId?: string; afterId?: string } = {}) =>
      store.readPersonalAgentResultPage(owner, { roomId, limit: 10, ...cursor });
    await insert(1, 51);
    // The timestamp is generated by PostgreSQL. Force a real tie across a page
    // boundary, then give a lower id a later time within the same millisecond.
    await pool.query(`UPDATE personal_agent_results SET created_at = '2026-10-05 12:00:00.000001+00'::timestamptz
      + CASE id WHEN $2 THEN interval '1 microsecond' WHEN $3 THEN interval '2 microseconds' ELSE interval '0' END
      WHERE room_id = $1`, [roomId, id(11), id(51)]);
    const first = (await read())!;
    assert.equal(first.hasMore, true);
    assert.deepEqual(first.results.map(row => row.id), [51, 11, 50, 49, 48, 47, 46, 45, 44, 43].map(id));
    assert.equal(first.results[0].turnId, turns[1]);
    assert.deepEqual((await read({ beforeId: id(11) }))!.results.map(row => row.id), [50, 49, 48, 47, 46, 45, 44, 43, 42, 41].map(id));
    const tail = (await read({ beforeId: id(12) }))!;
    assert.equal(tail.hasMore, false);
    assert.deepEqual(tail.results.map(row => row.id), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(id));
    assert.deepEqual(await read({ afterId: id(51) }), { results: [], hasMore: false });
    assert.deepEqual(await read({ beforeId: id(1) }), { results: [], hasMore: false });
    await insert(52, 63);
    await pool.query(`UPDATE personal_agent_results SET created_at = '2026-10-05 12:00:01+00'
      WHERE room_id = $1 AND id >= $2`, [roomId, id(52)]);
    const added = (await read({ afterId: id(51) }))!;
    assert.equal(added.hasMore, true);
    assert.deepEqual(added.results.map(row => row.id), [61, 60, 59, 58, 57, 56, 55, 54, 53, 52].map(id));
    const last = (await read({ afterId: added.results[0].id }))!;
    assert.equal(last.hasMore, false);
    assert.deepEqual(last.results.map(row => row.id), [id(63), id(62)]);
    assert.equal((await read({ beforeId: id(43) }))!.results[0].id, id(42));
    assert.equal(await read({ afterId: 'missing' }), null);
    assert.deepEqual(await store.readPersonalAgentResultPage('other', { roomId, limit: 10 }), { results: [], hasMore: false });
    assert.equal(await store.readPersonalAgentResultPage('other', { roomId, limit: 10, beforeId: id(51) }), null);
    assert.equal(await store.readPersonalAgentResultPage(owner, { roomId: 'other', limit: 10, afterId: id(51) }), null);
    const old = await store.readPersonalAgentResults(owner, { roomId, turnId: turns[0] });
    assert.equal(old.total, 50);
    assert.equal(old.results[0].id, id(1));
  });

  it('persists result sources across restart and enforces live owned turns before saving', async () => {
    const sourceRoom = await store.createPersonalAgentThread(owner, 'Document result');
    const turnId = randomUUID(), startedAt = new Date().toISOString();
    const turn = { id: turnId, roomId: sourceRoom.id, status: 'running' as const, startedAt,
      backend: 'codex-app-server' as const, assistantName: 'Codex', updatedAt: startedAt };
    await store.upsertRoomAgentTurn(turn);
    const lease = (await store.acquireCodeAgentRoomLease(sourceRoom.id, turnId, 'result-test', startedAt, 60000))!;
    const result = { id: randomUUID(), clientId: owner, roomId: sourceRoom.id, turnId, kind: 'plan' as const,
      title: 'Reusable plan', summary: 'Confirmed next steps', filename: 'plan.md', mimeType: 'text/markdown', byteSize: 32,
      objectKey: `personal-agent-results/${sourceRoom.id}/fixture`, createdAt: startedAt };
    assert.ok(await store.savePersonalAgentResult(result));
    const restarted = new PostgresStore(pool, logger as any);
    const found = await restarted.readPersonalAgentResults(owner, { roomId: sourceRoom.id, turnId });
    assert.equal(found.total, 1); assert.equal(found.results[0].objectKey, result.objectKey);
    assert.equal(found.results[0].turnId, turnId);
    await store.updatePersonalAgentThread(owner, sourceRoom.id, { archived: true });
    assert.equal((await restarted.readPersonalAgentResults(owner, { id: result.id })).total, 1);
    assert.equal((await restarted.readPersonalAgentResults('other', { id: result.id })).total, 0);
    assert.equal(await store.savePersonalAgentResult({ ...result, id: randomUUID(), clientId: 'other' }), null);
    await store.releaseCodeAgentRoomLease(sourceRoom.id, turnId, 'result-test', lease.fence);
    assert.equal(await store.savePersonalAgentResult({ ...result, id: randomUUID() }), null);
    await store.upsertRoomAgentTurn({ ...turn, status: 'complete', completedAt: new Date().toISOString() });
    assert.equal((await restarted.readPersonalAgentResults(owner, { id: result.id })).total, 1);
    const removed: string[] = [];
    const cleanupStore = new PostgresStore(pool, logger as any, { async deleteMediaObject(key: string) { removed.push(key); } } as any);
    assert.equal(await cleanupStore.deleteRoom(sourceRoom.id, 'other'), false);
    assert.equal(removed.length, 0);
    assert.equal(await cleanupStore.deleteRoom(sourceRoom.id, owner), true);
    assert.ok(removed.includes(result.objectKey));
    assert.equal((await restarted.readPersonalAgentResults(owner, { id: result.id })).total, 0);
  });

  it('clears result records and objects when their source history is deliberately cleared', async () => {
    const sourceRoom = await store.createPersonalAgentThread(owner, 'Clear result history');
    const turnId = randomUUID(), startedAt = new Date().toISOString();
    await store.upsertRoomAgentTurn({ id: turnId, roomId: sourceRoom.id, status: 'running', startedAt,
      backend: 'codex-app-server', assistantName: 'Codex', updatedAt: startedAt });
    const lease = (await store.acquireCodeAgentRoomLease(sourceRoom.id, turnId, 'clear-result-test', startedAt, 60000))!;
    const objectKey = `personal-agent-results/${sourceRoom.id}/clear-fixture`;
    const saved = (await store.savePersonalAgentResult({ id: randomUUID(), clientId: owner, roomId: sourceRoom.id, turnId,
      kind: 'document', title: 'Clear document', summary: '', filename: 'report.pdf', mimeType: 'application/pdf',
      byteSize: 20, objectKey, createdAt: startedAt }))!;
    assert.ok(saved);
    await store.releaseCodeAgentRoomLease(sourceRoom.id, turnId, 'clear-result-test', lease.fence);
    const removed: string[] = [];
    const cleanupStore = new PostgresStore(pool, logger as any, { async deleteMediaObject(key: string) { removed.push(key); } } as any);
    await cleanupStore.clearRoomMessages(sourceRoom.id);
    assert.equal((await cleanupStore.readPersonalAgentResults(owner, { id: saved.id })).total, 0);
    assert.ok(removed.includes(objectKey));
  });

  it('fences browser observations, protects login profiles and keeps visits immutable across restart', async () => {
    const room = await store.createPersonalAgentThread(owner, 'Browser provenance');
    const turnId = randomUUID(), startedAt = new Date().toISOString();
    await store.upsertRoomAgentTurn({ id: turnId, roomId: room.id, status: 'running', startedAt, backend: 'codex-app-server', assistantName: 'Codex', updatedAt: startedAt });
    const lease = (await store.acquireCodeAgentRoomLease(room.id, turnId, 'browser-test', startedAt, 60000))!;
    const session = { id: randomUUID(), clientId: owner, roomId: room.id, url: 'https://example.org/first', title: 'First page', encryptedState: 'encrypted-profile-fixture', updatedAt: startedAt };
    const visit = { id: randomUUID(), clientId: owner, roomId: room.id, turnId, url: session.url, title: session.title, objectKey: `personal-agent-browser/${room.id}/first.jpg`, createdAt: startedAt };
    assert.equal(await store.savePersonalAgentBrowser(session, turnId, visit), true);
    const restarted = new PostgresStore(pool, logger as any);
    assert.equal((await restarted.getPersonalAgentBrowserSession(owner, room.id))!.encryptedState, session.encryptedState);
    assert.equal(await restarted.getPersonalAgentBrowserSession('other', room.id), null);
    assert.equal((await restarted.readPersonalAgentBrowserObservations('other', { roomId: room.id })).total, 0);
    assert.equal(await store.savePersonalAgentBrowser({ ...session, clientId: 'other' }, turnId, { ...visit, id: randomUUID() }), false);
    assert.equal(await store.savePersonalAgentBrowser(session, 'old-turn', { ...visit, id: randomUUID() }), false);
    assert.equal(await store.savePersonalAgentBrowser({ ...session, url: 'https://example.org/second' }, turnId), true);
    assert.equal((await restarted.readPersonalAgentBrowserObservations(owner, { id: visit.id })).observations[0].url, 'https://example.org/first');
    await store.updatePersonalAgentThread(owner, room.id, { archived: true });
    assert.equal((await restarted.readPersonalAgentBrowserObservations(owner, { roomId: room.id })).total, 1);
    await store.releaseCodeAgentRoomLease(room.id, turnId, 'browser-test', lease.fence);
    assert.equal(await store.savePersonalAgentBrowser(session, turnId, { ...visit, id: randomUUID() }), false);
    const removed: string[] = [];
    const cleanup = new PostgresStore(pool, logger as any, { deleteMediaObject: async (key: string) => { removed.push(key); } } as any);
    await cleanup.clearRoomMessages(room.id);
    assert.equal(await cleanup.getPersonalAgentBrowserSession(owner, room.id), null);
    assert.equal((await cleanup.readPersonalAgentBrowserObservations(owner, { roomId: room.id })).total, 0);
    assert.ok(removed.includes(visit.objectKey));
  });

  it('uses the existing durable room lease to exclude agent and user browser writes', async () => {
    const room = await store.createPersonalAgentThread(owner, 'Browser control');
    const controlId = `browser-control:${randomUUID()}`, startedAt = new Date().toISOString();
    const control = (await store.acquireCodeAgentRoomLease(room.id, controlId, 'manual-browser', startedAt, 90000))!;
    assert.equal(await store.acquireCodeAgentRoomLease(room.id, randomUUID(), 'agent', startedAt, 60000), null);
    assert.equal(await store.renewCodeAgentRoomLease(room.id, controlId, 'other', startedAt, 90000, control.fence), null);
    const session = { id: randomUUID(), clientId: owner, roomId: room.id, url: 'https://example.org/manual', title: 'Manual page', encryptedState: 'encrypted-state', updatedAt: startedAt };
    assert.equal(await store.savePersonalAgentBrowser(session, controlId), true);
    assert.ok(await store.renewCodeAgentRoomLease(room.id, controlId, 'manual-browser', startedAt, 90000, control.fence));
    assert.equal(await store.releaseCodeAgentRoomLease(room.id, controlId, 'manual-browser', control.fence), true);
    assert.equal(await store.savePersonalAgentBrowser(session, controlId), false);
    assert.ok(await store.acquireCodeAgentRoomLease(room.id, randomUUID(), 'agent', startedAt, 60000));
    await store.deleteRoom(room.id, owner);
    assert.equal(await store.getPersonalAgentBrowserSession(owner, room.id), null);
  });

});
