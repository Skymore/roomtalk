import {localDateTime} from './personalAgentDateTime';
import type {PersonalAgentGoal} from './personalAgent';
import type {Room} from './types';

type GoalRun = {createdAt:string;timeZone?:string};
export type GoalRuns = ReadonlyMap<string,GoalRun>;

export function goalRunsByRoom(rooms:Room[], goals:PersonalAgentGoal[]):GoalRuns {
  const byId=new Map(goals.map(goal=>[goal.id,goal]));
  const runs=new Map<string,GoalRun>();
  for(const room of rooms){
    const goal=room.personalAgentGoalId && byId.get(room.personalAgentGoalId);
    if(!goal || !Number.isFinite(Date.parse(room.createdAt)))continue;
    runs.set(room.id,{createdAt:room.createdAt,timeZone:goal.schedule==='manual'?undefined:goal.timezone});
  }
  return runs;
}

export function formatGoalRunTime(value:string,language:string,timeZone?:string){
  return new Date(value).toLocaleString(language,{
    year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',
    hourCycle:'h23',timeZone,timeZoneName:'shortOffset',
  });
}

/** Match the scheduler's first occurrence on a clock change, skipping missing wall times. */
export function goalRunAt(date:string,time:string,timezone:string):string | undefined {
  const slot=date+'T'+time;
  const wall=Date.parse(slot+':00Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,16)!==slot) return;

  const local=(instant:number)=>{
    const parts=localDateTime(new Date(instant).toISOString(),timezone);
    return parts.date+'T'+parts.time;
  };
  const day=86_400_000;
  const offsets=new Set([wall-day,wall,wall+day].map(sample=>Date.parse(local(sample)+':00Z')-sample));
  const first=[...offsets].map(offset=>wall-offset).sort((a,b)=>a-b).find(candidate=>local(candidate)===slot);
  return first===undefined ? undefined : new Date(first).toISOString();
}
