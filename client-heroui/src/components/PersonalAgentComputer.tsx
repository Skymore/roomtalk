import React from 'react';
import {Button,Input,Modal,ModalBody,ModalContent,ModalHeader} from '@heroui/react';
import {FileText,Folder,Globe,Monitor,RefreshCw,Terminal} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {requestPersonalAgent,readPersonalBrowserPreview,readPersonalAgentFiles,type PersonalAgentFile,type PersonalBrowserFrame} from '../utils/personalAgent';
import type {ComputerSnapshot} from '../utils/personalComputer';
import {PersonalAgentBrowserControl} from './PersonalAgentBrowser';
import {ComputerDraftProvider,useComputerDraft} from './personalComputer/drafts';
import {LinuxWorkspace} from './personalComputer/Workspace';

// OpenMuse ComputerSheet. Native sheets use the existing web modal; all tabs and
// workspace controls follow its source. MIT notice is in personalComputer/drafts.tsx.
export function PersonalAgentComputer(props:{clientId:string;mainRoomId:string;available:boolean;initialTab?:'Desktop';isOpen:boolean;onClose:()=>void;onFiles:(file?:PersonalAgentFile)=>void}){
  return <ComputerDraftProvider><ComputerSheet {...props}/></ComputerDraftProvider>;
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
  const refresh=React.useCallback(async()=>{
    try{const [browsers,documents]=await Promise.all([requestPersonalAgent<{sessions:PersonalBrowserFrame['session'][]}>(clientId,'/browsers'),readPersonalAgentFiles(clientId)]);setSessions(browsers.sessions);setFiles(documents.files);setError('');}catch(error){setError(error instanceof Error?error.message:String(error));}
  },[clientId]);
  React.useEffect(()=>{if(!isOpen)return;void refresh();const timer=setInterval(()=>{if(!document.hidden)void refresh();},10000);return()=>clearInterval(timer);},[isOpen,refresh]);
  const shown=desktop===false && tab==='Desktop'?'Terminal':tab;
  const tabs=desktop?['Browser','Desktop','Terminal','Files'] as const:['Browser','Terminal','Files'] as const;
  const openBrowser=async()=>{if(busy || !url.trim())return;setBusy(true);setError('');try{const saved=await requestPersonalAgent<PersonalBrowserFrame>(clientId,'/browsers','POST',{url:/^https?:\/\//i.test(url)?url:`https://${url}`});await refresh();setBrowser({roomId:saved.session.roomId});}catch(error){setError(error instanceof Error?error.message:String(error));}finally{setBusy(false);}};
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

export function PersonalAgentBrowserSessionCard({clientId,session,onOpen}:{clientId:string;session:PersonalBrowserFrame['session'];onOpen:()=>void}){
  const {t}=useTranslation(),[preview,setPreview]=React.useState<string>(),[failed,setFailed]=React.useState(false);
  React.useEffect(()=>{
    let live=true,objectUrl:string|undefined;setPreview(undefined);setFailed(false);
    if(session.previewUrl && session.status!=='closed')void readPersonalBrowserPreview(clientId,session.previewUrl).then(blob=>{objectUrl=URL.createObjectURL(blob);if(live)setPreview(objectUrl);else URL.revokeObjectURL(objectUrl);}).catch(()=>{if(live)setFailed(true);});
    return()=>{live=false;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[clientId,session.previewUrl,session.updatedAt,session.status]);
  const closed = session.status==='closed';
  const reconnect = session.status==='error';
  return <section className="space-y-2 border-t border-divider py-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1 basis-40">
        <h3 className="text-sm font-semibold">{session.title || t('personalBrowser')}</h3>
        {session.title!==session.url && <p className="break-all text-xs text-default-600">{session.url}</p>}
        {(closed || reconnect) && <p className="text-xs text-default-600">{t(closed?'personalBrowserSessionClosed':'personalBrowserSessionReconnect')}</p>}
      </div>
      <Button variant="flat" className="min-h-11 rounded-lg" onPress={onOpen}>{t(closed?'personalBrowserSessionReopen':reconnect?'personalBrowserSessionReconnectButton':'personalBrowserTakeControl')}</Button>
    </div>
    {preview && <img src={preview} alt={t('personalBrowserSessionPreview',{title:session.title})} className="h-auto w-full rounded-lg"/>}
    {failed && <p className="text-sm text-default-600">{t('personalBrowserSessionPreviewFailed')}</p>}
  </section>;
}
