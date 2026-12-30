import React from 'react';
import {Button,Input,Spinner,Textarea} from '@heroui/react';
import {ChevronDown,FilePlus2,FileText,Folder,FolderPlus,RefreshCw} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {visibleFieldLabel} from '../../utils/accessibility';
import {readComputer,changeComputer,type ComputerSnapshot,type ComputerCommand,type ComputerDirectory} from '../../utils/personalComputer';
import type {PersonalAgentFile} from '../../utils/personalAgent';
import {ComputerDocuments,computerDocumentPath} from './Documents';
import {useComputerDraft} from './drafts';
import {CommandReceipt} from './CommandReceipt';
import {DesktopStream} from './DesktopStream';

// OpenMuse computer-workspace.tsx, with native controls mapped to the existing web components.
// MIT notice is in drafts.tsx in this directory.
type DocumentList = Omit<React.ComponentProps<typeof ComputerDocuments>, 'copy'> & {
  denied:boolean;
  onDenied:(error:unknown)=>boolean;
};
const panel='space-y-2 border-t border-divider pt-3';
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
type History = 'none'|'recent'|'full';
function focusPanelBeforeLoading(button:Element){
  if(button===document.activeElement)button.closest<HTMLElement>('[role="tabpanel"]')?.focus({preventScroll:true});
}
function recentCommands(snapshot:ComputerSnapshot){
  return {...snapshot,history:'recent' as const,commands:snapshot.commands.slice(0,5),hasEarlierCommands:snapshot.commands.length>5};
}
export function LinuxWorkspace({clientId,tab,onSnapshot,documents}:{clientId:string;tab:'Browser'|'Terminal'|'Files'|'Desktop';onSnapshot:(snapshot:ComputerSnapshot)=>void;documents?:DocumentList}){
  const {t}=useTranslation();
  const [snapshot,setSnapshot]=React.useState<ComputerSnapshot & {history:History}>();
  const [controlError,setControlError]=React.useState('');
  const [connectionError,setConnectionError]=React.useState<'denied'|'offline'>();
  const [commandError,setCommandError]=React.useState<{cwd?:boolean;message:string}>();
  const [busy,setBusy]=React.useState(false);
  const [executing,setExecuting]=React.useState(false);
  const [historyRequest,setHistoryRequest]=React.useState<'loading'|'failed'>();
  const historyId=React.useId();
  const fieldId=React.useId();
  const showHistory=snapshot?.history==='full';
  const history:History=tab!=='Terminal'?'none':showHistory?'full':'recent';
  const [editingCommand,setEditingCommand]=React.useState(false);
  const [command,setCommand]=useComputerDraft('command');
  const [cwd,setCwd]=useComputerDraft('cwd');
  const draftVersion=React.useRef(0);
  function editDraft(){
    draftVersion.current++;
    setCommandError(undefined);
  }

  const version=React.useRef(0),polling=React.useRef<number>(),mutations=React.useRef(0);
  const onDenied=React.useRef(documents?.onDenied);
  const denied=connectionError==='denied';
  const clearAccess=React.useCallback(()=>{
    version.current++;
    setSnapshot(undefined);
    setHistoryRequest(undefined);
    setControlError('');
    setCommandError(undefined);
    setConnectionError('denied');
  },[]);
  React.useLayoutEffect(()=>{
    onDenied.current=documents?.onDenied;
    if(documents?.denied)clearAccess();
  },[documents?.onDenied,documents?.denied,clearAccess]);
  const handleDenied=React.useCallback((error:unknown)=>{
    const status=(error as {status?:number})?.status;
    if(status!==401 && status!==403)return false;
    clearAccess();
    onDenied.current?.(error);
    return true;
  },[clearAccess]);

  const currentHistory=React.useRef(history);
  React.useLayoutEffect(()=>{currentHistory.current=history;},[history]);
  const refresh=React.useCallback(async(scope:History,expand=false)=>{
    if((!expand && polling.current===version.current) || mutations.current)return;
    const request=++version.current;
    polling.current=request;
    if(expand)setHistoryRequest('loading');
    try{
      const next=await readComputer(clientId,'status',{history:scope});
      if(request!==version.current)return;
      // A refresh can finish after the user collapses the history. Keep its status and respect the current view.
      const collapsed=scope==='full' && !expand && currentHistory.current==='recent';
      setSnapshot(collapsed?recentCommands(next):{...next,history:scope});
      setConnectionError(undefined);
      if(expand)setHistoryRequest(undefined);
    }catch(error){
      if(request!==version.current || handleDenied(error))return;
      if(expand)setHistoryRequest('failed');
      else setConnectionError('offline');
    }finally{if(polling.current===request)polling.current=undefined;}
  },[clientId,handleDenied]);
  function toggleHistory(){
    if(historyRequest==='loading' || busy || executing)return;
    if(!showHistory){void refresh('full',true);return;}
    setSnapshot(recentCommands(snapshot));
  }
  const commandActive=snapshot?.commandRunning ?? snapshot?.commands.some(item=>item.status==='running');
  // A tab change supersedes reads, never a command that is still executing.
  React.useLayoutEffect(()=>{
    if(polling.current===version.current)version.current++;
    setHistoryRequest(undefined);
    if(tab!=='Terminal')setSnapshot(current=>current && current.history!=='none'
      ? {...current,history:'none',commands:[],hasEarlierCommands:false,commandRunning:false}
      : current);
  },[tab]);
  React.useEffect(()=>{
    if(!denied)void refresh(currentHistory.current);
  },[refresh,tab,executing,busy,denied]);
  React.useEffect(()=>{
    if(denied)return;
    const poll=()=>{if(!document.hidden)void refresh(history);};
    document.addEventListener('visibilitychange',poll);
    const interval=(tab==='Desktop' && snapshot?.status==='running') || commandActive ?setInterval(poll,5000):undefined;
    return()=>{clearInterval(interval);document.removeEventListener('visibilitychange',poll);};
  },[refresh,tab,history,snapshot?.status,commandActive,denied]);
  React.useEffect(()=>()=>{version.current++;},[refresh]);
  React.useEffect(()=>{if(snapshot)onSnapshot(snapshot);},[snapshot,onSnapshot]);

  async function control(action:'start'|'stop',button:Element){
    if(busy)return;
    focusPanelBeforeLoading(button);
    setBusy(true);setControlError('');setHistoryRequest(undefined);mutations.current++;
    const operation=++version.current;
    try{
      const next=await changeComputer(clientId,action,{history});
      if(operation===version.current)setSnapshot({...next,history});
    }catch(error){
      if(operation===version.current && !handleDenied(error))setControlError(message(error));
    }finally{setBusy(false);mutations.current--;}
  }
  async function run(button:Element){
    if(!command.trim() || executing || busy || commandActive || snapshot?.history==='none')return;
    focusPanelBeforeLoading(button);
    setExecuting(true);setCommandError(undefined);setHistoryRequest(undefined);mutations.current++;
    const operation=++version.current,submitted=draftVersion.current;
    try{
      const result=await changeComputer<ComputerCommand>(clientId,'run',{command,cwd,operationId:crypto.randomUUID()});
      if(operation!==version.current)return;
      setSnapshot(current=>current?{...current,commands:[result,...current.commands.filter(item=>item.id!==result.id)]}:current);
      if(submitted===draftVersion.current){setCommand('');setEditingCommand(false);}
    }catch(error){
      if(operation!==version.current || handleDenied(error) || submitted!==draftVersion.current)return;
      const invalidPath=(error as {status?:number})?.status===422 && message(error)==='Choose an absolute path inside /workspace';
      setCommandError({cwd:invalidPath,message:message(error)});
    }finally{setExecuting(false);mutations.current--;}
  }
  const running=snapshot?.status==='running',commandRunning=executing || commandActive;
  const editing=editingCommand || command.length!==0 || !snapshot?.commands.length;
  const hasEarlier=snapshot?.hasEarlierCommands || (snapshot?.commands.length ?? 0)>5;
  if(documents?.denied)return <ComputerDocuments {...documents} onRefresh={()=>{documents.onRefresh();setConnectionError(undefined);}}/>;
  if(denied)return <div className="flex flex-wrap items-center gap-2" data-testid="personal-computer-workspace">
    <p role="alert" className="text-sm text-danger">{t('personalComputerUnavailable')}</p>
    <Button variant="light" onPress={()=>setConnectionError(undefined)}>{t('retry')}</Button>
  </div>;
  if(tab==='Files' && snapshot?.status==='unconfigured' && !snapshot.enabled && !controlError && !connectionError)return documents?<ComputerDocuments {...documents}/>:null;
  return <div className="space-y-4 [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg" data-testid="personal-computer-workspace">
    <section className="flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
      <div className="min-w-0 flex-1 basis-40">
        <h3 className="font-semibold">{t(tab==='Files'?'personalComputerWorkspaceFiles':'personalComputerLinux')}</h3>
        {snapshot ? <p className="text-sm text-default-600">{t(running?'personalComputerRunning':snapshot.status==='stopped'?'personalComputerStopped':snapshot.status==='unconfigured'?'personalComputerUnconfigured':'personalComputerConnectionError')}</p>
          : !controlError && !connectionError && <Spinner size="sm" label={t('personalAgentLoading')}/>}
        {snapshot?.message && <p className="text-xs text-default-600">{snapshot.message}</p>}
      </div>
      {snapshot?.enabled && <div className="flex flex-wrap gap-1">
        <Button color={running?'default':'secondary'} variant={running?'flat':'solid'} isLoading={busy} onPress={event=>void control(running?'stop':'start',event.target)}>{t(running?'personalComputerStop':'personalComputerStart')}</Button>
        <Button isIconOnly className="min-w-11" variant="light" aria-label={t('refresh')} isDisabled={busy} onPress={()=>{void refresh(history);setControlError('');}}><RefreshCw size={16}/></Button>
      </div>}
    </section>
    {controlError && <p role="alert" className="text-sm text-danger">{controlError}</p>}
    {connectionError && <p role="alert" className="text-sm text-danger">{t('personalComputerStatusFailed')}</p>}
    {!snapshot?.enabled && connectionError && <Button onPress={()=>{void refresh(history);setControlError('');}}>{t('retry')}</Button>}
    {snapshot?.enabled && <>
      {tab==='Terminal' && snapshot.history==='none' && !connectionError && <Spinner size="sm" label={t('personalAgentLoading')}/>}
      {tab==='Terminal' && (snapshot.history!=='none' || editingCommand || command.length>0) && <div className="space-y-4">
        {editing &&
        <div className="flex flex-col gap-3">
          <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-cwd',t('personalComputerCwd'))} value={cwd} onValueChange={value=>{editDraft();setCwd(value);}}
            isInvalid={commandError?.cwd} errorMessage={commandError?.cwd?t('personalComputerCwdInvalid'):undefined} classNames={{input:'font-mono'}} autoCapitalize="none" autoCorrect="off"/>
          {/* A self-referencing textarea can include its initial text in the accessible name. */}
          <Textarea variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-command',t('personalComputerCommand'))} placeholder={t('personalComputerCommandExample')} value={command} onValueChange={value=>{editDraft();setCommand(value);}}
            maxLength={16000} minRows={3} classNames={{input:'font-mono'}} autoCapitalize="none" autoCorrect="off" spellCheck="false"/>
          {commandError && !commandError.cwd && <p role="alert" className="text-sm text-danger">{commandError.message}</p>}
          {/[‘’“”]/.test(command) && <Button size="sm" onPress={()=>{editDraft();setCommand(text=>text.replace(/[‘’]/g,"'").replace(/[“”]/g,'"'));}}>{t('personalComputerStraightQuotes')}</Button>}
          <div className="flex flex-wrap items-center gap-3">
            <Button color="secondary" isLoading={Boolean(commandRunning)} isDisabled={!running || !command.trim() || busy || snapshot.history==='none'} onPress={event=>void run(event.target)}>{t('personalComputerRun')}</Button>
            <span className="text-xs text-default-600">{t(snapshot.network==='enabled'?'personalComputerInternetHint':'personalComputerNetworkOff')}</span>
          </div>
        </div>}
        {commandRunning && <p className="text-sm text-default-500">{t('personalComputerWorking')}</p>}
        {(!editing || hasEarlier) && <div className="flex flex-wrap items-center gap-2">
          {!editing && <Button color="secondary" isDisabled={!running || busy || commandRunning} onPress={()=>setEditingCommand(true)}>{t('personalComputerNewCommand')}</Button>}
          {hasEarlier && <button type="button" className="ml-auto flex items-center gap-2 px-2 text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
            aria-expanded={showHistory} aria-controls={historyId} aria-busy={historyRequest==='loading'}
            aria-disabled={busy || executing || historyRequest==='loading'} onClick={toggleHistory}>
            {t(showHistory?'personalComputerRecent':'personalComputerEarlier')}
            {historyRequest==='loading'?<Spinner size="sm" aria-hidden="true"/>:<ChevronDown size={16} aria-hidden="true" className={showHistory?'rotate-180':undefined}/>}
          </button>}
          {historyRequest==='failed' && <p role="alert" className="w-full text-end text-sm text-danger">{t('personalComputerHistoryFailed')}</p>}
        </div>}
        <div id={historyId} className="space-y-4">
          {snapshot.commands.slice(0,showHistory?undefined:5).map(run=><CommandReceipt key={run.id} run={run}/>)}
        </div>
      </div>}
      {snapshot.provider==='e2b-desktop' && tab==='Desktop' && (running?<div className="space-y-3"><p className="text-xs text-default-600">{t('personalComputerDesktopHint')}</p><DesktopStream clientId={clientId} running onDenied={handleDenied}/></div>:<p className="text-sm text-default-600">{t('personalComputerDesktopOffHint')}</p>)}
    </>}
    {snapshot?.enabled
      ? <ComputerFiles clientId={clientId} running={running} documents={documents} onDenied={handleDenied}/>
      : documents && <ComputerDocuments {...documents}/>}
  </div>;
}
function ComputerFiles({clientId,running,documents,onDenied}:{clientId:string;running:boolean;documents?:DocumentList;onDenied:DocumentList['onDenied']}){
  const {t}=useTranslation();const [path,setPath]=useComputerDraft('path');
  const [editor,setEditor]=useComputerDraft('editor');
  const fieldId=React.useId();
  const [directory,setDirectory]=React.useState<ComputerDirectory>();
  const active=Boolean(documents);
  const browsing=active && running && !editor;
  const copyButton=React.useRef<HTMLButtonElement>(null);
  const wasChoosing=React.useRef(false);
  const documentsRef=React.useRef(documents);
  const [copyError,setCopyError]=React.useState<{fileId:string;message:string}>();
  const [error,setError]=React.useState('');
  const [notice,setNotice]=React.useState('');
  const [busy,setBusy]=React.useState(false);
  const [loading,setLoading]=React.useState(false);
  const [retry,setRetry]=React.useState(0);
  const [folder,setFolder]=React.useState<string>();
  const [importing,setImporting]=React.useState(false);
  const mounted=React.useRef(true);React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const dirty=Boolean(editor && (editor.text!==editor.saved || editor.path!==editor.savedPath));
  React.useEffect(()=>{
    if(!browsing){setLoading(false);return;}
    let alive=true;setLoading(true);setError('');
    void readComputer<ComputerDirectory>(clientId,'list',{path})
      .then(value=>{if(alive)setDirectory(value);})
      .catch(error=>{if(alive && !onDenied(error))setError(message(error));})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[clientId,browsing,path,retry,onDenied]);
  React.useLayoutEffect(()=>{
    documentsRef.current=documents;
    if(!browsing && importing)setImporting(false);
    if(wasChoosing.current && !importing && browsing)copyButton.current?.focus();
    wasChoosing.current=importing && browsing;
  },[documents,importing,browsing]);

  async function act(action:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setError('');setNotice('');
    try{await action();}
    catch(error){if(mounted.current && !onDenied(error))setError(message(error));}
    finally{if(mounted.current)setBusy(false);}
  }
  const read=(file:string)=>act(async()=>{const content=await readComputer<{path:string;text:string}>(clientId,'read',{path:file});if(mounted.current)setEditor({...content,saved:content.text,savedPath:content.path});});
  const importDocument=(file:PersonalAgentFile)=>act(async()=>{
    if(!documents || !browsing)return;
    setCopyError(undefined);
    try{
      await changeComputer(clientId,'copy-document',{fileId:file.id,path:computerDocumentPath(path,file)});
    }catch(error){
      if(mounted.current && !onDenied(error) && documentsRef.current)setCopyError({fileId:file.id,message:message(error)});
      return;
    }
    if(mounted.current){
      setImporting(false);
      setNotice(t('personalComputerCopied'));
      setRetry(value=>value+1);
    }
  });
  const openPdf=(path:string)=>act(async()=>{const {file}=await changeComputer<{file:PersonalAgentFile}>(clientId,'import-pdf',{path});if(mounted.current)documentsRef.current?.onOpen(file);});
  const save=()=>act(async()=>{if(!editor)return;const sent=editor;await changeComputer(clientId,'write',{path:sent.path,text:sent.text});if(mounted.current){setEditor(current=>current?.path===sent.path?{...current,saved:sent.text,savedPath:sent.path}:current);setNotice(t('personalComputerSaved'));setRetry(value=>value+1);}});
  const mkdir=()=>act(async()=>{await changeComputer(clientId,'mkdir',{path:`${path}/${folder?.trim()}`});if(mounted.current){setFolder(undefined);setRetry(value=>value+1);}});
  if(!documents)return null;
  if(importing && browsing)return <ComputerDocuments {...documents} copy={{
    path,busy,error:copyError,onCancel:()=>setImporting(false),onConfirm:file=>void importDocument(file),
  }}/>;
  const feedback=<>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {notice && !dirty && <p role="status" className="text-sm text-default-600">{notice}</p>}
  </>;
  return <>
  <section className="flex flex-col gap-3" data-testid="personal-computer-files">
    {!running && <p className="text-sm text-default-500">{t('personalComputerStartFiles')}</p>}
    {editor?<>
      <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-path',t('personalComputerFilePath'))} value={editor.path} onValueChange={path=>setEditor({...editor,path})} classNames={{input:'font-mono'}} autoCorrect="off" autoCapitalize="none"/>
      <Textarea variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-contents',t('personalComputerFileContents'))} value={editor.text} onValueChange={text=>setEditor({...editor,text})}
        minRows={10} classNames={{input:'font-mono'}} autoCorrect="off" autoCapitalize="none" spellCheck="false"/>
      {feedback}
      <div className="flex flex-wrap gap-2">
        <Button color="secondary" isLoading={busy} isDisabled={!running || !editor.path.trim()}
          onPress={event=>{focusPanelBeforeLoading(event.target);void save();}}>{t('personalComputerSaveFile')}</Button>
        <Button isDisabled={busy} onPress={()=>{setEditor(undefined);setNotice('');}}>{t(dirty?'personalComputerDiscard':'personalComputerBackFiles')}</Button>
      </div>
    </>:<>
      {feedback}
      <div className="flex flex-wrap items-center gap-x-2">
        <div className="flex min-w-0 flex-1 basis-40 items-center gap-1">
          <p className="min-w-0 break-all font-mono text-xs text-default-600">{path}</p>
          <Button isIconOnly variant="light" className="min-w-11" aria-label={t('personalComputerRefreshFiles')}
            isLoading={loading || busy} isDisabled={!running || busy || loading} onPress={()=>setRetry(value=>value+1)}>
            <RefreshCw size={16} aria-hidden="true"/>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {path!=='/workspace' && <Button size="sm" variant="light" isDisabled={busy} onPress={()=>setPath(path.slice(0,path.lastIndexOf('/')) || '/workspace')}>{t('personalComputerUp')}</Button>}
          <Button isIconOnly variant="light" className="min-w-11" aria-label={t('personalComputerNewFile')} title={t('personalComputerNewFile')}
            isDisabled={!running || busy} onPress={()=>{setNotice('');setEditor({path:`${path}/note-${Date.now()}.txt`,text:'',saved:'',savedPath:''});}}>
            <FilePlus2 size={18} aria-hidden="true"/>
          </Button>
          <Button isIconOnly variant="light" className="min-w-11" aria-label={t('personalComputerNewFolder')} title={t('personalComputerNewFolder')}
            isDisabled={!running || busy} onPress={()=>setFolder('')}>
            <FolderPlus size={18} aria-hidden="true"/>
          </Button>
          <Button ref={copyButton} size="sm" variant="flat" className="h-auto max-w-full whitespace-normal text-left" isDisabled={!browsing || busy}
            onPress={()=>{setCopyError(undefined);setImporting(true);}}>{t('personalComputerCopyDocument')}</Button>
        </div>
      </div>
      {folder!==undefined && <section className={panel}>
        <Input variant="bordered" labelPlacement="outside" {...visibleFieldLabel(fieldId+'-folder',t('personalComputerFolderName'))}
          isReadOnly={busy} value={folder} onValueChange={setFolder} autoCapitalize="none" autoCorrect="off"/>
        <div className="flex flex-wrap gap-2">
          <Button color="secondary" isDisabled={!running || loading || !folder.trim()} isLoading={busy}
            onPress={event=>{focusPanelBeforeLoading(event.target);void mkdir();}}>{t('personalComputerCreateFolder')}</Button>
          <Button isDisabled={busy} onPress={()=>setFolder(undefined)}>{t('cancel')}</Button>
        </div>
      </section>}
      {running && directory?.path===path && directory.entries.map(entry=><button key={entry.path} type="button" disabled={busy || loading} className="flex w-full items-center gap-3 border-b border-default-200 py-3 text-left" onClick={()=>{
        if(entry.type==='directory'){setNotice('');setPath(entry.path);}else if(/\.pdf$/i.test(entry.name))void openPdf(entry.path);else void read(entry.path);
      }}>{entry.type==='directory'?<Folder size={16} className="shrink-0"/>:<FileText size={16} className="shrink-0"/>}<span className="min-w-0 flex-1 break-all text-sm">{entry.name}</span><span className="text-xs text-default-500">{entry.type==='directory'?t('personalComputerFolder'):entry.type==='symlink'?t('personalComputerSymlink'):`${Math.max(1,Math.ceil(entry.size/1024))} KB`}</span></button>)}
      {running && !busy && !loading && !error && directory?.path===path && directory.entries.length===0 && <p className="text-sm text-default-600">{t('personalComputerFilesEmpty')}</p>}
    </>}
  </section>
  <ComputerDocuments {...documents}/>
  </>;
}
