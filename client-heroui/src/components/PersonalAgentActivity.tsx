/*
MIT License

Copyright (c) 2026 OpenMuse contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Ported from OpenMuse TaskCard and AgentActivityScreen in agent-ui.tsx (73a7149).
*/
import React from 'react';
import {ChevronRight,CircleAlert,CircleCheck,ListChecks,MessageSquareMore,ShieldCheck} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import type {Room} from '../utils/types';
import {formatGoalRunTime,type GoalRuns} from '../utils/personalGoalTime';
import {PersonalAgentGoogleActivity} from './PersonalAgentGoogleActivity';
export const personalTaskStatusKey=(room:Room, executing=room.personalAgentActionExecuting)=>{
  switch (room.personalAgentTaskStatus) {
    case 'scheduled': return 'personalWatchActive';
    case 'paused': return 'personalAgentPaused';
    case 'queued': return 'personalTaskQueued';
    case 'waiting_input': return 'personalTaskWaitingInput';
    case 'waiting_review': return executing ? 'personalGoogleAction_executing' : 'personalGoogleNeedsReview';
    case 'complete': return 'personalTaskSucceeded';
    case 'cancelled': return 'personalAgentStopped';
    case 'error': return 'personalAgentTaskFailed';
    default: return 'personalAgentWorking';
  }
};
const active=(room:Room)=>!['complete','error','cancelled'].includes(room.personalAgentTaskStatus || 'queued');
export const PersonalAgentTaskCard:React.FC<{room:Room;goalRuns?:GoalRuns;compact?:boolean;pausing?:boolean;onOpen:()=>void}>=({room,goalRuns,compact,pausing,onOpen})=>{
  const {t,i18n}=useTranslation();
  const statusId=React.useId();
  const run=goalRuns?.get(room.id);
  const plan=room.personalAgentTaskPlan || [],done=plan.filter(step=>step.status==='completed').length;
  const status=room.personalAgentTaskStatus;
  const needsReview=status==='waiting_review' && !room.personalAgentActionExecuting;
  const waiting=needsReview || status==='waiting_input';
  const StatusIcon=needsReview?ShieldCheck:status==='waiting_input'?MessageSquareMore:
    status==='error'?CircleAlert:status==='complete'?CircleCheck:ListChecks;
  const statusClass=status==='error'?'font-medium text-danger':waiting?'font-medium text-secondary':'text-default-500';
  return <button type="button" aria-label={t('personalTaskOpen',{title:room.name})} aria-describedby={statusId}
    data-testid="personal-activity-room" data-room-id={room.id} onClick={onOpen}
    className={`flex min-h-11 w-full items-start gap-3 py-3 text-left text-sm [overflow-wrap:anywhere] hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary ${compact?'rounded-lg bg-content2 px-3':'px-1'}`}>
    <StatusIcon size={18} aria-hidden="true" className={`mt-0.5 shrink-0 ${statusClass}`}/>
    <span className="min-w-0 flex-1">
      <span className="block font-medium">{room.name}</span>
      <span id={statusId} className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs">
        <span className={statusClass}>{t(pausing?'personalTaskPausing':personalTaskStatusKey(room))}{plan.length>0 && ` · ${t('personalTaskStepProgress',{done,total:plan.length})}`}</span>
        {run && <span className="text-default-600">{t('personalRunCreated')}{' '}
          <time dateTime={run.createdAt}>{formatGoalRunTime(run.createdAt,i18n.language,run.timeZone)}</time>
        </span>}
      </span>
      {plan.length>0 && <span className="mt-2 block h-1 overflow-hidden rounded-full bg-default-200" aria-hidden="true">
        <span className="block h-full bg-secondary" style={{width:`${Math.round(done/plan.length*100)}%`}}/>
      </span>}
      {room.personalAgentTaskSummary && <span className={`mt-2 whitespace-pre-wrap text-default-600 ${compact?'line-clamp-2':'line-clamp-4'}`}>
        {status==='error' && room.personalAgentTaskSummary==='Response interrupted.' ? t('personalTaskInterrupted') : room.personalAgentTaskSummary}
      </span>}
    </span>
    <ChevronRight size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-default-500"/>
  </button>;
};
export const PersonalAgentActivity:React.FC<{clientId:string;rooms:Room[];goalRuns?:GoalRuns;onTask:(id:string)=>void}>=({clientId,rooms,goalRuns,onTask})=>{
  const {t}=useTranslation(),[filter,setFilter]=React.useState<'all'|'active'|'finished'>('all');
  const tasks=rooms.filter(room=>room.personalAgentTaskKind || room.personalAgentGoalId);
  const visible=tasks.filter(room=>filter==='all' || (filter==='active'?active(room):!active(room)))
    .sort((a,b)=>(b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  return <section>
    {tasks.length>0 && <div className="flex flex-wrap gap-x-4 border-b border-divider">
      {(['all','active','finished'] as const).map(value=><button key={value} type="button" aria-pressed={filter===value}
        onClick={()=>setFilter(value)} className="min-h-11 border-b-2 border-transparent px-1 text-sm text-default-600 hover:text-foreground aria-pressed:border-secondary aria-pressed:font-semibold aria-pressed:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary">
        {t(`personalTaskFilter_${value}`)}
      </button>)}
    </div>}
    {tasks.length===0 ? <p className="hidden py-4 text-sm text-default-500 only:block">{t('personalTaskActivityEmpty')}</p> : <div className="divide-y divide-divider">
      {visible.map(room=><PersonalAgentTaskCard key={room.id} room={room} goalRuns={goalRuns} onOpen={()=>onTask(room.id)}/>)}
      {!visible.length && <p className="py-4 text-sm text-default-500">{t('personalTaskFilterEmpty')}</p>}
    </div>}
    <PersonalAgentGoogleActivity key={clientId} clientId={clientId}/>
  </section>;
};
