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

Ported from OpenMuse ThreadsSheet in threads.tsx (73a7149).
*/
import React from 'react';
import {Button,Dropdown,DropdownTrigger,DropdownMenu,DropdownItem,Input,Modal,ModalBody,ModalContent,ModalHeader} from '@heroui/react';
import {Archive,ArchiveRestore,ArrowLeft,CalendarDays,Check,ChevronRight,Ellipsis,FileText,ListPlus,MessageCircle,Monitor,Pencil,Plus,RefreshCw,Search,Settings,X} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} from '../utils/accessibility';
import {createPersonalAgentThread,updatePersonalAgentThread,generatePersonalAgentChatTitle} from '../utils/personalAgent';
import type {Room} from '../utils/types';
interface PersonalAgentChatsProps {
  clientId:string;rooms:Room[];mainRoom?:Room;selectedRoomId?:string|null;isOpen:boolean;onClose:()=>void;
  onRoomSelect:(room:Room)=>void;onRoomUpdated:(room:Room)=>void;
  onNavigate:(section:'calendar'|'files'|'apps')=>void;onDelegate:()=>void;onComputer:()=>void;onRefresh:()=>void;onBack?:()=>void;
  showSuccess:(message:string)=>void;showError:(message:string)=>void;
}
export const PersonalAgentChats:React.FC<PersonalAgentChatsProps>=({clientId,rooms,mainRoom,selectedRoomId,isOpen,onClose,onRoomSelect,onRoomUpdated,onNavigate,onDelegate,onComputer,onRefresh,onBack,showSuccess,showError})=>{
  const {t}=useTranslation();
  const [archived,setArchived]=React.useState(false),[editing,setEditing]=React.useState<string>(),[name,setName]=React.useState(''),[limit,setLimit]=React.useState(20),[busy,setBusy]=React.useState(false);
  const [query,setQuery]=React.useState('');
  const search=React.useRef<HTMLInputElement>(null);
  const toggle=React.useRef<HTMLButtonElement>(null);
  const restoreFocus=React.useRef(false);
  const resetList=()=>{
    setLimit(20);
    setEditing(undefined);
    setName('');
  };
  React.useEffect(()=>{
    if (!isOpen) {
      setArchived(false);
      setQuery('');
      resetList();
    }
  },[isOpen]);
  React.useLayoutEffect(()=>{
    if (!restoreFocus.current) return;
    restoreFocus.current=false;
    if (isOpen) (search.current ?? toggle.current)?.focus();
  });
  const finishEdit=()=>{
    restoreFocus.current=true;
    setEditing(undefined);
    setName('');
  };
  // Local search and paging must not restart automatic title requests.
  const threads=React.useMemo(()=>rooms.filter(room=>room.id!==mainRoom?.id && room.personalAgentThreadKind==='task'
    && !room.personalAgentTaskKind && !room.personalAgentGoalId && Boolean(room.personalAgentArchivedAt)===archived),
    [rooms,mainRoom?.id,archived]);
  const needle=query.trim().toLowerCase();
  const matches=threads.filter(room=>room.id===editing || room.name.toLowerCase().includes(needle));
  const current=matches.findIndex(room=>room.id===selectedRoomId);
  if (current>0) matches.unshift(...matches.splice(current,1));
  const visible=matches.slice(0,limit);
  // A new message may displace the last row while its name is being edited.
  const editor=editing && matches.find(room=>room.id===editing);
  if (editor && !visible.includes(editor)) visible[limit-1]=editor;
  const select=(room:Room)=>{onRoomSelect(room);onClose();};
  // A late response can update the list, but shouldn't move focus or reopen another chat.
  const selectionVersion = React.useRef(0);
  React.useLayoutEffect(() => () => { selectionVersion.current += 1; }, [clientId, isOpen, selectedRoomId]);
  const mutate=async(request:()=>Promise<{room:Room}>,after:(room:Room)=>void)=>{
    if (busy) return;
    const version=selectionVersion.current;
    setBusy(true);
    try {
      const {room}=await request();
      onRoomUpdated(room);
      if (version===selectionVersion.current) after(room);
    } catch(error) {
      if (version===selectionVersion.current) showError(error instanceof Error?error.message:t('personalAgentUpdateFailed'));
    } finally { setBusy(false); }
  };
  const updateChat=(id:string,changes:{name:string}|{archived:boolean})=>mutate(
    ()=>updatePersonalAgentThread(clientId,id,changes),
    room=>{
      finishEdit();
      showSuccess('name' in changes ? t('personalAgentConversationRenamed') :
        t(room.personalAgentArchivedAt?'personalAgentConversationArchived':'personalAgentConversationRestored'));
    });
  const titleRequests = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!isOpen) return;
    for (const room of threads.filter(item => item.personalAgentAutoTitle)) {
      if (titleRequests.current.has(room.id)) continue;
      titleRequests.current.add(room.id);
      void generatePersonalAgentChatTitle(clientId, room.id).then(({room: updated}) => onRoomUpdated(updated))
        .catch(() => titleRequests.current.delete(room.id));
    }
  }, [isOpen, threads, clientId, onRoomUpdated]);
  const rowClass = 'flex min-h-11 w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary';
  const mainSelected=Boolean(mainRoom && mainRoom.id===selectedRoomId);
  return <Modal isOpen={isOpen} onClose={onClose} placement="top" scrollBehavior="inside" size="lg"
    classNames={{base:'mx-3 my-4 max-h-[85dvh] rounded-xl bg-content1 shadow-none',header:'px-5 pb-2 pt-4 text-base',body:'px-3 pb-3 shrink min-h-0'}}>
    <ModalContent className="personal-agent-theme"><ModalHeader>{t('personalAgentConversations')}</ModalHeader>
    <ModalBody><div className="divide-y divide-divider [&_button]:min-h-11">
    <div className="pb-2">
      <button type="button" aria-current={mainSelected?'true':undefined} className={`${rowClass} ${mainSelected?'bg-content2':''}`}
        disabled={!mainRoom} onClick={()=>{if(mainRoom)select(mainRoom);}}>
        <MessageCircle size={18} aria-hidden="true" className="shrink-0"/>
        <span className="min-w-0 flex-1 font-medium">{t('personalAgentMainChat')}</span>
        {mainSelected && <Check size={16} aria-hidden="true" className="shrink-0 text-secondary"/>}
      </button>
      {/* Keep focus inside the dialog so Escape still works while creation is pending. */}
      <button type="button" className={`${rowClass} text-secondary`} aria-busy={busy} aria-disabled={busy}
        onClick={()=>void mutate(()=>createPersonalAgentThread(clientId,t('personalAgentSideChat')),select)}>
        {busy ? <RefreshCw size={18} aria-hidden="true" className="motion-safe:animate-spin"/> : <Plus size={18} aria-hidden="true"/>}
        {t('personalAgentNewSideChat')}
      </button>
    </div>
    <section className="pb-3 pt-1">
      <div className="flex items-center justify-between gap-2 pl-2">
        <h3 className="text-sm font-medium">{t(archived?'personalAgentArchivedChats':'personalAgentSideChats')}</h3>
        <Button ref={toggle} size="sm" variant="light" className="min-h-11 rounded-lg text-default-600" isDisabled={!!editor}
          onPress={()=>{setArchived(!archived);resetList();}}>
          {t(archived?'personalAgentShowActiveChats':'personalAgentArchivedChats')}
        </Button>
      </div>
      {(threads.length>0 || query) && <div className="mb-1 flex min-h-11 items-center gap-2 rounded-lg bg-content2 pl-3 focus-within:outline focus-within:outline-2 focus-within:outline-secondary">
        <Search size={17} className="shrink-0 text-default-500" aria-hidden="true"/>
        <input ref={search} disabled={!!editor} aria-label={t('personalAgentSearchChats')} placeholder={t('personalAgentSearchChats')}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none"
          value={query} onChange={event=>{setQuery(event.target.value);resetList();}}/>
        {query && <button type="button" disabled={!!editor} className="grid min-w-11 place-items-center" aria-label={t('personalMemoryClearSearch')}
          onClick={()=>{setQuery('');resetList();restoreFocus.current=true;}}><X size={17} aria-hidden="true"/></button>}
      </div>}
      {visible.map(room=><article key={room.id} data-testid="personal-agent-chat-card">
        <div className={`flex items-center rounded-lg ${room.id===selectedRoomId?'bg-content2':''}`}>
          <button type="button" aria-label={`${t('personalAgentOpenConversation')}: ${room.name}`}
            aria-current={room.id===selectedRoomId?'true':undefined} className={`${rowClass} min-w-0 flex-1`} onClick={()=>select(room)}>
            <span className="truncate">{room.name}</span>
            {room.id===selectedRoomId && <Check size={16} aria-hidden="true" className="ml-auto shrink-0 text-secondary"/>}
          </button>
          {/* Release the menu's focus scope before the rename field takes focus. */}
          {!editor && <Dropdown placement="bottom-end"><DropdownTrigger><Button isIconOnly variant="light" className="mr-1 h-11 min-w-11" aria-label={`${t('personalAgentChatActions')}: ${room.name}`} isDisabled={busy}><Ellipsis size={18} aria-hidden="true"/></Button></DropdownTrigger><DropdownMenu aria-label={t('personalAgentChatActions')}>
            <DropdownItem key="rename" startContent={<Pencil size={16} aria-hidden="true"/>} onPress={()=>{setEditing(room.id);setName(room.name);}}>{t('personalAgentRenameChat')}</DropdownItem>
            <DropdownItem key="archive" startContent={archived?<ArchiveRestore size={16} aria-hidden="true"/>:<Archive size={16} aria-hidden="true"/>}
              onPress={()=>void updateChat(room.id,{archived:!room.personalAgentArchivedAt})}>
              {t(archived?'personalAgentRestoreChat':'personalAgentArchiveChat')}
            </DropdownItem>
          </DropdownMenu></Dropdown>}
        </div>
        {editing===room.id && <form className="space-y-2 px-3 pb-3" onSubmit={event=>{
          event.preventDefault();
          if (name.trim()) void updateChat(room.id,{name:name.trim()});
        }}>
          <Input autoFocus variant="flat" labelPlacement="outside" label={t('personalAgentConversationName')} aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
            value={name} isReadOnly={busy} onValueChange={setName} maxLength={100}/>
          <div className="flex justify-end gap-2"><Button size="sm" variant="light" isDisabled={busy} onPress={finishEdit}>{t('cancel')}</Button><Button type="submit" size="sm" color="secondary" isDisabled={busy || !name.trim()}>{t('personalAgentSaveName')}</Button></div>
        </form>}
      </article>)}
      {!matches.length && (needle || archived) && <p role="status" className="px-2 py-1 text-sm text-default-500">{t(needle?'personalAgentNoMatchingChats':'personalAgentNoArchivedChats')}</p>}
      {matches.length>limit && <Button size="sm" variant="light" onPress={()=>setLimit(limit+20)}>{t('personalAgentMoreChats')}</Button>}
      <p className="px-2 pt-1 text-xs leading-relaxed text-default-500">{t('personalAgentSharedMemoryHint')}</p>
    </section>
    <div className="py-1">{[
      {key:'delegate',title:'personalDelegateTask',icon:ListPlus,action:onDelegate},
      {key:'computer',title:'personalAgentComputer',icon:Monitor,action:onComputer},
      {key:'calendar',title:'personalGoogleCalendar',icon:CalendarDays,action:()=>onNavigate('calendar')},
      {key:'files',title:'personalAgentFiles',icon:FileText,action:()=>onNavigate('files')},
      {key:'apps',title:'personalAgentAppsSettings',icon:Settings,action:()=>onNavigate('apps')},
    ].map(({key,title,icon:ItemIcon,action})=>
      <button key={key} type="button" className={rowClass} onClick={()=>{onClose();action();}}>
        <ItemIcon size={18} aria-hidden="true" className="shrink-0"/>
        <span className="min-w-0 flex-1">{t(title)}</span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-default-500"/>
      </button>)}</div>
    <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
      <Button size="sm" variant="light" className="min-h-11 rounded-lg text-default-600" startContent={<RefreshCw size={15} aria-hidden="true"/>} onPress={onRefresh}>{t('personalAgentRefreshWorkspace')}</Button>
      {onBack && <Button size="sm" variant="light" className="min-h-11 rounded-lg text-default-600" onPress={()=>{onClose();onBack();}} startContent={<ArrowLeft size={15} aria-hidden="true"/>}>RoomTalk</Button>}
    </div>
  </div></ModalBody></ModalContent></Modal>;
};
