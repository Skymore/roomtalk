import assert from 'node:assert/strict';
import {describe,it} from 'node:test';
import {PersonalAgentTaskService} from './personalAgentTasks';
import {PersonalAgentInputRequest,Message} from '../types';
import type {RoomStore} from '../repositories/store';
function fixture(overrides:Partial<RoomStore>={}){
  const requests:PersonalAgentInputRequest[]=[],source={clientId:'owner',roomId:'task',turnId:'turn'};let active=true;
  const service=new PersonalAgentTaskService({
    getRoomById:async()=>({id:'task',creatorId:'owner',personalAgentOwnerId:'owner'}),
    readPersonalAgentBrowserObservations:async()=>({observations:[],total:0}),
    readPersonalAgentWatches:async()=>({watches:[],total:0}),
    readPersonalAgentTaskReviews:async()=>[],readRoomAgentTurns:async()=>[{id:source.turnId,status:'running'}],readMessagePageByRoom:async()=>({messages:[],hasMore:false}),
    readPersonalAgentFiles:async(owner:string)=>({files:owner==='owner' ? [{id:'pdf',fields:[{name:'Name',type:'text'},{name:'Confirm',type:'checkbox'},{name:'Dropdown',type:'unsupported'}]}] : []}),
    savePersonalAgentInputRequest:async(input:PersonalAgentInputRequest)=>{if(!active)return null;requests.push(input);return input;},
    readPersonalAgentInputRequest:async(owner:string,roomId:string,id:string)=>requests.find(row=>row.clientId===owner && row.roomId===roomId && row.id===id) || null,
    readPersonalAgentInputRequests:async(owner:string)=>owner==='owner' ? requests : [],
    answerPersonalAgentInputRequest:async(_owner:string,id:string,answer:PersonalAgentInputRequest['answer'])=>{const row=requests.find(row=>row.id===id)!;row.answer=answer;row.answeredAt=new Date().toISOString();return {request:row,outcome:null};},
    ...overrides,
  } as any,{create:(clientId,roomId,content)=>({id:'answer',clientId,roomId,content,messageType:'text',timestamp:new Date().toISOString(),codeAgentQueuedInput:{state:'queued'}} as Message),wake:async()=>{}});return {service,source,requests,end(){active=false;}};
}
describe('durable task input requests',()=>{
  it('uses only supported fields from the actual owner PDF and retains typed answers',async()=>{
    const {service,source}=fixture();const saved=await service.request(source,{question:'What should I fill?',fileId:'pdf',fields:['Name','Confirm']});
    assert.equal(saved.status,'waiting_input');assert.equal('clientId' in saved.request,false);
    assert.deepEqual(saved.request.fields,[{name:'Name',type:'text'},{name:'Confirm',type:'checkbox'}]);
    await assert.rejects(service.answer('owner','task',saved.request.id,{fields:{Name:'User',Confirm:'true'}}),/Confirm/);
    const answered=await service.answer('owner','task',saved.request.id,{fields:{Name:'User',Confirm:true}});
    assert.ok(answered.request.answeredAt);assert.deepEqual(answered.request.answer,{text:'',fields:{Name:'User',Confirm:true}});
    assert.deepEqual((await service.detail('owner','task')).requests[0].answer,answered.request.answer);
    const repeated=await service.answer('owner','task',saved.request.id,{fields:{Name:'Different',Confirm:false}});
    assert.deepEqual(repeated.request.answer,answered.request.answer);
  });
  it('loads an older question’s own PDF and sessions without looking up unrelated turns',async()=>{
    const createdAt='2026-12-01T00:00:00Z',roomId='task',clientId='owner';
    const request={id:'older',clientId,roomId,turnId:'old-turn',fileId:'old-pdf',question:'Check this page?',fields:[],createdAt,answeredAt:createdAt};
    const visits=['turn','turn','old-turn'].map((turnId,index)=>({
      id:'visit-'+index,roomId,clientId,turnId,sessionId:'browser-'+turnId,title:'Visit',url:'https://example.org',objectKey:'private',createdAt,
    }));
    const observed:unknown[]=[],fileReads:unknown[]=[];
    const {service,source}=fixture({
      async readPersonalAgentInputRequest(owner,room,id){
        return owner===clientId && room===roomId && id===request.id?request:null;
      },
      async readPersonalAgentBrowserObservations(owner,options){
        assert.equal(owner,clientId);
        observed.push(options);
        const observations=visits.filter(item=>!options.turnId || item.turnId===options.turnId);
        return {observations,total:observations.length};
      },
      async getPersonalAgentBrowserSession(owner,id){
        assert.equal(owner,clientId);
        return {id,roomId,clientId,url:'https://example.org',title:id,encryptedState:'private',updatedAt:createdAt};
      },
      async readPersonalAgentFiles(owner,options){
        assert.equal(owner,clientId);
        fileReads.push(options);
        const files=['new-pdf','old-pdf'].filter(id=>!options?.id || options.id===id).map(id=>({
          id,clientId,name:id,fields:[],byteSize:123,pageCount:1,source:'upload',objectKey:'private',createdAt,
        }));
        return {files,total:files.length};
      },
    });
    const selected=await service.detail(clientId,roomId,undefined,request.id);
    assert.deepEqual(selected.browsers.map(item=>item.id),['browser-old-turn']);
    assert.deepEqual(selected.files.map(item=>item.id),['old-pdf']);
    assert.equal(selected.fileTotal,1);
    assert.ok(!JSON.stringify(selected).includes('private'));
    const current=await service.request(source,{question:'Which day?'});
    const withoutFile=await service.detail(clientId,roomId,undefined,current.request.id);
    assert.deepEqual(withoutFile.browsers.map(item=>item.id),['browser-turn']);
    assert.deepEqual(withoutFile.files,[]);
    assert.equal(withoutFile.fileTotal,0);
    const whole=await service.detail(clientId,roomId);
    assert.deepEqual(whole.browsers.map(item=>item.id),['browser-turn','browser-old-turn']);
    assert.equal(whole.fileTotal,2);
    await assert.rejects(service.detail(clientId,roomId,undefined,'missing'),/Input request not found/);
    assert.deepEqual(observed,[{roomId,turnId:'old-turn',limit:100},{roomId,turnId:'turn',limit:100},{roomId,limit:100}]);
    assert.deepEqual(fileReads,[{roomId,id:'old-pdf',limit:1},{roomId,limit:100}]);
  });
  it('rejects foreign ownership, invented fields and ended turns',async()=>{
    const {service,source,end}=fixture();
    await assert.rejects(service.request({...source,clientId:'other'},{question:'Read secret'}),/not found/);
    await assert.rejects(service.request(source,{question:'Fill',fileId:'pdf',fields:['Invented']}),/actual PDF/);
    await assert.rejects(service.request(source,{question:'Fill',fileId:'pdf',fields:['Dropdown']}),/actual PDF/);
    const request=await service.request(source,{question:'Which date?'});
    await assert.rejects(service.answer('owner','task',request.request.id,{}),/answer/);
    await assert.rejects(service.answer('other','task',request.request.id,{text:'foreign'}),/not found/);
    end();await assert.rejects(service.request(source,{question:'Too late'}),/ended/);
  });
});
