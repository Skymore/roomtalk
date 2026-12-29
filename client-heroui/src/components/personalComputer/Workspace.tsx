import React from 'react';
import {Button,Input,Spinner,Textarea} from '@heroui/react';
import {FilePlus2,FileText,Folder,FolderPlus,RefreshCw} from 'lucide-react';
import {useTranslation} from 'react-i18next';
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
export function LinuxWorkspace({clientId,tab,onSnapshot,documents}:{clientId:string;tab:'Terminal'|'Files'|'Desktop';onSnapshot:(snapshot:ComputerSnapshot)=>void;documents?:DocumentList}){
  const {t}=useTranslation();
  const [snapshot,setSnapshot]=React.useState<ComputerSnapshot>();
  const [controlError,setControlError]=React.useState('');
  const [connectionError,setConnectionError]=React.useState<'denied'|'offline'>();
  const [commandError,setCommandError]=React.useState<{cwd?:boolean;message:string}>();
  const [busy,setBusy]=React.useState(false);
  const [executing,setExecuting]=React.useState(false);
  const [showHistory,setShowHistory]=React.useState(false);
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

  const refresh=React.useCallback(async()=>{
    if(polling.current===version.current || mutations.current)return;
    const request=++version.current;
    polling.current=request;
    try{
      const next=await readComputer(clientId);
      if(request===version.current){setSnapshot(next);setConnectionError(undefined);}
    }catch(error){
      if(request===version.current && !handleDenied(error))setConnectionError('offline');
    }finally{if(polling.current===request)polling.current=undefined;}
  },[clientId,handleDenied]);
  const commandActive=snapshot?.commands.some(item=>item.status==='running');
  React.useEffect(()=>{
    if(denied)return;
    const poll=()=>{if(!document.hidden)void refresh();};
    void refresh();
    document.addEventListener('visibilitychange',poll);
    const interval=(tab==='Desktop' && snapshot?.status==='running') || commandActive ?setInterval(poll,5000):undefined;
    return()=>{clearInterval(interval);document.removeEventListener('visibilitychange',poll);};
  },[refresh,tab,executing,busy,snapshot?.status,commandActive,denied]);
  React.useEffect(()=>()=>{version.current++;},[refresh]);
  React.useEffect(()=>{if(snapshot)onSnapshot(snapshot);},[snapshot,onSnapshot]);

  async function control(action:'start'|'stop'){
    if(busy)return;
    setBusy(true);setControlError('');mutations.current++;
    const operation=++version.current;
    try{
      const next=await changeComputer(clientId,action);
      if(operation===version.current)setSnapshot(next);
    }catch(error){
      if(operation===version.current && !handleDenied(error))setControlError(message(error));
    }finally{setBusy(false);mutations.current--;}
  }
  async function run(){
    if(!command.trim() || executing || busy || commandActive)return;
    setExecuting(true);setCommandError(undefined);mutations.current++;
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
  if(documents?.denied)return <ComputerDocuments {...documents} onRefresh={()=>{documents.onRefresh();void refresh();}}/>;
  if(denied)return <div className="flex flex-wrap items-center gap-2" data-testid="personal-computer-workspace">
    <p role="alert" className="text-sm text-danger">{t('personalComputerUnavailable')}</p>
    <Button variant="light" onPress={()=>void refresh()}>{t('retry')}</Button>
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
        <Button color={running?'default':'secondary'} variant={running?'flat':'solid'} isLoading={busy} onPress={()=>void control(running?'stop':'start')}>{t(running?'personalComputerStop':'personalComputerStart')}</Button>
        <Button isIconOnly className="min-w-11" variant="light" aria-label={t('refresh')} isDisabled={busy} onPress={()=>{void refresh();setControlError('');}}><RefreshCw size={16}/></Button>
      </div>}
    </section>
    {controlError && <p role="alert" className="text-sm text-danger">{controlError}</p>}
    {connectionError && <p role="alert" className="text-sm text-danger">{t('personalComputerStatusFailed')}</p>}
    {!snapshot?.enabled && connectionError && <Button onPress={()=>{void refresh();setControlError('');}}>{t('retry')}</Button>}
    {snapshot?.enabled && <>
      <div className={tab==='Terminal'?'space-y-4':'hidden'}>
        {editingCommand || command.length!==0 || snapshot.commands.length===0 ?
        <div className="flex flex-col gap-3">
          <Input variant="bordered" labelPlacement="outside" label={t('personalComputerCwd')} value={cwd} onValueChange={value=>{editDraft();setCwd(value);}}
            isInvalid={commandError?.cwd} errorMessage={commandError?.cwd?t('personalComputerCwdInvalid'):undefined} classNames={{input:'font-mono'}} autoCapitalize="none" autoCorrect="off"/>
          <Textarea variant="bordered" labelPlacement="outside" label={t('personalComputerCommand')} placeholder={t('personalComputerCommandExample')} value={command} onValueChange={value=>{editDraft();setCommand(value);}} maxLength={16000} minRows={3} classNames={{input:'font-mono'}} autoCapitalize="none" autoCorrect="off" spellCheck="false"/>
          {commandError && !commandError.cwd && <p role="alert" className="text-sm text-danger">{commandError.message}</p>}
          {/[‘’“”]/.test(command) && <Button size="sm" onPress={()=>{editDraft();setCommand(text=>text.replace(/[‘’]/g,"'").replace(/[“”]/g,'"'));}}>{t('personalComputerStraightQuotes')}</Button>}
          <div className="flex flex-wrap items-center gap-3">
            <Button color="secondary" isLoading={Boolean(commandRunning)} isDisabled={!running || !command.trim() || busy} onPress={()=>void run()}>{t('personalComputerRun')}</Button>
            <span className="text-xs text-default-600">{t(snapshot.network==='enabled'?'personalComputerInternetHint':'personalComputerNetworkOff')}</span>
          </div>
        </div>:<Button color="secondary" isDisabled={!running || busy || commandRunning} onPress={()=>setEditingCommand(true)}>{t('personalComputerNewCommand')}</Button>}
        {commandRunning && <p className="text-sm text-default-500">{t('personalComputerWorking')}</p>}
        {[...snapshot.commands].sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,showHistory?undefined:5).map(run=><CommandReceipt key={run.id} run={run}/>)}
        {snapshot.commands.length>5 && <Button size="sm" onPress={()=>setShowHistory(!showHistory)}>{t(showHistory?'personalComputerRecent':'personalComputerEarlier')}</Button>}
      </div>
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
  return <>
  <section className="flex flex-col gap-3" data-testid="personal-computer-files">
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}{notice && !dirty && <p role="status" className="text-sm text-default-600">{notice}</p>}{!running && <p className="text-sm text-default-500">{t('personalComputerStartFiles')}</p>}
    {editor?<>
      <Input variant="bordered" labelPlacement="outside" label={t('personalComputerFilePath')} value={editor.path} onValueChange={path=>setEditor({...editor,path})} classNames={{input:'font-mono'}} autoCorrect="off" autoCapitalize="none"/>
      <Textarea variant="bordered" labelPlacement="outside" label={t('personalComputerFileContents')} value={editor.text} onValueChange={text=>setEditor({...editor,text})} minRows={10} classNames={{input:'font-mono'}} autoCorrect="off" autoCapitalize="none" spellCheck="false"/>
      <div className="flex flex-wrap gap-2"><Button color="secondary" isLoading={busy} isDisabled={!running || !editor.path.trim()} onPress={()=>void save()}>{t('personalComputerSaveFile')}</Button><Button isDisabled={busy} onPress={()=>{setEditor(undefined);setNotice('');}}>{t(dirty?'personalComputerDiscard':'personalComputerBackFiles')}</Button></div>
    </>:<>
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
      {folder!==undefined && <section className={panel}><Input variant="bordered" labelPlacement="outside" label={t('personalComputerFolderName')} value={folder} onValueChange={setFolder} autoCapitalize="none" autoCorrect="off"/><div className="flex flex-wrap gap-2"><Button color="secondary" isDisabled={!running || loading || !folder.trim()} isLoading={busy} onPress={()=>void mkdir()}>{t('personalComputerCreateFolder')}</Button><Button isDisabled={busy} onPress={()=>setFolder(undefined)}>{t('cancel')}</Button></div></section>}
      {running && directory?.path===path && directory.entries.map(entry=><button key={entry.path} type="button" disabled={busy || loading} className="flex w-full items-center gap-3 border-b border-default-200 py-3 text-left" onClick={()=>{
        if(entry.type==='directory'){setNotice('');setPath(entry.path);}else if(/\.pdf$/i.test(entry.name))void openPdf(entry.path);else void read(entry.path);
      }}>{entry.type==='directory'?<Folder size={16} className="shrink-0"/>:<FileText size={16} className="shrink-0"/>}<span className="min-w-0 flex-1 break-all text-sm">{entry.name}</span><span className="text-xs text-default-500">{entry.type==='directory'?t('personalComputerFolder'):entry.type==='symlink'?t('personalComputerSymlink'):`${Math.max(1,Math.ceil(entry.size/1024))} KB`}</span></button>)}
      {running && !busy && !loading && !error && directory?.path===path && directory.entries.length===0 && <p className="text-sm text-default-600">{t('personalComputerFilesEmpty')}</p>}
    </>}
  </section>
  <ComputerDocuments {...documents}/>
  </>;
}
