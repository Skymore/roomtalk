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

Ported from CopilotKit/OpenMuse 73a714963b57e5cd1747fd3fbc6833e09a36b81a.
*/
// ConnectionsScreen port; original MIT notice is retained in personalAgentDateTime.ts.
import React from 'react';
import { Button,Modal,ModalBody,ModalContent,ModalHeader,Spinner } from '@heroui/react';
import { Bot,Brain,CalendarDays,ChevronRight,FileText,LoaderCircle,Mail,Monitor,Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CodexConnectionState } from '../utils/codexConnection';
import { personalGoogleRequest,PersonalGoogleStatus } from '../utils/personalAgent';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';

type GoogleAction = 'read'|'write'|'disconnect'|'refresh';
const accessDenied=(error:unknown)=>error instanceof Error && 'status' in error && (error.status===401 || error.status===403);
interface OpenBotProbe {state:string}
export const PersonalAgentConnections: React.FC<{
  clientId:string;query:string;onOpen:(page:'mail'|'calendar'|'files'|'memory')=>void;computerStatus:CodexConnectionState;onComputer:()=>void;showError:(message:string)=>void;
}> = ({clientId,query,onOpen,computerStatus,onComputer,showError}) => {
  const {t} = useTranslation();
  const [status,setStatus] = React.useState<PersonalGoogleStatus>();
  const [openbot,setOpenbot]=React.useState<OpenBotProbe>();
  const [selected,setSelected] = React.useState<string>();
  const [pending,setPending] = React.useState<GoogleAction>();
  const [notice,setNotice] = React.useState('');
  const [readError,setReadError] = React.useState<'denied'|'temporary'>();
  const version = React.useRef(0);
  const actionVersion = React.useRef(0);
  const disconnecting = React.useRef(false);
  const dialog = React.useRef<HTMLElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const close=()=>{
    // When a connection changes groups, React Aria's original trigger is gone.
    const target=trigger.current;
    setSelected(undefined);
    setNotice('');
    requestAnimationFrame(()=>{
      if (document.activeElement===document.body) (target ?? trigger.current)?.focus({preventScroll:true});
    });
  };
  const readFailed = Boolean(readError);
  const error = readError==='denied' ? 'personalGoogleAccessLost' : notice || (readFailed ? 'personalGoogleCheckConnection' : '');
  const loading = !status && !readFailed;
  const denyAccess=React.useCallback(()=>{
    // A pending authorization URL must not open after the account was lost.
    version.current+=1;
    actionVersion.current+=1;
    setPending(undefined);
    setStatus(undefined);
    setReadError('denied');
  },[]);
  const refresh = React.useCallback(async()=>{
    if (disconnecting.current) return;
    const current=++version.current;
    try {
      const google=await personalGoogleRequest<PersonalGoogleStatus>(clientId,'/google');
      if (version.current!==current) return;
      setStatus(google);
      setReadError(undefined);
    } catch (error) {
      if (version.current!==current) return;
      if (accessDenied(error)) denyAccess();
      else setReadError(previous=>previous ?? 'temporary');
    }
  },[clientId,denyAccess]);
  React.useEffect(()=>{
    void refresh();
    const unsubscribe=subscribePersonalAgentUpdates(clientId,refresh);
    return ()=>{version.current+=1;actionVersion.current+=1;unsubscribe();};
  },[clientId,refresh]);
  React.useEffect(()=>{
    let active=true;
    void personalGoogleRequest<OpenBotProbe>(clientId,'/openbot').then(probe=>{
      if(active)setOpenbot(probe);
    },error=>{if(active)showError(error instanceof Error ? error.message : String(error));});
    return ()=>{active=false;};
  },[clientId,showError]);

  const disconnect = async () => {
    if (!status?.connectionId) return;
    // A read started before the disconnect must never restore the old account.
    const current=++version.current;
    const disconnected={configured:status.configured,connected:false,canSend:false,canEditCalendar:false};
    disconnecting.current=true;
    try {
      await personalGoogleRequest(clientId,'/google/disconnect','POST',{expectedConnectionId:status.connectionId});
      setStatus(disconnected);
    } catch (error) {
      if (accessDenied(error)) return denyAccess();
      const failure=error as {status?:number;code?:string};
      if (failure.status===409) {
        setStatus(undefined);
        setNotice('personalGoogleConnectionChanged');
      } else if (failure.status===502 && failure.code==='google_revocation_unconfirmed') {
        setStatus(disconnected);
        setNotice('personalGoogleRevocationUnconfirmed');
      } else setNotice('personalGoogleCheckConnection');
    } finally {
      disconnecting.current=false;
      if (version.current===current) await refresh();
    }
  };
  const run = async (action:GoogleAction) => {
    if (pending || disconnecting.current) return;
    const current=++actionVersion.current;
    setPending(action);
    if (action!=='refresh') setNotice('');
    try {
      if (action==='disconnect') return await disconnect();
      if (action==='refresh') return await refresh();
      const result = await personalGoogleRequest<{url:string}>(clientId,'/google/connect','POST',{capability:action});
      if (actionVersion.current===current) window.open(result.url,'_blank','noopener,noreferrer');
    } catch (error) {
      if (actionVersion.current!==current) return;
      if (accessDenied(error)) denyAccess();
      else showError(error instanceof Error ? error.message : String(error));
    } finally {
      if (actionVersion.current===current) setPending(undefined);
    }
  };
  const actionProps=(action:GoogleAction,disabled=false)=>({
    isDisabled:disabled || (!!pending && pending!==action),
    'aria-disabled':pending===action || undefined,
    'aria-busy':pending===action || undefined,
    startContent:pending===action ? <LoaderCircle size={15} aria-hidden="true" className="motion-safe:animate-spin"/> : undefined,
    onPress:()=>void run(action),
  });
  const search=query.trim().toLowerCase();
  const computerButton=React.useRef<HTMLButtonElement>(null);
  const retryFocused=React.useRef(false);
  const openComputer=()=>{
    retryFocused.current=computerStatus==='unavailable' && document.activeElement===computerButton.current;
    onComputer();
  };
  React.useLayoutEffect(()=>{
    // The retry button is disabled during the check and may move to a new group.
    if (!retryFocused.current || computerStatus==='checking') return;
    retryFocused.current=false;
    if (document.activeElement===document.body) computerButton.current?.focus();
  },[computerStatus]);
  const connect={action:t('personalAgentConnectCodex')};
  const computer:{detail?:string;action?:string}={
    connected:{},disconnected:connect,reauth_required:connect,
    checking:{detail:t('personalCodexChecking')},
    pending:{detail:t('codexConnectionStatusConnecting')},
    denied:{detail:t('personalCodexAccessLost'),action:t('settings')},
    unavailable:{detail:t('personalCodexUnavailable'),action:t('retry')},
  }[computerStatus];
  const hasPermissions = status?.connected && typeof status.canSend === 'boolean' && typeof status.canEditCalendar === 'boolean';
  const needsWrite = !hasPermissions || !status.canSend || !status.canEditCalendar;
  React.useLayoutEffect(()=>{
    // A grant change can remove the focused disconnect or permission button.
    const panel=dialog.current;
    if (selected && panel && !panel.contains(document.activeElement)) panel.focus({preventScroll:true});
  },[selected,status?.connected,status?.connectionId,needsWrite,pending,readFailed]);
  const tools = [
    {page:'files' as const,title:'personalAgentFiles',detail:'personalAppsFilesDetail',icon:FileText},
    {page:'memory' as const,title:'personalAgentPersonalityMemory',detail:'personalAgentMemoryDescription',icon:Brain},
  ].filter(item=>`${t(item.title)} ${t(item.detail)}`.toLowerCase().includes(search));
  const rows = [
    {id:'gmail',name:t('personalGoogleGmail'),group:'google',icon:Mail,connected:status?.connected ?? false,page:'mail' as const},
    {id:'calendar',name:t('personalGoogleCalendar'),group:'google',icon:CalendarDays,connected:status?.connected ?? false,page:'calendar' as const},
    {id:'browser',name:t('personalComputerTitle'),group:'browser',icon:Monitor,connected:computerStatus==='connected',page:undefined},
  ].filter(row=>`${row.name} ${row.group}${row.id==='browser'?' codex':''}`.toLowerCase().includes(search));
  const showOpenBot=t('personalOpenBot').toLowerCase().includes(search);
  const showGoogle=rows.some(row=>row.group==='google');
  const visibleRows=rows.filter(row=>row.group!=='google' || status);
  // Keep local tools in place while the provider rows load or change groups.
  const sections = [
    {id:'tools',title:'personalAgentTools',rows:tools.map(item=>({id:item.page,name:t(item.title),group:'tools',icon:item.icon,connected:true,page:item.page}))},
    {id:'connected',title:'personalGoogleConnected',rows:visibleRows.filter(row=>row.connected)},
    {id:'available',title:'personalGoogleAvailable',rows:visibleRows.filter(row=>!row.connected)},
  ];
  return <div className="space-y-5">
    {sections.map(section=>section.rows.length>0 && <section key={section.id}>
      <h3 className="mb-1 text-sm font-semibold">{t(section.title)}</h3>
      <div className="divide-y divide-divider">
        {section.rows.map(row=><div key={row.id} className="flex items-center gap-1">
          <button type="button" ref={row.id==='browser'?computerButton:selected===row.id && !row.connected?trigger:undefined}
            disabled={row.id==='browser' && computerStatus==='checking'}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-2 text-left text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
            onClick={()=>{if(row.group==='browser')openComputer();else if(row.connected && row.page)onOpen(row.page);else setSelected(row.id);}}>
            <row.icon size={18} aria-hidden="true" className="shrink-0 text-default-600"
              color={row.id==='gmail'?'#ea5b4d':row.id==='calendar'?'#4285f4':undefined}/>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.name}
              {row.id==='browser' && <span role="status" className="block text-xs text-default-600">{computer.detail}</span>}
            </span>
            {row.connected
              ? row.group!=='google' && <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-default-500"/>
              : row.id==='browser' ? computer.action && <span className="max-w-[45%] text-end text-xs font-medium text-secondary [overflow-wrap:anywhere]">{computer.action}</span>
              : <span className="text-xs font-medium text-secondary">{t('personalGoogleConnect')}</span>}
          </button>
          {row.connected && row.group==='google' && <Button isIconOnly size="sm" variant="light" className="h-11 min-w-11 rounded-lg"
            aria-label={`${t('personalAgentManageConnection')}: ${row.name}`} title={t('personalAgentManageConnection')}
            ref={selected===row.id?trigger:undefined} onPress={()=>setSelected(row.id)}>
            <Settings size={17} aria-hidden="true"/>
          </Button>}
        </div>)}
      </div>
    </section>)}
    {showGoogle && loading && !selected && <Spinner label={t('personalAgentLoading')} />}
    {showGoogle && !selected && error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-danger">{t(error)}</p>
      <Button ref={!status?trigger:undefined} size="sm" variant="light" className="min-h-11 rounded-lg" {...actionProps('refresh')}>{t('refresh')}</Button>
    </div>}
    {showOpenBot && <div className="flex min-h-11 items-center gap-3 px-1 text-sm text-default-600">
      <Bot size={18} aria-hidden="true" className="shrink-0"/>
      <span className="flex-1">{t('personalOpenBot')}</span>
      <span className="text-end text-xs">{t(openbot?.state==='disabled'?'personalOpenBotDisabled':
        openbot?.state==='authenticated'?'personalGoogleConnected':'personalAgentConnectionUnknown')}</span>
    </div>}
    {!showOpenBot && !rows.length && !tools.length && <p className="text-sm text-default-500">{t('personalAppsNoApps')}</p>}
    {selected && <Modal ref={dialog} isOpen onClose={close} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg">
      <ModalHeader className="pr-10 text-base">{t('personalGoogleConnections')}</ModalHeader>
      <ModalBody className="pb-6"><div className="space-y-4">
        {loading && <Spinner />}
        {error && <p role="alert" className="text-sm text-danger">{t(error)}</p>}
        {status?.account && <p className="text-sm font-medium">{status.account}</p>}
        {status?.configured && !hasPermissions && <p className="text-sm text-default-600">{t('personalGoogleDescription')}</p>}
        {status && !status.configured && <p className="text-sm text-danger">{t('personalGoogleUnconfigured')}</p>}
        {status?.connected && <div className="divide-y divide-divider">
          <Button variant="light" className="h-auto w-full justify-between whitespace-normal px-1 py-2 text-left" onPress={()=>{setSelected(undefined);onOpen('mail');}}>
            <span className="min-w-0 flex-1">{t('personalGoogleGmail')}</span>
            {hasPermissions && <span className="text-xs text-default-600">{t(status.canSend?'personalGoogleCanSend':'personalGoogleReadOnly')}</span>}
            <ChevronRight size={16} aria-hidden="true" className="shrink-0"/>
          </Button>
          <Button variant="light" className="h-auto w-full justify-between whitespace-normal px-1 py-2 text-left" onPress={()=>{setSelected(undefined);onOpen('calendar');}}>
            <span className="min-w-0 flex-1">{t('personalGoogleCalendar')}</span>
            {hasPermissions && <span className="text-xs text-default-600">{t(status.canEditCalendar?'personalGoogleCanEdit':'personalGoogleReadOnly')}</span>}
            <ChevronRight size={16} aria-hidden="true" className="shrink-0"/>
          </Button>
        </div>}
        {status?.connected && <p className="text-sm text-default-600">{t('personalGoogleDisconnectHint')}</p>}
        <div className="flex flex-wrap gap-2 [&_button]:h-auto [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2">
          {status && <Button color={status.connected?'default':'secondary'} {...actionProps('read',!status.configured || readFailed)}>{t(status.connected?'personalGoogleReconnect':'personalGoogleConnectGoogle')}</Button>}
          {status && needsWrite && <Button color={status.connected?'secondary':'default'} {...actionProps('write',!status.configured || readFailed)}>{t('personalGoogleWrite')}</Button>}
          {status?.connected && <Button key={status.connectionId} color="danger" variant="light" {...actionProps('disconnect',!status.connectionId || readFailed)}>{t('personalGoogleDisconnect')}</Button>}
          <Button variant="light" {...actionProps('refresh')}>{t('refresh')}</Button>
        </div>
      </div></ModalBody>
    </ModalContent></Modal>}
  </div>;
};
