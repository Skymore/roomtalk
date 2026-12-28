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
import {ChevronRight, FileText} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {readPersonalAgentTaskFiles,type PersonalAgentFile,type PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentFiles} from './PersonalAgentFiles';
function PersonalAgentFileThreadCard({file,onOpen}:{file:PersonalAgentFile;onOpen:()=>void}){
  const {t}=useTranslation();
  const summary=React.useId();
  return <button type="button" aria-label={`${t('personalResultOpen')}: ${file.name}`} aria-describedby={summary}
    className="flex min-h-11 w-full max-w-[440px] items-center gap-2 rounded-lg bg-content2 p-3 text-start text-sm hover:bg-content3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-secondary"
    onClick={onOpen} data-testid="personal-file-thread-card">
    <FileText size={17} className="mt-0.5 shrink-0 self-start text-secondary" aria-hidden/>
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <span className="block font-semibold">{file.name}</span>
      <span id={summary} className="mt-1 block space-y-1 text-xs text-default-600">
        {file.fields.length ? file.fields.slice(0,4).map(field=><span key={field.name} className="flex justify-between gap-3">
          <span>{field.name.replace(/_/g,' ')}</span>
          <span className="text-end text-foreground">{field.type==='checkbox'
            ? t(field.value==='true'||field.value==='Yes'?'personalTaskChecked':'personalTaskUnchecked')
            : field.value || '—'}</span>
        </span>) : t('personalFilesPages',{count:file.pageCount})}
      </span>
    </span>
    <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden/>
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
