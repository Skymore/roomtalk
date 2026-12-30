import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { cancelPersonalAgentGoal } from '../services/personalAgentGoals';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import type { PersonalAgentGoal } from '../types';
import { createPostgresPool } from './postgresPool';
import { PostgresPool, PostgresStore } from './postgresStore';
import { CompositeRoomStore, PersonalAgentGoalConflictError, type RealtimeRoomStore } from './store';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';

const url = isolatedPostgresTestUrl();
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
  const action = async (sourceRoomId: string, sourceTurnId: string, status: string, expiresAt = new Date(Date.now()+60000).toISOString()) => {
    const id = randomUUID();
    await store.savePersonalGoogleRecord({id, clientId: owner, kind: 'action', updatedAt: now,
      data: {id, status, sourceRoomId, sourceTurnId, expiresAt}});
    return async () => (await store.readPersonalGoogleRecords(owner, 'action', id))[0].data.status;
  };

  it('pauses only unfinished work, preserves queues and receipts and signals once for the goal', async () => {
    const queued = await child(), starting = await child(), active = await child(), done = await child();
    const waiting = await child(), review = await child(), failed = await child(), expired = await child();
    const other = await child((await store.savePersonalAgentGoal({ ...goal, id: randomUUID() })).id);
    assert.ok(await store.claimNextCodeAgentQueuedMessage(starting));
    const turnId = await turn(active, 'running');
    assert.ok(await store.acquireCodeAgentRoomLease(active, turnId, 'worker', new Date().toISOString(), 60000));
    const held = await child();
    assert.ok(await store.acquireCodeAgentRoomLease(held, await turn(held, 'running'), 'paused', new Date().toISOString(), 60000));
    await store.controlPersonalAgentTask(owner, held, 'pause', scheduler.createQueuedMessage(owner, held, ''));
    const heldHead = await store.readRoomEventHead(held);
    assert.ok(await store.acquireCodeAgentRoomLease(expired, await turn(expired, 'running'), 'stale', new Date(0).toISOString(), 1000));
    assert.ok(await store.acquireCodeAgentRoomLease(done, await turn(done, 'complete'), 'cleanup', new Date().toISOString(), 60000));
    const question = await turn(waiting, 'complete');
    await pool.query(`INSERT INTO personal_agent_input_requests(id,client_id,room_id,turn_id,question,fields)
      VALUES ($1,$2,$3,$4,'Where?', '[]')`, [randomUUID(),owner,waiting,question]);
    const source = await turn(review, 'complete');
    const statuses = await Promise.all(['awaiting_review','executing','succeeded'].map(status => action(review, source, status)));
    await action(failed, await turn(failed, 'complete'), 'denied');
    const signals: string[] = [];
    const app = new CompositeRoomStore(store, {} as RealtimeRoomStore, undefined, id => signals.push(id));
    const latest = await currentGoal();
    const update = { ...latest, title: 'Updated', enabled: false, prompt: 'New prompt', category: 'Travel',
      schedule: 'weekly' as const, weekday: 3, time: '10:15', milestones: [{ id: 'step', title: 'Train', done: true }] };
    const result = await app.pausePersonalAgentGoal(update, latest.updatedAt);
    assert.deepEqual(result.goal, { ...update, updatedAt: result.goal.updatedAt });
    assert.ok(result.goal.updatedAt > latest.updatedAt);
    assert.deepEqual(result.runningTurns, [{ roomId: active, turnId }]);
    assert.deepEqual(signals, [owner]);
    assert.equal(await store.readRoomEventHead(held), heldHead);
    for (const id of [queued, starting, active, expired, waiting, review]) {
      assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, 'paused');
    }
    for (const id of [done, failed, other]) assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, undefined);
    assert.equal((await store.readMessagesByRoom(queued))[0].codeAgentQueuedInput?.state, 'queued');
    assert.equal((await store.readMessagesByRoom(starting))[0].codeAgentQueuedInput?.state, 'starting');
    assert.equal(await store.claimNextCodeAgentQueuedMessage(queued), null);
    assert.equal((await store.readPersonalAgentInputRequests(owner, waiting))[0].question, 'Where?');
    assert.deepEqual(await Promise.all(statuses.map(read => read())), ['awaiting_review','executing','succeeded']);
  });

  for (const scope of ['task', 'goal']) {
    it('does not pause failed mixed reviews before or after the expiry sweep for a ' + scope, async () => {
      const app = new CompositeRoomStore(store, {} as RealtimeRoomStore);
      const service = new PersonalAgentTaskService(app);
      const failed = await child(), active = await child();
      const source = await turn(failed, 'complete'), executing = await turn(active, 'complete');
      const past = new Date(Date.now()-60000).toISOString();
      await action(failed, source, scope === 'goal' ? 'denied' : 'outcome_unknown');
      const expired = await action(failed, source, 'awaiting_review', past);
      await action(active, executing, 'denied');
      await action(active, executing, 'executing', past);
      for (const expected of ['awaiting_review', 'expired']) {
        assert.equal(await expired(), expected);
        assert.equal((await service.detail(owner, failed)).room.personalAgentTaskStatus, 'error');
        assert.equal((await store.readPersonalAgentRooms(owner)).find(room => room.id === failed)?.personalAgentTaskStatus, 'error');
        if (scope === 'goal') {
          const latest = await currentGoal();
          const { goal: paused } = await app.pausePersonalAgentGoal({ ...latest, enabled: false }, latest.updatedAt);
          await store.savePersonalAgentGoal({ ...paused, enabled: true }, paused.updatedAt);
        } else {
          for (const id of [failed, active]) await app.controlPersonalAgentTask(owner, id, 'pause', scheduler.createQueuedMessage(owner, id, ''));
        }
        assert.equal((await store.getRoomById(failed))?.personalAgentTaskControl, undefined);
        assert.equal((await store.getRoomById(active))?.personalAgentTaskControl, 'paused');
        await store.readReadyPersonalAgentRounds();
      }
    });
  }

  it('records a late receipt while paused and continues once after the task resumes', async () => {
    const roomId = await child();
    const status = await action(roomId, await turn(roomId, 'complete'), 'executing');
    const [pending] = await store.readPersonalGoogleRecords(owner, 'action');
    const latest = await currentGoal();
    await store.pausePersonalAgentGoal({ ...latest, enabled: false }, latest.updatedAt);
    assert.ok(await store.savePersonalGoogleRecord({
      ...pending, data: { ...pending.data, status: 'succeeded', result: 'Sent' },
    }, pending.updatedAt));
    await scheduler.tick();
    assert.equal(await status(), 'succeeded');
    assert.deepEqual(await store.readMessagesByRoom(roomId), []);
    await store.controlPersonalAgentTask(owner, roomId, 'resume', scheduler.createQueuedMessage(owner, roomId, ''));
    await scheduler.tick();
    await scheduler.tick();
    const messages = await store.readMessagesByRoom(roomId);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].content.includes(pending.id));
  });

  it('rejects a pause racing another app’s new plan and leaves work admitted after pause runnable', async () => {
    const old = await child(), opened = await currentGoal();
    const peerPool = createPostgresPool(url!, logger as any);
    const signals: string[] = [];
    const peer = new CompositeRoomStore(new PostgresStore(peerPool, logger as any), {} as RealtimeRoomStore, undefined, id => signals.push(id));
    const pause = (value: PersonalAgentGoal) => peer.pausePersonalAgentGoal({ ...value, enabled: false }, value.updatedAt);
    const lock = await pool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [old]);
      const conflict = assert.rejects(pause(opened), PersonalAgentGoalConflictError);
      const added = await child();
      await lock.query('COMMIT');
      await conflict;
      assert.deepEqual(signals, []);
      for (const id of [old, added]) assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, undefined);
      const refreshed = await currentGoal();
      assert.equal(refreshed.enabled, true);
      await pause(refreshed);
      const manual = await child();
      await assert.rejects(pause(refreshed), PersonalAgentGoalConflictError);
      assert.deepEqual(signals, [owner]);
      assert.ok(await store.claimNextCodeAgentQueuedMessage(manual));
      for (const id of [old, added]) assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, 'paused');
    } finally { await lock.query('ROLLBACK'); lock.release(); await peerPool.end?.(); }
  });

  it('rolls back a failed child pause without notifying the owner', async () => {
    const roomId = await child(), current = await currentGoal(), signals: string[] = [];
    const app = new CompositeRoomStore(store, {} as RealtimeRoomStore, undefined, id => signals.push(id));
    await pool.query("ALTER TABLE rooms ADD CONSTRAINT reject_pause CHECK (personal_agent_task_control <> 'paused') NOT VALID");
    try {
      await assert.rejects(app.pausePersonalAgentGoal({ ...current, enabled: false }, current.updatedAt), { code: '23514' });
    } finally { await pool.query('ALTER TABLE rooms DROP CONSTRAINT reject_pause'); }
    assert.deepEqual(await currentGoal(), current);
    assert.deepEqual(signals, []);
    assert.ok(await store.claimNextCodeAgentQueuedMessage(roomId));
  });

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

  it('filters unavailable main rooms before limiting the due goals', async () => {
    const other = randomUUID();
    const at = (offset: number) => new Date(Date.parse(now) + offset * 60000).toISOString();
    const schedule = (clientId: string, offset: number, enabled = true) => store.savePersonalAgentGoal({
      ...goal, id: randomUUID(), clientId, schedule: 'once', runAt: at(offset), nextRunAt: at(offset), enabled,
    });
    const due = async (limit?: number) => (await store.readDuePersonalAgentGoals(at(4), limit)).map(item => item.id);
    try {
      await store.createPasswordAccountForClient({ clientId: other, accountId: other, now });
      const peer = await store.ensurePersonalAgentProfile(other);
      const first = await schedule(owner, 1);
      const later = await schedule(other, 4), earlier = await schedule(other, 2);
      await schedule(other, 5);
      await schedule(other, 0, false);

      const main = (await store.getPersonalAgentProfile(owner))!.mainRoomId;
      assert.equal(await store.deleteRoom(main, owner), true);
      assert.deepEqual(await due(1), [earlier.id]);
      assert.deepEqual(await due(), [earlier.id, later.id]);
      assert.equal((await store.getPersonalAgentProfile(owner))!.mainRoomId, '');
      await store.ensurePersonalAgentProfile(owner);
      assert.deepEqual(await due(), [first.id, earlier.id, later.id]);
      await pool.query('UPDATE personal_agent_profiles SET main_room_id=$2 WHERE client_id=$1', [owner, peer.mainRoomId]);
      assert.deepEqual(await due(1), [earlier.id]);
    } finally {
      await pool.query('DELETE FROM rooms WHERE creator_id=$1', [other]);
      await pool.query('DELETE FROM accounts WHERE id=$1', [other]);
    }
  });

  it('rejects an outdated manual run without consuming a changed occurrence or waking the queue', async () => {
    const runAt = '2027-01-10T09:00:00.000Z', moved = '2027-01-11T12:00:00.000Z';
    const opened = await store.savePersonalAgentGoal({ ...goal, schedule: 'once', runAt, nextRunAt: runAt }, goal.updatedAt);
    const peer = new PostgresStore(pool, logger as any);
    let wakes = 0;
    const client = new PersonalAgentScheduler(new CompositeRoomStore(store, {} as RealtimeRoomStore),
      { resumeQueuedTurns: async () => { wakes++; } }, logger as any, {
        selectedModel: {id:'test', apiModel:'test', provider:'openai', label:'Test', description:''},
      });
    const changed = await peer.savePersonalAgentGoal({ ...opened, runAt:moved, nextRunAt:moved }, opened.updatedAt);
    await assert.rejects(client.startGoal(opened), PersonalAgentGoalConflictError);
    assert.deepEqual(await currentGoal(), changed);
    const paused = await peer.pausePersonalAgentGoal({ ...changed, enabled:false, nextRunAt:undefined }, changed.updatedAt);
    await assert.rejects(client.startGoal(changed), PersonalAgentGoalConflictError);
    const stopped = await cancelPersonalAgentGoal(peer as any, paused.goal, execution, paused.goal.updatedAt);
    await assert.rejects(client.startGoal(paused.goal), PersonalAgentGoalConflictError);
    await cancelPersonalAgentGoal(peer as any, stopped, execution, stopped.updatedAt, true);
    await assert.rejects(client.startGoal(stopped), PersonalAgentGoalConflictError);
    assert.equal(wakes, 0);
    assert.equal((await store.readPersonalAgentRooms(owner)).length, 1);
    assert.equal((await pool.query('SELECT id FROM room_messages WHERE client_id=$1', [owner])).rows.length, 0);
  });

  it('admits one plan for the displayed version and none after the goal changes', async () => {
    const app = new CompositeRoomStore(store, {} as RealtimeRoomStore);
    let wakes = 0;
    const client = new PersonalAgentScheduler(app, {resumeQueuedTurns:async()=>{ wakes++; }}, logger as any, {
      selectedModel:{id:'test',apiModel:'test',provider:'openai',label:'Test',description:''},
    });
    const tasks = new PersonalAgentTaskService(app,{
      create:()=>assert.fail('no continuation'), wake:async()=>{}, delegate:(id,input)=>client.delegate(id,input),
    });
    const plan = (shown:PersonalAgentGoal) => tasks.delegate(owner, {
      kind:'plan', prompt:shown.prompt, goalId:shown.id, expectedGoalUpdatedAt:shown.updatedAt,
    });
    const changed = await store.savePersonalAgentGoal({...goal,prompt:'New destination'}, goal.updatedAt);
    await assert.rejects(plan(goal), PersonalAgentGoalConflictError);
    const {goal:paused} = await store.pausePersonalAgentGoal({...changed,enabled:false}, changed.updatedAt);
    await assert.rejects(plan(changed), PersonalAgentGoalConflictError);
    assert.deepEqual(await currentGoal(),paused);
    assert.equal(wakes,0);

    const results = await Promise.allSettled([plan(paused),plan(paused)]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.ok(results.some(result=>result.status==='rejected' && result.reason instanceof PersonalAgentGoalConflictError));
    await assert.rejects(cancelPersonalAgentGoal(app,paused,execution,paused.updatedAt), PersonalAgentGoalConflictError);
    const fresh = await currentGoal();
    const done = await store.savePersonalAgentGoal({...fresh,completedAt:now},fresh.updatedAt);
    await assert.rejects(plan(done), PersonalAgentGoalConflictError);
    assert.deepEqual(await currentGoal(),done);
    assert.equal(wakes,1);
    const children = (await store.readPersonalAgentRooms(owner)).filter(room=>room.personalAgentGoalId===goal.id);
    assert.equal(children.length,1);
    assert.deepEqual((await store.readPersonalAgentTask(owner,children[0].id))!.input,{});
    assert.equal((await store.readMessagesByRoom(children[0].id)).length,1);
  });

  it('checks a legacy delegation against the goal read before document preparation', async () => {
    const app = new CompositeRoomStore(store, {} as RealtimeRoomStore);
    let cancelled: PersonalAgentGoal | undefined;
    const tasks = new PersonalAgentTaskService(app,{
      create:()=>assert.fail('no continuation'), wake:async()=>{}, delegate:(id,input)=>scheduler.delegate(id,input),
      google:{message:async()=>{
        cancelled = await cancelPersonalAgentGoal(app,goal,execution,goal.updatedAt);
        return {mail:{attachments:[{filename:'form.pdf'}]}} as any;
      }},
    });
    await assert.rejects(tasks.delegate(owner,{
      kind:'document',prompt:'Read form',goalId:goal.id,input:{messageId:'synthetic'},
    }),PersonalAgentGoalConflictError);
    assert.deepEqual(await currentGoal(),cancelled);
    assert.equal((await store.readPersonalAgentRooms(owner)).length,1);
    assert.equal((await pool.query('SELECT id FROM room_messages WHERE client_id=$1',[owner])).rows.length,0);
  });

  it('reuses one queued or active task when two manual runs read the same goal', async () => {
    const [first, second] = await Promise.all([scheduler.startGoal(goal), scheduler.startGoal(goal)]);
    assert.equal(first.room.id, second.room.id);
    assert.equal((await store.readMessagesByRoom(first.room.id)).length, 1);
    const active = await turn(first.room.id, 'running');
    assert.ok(await store.acquireCodeAgentRoomLease(first.room.id, active, 'worker', new Date().toISOString(), 60000));
    assert.equal((await scheduler.startGoal(goal)).room.id, first.room.id);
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
    await assert.rejects(scheduler.startGoal(paused), PersonalAgentGoalConflictError);
    assert.notEqual((await scheduler.startGoal(await currentGoal())).room.id, next.id);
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
