import {localDateTime} from './personalAgentDateTime';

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
