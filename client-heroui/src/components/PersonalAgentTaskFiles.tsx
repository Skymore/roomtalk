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

Ported from OpenMuse TaskThreadCard / FileThreadCard in thread-artifacts.tsx (73a7149).
*/
import React from 'react';
import {Icon} from '@iconify/react';
import {useTranslation} from 'react-i18next';
import {readPersonalAgentTaskFiles,type PersonalAgentFile,type PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentFiles} from './PersonalAgentFiles';
function PersonalAgentFileThreadCard({file,onOpen}:{file:PersonalAgentFile;onOpen:()=>void}){
  const {t}=useTranslation();
  return <button type="button" aria-label={`${t('personalResultOpen')}: ${file.name}`} onClick={onOpen} className="w-full max-w-[440px] space-y-[18px] rounded-[22px] bg-content2 p-[18px] text-left" data-testid="personal-file-thread-card">
    <div className="space-y-[14px] rounded-xl bg-content1 p-[22px]"><h3 className="break-words text-lg font-semibold">{file.name.replace(/\.pdf$/i,'')}</h3>{file.fields.length?file.fields.slice(0,4).map(field=><div key={field.name} className="space-y-1 border-b border-default-200 pb-2"><p className="text-[9px] uppercase text-default-500">{field.name.replace(/_/g,' ')}</p><p className="break-words text-xs">{field.value || '—'}</p></div>):<p className="text-sm text-default-500">{t('personalFilesPages',{count:file.pageCount})}</p>}</div>
    <div className="flex items-center gap-[13px]"><span className="rounded-[9px] bg-[#fc2359] p-[9px] text-white"><Icon icon="lucide:file-text" width={23}/></span><div className="min-w-0 flex-1"><p className="break-words font-semibold">{file.name}</p><p className="text-sm text-default-500">{t('personalFilesPdf')}</p></div><Icon icon="lucide:chevron-right" width={18}/></div>
  </button>;
}
export function PersonalAgentTaskFiles({clientId,detail,newestFileOnly}:{clientId:string;detail:PersonalAgentTaskDetail;newestFileOnly:boolean}){
  const {t}=useTranslation();
  const [expanded,setExpanded]=React.useState<{files:PersonalAgentFile[];total:number}>();
  const [state,setState]=React.useState<'idle'|'loading'|'error'|'denied'>('idle');
  const [selected,setSelected]=React.useState<string>();
  const [unavailable,setUnavailable]=React.useState<string[]>([]);
  const [error,setError]=React.useState<{id:string;message:string}>();
  const showError=React.useCallback((message:string)=>{
    if(selected) setError({id:selected,message});
  },[selected]);
  const close=React.useCallback(()=>setSelected(undefined),[]);
  const hide=React.useCallback(()=>{
    if(selected) setUnavailable(previous=>[...previous,selected]);
    setSelected(undefined);
  },[selected]);
  const head=[...(detail.files ?? [])].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  // A new upload can push the last embedded file onto the next page during a refresh.
  const boundary=expanded?.files.findIndex(file=>file.id===head.at(-1)?.id) ?? -1;
  const total=detail.fileTotal ?? head.length;
  // If more files were linked than displaced here, an older PDF entered the tail. Re-read from the boundary.
  const displaced=head.length-1-boundary;
  const files=expanded && boundary>=0 && displaced>=0 && total-expanded.total===displaced
    ? [...head,...expanded.files.slice(boundary+1)] : head;
  // A receipt can replace its card and a partial list can lose its tail. Only a complete list proves removal.
  if(selected && files.length===total && !files.some(file=>file.id===selected)) setSelected(undefined);

  async function loadMore(){
    setState('loading');
    try {
      const page=await readPersonalAgentTaskFiles(clientId,detail.room.id,files.length);
      const combined=new Map([...files,...page.files].map(file=>[file.id,file]));
      setExpanded({files:[...combined.values()],total});
      setState('idle');
    } catch (error) {
      const status=(error as {status?:number})?.status;
      if(status===401 || status===403 || status===404){
        setExpanded(undefined);
        setState('denied');
      } else setState('error');
    }
  }

  if(state==='denied') return <p role="alert" className="text-sm text-danger">{t('personalAgentLoadFailed')}</p>;
  const cards=newestFileOnly?files.slice(0,1):files;
  const alert=error && <p role="alert" className="text-sm text-danger">{error.message}</p>;
  return <>
    {cards.map(file=>unavailable.includes(file.id)
      ? <p key={file.id} role="alert" className="text-sm text-danger">{t('personalPendingUnavailable')}</p>
      : <React.Fragment key={file.id}>
          <PersonalAgentFileThreadCard file={file} onOpen={()=>{setError(undefined);setSelected(file.id);}}/>
          {error?.id===file.id && alert}
        </React.Fragment>)}
    {error && !cards.some(file=>file.id===error.id) && alert}
    {selected && <PersonalAgentFiles clientId={clientId} initialFileId={selected} detailOnly
      onFileClose={close} onUnavailable={hide} showError={showError}/>}
    {!newestFileOnly && files.length<total && <button type="button" className="block text-sm text-primary"
      disabled={state==='loading'} onClick={loadMore}>
      {t(state==='loading'?'personalAgentLoading':state==='error'?'retry':'loadMore')}
    </button>}
  </>;
}
