import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { Logger } from '../logger';
import { registerPersonalAgentContextRoutes } from '../routes/personalAgentContextRoutes';
import { registerPersonalAgentGoogleContextRoutes } from '../routes/personalAgentGoogleContextRoutes';
import { registerPersonalAgentRoutes } from '../routes/personalAgentRoutes';
import { registerPersonalAgentTaskContextRoutes } from '../routes/personalAgentTaskContextRoutes';
import { CodeAgentRoomContextService } from '../services/codeAgentRoomContext';
import type { MediaObjectStorage } from '../services/mediaObjectStorage';
import { PersonalAgentFileService } from '../services/personalAgentFiles';
import { PersonalAgentGoogleService } from '../services/personalAgentGoogle';
import { PersonalAgentGoogleAuth } from '../services/personalAgentGoogleAuth';
import { PersonalAgentNotificationService } from '../services/personalAgentNotifications';
import { PersonalAgentScheduler } from '../services/personalAgentScheduler';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import type { PersonalAgentMemory } from '../types';
import { createPostgresPool } from './postgresPool';
import { PostgresStore } from './postgresStore';
import { CompositeRoomStore, RealtimeRoomStore } from './store';

const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (url && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(url).pathname.slice(1))) throw Error('Personal updates require a test database');

describe('personal agent updates across devices', { skip: !url }, () => {
  const owner = 'updates-' + randomUUID(), other = 'other-' + randomUUID();
  const logger = new Logger('PersonalUpdatesTest');
  const signals: string[][] = [], pushes: string[] = [], sends: number[] = [];
  const googleReads: string[] = [];
  let reviewWakes = 0;
  let server: Server, origin: string, roomId: string, foreignRoom: string, context: CodeAgentRoomContextService;
  let database: PostgresStore, store: CompositeRoomStore, notifications: PersonalAgentNotificationService;
  const pool = url ? createPostgresPool(url, logger) : undefined;
  const now = new Date().toISOString();
  const notice = (target?: string) => ({ id: 'task:' + randomUUID(), clientId: owner, roomId: target, eventKey: randomUUID(),
    kind: 'task_complete' as const, title: 'Private title', body: 'Private answer', createdAt: now });
  const request = (path: string, clientId = owner, body?: object, method = 'POST') => fetch(origin + '/api/personal-agent/' + path, {
    headers: { 'x-client-auth-token': clientId, 'content-type': 'application/json' },
    ...(body ? { method, body: JSON.stringify(body) } : {}),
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
    const credential = await store.rotatePersonalGoogleCredential(owner, 'test-generation');
    await store.savePersonalGoogleCredential({ ...credential, connectionId: 'test' }, credential.generation);
    const google = new PersonalAgentGoogleService(store, {
      tokens: async () => ({ account: 'test@example.com', connectionId: 'test', accessToken: 'private-token',
        refreshToken: 'private-refresh', scopes: ['https://www.googleapis.com/auth/gmail.send'] }),
      accessToken: async () => 'synthetic',
    } as unknown as PersonalAgentGoogleAuth, {} as PersonalAgentFileService, async (input, init) => {
      const url = new Request(input, init).url;
      const path = new URL(url).pathname;
      googleReads.push(path);
      if (path.endsWith('/messages')) return Response.json({ messages: [] });
      if (path.endsWith('/threads/thread-1')) return Response.json({ id: 'thread-1', messages: [{ id: 'msg-1', threadId: 'thread-1' }] });
      if (path.endsWith('/calendarList') || path.endsWith('/events')) return Response.json({ items: [] });
      if (url.endsWith('/profile')) return Response.json({ emailAddress: 'test@example.com' });
      if (!url.endsWith('/messages/send')) throw new Error('Unexpected Google request');
      sends.push(signals.length);
      return Response.json({ id: 'synthetic-receipt', threadId: 'thread' });
    });
    const app = express();
    app.use(express.json());
    registerPersonalAgentRoutes(app, { store, logger, tasks, google, notifications, reviewDecided: async () => { reviewWakes++; },
      files: new PersonalAgentFileService(store, {} as MediaObjectStorage, logger),
      getClientId: req => req.header('x-client-auth-token') || null, authorizeClientRequest: async () => true });
    registerPersonalAgentContextRoutes(app, { store, logger, roomContext: context });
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

  it('signals only committed memory and profile changes from the UI, never reads or conflicting revisions', async () => {
    const check = () => assert.deepEqual(signals.splice(0), [[owner]]);
    const note = { kind: 'fact', title: 'Address', content: 'Private address' };
    const created = await request('memories', owner, note);
    assert.equal(created.status, 201);
    check();
    const {memory:first} = await created.json() as {memory:PersonalAgentMemory};
    const path = 'memories/' + first.id;
    assert.equal((await request('memories?id=' + first.id + '&limit=1')).status, 200);
    assert.equal((await request('memories', owner, note)).status, 409);
    assert.equal((await request(path, other, {...note,expectedUpdatedAt:first.updatedAt}, 'PATCH')).status, 409);
    assert.equal((await request(path, other, {expectedUpdatedAt:first.updatedAt}, 'DELETE')).status, 409);
    assert.deepEqual(signals, []);

    const writes = await Promise.all(['First change','Second change'].map(content =>
      request(path, owner, {...note,content,expectedUpdatedAt:first.updatedAt}, 'PATCH')));
    assert.deepEqual(writes.map(response => response.status).sort(), [200,409]);
    check();
    const {memory:current} = await writes.find(response => response.ok)!.json() as {memory:PersonalAgentMemory};
    const second = await request('memories', owner, {...note,title:'Next address'});
    assert.equal(second.status, 201);
    check();
    const {memory:next} = await second.json() as {memory:PersonalAgentMemory};
    const merge = (entry: PersonalAgentMemory) => request('memories/merge', owner, {
      ...note, id:entry.id, entries:[entry,next].map(({id,updatedAt})=>({id,updatedAt})),
    });
    assert.equal((await merge(first)).status, 409);
    assert.deepEqual(signals, []);
    const combined = await merge(current);
    assert.equal(combined.status, 200);
    check();
    const {memory:merged} = await combined.json() as {memory:PersonalAgentMemory};
    assert.equal((await store.readPersonalAgentMemories(owner,{id:next.id})).total, 0);
    const remove = () => request(path, owner, {expectedUpdatedAt:merged.updatedAt}, 'DELETE');
    assert.equal((await remove()).status, 200);
    check();
    assert.equal((await remove()).status, 409);
    const profile = await store.getPersonalAgentProfile(owner);
    assert.ok(profile);
    assert.deepEqual(signals, []);
    const update = () => request('profile', owner, {instructions:'Private instructions', expectedUpdatedAt:profile.updatedAt}, 'PUT');
    assert.equal((await update()).status, 200);
    check();
    assert.equal((await update()).status, 409);
    assert.deepEqual(signals, []);
    assert.deepEqual(pushes, []);
  });

  it('routes tool memory writes and profile changes to the authenticated turn owner without pushing', async () => {
    const turnId = randomUUID(), startedAt = new Date().toISOString();
    await store.upsertRoomAgentTurn({id:turnId, roomId:foreignRoom, status:'running', startedAt,
      updatedAt:startedAt, backend:'codex-app-server',assistantName:'Agent'});
    const lease = await store.acquireCodeAgentRoomLease(foreignRoom,turnId,other,startedAt,60000);
    assert.ok(lease);
    const token = context.issueTurnToken({clientId:other,roomId:foreignRoom,turnId,mode:'fullAccess'});
    const tool = (input:object, path='/records') => fetch(origin + '/api/code-agent/room-context/personal-memory' + path, {
      method:'PATCH', headers:{authorization:'Bearer ' + token,'content-type':'application/json'}, body:JSON.stringify(input),
    });
    const check = () => assert.deepEqual(signals.splice(0), [[other]]);
    const note = {kind:'fact', title:'Workplace', content:'Private fact', action:'save'};
    const write = async (input:object) => {
      const response = await tool(input);
      assert.equal(response.status, 200);
      check();
      return (await response.json() as {memory:PersonalAgentMemory}).memory;
    };
    try {
      const first = await write(note);
      const edited = await write({...note,id:first.id,content:'Corrected',expectedUpdatedAt:first.updatedAt});
      const next = await write({...note,title:'Related'});
      const merged = await write({...note,action:'merge',id:edited.id,entries:[edited,next].map(({id,updatedAt})=>({id,updatedAt}))});
      assert.ok(merged.provenance?.some(source => source.roomId===foreignRoom && source.turnId===turnId));
      assert.equal((await tool({action:'forget',id:merged.id,expectedUpdatedAt:edited.updatedAt})).status, 409);
      assert.deepEqual(signals, []);
      assert.equal((await tool({action:'forget',id:merged.id,expectedUpdatedAt:merged.updatedAt})).status, 200);
      check();
      const profile = await store.getPersonalAgentProfile(other);
      assert.ok(profile);
      const update = () => tool({memory:'Private about me',expectedUpdatedAt:profile.updatedAt},'');
      assert.equal((await update()).status, 200);
      check();
      assert.equal((await update()).status, 409);
    } finally {
      await store.releaseCodeAgentRoomLease(foreignRoom,turnId,other,lease.fence);
    }
    assert.equal((await tool(note)).status, 403);
    assert.deepEqual(signals, []);
    assert.deepEqual(pushes, []);
  });

  it('pages linked files after the first hundred without mixing in the rest of the account', async () => {
    const task = await store.createPersonalAgentThread(owner, 'Files in this task');
    const turnId = randomUUID(), startedAt = new Date().toISOString();
    await store.upsertRoomAgentTurn({id:turnId, roomId:task.id, status:'running', startedAt,
      updatedAt:startedAt, backend:'codex-app-server',assistantName:'Agent'});
    const lease = await database.acquireCodeAgentRoomLease(task.id,turnId,'linked-files',startedAt,60000);
    assert.ok(lease);
    const linked: string[] = [];
    const pdfQuestion = randomUUID(), plainQuestion = randomUUID();
    try {
      for (let n = 0; n < 102; n++) {
        const id = randomUUID();
        const file = await database.savePersonalAgentFile({
          id, clientId:owner, name:`document-${n}.pdf`, fields:[], byteSize:345, pageCount:1,
          objectKey:`private/${id}`, source:'fixture', createdAt:startedAt,
        }, n < 101 ? {roomId:task.id,turnId} : undefined);
        assert.ok(file);
        if (n < 101) linked.push(id);
      }
      // Force ties and an older last row to exercise both ordering columns.
      linked.sort();
      linked.unshift(linked.pop()!);
      await pool!.query(`UPDATE personal_agent_files SET created_at = CASE WHEN id=$1 THEN '2026-01-02'::timestamptz
        ELSE '2026-01-01'::timestamptz END WHERE id=ANY($2::text[])`,[linked[0],linked]);
      const question = {clientId:owner,roomId:task.id,turnId,question:'Confirm?',fields:[],createdAt:startedAt};
      assert.ok(await database.savePersonalAgentInputRequest({...question,id:pdfQuestion,fileId:linked[100]}));
      assert.ok(await database.savePersonalAgentInputRequest({...question,id:plainQuestion}));
    } finally {
      await database.releaseCodeAgentRoomLease(task.id,turnId,'linked-files',lease.fence);
    }
    const detail = await (await request('tasks/' + task.id)).json();
    assert.equal(detail.files.length,100);
    assert.equal(detail.fileTotal,101);
    const endpoint = `files?roomId=${task.id}`;
    const response = await request(endpoint + '&offset=100&limit=50');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    const next = await response.json();
    assert.equal(next.total,101);
    assert.equal(next.files.length,1);
    assert.deepEqual([...detail.files,...next.files].map(file=>file.id),linked);
    assert.equal('objectKey' in next.files[0],false);
    assert.equal('clientId' in next.files[0],false);
    assert.equal((await (await request('files?roomId=' + roomId)).json()).total,0);
    assert.equal((await request(endpoint,other)).status,404);
    assert.equal((await request('files?roomId=missing')).status,404);
    assert.equal((await request('files?roomId=')).status,400);
    const selected = await (await request(`tasks/${task.id}?requestId=${pdfQuestion}`)).json();
    assert.equal(selected.fileTotal,1);
    assert.deepEqual(selected.files,next.files);
    const plain = await (await request(`tasks/${task.id}?requestId=${plainQuestion}`)).json();
    assert.equal(plain.fileTotal,0);
    assert.deepEqual(plain.files,[]);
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

  it('returns the grant used by each mailbox and calendar read and rejects stale editor submissions before lookup', async () => {
    for (const [path, key] of [['mail', 'mail'], ['mail/threads/thread-1', 'mail'], ['calendars', 'calendars'], ['calendar/events', 'events']]) {
      const response = await request(path, owner, undefined, 'GET');
      assert.equal(response.status, 200);
      const body = await response.json() as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), ['account', 'connectionId', key].sort());
      assert.deepEqual([body.account, body.connectionId], ['test@example.com', 'test']);
      assert.ok(Array.isArray(body[key]));
      assert.doesNotMatch(JSON.stringify(body), /private-|Token/);
    }
    const email = { kind: 'email.send', data: { to: ['recipient@example.com'], subject: 'Test', body: 'Draft' } };
    const before = googleReads.length;
    for (const expectedConnectionId of [undefined, null, '', false, 'old']) {
      assert.equal((await request('actions', owner, { ...email, expectedConnectionId })).status, 409);
    }
    assert.equal((await request('actions', owner, { kind: 'calendar.delete', expectedConnectionId: 'old',
      data: { calendarId: 'primary', eventId: 'event-1', title: 'Shared' } })).status, 409);
    assert.equal(googleReads.length, before);
    assert.deepEqual(signals, []);
    const reply = { ...email, expectedConnectionId: 'test', data: { ...email.data, replyToMessageId: 'msg-1', threadId: 'thread-1' } };
    const missing = await request('actions', owner, { ...reply, data: { ...reply.data, replyToMessageId: 'missing' } });
    assert.equal(missing.status, 409);
    assert.equal((await missing.json() as {code:string}).code, 'google_reply_unavailable');
    assert.deepEqual(signals, []);
    assert.equal((await request('actions', owner, reply)).status, 201);
    assert.deepEqual(signals, [[owner]]);
  });

  it('refreshes a standalone approval at execution and again after the receipt is durable', async () => {
    const proposed = await request('actions', owner, { kind: 'email.send', expectedConnectionId: 'test',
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

  it('returns page and tool proposals and wakes each decided task even without activity storage', async t => {
    const room = await store.createPersonalAgentThread(owner, 'Prepare a report'), turnId = randomUUID();
    await store.upsertRoomAgentTurn({ id: turnId, roomId: room.id, status: 'running', startedAt: now,
      backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now });
    assert.ok(await store.acquireCodeAgentRoomLease(room.id, turnId, owner, now, 60000));
    const token = context.issueTurnToken({ clientId: owner, roomId: room.id, turnId, mode: 'fullAccess' });
    const save = database.savePersonalGoogleRecord.bind(database);
    const attempted: unknown[] = [];
    t.mock.method(database, 'savePersonalGoogleRecord', async (...args: Parameters<typeof save>) => {
      if (args[0].kind === 'activity') {
        attempted.push(args[0].data.status);
        throw Error('Timeline unavailable');
      }
      return save(...args);
    });
    const before = (await database.readPersonalGoogleRecords(owner, 'action')).length, wakes = reviewWakes;
    const email = { kind: 'email.send', data: { to: ['recipient@example.com'], subject: 'Report', body: 'Private content' } };
    const page = await request('actions', owner, { ...email, expectedConnectionId: 'test' });
    const tool = await fetch(origin + '/api/code-agent/room-context/personal-google', {
      method: 'PATCH', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'propose', data: email }),
    });
    assert.deepEqual([page.status, tool.status], [201, 200]);
    assert.equal((await database.readPersonalGoogleRecords(owner, 'action')).length, before + 2);
    assert.deepEqual(signals.splice(0), [[owner], [owner]]);
    for (const [response, decision, status] of [[page, 'approve', 'succeeded'], [tool, 'deny', 'denied']] as const) {
      const { action } = await response.json() as { action: { id: string; updatedAt: string } };
      const decide = () => request('actions/' + action.id + '/decide', owner, { decision, expectedUpdatedAt: action.updatedAt });
      const result = await decide();
      assert.equal(result.status, 200);
      assert.equal((await result.json() as { action: { status: string } }).action.status, status);
      assert.equal((await decide()).status, 409);
    }
    assert.equal(reviewWakes, wakes + 2);
    assert.deepEqual(attempted, ['awaiting_review', 'awaiting_review', 'executing', 'succeeded', 'denied']);
    assert.deepEqual(signals, [[owner], [owner], [owner]]);
    assert.deepEqual(sends, [1]);
  });

  it('preserves committed writes when the realtime signal fails', async () => {
    const offline = new CompositeRoomStore(database, {} as RealtimeRoomStore, undefined, () => { throw Error('Offline'); });
    const memory = await offline.savePersonalAgentMemory({id:randomUUID(),clientId:owner,kind:'fact',title:'Offline',
      content:'Saved without a socket',source:'Test',createdAt:now,updatedAt:now});
    assert.ok(memory);
    assert.equal((await store.readPersonalAgentMemories(owner,{id:memory.id})).memories[0].content,memory.content);
    assert.equal(await offline.deletePersonalAgentMemory(owner,memory.id,memory.updatedAt),true);
    assert.equal((await store.readPersonalAgentMemories(owner,{id:memory.id})).total,0);
    const saved = await offline.savePersonalAgentGoal({ id: randomUUID(), clientId: owner, title: 'Schedule', prompt: 'Reminder',
      schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now });
    const stopped = await offline.stopPersonalAgentGoal(owner, saved.id, saved.updatedAt, false);
    assert.equal(stopped.goal.enabled, false);
    await store.stopPersonalAgentGoal(owner, saved.id, stopped.goal.updatedAt, true);
    assert.deepEqual(signals, [[owner]]);
  });
});
