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
type TaskReceiptProps = {clientId:string;step:PersonalTaskStep};
export const PersonalAgentTaskReceipt:React.FC<TaskReceiptProps>=props=>
  <TaskReceipt key={JSON.stringify([props.clientId,props.step.roomId])} {...props}/>;

const TaskReceipt:React.FC<TaskReceiptProps>=({clientId,step})=>{
  const {t}=useTranslation(),[detail,setDetail]=React.useState<PersonalAgentTaskDetail>(),[open,setOpen]=React.useState(false),[error,setError]=React.useState(''),[attempt,setAttempt]=React.useState(0);
  React.useEffect(()=>{
    const roomId=step.roomId;
    if(!roomId)return;
    let live=true,reading=false;
    const refresh=async()=>{
      if(reading)return;
      reading=true;
      try{
        const task=await readPersonalAgentTask(clientId,roomId);
        if(live){setDetail(task);setError('');}
      }catch(failure){
        if(!live)return;
        if([401,403,404].includes((failure as {status:number}).status)){setDetail(undefined);setOpen(false);}
        setError((failure as Error).message);
      }finally{reading=false;}
    };
    refresh();const timer=window.setInterval(()=>{if(!document.hidden)refresh();},15000);return()=>{live=false;window.clearInterval(timer);};
  },[clientId,step.roomId,attempt]);
  return <div className="mx-auto w-full max-w-3xl space-y-3" data-testid="personal-task-receipt">{detail?<><PersonalAgentTaskCard room={detail.room} compact onOpen={()=>setOpen(true)}/><PersonalAgentTaskArtifacts clientId={clientId} detail={detail} turnId={detail.turns.at(-1)?.id} newestFileOnly/></>:<div className="space-y-2 rounded-[22px] bg-content2 p-4"><p className="font-semibold">{t(step.loading?'personalSourceSavingTask':'personalTaskDetail')}</p>{step.error && <p role="alert" className="text-sm text-danger">{step.error}</p>}</div>}{error && <div><p role="alert" className="text-sm text-danger">{error}</p><Button size="sm" variant="light" onPress={()=>setAttempt(value=>value+1)}>{t('personalTaskReloadResults')}</Button></div>}{open && step.roomId && <PersonalAgentTaskDetailView clientId={clientId} roomId={step.roomId} isOpen onClose={()=>setOpen(false)} onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,step.roomId!,request.id,answer);}}/>}</div>;
};
