import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createRoomRecord, createUserMessage } from '../services/messageDomain';
import type { MediaObjectStorage } from '../services/mediaObjectStorage';
import { getMediaThumbnailObjectKey } from '../services/mediaThumbnail';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import type { PersonalGoogleAction, PersonalGoogleRecord } from '../services/personalAgentGoogleTypes';
import { encodeJevAction } from '../services/personalChoices/domain';
import { createPostgresPool } from './postgresPool';
import { PostgresPool, PostgresStore } from './postgresStore';
import { CompositeRoomStore, type CodeAgentTurnStartInput, type PersonalAgentHistoryReplacement, type RealtimeRoomStore } from './store';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';

const url = isolatedPostgresTestUrl();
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
    const review = async (status: PersonalGoogleAction['status'], extra: Record<string, unknown> = {}, connectionId?: string) => {
      const id = randomUUID();
      const saved = await store.savePersonalGoogleRecord({ clientId: owner, kind: 'action', id, updatedAt: now, connectionId,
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

  function savedInput(result: Awaited<ReturnType<PostgresStore['appendMessageIdempotent']>>) {
    assert.ok(result && !('removed' in result));
    return result;
  }

  async function enqueue(roomId: string, content: string) {
    const message = scheduler().createQueuedMessage(owner, roomId, content);
    assert.ok(savedInput(await store.appendMessageIdempotent(message)).inserted);
    return message;
  }

  async function history(roomId: string, turnId?: string, content = 'Original trip request') {
    const prompt = createUserMessage({ roomId, clientId: owner, id: randomUUID(), content });
    const reply = { ...prompt, clientId: 'ai_assistant', id: randomUUID(), messageType: 'ai' as const,
      turnId, status: 'complete' as const, content: 'Choose a city' };
    assert.ok(await store.appendMessage(prompt));
    assert.ok(await store.appendMessage(reply));
    return {
      reply,
      retry: () => store.truncateBeforeMessage(roomId, reply.id),
      edit: (text = 'Edited trip request') => store.updateMessageAndTruncateAfter(roomId, prompt.id, text),
    };
  }

  for (const state of ['paused', 'cancelled', 'error', 'running', 'remote lease', 'unanswered', 'answered',
    'awaiting_review', 'executing', 'succeeded', 'manual', 'summary'] as const) {
    it('preserves history on retry and edit while blocked by ' + state, async () => {
      const source = await round(['unanswered', 'answered', 'summary'].includes(state) ? ['City?'] : [], 'side', state === 'answered');
      const { roomId, turn } = source;
      const { retry, edit, reply } = await history(roomId, turn.id);
      if (state === 'answered' || state === 'summary') {
        await source.answer(0, 'Seattle');
        if (state === 'answered') await source.complete();
      } else if (state === 'awaiting_review' || state === 'executing' || state === 'succeeded') await source.review(state);
      else if (state === 'manual') await enqueue(roomId, 'Later');
      else if (state === 'running') await store.upsertRoomAgentTurn({ ...turn, status: 'running' });
      else if (state === 'remote lease') assert.ok(await store.acquireCodeAgentRoomLease(roomId, randomUUID(), 'peer', turn.updatedAt, 60000));
      else if (state !== 'unanswered') await pool.query('UPDATE rooms SET personal_agent_task_control=$2 WHERE id=$1', [roomId, state]);

      const before = await source.messages(), head = await store.readRoomEventHead(roomId);
      const results = [await retry(), await edit()];
      const replacement = await store.beginCodeAgentTurn({ ...turnInput(roomId),
        personalReplacement: { kind: 'retry', messageId: reply.id, turnId: turn.id } });
      assert.equal(replacement.outcome, 'busy');
      assert.deepEqual(await source.messages(), before);
      assert.equal(await store.readRoomEventHead(roomId), head);
      for (const result of results) {
        assert.equal(result?.targetFound, true);
        assert.equal(result.blocked, true);
        assert.equal(result.updatedMessage, undefined);
      }
      if (state === 'running' || state === 'remote lease' || state === 'awaiting_review') {
        const followUp = { ...scheduler().createQueuedMessage(owner, roomId, 'New request'), clientMessageId: randomUUID() };
        assert.ok(savedInput(await store.appendMessageIdempotent(followUp)).inserted);
        const context = await store.readMessagePageByRoom(roomId, { agentContext: true });
        assert.deepEqual(context.messages, before);
      }
    });
  }

  const choice = encodeJevAction({ panelId: 'cities', threadId: 'trip', candidateSetVersion: 1, optionId: 'Seattle' });

  it('rolls back a personal choice on placeholder collision and accepts the same delivery once', async () => {
    const { id: roomId } = await store.createPersonalAgentThread(owner, 'Trip');
    const now = new Date().toISOString(), turnId = randomUUID(), head = await store.readRoomEventHead(roomId);
    const message = createUserMessage({ roomId, clientId: owner, id: randomUUID(), clientMessageId: randomUUID(), content: choice });
    const marker = () => store.readPersonalComputerRecords(owner, 'choice', message.id);
    const submit = (id: string) => store.beginCodeAgentTurn({ roomId, ownerId: 'worker', now, leaseTtlMs: 60000,
      turn: { id: turnId, roomId, status: 'running', startedAt: now, updatedAt: now, backend: 'codex-app-server', assistantName: 'Agent' },
      placeholder: { id, roomId, turnId, clientId: 'ai_assistant', timestamp: now, content: '', messageType: 'ai', status: 'streaming' },
      personalChoice: { message, async accept(records) {
        assert.ok(await records.putPersonalComputerRecord!(owner, 'choice', message.id, { selected: 'Seattle' }, true));
        return 'Seattle';
      } },
    });
    await assert.rejects(submit(message.id), { code: '23505', constraint: 'room_messages_pkey' });
    assert.deepEqual(await marker(), []);
    assert.deepEqual(await store.readMessagesByRoom(roomId), []);
    assert.deepEqual(await store.readRoomAgentTurns(roomId), []);
    assert.equal(await store.hasActiveCodeAgentRoomLease(roomId, now), false);
    assert.equal(await store.readRoomEventHead(roomId), head);

    const placeholderId = randomUUID(), result = await submit(placeholderId);
    assert.equal(result.outcome, 'started');
    assert.equal(result.choicePrompt, 'Seattle');
    assert.equal(result.lease.fence, 1);
    assert.notEqual((await submit(randomUUID())).outcome, 'started');
    assert.deepEqual(await marker(), [{ id: message.id, data: { selected: 'Seattle' } }]);
    assert.deepEqual((await store.readMessagesByRoom(roomId)).map(m => [m.id, m.turnId]), [[message.id, turnId], [placeholderId, turnId]]);
  });

  it('blocks retry and edit of a previous personal choice even when idle', async () => {
    const { roomId, turn, messages } = await round();
    const { retry, edit } = await history(roomId, turn.id, choice);
    const before = await messages(), head = await store.readRoomEventHead(roomId);
    const results = [await retry(), await edit()];
    assert.deepEqual(await messages(), before);
    assert.equal(await store.readRoomEventHead(roomId), head);
    for (const result of results) {
      assert.equal(result?.targetFound, true);
      assert.equal(result.blocked, true);
    }
  });

  it('cannot turn an ordinary prompt into a personal choice by editing', async () => {
    const { roomId, turn, messages } = await round();
    const { edit } = await history(roomId, turn.id);
    const before = await messages(), head = await store.readRoomEventHead(roomId);
    assert.equal((await edit('  ' + choice))?.blocked, true);
    assert.deepEqual(await messages(), before);
    assert.equal(await store.readRoomEventHead(roomId), head);
  });

  it('cannot turn a queued follow-up into a personal choice by editing', async () => {
    const { roomId, messages } = await round();
    const manual = await enqueue(roomId, 'Later');
    const before = await messages(), head = await store.readRoomEventHead(roomId);
    assert.equal(await store.updateCodeAgentQueuedMessage(roomId, manual.id, {
      expectedState: 'queued', queuedInput: manual.codeAgentQueuedInput!, content: '  ' + choice,
    }), null);
    assert.deepEqual(await messages(), before);
    assert.equal(await store.readRoomEventHead(roomId), head);
  });

  const removedInputs = async (roomId: string) =>
    (await pool.query('SELECT * FROM personal_agent_removed_inputs WHERE room_id=$1', [roomId])).rows;

  for (const kind of ['main', 'side'] as const) {
    it('never requeues a removed ' + kind + ' input after reconnect, pause or resume', async () => {
      const { roomId, tasks, messages } = await round(['City?'], kind);
      const clientMessageId = randomUUID();
      const input = { ...scheduler().createQueuedMessage(owner, roomId, 'Removed text'),
        clientMessageId, codeAgentImageMessageIds: [randomUUID()] };
      assert.ok(savedInput(await store.appendMessageIdempotent(input)).inserted);
      assert.equal((await store.deleteCodeAgentQueuedMessage(roomId, input.id))?.deleted, true);
      const peer = new PostgresStore(pool, logger as any);
      const retry = (content = input.content) => peer.appendMessageIdempotent({ ...input, id: randomUUID(), content });
      const head = await store.readRoomEventHead(roomId);
      assert.deepEqual(await Promise.all([retry(), retry('Changed text')]), [{ removed: true }, { removed: true }]);
      assert.equal((await store.deleteCodeAgentQueuedMessage(roomId, input.id))?.deleted, false);
      assert.equal(await store.readRoomEventHead(roomId), head);
      await tasks.control(owner, roomId, { action: 'pause' });
      assert.deepEqual(await retry(), { removed: true });
      await tasks.control(owner, roomId, { action: 'resume' });
      assert.deepEqual(await retry(), { removed: true });
      assert.deepEqual(await messages(), []);
      assert.deepEqual(await removedInputs(roomId), [{ room_id: roomId, client_id: owner, client_message_id: clientMessageId }]);

      const other = (await round()).roomId;
      assert.ok(savedInput(await peer.appendMessageIdempotent({ ...input, id: randomUUID(), roomId: other })).inserted);
      assert.ok(savedInput(await peer.appendMessageIdempotent({ ...input, id: randomUUID(), clientMessageId: randomUUID() })).inserted);
      assert.equal((await messages()).length, 1);
      if (kind === 'side') {
        assert.ok(await store.deleteRoom(roomId, owner));
        assert.deepEqual(await removedInputs(roomId), []);
      }
    });

    it('remembers only unstarted manual inputs when clearing the ' + kind + ' chat', async () => {
      const { roomId, turn, review, messages } = await round([], kind);
      const manual = () => ({ ...scheduler().createQueuedMessage(owner, roomId, 'Next'), clientMessageId: randomUUID() });
      const history = createUserMessage({ id: randomUUID(), roomId, clientId: owner, clientMessageId: randomUUID(), content: 'Past' });
      const starting = manual(), queued = manual();
      for (const item of [history, starting, queued]) assert.ok(savedInput(await store.appendMessageIdempotent(item)).inserted);
      assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, starting.id);
      await review('succeeded');
      assert.ok(await store.continuePersonalAgentRound({ clientId: owner, roomId, turnId: turn.id }, manual()));

      assert.equal(await store.clearRoomMessages(roomId), 4);
      assert.equal((await removedInputs(roomId)).length, 2);
      const head = await store.readRoomEventHead(roomId);
      for (const item of [starting, queued]) {
        assert.equal(await store.wasPersonalInputRemoved(roomId, owner, item.clientMessageId), true);
        assert.equal(await store.wasPersonalInputRemoved(roomId, randomUUID(), item.clientMessageId), false);
        assert.deepEqual(await store.appendMessageIdempotent({ ...item, id: randomUUID() }), { removed: true });
      }
      assert.deepEqual(await messages(), []);
      assert.equal(await store.readRoomEventHead(roomId), head);
    });
  }

  it('does not reuse a removed input ID to accept a personal choice or start a turn', async () => {
    const { roomId, messages } = await round();
    const input = { ...scheduler().createQueuedMessage(owner, roomId, 'Removed'), clientMessageId: randomUUID() };
    assert.ok(savedInput(await store.appendMessageIdempotent(input)).inserted);
    assert.equal((await store.deleteCodeAgentQueuedMessage(roomId, input.id))?.deleted, true);
    const head = await store.readRoomEventHead(roomId);
    let selections = 0;
    const result = await store.beginCodeAgentTurn({ ...turnInput(roomId), personalChoice: {
      message: createUserMessage({ id: randomUUID(), roomId, clientId: owner, clientMessageId: input.clientMessageId, content: choice }),
      async accept() { selections++; return 'Seattle'; },
    } });
    assert.equal(result.outcome, 'personal_input_removed');
    assert.equal(selections, 0);
    assert.deepEqual(await messages(), []);
    assert.equal(await store.readRoomEventHead(roomId), head);
    assert.equal((await store.readRoomAgentTurns(roomId)).length, 1);
    assert.equal(await store.hasActiveCodeAgentRoomLease(roomId, new Date().toISOString()), false);
  });

  it('keeps a claimed input deliverable after a failed removal', async () => {
    const { roomId } = await round();
    const input = { ...scheduler().createQueuedMessage(owner, roomId, 'Deliver me'), clientMessageId: randomUUID() };
    assert.ok(savedInput(await store.appendMessageIdempotent(input)).inserted);
    assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, input.id);
    assert.equal((await store.deleteCodeAgentQueuedMessage(roomId, input.id))?.deleted, false);
    const replay = savedInput(await store.appendMessageIdempotent({ ...input, id: randomUUID() }));
    assert.equal(replay.inserted, false);
    assert.equal(replay.message.id, input.id);
    assert.deepEqual(await removedInputs(roomId), []);
    await (await start(roomId, input.id)).finish();
  });

  it('rolls back the deletion and event when the removed input ID cannot be saved', async () => {
    const { roomId, messages } = await round();
    const input = { ...scheduler().createQueuedMessage(owner, roomId, 'Keep me'), clientMessageId: randomUUID() };
    assert.ok(savedInput(await store.appendMessageIdempotent(input)).inserted);
    const before = await messages(), head = await store.readRoomEventHead(roomId);
    await pool.query('ALTER TABLE personal_agent_removed_inputs ADD CONSTRAINT reject_removal CHECK (false) NOT VALID');
    try {
      assert.equal(await store.deleteCodeAgentQueuedMessage(roomId, input.id), null);
    } finally {
      await pool.query('ALTER TABLE personal_agent_removed_inputs DROP CONSTRAINT reject_removal');
    }
    assert.deepEqual(await messages(), before);
    assert.equal(await store.readRoomEventHead(roomId), head);
    assert.deepEqual(await removedInputs(roomId), []);
  });

  it('does not reserve client IDs after deletions in ordinary chat or workspace rooms', async () => {
    for (const type of ['chat', 'codeAgent'] as const) {
      const roomId = randomUUID();
      assert.ok(await store.saveRoom(createRoomRecord({ roomId, creatorId: owner, type, name: 'Ordinary' })));
      const input = { ...scheduler().createQueuedMessage(owner, roomId, 'Ordinary'), clientMessageId: randomUUID() };
      if (type === 'chat') delete input.codeAgentQueuedInput;
      assert.ok(savedInput(await store.appendMessageIdempotent(input)).inserted);
      const deleted = type === 'chat' ? await store.deleteMessageById(roomId, input.id)
        : await store.deleteCodeAgentQueuedMessage(roomId, input.id);
      assert.ok(deleted?.deleted);
      assert.ok(savedInput(await store.appendMessageIdempotent({ ...input, id: randomUUID() })).inserted);
      assert.deepEqual(await removedInputs(roomId), []);
    }
  });

  for (const control of ['paused', 'cancelled', 'error']) {
    it('acknowledges an existing input but refuses a new one when ' + control, async () => {
      const source = await round(['City?']);
      const { roomId } = source;
      const message = { ...scheduler().createQueuedMessage(owner, roomId, 'Accepted'),
        clientMessageId: randomUUID(), codeAgentImageMessageIds: ['image'] };
      const send = (clientMessageId = message.clientMessageId) =>
        store.appendMessageIdempotent({ ...message, id: randomUUID(), clientMessageId });
      const attempts = (await Promise.all([send(), send()])).map(savedInput);
      assert.equal(attempts.filter(item => item.inserted).length, 1);
      const accepted = attempts[0].message;
      assert.equal(accepted.id, attempts[1].message.id);
      assert.equal(accepted.codeAgentQueuedInput?.state, 'queued');
      assert.deepEqual(accepted.codeAgentImageMessageIds, ['image']);
      await pool.query('UPDATE rooms SET personal_agent_task_control=$2 WHERE id=$1', [roomId, control]);
      const head = await store.readRoomEventHead(roomId);
      const replay = savedInput(await send());
      assert.equal(replay.inserted, false);
      assert.equal(replay.message.id, accepted.id);
      assert.equal(await send(randomUUID()), null);
      assert.deepEqual((await source.messages()).map(row => row.id), [accepted.id]);
      assert.equal(await store.readRoomEventHead(roomId), head);
    });
  }

  it('rechecks a write waiting behind a pause before changing history, media or the queue', async () => {
    const { roomId, turn, messages } = await round();
    const { retry, edit } = await history(roomId, turn.id);
    const image = createUserMessage({ id: randomUUID(), roomId, clientId: owner, content: 'Photo' });
    assert.ok(await store.appendMediaMessageWithAsset(image, { id: randomUUID(), roomId, messageId: image.id,
      objectKey: randomUUID(), kind: 'image', byteSize: 7, mimeType: 'image/png', createdAt: image.timestamp }));
    const before = await messages(), head = await store.readRoomEventHead(roomId);
    const control = await pool.connect();
    try {
      await control.query('BEGIN');
      await control.query("UPDATE rooms SET personal_agent_task_control='paused' WHERE id=$1", [roomId]);
      const followUp = { ...scheduler().createQueuedMessage(owner, roomId, 'Too late'), clientMessageId: randomUUID() };
      const writes = Promise.all([retry(), edit(), store.appendMessageIdempotent(followUp)]);
      const deadline = Date.now() + 5000;
      while (!(await control.query(`SELECT 1 FROM pg_locks WHERE locktype='transactionid'
          AND transactionid=pg_current_xact_id()::xid AND NOT granted`)).rows.length) {
        assert.ok(Date.now() < deadline, 'a concurrent write must reach the room lock');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await control.query('COMMIT');
      const [retried, edited, appended] = await writes;
      assert.deepEqual([retried?.blocked, edited?.blocked, appended], [true, true, null]);
      assert.deepEqual(await messages(), before);
      assert.ok(await store.getMediaAssetByMessageId(image.id));
      assert.equal(await store.readRoomEventHead(roomId), head);
    } catch (error) {
      await control.query('ROLLBACK');
      throw error;
    } finally { control.release(); }
  });

  it('allows idle personal retries and edits and leaves ordinary workspace semantics intact', async () => {
    const workspace = createRoomRecord({ roomId: randomUUID(), creatorId: owner, type: 'codeAgent', name: 'Ordinary' });
    assert.ok(await store.saveRoom(workspace));
    for (const roomId of [(await round()).roomId, workspace.id]) {
      for (const operation of ['retry', 'edit'] as const) {
        const actions = await history(roomId);
        if (roomId === workspace.id) await enqueue(roomId, 'Ordinary follow-up');
        const result = await actions[operation]();
        assert.equal(result?.targetFound, true);
        assert.ok(!result.blocked);
        assert.equal(result.messages.at(-1)?.content, operation === 'edit' ? 'Edited trip request' : 'Original trip request');
      }
    }
  });

  function turnInput(roomId: string, queuedMessageId?: string, turnId: string = randomUUID()): CodeAgentTurnStartInput {
    const now = new Date().toISOString();
    const placeholder = { id: randomUUID(), roomId, turnId, clientId: 'ai_assistant', timestamp: now, content: '',
      messageType: 'ai' as const, status: 'streaming' as const, aiStreamOwnerId: 'worker', aiStreamFence: 0 };
    return { roomId, queuedMessageId, ownerId: 'worker', now, leaseTtlMs: 60000, placeholder,
      turn: { id: turnId, roomId, status: 'running', startedAt: now, updatedAt: now, backend: 'codex-app-server', assistantName: 'Agent' } };
  }

  function begin(roomId: string, queuedMessageId?: string, turnId?: string) {
    return store.beginCodeAgentTurn(turnInput(roomId, queuedMessageId, turnId));
  }

  async function replacementHistory() {
    const { roomId, turn: { id: turnId }, messages, review } = await round();
    await pool.query("UPDATE rooms SET code_agent_session_id='old-session', code_agent_last_turn_id='old-turn' WHERE id=$1", [roomId]);
    await history(roomId);
    const image = async () => {
      const photo = createUserMessage({ roomId, id: randomUUID(), clientId: owner, content: randomUUID() });
      assert.ok(await store.appendMediaMessageWithAsset(photo, { id: photo.content, roomId, messageId: photo.id,
        objectKey: photo.id, kind: 'image', byteSize: 7, mimeType: 'image/png', uploadedByClientId: owner, createdAt: photo.timestamp }));
      return photo.id;
    };
    const photo = await image();
    const prompt = { ...createUserMessage({ roomId, clientId: owner, id: randomUUID(), content: 'Plan a trip',
      clientMessageId: randomUUID() }), turnId, codeAgentImageMessageIds: [photo] };
    assert.ok(await store.appendMessage(prompt));
    const first = { roomId, clientId: 'ai_assistant', id: randomUUID(), messageType: 'ai' as const,
      turnId, timestamp: prompt.timestamp, status: 'complete' as const, content: 'Looking up options' };
    const last = { ...first, id: randomUUID(), content: 'Original reply' };
    assert.ok(await store.appendMessage(first));
    for (const messageType of ['tool_call', 'tool_result'] as const) {
      assert.ok(await store.appendMessage({ ...first, id: randomUUID(), messageType, toolName: 'search', toolCallId: 'lookup' }));
    }
    assert.ok(await store.appendMessage(last));
    const tail = await image();
    const snapshot = async () => ({
      room: await store.getRoomById(roomId), rows: await messages(), head: await store.readRoomEventHead(roomId),
      turns: await store.readRoomAgentTurns(roomId), leased: await store.hasActiveCodeAgentRoomLease(roomId, new Date().toISOString()),
      photo: await store.getMediaAssetByMessageId(photo), tail: await store.getMediaAssetByMessageId(tail),
    });
    const reject = async (...attempts: PersonalAgentHistoryReplacement[]) => {
      const before = await snapshot();
      for (const personalReplacement of attempts) {
        const result = await store.beginCodeAgentTurn({ ...turnInput(roomId), personalReplacement });
        assert.equal(result.outcome, 'invalid_replacement', JSON.stringify(personalReplacement));
      }
      assert.deepEqual(await snapshot(), before);
    };
    const retry = { kind: 'retry' as const, messageId: last.id, turnId };
    const edit = { kind: 'edit' as const, messageId: prompt.id, turnId, content: 'Revised trip' };
    return { roomId, prompt, first, photo, tail, messages, snapshot, retry, edit, reject, review };
  }

  for (const target of ['first', 'last', 'edit'] as const) {
    it('atomically replaces all answer segments and tools from ' + target, async () => {
      const { roomId, prompt, first, photo, tail, messages, snapshot, retry, edit } = await replacementHistory();
      const removed: string[] = [];
      const writer = new PostgresStore(pool, logger as any, {
        async deleteMediaObject(key: string) { removed.push(key); },
      } as MediaObjectStorage);
      const personalReplacement = target === 'edit' ? edit : target === 'first' ? { ...retry, messageId: first.id } : retry;
      const request = { ...turnInput(roomId), personalReplacement };
      const before = await snapshot();
      assert.equal(before.room?.codeAgentSessionId, 'old-session');
      assert.equal(before.room.codeAgentLastTurnId, 'old-turn');
      await assert.rejects(writer.beginCodeAgentTurn({ ...request, placeholder: { ...request.placeholder, id: prompt.id } }),
        { code: '23505', constraint: 'room_messages_pkey' });
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(removed, []);

      const result = await writer.beginCodeAgentTurn(request);
      assert.equal(result.outcome, 'started');
      assert.equal(result.lease.fence, 1);
      assert.equal(result.room.codeAgentSessionId, undefined);
      assert.equal(result.room.codeAgentLastTurnId, undefined);
      const rows = await messages();
      assert.deepEqual(rows.slice(0, 3), before.rows.slice(0, 3));
      assert.deepEqual(rows.slice(3).map(row => row.id), [prompt.id, request.placeholder.id]);
      assert.deepEqual(result.materializedPrompt, rows[3]);
      assert.equal(rows[3].turnId, request.turn.id);
      assert.equal(rows[3].content, target === 'edit' ? edit.content : prompt.content);
      assert.equal(rows[3].clientMessageId, prompt.clientMessageId);
      assert.deepEqual(rows[3].codeAgentImageMessageIds, [photo]);
      assert.ok(await store.getMediaAssetByMessageId(photo));
      assert.equal(await store.getMediaAssetByMessageId(tail), null);
      assert.deepEqual(removed, [tail, getMediaThumbnailObjectKey(tail)]);
    });
  }

  it('rejects stale targets, blank edits and retries missing their own prompt', async () => {
    const { roomId, edit, retry, reject } = await replacementHistory();
    await reject({ ...edit, turnId: randomUUID() }, { ...retry, turnId: undefined }, { ...retry, messageId: randomUUID() },
      { ...edit, content: '   ' }, { ...edit, content: choice }, { ...retry, messageId: edit.messageId });
    assert.ok((await store.deleteMessageById(roomId, edit.messageId))?.deleted);
    await reject(retry);
  });

  it('binds a legacy prompt to its replacement without editing its text or timestamps', async () => {
    const { roomId, turn, messages } = await round();
    const { reply } = await history(roomId, turn.id, '  Indented request\n');
    const [original] = await messages();
    const request = turnInput(roomId);
    const result = await store.beginCodeAgentTurn({ ...request,
      personalReplacement: { kind: 'retry', messageId: reply.id, turnId: turn.id } });
    assert.equal(result.outcome, 'started');
    assert.deepEqual(result.materializedPrompt, { ...original, turnId: request.turn.id });
  });

  it('refuses a missing, foreign or discarded prompt image', async () => {
    const { edit, retry, photo, tail, reject } = await replacementHistory();
    await pool.query("UPDATE room_messages SET client_id='other' WHERE id=$1", [photo]);
    await reject(retry, edit);
    for (const imageId of [randomUUID(), tail]) {
      await pool.query('UPDATE room_messages SET code_agent_image_message_ids=$2::jsonb WHERE id=$1',
        [edit.messageId, JSON.stringify([imageId])]);
      await reject(retry, edit);
    }
  });

  const fiveMiB = 5 * 1024 * 1024;
  for (const [mime, bytes] of [['image/png', fiveMiB + 1], ['image/x-livp', fiveMiB]] as const) {
    it(`preserves history when the runner cannot use ${mime} at ${bytes} bytes`, async () => {
      const { roomId, photo, retry, edit, reject } = await replacementHistory();
      const setImage = (type: string, size: number) => pool.query(
        'UPDATE media_assets SET mime_type=$2, byte_size=$3 WHERE message_id=$1', [photo, type, size]);
      await setImage(mime, bytes);
      await reject(retry, edit);
      await setImage('image/png', fiveMiB);
      const result = await store.beginCodeAgentTurn({ ...turnInput(roomId), personalReplacement: retry });
      assert.equal(result.outcome, 'started');
      assert.deepEqual(result.materializedPrompt?.codeAgentImageMessageIds, [photo]);
    });
  }

  for (const protectedInput of ['choice', 'summary', 'legacy summary']) {
    it('never replaces history across a later ' + protectedInput, async () => {
      const { roomId, edit, retry, reject, review } = await replacementHistory();
      const later = scheduler().createQueuedMessage(owner, roomId, protectedInput === 'choice' ? choice : 'Summary');
      const turnId = randomUUID();
      assert.ok(await store.appendMessage({ ...later, turnId, codeAgentQueuedInput: protectedInput === 'summary'
        ? { ...later.codeAgentQueuedInput!, state: 'started', turnId, personalAgentContinuation: true } : undefined }));
      if (protectedInput === 'legacy summary') await review('succeeded', { taskContinuationMessageId: later.id });
      await reject(retry, edit, { ...edit, messageId: later.id, turnId });
    });
  }

  it('only starts one replacement when two devices edit the same prompt', async () => {
    const { roomId, edit, messages } = await replacementHistory();
    const attempt = () => store.beginCodeAgentTurn({ ...turnInput(roomId), personalReplacement: edit });
    const results = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(results.map(result => result.outcome).sort(), ['busy', 'started']);
    const winner = results.find(result => result.outcome === 'started')!;
    const { lease, placeholder } = winner;
    assert.deepEqual((await messages()).slice(3).map(row => row.turnId), [lease.turnId, lease.turnId]);
    assert.equal((await store.finishCodeAgentTurn({ claim: lease, outcome: 'complete', completedAt: new Date().toISOString(),
      finalMessageId: placeholder.id, expectedMessageOwnership: { ownerId: lease.ownerId, fence: 0 },
      message: { ...placeholder, content: 'Done', status: 'complete' } })).outcome, 'applied');
    await store.releaseCodeAgentRoomLease(roomId, lease.turnId, lease.ownerId, lease.fence);
    assert.equal((await attempt()).outcome, 'invalid_replacement');
    assert.equal((await messages()).at(-1)?.content, 'Done');
  });

  async function start(roomId: string, queuedMessageId?: string, turnId?: string) {
    const started = await begin(roomId, queuedMessageId, turnId);
    assert.equal(started.outcome, 'started');
    const { placeholder, lease, materializedPrompt } = started;
    assert.equal(materializedPrompt?.id, queuedMessageId);
    const finish = async (outcome: 'complete' | 'cancelled' | 'error' = 'complete') => {
      const result = await store.finishCodeAgentTurn({ claim: lease, outcome, completedAt: new Date().toISOString(),
        finalMessageId: placeholder.id, expectedMessageOwnership: { ownerId: lease.ownerId, fence: 0 },
        message: { ...placeholder, content: outcome, status: outcome === 'complete' ? 'complete' : 'error' } });
      assert.equal(result.outcome, 'applied');
      assert.equal(result.turn.status, outcome);
      assert.ok(await store.releaseCodeAgentRoomLease(roomId, lease.turnId, lease.ownerId, lease.fence));
    };
    return { finish, prompt: materializedPrompt, turnId: lease.turnId };
  }

  async function assertWaiting(source: Awaited<ReturnType<typeof round>>, status: 'waiting_input' | 'waiting_review') {
    const { roomId, tasks } = source;
    assert.equal((await tasks.detail(owner, roomId)).room.personalAgentTaskStatus, status);
    assert.equal((await store.readPersonalAgentRooms(owner)).find(room => room.id === roomId)?.personalAgentTaskStatus, status);
    assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
  }

  async function expireLease(roomId: string) {
    const result = await pool.query("UPDATE code_agent_room_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE room_id=$1", [roomId]);
    assert.equal(result.rowCount, 1);
  }

  function createPeerPool() {
    const peerUrl = new URL(url!);
    peerUrl.searchParams.set('options', peerUrl.searchParams.get('options') + ' -clock_timeout=3000');
    return createPostgresPool(peerUrl.href, logger as any);
  }

  async function interruptible(kind: 'task' | 'goal' | 'main' | 'side') {
    const source = await round([], kind, true);
    const { roomId, turn } = source;
    const run = await start(roomId, undefined, turn.id);
    const fail = async (mode: 'error' | 'crash') => {
      if (mode === 'error') await run.finish('error');
      else {
        await expireLease(roomId);
        assert.equal(await store.failInterruptedRoomAgentTurns(), 1);
      }
      assert.equal(await store.failInterruptedRoomAgentTurns(), 0);
      await restartAndRace();
    };
    return { ...source, fail };
  }

  for (const kind of ['goal', 'task'] as const) {
    it('records one interruption for an unanswered ' + kind + ' without restarting it', async () => {
      const { roomId, turn, tasks, fail } = await interruptible(kind);
      await tasks.request({ clientId: owner, roomId, turnId: turn.id }, { question: 'Which ticket?' });
      assert.equal(await store.failOrphanedStreamingMessages('Response interrupted.'), 0);
      assert.equal((await tasks.detail(owner, roomId)).messages[0].status, 'streaming');
      await fail('crash');
      const detail = await tasks.detail(owner, roomId);
      assert.equal(detail.room.personalAgentTaskStatus, 'error');
      assert.equal(detail.canRetry, true);
      assert.equal(detail.requests.length, 0);
      assert.equal(detail.messages.length, 1);
      assert.equal(detail.messages[0].content, 'Response interrupted.');
      assert.equal(detail.turns[0].finalMessageId, detail.messages[0].id);
      const room = (await store.readPersonalAgentRooms(owner)).find(item => item.id === roomId);
      assert.equal(room?.personalAgentTaskSummary, 'Response interrupted.');
      const { notifications } = await store.readPersonalAgentNotifications(owner);
      assert.deepEqual(notifications.map(n => [n.roomId, n.kind]), [[roomId, 'task_error']]);
      await store.markPersonalAgentNotificationRead(owner, notifications[0].id);
      await store.failInterruptedRoomAgentTurns();
      const notices = await store.readPersonalAgentNotifications(owner);
      assert.equal(notices.total, 1);
      assert.equal(notices.unread, 0);
      assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
    });
  }

  it('keeps the failure in history but not in the queued retry summary', async () => {
    const { roomId, tasks, fail } = await interruptible('task');
    const room = async () => (await store.readPersonalAgentRooms(owner)).find(item => item.id === roomId)!;
    await fail('crash');
    assert.equal((await room()).personalAgentTaskSummary, 'Response interrupted.');
    await tasks.control(owner, roomId, { action: 'retry' });
    const retry = await room();
    assert.equal(retry.personalAgentTaskStatus, 'queued');
    assert.equal(retry.personalAgentTaskSummary, undefined);
    assert.equal((await tasks.detail(owner, roomId)).messages[0].content, 'Response interrupted.');

    const other = await round([], 'task');
    await history(other.roomId, other.turn.id);
    await enqueue(other.roomId, 'Continue');
    const followUp = (await store.readPersonalAgentRooms(owner)).find(item => item.id === other.roomId)!;
    assert.equal(followUp.personalAgentTaskStatus, 'queued');
    assert.equal(followUp.personalAgentTaskSummary, 'Choose a city');
  });

  it('preserves partial text across both recovery scans without labeling it as a failure reason', async () => {
    const { roomId, turn, tasks } = await interruptible('goal');
    const partial = 'North station 04:15';
    await pool.query('UPDATE room_messages SET content=$2 WHERE turn_id=$1', [turn.id, partial]);
    await expireLease(roomId);
    assert.equal(await store.failOrphanedStreamingMessages('Response interrupted.'), 0);
    assert.equal(await store.failInterruptedRoomAgentTurns(), 1);
    const detail = await tasks.detail(owner, roomId);
    assert.equal(detail.messages[0].content, partial);
    assert.equal(detail.messages[0].status, 'error');
    assert.equal(detail.turns[0].finalMessageId, undefined);
    assert.equal((await store.readPersonalAgentNotifications(owner)).total, 1);
  });

  for (const kind of ['main','side'] as const) {
    it('does not turn a lost ' + kind + ' chat into a task update', async () => {
      const { fail } = await interruptible(kind);
      await fail('crash');
      assert.equal((await store.readPersonalAgentNotifications(owner)).total, 0);
    });
  }

  for (const kind of ['goal', 'task'] as const) for (const mode of ['error', 'crash'] as const) {
    it('keeps a reviewed ' + kind + ' stopped after ' + mode + ' despite a queued follow-up', async () => {
      const { roomId, turn, tasks, review, messages, fail } = await interruptible(kind);
      const { request } = await tasks.request({ clientId: owner, roomId, turnId: turn.id }, { question: 'When?' });
      await tasks.answer(owner, roomId, request.id, { text: 'Tomorrow' });
      await review('succeeded', { result: 'Existing receipt' });
      const other = await review('awaiting_review');
      assert.ok(await store.claimPersonalGoogleAction(owner, other.id, other.updatedAt, 'denied'));
      const manual = await enqueue(roomId, 'Include a packing list');
      await fail(mode);

      const detail = await tasks.detail(owner, roomId);
      assert.equal(detail.room.personalAgentTaskStatus, 'error');
      assert.equal(detail.canRetry, false);
      assert.equal((await tasks.list(owner)).tasks.find(room => room.id === roomId)?.personalAgentTaskStatus, 'error');
      await assert.rejects(tasks.control(owner, roomId, { action: 'retry' }), { statusCode: 409 });
      const [answer] = await store.readPersonalAgentInputRequests(owner, roomId);
      assert.equal(answer.answer?.text, 'Tomorrow');
      assert.equal(answer.continuationPending, false);
      const receipts = await store.readPersonalGoogleRecords(owner, 'action');
      assert.deepEqual(receipts.map(row => row.data.status).sort(), ['denied', 'succeeded']);
      assert.equal(receipts.find(row => row.data.status === 'succeeded')?.data.result, 'Existing receipt');
      assert.ok(receipts.every(row => row.data.taskOutcomeRecorded && !row.data.taskContinuationMessageId));
      assert.deepEqual((await store.readPersonalAgentNotifications(owner)).notifications.map(row => row.kind), ['task_error']);
      if (kind === 'goal') assert.equal((await store.readPersonalAgentGoals(owner))[0].milestones?.length || 0, 0);

      assert.deepEqual((await messages()).filter(row => row.codeAgentQueuedInput).map(row => row.id), [manual.id]);
      assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
      // A claim already held by a second App must not bypass the room guard.
      await pool.query("UPDATE room_messages SET code_agent_queued_input=jsonb_set(code_agent_queued_input,'{state}','\"starting\"') WHERE id=$1", [manual.id]);
      assert.equal((await begin(roomId, manual.id)).outcome, 'busy');
      assert.equal((await store.readRoomAgentTurns(roomId)).length, 1);
    });
  }

  for (const kind of ['main', 'side'] as const) {
    it('allows a fresh question in the ' + kind + ' chat after an interrupted review', async () => {
      const { roomId, review, fail } = await interruptible(kind);
      await review('denied');
      await fail(kind === 'main' ? 'error' : 'crash');
      const next = await enqueue(roomId, 'New question');
      assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, next.id);
      await (await start(roomId, next.id)).finish();
    });
  }

  it('blocks a stale approval but keeps the real receipt of an already executing action', async () => {
    const { roomId, review, fail } = await interruptible('task');
    const connection = randomUUID();
    await pool.query('INSERT INTO personal_google_credentials(client_id,generation,connection_id) VALUES($1,$2,$2)', [owner, connection]);
    const waiting = await review('awaiting_review', {}, connection);
    const writing = await review('awaiting_review', {}, connection);
    assert.ok(await store.readPersonalAgentReview(owner, waiting.id, true));
    const executing = await store.claimPersonalGoogleAction(owner, writing.id, writing.updatedAt, 'executing');
    assert.ok(executing);
    await fail('crash');
    assert.equal(await store.claimPersonalGoogleAction(owner, waiting.id, waiting.updatedAt, 'executing'), null);
    const [denied] = await store.readPersonalGoogleRecords(owner, 'action', waiting.id);
    assert.equal(denied.data.status, 'denied');
    assert.equal(await store.claimPersonalGoogleAction(owner, waiting.id, denied.updatedAt, 'executing'), null);
    const record = async () => (await store.readPersonalGoogleRecords(owner, 'action', writing.id))[0];
    const pending = await record();
    assert.equal(pending.data.status, 'executing');
    assert.equal(pending.updatedAt, executing.updatedAt);
    assert.equal(pending.data.taskOutcomeRecorded, true);
    await succeed(executing);
    await restartAndRace();
    const completed = await record();
    assert.equal(completed.data.status, 'succeeded');
    assert.equal(completed.data.result, 'Receipt ' + writing.id);
    assert.equal(completed.data.taskOutcomeRecorded, true);
    assert.equal(completed.data.taskContinuationMessageId, undefined);
    assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
    assert.deepEqual((await store.readPersonalAgentNotifications(owner)).notifications.map(row => row.kind), ['task_error']);
  });

  it('skips live and locked rooms, then recovers an unreviewed task for an explicit retry', async () => {
    const { roomId, tasks, messages } = await interruptible('task');
    assert.equal(await store.failInterruptedRoomAgentTurns(), 0);
    await expireLease(roomId);
    const peerPool = createPeerPool();
    const peer = new PostgresStore(peerPool, logger as any);
    try {
      const lock = await pool.connect();
      try {
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId]);
        assert.equal(await peer.failInterruptedRoomAgentTurns(), 0);
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      const recovered = await Promise.all([store.failInterruptedRoomAgentTurns(), peer.failInterruptedRoomAgentTurns()]);
      assert.deepEqual(recovered.sort(), [0, 1]);
    } finally { await peerPool.end?.(); }
    assert.equal((await tasks.detail(owner, roomId)).canRetry, true);
    await tasks.control(owner, roomId, { action: 'retry' });
    await restartAndRace();
    assert.equal((await messages()).filter(row => row.codeAgentQueuedInput).length, 1);
    assert.ok(await store.claimNextCodeAgentQueuedMessage(roomId));
  });

  it('does not stop the current task or notify for an older interrupted turn', async () => {
    const { roomId, turn, review, tasks } = await interruptible('goal');
    await review('denied');
    await expireLease(roomId);
    const newer = { ...turn, id: randomUUID(), startedAt: new Date(Date.now() + 1000).toISOString() };
    await store.upsertRoomAgentTurn({ ...newer, status: 'complete' });
    await store.failInterruptedRoomAgentTurns();
    await restartAndRace();
    assert.equal((await tasks.detail(owner, roomId)).room.personalAgentTaskStatus, 'complete');
    assert.equal((await store.readPersonalAgentNotifications(owner)).total, 0);
    const next = await enqueue(roomId, 'Next question');
    assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, next.id);
  });

  for (const action of ['pause', 'cancel'] as const) {
    it('preserves an explicit ' + action + ' when a reviewed turn loses its lease', async () => {
      const { roomId, tasks, review, fail } = await interruptible('task');
      await review('succeeded');
      await enqueue(roomId, 'Later');
      await tasks.control(owner, roomId, { action });
      await fail('crash');
      assert.equal((await tasks.detail(owner, roomId)).room.personalAgentTaskStatus, action === 'pause' ? 'paused' : 'cancelled');
      assert.equal((await store.readPersonalAgentNotifications(owner)).total, 0);
      if (action === 'pause') {
        const resumed = await tasks.control(owner, roomId, { action: 'resume' });
        assert.equal(resumed.room.personalAgentTaskStatus, 'error');
        await restartAndRace();
        assert.equal((await tasks.detail(owner, roomId)).room.personalAgentTaskStatus, 'error');
        assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
      } else {
        await assert.rejects(tasks.control(owner, roomId, { action: 'resume' }), { statusCode: 409 });
      }
    });
  }

  it('does not present a previous turn plan as progress on the running task', async () => {
    const { roomId, turn, tasks } = await round([], 'task');
    const plan = async (turnId: string, step: string, status: 'completed' | 'in_progress') => {
      const steps = [{ step, status }];
      assert.ok(await store.appendMessage({ roomId, id: randomUUID(), clientId: 'ai_assistant', messageType: 'tool_call',
        content: '', turnId, toolName: 'update_plan', toolCallId: randomUUID(), toolArgs: { plan: steps }, timestamp: new Date().toISOString() }));
      return steps;
    };
    const check = async (expected?: Awaited<ReturnType<typeof plan>>) => {
      const listed = (await tasks.list(owner)).tasks.find(room => room.id === roomId)!;
      for (const room of [listed, (await tasks.detail(owner, roomId)).room]) assert.deepEqual(room.personalAgentTaskPlan, expected);
    };
    await check(await plan(turn.id, 'Earlier trip reserved', 'completed'));
    const next = await enqueue(roomId, 'Now check trains');
    assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, next.id);
    const running = await start(roomId, next.id);
    await check();
    await check(await plan(running.turnId, 'Train booking', 'in_progress'));
  });

  it('only indicates execution for a current review without another decision to make', async () => {
    const { roomId, tasks, review } = await round([], 'main');
    const check = async (executing: true | undefined, status = 'waiting_review') => {
      const listed = (await store.readPersonalAgentRooms(owner)).find(room => room.id === roomId)!;
      for (const room of [listed, (await tasks.detail(owner, roomId)).room]) {
        assert.equal(room.personalAgentTaskStatus, status);
        assert.equal(room.personalAgentActionExecuting, executing);
      }
    };
    await review('awaiting_review', { sourceTurnId: 'older' });
    await review('executing');
    await check(true);
    await review('awaiting_review', { expiresAt:'2000-01-01T00:00:00Z' });
    await check(true);
    const sibling = await review('awaiting_review');
    await check(undefined);
    await succeed(sibling);
    await check(true);
    await tasks.control(owner, roomId, { action: 'pause' });
    await check(undefined, 'paused');
  });

  it('keeps the question reachable, runs the answer first, then runs each manual input in order', async () => {
    const source = await round(['City?']);
    const { roomId } = source;
    const first = await enqueue(roomId, 'First addition'), second = await enqueue(roomId, 'Second addition');
    await assertWaiting(source, 'waiting_input');
    const [item] = (await store.readPersonalAgentPending(owner, { limit: 10, offset: 0 })).items;
    assert.equal(item.id, source.inputIds[0]);
    assert.equal((await source.tasks.detail(owner, roomId, undefined, item.id)).requests[0].question, 'City?');
    await source.answer(0, 'Seattle');
    const summary = (await source.messages()).find(message => message.content.includes('Seattle'))!;
    for (const expected of [summary, first, second]) {
      const claim = await store.claimNextCodeAgentQueuedMessage(roomId);
      assert.equal(claim?.message.id, expected.id);
      const run = await start(roomId, expected.id);
      const input = run.prompt?.codeAgentQueuedInput;
      if (expected === summary) {
        assert.equal(input?.personalAgentContinuation, true);
        assert.equal(input.state, 'started');
        assert.equal(input.turnId, run.turnId);
      } else assert.equal(input, undefined);
      await run.finish();
    }
    await restartAndRace();
    assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
  });

  it('pages delivered history before a summary without using pending inputs as boundaries', async () => {
    const source = await round(['City?']);
    const { roomId } = source;
    const saved = async (content: string) => {
      const message = createUserMessage({ id: randomUUID(), clientId: owner, roomId, content });
      assert.ok(await store.appendMessage(message));
      return message.id;
    };
    await enqueue(roomId, 'Hidden before history');
    const oldest = await saved('Older');
    const middle = await enqueue(roomId, 'Hidden between messages');
    const recent = await saved('Recent');
    const a = await enqueue(roomId, 'Addition A'), b = await enqueue(roomId, 'Addition B');
    await source.answer(0, 'Seattle');
    const summary = (await store.claimNextCodeAgentQueuedMessage(roomId))!.message;
    const run = await start(roomId, summary.id);
    const page = async (limit: number, beforeMessageId?: string, agentContext = true) => {
      const result = await store.readMessagePageByRoom(roomId, { limit, beforeMessageId, agentContext });
      assert.ok('oldestMessageId' in result);
      return [result.messages.map(message => message.id), result.oldestMessageId, result.hasMore];
    };
    assert.deepEqual(await page(4, summary.id, false), [[middle.id, recent, a.id, b.id], middle.id, true]);
    assert.deepEqual(await page(1, summary.id), [[recent], recent, true]);
    assert.deepEqual(await page(2, summary.id), [[oldest, recent], oldest, false]);
    assert.deepEqual(await page(1), [[summary.id], summary.id, true]);
    await run.finish();
  });

  for (const paused of [false, true]) {
    it('holds a supplement through early answers and review' + (paused ? ' after interrupted resume' : ''), async () => {
      const source = await round([], 'task', true);
      const { roomId, tasks, turn } = source;
      const run = await start(roomId, undefined, turn.id);
      const manual = await enqueue(roomId, 'Also check luggage');
      const { request } = await tasks.request({ clientId: owner, roomId, turnId: turn.id }, { question: 'Seat?' });
      await tasks.answer(owner, roomId, request.id, { text: 'Window' });
      const review = await source.review(paused ? 'executing' : 'awaiting_review');
      if (paused) await tasks.control(owner, roomId, { action: 'pause' });
      await run.finish(paused ? 'cancelled' : 'complete');
      if (paused) {
        assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
        const resumed = await tasks.control(owner, roomId, { action: 'resume' });
        assert.equal(resumed.room.personalAgentTaskStatus, 'waiting_review');
      }
      await assertWaiting(source, 'waiting_review');
      await succeed(review);
      assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null, 'still waiting for aggregation');
      await restartAndRace();
      const summary = await store.claimNextCodeAgentQueuedMessage(roomId);
      assert.ok(summary);
      assert.match(summary.message.content, /Window/);
      assert.ok(summary.message.content.includes(review.id));
      await (await start(roomId, summary.message.id)).finish();
      assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, manual.id);
    });
  }

  it('fences a manual input claimed by an older App before aggregation and after restart', async () => {
    const source = await round(['Date?'], 'main', true);
    const { roomId } = source;
    const manual = await enqueue(roomId, 'Preclaimed');
    await pool.query(`UPDATE room_messages SET code_agent_queued_input=jsonb_set(code_agent_queued_input,'{state}','"starting"'),
      updated_at=now()-interval '5 minutes' WHERE room_id=$1 AND id=$2`, [roomId, manual.id]);
    await source.answer(0, 'Tomorrow');
    await source.complete();
    assert.equal((await begin(roomId, manual.id)).outcome, 'busy');
    await restartAndRace();
    assert.equal((await begin(roomId, manual.id)).outcome, 'busy');
    assert.equal((await store.readRoomAgentTurns(roomId)).length, 1);
    assert.equal(await store.hasActiveCodeAgentRoomLease(roomId, new Date().toISOString()), false);
    assert.equal(await store.recoverStaleCodeAgentQueuedMessages(new Date().toISOString()), 1);
    const next = await new PostgresStore(pool, logger as any).claimNextCodeAgentQueuedMessage(roomId);
    assert.match(next!.message.content, /Tomorrow/);
  });

  it('never skips a locked or already claimed receipt, even across two App connections', async () => {
    const source = await round();
    const { roomId } = source;
    await source.review('succeeded');
    const manual = await enqueue(roomId, 'Next');
    assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null, 'unaggregated receipt must go first');
    await restartAndRace();
    const [, summary] = await source.messages();
    const peerPool = createPeerPool();
    const peer = new PostgresStore(peerPool, { ...logger, error: (message: string) => assert.fail(message) } as any);
    try {
      const lock = await pool.connect();
      try {
        await lock.query('BEGIN');
        const locked = await lock.query('SELECT id FROM room_messages WHERE room_id=$1 AND id=$2 FOR UPDATE', [roomId, summary.id]);
        assert.equal(locked.rowCount, 1);
        assert.equal(await peer.claimNextCodeAgentQueuedMessage(roomId), null);
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      const claims = await Promise.all([store, peer].map(app => app.claimNextCodeAgentQueuedMessage(roomId)));
      assert.deepEqual(claims.flatMap(claim => claim ? [claim.message.id] : []), [summary.id]);
      assert.equal(await peer.claimNextCodeAgentQueuedMessage(roomId), null);
      await (await start(roomId, summary.id)).finish();
      assert.equal((await peer.claimNextCodeAgentQueuedMessage(roomId))?.message.id, manual.id);
    } finally { await peerPool.end?.(); }
  });

  for (const kind of ['answer', 'receipt'] as const) {
    it('protects the ' + kind + ' summary while allowing manual edits and cancellation', async () => {
      const source = await round(kind === 'answer' ? ['Seat?'] : []);
      const { roomId } = source;
      const manual = await enqueue(roomId, 'Editable');
      if (kind === 'answer') await source.answer(0, 'Window');
      else await source.review('succeeded');
      await restartAndRace();
      const [, summary] = await source.messages();
      const queuedInput = summary.codeAgentQueuedInput!;
      assert.equal(await store.updateCodeAgentQueuedMessage(roomId, summary.id, {
        expectedState: 'queued', queuedInput, content: 'Replaced',
      }), null);
      assert.equal(await store.updateCodeAgentQueuedMessage(roomId, summary.id, {
        expectedState: 'queued', queuedInput: { ...queuedInput, state: 'steering' },
      }), null);
      assert.equal(await store.deleteCodeAgentQueuedMessage(roomId, summary.id), null);
      const head = await store.readRoomEventHead(roomId);
      assert.equal(await store.updateCodeAgentQueuedMessage(roomId, manual.id, {
        expectedState: 'queued', queuedInput: { ...manual.codeAgentQueuedInput!, state: 'steering' },
      }), null);
      assert.equal(await store.readRoomEventHead(roomId), head);
      const edited = await store.updateCodeAgentQueuedMessage(roomId, manual.id, {
        expectedState: 'queued', queuedInput: manual.codeAgentQueuedInput!, content: 'Edited',
      });
      assert.equal(edited?.updatedMessage?.content, 'Edited');
      assert.ok((await store.deleteCodeAgentQueuedMessage(roomId, manual.id))?.deleted);
      await restartAndRace();
      const [remaining] = await source.messages();
      assert.equal(remaining.id, summary.id);
      assert.equal(remaining.content, summary.content);
      assert.equal(remaining.codeAgentQueuedInput?.state, 'queued');
      assert.equal(queuedInput.personalAgentContinuation, true);
    });
  }

  it('does not hold later manual work for a deleted or consumed legacy receipt', async () => {
    const source = await round();
    const { roomId } = source;
    const old = await enqueue(roomId, 'Legacy receipt');
    await source.review('succeeded', { taskContinuationMessageId: old.id });
    await source.review('succeeded', { taskContinuationMessageId: randomUUID() });
    await pool.query('UPDATE room_messages SET code_agent_queued_input=NULL WHERE room_id=$1 AND id=$2', [roomId, old.id]);
    const next = await enqueue(roomId, 'New work');
    await restartAndRace();
    assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, next.id);
    await (await start(roomId, next.id)).finish();
  });

  it('keeps ordinary workspace queue inputs usable without personal-agent metadata', async () => {
    const roomId = randomUUID();
    assert.ok(await store.saveRoom(createRoomRecord({ roomId, name: 'Workspace', creatorId: owner, type: 'codeAgent' })));
    const first = await enqueue(roomId, 'First'), second = await enqueue(roomId, 'Second');
    assert.equal((await store.claimNextCodeAgentQueuedMessage(roomId))?.message.id, first.id);
    const run = await start(roomId, first.id);
    assert.equal(run.prompt?.codeAgentQueuedInput, undefined);
    await run.finish();
    assert.ok((await store.deleteCodeAgentQueuedMessage(roomId, second.id))?.deleted);
  });

  for (const status of ['denied', 'cancelled'] as const) {
    it('keeps supplements from restarting a ' + status + ' task', async () => {
      const source = await round([], 'task');
      const { roomId } = source;
      const manual = await enqueue(roomId, 'Still queued');
      await source.review(status === 'denied' ? 'denied' : 'awaiting_review');
      if (status === 'cancelled') await source.tasks.control(owner, roomId, { action: 'cancel' });
      assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
      await restartAndRace();
      assert.equal(await store.claimNextCodeAgentQueuedMessage(roomId), null);
      assert.equal((await store.getRoomById(roomId))?.personalAgentTaskControl, status === 'denied' ? 'error' : 'cancelled');
      assert.deepEqual((await source.messages()).map(message => message.id), [manual.id]);
    });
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

  for (const phase of ['running', 'queued', 'claimed', 'begun', 'finished']) {
    it('returns one first answer and signals once when the other device reaches ' + phase, async () => {
      const source = await round(['City?'], phase === 'running' ? 'main' : 'side', phase === 'running');
      const { roomId, inputIds } = source;
      const peerPool = createPeerPool();
      const peer = new PostgresStore(peerPool, logger as any);
      const signals: string[] = [];
      let wakes = 0;
      const app = (db: PostgresStore) => new CompositeRoomStore(db, {} as RealtimeRoomStore, undefined, id => signals.push(id));
      const fast = app(store), slow = app(peer);
      const answer = (db: CompositeRoomStore, text: string) => new PersonalAgentTaskService(db, {
        create: (...args) => scheduler().createQueuedMessage(...args), wake: async () => { wakes++; },
      }).answer(owner, roomId, inputIds[0], { text });
      let first: Awaited<ReturnType<typeof answer>> | undefined;
      let run: Awaited<ReturnType<typeof start>> | undefined;
      // Delay only the second device's unanswered snapshot. The first device and worker use real transactions.
      slow.readPersonalAgentInputRequest = async (...args) => {
        const snapshot = await peer.readPersonalAgentInputRequest(...args);
        assert.ok(snapshot && !snapshot.answeredAt);
        first = await answer(fast, 'Seattle');
        if (phase !== 'running' && phase !== 'queued') {
          const claim = await store.claimNextCodeAgentQueuedMessage(roomId);
          assert.ok(claim);
          if (phase !== 'claimed') run = await start(roomId, claim.message.id);
          if (phase === 'finished') await run!.finish();
        }
        return snapshot;
      };
      try {
        const result = await answer(slow, phase === 'begun' ? 'Seattle' : 'Portland');
        assert.deepEqual(result, first);
        assert.deepEqual(Object.keys(result), ['request']);
        assert.equal(result.request.answer?.text, 'Seattle');
        assert.deepEqual(await answer(fast, 'Retry'), first);
        assert.deepEqual(signals, [owner]);
        assert.equal(wakes, phase === 'running' ? 0 : 1);
        if (phase === 'running') await source.complete();
        if (phase === 'begun') await run!.finish();
        await restartAndRace();
        const summaries = (await source.messages()).filter(item => item.codeAgentQueuedInput?.personalAgentContinuation);
        assert.equal(summaries.length, 1);
        assert.match(summaries[0].content, /Seattle/);
        assert.doesNotMatch(summaries[0].content, /Portland|Retry/);
      } finally { await peerPool.end?.(); }
    });
  }

  it('keeps owner and room boundaries and rejects new answers after pause or cancellation', async () => {
    const { roomId, tasks, answer, inputIds, messages } = await round(['City?', 'Date?']);
    const saved = await answer(0, 'Seattle');
    const otherRoom = (await store.getPersonalAgentProfile(owner))!.mainRoomId;
    await assert.rejects(tasks.answer(randomUUID(), roomId, inputIds[0], {}), { statusCode: 404 });
    await assert.rejects(tasks.answer(owner, otherRoom, inputIds[0], {}), { statusCode: 404 });
    await assert.rejects(tasks.answer(owner, roomId, inputIds[1], { fields: { extra: true } }), /Unknown requested field/);
    for (const action of ['pause', 'cancel']) {
      await tasks.control(owner, roomId, { action });
      assert.deepEqual(await answer(0, 'Portland'), saved);
      await assert.rejects(answer(1, 'Tomorrow'), { statusCode: 409 });
      assert.equal((await store.readPersonalAgentInputRequest(owner, roomId, inputIds[1]))?.answeredAt, undefined);
    }
    await restartAndRace();
    assert.deepEqual(await messages(), []);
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
    assert.equal(existing.codeAgentQueuedInput?.personalAgentContinuation, undefined);
    assert.equal(await store.deleteCodeAgentQueuedMessage(source.roomId, existing.id), null);
    // A pre-upgrade worker could die between setting steering and contacting the runner.
    await pool.query(`UPDATE room_messages SET updated_at=now()-interval '5 minutes',
      code_agent_queued_input=jsonb_set(code_agent_queued_input,'{state}','"steering"')
      WHERE room_id=$1 AND id=$2`, [source.roomId, existing.id]);
    await enqueue(source.roomId, 'Later manual request');
    const restarted = new PostgresStore(pool, logger as any);
    assert.equal(await restarted.claimNextCodeAgentQueuedMessage(source.roomId), null);
    assert.equal(await restarted.recoverStaleCodeAgentQueuedMessages(new Date().toISOString()), 1);
    const claim = await store.claimNextCodeAgentQueuedMessage(source.roomId);
    const input = claim?.message.codeAgentQueuedInput;
    assert.equal(input?.personalAgentContinuation, true);
    // A failed worker handoff must still be able to restore the protected input.
    const restored = await store.updateCodeAgentQueuedMessage(source.roomId, existing.id, {
      expectedState: 'starting', queuedInput: { ...input, state: 'queued' },
    });
    assert.equal(restored?.updatedMessage?.codeAgentQueuedInput?.personalAgentContinuation, true);
    assert.equal((await store.claimNextCodeAgentQueuedMessage(source.roomId))?.message.id, existing.id);
  });
});
