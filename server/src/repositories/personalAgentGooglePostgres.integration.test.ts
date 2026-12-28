import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before,after,describe,it,type TestContext } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { createPostgresPool } from './postgresPool';
import { PostgresStore,PostgresPool } from './postgresStore';
import { PersonalAgentGoogleAuth, PersonalGoogleError } from '../services/personalAgentGoogleAuth';
import { PersonalAgentGoogleService } from '../services/personalAgentGoogle';
import { PersonalAgentFileService } from '../services/personalAgentFiles';
import type { MediaObjectStorage } from '../services/mediaObjectStorage';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';

const url = isolatedPostgresTestUrl();
const logger = {info(){},warn(){},error(){},debug(){}};
const owner = `google-test-${randomUUID()}`,other = `google-other-${randomUUID()}`;
const config = {clientId:'test-client',clientSecret:'synthetic-client-secret',encryptionKey:'test-google-encryption-key',redirectUri:'http://127.0.0.1/api/personal-agent/google/callback'};
const scopes = ['gmail.readonly','gmail.send','calendar.events','calendar.events.readonly','calendar.calendarlist.readonly'].map(scope=>`https://www.googleapis.com/auth/${scope}`).join(' ');

describe('personal Google durable account and review flows',{skip:!url},()=>{
  let pool:PostgresPool,store:PostgresStore,auth:PersonalAgentGoogleAuth,service:PersonalAgentGoogleService,files:PersonalAgentFileService;
  let onRequest: (request:Request)=>Promise<Response>;
  const requests:Request[] = [];
  const fetcher:typeof fetch = async(input,init)=>{
    const request = new Request(input,init);requests.push(request);
    return onRequest(request);
  };
  const event = {id:'event-1',etag:'"revision-1"',summary:'Reviewed event',start:{dateTime:'2026-10-10T09:00:00-07:00',timeZone:'America/Los_Angeles'},end:{dateTime:'2026-10-10T10:00:00-07:00'}};
  const defaultRequest = async (request:Request) => {
    const url = new URL(request.url);
    if (url.pathname === '/token') return Response.json({access_token:'synthetic-access-token',refresh_token:'synthetic-refresh-token',expires_in:3600,scope:scopes});
    if (url.pathname.endsWith('/profile')) return Response.json({emailAddress:'owner@example.com'});
    if (url.pathname.endsWith('/calendarList')) return Response.json({items:[]});
    if (url.pathname.endsWith('/revoke')) return new Response(null,{status:200});
    if (url.pathname.endsWith('/messages/send')) return Response.json({id:'sent-1',threadId:'thread-1'});
    if (url.pathname.endsWith('/events/event-1')) return Response.json(event);
    if (url.pathname.endsWith('/events') && request.method === 'POST') return Response.json({...event,id:'created-1'});
    throw Error(`Unexpected Google fixture request: ${url.pathname}`);
  };
  const connect = async () => {
    const result = await auth.connect(owner,true),state = new URL(result.url).searchParams.get('state')!;
    await auth.callback(state,'synthetic-code');return state;
  };
  const runningSource = async (clientId = owner) => {
    const room = await store.createPersonalAgentThread(clientId, 'Review source');
    const now = new Date().toISOString();
    const turn = { id: randomUUID(), roomId: room.id, startedAt: now, backend: 'codex-app-server' as const, assistantName: 'Agent', updatedAt: now };
    await store.upsertRoomAgentTurn({ ...turn, status: 'running' });
    const lease = await store.acquireCodeAgentRoomLease(room.id, turn.id, 'review-worker', now, 60000);
    assert.ok(lease);
    const finish = async (status: 'complete' | 'cancelled' | 'error') => {
      await store.upsertRoomAgentTurn({ ...turn, status });
      await store.releaseCodeAgentRoomLease(room.id, turn.id, lease.ownerId, lease.fence);
    };
    return { room, turn, finish, source: { roomId: room.id, turnId: turn.id } };
  };
  const duringRequest = async <T>(path: string, run: () => Promise<T>, change: () => Promise<unknown>) => {
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    onRequest = async request => {
      if (new URL(request.url).pathname.endsWith(path)) { entered(); await barrier; }
      return defaultRequest(request);
    };
    const deciding = run();
    try {
      await Promise.race([waiting, deciding.then(() => assert.fail(`Expected a request to ${path}`))]);
      await change();
    } finally {
      onRequest = defaultRequest;
      release();
    }
    return deciding;
  };
  const approveDuring = (action: { id: string; updatedAt: string }, path: string, change: () => Promise<unknown>) =>
    duringRequest(path, () => service.decide(owner, action.id, action.updatedAt, 'approve'), change);
  before(async()=>{
    pool=createPostgresPool(url!,logger as any);store=new PostgresStore(pool,logger as any);await store.initializeSchema();
    for (const clientId of [owner,other]) {await store.createPasswordAccountForClient({clientId,accountId:clientId,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(clientId);}
    onRequest=defaultRequest;auth=new PersonalAgentGoogleAuth(store as any,config,fetcher);
    files=new PersonalAgentFileService(store as any,{} as any,logger as any);
    service=new PersonalAgentGoogleService(store as any,auth,files,fetcher);
  });
  after(async()=>{
    if (pool) {await pool.query('DELETE FROM rooms WHERE creator_id=ANY($1::text[])',[[owner,other]]);await pool.query('DELETE FROM accounts WHERE id=ANY($1::text[])',[[owner,other]]);await pool.end?.();}
  });
  it('stores PKCE state once, encrypts tokens, and keeps public connection metadata private',async()=>{
    const result = await auth.connect(owner,true),params = new URL(result.url).searchParams;
    assert.equal(params.get('code_challenge_method'),'S256');assert.equal(params.get('access_type'),'offline');
    const rows = await pool.query('SELECT * FROM personal_google_oauth_states WHERE id=$1',[params.get('state')]);
    assert.equal(rows.rows[0].client_id,owner);assert.ok(rows.rows[0].verifier);assert.notEqual(rows.rows[0].verifier,params.get('code_challenge'));
    await auth.callback(params.get('state')!,'synthetic-code');
    await assert.rejects(auth.callback(params.get('state')!,'same-code'),/expired/);
    const credential = await store.readPersonalGoogleCredential(owner);
    assert.equal(JSON.stringify(credential).includes('synthetic-access-token'),false);
    assert.equal(JSON.stringify(credential).includes('synthetic-refresh-token'),false);
    const status = await auth.status(owner);assert.equal(status.connected,true);assert.equal(status.canSend,true);assert.equal(status.account,'owner@example.com');
    assert.ok(status.connectionId);
    assert.equal(status.connectionId, credential!.connectionId);
    assert.doesNotMatch(JSON.stringify(status), /synthetic-|refreshToken|accessToken|generation|secret/);
    assert.equal(await auth.tokens(other),null);
  });
  it('records the source task and prevents a cancelled task from executing its reviewed action',async()=>{
    onRequest=defaultRequest;await connect();
    const { source, finish } = await runningSource();
    const proposed=await service.propose(owner,{kind:'email.send',data:{to:['recipient@example.com'],subject:'Confirmed source task',body:'Actual proposed message'}},source);
    assert.equal(proposed.action.sourceRoomId,source.roomId);assert.equal(proposed.action.sourceTurnId,source.turnId);
    await finish('cancelled');
    const sent=requests.filter(item=>item.url.endsWith('/messages/send')).length;
    await assert.rejects(service.decide(owner,proposed.action.id,proposed.action.updatedAt,'approve'),/Cancelled tasks cannot execute/);
    assert.equal(requests.filter(item=>item.url.endsWith('/messages/send')).length,sent);
    assert.equal((await service.decide(owner,proposed.action.id,proposed.action.updatedAt,'deny')).action.status,'denied');
  });

  const reviewCounts = async () => (await pool.query(`SELECT kind, count(*) FROM personal_google_records
    WHERE client_id=$1 AND kind IN ('action','activity') GROUP BY kind ORDER BY kind`, [owner])).rows;
  const conflict = (error: unknown) => error instanceof PersonalGoogleError && error.status === 409;

  for (const kind of ['mail', 'event'] as const) {
    it(`rejects late ${kind} cache writes after reconnect and disconnect, including a matching row version`, async () => {
      await connect();
      const original = (await auth.status(owner)).connectionId!;
      const id = randomUUID();
      const save = (connectionId: string, key = id, version?: string) => store.savePersonalGoogleRecord({
        clientId: owner, kind, id: key, connectionId, data: { source: connectionId }, updatedAt: new Date().toISOString(),
      }, version);
      const first = await save(original);
      assert.ok(first);
      await connect();
      const current = (await auth.status(owner)).connectionId!;
      assert.notEqual(original, current);
      assert.equal(await save(original, id, first.updatedAt), null);
      assert.equal(await save(original, randomUUID()), null);
      const replacement = await save(current);
      assert.ok(replacement);
      assert.equal(await save(original), null);
      assert.deepEqual(await store.readPersonalGoogleRecords(owner, kind, id), [replacement]);
      await auth.disconnect(owner, current);
      assert.equal(await save(current), null);
      assert.deepEqual(await store.readPersonalGoogleRecords(owner, kind, id), [replacement]);
    });
  }

  it('disconnects only the displayed grant once, even after same-account reauthorization', async () => {
    await connect();
    const first = await auth.status(owner);
    await connect();
    const current = await auth.status(owner);
    assert.equal(first.account, current.account);
    assert.notEqual(first.connectionId, current.connectionId);
    let wakes = 0;
    const offset = requests.length;
    const disconnect = (id: string) => auth.disconnect(owner, id, () => { wakes++; });
    await assert.rejects(disconnect(first.connectionId!), conflict);
    assert.deepEqual(await auth.status(owner), current);
    assert.equal(wakes, 0);
    assert.equal(requests.length, offset);
    await duringRequest('/revoke', () => disconnect(current.connectionId!), async () => {
      assert.equal(wakes, 1);
      assert.equal(await auth.tokens(owner), null);
      await assert.rejects(disconnect(current.connectionId!), conflict);
      await connect();
    });
    const revokes = requests.slice(offset).filter(request => request.url.endsWith('/revoke'));
    assert.equal(revokes.length, 1);
    assert.equal(await revokes[0].text(), 'token=synthetic-refresh-token');
    assert.equal(wakes, 1);
    assert.ok((await auth.status(owner)).connected);
  });

  for (const failure of [400, 503, 'network', 'timeout'] as const) {
    it('keeps the local disconnect and distinguishes unconfirmed revocation on ' + failure, async () => {
      await connect();
      const current = await auth.status(owner);
      let wakes = 0, revokes = 0;
      onRequest = async request => {
        assert.ok(request.url.endsWith('/revoke'));
        revokes++;
        if (failure === 'network') throw new TypeError('synthetic-network-error');
        if (failure === 'timeout') throw new DOMException('expired', 'TimeoutError');
        return new Response(null, {status: failure});
      };
      try {
        await assert.rejects(auth.disconnect(owner, current.connectionId!, () => { wakes++; }),
          { status: 502, code: 'google_revocation_unconfirmed', message: /Disconnected locally/ });
        assert.equal(wakes, 1);
        assert.equal(revokes, 1);
        assert.equal(await auth.tokens(owner), null);
      } finally { onRequest = defaultRequest; }
    });
  }

  it('publishes no stale action or activity when the grant changes during calendar lookup', async () => {
    await connect();
    const {source, finish} = await runningSource();
    for (const task of [undefined, source]) {
      const before = await reviewCounts();
      const prepare = () => service.propose(owner, {kind:'calendar.delete', data:{
        calendarId:'primary', eventId:event.id, title:event.summary,
      }}, task);
      await assert.rejects(duringRequest('/events/event-1', prepare, connect), conflict);
      assert.deepEqual(await reviewCounts(), before);
    }
    await finish('complete');
  });

  it('drops a proposal disconnected during attachment validation without sending mail', async t => {
    await connect();
    const {source, finish} = await runningSource();
    const before = await reviewCounts(), offset = requests.length;
    const id = (await auth.status(owner)).connectionId!;
    t.mock.method(files, 'get', async () => {
      await auth.disconnect(owner, id);
      return { file: { name: 'fake.pdf' } };
    });
    await assert.rejects(service.propose(owner, {kind:'email.send', data: {
      to:['recipient@example.com'], subject:'Changed account', body:'Review', attachmentIds:['file'],
    }}, source), conflict);
    assert.deepEqual(await reviewCounts(), before);
    assert.deepEqual(requests.slice(offset).map(item => new URL(item.url).pathname), ['/revoke']);
    await finish('complete');
  });

  it('cannot propose a new action for another account or another room of the same account', async () => {
    await connect();
    const current = await runningSource(), foreign = await runningSource(other);
    const before = await reviewCounts();
    const email = { kind: 'email.send', data: { to: ['a@example.com'], subject: 'Review', body: 'Private' } };
    await assert.rejects(service.propose(owner, email, foreign.source), conflict);
    await assert.rejects(service.propose(owner, email, { ...current.source,
      roomId: (await store.getPersonalAgentProfile(owner))!.mainRoomId }), conflict);
    assert.deepEqual(await reviewCounts(), before);
  });

  for (const state of ['expired', 'paused', 'cancelled', 'complete', 'error', 'superseded'] as const) {
    it('does not publish a review when the source becomes ' + state + ' during calendar lookup', async () => {
      await connect();
      const { source, finish, turn } = await runningSource();
      const before = await reviewCounts(), offset = requests.length;
      const propose = () => service.propose(owner, { kind: 'calendar.update', data: {
        eventId: event.id, title: 'Update', start: event.start.dateTime, end: event.end.dateTime,
      } }, source);
      await assert.rejects(duringRequest('/events/event-1', propose, async () => {
        // Preparing a review must not hold the room lock over a network request.
        await pool.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE NOWAIT', [source.roomId]);
        if (state === 'expired') await pool.query("UPDATE code_agent_room_leases SET expires_at=now()-interval '1 second' WHERE room_id=$1", [source.roomId]);
        else if (state === 'paused' || state === 'cancelled') await pool.query('UPDATE rooms SET personal_agent_task_control=$2 WHERE id=$1', [source.roomId, state]);
        else if (state === 'superseded') await store.upsertRoomAgentTurn({ ...turn, status: 'running', id: randomUUID(), startedAt: new Date(Date.now() + 1000).toISOString() });
        else await finish(state);
      }), conflict);
      assert.deepEqual(requests.slice(offset).map(request => request.method), ['GET']);
      assert.deepEqual(await reviewCounts(), before);
    });
  }

  it('rejects an in-flight OAuth callback after disconnect instead of reviving the connection',async()=>{
    const result = await auth.connect(owner,true),state = new URL(result.url).searchParams.get('state')!;
    let entered!:()=>void,release!:()=>void;
    const tokenEntered = new Promise<void>(resolve=>{entered=resolve;}),barrier = new Promise<void>(resolve=>{release=resolve;});
    onRequest = async request=>{if(new URL(request.url).pathname === '/token'){entered();await barrier;}return defaultRequest(request);};
    const callback = auth.callback(state,'in-flight-code');const rejected = assert.rejects(callback,/disconnected during sign-in/);
    await tokenEntered;await auth.disconnect(owner,(await auth.status(owner)).connectionId ?? null);release();await rejected;
    assert.equal(await auth.tokens(owner),null);onRequest=defaultRequest;await connect();
  });
  it('persists drafts across service restarts and rejects a stale correction and a different owner',async()=>{
    const saved = await service.saveDraft(owner,{to:['recipient@example.com'],subject:'Actual private draft',body:'Draft text',attachmentIds:[]});
    const restarted = new PersonalAgentGoogleService(store as any,auth,{} as any,fetcher);
    assert.equal((await restarted.drafts(owner)).drafts[0].subject,'Actual private draft');
    const draft = saved.draft as Record<string,unknown>;
    const updated = await restarted.saveDraft(owner,{...draft,body:'Correction',expectedUpdatedAt:draft.updatedAt});
    assert.equal(updated.draft.body,'Correction');
    await assert.rejects(service.saveDraft(owner,{...draft,body:'Stale',expectedUpdatedAt:draft.updatedAt}),/changed/);
    assert.deepEqual((await service.drafts(other)).drafts,[]);
    await assert.rejects(service.saveDraft(other,{...draft,body:'Other owner'}),/not found/);
  });
  it('claims an exact review once and preserves the real API receipt across service restarts',async()=>{
    const proposed = await service.propose(owner,{kind:'email.send',data:{to:['recipient@example.com'],subject:'Reviewed test',body:'Exact body',attachmentIds:[]}});
    const before = requests.filter(request=>request.url.endsWith('/messages/send')).length;
    const decisions = await Promise.allSettled([
      service.decide(owner,proposed.action.id,proposed.action.updatedAt,'approve'),
      service.decide(owner,proposed.action.id,proposed.action.updatedAt,'approve'),
    ]);
    assert.equal(decisions.filter(result=>result.status === 'fulfilled').length,1);
    assert.equal(requests.filter(request=>request.url.endsWith('/messages/send')).length-before,1);
    const action = (await service.actions(owner)).actions.find(action=>action.id === proposed.action.id)!;
    assert.equal(action.status,'succeeded');assert.equal(action.result,'Gmail sent message · sent-1');
    assert.deepEqual((await service.actions(other)).actions,[]);
    const timeline=(await new PersonalAgentGoogleService(store as any,auth,{} as any,fetcher).activity(owner)).activity.filter(item=>item.actionId===proposed.action.id);
    assert.equal(timeline.length,3);
    assert.deepEqual(timeline.map(item=>item.status).sort(),['awaiting_review','executing','succeeded']);
    assert.ok(timeline.some(item=>item.detail==='Gmail sent message · sent-1'));
    assert.deepEqual((await service.activity(other)).activity,[]);
  });

  const email = { kind: 'email.send', data: { to: ['recipient@example.com'], subject: 'Private title', body: 'Private body' } };
  it('rejects a slow calendar response on reconnect and labels the retry with the current grant', async () => {
    await connect();
    const { connectionId, account } = await auth.status(owner);
    await assert.rejects(duringRequest('/calendarList', () => service.calendars(owner), connect), conflict);
    const current = (await auth.status(owner)).connectionId;
    assert.notEqual(current, connectionId);
    assert.deepEqual(await service.calendars(owner), { connectionId: current, account, calendars: [] });
  });

  it('rejects stale editors before looking up files or events even for the same mailbox', async t => {
    await connect();
    const original = (await auth.status(owner)).connectionId!;
    await connect();
    const current = (await auth.status(owner)).connectionId!;
    assert.notEqual(original, current);
    const get = t.mock.method(files, 'get', async () => ({ file: { name: 'Local.pdf' } }));
    const before = await reviewCounts(), start = requests.length;
    const attached = { ...email, data: { ...email.data, attachmentIds: ['local'] } };
    const data = { calendarId: 'primary', eventId: event.id, title: 'Edited', start: event.start.dateTime, end: event.end.dateTime };
    for (const proposal of [attached, { kind: 'calendar.create', data }, { kind: 'calendar.update', data }, { kind: 'calendar.delete', data }]) {
      await assert.rejects(service.propose(owner, proposal, undefined, original), conflict);
    }
    assert.equal(get.mock.callCount(), 0);
    assert.equal(requests.length, start);
    assert.deepEqual(await reviewCounts(), before);
    assert.equal((await service.propose(owner, attached, undefined, current)).action.connectionId, current);
    assert.equal(get.mock.callCount(), 1);
    await auth.disconnect(owner, current);
    await assert.rejects(service.propose(owner, attached, undefined, current), conflict);
    assert.equal(get.mock.callCount(), 1);
  });

  it('checks reply message and thread on the original connection, including tool proposals', async () => {
    await connect();
    const first = (await auth.status(owner)).connectionId!;
    const { source, finish } = await runningSource();
    const reply = { ...email, data: { ...email.data, replyToMessageId: 'message', threadId: 'thread' } };
    const cache = (connectionId: string) => store.savePersonalGoogleRecord({ clientId: owner, kind: 'mail', id: 'message',
      data: { id: 'message', threadId: 'thread' }, connectionId, updatedAt: new Date().toISOString() });
    await cache(first);
    await connect();
    const current = (await auth.status(owner)).connectionId!, before = await reviewCounts(), start = requests.length;
    await assert.rejects(service.propose(owner, reply, undefined, current), conflict);
    await assert.rejects(service.propose(owner, reply, source), conflict);
    await cache(current);
    await assert.rejects(service.propose(owner, reply, undefined, first), conflict);
    const draft = (replyConnectionId: string) => ({ ...reply, data: { ...reply.data, replyConnectionId } });
    await assert.rejects(service.propose(owner, draft(first), undefined, current), conflict);
    for (const refs of [{ threadId: 'wrong' }, { replyToMessageId: 'missing' }, { replyToMessageId: undefined }]) {
      await assert.rejects(service.propose(owner, { ...reply, data: { ...reply.data, ...refs } }, source), conflict);
    }
    assert.deepEqual(await reviewCounts(), before);
    const page = await service.propose(owner, draft(current), undefined, current);
    assert.equal(page.action.data.threadId, 'thread');
    assert.ok(!('replyConnectionId' in page.action.data));
    const tool = await service.propose(owner, { ...email, data: { ...email.data, replyToMessageId: 'message' } }, source);
    assert.equal(tool.action.data.threadId, 'thread');
    assert.equal(tool.action.sourceTurnId, source.turnId);
    assert.equal(requests.length, start);
    await finish('complete');
  });

  it('keeps reply provenance through draft edits and never infers it for legacy or ordinary drafts', async () => {
    await connect();
    const first = (await auth.status(owner)).connectionId!;
    await auth.disconnect(owner, first);
    const reply = { ...email.data, replyToMessageId: 'message', threadId: 'thread', attachmentIds: ['personal-pdf'] };
    const saved = (await service.saveDraft(owner, { ...reply, replyConnectionId: first })).draft;
    assert.equal(saved.replyConnectionId, first);
    const legacy = (await service.saveDraft(owner, reply)).draft;
    const ordinary = (await service.saveDraft(owner, { ...email.data, replyConnectionId: first })).draft;
    await connect();
    const current = (await auth.status(owner)).connectionId!;
    for (const draft of [saved, legacy, ordinary]) {
      const edit = { ...draft, body: 'Edited', expectedUpdatedAt: draft.updatedAt, replyConnectionId: current };
      const updated = (await service.saveDraft(owner, edit)).draft;
      assert.equal(updated.replyConnectionId, draft === saved ? first : undefined);
      assert.deepEqual(updated.attachmentIds, draft.attachmentIds);
      assert.equal(updated.body, 'Edited');
      assert.deepEqual((await service.drafts(owner)).drafts.find(item => item.id === draft.id), updated);
    }
  });

  const rejectWrite = async (t: TestContext, kind: 'action' | 'activity', status: string) => {
    await connect();
    // Only this file's schema is affected. Fail the real INSERT or UPDATE, not the provider.
    await pool.query(`ALTER TABLE personal_google_records ADD CONSTRAINT reject_write
      CHECK (kind <> '${kind}' OR data->>'status' <> '${status}') NOT VALID`);
    t.after(async () => {
      onRequest = defaultRequest;
      await pool.query('ALTER TABLE personal_google_records DROP CONSTRAINT reject_write');
    });
    const warn = t.mock.fn();
    const google = new PersonalAgentGoogleService(store as any, auth, files, fetcher, { warn });
    const offset = requests.length;
    return { google, warn, sends: () => requests.slice(offset).filter(req => req.url.endsWith('/messages/send')).length };
  };
  for (const status of ['awaiting_review', 'denied', 'executing', 'succeeded', 'failed', 'outcome_unknown']) {
    it('preserves the decision when writing activity fails at ' + status, async t => {
      const { google, warn, sends } = await rejectWrite(t, 'activity', status);
      const { action } = await google.propose(owner, email);
      if (status === 'failed' || status === 'outcome_unknown') onRequest = async request => {
        if (!request.url.endsWith('/messages/send')) return defaultRequest(request);
        if (status === 'outcome_unknown') throw Error('Lost response');
        return Response.json({ error: { message: 'Delivery refused' } }, { status: 403 });
      };
      const decision = status === 'denied' ? 'deny' : 'approve';
      const result = await google.decide(owner, action.id, action.updatedAt, decision);
      const expected = status === 'awaiting_review' || status === 'executing' ? 'succeeded' : status;
      assert.equal(result.action.status, expected);
      if (expected === 'succeeded') assert.equal(result.action.result, 'Gmail sent message · sent-1');
      if (expected === 'failed') assert.match(result.action.error!, /Delivery refused/);
      if (expected === 'outcome_unknown') assert.match(result.action.error!, /Check Google/);
      assert.deepEqual(await service.action(owner, action.id), result);
      await assert.rejects(google.decide(owner, action.id, action.updatedAt, decision), conflict);
      assert.deepEqual(await google.decide(owner, action.id, result.action.updatedAt, decision), result);
      assert.equal(sends(), status === 'denied' ? 0 : 1);
      assert.deepEqual(warn.mock.calls.map(call => call.arguments), [
        ['Personal Google activity could not be saved', { actionId: action.id, status }],
      ]);
      const timeline = (await google.activity(owner)).activity.filter(item => item.actionId === action.id);
      assert.equal(timeline.length, status === 'denied' ? 1 : 2);
      assert.ok(!timeline.some(item => item.status === status));
    });
  }
  for (const status of ['awaiting_review', 'executing', 'succeeded']) {
    it('still reports an actual action write failure at ' + status, async t => {
      const { google, warn, sends } = await rejectWrite(t, 'action', status);
      if (status === 'awaiting_review') {
        const before = await reviewCounts();
        await assert.rejects(google.propose(owner, email), { code: '23514' });
        assert.deepEqual(await reviewCounts(), before);
      } else {
        const { action } = await google.propose(owner, email);
        await assert.rejects(google.decide(owner, action.id, action.updatedAt, 'approve'), { code: '23514' });
        const current = await service.action(owner, action.id);
        assert.equal(current.action.status, status === 'executing' ? 'awaiting_review' : 'executing');
        if (status === 'succeeded') {
          await assert.rejects(google.decide(owner, action.id, action.updatedAt, 'approve'), conflict);
          assert.deepEqual(await google.decide(owner, action.id, current.action.updatedAt, 'approve'), current);
        }
      }
      assert.equal(sends(), status === 'succeeded' ? 1 : 0);
      assert.equal(warn.mock.callCount(), 0);
    });
  }
  it('refuses a changed calendar version before dispatching the write and preserves unknown outcomes',async()=>{
    const proposed = await service.propose(owner,{kind:'calendar.update',data:{eventId:event.id,calendarId:'primary',title:'Update',start:'2026-10-10T09:00:00-07:00',end:'2026-10-10T10:00:00-07:00'}});
    assert.equal(proposed.action.targetVersion,event.etag);
    onRequest = async request=>request.url.endsWith('/events/event-1') ? Response.json({...event,etag:'"revision-2"'}) : defaultRequest(request);
    const before = requests.filter(request=>request.method === 'PATCH').length;
    const result = await service.decide(owner,proposed.action.id,proposed.action.updatedAt,'approve');
    assert.equal(result.action.status,'failed');assert.match(String(result.action.error),/changed/);assert.equal(requests.filter(request=>request.method === 'PATCH').length,before);
    onRequest = async request=>{if(request.method === 'POST' && new URL(request.url).pathname.endsWith('/events'))throw Error('lost response');return defaultRequest(request);};
    const unknown = await service.propose(owner,{kind:'calendar.create',data:{title:'Unknown outcome',start:'2026-10-10T09:00:00-07:00',end:'2026-10-10T10:00:00-07:00'}});
    const decided = await service.decide(owner,unknown.action.id,unknown.action.updatedAt,'approve');
    assert.equal(decided.action.status,'outcome_unknown');
    const count = requests.filter(request=>request.method === 'POST' && new URL(request.url).pathname.endsWith('/events')).length;
    await service.decide(owner,unknown.action.id,decided.action.updatedAt,'approve');
    assert.equal(requests.filter(request=>request.method === 'POST' && new URL(request.url).pathname.endsWith('/events')).length,count);
    onRequest=defaultRequest;
  });
  it('finds an independent review beyond 500 newer records without fetching Google or marking it read', async t => {
    await connect();
    const sent = requests.length;
    const label = '行'.repeat(200);
    const { action } = await service.propose(owner, { kind: 'email.send', data: {
      to: ['recipient@example.com'], subject: label, body: 'Private draft', attachmentIds: [],
    } });
    await pool.query(`INSERT INTO personal_google_records (client_id, kind, id, data, updated_at)
      SELECT $1, 'action', 'old-' || n, '{"status":"succeeded"}'::jsonb, clock_timestamp() + interval '1 second'
      FROM generate_series(1, 501) n`, [owner]);
    t.after(async () => {
      await pool.query("DELETE FROM personal_google_records WHERE client_id=$1 AND kind='action' AND id LIKE 'old-%'", [owner]);
    });
    assert.equal((await store.readPersonalGoogleRecords(owner, 'action')).some(item => item.id === action.id), false);
    const pending = (who = owner) => store.readPersonalAgentPending(who, { limit: 20, offset: 0 });
    assert.equal((await store.readPersonalAgentNotifications(owner)).total, 0);
    assert.deepEqual(await pending(), { items: [{
      kind: 'review', id: action.id, title: action.title.slice(0, 120), createdAt: action.createdAt,
    }], total: 1 });
    assert.deepEqual(await pending(other), { items: [], total: 0 });
    const { action: exact } = await service.action(owner, action.id);
    assert.equal(exact.updatedAt, action.updatedAt);
    assert.equal(exact.id, action.id);
    assert.deepEqual(exact.data, action.data);
    await assert.rejects(service.action(other, action.id), { status: 404 });
    const denied = await service.decide(owner, action.id, action.updatedAt, 'deny');
    assert.deepEqual(await pending(), { items: [], total: 0 });
    assert.deepEqual(await service.action(owner, action.id), denied);
    assert.equal(requests.length, sent);
  });

  it('rechecks expiry, connection, room, active turn and explicit resume before displaying a review', async () => {
    await connect();
    const { room, turn, finish, source } = await runningSource();
    const propose = async () => (await service.propose(owner, {
      kind: 'email.send', data: { to: ['recipient@example.com'], subject: 'Review', body: 'Private' },
    }, source)).action;
    const review = await propose(), expired = await propose(), executing = await propose(), sibling = await propose();
    await finish('complete');
    const original = await store.readPersonalAgentReview(owner, review.id);
    assert.ok(original);
    const foreign = randomUUID();
    assert.ok(await store.savePersonalGoogleRecord({ ...original, id: foreign, data: { ...original.data, id: foreign,
      sourceRoomId: (await store.getPersonalAgentProfile(other))!.mainRoomId } }));
    await pool.query(`UPDATE personal_google_records SET data = data || '{"expiresAt":"2000-01-01T00:00:00Z"}'::jsonb
      WHERE client_id = $1 AND kind = 'action' AND id = $2`, [owner, expired.id]);
    await store.claimPersonalGoogleAction(owner, executing.id, executing.updatedAt, 'executing');
    const pending = async () => (await store.readPersonalAgentPending(owner, { limit: 20, offset: 0 })).items.map(item => item.id);
    assert.deepEqual((await pending()).sort(), [review.id, sibling.id].sort());
    await assert.rejects(service.action(owner, expired.id), { status: 404 });
    assert.equal(await store.claimPersonalGoogleAction(owner, expired.id, expired.updatedAt, 'executing'), null);
    await assert.rejects(service.action(owner, foreign), { status: 404 });
    await pool.query("UPDATE rooms SET personal_agent_task_control = 'paused' WHERE id = $1", [room.id]);
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, review.id), { status: 404 });
    assert.equal(await store.claimPersonalGoogleAction(owner, review.id, review.updatedAt, 'executing'), null);
    await pool.query('UPDATE rooms SET personal_agent_task_control = NULL WHERE id = $1', [room.id]);
    await store.upsertRoomAgentTurn({ ...turn, status: 'cancelled' });
    assert.deepEqual(await pending(), []);
    await pool.query('UPDATE rooms SET personal_agent_resumed_turn_id = $2 WHERE id = $1', [room.id, turn.id]);
    assert.deepEqual((await pending()).sort(), [review.id, sibling.id].sort());
    assert.equal((await service.decide(owner, sibling.id, sibling.updatedAt, 'approve')).action.status, 'succeeded');
    assert.deepEqual(await pending(), [review.id]);
    const sent = requests.length;
    // The resume marker remains on the room when a newer turn starts.
    await store.upsertRoomAgentTurn({ ...turn, id: randomUUID(), status: 'complete', startedAt: new Date(Date.now() + 1000).toISOString() });
    await assert.rejects(service.decide(owner, review.id, review.updatedAt, 'approve'), { status: 409 });
    assert.equal(requests.length, sent);
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, review.id), { status: 404 });
    const standalone = await service.propose(owner, { kind: 'email.send', data: { to: ['a@example.com'], subject: 'Switch', body: 'Private' } });
    assert.deepEqual(await pending(), [standalone.action.id]);
    await connect();
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, standalone.action.id), { status: 404 });
    const visible = async () => (await service.actions(owner)).actions.map(item => item.id);
    assert.ok((await visible()).includes(sibling.id));
    assert.ok(!(await visible()).includes(standalone.action.id));
    await assert.rejects(service.decide(owner, standalone.action.id, standalone.action.updatedAt, 'deny'), conflict);
    await pool.query(`UPDATE personal_google_records SET data=jsonb_set(data,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
      WHERE client_id=$1 AND kind='action' AND id=$2`, [owner, standalone.action.id]);
    await store.readReadyPersonalAgentRounds();
    assert.equal((await store.readPersonalGoogleRecords(owner,'action',standalone.action.id))[0].data.status, 'expired');
    assert.ok(!(await visible()).includes(standalone.action.id));
    await assert.rejects(service.action(owner, standalone.action.id), {status:404});
  });

  for (const phase of ['loading an attachment', 'reading profile', 'sending email'] as const) {
    it(`cancels while ${phase} and preserves the actual dispatch outcome`, async t => {
      await connect();
      const { room, turn, finish, source } = await runningSource();
      const cancel = () => store.controlPersonalAgentTask(owner, room.id, 'cancel', { id: randomUUID(), clientId: owner,
        roomId: room.id, content: '', messageType: 'text', timestamp: turn.startedAt });
      const withAttachment = phase === 'loading an attachment';
      if (withAttachment) {
        let reads = 0;
        t.mock.method(files, 'get', async () => {
          // The first read validates the proposal. The second prepares its actual send.
          if (++reads === 2) await cancel();
          return { file: { name: 'fake.pdf' }, body: Buffer.from('synthetic attachment') };
        });
      }
      const { action } = await service.propose(owner, { kind: 'email.send', data: {
        to: ['recipient@example.com'], subject: 'Cancelled task', body: 'Private', attachmentIds: withAttachment ? ['file'] : [],
      } }, source);
      await finish('complete');
      const sent = () => requests.filter(request => request.url.endsWith('/messages/send')).length;
      const before = sent(), dispatched = phase === 'sending email';
      const result = withAttachment ? await service.decide(owner, action.id, action.updatedAt, 'approve')
        : await approveDuring(action, dispatched ? '/messages/send' : '/profile', cancel);
      assert.equal(sent() - before, dispatched ? 1 : 0);
      assert.equal(result.action.status, dispatched ? 'succeeded' : 'denied');
      assert.equal(result.action.result, dispatched ? 'Gmail sent message · sent-1' : undefined);
      assert.deepEqual(await service.action(owner, action.id), result);
      await service.decide(owner, action.id, result.action.updatedAt, 'approve');
      assert.equal(sent() - before, dispatched ? 1 : 0);
    });
  }

  it('stops a calendar patch when the review expires while reading the event', async t => {
    await connect();
    const { action } = await service.propose(owner, { kind: 'calendar.update', data: {
      eventId: event.id, title: 'Expired update', start: event.start.dateTime, end: event.end.dateTime,
    } });
    const before = requests.length;
    const result = await approveDuring(action, '/events/event-1', async () => {
      t.mock.method(Date, 'now', () => Date.parse(action.expiresAt));
    });
    assert.equal(requests.slice(before).some(request => request.method === 'PATCH'), false);
    assert.equal(result.action.status, 'expired');
  });

  it('checks write scope again after loading Gmail profile', async t => {
    await connect();
    const tokens = (await auth.tokens(owner))!;
    const { action } = await service.propose(owner, { kind: 'email.send', data: {
      to: ['recipient@example.com'], subject: 'Permission changed', body: 'Private',
    } });
    const before = requests.length;
    const result = await approveDuring(action, '/profile', async () => {
      t.mock.method(auth, 'tokens', async () => ({ ...tokens, scopes: [] }));
    });
    assert.equal(requests.slice(before).some(request => request.method === 'POST'), false);
    assert.equal(result.action.status, 'denied');
    assert.match(String(result.action.error), /write access/);
  });

  it('does not dispatch or overwrite a review recovered by another request', async () => {
    await connect();
    const { action } = await service.propose(owner, { kind: 'email.send', data: {
      to: ['recipient@example.com'], subject: 'Interrupted', body: 'Private',
    } });
    const before = requests.length;
    await assert.rejects(approveDuring(action, '/profile', async () => {
      const current = await store.readPersonalAgentReview(owner, action.id);
      assert.ok(current);
      await store.savePersonalGoogleRecord({ ...current, data: { ...current.data, status: 'outcome_unknown' } }, current.updatedAt);
    }), { status: 409 });
    assert.equal(requests.slice(before).some(request => request.method === 'POST'), false);
    assert.equal((await service.action(owner, action.id)).action.status, 'outcome_unknown');
  });

  it('saves a late send receipt after timeout recovery without sending twice', async () => {
    await connect();
    const { action } = await service.propose(owner, { kind: 'email.send', data: {
      to: ['recipient@example.com'], subject: 'Late response', body: 'Private',
    } });
    const before = requests.length;
    const result = await approveDuring(action, '/messages/send', async () => {
      await pool.query(`UPDATE personal_google_records SET updated_at=now()-interval '121 seconds'
        WHERE client_id=$1 AND kind='action' AND id=$2 AND data->>'status'='executing'`, [owner, action.id]);
      await store.readReadyPersonalAgentRounds();
      assert.equal((await service.action(owner, action.id)).action.status, 'outcome_unknown');
    });
    assert.equal(result.action.status, 'succeeded');
    assert.equal(result.action.result, 'Gmail sent message · sent-1');
    assert.deepEqual(await service.action(owner, action.id), result);
    await service.decide(owner, action.id, result.action.updatedAt, 'approve');
    assert.equal(requests.slice(before).filter(request => request.url.endsWith('/messages/send')).length, 1);
  });

  it('keeps the successful receipt when the local calendar cache fails', async t => {
    await connect();
    const { action } = await service.propose(owner, { kind: 'calendar.create', data: {
      title: 'Created once', start: event.start.dateTime, end: event.end.dateTime,
    } });
    const save = store.savePersonalGoogleRecord.bind(store);
    let attempted = false;
    t.mock.method(store, 'savePersonalGoogleRecord', async (...args: Parameters<typeof save>) => {
      if (args[0].kind === 'event') { attempted = true; throw Error('Cache unavailable'); }
      return save(...args);
    });
    const before = requests.length;
    const result = await service.decide(owner, action.id, action.updatedAt, 'approve');
    assert.ok(attempted);
    assert.equal(result.action.status, 'succeeded');
    assert.equal(result.action.result, 'Google Calendar event · created-1');
    assert.deepEqual(await service.action(owner, action.id), result);
    await service.decide(owner, action.id, result.action.updatedAt, 'approve');
    assert.equal(requests.slice(before).filter(request => request.method === 'POST').length, 1);
  });

  async function attachmentFixture(onPut?: () => Promise<unknown>, database = store) {
    await connect();
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const body = Buffer.from(await pdf.save());
    const objects = new Set<string>(), id = randomUUID(), reference = `${id}:part:Form.pdf`;
    const storage = {
      async putMediaObject({objectKey}) { objects.add(objectKey); await onPut?.(); },
      async deleteMediaObject(key) { objects.delete(key); },
    } as MediaObjectStorage;
    const library = new PersonalAgentFileService(database as any, storage, logger as any);
    let downloads = 0;
    const google = new PersonalAgentGoogleService(database as any, auth, library, async input => {
      if (String(input).includes('/attachments/part')) {
        downloads++;
        return Response.json({data:body.toString('base64url')});
      }
      return Response.json({id, messages:[{id,threadId:id,payload:{filename:'Form.pdf',body:{attachmentId:'part'}}}]});
    });
    const { connectionId } = await google.thread(owner, id);
    return { google, id, reference, objects, connectionId, downloads: () => downloads };
  }

  it('uses the same original for concurrent task imports and keeps Gmail references stable', {timeout:10000}, async () => {
    const a = await runningSource(), b = await runningSource();
    let resume!: () => void, puts = 0;
    const both = new Promise<void>(resolve => { resume = resolve; });
    const { google, id, reference, objects, downloads } = await attachmentFixture(async () => {
      if (++puts === 2) resume();
      await both;
    });
    const before = (await store.readPersonalAgentFiles(owner)).total;
    const [first, second] = await Promise.all([a,b].map(task => google.importAttachment(owner, reference, task.source)));
    assert.deepEqual(first, second);
    assert.equal('objectKey' in first.file, false);
    assert.equal((await store.readPersonalAgentFiles(owner)).total, before + 1);
    for (const task of [a,b]) {
      const linked = await store.readPersonalAgentFiles(owner, {roomId:task.room.id});
      assert.deepEqual(linked.files.map(file => file.id), [first.file.id]);
      assert.deepEqual([...objects], [linked.files[0].objectKey]);
    }
    assert.deepEqual((await google.message(owner, id)).mail.attachments, [reference]);
    await pool.query(`INSERT INTO personal_google_records(client_id,kind,id,connection_id,data)
      SELECT $1,'attachment','other-'||n,connection_id,'{}' FROM personal_google_credentials,generate_series(1,501) n WHERE client_id=$1`,[owner]);
    assert.deepEqual(await google.importAttachment(owner, first.file.id, a.source), first);
    assert.deepEqual(await google.importAttachment(owner, reference), first);
    await a.finish('complete'); await b.finish('complete');
    await assert.rejects(google.importAttachment(owner, first.file.id, b.source), conflict);
    assert.equal(downloads(), 2);
  });

  it('imports the same Gmail reference under a different account without reusing or deleting the old PDF', async () => {
    const { google, id, reference, objects, downloads } = await attachmentFixture();
    const first = await google.importAttachment(owner, reference);
    onRequest = async request => request.url.endsWith('/profile')
      ? Response.json({emailAddress:'replacement@example.org'}) : defaultRequest(request);
    try { await connect(); } finally { onRequest = defaultRequest; }
    await assert.rejects(google.importAttachment(owner, first.file.id), {status:404});
    await assert.rejects(google.importAttachment(owner, reference), {status:404});
    const current = await google.thread(owner, id);
    assert.equal(current.account, 'replacement@example.org');
    const next = await google.importAttachment(owner, reference, undefined, current.connectionId);
    assert.notEqual(next.file.id, first.file.id);
    assert.deepEqual(await google.importAttachment(owner, reference), next);
    assert.equal(downloads(), 2);
    assert.equal(objects.size, 2);
  });

  it('rejects a changed grant before downloading and after uploading, including same-email reconnects', async () => {
    const {google,reference,objects,connectionId,downloads} = await attachmentFixture(connect);
    await assert.rejects(google.importAttachment(owner, reference, undefined, 'stale'), conflict);
    assert.equal(downloads(), 0);
    await assert.rejects(google.importAttachment(owner, reference, undefined, connectionId), {statusCode:409});
    assert.equal(objects.size, 0);
    assert.equal((await store.readPersonalGoogleRecords(owner, 'attachment', reference)).length, 0);
  });

  it('rolls back the file and task link if recording the Gmail mapping fails', async () => {
    const { google, reference, objects } = await attachmentFixture();
    const task = await runningSource(), before = (await store.readPersonalAgentFiles(owner)).total;
    await pool.query("ALTER TABLE personal_google_records ADD CONSTRAINT fail_mapping CHECK (kind <> 'attachment') NOT VALID");
    try {
      await assert.rejects(google.importAttachment(owner, reference, task.source), /fail_mapping/);
    } finally {
      await pool.query('ALTER TABLE personal_google_records DROP CONSTRAINT fail_mapping');
    }
    assert.equal((await store.readPersonalAgentFiles(owner)).total, before);
    assert.equal((await store.readPersonalAgentFiles(owner, {roomId:task.room.id})).total, 0);
    assert.equal(objects.size, 0);
    await task.finish('complete');
  });

  it('preserves a committed PDF after an unconfirmed attachment commit and reuses it on retry', async () => {
    let loseReply = false;
    const interrupted = new PostgresStore({
      query: pool.query.bind(pool),
      async connect() {
        const client = await pool.connect();
        return {
          release: () => client.release(),
          async query<T>(sql: string, params?: unknown[]) {
            const result = await client.query<T>(sql, params);
            if (sql === 'COMMIT' && loseReply) {
              loseReply = false;
              throw Error('Commit acknowledgement lost');
            }
            return result;
          },
        };
      },
    }, logger as any);
    const { google, reference, objects, downloads } = await attachmentFixture(async () => { loseReply = true; }, interrupted);
    await assert.rejects(google.importAttachment(owner, reference), /acknowledgement lost/);
    const { file } = await google.importAttachment(owner, reference);
    const original = await store.readPersonalAgentFiles(owner, {id:file.id});
    assert.deepEqual([...objects], [original.files[0].objectKey]);
    assert.equal(downloads(), 1);
  });
});
