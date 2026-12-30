import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {createPostgresPool} from './postgresPool';
import {PostgresStore} from './postgresStore';
import {AI_MODEL_ACCESS_ERRORS} from '../services/accountEntitlements';
import {PersonalAgentScheduler} from '../services/personalAgentScheduler';
import {PersonalAgentTaskService} from '../services/personalAgentTasks';
import {savePersonalAgentGoal} from '../services/personalAgentGoals';
import {CompositeRoomStore, type RealtimeRoomStore, type RoomMessageCacheStore} from './store';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';

const url = isolatedPostgresTestUrl();
const logger={info(){},warn(){},error(){},debug(){}};
test('an empty side chat has no task to control',{skip:!url},async t=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`empty-chat-${randomUUID()}`;
  try{
    await store.initializeSchema();
    await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});
    await store.ensurePersonalAgentProfile(owner);
    const room=await store.createPersonalAgentThread(owner,'Side chat');
    let wakes=0,interrupts=0;
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{wakes++;}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const service=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:room=>scheduler.wakeTask(room),interrupt:async()=>{interrupts++;}});
    await t.test('the room list and details agree that nothing is queued',async()=>{
      const listed=(await store.readPersonalAgentRooms(owner)).find(item=>item.id===room.id)!;
      assert.equal(listed.personalAgentTaskStatus,undefined);
      assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,undefined);
    });
    await t.test('controls cannot create work or prevent a first turn',async()=>{
      for(const action of ['pause','resume','retry','cancel']){
        await assert.rejects(service.control(owner,room.id,{action}),{statusCode:409},action);
      }
      assert.equal((await store.getRoomById(room.id))!.personalAgentTaskControl,undefined);
      assert.equal(await store.readPersonalAgentTask(owner,room.id),null);
      assert.deepEqual(await store.readMessagesByRoom(room.id),[]);
      assert.equal(wakes,0);
      assert.equal(interrupts,0);
    });
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});

test('pending questions include the main chat, side chats, delegated work and goals regardless of read state', { skip: !url }, async () => {
  const pool = createPostgresPool(url!, logger as any);
  const store = new PostgresStore(pool, logger as any);
  const owner = 'pending-' + randomUUID(), now = new Date().toISOString();
  try {
    await store.initializeSchema();
    await store.createPasswordAccountForClient({ clientId: owner, accountId: owner, now });
    const { mainRoomId } = await store.ensurePersonalAgentProfile(owner);
    const side = await store.createPersonalAgentThread(owner, 'Side chat');
    const scheduler = new PersonalAgentScheduler(store as any, { resumeQueuedTurns: async () => {} }, logger as any, {
      selectedModel: { id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: '' },
    });
    const { room: delegated } = await scheduler.delegate(owner, { kind: 'plan', prompt: 'Plan a trip', input: {} });
    const goal = await store.savePersonalAgentGoal({ id: randomUUID(), clientId: owner, title: 'Review', prompt: 'Review the plan',
      schedule: 'manual', time: '09:00', timezone: 'UTC', enabled: true, createdAt: now, updatedAt: now });
    const { room: scheduled } = await scheduler.startGoal(goal);
    const ids = [mainRoomId, side.id, delegated.id, scheduled.id];
    for (const [index, roomId] of ids.entries()) {
      const turnId = randomUUID();
      await store.upsertRoomAgentTurn({ id: turnId, roomId, status: 'complete', startedAt: now,
        backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now });
      await pool.query(`INSERT INTO personal_agent_input_requests (id, client_id, room_id, turn_id, question, fields, created_at)
        SELECT $1 || '-' || lpad(n::text, 3, '0'), $2, $1, $3, repeat('问', 140), '[{"name":"private","type":"text"}]'::jsonb,
          $4::timestamptz + $5::int * interval '1 second'
        FROM generate_series(1, $6::int) n`, [roomId, owner, turnId, now, index, index ? 1 : 101]);
    }
    const pending = (offset = 0) => store.readPersonalAgentPending(owner, { offset, limit: 2 });
    await pool.query('UPDATE personal_agent_input_requests SET question = $2 WHERE room_id = $1',
      [side.id, 'Which address? https://example.com/private\nPrivate details']);
    const noticeId = randomUUID();
    await store.savePersonalAgentNotification({ id: noticeId, clientId: owner, eventKey: noticeId, roomId: delegated.id,
      kind: 'task_input', title: 'Task', body: 'Please answer', createdAt: now });
    await store.markPersonalAgentNotificationRead(owner, noticeId);
    const first = await pending();
    assert.equal(first.total, 104);
    assert.deepEqual(first.items.map(item => item.roomId), [scheduled.id, delegated.id]);
    const second = await pending(2);
    assert.deepEqual(second.items[1], { kind: 'input', id: mainRoomId + '-001', roomId: mainRoomId, title: '问'.repeat(120), createdAt: now });
    assert.equal(second.items[0].roomId, side.id);
    assert.equal(second.items[0].title, 'Which address?');
    assert.deepEqual(await pending(104), { items: [], total: 104 });
    const service = new PersonalAgentTaskService(store as any);
    const id = second.items[1].id;
    assert.equal((await service.detail(owner, mainRoomId)).requests.some(item => item.id === id), false);
    const selected = await service.detail(owner, mainRoomId, undefined, id);
    assert.equal(selected.requests.filter(item => item.id === id).length, 1);
    await assert.rejects(service.detail(owner, side.id, undefined, id), { statusCode: 404 });
    await assert.rejects(service.detail('other', mainRoomId, undefined, id), { statusCode: 404 });
    await store.answerPersonalAgentInputRequest(owner, id, { text: 'Answered', fields: {} }, scheduler.createQueuedMessage(owner, mainRoomId, ''));
    assert.equal((await pending()).total, 103);
    await pool.query("UPDATE rooms SET personal_agent_task_control = 'paused' WHERE id = $1", [mainRoomId]);
    await pool.query("UPDATE rooms SET personal_agent_task_control = 'cancelled' WHERE id = $1", [delegated.id]);
    await pool.query("UPDATE room_agent_turns SET status = 'cancelled' WHERE room_id = $1", [scheduled.id]);
    assert.deepEqual((await pending()).items.map(item => item.roomId), [side.id]);
  } finally {
    await pool.query('DELETE FROM rooms WHERE creator_id = $1', [owner]);
    await pool.query('DELETE FROM accounts WHERE id = $1', [owner]);
    await pool.end?.();
  }
});

test('a task can ask for input after 100 answered questions',{skip:!url},async t=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`long-input-${randomUUID()}`;
  try{
    await store.initializeSchema();
    await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});
    await store.ensurePersonalAgentProfile(owner);
    const room=await store.createPersonalAgentThread(owner,'Long task'),now=new Date().toISOString(),turnId=randomUUID();
    const turn={id:turnId,roomId:room.id,status:'running' as const,startedAt:now,backend:'codex-app-server' as const,assistantName:'Agent',updatedAt:now};
    await store.upsertRoomAgentTurn(turn);
    const lease=await store.acquireCodeAgentRoomLease(room.id,turnId,'long-input',now,60000);
    assert.ok(lease);
    // Seed ordered history, then ask the next question through the live turn.
    await pool.query(`INSERT INTO personal_agent_input_requests
      (id,client_id,room_id,turn_id,question,fields,answer,created_at,answered_at)
      SELECT $3 || '-' || n,$1,$2,$3,'Question ' || n,'[]'::jsonb,
        jsonb_build_object('text','Answer ' || n,'fields','{}'::jsonb),
        now() - (101-n) * interval '1 second',now()
      FROM generate_series(1,100) AS n`,[owner,room.id,turnId]);
    let wakes=0;
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{wakes++;}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const service=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:room=>scheduler.wakeTask(room)});
    const {request}=await service.request({clientId:owner,roomId:room.id,turnId},{question:'Question 101'});
    await store.upsertRoomAgentTurn({...turn,status:'complete'});
    await store.releaseCodeAgentRoomLease(room.id,turnId,'long-input',lease.fence);
    const listed=async()=>(await store.readPersonalAgentRooms(owner)).find(item=>item.id===room.id)!;
    await t.test('the latest unanswered question is visible in the list and detail',async()=>{
      assert.equal((await listed()).personalAgentTaskStatus,'waiting_input');
      const detail=await service.detail(owner,room.id);
      assert.equal(detail.room.personalAgentTaskStatus,'waiting_input');
      assert.equal(detail.requests.length,100);
      assert.deepEqual(detail.requests.filter(item=>!item.answeredAt).map(item=>item.id),[request.id]);
      assert.equal(await store.readPersonalAgentInputRequest('another-owner',room.id,request.id),null);
      assert.equal(await store.readPersonalAgentInputRequest(owner,'another-room',request.id),null);
      // A pending question must remain visible even if newer answers fill the page.
      await pool.query("UPDATE personal_agent_input_requests SET created_at=now()-interval '1 day' WHERE id=$1",[request.id]);
      const [first]=await store.readPersonalAgentInputRequests(owner,room.id);
      assert.equal(first.id,request.id);
    });
    await t.test('answering and replaying recent and old answers queues one continuation',async()=>{
      const answer=await service.answer(owner,room.id,request.id,{text:'Answer 101'});
      assert.equal(answer.request.answer?.text,'Answer 101');
      assert.ok(answer.request.answeredAt);
      assert.deepEqual(await service.answer(owner,room.id,request.id,{text:'Answer 101'}),answer);
      const old=await service.answer(owner,room.id,`${turnId}-1`,{text:'Repeated answer'});
      assert.equal(old.request.answer?.text,'Answer 1');
      assert.equal((await listed()).personalAgentTaskStatus,'queued');
      const detail=await service.detail(owner,room.id);
      assert.equal(detail.room.personalAgentTaskStatus,'queued');
      assert.equal(detail.requests.some(item=>!item.answeredAt),false);
      assert.equal(detail.messages.length,1);
      assert.equal(detail.messages[0].codeAgentQueuedInput?.state,'queued');
      assert.match(detail.messages[0].content,/Question 101\nAnswer 101/);
      assert.equal(wakes,1);
    });
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});

test('source task controls persist pauses, preserve queued input, fence execution and cancel review',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`control-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    let wakes=0,interrupts=0;
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{wakes++;}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const service=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:room=>scheduler.wakeTask(room),interrupt:async()=>{interrupts++;}});
    const {room}=await scheduler.delegate(owner,{kind:'plan',prompt:'Persist original task',input:{}});
    assert.equal((await store.readPersonalAgentRooms(owner)).find(item=>item.id===room.id)!.personalAgentTaskKind,'plan');
    const original=(await service.detail(owner,room.id)).messages[0];
    await service.control(owner,room.id,{action:'pause'});
    assert.equal((await new PostgresStore(pool,logger as any).getRoomById(room.id))!.personalAgentTaskControl,'paused');
    assert.equal(await store.claimNextCodeAgentQueuedMessage(room.id),null);
    assert.equal((await store.findRoomsWithQueuedCodeAgentMessages()).includes(room.id),false);
    assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,'paused');
    await assert.rejects(service.control('another-owner',room.id,{action:'resume'}),/not found/);
    await service.control(owner,room.id,{action:'resume'});
    assert.equal((await service.detail(owner,room.id)).messages.length,1);
    assert.equal((await store.claimNextCodeAgentQueuedMessage(room.id))!.message.id,original.id);
    // Queue ownership acquired just before pause cannot start a model turn afterwards.
    await service.control(owner,room.id,{action:'pause'});
    const now=new Date().toISOString(),turnId=randomUUID();
    const started=await store.beginCodeAgentTurn({roomId:room.id,turn:{id:turnId,roomId:room.id,status:'running',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now},placeholder:{id:randomUUID(),roomId:room.id,clientId:'ai',content:'',timestamp:now,messageType:'ai',turnId,status:'streaming'},ownerId:'test-worker',now,leaseTtlMs:60000,queuedMessageId:original.id});
    assert.equal(started.outcome,'busy');
    await service.control(owner,room.id,{action:'resume'});
    await pool.query("UPDATE room_messages SET code_agent_queued_input=NULL WHERE room_id=$1",[room.id]);
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'complete',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now});
    await pool.query('UPDATE rooms SET code_agent_last_turn_id=$2 WHERE id=$1',[room.id,turnId]);
    await store.savePersonalGoogleRecord({clientId:owner,kind:'action',id:'review',data:{sourceRoomId:room.id,sourceTurnId:turnId,status:'awaiting_review'},updatedAt:now});
    assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,'waiting_review');
    await service.control(owner,room.id,{action:'pause'});await service.control(owner,room.id,{action:'resume'});
    assert.equal((await service.detail(owner,room.id)).messages.length,1); // Review resumes without an extra model invocation.
    await service.control(owner,room.id,{action:'cancel'});
    assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,'cancelled');
    assert.equal((await store.readPersonalGoogleRecords(owner,'action','review'))[0].data.status,'denied');
    await assert.rejects(service.control(owner,room.id,{action:'resume'}),/Only paused/);
    assert.equal(await store.claimNextCodeAgentQueuedMessage(room.id),null);assert.ok(wakes>=2);assert.equal(interrupts,0);
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});
test('rechecking a rejected personal task preserves the locked queue order', {skip:!url}, async t => {
  const pool = createPostgresPool(url!, logger as any);
  const store = new PostgresStore(pool, logger as any);
  const app = new CompositeRoomStore(store, {} as RealtimeRoomStore);
  const connection = new URL(url!);
  connection.searchParams.set('options', [connection.searchParams.get('options'), '-clock_timeout=3000'].filter(Boolean).join(' '));
  const peerPool = createPostgresPool(connection.toString(), logger as any);
  const peer = new PostgresStore(peerPool, logger as any);
  const owner = randomUUID(), now = new Date().toISOString();
  try {
    await store.initializeSchema();
    await store.createPasswordAccountForClient({clientId:owner, accountId:owner, now});
    await store.ensurePersonalAgentProfile(owner);
    const scheduler = new PersonalAgentScheduler(app, {resumeQueuedTurns:async()=>{}}, logger as any, {
      selectedModel:{id:'gpt-5', apiModel:'gpt-5', provider:'openai', label:'GPT', description:''},
    });
    const delegate = async () => (await scheduler.delegate(owner, {kind:'plan', prompt:'Plan a trip', input:{}})).room.id;
    const input = (roomId:string) => scheduler.createQueuedMessage(owner, roomId, 'Next input');
    async function reject(roomId:string, lastError:string = AI_MODEL_ACCESS_ERRORS.credits) {
      const [head] = await store.readMessagesByRoom(roomId);
      const queuedInput = {...head.codeAgentQueuedInput!, lastError};
      assert.ok((await store.updateCodeAgentQueuedMessage(roomId, head.id, {expectedState:'queued', queuedInput}))?.found);
      return head.id;
    }

    await t.test('an unchanged restriction leaves the goal room, message and event head untouched', async () => {
      const goal = await store.savePersonalAgentGoal({id:randomUUID(), clientId:owner, title:'Trip', prompt:'Plan',
        schedule:'manual', time:'09:00', timezone:'UTC', enabled:true, createdAt:now, updatedAt:now});
      const {room:{id}} = await scheduler.startGoal(goal);
      const head = await reject(id);
      const snapshot = () => Promise.all([store.getRoomById(id), store.readMessagesByRoom(id), store.readRoomEventHead(id)]);
      const before = await snapshot();
      const checked:string[] = [];
      const claim = await app.claimNextCodeAgentQueuedMessage(id, undefined, async (room,message) => {
        checked.push(room.id, message.id);
        return false;
      });
      assert.deepEqual(checked, [id, head]);
      assert.equal(claim, null);
      assert.deepEqual(await snapshot(), before);
    });

    for (const action of ['pause','cancel'] as const) {
      await t.test(action + ' can commit while eligibility is being checked', async () => {
        const id = await delegate();
        await reject(id, AI_MODEL_ACCESS_ERRORS.limit);
        const claim = await app.claimNextCodeAgentQueuedMessage(id, undefined, async () => {
          await peer.controlPersonalAgentTask(owner, id, action, input(id));
          return true;
        });
        assert.equal((await store.getRoomById(id))?.personalAgentTaskControl, action==='pause'?'paused':'cancelled');
        assert.equal(claim, null);
        assert.equal((await store.readMessagesByRoom(id))[0].codeAgentQueuedInput?.state, 'queued');
      });
    }

    await t.test('two apps recheck the same head but only one claims it', async () => {
      const id = await delegate();
      const head = await reject(id, AI_MODEL_ACCESS_ERRORS.membership);
      const allowed = t.mock.fn(async () => true);
      const winners:string[] = [];
      const late = await app.claimNextCodeAgentQueuedMessage(id, undefined, async () => {
        const winner = await peer.claimNextCodeAgentQueuedMessage(id, undefined, allowed);
        if (winner?.message.codeAgentQueuedInput?.state === 'starting') winners.push(winner.message.id);
        return true;
      });
      assert.equal(allowed.mock.callCount(), 1);
      assert.deepEqual(winners, [head]);
      assert.equal(late, null);
    });

    await t.test('another rejection of the same message invalidates a pending decision', async () => {
      const id = await delegate(), head = await reject(id);
      const updatedAt = new Date(Date.now() + 1000).toISOString();
      const late = await app.claimNextCodeAgentQueuedMessage(id, undefined, async (_,message) => {
        await peer.claimNextCodeAgentQueuedMessage(id, undefined, async()=>true);
        await peer.updateCodeAgentQueuedMessage(id, head, {
          expectedState:'starting', updatedAt, queuedInput:{...message.codeAgentQueuedInput!, updatedAt},
        });
        return true;
      });
      assert.equal(late, null);
      const [item] = await store.readMessagesByRoom(id);
      assert.equal(item.codeAgentQueuedInput?.updatedAt, updatedAt);
      assert.equal(item.codeAgentQueuedInput?.state, 'queued');
    });

    await t.test('a late decision cannot claim a replacement at the front', async () => {
      const id = await delegate(), head = await reject(id);
      const next = input(id);
      await store.appendMessageIdempotent(next);
      const late = await app.claimNextCodeAgentQueuedMessage(id, undefined, async () => {
        await peer.deleteCodeAgentQueuedMessage(id, head);
        return true;
      });
      assert.equal(late, null);
      assert.equal((await store.claimNextCodeAgentQueuedMessage(id))?.message.id, next.id);
    });

    await t.test('side chats and unrelated failures take the normal claim path', async () => {
      const side = await store.createPersonalAgentThread(owner, 'Side chat');
      await store.appendMessageIdempotent(input(side.id));
      const check = t.mock.fn(async () => false);
      for (const [id, reason] of [[side.id, AI_MODEL_ACCESS_ERRORS.credits], [await delegate(), 'Workspace is disabled']]) {
        const head = await reject(id, reason);
        assert.equal((await app.claimNextCodeAgentQueuedMessage(id, undefined, check))?.message.id, head);
      }
      assert.equal(check.mock.callCount(), 0);
    });
  } finally {
    await peerPool.end?.();
    await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);
    await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);
    await pool.end?.();
  }
});

test('resume waits for the durable result of a turn running on another app', {skip:!url}, async t => {
  const pool = createPostgresPool(url!, logger as any), store = new PostgresStore(pool, logger as any);
  const owner = 'remote-pause-' + randomUUID();
  try {
    await store.initializeSchema();
    await store.createPasswordAccountForClient({clientId:owner, accountId:owner, now:new Date().toISOString()});
    await store.ensurePersonalAgentProfile(owner);
    const scheduler = new PersonalAgentScheduler(store as any, {resumeQueuedTurns:async()=>{}}, logger as any, {
      selectedModel:{id:'gpt-5', apiModel:'gpt-5', provider:'openai', label:'GPT', description:''},
    });
    async function running(goalId?: string) {
      const {room:{id:roomId}} = await scheduler.delegate(owner, {kind:'plan', prompt:'Original plan', goalId, input:{}});
      return start(roomId);
    }

    async function start(roomId: string) {
      const claimed = await store.claimNextCodeAgentQueuedMessage(roomId);
      assert.ok(claimed);
      const now = new Date().toISOString(), turnId = randomUUID(), ownerId = 'remote-worker';
      const placeholder = {id:randomUUID(), roomId, turnId, clientId:'ai_assistant', timestamp:now, content:'',
        messageType:'ai' as const, status:'streaming' as const, aiStreamOwnerId:ownerId, aiStreamFence:0};
      const started = await store.beginCodeAgentTurn({roomId, ownerId, now, placeholder, leaseTtlMs:60000,
        queuedMessageId:claimed.message.id, turn:{id:turnId, roomId, status:'running', startedAt:now,
          backend:'codex-app-server', assistantName:'Agent', updatedAt:now}});
      assert.equal(started.outcome,'started');
      const claim = {roomId, turnId, ownerId, fence:started.lease.fence};
      let wakes = 0;
      const app = () => new PersonalAgentTaskService(new PostgresStore(pool, logger as any) as any, {
        create:(user,id,content)=>scheduler.createQueuedMessage(user,id,content),
        interrupt:async()=>({success:false}), wake:async()=>{wakes++;},
      });
      const queued = async () => (await store.readMessagesByRoom(roomId)).filter(message=>message.codeAgentQueuedInput);
      const notices = async () => (await store.readPersonalAgentNotifications(owner)).notifications
        .filter(notice => notice.roomId === roomId).map(notice => notice.kind);
      const control = (action:string) => app().control(owner,roomId,{action});
      const finish = async (outcome:'complete'|'error'|'cancelled') => {
        // The runner's interrupt is a cancelled turn with an error message.
        const terminal = await store.finishCodeAgentTurn({claim, outcome, completedAt:new Date().toISOString(),
          finalMessageId:placeholder.id, expectedMessageOwnership:{ownerId,fence:0},
          message:{...placeholder, content:outcome, status:outcome==='complete'?'complete':'error'}});
        assert.equal(terminal.outcome,'applied');
        assert.equal(terminal.turn.status,outcome);
        assert.ok(await store.releaseCodeAgentRoomLease(roomId,turnId,ownerId,claim.fence));
      };
      const earlyResume = async () => {
        await control('pause');
        await assert.rejects(control('resume'),{statusCode:409,message:'This task is still pausing. Wait for it to stop, then resume.'});
        const paused = await store.getRoomById(roomId);
        assert.equal(paused?.personalAgentTaskControl,'paused');
        assert.equal(paused?.personalAgentResumedTurnId,undefined);
        assert.equal(wakes,0);
        assert.deepEqual(await queued(),[]);
      };
      return {roomId,turnId,app,control,earlyResume,finish,queued,notices,wakes:()=>wakes};
    }

    async function runningGoal() {
      const now = new Date().toISOString(), goalId = randomUUID();
      await store.savePersonalAgentGoal({id:goalId,clientId:owner,title:'Trip',prompt:'Plan a trip',
        schedule:'manual',time:'09:00',timezone:'UTC',enabled:true,milestones:[],createdAt:now,updatedAt:now});
      const task = await running(goalId);
      const goal = async () => (await store.readPersonalAgentGoals(owner)).find(item => item.id === goalId)!;
      return {...task,goal,goalId};
    }

    function controlApp(interrupts: string[][], cache?: RoomMessageCacheStore) {
      const app = new CompositeRoomStore(new PostgresStore(pool, logger as any), {} as RealtimeRoomStore, cache);
      return new PersonalAgentTaskService(app, {
        create:(user,id,content)=>scheduler.createQueuedMessage(user,id,content),
        wake:async()=>{}, interrupt:async(...args)=>{interrupts.push(args);},
      });
    }

    await t.test('a queued pause delayed after commit cannot interrupt a resumed turn', async () => {
      const {room} = await scheduler.delegate(owner, {kind:'plan', prompt:'Resume elsewhere', input:{}});
      const interrupts: string[][] = [];
      let entered!: () => void, release!: () => void;
      const waiting = new Promise<void>(resolve => { entered = resolve; });
      const barrier = new Promise<void>(resolve => { release = resolve; });
      const a = controlApp(interrupts, {
        readCachedRoomMessages:async()=>null, writeRoomMessagesCache:async()=>{},
        invalidateAllRoomMessagesCaches:async()=>{},
        invalidateRoomMessagesCache:async()=>{ entered(); await barrier; },
      });
      const b = controlApp(interrupts);
      const delayed = a.control(owner,room.id,{action:'pause'});
      let repeated, task;
      try {
        await Promise.race([waiting, delayed.then(()=>assert.fail('Expected cache invalidation'))]);
        repeated = await b.control(owner,room.id,{action:'pause'});
        await b.control(owner,room.id,{action:'resume'});
        task = await start(room.id);
      } finally {
        release();
      }
      const first = await delayed;
      assert.deepEqual({first:first.room.personalAgentTaskStatus, repeated:repeated.room.personalAgentTaskStatus, interrupts},
        {first:'paused', repeated:'paused', interrupts:[]});
      await task.finish('complete');
    });

    for (const action of ['pause','cancel']) {
      await t.test(action + ' targets only the running turn', async () => {
        const task = await running();
        const interrupts: string[][] = [];
        const result = await controlApp(interrupts).control(owner,task.roomId,{action});
        assert.deepEqual(Object.keys(result),['room']);
        assert.deepEqual(interrupts,[[task.roomId,owner,task.turnId]]);
        await task.finish('cancelled');
      });
    }

    await t.test('an early resume stays paused and two later resumes enqueue only one continuation', async () => {
      const task = await running();
      await task.earlyResume();
      await assert.rejects(task.app().request({clientId:owner,roomId:task.roomId,turnId:task.turnId},
        {question:'Too late?'}),{statusCode:409});
      await task.finish('cancelled');
      assert.deepEqual(await task.notices(),[]);
      const results = await Promise.allSettled([task.control('resume'),task.control('resume')]);
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      assert.equal(task.wakes(),1);
      assert.deepEqual((await task.queued()).map(message=>message.content),['Resume this task using the saved task input and progress.']);
    });

    for (const outcome of ['complete','error'] as const) {
      await t.test('a late pause does not replay a turn that reached ' + outcome, async () => {
        const task = await runningGoal();
        await pool.query("UPDATE personal_agent_goals SET updated_at=clock_timestamp()+INTERVAL '1 day' WHERE id=$1", [task.goalId]);
        const before = await task.goal();
        await task.control('pause');
        await task.finish(outcome);
        const expected = outcome === 'complete' ? 'task_complete' : 'task_error';
        assert.deepEqual(await task.notices(),[expected]);
        const saved = await task.goal();
        assert.deepEqual(saved.milestones, outcome === 'complete' ? [{id:task.roomId,title:'Original plan',done:true}] : []);
        assert.equal(Date.parse(saved.updatedAt) - Date.parse(before.updatedAt), outcome === 'complete' ? 1 : 0);
        const resumed = await task.control('resume');
        assert.equal(resumed.room.personalAgentTaskStatus,outcome);
        assert.equal((await task.app().detail(owner,task.roomId)).room.personalAgentTaskStatus,outcome);
        assert.deepEqual(await task.queued(),[]);
        await assert.rejects(task.control('resume'),{statusCode:409});
        assert.deepEqual(await task.notices(),[expected]);
        assert.deepEqual(await task.goal(),saved);
        if (outcome==='error') {
          await task.control('retry');
          assert.deepEqual((await task.queued()).map(message=>message.content),['Retry this task using the saved task input and progress.']);
        }
      });
    }

    for (const pending of ['question','answer','awaiting_review','executing','succeeded','queued','starting','steering'] as const) {
      await t.test('a late pause with unfinished work suppresses completion: ' + pending, async () => {
        const task = await runningGoal();
        if (pending === 'question' || pending === 'answer') {
          const {request} = await task.app().request({clientId:owner,roomId:task.roomId,turnId:task.turnId},{question:'Which day?'});
          if (pending === 'answer') await task.app().answer(owner,task.roomId,request.id,{text:'Friday'});
        } else if (pending === 'awaiting_review' || pending === 'executing' || pending === 'succeeded') {
          await store.savePersonalGoogleRecord({clientId:owner,kind:'action',id:randomUUID(),
            data:{sourceRoomId:task.roomId,sourceTurnId:task.turnId,status:pending},updatedAt:new Date().toISOString()});
        } else {
          const message = scheduler.createQueuedMessage(owner,task.roomId,'A second request');
          message.codeAgentQueuedInput!.state = pending;
          await store.appendMessageIdempotent(message);
        }
        const before = await task.notices();
        await task.control('pause');
        await task.finish('complete');
        assert.deepEqual(await task.notices(),before);
        assert.deepEqual((await task.goal()).milestones,[]);
      });
    }

    await t.test('an error during pause clears an early answer without continuing the failed turn', async () => {
      const task = await runningGoal();
      const {request} = await task.app().request({clientId:owner,roomId:task.roomId,turnId:task.turnId},{question:'Which day?'});
      await task.app().answer(owner,task.roomId,request.id,{text:'Friday'});
      await task.control('pause');
      await task.finish('error');
      assert.equal((await task.control('resume')).room.personalAgentTaskStatus,'error');
      const [answer] = await store.readPersonalAgentInputRequests(owner,task.roomId);
      assert.equal(answer.answer?.text,'Friday');
      assert.equal(answer.continuationPending,false);
      assert.deepEqual(await task.queued(),[]);
      assert.deepEqual((await task.goal()).milestones,[]);
    });

    for (const state of ['queued','steering'] as const) {
      await t.test('an interrupted turn preserves existing '+state+' input', async () => {
        const task = await running();
        const message = scheduler.createQueuedMessage(owner,task.roomId,'My follow-up');
        message.codeAgentQueuedInput!.state = state;
        await store.appendMessageIdempotent(message);
        await task.control('pause');
        await task.finish('cancelled');
        await task.control('resume');
        assert.deepEqual((await task.queued()).map(item=>item.id),[message.id]);
      });
    }

    await t.test('an interrupted question and approval wait for each other across resume', async () => {
      const task = await running();
      const source = {clientId:owner,roomId:task.roomId,turnId:task.turnId};
      const {request} = await task.app().request(source,{question:'Which time?'});
      const review = await store.savePersonalGoogleRecord({clientId:owner,kind:'action',id:randomUUID(),
        data:{sourceRoomId:task.roomId,sourceTurnId:task.turnId,status:'executing'},updatedAt:new Date().toISOString()});
      assert.ok(review);
      await task.earlyResume();
      await task.finish('cancelled');
      assert.equal((await task.control('resume')).room.personalAgentTaskStatus,'waiting_input');
      await task.app().answer(owner,task.roomId,request.id,{text:'Noon'});
      assert.equal((await task.app().detail(owner,task.roomId)).room.personalAgentTaskStatus,'waiting_review');
      assert.deepEqual(await task.queued(),[]);
      await task.control('pause');
      assert.ok(await store.savePersonalGoogleRecord({...review,data:{...review.data,status:'succeeded'}},review.updatedAt));
      await task.control('resume');
      assert.deepEqual(await task.queued(),[]);
      await scheduler.tick();
      await scheduler.tick();
      const messages = await task.queued();
      assert.equal(messages.length,1);
      assert.ok(messages[0].content.includes('Noon') && messages[0].content.includes(review.id));
    });
  } finally {
    await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);
    await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);
    await pool.end?.();
  }
});

test('failed tasks retry once durably and refuse uncertain reviewed actions',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`retry-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    const room=await store.createPersonalAgentThread(owner,'Failed source task'),now=new Date().toISOString(),turnId=randomUUID();
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'error',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now});await pool.query('UPDATE rooms SET code_agent_last_turn_id=$2 WHERE id=$1',[room.id,turnId]);
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const service=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:async()=>{}});
    await store.savePersonalGoogleRecord({clientId:owner,kind:'action',id:'uncertain',data:{sourceRoomId:room.id,sourceTurnId:turnId,status:'outcome_unknown'},updatedAt:now});
    await assert.rejects(service.control(owner,room.id,{action:'retry'}),/uncertain/);
    await pool.query("DELETE FROM personal_google_records WHERE client_id=$1",[owner]);
    const results=await Promise.allSettled([service.control(owner,room.id,{action:'retry'}),service.control(owner,room.id,{action:'retry'})]);
    assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
    assert.equal((await service.detail(owner,room.id)).messages.length,1);
    assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,'queued');
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});
test('review outcomes recover into one durable task continuation and stay held while paused',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`review-continue-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    const room=await store.createPersonalAgentThread(owner,'Review result'),now=new Date().toISOString(),turnId=randomUUID();
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'complete',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now});
    // Backend Codex turn ids are deliberately different from durable RoomTalk turn ids.
    await pool.query('UPDATE rooms SET code_agent_last_turn_id=$2 WHERE id=$1',[room.id,'backend-turn-42']);
    const record={clientId:owner,kind:'action' as const,id:randomUUID(),data:{sourceRoomId:room.id,sourceTurnId:turnId,status:'succeeded',result:'Gmail sent message · actual-receipt'},updatedAt:now};
    await store.savePersonalGoogleRecord(record);
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    await pool.query("UPDATE rooms SET personal_agent_task_control='paused' WHERE id=$1",[room.id]);
    assert.equal((await store.readReadyPersonalAgentRounds()).some(item=>item.turnId===turnId),false);
    await pool.query('UPDATE rooms SET personal_agent_task_control=NULL WHERE id=$1',[room.id]);
    const candidates=(await store.readReadyPersonalAgentRounds()).filter(item=>item.turnId===turnId);assert.equal(candidates.length,1);
    const messages=Array.from({length:2},()=>scheduler.createQueuedMessage(owner,room.id,'Continue with actual reviewed receipt'));
    const saved=await Promise.all(messages.map(message=>store.continuePersonalAgentRound(candidates[0],message)));
    assert.equal(saved.filter(Boolean).length,1);
    assert.equal((await store.readMessagesByRoom(room.id)).length,1);
    await scheduler.tick();assert.equal((await store.readMessagesByRoom(room.id)).length,1);
    const persisted=(await store.readPersonalGoogleRecords(owner,'action',record.id))[0];assert.ok(persisted.data.taskContinuationMessageId);
    assert.equal((await store.readPersonalAgentRooms(owner)).find(item=>item.id===room.id)!.personalAgentTaskStatus,'queued');
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});
test('task outcomes publish the source input/review notification and append completed goal work once',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`outcome-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    for(const mode of ['input','fast-input','review','fast-review','cancelled-goal','done'] as const){
      const room=await store.createPersonalAgentThread(owner,`Source ${mode}`),now=new Date().toISOString(),turnId=randomUUID(),messageId=randomUUID(),goalId=randomUUID();
      await store.savePersonalAgentGoal({id:goalId,clientId:owner,title:'Source outcome goal',category:'Personal',prompt:'',schedule:'manual',time:'09:00',timezone:'UTC',enabled:true,milestones:[],createdAt:now,updatedAt:now});
      await pool.query('UPDATE rooms SET personal_agent_goal_id=$2 WHERE id=$1',[room.id,goalId]);
      const placeholder={id:messageId,roomId:room.id,clientId:'ai_assistant',content:'',timestamp:now,messageType:'ai' as const,status:'streaming' as const,turnId,aiStreamOwnerId:'outcome-test',aiStreamFence:0};
      const started=await store.beginCodeAgentTurn({roomId:room.id,turn:{id:turnId,roomId:room.id,status:'running',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:now},placeholder,ownerId:'outcome-worker',now,leaseTtlMs:60000});
      assert.equal(started.outcome,'started');if(started.outcome!=='started')throw Error('Expected actual owner turn');
      if (mode === 'input' || mode === 'fast-input') {
        const request = await store.savePersonalAgentInputRequest({
          id: randomUUID(), clientId: owner, roomId: room.id, turnId, question: 'Provide the missing confirmed name', fields: [], createdAt: now,
        });
        assert.ok(request);
        if (mode === 'fast-input') {
          const scheduler = new PersonalAgentScheduler(store as any, { resumeQueuedTurns: async () => {} }, logger as any, {
            selectedModel: { id: 'gpt-5', apiModel: 'gpt-5', provider: 'openai', label: 'GPT', description: '' },
          });
          const answer = await store.answerPersonalAgentInputRequest(owner, request.id, { text: 'Confirmed', fields: {} },
            scheduler.createQueuedMessage(owner, room.id, ''));
          assert.ok(answer);
          assert.equal(answer.outcome, null);
        }
      }
      if (mode === 'cancelled-goal') {
        const active = (await store.readPersonalAgentGoals(owner)).find(goal => goal.id === goalId)!;
        await store.stopPersonalAgentGoal(owner, goalId, active.updatedAt, false);
        assert.equal((await store.getRoomById(room.id))!.personalAgentTaskControl, 'cancelled');
      }
      if(mode==='review' || mode==='fast-review')await store.savePersonalGoogleRecord({clientId:owner,kind:'action',id:randomUUID(),data:{sourceRoomId:room.id,sourceTurnId:turnId,status:mode==='fast-review'?'succeeded':'awaiting_review'},updatedAt:now});
      const terminal={claim:{roomId:room.id,turnId,ownerId:started.lease.ownerId,fence:started.lease.fence},outcome:'complete' as const,completedAt:new Date().toISOString(),finalMessageId:messageId,message:{...placeholder,content:'Persisted outcome',status:'complete' as const},expectedMessageOwnership:{ownerId:'outcome-test',fence:0}};
      assert.equal((await store.finishCodeAgentTurn(terminal)).outcome,'applied');
      const notice=(await store.readPersonalAgentNotification(owner,`task:${messageId}`))!;
      if (mode === 'cancelled-goal') {
        assert.equal(notice, null);
        assert.equal((await new PersonalAgentTaskService(store as any).detail(owner, room.id)).room.personalAgentTaskStatus, 'cancelled');
      } else if(mode==='fast-review' || mode==='fast-input'){
        assert.equal(notice,null);
        assert.equal((await store.readPersonalAgentRooms(owner)).find(item=>item.id===room.id)!.personalAgentTaskStatus,'queued');
        assert.equal((await new PersonalAgentTaskService(store as any).detail(owner,room.id)).room.personalAgentTaskStatus,'queued');
      }else assert.equal(notice.kind,mode==='input'?'task_input':mode==='review'?'task_review':'task_complete');
      const saved=(await store.readPersonalAgentGoals(owner)).find(goal=>goal.id===goalId)!;
      assert.equal(saved.milestones?.length,mode==='done'?1:0);
      if(mode==='done')assert.deepEqual(saved.milestones,[{id:room.id,title:room.name,done:true}]);
      await store.finishCodeAgentTurn(terminal);
      assert.equal((await store.readPersonalAgentGoals(owner)).find(goal=>goal.id===goalId)!.milestones?.length,mode==='done'?1:0);
    }
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});
test('explicit resume preserves pending input after the native turn was interrupted, and review failures stay failed',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`paused-input-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    const room=await store.createPersonalAgentThread(owner,'Paused input'),now=new Date().toISOString(),turnId=randomUUID();
    const turn={id:turnId,roomId:room.id,status:'running' as const,startedAt:now,backend:'codex-app-server' as const,assistantName:'Agent',updatedAt:now};await store.upsertRoomAgentTurn(turn);
    await store.acquireCodeAgentRoomLease(room.id,turnId,'paused-input',now,60000);
    const request=(await store.savePersonalAgentInputRequest({id:randomUUID(),clientId:owner,roomId:room.id,turnId,question:'Provide the confirmed name',fields:[],createdAt:now}))!;assert.ok(request);
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const service=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:async()=>{},interrupt:async()=>{await store.upsertRoomAgentTurn({...turn,status:'cancelled'});}});
    await service.control(owner,room.id,{action:'pause'});
    await assert.rejects(service.answer(owner,room.id,request.id,{text:'Confirmed'}),/Resume/);
    assert.equal(await store.savePersonalAgentInputRequest({id:randomUUID(),clientId:owner,roomId:room.id,turnId,question:'Late input',fields:[],createdAt:now}),null);
    await service.control(owner,room.id,{action:'resume'});
    assert.equal((await service.detail(owner,room.id)).room.personalAgentTaskStatus,'waiting_input');
    await service.answer(owner,room.id,request.id,{text:'Confirmed'});
    assert.equal((await store.readMessagesByRoom(room.id)).length,1);
    await service.control(owner,room.id,{action:'pause'}); // A resumed input task can be paused again.
    assert.equal((await store.getRoomById(room.id))!.personalAgentTaskControl,'paused');
    const failed=await store.createPersonalAgentThread(owner,'Failed review'),failedTurn=randomUUID();
    await store.upsertRoomAgentTurn({...turn,id:failedTurn,roomId:failed.id,status:'complete'});
    const action={clientId:owner,kind:'action' as const,id:randomUUID(),data:{sourceRoomId:failed.id,sourceTurnId:failedTurn,status:'denied'},updatedAt:now};await store.savePersonalGoogleRecord(action);
    const outcome = await store.continuePersonalAgentRound({ clientId: owner, roomId: failed.id, turnId: failedTurn },
      scheduler.createQueuedMessage(owner, failed.id, 'Must not rerun a denied action'));
    assert.ok(outcome && 'notification' in outcome);
    assert.equal((await service.detail(owner,failed.id)).room.personalAgentTaskStatus,'error');
    assert.equal((await store.readMessagesByRoom(failed.id)).length,0);
    await assert.rejects(service.control(owner,failed.id,{action:'retry'}),/reviewed action/);
    assert.equal((await store.readPersonalAgentNotifications(owner)).notifications.find(item=>item.id===`review:${action.id}`)!.kind,'task_error');
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});

test('source goal pause holds its running work while goal completion preserves task states',{skip:!url},async()=>{
  const pool=createPostgresPool(url!,logger as any),store=new PostgresStore(pool,logger as any),owner=`goal-pause-${randomUUID()}`;
  try{
    await store.initializeSchema();await store.createPasswordAccountForClient({clientId:owner,accountId:owner,now:new Date().toISOString()});await store.ensurePersonalAgentProfile(owner);
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const tasks=new PersonalAgentTaskService(store as any,{create:(clientId,roomId,content)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:async()=>{}});
    const now=new Date().toISOString(),goal=await store.savePersonalAgentGoal({id:randomUUID(),clientId:owner,title:'Original goal',prompt:'Source description',category:'Personal',schedule:'manual',time:'09:00',timezone:'UTC',enabled:true,milestones:[],createdAt:now,updatedAt:now});
    const delegated=await scheduler.delegate(owner,{kind:'plan',prompt:'Plan the original goal',goalId:goal.id,input:{}});
    const [current] = await store.readPersonalAgentGoals(owner);
    const app = new CompositeRoomStore(store, {} as RealtimeRoomStore);
    const completed = await savePersonalAgentGoal(app, owner, { completed: true }, current);
    assert.equal((await tasks.detail(owner,delegated.room.id)).room.personalAgentTaskStatus,'queued');
    const reopened = await savePersonalAgentGoal(app, owner, { completed: false, enabled: true }, completed);
    const paused = await savePersonalAgentGoal(app, owner, { enabled: false }, reopened);
    assert.equal((await tasks.detail(owner,delegated.room.id)).room.personalAgentTaskStatus,'paused');
    assert.equal(await store.claimNextCodeAgentQueuedMessage(delegated.room.id),null);
    await savePersonalAgentGoal(app, owner, { enabled: true }, paused);
    assert.equal((await tasks.detail(owner,delegated.room.id)).room.personalAgentTaskStatus,'paused');
    await tasks.control(owner,delegated.room.id,{action:'resume'});
    assert.equal((await store.readMessagesByRoom(delegated.room.id)).length,1);
  }finally{await pool.query('DELETE FROM rooms WHERE creator_id=$1',[owner]);await pool.query('DELETE FROM accounts WHERE id=$1',[owner]);await pool.end?.();}
});
