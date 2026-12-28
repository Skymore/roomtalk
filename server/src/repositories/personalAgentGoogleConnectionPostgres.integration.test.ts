import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { Logger } from '../logger';
import type { PersonalGoogleRecord } from '../services/personalAgentGoogleTypes';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';
import { createPostgresPool } from './postgresPool';
import { type PostgresPool, PostgresStore } from './postgresStore';
import { CompositeRoomStore, type RealtimeRoomStore } from './store';

const url = isolatedPostgresTestUrl();

describe('Google connection and task review transactions', { skip: !url }, () => {
  const logger = new Logger('GoogleConnectionTest');
  const signals: string[] = [];
  let pool: PostgresPool, peerPool: PostgresPool, db: PostgresStore, peer: PostgresStore;
  let store: CompositeRoomStore, second: CompositeRoomStore;
  let owner: string, roomId: string, turnId: string;
  const composite = (database: PostgresStore) => new CompositeRoomStore(database, {} as RealtimeRoomStore,
    undefined, clientId => { signals.push(clientId); });
  before(async () => {
    pool = createPostgresPool(url!, logger);
    const other = new URL(url!);
    other.searchParams.set('options', other.searchParams.get('options') + ' -clock_timeout=250');
    peerPool = createPostgresPool(other.toString(), logger);
    db = new PostgresStore(pool, logger);
    peer = new PostgresStore(peerPool, logger);
    await db.initializeSchema();
    store = composite(db);
    second = composite(peer);
  });
  beforeEach(async () => {
    owner = randomUUID();
    turnId = randomUUID();
    const now = new Date().toISOString();
    await db.createPasswordAccountForClient({ clientId: owner, accountId: owner, now });
    await db.ensurePersonalAgentProfile(owner);
    roomId = (await db.createPersonalAgentThread(owner, 'Travel')).id;
    await db.upsertRoomAgentTurn({ id: turnId, roomId, startedAt: now, updatedAt: now,
      status: 'complete', backend: 'codex-app-server', assistantName: 'Agent' });
    const pending = await db.rotatePersonalGoogleCredential(owner, 'start');
    assert.ok(await db.savePersonalGoogleCredential({ ...pending, generation: 'connected', connectionId: 'first' }, 'start'));
    signals.length = 0;
  });
  afterEach(async () => {
    await pool.query('DELETE FROM rooms WHERE creator_id=$1', [owner]);
    await pool.query('DELETE FROM accounts WHERE id=$1', [owner]);
  });
  after(async () => { await Promise.all([pool.end?.(), peerPool.end?.()]); });

  function action(standalone = false, id: string = randomUUID()): PersonalGoogleRecord {
    const now = new Date().toISOString();
    return { id, clientId: owner, kind: 'action', connectionId: 'first', updatedAt: now,
      data: { id, status: 'awaiting_review', connectionId: 'first', createdAt: now,
        expiresAt: new Date(Date.now() + 1800000).toISOString(),
        ...(!standalone && { sourceRoomId: roomId, sourceTurnId: turnId }) } };
  }
  const record = async (id: string) => (await peer.readPersonalGoogleRecords(owner, 'action', id))[0];
  const pending = async () => (await peer.readPersonalAgentPending(owner, { limit: 10, offset: 0 })).total;

  it('only invalidates linked waiting reviews on a committed replacement, never an in-flight receipt', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    const standalone = (await db.savePersonalGoogleRecord(action(true)))!;
    const next = (await db.savePersonalGoogleRecord(action()))!;
    const executing = (await peer.claimPersonalGoogleAction(owner, next.id, next.updatedAt, 'executing'))!;
    const unknown = action(), historical = action();
    unknown.data.status = 'outcome_unknown';
    delete historical.connectionId;
    delete historical.data.connectionId;
    const prior = (await db.savePersonalGoogleRecord(unknown))!;
    const unbound = (await db.savePersonalGoogleRecord(historical))!;
    const started = await store.rotatePersonalGoogleCredential(owner, 'reconnect');
    const replacement = { ...started, generation: 'new', connectionId: 'second' };
    assert.equal(started.connectionId, 'first');
    assert.equal(await second.savePersonalGoogleCredential(replacement, 'connected'), false);
    assert.equal(await pending(), 2);
    assert.deepEqual(signals, []);
    assert.ok(await store.savePersonalGoogleCredential(replacement, started.generation));
    assert.equal(await second.disconnectPersonalGoogleCredential(owner, 'first', 'stale'), false);
    assert.equal(await second.disconnectPersonalGoogleCredential(owner, null, 'stale'), false);
    assert.deepEqual(await peer.readPersonalGoogleCredential(owner), replacement);
    assert.deepEqual(signals, [owner]);
    assert.equal(await pending(), 0);
    const failed = await record(linked.id);
    assert.equal(failed.data.status, 'failed');
    assert.match(String(failed.data.error), /not (sent|executed)|no action was (sent|executed)/i);
    assert.ok(failed.updatedAt > linked.updatedAt);
    assert.equal(await peer.readPersonalAgentReview(owner, standalone.id), null);
    assert.deepEqual(await record(standalone.id), standalone);
    assert.equal((await peer.readPersonalGoogleRecords(owner, 'action')).some(item => item.id === standalone.id), false);
    for (const status of ['expired', 'denied']) {
      assert.equal(await peer.claimPersonalGoogleAction(owner, standalone.id, standalone.updatedAt, status), null);
    }
    await pool.query(`UPDATE personal_google_records SET data=data || '{"expiresAt":"2020-01-01T00:00:00Z"}'::jsonb
      WHERE client_id=$1 AND id=$2`, [owner, standalone.id]);
    await peer.readReadyPersonalAgentRounds();
    assert.equal((await record(standalone.id)).data.status, 'expired');
    assert.equal(await peer.readPersonalAgentReview(owner, standalone.id), null);
    assert.equal((await peer.readPersonalGoogleRecords(owner, 'action')).some(item => item.id === standalone.id), false);
    assert.deepEqual(await record(unbound.id), unbound);
    assert.deepEqual(await record(prior.id), prior);
    assert.deepEqual(await record(next.id), executing);
    assert.ok(await peer.savePersonalGoogleRecord({ ...executing, data: { ...executing.data, status: 'succeeded' } }, executing.updatedAt));
    assert.equal((await record(next.id)).data.status, 'succeeded');
  });

  it('disconnects a matching connection once and can invalidate an unfinished OAuth flow', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    const results = await Promise.all([store.disconnectPersonalGoogleCredential(owner, 'first', 'one'),
      second.disconnectPersonalGoogleCredential(owner, 'first', 'two')]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal((await record(linked.id)).data.status, 'failed');
    assert.deepEqual(signals, [owner]);
    const started = await store.rotatePersonalGoogleCredential(owner, 'pending');
    assert.equal(started.connectionId, null);
    assert.ok(await second.disconnectPersonalGoogleCredential(owner, null, 'cancelled'));
    assert.equal(await store.savePersonalGoogleCredential({ ...started, connectionId: 'late' }, started.generation), false);
    assert.deepEqual(signals, [owner, owner]);
  });

  it('rolls back both credential writes if closing reviews fails', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    const credential = (await db.readPersonalGoogleCredential(owner))!;
    await pool.query("ALTER TABLE personal_google_records ADD CONSTRAINT reject_failed CHECK(data->>'status' <> 'failed') NOT VALID");
    try {
      await assert.rejects(store.disconnectPersonalGoogleCredential(owner, 'first', 'clear'), { code: '23514' });
      await assert.rejects(store.savePersonalGoogleCredential({ ...credential, connectionId: 'new' }, credential.generation), { code: '23514' });
      assert.deepEqual(await peer.readPersonalGoogleCredential(owner), credential);
      assert.deepEqual(await record(linked.id), linked);
      assert.deepEqual(signals, []);
    } finally {
      await pool.query('ALTER TABLE personal_google_records DROP CONSTRAINT reject_failed');
    }
  });

  it('serializes proposals and execution claims behind a credential change', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    const standalone = action(true), proposal = action();
    await pool.query("UPDATE room_agent_turns SET status='running' WHERE room_id=$1", [roomId]);
    assert.ok(await db.acquireCodeAgentRoomLease(roomId, turnId, 'worker', new Date().toISOString(), 60000));
    const writes = [() => second.savePersonalGoogleRecord(standalone),
      () => second.savePersonalGoogleRecord(proposal, undefined, { roomId, turnId }),
      () => second.claimPersonalGoogleAction(owner, linked.id, linked.updatedAt, 'executing')];
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query("UPDATE personal_google_credentials SET connection_id='new' WHERE client_id=$1", [owner]);
      for (const write of writes) await assert.rejects(write(), { code: '55P03' });
      await locker.query('COMMIT');
    } catch (error) {
      await locker.query('ROLLBACK');
      throw error;
    } finally { locker.release(); }
    for (const write of writes) assert.equal(await write(), null);
    assert.deepEqual(await peer.readPersonalGoogleRecords(owner, 'action'), [linked]);
    assert.deepEqual(signals, []);
  });

  it('keeps a paused task and its unanswered question after disconnect', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    const input = randomUUID();
    await pool.query(`INSERT INTO personal_agent_input_requests(id,client_id,room_id,turn_id,question,fields)
      VALUES($1,$2,$3,$4,'When?','[]')`, [input, owner, roomId, turnId]);
    await pool.query("UPDATE rooms SET personal_agent_task_control='paused' WHERE id=$1", [roomId]);
    assert.ok(await second.disconnectPersonalGoogleCredential(owner, 'first', 'clear'));
    assert.equal((await record(linked.id)).data.status, 'failed');
    assert.deepEqual(await db.readReadyPersonalAgentRounds(), []);
    assert.equal((await db.readPersonalAgentRooms(owner)).find(room => room.id === roomId)?.personalAgentTaskStatus, 'paused');
    assert.equal((await db.readPersonalAgentInputRequest(owner, roomId, input))?.question, 'When?');
    assert.equal((await db.readPersonalAgentNotifications(owner)).total, 0);
  });

  for (const operation of ['disconnect', 'cancel goal', 'recover interruption']) {
    it('locks reviews in ID order on ' + operation, async () => {
      const now = new Date().toISOString();
      const goal = await db.savePersonalAgentGoal({ id: randomUUID(), clientId: owner, title: 'Trip', prompt: 'Plan a trip',
        schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now });
      await pool.query('UPDATE rooms SET personal_agent_goal_id=$2 WHERE id=$1', [roomId, goal.id]);
      await pool.query("UPDATE room_agent_turns SET status='running' WHERE room_id=$1", [roomId]);
      // Insert in reverse order. While blocked on a, no path may already hold z.
      for (const id of ['z', 'a']) assert.ok(await db.savePersonalGoogleRecord(action(false, id)));
      const scan = new URL(url!);
      scan.searchParams.set('options', scan.searchParams.get('options') + ' -cenable_indexscan=off -cenable_bitmapscan=off');
      const writerPool = createPostgresPool(scan.toString(), logger);
      const writer = new PostgresStore(writerPool, logger);
      const locker = await pool.connect();
      let work: Promise<unknown> | undefined;
      try {
        await locker.query('BEGIN');
        await locker.query("SELECT 1 FROM personal_google_records WHERE client_id=$1 AND id='a' FOR UPDATE", [owner]);
        work = operation === 'disconnect' ? writer.disconnectPersonalGoogleCredential(owner, 'first', 'clear')
          : operation === 'cancel goal' ? writer.stopPersonalAgentGoal(owner, goal.id, goal.updatedAt, false)
          : writer.failInterruptedRoomAgentTurns();
        const deadline = Date.now() + 5000;
        while (!(await locker.query(`SELECT 1 FROM pg_locks WHERE locktype='transactionid'
          AND transactionid=pg_current_xact_id()::xid AND NOT granted`)).rows.length) {
          assert.ok(Date.now() < deadline, 'the mutation must reach the first action');
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        await peerPool.query("SELECT 1 FROM personal_google_records WHERE client_id=$1 AND id='z' FOR UPDATE NOWAIT", [owner]);
      } finally {
        await locker.query('ROLLBACK');
        locker.release();
        try { await work; } finally { await writerPool.end?.(); }
      }
      for (const id of ['a', 'z']) assert.equal((await record(id)).data.status, operation === 'disconnect' ? 'failed' : 'denied');
    });
  }

  it('recovers previously disconnected tasks once across scheduler restarts without requeueing', async () => {
    const linked = (await db.savePersonalGoogleRecord(action()))!;
    await pool.query('DELETE FROM personal_google_credentials WHERE client_id=$1', [owner]);
    const status = async () => (await db.readPersonalAgentRooms(owner)).find(room => room.id === roomId)?.personalAgentTaskStatus;
    assert.equal(await pending(), 0);
    assert.equal(await status(), 'waiting_review');
    const tick = (source: CompositeRoomStore) => new PersonalAgentScheduler(source, { resumeQueuedTurns: async () => {} }, logger, {
      selectedModel: { id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: '' },
    }).tick();
    await Promise.all([tick(store), tick(second)]);
    await tick(store);
    const failed = await record(linked.id);
    assert.equal(failed.data.status, 'failed');
    assert.equal(failed.data.taskOutcomeRecorded, true);
    assert.equal(await status(), 'error');
    assert.deepEqual((await db.readPersonalAgentNotifications(owner)).notifications.map(row => row.kind), ['task_error']);
    assert.deepEqual(await db.readMessagesByRoom(roomId), []);
  });
});
