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

Ported from OpenMuse TaskDetail in agent-ui.tsx (73a7149).
*/
import React from 'react';
import {Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalHeader,Spinner,Textarea} from '@heroui/react';
import {Icon} from '@iconify/react';
import {useTranslation} from 'react-i18next';
import {controlPersonalAgentTask,readPersonalAgentTask,type PersonalAgentInputRequest,type PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentGoogleReview} from './PersonalAgentGoogleReview';
import {personalTaskStatusKey} from './PersonalAgentActivity';
import type {PersonalGoogleAction} from '../utils/personalAgent';
import {PersonalAgentTaskArtifacts} from './PersonalAgentTaskArtifacts';
import {MarkdownContent} from './MarkdownContent';
import {readPersonalInlineSteps} from '../utils/personalToolSteps';
import {z} from 'openmuse-zod';
import type {RoomAgentTurn} from '../utils/types';
interface SubmitInput { (request:PersonalAgentInputRequest,answer:NonNullable<PersonalAgentInputRequest['answer']>):Promise<void> }
const InputRequest:React.FC<{request:PersonalAgentInputRequest;onSubmit:SubmitInput;disabled?:boolean}> = ({request,onSubmit,disabled}) => {
  const {t}=useTranslation(),[values,setValues]=React.useState<Record<string,string|boolean>>(()=>Object.fromEntries(request.fields.map(field=>[field.name,field.type === 'checkbox' ? false : '']))),[text,setText]=React.useState(''),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('');
  return <form className="space-y-3 rounded-2xl bg-secondary/10 p-4 [overflow-wrap:anywhere]" onSubmit={event=>{event.preventDefault();if(busy||disabled)return;setBusy(true);setError('');void onSubmit(request,{text,fields:values}).catch(failure=>setError(failure.message)).finally(()=>setBusy(false));}}>
    <h3 className="text-sm font-semibold">{request.question}</h3>
    {request.fields.map(function(field){if(field.type==='checkbox') { return <Checkbox key={field.name} isSelected={values[field.name] === true} onValueChange={value=>setValues(previous=>({...previous,[field.name]:value}))}>{field.name}</Checkbox>;
      }
      return <Input variant="bordered" labelPlacement="outside" key={field.name} label={field.name} isRequired value={String(values[field.name] ?? '')} onValueChange={value=>setValues(previous=>({...previous,[field.name]:value}))} />;})}
    {!request.fields.length && <Textarea variant="bordered" labelPlacement="outside" label={t('personalTaskAnswer')} value={text} onValueChange={setText} isRequired />}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <Button type="submit" color="secondary" size="sm" isDisabled={disabled} isLoading={busy}>{t('personalTaskContinue')}</Button>
  </form>;
};
const turnStatus=(turn:RoomAgentTurn) => turn.status==='running' ? 'personalAgentWorking' : turn.status==='complete' ? 'personalTaskSucceeded' : turn.status==='cancelled' ? 'personalAgentStopped' : 'personalAgentTaskFailed';

function ActionReceipt({action, onReview, checkAccount}: {
  action: PersonalGoogleAction;
  onReview?: (action: PersonalGoogleAction) => void;
  checkAccount: boolean;
}) {
  const {t} = useTranslation();
  const pending = action.status === 'awaiting_review';
  const expired = pending && Date.parse(action.expiresAt) <= Date.now();
  const reviewable = pending && !expired && onReview;
  const status = expired ? 'expired' : action.status;
  const check = status === 'outcome_unknown' || (checkAccount && status === 'succeeded');
  return <article data-testid="personal-action-receipt" className={`space-y-2 rounded-2xl p-4 text-sm ${reviewable ? 'bg-warning/10' : 'bg-content2'}`}>
    <h4 className="font-semibold">{action.title}</h4>
    <p className="text-xs text-default-500">{action.account} · <time dateTime={action.updatedAt}>{new Date(action.updatedAt).toLocaleString()}</time></p>
    <p>{t(`personalGoogleAction_${status}`)}</p>
    {action.result && <p className="whitespace-pre-wrap">{action.result}</p>}
    {action.error && <p className="whitespace-pre-wrap text-danger">{action.error}</p>}
    {check && <p className="font-medium">{t(action.kind==='email.send'?'personalTaskCheckSent':'personalTaskCheckCalendar')}</p>}
    {reviewable && <>
      <p className="text-default-500">{t('personalTaskReviewHint')}</p>
      <Button color="secondary" size="sm" onPress={()=>onReview(action)}>{t('personalTaskReviewAction')}</Button>
    </>}
  </article>;
}
const searchEvidenceSchema=z.object({results:z.array(z.object({url:z.url({protocol:/^https?$/}),title:z.string().nullish(),excerpts:z.array(z.string()).optional()}))});
interface TaskDetailProps {
  clientId: string;
  roomId: string;
  requestId?: string;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: SubmitInput;
}

export function PersonalAgentTaskDetailView(props: TaskDetailProps) {
  if (!props.isOpen) return null;
  return <TaskDetail key={JSON.stringify([props.clientId, props.roomId, props.requestId])} {...props} />;
}

function TaskDetail({ clientId, roomId, requestId, onClose, onSubmit }: TaskDetailProps) {
  const {t}=useTranslation(),[detail,setDetail]=React.useState<PersonalAgentTaskDetail>(),[error,setError]=React.useState('');
  const [review,setReview]=React.useState<PersonalGoogleAction>();
  const [busy,setBusy]=React.useState(false);
  const [olderMessages,setOlderMessages]=React.useState<PersonalAgentTaskDetail['messages']>([]);
  const [hasMoreOlder,setHasMoreOlder]=React.useState<boolean>();
  const [loadingMore,setLoadingMore]=React.useState(false);
  const readVersion = React.useRef(0);
  const reading = React.useRef(false);
  const [readError, setReadError] = React.useState('');
  const [checking, setChecking] = React.useState(false);
  const load = React.useCallback(async () => {
    const version = ++readVersion.current;
    reading.current = true;
    try {
      const value = await readPersonalAgentTask(clientId, roomId, undefined, requestId);
      if (version !== readVersion.current) return;
      setDetail(value);
      setReadError('');
    } catch (failure) {
      if (version !== readVersion.current) return;
      const unavailable = [401,403,404].includes((failure as {status:number}).status);
      if (unavailable) setDetail(undefined);
      setReadError(unavailable ? 'personalPendingUnavailable' : requestId ? 'personalPendingLoadFailed' : 'personalAgentLoadFailed');
    } finally {
      if (version === readVersion.current) {
        reading.current = false;
        setChecking(false);
      }
    }
  }, [clientId, roomId, requestId]);

  React.useEffect(() => {
    void load();
    const refresh = () => {
      if (!document.hidden && !reading.current) void load();
    };
    const resume = () => {
      if (document.hidden) return;
      if (requestId) setChecking(true);
      void load();
    };
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    return () => {
      window.clearInterval(timer);
      readVersion.current += 1;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, [load, requestId]);

  const seen = new Set<string>();
  const messages = [...olderMessages, ...(detail?.messages || [])].filter(message => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
  const latestPlan=messages.filter(message=>message.toolName==='update_plan' && Array.isArray(message.toolArgs?.plan)).at(-1)?.toolArgs?.plan as {step:string;status:string}[]|undefined;
  const latestTurn=detail?.turns.at(-1);
  const actions = detail?.actions.filter(action => action.sourceRoomId === roomId) ?? [];
  const currentActions = actions.filter(action => action.sourceTurnId === latestTurn?.id);
  const previousActions = actions.filter(action => action.sourceTurnId !== latestTurn?.id && action.status !== 'awaiting_review');
  const finalMessage=messages.find(message=>message.id===latestTurn?.finalMessageId);
  const sourceMap=new Map<string,{url:string;title?:string|null;excerpt:string}>();
  for(const step of readPersonalInlineSteps(messages).filter(step=>step.kind==='search')){
    const parsed=searchEvidenceSchema.safeParse(step.result);
    if(parsed.success)for(const source of parsed.data.results){
      if(!sourceMap.has(source.url))sourceMap.set(source.url,{url:source.url,title:source.title,excerpt:(source.excerpts || []).join('\n').slice(0,500)});
    }
  }
  const sources=[...sourceMap.values()];
  const status=detail?.room.personalAgentTaskStatus;
  const executing = status === 'waiting_review' && currentActions.some(item => item.status === 'executing') &&
    !currentActions.some(item => item.status === 'awaiting_review');
  const taskStatusKey = executing ? 'personalGoogleAction_executing' : detail ? personalTaskStatusKey(detail.room) : '';
  const outcome=status==='complete' && latestTurn?.status==='complete'?finalMessage:undefined;
  const cancelled=status==='cancelled',paused=status==='paused';
  const act = async (action: 'pause' | 'resume' | 'retry' | 'cancel') => {
    if (busy || (action === 'retry' && !detail?.canRetry)) return;
    // A poll started before the action must not undo the control response.
    readVersion.current += 1;
    reading.current = true;
    setBusy(true);
    setError('');
    try {
      await controlPersonalAgentTask(clientId, roomId, action);
      await load();
    } catch (failure) {
      setError((failure as Error).message);
      reading.current = false;
    } finally {
      setBusy(false);
    }
  };
  const selected = requestId ? detail?.requests.find(item => item.id === requestId) : undefined;
  const activeTurn = latestTurn && (latestTurn.status === 'running' || latestTurn.status === 'complete' ||
    (latestTurn.status === 'cancelled' && detail?.room.personalAgentResumedTurnId === latestTurn.id));
  const canContinue = activeTurn && !detail?.room.personalAgentTaskControl && !paused && !cancelled && status !== 'error';
  const requests = detail?.requests.filter(request => !request.answeredAt && canContinue && request.turnId === latestTurn?.id &&
    (requestId ? request.id === requestId : status === 'waiting_input')) ?? [];
  const prompt = detail?.task?.prompt || messages.find(message => message.messageType === 'text' &&
    (!requestId || message.turnId === selected?.turnId))?.content;
  const answer: SubmitInput = async (request, value) => {
    await onSubmit(request, value);
    await load();
  };
  return <><Modal isOpen={!review} onClose={onClose} scrollBehavior="inside" size="3xl" classNames={{base:'max-h-[90dvh] bg-content1'}}><ModalContent className="personal-agent-theme"><ModalHeader className="[overflow-wrap:anywhere]">{detail?.room.name || t('personalTaskDetail')}</ModalHeader><ModalBody><div className="space-y-5 pb-6 [overflow-wrap:anywhere]">
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {readError && <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-danger">{t(readError)}</p><Button size="sm" onPress={()=>void load()}>{t('retry')}</Button></div>}
    {!detail && !readError && <Spinner size="sm" label={t('personalAgentLoading')}/>}
    {requestId && detail && !requests.length && <p role="status" className="text-sm">{t(selected?.answeredAt ? 'personalPendingAnswered' : 'personalPendingUnavailable')}</p>}
    {requestId && requests.map(request => <InputRequest key={request.id} request={request} disabled={checking || !!readError} onSubmit={answer}/>)}
    {detail && !status && <p className="text-sm text-default-500">{t('personalTaskActivityEmptyHint')}</p>}
    {detail && status && <><p className="text-xs text-default-500"><span>{t(taskStatusKey)}</span> · <time>{new Date(latestTurn?.updatedAt || detail.room.updatedAt || detail.room.createdAt).toLocaleString()}</time></p>{prompt && <p className="whitespace-pre-wrap text-sm">{prompt}</p>}
      {!requestId && <div className="flex flex-wrap gap-2">
        {['scheduled','queued','running','waiting_input','waiting_review'].includes(status) && <Button size="sm" variant="flat" isDisabled={busy} onPress={()=>act('pause')}>{t('personalAgentPause')}</Button>}
        {paused && <Button size="sm" variant="flat" isDisabled={busy} onPress={()=>act('resume')}>{t('personalAgentResume')}</Button>}
        {status==='error' && detail.canRetry && <Button size="sm" variant="flat" isDisabled={busy || !!readError} onPress={()=>act('retry')}>{t('personalTaskRetry')}</Button>}
        {!['complete','error','cancelled'].includes(status) && <Button size="sm" variant="light" color="danger" isDisabled={busy} onPress={()=>act('cancel')}>{t('personalTaskCancel')}</Button>}
      </div>}
      {!requestId && requests.map(request=><InputRequest key={request.id} request={request} onSubmit={answer}/>)}
      {currentActions.length>0 && <section className="space-y-2" aria-label={t('personalTaskReviewsReceipts')}>
        <h3 className="text-sm font-semibold">{t('personalTaskReviewsReceipts')}</h3>
        {status==='error' && !detail.canRetry && <p role="alert" className="text-sm">{t('personalTaskCheckBeforeRestart')}</p>}
        {paused && currentActions.some(action=>action.status==='awaiting_review') && <p className="text-sm">{t('personalTaskResumeReview')}</p>}
        {currentActions.map(action=><ActionReceipt key={action.id} action={action} checkAccount={status==='error' || cancelled}
          onReview={canContinue && !readError && !requestId ? setReview : undefined}/>)}
      </section>}
      {previousActions.length>0 && <details className="space-y-2">
        <summary className="cursor-pointer py-2 text-sm text-default-500">{t('personalTaskPreviousReceipts')} ({previousActions.length})</summary>
        {previousActions.map(action=><ActionReceipt key={action.id} action={action} checkAccount={false}/>)}
      </details>}
      {detail.watch && <section className="space-y-3 rounded-2xl bg-content2 p-4"><div className="flex items-center gap-2"><Icon icon="lucide:eye"/><h3 className="font-semibold">{t('personalAgentTracking')}</h3></div><p className="break-all text-xs text-default-500">{detail.watch.url}</p><p className="text-xs text-default-500">{t('personalWatchSourceChecks',{minutes:detail.watch.intervalMinutes,count:detail.watch.checks})}</p><p className="text-xs text-default-500">{t('personalWatchLastChecked',{time:detail.watch.lastCheckedAt?new Date(detail.watch.lastCheckedAt).toLocaleString():'—'})}</p>{detail.watch.lastExcerpt && <p className="whitespace-pre-wrap text-sm text-default-500">{detail.watch.lastExcerpt}</p>}{detail.watch.error && <p role="alert" className="text-sm text-danger">{detail.watch.error}</p>}</section>}
      {Boolean(latestPlan?.length) && <section className="space-y-[15px] rounded-[22px] bg-content2 p-[18px]"><h3 className="text-sm font-semibold">{t('personalTaskSteps')}</h3>{latestPlan!.map((step,index)=><div key={index} className="flex items-start gap-2.5 text-sm"><span className={step.status==='completed'?'text-secondary':'text-default-500'}>{step.status==='completed' ? '✓' : `${index+1}.`}</span><div><p>{step.step}</p><p className="mt-1 text-xs text-default-500">{t(step.status==='completed'?'personalTaskSucceeded':step.status==='in_progress'?'personalAgentWorking':'personalTaskQueued')}</p></div></div>)}</section>}
      {outcome?.content.trim() && <section className="rounded-[22px] bg-success/10 p-[18px]" data-testid="personal-task-outcome"><MarkdownContent content={outcome.content}/></section>}
      {latestTurn?.status==='error' && <p role="alert" className="text-sm text-danger">{finalMessage?.content || t('personalAgentTaskFailed')}</p>}
    </>}
    {/* In a long main chat, only load the results for the turn that asked this question. */}
    {detail && <PersonalAgentTaskArtifacts clientId={clientId} detail={requestId
      ? {...detail, turns:detail.turns.filter(turn => turn.id === selected?.turnId)}
      : detail}/>}
    {detail && status && <>
      {sources.length>0 && <section className="space-y-3.5" data-testid="personal-task-sources"><h3 className="text-sm font-semibold">{t('personalTaskSources')}</h3>{sources.map(source=><div key={source.url} className="space-y-1 border-l-2 border-secondary pl-3"><p className="break-words text-xs font-semibold">{source.title || source.url}</p>{source.excerpt && <p className="whitespace-pre-wrap break-words text-xs text-default-500">{source.excerpt}</p>}<a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center rounded-full bg-content2 px-4 py-2 text-xs font-semibold">{t('personalTaskOpenSource')}</a></div>)}</section>}
      <section className="space-y-4" data-testid="personal-task-timeline"><h3 className="text-sm font-semibold">{t('personalTaskRuns')}</h3>
        {(hasMoreOlder ?? detail.hasMore) && <Button size="sm" variant="light" isLoading={loadingMore} onPress={()=>{const beforeMessageId=messages[0]?.id;if(!beforeMessageId)return;setLoadingMore(true);void readPersonalAgentTask(clientId,roomId,beforeMessageId).then(page=>{setOlderMessages(previous=>[...page.messages,...previous]);setHasMoreOlder(page.hasMore);}).catch(failure=>setError(failure.message)).finally(()=>setLoadingMore(false));}}>{t('personalTaskMoreHistory')}</Button>}
        {detail.turns.map(turn=><article key={turn.id} className="space-y-1 border-l-2 border-default-200 pl-3.5"><div className="text-xs text-default-500"><time>{new Date(turn.startedAt).toLocaleString()}</time> · {t(turn.id===latestTurn?.id ? taskStatusKey : turnStatus(turn))}</div>
          {messages.filter(message=>message.turnId===turn.id && message.id!==outcome?.id && message.messageType==='ai' && message.content.trim()).map(message=><p key={message.id} className="whitespace-pre-wrap break-words text-sm text-default-500">{message.content}</p>)}
        </article>)}
        {!detail.turns.length && <p className="text-sm text-default-500">{t('personalTaskTimelineEmpty')}</p>}
      </section></>}
  </div></ModalBody></ModalContent></Modal>{review && <PersonalAgentGoogleReview clientId={clientId} actionId={review.id} onClose={()=>setReview(undefined)} onDone={()=>void load()}/>}</>;
};
