import {describe,it,expect} from 'vitest';
import {readPersonalTaskSteps} from './personalTaskSteps';
import type {Message} from './types';

const message=(id:string,partial:Partial<Message>):Message=>({
  id,roomId:'conversation',clientId:'agent',timestamp:'2026-10-06T12:00:00Z',content:'',messageType:'tool_call',...partial,
});
const call=(id:string,command:string)=>message(id,{toolCallId:id,toolArgs:{command}});
const result=(id:string,content:string,extra:Partial<Message>={})=>message(id+'-result',{
  messageType:'tool_result',toolCallId:id,content,...extra,
});
const task=(id:unknown)=>JSON.stringify({success:true,tool:'PersonalTask',room:{id}});
const watch=JSON.stringify({success:true,tool:'PersonalWatch',watch:{roomId:'watch-room'}});
const delegate='roomtalk task delegate --file /workspace/task.json --json';
const create='roomtalk watch create --url https://example.org --title News --condition change --json';

describe('personal native task receipts',()=>{
  it('pairs reordered calls, keeps the first card for a room and leaves a separate watch in place',()=>{
    const calls=[
      call('save',delegate),
      message('read',{toolCallId:'read',toolArgs:{cmd:'roomtalk task get --id task-room --json'}}),
      call('again','roomtalk task get --id task-room --json'),
      call('resume','roomtalk task control --id task-room --action resume --json'),
      call('monitor',create),
    ];
    const results=[
      result('monitor','Process exited with code 0\n'+watch),
      ...['again','resume','read','save'].map(id=>result(id,task('task-room'))),
    ];
    expect(readPersonalTaskSteps([...calls,...results])).toEqual([
      {id:'save',operation:'delegate',roomId:'task-room',loading:false},
      {id:'monitor',operation:'watch',roomId:'watch-room',loading:false},
    ]);
    expect(readPersonalTaskSteps([calls[1],results[3]])).toEqual([
      {id:'read',operation:'get',roomId:'task-room',loading:false},
    ]);
  });

  it('retains an independent task, errors and unfinished calls even after a valid receipt',()=>{
    expect(readPersonalTaskSteps([
      call('save',delegate),result('save',task('one')),
      call('second',delegate),result('second',task('two')),
      call('pause','roomtalk task control --id one --action pause --json'),
      result('pause','{"success":false,"error":"Task not found"}',{exitCode:1}),
      call('pending','roomtalk task get --id one --json'),
      call('unknown','roomtalk task get --json'),result('unknown','No output'),
    ])).toEqual([
      {id:'save',operation:'delegate',roomId:'one',loading:false},
      {id:'second',operation:'delegate',roomId:'two',loading:false},
      {id:'pause',operation:'control',error:'Task not found',failed:true,loading:false},
      {id:'pending',operation:'get',loading:true},
      {id:'unknown',operation:'get',loading:false},
    ]);
  });

  it.each([
    [delegate,watch], [create,task('other')], [delegate,'{"tool":"Other","room":{"id":"wrong"}}'],
    [delegate,task('')], [delegate,task('   ')], [delegate,task(12)], [delegate,task('a'.repeat(101))],
    [delegate,'{"success":false,"tool":"PersonalTask","room":{"id":"wrong"}}'],
  ])('does not route %s to a mismatched or invalid receipt %s',(command,content)=>{
    const [step]=readPersonalTaskSteps([call('call',command),result('call',content)]);
    expect(step.loading).toBe(false);
    expect(step.roomId).toBeUndefined();
  });

  it.each([{isError:true},{exitCode:1}])('discards a room from a failed command %o',failure=>{
    const [step]=readPersonalTaskSteps([call('call',delegate),result('call',task('wrong'),failure)]);
    expect(step.failed).toBe(true);
    expect(step.roomId).toBeUndefined();
  });

  it('recognizes the native shell wrapper and keeps CLI errors without JSON',()=>{
    expect(readPersonalTaskSteps([
      call('wrapped','/bin/sh -lc "roomtalk task get --json"'),result('wrapped',task('saved')),
      call('denied',"/bin/bash -lc 'roomtalk task get'"),result('denied','Error: Task not found',{exitCode:1}),
    ])).toEqual([
      {id:'wrapped',operation:'get',loading:false,roomId:'saved'},
      {id:'denied',operation:'get',loading:false,failed:true,error:'Task not found'},
    ]);
  });

  it('does not guess a destination from missing call ids, malformed JSON or unrelated tools',()=>{
    expect(readPersonalTaskSteps([
      call('list','roomtalk task list --json'),call('other','roomtalk watch list --json'),
      call('echo','echo "roomtalk task get --id task-room"'),
      message('missing',{toolArgs:{command:delegate}}),result('unrelated',task('wrong'),{toolCallId:undefined}),
      call('get','cd /workspace && roomtalk task get --json'),result('get','{bad json}\n'+task('conversation')),
    ])).toEqual([
      {id:'missing',operation:'delegate',loading:true},
      {id:'get',operation:'get',loading:false,roomId:'conversation'},
    ]);
  });
});
