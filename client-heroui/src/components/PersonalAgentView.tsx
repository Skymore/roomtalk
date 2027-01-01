import { visibleFieldLabel } from '../utils/accessibility';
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
import { usePersonalAgentIdeas } from '../hooks/usePersonalAgentIdeas';
import { PersonalAgentIdeas } from './PersonalAgentIdeas';
import { PersonalAgentMemory } from './PersonalAgentMemory';
import { PersonalAgentGoals } from './PersonalAgentGoals';
import { goalRunsByRoom } from '../utils/personalGoalTime';
import { PersonalAgentChats } from './PersonalAgentChats';
import { Button, Checkbox, Input, Spinner, Textarea } from '@heroui/react';
import { ArrowLeft, Check, LayoutList, Lightbulb, Menu, MessageCircle, Monitor, Search, Shapes, SquareCheck, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getCodexConnectionStatus, type CodexConnectionState } from '../utils/codexConnection';
import { pickNewerRoom, sortRoomsByLastActivityDesc, upsertRoom } from '../utils/roomState';
import {
  getPersonalAgent, updatePersonalAgentProfile,answerPersonalAgentTaskInput,
  type PersonalAgentGoal, type PersonalAgentProfile, type PersonalAgentSnapshot,type PersonalMail,
} from '../utils/personalAgent';
import type { Room } from '../utils/types';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';

interface PersonalAgentViewProps {
  conversation?: (openThreads:()=>void,openComputer:(tab?:'Desktop')=>void,openWorkspace:PersonalWorkspaceOpener,active:boolean)=>React.ReactNode;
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
const tabs: { key: AgentTab; icon: LucideIcon; label: string }[] = [
  { key:'chats',icon:MessageCircle,label:'personalAgentChats' },
  { key:'activity',icon:LayoutList,label:'personalAgentActivity' },
  { key:'ideas',icon:Lightbulb,label:'personalAgentIdeas' },
  { key:'goals',icon:SquareCheck,label:'personalAgentGoals' },
  { key:'apps',icon:Shapes,label:'personalAgentApps' },
];
const mutedClass = 'text-default-500';

function AgentAvatar({color, className}: {color: string; className: string}) {
  const background = color === 'sand' ? '#ece4d7' : color === 'lilac' ? '#e7e1f1' : '#d9e9f4';
  return <svg aria-hidden="true" className={className} viewBox="0 0 40 40" fill="none">
    <circle cx="20" cy="20" r="20" fill={background}/>
    <path d="M8 9l9 5h6l9-5-2 10 3 5-13 9-13-9 3-5z" fill="#BD542B"/>
    <path d="M7 24q7-5 13 4 6-9 13-4l-13 9z" fill="#FFF9EC"/>
    <path d="M14 21l2 1m10-1-2 1" stroke="#442319" strokeWidth="1.8" strokeLinecap="round"/>
    <path d="M17.5 27h5L20 30z" fill="#442319"/>
  </svg>;
}

function ProfileDetails({profile,children}: {profile: PersonalAgentProfile; children?: React.ReactNode}) {
  const {t} = useTranslation();
  return <>
    <div className="flex items-center gap-3">
      {!children && <AgentAvatar color={profile.avatar} className="size-11 shrink-0"/>}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="text-base font-semibold">{profile.name}</p>
        <div className="flex flex-wrap items-center gap-x-3 text-xs text-default-500">
          <span>{t(`personalTone_${profile.tone || 'warm'}`)}</span>
          <span>{t('personalShowUpdates')} {t(profile.showUpdates !== false ? 'personalPreferenceOn' : 'personalPreferenceOff')}</span>
        </div>
      </div>
      {children}
    </div>
    {([['personalAgentInstructions',profile.instructions],['personalAgentAboutYou',profile.memory]] as const).map(([label, value]) =>
      value && <div key={label}>
        <p className="text-xs text-default-500">{t(label)}</p>
        <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{value}</p>
      </div>)}
  </>;
}

export const PersonalAgentView: React.FC<PersonalAgentViewProps> = props =>
  <AgentAccount key={props.clientId} {...props} />;

const denied = (error: unknown) => error instanceof Error && 'status' in error &&
  (error.status === 401 || error.status === 403);

const AgentAccount: React.FC<PersonalAgentViewProps> = ({
  conversation, selectedRoomId, conversationSelection, clientId, roomUpdates, onRoomSelect, onMainRoomSelect, onOpenConnections, onBack, showSuccess, showError,
}) => {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = React.useState<PersonalAgentSnapshot | null>(null);
  const [profileDraft, setProfileDraft] = React.useState<PersonalAgentProfile | null>(null);
  const [connection, setConnection] = React.useState<CodexConnectionState>('checking');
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
    if (tab !== 'files') setFileId(undefined);
    if (tab !== 'memory') {
      setMemoryId(undefined);
      profileDirty.current = false;
      setEditingProfile(false);
    }
  },[tab]);
  React.useEffect(()=>{if(conversationSelection)setTab('chats');},[conversationSelection]);

  // A slow connection check must not hold up the next task or profile update.
  const connectionRead = React.useRef<{again:boolean} | null>(null);
  const refreshConnection = React.useCallback(async () => {
    if (connectionRead.current) {
      connectionRead.current.again = true;
      return;
    }
    const request = {again:false};
    connectionRead.current = request;
    do {
      request.again = false;
      let next: CodexConnectionState;
      try {
        next = (await getCodexConnectionStatus(clientId)).status;
      } catch (error) {
        next = denied(error) ? 'denied' : 'unavailable';
      }
      if (connectionRead.current !== request) return;
      if (localStorage.getItem('clientId') !== clientId) break;
      setConnection(next);
    } while (request.again && !document.hidden);
    connectionRead.current = null;
  }, [clientId]);

  const refreshVersion = React.useRef(0);
  const createdDuringRefresh = React.useRef(new Set<string>());
  const createdGoalsDuringRefresh = React.useRef(new Set<string>());
  const accessVersion = React.useRef(0);
  const denyAccess = React.useCallback(()=>{
    refreshVersion.current += 1;
    accessVersion.current += 1;
    connectionRead.current = null;
    setConnection('checking');
    setIsLoading(false);
    setRequiresSignIn(true);
    setSnapshot(null);
    profileDirty.current = false;
    setProfileDraft(null);
    setEditingProfile(false);
    setIsBusy(false);
    setInitialMail(undefined);
    setTaskId(undefined);
    setComputerOpen(false);
    setDelegateOpen(false);
    setThreadsOpen(false);
  },[]);
  const ideas = usePersonalAgentIdeas(clientId,showError,denyAccess,tab==='ideas');
  const {receive:receiveIdeas,clear:clearIdeas} = ideas;
  const accessLost = React.useCallback((error: unknown) => {
    if (!denied(error)) return false;
    denyAccess();
    clearIdeas();
    return true;
  }, [denyAccess, clearIdeas]);
  const refresh = React.useCallback(async () => {
    const version = ++refreshVersion.current;
    const created = new Set<string>();
    createdDuringRefresh.current = created;
    const createdGoals = new Set<string>();
    createdGoalsDuringRefresh.current = createdGoals;
    const isCurrent = () => version === refreshVersion.current;
    void refreshConnection();
    try {
      const agent = await getPersonalAgent(clientId);
      if (!isCurrent()) return;
      setRequiresSignIn(false);
      setSnapshot(previous => {
        if (!previous) return agent;
        // A missing room is a deletion unless it was created during this read.
        const rooms = new Map(agent.rooms.map(room => [room.id, room]));
        for (const room of previous.rooms) {
          const incoming = rooms.get(room.id);
          if (incoming) rooms.set(room.id, pickNewerRoom(incoming, room));
          else if (created.has(room.id)) rooms.set(room.id, room);
        }
        // Execution progress can change without bumping the goal version.
        // Prefer the snapshot on ties, and keep creations made during this read.
        const goals = new Map(agent.goals.map(goal => [goal.id, goal]));
        const additions: PersonalAgentGoal[] = [];
        for (const goal of previous.goals) {
          const incoming = goals.get(goal.id);
          if (incoming) {
            if (Date.parse(goal.updatedAt) > Date.parse(incoming.updatedAt)) goals.set(goal.id, goal);
          } else if (createdGoals.has(goal.id)) additions.push(goal);
        }
        return {...agent,rooms:[...rooms.values()],goals:[...additions,...goals.values()]};
      });
      receiveIdeas(agent.ideas,agent.ideasTotal);
      if (!profileDirty.current) setProfileDraft(agent.profile);
    } catch (error) {
      if (!isCurrent() || accessLost(error)) return;
      showError(error instanceof Error ? error.message : t('personalAgentLoadFailed'));
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, [clientId, showError, t, receiveIdeas, accessLost, refreshConnection]);

  const previousTab = React.useRef(tab);
  React.useEffect(() => {
    if (previousTab.current !== tab && (tab === 'goals' || tab === 'activity')) void refresh();
    previousTab.current = tab;
  }, [tab, refresh]);

  React.useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30000);
    const unsubscribe = subscribePersonalAgentUpdates(clientId, refresh);
    return () => {
      refreshVersion.current += 1;
      connectionRead.current = null;
      window.clearInterval(interval);
      unsubscribe();
    };
  }, [clientId, refresh]);

  const rooms = React.useMemo(() => sortRoomsByLastActivityDesc((snapshot?.rooms ?? []).map(room => {
    const updated = roomUpdates.find(item => item.id === room.id);
    return updated ? {...room,...pickNewerRoom(updated, room)} : room;
  })), [roomUpdates, snapshot]);
  const goalRuns = React.useMemo(() => goalRunsByRoom(rooms, snapshot?.goals ?? []), [rooms, snapshot?.goals]);
  const mainRoom = rooms.find(room => room.id === snapshot?.profile.mainRoomId);
  React.useEffect(()=>{if(mainRoom && !selectedRoomId && !selectingMain.current){selectingMain.current=true;(onMainRoomSelect || onRoomSelect)(mainRoom);}},[mainRoom,selectedRoomId,onMainRoomSelect,onRoomSelect]);
  const profileLabelId = React.useId();
  const statusId = React.useId();
  const activeTask = rooms.find(room => room.personalAgentTaskStatus === 'waiting_input' ||
    (room.personalAgentTaskStatus === 'waiting_review' && !room.personalAgentActionExecuting))
    ?? rooms.find(room => room.personalAgentTaskStatus === 'waiting_review')
    ?? rooms.find(room => room.personalAgentTaskStatus === 'running');
  const agentStatus = activeTask?.personalAgentTaskStatus === 'waiting_review'
    ? t(activeTask.personalAgentActionExecuting ? 'personalSourceExecuting' : 'personalSourceReadyReview', {title:activeTask.name})
    : activeTask?.personalAgentTaskStatus === 'waiting_input' ? t('personalSourceNeedsInput',{title:activeTask.name})
    : activeTask ? activeTask.personalAgentTaskPlan?.find(step=>step.status==='in_progress')?.step || t('personalAgentThinking')
    : rooms.some(room=>room.personalAgentTaskStatus==='queued' && room.personalAgentTaskKind) ? t('personalSourcePickingUp') : undefined;

  const isConnected = connection === 'connected';
  const connectionAction = () => {
    if (connection === 'unavailable') {
      setConnection('checking');
      void refreshConnection();
    } else if (connection !== 'checking') onOpenConnections();
  };

  const editProfile = (changes: Partial<PersonalAgentProfile>) => {
    profileDirty.current = true;
    setProfileDraft(previous => previous ? { ...previous, ...changes } : previous);
  };

  if (isLoading && !requiresSignIn) return <div className="flex h-full w-full items-center justify-center"><Spinner label={t('personalAgentLoading')} color="secondary" /></div>;
  if (!snapshot || !profileDraft) return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6">
      <p role="alert" className={`max-w-md text-center text-sm ${mutedClass}`}>{t(requiresSignIn ? 'personalAgentSignInHint' : 'personalAgentLoadFailed')}</p>
      <div className="flex flex-wrap justify-center gap-2 [&_button]:min-h-11 [&_button]:rounded-lg">
        {requiresSignIn && <Button color="secondary" onPress={onOpenConnections}>{t('settings')}</Button>}
        <Button variant="light" aria-disabled={isLoading} aria-busy={isLoading}
          startContent={isLoading ? <Spinner size="sm" /> : undefined}
          onPress={() => { if (!isLoading) {setIsLoading(true);void refresh();} }}>{t('retry')}</Button>
      </div>
    </div>
  );

  const updateChat = (room: Room) => {
    const created = !snapshot.rooms.some(item => item.id === room.id);
    if (created) createdDuringRefresh.current.add(room.id);
    setSnapshot(previous => {
      const existing = previous?.rooms.find(item => item.id === room.id);
      if (!previous || (!existing && !created)) return previous;
      return {...previous,rooms:upsertRoom(previous.rooms,pickNewerRoom(room,existing))};
    });
  };
  const goalAccess = accessVersion.current;
  const updateGoal = (goal: PersonalAgentGoal, action?: 'create' | 'delete') => {
    if (goalAccess !== accessVersion.current || localStorage.getItem('clientId') !== clientId) return;
    if (action === 'create') createdGoalsDuringRefresh.current.add(goal.id);
    setSnapshot(previous => {
      if (!previous) return previous;
      const {goals} = previous;
      if (action === 'delete') return {...previous, goals:goals.filter(item => item.id !== goal.id)};
      const current = goals.find(item => item.id === goal.id);
      if (!current) return action === 'create' ? {...previous, goals:[goal,...goals]} : previous;
      if (Date.parse(goal.updatedAt) <= Date.parse(current.updatedAt)) return previous;
      return {...previous, goals:goals.map(item => item.id === goal.id ? goal : item)};
    });
  };
  const profileConflict = profileDraft.updatedAt !== snapshot.profile.updatedAt;
  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isBusy || profileConflict) return;
    const access = accessVersion.current;
    setIsBusy(true);
    try {
      const {profile} = await updatePersonalAgentProfile(clientId, profileDraft, profileDraft.updatedAt);
      if (access !== accessVersion.current || localStorage.getItem('clientId') !== clientId) return;
      refreshVersion.current += 1;
      profileDirty.current = false;
      setSnapshot(previous => previous ? {...previous,profile} : previous);
      setProfileDraft(profile);
      setEditingProfile(false);
      showSuccess(t('personalAgentProfileSaved'));
    } catch (error) {
      if (access !== accessVersion.current || localStorage.getItem('clientId') !== clientId) return;
      if (accessLost(error)) return;
      if (error instanceof Error && 'status' in error && error.status === 409) await refresh();
      else showError(error instanceof Error ? error.message : t('personalAgentUpdateFailed'));
    } finally {
      if (access === accessVersion.current) setIsBusy(false);
    }
  };
  const memoryLibrary = <PersonalAgentMemory clientId={clientId} rooms={rooms} memoryId={memoryId}
    onShowAll={() => setMemoryId(undefined)} onRoomSelect={room => {setTab('chats'); onRoomSelect(room);}}
    showError={showError} showSuccess={showSuccess}/>;

  return (
    <div className="personal-agent-theme flex h-full min-h-0 w-full flex-col bg-background text-foreground" style={{paddingTop:'env(safe-area-inset-top)',paddingBottom:'env(safe-area-inset-bottom)'}} data-testid="personal-agent-view">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <header className="flex min-h-[60px] shrink-0 items-center gap-1 px-2 sm:min-h-[68px] sm:px-6">
          <Button isIconOnly variant="light" className="size-11" aria-label={t('personalAgentConversations')} onPress={()=>setThreadsOpen(true)}>
            <Menu size={20} aria-hidden="true"/>
          </Button>
          <button type="button" className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left"
            onClick={()=>activeTask ? setTaskId(activeTask.id) : setTab('activity')}
            aria-haspopup={activeTask ? 'dialog' : undefined}
            aria-describedby={activeTask?.personalAgentTaskStatus==='running' ? statusId : undefined}
            aria-label={!activeTask ? t('personalSourceOpenActivity',{name:snapshot.profile.name})
              : activeTask.personalAgentTaskStatus==='running' ? `${t('personalTaskDetail')} · ${activeTask.name}` : agentStatus}>
            <AgentAvatar color={snapshot.profile.avatar} className="size-9 shrink-0"/>
            <span className="min-w-0">
              <span className="block truncate text-base font-semibold">{snapshot.profile.name}</span>
              <span id={statusId} role="status" className="block truncate text-xs text-default-600">{agentStatus}</span>
            </span>
          </button>
          {tab==='chats' && <Button isIconOnly variant="light" className="size-11" aria-label={t('personalAgentComputer')} title={t('personalAgentComputer')}
            onPress={()=>{setComputerTab(undefined);setComputerOpen(true);}}>
            <Monitor size={20} aria-hidden="true"/>
          </Button>}
          <PersonalAgentInbox clientId={clientId} goalRuns={goalRuns} onTask={setTaskId} onChange={refresh} showError={showError} revision={inboxRevision}/>
        </header>
        <div className={`min-h-0 flex-1 overflow-y-auto sm:px-[42px] ${tab==='chats'?'px-[17px]':'px-[22px] pb-4'}`} data-testid="personal-agent-content">
        {tab!=='chats' && tab!=='ideas' && tab!=='files' && <div className="mb-4 flex min-h-11 items-center gap-2">
          {(['memory','tracking','mail','calendar'] as AgentTab[]).includes(tab) &&
            <Button isIconOnly variant="light" className="-ml-2 size-11" aria-label={t('personalAgentBackToApps')} onPress={()=>setTab('apps')}>
              <ArrowLeft size={20} aria-hidden="true"/>
            </Button>}
          <h2 className="text-[23px] font-semibold leading-tight [overflow-wrap:anywhere]">{t(tab==='activity'?'personalAgentActivity':tab==='goals'?'personalAgentGoals':tab==='apps'?'personalAgentApps':tab==='mail'?'personalGoogleMail':tab==='calendar'?'personalGoogleCalendar':tab==='tracking'?'personalAgentTracking':'personalAgentPersonalityMemory')}</h2>
        </div>}
        {conversation && <div key={selectedRoomId} hidden={tab!=='chats'} className="h-full min-h-0">{conversation(()=>setThreadsOpen(true),tab=>{setComputerTab(tab);setComputerOpen(true);},(target,detail)=>{
          setInitialMail(target==='mail' && typeof detail!=='string' ? detail : undefined);
          setMemoryId(target==='memory' && typeof detail==='string' ? detail : undefined);
          setTab(target);
        },tab==='chats')}</div>}
        {(!conversation || tab!=='chats') && <div className="space-y-5">
        {tab === 'apps' && <section className="space-y-5">
          <Input variant="bordered" aria-label={t('personalAgentSearchApps')} placeholder={t('personalAgentSearchApps')}
            startContent={<Search className="shrink-0 text-default-500" size={17} aria-hidden="true"/>} value={appSearch} onValueChange={setAppSearch}/>
          <PersonalAgentConnections clientId={clientId} query={appSearch} onOpen={setTab} computerStatus={connection}
            onComputer={() => {
              if (!isConnected) return connectionAction();
              setComputerTab(undefined);
              setComputerOpen(true);
            }} showError={showError} />
        </section>}


        {tab === 'mail' && <PersonalAgentMail initialMail={initialMail} onMailOpened={()=>setInitialMail(undefined)} clientId={clientId} showError={showError} />}
        {tab === 'calendar' && <PersonalAgentCalendar clientId={clientId} />}
        {tab === 'files' && <PersonalAgentFiles key={clientId} clientId={clientId} initialFileId={fileId} onBack={()=>setTab('apps')} showError={showError} />}
        {tab === 'tracking' && <PersonalAgentTracking key={clientId} clientId={clientId} showError={showError} accessLost={accessLost} onTask={setTaskId} />}

        {tab === 'chats' && <div className="flex min-h-48 items-center justify-center"><Spinner label={t('personalAgentLoading')}/></div>}

        {tab === 'ideas' && <PersonalAgentIdeas clientId={clientId} list={ideas} />}

        {tab === 'goals' && <><PersonalAgentTracking key={`${clientId}:goals`} clientId={clientId} showError={showError} accessLost={accessLost} onTask={setTaskId} /><PersonalAgentGoals clientId={clientId} goals={snapshot.goals} rooms={rooms} isConnected={isConnected}
          onRoomSelect={onRoomSelect} onGoalsChange={updateGoal}
          onRefresh={()=>{setInboxRevision(revision=>revision+1);void refresh();}}
          showSuccess={showSuccess} showError={showError} /></>}

        {tab === 'activity' && <PersonalAgentActivity clientId={clientId} rooms={rooms} goalRuns={goalRuns} onTask={setTaskId}/>}

        {tab === 'memory' && <section className="space-y-5">
          <div id="personal-personality-memory" className="space-y-5 [&_button]:min-h-11">
            {memoryId && memoryLibrary}
            {!editingProfile ? <section className="space-y-3" data-testid="personal-agent-profile-summary">
              <ProfileDetails profile={snapshot.profile}>
                <Button ref={editProfileButton} size="sm" variant="light" onPress={event=>{
                  profileDirty.current=false;
                  setProfileDraft(snapshot.profile);
                  setEditingProfile(event.pointerType === 'keyboard' ? 'keyboard' : 'pointer');
                }}>{t('edit')}</Button>
              </ProfileDetails>
            </section> : <form className="space-y-5" onSubmit={saveProfile}>
              {profileConflict && <>
                <p role="alert" className="text-sm text-danger">{t('personalEditConflict')}</p>
                <div className="space-y-3 rounded-xl bg-content2 p-3">
                  <h4 className="text-sm font-medium">{t('personalLatestVersion')}</h4>
                  <ProfileDetails profile={snapshot.profile}/>
                </div>
                <h4 className="text-sm font-medium">{t('personalTaskLocalDraft')}</h4>
              </>}
              <fieldset className="flex min-w-0 flex-col gap-4" disabled={isBusy}>
                <div className="flex gap-3" role="radiogroup" aria-label={t('personalAgentAvatar')}>
                  {(['sky','sand','lilac'] as const).map(avatar => <button key={avatar} type="button" role="radio" aria-label={t(`personalAvatar_${avatar}`)}
                    aria-checked={profileDraft.avatar===avatar} onClick={()=>editProfile({avatar})} className="relative rounded-full p-1 aria-checked:ring-2 aria-checked:ring-secondary">
                    <AgentAvatar color={avatar} className="size-12"/>
                    {profileDraft.avatar===avatar && <Check size={16} strokeWidth={3} className="absolute bottom-0 right-0 rounded-full bg-secondary p-0.5 text-secondary-foreground" aria-hidden="true"/>}
                  </button>)}
                </div>
                <Input autoFocus={editingProfile === 'keyboard'} variant="bordered" labelPlacement="outside" {...visibleFieldLabel(profileLabelId+'-Name', t('personalAgentName'))} value={profileDraft.name} maxLength={100} isRequired onValueChange={name=>editProfile({name})}/>
                <Textarea variant="bordered" labelPlacement="outside" minRows={2} maxRows={8} {...visibleFieldLabel(profileLabelId+'-Instructions', t('personalAgentInstructions'))}
                  value={profileDraft.instructions} maxLength={8000} onValueChange={instructions=>editProfile({instructions})}/>
                <Textarea variant="bordered" labelPlacement="outside" minRows={2} maxRows={8} {...visibleFieldLabel(profileLabelId+'-AboutYou', t('personalAgentAboutYou'))}
                  value={profileDraft.memory} maxLength={16000} onValueChange={memory=>editProfile({memory})}/>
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
          onRoomUpdated={updateChat}
          onNavigate={setTab} onDelegate={()=>setDelegateOpen(true)} onComputer={()=>{setComputerTab(undefined);setComputerOpen(true);}} onRefresh={()=>void refresh()} onBack={onBack} showSuccess={showSuccess} showError={showError}/>
        <PersonalAgentComputer clientId={clientId} mainRoomId={selectedRoomId || snapshot.profile.mainRoomId} connection={connection} onConnectionAction={connectionAction}
          initialTab={computerTab} isOpen={computerOpen} onClose={()=>setComputerOpen(false)} onFiles={file=>{setFileId(file?.id);setTab('files');}}/>
        <PersonalAgentDelegate clientId={clientId} isOpen={delegateOpen} onClose={()=>setDelegateOpen(false)} onTask={room=>{setSnapshot(previous=>previous?{...previous,rooms:[...previous.rooms,room]}:previous);setTaskId(room.id);}}/>
        {taskId && <PersonalAgentTaskDetailView clientId={clientId} roomId={taskId} goalTimeZone={goalRuns.get(taskId)?.timeZone} isOpen onClose={()=>{setTaskId(undefined);void refresh();}} onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,taskId,request.id,answer);}}/>}
        <nav className="shrink-0 border-t border-divider py-1" aria-label={t('personalAgentSections')}>
          <div className="mx-auto flex max-w-md">{tabs.map(({key, icon: TabIcon, label}) => {
            const active = tab===key || (key==='apps' && ['files','memory','tracking','mail','calendar'].includes(tab));
            return <button key={key} type="button" aria-label={t(label)} title={t(label)} aria-current={active?'page':undefined}
              className={`relative flex h-11 min-w-0 flex-1 items-center justify-center rounded-md hover:bg-content2 ${active?'text-secondary':'text-default-600'}`}
              onClick={()=>setTab(key)}>
              <TabIcon size={22} strokeWidth={active?2.4:1.8} aria-hidden="true"/>
              {active && <span className="absolute bottom-0 h-0.5 w-4 rounded bg-current"/>}
            </button>;
          })}</div>
        </nav>
      </div>
    </div>
  );
};
