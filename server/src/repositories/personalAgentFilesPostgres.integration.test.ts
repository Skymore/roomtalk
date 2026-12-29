import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, describe, it } from 'node:test';
import { createPostgresPool } from './postgresPool';
import { PostgresStore, PostgresPool } from './postgresStore';
import {PersonalAgentScheduler} from '../services/personalAgentScheduler';
import {PersonalAgentTaskService} from '../services/personalAgentTasks';
import { PersonalAgentFile } from '../types';
import { isolatedPostgresTestUrl } from '../testUtils/isolatedPostgresTestUrl';

const url = isolatedPostgresTestUrl();
const logger={ info(){},warn(){},error(){},debug(){} },owner=`files-${randomUUID()}`,other=`files-other-${randomUUID()}`;
describe('personal files PostgreSQL',{ skip: !url },()=>{
  let pool: PostgresPool,store: PostgresStore;
  before(async()=>{
    pool=createPostgresPool(url!,logger as any);store=new PostgresStore(pool,logger as any);await store.initializeSchema();
    for(const clientId of [owner,other]){await store.createPasswordAccountForClient({ clientId,accountId:clientId,now:new Date().toISOString() });await store.ensurePersonalAgentProfile(clientId);}
  });
  after(async()=>{if(pool){await pool.query('DELETE FROM rooms WHERE creator_id=ANY($1::text[])',[[owner,other]]);await pool.query('DELETE FROM accounts WHERE id=ANY($1::text[])',[[owner,other]]);await pool.end?.();}});
  const record=(): PersonalAgentFile=>{const id=randomUUID();return { id,clientId:owner,name:'real.pdf',byteSize:200,pageCount:1,fields:[{ name:'Name',type:'text',value:'' }],objectKey:`personal-files/${id}`,source:'Imported by you',createdAt:new Date().toISOString() };};
  it('persists owner documents, keeps copies distinct and rejects cross-owner parents',async()=>{
    const original=(await store.savePersonalAgentFile(record()))!;assert.ok(original);
    const copy=(await store.savePersonalAgentFile({ ...record(),parentId:original.id }))!;assert.ok(copy);assert.equal(copy.parentId,original.id);
    assert.equal((await store.readPersonalAgentFiles(other,{ id:original.id })).total,0);
    assert.equal(await store.savePersonalAgentFile({ ...record(),clientId:other,parentId:original.id }),null);
    assert.equal((await store.readPersonalAgentFiles(owner)).total,2);
  });
  it('accepts only a live owner turn when a source claim is supplied',async()=>{
    const room=await store.createPersonalAgentThread(owner,'File source'),turnId=randomUUID(),now=new Date().toISOString();
    await store.upsertRoomAgentTurn({ id:turnId,roomId:room.id,backend:'codex-app-server',assistantName:'Personal Agent',status:'running',startedAt:now,updatedAt:now });
    const lease=(await store.acquireCodeAgentRoomLease(room.id,turnId,'file-test',now,60000))!;assert.ok(lease);
    assert.ok(await store.savePersonalAgentFile(record(),{ roomId:room.id,turnId }));
    await store.releaseCodeAgentRoomLease(room.id,turnId,'file-test',lease.fence);
    assert.equal(await store.savePersonalAgentFile(record(),{ roomId:room.id,turnId }),null);
  });
  it('lists only owned browser summaries in room order and removes cleared sessions', async () => {
    const { mainRoomId } = await store.ensurePersonalAgentProfile(other);
    const archive = await store.createPersonalAgentThread(other, 'Archive');
    const task = await store.createPersonalAgentThread(other, 'Rail map');
    const browser = await store.createPersonalAgentThread(other, 'Timetable');
    const foreign = await store.createPersonalAgentThread(owner, 'Unrelated');
    await store.updatePersonalAgentThread(other, archive.id, { archived: true });
    await pool.query("UPDATE rooms SET personal_agent_thread_kind='browser' WHERE id=$1", [browser.id]);
    await pool.query(`UPDATE rooms SET last_activity_at=now()-r.idle * interval '1 day', created_at=now()-r.age * interval '1 day'
      FROM (VALUES ($1,4,5), ($2,2,3), ($3,1,4), ($4,1,2)) AS r(room_id,idle,age)
      WHERE id=r.room_id`, [mainRoomId, archive.id, task.id, browser.id]);
    for (const [roomId, status] of [[mainRoomId,'active'], [archive.id,'closed'], [task.id,'active'], [browser.id,'error'], [foreign.id,'active']]) {
      await pool.query(`INSERT INTO personal_agent_browser_sessions (id,room_id,client_id,url,title,encrypted_state,status,preview_object_key)
        VALUES ($1,$2,$3,'https://example.org','Rail','private',$4,'preview')`, [randomUUID(), roomId, other, status]);
    }
    const sessions = await store.readPersonalAgentBrowserSessions(other);
    assert.deepEqual(sessions.map(s => [s.roomId, s.status]), [
      [mainRoomId,'active'], [browser.id,'error'], [task.id,'active'], [archive.id,'closed'],
    ]);
    assert.ok(sessions.every(s => !('encryptedState' in s) && s.previewObjectKey === 'preview'));
    assert.equal((await store.readPersonalAgentBrowserSessions(owner)).some(s => s.roomId === foreign.id), false);
    await store.clearRoomMessages(browser.id);
    assert.deepEqual((await store.readPersonalAgentBrowserSessions(other)).map(s => s.roomId), [mainRoomId, task.id, archive.id]);
  });
  it('hydrates actual task files and independent browser sessions after restart',async()=>{
    const source=await store.createPersonalAgentThread(owner,'Task with real artifacts'),browser=await store.createPersonalAgentThread(owner,'Independent browser'),turnId=randomUUID(),now=new Date().toISOString();
    await store.upsertRoomAgentTurn({id:turnId,roomId:source.id,backend:'codex-app-server',assistantName:'Agent',status:'running',startedAt:now,updatedAt:now});
    const sourceLease=(await store.acquireCodeAgentRoomLease(source.id,turnId,'task-artifact-test',now,60000))!;
    const browserLease=(await store.acquireCodeAgentRoomLease(browser.id,'browser-control:artifacts','task-artifact-test',now,60000))!;
    const original=(await store.savePersonalAgentFile(record(),{roomId:source.id,turnId}))!;
    const copy=(await store.savePersonalAgentFile({...record(),parentId:original.id},{roomId:source.id,turnId}))!;
    const session={id:randomUUID(),roomId:browser.id,clientId:owner,url:'https://example.com/actual',title:'Saved actual browser',encryptedState:'private-login-state',previewObjectKey:'private-preview',status:'active' as const,updatedAt:now};
    assert.equal(await store.savePersonalAgentBrowser(session,browserLease.turnId,{id:randomUUID(),clientId:owner,roomId:source.id,turnId,url:session.url,title:session.title,objectKey:`actual-browser/${randomUUID()}`,createdAt:now}),true);
    const restarted=new PersonalAgentTaskService(new PostgresStore(pool,logger as any) as any),detail=await restarted.detail(owner,source.id);
    assert.deepEqual(new Set(detail.files.map(file=>file.id)),new Set([original.id,copy.id]));
    assert.equal(detail.browsers[0].id,session.id);assert.equal(detail.browsers[0].roomId,browser.id);assert.ok(detail.browsers[0].previewUrl);
    assert.equal('encryptedState' in detail.browsers[0],false);assert.equal('previewObjectKey' in detail.browsers[0],false);assert.equal('objectKey' in detail.files[0],false);
    const visit=(await store.readPersonalAgentBrowserObservations(owner,{roomId:source.id})).observations[0];
    assert.equal(visit.sessionId,session.id);assert.equal(visit.browserRoomId,browser.id);assert.equal(visit.turnId,turnId);
    assert.equal((await store.readPersonalAgentFiles(owner,{roomId:browser.id})).total,0);
    assert.equal((await store.readPersonalAgentFiles(other,{roomId:source.id})).total,0);
    await assert.rejects(restarted.detail(other,source.id),/not found/);
    const next=await store.createPersonalAgentThread(owner,'Cached attachment in another task'),nextId=randomUUID();
    await store.upsertRoomAgentTurn({id:nextId,roomId:next.id,backend:'codex-app-server',assistantName:'Agent',status:'running',startedAt:now,updatedAt:now});
    const nextLease=(await store.acquireCodeAgentRoomLease(next.id,nextId,'task-artifact-test',now,60000))!;
    assert.equal(await store.linkPersonalAgentTaskFile(owner,original.id,{roomId:next.id,turnId:nextId}),true);
    assert.equal((await store.readPersonalAgentFiles(owner,{roomId:next.id})).files[0].id,original.id);
    assert.equal((await store.readPersonalAgentFiles(owner,{roomId:source.id})).total,2);
    assert.equal(await store.linkPersonalAgentTaskFile(other,original.id,{roomId:next.id,turnId:nextId}),false);
    await pool.query("UPDATE rooms SET personal_agent_task_control='paused' WHERE id=$1",[next.id]);
    assert.equal(await store.savePersonalAgentFile(record(),{roomId:next.id,turnId:nextId}),null);
    assert.equal(await store.linkPersonalAgentTaskFile(owner,copy.id,{roomId:next.id,turnId:nextId}),false);
    await store.releaseCodeAgentRoomLease(next.id,nextId,'task-artifact-test',nextLease.fence);
    await store.releaseCodeAgentRoomLease(source.id,turnId,'task-artifact-test',sourceLease.fence);
    await store.releaseCodeAgentRoomLease(browser.id,browserLease.turnId,'task-artifact-test',browserLease.fence);
  });
  it('lists each owned task browser by latest visit even after 100 visits to another browser', async () => {
    const task = await store.createPersonalAgentThread(owner, 'Rail map');
    const browser = await store.createPersonalAgentThread(owner, 'Timetables');
    const foreign = await store.createPersonalAgentThread(other, 'Unrelated browser');
    const first = randomUUID(), next = randomUUID(), now = new Date().toISOString();
    for (const id of [first, next]) {
      await store.upsertRoomAgentTurn({ id, roomId: task.id, backend: 'codex-app-server', assistantName: 'Agent',
        status: 'complete', startedAt: now, updatedAt: now, completedAt: now });
    }
    const a = randomUUID(), b = randomUUID(), invalid = randomUUID();
    // The third session claims the right account, but its room belongs to someone else.
    await pool.query(`INSERT INTO personal_agent_browser_sessions (id,room_id,client_id,url,title,encrypted_state)
      VALUES ($1,$2,$7,'https://example.org/map','Map','private'), ($3,$4,$7,'https://example.org/rail','Rail','private'),
             ($5,$6,$7,'https://example.org/unrelated','Unrelated','private')`, [a, task.id, b, browser.id, invalid, foreign.id, owner]);
    await pool.query(`INSERT INTO personal_agent_browser_observations (id,client_id,room_id,turn_id,url,title,object_key,browser_session_id,created_at)
      SELECT $1 || '-' || n, $2, $1, CASE WHEN n<=101 THEN $3 ELSE $4 END, 'https://example.org', 'Visit', $1 || '/' || n,
        CASE WHEN n IN (1,102) THEN $5 WHEN n=103 THEN $7 ELSE $6 END, now() + n * interval '1 second'
      FROM generate_series(1,103) n`, [task.id, owner, first, next, a, b, invalid]);
    const browsers = async (turnId?: string) => (await store.readPersonalAgentTaskBrowsers(owner, task.id, turnId)).map(s => s.id);
    assert.deepEqual(await browsers(first), [b, a]);
    assert.deepEqual(await browsers(next), [a]);
    assert.deepEqual(await browsers(), [a, b]);
    assert.deepEqual(await store.readPersonalAgentTaskBrowsers(other, task.id), []);
    assert.ok((await store.readPersonalAgentTaskBrowsers(owner, task.id)).every(s => !('encryptedState' in s)));
    await pool.query("UPDATE personal_agent_browser_observations SET created_at=created_at-interval '1 second' WHERE id=$1", [`${task.id}-102`]);
    assert.deepEqual(await browsers(), [b, a]);
    await store.clearRoomMessages(browser.id);
    assert.deepEqual(await browsers(first), [a]);
    assert.equal((await store.readPersonalAgentBrowserObservations(owner, { roomId: task.id })).total, 103);
  });
  it('persists requested PDF inputs and user answers across service instances',async()=>{
    const room=await store.createPersonalAgentThread(owner,'Input workflow'),turnId=randomUUID(),now=new Date().toISOString();
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,backend:'codex-app-server',assistantName:'Agent',status:'running',startedAt:now,updatedAt:now});
    const lease=(await store.acquireCodeAgentRoomLease(room.id,turnId,'input-test',now,60000))!;
    const file=(await store.savePersonalAgentFile(record()))!;
    const scheduler=new PersonalAgentScheduler(store as any,{resumeQueuedTurns:async()=>{}},logger as any,{selectedModel:{id:'gpt-5',apiModel:'gpt-5',provider:'openai',label:'GPT',description:''}});
    const continuation={create:(clientId:string,roomId:string,content:string)=>scheduler.createQueuedMessage(clientId,roomId,content),wake:async()=>{}};
    const service=new PersonalAgentTaskService(store as any,continuation);
    const saved=await service.request({clientId:owner,roomId:room.id,turnId},{question:'What is your name?',fileId:file.id,fields:['Name']});
    const restarted=new PersonalAgentTaskService(store as any,continuation);
    assert.equal((await restarted.detail(owner,room.id)).requests[0].id,saved.request.id);
    await restarted.answer(owner,room.id,saved.request.id,{fields:{Name:'Confirmed owner'}});
    assert.equal((await service.detail(owner,room.id)).requests[0].answer!.fields.Name,'Confirmed owner');
    const messages = async () => (await store.readMessagePageByRoom(room.id, { limit: 100 })).messages;
    assert.equal((await messages()).length, 0);
    await restarted.answer(owner,room.id,saved.request.id,{fields:{Name:'Repeated'}});
    assert.equal((await messages()).length, 0);
    assert.equal((await store.readPersonalAgentInputRequests(other,room.id)).length,0);
    await assert.rejects(service.answer(other,room.id,saved.request.id,{fields:{Name:'Other'}}),/not found/);
    const second=await service.request({clientId:owner,roomId:room.id,turnId},{question:'Confirm another value',fileId:file.id,fields:['Name']});
    await Promise.all(['First','Second'].map(Name=>service.answer(owner,room.id,second.request.id,{fields:{Name}})));
    assert.equal((await messages()).length, 0);
    await store.upsertRoomAgentTurn({id:turnId,roomId:room.id,status:'complete',startedAt:now,backend:'codex-app-server',assistantName:'Agent',updatedAt:new Date().toISOString()});
    await store.releaseCodeAgentRoomLease(room.id,turnId,'input-test',lease.fence);
    await scheduler.tick();
    const answers = await messages();
    assert.equal(answers.length,1);
    assert.equal(answers[0].codeAgentQueuedInput?.state, 'queued');
    assert.match(answers[0].content,/Confirmed owner/);
    assert.doesNotMatch(answers[0].content,/Repeated/);
    const confirmed=(await service.detail(owner,room.id)).requests.find(request=>request.id===second.request.id)!;
    assert.equal(answers.filter(message=>message.content.includes(`"Name":"${confirmed.answer!.fields.Name}"`)).length,1);
    const nextId = randomUUID(), nextAt = new Date(Date.now() + 1000).toISOString();
    const next = { id: nextId, roomId: room.id, backend: 'codex-app-server' as const, assistantName: 'Agent', startedAt: nextAt, updatedAt: nextAt };
    await store.upsertRoomAgentTurn({ ...next, status: 'running' });
    const nextLease = (await store.acquireCodeAgentRoomLease(room.id, nextId, 'input-test', nextAt, 60000))!;
    const cancelled=await service.request({clientId:owner,roomId:room.id,turnId:nextId},{question:'Do not restart this cancelled task'});
    await store.upsertRoomAgentTurn({ ...next, status: 'cancelled' });
    await assert.rejects(service.answer(owner,room.id,cancelled.request.id,{text:'Resume anyway'}),/Cancelled tasks cannot continue/);
    assert.equal((await messages()).length, 1);
    await store.releaseCodeAgentRoomLease(room.id,nextId,'input-test',nextLease.fence);
    await assert.rejects(service.request({clientId:owner,roomId:room.id,turnId:nextId},{question:'Ended'}),/ended/);
  });

});
