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
import {Archive,ArchiveRestore,ArrowLeft,CalendarDays,Check,ChevronRight,Ellipsis,FileText,ListPlus,MessageCircle,Monitor,Pencil,Plus,RefreshCw,Settings} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {createPersonalAgentThread,updatePersonalAgentThread,generatePersonalAgentChatTitle} from '../utils/personalAgent';
import type {Room} from '../utils/types';
interface ChatAction { ():Promise<void> }
interface PersonalAgentChatsProps {
  clientId:string;rooms:Room[];mainRoom?:Room;selectedRoomId?:string|null;isOpen:boolean;onClose:()=>void;
  onRoomSelect:(room:Room)=>void;onRoomUpdated:(room:Room)=>void;
  onNavigate:(section:'calendar'|'files'|'apps')=>void;onDelegate:()=>void;onComputer:()=>void;onRefresh:()=>void;onBack?:()=>void;
  showSuccess:(message:string)=>void;showError:(message:string)=>void;
}
export const PersonalAgentChats:React.FC<PersonalAgentChatsProps>=({clientId,rooms,mainRoom,selectedRoomId,isOpen,onClose,onRoomSelect,onRoomUpdated,onNavigate,onDelegate,onComputer,onRefresh,onBack,showSuccess,showError})=>{
  const {t}=useTranslation();
  const [archived,setArchived]=React.useState(false),[editing,setEditing]=React.useState<string>(),[name,setName]=React.useState(''),[limit,setLimit]=React.useState(20),[busy,setBusy]=React.useState(false);
  const threads=rooms.filter(room=>room.id!==mainRoom?.id && room.personalAgentThreadKind==='task' && !room.personalAgentTaskKind && !room.personalAgentGoalId && Boolean(room.personalAgentArchivedAt)===archived);
  const mutate=async(action:ChatAction)=>{setBusy(true);try{await action();setEditing(undefined);}catch(error){showError(error instanceof Error?error.message:t('personalAgentUpdateFailed'));}finally{setBusy(false);}};
  const select=(room:Room)=>{onRoomSelect(room);onClose();};
  // Closing the picker, changing chats or leaving this account cancels only the automatic jump.
  const selectionVersion = React.useRef(0);
  React.useLayoutEffect(() => () => { selectionVersion.current += 1; }, [clientId, isOpen, selectedRoomId]);
  const createChat = async () => {
    const version = selectionVersion.current;
    const result = await createPersonalAgentThread(clientId, t('personalAgentSideChat')).catch(error => {
      if (version === selectionVersion.current) throw error;
    });
    if (!result) return;
    onRoomUpdated(result.room);
    if (version === selectionVersion.current) select(result.room);
  };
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
        onClick={()=>{if(!busy)void mutate(createChat);}}>
        {busy ? <RefreshCw size={18} aria-hidden="true" className="motion-safe:animate-spin"/> : <Plus size={18} aria-hidden="true"/>}
        {t('personalAgentNewSideChat')}
      </button>
    </div>
    <section className="pb-3 pt-1">
      <div className="flex items-center justify-between gap-2 pl-2">
        <h3 className="text-sm font-medium">{t(archived?'personalAgentArchivedChats':'personalAgentSideChats')}</h3>
        <Button size="sm" variant="light" className="min-h-11 rounded-lg text-default-600"
          onPress={()=>{setArchived(!archived);setLimit(20);setEditing(undefined);}}>
          {t(archived?'personalAgentShowActiveChats':'personalAgentArchivedChats')}
        </Button>
      </div>
      {threads.slice(0,limit).map(room=><article key={room.id} data-testid="personal-agent-chat-card">
        <div className={`flex items-center rounded-lg ${room.id===selectedRoomId?'bg-content2':''}`}>
          <button type="button" aria-label={`${t('personalAgentOpenConversation')}: ${room.name}`}
            aria-current={room.id===selectedRoomId?'true':undefined} className={`${rowClass} min-w-0 flex-1`} onClick={()=>select(room)}>
            <span className="truncate">{room.name}</span>
            {room.id===selectedRoomId && <Check size={16} aria-hidden="true" className="ml-auto shrink-0 text-secondary"/>}
          </button>
          {/* Release the menu's focus scope before the rename field takes focus. */}
          {editing!==room.id && <Dropdown placement="bottom-end"><DropdownTrigger><Button isIconOnly variant="light" className="mr-1 h-11 min-w-11" aria-label={`${t('personalAgentChatActions')}: ${room.name}`} isDisabled={busy}><Ellipsis size={18} aria-hidden="true"/></Button></DropdownTrigger><DropdownMenu aria-label={t('personalAgentChatActions')}>
            <DropdownItem key="rename" startContent={<Pencil size={16} aria-hidden="true"/>} onPress={()=>{setEditing(room.id);setName(room.name);}}>{t('personalAgentRenameChat')}</DropdownItem>
            <DropdownItem key="archive" startContent={archived?<ArchiveRestore size={16} aria-hidden="true"/>:<Archive size={16} aria-hidden="true"/>} onPress={()=>{void mutate(async()=>{const {room:updated}=await updatePersonalAgentThread(clientId,room.id,{archived:!room.personalAgentArchivedAt});onRoomUpdated(updated);showSuccess(t(updated.personalAgentArchivedAt?'personalAgentConversationArchived':'personalAgentConversationRestored'));});}}>{t(archived?'personalAgentRestoreChat':'personalAgentArchiveChat')}</DropdownItem>
          </DropdownMenu></Dropdown>}
        </div>
        {editing===room.id && <form className="space-y-2 px-3 pb-3" onSubmit={event=>{event.preventDefault();if(!name.trim() || busy)return;void mutate(async()=>{const {room:updated}=await updatePersonalAgentThread(clientId,room.id,{name:name.trim()});onRoomUpdated(updated);showSuccess(t('personalAgentConversationRenamed'));});}}>
          <Input autoFocus variant="flat" labelPlacement="outside" label={t('personalAgentConversationName')} value={name} onValueChange={setName} maxLength={100}/>
          <div className="flex justify-end gap-2"><Button size="sm" variant="light" onPress={()=>setEditing(undefined)}>{t('cancel')}</Button><Button type="submit" size="sm" color="secondary" isDisabled={busy || !name.trim()}>{t('personalAgentSaveName')}</Button></div>
        </form>}
      </article>)}
      {archived && !threads.length && <p className="px-2 py-1 text-sm text-default-500">{t('personalAgentNoArchivedChats')}</p>}
      {threads.length>limit && <Button size="sm" variant="light" onPress={()=>setLimit(limit+20)}>{t('personalAgentMoreChats')}</Button>}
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
