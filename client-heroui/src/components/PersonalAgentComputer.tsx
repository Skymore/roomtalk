import React from 'react';
import {Button,Input,Modal,ModalBody,ModalContent,ModalHeader} from '@heroui/react';
import {ChevronDown,Folder,Globe,Monitor,RefreshCw,Terminal} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {useInertOnExit} from '../hooks/useInertOnExit';
import {requestPersonalAgent,readPersonalBrowserPreview,readPersonalAgentFiles,type PersonalAgentFile,type PersonalBrowserFrame} from '../utils/personalAgent';
import type {CodexConnectionState} from '../utils/codexConnection';
import type {ComputerSnapshot} from '../utils/personalComputer';
import {PersonalAgentBrowserControl} from './PersonalAgentBrowser';
import {ComputerDraftProvider,useComputerDraft} from './personalComputer/drafts';
import {LinuxWorkspace} from './personalComputer/Workspace';

type DocumentPage = {files: PersonalAgentFile[]; total: number};
type ComputerProps = {
  clientId:string; mainRoomId:string; connection:CodexConnectionState; onConnectionAction:()=>void;
  initialTab?:'Desktop'; isOpen:boolean; onClose:()=>void; onFiles:(file?:PersonalAgentFile)=>void;
};

// OpenMuse ComputerSheet. Native sheets use the existing web modal; all tabs and
// workspace controls follow its source. MIT notice is in personalComputer/drafts.tsx.
export function PersonalAgentComputer(props:ComputerProps){
  return <ComputerDraftProvider key={props.clientId}><ComputerSheet {...props}/></ComputerDraftProvider>;
}
function ComputerSheet({clientId,connection,onConnectionAction,initialTab,isOpen,onClose,onFiles}:ComputerProps){
  const {t}=useTranslation();const [tab,setTab]=useComputerDraft('tab');
  const [opened,setOpened]=React.useState(false);
  React.useEffect(()=>{
    if(isOpen && initialTab)setTab(initialTab);
    setOpened(isOpen);
  },[isOpen,initialTab,setTab]);
  const [desktop,setDesktop]=React.useState<boolean>();
  const [busy,setBusy]=React.useState(false);
  const [url,setUrl]=React.useState('');
  const address=React.useRef<HTMLInputElement>(null);
  const [browser,setBrowser]=React.useState<{roomId:string;url?:string}>();
  const showComputer=isOpen && !browser;
  const computerDialog=useInertOnExit(showComputer);
  const onSnapshot=React.useCallback((value:ComputerSnapshot)=>{if(value.status!=='error')setDesktop(value.provider==='e2b-desktop' && value.status==='running');},[]);
  const selected=!opened && initialTab ? initialTab : tab;
  const shown=!desktop && selected==='Desktop'?'Terminal':selected;
  const tabs=desktop?['Browser','Desktop','Terminal','Files'] as const:['Browser','Terminal','Files'] as const;
  const active=isOpen && !browser && (shown==='Browser' || shown==='Files') ? shown : undefined;
  const [list,setList]=React.useState<{sessions:PersonalBrowserFrame['session'][]} | DocumentPage>();
  const [failure,setFailure]=React.useState<'denied'|'browserDenied'|'retry'|'more'>();
  const [loadingMore,setLoadingMore]=React.useState(false);
  const [openError,setOpenError]=React.useState('');
  const pending=React.useRef<object>();
  const opening=React.useRef(false);
  const sessions=list && 'sessions' in list ? list.sessions : [];
  const documents=list && 'files' in list ? list : undefined;
  const loading=Boolean(active && !list && !failure);
  const retryable=failure==='retry' || failure==='more';
  const unavailable=failure==='denied' || failure==='browserDenied';
  const error=unavailable ? t('personalPendingUnavailable') :
    retryable ? t(active==='Browser'?'personalComputerSessionsLoadFailed':'personalFilesLoadFailed') : openError;

  const denied=React.useCallback((error:unknown)=>{
    const status=(error as {status?:number})?.status;
    if(status!==401 && status!==403)return false;
    pending.current=undefined;
    opening.current=false;
    setLoadingMore(false);setList(undefined);setOpenError('');setFailure(active==='Browser'?'browserDenied':'denied');
    return true;
  },[active]);
  const refresh=React.useCallback(async(previous?:DocumentPage,more=false)=>{
    if(!active)return;
    const request={};
    pending.current=request;
    setLoadingMore(more);
    try{
      if(active==='Browser'){
        const result=await requestPersonalAgent<{sessions:PersonalBrowserFrame['session'][]}>(clientId,'/browsers');
        if(pending.current!==request)return;
        setList(result);
      }else{
        const page=more && previous
          ? await readPersonalAgentFiles(clientId,previous.files.length)
          : await readPersonalAgentFiles(clientId);
        if(pending.current!==request)return;
        if(!previous || page.total<previous.total){
          setList(page);
        }else{
          // Uploads on other devices prepend new files and shift offsets. Fill any gap
          // before retaining the pages already visible to the user.
          const prefix=more?[]:[...page.files];
          let total=page.total;
          while(prefix.length<total-previous.total){
            const head=await readPersonalAgentFiles(clientId,prefix.length);
            if(pending.current!==request)return;
            if(!head.files.length)break;
            prefix.push(...head.files);
            total=head.total;
          }
          const files=new Map(prefix.map(file=>[file.id,file]));
          for(const file of previous.files)if(!files.has(file.id))files.set(file.id,file);
          if(more)for(const file of page.files)files.set(file.id,file);
          setList({files:[...files.values()],total});
        }
      }
      setFailure(undefined);
    }catch(error){
      if(pending.current===request && !denied(error))setFailure(more?'more':'retry');
    }finally{
      if(pending.current===request){pending.current=undefined;setLoadingMore(false);}
    }
  },[active,clientId,denied]);

  React.useEffect(()=>{
    setList(undefined);setFailure(undefined);setOpenError('');setLoadingMore(false);
    if(!active)return;
    void refresh();
    return()=>{pending.current=undefined;opening.current=false;};
  },[active,refresh]);

  React.useEffect(()=>{
    if(!active || unavailable)return;
    const timer=setInterval(()=>{if(!document.hidden && !pending.current)void refresh(documents);},10000);
    return()=>clearInterval(timer);
  },[active,documents,refresh,unavailable]);

  const canOpen=connection==='connected' && !unavailable && Boolean(url.trim());
  const openBrowser=async()=>{
    if(busy || !canOpen)return;
    opening.current=true;
    setBusy(true);setOpenError('');
    try{
      const saved=await requestPersonalAgent<PersonalBrowserFrame>(clientId,'/browsers','POST',{url:/^https?:\/\//i.test(url)?url:`https://${url}`});
      if(opening.current)setBrowser({roomId:saved.session.roomId});
    }catch(error){
      if(opening.current && !denied(error))setOpenError(error instanceof Error?error.message:String(error));
    }finally{opening.current=false;setBusy(false);}
  };
  const id=React.useId();
  const panel=React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(()=>{if(panel.current)panel.current.scrollTop=0;},[shown]);
  function moveTab(event:React.KeyboardEvent<HTMLButtonElement>,index:number){
    const count=tabs.length;
    let next:number;
    switch(event.key){
      case 'ArrowLeft': next=(index+count-1)%count;break;
      case 'ArrowRight': next=(index+1)%count;break;
      case 'Home': next=0;break;
      case 'End': next=count-1;break;
      default:return;
    }
    event.preventDefault();
    document.getElementById(`${id}-tab-${tabs[next]}`)?.focus();
  }
  const refreshButton = <Button isIconOnly variant="light" className="min-w-11" aria-label={t('refresh')} onPress={()=>void refresh()}><RefreshCw size={16}/></Button>;
  const listStatus=error ? <div className="flex flex-wrap items-center gap-2">
    <p id={id+'-error'} role="alert" className="text-sm text-danger">{error}</p>
    {retryable && <Button size="sm" variant="light" aria-describedby={id+'-error'} onPress={()=>void refresh()}>{t('retry')}</Button>}
  </div> : loading ?
    <p role="status" className="text-sm text-default-600">{t('personalAgentLoading')}</p> : null;
  const connectionFailed=connection==='denied' || connection==='unavailable';
  const hint={
    connected:'personalComputerBrowserSessionsHint',
    checking:'personalCodexChecking',
    pending:'codexConnectionStatusConnecting',
    unavailable:'personalCodexUnavailable',
    denied:'personalCodexAccessLost',
    disconnected:'personalComputerBrowserOfflineHint',
    reauth_required:'personalComputerBrowserOfflineHint',
  }[connection];
  return <>
    <Modal ref={computerDialog} isOpen={showComputer} onClose={onClose} size="4xl" scrollBehavior="inside"
      classNames={{base:'max-h-[90dvh] bg-content1',closeButton:'flex size-11 items-center justify-center rounded-lg'}}>
      <ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere]">
        <ModalHeader className="shrink-0 pb-1 pl-4 pr-14 sm:pl-6"><h2>{t('personalComputerTitle')}</h2></ModalHeader>
        <div role="tablist" aria-label={t('personalComputerTabs')} className="flex shrink-0 border-b border-divider px-3 sm:gap-2 sm:px-6">
          {tabs.map((item,index)=>{
            const TabIcon={Browser:Globe,Desktop:Monitor,Terminal,Files:Folder}[item];
            return <button key={item} type="button" role="tab" id={`${id}-tab-${item}`} aria-controls={`${id}-panel-${item}`}
              aria-selected={shown===item} tabIndex={shown===item?0:-1} onKeyDown={event=>moveTab(event,index)} onClick={()=>setTab(item)}
              className="flex min-h-11 min-w-11 flex-1 items-center justify-center gap-1.5 border-b-2 border-transparent text-xs text-default-600 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary aria-selected:border-secondary aria-selected:font-semibold aria-selected:text-secondary sm:flex-none sm:px-3 sm:text-sm">
              <TabIcon size={16} aria-hidden="true" className="hidden sm:block"/>{t(`personalComputerTab_${item}`)}
            </button>;
          })}
        </div>
        <ModalBody className="min-h-0 gap-0 overflow-hidden p-0">
          {tabs.map(item=>item!==shown && <div key={item} role="tabpanel" id={`${id}-panel-${item}`} aria-labelledby={`${id}-tab-${item}`} hidden/>)}
          <div ref={panel} role="tabpanel" id={`${id}-panel-${shown}`} aria-labelledby={`${id}-tab-${shown}`} tabIndex={0}
            className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-6 pt-3 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-secondary sm:px-6 [&_button]:min-h-11 [&_button]:rounded-lg">
            <div hidden={shown==='Browser'} className="mb-3 empty:hidden">
              {isOpen && <LinuxWorkspace clientId={clientId} tab={shown} onSnapshot={onSnapshot}
                documents={active==='Files'?{
                  files:documents?.files ?? [],total:documents?.total ?? 0,loading,loadingMore,error,
                  retry:retryable?()=>void refresh(documents,failure==='more'):undefined,
                  onRefresh:()=>void refresh(documents),onMore:()=>void refresh(documents,true),
                  onOpen:file=>{onClose();if(file)onFiles(file);else onFiles();},
                  denied:failure==='denied',onDenied:denied,
                }:undefined}/>}
            </div>
            {shown==='Browser'?<>
              <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();void openBrowser();}}>
                <Input ref={address} className="min-w-0 basis-full sm:basis-48 sm:flex-1" variant="bordered" labelPlacement="outside" label={t('personalComputerWebsiteAddress')} value={url} onValueChange={setUrl} placeholder="https://example.com" autoCapitalize="none" type="url"/>
                <Button type="submit" color="secondary" isLoading={busy} isDisabled={!canOpen}>{t('personalComputerOpenBrowser')}</Button>
                {!retryable && refreshButton}
              </form>
              <div className="my-2 flex flex-wrap items-center gap-x-2">
                <p id={id+'-connection'} role={connectionFailed?'alert':'status'} className="min-w-0 flex-1 basis-32 text-sm text-default-600">
                  {connection==='pending' && <>{t('codexConnection')} · </>}<span>{t(hint)}</span>
                </p>
                {connection!=='connected' && connection!=='checking' &&
                  <Button size="sm" variant="light" aria-describedby={id+'-connection'} onPress={event=>{
                    if(connection==='unavailable' && (event.pointerType==='keyboard' || event.pointerType==='virtual')){
                      address.current?.focus({preventScroll:true});
                    }
                    onConnectionAction();
                  }}>
                    {t(connection==='unavailable'?'retry':'settings')}
                  </Button>}
              </div>
              {listStatus}
              {[...sessions].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(session=><PersonalAgentBrowserSessionCard key={session.id} clientId={clientId} session={session} onOpen={()=>setBrowser({roomId:session.roomId})}/>)}
            </>:null}
          </div>
        </ModalBody>
      </ModalContent>
    </Modal>
    {browser && <PersonalAgentBrowserControl clientId={clientId} roomId={browser.roomId} initialUrl={browser.url} isOpen={isOpen} onClose={()=>{setBrowser(undefined);onClose();}}/>}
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
