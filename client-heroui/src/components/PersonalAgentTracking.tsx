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

Ported from OpenMuse GoalsScreen tracking list, MonitorForm and MonitorCard in agent-ui.tsx (73a7149).
*/
import React from 'react';
import {Button,Input,Modal,ModalContent,ModalHeader,ModalBody} from '@heroui/react';
import {Check,ChevronRight,CircleStop,Globe,Pause,Plus} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {visibleFieldLabel} from '../utils/accessibility';
import {useInertOnExit} from '../hooks/useInertOnExit';
import {readPersonalAgentWatch,readPersonalAgentWatches,createPersonalAgentWatch,controlPersonalAgentWatch,type PersonalAgentWatch} from '../utils/personalAgent';
import {PersonalSourceLink} from './PersonalInlineTools';

type WatchPage={watches:PersonalAgentWatch[];total:number};
type WatchRead={more:boolean;created:Set<string>};

const latest=(current:PersonalAgentWatch|undefined,incoming:PersonalAgentWatch)=>
  current && Date.parse(current.updatedAt)>Date.parse(incoming.updatedAt)?current:incoming;

function recordWatch(page:WatchPage,saved:PersonalAgentWatch,create=false):WatchPage{
  const {watches,total}=page;
  if(watches.some(item=>item.id===saved.id)){
    return {total,watches:watches.map(item=>item.id===saved.id?latest(item,saved):item)};
  }
  // Creating the same URL and condition returns the existing watch, even on an unloaded page.
  const last=watches.at(-1);
  if(!create || (last && total>watches.length && Date.parse(saved.createdAt)<=Date.parse(last.createdAt)))return page;
  return {total:total+1,watches:[saved,...watches]};
}

async function readWatchWindow(clientId:string,previous:WatchPage,request:WatchRead) {
  // An insert can move the last item of one page onto the next. Realign once from the top.
  for(let attempt=0;attempt<2;attempt++){
    const first=request.more && !attempt?previous:await readPersonalAgentWatches(clientId,0);
    const watches=first.watches.slice();
    const ids=new Set(watches.map(item=>item.id));
    // A new first row must not push an open detail off the end of the loaded window.
    const growth=previous.watches.length>=50?Math.max(0,first.total-previous.total):0;
    while(watches.length<=first.total){
      // A user can ask for another page while a background read is pending.
      const target=Math.max(50,previous.watches.length+growth+(request.more?50:0));
      const limit=Math.min(first.total,target);
      if(watches.length>=limit)return {watches:watches.slice(0,limit),total:first.total};
      const next=await readPersonalAgentWatches(clientId,watches.length);
      if(next.total!==first.total || !next.watches.length || next.watches.some(item=>ids.has(item.id)))break;
      watches.push(...next.watches);
      next.watches.forEach(item=>ids.add(item.id));
    }
  }
}

export function PersonalWatchSummary({watch}:{watch:PersonalAgentWatch}){
  const {t,i18n}=useTranslation();
  return <div className="text-sm">
    {/^https?:\/\//i.test(watch.url) ? <PersonalSourceLink url={watch.url}/> : <p>{watch.url}</p>}
    <p>{t(watch.condition==='change'?'personalWatchChange':watch.condition==='contains'?'personalWatchContainsSummary':'personalWatchPriceSummary',{value:watch.value})}</p>
    <p className="mt-2 text-xs text-default-600">{t('personalWatchSourceChecks',{minutes:watch.intervalMinutes,count:watch.checks})}</p>
    <p className="mt-1 text-xs text-default-600">{t('personalWatchLastChecked',{time:watch.lastCheckedAt?new Date(watch.lastCheckedAt).toLocaleString(i18n.language):'—'})}</p>
  </div>;
}

export const PersonalAgentTracking:React.FC<{clientId:string;showError:(message:string)=>void;accessLost:(error:unknown)=>boolean;onTask:(id:string)=>void}>=({clientId,showError,accessLost,onTask})=>{
  const {t,i18n}=useTranslation();
  const [page,setPage]=React.useState<WatchPage>({watches:[],total:0});
  const {watches,total}=page;
  const [loading,setLoading]=React.useState(false),[creating,setCreating]=React.useState(false);
  const [busy,setBusy]=React.useState<{id?:string;action:string}>();
  const [selected,setSelected]=React.useState<string>();
  const [showAll,setShowAll]=React.useState(false);
  const [createError,setCreateError]=React.useState('');
  const [controlError,setControlError]=React.useState<{id:string;message:string;retryRead?:boolean}>();
  const fieldId=React.useId();
  const createHint=React.useRef<HTMLParagraphElement>(null);
  const watchStatus=React.useRef<HTMLParagraphElement>(null);
  const [title,setTitle]=React.useState(''),[url,setUrl]=React.useState(''),[condition,setCondition]=React.useState<PersonalAgentWatch['condition']>('change');
  const [value,setValue]=React.useState(''),[interval,setInterval]=React.useState('15');
  const live=React.useRef(true),pending=React.useRef<WatchRead>(),loaded=React.useRef(page);
  loaded.current=page;
  React.useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  const refresh=React.useCallback(async (more=false,background=false)=>{
    if(pending.current){
      if(more){pending.current.more=true;setLoading(true);}
      return;
    }
    const request={more,created:new Set<string>()};
    pending.current=request;
    if(!background)setLoading(true);
    try {
      const found=await readWatchWindow(clientId,loaded.current,request);
      if(!live.current || !found)return;
      setPage(previous=>{
        const current=new Map(previous.watches.map(item=>[item.id,item]));
        const rows=found.watches.map(item=>latest(current.get(item.id),item));
        let result={watches:rows,total:found.total};
        for(const id of request.created){
          const saved=current.get(id);
          if(saved)result=recordWatch(result,saved,true);
        }
        return result;
      });
    }catch(error){
      if(!live.current || accessLost(error))return;
      if(!background || request.more)showError(error instanceof Error ? error.message : String(error));
    }
    finally{pending.current=undefined;if(live.current)setLoading(false)}
  },[clientId,showError,accessLost]);
  React.useEffect(()=>{void refresh();const timer=window.setInterval(()=>{if(!document.hidden)void refresh(false,true)},15000);return()=>window.clearInterval(timer)},[refresh]);
  const watch=watches.find(item=>item.id===selected);
  const createDialog=useInertOnExit(creating);
  const watchDialog=useInertOnExit(Boolean(watch));
  const saving=busy?.action==='create';
  const watchAction=busy?.id===selected?busy?.action:undefined;
  const failure=controlError?.id===selected?controlError:undefined;
  const create=async()=>{
    if(busy || createDialog.current?.inert)return;
    const minutes=Number(interval);
    if(!Number.isInteger(minutes)||minutes<1||minutes>10080){setCreateError(t('personalWatchIntervalError'));return;}
    if(createDialog.current?.contains(document.activeElement))createHint.current?.focus();
    setBusy({action:'create'});
    setCreateError('');
    try{
      const saved=await createPersonalAgentWatch(clientId,{title:title.trim(),url:url.trim(),condition,value,intervalMinutes:minutes});
      if(!live.current)return;
      if(!loaded.current.watches.some(item=>item.id===saved.watch.id))pending.current?.created.add(saved.watch.id);
      setPage(previous=>recordWatch(previous,saved.watch,true));
      setCreating(false);
      setTitle('');setUrl('');setValue('');setCondition('change');setInterval('15');
    }catch(error){if(live.current && !accessLost(error))setCreateError(error instanceof Error?error.message:String(error));}
    finally{if(live.current)setBusy(undefined);}
  };
  const readAfterConflict=async(id:string)=>{
    try{
      const {watches:[current]}=await readPersonalAgentWatch(clientId,id);
      if(!live.current)return;
      if(!current){
        setSelected(previous=>previous===id?undefined:previous);
        showError(t('personalPendingUnavailable'));
        void refresh();
        return;
      }
      setPage(previous=>recordWatch(previous,current));
      setControlError({id,message:t('personalWatchChanged')});
    }catch(error){
      if(live.current && !accessLost(error))setControlError({id,message:t('personalTaskRefreshFailed'),retryRead:true});
    }
  };
  const act=async(watch:PersonalAgentWatch,action:'pause'|'resume'|'check'|'stop'|'refresh')=>{
    if(busy || watchDialog.current?.inert)return;
    if(watchDialog.current?.contains(document.activeElement))watchStatus.current?.focus();
    setBusy({id:watch.id,action});
    try{
      if(action==='refresh'){
        await readAfterConflict(watch.id);
        return;
      }
      setControlError(undefined);
      const saved=await controlPersonalAgentWatch(clientId,watch,action);
      if(live.current)setPage(previous=>recordWatch(previous,saved.watch));
    }catch(error){
      if(!live.current || accessLost(error))return;
      if((error as {status?:number})?.status===409)await readAfterConflict(watch.id);
      else setControlError({id:watch.id,message:error instanceof Error?error.message:String(error)});
    }
    finally{if(live.current)setBusy(undefined);}
  };
  return <section aria-label={t('personalAgentTracking')} className="[&_button]:min-h-11">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t('personalAgentTracking')}</h3>
      <Button size="sm" color="secondary" variant="light" className="rounded-lg" startContent={<Plus size={16} aria-hidden="true" />}
        onPress={()=>setCreating(true)}>
        {t('personalWatchTrack')}
      </Button>
    </div>
    <div className="divide-y divide-divider">
      {(showAll?watches:watches.slice(0,3)).map(item=><button key={item.id} type="button" data-testid="personal-watch-card"
        aria-label={t('personalWatchOpen',{title:item.title})} aria-describedby={fieldId+'-status-'+item.id}
        className="flex w-full items-center gap-3 py-3 text-left" onClick={()=>setSelected(item.id)}>
        <span className="shrink-0 text-default-600" aria-hidden="true">{item.status==='active'?<Globe size={18}/>:item.status==='paused'?<Pause size={18}/>:<CircleStop size={18}/>}</span>
        <span className="min-w-0 flex-1">
          <span className="block [overflow-wrap:anywhere]">{item.title}</span>
          <span id={fieldId+'-status-'+item.id} className="mt-0.5 block text-sm text-default-600">{item.status==='active'?t('personalWatchChecking',{minutes:item.intervalMinutes}):t(item.status==='stopped'?'personalWatchStopped':'personalWatchPaused')}</span>
        </span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-default-500"/>
      </button>)}
    </div>
    {total>3 && <Button size="sm" isLoading={loading} onPress={()=>{setShowAll(!showAll);if(!showAll && watches.length<total)void refresh(true);}}>{t(showAll?'personalWatchShowLess':'personalWatchShowMore',{count:total-3})}</Button>}
    {showAll && watches.length<total && <Button size="sm" isLoading={loading} onPress={()=>void refresh(true)}>{t('loadMore')}</Button>}
    <Modal ref={createDialog} isOpen={creating} onClose={()=>setCreating(false)} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg"><ModalHeader className="pr-12">{t('personalWatchCreateTitle')}</ModalHeader><ModalBody className="pb-6"><form className="flex flex-col gap-4" onSubmit={event=>{event.preventDefault();void create();}}>
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-title',t('personalWatchSourceTitle'))} value={title} onValueChange={setTitle} maxLength={160}/>
        <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-url',t('personalWatchSourceURL'))} value={url} onValueChange={setUrl} maxLength={4096} autoCapitalize="none" autoCorrect="off" placeholder="https://example.com/product"/>
        <fieldset className="min-w-0"><legend className="mb-2 text-sm">{t('personalWatchNotifyWhen')}</legend><div className="flex flex-wrap gap-2">{(['change','contains','price_below'] as const).map(item=><Button key={item} isDisabled={saving} size="sm" variant="flat" color={condition===item?'secondary':'default'} aria-pressed={condition===item} startContent={condition===item && <Check size={16} aria-hidden="true"/>} onPress={()=>setCondition(item)}>{t(item==='change'?'personalWatchSourceChange':item==='contains'?'personalWatchSourceContains':'personalWatchSourcePrice')}</Button>)}</div></fieldset>
        {condition!=='change' && <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-value',t(condition==='contains'?'personalWatchSourceText':'personalWatchSourcePriceValue'))} value={value} onValueChange={setValue}/>}
        <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-interval',t('personalWatchSourceInterval'))} value={interval} onValueChange={setInterval} inputMode="numeric"/>
      </fieldset>
      <p ref={createHint} tabIndex={-1} className="text-xs text-default-600">{t('personalWatchSourceHint')}</p>
      {createError && <p role="alert" className="text-sm text-danger">{createError}</p>}
      <Button type="submit" color="secondary" isLoading={saving} isDisabled={Boolean(busy)||!title.trim()||!url.trim()||(condition!=='change'&&!value.trim())}>{t('personalWatchStart')}</Button>
    </form></ModalBody></ModalContent></Modal>
    <Modal ref={watchDialog} isOpen={Boolean(watch)} onClose={()=>setSelected(undefined)} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg"><ModalHeader className="pr-12">{watch?.title}</ModalHeader><ModalBody className="pb-6">{watch && <div className="space-y-2">
      <PersonalWatchSummary watch={watch}/>
      {watch.status==='active' && <p className="text-xs text-default-600">{t('personalWatchSourceNext',{time:watch.nextCheckAt?new Date(watch.nextCheckAt).toLocaleString(i18n.language):'—'})}</p>}
      {watch.lastExcerpt && <p className="line-clamp-5 whitespace-pre-wrap border-t border-divider pt-3 text-sm">{watch.lastExcerpt}</p>}
      <p ref={watchStatus} tabIndex={-1} className="font-medium">{t(watch.status==='active'?'personalWatchActive':watch.status==='stopped'?'personalWatchStopped':'personalWatchPaused')}</p>
      {(failure || watch.error) && <p role="alert" className="text-sm text-danger">{failure?.message || watch.error}</p>}
      {failure?.retryRead ? <Button size="sm" variant="flat" isDisabled={Boolean(busy)} isLoading={watchAction==='refresh'} onPress={()=>void act(watch,'refresh')}>{t('refresh')}</Button>
      : watch.status!=='stopped' && <div className="flex flex-wrap gap-2 border-t border-divider pt-3">
        <Button size="sm" variant="flat" isLoading={watchAction==='pause'||watchAction==='resume'} isDisabled={Boolean(busy)} onPress={()=>void act(watch,watch.status==='active'?'pause':'resume')}>{t(watch.status==='active'?'personalAgentPause':'personalAgentResume')}</Button>
        <Button size="sm" color="secondary" className="h-auto whitespace-normal" isLoading={watchAction==='check'} isDisabled={Boolean(busy)} onPress={()=>void act(watch,'check')}>{t(watch.status==='paused'?'personalWatchCheckAndResume':'personalWatchCheckNow')}</Button>
        <Button size="sm" color="danger" variant="light" isLoading={watchAction==='stop'} isDisabled={Boolean(busy)} onPress={()=>void act(watch,'stop')}>{t('personalWatchStop')}</Button>
      </div>}
      <Button size="sm" variant="light" onPress={()=>{setSelected(undefined);onTask(watch.roomId);}}>{t('personalUpdateViewTask')}</Button>
    </div>}</ModalBody></ModalContent></Modal>
  </section>;
};
