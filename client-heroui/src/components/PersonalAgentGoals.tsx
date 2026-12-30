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

Ported from OpenMuse GoalsScreen, GoalForm and GoalCard in agent-ui.tsx (73a7149).
*/
import React from 'react';
import {Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalHeader,Textarea} from '@heroui/react';
import {CalendarClock,ChevronRight,CircleCheck,CirclePause,Heart,LoaderCircle,Target,Users,Wallet} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {useInertOnExit} from '../hooks/useInertOnExit';
import {HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} from '../utils/accessibility';
import {createPersonalAgentGoal,updatePersonalAgentGoal,cancelPersonalAgentGoal,deletePersonalAgentGoal,delegatePersonalAgentTask,answerPersonalAgentTaskInput,type PersonalAgentGoal} from '../utils/personalAgent';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
import {goalScheduleDraft,goalScheduleInput,PersonalGoalScheduleFields} from './PersonalGoalScheduleFields';
import {personalTaskStatusKey} from './PersonalAgentActivity';
import {formatGoalRunTime} from '../utils/personalGoalTime';
import type {Room} from '../utils/types';
interface PersonalAgentGoalsProps {
  clientId:string;goals:PersonalAgentGoal[];rooms:Room[];isConnected:boolean;
  onRoomSelect:(room:Room)=>void;onGoalsChange:(goal:PersonalAgentGoal,action?:'create'|'delete')=>void;
  onRefresh:()=>void;
  showSuccess:(message:string)=>void;showError:(message:string)=>void;
}
type GoalAction='create'|'confirm'|'schedule'|'complete'|'plan'|`milestone:${string}`;
const categories=[
  {name:'Health',icon:Heart},{name:'Relationships',icon:Users},
  {name:'Finances',icon:Wallet},{name:'Something else',icon:Target},
];
const rowClass='flex min-h-11 w-full items-center gap-2 px-1 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary';
const status=(goal:PersonalAgentGoal)=>goal.completedAt?'personalAgentGoalCompleted':goal.enabled?'personalGoalActive':'personalAgentPaused';

function GoalSchedule({goal,detail=false}:{goal:PersonalAgentGoal;detail?:boolean}) {
  const {t,i18n}=useTranslation();
  const {schedule,timezone,time,weekday,enabled,completedAt,nextRunAt}=goal;
  const once=schedule==='once'?goal.runAt:undefined;
  const language=i18n.language;
  // January 1, 2023 was a Sunday. The weekday is a calendar choice, not an instant.
  const day=schedule==='weekly' && weekday!==undefined
    ? new Date(Date.UTC(2023,0,1+weekday)).toLocaleDateString(language,{weekday:language.startsWith('zh')?'short':'long',timeZone:'UTC'})
    : undefined;
  const now=Date.now();
  const zoneName=timezone==='UTC' ? timezone : new Intl.DateTimeFormat(language,{
    timeZone:timezone,timeZoneName:'longGeneric',
  }).formatToParts(new Date(once ?? nextRunAt ?? now))
    .find(part=>part.type==='timeZoneName')?.value;
  const date=(value:string)=>{
    const instant=new Date(value);
    // The generic name stays the same for both occurrences of a repeated hour.
    return instant.toLocaleString(language,{
      timeZone:timezone,year:'numeric',month:'short',day:'numeric',hourCycle:'h23',
      hour:'2-digit',minute:'2-digit',second:instant.getUTCSeconds()?'2-digit':undefined,
      timeZoneName:once && timezone!=='UTC' && !zoneName?.startsWith('GMT')?'shortOffset':undefined,
    });
  };
  const next=enabled && !completedAt && nextRunAt && Date.parse(nextRunAt)>now?nextRunAt:undefined;
  const sameSlot=once && next && Date.parse(once)===Date.parse(next);
  let notice;
  if (completedAt || !enabled) {
    notice=t(status(goal));
    if (!completedAt && once && Date.parse(once)<=now) notice+=' · '+t('personalGoalNeedsReschedule');
  } else if (!next) {
    notice=t(nextRunAt?'personalGoalAwaitingRun':'personalGoalNoNextRun');
  }
  const summary=<>
    {day ? t('personalGoalWeeklyOn',{day}) : t(`personalAgentSchedule_${schedule}`)}{' '}
    {once ? <time dateTime={once}>{date(once)}</time> : time}
    {' '}<span className="ms-1 inline-block max-w-full" title={timezone}>{zoneName}</span>
  </>;
  if (!detail) return <>{summary}{notice && <span className="block">{notice}</span>}</>;
  return <>
    <span className="block">{summary}</span>
    {notice || (next && !sameSlot && <time dateTime={next}>{t('personalAgentNextRun',{date:date(next)})}</time>)}
  </>;
}

export const PersonalAgentGoals:React.FC<PersonalAgentGoalsProps>=({clientId,goals,rooms,onGoalsChange,onRefresh,showSuccess,showError})=>{
  const {t,i18n}=useTranslation();
  const scheduleId=React.useId();
  const [category,setCategory]=React.useState<string>();
  const [selected,setSelected]=React.useState<string>();
  const createDialog=useInertOnExit(Boolean(category));
  const list=React.useRef<HTMLElement>(null);
  const createHeading=React.useRef<HTMLHeadingElement>(null);
  const trigger=React.useRef<{row:HTMLButtonElement;id:string;index:number}>();
  const [confirmation,setConfirmation]=React.useState<{action:'cancel'|'delete';goal:PersonalAgentGoal}>();
  const [editing,setEditing]=React.useState<{base:PersonalAgentGoal;conflict?:boolean}>();
  const [draft,setDraft]=React.useState(()=>goalScheduleDraft());
  const scheduleButton=React.useRef<HTMLButtonElement>(null);
  const scheduleSummary=React.useRef<HTMLParagraphElement>(null);
  const scheduleForm=React.useRef<HTMLFormElement>(null);
  const wasEditing=React.useRef(false);
  const [task,setTask]=React.useState<{roomId:string;goalId:string}>();
  const [title,setTitle]=React.useState('');
  const [description,setDescription]=React.useState('');
  const [milestones,setMilestones]=React.useState('');
  const [pending,setPending]=React.useState<GoalAction>();
  const busy=!!pending;
  const [error,setError]=React.useState('');
  const goal=goals.find(item=>item.id===selected);
  const detailDialog=useInertOnExit(Boolean(goal));
  const taskGoal=task && goals.find(item=>item.id===task.goalId);
  const runTimeZone=goal?.schedule==='manual'?undefined:goal?.timezone;
  const stale=editing && (editing.conflict || editing.base.updatedAt!==goal?.updatedAt);
  const changed=confirmation && confirmation.goal.updatedAt!==goal?.updatedAt;
  React.useLayoutEffect(()=>{
    if (selected && !goal) {
      setSelected(undefined);
      setEditing(undefined);
      setConfirmation(undefined);
    }
  },[goal,selected]);
  // The title detaches with the dialog, including when animations are disabled.
  const onTitleRef=React.useCallback((title:HTMLSpanElement|null)=>{
    const source=trigger.current;
    if (title || !source) return;
    requestAnimationFrame(()=>{
      if (source!==trigger.current || source.row.isConnected || document.activeElement!==document.body) return;
      const rows=list.current?.querySelectorAll<HTMLButtonElement>(':scope > button');
      const history=list.current?.querySelector('summary');
      const completed=source.index<0 || Array.from(list.current?.querySelectorAll('details button')??[])
        .some(row=>row.getAttribute('data-goal-id')===source.id);
      const nearby=rows?.[source.index] ?? rows?.[rows.length-1];
      const destination=completed ? history??nearby : nearby??history;
      (destination??createHeading.current)?.focus();
    });
  },[]);
  React.useLayoutEffect(()=>{
    const active=document.activeElement;
    const lostFocus=active===document.body || active?.matches(':disabled');
    if (stale || changed) {
      if (lostFocus) detailDialog.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
    } else if (editing) scheduleForm.current?.querySelector('select')?.focus();
    else if (wasEditing.current && lostFocus) (scheduleButton.current ?? scheduleSummary.current)?.focus();
    wasEditing.current=!!editing;
  },[editing,stale,changed,detailDialog]);
  const enable=editing && !editing.base.enabled && draft.schedule!=='manual';
  const activeGoals=goals.filter(item=>!item.completedAt);
  const completedGoals=goals.filter(item=>item.completedAt);
  // A loading HeroUI button becomes disabled and drops keyboard focus outside
  // the modal. Keep the active control focusable and guard its submission here.
  const spinner=<LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin"/>;
  const progress=(action:GoalAction,disabled=false)=>({
    isDisabled:disabled || (busy && pending!==action),
    'aria-disabled':pending===action || undefined,
    'aria-busy':pending===action || undefined,
    startContent:pending===action ? spinner : undefined,
  });
  async function act(name:GoalAction,action:(active:()=>boolean)=>Promise<void>) {
    const panel=name==='create'?createDialog.current:detailDialog.current;
    const active=()=>!!panel?.isConnected && !panel.inert && (name==='create' || trigger.current?.id===goal?.id);
    if (busy || !active()) return;
    setPending(name);
    setError('');
    try {
      await action(active);
    } catch (failure) {
      if (!active()) return;
      if (goal && [404,409].includes((failure as {status?:number})?.status ?? 0)) {
        setConfirmation(undefined);
        if (editing) setEditing({...editing,conflict:true});
        onRefresh();
        if (editing) return;
        setError(t('personalGoalChanged'));
        showError(t('personalGoalChanged'));
      } else setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setPending(undefined); }
  }
  const update=(name:GoalAction,body:Parameters<typeof updatePersonalAgentGoal>[2])=>act(name,async active=>{
    if(!goal)return;
    const saved=await updatePersonalAgentGoal(clientId,goal.id,body,goal.updatedAt);
    if (!active()) return;
    onGoalsChange(saved.goal);
    if(saved.goal.completedAt && !goal.completedAt)setSelected(undefined);
  });
  const fields=<PersonalGoalScheduleFields draft={draft} goal={editing?.base} onChange={value=>{setDraft(value);setError('');}}/>;
  const saveSchedule=()=>act('schedule',async active=>{
    if (!editing || stale) return;
    const {base}=editing;
    const result=goalScheduleInput(draft,base);
    if ('error' in result) return setError(t(result.error));
    const input=result.fields;
    if (base.schedule==='once' && input.schedule==='once' && base.enabled && !base.nextRunAt
      && Date.parse(base.runAt!)===Date.parse(input.runAt!)) {
      return setError(t('personalGoalSelectNewSlot'));
    }
    // Stopping a schedule leaves existing work alone. Pausing the goal would interrupt it.
    const body=input.schedule==='manual' ? {schedule:input.schedule} : enable ? {...input,enabled:true} : input;
    const saved=await updatePersonalAgentGoal(clientId,base.id,body,base.updatedAt);
    if (!active()) return;
    onGoalsChange(saved.goal);
    setEditing(undefined);
  });
  const confirm = (action:'cancel'|'delete') => {
    if (!goal || busy) return;
    setError('');
    setConfirmation({action,goal});
  };
  const submitConfirmation = () => act('confirm',async active => {
    if (!confirmation || changed) return;
    const {action,goal:target} = confirmation;
    if (action === 'delete') {
      await deletePersonalAgentGoal(clientId,target.id,target.updatedAt);
      if (!active()) return;
      onGoalsChange(target,'delete');
      setSelected(undefined);
      showSuccess(t('personalGoalDeleted'));
    } else {
      const saved = await cancelPersonalAgentGoal(clientId,target.id,target.updatedAt);
      if (!active()) return;
      onGoalsChange(saved.goal);
      showSuccess(t('personalAgentCancellationRequested'));
    }
    setConfirmation(undefined);
    onRefresh();
  });
  const renderGoal=(goal:PersonalAgentGoal)=>{
    const GoalIcon=goal.completedAt?CircleCheck:!goal.enabled?CirclePause:categories.find(item=>item.name===goal.category)?.icon ?? Target;
    const descriptionId=goal.schedule==='manual'?undefined:`${scheduleId}-${goal.id}`;
    return <button key={goal.id} data-goal-id={goal.id} type="button" className={rowClass} aria-label={t('personalGoalOpen',{title:goal.title})}
      aria-describedby={descriptionId}
      onClick={event=>{
        trigger.current={row:event.currentTarget,id:goal.id,index:activeGoals.indexOf(goal)};
        setSelected(goal.id);setConfirmation(undefined);setEditing(undefined);setError('');
      }}>
      <GoalIcon size={18} className="shrink-0 text-default-600" aria-hidden="true"/>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium">{goal.title}</span>
        {descriptionId ? <span id={descriptionId} className="mt-0.5 block text-sm text-default-600"><GoalSchedule goal={goal}/></span>
          : !goal.completedAt && <span className="mt-0.5 line-clamp-2 text-sm text-default-500">{goal.prompt || t(status(goal))}</span>}
      </span>
      <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden="true"/>
    </button>;
  };

  return <>
    {goals.length>0 && <section ref={list} className="divide-y divide-divider border-t border-divider pt-1" aria-label={t('personalAgentGoals')}>
      {activeGoals.map(renderGoal)}
      {completedGoals.length>0 && <details data-testid="personal-completed-goals">
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-default-600 focus-visible:outline-secondary">
          {t('personalAgentGoalCompleted')} ({completedGoals.length})
        </summary>
        <div className="divide-y divide-divider">{completedGoals.map(renderGoal)}</div>
      </details>}
    </section>}
    <section className="border-t border-divider pt-4">
      <h3 ref={createHeading} tabIndex={-1} className="mb-1 text-base font-semibold">{t('personalGoalCreate')}</h3>
      <div className="grid grid-cols-2 gap-x-2 sm:grid-cols-4">
        {categories.map(({name,icon:CategoryIcon})=>{
          const label=t(`personalGoalCategory_${name}`);
          return <button key={name} type="button" className={`${rowClass} rounded-lg`}
            aria-label={t('personalGoalCreateCategory',{category:label})}
            onClick={()=>{setCategory(name);setTitle('');setDescription('');setMilestones('');setDraft(goalScheduleDraft());setError('');}}>
            <CategoryIcon size={19} aria-hidden="true" className="shrink-0 text-secondary"/>
            <span className="min-w-0">{label}</span>
          </button>;
        })}
      </div>
    </section>
    <Modal ref={createDialog} isOpen={Boolean(category)} onClose={()=>setCategory(undefined)} isDismissable={!busy} hideCloseButton={busy} isKeyboardDismissDisabled={busy} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [&_button]:min-h-11 [&_button]:rounded-lg"><ModalHeader className="pr-10 text-base">{t('personalGoalCreate')}</ModalHeader><ModalBody className="pb-6"><form className="flex min-w-0 flex-col gap-4" onSubmit={event=>{event.preventDefault();void act('create',async()=>{
      if (!title.trim()) return;
      const result=goalScheduleInput(draft);
      if ('error' in result) return setError(t(result.error));
      const saved=await createPersonalAgentGoal(clientId,{title:title.trim(),prompt:description,category,...result.fields,
        milestones:milestones.split('\n').map(line=>line.trim()).filter(Boolean).map(title=>({id:crypto.randomUUID(),title,done:false}))});
      onGoalsChange(saved.goal,'create');
      setCategory(undefined);
    });}}>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
      <Input variant="bordered" labelPlacement="outside" label={t('personalGoalYourGoal')} aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} placeholder={t('personalGoalExample')} value={title} onValueChange={setTitle} maxLength={160}/>
      <Textarea variant="bordered" minRows={2} labelPlacement="outside" label={t('personalGoalSuccess')} aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} value={description} onValueChange={setDescription} maxLength={4000}/>
      <Textarea variant="bordered" minRows={2} labelPlacement="outside" label={t('personalGoalMilestoneLines')} aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} value={milestones} onValueChange={setMilestones}/>
      {fields}
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <Button type="submit" color="secondary" {...progress('create',!title.trim())}>{t('personalGoalCreateButton')}</Button>
    </form></ModalBody></ModalContent></Modal>
    <Modal ref={detailDialog} isOpen={Boolean(goal)} onClose={()=>{setSelected(undefined);setConfirmation(undefined);setEditing(undefined);}} isDismissable={!busy} hideCloseButton={busy} isKeyboardDismissDisabled={busy}>
      <ModalContent className="personal-agent-theme max-h-[90dvh] overflow-y-auto rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg">
        <ModalHeader className="pr-10 text-base"><span ref={onTitleRef}>{confirmation ? t(confirmation.action==='delete'?'personalGoalDelete':'personalAgentCancelWork') : goal?.title}</span></ModalHeader>
        <ModalBody className="pb-6">{confirmation ? <div className="space-y-4" data-testid="personal-goal-confirmation">
          <h3 className="font-semibold">{confirmation.goal.title}</h3>
          <p className="text-sm">{t(confirmation.action==='delete'?'personalGoalDeleteHint':'personalGoalCancelHint')}</p>
          <p className="text-sm text-default-500">{t('personalGoalExternalHint')}</p>
          {(changed || error) && <p role="alert" tabIndex={-1} className="text-sm text-danger">{changed ? t('personalGoalChanged') : error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button autoFocus size="sm" variant="light" isDisabled={busy} onPress={()=>{setConfirmation(undefined);setError('');}}>{t('personalGoalBack')}</Button>
            <Button size="sm" color="danger" {...progress('confirm',changed)} onPress={()=>void submitConfirmation()}>
              {t(confirmation.action==='delete'?'personalGoalConfirmDelete':'personalGoalConfirmCancel')}
            </Button>
          </div>
        </div> : editing ? <form ref={scheduleForm} className="min-w-0 space-y-4" onSubmit={event=>{event.preventDefault();void saveSchedule();}}>
          <fieldset disabled={busy || stale} className="min-w-0">{fields}</fieldset>
          {(stale || error) && <p role="alert" tabIndex={-1} className="text-sm text-danger">{stale?t('personalGoalScheduleChanged'):error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="light" isDisabled={busy} onPress={()=>{setEditing(undefined);setError('');}}>{t('cancel')}</Button>
            <Button type="submit" color="secondary" {...progress('schedule',stale)}>{t(enable?'personalGoalSaveAndEnable':'save')}</Button>
          </div>
        </form> : goal && <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p ref={scheduleSummary} tabIndex={-1} className="min-w-0 text-sm font-medium text-default-600">{goal.schedule==='manual'?t(status(goal)):<GoalSchedule goal={goal} detail/>}</p>
        {!goal.completedAt && <Button ref={scheduleButton} size="sm" variant="light" color="secondary" className="px-1" isDisabled={busy}
          startContent={<CalendarClock size={16} aria-hidden="true"/>}
          onPress={()=>{setEditing({base:goal});setDraft(goalScheduleDraft(goal));setError('');}}>{t('personalGoalEditSchedule')}</Button>}
      </div>
      {goal.prompt && <p className="whitespace-pre-wrap text-sm">{goal.prompt}</p>}
      {Boolean(goal.milestones?.length) && <p className="text-xs text-default-500">{t('personalGoalProgress',{done:goal.milestones!.filter(item=>item.done).length,total:goal.milestones!.length})}</p>}
      {goal.milestones?.map(milestone=>{
        const action=`milestone:${milestone.id}` as const;
        const saving=pending===action;
        return <Checkbox key={milestone.id} className="flex" classNames={{label:'flex items-center gap-1'}} isReadOnly={saving} aria-busy={saving || undefined}
          isDisabled={Boolean(goal.completedAt) || (busy && !saving)} isSelected={milestone.done}
          onValueChange={done=>void update(action,{milestones:goal.milestones!.map(item=>item.id===milestone.id?{...item,done}:item)})}>
          {milestone.title}{saving && spinner}
        </Checkbox>;
      })}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!goal.completedAt && <div className="flex flex-wrap gap-2">
        {(goal.enabled || goal.schedule!=='once') && <Button size="sm" {...progress('schedule')} onPress={()=>void update('schedule',{enabled:!goal.enabled,completed:false})}>{t(goal.enabled?'personalAgentPause':'personalAgentResume')}</Button>}
        <Button size="sm" {...progress('complete')} onPress={()=>void update('complete',{completed:true})}>{t('personalAgentCompleteGoal')}</Button>
        <Button size="sm" color="secondary" {...progress('plan')} onPress={()=>void act('plan',async active=>{
          const taskTitle=`Plan: ${goal.title}`;
          const saved=await delegatePersonalAgentTask(clientId,{kind:'plan',title:taskTitle.length<=160?taskTitle:goal.title,prompt:`Create a practical plan for this goal: ${goal.title}. ${goal.prompt}`,goalId:goal.id,expectedGoalUpdatedAt:goal.updatedAt,input:{}});
          if (!active()) return;
          setSelected(undefined);
          setTask({roomId:saved.room.id,goalId:goal.id});
          onRefresh();
        })}>{t('personalGoalPlan')}</Button>
      </div>}
      <div className="flex flex-wrap items-center gap-1 border-t border-divider pt-2">
        {!goal.completedAt && <Button size="sm" variant="light" isDisabled={busy} onPress={()=>confirm('cancel')}>{t('personalAgentCancelWork')}</Button>}
        <Button size="sm" variant="light" color="danger" isDisabled={busy} onPress={()=>confirm('delete')}>{t('personalGoalDelete')}</Button>
      </div>
      <div className="divide-y divide-divider empty:hidden">
        {rooms.filter(room=>room.personalAgentGoalId===goal.id).map(room=>{
          const hasTime=Number.isFinite(Date.parse(room.createdAt));
          const showName=!hasTime || room.name!==goal.title;
          return <button key={room.id} type="button" disabled={busy} className={rowClass}
            onClick={()=>{setSelected(undefined);setTask({roomId:room.id,goalId:goal.id});}}>
            <span className="min-w-0 flex-1">
              {showName && <span className="block font-medium">{room.name}</span>}
              <span className="flex flex-wrap items-baseline gap-x-2">
                {hasTime && <time dateTime={room.createdAt} className={showName?'text-xs text-default-600':'font-medium'}>{formatGoalRunTime(room.createdAt,i18n.language,runTimeZone)}</time>}
                {room.personalAgentTaskStatus && <span className={room.personalAgentTaskStatus==='error'?'text-xs text-danger':'text-xs text-default-600'}>
                  {t(personalTaskStatusKey(room))}
                </span>}
              </span>
            </span>
            <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden="true"/>
          </button>;
        })}
      </div>
    </div>}</ModalBody></ModalContent></Modal>
    {task && <PersonalAgentTaskDetailView clientId={clientId} roomId={task.roomId} isOpen
      goalTimeZone={taskGoal?.schedule==='manual'?undefined:taskGoal?.timezone}
      onClose={()=>setTask(undefined)} onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,task.roomId,request.id,answer);}}/>}
  </>;
};
