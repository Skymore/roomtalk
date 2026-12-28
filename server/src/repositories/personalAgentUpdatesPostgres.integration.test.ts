import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { Logger } from '../logger';
import { registerPersonalAgentGoogleContextRoutes } from '../routes/personalAgentGoogleContextRoutes';
import { registerPersonalAgentRoutes } from '../routes/personalAgentRoutes';
import { registerPersonalAgentTaskContextRoutes } from '../routes/personalAgentTaskContextRoutes';
import { CodeAgentRoomContextService } from '../services/codeAgentRoomContext';
import { PersonalAgentFileService } from '../services/personalAgentFiles';
import { PersonalAgentGoogleService } from '../services/personalAgentGoogle';
import { PersonalAgentGoogleAuth } from '../services/personalAgentGoogleAuth';
import { PersonalAgentNotificationService } from '../services/personalAgentNotifications';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import { createPostgresPool } from './postgresPool';
import { PostgresStore } from './postgresStore';
import { CompositeRoomStore, RealtimeRoomStore } from './store';

const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (url && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(url).pathname.slice(1))) throw Error('Personal updates require a test database');

describe('personal agent updates across devices', { skip: !url }, () => {
  const owner = 'updates-' + randomUUID(), other = 'other-' + randomUUID();
  const logger = new Logger('PersonalUpdatesTest');
  const signals: string[][] = [], pushes: string[] = [], sends: number[] = [];
  let server: Server, origin: string, roomId: string, foreignRoom: string, context: CodeAgentRoomContextService;
  let database: PostgresStore, store: CompositeRoomStore, notifications: PersonalAgentNotificationService;
  const pool = url ? createPostgresPool(url, logger) : undefined;
  const now = new Date().toISOString();
  const notice = (target?: string) => ({ id: 'task:' + randomUUID(), clientId: owner, roomId: target, eventKey: randomUUID(),
    kind: 'task_complete' as const, title: 'Private title', body: 'Private answer', createdAt: now });
  const request = (path: string, clientId = owner, body?: object) => fetch(origin + '/api/personal-agent/' + path, {
    headers: { 'x-client-auth-token': clientId, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });

  before(async () => {
    database = new PostgresStore(pool!, logger);
    await database.initializeSchema();
    for (const clientId of [owner, other]) {
      await database.createPasswordAccountForClient({ clientId, accountId: clientId, now });
      await database.ensurePersonalAgentProfile(clientId);
    }
    store = new CompositeRoomStore(database, {} as RealtimeRoomStore, undefined, (...args: string[]) => { signals.push(args); });
    roomId = (await store.createPersonalAgentThread(owner, 'Personal work')).id;
    foreignRoom = (await store.getPersonalAgentProfile(other))!.mainRoomId;
    context = new CodeAgentRoomContextService(store, { tokenSecret: 'updates-test-secret' });
    notifications = new PersonalAgentNotificationService(store, logger, async item => { pushes.push(item.id); });
    const scheduler = new PersonalAgentScheduler(store, { resumeQueuedTurns: async () => {} }, logger, {
      selectedModel: { id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: '' },
    });
    const tasks = new PersonalAgentTaskService(store, { create: scheduler.createQueuedMessage.bind(scheduler), wake: async () => {} });
    const credential = await store.rotatePersonalGoogleCredential(owner, 'test-generation', false);
    await store.savePersonalGoogleCredential({ ...credential, connectionId: 'test' }, credential.generation);
    const google = new PersonalAgentGoogleService(store, {
      tokens: async () => ({ account: 'test@example.com', connectionId: 'test', scopes: ['https://www.googleapis.com/auth/gmail.send'] }),
      accessToken: async () => 'synthetic',
    } as unknown as PersonalAgentGoogleAuth, {} as PersonalAgentFileService, async (input, init) => {
      const url = new Request(input, init).url;
      if (url.endsWith('/profile')) return Response.json({ emailAddress: 'test@example.com' });
      if (!url.endsWith('/messages/send')) throw new Error('Unexpected Google request');
      sends.push(signals.length);
      return Response.json({ id: 'synthetic-receipt', threadId: 'thread' });
    });
    const app = express();
    app.use(express.json());
    registerPersonalAgentRoutes(app, { store, logger, tasks, google, notifications,
      getClientId: req => req.header('x-client-auth-token') || null, authorizeClientRequest: async () => true });
    registerPersonalAgentTaskContextRoutes(app, { store, logger, tasks, roomContext: context });
    registerPersonalAgentGoogleContextRoutes(app, { store, logger, google, roomContext: context });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  beforeEach(() => { signals.length = pushes.length = sends.length = 0; });
  after(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await pool!.query('DELETE FROM rooms WHERE creator_id=ANY($1::text[])', [[owner, other]]);
    await pool!.query('DELETE FROM accounts WHERE id=ANY($1::text[])', [[owner, other]]);
    await pool!.end?.();
  });

  it('locates only an owned notification and room without marking it read or pushing again', async () => {
    const own = { ...notice(roomId), id: 'task:foo+bar&baz/' + randomUUID() }, detached = notice(), foreign = notice(foreignRoom);
    await notifications.publish(own);
    await notifications.publish(own);
    await database.savePersonalAgentNotification(detached);
    await database.savePersonalAgentNotification(foreign);
    const target = (id: string, client = owner) => request('notifications/' + encodeURIComponent(id) + '/target', client);
    assert.equal((await target(own.id, '')).status, 401);
    const response = await target(own.id);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { roomId });
    assert.match(response.headers.get('cache-control')!, /no-store/);
    assert.equal((await store.readPersonalAgentNotification(owner, own.id))!.readAt, undefined);
    for (const result of [await target(own.id, other), await target(detached.id), await target(foreign.id), await target('missing')]) {
      assert.equal(result.status, 404);
      assert.deepEqual(await result.json(), { error: 'Update not found' });
    }
    assert.deepEqual(signals, []);
    const read = 'notifications/' + encodeURIComponent(own.id) + '/read';
    assert.equal((await request(read, other, {})).status, 404);
    assert.equal((await request(read, owner, {})).status, 200);
    assert.deepEqual(signals, [[owner]]);
    assert.deepEqual(pushes, [own.id]);
  });

  it('signals tool questions, first answers, proposals, decisions and controls only to the owner', async () => {
    const turnId = randomUUID();
    await store.upsertRoomAgentTurn({ id: turnId, roomId, status: 'running', startedAt: now,
      backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now });
    const lease = await store.acquireCodeAgentRoomLease(roomId, turnId, owner, now, 60000);
    assert.ok(lease);
    const token = context.issueTurnToken({ clientId: owner, roomId, turnId, mode: 'fullAccess' });
    const tool = (path: string, input: object) => fetch(origin + '/api/code-agent/room-context/personal-' + path, {
      method: 'PATCH', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    const check = () => assert.deepEqual(signals.splice(0), [[owner]]);
    const question = await tool('task', { operation: 'request-input', question: 'Where should I send the report?' });
    assert.equal(question.status, 200);
    check();
    const { request: input } = await question.json() as { request: { id: string } };
    const answer = (text: string) => request('tasks/' + roomId + '/inputs/' + input.id, owner, { text });
    const first = await answer('Office');
    assert.equal(first.status, 200);
    check();
    assert.deepEqual(await (await answer('Another device')).json(), await first.json());
    assert.deepEqual(signals, []);
    const proposed = await tool('google', { operation: 'propose', data: { kind: 'email.send',
      data: { to: ['recipient@example.com'], subject: 'Report', body: 'Private content' } } });
    assert.equal(proposed.status, 200);
    check();
    const { action } = await proposed.json() as { action: { id: string; updatedAt: string } };
    const decide = () => request('actions/' + action.id + '/decide', owner, { decision: 'deny', expectedUpdatedAt: action.updatedAt });
    assert.equal((await decide()).status, 200);
    check();
    assert.equal((await decide()).status, 409);
    assert.deepEqual(signals, []);
    assert.equal((await tool('task', { operation: 'control', action: 'pause' })).status, 200);
    check();
    assert.equal((await request('tasks/' + roomId + '/control', owner, { action: 'cancel' })).status, 200);
    check();
    assert.deepEqual(pushes, []);
    assert.deepEqual(sends, []);
  });

  it('refreshes a standalone approval at execution and again after the receipt is durable', async () => {
    const proposed = await request('actions', owner, { kind: 'email.send',
      data: { to: ['recipient@example.com'], subject: 'Report', body: 'Private content' } });
    assert.equal(proposed.status, 201);
    const { action } = await proposed.json() as { action: { id: string; updatedAt: string } };
    assert.deepEqual(signals.splice(0), [[owner]]);
    const result = await request('actions/' + action.id + '/decide', owner, { decision: 'approve', expectedUpdatedAt: action.updatedAt });
    assert.equal(result.status, 200);
    assert.deepEqual(sends, [1]);
    assert.deepEqual(signals, [[owner], [owner]]);
    assert.equal((await store.readPersonalAgentReview(owner, action.id))?.data.status, 'succeeded');
    assert.deepEqual(pushes, []);
  });

  it('preserves committed writes when the realtime signal fails', async () => {
    const offline = new CompositeRoomStore(database, {} as RealtimeRoomStore, undefined, () => { throw Error('Offline'); });
    const saved = await offline.savePersonalAgentGoal({ id: randomUUID(), clientId: owner, title: 'Schedule', prompt: 'Reminder',
      schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now });
    const stopped = await offline.stopPersonalAgentGoal(owner, saved.id, saved.updatedAt, false);
    assert.equal(stopped.goal.enabled, false);
    await store.stopPersonalAgentGoal(owner, saved.id, stopped.goal.updatedAt, true);
    assert.deepEqual(signals, [[owner]]);
  });
});
