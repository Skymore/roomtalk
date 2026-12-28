import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { cancelPersonalAgentGoal } from '../services/personalAgentGoals';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import type { PersonalAgentGoal } from '../types';
import { createPostgresPool } from './postgresPool';
import { PostgresPool, PostgresStore } from './postgresStore';
import { CompositeRoomStore, PersonalAgentGoalConflictError } from './store';

const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (url && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(url).pathname.slice(1))) {
  throw Error('Goal cancellation requires a test database');
}
const logger = { info(){}, warn(){}, error(){}, debug(){} };

describe('personal goal cancellation', {skip: !url}, () => {
  let pool: PostgresPool, store: PostgresStore, owner: string, goal: PersonalAgentGoal, scheduler: PersonalAgentScheduler;
  const now = new Date().toISOString();
  const interrupted: string[] = [];
  const execution = { interruptTurn: async (id: string) => {
    // Cancellation must already be durable before contacting a runner.
    if ((await store.getRoomById(id))?.personalAgentTaskControl === 'cancelled') interrupted.push(id);
    return {success: true};
  } };
  before(async () => {
    pool = createPostgresPool(url!, logger as any);
    store = new PostgresStore(pool, logger as any);
    await store.initializeSchema();
    scheduler = new PersonalAgentScheduler(store as any, {resumeQueuedTurns: async () => {}}, logger as any, {
      selectedModel: {id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: ''},
    });
  });
  beforeEach(async () => {
    owner = randomUUID();
    interrupted.length = 0;
    await store.createPasswordAccountForClient({clientId: owner, accountId: owner, now});
    await store.ensurePersonalAgentProfile(owner);
    goal = await store.savePersonalAgentGoal({id: randomUUID(), clientId: owner, title: 'Trip', prompt: 'Plan a trip',
      schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, milestones: [], createdAt: now, updatedAt: now});
  });
  afterEach(async () => {
    await pool.query('DELETE FROM rooms WHERE creator_id=$1', [owner]);
    await pool.query('DELETE FROM accounts WHERE id=$1', [owner]);
  });
  after(async () => { await pool.end?.(); });

  const child = async (goalId = goal.id) =>
    (await scheduler.delegate(owner, {kind: 'plan', prompt: 'Plan a trip', goalId, input: {}})).room.id;
  const currentGoal = async () => (await store.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)!;
  const turn = async (roomId: string, status: 'complete' | 'running') => {
    const id = randomUUID();
    const [message] = await store.readMessagesByRoom(roomId);
    await store.deleteCodeAgentQueuedMessage(roomId, message.id);
    await store.upsertRoomAgentTurn({id, roomId, startedAt: now, updatedAt: now, status, assistantName: 'Agent', backend: 'codex-app-server'});
    return id;
  };
  const action = async (sourceRoomId: string, sourceTurnId: string, status: string) => {
    const id = randomUUID();
    await store.savePersonalGoogleRecord({id, clientId: owner, kind: 'action', updatedAt: now,
      data: {id, status, sourceRoomId, sourceTurnId, expiresAt: new Date(Date.now()+60000).toISOString()}});
    return async () => (await store.readPersonalGoogleRecords(owner, 'action', id))[0].data.status;
  };

  it('cancels pending work and removes only unstarted messages before interrupting the runner', async () => {
    const {room} = await scheduler.startGoal(goal);
    assert.ok(await store.claimNextCodeAgentQueuedMessage(room.id));
    const queued = await child(), paused = await child(), active = await child(), done = await child();
    await pool.query("UPDATE rooms SET personal_agent_task_control='paused' WHERE id=$1", [paused]);
    const turnId = await turn(active, 'running');
    await store.acquireCodeAgentRoomLease(active, turnId, 'goal-worker', new Date().toISOString(), 60000);
    const doneId = await turn(done, 'complete');
    // The runner releases its lease after the terminal message and milestone commit.
    assert.ok(await store.acquireCodeAgentRoomLease(done, doneId, 'finishing-worker', new Date().toISOString(), 60000));
    const other = await store.savePersonalAgentGoal({...goal, id: randomUUID(), lastRunRoomId: undefined});
    const unrelated = await child(other.id);
    goal = await currentGoal();
    const invalidated: string[] = [];
    const composite = new CompositeRoomStore(store, {} as any, {
      invalidateRoomMessagesCache: async (roomId: string) => { invalidated.push(roomId); },
    } as any);
    const stopped = await cancelPersonalAgentGoal(composite, goal, execution, goal.updatedAt);
    assert.deepEqual(invalidated.sort(), [room.id, queued, paused].sort());
    assert.equal(stopped.enabled, false);
    assert.deepEqual(interrupted, [active]);
    for (const id of [active, room.id, queued, paused]) {
      assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, 'cancelled');
      assert.equal((await store.readMessagesByRoom(id)).length, 0);
    }
    assert.equal((await store.getRoomById(done))?.personalAgentTaskControl, undefined);
    assert.equal((await store.readMessagesByRoom(unrelated)).length, 1);
    assert.equal((await store.readPersonalAgentGoals(owner)).find(item => item.id === goal.id)?.lastRun?.status, 'cancelled');
    assert.notEqual((await scheduler.startGoal(stopped)).room.id, room.id);
  });

  for (const remove of [false, true]) {
    it(`rejects stale ${remove ? 'deletion' : 'cancellation'} after a new plan and accepts a refreshed decision`, async () => {
      const active = await child(), review = await child();
      const running = await turn(active, 'running');
      assert.ok(await store.acquireCodeAgentRoomLease(active, running, 'other-app', new Date().toISOString(), 60000));
      const pending = await action(review, await turn(review, 'complete'), 'awaiting_review');
      const opened = await currentGoal();
      const queued = await child();
      const latest = await currentGoal();

      // The plan can commit before the API reads the goal or between that read and the transaction.
      for (const read of [latest, opened]) {
        await assert.rejects(cancelPersonalAgentGoal(store as any, read, execution, opened.updatedAt, remove), PersonalAgentGoalConflictError);
      }
      assert.deepEqual(await currentGoal(), latest);
      assert.deepEqual(interrupted, []);
      assert.equal(await pending(), 'awaiting_review');
      assert.equal((await store.getRoomById(queued))?.personalAgentTaskControl, undefined);
      assert.deepEqual((await store.readMessagesByRoom(queued)).map(item => item.codeAgentQueuedInput?.state), ['queued']);

      await cancelPersonalAgentGoal(store as any, latest, execution, latest.updatedAt, remove);
      assert.deepEqual(interrupted, [active]);
      assert.equal(await pending(), 'denied');
      assert.equal((await store.getRoomById(queued))?.personalAgentTaskControl, 'cancelled');
      assert.equal((await store.readMessagesByRoom(queued)).length, 0);
      assert.equal((await currentGoal())?.enabled, remove ? undefined : false);
    });

    it(`${remove ? 'deletes' : 'stops'} a goal without losing receipts or leaving a live question or approval`, async () => {
      const waiting = await child(), review = await child();
      const questionTurn = await turn(waiting, 'complete');
      await pool.query(`INSERT INTO personal_agent_input_requests(id,client_id,room_id,turn_id,question,fields)
        VALUES($1,$2,$3,$4,'Where?', '[]')`, [randomUUID(), owner, waiting, questionTurn]);
      const source = await turn(review, 'complete');
      const pending = await action(review, source, 'awaiting_review');
      const started = await action(review, source, 'executing');
      const sent = await action(review, source, 'succeeded');
      goal = await currentGoal();
      await cancelPersonalAgentGoal(store as any, goal, execution, goal.updatedAt, remove);
      assert.equal((await store.readPersonalAgentGoals(owner)).length, remove ? 0 : 1);
      assert.equal((await store.getRoomById(waiting))?.personalAgentTaskControl, 'cancelled');
      assert.equal((await store.getRoomById(review))?.personalAgentTaskControl, 'cancelled');
      assert.equal(await pending(), 'denied');
      assert.equal(await started(), 'executing');
      assert.equal(await sent(), 'succeeded');
      assert.equal((await store.readPersonalAgentInputRequests(owner, waiting)).length, 1);
    });
  }

  it('advances only the linked goal version for concurrent plans, even when its version is ahead of the clock', async () => {
    const other = await store.savePersonalAgentGoal({...goal, id: randomUUID()});
    await store.savePersonalAgentGoal({...goal, schedule: 'daily', milestones: [{id: 'first', title: 'Book', done: true}]}, goal.updatedAt);
    await scheduler.startGoal(await currentGoal());
    await pool.query("UPDATE personal_agent_goals SET updated_at=clock_timestamp()+INTERVAL '1 day' WHERE id=$1", [goal.id]);
    const opened = await currentGoal();
    await Promise.all([child(), child()]);
    const latest = await currentGoal();
    assert.equal(Date.parse(latest.updatedAt) - Date.parse(opened.updatedAt), 2);
    assert.deepEqual(latest, {...opened, updatedAt: latest.updatedAt});
    await scheduler.delegate(owner, {kind: 'plan', prompt: 'Unrelated plan', input: {}});
    assert.deepEqual(await currentGoal(), latest);
    assert.deepEqual((await store.readPersonalAgentGoals(owner)).find(item => item.id === other.id), other);
  });

  it('rolls back the version on a failed insert and never changes another account’s goal', async () => {
    const id = await child();
    const saved = await currentGoal();
    const task = (await store.readPersonalAgentTask(owner, id))!;
    const room = (await store.getRoomById(id))!;
    // Reuse the existing room id to fail after the goal row has been locked.
    await assert.rejects(store.startPersonalAgentTask(task, room, scheduler.createQueuedMessage(owner, id, task.prompt)), {code: '23505'});
    assert.deepEqual(await currentGoal(), saved);
    assert.equal((await store.readMessagesByRoom(id)).length, 1);
    const other = randomUUID();
    try {
      await store.createPasswordAccountForClient({clientId: other, accountId: other, now});
      await store.ensurePersonalAgentProfile(other);
      await assert.rejects(scheduler.delegate(other, {kind: 'plan', prompt: 'Unowned goal', goalId: goal.id, input: {}}), PersonalAgentGoalConflictError);
      assert.deepEqual(await currentGoal(), saved);
    } finally {
      await pool.query('DELETE FROM rooms WHERE creator_id=$1', [other]);
      await pool.query('DELETE FROM accounts WHERE id=$1', [other]);
    }
  });

  it('does not return a paused queue or an already finished turn for an explicit new run', async () => {
    const first = (await scheduler.startGoal(goal)).room;
    goal = (await store.readPersonalAgentGoals(owner))[0];
    const paused = await store.savePersonalAgentGoal({...goal, enabled: false}, goal.updatedAt);
    await store.controlPersonalAgentTask(owner, first.id, 'pause', scheduler.createQueuedMessage(owner, first.id, 'not queued'));
    const next = (await scheduler.startGoal(paused)).room;
    assert.notEqual(next.id, first.id);
    assert.equal((await store.getRoomById(first.id))?.personalAgentTaskControl, 'paused');
    assert.equal((await scheduler.startGoal(paused)).room.id, next.id);
    const done = await turn(next.id, 'complete');
    assert.ok(await store.acquireCodeAgentRoomLease(next.id, done, 'post-turn-cleanup', new Date().toISOString(), 60000));
    assert.equal((await store.readPersonalAgentGoals(owner))[0].lastRun?.status, 'complete');
    assert.notEqual((await scheduler.startGoal(paused)).room.id, next.id);
  });

  it('reports committed deletion when the runner belongs to a different App', async () => {
    const id = await child();
    goal = await currentGoal();
    const turnId = await turn(id, 'running');
    assert.ok(await store.acquireCodeAgentRoomLease(id, turnId, 'remote-app', new Date().toISOString(), 60000));
    let requested = false;
    await cancelPersonalAgentGoal(store as any, goal, {
      interruptTurn: async () => { requested = true; return {success: false, error: 'Not on this App'}; },
    }, goal.updatedAt, true);
    assert.ok(requested);
    assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, 'cancelled');
    assert.equal((await store.readPersonalAgentGoals(owner)).length, 0);
  });

  it('rejects obsolete decisions before changing any child', async () => {
    const id = await child();
    goal = await currentGoal();
    await store.savePersonalAgentGoal({...goal, title: 'Edited'}, goal.updatedAt);
    await assert.rejects(cancelPersonalAgentGoal(store as any, goal, execution, goal.updatedAt, true), PersonalAgentGoalConflictError);
    assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, undefined);
    assert.equal((await store.readMessagesByRoom(id)).length, 1);
    assert.equal((await store.readPersonalAgentGoals(owner))[0].title, 'Edited');
  });
});
