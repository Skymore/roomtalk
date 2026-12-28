import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before,after,describe,it } from 'node:test';
import { createPostgresPool } from './postgresPool';
import { PostgresStore,PostgresPool } from './postgresStore';
import { PersonalAgentGoogleAuth } from '../services/personalAgentGoogleAuth';
import { PersonalAgentGoogleService } from '../services/personalAgentGoogle';
import { PersonalAgentFileService } from '../services/personalAgentFiles';

const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
if (url && !/(^|[_-])(test|e2e)([_-]|$)/i.test(new URL(url).pathname.slice(1))) throw Error('Google integration tests require a test database');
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
  const approveDuring = async (action: { id: string; updatedAt: string }, path: string, change: () => Promise<unknown>) => {
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    onRequest = async request => {
      if (new URL(request.url).pathname.endsWith(path)) { entered(); await barrier; }
      return defaultRequest(request);
    };
    const deciding = service.decide(owner, action.id, action.updatedAt, 'approve');
    try {
      await Promise.race([waiting, deciding.then(() => assert.fail(`Expected a request to ${path}`))]);
      await change();
    } finally {
      onRequest = defaultRequest;
      release();
    }
    return deciding;
  };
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
    assert.equal('accessToken' in status,false);assert.equal(await auth.tokens(other),null);
  });
  it('records the source task and prevents a cancelled task from executing its reviewed action',async()=>{
    onRequest=defaultRequest;await connect();
    const room=await store.createPersonalAgentThread(owner,'Source review');const turnId=randomUUID(),now=new Date().toISOString();
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'running',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now});
    const proposed=await service.propose(owner,{kind:'email.send',data:{to:['recipient@example.com'],subject:'Confirmed source task',body:'Actual proposed message'}},{roomId:room.id,turnId});
    assert.equal(proposed.action.sourceRoomId,room.id);assert.equal(proposed.action.sourceTurnId,turnId);
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'cancelled',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:new Date().toISOString()});
    const sent=requests.filter(item=>item.url.endsWith('/messages/send')).length;
    await assert.rejects(service.decide(owner,proposed.action.id,proposed.action.updatedAt,'approve'),/Cancelled tasks cannot execute/);
    assert.equal(requests.filter(item=>item.url.endsWith('/messages/send')).length,sent);
    assert.equal((await service.decide(owner,proposed.action.id,proposed.action.updatedAt,'deny')).action.status,'denied');
  });

  it('rejects an in-flight OAuth callback after disconnect instead of reviving the connection',async()=>{
    const result = await auth.connect(owner,true),state = new URL(result.url).searchParams.get('state')!;
    let entered!:()=>void,release!:()=>void;
    const tokenEntered = new Promise<void>(resolve=>{entered=resolve;}),barrier = new Promise<void>(resolve=>{release=resolve;});
    onRequest = async request=>{if(new URL(request.url).pathname === '/token'){entered();await barrier;}return defaultRequest(request);};
    const callback = auth.callback(state,'in-flight-code');const rejected = assert.rejects(callback,/disconnected during sign-in/);
    await tokenEntered;await auth.disconnect(owner);release();await rejected;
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
  it('finds an independent review beyond 500 newer records without fetching Google or marking it read', async () => {
    await connect();
    const sent = requests.length;
    const label = '行'.repeat(200);
    const { action } = await service.propose(owner, { kind: 'email.send', data: {
      to: ['recipient@example.com'], subject: label, body: 'Private draft', attachmentIds: [],
    } });
    await pool.query(`INSERT INTO personal_google_records (client_id, kind, id, data, updated_at)
      SELECT $1, 'action', 'old-' || n, '{"status":"succeeded"}'::jsonb, clock_timestamp() + interval '1 second'
      FROM generate_series(1, 501) n`, [owner]);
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
    const room = await store.createPersonalAgentThread(owner, 'Review source');
    const now = new Date().toISOString();
    const turn = { id: randomUUID(), roomId: room.id, status: 'complete' as const, startedAt: now,
      backend: 'codex-app-server' as const, assistantName: 'Agent', updatedAt: now };
    await store.upsertRoomAgentTurn(turn);
    const propose = async (roomId = room.id) => (await service.propose(owner, {
      kind: 'email.send', data: { to: ['recipient@example.com'], subject: 'Review', body: 'Private' },
    }, { roomId, turnId: turn.id })).action;
    const review = await propose(), expired = await propose(), executing = await propose();
    const foreign = await propose((await store.getPersonalAgentProfile(other))!.mainRoomId);
    await pool.query(`UPDATE personal_google_records SET data = data || '{"expiresAt":"2000-01-01T00:00:00Z"}'::jsonb
      WHERE client_id = $1 AND kind = 'action' AND id = $2`, [owner, expired.id]);
    await store.claimPersonalGoogleAction(owner, executing.id, executing.updatedAt, 'executing');
    const pending = async () => (await store.readPersonalAgentPending(owner, { limit: 20, offset: 0 })).items.map(item => item.id);
    assert.deepEqual(await pending(), [review.id]);
    await assert.rejects(service.action(owner, expired.id), { status: 404 });
    assert.equal(await store.claimPersonalGoogleAction(owner, expired.id, expired.updatedAt, 'executing'), null);
    await assert.rejects(service.action(owner, foreign.id), { status: 404 });
    await pool.query("UPDATE rooms SET personal_agent_task_control = 'paused' WHERE id = $1", [room.id]);
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, review.id), { status: 404 });
    assert.equal(await store.claimPersonalGoogleAction(owner, review.id, review.updatedAt, 'executing'), null);
    await pool.query('UPDATE rooms SET personal_agent_task_control = NULL WHERE id = $1', [room.id]);
    await store.upsertRoomAgentTurn({ ...turn, status: 'cancelled' });
    assert.deepEqual(await pending(), []);
    await pool.query('UPDATE rooms SET personal_agent_resumed_turn_id = $2 WHERE id = $1', [room.id, turn.id]);
    assert.deepEqual(await pending(), [review.id]);
    const sibling = await propose();
    assert.equal((await service.decide(owner, sibling.id, sibling.updatedAt, 'approve')).action.status, 'succeeded');
    assert.deepEqual(await pending(), [review.id]);
    const sent = requests.length;
    // The resume marker remains on the room when a newer turn starts.
    await store.upsertRoomAgentTurn({ ...turn, id: randomUUID(), startedAt: new Date(Date.now() + 1000).toISOString() });
    await assert.rejects(service.decide(owner, review.id, review.updatedAt, 'approve'), { status: 409 });
    assert.equal(requests.length, sent);
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, review.id), { status: 404 });
    const standalone = await service.propose(owner, { kind: 'email.send', data: { to: ['a@example.com'], subject: 'Switch', body: 'Private' } });
    assert.deepEqual(await pending(), [standalone.action.id]);
    await connect();
    assert.deepEqual(await pending(), []);
    await assert.rejects(service.action(owner, standalone.action.id), { status: 404 });
  });

  for (const phase of ['loading an attachment', 'reading profile', 'sending email'] as const) {
    it(`cancels while ${phase} and preserves the actual dispatch outcome`, async t => {
      await connect();
      const room = await store.createPersonalAgentThread(owner, 'Cancel review');
      const turnId = randomUUID(), now = new Date().toISOString();
      await store.upsertRoomAgentTurn({ id: turnId, roomId: room.id, status: 'complete', startedAt: now,
        backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now });
      const cancel = () => store.controlPersonalAgentTask(owner, room.id, 'cancel', { id: randomUUID(), clientId: owner,
        roomId: room.id, content: '', messageType: 'text', timestamp: now });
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
      } }, { roomId: room.id, turnId });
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
});
