import type {PersonalWorkspaceOpener} from '../utils/personalToolSteps';
import { PersonalAgentComputer } from './PersonalAgentComputer';
import { PersonalAgentDelegate } from './PersonalAgentDelegate';
import { PersonalAgentActivity } from './PersonalAgentActivity';
import { PersonalAgentTaskDetailView } from './PersonalAgentTaskDetail';
import { PersonalAgentConnections } from './PersonalAgentConnections';
import { PersonalAgentMail } from './PersonalAgentMail';
import { PersonalAgentCalendar } from './PersonalAgentCalendar';
import { PersonalAgentFiles } from './PersonalAgentFiles';
import React from 'react';
import { PersonalAgentTracking } from './PersonalAgentTracking';
import { PersonalAgentInbox } from './PersonalAgentInbox';
import { PersonalAgentIdeas } from './PersonalAgentIdeas';
import { PersonalAgentMemory } from './PersonalAgentMemory';
import { PersonalAgentGoals } from './PersonalAgentGoals';
import { PersonalAgentChats } from './PersonalAgentChats';
import { Button, Checkbox, Input, Spinner, Textarea } from '@heroui/react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { getCodexConnectionStatus, type CodexConnectionStatus } from '../utils/codexConnection';
import { pickNewerRoom, sortRoomsByLastActivityDesc } from '../utils/roomState';
import {
  getPersonalAgent, updatePersonalAgentProfile,answerPersonalAgentTaskInput,
  type PersonalAgentProfile, type PersonalAgentSnapshot,type PersonalMail,
} from '../utils/personalAgent';
import type { Room } from '../utils/types';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';

interface PersonalAgentViewProps {
  conversation?: (openThreads:()=>void,openComputer:(tab?:'Desktop')=>void,openWorkspace:PersonalWorkspaceOpener)=>React.ReactNode;
  selectedRoomId?:string|null;
  conversationSelection?: number;
  clientId: string;
  roomUpdates: Room[];
  onRoomSelect: (room: Room) => void;
  onMainRoomSelect?: (room:Room)=>void;
  onOpenConnections: () => void;
  onBack?: () => void;
  showSuccess: (message: string) => void;
  showError: (message: string) => void;
}

type AgentTab = 'apps' | 'files' | 'mail' | 'calendar' | 'chats' | 'ideas' | 'tracking' | 'goals' | 'activity' | 'memory';
// OpenMuse App.tsx primary navigation; utility pages are opened from Apps.
const tabs: { key: AgentTab; icon: string; label: string }[] = [
  { key:'chats',icon:'lucide:message-circle',label:'personalAgentChats' },
  { key:'activity',icon:'lucide:panels-top-left',label:'personalAgentActivity' },
  { key:'ideas',icon:'lucide:lightbulb',label:'personalAgentIdeas' },
  { key:'goals',icon:'lucide:square-check',label:'personalAgentGoals' },
  { key:'apps',icon:'lucide:shapes',label:'personalAgentApps' },
];
const panelClass = 'rounded-2xl border border-divider bg-content1';
const mutedClass = 'text-default-500';

function ProfileDetails({profile}: {profile: PersonalAgentProfile}) {
  const {t} = useTranslation();
  return <>
    <div className="flex flex-wrap items-center gap-3 [overflow-wrap:anywhere]">
      <span className={`flex h-16 w-16 items-center justify-center rounded-full text-4xl ${profile.avatar==='sand'?'bg-[#ece4d7]':profile.avatar==='lilac'?'bg-[#e7e1f1]':'bg-[#d9e9f4]'}`} aria-hidden="true">🦊</span>
      <span className="text-lg font-medium">{profile.name}</span>
      <span className="text-xs text-default-500">{t(`personalTone_${profile.tone || 'warm'}`)}</span>
    </div>
    <p className="text-xs text-default-500">{t('personalShowUpdates')}: {t(profile.showUpdates !== false ? 'personalPreferenceOn' : 'personalPreferenceOff')}</p>
    {([['personalAgentInstructions',profile.instructions],['personalAgentAboutYou',profile.memory]] as const).map(([label, value]) =>
      value && <div key={label}>
        <p className="text-xs text-default-500">{t(label)}</p>
        <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{value}</p>
      </div>)}
  </>;
}

export const PersonalAgentView: React.FC<PersonalAgentViewProps> = props =>
  <AgentAccount key={props.clientId} {...props} />;

const AgentAccount: React.FC<PersonalAgentViewProps> = ({
  conversation, selectedRoomId, conversationSelection, clientId, roomUpdates, onRoomSelect, onMainRoomSelect, onOpenConnections, onBack, showSuccess, showError,
}) => {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = React.useState<PersonalAgentSnapshot | null>(null);
  const [profileDraft, setProfileDraft] = React.useState<PersonalAgentProfile | null>(null);
  const [connection, setConnection] = React.useState<CodexConnectionStatus | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [requiresSignIn, setRequiresSignIn] = React.useState(false);
  const [isBusy, setIsBusy] = React.useState(false);
  const [editingProfile,setEditingProfile] = React.useState<false | 'keyboard' | 'pointer'>(false);
  const editProfileButton = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    // A completed save can arrive after the user moved on to another control.
    if (!editingProfile && document.activeElement === document.body) editProfileButton.current?.focus();
  }, [editingProfile]);
  const [threadsOpen,setThreadsOpen]=React.useState(false);
  const [delegateOpen,setDelegateOpen]=React.useState(false);
  const [taskId,setTaskId]=React.useState<string>();
  const [inboxRevision,setInboxRevision]=React.useState(0);
  const [computerOpen,setComputerOpen]=React.useState(false);
  const [computerTab,setComputerTab]=React.useState<'Desktop'>();
  const [initialMail,setInitialMail]=React.useState<PersonalMail>();
  const [memoryId,setMemoryId]=React.useState<string>();
  const [fileId,setFileId]=React.useState<string>();
  const selectingMain=React.useRef(false);
  const [appSearch,setAppSearch] = React.useState('');
  const [tab, setTab] = React.useState<AgentTab>(() => new URLSearchParams(window.location.search).get('tab') === 'activity' ? 'activity' : 'chats');
  const profileDirty = React.useRef(false);
  React.useEffect(()=>{
    if (tab !== 'memory') {
      setMemoryId(undefined);
      profileDirty.current = false;
      setEditingProfile(false);
    }
  },[tab]);
  React.useEffect(()=>{if(conversationSelection)setTab('chats');},[conversationSelection]);

  const refreshVersion = React.useRef(0);
  const refresh = React.useCallback(async () => {
    const version = ++refreshVersion.current;
    const isCurrent = () => version === refreshVersion.current;
    // The conversation is usable before account status and badges arrive.
    const connectionRead = getCodexConnectionStatus(clientId).then(
      status => { if (isCurrent()) setConnection(status); },
      () => { if (isCurrent()) setConnection(null); },
    );
    try {
      const agent = await getPersonalAgent(clientId);
      if (!isCurrent()) return;
      setRequiresSignIn(false);
      setSnapshot(agent);
      if (!profileDirty.current) setProfileDraft(agent.profile);
    } catch (error) {
      if (!isCurrent()) return;
      const unauthorized = error instanceof Error && 'status' in error && error.status === 401;
      setRequiresSignIn(unauthorized);
      if (unauthorized) setSnapshot(null);
      showError(error instanceof Error ? error.message : t('personalAgentLoadFailed'));
    } finally {
      if (isCurrent()) setIsLoading(false);
      await connectionRead;
    }
  }, [clientId, showError, t]);

  React.useEffect(()=>{if(tab === 'goals' || tab === 'activity')void refresh();},[tab,refresh]);

  React.useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30000);
    const unsubscribe = subscribePersonalAgentUpdates(clientId, refresh);
    return () => {
      refreshVersion.current += 1;
      window.clearInterval(interval);
      unsubscribe();
    };
  }, [clientId, refresh]);

  const rooms = React.useMemo(() => sortRoomsByLastActivityDesc((snapshot?.rooms ?? []).map(room => {
    const updated = roomUpdates.find(item => item.id === room.id);
    return updated ? {...room,...pickNewerRoom(updated, room)} : room;
  })), [roomUpdates, snapshot]);
  const mainRoom = rooms.find(room => room.id === snapshot?.profile.mainRoomId);
  React.useEffect(()=>{if(mainRoom && !selectedRoomId && !selectingMain.current){selectingMain.current=true;(onMainRoomSelect || onRoomSelect)(mainRoom);}},[mainRoom,selectedRoomId,onMainRoomSelect,onRoomSelect]);
  const activeTask=rooms.find(room=>room.personalAgentTaskStatus==='waiting_input' || room.personalAgentTaskStatus==='waiting_review') || rooms.find(room=>room.personalAgentTaskStatus==='running');
  const agentStatus=activeTask?activeTask.personalAgentTaskStatus==='waiting_review'?t('personalSourceReadyReview',{title:activeTask.name}):activeTask.personalAgentTaskStatus==='waiting_input'?t('personalSourceNeedsInput',{title:activeTask.name}):activeTask.personalAgentTaskPlan?.find(step=>step.status==='in_progress')?.step || t('personalAgentThinking'):rooms.some(room=>room.personalAgentTaskStatus==='queued' && room.personalAgentTaskKind)?t('personalSourcePickingUp'):t('personalSourceHere');

  const isConnected = connection?.status === 'connected';

  const editProfile = (changes: Partial<PersonalAgentProfile>) => {
    profileDirty.current = true;
    setProfileDraft(previous => previous ? { ...previous, ...changes } : previous);
  };

  if (isLoading) return <div className="flex h-full w-full items-center justify-center"><Spinner label={t('personalAgentLoading')} color="secondary" /></div>;
  if (!snapshot || !profileDraft) return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6">
      <span className="text-4xl" aria-hidden="true">🦊</span>
      <p className={mutedClass}>{t('personalAgentLoadFailed')}</p>
      {requiresSignIn && <><p className={`max-w-md text-center text-sm ${mutedClass}`}>{t('personalAgentSignInHint')}</p><Button color="secondary" onPress={onOpenConnections}>{t('settings')}</Button></>}
      <Button onPress={() => { setIsLoading(true); void refresh(); }}>{t('retry')}</Button>
    </div>
  );

  const profileConflict = profileDraft.updatedAt !== snapshot.profile.updatedAt;
  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isBusy || profileConflict) return;
    setIsBusy(true);
    try {
      const {profile} = await updatePersonalAgentProfile(clientId, profileDraft, profileDraft.updatedAt);
      if (localStorage.getItem('clientId') !== clientId) return;
      refreshVersion.current += 1;
      profileDirty.current = false;
      setSnapshot(previous => previous ? {...previous,profile} : previous);
      setProfileDraft(profile);
      setEditingProfile(false);
      showSuccess(t('personalAgentProfileSaved'));
    } catch (error) {
      if (localStorage.getItem('clientId') !== clientId) return;
      if (error instanceof Error && 'status' in error && error.status === 409) await refresh();
      else showError(error instanceof Error ? error.message : t('personalAgentUpdateFailed'));
    } finally {
      setIsBusy(false);
    }
  };
  const memoryLibrary = <PersonalAgentMemory clientId={clientId} rooms={rooms} memoryId={memoryId}
    onShowAll={() => setMemoryId(undefined)} onRoomSelect={room => {setTab('chats'); onRoomSelect(room);}}
    showError={showError} showSuccess={showSuccess}/>;

  return (
    <div className="personal-agent-theme flex h-full min-h-0 w-full flex-col bg-background text-foreground" style={{paddingTop:'env(safe-area-inset-top)',paddingBottom:'env(safe-area-inset-bottom)'}} data-testid="personal-agent-view">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <header className="relative mx-5 h-[122px] shrink-0 pt-0.5 sm:h-[146px] sm:pt-3.5">
          <Button isIconOnly size="sm" variant="light" className="absolute left-0 top-4" aria-label={t('personalAgentConversations')} onPress={()=>setThreadsOpen(true)}><Icon icon="lucide:menu" className="h-5 w-5"/></Button>
          <button type="button" className="mx-auto flex max-w-[70%] flex-col items-center gap-1" onClick={()=>setTab('activity')} aria-label={t('personalSourceOpenActivity',{name:snapshot.profile.name})}>
            <span className={`flex h-[49px] w-[49px] items-center justify-center rounded-full text-3xl sm:h-[58px] sm:w-[58px] ${snapshot.profile.avatar==='sand'?'bg-[#ece4d7]':snapshot.profile.avatar==='lilac'?'bg-[#e7e1f1]':'bg-[#d9e9f4]'}`} aria-hidden="true">🦊</span>
            <span className="text-base font-semibold tracking-[-0.4px]">{snapshot.profile.name}</span><span className="max-w-full truncate text-[11px] text-default-500">{agentStatus}</span>
          </button>
          {tab==='chats' && <div className="mt-1 text-center"><Button size="sm" variant="flat" className="h-6 rounded-full text-xs" onPress={()=>{setComputerTab(undefined);setComputerOpen(true);}} startContent={<Icon icon="lucide:monitor"/>}>{t('personalAgentComputer')}</Button></div>}
          <PersonalAgentInbox clientId={clientId} rooms={rooms} onTask={setTaskId} onChange={refresh} showError={showError} revision={inboxRevision}/>
        </header>
        <div className={`min-h-0 flex-1 overflow-y-auto sm:px-[42px] ${tab==='chats'?'px-[17px]':'px-[22px] pb-4'}`} data-testid="personal-agent-content">
        {(['files','memory','tracking','mail','calendar'] as AgentTab[]).includes(tab) && <Button size="sm" variant="light" className="mb-[18px]" onPress={()=>setTab('apps')} startContent={<Icon icon="lucide:arrow-left" />}>{t('personalAgentBackToApps')}</Button>}
        {tab!=='chats' && <h2 className="mb-[22px] text-[25px] font-semibold">{t(tab==='activity'?'personalAgentActivity':tab==='ideas'?'personalAgentIdeas':tab==='goals'?'personalAgentGoals':tab==='apps'?'personalAgentApps':tab==='mail'?'personalGoogleMail':tab==='calendar'?'personalGoogleCalendar':tab==='files'?'personalAgentFiles':tab==='tracking'?'personalAgentTracking':'personalAgentPersonalityMemory')}</h2>}
        {conversation && tab === 'chats' ? <div className="h-full min-h-0">{conversation(()=>setThreadsOpen(true),tab=>{setComputerTab(tab);setComputerOpen(true);},(target,detail)=>{
          setInitialMail(target==='mail' && typeof detail!=='string' ? detail : undefined);
          setMemoryId(target==='memory' && typeof detail==='string' ? detail : undefined);
          setTab(target);
        })}</div> : <div className="space-y-5">
        {tab === 'apps' && <section className="space-y-5">
          <Input variant="bordered" labelPlacement="outside" label={t('personalAgentSearchApps')} placeholder={t('personalAgentSearchApps')} value={appSearch} onValueChange={setAppSearch} />
          {!isConnected && !appSearch.trim() && <div className={`${panelClass} flex items-center gap-3 p-4`}><span className="text-2xl" aria-hidden="true">🦊</span><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{t('personalAgentConnection')}</p><p className={`text-xs ${mutedClass}`}>{t(isConnected ? 'codexConnectionStatusConnected' : 'personalAgentConnectionHint')}</p></div>{!isConnected && <Button size="sm" onPress={onOpenConnections}>{t('personalAgentConnectAccount')}</Button>}</div>}
          <PersonalAgentConnections clientId={clientId} query={appSearch} onOpen={setTab} computerAvailable={isConnected} onComputer={()=>{if(!isConnected){onOpenConnections();return;}setComputerTab(undefined);setComputerOpen(true);}} showError={showError} />
        </section>}


        {tab === 'mail' && <PersonalAgentMail initialMail={initialMail} onMailOpened={()=>setInitialMail(undefined)} clientId={clientId} showError={showError} onOpenFiles={()=>setTab('files')} />}
        {tab === 'calendar' && <PersonalAgentCalendar clientId={clientId} />}
        {tab === 'files' && <PersonalAgentFiles key={clientId} clientId={clientId} initialFileId={fileId} showError={showError} />}
        {tab === 'tracking' && <PersonalAgentTracking key={clientId} clientId={clientId} showError={showError} showSuccess={showSuccess} onTask={setTaskId} />}

        {tab === 'chats' && <div className="flex min-h-48 items-center justify-center"><Spinner label={t('personalAgentLoading')}/></div>}

        {tab === 'ideas' && <PersonalAgentIdeas key={clientId} clientId={clientId} ideas={snapshot.ideas} rooms={rooms} isConnected={isConnected}
          onRoomSelect={onRoomSelect} onIdeasChange={ideas => setSnapshot(previous => previous ? { ...previous, ideas } : previous)}
          onIdeaChange={idea => setSnapshot(previous => previous ? { ...previous, ideas: previous.ideas.map(value => value.id === idea.id ? idea : value) } : previous)}
          onIdeasAppend={ideas => setSnapshot(previous => previous ? { ...previous, ideas: [...previous.ideas, ...ideas.filter(idea => !previous.ideas.some(value => value.id === idea.id))] } : previous)}
          showSuccess={showSuccess} showError={showError} />}

        {tab === 'goals' && <><PersonalAgentTracking key={`${clientId}:goals`} clientId={clientId} showError={showError} showSuccess={showSuccess} onTask={setTaskId} /><PersonalAgentGoals clientId={clientId} goals={snapshot.goals} rooms={rooms} isConnected={isConnected}
          onRoomSelect={onRoomSelect} onGoalsChange={update => setSnapshot(previous => previous ? { ...previous, goals:update(previous.goals) } : previous)}
          onRefresh={()=>{setInboxRevision(revision=>revision+1);void refresh();}}
          showSuccess={showSuccess} showError={showError} /></>}

        {tab === 'activity' && <PersonalAgentActivity clientId={clientId} rooms={rooms} onTask={setTaskId} showError={showError}/>}

        {tab === 'memory' && <section className="space-y-5">
          <div id="personal-personality-memory" className="space-y-5">
            {memoryId && memoryLibrary}
            {!editingProfile ? <section className={`${panelClass} space-y-4 p-5 sm:p-6`} data-testid="personal-agent-profile-summary">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold">{t('personalAgentYourAgent')}</h3>
                <Button ref={editProfileButton} size="sm" variant="light" onPress={event=>{
                  profileDirty.current=false;
                  setProfileDraft(snapshot.profile);
                  setEditingProfile(event.pointerType === 'keyboard' ? 'keyboard' : 'pointer');
                }}>{t('edit')}</Button>
              </div>
              <ProfileDetails profile={snapshot.profile}/>
            </section> : <form className={`${panelClass} space-y-5 p-5 sm:p-6`} onSubmit={saveProfile}>
              <h3 className="text-base font-semibold">{t('personalAgentYourAgent')}</h3>
              {profileConflict && <>
                <p role="alert" className="text-sm text-danger">{t('personalEditConflict')}</p>
                <div className="space-y-3 rounded-xl bg-content2 p-3">
                  <h4 className="text-sm font-medium">{t('personalLatestVersion')}</h4>
                  <ProfileDetails profile={snapshot.profile}/>
                </div>
                <h4 className="text-sm font-medium">{t('personalTaskLocalDraft')}</h4>
              </>}
              <fieldset className="min-w-0 space-y-5" disabled={isBusy}>
                <div className="flex justify-center gap-1 sm:gap-4" role="radiogroup" aria-label={t('personalAgentAvatar')}>{(['sky','sand','lilac'] as const).map(avatar=><button key={avatar} type="button" role="radio" aria-label={t(`personalAvatar_${avatar}`)} aria-checked={profileDraft.avatar===avatar} onClick={()=>editProfile({avatar})} className={`rounded-3xl p-1 sm:p-2 ${profileDraft.avatar===avatar?'ring-2 ring-secondary':''}`}><span className={`flex h-16 w-16 items-center justify-center rounded-full text-4xl ${avatar==='sky'?'bg-[#d9e9f4]':avatar==='sand'?'bg-[#ece4d7]':'bg-[#e7e1f1]'}`}>🦊</span></button>)}</div>
                <Input autoFocus={editingProfile === 'keyboard'} variant="bordered" labelPlacement="outside" label={t('personalAgentName')} value={profileDraft.name} maxLength={100} isRequired onValueChange={name=>editProfile({name})}/>
                <Textarea variant="bordered" labelPlacement="outside" minRows={2} maxRows={8} label={t('personalAgentInstructions')}
                  description={t('personalAgentInstructionsDescription')} value={profileDraft.instructions} maxLength={8000} onValueChange={instructions=>editProfile({instructions})}/>
                <Textarea variant="bordered" labelPlacement="outside" minRows={2} maxRows={8} label={t('personalAgentAboutYou')}
                  description={t('personalAgentMemoryFieldDescription')} value={profileDraft.memory} maxLength={16000} onValueChange={memory=>editProfile({memory})}/>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t('personalAgentTone')}>{(['warm','concise','thoughtful'] as const).map(tone=><Button key={tone} size="sm" variant={profileDraft.tone === tone || (!profileDraft.tone && tone === 'warm') ? 'flat' : 'light'} aria-pressed={profileDraft.tone === tone || (!profileDraft.tone && tone === 'warm')} onPress={()=>editProfile({tone})}>{t(`personalTone_${tone}`)}</Button>)}</div>
                <div className="space-y-3">
                  <Checkbox isSelected={profileDraft.showUpdates !== false} onValueChange={showUpdates => editProfile({ showUpdates })}>{t('personalShowUpdates')}</Checkbox>
                  <p className="text-xs text-default-500">{t('personalNotificationPreferencesHint')}</p>
                </div>
              </fieldset>
              <Button variant="light" isDisabled={isBusy} onPress={()=>{profileDirty.current=false;setProfileDraft(snapshot.profile);setEditingProfile(false);}}>{t('cancel')}</Button>
              <Button type="submit" color="secondary" isLoading={isBusy} isDisabled={profileConflict || !profileDraft.name.trim() || !profileDraft.avatar.trim()}>{t('save')}</Button>
            </form>}
            {!memoryId && memoryLibrary}
          </div>
        </section>}
        </div>}
        </div>
        <PersonalAgentChats clientId={clientId} rooms={rooms} mainRoom={mainRoom} selectedRoomId={selectedRoomId} isOpen={threadsOpen} onClose={()=>setThreadsOpen(false)} onRoomSelect={onRoomSelect}
          onRoomUpdated={room=>setSnapshot(previous=>previous?{...previous,rooms:previous.rooms.some(item=>item.id===room.id)?previous.rooms.map(item=>item.id===room.id?room:item):[...previous.rooms,room]}:previous)}
          onNavigate={setTab} onDelegate={()=>setDelegateOpen(true)} onComputer={()=>{setComputerTab(undefined);setComputerOpen(true);}} onRefresh={()=>void refresh()} onBack={onBack} showSuccess={showSuccess} showError={showError}/>
        <PersonalAgentComputer clientId={clientId} mainRoomId={selectedRoomId || snapshot.profile.mainRoomId} available={isConnected} initialTab={computerTab} isOpen={computerOpen} onClose={()=>setComputerOpen(false)} onFiles={file=>{setFileId(file?.id);setTab('files');}}/>
        <PersonalAgentDelegate clientId={clientId} isOpen={delegateOpen} onClose={()=>setDelegateOpen(false)} onTask={room=>{setSnapshot(previous=>previous?{...previous,rooms:[...previous.rooms,room]}:previous);setTaskId(room.id);}}/>
        {taskId && <PersonalAgentTaskDetailView clientId={clientId} roomId={taskId} isOpen onClose={()=>{setTaskId(undefined);void refresh();}} onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,taskId,request.id,answer);}}/>}
        <nav className="shrink-0 pb-[7px] pt-[10px] sm:pb-[22px]" aria-label={t('personalAgentSections')}>
          <div className="mx-auto flex w-full max-w-[370px] rounded-[40px] border border-divider bg-content1 p-[5px] shadow-sm">{tabs.map(item => {
            const active=tab===item.key || (item.key==='apps' && ['files','memory','tracking','mail','calendar'].includes(tab));
            return <button key={item.key} type="button" className={`flex h-[47px] min-w-0 flex-1 items-center justify-center rounded-[28px] ${active?'bg-content2':''}`} onClick={()=>setTab(item.key)} aria-label={t(item.label)} aria-current={active?'page':undefined}><Icon icon={item.icon} className="h-[23px] w-[23px]"/></button>;
          })}</div>
        </nav>
      </div>
    </div>
  );
};
