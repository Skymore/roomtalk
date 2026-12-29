import type {Message} from './types';

export interface PersonalTaskStep {
  id:string;
  operation?:'get'|'delegate'|'control'|'watch';
  roomId?:string;
  loading:boolean;
  error?:string;
  failed?:boolean;
}

function readReceipt(step:PersonalTaskStep,result:Message) {
  if(result.isError || result.exitCode)step.failed=true;
  const tool=step.operation==='watch'?'PersonalWatch':'PersonalTask';
  // Native exec_command output includes process headers around the CLI's JSON line.
  for(const line of result.content.split('\n')){
    if(step.failed && line.startsWith('Error: '))step.error=line.slice(7).trim();
    if(!line.trimStart().startsWith('{'))continue;
    let receipt;
    try {receipt=JSON.parse(line);} catch {continue;}
    if(receipt.success===false){
      step.failed=true;
      if(typeof receipt.error==='string')step.error=receipt.error;
      return;
    }
    if(step.failed || receipt.success!==true || receipt.tool!==tool)continue;
    const roomId=tool==='PersonalWatch'?receipt.watch?.roomId:receipt.room?.id;
    if(typeof roomId==='string' && roomId.trim() && roomId.length<=100){
      step.roomId=roomId;
      return;
    }
  }
}

// Each turn renders one live task card per room, at its first successful call.
export function readPersonalTaskSteps(messages:Message[]):PersonalTaskStep[]{
  const results=new Map(messages.filter(message=>message.messageType==='tool_result' && message.toolCallId).map(message=>[message.toolCallId,message]));
  const rooms=new Set<string>();
  const steps:PersonalTaskStep[]=[];
  for(const call of messages){
    if(call.messageType!=='tool_call')continue;
    const command=call.toolArgs?.command ?? call.toolArgs?.cmd;
    if(typeof command!=='string')continue;
    const script=command.replace(/^\s*(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+['"]?/,'');
    const match=/(?:^|[;&|\n])\s*(?:[^\s;&|]*\/)?roomtalk\s+(?:task\s+(delegate|get|control)|watch\s+create)(?=\s|$|[;&|'"])/.exec(script);
    if(!match)continue;
    const result=call.toolCallId?results.get(call.toolCallId):undefined;
    const step:PersonalTaskStep={id:call.id,operation:(match[1] || 'watch') as PersonalTaskStep['operation'],loading:!result};
    if(result)readReceipt(step,result);
    if(step.roomId){
      if(rooms.has(step.roomId))continue;
      rooms.add(step.roomId);
    }
    steps.push(step);
  }
  return steps;
}
