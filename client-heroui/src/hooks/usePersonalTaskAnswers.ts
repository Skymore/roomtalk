import {useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
  readPersonalAgentTaskAnswers, type PersonalAgentAnswerPage, type PersonalAgentSavedAnswer, type PersonalAgentTaskDetail,
} from '../utils/personalAgent';

// The task snapshot and the answer page can be read on either side of a new reply.
type Loaded = PersonalAgentAnswerPage & {snapshotCount:number};

export function usePersonalTaskAnswers(clientId:string, roomId:string, task:PersonalAgentTaskDetail|undefined, clearUnavailable:(failure:unknown)=>boolean) {
  const [page,setPage]=useState<Loaded>();
  const [open,setOpen]=useState(false);
  const [older,setOlder]=useState(false);
  const [failed,setFailed]=useState(false);
  const summary=useRef<HTMLElement>(null);
  const button=useRef<HTMLButtonElement>(null);
  const errorId=useId();

  const count=task?.savedAnswerCount;
  const requests=task?.requests;
  // A mixed window has no usable answer cursor. Only seed a complete list.
  const complete=useMemo(()=>{
    if (!requests) return;
    const answers=requests.flatMap(({id,question,answeredAt,answer})=>
      answeredAt && answer ? [{id,question,answeredAt,answer}] : []);
    if (count===undefined || count===answers.length) {
      return {answers,total:answers.length,snapshotCount:answers.length,hasMore:false};
    }
  },[requests,count]);
  useLayoutEffect(()=>{
    if (requests && !complete) return;
    if (!requests) setOpen(false);
    setPage(complete);
    setOlder(false);
    setFailed(false);
  },[requests,complete]);

  const stale=count!==undefined && page?.snapshotCount!==count && page?.total!==count;
  const busy=open && !complete && !failed && (older || stale);
  const snapshotCount=older ? page?.snapshotCount : count;
  useLayoutEffect(()=>{
    if (!busy || !snapshotCount) return;
    let active=true;
    const read=async()=>{
      // Finish a requested older page first, even when a focus refresh also
      // discovers a new head. Only a head read advances the known total.
      if (older && page) {
        const next=await readPersonalAgentTaskAnswers(clientId,roomId,page.answers.at(-1)?.id);
        return {...page,answers:[...page.answers,...next.answers],hasMore:next.hasMore};
      }
      const answers:PersonalAgentSavedAnswer[]=[];
      let next=await readPersonalAgentTaskAnswers(clientId,roomId);
      const total=next.total;
      const previous=page?.answers.length && page.total<=total ? page : undefined;
      const known=new Map(previous?.answers.map(({id},index)=>[id,index]));
      // Join the newest pages to the rows already read, including after
      // several pages of replies arrived while the device was asleep.
      while (active) {
        answers.push(...next.answers);
        if (!previous || !next.hasMore) return {answers,total,snapshotCount,hasMore:next.hasMore};
        const last=answers[answers.length-1].id;
        const match=known.get(last);
        if (match!==undefined && answers.length-match-1===total-previous.total) {
          answers.push(...previous.answers.slice(match+1));
          return {answers,total,snapshotCount,hasMore:previous.hasMore};
        }
        next=await readPersonalAgentTaskAnswers(clientId,roomId,last);
      }
    };
    void read().then(result=>{
      if (!active || !result) return;
      if (!result.hasMore && button.current===document.activeElement) summary.current?.focus({preventScroll:true});
      setPage(result);
      setOlder(false);
    }).catch(failure=>{
      if (!active || clearUnavailable(failure)) return;
      if (failure?.status===409 && page) {
        setPage(undefined);
        setOlder(false);
      } else setFailed(true);
    });
    return ()=>{active=false;};
  },[busy,clientId,roomId,snapshotCount,older,page,clearUnavailable]);

  return {summary,button,errorId,setOpen,busy,failed,answers:page?.answers ?? [],
    total:stale ? count : page?.total ?? 0,hasMore:page?.hasMore,
    load:()=>{if (failed) setFailed(false);else if (!busy) setOlder(true);}};
}
