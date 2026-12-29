import React from 'react';
import {Button,Spinner} from '@heroui/react';
import {Icon} from '@iconify/react';
import {useTranslation} from 'react-i18next';
import {readComputer,changeComputer,type ComputerSnapshot} from '../../utils/personalComputer';
import type {PersonalDesktopStep} from '../../utils/personalDesktopSteps';
import {DesktopStream} from './DesktopStream';

// OpenMuse desktop-tool-card.tsx. Only the newest step mounts a live VNC viewer.
// MIT notice is in drafts.tsx in this directory.
export function DesktopToolCard({clientId,step,live,onOpen}:{clientId:string;step:PersonalDesktopStep;live:boolean;onOpen?:()=>void}){
  const {t}=useTranslation();
  const [snapshot,setSnapshot]=React.useState<ComputerSnapshot>();
  const [statusFailed,setStatusFailed]=React.useState(false);
  const [startError,setStartError]=React.useState('');
  const [starting,setStarting]=React.useState(false);
  const [denied,setDenied]=React.useState(false);
  const handleDenied=React.useCallback((error:unknown)=>{
    const status=(error as {status?:number})?.status;
    if(status!==401 && status!==403)return false;
    setDenied(true);
    setSnapshot(undefined);
    setStatusFailed(false);
    setStartError('');
    return true;
  },[]);
  React.useEffect(()=>{
    if(!live || starting || denied)return;
    let alive=true,pending=false,running=false;
    const refresh=async()=>{
      if(pending || document.hidden)return;pending=true;
      try{
        const value=await readComputer(clientId,'status',{history:'none'});
        if(alive){running=value.status==='running';setSnapshot(value);setStatusFailed(false);}
      }catch(error){
        if(alive && !handleDenied(error))setStatusFailed(true);
      }finally{pending=false;}
    };
    void refresh();
    const interval=setInterval(()=>{if(step.loading || running)void refresh();},5000);
    document.addEventListener('visibilitychange',refresh);
    return()=>{alive=false;clearInterval(interval);document.removeEventListener('visibilitychange',refresh);};
  },[clientId,live,starting,step.loading,denied,handleDenied]);
  async function start(){
    setStarting(true);setStartError('');
    try{setSnapshot(await changeComputer(clientId,'start',{history:'none'}));}
    catch(error){if(!handleDenied(error))setStartError(error instanceof Error?error.message:String(error));}
    finally{setStarting(false);}
  }
  const running=snapshot?.status==='running';
  return <section className="mx-auto w-full max-w-3xl space-y-3 rounded-2xl bg-content2 p-4" data-testid="personal-desktop-step">
    <div className="flex items-center gap-3"><Icon icon="lucide:monitor" className="h-6 w-6"/><div className="min-w-0 flex-1"><h3 className="text-sm font-semibold">{t('personalComputerTab_Desktop')}</h3><p className="truncate text-xs text-default-500">{step.loading?t('personalDesktopWorking'):step.error?t('personalDesktopFailed'):step.action || t('personalDesktopStep')}</p></div>{step.loading && <Spinner size="sm"/>}</div>
    {denied && live && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-danger">{t('personalComputerUnavailable')}</p>
      <Button variant="light" className="min-h-11 rounded-lg" onPress={()=>{setSnapshot(undefined);setDenied(false);}}>{t('retry')}</Button>
    </div>}
    {step.error && <p role="alert" className="text-sm text-danger">{step.error}</p>}
    {live && statusFailed && <p role="alert" className="text-sm text-danger">{t('personalComputerStatusFailed')}</p>}
    {live && !denied && snapshot && (running
      ? <DesktopStream clientId={clientId} running onDenied={handleDenied}/>
      : <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-default-600">{t('personalDesktopOffline')}</p>
        {snapshot.enabled && <Button className="min-h-11 rounded-lg" isLoading={starting} onPress={()=>void start()}>{t('personalComputerStart')}</Button>}
        {startError && <p role="alert" className="w-full text-sm text-danger">{startError}</p>}
      </div>)}
    {onOpen && !denied && <Button size="sm" onPress={onOpen}>{t('personalDesktopOpenTab')}</Button>}
  </section>;
}
