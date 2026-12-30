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
import {Check} from 'lucide-react';
import {HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} from '../utils/accessibility';
import {Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalHeader,Spinner,Textarea} from '@heroui/react';
import {useTranslation} from 'react-i18next';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';
import {controlPersonalAgentTask,readPersonalAgentTask,readPersonalAgentTaskHistory,PersonalAgentAnswerConflict,samePersonalAgentAnswer,type PersonalAgentInputRequest,type PersonalAgentTaskDetail} from '../utils/personalAgent';
import {usePersonalTaskAnswers} from '../hooks/usePersonalTaskAnswers';
import {PersonalAgentGoogleReview} from './PersonalAgentGoogleReview';
import {personalTaskStatusKey} from './PersonalAgentActivity';
import {formatGoalRunTime} from '../utils/personalGoalTime';
import type {PersonalGoogleAction} from '../utils/personalAgent';
import {PersonalAgentTaskArtifacts} from './PersonalAgentTaskArtifacts';
import {PersonalWatchSummary} from './PersonalAgentTracking';
import {PersonalSourceLink} from './PersonalInlineTools';
import {MarkdownContent} from './MarkdownContent';
import {readPersonalInlineSteps} from '../utils/personalToolSteps';
import {z} from 'openmuse-zod';
import type {Room, RoomAgentTurn} from '../utils/types';
type Answer = NonNullable<PersonalAgentInputRequest['answer']>;
interface SubmitInput<Result=void> { (request:PersonalAgentInputRequest,answer:Answer):Promise<Result> }

function AnswerSummary({answer, draft = false, question, inline}: {answer: Answer; draft?: boolean; question?: string; inline?:boolean}) {
  const {t}=useTranslation();
  return <div data-personal-answer={draft || undefined} data-testid={draft ? 'personal-answer-draft' : 'personal-saved-answer'}
    className={`select-text space-y-1 whitespace-pre-wrap text-sm ${inline ? 'ps-4' : question ? 'py-3' : 'rounded-xl bg-content1 p-3'}`}>
    {!inline && <h4 className="font-medium">{question || t(draft ? 'personalTaskLocalDraft' : 'personalTaskSavedAnswer')}</h4>}
    {answer.text && <p>{answer.text}</p>}
    {!!Object.keys(answer.fields).length && <dl>{Object.entries(answer.fields).map(([name,value])=>
      <div key={name} className="mt-1"><dt className="text-xs text-default-500">{name}</dt>
        <dd>{typeof value === 'boolean' ? t(value ? 'personalTaskChecked' : 'personalTaskUnchecked') : value}</dd></div>)}</dl>}
  </div>;
}

function keepAnswerFocus(form: HTMLFormElement) {
  if (form.contains(document.activeElement)) {
    form.closest<HTMLElement>('[role="dialog"]')?.focus({preventScroll:true});
  }
}

function InputRequest({request,onSubmit,disabled,available,onDraft}: {
  request: PersonalAgentInputRequest;
  onSubmit: SubmitInput<Answer | undefined>;
  disabled: boolean;
  available: boolean | undefined;
  onDraft: (value:Answer) => void;
}) {
  const {t}=useTranslation();
  const questionId=React.useId();
  const [draft,setDraft]=React.useState<Answer>();
  const [confirmed,setConfirmed]=React.useState<Answer>();
  const [attempted,setAttempted]=React.useState(false);
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState('');
  const form = React.useRef<HTMLFormElement | null>(null);
  const attachForm = React.useCallback((node: HTMLFormElement | null) => {
    // A reply on another device may remove the focused form without submitting here.
    if (!node && form.current) keepAnswerFocus(form.current);
    form.current = node;
  }, []);
  if (available===undefined) return draft ? <AnswerSummary answer={draft} draft/> : null;
  const saved=request.answer || confirmed;
  if (request.answeredAt || saved || !available) {
    const different = draft && saved && !samePersonalAgentAnswer(draft,saved);
    // Once the follow-up read confirms our submission, retire the form.
    // Keep the full receipt for conflicting replies or an offline refresh.
    if (confirmed && request.answeredAt && saved && !different) {
      return <details className="text-sm [overflow-wrap:anywhere]">
        <summary className="min-h-11 cursor-pointer py-3 font-medium">
          {request.question}
          <Check aria-hidden className="ms-2 inline size-4 text-success-700"/>
          <span role="status" className="sr-only">{t('personalPendingAnswered')}</span>
        </summary>
        <AnswerSummary answer={saved} inline/>
      </details>;
    }
    return <section className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <h3 className="font-semibold">{request.question}</h3>
      {different ? <p role="alert">{t('personalTaskAnswerConflict')}</p> :
        <p role="status">{t(request.answeredAt || saved ? 'personalPendingAnswered' : 'personalPendingUnavailable')}</p>}
      {saved && <AnswerSummary answer={saved}/>}
      {draft && (different || !saved) && <AnswerSummary answer={draft} draft/>}
    </section>;
  }
  const answer=draft || {text:'',fields:Object.fromEntries(request.fields.map(field=>[field.name,field.type==='checkbox' ? false : '']))};
  const edit=(next:Answer)=>{
    onDraft(next);
    setDraft(next);
    setError('');
  };
  const editField=(name:string,value:string|boolean)=>edit({...answer,fields:{...answer.fields,[name]:value}});
  const issue=(value:string,limit:number)=>!value.trim() ? t('personalTaskAnswerRequired')
    : value.length>limit ? t('personalTaskAnswerTooLong',{limit}) : undefined;
  const issues=request.fields.length
    ? request.fields.map(field=>field.type==='text' ? issue(String(answer.fields[field.name] ?? ''),10000) : undefined)
    : [issue(answer.text,16000)];
  const validation=(index:number)=>({isInvalid:attempted && !!issues[index],errorMessage:attempted ? issues[index] : undefined});
  const textError=attempted && !request.fields.length && issues[0];
  return <form noValidate data-personal-answer ref={attachForm} aria-labelledby={questionId} className="flex flex-col items-start gap-2.5 [overflow-wrap:anywhere]" onSubmit={event=>{
    event.preventDefault();
    if(busy || disabled)return;
    const invalid=issues.findIndex(Boolean);
    if(invalid!==-1) {
      setAttempted(true);
      event.currentTarget.querySelectorAll<HTMLElement>('input,textarea')[invalid]?.focus();
      return;
    }
    keepAnswerFocus(event.currentTarget);
    if(!draft)edit(answer);
    setBusy(true);setError('');
    void onSubmit(request,answer).then(setConfirmed).catch(failure=>setError(failure.message)).finally(()=>setBusy(false));
  }}>
    <div className="flex items-baseline gap-1 text-sm font-semibold">
      <h3 id={questionId}>{request.question}</h3>
      {!request.fields.length && <span aria-hidden className="text-danger">*</span>}
    </div>
    {request.fields.map((field,index)=>field.type==='checkbox'
      ? <Checkbox key={field.name} className="min-h-11" isDisabled={busy} isSelected={answer.fields[field.name] === true} onValueChange={value=>editField(field.name,value)}>{field.name}</Checkbox>
      : <Input variant="bordered" labelPlacement="outside" key={field.name} label={field.name}
        aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} {...validation(index)} isReadOnly={busy} isRequired value={String(answer.fields[field.name] ?? '')} onValueChange={value=>editField(field.name,value)} />)}
    {!request.fields.length && <Textarea variant="bordered" radius="sm" minRows={2} aria-label={t('personalTaskAnswer')}
      aria-describedby={textError ? questionId+' '+questionId+'-error' : questionId} isInvalid={!!textError}
      errorMessage={textError && <span role="alert" id={questionId+'-error'}>{textError}</span>}
      isReadOnly={busy} value={answer.text} onValueChange={text=>edit({...answer,text})} isRequired />}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <Button type="submit" color="secondary" size="sm" className="min-h-11 rounded-lg" aria-describedby={questionId}
      isDisabled={disabled} isLoading={busy}>{t('personalTaskContinue')}</Button>
  </form>;
}
const turnStatus=(turn:RoomAgentTurn) => turn.status==='running' ? 'personalAgentWorking' : turn.status==='complete' ? 'personalTaskSucceeded' : turn.status==='cancelled' ? 'personalAgentStopped' : 'personalAgentTaskFailed';

const receiptStatus = (action: PersonalGoogleAction) =>
  action.status === 'awaiting_review' && Date.parse(action.expiresAt) <= Date.now() ? 'expired' : action.status;

function ActionReceipt({action, onReview, checkAccount}: {
  action: PersonalGoogleAction;
  onReview?: (action: PersonalGoogleAction) => void;
  checkAccount: boolean;
}) {
  const {t,i18n} = useTranslation();
  const status = receiptStatus(action);
  const reviewable = status === 'awaiting_review' && onReview;
  const check = status === 'outcome_unknown' || (checkAccount && status === 'succeeded');
  return <article data-testid="personal-action-receipt" className="space-y-1 py-3 text-sm">
    <h4 className="font-semibold">{action.title}</h4>
    <p className="text-xs text-default-500">{action.account} · <time dateTime={action.updatedAt}>{new Date(action.updatedAt).toLocaleString(i18n.language)}</time></p>
    <p>{t(status==='outcome_unknown'?'personalTaskOutcomeUnknown':`personalGoogleAction_${status}`)}</p>
    {action.result && <p className="whitespace-pre-wrap">{action.result}</p>}
    {action.error && <p className="whitespace-pre-wrap text-danger">{action.error}</p>}
    {check && <p className="font-medium">{t(action.kind==='email.send'?'personalTaskCheckSent':'personalTaskCheckCalendar')}</p>}
    {reviewable && <>
      <p className="text-default-500">{t('personalTaskReviewHint')}</p>
      <Button color="secondary" size="sm" className="min-h-11 rounded-lg" onPress={()=>onReview(action)}>{t('personalTaskReviewAction')}</Button>
    </>}
  </article>;
}
const searchEvidenceSchema=z.object({results:z.array(z.object({url:z.url({protocol:/^https?$/}),title:z.string().nullish(),excerpts:z.array(z.string()).optional()}))});
const queueIssueKey = {
  unavailable:'aiModelCreditsUnavailable',
  limit:'aiModelCreditLimitReached',
  credits:'personalTaskNeedsCredits',
  membership:'aiModelMembershipRequired',
} as const;

interface TaskDetailProps {
  goalTimeZone?: string;
  clientId: string;
  roomId: string;
  requestId?: string;
  isOpen: boolean;
  onClose: () => void;
  onLoaded?: () => void;
  onUnavailable?: (keepDraftOpen?:boolean,status?:number) => void;
  onAnswered?: () => void;
  onSnapshot?: (task:PersonalAgentTaskDetail) => void;
  onSubmit: SubmitInput;
}

export function PersonalAgentTaskDetailView(props: TaskDetailProps) {
  if (!props.isOpen) return null;
  return <TaskDetail key={JSON.stringify([props.clientId, props.roomId, props.requestId])} {...props} />;
}

function refreshHistory(current: PersonalAgentTaskDetail | undefined, latest: PersonalAgentTaskDetail) {
  if (!current || !latest.hasMore) return latest;
  // Each refresh returns a sliding window of whole turns. Keep the loaded
  // prefix only when its boundary still connects to this window.
  const start = current.messages.findIndex(message => message.id === latest.messages[0]?.id);
  if (start <= 0) return latest;
  return {...latest, messages:[...current.messages.slice(0,start), ...latest.messages], hasMore:current.hasMore};
}

function TaskDetail({ clientId, roomId, goalTimeZone, requestId, onClose, onSubmit, onLoaded, onUnavailable, onSnapshot, onAnswered }: TaskDetailProps) {
  const {t,i18n}=useTranslation(),[detail,setDetail]=React.useState<PersonalAgentTaskDetail>();
  const [review,setReview]=React.useState<PersonalGoogleAction>();
  const [busy,setBusy]=React.useState(false);
  const [before,setBefore]=React.useState<string>();
  const [historyFailedAt,setHistoryFailedAt]=React.useState<string>();
  const [historyLoaded,setHistoryLoaded]=React.useState(false);
  const staleBoundary=React.useRef<string>();
  const historyTitle=React.useRef<HTMLHeadingElement>(null);
  const historyButton=React.useRef<HTMLButtonElement>(null);
  const historyErrorId=React.useId();
  const readVersion = React.useRef(0);
  // Ordinary refreshes and other questions must not invalidate a pending answer.
  const accessVersion = React.useRef(0);
  React.useLayoutEffect(()=>()=>{accessVersion.current++;},[]);
  const reading = React.useRef(false);
  const controlling = React.useRef(false);
  const [readError, setReadError] = React.useState<{key:string;message?:string}>();
  const [watchChanged,setWatchChanged]=React.useState(false);
  const [checking, setChecking] = React.useState(false);
  const [answerChecks,setAnswerChecks]=React.useState<string[]>();
  const [draftRequests, setDraftRequests] = React.useState<PersonalAgentInputRequest[]>([]);
  const unsaved=React.useRef(new Map<string,Answer>());
  const dialog = React.useRef<HTMLElement>(null);
  const title = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    // Keyboard activation can leave React Aria waiting for background transitions.
    if (dialog.current && !dialog.current.contains(document.activeElement)) {
      title.current?.focus({preventScroll:true});
    }
  }, []);
  const reported = React.useRef(false);
  React.useEffect(() => {
    if (detail) onSnapshot?.(detail);
  }, [detail,onSnapshot]);
  React.useEffect(() => {
    if (!onLoaded || reported.current || review || checking || readError || document.hidden || detail?.room.id !== roomId ||
      (detail.room.personalAgentOwnerId && detail.room.personalAgentOwnerId !== clientId)) return;
    reported.current = true;
    onLoaded();
  }, [clientId,roomId,detail,review,checking,readError,onLoaded]);
  const clearUnavailable = React.useCallback((failure: unknown) => {
    const status = (failure as {status?:number})?.status;
    if (status !== 401 && status !== 403 && status !== 404) return false;
    // An older-page request can lose access while a snapshot is still in flight.
    accessVersion.current++;
    readVersion.current += 1;
    reading.current = false;
    setChecking(false);
    setDetail(undefined);
    setReview(undefined);
    setBefore(undefined);
    staleBoundary.current=undefined;
    setHistoryFailedAt(undefined);
    setHistoryLoaded(false);
    // Only local, unsaved answers survive a missing question. A confirmed
    // answer or an untouched form must not keep an inaccessible receipt open.
    if (status!==404) unsaved.current.clear();
    const drafts=new Set(unsaved.current.keys());
    setDraftRequests(previous=>previous.filter(item=>drafts.has(item.id)));
    setReadError({key:'personalPendingUnavailable'});
    setAnswerChecks(undefined);
    onUnavailable?.(drafts.size>0,status);
    return true;
  }, [onUnavailable]);
  const load = React.useCallback(async () => {
    if (controlling.current) return;
    const version = ++readVersion.current;
    reading.current = true;
    try {
      const value = await readPersonalAgentTask(clientId, roomId, undefined, requestId);
      if (version !== readVersion.current) return;
      for (const {id,answer} of value.requests) {
        const local=unsaved.current.get(id);
        if (answer && local && samePersonalAgentAnswer(local,answer)) unsaved.current.delete(id);
      }
      if (staleBoundary.current) {
        // A missing anchor invalidates even an overlapping prefix. Only a
        // successful snapshot, including a later retry, can replace it.
        staleBoundary.current=undefined;
        setHistoryFailedAt(undefined);
        setDetail(value);
      } else setDetail(current => refreshHistory(current, value));
      if (!value.hasMore && historyButton.current===document.activeElement) historyTitle.current?.focus({preventScroll:true});
      setAnswerChecks(undefined);
      // A decision read can lag the task failure. Retire the old confirmation immediately.
      if (value.room.personalAgentTaskStatus === 'error' || value.turns.at(-1)?.status === 'error') setReview(undefined);
      setReadError(undefined);
    } catch (failure) {
      if (version !== readVersion.current || clearUnavailable(failure)) return;
      if (staleBoundary.current) {
        setHistoryFailedAt(staleBoundary.current);
        return;
      }
      setReadError(previous => previous ?? {key:requestId ? 'personalPendingLoadFailed' : 'personalAgentLoadFailed'});
    } finally {
      if (version === readVersion.current) {
        reading.current = false;
        setChecking(false);
      }
    }
  }, [clientId, roomId, requestId, clearUnavailable]);

  React.useEffect(() => {
    void load();
    const refresh = () => {
      if (!document.hidden && !reading.current) void load();
    };
    const resume = async () => {
      if (controlling.current) return;
      // Revalidation temporarily disables the submit button, even before a
      // remote answer arrives. Leave text fields and other dialogs alone.
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement && active.type === 'submit' && active.form && dialog.current?.contains(active)) {
        keepAnswerFocus(active.form);
      }
      setChecking(true);
      return load();
    };
    const timer = window.setInterval(refresh, 5000);
    const unsubscribe = subscribePersonalAgentUpdates(clientId,resume);
    return () => {
      window.clearInterval(timer);
      readVersion.current += 1;
      unsubscribe();
    };
  }, [clientId,load]);

  const messages = detail?.messages ?? [];
  const oldest = detail?.hasMore ? messages[0]?.id : undefined;
  const historyFailed = !!oldest && historyFailedAt===oldest;
  React.useEffect(() => {
    if (!before) return;
    if (before !== oldest) {
      setBefore(undefined);
      return;
    }
    let active = true;
    const readHistory = async () => {
      if (staleBoundary.current) return load();
      try {
        const page = await readPersonalAgentTaskHistory(clientId, roomId, before, requestId);
        if (!active) return;
        if (!page.hasMore && historyButton.current===document.activeElement) historyTitle.current?.focus({preventScroll:true});
        setDetail(current => current?.hasMore && current.messages[0]?.id === before
          ? {...current, messages:[...page.messages, ...current.messages], hasMore:page.hasMore}
          : current);
        setHistoryFailedAt(undefined);
        setHistoryLoaded(true);
      } catch (failure) {
        if (!active || clearUnavailable(failure)) return;
        if ((failure as {status?:number})?.status===409) {
          staleBoundary.current=before;
          return load();
        }
        setHistoryFailedAt(before);
      }
    };
    void readHistory().finally(() => { if (active) setBefore(undefined); });
    return () => { active = false; };
  }, [clientId, roomId, requestId, before, oldest, clearUnavailable, load]);

  const latestTurn=detail?.turns.at(-1);
  const latestPlan=latestTurn && messages.filter(message=>message.roomId===roomId && message.turnId===latestTurn.id &&
    message.toolName==='update_plan' && Array.isArray(message.toolArgs?.plan)).at(-1)?.toolArgs?.plan as Room['personalAgentTaskPlan'];
  const actions = detail?.actions.filter(action => action.sourceRoomId === roomId) ?? [];
  const currentActions = actions.filter(action => action.sourceTurnId === latestTurn?.id);
  const previousActions = actions.filter(action => action.sourceTurnId !== latestTurn?.id && action.status !== 'awaiting_review');
  const finalMessage=messages.find(message=>message.id===latestTurn?.finalMessageId && message.turnId===latestTurn?.id);
  const selected = requestId ? detail?.requests.find(item => item.id === requestId) : undefined;
  const showArtifacts = !requestId || (selected && detail?.turns.some(turn => turn.id === selected.turnId));
  const sourceMessages = !showArtifacts ? [] : selected ? messages.filter(message => message.turnId === selected.turnId) : messages;
  const sourceMap=new Map<string,{url:string;title?:string|null;excerpt:string}>();
  for(const step of readPersonalInlineSteps(sourceMessages).filter(step=>step.kind==='search')){
    const parsed=searchEvidenceSchema.safeParse(step.result);
    if(parsed.success)for(const source of parsed.data.results){
      // History is oldest first. A later visit supersedes an earlier excerpt.
      sourceMap.set(source.url,{url:source.url,title:source.title,excerpt:(source.excerpts || []).join('\n').slice(0,500)});
    }
  }
  const sources=[...sourceMap.values()];
  const status=detail?.room.personalAgentTaskStatus;
  const pendingReviews = status === 'waiting_review'
    ? new Set(currentActions.filter(action => receiptStatus(action) === 'awaiting_review')) : undefined;
  const reviewFirst = Boolean(pendingReviews?.size);
  if (pendingReviews?.size) currentActions.sort((a,b) => Number(pendingReviews.has(b)) - Number(pendingReviews.has(a)));
  const executing = status === 'waiting_review' && !reviewFirst && currentActions.some(item => item.status === 'executing');
  const pausing = status === 'paused' && latestTurn?.status === 'running';
  const taskStatusKey = pausing ? 'personalTaskPausing' : detail ? personalTaskStatusKey(detail.room, executing) : '';
  const outcome=status==='complete' && latestTurn?.status==='complete'?finalMessage:undefined;
  const queueIssue=status==='queued' && detail?.queueIssue && queueIssueKey[detail.queueIssue];
  const failureMessage=status==='error' && latestTurn?.status==='error' && finalMessage?.content.trim()?finalMessage:undefined;
  const timeline = new Map<string, PersonalAgentTaskDetail['messages']>();
  for (const message of messages) {
    if (!message.turnId || message.id === outcome?.id || message.id === failureMessage?.id || message.messageType !== 'ai' || !message.content.trim()) continue;
    const entries = timeline.get(message.turnId);
    if (entries) entries.push(message);
    else timeline.set(message.turnId, [message]);
  }
  const multipleRuns = detail && (detail.turns.length > 1 || detail.hasMore);
  const lastRunIsHistory = status==='queued' || (latestTurn?.status==='error' && status!=='error');
  // Turn metadata covers the entire task. Avoid empty placeholders before
  // the loaded window, without dropping status-only turns within it.
  const firstRun = detail?.hasMore && messages[0]?.turnId ? detail.turns.findIndex(turn=>turn.id===messages[0].turnId) : 0;
  const cancelled=status==='cancelled',paused=status==='paused';
  const locked = busy || checking || !!readError;
  const act = async (action: 'pause' | 'resume' | 'retry' | 'cancel') => {
    if (locked || controlling.current || (action === 'retry' && !detail?.canRetry)) return;
    // The control can disappear or become disabled as soon as we act.
    title.current?.focus({preventScroll:true});
    // Ignore older reads. The control response confirms only the room,
    // not the worker's exit, outstanding questions or reviewed actions.
    const version = ++readVersion.current;
    controlling.current = true;
    reading.current = true;
    setWatchChanged(false);
    setBusy(true);
    try {
      const expected = detail?.watch?.controlVersion;
      const {room} = await (expected ? controlPersonalAgentTask(clientId, roomId, action, expected)
        : controlPersonalAgentTask(clientId, roomId, action));
      if (version !== readVersion.current) return;
      setDetail(current => current && {...current, room, queueIssue:undefined});
      controlling.current = false;
      await load();
    } catch (failure) {
      if (version !== readVersion.current || clearUnavailable(failure)) return;
      if (detail?.watch && (failure as {status?:number})?.status===409) {
        setWatchChanged(true);
        controlling.current = false;
        await load();
        return;
      }
      setReadError({key:'personalTaskControlUnconfirmed',message:failure instanceof Error ? failure.message.trim() : undefined});
      reading.current = false;
    } finally {
      controlling.current = false;
      setBusy(false);
    }
  };
  const activeTurn = latestTurn && (latestTurn.status === 'running' || latestTurn.status === 'complete' ||
    (latestTurn.status === 'cancelled' && detail?.room.personalAgentResumedTurnId === latestTurn.id));
  const canContinue = activeTurn && !detail?.room.personalAgentTaskControl && !paused && !cancelled && status !== 'error';
  const active = new Set(detail?.requests.filter(request => !request.answeredAt && canContinue && request.turnId === latestTurn?.id &&
    (!requestId || request.id === requestId)).map(request=>request.id));
  // Keep a keyed form alive when another device resolves the question or it
  // leaves the latest page. Only drafts for this open account and task survive.
  const saved=usePersonalTaskAnswers(clientId,roomId,requestId || detail?.watch ? undefined : detail,clearUnavailable);
  const retained = new Map(draftRequests.map(request=>[request.id,request]));
  const requests: PersonalAgentInputRequest[] = [];
  const receipts=new Map(saved.answers.map(answer=>[answer.id,answer]));
  for (const request of detail?.requests ?? []) {
    // The answer page may already have the other device's reply while
    // the latest mixed snapshot still shows the question as pending.
    const receipt=receipts.get(request.id);
    if ((active.has(request.id) && !receipt) || retained.has(request.id) || (request.id === requestId && request.answeredAt)) {
      requests.push(receipt ? {...request,...receipt} : request);
      retained.delete(request.id);
    }
  }
  for (const request of retained.values()) {
    const receipt=receipts.get(request.id);
    requests.push(receipt ? {...request,...receipt} : request);
  }
  const compared=new Set(requests.filter(request=>request.answer).map(request=>request.id));
  const answerCount=saved.total-compared.size;
  const prompt = detail?.task?.prompt || messages.find(message => {
    const queued = message.codeAgentQueuedInput;
    if (queued?.personalAgentContinuation || (latestTurn && queued && queued.state !== 'started')) return false;
    return message.messageType === 'text' && (!requestId || message.turnId === selected?.turnId);
  })?.content;
  // Delegated titles use the first 100 characters. The header collapses whitespace.
  const promptIsTitle = prompt && prompt.length <= 100 && prompt === detail?.room.name &&
    prompt === prompt.trim().replace(/\s+/g,' ');
  const answer: SubmitInput<Answer | undefined> = async (request, value) => {
    const version=accessVersion.current;
    try {
      await onSubmit(request, value);
    } catch (failure) {
      if (version!==accessVersion.current || clearUnavailable(failure)) return;
      if (failure instanceof PersonalAgentAnswerConflict) {
        void load();
        return failure.savedAnswer;
      }
      if ((failure as {status?:number})?.status===409) {
        // Only a current snapshot can unlock this question. Another answer
        // may start a newer read while this one is still in flight.
        setAnswerChecks(previous=>[...(previous ?? []),request.id]);
        void load();
        return;
      }
      throw failure;
    }
    if (version!==accessVersion.current) return;
    unsaved.current.delete(request.id);
    onAnswered?.();
    void load();
    return value;
  };
  const controls = detail && status && !requestId && <div className="flex flex-wrap gap-2 empty:hidden [&_button]:min-h-11 [&_button]:rounded-lg">
    {['scheduled','queued','running','waiting_input','waiting_review'].includes(status) && <Button size="sm" variant="flat" isDisabled={locked} onPress={()=>act('pause')}>{t('personalAgentPause')}</Button>}
    {paused && <Button size="sm" variant="flat" isDisabled={locked || pausing} onPress={()=>act('resume')}>{t('personalAgentResume')}</Button>}
    {status==='error' && detail.canRetry && <Button size="sm" variant="flat" isDisabled={locked} onPress={()=>act('retry')}>{t('personalTaskRetry')}</Button>}
    {!['complete','error','cancelled'].includes(status) && <Button size="sm" variant="light" color="danger" isDisabled={locked} onPress={()=>act('cancel')}>{t('personalTaskCancel')}</Button>}
  </div>;
  const goalRun = Boolean(detail?.room.personalAgentGoalId);
  const displayTime = (value:string) => goalRun
    ? formatGoalRunTime(value,i18n.language,goalTimeZone)
    : new Date(value).toLocaleString(i18n.language);
  const createdAt = goalRun ? detail?.room.createdAt : undefined;
  const roomTime = detail?.room.updatedAt || detail?.room.createdAt;
  const updatedAt = latestTurn && (!roomTime || Date.parse(latestTurn.updatedAt)>Date.parse(roomTime)) ? latestTurn.updatedAt : roomTime;
  const created = createdAt && displayTime(createdAt);
  const updated = updatedAt && displayTime(updatedAt);
  return <><Modal ref={dialog} isOpen onClose={onClose} scrollBehavior="inside" size="3xl" classNames={{base:'max-h-[90dvh] rounded-xl bg-content1 shadow-none',closeButton:'flex size-11 items-center justify-center'}}><ModalContent className="personal-agent-theme"><ModalHeader ref={title} tabIndex={-1} className="select-text pe-14 pb-1 [overflow-wrap:anywhere]">{detail?.room.name || t('personalTaskDetail')}</ModalHeader><ModalBody><div className="space-y-4 pb-6 [overflow-wrap:anywhere]">
    {readError && <div className="flex flex-wrap items-center gap-x-2">
      <p role="alert" className="text-sm text-danger">{readError.message || t(detail && !requestId && readError.key==='personalAgentLoadFailed' ? 'personalTaskRefreshFailed' : readError.key)}</p>
      <Button size="sm" variant="flat" className="min-h-11 rounded-lg" isDisabled={checking} onPress={()=>{
        if (reading.current) return;
        title.current?.focus({preventScroll:true});
        setChecking(true);
        void load();
      }}>{t(detail?'refresh':'retry')}</Button>
    </div>}
    {!detail && !readError && <Spinner size="sm" label={t('personalAgentLoading')}/>}
    {requestId && detail && !requests.length && <p role="status" className="text-sm">{t('personalPendingUnavailable')}</p>}
    {requests.map(request=><InputRequest key={request.id} request={request} disabled={locked || !!answerChecks?.includes(request.id)} available={detail && active.has(request.id)}
      onDraft={value=>{
        if (!unsaved.current.has(request.id)) setDraftRequests(previous=>[...previous,request]);
        unsaved.current.set(request.id,value);
      }} onSubmit={answer}/>)}
    {detail && !status && <p className="text-sm text-default-500">{t('personalTaskActivityEmptyHint')}</p>}
    {detail && status && <>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-default-600">
        <span role="status">{t(taskStatusKey)}{queueIssue && <> · <span className="font-medium text-foreground">{t(queueIssue)}</span></>}</span>
        {created && <span>{t('personalRunCreated')} <time dateTime={createdAt}>{created}</time></span>}
        {updatedAt && (!createdAt || Date.parse(updatedAt)!==Date.parse(createdAt)) && <span hidden={updated===created}>
          {goalRun && t('personalRunUpdated')}{' '}<time dateTime={updatedAt}>{updated}</time>
        </span>}
      </p>
      {detail.watch ? <section className="space-y-1">
        <h3 className="text-sm font-semibold">{t('personalAgentTracking')}</h3>
        {watchChanged && !readError && <p role="alert" className="text-sm text-danger">{t('personalWatchChanged')}</p>}
        <PersonalWatchSummary watch={detail.watch}/>
        {detail.watch.lastExcerpt && <p className="select-text whitespace-pre-wrap pt-2 text-sm">{detail.watch.lastExcerpt}</p>}
        {detail.watch.error && <p role="alert" className="text-sm text-danger">{detail.watch.error}</p>}
      </section> : prompt && !promptIsTitle && <p className="select-text whitespace-pre-wrap text-sm">{prompt}</p>}
      {queueIssue && <p className="text-sm">{t('personalTaskQueueWait')}</p>}
      {failureMessage && <p role="alert" className="select-text whitespace-pre-wrap text-sm text-danger">
        {failureMessage.messageType==='ai' && failureMessage.isError && failureMessage.status==='error' && failureMessage.content==='Response interrupted.'
          ? t('personalTaskInterrupted') : failureMessage.content}
      </p>}
      {!reviewFirst && controls}
      {currentActions.length>0 && <section aria-label={t('personalTaskReviewsReceipts')}>
        <h3 className="text-sm font-semibold">{t('personalTaskReviewsReceipts')}</h3>
        {status==='error' && !detail.canRetry && <p role="alert" className="mt-1 text-sm">{t('personalTaskCheckBeforeRestart')}</p>}
        {paused && currentActions.some(action=>action.status==='awaiting_review') && <p className="text-sm">{t('personalTaskResumeReview')}</p>}
        <div className="divide-y divide-default-200">{currentActions.map(action=><ActionReceipt key={action.id} action={action} checkAccount={status==='error' || cancelled}
          onReview={canContinue && !locked && !requestId ? setReview : undefined}/>)}</div>
      </section>}
      {reviewFirst && controls}
      {!requestId && !detail.watch && answerCount>0 && <details className="[overflow-wrap:anywhere]" onToggle={event=>saved.setOpen(event.currentTarget.open)}>
        <summary ref={saved.summary} className="min-h-11 cursor-pointer py-3 text-sm">{t('personalTaskSavedAnswer')} ({answerCount})</summary>
        <div className="divide-y divide-default-200" aria-busy={saved.busy}>
          {saved.answers.filter(row=>!compared.has(row.id)).map(row=>
            <AnswerSummary key={row.id} question={row.question} answer={row.answer}/>)}
        </div>
        {saved.failed && <p id={saved.errorId} role="alert" className="mb-2 text-sm text-danger">{t('personalTaskAnswersFailed')}</p>}
        {(saved.hasMore || saved.failed || saved.busy) && <Button ref={saved.button} size="sm" className="min-h-11 h-auto max-w-full whitespace-normal rounded-lg" variant="light"
          aria-disabled={saved.busy} aria-busy={saved.busy} aria-describedby={saved.failed ? saved.errorId : undefined} onPress={saved.load}>
          {t(saved.busy?'personalAgentLoading':saved.failed?'retry':'personalTaskMoreAnswers')}
        </Button>}
      </details>}
      {previousActions.length>0 && <details className="space-y-2">
        <summary className="cursor-pointer py-2 text-sm text-default-500">{t('personalTaskPreviousReceipts')} ({previousActions.length})</summary>
        {previousActions.map(action=><ActionReceipt key={action.id} action={action} checkAccount={false}/>)}
      </details>}
      {latestPlan && latestPlan.length>0 && <section className="space-y-2">
        <h3 className="text-sm font-semibold">{t('personalTaskSteps')}</h3>
        {latestPlan.map((step,index)=><div key={index} className="flex items-start gap-2.5 text-sm">
          <span aria-hidden className={step.status==='completed'?'text-secondary':'text-default-500'}>{step.status==='completed' ? '✓' : `${index+1}.`}</span>
          <p>{step.step} <span className={step.status==='completed'?'sr-only':'text-xs text-default-500'}>{t(step.status==='completed'?'personalTaskSucceeded':step.status==='in_progress'?'personalAgentWorking':'personalTaskQueued')}</span></p>
        </div>)}
      </section>}
      {outcome?.content.trim() && <section className="border-l-2 border-success/60 pl-3" data-testid="personal-task-outcome"><MarkdownContent content={outcome.content}/></section>}
    </>}
    {/* In a long main chat, only load the results for the turn that asked this question. */}
    {detail && showArtifacts &&
      <PersonalAgentTaskArtifacts clientId={clientId} detail={detail} turnId={selected?.turnId}/>}
    {detail && status && <>
      {sources.length>0 && <section data-testid="personal-task-sources">
        <h3 className="text-sm font-semibold">{t('personalTaskSources')}</h3>
        {sources.map(source=><div key={source.url}>
          <PersonalSourceLink url={source.url} title={source.title}/>
          {source.excerpt && <p className="select-text whitespace-pre-wrap text-xs text-default-500">{source.excerpt}</p>}
        </div>)}
      </section>}
      {!detail.watch && (multipleRuns || timeline.size>0) && <section className="space-y-2" data-testid="personal-task-timeline">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <h3 ref={historyTitle} tabIndex={-1} className="text-sm font-semibold">{t('personalTaskRuns')}</h3>
          {oldest && <Button ref={historyButton} size="sm" className="min-h-11 h-auto max-w-full whitespace-normal rounded-lg" variant="light"
            aria-disabled={!!before} aria-busy={!!before} aria-describedby={historyFailed ? historyErrorId : undefined}
            onPress={()=>{if (!before) {setHistoryLoaded(false);setBefore(oldest);}}}>
            {t(historyFailed?'retry':'personalTaskMoreHistory')}
          </Button>}
        </div>
        {historyFailed && <p id={historyErrorId} role="alert" className="text-sm text-danger">{t('personalTaskHistoryFailed')}</p>}
        <span role="status" className="sr-only">{before ? t('personalAgentLoading') : historyLoaded && t('personalTaskHistoryLoaded')}</span>
        {detail.turns.map((turn,index)=> (index>=firstRun || timeline.has(turn.id)) && <article key={turn.id} className="space-y-1 border-l-2 border-default-200 pl-3">
          <div className="text-xs text-default-500"><time dateTime={turn.startedAt}>{displayTime(turn.startedAt)}</time>
            {(multipleRuns || lastRunIsHistory) && <> · {t(turn.id===latestTurn?.id && !lastRunIsHistory ? taskStatusKey : turnStatus(turn))}</>}
          </div>
          {timeline.get(turn.id)?.map(message=><p key={message.id} className="whitespace-pre-wrap break-words text-sm text-default-500">{message.content}</p>)}
        </article>)}
      </section>}</>}
  </div></ModalBody></ModalContent></Modal>{review && <PersonalAgentGoogleReview clientId={clientId} actionId={review.id} onClose={()=>setReview(undefined)} onDone={()=>void load()}/>}</>;
};
