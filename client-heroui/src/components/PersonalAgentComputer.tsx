import React from 'react';
import {Button,Input,Modal,ModalBody,ModalContent,ModalHeader} from '@heroui/react';
import {ChevronDown,FileText,Folder,Globe,Monitor,RefreshCw,Terminal} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {requestPersonalAgent,readPersonalBrowserPreview,readPersonalAgentFiles,type PersonalAgentFile,type PersonalBrowserFrame} from '../utils/personalAgent';
import type {ComputerSnapshot} from '../utils/personalComputer';
import {PersonalAgentBrowserControl} from './PersonalAgentBrowser';
import {ComputerDraftProvider,useComputerDraft} from './personalComputer/drafts';
import {LinuxWorkspace} from './personalComputer/Workspace';

// OpenMuse ComputerSheet. Native sheets use the existing web modal; all tabs and
// workspace controls follow its source. MIT notice is in personalComputer/drafts.tsx.
export function PersonalAgentComputer(props:{clientId:string;mainRoomId:string;available:boolean;initialTab?:'Desktop';isOpen:boolean;onClose:()=>void;onFiles:(file?:PersonalAgentFile)=>void}){
  return <ComputerDraftProvider key={props.clientId}><ComputerSheet {...props}/></ComputerDraftProvider>;
}
function ComputerSheet({clientId,available,initialTab,isOpen,onClose,onFiles}:{clientId:string;mainRoomId:string;available:boolean;initialTab?:'Desktop';isOpen:boolean;onClose:()=>void;onFiles:(file?:PersonalAgentFile)=>void}){
  const {t}=useTranslation();const [tab,setTab]=useComputerDraft('tab');
  React.useEffect(()=>{if(isOpen && initialTab)setTab(initialTab);},[isOpen,initialTab,setTab]);
  const [desktop,setDesktop]=React.useState<boolean>();
  const [busy,setBusy]=React.useState(false);
  const [url,setUrl]=React.useState('');
  const [error,setError]=React.useState('');
  const [sessions,setSessions]=React.useState<PersonalBrowserFrame['session'][]>([]);
  const [files,setFiles]=React.useState<PersonalAgentFile[]>([]);
  const [browser,setBrowser]=React.useState<{roomId:string;url?:string}>();
  const onSnapshot=React.useCallback((value:ComputerSnapshot)=>{if(value.status!=='error')setDesktop(value.provider==='e2b-desktop' && value.status==='running');},[]);
  const revision=React.useRef(0);
  const opening=React.useRef(false);
  const unavailable=t('personalPendingUnavailable');
  const fail=React.useCallback((error:unknown)=>{
    const status=(error as {status?:number})?.status;
    if(status===401 || status===403){
      revision.current++;
      opening.current=false;
      setSessions([]);setFiles([]);setBrowser(undefined);setError(unavailable);
      return;
    }
    setError(error instanceof Error?error.message:String(error));
  },[unavailable]);
  const refresh=React.useCallback(async()=>{
    const request=revision.current+1;
    revision.current=request;
    try{
      const [browsers,documents]=await Promise.all([
        requestPersonalAgent<{sessions:PersonalBrowserFrame['session'][]}>(clientId,'/browsers'),
        readPersonalAgentFiles(clientId),
      ]);
      if(request!==revision.current)return;
      setSessions(browsers.sessions);setFiles(documents.files);setError('');
    }catch(error){if(request===revision.current)fail(error);}
  },[clientId,fail]);
  React.useEffect(()=>{
    if(!isOpen)return;
    void refresh();
    const timer=setInterval(()=>{if(!document.hidden)void refresh();},10000);
    return()=>{revision.current++;opening.current=false;clearInterval(timer);};
  },[isOpen,refresh]);
  const shown=desktop===false && tab==='Desktop'?'Terminal':tab;
  const tabs=desktop?['Browser','Desktop','Terminal','Files'] as const:['Browser','Terminal','Files'] as const;
  const openBrowser=async()=>{
    if(busy || !url.trim())return;
    opening.current=true;
    setBusy(true);setError('');
    try{
      const saved=await requestPersonalAgent<PersonalBrowserFrame>(clientId,'/browsers','POST',{url:/^https?:\/\//i.test(url)?url:`https://${url}`});
      if(opening.current)setBrowser({roomId:saved.session.roomId});
    }catch(error){if(opening.current)fail(error);}finally{opening.current=false;setBusy(false);}
  };
  const refreshButton = <Button isIconOnly variant="light" className="min-w-11" aria-label={t('refresh')} onPress={()=>void refresh()}><RefreshCw size={16}/></Button>;
  return <>
    <Modal isOpen={isOpen && !browser} onClose={onClose} size="4xl" scrollBehavior="inside" classNames={{base:'max-h-[90dvh] bg-content1'}}>
      <ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere]">
        <ModalHeader className="pr-12"><h2>{t('personalComputerTitle')}</h2></ModalHeader>
        <ModalBody className="gap-4 pb-6 [&_button]:min-h-11 [&_button]:rounded-lg">
          <div className="flex flex-wrap gap-1 border-b border-divider pb-1" role="tablist" aria-label={t('personalComputerTabs')}>
            {tabs.map(item=>{
              const TabIcon={Browser:Globe,Desktop:Monitor,Terminal,Files:Folder}[item];
              return <Button key={item} size="sm" role="tab" aria-selected={shown===item} variant="light" className="min-w-11 gap-1 px-2 aria-selected:font-semibold aria-selected:text-secondary aria-selected:underline aria-selected:underline-offset-4"
                onPress={()=>setTab(item)} startContent={<TabIcon size={16} aria-hidden="true"/>}>{t(`personalComputerTab_${item}`)}</Button>;
            })}
          </div>
          <div className={shown==='Browser'?'hidden':''}>{isOpen && <LinuxWorkspace clientId={clientId} tab={shown==='Browser'?'Terminal':shown} onSnapshot={onSnapshot} onDocument={file=>{onClose();onFiles(file);}}/>}</div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          {shown==='Browser'?<>
            <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();void openBrowser();}}>
              <Input className="min-w-0 basis-full sm:basis-48 sm:flex-1" variant="bordered" labelPlacement="outside" label={t('personalComputerWebsiteAddress')} value={url} onValueChange={setUrl} placeholder="https://example.com" autoCapitalize="none" type="url"/>
              <Button type="submit" color="secondary" isLoading={busy} isDisabled={!available || !url.trim()}>{t('personalComputerOpenBrowser')}</Button>
              {refreshButton}
            </form>
            <p className="text-xs text-default-600">{t(available?'personalComputerBrowserSessionsHint':'personalComputerBrowserOfflineHint')}</p>
            {[...sessions].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(session=><PersonalAgentBrowserSessionCard key={session.id} clientId={clientId} session={session} onOpen={()=>setBrowser({roomId:session.roomId})}/>)}
          </>:shown==='Files'?<section className="border-t border-divider pt-2">
            <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{t('personalComputerDocuments')}</h3>{refreshButton}</div>
            {files.map(file=><Button key={file.id} variant="light" className="h-auto w-full justify-start whitespace-normal py-2 text-left" onPress={()=>{onClose();onFiles(file);}} startContent={<FileText size={16} className="shrink-0"/>}>{file.name}</Button>)}
            <Button variant="flat" onPress={()=>{onClose();onFiles();}}>{t('personalFilesImport')}</Button>
          </section>:null}
        </ModalBody>
      </ModalContent>
    </Modal>
    {browser && <PersonalAgentBrowserControl clientId={clientId} roomId={browser.roomId} initialUrl={browser.url} isOpen={isOpen} onClose={()=>{setBrowser(undefined);onClose();void refresh();}}/>}
  </>;
}

type SessionProps={clientId:string;session:PersonalBrowserFrame['session'];onOpen:()=>void};

export function PersonalAgentBrowserSessionCard(props:SessionProps){
  const {clientId,session}=props;
  return <BrowserSessionRow key={JSON.stringify([clientId,session.roomId,session.id])} {...props}/>;
}

function BrowserSessionRow({clientId,session,onOpen}:SessionProps){
  const {t}=useTranslation();
  const titleId=React.useId(),detailsId=React.useId(),panelId=React.useId();
  const [expanded,setExpanded]=React.useState(false);
  const [denied,setDenied]=React.useState(false);
  const closed = session.status==='closed';
  const reconnect = session.status==='error';
  const url=closed ? undefined : session.previewUrl;
  React.useEffect(()=>{if(!url)setExpanded(false);},[url]);
  if(denied)return <p role="alert" className="text-sm text-default-600">{t('personalPendingUnavailable')}</p>;

  const title=session.title.trim() || session.url || t('personalBrowser');
  const label=t('personalBrowserSessionPreview',{title});
  const address=session.url.split(/(?=[/?&#])/).map((part,i)=>
    <React.Fragment key={i}>{i>0 && <wbr/>}{part}</React.Fragment>);
  const summary=<span className="min-w-0 flex-1">
    <span className="flex items-center justify-between gap-2">
      <span id={titleId} className="min-w-0 text-sm font-semibold">{title===session.url ? address : title}</span>
      {url && <ChevronDown size={16} className={expanded?'shrink-0 rotate-180':'shrink-0'} aria-hidden="true"/>}
    </span>
    <span id={detailsId} className="block text-xs text-default-600">
      {title!==session.url && <span className="block">{address}</span>}
      {(closed || reconnect) && t(closed?'personalBrowserSessionClosed':'personalBrowserSessionReconnect')}
    </span>
  </span>;
  return <section data-testid="personal-browser-session" className="min-w-0 border-t border-divider py-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 className="min-w-0 flex-1 basis-28">
        {url ? <button type="button" aria-expanded={expanded} aria-controls={panelId} aria-label={label} aria-describedby={detailsId}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg text-left hover:bg-default-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
          onClick={()=>setExpanded(value=>!value)}>
          {summary}
        </button> : summary}
      </h3>
      <Button size="sm" variant="flat" className="min-h-11 rounded-lg" aria-describedby={titleId} onPress={onOpen}>
        {t(closed?'personalBrowserSessionReopen':reconnect?'personalBrowserSessionReconnectButton':'personalBrowserTakeControl')}
      </Button>
    </div>
    {url && <div id={panelId} hidden={!expanded} className="mt-2">
      {expanded && <SessionPreview key={url} clientId={clientId} url={url} label={label} setDenied={setDenied}/>}
    </div>}
  </section>;
}

function SessionPreview({clientId,url,label,setDenied}:{clientId:string;url:string;label:string;setDenied:(value:boolean)=>void}){
  const {t}=useTranslation();
  const [src,setSrc]=React.useState<string>();
  const [failed,setFailed]=React.useState(false);
  const [attempt,setAttempt]=React.useState(0);
  React.useEffect(()=>{
    let live=true,objectUrl:string|undefined;
    void readPersonalBrowserPreview(clientId,url).then(blob=>{
      if(!live)return;
      objectUrl=URL.createObjectURL(blob);
      setSrc(objectUrl);
    }).catch(error=>{
      if(!live)return;
      if(error?.status===401 || error?.status===403)setDenied(true);
      else setFailed(true);
    });
    return()=>{live=false;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[clientId,url,setDenied,attempt]);
  if(failed)return <div className="flex flex-wrap items-center gap-2">
    <p role="alert" className="text-sm text-default-600">{t('personalBrowserSessionPreviewFailed')}</p>
    <Button size="sm" variant="light" className="min-h-11 rounded-lg" onPress={()=>{setFailed(false);setAttempt(n=>n+1);}}>{t('retry')}</Button>
  </div>;
  return src ? <img src={src} alt={label} className="h-auto w-full rounded-lg"/> :
    <p role="status" className="text-sm text-default-600">{t('personalAgentLoading')}</p>;
}
