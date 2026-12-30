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

Ported from OpenMuse TaskThreadCard in thread-artifacts.tsx (73a7149).
*/
import React from 'react';
import {useTranslation} from 'react-i18next';
import {readPersonalAgentTask,answerPersonalAgentTaskInput} from '../utils/personalAgent';
import {Button} from '@heroui/react';
import type {PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentTaskArtifacts} from './PersonalAgentTaskArtifacts';
import type {PersonalTaskStep} from '../utils/personalTaskSteps';
import {PersonalAgentTaskCard} from './PersonalAgentActivity';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
const receiptLabels={
  delegate:{pending:'personalSourceSavingTask',missing:'personalTaskSaveUnknown'},
  get:{pending:'personalTaskReading',missing:'personalTaskNoRead'},
  control:{pending:'personalTaskUpdating',missing:'personalTaskUpdateUnknown'},
  watch:{pending:'personalWatchCreating',missing:'personalWatchUnknown'},
};

type TaskReceiptProps = {clientId:string;step:PersonalTaskStep;active?:boolean};
export function PersonalAgentTaskReceipt({clientId,step,active}:TaskReceiptProps) {
  const {t}=useTranslation();
  const failure=step.error?.trim() || (step.failed && t('personalToolFailed'));
  if (!step.roomId || failure) {
    const labels=step.operation && receiptLabels[step.operation];
    const label=active && step.loading ? labels?.pending ?? 'personalAgentLoading' : labels?.missing ?? 'personalToolNoResult';
    return <p data-testid="personal-task-receipt" role={failure?'alert':'status'}
      className={`mx-auto max-w-3xl text-sm [overflow-wrap:anywhere] ${failure?'text-danger':'text-default-600'}`}>
      {failure || t(label)}
    </p>;
  }
  return <SavedTask key={JSON.stringify([clientId,step.roomId])} clientId={clientId} roomId={step.roomId}/>;
}

function SavedTask({clientId,roomId}:{clientId:string;roomId:string}) {
  const {t}=useTranslation();
  const [detail,setDetail]=React.useState<PersonalAgentTaskDetail>();
  const [open,setOpen]=React.useState(false);
  const [unavailable,setUnavailable]=React.useState(false);
  const [error,setError]=React.useState<string>();
  const [reading,setReading]=React.useState(false);
  const current=React.useRef<Promise<PersonalAgentTaskDetail> | null>(null);

  const loseAccess=React.useCallback((keepDraftOpen=false)=>{
    current.current=null;
    setReading(false);
    setDetail(undefined);
    if (!keepDraftOpen) setOpen(false);
    setError(undefined);
    setUnavailable(true);
  },[]);
  const receiveDetail=React.useCallback((task:PersonalAgentTaskDetail)=>{
    setDetail(task);
    setUnavailable(false);
  },[]);
  const refresh=React.useCallback(async()=>{
    if (current.current) return;
    const request=readPersonalAgentTask(clientId,roomId);
    current.current=request;
    setReading(true);
    try {
      const task=await request;
      if (current.current!==request) return;
      setDetail(task);
      setError(undefined);
      setUnavailable(false);
    } catch (failure) {
      if (current.current!==request) return;
      const status=(failure as {status?:number})?.status;
      if (status===401 || status===403 || status===404) loseAccess();
      else setError(failure instanceof Error ? failure.message.trim() : '');
    } finally {
      if (current.current===request) {
        current.current=null;
        setReading(false);
      }
    }
  },[clientId,roomId,loseAccess]);

  React.useEffect(()=>{
    void refresh();
    return ()=>{current.current=null;};
  },[refresh]);
  React.useEffect(()=>{
    // The open dialog has its own refresh cycle. After access loss only a
    // successful manual read may start polling again.
    if (open || unavailable) return;
    const timer=window.setInterval(()=>{if (!document.hidden) void refresh();},15000);
    return ()=>window.clearInterval(timer);
  },[open,unavailable,refresh]);

  const message=error!==undefined ? error || t('personalToolFailed') : unavailable && t('personalPendingUnavailable');
  return <div className="mx-auto w-full max-w-3xl space-y-2" data-testid="personal-task-receipt">
    {detail ? <>
      <PersonalAgentTaskCard room={detail.room} compact pausing={detail.room.personalAgentTaskStatus==='paused' && detail.turns.at(-1)?.status==='running'} onOpen={()=>{
        current.current=null;
        setReading(false);
        setOpen(true);
      }}/>
      <PersonalAgentTaskArtifacts clientId={clientId} detail={detail} turnId={detail.turns.at(-1)?.id} newestFileOnly/>
    </> : !message && <p role="status" className="text-sm text-default-600">{t('personalTaskReading')}</p>}
    {!open && message && <div className="flex flex-wrap items-center gap-x-2">
      <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">{message}</p>
      <Button size="sm" variant="light" className="h-auto min-h-11 max-w-full whitespace-normal" isDisabled={reading}
        onPress={()=>void refresh()}>{t('personalTaskReloadResults')}</Button>
    </div>}
    {open && <PersonalAgentTaskDetailView clientId={clientId} roomId={roomId} isOpen onUnavailable={loseAccess} onSnapshot={receiveDetail}
      onClose={()=>{setOpen(false);if(!unavailable)void refresh();}}
      onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,roomId,request.id,answer);}}/>}
  </div>;
}
