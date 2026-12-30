import assert from 'assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { AICost, MediaAsset, Message, Room, RoomAgentTurn } from '../types';
import { POSTGRES_MIGRATIONS, POSTGRES_SCHEMA_SQL } from './postgresSchema';
import { PostgresClient, PostgresPool, PostgresQueryResult, PostgresStore } from './postgresStore';

type QueryCall = {
  sql: string;
  params?: unknown[];
};

type ScriptedResult = {
  rows?: unknown[];
  rowCount?: number | null;
  error?: Error;
  assertCall?: (call: QueryCall) => void;
};

class ScriptedExecutor {
  calls: QueryCall[] = [];

  constructor(private readonly results: ScriptedResult[] = []) {}

  async query<T = any>(sql: string, params?: unknown[]): Promise<PostgresQueryResult<T>> {
    const call = { sql, params };
    this.calls.push(call);
    const result = this.results.shift() || {};
    result.assertCall?.(call);
    if (result.error) {
      throw result.error;
    }

    return {
      rows: (result.rows || []) as T[],
      rowCount: result.rowCount ?? ((result.rows || []).length),
    };
  }
}

class ScriptedClient extends ScriptedExecutor implements PostgresClient {
  released = false;

  release() {
    this.released = true;
  }
}

class ScriptedPool extends ScriptedExecutor implements PostgresPool {
  connectCalls = 0;

  constructor(
    poolResults: ScriptedResult[] = [],
    readonly client = new ScriptedClient()
  ) {
    super(poolResults);
  }

  async connect(): Promise<PostgresClient> {
    this.connectCalls++;
    return this.client;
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

const roomRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  created_at: '2026-05-03T00:00:00.000Z',
  last_activity_at: '2026-05-03T00:00:00.000Z',
  creator_id: 'client-1',
  ...overrides,
});

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'message-1',
  clientId: 'client-1',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-04T00:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const mediaAsset = (overrides: Partial<MediaAsset> = {}): MediaAsset => ({
  id: 'asset-1',
  roomId: 'room-1',
  messageId: 'message-1',
  objectKey: 'rooms/room-1/media/image/asset-1',
  kind: 'image',
  mimeType: 'image/webp',
  byteSize: 123,
  createdAt: '2026-05-04T00:00:00.000Z',
  ...overrides,
});

const cost = (totalUsd: number): AICost => ({
  currency: 'USD',
  inputUsd: totalUsd,
  outputUsd: 0,
  totalUsd,
  inputPerMillion: 1,
  outputPerMillion: 1,
  estimated: false,
});

describe('PostgresStore', () => {
  it('propagates failed task reads without changing ordinary room reads', async () => {
    const failure = new Error('read failed');
    const pool = new ScriptedPool(Array(6).fill({error:failure}));
    const store = new PostgresStore(pool, logger as any);
    await assert.rejects(store.readRoomByIdStrict('room'), failure);
    await assert.rejects(store.readPersonalAgentTaskTurns('room'), failure);
    await assert.rejects(store.readPersonalAgentTaskMessages('room'), failure);
    assert.equal(await store.getRoomById('room'), null);
    assert.deepEqual(await store.readRoomAgentTurns('room'), []);
    assert.deepEqual(await store.readMessagePageByRoom('room'), {roomId:'room', messages:[], hasMore:false});
  });

  it('serializes schema migration checks without rerunning applied DDL', async () => {
    const requiredMigrationCount = POSTGRES_MIGRATIONS.length + 1;
    const clientResults: ScriptedResult[] = [
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /roomtalk_schema_initialization/) },
      { rowCount: 0 }, // CREATE TABLE schema_migrations
      { rowCount: 0, assertCall: call => assert.match(call.sql, /ADD COLUMN IF NOT EXISTS checksum/) },
    ];
    for (let i = 0; i < requiredMigrationCount; i++) {
      clientResults.push({ rows: [{ checksum: null }], assertCall: call => assert.match(call.sql, /SELECT checksum FROM schema_migrations/) });
      clientResults.push({ rowCount: 1, assertCall: call => assert.match(call.sql, /UPDATE schema_migrations SET checksum/) });
    }
    clientResults.push({ rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') });
    const client = new ScriptedClient(clientResults);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    await store.initializeSchema();

    assert.equal(client.calls.filter(call => call.sql === POSTGRES_SCHEMA_SQL[0]).length, 0);
    assert.equal(client.calls.filter(call => /UPDATE schema_migrations SET checksum/.test(call.sql)).length, requiredMigrationCount);
    assert.equal(pool.connectCalls, 1);
    assert.equal(client.released, true);
    // The one-time backfill no longer lives in the always-rerun DDL.
    assert.ok(POSTGRES_SCHEMA_SQL.every(sql => !/INSERT INTO room_members/.test(sql)));
  });

  it('normalizes legacy media message types before narrowing the message type check', () => {
    const dropIndex = POSTGRES_SCHEMA_SQL.findIndex(sql => /DROP CONSTRAINT IF EXISTS room_messages_message_type_check/.test(sql));
    const normalizeIndex = POSTGRES_SCHEMA_SQL.findIndex(sql => /SET message_type = 'media'/.test(sql));
    const addIndex = POSTGRES_SCHEMA_SQL.findIndex(sql => /ADD CONSTRAINT room_messages_message_type_check/.test(sql));

    assert.ok(dropIndex >= 0);
    assert.ok(normalizeIndex > dropIndex);
    assert.ok(addIndex > normalizeIndex);
    assert.match(POSTGRES_SCHEMA_SQL[normalizeIndex], /message_type IN \('image', 'voice', 'audio', 'video'\)/);
  });

  it('keeps the production initial schema immutable and widens agent backends in a later migration', () => {
    const initialSchemaChecksum = createHash('sha256')
      .update(POSTGRES_SCHEMA_SQL.join('\u0000'))
      .digest('hex');
    const backendMigration = POSTGRES_MIGRATIONS.find(migration => migration.id === '0018_expand_code_agent_backends');

    assert.equal(initialSchemaChecksum, '466d7ef0776b0f2593555a1400ab8a977644937dff3779e0c92f5517777c2fd9');
    assert.ok(backendMigration);
    assert.match(backendMigration.sql, /rooms_code_agent_backend_check/);
    assert.match(backendMigration.sql, /room_agent_turns_backend_check/);
    assert.match(backendMigration.sql, /'opencode', 'hermes-agent'/);
  });

  it('adds an independent idempotency ledger for room model usage', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0022_room_ai_usage_events');
    assert.ok(migration);
    assert.match(migration.sql, /CREATE TABLE IF NOT EXISTS room_ai_usage_events/);
    assert.match(migration.sql, /id TEXT PRIMARY KEY/);
    assert.match(migration.sql, /room_id TEXT NOT NULL REFERENCES rooms/);
    assert.match(migration.sql, /turn\.backend IN \('opencode', 'hermes-agent'\)/);
    assert.match(migration.sql, /turn\.status IN \('error', 'cancelled'\)/);
  });

  it('adds immutable public positions to new room message after-images without rewriting retained events', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0023_room_event_message_positions');
    assert.ok(migration);
    assert.match(migration.sql, /BEFORE INSERT ON room_events/);
    assert.match(migration.sql, /jsonb_build_object\('position', message_row\.position\)/);
    assert.match(migration.sql, /NEW\.event_type = 'messages\.upserted'/);
    assert.doesNotMatch(migration.sql, /UPDATE room_events/);
  });

  it('adds durable reactions to new message after-images without rewriting retained events', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0024_message_reactions');
    assert.ok(migration);
    assert.match(migration.sql, /ADD COLUMN IF NOT EXISTS reactions JSONB/);
    assert.match(migration.sql, /BEFORE INSERT ON room_events/);
    assert.match(migration.sql, /jsonb_build_object\(\s*'reactions'/);
    assert.match(migration.sql, /NEW\.event_type = 'messages\.upserted'/);
    assert.doesNotMatch(migration.sql, /UPDATE room_events/);
  });

  it('adds a durable Codex device-auth restore state in an append-only migration', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0025_codex_device_auth_attempt_generation');
    assert.ok(migration);
    assert.match(migration.sql, /ADD COLUMN IF NOT EXISTS device_auth_restore_status TEXT/);
    assert.match(migration.sql, /DROP CONSTRAINT IF EXISTS codex_connections_device_auth_restore_status_check/);
    assert.match(migration.sql, /IN \('connected', 'reauth_required', 'disconnected'\)/);
    assert.ok(POSTGRES_SCHEMA_SQL.every(sql => !/device_auth_restore_status/.test(sql)));
  });

  it('adds an append-only durable audit table for client online and offline events', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0026_client_presence_events');
    assert.ok(migration);
    assert.match(migration.sql, /CREATE TABLE IF NOT EXISTS client_presence_events/);
    assert.match(migration.sql, /action IN \('online', 'offline'\)/);
    assert.match(migration.sql, /idx_client_presence_events_client_created/);
  });

  it('adds per-member room notification preferences', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0028_room_notification_preferences');
    assert.ok(migration);
    assert.match(migration.sql, /CREATE TABLE IF NOT EXISTS room_notification_preferences/);
    assert.match(migration.sql, /PRIMARY KEY \(room_id, client_id\)/);
    assert.match(migration.sql, /FOREIGN KEY \(room_id, client_id\)/);
    assert.match(migration.sql, /REFERENCES room_members\(room_id, client_id\)\s+ON DELETE CASCADE/);
  });

  it('adds room-scoped member nicknames in an append-only migration', () => {
    const migration = POSTGRES_MIGRATIONS.find(candidate => candidate.id === '0029_room_member_nicknames');
    assert.ok(migration);
    assert.match(migration.sql, /ALTER TABLE room_members/);
    assert.match(migration.sql, /ADD COLUMN IF NOT EXISTS nickname TEXT/);
    const initialRoomMembers = POSTGRES_SCHEMA_SQL.find(sql => /CREATE TABLE IF NOT EXISTS room_members/.test(sql));
    assert.ok(initialRoomMembers);
    assert.doesNotMatch(initialRoomMembers, /nickname/);
  });

  it('persists a client presence event with a database timestamp', async () => {
    const pool = new ScriptedPool([{
      rowCount: 1,
      assertCall(call) {
        assert.match(call.sql, /INSERT INTO client_presence_events/);
        assert.match(call.sql, /clock_timestamp\(\)/);
        assert.deepEqual(call.params?.slice(1), [
          'client-1',
          'socket-1',
          'browser-1',
          'offline',
          'transport close',
        ]);
      },
    }]);
    const store = new PostgresStore(pool, logger as any);

    await store.recordClientPresenceEvent({
      clientId: 'client-1',
      socketId: 'socket-1',
      browserInstanceId: 'browser-1',
      action: 'offline',
      reason: 'transport close',
    });
  });

  it('settles one room model usage event and increments the total in the same transaction', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /pg_advisory_xact_lock/) },
      { rows: [], assertCall: call => assert.match(call.sql, /FROM room_ai_usage_events/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /INSERT INTO room_ai_usage_events/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /INSERT INTO room_ai_cost_totals/) },
      { rows: [{ total_usd: '0.25' }] },
      { rows: [{ total_usd: '0.25' }] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const store = new PostgresStore(new ScriptedPool([], client), logger as any);

    const result = await store.settleRoomAIUsage({
      id: 'code-agent-gateway:token-1:1',
      roomId: 'room-1',
      turnId: 'turn-1',
      costUsd: 0.25,
      provider: 'deepseek',
      modelId: 'deepseek-v4-flash',
      promptTokens: 10,
      completionTokens: 2,
      totalTokens: 12,
      cachedPromptTokens: 4,
    });

    assert.deepEqual(result, {
      id: 'code-agent-gateway:token-1:1',
      roomCostTotal: { roomId: 'room-1', currency: 'USD', totalUsd: 0.25 },
      duplicate: false,
    });
  });

  it('sums every provider settlement for one room turn', async () => {
    const pool = new ScriptedPool([{
      rows: [{
        cost_usd: '0.010415255',
        prompt_tokens: '123937',
        completion_tokens: '505',
        total_tokens: '124442',
        cached_prompt_tokens: '51584',
      }],
      assertCall(call) {
        assert.match(call.sql, /SUM\(cost_usd\)/);
        assert.match(call.sql, /HAVING COUNT\(\*\) > 0/);
        assert.deepEqual(call.params, ['room-1', 'turn-1']);
      },
    }]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.readRoomAIUsageForTurn('room-1', 'turn-1'), {
      roomId: 'room-1',
      turnId: 'turn-1',
      costUsd: 0.010415255,
      promptTokens: 123937,
      completionTokens: 505,
      totalTokens: 124442,
      cachedPromptTokens: 51584,
    });
  });

  it('applies pending migrations exactly once inside the schema transaction', async () => {
    const migrationCount = POSTGRES_MIGRATIONS.length;
    const clientResults: ScriptedResult[] = [
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /roomtalk_schema_initialization/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /CREATE TABLE IF NOT EXISTS schema_migrations/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /ADD COLUMN IF NOT EXISTS checksum/) },
      { rows: [], assertCall: call => assert.match(call.sql, /SELECT checksum FROM schema_migrations/) },
      ...POSTGRES_SCHEMA_SQL.map(() => ({ rowCount: 0 })),
      { rowCount: 0, assertCall: call => assert.match(call.sql, /INSERT INTO schema_migrations/) },
    ];
    for (let i = 0; i < migrationCount; i++) {
      clientResults.push({ rows: [], assertCall: call => assert.match(call.sql, /SELECT checksum FROM schema_migrations/) });
      clientResults.push({ rowCount: 0 }); // the migration SQL itself
      clientResults.push({ rowCount: 0, assertCall: call => assert.match(call.sql, /INSERT INTO schema_migrations/) });
    }
    clientResults.push({ rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') });
    const client = new ScriptedClient(clientResults);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    await store.initializeSchema();

    assert.equal(pool.connectCalls, 1);
    assert.equal(client.calls.filter(call => /INSERT INTO schema_migrations/.test(call.sql)).length, migrationCount + 1);
    // The backfill migration runs through the transaction client, not the pool.
    assert.equal(client.calls.filter(call => /INSERT INTO room_members/.test(call.sql)).length, 1);
  });

  it('reads platform administrator roles from durable account state', async () => {
    const pool = new ScriptedPool([{
      rows: [{ role: 'admin' }],
      assertCall(call) {
        assert.match(call.sql, /FROM account_roles/);
        assert.deepEqual(call.params, ['account-1']);
      },
    }]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.getAccountRoles('account-1'), ['admin']);
  });

  it('grants a platform administrator role and records the grant atomically', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ '?column?': 1 }],
        assertCall(call) {
          assert.match(call.sql, /FROM accounts WHERE id = \$1 FOR UPDATE/);
          assert.deepEqual(call.params, ['account-1']);
        },
      },
      {
        rows: [{ account_id: 'account-1' }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO account_roles/);
          assert.deepEqual(call.params, [
            'account-1',
            'admin',
            null,
            '2026-05-03T00:00:00.000Z',
          ]);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO account_role_events/);
          assert.deepEqual(call.params, [
            'role-event-1',
            'account-1',
            'admin',
            null,
            JSON.stringify({ source: 'configured_verified_google_email' }),
            '2026-05-03T00:00:00.000Z',
          ]);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.equal(await store.grantAccountRole({
      id: 'role-event-1',
      accountId: 'account-1',
      role: 'admin',
      metadata: { source: 'configured_verified_google_email' },
      now: '2026-05-03T00:00:00.000Z',
    }), true);
    assert.equal(client.released, true);
  });

  it('disconnects a Google identity and writes its audit event in one transaction', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ account_id: 'account-1', has_password: true, google_linked: true }],
        assertCall(call) {
          assert.match(call.sql, /FOR UPDATE OF link, a/);
          assert.deepEqual(call.params, ['client-1']);
        },
      },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM account_identities/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /UPDATE accounts/) },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO account_identity_events/);
          assert.deepEqual(call.params, [
            'identity-event-1',
            'account-1',
            'client-1',
            JSON.stringify({ source: 'account_settings' }),
            '2026-05-03T00:00:00.000Z',
          ]);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.equal(await store.disconnectGoogleAccount({
      id: 'identity-event-1',
      clientId: 'client-1',
      now: '2026-05-03T00:00:00.000Z',
    }), 'disconnected');
    assert.equal(client.released, true);
  });

  it('locks the account before refreshing its Google identity and rejects a removed identity', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ id: 'account-1' }],
        assertCall(call) {
          assert.match(call.sql, /FROM accounts WHERE id = \$1 FOR UPDATE/);
          assert.deepEqual(call.params, ['account-1']);
        },
      },
      {
        rows: [],
        assertCall(call) {
          assert.match(call.sql, /FROM account_identities/);
          assert.match(call.sql, /FOR UPDATE/);
          assert.deepEqual(call.params, ['account-1', 'google-subject-1']);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'ROLLBACK') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.equal(await store.updateGoogleAccountLogin('account-1', {
      providerSubject: 'google-subject-1',
      email: 'ada@example.com',
      emailVerified: true,
    }), null);
    assert.equal(client.calls.some(call => /UPDATE accounts/.test(call.sql)), false);
    assert.equal(client.released, true);
  });

  it('saves, reads, counts, and deletes rooms', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [roomRow({ name: 'Saved Room', description: 'desc' })],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO rooms/);
          assert.match(call.sql, /updated_at = NOW\(\)/);
          assert.doesNotMatch(call.sql, /room_version|message_version/);
          assert.match(call.sql, /type = CASE WHEN \$18::boolean THEN EXCLUDED\.type ELSE rooms\.type END/);
          assert.doesNotMatch(call.sql, /creator_id = EXCLUDED\.creator_id/);
          assert.equal(call.params?.[1], 'Saved Room');
          assert.equal(call.params?.[17], false);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_members/);
          assert.deepEqual(call.params, ['room-1', 'client-1', '2026-05-03T00:00:00.000Z']);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ '?column?': 1 }],
        assertCall(call) {
          assert.match(call.sql, /SELECT 1 FROM rooms/);
          assert.deepEqual(call.params, ['room-1', 'client-1']);
        },
      },
      {
        rows: [],
        assertCall(call) {
          assert.match(call.sql, /DELETE FROM media_assets/);
          assert.deepEqual(call.params, ['room-1']);
        },
      },
      { rows: [], assertCall: call => assert.match(call.sql, /workspace_checkpoint->>'objectKey'/) },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /DELETE FROM rooms/);
          assert.deepEqual(call.params, ['room-1', 'client-1']);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([
      {
        rows: [roomRow({ name: 'Saved Room', description: 'desc' })],
        assertCall(call) {
          assert.match(call.sql, /FROM rooms/);
          assert.match(call.sql, /WHERE creator_id = \$1/);
          assert.deepEqual(call.params, ['client-1']);
        },
      },
      { rows: [roomRow({ name: 'Saved Room', description: 'desc' })] },
      { rows: [{ count: '1' }] },
    ], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.saveRoom(room({ name: 'Saved Room', description: 'desc' })), room({ name: 'Saved Room', description: 'desc' }));
    assert.deepEqual(await store.readRoomsByUser('client-1'), [room({ name: 'Saved Room', description: 'desc' })]);
    assert.deepEqual(await store.getRoomById('room-1'), room({ name: 'Saved Room', description: 'desc' }));
    assert.equal(await store.countRooms(), 1);
    assert.equal(await store.deleteRoom('room-1', 'client-1'), true);
  });

  it('propagates room count failures instead of reporting an empty database', async () => {
    const store = new PostgresStore(new ScriptedPool([{ error: new Error('database unavailable') }]), logger as any);

    await assert.rejects(store.countRooms(), /database unavailable/);
  });

  it('does not disguise AI accounting and run query failures as zero or missing data', async () => {
    const readCostStore = new PostgresStore(
      new ScriptedPool([{ error: new Error('cost read unavailable') }]),
      logger as any,
    );
    const incrementCostStore = new PostgresStore(
      new ScriptedPool([{ error: new Error('cost write unavailable') }]),
      logger as any,
    );
    const readRunStore = new PostgresStore(
      new ScriptedPool([{ error: new Error('run read unavailable') }]),
      logger as any,
    );

    await assert.rejects(readCostStore.readRoomAICost('room-1'), /cost read unavailable/);
    await assert.rejects(
      incrementCostStore.incrementRoomAICost('room-1', cost(0.25)),
      /cost write unavailable/,
    );
    await assert.rejects(readRunStore.getAssistantRun('run-1'), /run read unavailable/);
  });

  it('propagates recovery query failures so maintenance retries instead of reporting no work', async () => {
    const turnStore = new PostgresStore(new ScriptedPool([], new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { error: new Error('turn query unavailable') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'ROLLBACK') },
    ])), logger as any);
    const sandboxStore = new PostgresStore(new ScriptedPool([{ error: new Error('sandbox query unavailable') }]), logger as any);

    await assert.rejects(turnStore.failInterruptedRoomAgentTurns(), /turn query unavailable/);
    await assert.rejects(sandboxStore.findInterruptedCodeAgentRooms(), /sandbox query unavailable/);
  });

  it('saves code-agent room fields without letting legacy room saves clear them', async () => {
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
    const legacyRoom = room({ id: codeAgentRoom.id, name: 'Legacy save' });
    const preservedLegacyRoom = { ...codeAgentRoom, name: 'Legacy save' };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [roomRow({
          type: 'codeAgent',
          sandbox_id: 'sandbox-1',
          sandbox_status: 'ready',
          sandbox_updated_at: '2026-05-03T00:01:00.000Z',
          sandbox_artifact_version: 'artifact-v1',
          sandbox_code_agent_source_ref: 'source-ref-1',
          code_agent_session_id: 'code-agent-session-1',
          code_agent_status: 'idle',
        })],
        assertCall(call) {
          assert.match(call.sql, /type = CASE WHEN \$18::boolean THEN EXCLUDED\.type ELSE rooms\.type END/);
          assert.match(call.sql, /sandbox_id = COALESCE\(EXCLUDED\.sandbox_id, rooms\.sandbox_id\)/);
          assert.equal(call.params?.[6], 'codeAgent');
          assert.equal(call.params?.[7], 'sandbox-1');
          assert.equal(call.params?.[10], 'artifact-v1');
          assert.equal(call.params?.[11], 'source-ref-1');
          assert.equal(call.params?.[17], true);
        },
      },
      { rowCount: 1 },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [roomRow({
          name: 'Legacy save',
          type: 'codeAgent',
          sandbox_id: 'sandbox-1',
          sandbox_status: 'ready',
          sandbox_updated_at: '2026-05-03T00:01:00.000Z',
          sandbox_artifact_version: 'artifact-v1',
          sandbox_code_agent_source_ref: 'source-ref-1',
          code_agent_session_id: 'code-agent-session-1',
          code_agent_status: 'idle',
        })],
        assertCall(call) {
          assert.equal(call.params?.[1], 'Legacy save');
          assert.equal(call.params?.[6], 'chat');
          assert.equal(call.params?.[17], false);
        },
      },
      { rowCount: 1 },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const store = new PostgresStore(new ScriptedPool([], client), logger as any);

    assert.deepEqual(await store.saveRoom(codeAgentRoom), codeAgentRoom);
    assert.deepEqual(await store.saveRoom(legacyRoom), preservedLegacyRoom);
  });

  it('persists and reads room memberships', async () => {
    const pool = new ScriptedPool([
      {
        rows: [{
          room_id: 'room-1',
          client_id: 'client-2',
          role: 'member',
          joined_at: '2026-05-03T00:01:00.000Z',
        }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_members/);
          assert.deepEqual(call.params, ['room-1', 'client-2', 'member', '2026-05-03T00:01:00.000Z']);
        },
      },
      {
        rows: [{
          room_id: 'room-1',
          client_id: 'client-2',
          role: 'member',
          joined_at: '2026-05-03T00:01:00.000Z',
        }],
        assertCall(call) {
          assert.match(call.sql, /WHERE room_id = \$1 AND client_id = \$2/);
        },
      },
      {
        rows: [{
          room_id: 'room-1',
          client_id: 'client-2',
          role: 'member',
          joined_at: '2026-05-03T00:01:00.000Z',
          nickname: '软软小狐',
        }],
        assertCall(call) {
          assert.match(call.sql, /UPDATE room_members/);
          assert.deepEqual(call.params, ['room-1', 'client-2', '软软小狐']);
        },
      },
      {
        rows: [{ '?column?': 1 }],
        assertCall(call) {
          assert.match(call.sql, /SELECT 1 FROM room_members/);
        },
      },
      {
        rows: [
          {
            room_id: 'room-1',
            client_id: 'client-1',
            role: 'owner',
            joined_at: '2026-05-03T00:00:00.000Z',
          },
          {
            room_id: 'room-1',
            client_id: 'client-2',
            role: 'member',
            joined_at: '2026-05-03T00:01:00.000Z',
          },
        ],
        assertCall(call) {
          assert.match(call.sql, /ORDER BY joined_at ASC/);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /DELETE FROM room_members/);
          assert.match(call.sql, /role <> 'owner'/);
          assert.deepEqual(call.params, ['room-1', 'client-2']);
        },
      },
    ]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.addRoomMember('room-1', 'client-2', 'member', '2026-05-03T00:01:00.000Z'), {
      roomId: 'room-1',
      clientId: 'client-2',
      role: 'member',
      joinedAt: '2026-05-03T00:01:00.000Z',
    });
    assert.deepEqual(await store.getRoomMember('room-1', 'client-2'), {
      roomId: 'room-1',
      clientId: 'client-2',
      role: 'member',
      joinedAt: '2026-05-03T00:01:00.000Z',
    });
    assert.deepEqual(await store.setRoomMemberNickname('room-1', 'client-2', '软软小狐'), {
      roomId: 'room-1',
      clientId: 'client-2',
      role: 'member',
      joinedAt: '2026-05-03T00:01:00.000Z',
      nickname: '软软小狐',
    });
    assert.equal(await store.isRoomMember('room-1', 'client-2'), true);
    assert.deepEqual(await store.readRoomMembers('room-1'), [
      {
        roomId: 'room-1',
        clientId: 'client-1',
        role: 'owner',
        joinedAt: '2026-05-03T00:00:00.000Z',
      },
      {
        roomId: 'room-1',
        clientId: 'client-2',
        role: 'member',
        joinedAt: '2026-05-03T00:01:00.000Z',
      },
    ]);
    assert.equal(await store.removeRoomMember('room-1', 'client-2'), true);
  });

  it('propagates failed push subscription writes but permits deleting a missing endpoint', async () => {
    const error = new Error('database unavailable');
    const store = new PostgresStore(new ScriptedPool([{ error }, { error }, { rowCount: 0 }]), logger as any);
    const subscription = {
      clientId: 'client-1', browserInstanceId: 'browser-1', endpoint: 'https://push.example/device',
      p256dh: 'public-key', auth: 'token',
    };
    await assert.rejects(store.savePushSubscription(subscription), error);
    await assert.rejects(store.deletePushSubscription(subscription.clientId, subscription.endpoint), error);
    assert.equal(await store.deletePushSubscription(subscription.clientId, subscription.endpoint), false);
  });

  it('distinguishes notification and room list failures from an empty result', async () => {
    const error = new Error('database unavailable');
    const pool = new ScriptedPool(Array.from({ length: 6 }, () => ({ error })));
    const store = new PostgresStore(pool, logger as any);

    await assert.rejects(store.isRoomNotificationsMuted('room-1', 'client-2'), error);
    await assert.rejects(store.readMutedNotificationClientIdsByRoom('room-1'), error);
    await assert.rejects(store.readRoomsByUser('client-2'), error);
    await assert.rejects(store.readSavedRoomsByUser('client-2'), error);
    await assert.rejects(store.saveRoomForUser('room-1', 'client-2'), error);
    await assert.rejects(store.removeSavedRoomForUser('room-1', 'client-2'), error);
  });

  it('preserves empty preferences and absent rooms on successful queries', async () => {
    const store = new PostgresStore(new ScriptedPool(), logger as any);

    assert.equal(await store.isRoomNotificationsMuted('room-1', 'client-2'), false);
    assert.deepEqual(await store.readMutedNotificationClientIdsByRoom('room-1'), []);
    assert.deepEqual(await store.readRoomsByUser('client-2'), []);
    assert.deepEqual(await store.readSavedRoomsByUser('client-2'), []);
    assert.equal(await store.saveRoomForUser('missing', 'client-2'), null);
    assert.equal(await store.removeSavedRoomForUser('missing', 'client-2'), false);
  });

  it('persists and reads saved rooms independently from owned rooms', async () => {
    const pool = new ScriptedPool([
      {
        rows: [roomRow()],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_saves/);
          assert.match(call.sql, /personal_agent_owner_id IS NULL/);
          assert.match(call.sql, /RETURNING room_id[\s\S]*SELECT room_id FROM saved/);
          assert.deepEqual(call.params, ['room-1', 'client-2', '2026-05-03T00:02:00.000Z']);
        },
      },
      {
        rows: [roomRow()],
        assertCall(call) {
          assert.match(call.sql, /INNER JOIN room_saves/);
          assert.match(call.sql, /WHERE rs\.client_id = \$1/);
          assert.deepEqual(call.params, ['client-2']);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /DELETE FROM room_saves/);
          assert.deepEqual(call.params, ['room-1', 'client-2']);
        },
      },
    ]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.saveRoomForUser('room-1', 'client-2', '2026-05-03T00:02:00.000Z'), room());
    assert.deepEqual(await store.readSavedRoomsByUser('client-2'), [room()]);
    assert.equal(await store.removeSavedRoomForUser('room-1', 'client-2'), true);
  });

  it('persists media assets and attaches public metadata to media messages', async () => {
    const mediaAssetRow = {
      id: 'asset-1',
      room_id: 'room-1',
      message_id: 'media-message',
      object_key: 'rooms/room-1/media/image/asset-1',
      kind: 'image',
      mime_type: 'image/webp',
      byte_size: 123,
      filename: null,
      width: 10,
      height: 20,
      duration_ms: null,
      uploaded_by_client_id: 'client-1',
      created_at: '2026-05-03T00:00:00.000Z',
    };
    const mediaMessageRow = {
      id: 'media-message',
      room_id: 'room-1',
      client_id: 'client-1',
      content: '',
      timestamp: '2026-05-03T00:00:01.000Z',
      message_type: 'media',
      username: null,
      avatar: null,
      mime_type: 'image/webp',
      status: null,
      ai_model: null,
      usage: null,
      cost: null,
      reply_to: null,
    };
    const pool = new ScriptedPool([
      {
        rows: [mediaAssetRow],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO media_assets/);
          assert.equal(call.params?.[0], 'asset-1');
          assert.equal(call.params?.[3], 'rooms/room-1/media/image/asset-1');
          assert.equal(call.params?.[4], 'image');
        },
      },
      { rows: [mediaAssetRow], assertCall: call => assert.match(call.sql, /WHERE id = \$1/) },
      { rows: [mediaAssetRow], assertCall: call => assert.match(call.sql, /WHERE message_id = \$1/) },
      { rows: [mediaAssetRow], assertCall: call => assert.match(call.sql, /WHERE room_id = \$1/) },
      {
        rows: [
          mediaAssetRow,
          {
            ...mediaAssetRow,
            id: 'asset-older',
            object_key: 'rooms/room-1/media/video/asset-older',
            kind: 'video',
            mime_type: 'video/mp4',
            created_at: '2026-05-02T00:00:00.000Z',
          },
        ],
        assertCall(call) {
          assert.match(call.sql, /kind = ANY\(\$2::text\[\]\)/);
          assert.match(call.sql, /created_at >= \$3/);
          assert.match(call.sql, /created_at < \$4 OR \(created_at = \$4 AND id < \$5\)/);
          assert.match(call.sql, /ORDER BY created_at DESC, id DESC/);
          assert.match(call.sql, /LIMIT \$6/);
          assert.deepEqual(call.params, [
            'room-1',
            ['image', 'video'],
            '2026-01-01T00:00:00.000Z',
            '2026-06-01T00:00:00.000Z',
            'asset-z',
            2,
          ]);
        },
      },
      { rows: [mediaMessageRow] },
      { rows: [mediaAssetRow] },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM media_assets WHERE id = \$1/) },
    ]);
    const store = new PostgresStore(pool, logger as any);
    const asset = {
      id: 'asset-1',
      roomId: 'room-1',
      messageId: 'media-message',
      objectKey: 'rooms/room-1/media/image/asset-1',
      kind: 'image' as const,
      mimeType: 'image/webp',
      byteSize: 123,
      width: 10,
      height: 20,
      uploadedByClientId: 'client-1',
      createdAt: '2026-05-03T00:00:00.000Z',
    };

    assert.deepEqual(await store.saveMediaAsset(asset), asset);
    assert.deepEqual(await store.getMediaAsset('asset-1'), asset);
    assert.deepEqual(await store.getMediaAssetByMessageId('media-message'), asset);
    assert.deepEqual(await store.readMediaAssetsByRoom('room-1'), [asset]);
    assert.deepEqual(await store.readMediaHistoryPageByRoom('room-1', {
      limit: 1,
      since: '2026-01-01T00:00:00.000Z',
      before: { createdAt: '2026-06-01T00:00:00.000Z', assetId: 'asset-z' },
      kinds: ['image', 'video'],
    }), {
      assets: [asset],
      hasMore: true,
    });
    assert.deepEqual(await store.readMessagesByRoom('room-1'), [{
      id: 'media-message',
      clientId: 'client-1',
      content: '',
      roomId: 'room-1',
      timestamp: '2026-05-03T00:00:01.000Z',
      messageType: 'media',
      mimeType: 'image/webp',
      mediaAsset: {
        id: 'asset-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        width: 10,
        height: 20,
      },
    }]);
    await store.deleteMediaAsset('asset-1');
  });

  it('persists and claims pending media uploads', async () => {
    const upload = {
      assetId: 'pending-1',
      roomId: 'room-1',
      objectKey: 'rooms/room-1/media/image/pending-1',
      kind: 'image' as const,
      mimeType: 'image/webp',
      byteSize: 123,
      uploadedByClientId: 'client-1',
      createdAt: '2026-05-03T00:00:00.000Z',
      expiresAt: '2026-05-03T00:30:00.000Z',
    };
    const uploadRow = {
      id: upload.assetId,
      room_id: upload.roomId,
      object_key: upload.objectKey,
      kind: upload.kind,
      mime_type: upload.mimeType,
      byte_size: upload.byteSize,
      filename: null,
      uploaded_by_client_id: upload.uploadedByClientId,
      created_at: upload.createdAt,
      expires_at: upload.expiresAt,
    };
    const pool = new ScriptedPool([
      { rowCount: 1, assertCall: call => assert.match(call.sql, /INSERT INTO pending_media_uploads/) },
      { rows: [uploadRow], assertCall: call => assert.match(call.sql, /FROM pending_media_uploads\s+WHERE id = \$1/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM pending_media_uploads WHERE id = \$1/) },
      { rows: [uploadRow], assertCall: call => assert.match(call.sql, /DELETE FROM pending_media_uploads\s+WHERE id IN/) },
    ]);
    const store = new PostgresStore(pool, logger as any);

    await store.savePendingMediaUpload(upload);
    assert.deepEqual(await store.getPendingMediaUpload(upload.assetId), upload);
    await store.deletePendingMediaUpload(upload.assetId);
    assert.deepEqual(await store.claimExpiredPendingMediaUploads('2026-05-03T00:30:00.000Z'), [upload]);
  });

  it('replaces legacy image message payloads with media asset metadata without changing room activity', async () => {
    const asset = {
      id: 'asset-legacy',
      roomId: 'room-1',
      messageId: 'legacy-image',
      objectKey: 'rooms/room-1/media/image/asset-legacy',
      kind: 'image' as const,
      mimeType: 'image/webp',
      byteSize: 456,
      width: 12,
      height: 14,
      createdAt: '2026-05-03T00:00:11.000Z',
    };
    const imageMessageRow = {
      id: 'legacy-image',
      room_id: 'room-1',
      client_id: 'client-1',
      content: '',
      timestamp: '2026-05-03T00:00:01.000Z',
      message_type: 'media',
      username: null,
      avatar: null,
      mime_type: 'image/webp',
      status: null,
      ai_model: null,
      usage: null,
      cost: null,
      reply_to: null,
    };
    const mediaAssetRow = {
      id: 'asset-legacy',
      room_id: 'room-1',
      message_id: 'legacy-image',
      object_key: 'rooms/room-1/media/image/asset-legacy',
      kind: 'image',
      mime_type: 'image/webp',
      byte_size: 456,
      filename: null,
      width: 12,
      height: 14,
      duration_ms: null,
      uploaded_by_client_id: null,
      created_at: '2026-05-03T00:00:11.000Z',
    };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow({ last_activity_at: '2026-05-03T00:00:10.000Z' })] },
      {
        rows: [imageMessageRow],
        assertCall(call) {
          assert.match(call.sql, /UPDATE room_messages/);
          assert.match(call.sql, /message_type = 'media'/);
          assert.deepEqual(call.params, ['room-1', 'legacy-image', '', 'image/webp']);
        },
      },
      {
        rows: [mediaAssetRow],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO media_assets/);
          assert.deepEqual(call.params, [
            'asset-legacy',
            'room-1',
            'legacy-image',
            'rooms/room-1/media/image/asset-legacy',
            'image',
            'image/webp',
            456,
            null,
            12,
            14,
            null,
            null,
            '2026-05-03T00:00:11.000Z',
          ]);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.replaceMessageMediaAsset('room-1', 'legacy-image', asset), {
      room: room({ lastActivityAt: '2026-05-03T00:00:10.000Z' }),
      found: true,
      updatedMessage: {
        id: 'legacy-image',
        clientId: 'client-1',
        content: '',
        roomId: 'room-1',
        timestamp: '2026-05-03T00:00:01.000Z',
        messageType: 'media',
        mimeType: 'image/webp',
        mediaAsset: {
          id: 'asset-legacy',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 456,
          width: 12,
          height: 14,
        },
      },
    });
    assert.equal(client.calls.some(call => /UPDATE rooms/.test(call.sql)), false);
    assert.equal(client.released, true);
  });

  it('appends messages in a transaction and returns the updated room', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow()] },
      { rows: [{ position: '2' }] },
      {
        rows: [{
          id: 'message-1',
          room_id: 'room-1',
          client_id: 'client-1',
          content: 'hello',
          timestamp: '2026-05-04T00:00:00.000Z',
          message_type: 'text',
          position: '2',
        }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_messages/);
          assert.equal(call.params?.[0], 'message-1');
          assert.equal(call.params?.[5], null);
          assert.equal(call.params?.[15], null);
          assert.equal(call.params?.[16], null);
          assert.equal(call.params?.[17], null);
          assert.equal(call.params?.[23], null);
          assert.equal(call.params?.[24], 0);
          assert.equal(call.params?.[25], null);
          assert.equal(call.params?.[26], null);
          assert.equal(call.params?.[27], null);
          assert.equal(call.params?.[28], 2);
        },
      },
      { rows: [roomRow({ last_activity_at: '2026-05-04T00:00:00.000Z' })] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.appendMessage(message()), room({ lastActivityAt: '2026-05-04T00:00:00.000Z' }));
    assert.equal(pool.connectCalls, 1);
    assert.equal(client.released, true);
  });

  it('claims the oldest queued code-agent message and discovers queued rooms', async () => {
    const queuedInput = {
      state: 'queued' as const,
      queuedAt: '2026-05-04T00:00:00.000Z',
      updatedAt: '2026-05-04T00:00:00.000Z',
      selectedModel: {
        id: 'deepseek-v4-pro',
        apiModel: 'deepseek-v4-pro',
        provider: 'deepseek' as const,
        label: 'DeepSeek V4 Pro',
        description: 'Test model',
      },
    };
    const queuedRow = {
      id: 'queued-1',
      room_id: 'room-1',
      client_id: 'client-1',
      content: 'follow up',
      timestamp: '2026-05-04T00:00:00.000Z',
      message_type: 'text',
      username: null,
      avatar: null,
      mime_type: null,
      status: null,
      ai_model: null,
      usage: null,
      cost: null,
      reply_to: null,
      code_agent_queued_input: queuedInput,
    };
    const claimedRow = {
      ...queuedRow,
      updated_at: '2026-05-04T00:00:01.000Z',
      code_agent_queued_input: { ...queuedInput, state: 'starting', updatedAt: '2026-05-04T00:00:01.000Z' },
    };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow()] },
      { rows: [queuedRow], assertCall: call => assert.match(call.sql, /FOR UPDATE SKIP LOCKED/) },
      { rows: [claimedRow], assertCall: call => assert.match(call.sql, /code_agent_queued_input = \$3::jsonb/) },
      { rows: [{ timestamp: '2026-05-04T00:00:00.000Z' }] },
      { rows: [roomRow({ last_activity_at: '2026-05-04T00:00:00.000Z' })] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([{ rows: [{ room_id: 'room-1' }] }], client);
    const store = new PostgresStore(pool, logger as any);

    const claimed = await store.claimNextCodeAgentQueuedMessage('room-1', '2026-05-04T00:00:01.000Z');
    assert.equal(claimed?.message.id, 'queued-1');
    assert.equal(claimed?.message.codeAgentQueuedInput?.state, 'starting');
    assert.deepEqual(await store.findRoomsWithQueuedCodeAgentMessages(), ['room-1']);
  });

  it('appends media messages and assets in one transaction with the message inserted first', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow()] },
      { rows: [{ position: '4' }] },
      {
        rows: [{
          id: 'message-1',
          room_id: 'room-1',
          client_id: 'client-1',
          content: '',
          timestamp: '2026-05-04T00:00:00.000Z',
          message_type: 'media',
          mime_type: 'image/webp',
          position: '4',
        }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_messages/);
          assert.equal(call.params?.[0], 'message-1');
          assert.equal(call.params?.[6], 'media');
          assert.equal(call.params?.[9], 'image/webp');
          assert.equal(call.params?.[15], null);
          assert.equal(call.params?.[16], null);
          assert.equal(call.params?.[17], null);
          assert.equal(call.params?.[23], null);
          assert.equal(call.params?.[24], 0);
          assert.equal(call.params?.[25], null);
          assert.equal(call.params?.[26], null);
          assert.equal(call.params?.[27], null);
          assert.equal(call.params?.[28], 4);
        },
      },
      {
        rows: [{
          id: 'asset-1',
          room_id: 'room-1',
          message_id: 'message-1',
          object_key: 'rooms/room-1/media/image/asset-1',
          kind: 'image',
          mime_type: 'image/webp',
          byte_size: 123,
          filename: null,
          width: 20,
          height: 10,
          duration_ms: null,
          uploaded_by_client_id: 'client-1',
          created_at: '2026-05-04T00:00:00.000Z',
        }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO media_assets/);
          assert.equal(call.params?.[0], 'asset-1');
          assert.equal(call.params?.[2], 'message-1');
        },
      },
      { rows: [roomRow({ last_activity_at: '2026-05-04T00:00:00.000Z' })] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    const result = await store.appendMediaMessageWithAsset(
      message({ content: '', messageType: 'media', mimeType: 'image/webp' }),
      mediaAsset({ width: 20, height: 10, uploadedByClientId: 'client-1' })
    );

    assert.deepEqual(result, {
      room: room({ lastActivityAt: '2026-05-04T00:00:00.000Z' }),
      message: message({
        content: '',
        messageType: 'media',
        mimeType: 'image/webp',
        position: 4,
        mediaAsset: {
          id: 'asset-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
          width: 20,
          height: 10,
        },
      }),
      asset: mediaAsset({ width: 20, height: 10, uploadedByClientId: 'client-1' }),
    });
    const messageInsertIndex = client.calls.findIndex(call => /INSERT INTO room_messages/.test(call.sql));
    const assetInsertIndex = client.calls.findIndex(call => /INSERT INTO media_assets/.test(call.sql));
    assert.ok(messageInsertIndex >= 0);
    assert.ok(assetInsertIndex > messageInsertIndex);
    assert.equal(pool.connectCalls, 1);
    assert.equal(client.released, true);
  });

  it('rolls back the media message transaction when media asset insertion fails', async () => {
    const errors: any[] = [];
    const testLogger = {
      ...logger,
      error(message: string, payload: any) {
        errors.push({ message, payload });
      },
    };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow()] },
      { rows: [{ position: '0' }] },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_messages/);
        },
      },
      {
        error: new Error('foreign key or asset insert failed'),
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO media_assets/);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'ROLLBACK') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, testLogger as any);

    assert.equal(
      await store.appendMediaMessageWithAsset(
        message({ content: '', messageType: 'media', mimeType: 'image/webp' }),
        mediaAsset()
      ),
      null
    );
    assert.equal(client.calls[client.calls.length - 1]?.sql, 'ROLLBACK');
    assert.equal(client.calls.some(call => /UPDATE rooms/.test(call.sql)), false);
    assert.equal(client.released, true);
    assert.equal(errors[0].message, 'Error appending PostgreSQL media message and asset');
  });

  it('upserts messages without rewriting room history', async () => {
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rows: [roomRow()] },
      { rows: [{ position: '3' }] },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /ON CONFLICT \(id\) DO UPDATE/);
          assert.match(call.sql, /position = room_messages.position/);
          assert.equal(call.params?.[0], 'message-1');
          assert.equal(call.params?.[5], null);
          assert.equal(call.params?.[15], null);
          assert.equal(call.params?.[16], null);
          assert.equal(call.params?.[17], null);
          assert.equal(call.params?.[23], null);
          assert.equal(call.params?.[24], 0);
          assert.equal(call.params?.[25], null);
          assert.equal(call.params?.[26], null);
          assert.equal(call.params?.[27], null);
          assert.equal(call.params?.[28], 3);
        },
      },
      {
        rows: [roomRow({ last_activity_at: '2026-05-04T00:00:00.000Z' })],
        assertCall(call) {
          assert.match(call.sql, /GREATEST\(last_activity_at/);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.upsertMessage(message()), room({ lastActivityAt: '2026-05-04T00:00:00.000Z' }));
    assert.equal(client.calls.some(call => /DELETE FROM room_messages/.test(call.sql)), false);
    assert.equal(client.released, true);
  });

  it('returns null when upserting a message into a missing room', async () => {
    const client = new ScriptedClient([
      { rowCount: 0 },
      { rows: [] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, logger as any);

    assert.equal(await store.upsertMessage(message()), null);
    assert.equal(client.calls.some(call => /INSERT INTO room_messages/.test(call.sql)), false);
    assert.equal(client.released, true);
  });

  it('fences AI terminal writes and never inserts a missing placeholder', async () => {
    const terminalMessage = message({
      id: 'ai-1',
      clientId: 'ai_assistant',
      content: 'complete answer',
      messageType: 'ai',
      status: 'complete',
    });
    const terminalRow = {
      id: 'ai-1',
      room_id: 'room-1',
      client_id: 'ai_assistant',
      content: 'complete answer',
      timestamp: terminalMessage.timestamp,
      updated_at: terminalMessage.timestamp,
      message_type: 'ai',
      status: 'complete',
      ai_stream_owner_id: null,
      ai_stream_fence: 2,
    };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ id: 'ai-1' }],
        assertCall(call) {
          assert.match(call.sql, /status = 'streaming'/);
          assert.match(call.sql, /ai_stream_fence < \$4/);
          assert.deepEqual(call.params, ['ai-1', 'room-1', 'worker-2', 2]);
        },
      },
      { rows: [roomRow()] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [terminalRow],
        assertCall(call) {
          assert.match(call.sql, /ai_stream_owner_id IS NOT DISTINCT FROM \$3/);
          assert.match(call.sql, /ai_stream_fence = \$15/);
          assert.doesNotMatch(call.sql, /\btimestamp\s*=/);
          assert.match(call.sql, /updated_at = COALESCE/);
          assert.doesNotMatch(call.sql, /INSERT INTO room_messages/);
          assert.equal(call.params?.[2], 'worker-2');
          assert.equal(call.params?.[14], 2);
        },
      },
      { rows: [roomRow({ last_activity_at: terminalMessage.timestamp })] },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [],
        assertCall(call) {
          assert.match(call.sql, /UPDATE room_messages/);
          assert.doesNotMatch(call.sql, /INSERT INTO room_messages/);
        },
      },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const store = new PostgresStore(new ScriptedPool([], client), logger as any);

    assert.equal((await store.claimAIMessageStream('room-1', 'ai-1', { ownerId: 'worker-2', fence: 2 })).outcome, 'claimed');
    assert.equal((await store.finalizeAIMessage(terminalMessage, { ownerId: 'worker-2', fence: 2 })).outcome, 'applied');
    assert.deepEqual(
      await store.finalizeAIMessage({ ...terminalMessage, id: 'deleted-ai' }, { ownerId: 'worker-2', fence: 2 }),
      { outcome: 'obsolete' },
    );
    assert.equal(client.calls.some(call => /INSERT INTO room_messages/.test(call.sql)), false);
  });

  it('supports code-agent recovery queries and sandbox status CAS', async () => {
    const statusChangedAt = '2026-05-03T00:02:00.000Z';
    const danglingToolCall = message({
      id: 'tool-call-1',
      messageType: 'tool_call',
      toolCallId: 'tool-1',
      toolName: 'Shell',
      toolArgs: { command: 'npm test' },
      content: 'Shell npm test',
    });
    const pool = new ScriptedPool([
      {
        rows: [roomRow({ type: 'codeAgent', sandbox_status: 'creating', sandbox_updated_at: statusChangedAt })],
        assertCall(call) {
          assert.match(call.sql, /UPDATE rooms/);
          assert.match(call.sql, /COALESCE\(sandbox_status, 'none'\) = ANY/);
          assert.match(call.sql, /sandbox_id IS NOT DISTINCT FROM NULLIF\(\$5, ''\)/);
          assert.deepEqual(call.params, ['room-1', ['none'], 'creating', statusChangedAt, 'old-sandbox']);
        },
      },
      {
        rows: [
          roomRow({ id: 'code-agent-creating', type: 'codeAgent', sandbox_status: 'creating' }),
          roomRow({ id: 'code-agent-running', type: 'codeAgent', code_agent_status: 'running' }),
        ],
        assertCall(call) {
          assert.match(call.sql, /WHERE type = 'codeAgent'/);
          assert.match(call.sql, /code_agent_status = 'running'/);
        },
      },
      {
        rows: [{
          id: 'tool-call-1',
          room_id: 'room-1',
          client_id: 'client-1',
          content: 'Shell npm test',
          timestamp: '2026-05-04T00:00:00.000Z',
          updated_at: null,
          message_type: 'tool_call',
          username: null,
          avatar: null,
          mime_type: null,
          status: null,
          turn_id: null,
          tool_call_id: 'tool-1',
          tool_name: 'Shell',
          tool_args: danglingToolCall.toolArgs,
          tool_output_preview: null,
          exit_code: null,
          is_error: null,
          ai_model: null,
          usage: null,
          cost: null,
          reply_to: null,
          ai_stream_owner_id: null,
          ui_payload: null,
        }],
        assertCall(call) {
          assert.match(call.sql, /call\.message_type = 'tool_call'/);
          assert.match(call.sql, /result\.message_type = 'tool_result'/);
        },
      },
    ]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.compareAndSetRoomSandboxStatus('room-1', ['none'], 'creating', statusChangedAt, 'old-sandbox'), room({
      type: 'codeAgent',
      sandboxStatus: 'creating',
      sandboxUpdatedAt: statusChangedAt,
    }));
    assert.deepEqual((await store.findInterruptedCodeAgentRooms()).map(item => item.id), ['code-agent-creating', 'code-agent-running']);
    assert.deepEqual(await store.findDanglingToolCalls(), [danglingToolCall]);
  });

  it('rolls back append transactions on PostgreSQL errors', async () => {
    const errors: any[] = [];
    const testLogger = {
      ...logger,
      error(message: string, payload: any) {
        errors.push({ message, payload });
      },
    };
    const client = new ScriptedClient([
      { rowCount: 0 },
      { rows: [roomRow()] },
      { rows: [{ position: 0 }] },
      { error: new Error('insert failed') },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'ROLLBACK') },
    ]);
    const pool = new ScriptedPool([], client);
    const store = new PostgresStore(pool, testLogger as any);

    assert.equal(await store.appendMessage(message()), null);
    assert.equal(client.calls[client.calls.length - 1]?.sql, 'ROLLBACK');
    assert.equal(client.released, true);
    assert.equal(errors[0].message, 'Error appending message to PostgreSQL');
  });

  it('saves, reads, and clears message history with metadata', async () => {
    const aiMessage = message({
      id: 'ai-1',
      clientId: 'ai_assistant',
      content: 'answer',
      messageType: 'ai',
      status: 'complete',
      aiModel: { id: 'deepseek-v4-pro', apiModel: 'deepseek-v4-pro', provider: 'deepseek', label: 'DeepSeek V4 Pro' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, source: 'reported' },
      cost: cost(0.01),
      replyTo: {
        messageId: 'm1',
        username: 'Ada',
        messageType: 'text',
        preview: 'question',
      },
      uiPayload: {
        format: 'a2ui',
        version: 'v0.9',
        messages: [{
          version: 'v0.9',
          createSurface: {
            surfaceId: 'summary-1',
            catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json',
          },
        }],
      },
      reactions: [
        { clientId: 'client-1', type: 'like' },
        { clientId: 'client-2', type: 'dislike' },
      ],
    });
    const client = new ScriptedClient([
      { rowCount: 0 },
      { rows: [roomRow()] },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM room_messages/) },
      {
        rowCount: 1,
        assertCall(call) {
          assert.equal(call.params?.[21], JSON.stringify(aiMessage.replyTo));
          assert.equal(call.params?.[22], JSON.stringify(aiMessage.uiPayload));
          assert.equal(call.params?.[23], null);
          assert.equal(call.params?.[24], 0);
          assert.equal(call.params?.[25], null);
          assert.equal(call.params?.[26], null);
          assert.equal(call.params?.[27], null);
          assert.equal(call.params?.[28], 0);
          assert.equal(call.params?.[34], JSON.stringify(aiMessage.reactions));
          assert.match(call.sql, /reactions\s*\) VALUES/);
          assert.doesNotMatch(call.sql, /reactions = EXCLUDED\.reactions/);
        },
      },
      { rows: [roomRow({ last_activity_at: '2026-05-04T00:00:00.000Z' })] },
      { rowCount: 0 },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /SET code_agent_workspace_revision_id = NULL/) },
      { rows: [], assertCall: call => assert.match(call.sql, /DELETE FROM media_assets WHERE room_id = \$1 RETURNING object_key/) },
      { rows: [], assertCall: call => assert.match(call.sql, /workspace_checkpoint->>'objectKey'/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM code_agent_workspace_revisions/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM personal_agent_browser_sessions/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM room_agent_turns/) },
      { rowCount: 2, assertCall: call => assert.match(call.sql, /DELETE FROM room_messages/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /SET last_activity_at = created_at/) },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([
      {
        rows: [{
          id: 'ai-1',
          room_id: 'room-1',
          client_id: 'ai_assistant',
          content: 'answer',
          timestamp: '2026-05-04T00:00:00.000Z',
          message_type: 'ai',
          username: null,
          avatar: null,
          mime_type: null,
          status: 'complete',
          ai_model: aiMessage.aiModel,
          usage: aiMessage.usage,
          cost: aiMessage.cost,
          reply_to: aiMessage.replyTo,
          ui_payload: aiMessage.uiPayload,
          reactions: aiMessage.reactions,
        }],
      },
    ], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.saveMessageHistory('room-1', [aiMessage]), room({ lastActivityAt: '2026-05-04T00:00:00.000Z' }));
    assert.deepEqual(await store.readMessagesByRoom('room-1'), [aiMessage]);
    assert.equal(await store.clearRoomMessages('room-1'), 2);
  });

  it('reports a rolled-back room clear instead of returning an empty count', async () => {
    const client = new ScriptedClient([
      { assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { error: new Error('write failed') },
      { assertCall: call => assert.equal(call.sql, 'ROLLBACK') },
    ]);
    const store = new PostgresStore(new ScriptedPool([], client), logger as any);
    await assert.rejects(store.clearRoomMessages('room-1'), /write failed/);
  });

  it('deletes checkpoint archives when clearing a room history', async () => {
    const checkpointObjectKey = 'code-agent-checkpoints/v1/room-1/turn-1.tar.gz';
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /code_agent_workspace_revision_id = NULL/) },
      { rows: [], assertCall: call => assert.match(call.sql, /DELETE FROM media_assets/) },
      {
        rows: [{ object_key: checkpointObjectKey }],
        assertCall: call => assert.match(call.sql, /workspace_checkpoint->>'objectKey'/),
      },
      { rowCount: 2, assertCall: call => assert.match(call.sql, /DELETE FROM code_agent_workspace_revisions/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM personal_agent_browser_sessions/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM room_agent_turns/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM room_messages/) },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const deletedObjects: string[] = [];
    const store = new PostgresStore(
      new ScriptedPool([], client),
      logger as any,
      {
        deleteMediaObject: async (objectKey: string) => { deletedObjects.push(objectKey); },
      } as any,
    );

    assert.equal(await store.clearRoomMessages('room-1'), 0);
    assert.deepEqual(deletedObjects, [checkpointObjectKey]);
  });

  it('selects ui_payload when reading messages so A2UI surfaces survive a reload', async () => {
    // Regression: ui_payload was written but omitted from the read column list, so
    // closing and reopening a room dropped the streamed A2UI surface in production.
    const uiPayload = {
      format: 'a2ui' as const,
      version: 'v0.9' as const,
      messages: [{ version: 'v0.9', createSurface: { surfaceId: 's', catalogId: 'c' } }],
    };
    const pool = new ScriptedPool([
      {
        rows: [{
          id: 'ai-1',
          room_id: 'room-1',
          client_id: 'ai_assistant',
          content: 'answer',
          timestamp: '2026-05-04T00:00:00.000Z',
          message_type: 'ai',
          username: null,
          avatar: null,
          mime_type: null,
          status: 'complete',
          ai_model: null,
          usage: null,
          cost: null,
          reply_to: null,
          ui_payload: uiPayload,
        }],
      },
    ]);
    const store = new PostgresStore(pool, logger as any);

    const messages = await store.readMessagesByRoom('room-1');

    const readCall = pool.calls.find(call => /FROM room_messages/.test(call.sql));
    assert.ok(readCall, 'expected a room_messages read query');
    assert.match(readCall!.sql, /ui_payload/);
    assert.deepEqual(messages[0]?.uiPayload, uiPayload);
  });

  it('polls idle assistant dispatches in one atomic statement', async () => {
    const pool = new ScriptedPool();
    const store = new PostgresStore(pool, logger as any);
    assert.deepEqual(await store.claimTaskDispatches({ workerId: 'relay' }), []);
    assert.equal(pool.connectCalls, 0);
    assert.equal(pool.calls.length, 1);
    assert.match(pool.calls[0].sql, /FOR UPDATE OF dispatch SKIP LOCKED/);
    assert.match(pool.calls[0].sql, /UPDATE task_dispatch_outbox/);
  });

  it('locks the dispatch outbox before assistant runs during a test reset, like the relay', async () => {
    const pool = new ScriptedPool();
    await new PostgresStore(pool, logger as any).resetAllDataForTests();

    assert.match(pool.calls[0].sql, /TRUNCATE\b[^;]*\btask_dispatch_outbox\b[^;]*\bassistant_runs\b/);
  });

  it('locks rooms before messages and messages before assets during a test reset, like media appends', async () => {
    const pool = new ScriptedPool();
    await new PostgresStore(pool, logger as any).resetAllDataForTests();

    assert.match(pool.calls[0].sql, /TRUNCATE\b[^;]*\brooms\b[^;]*\broom_messages\b[^;]*\bmedia_assets\b/);
  });

  it('opens rooms before input requests in both the pending list and test reset', async () => {
    const pool = new ScriptedPool([{ rows: [{ total: 0 }] }]);
    const store = new PostgresStore(pool, logger as any);
    await store.readPersonalAgentPending('owner', { limit: 20, offset: 0 });
    await store.resetAllDataForTests();

    assert.match(pool.calls[0].sql, /FROM rooms\b[^;]*JOIN personal_agent_input_requests\b/);
    assert.match(pool.calls[1].sql, /TRUNCATE\b[^;]*\brooms\b[^;]*\bpersonal_agent_input_requests\b/);
  });

  it('locks personal questions and reviews before turns during a test reset, like task detail reads', async () => {
    const pool = new ScriptedPool();
    await new PostgresStore(pool, logger as any).resetAllDataForTests();

    assert.match(pool.calls[0].sql, /TRUNCATE\b[^;]*\bpersonal_agent_input_requests\b[^;]*\broom_agent_turns\b/);
    assert.match(pool.calls[0].sql, /TRUNCATE\b[^;]*\bpersonal_google_records\b[^;]*\broom_agent_turns\b/);
  });

  it('tracks AI cost totals and resets test data', async () => {
    const pool = new ScriptedPool([
      { rows: [{ total_usd: '0' }] },
      {
        rows: [{ total_usd: '0.25' }],
        assertCall(call) {
          assert.match(call.sql, /INSERT INTO room_ai_cost_totals/);
          assert.deepEqual(call.params, ['room-1', 0.25]);
        },
      },
      {
        rows: [{ total_usd: '1.5' }],
        assertCall(call) {
          assert.match(call.sql, /total_usd = EXCLUDED\.total_usd/);
          assert.deepEqual(call.params, ['room-1', 1.5]);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /DELETE FROM room_ai_cost_totals/);
          assert.deepEqual(call.params, ['room-1']);
        },
      },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /TRUNCATE .*room_ai_cost_totals/) },
      {
        rowCount: 2,
        assertCall(call) {
          assert.match(call.sql, /WHERE status = 'streaming'/);
          assert.match(call.sql, /ai_stream_owner_id = \$2/);
          assert.deepEqual(call.params, ['Response interrupted.', null]);
        },
      },
      {
        rowCount: 1,
        assertCall(call) {
          assert.match(call.sql, /ai_stream_owner_id = \$2/);
          assert.deepEqual(call.params, ['Response interrupted.', 'owner-1']);
        },
      },
    ]);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.incrementRoomAICost('room-1', null), { roomId: 'room-1', currency: 'USD', totalUsd: 0 });
    assert.deepEqual(await store.incrementRoomAICost('room-1', cost(0.25)), { roomId: 'room-1', currency: 'USD', totalUsd: 0.25 });
    assert.deepEqual(await store.setRoomAICostTotal('room-1', 1.5), { roomId: 'room-1', currency: 'USD', totalUsd: 1.5 });
    assert.deepEqual(await store.setRoomAICostTotal('room-1', 0), { roomId: 'room-1', currency: 'USD', totalUsd: 0 });
    await store.resetAllDataForTests();
    assert.equal(await store.failInterruptedStreamingMessages('Response interrupted.'), 2);
    assert.equal(await store.failInterruptedStreamingMessages('Response interrupted.', { aiStreamOwnerId: 'owner-1' }), 1);
  });

  it('persists room agent turn lifecycle metadata and recovers running turns', async () => {
    const turn: RoomAgentTurn = {
      id: 'turn-1',
      roomId: 'room-1',
      status: 'running',
      startedAt: '2026-05-03T00:00:00.000Z',
      backend: 'codex-app-server',
      assistantName: 'Codex',
      phase: 'preparing_sandbox',
      phaseMessage: 'Connecting to the workspace',
      lastHeartbeatAt: '2026-05-03T00:00:00.000Z',
      updatedAt: '2026-05-03T00:00:00.000Z',
    };
    const row = {
      id: turn.id,
      room_id: turn.roomId,
      status: turn.status,
      started_at: turn.startedAt,
      completed_at: null,
      final_message_id: null,
      backend: turn.backend,
      assistant_name: turn.assistantName,
      phase: turn.phase,
      phase_message: turn.phaseMessage,
      last_heartbeat_at: turn.lastHeartbeatAt,
      updated_at: turn.updatedAt,
    };
    const client = new ScriptedClient([
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'BEGIN') },
      {
        rows: [{ id: 'turn-1', room_id: 'room-1', lease_owner: null, lease_fence: null }],
        assertCall: call => assert.match(call.sql, /FROM rooms room JOIN room_agent_turns turn[\s\S]+FOR UPDATE OF room, turn SKIP LOCKED/),
      },
      { rows: [], assertCall: call => assert.match(call.sql, /FROM code_agent_room_leases/) },
      { rowCount: 0, assertCall: call => assert.match(call.sql, /DELETE FROM code_agent_room_leases/) },
      { rows: [{ id: 'turn-1' }], assertCall: call => assert.match(call.sql, /status = 'error'/) },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /UPDATE room_messages/) },
      { rowCount: 0, assertCall: call => assert.equal(call.sql, 'COMMIT') },
    ]);
    const pool = new ScriptedPool([
      { rows: [row], assertCall: call => assert.match(call.sql, /INSERT INTO room_agent_turns/) },
      { rows: [row], assertCall: call => assert.match(call.sql, /FROM room_agent_turns WHERE room_id/) },
      {
        rows: [{ room_id: 'room-1', turn_id: 'turn-1', owner_id: 'worker-1', fence: '1', expires_at: '2026-05-03T00:01:00.000Z' }],
        assertCall: call => assert.match(call.sql, /INSERT INTO code_agent_room_leases/),
      },
      { rows: [], assertCall: call => assert.match(call.sql, /ON CONFLICT \(room_id\)/) },
      {
        rows: [{ room_id: 'room-1', turn_id: 'turn-1', owner_id: 'worker-1', fence: '1', expires_at: '2026-05-03T00:01:30.000Z' }],
        assertCall: call => assert.match(call.sql, /UPDATE code_agent_room_leases/),
      },
      { rowCount: 1, assertCall: call => assert.match(call.sql, /DELETE FROM code_agent_room_leases/) },
    ], client);
    const store = new PostgresStore(pool, logger as any);

    assert.deepEqual(await store.upsertRoomAgentTurn(turn), turn);
    assert.deepEqual(await store.readRoomAgentTurns('room-1', ['turn-1']), [turn]);
    assert.equal(await store.failInterruptedRoomAgentTurns('2026-05-03T00:01:00.000Z'), 1);
    assert.equal((await store.acquireCodeAgentRoomLease(
      'room-1', 'turn-1', 'worker-1', '2026-05-03T00:00:00.000Z', 60_000
    ))?.fence, 1);
    assert.equal(await store.acquireCodeAgentRoomLease(
      'room-1', 'turn-2', 'worker-2', '2026-05-03T00:00:30.000Z', 60_000
    ), null);
    assert.equal((await store.renewCodeAgentRoomLease(
      'room-1', 'turn-1', 'worker-1', '2026-05-03T00:00:30.000Z', 60_000
    ))?.expiresAt, '2026-05-03T00:01:30.000Z');
    assert.equal(await store.releaseCodeAgentRoomLease('room-1', 'turn-1', 'worker-1'), true);
  });
});
