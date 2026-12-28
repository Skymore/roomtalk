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
import { Bot,Brain,CalendarDays,ChevronRight,FileText,Mail,Monitor,Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { personalGoogleRequest,PersonalGoogleStatus } from '../utils/personalAgent';

interface OpenBotProbe {state:string}
export const PersonalAgentConnections: React.FC<{
  clientId:string;query:string;onOpen:(page:'mail'|'calendar'|'files'|'memory')=>void;computerAvailable:boolean;onComputer:()=>void;showError:(message:string)=>void;
}> = ({clientId,query,onOpen,computerAvailable,onComputer,showError}) => {
  const {t} = useTranslation();
  const [status,setStatus] = React.useState<PersonalGoogleStatus>();
  const [openbot,setOpenbot]=React.useState<OpenBotProbe>();
  const [selected,setSelected] = React.useState<'google'|'openbot'>();
  const [busy,setBusy] = React.useState(false);
  const [loading,setLoading] = React.useState(true);
  const refresh = React.useCallback(async()=>{
    try {
      const google=personalGoogleRequest<PersonalGoogleStatus>(clientId,'/google');
      const bot=personalGoogleRequest<OpenBotProbe>(clientId,'/openbot');
      const [result,probe]=await Promise.all([google,bot]);setStatus(result);setOpenbot(probe);
    }
    catch(error) {showError(error instanceof Error ? error.message : String(error));}
    finally {setLoading(false);}
  },[clientId,showError]);
  React.useEffect(()=>{void refresh();window.addEventListener('focus',refresh);return()=>window.removeEventListener('focus',refresh);},[refresh]);
  const connect = async (capability:'read'|'write') => {
    setBusy(true);
    try {
      const result = await personalGoogleRequest<{url:string}>(clientId,'/google/connect','POST',{capability});
      window.open(result.url,'_blank','noopener,noreferrer');
    } catch (error) {showError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  };
  const search=query.trim().toLowerCase();
  const hasPermissions = status?.connected && typeof status.canSend === 'boolean' && typeof status.canEditCalendar === 'boolean';
  const needsWrite = !hasPermissions || !status.canSend || !status.canEditCalendar;
  const tools = [
    {page:'files' as const,title:'personalAgentFiles',detail:'personalAppsFilesDetail',icon:FileText},
    {page:'memory' as const,title:'personalAgentPersonalityMemory',detail:'personalAgentMemoryDescription',icon:Brain},
  ].filter(item=>`${t(item.title)} ${t(item.detail)}`.toLowerCase().includes(search));
  const rows = [
    {id:'gmail',name:t('personalGoogleGmail'),group:'google',icon:Mail,connected:status?.connected ?? false,page:'mail' as const},
    {id:'calendar',name:t('personalGoogleCalendar'),group:'google',icon:CalendarDays,connected:status?.connected ?? false,page:'calendar' as const},
    {id:'browser',name:t('personalComputerTitle'),group:'browser',icon:Monitor,connected:computerAvailable,page:undefined},
    {id:'openbot',name:'OpenBot',group:'openbot',icon:Bot,connected:openbot?.state==='authenticated',page:undefined},
  ].filter(row=>`${row.name} ${row.group}`.toLowerCase().includes(search));
  const sections = [
    {id:'connected',title:'personalGoogleConnected',rows:loading?[]:rows.filter(row=>row.connected)},
    {id:'available',title:'personalGoogleAvailable',rows:loading?[]:rows.filter(row=>!row.connected)},
    {id:'tools',title:'personalAgentTools',rows:tools.map(item=>({id:item.page,name:t(item.title),group:'tools',icon:item.icon,connected:true,page:item.page}))},
  ];
  return <div className="space-y-5">
    {loading && <Spinner label={t('personalAgentLoading')} />}
    {sections.map(section=>section.rows.length>0 && <section key={section.id}>
      <h3 className="mb-1 text-sm font-semibold">{t(section.title)}</h3>
      <div className="divide-y divide-divider">
        {section.rows.map(row=><div key={row.id} className="flex items-center gap-1">
          <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-2 text-left text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
            onClick={()=>{if(row.group==='browser')onComputer();else if(row.connected && row.page)onOpen(row.page);else setSelected(row.group==='openbot'?'openbot':'google');}}>
            <row.icon size={18} aria-hidden="true" className="shrink-0 text-default-600"
              color={row.id==='gmail'?'#ea5b4d':row.id==='calendar'?'#4285f4':undefined}/>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.name}</span>
            {row.connected
              ? row.group!=='google' && <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-default-500"/>
              : <span className="text-xs font-medium text-secondary">{t(row.id==='openbot'?'personalGoogleSetup':'personalGoogleConnect')}</span>}
          </button>
          {row.connected && row.group==='google' && <Button isIconOnly size="sm" variant="light" className="h-11 min-w-11 rounded-lg"
            aria-label={`${t('personalAgentManageConnection')}: ${row.name}`} title={t('personalAgentManageConnection')}
            onPress={()=>setSelected('google')}>
            <Settings size={17} aria-hidden="true"/>
          </Button>}
        </div>)}
      </div>
    </section>)}
    {!loading && !rows.length && !tools.length && <p className="text-sm text-default-500">{t('personalAppsNoApps')}</p>}
    <Modal isOpen={Boolean(selected)} onClose={()=>setSelected(undefined)} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg">
      <ModalHeader className="pr-10 text-base">{selected === 'google' ? t('personalGoogleConnections') : 'OpenBot'}</ModalHeader>
      <ModalBody className="pb-6">{selected === 'google' ? <div className="space-y-4">
        {!status && <Spinner />}
        {status?.account && <p className="text-sm font-medium">{status.account}</p>}
        {!hasPermissions && <p className="text-sm text-default-600">{t('personalGoogleDescription')}</p>}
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
        <div className="flex flex-wrap gap-2 [&_button]:h-auto [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2">
          <Button color={status?.connected?'default':'secondary'} isLoading={busy} isDisabled={!status?.configured} onPress={()=>void connect('read')}>{t(status?.connected?'personalGoogleReconnect':'personalGoogleConnectGoogle')}</Button>
          {needsWrite && <Button color={status?.connected?'secondary':'default'} isDisabled={!status?.configured || busy} onPress={()=>void connect('write')}>{t('personalGoogleWrite')}</Button>}
          {status?.connected && <Button color="danger" variant="light" isDisabled={busy} onPress={()=>{void personalGoogleRequest(clientId,'/google/disconnect','POST',{}).then(refresh).catch(error=>{showError(error.message);void refresh();});}}>{t('personalGoogleDisconnect')}</Button>}
          <Button variant="light" onPress={()=>void refresh()}>{t('refresh')}</Button>
        </div>
      </div> : <p className="pb-4 text-sm text-default-500">{t('personalOpenBotDisabled')}</p>}</ModalBody>
    </ModalContent></Modal>
  </div>;
};
