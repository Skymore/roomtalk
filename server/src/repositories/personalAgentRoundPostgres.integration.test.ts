import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import type { PersonalGoogleAction, PersonalGoogleRecord } from '../services/personalAgentGoogleTypes';
import { createPostgresPool } from './postgresPool';
import { PostgresPool, PostgresStore } from './postgresStore';

const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (url && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(url).pathname.slice(1))) {
  throw Error('Personal agent round integration tests require a test database');
}
const logger = { info() {}, warn() {}, error() {}, debug() {} };

describe('personal agent round continuations', { skip: !url }, () => {
  let pool: PostgresPool, store: PostgresStore, owner: string;
  const scheduler = () => new PersonalAgentScheduler(store as any, { resumeQueuedTurns: async () => {} }, logger as any, {
    selectedModel: { id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: '' },
  });
  before(async () => {
    pool = createPostgresPool(url!, logger as any);
    store = new PostgresStore(pool, logger as any);
    await store.initializeSchema();
  });
  beforeEach(async () => {
    owner = 'round-' + randomUUID();
    await store.createPasswordAccountForClient({ clientId: owner, accountId: owner, now: new Date().toISOString() });
    await store.ensurePersonalAgentProfile(owner);
  });
  afterEach(async () => {
    await pool.query('DELETE FROM rooms WHERE creator_id = $1', [owner]);
    await pool.query('DELETE FROM accounts WHERE id = $1', [owner]);
  });
  after(async () => { await pool.end?.(); });

  async function round(questions: string[] = [], kind: 'main' | 'side' | 'task' | 'goal' = 'side', running = false) {
    const roomId = kind === 'main' ? (await store.getPersonalAgentProfile(owner))!.mainRoomId
      : (await store.createPersonalAgentThread(owner, 'Prepare a trip')).id;
    const now = new Date().toISOString(), turnId = randomUUID();
    if (kind === 'task') {
      await pool.query(`INSERT INTO personal_agent_tasks(room_id, client_id, kind, prompt, created_at)
        VALUES ($1, $2, 'plan', 'Plan the trip', $3)`, [roomId, owner, now]);
    } else if (kind === 'goal') {
      const goal = await store.savePersonalAgentGoal({ id: randomUUID(), clientId: owner, title: 'Trip', prompt: 'Prepare a trip',
        schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now });
      await pool.query('UPDATE rooms SET personal_agent_goal_id = $2 WHERE id = $1', [roomId, goal.id]);
    }
    const turn = { id: turnId, roomId, startedAt: now, backend: 'codex-app-server' as const, assistantName: 'Agent', updatedAt: now };
    const current = scheduler();
    const tasks = new PersonalAgentTaskService(store as any, {
      create: (clientId, id, content) => current.createQueuedMessage(clientId, id, content),
      wake: saved => current.wakeTask(saved),
    });
    const inputIds: string[] = [];
    let fence: number | undefined;
    if (questions.length) {
      await store.upsertRoomAgentTurn({ ...turn, status: 'running' });
      const lease = await store.acquireCodeAgentRoomLease(roomId, turnId, 'round-worker', now, 60000);
      assert.ok(lease);
      fence = lease.fence;
      for (const question of questions) {
        const { request } = await tasks.request({ clientId: owner, roomId, turnId }, { question });
        inputIds.push(request.id);
      }
    }
    const complete = async () => {
      await store.upsertRoomAgentTurn({ ...turn, status: 'complete' });
      if (fence !== undefined) await store.releaseCodeAgentRoomLease(roomId, turnId, 'round-worker', fence);
    };
    if (!running) await complete();

    // Persist the same receipts the Google service writes without invoking a provider.
    const review = async (status: PersonalGoogleAction['status'], extra: Record<string, unknown> = {}) => {
      const id = randomUUID();
      const saved = await store.savePersonalGoogleRecord({ clientId: owner, kind: 'action', id, updatedAt: now,
        data: { id, sourceRoomId: roomId, sourceTurnId: turnId, status, createdAt: now,
          expiresAt: new Date(Date.now() + 1800000).toISOString(), ...extra } });
      assert.ok(saved);
      return saved;
    };
    const answer = (index: number, text: string) => tasks.answer(owner, roomId, inputIds[index], { text });
    const messages = () => store.readMessagesByRoom(roomId);
    const assertContinued = async (reviews: PersonalGoogleRecord[], answers: string[] = []) => {
      const queued = await messages();
      assert.equal(queued.length, 1, 'one durable continuation for this source turn');
      const [message] = queued;
      assert.equal(message.codeAgentQueuedInput?.state, 'queued');
      for (const text of answers) assert.ok(message.content.includes(text), 'contains the answer: ' + text);
      const { rows } = await pool.query(`SELECT continuation_pending, continuation_message_id FROM personal_agent_input_requests
        WHERE room_id = $1 AND turn_id = $2 ORDER BY id`, [roomId, turnId]);
      assert.equal(rows.length, answers.length);
      for (const saved of rows) {
        assert.equal(saved.continuation_pending, false);
        assert.equal(saved.continuation_message_id, message.id);
      }
      for (const item of reviews) {
        const [stored] = await store.readPersonalGoogleRecords(owner, 'action', item.id);
        assert.equal(stored.data.taskContinuationMessageId, message.id);
        assert.ok(message.content.includes(item.id), 'references each approved action');
      }
    };
    return { roomId, turn, inputIds, tasks, review, answer, complete, messages, assertContinued };
  }

  async function succeed(record: PersonalGoogleRecord) {
    const saved = await store.savePersonalGoogleRecord({
      ...record, data: { ...record.data, status: 'succeeded', result: 'Receipt ' + record.id },
    }, record.updatedAt);
    assert.ok(saved);
  }

  async function restartAndRace() {
    await Promise.all([scheduler().tick(), scheduler().tick()]);
    await scheduler().tick();
  }

  for (const status of ['awaiting_review', 'executing'] as const) {
    it('holds the first receipt while the second action is ' + status, async () => {
      const source = await round();
      const first = await source.review('succeeded'), second = await source.review(status);
      await scheduler().tick();
      assert.equal((await source.messages()).length, 0);
      await succeed(second);
      await restartAndRace();
      await source.assertContinued([first, second]);
    });
  }

  it('admits one message for two completed actions across competing schedulers and restart', async () => {
    const source = await round();
    const first = await source.review('succeeded'), second = await source.review('succeeded');
    await restartAndRace();
    await source.assertContinued([first, second]);
  });

  it('rechecks a stale candidate after a new sibling appears and while the task is paused', async () => {
    const source = await round([], 'task');
    const first = await source.review('succeeded');
    const candidate = (await store.readReadyPersonalAgentRounds()).find(item => item.roomId === source.roomId)!;
    assert.ok(candidate);
    const second = await source.review('awaiting_review');
    const submit = () => store.continuePersonalAgentRound(candidate, scheduler().createQueuedMessage(owner, source.roomId, ''));
    assert.equal(await submit(), null);
    await source.tasks.control(owner, source.roomId, { action: 'pause' });
    await succeed(second);
    assert.equal(await submit(), null);
    assert.equal((await source.messages()).length, 0);
    await source.tasks.control(owner, source.roomId, { action: 'resume' });
    await restartAndRace();
    await source.assertContinued([first, second]);
  });

  for (const order of ['answer first', 'review first', 'concurrent'] as const) {
    it('combines the answer and approval in either order: ' + order, async () => {
      const source = await round(['Which station?']);
      const action = await source.review('awaiting_review');
      const answer = () => source.answer(0, 'King Street');
      const approve = async () => { await succeed(action); await scheduler().tick(); };
      if (order === 'concurrent') {
        await Promise.all([answer(), approve()]);
      } else {
        const [first, last] = order === 'answer first' ? [answer, approve] : [approve, answer];
        await first();
        assert.equal((await source.messages()).length, 0);
        await last();
      }
      await restartAndRace();
      await source.assertContinued([action], ['King Street']);
    });
  }

  it('holds multiple questions until the last answer, including repeated submissions', async () => {
    const source = await round(['Which city?', 'How many people?']);
    await source.answer(1, 'Three people');
    await scheduler().tick();
    assert.equal((await source.messages()).length, 0);
    await Promise.all([source.answer(0, 'Seattle'), source.answer(0, 'Seattle')]);
    await restartAndRace();
    await source.assertContinued([], ['Seattle', 'Three people']);
  });

  it('recovers an early answer after the proposing turn finishes and the App restarts', async () => {
    const source = await round(['When?'], 'main', true);
    await source.answer(0, 'Tomorrow');
    await scheduler().tick();
    assert.equal((await source.messages()).length, 0);
    await source.complete();
    await restartAndRace();
    await source.assertContinued([], ['Tomorrow']);
  });

  it('does not revive an unanswered question after a new turn or an unsuccessful turn', async () => {
    const source = await round(['First?', 'Second?']);
    await source.answer(0, 'Saved once');
    const later = new Date(Date.now() + 1000).toISOString();
    await store.upsertRoomAgentTurn({ ...source.turn, id: randomUUID(), startedAt: later, status: 'complete' });
    await assert.rejects(source.answer(1, 'Old form'), { statusCode: 409 });
    await assert.rejects(source.tasks.detail(owner, source.roomId, undefined, source.inputIds[1]), { statusCode: 404 });
    assert.equal((await source.answer(0, 'Replay')).request.answer?.text, 'Saved once');
    assert.equal((await source.tasks.detail(owner, source.roomId)).room.personalAgentTaskStatus, 'complete');
    const failed = await round(['From failed turn?']);
    await store.upsertRoomAgentTurn({ ...failed.turn, status: 'error' });
    await assert.rejects(failed.answer(0, 'Invalid'), { statusCode: 409 });
    assert.equal((await store.readPersonalAgentPending(owner, { limit: 20, offset: 0 })).total, 0);
    await restartAndRace();
    assert.equal((await source.messages()).length, 0);
    assert.equal((await failed.messages()).length, 0);
  });

  it('keeps a failed turn with an external receipt out of automatic and manual replay', async () => {
    const source = await round([], 'task');
    const action = await source.review('succeeded');
    await store.upsertRoomAgentTurn({ ...source.turn, status: 'error' });
    await pool.query(`INSERT INTO personal_google_records (client_id, kind, id, data, updated_at)
      SELECT $1, 'action', 'newer-' || n, '{"status":"succeeded"}'::jsonb, clock_timestamp() + interval '1 second'
      FROM generate_series(1, 501) n`, [owner]);
    await restartAndRace();
    const detail = await source.tasks.detail(owner, source.roomId);
    assert.equal(detail.room.personalAgentTaskStatus, 'error');
    assert.equal(detail.canRetry, false);
    assert.deepEqual(detail.actions.map(item => 'id' in item && item.id), [action.id]);
    await assert.rejects(source.tasks.control(owner, source.roomId, { action: 'retry' }), { statusCode: 409 });
    assert.equal((await source.messages()).length, 0);
  });

  it('allows an explicit retry after a failed turn with no reviews, ignoring obsolete questions', async () => {
    const source = await round(['Destination?', 'Date?'], 'task', true);
    await source.answer(0, 'Seattle');
    await store.upsertRoomAgentTurn({ ...source.turn, status: 'error' });
    assert.equal((await source.tasks.detail(owner, source.roomId)).canRetry, true);
    const retry = await source.tasks.control(owner, source.roomId, { action: 'retry' });
    assert.equal(retry.room.personalAgentTaskStatus, 'queued');
    await restartAndRace();
    const messages = await source.messages();
    assert.equal(messages.length, 1);
    assert.match(messages[0].content, /Retry this task/);
    await assert.rejects(source.tasks.control(owner, source.roomId, { action: 'retry' }), { statusCode: 409 });
  });

  it('never replays a historical answer that predates the continuation marker', async () => {
    const source = await round(['Old value?', 'Today?']);
    await pool.query(`UPDATE personal_agent_input_requests SET answer = '{"text":"Historical answer","fields":{}}'::jsonb,
      answered_at = clock_timestamp() WHERE id = $1`, [source.inputIds[0]]);
    await source.answer(1, 'Current answer');
    await restartAndRace();
    const messages = await source.messages();
    assert.equal(messages.length, 1);
    assert.match(messages[0].content, /Current answer/);
    assert.doesNotMatch(messages[0].content, /Historical answer/);
  });

  it('lets a ready round through when 50 earlier rounds are blocked on another review', async () => {
    let firstBlocked = '';
    for (let i = 0; i < 50; i++) {
      const blocked = await round();
      firstBlocked ||= blocked.roomId;
      await blocked.review('succeeded');
      await blocked.review('awaiting_review');
    }
    const ready = await round();
    const action = await ready.review('succeeded');
    await scheduler().tick();
    await ready.assertContinued([action]);
    assert.equal((await store.readMessagesByRoom(firstBlocked)).length, 0);
  });

  for (const kind of ['main', 'side'] as const) {
    it('preserves a denial without permanently blocking the ' + kind + ' chat', async () => {
      const source = await round([], kind);
      const denied = await source.review('denied');
      await restartAndRace();
      assert.equal((await source.messages()).length, 0);
      const [receipt] = await store.readPersonalGoogleRecords(owner, 'action', denied.id);
      assert.equal(receipt.data.status, 'denied');
      assert.equal(receipt.data.taskOutcomeRecorded, true);
      assert.equal((await store.getRoomById(source.roomId))!.personalAgentTaskControl, undefined);
      const now = new Date().toISOString(), turnId = randomUUID();
      const next = await store.beginCodeAgentTurn({ roomId: source.roomId, ownerId: 'next-worker', now, leaseTtlMs: 60000,
        turn: { ...source.turn, id: turnId, status: 'running', startedAt: now, updatedAt: now },
        placeholder: { id: randomUUID(), roomId: source.roomId, clientId: 'ai_assistant', content: '', timestamp: now,
          messageType: 'ai', status: 'streaming', turnId },
      });
      assert.equal(next.outcome, 'started');
    });
  }

  for (const [kind, status] of [['task', 'denied'], ['goal', 'outcome_unknown'], ['task', 'expired'], ['goal', 'failed']] as const) {
    it('never resumes or retries a ' + kind + ' with mixed success and ' + status + ' receipts', async () => {
      const source = await round([], kind);
      const success = await source.review('succeeded'), failed = await source.review(status);
      await restartAndRace();
      assert.equal((await source.messages()).length, 0);
      const detail = await source.tasks.detail(owner, source.roomId);
      assert.equal(detail.room.personalAgentTaskStatus, 'error');
      assert.deepEqual(detail.actions.map(item => 'status' in item && item.status).sort(), ['succeeded', status].sort());
      await assert.rejects(source.tasks.control(owner, source.roomId, { action: 'retry' }), { statusCode: 409 });
      for (const item of [success, failed]) {
        const [saved] = await store.readPersonalGoogleRecords(owner, 'action', item.id);
        assert.equal(saved.data.taskOutcomeRecorded, true);
        assert.equal(saved.data.taskContinuationMessageId, undefined);
      }
    });
  }

  it('does not duplicate a legacy continuation when another receipt from that turn remains', async () => {
    const source = await round();
    const existing = scheduler().createQueuedMessage(owner, source.roomId, 'Legacy single receipt');
    await store.appendMessage(existing);
    await source.review('succeeded', { taskContinuationMessageId: existing.id });
    await source.review('succeeded');
    await restartAndRace();
    assert.deepEqual((await source.messages()).map(item => item.id), [existing.id]);
  });
});
