// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentView } from './PersonalAgentView';
import * as goalsView from './PersonalAgentGoals';
import { signalPersonalAgentUpdate } from '../utils/personalAgentUpdates';
import type { PersonalAgentSnapshot } from '../utils/personalAgent';

const api = vi.hoisted(() => ({
  getRoomById: vi.fn(), readPersonalAgentMemory: vi.fn(),
  readPersonalAgentWatch: vi.fn(),
  readPersonalAgentPending: vi.fn(),
  personalGoogleRequest:vi.fn(),readPersonalAgentNotifications: vi.fn(), markPersonalAgentNotificationRead: vi.fn(), readPersonalAgentWatches: vi.fn(), createPersonalAgentWatch: vi.fn(), controlPersonalAgentWatch: vi.fn(), removePersonalAgentWatch: vi.fn(),
  readPersonalAgentIdeas: vi.fn(), refreshPersonalAgentIdeas: vi.fn(), acceptPersonalAgentIdea: vi.fn(), dismissPersonalAgentIdea: vi.fn(),
  generatePersonalAgentChatTitle: vi.fn(), delegatePersonalAgentTask: vi.fn(), getPersonalAgent: vi.fn(), getCodexConnectionStatus: vi.fn(), createPersonalAgentThread: vi.fn(), updatePersonalAgentThread: vi.fn(),
  cancelPersonalAgentGoal: vi.fn(), createPersonalAgentGoal: vi.fn(), updatePersonalAgentGoal: vi.fn(), deletePersonalAgentGoal: vi.fn(),
  mergePersonalAgentMemories: vi.fn(), readPersonalAgentMemories: vi.fn(), savePersonalAgentMemory: vi.fn(), forgetPersonalAgentMemory: vi.fn(), runPersonalAgentGoal: vi.fn(), updatePersonalAgentProfile: vi.fn(),
}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('../utils/socket', () => api);
vi.mock('../utils/codexConnection', () => api);
vi.mock('./PersonalAgentTaskDetail',()=>({PersonalAgentTaskDetailView:({roomId}:{roomId:string})=><div data-testid="source-task-detail">{roomId}</div>}));
vi.mock('react-i18next', () => { const t = (key: string) => key; return { useTranslation: () => ({ t, i18n: { language: 'en' } }) }; });
vi.mock('@iconify/react', () => ({ Icon: () => <span /> }));
vi.mock('@heroui/react', async () => {
  const {forwardRef} = await import('react');
  return {
    Button: forwardRef<HTMLButtonElement, Record<string, any>>(function Button({ children, onPress, isDisabled, type = 'button', ...props }, ref) {
      return <button ref={ref} type={type} disabled={isDisabled} onClick={onPress} aria-label={props['aria-label']} aria-describedby={props['aria-describedby']}>{children}</button>;
    }),
    Checkbox: ({ children, isSelected, isDisabled, onValueChange }: Record<string, any>) => <label><input type="checkbox" checked={isSelected} disabled={isDisabled} onChange={event => onValueChange(event.target.checked)} />{children}</label>,
    Chip: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
    Spinner: ({ label }: { label: string }) => <span>{label}</span>,
    Input: forwardRef<HTMLInputElement, Record<string, any>>(function Input({ label, value, onValueChange, type, ...props }, ref) {
      return <label>{label}<input ref={ref} aria-label={label || props['aria-label']} value={value} type={type} onChange={event => onValueChange(event.target.value)} /></label>;
    }),
    Textarea: forwardRef<HTMLTextAreaElement, Record<string, any>>(function Textarea({ id, label, value, onValueChange, maxLength, isReadOnly }, ref) {
      return <label>{label}<textarea id={id} ref={ref} aria-label={label} value={value} readOnly={isReadOnly} maxLength={maxLength} onChange={event => onValueChange(event.target.value)} /></label>;
    }),
    Dropdown: ({ children }: any) => <div>{children}</div>,
    DropdownTrigger: ({ children }: any) => <div>{children}</div>,
    DropdownMenu: ({ children }: any) => <div>{children}</div>,
    DropdownItem: ({ children, onPress }: any) => <button onClick={onPress}>{children}</button>,
    Modal: forwardRef<HTMLDivElement, Record<string, any>>(function Modal({ children, isOpen, onClose }, ref) {
      return isOpen ? <div ref={ref} role="dialog" onKeyDown={event=>{if(event.key==='Escape')onClose?.();}}>{children}</div> : null;
    }),
    ModalContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    ModalHeader: ({ children }: { children: React.ReactNode }) => <h3>{children}</h3>,
    ModalBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    ModalFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Select: ({ children, label, selectedKeys, onSelectionChange }: Record<string, any>) => <label>{label}<select aria-label={label} value={selectedKeys[0]} onChange={event => onSelectionChange(new Set([event.target.value]))}>{React.Children.map(children, child => React.isValidElement(child) ? React.cloneElement(child as React.ReactElement<any>, { value: String(child.key).replace(/^\.\$/, '') }) : child)}</select></label>,
    SelectItem: ({ children, value }: Record<string, any>) => <option value={value}>{children}</option>,
  };
});

const snapshot: PersonalAgentSnapshot = {
  ideas: [], ideasTotal: 0,
  profile: { clientId: 'client-1', name: 'Muse', avatar: 'sky', instructions: '', memory: '', mainRoomId: 'main-1', createdAt: '2026-10-05T12:00:00Z', updatedAt: '2026-10-05T12:00:00Z' },
  rooms: [{ id: 'main-1', name: 'Main chat', type: 'codeAgent', codeAgentBackend: 'codex-app-server', personalAgentOwnerId: 'client-1', personalAgentThreadKind: 'main', createdAt: '2026-10-05T12:00:00Z', creatorId: 'client-1' }],
  goals: [{ id: 'goal-1', clientId: 'client-1', title: 'Morning brief', prompt: 'Review my plan', schedule: 'daily', time: '09:00', timezone: 'America/Los_Angeles', enabled: true, createdAt: '2026-10-05T12:00:00Z', updatedAt: '2026-10-05T12:00:00Z' }],
};
const props = () => ({ clientId: 'client-1', roomUpdates: [], onRoomSelect: vi.fn(), onOpenConnections: vi.fn(), showSuccess: vi.fn(), showError: vi.fn() });

describe('PersonalAgentView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('clientId','client-1');
    api.personalGoogleRequest.mockResolvedValue({actions:[]});
    api.readPersonalAgentPending.mockResolvedValue({items:[],total:0});
    api.getPersonalAgent.mockResolvedValue(snapshot);
    api.readPersonalAgentNotifications.mockResolvedValue({ notifications: [], total: 0, unread: 0 });
    api.readPersonalAgentWatches.mockResolvedValue({ watches: [], total: 0 });
    api.readPersonalAgentMemories.mockResolvedValue({ memories: [], total: 0 });
    api.getCodexConnectionStatus.mockResolvedValue({ status: 'connected' });
  });
  afterEach(cleanup);

  it('opens the waiting main conversation from its status and leaves the Activity tab available', async () => {
    const room = {...snapshot.rooms[0], personalAgentTaskStatus:'waiting_input' as const};
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[room]});
    render(<PersonalAgentView {...props()} selectedRoomId={room.id} conversation={() => <p>Conversation</p>}/>);
    const status = await screen.findByText('personalSourceNeedsInput');
    const button = status.closest('button')!;
    expect(button.getAttribute('aria-label')).toContain('personalSourceNeedsInput');
    fireEvent.click(status);
    expect(screen.getByTestId('source-task-detail').textContent).toBe(room.id);
    expect(screen.getByText('Conversation')).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalAgentActivity'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalUpdates'}).querySelector('svg')).toBeTruthy();
  });

  it('retains a conversation only while its account and selected room stay the same', async () => {
    const callbacks = props();
    const conversation=()=> <textarea aria-label="Composer" />;
    const view=(roomId:string,clientId='client-1')=><PersonalAgentView {...callbacks} clientId={clientId} selectedRoomId={roomId} conversation={conversation}/>;
    const {rerender}=render(view('main-1'));
    const editor=await screen.findByLabelText('Composer');
    fireEvent.change(editor,{target:{value:'Unsent'}});
    fireEvent.click(screen.getByRole('button',{name:'personalAgentActivity'}));
    expect(screen.queryByRole('textbox',{name:'Composer'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalAgentChats'}));
    expect(screen.getByDisplayValue('Unsent')).toBe(editor);
    rerender(view('other'));
    expect(screen.queryByDisplayValue('Unsent')).toBeNull();
    fireEvent.change(screen.getByLabelText('Composer'),{target:{value:'Other room'}});
    rerender(view('other','client-2'));
    await screen.findByLabelText('Composer');
    expect(screen.queryByDisplayValue('Other room')).toBeNull();
  });

  it('pauses hints while hidden and refreshes the active account on wake without replacing its editor', async () => {
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
    try {
      const conversation=()=> <textarea aria-label="Composer" />;
      await act(async()=>{ render(<PersonalAgentView {...props()} conversation={conversation} selectedRoomId="main-1"/>); });
      const editor=screen.getByLabelText('Composer');
      fireEvent.change(editor,{target:{value:'Unsent'}});
      hidden.mockReturnValue(true);
      signalPersonalAgentUpdate('client-1');
      fireEvent.focus(window);
      await act(async()=>{vi.advanceTimersByTime(500);});
      expect(api.getPersonalAgent).toHaveBeenCalledTimes(1);
      hidden.mockReturnValue(false);
      await act(async()=>{fireEvent(document,new Event('visibilitychange'));fireEvent.focus(window);});
      expect(api.getPersonalAgent).toHaveBeenCalledTimes(2);
      signalPersonalAgentUpdate('client-1');
      signalPersonalAgentUpdate('client-1');
      await act(async()=>{vi.advanceTimersByTime(300);});
      expect(api.getPersonalAgent).toHaveBeenCalledTimes(3);
      expect(api.readPersonalAgentPending).toHaveBeenCalledTimes(3);
      expect(api.readPersonalAgentNotifications).toHaveBeenCalledTimes(3);
      expect(screen.getByLabelText('Composer')).toBe(editor);
      expect((editor as HTMLTextAreaElement).value).toBe('Unsent');
    } finally {hidden.mockRestore();vi.useRealTimers();}
  });

  it('reads the activity deep link once and refreshes again on later visits', async () => {
    const original = window.location.href;
    window.history.replaceState(null, '', '/?personal=1&tab=activity');
    api.personalGoogleRequest.mockResolvedValue({actions:[],activity:[]});
    try {
      render(<PersonalAgentView {...props()}/>);
      await screen.findByText('personalTaskActivityEmpty');
      expect(api.getPersonalAgent).toHaveBeenCalledTimes(1);
      expect(api.getCodexConnectionStatus).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));
      await waitFor(()=>expect(api.getPersonalAgent).toHaveBeenCalledTimes(2));
      fireEvent.click(screen.getByRole('button',{name:'personalAgentActivity'}));
      await waitFor(()=>expect(api.getPersonalAgent).toHaveBeenCalledTimes(3));
    } finally {
      window.history.replaceState(null, '', original);
    }
  });

  it('refreshes task status on a socket hint while the wake-up Codex read is pending', async () => {
    vi.useFakeTimers();
    try {
      await act(async()=>{render(<PersonalAgentView {...props()} selectedRoomId="main-1"/>);});
      api.getCodexConnectionStatus.mockReturnValueOnce(new Promise(()=>{}));
      await act(async()=>{fireEvent.focus(window);});
      expect(api.getCodexConnectionStatus).toHaveBeenCalledTimes(2);
      api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[{...snapshot.rooms[0],personalAgentTaskStatus:'waiting_input'}]});
      signalPersonalAgentUpdate('client-1');
      await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
      expect(api.getPersonalAgent).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('button',{name:'personalSourceNeedsInput'})).toBeTruthy();
      expect(api.getCodexConnectionStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  const openMemorySettings = () => {
    fireEvent.click(screen.getByRole('button',{name:'personalAgentApps'}));
    fireEvent.click(screen.getByRole('button',{name:/personalAgentPersonalityMemory/}));
    expect(screen.queryByLabelText('personalAgentName')).toBeNull();
    expect(screen.getByTestId('personal-memory-library')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('personal-agent-profile-summary')).getByRole('button',{name:'edit'}));
  };


  const suggestion = (id: string) => ({ id, title: `Suggestion ${id}`, reason: 'A saved decision needs a next step', prompt: 'Read the saved topic',
    source: { kind: 'memory' as const, id: `note-${id}`, title: 'Actual topic', excerpt: 'Confirmed source text', recordedAt: snapshot.profile.updatedAt },
    automatic: false, status: 'new' as const, createdAt: snapshot.profile.createdAt, updatedAt: snapshot.profile.updatedAt });

  it.each(['main', 'task'] as const)('shows work status without repeating the %s conversation title before a plan exists', async kind => {
    const room = { ...snapshot.rooms[0], id: kind === 'main' ? 'main-1' : 'side-1', name: kind === 'main' ? 'Main chat' : 'Side chat', personalAgentThreadKind: kind, personalAgentTaskStatus: 'running' as const };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, rooms: kind === 'main' ? [room] : [...snapshot.rooms, room] });
    render(<PersonalAgentView {...props()} selectedRoomId={room.id} conversation={() => <p>{room.name}</p>} />);
    await screen.findByText('personalAgentThinking');
    expect(screen.getAllByText(room.name)).toHaveLength(1);
    const status=screen.getByRole('status');
    const button=screen.getByRole('button',{name:'personalTaskDetail · '+room.name});
    expect(button.getAttribute('aria-describedby')).toBe(status.id);
    fireEvent.click(button);
    expect(screen.getByTestId('source-task-detail').textContent).toBe(room.id);
    expect(screen.getByRole('button',{name:'personalAgentChats'}).getAttribute('aria-current')).toBe('page');
  });

  it('keeps the status shortcut distinct from the running task card on Activity',async()=>{
    const task={...snapshot.rooms[0],id:'plan',name:'Riverside',personalAgentTaskKind:'plan' as const,personalAgentTaskStatus:'running' as const};
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[...snapshot.rooms,task]});
    api.personalGoogleRequest.mockResolvedValue({actions:[],activity:[]});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1"/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalAgentActivity'}));
    expect(screen.getByRole('button',{name:'personalTaskDetail · Riverside'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalTaskOpen'})).toBe(screen.getByTestId('personal-activity-room'));
  });

  it.each([true,false])('opens the exact room and shows its current review state (executing=%s)', async executing => {
    const room = {...snapshot.rooms[0],id:'task-1',name:'Itinerary',personalAgentThreadKind:'task' as const,
      personalAgentTaskKind:'plan' as const,personalAgentTaskStatus:'waiting_review' as const,personalAgentActionExecuting:executing};
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[...snapshot.rooms,room]});
    api.personalGoogleRequest.mockResolvedValue({actions:[],activity:[]});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1" conversation={()=><textarea aria-label="Draft"/>}/>);
    const editor=await screen.findByLabelText('Draft');
    fireEvent.change(editor,{target:{value:'Another draft'}});
    const button=screen.getByRole('button',{name:executing?'personalSourceExecuting':'personalSourceReadyReview'});
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(button);
    expect(screen.getByTestId('source-task-detail').textContent).toBe(room.id);
    expect(screen.getByDisplayValue('Another draft')).toBe(editor);
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'personalAgentActivity'}));
    const card=await screen.findByTestId('personal-activity-room');
    expect(card.textContent).toContain(executing?'personalGoogleAction_executing':'personalGoogleNeedsReview');
  });

  it('prioritizes a pending review over a newer execution and does not move focus on refresh',async()=>{
    const executing={...snapshot.rooms[0],personalAgentTaskStatus:'waiting_review' as const,personalAgentActionExecuting:true};
    const review={...executing,id:'side',name:'Review me',personalAgentThreadKind:'task' as const,personalAgentActionExecuting:false};
    api.getPersonalAgent.mockResolvedValueOnce({...snapshot,rooms:[executing]}).mockResolvedValue({...snapshot,rooms:[executing,review]});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1" conversation={()=><textarea aria-label="Draft"/>}/>);
    const editor=await screen.findByLabelText('Draft');
    editor.focus();
    await act(async()=>{fireEvent.focus(window);});
    const button=await screen.findByRole('button',{name:'personalSourceReadyReview'});
    expect(document.activeElement).toBe(editor);
    fireEvent.click(button);
    expect(screen.getByTestId('source-task-detail').textContent).toBe('side');
  });

  it('keeps activity navigation when no task needs attention or is running',async()=>{
    api.personalGoogleRequest.mockResolvedValue({actions:[],activity:[]});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1"/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalSourceOpenActivity'}));
    expect(await screen.findByText('personalTaskActivityEmpty')).toBeTruthy();
    expect(screen.queryByTestId('source-task-detail')).toBeNull();
  });

  const watch = { id: 'watch', roomId: 'watch-room', title: 'Availability', url: 'https://example.org/stock', condition: 'change', value: '',
    intervalMinutes: 30, status: 'active', updatedAt: snapshot.profile.updatedAt };
  const openTracking = async () => {
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    await act(async()=>{fireEvent.click(screen.getByRole('button', { name: 'personalAgentGoals' }));});
  };
  const trackingButton=(name:string)=>screen.getByRole('button',{name});
  const closeTracking=()=>fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});

  describe('watch snapshots',()=>{
    const read=(watches:(typeof watch)[],total=watches.length)=>({watches,total});
    const rows=()=>screen.getAllByTestId('personal-watch-card');
    beforeEach(()=>{vi.useFakeTimers({toFake:['setInterval','clearInterval']});});
    afterEach(()=>{vi.useRealTimers();});
    const refresh=async()=>act(async()=>{vi.advanceTimersByTime(15000);});
    const submit=()=>{
      fireEvent.click(trackingButton('personalWatchTrack'));
      fireEvent.change(screen.getByLabelText('personalWatchSourceTitle'),{target:{value:watch.title}});
      fireEvent.change(screen.getByLabelText('personalWatchSourceURL'),{target:{value:watch.url}});
      fireEvent.click(trackingButton('personalWatchStart'));
    };

    it('describes same-name watches with their own visible status as it changes',async()=>{
      const old={...watch,id:'older',roomId:'old-room',status:'stopped'};
      api.readPersonalAgentWatches.mockResolvedValueOnce(read([watch,old]));
      await openTracking();
      const [current,history]=screen.getAllByRole('button',{name:'personalWatchOpen'});
      const status=(row:HTMLElement,text:string)=>{
        const label=within(row).getByText(text);
        expect(document.getElementById(row.getAttribute('aria-describedby')!)).toBe(label);
      };
      status(current,'personalWatchChecking');
      status(history,'personalWatchStopped');
      fireEvent.click(current);
      api.controlPersonalAgentWatch.mockResolvedValueOnce({watch:{...watch,status:'paused'}});
      await act(async()=>{fireEvent.click(trackingButton('personalAgentPause'));});
      status(current,'personalWatchPaused');
      status(history,'personalWatchStopped');
    });

    it.each(['poll','pause','create'])('clears private data on a denied watch %s despite a late home response',async operation=>{
      const previous={...snapshot,ideas:[suggestion('private')],ideasTotal:1};
      api.getPersonalAgent.mockResolvedValue(previous);
      api.readPersonalAgentWatches.mockResolvedValueOnce(read([watch]));
      await openTracking();
      if(operation!=='create')fireEvent.click(rows()[0]);
      let finish!:(reply:unknown)=>void,deliver:((reply:unknown)=>void)|undefined;
      api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
      fireEvent.focus(window);
      const denied=Object.assign(new Error('Denied'),{status:operation==='pause'?403:401});
      if(operation==='poll'){
        api.readPersonalAgentWatches.mockRejectedValueOnce(denied);
        await refresh();
      }else{
        api.readPersonalAgentWatches.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
        await refresh();
        const write=operation==='pause'?api.controlPersonalAgentWatch:api.createPersonalAgentWatch;
        write.mockRejectedValueOnce(denied);
        if(operation==='pause')fireEvent.click(trackingButton('personalAgentPause'));
        else submit();
      }
      await screen.findByText('personalAgentSignInHint');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText(watch.title)).toBeNull();
      await act(async()=>finish(previous));
      expect(screen.queryByText('Muse')).toBeNull();
      api.getPersonalAgent.mockResolvedValue(snapshot);
      await act(async()=>{fireEvent.click(trackingButton('retry'));});
      await act(async()=>deliver?.(read([watch])));
      expect(screen.queryByTestId('personal-watch-card')).toBeNull();
      fireEvent.click(trackingButton('personalAgentIdeas'));
      expect(screen.queryByText('Suggestion private')).toBeNull();
      expect(api.controlPersonalAgentWatch).toHaveBeenCalledTimes(operation==='pause'?1:0);
      expect(api.createPersonalAgentWatch).toHaveBeenCalledTimes(operation==='create'?1:0);
    });

    it('refreshes only the conflicted watch and keeps its new version after an older list arrives',async()=>{
      const old={...watch,controlVersion:'0:active'};
      const paused={...old,status:'paused',controlVersion:'1:paused',updatedAt:'2026-12-30T00:00:00Z'};
      const history={...watch,id:'history',status:'stopped'};
      let deliver!:(reply:unknown)=>void;
      api.readPersonalAgentWatches.mockResolvedValueOnce(read([old,history]))
        .mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
      await openTracking();
      fireEvent.click(rows()[0]);
      await refresh();
      api.controlPersonalAgentWatch.mockRejectedValueOnce(Object.assign(new Error('Changed'),{status:409}));
      api.readPersonalAgentWatch.mockResolvedValueOnce(read([paused]));
      const check=trackingButton('personalWatchCheckNow');
      check.focus();
      await act(async()=>{fireEvent.click(check);});
      expect(api.readPersonalAgentWatch).toHaveBeenCalledExactlyOnceWith('client-1',watch.id);
      await act(async()=>deliver(read([old,history])));
      expect(document.activeElement?.textContent).toBe('personalWatchPaused');
      expect(screen.getByRole('alert').textContent).toBe('personalWatchChanged');
      expect(api.controlPersonalAgentWatch).toHaveBeenCalledExactlyOnceWith('client-1',old,'check');
      expect(rows()[1].textContent).toContain('personalWatchStopped');
      api.controlPersonalAgentWatch.mockResolvedValueOnce({watch:{...old,controlVersion:'2:active',updatedAt:'2026-12-30T00:01:00Z'}});
      await act(async()=>{fireEvent.click(trackingButton('personalWatchCheckAndResume'));});
      expect(api.controlPersonalAgentWatch).toHaveBeenLastCalledWith('client-1',paused,'check');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(trackingButton('personalWatchCheckNow')).toBeTruthy();
    });

    it('retries a failed conflict read without repeating the stop and clears private data on denial',async()=>{
      api.readPersonalAgentWatches.mockResolvedValueOnce(read([watch]));
      api.controlPersonalAgentWatch.mockRejectedValueOnce(Object.assign(new Error('Changed'),{status:409}));
      api.readPersonalAgentWatch.mockRejectedValueOnce(Object.assign(new Error('Offline'),{status:503}))
        .mockRejectedValueOnce(Object.assign(new Error('Sign in'),{status:401}));
      await openTracking();
      fireEvent.click(rows()[0]);
      await act(async()=>{fireEvent.click(trackingButton('personalWatchStop'));});
      expect(screen.queryByRole('button',{name:'personalWatchStop'})).toBeNull();
      await act(async()=>{fireEvent.click(trackingButton('refresh'));});
      expect(api.readPersonalAgentWatch).toHaveBeenCalledTimes(2);
      expect(api.controlPersonalAgentWatch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert').textContent).toBe('personalAgentSignInHint');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it.each(['list first','save first','duplicate'])('counts an admitted watch once with %s',async order=>{
      let finish!:(reply:unknown)=>void,deliver!:(reply:unknown)=>void;
      const current={...watch,updatedAt:'2027-01-01T00:00:00Z',status:'stopped'};
      api.readPersonalAgentWatches.mockResolvedValueOnce(read(order==='duplicate'?[watch]:[]));
      api.createPersonalAgentWatch.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
      await openTracking();
      submit();
      if(order!=='duplicate'){
        api.readPersonalAgentWatches.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
        await refresh();
      }
      if(order==='list first')await act(async()=>deliver(read([current])));
      await act(async()=>finish({watch}));
      if(order==='save first')await act(async()=>deliver(read([])));
      expect(rows()).toHaveLength(1);
      if(order==='list first')expect(rows()[0].textContent).toContain('personalWatchStopped');
      expect(api.createPersonalAgentWatch).toHaveBeenCalledTimes(1);
    });

    it.each([true,false])('keeps the latest watch state when the list arrives first (%s)',async listFirst=>{
      let finish!:(reply:unknown)=>void,deliver!:(reply:unknown)=>void;
      const paused={...watch,updatedAt:'2027-01-01T00:00:00Z',status:'paused'};
      const stopped={...watch,updatedAt:'2027-01-02T00:00:00Z',status:'stopped'};
      api.readPersonalAgentWatches.mockResolvedValueOnce(read([watch]));
      api.controlPersonalAgentWatch.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
      await openTracking();
      fireEvent.click(rows()[0]);
      fireEvent.click(trackingButton('personalAgentPause'));
      api.readPersonalAgentWatches.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
      await refresh();
      if(listFirst)await act(async()=>deliver(read([stopped])));
      await act(async()=>finish({watch:paused}));
      if(!listFirst)await act(async()=>deliver(read([watch])));
      expect(rows()[0].textContent).toContain(listFirst?'personalWatchStopped':'personalWatchPaused');
      expect(api.controlPersonalAgentWatch).toHaveBeenCalledTimes(1);
    });

    it.each([true,false])('keeps a duplicate in its original position when the initial page is pending (%s)',async pending=>{
      const all=Array.from({length:51},(_,i)=>({...watch,id:'page-'+i,title:'Monitor '+i,
        createdAt:new Date(Date.parse(watch.updatedAt)-i*1000).toISOString()}));
      let deliver!:(reply:unknown)=>void;
      if(pending)api.readPersonalAgentWatches.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
      api.readPersonalAgentWatches.mockImplementation(async(_,offset=0)=>read(all.slice(offset,offset+50),all.length));
      let finish!:(reply:unknown)=>void;
      api.createPersonalAgentWatch.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
      await openTracking();
      submit();
      await act(async()=>finish({watch:all[50]}));
      if(pending)await act(async()=>deliver(read(all.slice(0,50),all.length)));
      expect(rows()[0].textContent).toContain('Monitor 0');
      await act(async()=>{fireEvent.click(trackingButton('personalWatchShowMore'));});
      expect(rows()).toHaveLength(51);
      expect(rows()[50].textContent).toContain('Monitor 50');
      expect(api.readPersonalAgentWatches.mock.calls.map(([,offset])=>offset)).toEqual([0,50]);
    });

    it('realigns an inconsistent row count without hiding the last watch',async()=>{
      const all=Array.from({length:4},(_,i)=>({...watch,id:'page-'+i,title:'Monitor '+i}));
      api.readPersonalAgentWatches.mockResolvedValueOnce(read(all.slice(1)))
        .mockResolvedValueOnce(read(all,3)).mockResolvedValueOnce(read(all));
      await openTracking();
      await refresh();
      fireEvent.click(trackingButton('personalWatchShowMore'));
      expect(rows()).toHaveLength(4);
      expect(api.readPersonalAgentWatches).toHaveBeenCalledTimes(3);
    });

    it('handles an explicit page request once during a background refresh',async()=>{
      const all=Array.from({length:51},(_,i)=>({...watch,id:'page-'+i,title:'Monitor '+i}));
      const first=read(all.slice(0,50),51);
      let deliver!:(reply:unknown)=>void;
      api.readPersonalAgentWatches.mockResolvedValueOnce(first)
        .mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}))
        .mockResolvedValueOnce(read(all.slice(50),51));
      await openTracking();
      await refresh();
      fireEvent.click(trackingButton('personalWatchShowMore'));
      fireEvent.click(trackingButton('loadMore'));
      await act(async()=>deliver(first));
      expect(rows()).toHaveLength(51);
      expect(api.readPersonalAgentWatches.mock.calls.map(([,offset])=>offset)).toEqual([0,0,50]);
    });

    it('keeps an open detail at the end of a full page when another device adds a watch',async()=>{
      const all=Array.from({length:51},(_,i)=>({...watch,id:'page-'+i,title:'Monitor '+i}));
      api.readPersonalAgentWatches.mockResolvedValueOnce(read(all.slice(1)));
      await openTracking();
      fireEvent.click(trackingButton('personalWatchShowMore'));
      fireEvent.click(rows()[49]);
      api.readPersonalAgentWatches.mockImplementation(async(_,offset=0)=>read(all.slice(offset,offset+50),all.length));
      await refresh();
      expect(within(screen.getByRole('dialog')).getByText('Monitor 50')).toBeTruthy();
      expect(rows()).toHaveLength(51);
    });

    it.each([true,false])('loads all watches after a page boundary change (%s)',async moved=>{
      const all=Array.from({length:52},(_,i)=>({...watch,id:'page-'+i,title:'Monitor '+i}));
      const first=all.slice(1);
      api.readPersonalAgentWatches.mockResolvedValueOnce(read(first.slice(0,50),51));
      await openTracking();
      const current=moved?all:first;
      api.readPersonalAgentWatches.mockImplementation(async(_,offset=0)=>read(current.slice(offset,offset+50),current.length));
      await act(async()=>{fireEvent.click(trackingButton('personalWatchShowMore'));});
      expect(rows().map(row=>within(row).getByText(/^Monitor /).textContent)).toEqual(current.map(item=>item.title));
      expect(screen.queryByText('loadMore')).toBeNull();
      expect(api.readPersonalAgentWatches.mock.calls.map(([,offset])=>offset)).toEqual(moved?[0,50,0,50]:[0,50]);
    });
  });

  it('preserves a failed tracking draft and controls the saved watch with its current revision', async () => {
    api.createPersonalAgentWatch.mockRejectedValueOnce(Object.assign(new Error('Try again'),{status:503}));
    await openTracking();
    fireEvent.click(screen.getByRole('button', { name: 'personalWatchTrack' }));
    fireEvent.change(screen.getByLabelText('personalWatchSourceTitle'), { target: { value: watch.title } });
    fireEvent.change(screen.getByLabelText('personalWatchSourceURL'), { target: { value: watch.url } });
    fireEvent.click(screen.getByRole('button', { name: 'personalWatchStart' }));
    await screen.findByText('Try again');
    expect((screen.getByLabelText('personalWatchSourceURL') as HTMLInputElement).value).toBe(watch.url);
    api.createPersonalAgentWatch.mockResolvedValue({ watch });
    api.readPersonalAgentWatches.mockResolvedValue({ watches: [watch], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'personalWatchStart' }));
    await screen.findByTestId('personal-watch-card');
    api.controlPersonalAgentWatch.mockResolvedValue({ watch: { ...watch, status: 'paused', updatedAt: '2026-10-06T12:00:00Z' } });
    fireEvent.click(screen.getByTestId('personal-watch-card'));
    fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));
    await screen.findByRole('button',{name:'personalAgentResume'});
    expect(api.controlPersonalAgentWatch).toHaveBeenLastCalledWith('client-1', watch, 'pause');
    expect((screen.getByRole('button', { name: 'personalWatchCheckAndResume' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('locks only the submitted tracking draft, preserves it across Escape and retries the original fields',async()=>{
    let fail!:(e:Error)=>void;
    api.createPersonalAgentWatch.mockReturnValueOnce(new Promise((_,reject)=>{fail=reject;}));
    await openTracking();
    const add=()=>fireEvent.click(trackingButton('personalWatchTrack'));
    const input=(name:string)=>screen.getByLabelText(name) as HTMLInputElement;
    add();
    fireEvent.change(input('personalWatchSourceTitle'),{target:{value:watch.title}});
    fireEvent.change(input('personalWatchSourceURL'),{target:{value:watch.url}});
    fireEvent.click(trackingButton('personalWatchSourceContains'));
    fireEvent.change(input('personalWatchSourceText'),{target:{value:'In stock'}});
    fireEvent.change(input('personalWatchSourceInterval'),{target:{value:'30'}});
    const start=trackingButton('personalWatchStart');
    start.focus();
    fireEvent.click(start);
    expect(document.activeElement).toBe(screen.getByText('personalWatchSourceHint'));
    fireEvent.submit(start.closest('form')!);
    expect(api.createPersonalAgentWatch).toHaveBeenCalledTimes(1);
    closeTracking();
    expect(screen.queryByRole('dialog')).toBeNull();
    add();
    for(const name of ['personalWatchSourceTitle','personalWatchSourceURL','personalWatchSourceText','personalWatchSourceInterval']){
      expect(input(name).matches(':disabled')).toBe(true);
    }
    expect(input('personalWatchSourceTitle').value).toBe(watch.title);
    expect(input('personalWatchSourceText').value).toBe('In stock');
    expect(trackingButton('personalWatchSourcePrice').matches(':disabled')).toBe(true);
    await act(async()=>fail(new Error('Check later')));
    expect(screen.getByRole('alert').textContent).toBe('Check later');
    expect(input('personalWatchSourceURL').matches(':disabled')).toBe(false);
    api.createPersonalAgentWatch.mockResolvedValueOnce({watch});
    await act(async()=>{fireEvent.click(trackingButton('personalWatchStart'));});
    const fields={title:watch.title,url:watch.url,condition:'contains',value:'In stock',intervalMinutes:30};
    expect(api.createPersonalAgentWatch.mock.calls).toEqual([['client-1',fields],['client-1',fields]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    add();
    expect(input('personalWatchSourceTitle').value).toBe('');
    expect(input('personalWatchSourceInterval').value).toBe('15');
  });

  it('finishes creating a watch without closing or refocusing the other watch being read',async()=>{
    let finish!:(reply:unknown)=>void;
    const other={...watch,id:'other',title:'Another page',roomId:'other-room'};
    api.readPersonalAgentWatches.mockResolvedValue({watches:[other],total:1});
    api.createPersonalAgentWatch.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    await openTracking();
    fireEvent.click(trackingButton('personalWatchTrack'));
    fireEvent.change(screen.getByLabelText('personalWatchSourceTitle'),{target:{value:watch.title}});
    fireEvent.change(screen.getByLabelText('personalWatchSourceURL'),{target:{value:watch.url}});
    const start=trackingButton('personalWatchStart');
    start.focus();
    fireEvent.click(start);
    closeTracking();
    fireEvent.click(screen.getByTestId('personal-watch-card'));
    const task=trackingButton('personalUpdateViewTask');
    task.focus();
    await act(async()=>finish({watch}));
    expect(within(screen.getByRole('dialog')).getByText(other.title)).toBeTruthy();
    expect(document.activeElement).toBe(task);
    expect(screen.getByText(watch.title)).toBeTruthy();
    expect(api.createPersonalAgentWatch).toHaveBeenCalledTimes(1);
  });

  it.each(['failed','successful'])('keeps the keyboard in the watch detail after a %s stop without repeating it',async result=>{
    api.readPersonalAgentWatches.mockResolvedValue({watches:[watch],total:1});
    let finish!:()=>void;
    api.controlPersonalAgentWatch.mockReturnValueOnce(new Promise((resolve,reject)=>{
      finish=()=>result==='failed'?reject(Object.assign(new Error('Try later'),{status:503})):resolve({watch:{...watch,status:'stopped'}});
    }));
    await openTracking();
    fireEvent.click(screen.getByTestId('personal-watch-card'));
    const stop=trackingButton('personalWatchStop');
    stop.focus();
    fireEvent.click(stop);
    const status=within(screen.getByRole('dialog')).getByText('personalWatchActive');
    expect(document.activeElement).toBe(status);
    fireEvent.click(stop);
    await act(async()=>finish());
    expect(api.controlPersonalAgentWatch).toHaveBeenCalledExactlyOnceWith('client-1',watch,'stop');
    expect(document.activeElement).toBe(status);
    if(result==='failed')expect(screen.getByRole('alert').textContent).toBe('Try later');
    else expect(status.textContent).toBe('personalWatchStopped');
    closeTracking();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a late stop failure with its own watch without moving focus from another watch',async()=>{
    let fail!:(e:Error)=>void;
    api.controlPersonalAgentWatch.mockReturnValueOnce(new Promise((_,reject)=>{fail=reject;}));
    const other={...watch,id:'other',title:'Another page',roomId:'other-room'};
    api.readPersonalAgentWatches.mockResolvedValue({watches:[watch,other],total:2});
    await openTracking();
    const [one,two]=screen.getAllByTestId('personal-watch-card');
    fireEvent.click(one);
    const stop=trackingButton('personalWatchStop');
    stop.focus();
    fireEvent.click(stop);
    closeTracking();
    fireEvent.click(two);
    const task=trackingButton('personalUpdateViewTask');
    task.focus();
    await act(async()=>fail(new Error('First watch failed')));
    expect(within(screen.getByRole('dialog')).getByText(other.title)).toBeTruthy();
    expect(document.activeElement).toBe(task);
    expect(screen.queryByText('First watch failed')).toBeNull();
    closeTracking();
    fireEvent.click(one);
    expect(screen.getByRole('alert').textContent).toBe('First watch failed');
    expect(api.controlPersonalAgentWatch).toHaveBeenCalledTimes(1);
  });

  it('ignores a delayed initial badge count after reading the last update', async () => {
    let finish!: (value: { unread: number }) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    const notice = { id: 'done', title: 'Done', body: 'Finished', kind: 'task_complete', createdAt: snapshot.profile.createdAt };
    api.readPersonalAgentNotifications.mockReturnValueOnce(pending).mockResolvedValue({ notifications: [notice], total: 1, unread: 1 });
    api.markPersonalAgentNotificationRead.mockResolvedValue({ notification: { ...notice, readAt: snapshot.profile.updatedAt } });
    render(<PersonalAgentView {...props()} />);
    const bell = await screen.findByRole('button', { name: 'personalUpdates' });
    fireEvent.click(bell);
    fireEvent.click(await screen.findByRole('button', { name: 'personalUpdateRead' }));
    await screen.findByText('personalNotificationRead');
    await act(async () => finish({ unread: 1 }));
    expect(bell.nextElementSibling).toBeNull();
  });

  it('clears the inbox when switching accounts, even with an older request still in flight', async () => {
    const item = {kind:'input',id:'question',roomId:'main-1',title:'Private question',createdAt:snapshot.profile.createdAt};
    api.readPersonalAgentPending.mockResolvedValue({items:[item],total:1});
    const view = render(<PersonalAgentView {...props()} />);
    fireEvent.click(await screen.findByRole('button',{name:'personalUpdates'}));
    await screen.findByText(item.title);
    let finish!: (result: unknown) => void;
    api.readPersonalAgentPending.mockReturnValueOnce(new Promise(resolve => {finish=resolve;}))
      .mockResolvedValue({items:[],total:0});
    fireEvent.focus(window);
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[],profile:{...snapshot.profile,clientId:'client-2',name:'Another agent'}});
    localStorage.setItem('clientId','client-2');
    view.rerender(<PersonalAgentView {...props()} clientId="client-2" />);
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByText('Another agent');
    const bell = screen.getByRole('button',{name:'personalUpdates'});
    fireEvent.click(bell);
    await screen.findByText('personalNotificationCaughtUp');
    await act(async()=>finish({items:[item],total:1}));
    expect(screen.queryByText(item.title)).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
  });

  it('opens a read notification even when the home snapshot does not include the new task', async () => {
    const notice = { id: 'notice', title: 'Trip', roomId: 'new-task', body: 'Done', kind: 'task_complete',
      createdAt: snapshot.profile.createdAt, readAt: snapshot.profile.updatedAt };
    api.readPersonalAgentNotifications.mockResolvedValue({ notifications: [notice], total: 1, unread: 0 });
    render(<PersonalAgentView {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'personalUpdates' }));
    fireEvent.click(await screen.findByRole('button', { name: 'personalUpdateViewTask' }));
    expect((await screen.findByTestId('source-task-detail')).textContent).toBe(notice.roomId);
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });

  it('retains failed notification reads and saves display preferences', async () => {
    const callbacks = props();
    const notice = { id: 'notice', title: 'Completed', body: 'Actual finished response', kind: 'task_complete', createdAt: snapshot.profile.createdAt };
    api.readPersonalAgentNotifications.mockResolvedValue({ notifications: [notice], total: 1, unread: 1 });
    api.markPersonalAgentNotificationRead.mockRejectedValueOnce(new Error('Read failed'));
    render(<PersonalAgentView {...callbacks} />);await screen.findByText('Muse');fireEvent.click(screen.getByRole('button',{name:'personalUpdates'}));await screen.findByText('Actual finished response');
    const bell = screen.getByRole('button', { name: 'personalUpdates' });
    expect(bell.nextElementSibling).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'personalUpdateRead' }));
    await waitFor(() => expect(callbacks.showError).toHaveBeenCalledWith('Read failed'));
    expect(screen.getByTestId('personal-update-card')).toBeTruthy();
    api.markPersonalAgentNotificationRead.mockResolvedValue({ notification: { ...notice, readAt: snapshot.profile.updatedAt } });
    fireEvent.click(screen.getByRole('button', { name: 'personalUpdateRead' }));
    await screen.findByText('personalNotificationRead');
    expect(within(screen.getByTestId('personal-update-card')).queryByRole('button')).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
    openMemorySettings();
    fireEvent.click(screen.getByLabelText('personalShowUpdates'));
    api.updatePersonalAgentProfile.mockResolvedValue({ profile: { ...snapshot.profile, showUpdates: false, pushEnabled: true } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(api.updatePersonalAgentProfile).toHaveBeenCalledWith('client-1', expect.objectContaining({ showUpdates: false }), snapshot.profile.updatedAt));
  });

  it('keeps failed edits and only opens a task after acceptance succeeds', async () => {
    const idea = suggestion('one'), callbacks = props();
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, ideas: [idea], ideasTotal: 1 });
    api.acceptPersonalAgentIdea.mockRejectedValueOnce(new Error('Source changed'));
    render(<PersonalAgentView {...callbacks} />); await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentIdeas' }));
    expect(screen.queryByText('Confirmed source text')).toBeNull();
    expect(screen.queryByText('personalIdeaSourceDescription')).toBeNull();
    expect(screen.getByRole('button',{name:'personalIdeaOpen'}).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button',{name:'personalIdeaOpen'}));
    expect(screen.getByRole('button',{name:'personalIdeaOpen'}).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Confirmed source text')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'edit' }));
    fireEvent.change(screen.getByLabelText('personalIdeaSourceInstructions'), { target: { value: 'My revised task' } });
    fireEvent.click(screen.getByRole('button', { name: 'personalIdeaSourceAccept' }));
    await screen.findByText('Source changed');
    expect(screen.queryByTestId('source-task-detail')).toBeNull();
    expect(callbacks.onRoomSelect).toHaveBeenLastCalledWith(snapshot.rooms[0]);
    expect((screen.getByLabelText('personalIdeaSourceInstructions') as HTMLTextAreaElement).value).toBe('My revised task');
    const room = { ...snapshot.rooms[0], id: 'accepted-task' };
    api.acceptPersonalAgentIdea.mockResolvedValueOnce({ idea: { ...idea, prompt:'My revised task', status: 'accepted', acceptedRoomId: room.id }, room });
    fireEvent.click(screen.getByRole('button', { name: 'personalIdeaSourceAccept' }));
    expect((await screen.findByTestId('source-task-detail')).textContent).toBe(room.id);
    expect(callbacks.onRoomSelect).toHaveBeenCalledTimes(1);
    expect(api.acceptPersonalAgentIdea).toHaveBeenLastCalledWith('client-1', idea, 'My revised task');
    expect(screen.queryByTestId('personal-idea-card')).toBeNull();
  });

  it('preserves both decisions when different cards resolve concurrently', async () => {
    const one = suggestion('one'), two = suggestion('two');
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, ideas: [one, two], ideasTotal: 2 });
    let resolveOne!: (value: unknown) => void, resolveTwo!: (value: unknown) => void;
    api.dismissPersonalAgentIdea.mockImplementation((_client: string, idea: typeof one) => new Promise(resolve => {
      if (idea.id === one.id) resolveOne = resolve; else resolveTwo = resolve;
    }));
    render(<PersonalAgentView {...props()} />); await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentIdeas' }));
    for (const card of screen.getAllByTestId('personal-idea-card')) {fireEvent.click(within(card).getByRole('button',{name:'personalIdeaOpen'}));fireEvent.click(within(card).getByRole('button', { name: 'personalIdeaDismiss' }));}
    resolveOne({ idea: { ...one, status: 'dismissed' } });
    await waitFor(() => expect(screen.getAllByTestId('personal-idea-card')).toHaveLength(1));
    resolveTwo({ idea: { ...two, status: 'dismissed' } });
    await waitFor(() => expect(screen.queryByTestId('personal-idea-card')).toBeNull());
  });

  it('loads source-backed suggestions beyond the first page', async () => {
    const first = Array.from({ length: 50 }, (_, index) => suggestion(String(index)));
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, ideas: first, ideasTotal: 51 });
    api.readPersonalAgentIdeas.mockResolvedValue({ ideas: [suggestion('last')], total: 51 });
    render(<PersonalAgentView {...props()} />); await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentIdeas' }));
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }));
    await screen.findByText('Suggestion last');
    expect(api.readPersonalAgentIdeas).toHaveBeenCalledWith('client-1', 50);
    expect(screen.queryByRole('button', { name: 'loadMore' })).toBeNull();
  });

  it('does not offer an empty next page for exactly fifty ideas', async () => {
    const ideas = Array.from({ length: 50 }, (_, index) => ({ ...suggestion(String(index)), status: 'dismissed' as const }));
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, ideas, ideasTotal: ideas.length });
    render(<PersonalAgentView {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'personalAgentIdeas' }));
    expect(screen.getByText('personalIdeaSourceEmpty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'loadMore' })).toBeNull();
    expect(api.readPersonalAgentIdeas).not.toHaveBeenCalled();
  });

  it('keeps a second-page idea draft, focus and task after a new suggestion arrives on wake', async () => {
    const first = Array.from({ length: 50 }, (_, index) => ({ ...suggestion(String(index)), status: 'dismissed' as const }));
    const started = { ...suggestion('started'), status: 'accepted' as const, acceptedRoomId: 'existing-task' };
    const ideas = [...first, suggestion('editing'), started];
    api.getPersonalAgent.mockImplementation(async () => ({
      ...snapshot, ideas: ideas.slice(0, 50), ideasTotal: ideas.length,
    }));
    api.readPersonalAgentIdeas.mockImplementation(async (_id: string, offset = 0) => ({
      ideas: ideas.slice(offset, offset + 50), total: ideas.length,
    }));
    render(<PersonalAgentView {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'personalAgentIdeas' }));
    expect(screen.queryByText('personalIdeaSourceEmpty')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'personalIdeaOpen' }));
    fireEvent.click(screen.getByRole('button', { name: 'edit' }));
    const editor = screen.getByLabelText('personalIdeaSourceInstructions');
    fireEvent.change(editor, { target: { value: 'Saturday trains only' } });
    expect(document.activeElement).toBe(editor);

    ideas.unshift(suggestion('latest'));
    await act(async () => { fireEvent.focus(window); });
    await screen.findByText('Suggestion latest');
    expect(screen.getByDisplayValue('Saturday trains only')).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(screen.queryByRole('button', { name: 'loadMore' })).toBeNull();
    expect(api.refreshPersonalAgentIdeas).not.toHaveBeenCalled();
    expect(api.acceptPersonalAgentIdea).not.toHaveBeenCalled();
    expect(api.dismissPersonalAgentIdea).not.toHaveBeenCalled();
    const task = screen.getByRole('button', { name: 'personalIdeaViewTask', description: started.title });
    fireEvent.click(task);
    expect(screen.getByTestId('source-task-detail').textContent).toBe(started.acceptedRoomId);
  });

  it.each([
    ['disconnected','personalAgentConnectCodex'],
    ['reauth_required','personalAgentConnectCodex'],
    ['pending','codexConnectionStatusConnecting'],
  ])('opens the private main chat and offers settings on the computer row for %s', async (status,label) => {
    api.getCodexConnectionStatus.mockResolvedValue({status});
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');
    await waitFor(()=>expect(callbacks.onRoomSelect).toHaveBeenCalledWith(snapshot.rooms[0]));
    fireEvent.click(screen.getByRole('button',{name:'personalAgentApps'}));
    expect(screen.queryByText('personalAgentConnectAccount')).toBeNull();
    expect(screen.queryByText('personalAgentConnectionHint')).toBeNull();
    fireEvent.click(await screen.findByRole('button',{name:'personalComputerTitle '+label}));
    expect(callbacks.onOpenConnections).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the computer in the app while checking an already connected account', async () => {
    let finish!: (value: {status:string}) => void;
    api.getCodexConnectionStatus.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    const callbacks=props();
    render(<PersonalAgentView {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalAgentApps'}));
    fireEvent.click(await screen.findByText('personalCodexChecking'));
    expect(callbacks.onOpenConnections).not.toHaveBeenCalled();
    expect(screen.queryByText('personalAgentConnectCodex')).toBeNull();
    await act(async()=>finish({status:'connected'}));
    expect(screen.getByRole('button',{name:'personalComputerTitle'})).toBeTruthy();
    expect(screen.queryByText('personalCodexChecking')).toBeNull();
  });

  it('fills an existing default chat title when the conversation menu opens', async () => {
    const room = { ...snapshot.rooms[0], id: 'side-title', name: 'Side chat', personalAgentThreadKind: 'task' as const, personalAgentAutoTitle: true };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, rooms: [...snapshot.rooms, room] });
    api.generatePersonalAgentChatTitle.mockResolvedValue({ room: { ...room, name: '十二月滑雪', personalAgentAutoTitle: false } });
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    expect(api.generatePersonalAgentChatTitle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentConversations' }));
    await screen.findByText('十二月滑雪');
    expect(api.generatePersonalAgentChatTitle).toHaveBeenCalledOnce();
    expect(api.generatePersonalAgentChatTitle).toHaveBeenCalledWith('client-1', 'side-title');
  });

  it('creates a distinct task conversation through the API', async () => {
    const room = { ...snapshot.rooms[0], id: 'task-1', name: 'Trip planning', personalAgentThreadKind: 'task' };
    api.createPersonalAgentThread.mockResolvedValue({ room });
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));
    expect(screen.getByRole('button',{name:'personalAgentMainChat'})).toBeTruthy();
    expect(screen.queryByLabelText('personalAgentSearchChats')).toBeNull();
    expect(screen.queryByText('personalAgentSideChatHint')).toBeNull();
    expect(screen.getByText('personalAgentSharedMemoryHint')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'personalAgentNewSideChat'}));
    await waitFor(() => expect(callbacks.onRoomSelect).toHaveBeenCalledWith(room));
    expect(api.createPersonalAgentThread).toHaveBeenCalledWith('client-1', 'personalAgentSideChat');
  });

  it.each(['select another chat','close and reopen','switch accounts','switch accounts before a rejection'])('keeps a late side chat from taking over after I %s', async action => {
    const existing = {...snapshot.rooms[0], id:'trip', name:'Trip', personalAgentThreadKind:'task' as const};
    const created = {...existing, id:'new', name:'New topic'};
    api.getPersonalAgent.mockResolvedValue({...snapshot, rooms:[...snapshot.rooms, existing]});
    let finish!: (value:{room:typeof created})=>void;
    let fail!: (error:Error)=>void;
    api.createPersonalAgentThread.mockReturnValueOnce(new Promise((resolve,reject)=>{finish=resolve; fail=reject;}));
    const callbacks = props();
    const view = render(<PersonalAgentView {...callbacks} selectedRoomId="main-1"/>);
    const open = () => fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));
    await screen.findByText('Muse');
    open();
    fireEvent.click(screen.getByRole('button',{name:'personalAgentNewSideChat'}));
    if (action === 'select another chat') {
      fireEvent.click(screen.getByText('Trip'));
      expect(callbacks.onRoomSelect).toHaveBeenCalledWith(existing);
    } else if (action === 'close and reopen') {
      const create = screen.getByRole('button',{name:'personalAgentNewSideChat'});
      expect(create.getAttribute('aria-busy')).toBe('true');
      expect(create.hasAttribute('disabled')).toBe(false);
      fireEvent.click(create);
      expect(api.createPersonalAgentThread).toHaveBeenCalledOnce();
      fireEvent.keyDown(create,{key:'Escape'});
      expect(screen.queryByRole('dialog')).toBeNull();
      open();
    } else {
      localStorage.setItem('clientId','client-2');
      api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[],profile:{...snapshot.profile,clientId:'client-2',name:'Another agent'}});
      view.rerender(<PersonalAgentView {...callbacks} clientId="client-2"/>);
      await screen.findByText('Another agent');
      open();
    }
    await act(async()=>{
      if (action === 'switch accounts before a rejection') fail(new Error('Account changed'));
      else finish({room:created});
    });
    expect(callbacks.showError).not.toHaveBeenCalled();
    expect(callbacks.onRoomSelect).toHaveBeenCalledTimes(action === 'select another chat' ? 1 : 0);
    if (action === 'select another chat') open();
    const dialog = screen.getByRole('dialog');
    expect(Boolean(within(dialog).queryByText(created.name))).toBe(!action.startsWith('switch accounts'));
  });

  const sideChats=Array.from({length:41},(_,index)=>({
    ...snapshot.rooms[0],personalAgentThreadKind:'task' as const,id:'side-'+(index+1),
    name:index<39?'Trip '+(index+1):'京都 Plans',lastActivityAt:new Date(Date.UTC(2026,9,6,12,0,59-index)).toISOString(),
  }));
  const searchChats=(value:string)=>fireEvent.change(screen.getByLabelText('personalAgentSearchChats'),{target:{value}});
  const openChats=()=>fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));

  it.each(['list','automatic title'])('keeps a manual rename searchable when an older %s arrives', async source => {
    const room={...sideChats[0],updatedAt:'2026-10-06T12:01:00.000Z',personalAgentAutoTitle:source==='automatic title'};
    const old={...snapshot,rooms:[...snapshot.rooms,room]};
    let finish!:()=>void;
    api.getPersonalAgent.mockResolvedValueOnce(old);
    if (source==='list') api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve(old);}));
    else api.generatePersonalAgentChatTitle.mockReturnValueOnce(new Promise(resolve=>{
      finish=()=>resolve({room:{...room,name:'Trip 1 plan',personalAgentAutoTitle:false,updatedAt:'2026-10-06T12:01:30.000Z'}});
    }));
    api.updatePersonalAgentThread.mockResolvedValueOnce({room:{...room,name:'Changed',personalAgentAutoTitle:false,updatedAt:'2026-10-06T12:02:00.000Z'}});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1"/>);
    await screen.findByText('Muse');
    openChats();
    searchChats(room.name);
    fireEvent.click(screen.getByText('personalAgentRenameChat'));
    fireEvent.change(screen.getByLabelText('personalAgentConversationName'),{target:{value:'Changed'}});
    if (source==='list') fireEvent.click(screen.getByText('personalAgentRefreshWorkspace'));
    fireEvent.click(screen.getByText('personalAgentSaveName'));
    await screen.findByText('personalAgentNoMatchingChats');
    await act(async()=>finish());
    expect(screen.getByText('personalAgentNoMatchingChats')).toBeTruthy();
    searchChats('Changed');
    expect(screen.getByText('Changed')).toBeTruthy();
  });

  it('preserves only chats created during a read and accepts other updates and later deletions', async () => {
    const [removed,created]=sideChats;
    const main={...snapshot.rooms[0],updatedAt:snapshot.profile.updatedAt};
    let finish!:(value:PersonalAgentSnapshot)=>void;
    api.getPersonalAgent.mockResolvedValueOnce({...snapshot,rooms:[main,removed]})
      .mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.createPersonalAgentThread.mockResolvedValueOnce({room:created});
    render(<PersonalAgentView {...props()} selectedRoomId={main.id}/>);
    await screen.findByText('Muse');
    openChats();
    fireEvent.click(screen.getByText('personalAgentRefreshWorkspace'));
    await act(async()=>{fireEvent.click(screen.getByText('personalAgentNewSideChat'));});
    await act(async()=>finish({...snapshot,profile:{...snapshot.profile,name:'New profile'},
      rooms:[{...main,personalAgentTaskStatus:'waiting_input'}]}));
    openChats();
    expect(screen.getByText(created.name)).toBeTruthy();
    expect(screen.queryByText(removed.name)).toBeNull();
    expect(screen.getByText('New profile')).toBeTruthy();
    expect(screen.getByText('personalSourceNeedsInput')).toBeTruthy();
    await act(async()=>{fireEvent.click(screen.getByText('personalAgentRefreshWorkspace'));});
    expect(screen.queryByText(created.name)).toBeNull();
  });

  it('finds old conversations before paging, pins the current match once and opens namesakes by id', async () => {
    const last=sideChats[40];
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[...snapshot.rooms,
      ...sideChats.map(room=>room.id==='side-39'?{...room,personalAgentAutoTitle:true}:room),
      {...last,id:'archive',personalAgentArchivedAt:last.createdAt},
      {...last,id:'plan',personalAgentTaskKind:'plan'}, {...last,id:'goal',personalAgentGoalId:'goal-1'},
    ]});
    api.generatePersonalAgentChatTitle.mockRejectedValue(new Error('Offline'));
    const callbacks=props();
    render(<PersonalAgentView {...callbacks} selectedRoomId={last.id}/>);
    await screen.findByText('Muse');
    await act(async()=>{openChats();});
    const cards=()=>screen.queryAllByTestId('personal-agent-chat-card');
    expect(cards()).toHaveLength(20);
    expect(within(cards()[0]).getByText(last.name).closest('button')?.getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByText('personalAgentMoreChats'));
    expect(cards()).toHaveLength(40);
    searchChats(' Trip ');
    expect(cards()).toHaveLength(20);
    expect(cards()[0].textContent).toContain('Trip 1');
    expect(screen.queryByText(last.name)).toBeNull();
    searchChats('  京都 pLANS  ');
    expect(cards()).toHaveLength(2);
    fireEvent.click(screen.getByText('personalAgentArchivedChats'));
    expect(cards()).toHaveLength(1);
    expect((screen.getByLabelText('personalAgentSearchChats') as HTMLInputElement).value).toBe('  京都 pLANS  ');
    searchChats('missing');
    expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe('personalAgentNoMatchingChats');
    for (const name of ['personalAgentMainChat','personalAgentNewSideChat']) expect(screen.getByRole('button',{name})).toBeTruthy();
    fireEvent.click(screen.getByLabelText('personalMemoryClearSearch'));
    expect(document.activeElement).toBe(screen.getByLabelText('personalAgentSearchChats'));
    expect(cards()).toHaveLength(1);
    expect(api.getPersonalAgent).toHaveBeenCalledOnce();
    expect(api.generatePersonalAgentChatTitle).toHaveBeenCalledOnce();
    searchChats('京都');
    fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
    openChats();
    expect(cards()).toHaveLength(20);
    expect(screen.queryByDisplayValue('京都')).toBeNull();
    searchChats('plans');
    fireEvent.click(within(cards()[1]).getByText(last.name));
    expect(callbacks.onRoomSelect).toHaveBeenCalledWith(sideChats[39]);
  });

  it('clears the search and rename draft when changing accounts', async () => {
    const callbacks=props();
    const chat=sideChats[0];
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[...snapshot.rooms,chat]});
    const view=render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    openChats();
    searchChats('Trip');
    fireEvent.click(screen.getByText('personalAgentRenameChat'));
    fireEvent.change(screen.getByLabelText('personalAgentConversationName'),{target:{value:'Unsent'}});
    localStorage.setItem('clientId','client-2');
    api.getPersonalAgent.mockResolvedValue({...snapshot,profile:{...snapshot.profile,clientId:'client-2',name:'Other'},
      rooms:[{...chat,id:'other-chat',personalAgentOwnerId:'client-2',name:'Welcome'}]});
    view.rerender(<PersonalAgentView {...callbacks} clientId="client-2"/>);
    await screen.findByText('Other');
    openChats();
    expect(screen.getByText('Welcome')).toBeTruthy();
    expect(screen.queryByText(chat.name)).toBeNull();
    expect(screen.queryByDisplayValue(/Trip|Unsent/)).toBeNull();
  });

  it('keeps the focused rename draft on the same room when newer activity pushes it past the page', async () => {
    const rooms=[...snapshot.rooms,...sideChats];
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms});
    render(<PersonalAgentView {...props()} selectedRoomId="main-1"/>);
    await screen.findByText('Muse');
    openChats();
    const old=sideChats[19];
    fireEvent.click(within(screen.getAllByTestId('personal-agent-chat-card')[19]).getByText('personalAgentRenameChat'));
    const input=screen.getByLabelText('personalAgentConversationName');
    input.focus();
    fireEvent.change(input,{target:{value:'Renamed'}});
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:rooms.map(room=>room.id==='side-40'
      ? {...room,lastActivityAt:'2026-10-07T00:00:00Z'} : room)});
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByDisplayValue('Renamed')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(screen.getByLabelText('personalAgentSearchChats').hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('personalAgentArchivedChats').hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText('personalAgentRenameChat')).toBeNull();
    fireEvent.click(screen.getByText('cancel'));
    const search=screen.getByLabelText('personalAgentSearchChats');
    expect(document.activeElement).toBe(search);
    searchChats(old.name);
    fireEvent.click(screen.getByText('personalAgentRenameChat'));
    fireEvent.change(screen.getByLabelText('personalAgentConversationName'),{target:{value:'Renamed'}});
    api.updatePersonalAgentThread.mockRejectedValueOnce(new Error('Offline'));
    await act(async()=>{fireEvent.click(screen.getByText('personalAgentSaveName'));});
    expect(screen.getByDisplayValue('Renamed')).toBeTruthy();
    expect(screen.getByLabelText('personalMemoryClearSearch').hasAttribute('disabled')).toBe(true);
    api.updatePersonalAgentThread.mockResolvedValueOnce({room:{...old,name:'Renamed'}});
    await act(async()=>{fireEvent.click(screen.getByText('personalAgentSaveName'));});
    expect(api.updatePersonalAgentThread).toHaveBeenCalledWith('client-1',old.id,{name:'Renamed'});
    expect(screen.getByText('personalAgentNoMatchingChats')).toBeTruthy();
    expect(document.activeElement).toBe(search);
  });

  it('renames, archives and restores a topic while keeping the main chat available', async () => {
    const room = { ...snapshot.rooms[0], id: 'task-1', name: 'Trip planning', personalAgentThreadKind: 'task' as const };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, rooms: [...snapshot.rooms, room] });
    let current = room;
    api.updatePersonalAgentThread.mockImplementation(async (_client: string, _id: string, updates: { name?: string; archived?: boolean }) => {
      current = { ...current, ...(updates.name ? { name: updates.name } : {}),
        ...(updates.archived !== undefined ? { personalAgentArchivedAt: updates.archived ? '2026-10-06T12:00:00Z' : undefined } : {}) };
      return { room: current };
    });
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));
    await screen.findByTestId('personal-agent-chat-card');
    fireEvent.click(within(screen.getByTestId('personal-agent-chat-card')).getByText('personalAgentRenameChat'));
    expect(within(screen.getByTestId('personal-agent-chat-card')).queryByText('personalAgentArchiveChat')).toBeNull();
    fireEvent.change(screen.getByLabelText('personalAgentConversationName'), { target: { value: 'Summer trip' } });
    fireEvent.click(screen.getByRole('button',{name:'personalAgentSaveName'}));
    await screen.findByText('Summer trip');
    expect(api.updatePersonalAgentThread).toHaveBeenCalledWith('client-1', 'task-1', { name: 'Summer trip' });
    fireEvent.click(within(screen.getByTestId('personal-agent-chat-card')).getByText('personalAgentArchiveChat'));
    await waitFor(() => expect(screen.queryByTestId('personal-agent-chat-card')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button',{name:'personalAgentArchivedChats'}));
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentArchivedChats' }));
    await screen.findByText('Summer trip');
    fireEvent.click(within(screen.getByTestId('personal-agent-chat-card')).getByText('personalAgentRestoreChat'));
    await screen.findByText('personalAgentNoArchivedChats');
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentShowActiveChats' }));
    fireEvent.click(within(screen.getByTestId('personal-agent-chat-card')).getByRole('button', { name: /^personalAgentOpenConversation: Summer trip$/ }));
    expect(callbacks.onRoomSelect).toHaveBeenCalledWith(expect.objectContaining({ id: room.id, name: 'Summer trip', personalAgentArchivedAt: undefined }));
    expect(callbacks.showSuccess).toHaveBeenCalledWith('personalAgentConversationRestored');
    expect(screen.queryByRole('button', { name: 'personalAgentOpenMainChat' })).toBeNull();
  });

  it('keeps a conversation visible when archiving fails', async () => {
    const room = { ...snapshot.rooms[0], id: 'task-1', name: 'Trip planning', personalAgentThreadKind: 'task' as const };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, rooms: [...snapshot.rooms, room] });
    api.updatePersonalAgentThread.mockRejectedValue(new Error('Unable to archive'));
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));await screen.findByText('Trip planning');
    fireEvent.click(screen.getByText('personalAgentArchiveChat'));
    await waitFor(() => expect(callbacks.showError).toHaveBeenCalledWith('Unable to archive'));
    expect(screen.getByText('Trip planning')).toBeTruthy();
  });

  it('pauses goals and opens their real execution room', async () => {
    const callbacks = props();
    const paused={...snapshot.goals[0],enabled:false,updatedAt:'2026-10-06T12:00:00Z'};
    api.updatePersonalAgentGoal.mockResolvedValue({goal:paused});
    api.delegatePersonalAgentTask.mockResolvedValue({room:snapshot.rooms[0]});
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentGoals' }));
    expect(screen.getAllByRole('heading',{name:'personalAgentGoals'})).toHaveLength(1);
    expect(screen.getAllByRole('button',{name:'personalGoalCreateCategory'})).toHaveLength(4);
    fireEvent.click(screen.getByRole('button',{name:'personalGoalOpen'}));
    expect(within(screen.getByRole('dialog')).getAllByText(snapshot.goals[0].title)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentPause' }));
    await within(screen.getByRole('dialog')).findByText('personalAgentPaused');
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('client-1', 'goal-1', { enabled: false, completed:false }, snapshot.goals[0].updatedAt);
    fireEvent.click(screen.getByRole('button',{name:'personalGoalPlan'}));
    await screen.findByTestId('source-task-detail');
    expect(api.delegatePersonalAgentTask).toHaveBeenCalledWith('client-1',{kind:'plan',title:'Plan: Morning brief',prompt:'Create a practical plan for this goal: Morning brief. Review my plan',goalId:'goal-1',expectedGoalUpdatedAt:paused.updatedAt,input:{}});
  });

  const openGoal = async () => {
    const callbacks=props();
    render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalGoalOpen'}));});
    return callbacks;
  };

  it('refreshes a changed goal after a planning conflict without starting another task',async()=>{
    const callbacks=await openGoal();
    const goal=snapshot.goals[0];
    const latest={...goal,enabled:false,updatedAt:'2026-10-06T12:00:00Z'};
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[latest]});
    api.delegatePersonalAgentTask.mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}));
    fireEvent.click(screen.getByRole('button',{name:'personalGoalPlan'}));
    await within(screen.getByRole('dialog')).findByText('personalAgentPaused');
    expect(callbacks.showError).toHaveBeenCalledWith('personalGoalChanged');
    expect(api.delegatePersonalAgentTask).toHaveBeenCalledExactlyOnceWith('client-1',expect.objectContaining({
      goalId:goal.id,expectedGoalUpdatedAt:goal.updatedAt,input:{},
    }));
    expect(screen.queryByTestId('source-task-detail')).toBeNull();
  });

  it.each(['snapshot','receipt','intermediate snapshot'])('retains newer goal versions and unrelated changes when the %s arrives first',async first=>{
    await openGoal();
    const goal=snapshot.goals[0];
    const saved={...goal,time:'10:00',nextRunAt:'2099-01-01T18:00:00Z',updatedAt:'2026-10-06T12:00:00Z'};
    const latest={...saved,schedule:'weekly' as const,weekday:0,time:'08:00',nextRunAt:'2099-01-04T16:00:00Z',updatedAt:'2026-10-06T12:01:00Z'};
    let save!:(value:unknown)=>void,read!:(value:unknown)=>void;
    api.updatePersonalAgentGoal.mockReturnValueOnce(new Promise(resolve=>{save=resolve;}));
    fireEvent.click(screen.getByRole('button',{name:'personalGoalEditSchedule'}));
    fireEvent.change(screen.getByLabelText('personalAgentScheduleTime'),{target:{value:saved.time}});
    fireEvent.click(screen.getByRole('button',{name:'save'}));
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{read=resolve;}));
    fireEvent.focus(window);
    const incoming=first==='intermediate snapshot'?{...goal,updatedAt:'2026-10-06T11:00:00Z'}:latest;
    const receive=()=>act(async()=>read({...snapshot,goals:[incoming,{...goal,id:'other',title:'Other goal'}]}));
    if(first!=='receipt')await receive();
    await act(async()=>save({goal:saved}));
    if(first==='receipt')await receive();
    expect(screen.getByText('Other goal')).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('time')?.dateTime).toBe(first==='intermediate snapshot'?saved.nextRunAt:latest.nextRunAt);
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledTimes(1);
  });

  it.each(['snapshot','receipt'])('keeps execution progress from an equal-version snapshot when the %s arrives first',async first=>{
    const renderGoals=vi.spyOn(goalsView,'PersonalAgentGoals');
    try {
      await openGoal();
      const goal={...snapshot.goals[0],enabled:false,updatedAt:'2026-10-06T12:00:00Z'};
      const current={...goal,lastRun:{status:'cancelled' as const}};
      let save!:(value:unknown)=>void,read!:(value:unknown)=>void;
      api.updatePersonalAgentGoal.mockReturnValueOnce(new Promise(resolve=>{save=resolve;}));
      fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));
      api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{read=resolve;}));
      fireEvent.focus(window);
      const receive=()=>act(async()=>read({...snapshot,goals:[current]}));
      if(first==='snapshot')await receive();
      await act(async()=>save({goal}));
      if(first==='receipt')await receive();
      expect(renderGoals.mock.lastCall?.[0].goals).toEqual([current]);
    } finally { renderGoals.mockRestore(); }
  });

  it.each(['snapshot','receipt','revocation'])('reconciles a new goal exactly once when the %s arrives first',async first=>{
    render(<PersonalAgentView {...props()}/>);
    await screen.findByText('Muse');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));});
    fireEvent.click(screen.getAllByRole('button',{name:'personalGoalCreateCategory'})[0]);
    const goal={...snapshot.goals[0],id:'new',title:'New goal'};
    let save!:(value:unknown)=>void;
    api.createPersonalAgentGoal.mockReturnValueOnce(new Promise(resolve=>{save=resolve;}));
    fireEvent.change(screen.getByLabelText('personalGoalYourGoal'),{target:{value:goal.title}});
    fireEvent.click(screen.getByRole('button',{name:'personalGoalCreateButton'}));
    if(first==='revocation'){
      api.getPersonalAgent.mockRejectedValueOnce(Object.assign(new Error('Denied'),{status:403}));
      fireEvent.focus(window);
      fireEvent.click(await screen.findByRole('button',{name:'retry'}));
      await screen.findByText('Muse');
      await act(async()=>save({goal}));
      expect(screen.queryByText(goal.title)).toBeNull();
      return;
    }
    const latest={...goal,title:'Revised goal',updatedAt:'2026-10-06T12:00:00Z'};
    let read!:(value:unknown)=>void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{read=resolve;}));
    fireEvent.focus(window);
    if(first==='snapshot')await act(async()=>read({...snapshot,goals:[latest]}));
    await act(async()=>save({goal}));
    if(first==='receipt')await act(async()=>read({...snapshot,goals:[]}));
    expect(screen.getAllByRole('button',{name:'personalGoalOpen'})).toHaveLength(1);
    expect(screen.getByText(first==='snapshot'?latest.title:goal.title)).toBeTruthy();
    expect(api.createPersonalAgentGoal).toHaveBeenCalledTimes(1);
  });

  it.each(['deleted','completed','claimed'])('accepts a snapshot where another device has %s the goal during a save',async state=>{
    const base={...snapshot.goals[0],schedule:'once' as const,runAt:'2099-01-01T17:00:00Z',enabled:false};
    const saved={...base,enabled:true,nextRunAt:base.runAt,updatedAt:'2026-10-06T12:00:00Z'};
    const revision='2026-10-06T12:01:00Z';
    const latest={...saved,updatedAt:revision,nextRunAt:undefined,enabled:state==='claimed',
      completedAt:state==='completed'?revision:undefined,lastRunAt:state==='claimed'?revision:undefined};
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[base]});
    await openGoal();
    let read!:(value:unknown)=>void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{read=resolve;}));
    fireEvent.click(screen.getByRole('button',{name:'personalGoalEditSchedule'}));
    api.updatePersonalAgentGoal.mockResolvedValueOnce({goal:saved});
    fireEvent.click(screen.getByRole('button',{name:'personalGoalSaveAndEnable'}));
    fireEvent.focus(window);
    await within(screen.getByRole('dialog')).findByText('personalGoalEditSchedule');
    await act(async()=>read({...snapshot,goals:state==='deleted'?[]:[latest]}));
    if(state==='deleted')expect(screen.queryByRole('button',{name:'personalGoalOpen'})).toBeNull();
    if(state==='completed')expect(screen.getByTestId('personal-completed-goals').textContent).toContain(base.title);
    if(state==='claimed')expect(within(screen.getByRole('dialog')).getByText('personalGoalNoNextRun')).toBeTruthy();
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledTimes(1);
  });

  it('keeps a resumed schedule when an earlier refresh arrives, then accepts later changes', async () => {
    const paused = {...snapshot.goals[0],enabled:false};
    const saved = {...paused,enabled:true,nextRunAt:'2099-01-01T17:00:00Z',updatedAt:'2026-10-06T15:00:00Z'};
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[paused]});
    await openGoal();
    let finish!: (value:PersonalAgentSnapshot)=>void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    fireEvent.focus(window);
    api.updatePersonalAgentGoal.mockResolvedValueOnce({goal:saved});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentResume'}));});
    const nextRun = () => screen.getByRole('dialog').querySelector('time')?.dateTime;
    expect(nextRun()).toBe(saved.nextRunAt);
    await act(async()=>finish({...snapshot,goals:[paused],profile:{...snapshot.profile,name:'Revised name'}}));
    expect(screen.getByText('Revised name')).toBeTruthy();
    expect(nextRun()).toBe(saved.nextRunAt);
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
    fireEvent.click(screen.getByRole('button',{name:'personalAgentChats'}));
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[{...saved,title:'Revised goal',updatedAt:'2026-10-07T15:00:00Z'}]});
    fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));
    await screen.findByText('Revised goal');
  });

  it.each([401,403])('still clears the saved goal when the pending refresh returns %i', async status => {
    await openGoal();
    let reject!: (error:Error)=>void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
    fireEvent.focus(window);
    api.updatePersonalAgentGoal.mockResolvedValueOnce({goal:{...snapshot.goals[0],enabled:false,updatedAt:'2026-10-06T12:00:00Z'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));});
    expect(within(screen.getByRole('dialog')).getByText('personalAgentPaused')).toBeTruthy();
    await act(async()=>reject(Object.assign(new Error('denied'),{status})));
    expect(screen.getByText('personalAgentSignInHint')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(snapshot.goals[0].title)).toBeNull();
  });

  it('uses the new goal version after planning a task on this device', async () => {
    await openGoal();
    const goal={...snapshot.goals[0],updatedAt:'2026-10-06T15:00:00Z'};
    const task={...snapshot.rooms[0],id:'plan',name:'New itinerary',personalAgentGoalId:goal.id,personalAgentThreadKind:'task'};
    api.delegatePersonalAgentTask.mockResolvedValueOnce({room:task});
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[goal],rooms:[...snapshot.rooms,task]});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalGoalPlan'}));});
    expect(screen.getByTestId('source-task-detail').textContent).toBe('plan');
    fireEvent.click(screen.getByRole('button',{name:'personalGoalOpen'}));
    expect(screen.getByText('New itinerary')).toBeTruthy();
    api.updatePersonalAgentGoal.mockResolvedValueOnce({goal:{...goal,enabled:false,updatedAt:'2026-10-06T16:00:00Z'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));});
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('client-1',goal.id,{enabled:false,completed:false},goal.updatedAt);
  });

  it('refreshes an outdated goal after a rejected edit without resubmitting it', async () => {
    await openGoal();
    const latest={...snapshot.goals[0],prompt:'Review the new plan',updatedAt:'2026-10-06T15:00:00Z'};
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[latest]});
    api.updatePersonalAgentGoal.mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}))
      .mockResolvedValueOnce({goal:{...latest,completedAt:latest.updatedAt,updatedAt:'2026-10-06T16:00:00Z'}});
    const complete=screen.getByRole('button',{name:'personalAgentCompleteGoal'});
    await act(async()=>{fireEvent.click(complete);});
    expect(screen.getByText('personalGoalChanged')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText(latest.prompt)).toBeTruthy();
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledTimes(1);
    await act(async()=>{fireEvent.click(complete);});
    expect(api.updatePersonalAgentGoal).toHaveBeenLastCalledWith('client-1',latest.id,{completed:true},latest.updatedAt);
  });

  it('only cancels work after confirmation and still allows a fresh task on the retained goal', async () => {
    const goal=snapshot.goals[0];
    const saved={...goal,enabled:false,updatedAt:'2026-10-06T15:00:00Z'};
    let finish!: (v:unknown)=>void;
    api.cancelPersonalAgentGoal.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.delegatePersonalAgentTask.mockResolvedValue({room:snapshot.rooms[0]});
    const callbacks=await openGoal();
    const cancel=()=>fireEvent.click(screen.getByRole('button',{name:'personalAgentCancelWork'}));
    cancel();
    expect(screen.getByText('personalGoalExternalHint')).toBeTruthy();
    expect(screen.getByText('personalGoalCancelHint')).toBeTruthy();
    expect(screen.getByTestId('personal-goal-confirmation').textContent).toContain(goal.title);
    fireEvent.click(screen.getByRole('button',{name:'personalGoalBack'}));
    expect(api.cancelPersonalAgentGoal).not.toHaveBeenCalled();
    cancel();
    const confirm=screen.getByRole('button',{name:'personalGoalConfirmCancel'});
    fireEvent.click(confirm);fireEvent.click(confirm);
    expect(api.cancelPersonalAgentGoal).toHaveBeenCalledTimes(1);
    expect(api.cancelPersonalAgentGoal).toHaveBeenCalledWith('client-1',goal.id,goal.updatedAt);
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[saved]});
    await act(async()=>finish({goal:saved,cancellationRequested:true}));
    await within(screen.getByRole('dialog')).findByText('personalAgentPaused');
    expect(callbacks.showSuccess).toHaveBeenCalledWith('personalAgentCancellationRequested');
    expect(api.deletePersonalAgentGoal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'personalGoalPlan'}));
    await screen.findByTestId('source-task-detail');
    expect(api.delegatePersonalAgentTask).toHaveBeenCalledWith('client-1',expect.objectContaining({goalId:goal.id}));
  });

  it('requires a new confirmation when the goal revision changes in another tab', async () => {
    await openGoal();
    fireEvent.click(screen.getByRole('button',{name:'personalGoalDelete'}));
    const latest={...snapshot.goals[0],title:'Revised goal',updatedAt:'2026-10-07T12:00:00Z'};
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[latest]});
    fireEvent.focus(window);
    await screen.findByText('personalGoalChanged');
    fireEvent.click(screen.getByRole('button',{name:'personalGoalConfirmDelete'}));
    expect(api.deletePersonalAgentGoal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'personalGoalBack'}));
    fireEvent.click(screen.getByRole('button',{name:'personalGoalDelete'}));
    expect(screen.getByTestId('personal-goal-confirmation').textContent).toContain(latest.title);
    api.deletePersonalAgentGoal.mockResolvedValue({success:true});
    api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[]});
    fireEvent.click(screen.getByRole('button',{name:'personalGoalConfirmDelete'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deletePersonalAgentGoal).toHaveBeenCalledWith('client-1',latest.id,latest.updatedAt);
    expect(api.deletePersonalAgentGoal).toHaveBeenCalledTimes(1);
    expect(api.cancelPersonalAgentGoal).not.toHaveBeenCalled();
    expect(screen.queryByRole('button',{name:'personalGoalOpen'})).toBeNull();
  });

  it('keeps the goal available after a failed delete and asks for review after a server conflict', async () => {
    const callbacks=await openGoal();
    api.deletePersonalAgentGoal.mockRejectedValueOnce(new Error('Connection lost'))
      .mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}));
    fireEvent.click(screen.getByRole('button',{name:'personalGoalDelete'}));
    expect(screen.getByText('personalGoalDeleteHint')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'personalGoalConfirmDelete'}));
    await screen.findByText('Connection lost');
    expect(api.deletePersonalAgentGoal).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'personalGoalConfirmDelete'}));
    await screen.findByText('personalGoalChanged');
    expect(api.deletePersonalAgentGoal).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button',{name:'personalGoalConfirmDelete'})).toBeNull();
    expect(screen.getByRole('button',{name:'personalGoalOpen'})).toBeTruthy();
    expect(callbacks.showSuccess).not.toHaveBeenCalled();
  });

  it('shows goal details on selection and preserves milestone progress when completed', async () => {
    const goal = { ...snapshot.goals[0], milestones: [{ id: 'm1', title: 'Read sources', done: false }], lastRun: { status: 'running' as const } };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, goals: [goal] });
    const updatedAt='2026-10-06T12:00:00Z';
    const checked={...goal,updatedAt,milestones:[{...goal.milestones[0],done:true}]};
    api.updatePersonalAgentGoal.mockResolvedValueOnce({goal:checked})
      .mockResolvedValueOnce({goal:{...checked,completedAt:'2026-10-06T13:00:00Z',updatedAt:'2026-10-06T13:00:00Z'}});
    api.cancelPersonalAgentGoal.mockResolvedValue({ goal: { ...goal, enabled: false }, cancellationRequested: true });
    const callbacks = props(); render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse'); fireEvent.click(screen.getByRole('button', { name: 'personalAgentGoals' }));
    expect(screen.queryByRole('checkbox',{name:'Read sources'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalGoalOpen'}));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Read sources' }));
    await waitFor(() => expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('client-1', goal.id, { milestones: [{ id: 'm1', title: 'Read sources', done: true }] }, goal.updatedAt));
    await screen.findByRole('checkbox',{name:'Read sources',checked:true});
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentCompleteGoal' }));
    await waitFor(() => expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('client-1', goal.id, expect.objectContaining({ completed: true }), updatedAt));
  });

  it('keeps completed goals in collapsed history with read-only details and saved work', async () => {
    const goal = { ...snapshot.goals[0], enabled: false, completedAt: snapshot.profile.createdAt, milestones: [] };
    const room = { ...snapshot.rooms[0], personalAgentGoalId: goal.id };
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, goals: [goal], rooms: [room] });
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));
    const history=screen.getByTestId('personal-completed-goals') as HTMLDetailsElement;
    expect(history.open).toBe(false);
    expect(history.querySelector('summary')?.textContent).toContain('(1)');
    expect(screen.getByRole('button',{name:'personalGoalOpen'}).closest('details')).toBe(history);
    fireEvent.click(within(history).getByRole('button',{name:'personalGoalOpen',hidden:true}));
    const dialog=screen.getByRole('dialog');
    expect(within(dialog).getByText('personalAgentGoalCompleted')).toBeTruthy();
    expect(within(dialog).queryByRole('button',{name:'personalAgentResume'})).toBeNull();
    expect(within(dialog).queryByRole('button',{name:'personalGoalPlan'})).toBeNull();
    expect(within(dialog).queryByText('personalGoalProgress')).toBeNull();
    fireEvent.click(within(dialog).getByText(room.name));
    await screen.findByTestId('source-task-detail');
    expect(api.updatePersonalAgentGoal).not.toHaveBeenCalled();
    expect(api.delegatePersonalAgentTask).not.toHaveBeenCalled();
  });

  it('moves a newly completed goal out of the main list and closes its action dialog', async () => {
    const goal=snapshot.goals[0];
    api.updatePersonalAgentGoal.mockImplementation(async()=>{
      const completed={...goal,enabled:false,completedAt:'2026-10-06T12:00:00Z',updatedAt:'2026-10-06T12:00:00Z'};
      api.getPersonalAgent.mockResolvedValue({...snapshot,goals:[completed]});
      return {goal:completed};
    });
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentGoals'}));});
    fireEvent.click(screen.getByRole('button',{name:'personalGoalOpen'}));
    fireEvent.click(screen.getByRole('button',{name:'personalAgentCompleteGoal'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    const history=await screen.findByTestId('personal-completed-goals') as HTMLDetailsElement;
    expect(screen.getByRole('button',{name:'personalGoalOpen'}).closest('details')).toBe(history);
    expect(history.open).toBe(false);
    expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('client-1',goal.id,{completed:true},goal.updatedAt);
  });

  it('saves user memory and preferences without losing draft changes to refresh', async () => {
    api.updatePersonalAgentProfile.mockImplementation(async (_id: string, profile: object) => ({ profile: { ...snapshot.profile, ...profile } }));
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');
    openMemorySettings();
    fireEvent.change(screen.getByLabelText('personalAgentName'), { target: { value: 'Willow' } });
    fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));
    fireEvent.click(screen.getByRole('button',{name:'personalAgentRefreshWorkspace'}));
    await waitFor(() => expect(api.getPersonalAgent).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText('personalAgentName') as HTMLTextAreaElement).value).toBe('Willow');
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(api.updatePersonalAgentProfile).toHaveBeenCalledWith('client-1', expect.objectContaining({ name: 'Willow' }), snapshot.profile.updatedAt));
    expect(callbacks.showSuccess).toHaveBeenCalledWith('personalAgentProfileSaved');
  });

  it('shows, revises and clears the profile memory and instructions with their saved revision', async () => {
    const profile = {...snapshot.profile, memory:'Early workouts', instructions:'Write in Chinese'};
    const revision = '2026-12-28T12:00:00Z';
    api.getPersonalAgent.mockResolvedValue({...snapshot, profile});
    api.updatePersonalAgentProfile.mockImplementation(async (_id: string, draft: object) => ({profile:{...profile,...draft,updatedAt:revision}}));
    render(<PersonalAgentView {...props()}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    expect((screen.getByDisplayValue(profile.memory) as HTMLTextAreaElement).maxLength).toBe(16000);
    expect((screen.getByDisplayValue(profile.instructions) as HTMLTextAreaElement).maxLength).toBe(8000);
    const submit = (memory: string, instructions: string) => {
      fireEvent.change(screen.getByLabelText('personalAgentAboutYou'), {target:{value:memory}});
      fireEvent.change(screen.getByLabelText('personalAgentInstructions'), {target:{value:instructions}});
      fireEvent.click(screen.getByRole('button', {name:'save'}));
    };
    submit('Morning tennis', 'Answer in English');
    const summary = within(await screen.findByTestId('personal-agent-profile-summary'));
    expect(summary.getByText('Morning tennis')).toBeTruthy();
    expect(summary.getByText('Answer in English')).toBeTruthy();
    expect(api.updatePersonalAgentProfile).toHaveBeenCalledWith('client-1', expect.objectContaining({memory:'Morning tennis',instructions:'Answer in English'}), profile.updatedAt);
    fireEvent.click(summary.getByRole('button',{name:'edit'}));
    submit('', '');
    await screen.findByTestId('personal-agent-profile-summary');
    expect(screen.queryByText('Morning tennis')).toBeNull();
    expect(api.updatePersonalAgentProfile).toHaveBeenLastCalledWith('client-1', expect.objectContaining({memory:'', instructions:''}), revision);
  });

  it('keeps a local profile draft beside the latest saved preferences after a conflict', async () => {
    api.updatePersonalAgentProfile.mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}));
    render(<PersonalAgentView {...props()}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    fireEvent.change(screen.getByLabelText('personalAgentAboutYou'), {target:{value:'My local draft'}});
    const profile = {...snapshot.profile, memory:'Edited elsewhere', instructions:'New preference', updatedAt:'2026-12-28T12:00:00Z'};
    api.getPersonalAgent.mockResolvedValue({...snapshot, profile});
    fireEvent.click(screen.getByRole('button',{name:'save'}));
    await screen.findByText('personalEditConflict');
    expect(screen.getByText(profile.memory)).toBeTruthy();
    expect(screen.getByText(profile.instructions)).toBeTruthy();
    expect(screen.getByDisplayValue('My local draft')).toBeTruthy();
    expect(api.updatePersonalAgentProfile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'cancel'}));
    expect(within(screen.getByTestId('personal-agent-profile-summary')).getByText(profile.memory)).toBeTruthy();
  });

  it.each([401,403])('discards private edits on save %i and recovers only fresh data after a failed retry', async status => {
    const callbacks=props();
    render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    fireEvent.change(screen.getByLabelText('personalAgentAboutYou'),{target:{value:'Private draft'}});
    let finish!: (value: PersonalAgentSnapshot) => void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    await act(async()=>{fireEvent.focus(window);});
    api.updatePersonalAgentProfile.mockRejectedValueOnce(Object.assign(new Error('denied'),{status}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'save'}));});
    expect(screen.getByText('personalAgentSignInHint')).toBeTruthy();
    await act(async()=>finish(snapshot));
    expect(screen.queryByText('Muse')).toBeNull();
    expect(screen.queryByDisplayValue('Private draft')).toBeNull();
    api.getPersonalAgent.mockRejectedValueOnce(Object.assign(new Error('offline'),{status:503}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'retry'}));});
    expect(screen.getByText('personalAgentSignInHint')).toBeTruthy();
    expect(screen.getByRole('button',{name:'settings'})).toBeTruthy();
    api.getPersonalAgent.mockResolvedValue({...snapshot,profile:{...snapshot.profile,name:'Willow',memory:'Fresh preferences'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'retry'}));});
    expect(screen.queryByText('personalAgentSignInHint')).toBeNull();
    expect(screen.queryByDisplayValue('Private draft')).toBeNull();
    openMemorySettings();
    expect(screen.getByDisplayValue('Fresh preferences')).toBeTruthy();
    expect(screen.getByDisplayValue('Willow')).toBeTruthy();
    expect(api.updatePersonalAgentProfile).toHaveBeenCalledTimes(1);
    expect(callbacks.showSuccess).not.toHaveBeenCalled();
  });

  it('retains a profile draft through a temporary save failure and a background read', async () => {
    const callbacks=props();
    api.updatePersonalAgentProfile.mockRejectedValueOnce(Object.assign(new Error('offline'),{status:503}));
    render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    fireEvent.change(screen.getByLabelText('personalAgentAboutYou'),{target:{value:'Unsent preferences'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'save'}));});
    expect(callbacks.showError).toHaveBeenCalledWith('offline');
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByDisplayValue('Unsent preferences')).toBeTruthy();
    expect(screen.queryByText('personalAgentSignInHint')).toBeNull();
    expect(api.updatePersonalAgentProfile).toHaveBeenCalledTimes(1);
  });

  it('ignores a late save and Codex status from before access was revoked', async () => {
    const callbacks=props();
    render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    let finishSave!: (result: unknown) => void;
    let finishConnection!: (result: unknown) => void;
    api.updatePersonalAgentProfile.mockReturnValueOnce(new Promise(resolve=>{finishSave=resolve;}));
    fireEvent.change(screen.getByLabelText('personalAgentName'),{target:{value:'Private edit'}});
    fireEvent.click(screen.getByRole('button',{name:'save'}));
    api.getPersonalAgent.mockRejectedValueOnce(Object.assign(new Error('denied'),{status:401}));
    api.getCodexConnectionStatus.mockReturnValueOnce(new Promise(resolve=>{finishConnection=resolve;}));
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByText('personalAgentSignInHint')).toBeTruthy();
    api.getCodexConnectionStatus.mockResolvedValue({status:'disconnected'});
    api.getPersonalAgent.mockResolvedValue({...snapshot,profile:{...snapshot.profile,name:'Restored'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'retry'}));});
    await act(async()=>{
      finishSave({profile:{...snapshot.profile,name:'Private edit'}});
      finishConnection({status:'connected'});
    });
    expect(callbacks.showSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText('Private edit')).toBeNull();
    expect(screen.queryByDisplayValue('Private edit')).toBeNull();
    expect(screen.getByRole('button',{name:'personalSourceOpenActivity'}).textContent).toContain('Restored');
    fireEvent.click(screen.getByRole('button',{name:'personalAgentApps'}));
    expect(await screen.findByText('personalAgentConnectCodex')).toBeTruthy();
  });

  it('opens an exact memory, returns to the same chat and clears the target on exit', async () => {
    const callbacks = props();
    const entry = {id:'saved-note', clientId:'client-1', kind:'fact', title:'Home', content:'Saved fact', sourceRoomId:'main-1', source:'Source', createdAt:snapshot.profile.createdAt, updatedAt:snapshot.profile.updatedAt};
    api.readPersonalAgentMemory.mockResolvedValueOnce(entry);
    api.getRoomById.mockResolvedValueOnce(snapshot.rooms[0]);
    render(<PersonalAgentView {...callbacks} selectedRoomId="main-1" conversation={(_threads,_computer,open) =>
      <button onClick={() => open('memory',entry.id)}>View memory</button>}/>);
    fireEvent.click(await screen.findByText('View memory'));
    await screen.findByText(entry.content);
    expect(api.readPersonalAgentMemory).toHaveBeenCalledWith('client-1', entry.id);
    expect(api.readPersonalAgentMemories).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:snapshot.rooms[0].name}));
    await screen.findByText('View memory');
    expect(callbacks.onRoomSelect).toHaveBeenCalledWith(snapshot.rooms[0]);
    openMemorySettings();
    await screen.findByText('personalMemoryEmpty');
    expect(api.readPersonalAgentMemory).toHaveBeenCalledTimes(1);
  });

  it('drops an old profile draft and its delayed save after switching accounts', async () => {
    const callbacks = props();
    const view = render(<PersonalAgentView {...callbacks}/>);
    await screen.findByText('Muse');
    openMemorySettings();
    let finish!: (result: unknown) => void;
    api.updatePersonalAgentProfile.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
    fireEvent.change(screen.getByLabelText('personalAgentAboutYou'), {target:{value:'Private draft'}});
    fireEvent.click(screen.getByRole('button',{name:'save'}));
    api.getPersonalAgent.mockResolvedValue({...snapshot,rooms:[],profile:{...snapshot.profile,clientId:'client-2',name:'Another agent'}});
    localStorage.setItem('clientId','client-2');
    view.rerender(<PersonalAgentView {...callbacks} clientId="client-2"/>);
    await screen.findByText('Another agent');
    openMemorySettings();
    await act(async () => finish({profile:{...snapshot.profile,memory:'Private draft'}}));
    expect(screen.queryByDisplayValue('Private draft')).toBeNull();
    expect(screen.queryByText('Private draft')).toBeNull();
    expect(callbacks.showSuccess).not.toHaveBeenCalled();
  });

  it('keeps a missing inline memory separate from the library until explicitly opening all', async () => {
    api.readPersonalAgentMemory.mockResolvedValueOnce(null);
    render(<PersonalAgentView {...props()} conversation={(_threads,_computer,open) =>
      <button onClick={() => open('memory','missing')}>View memory</button>}/>);
    fireEvent.click(await screen.findByText('View memory'));
    await screen.findByText('personalPendingUnavailable');
    expect(api.readPersonalAgentMemories).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'personalMemoryShowAll'}));
    await screen.findByText('personalMemoryEmpty');
    expect(api.readPersonalAgentMemories).toHaveBeenCalledTimes(1);
  });

  it('never rolls a saved profile back to an older socket-triggered read', async () => {
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    openMemorySettings();
    fireEvent.change(screen.getByLabelText('personalAgentName'),{target:{value:'Willow'}});
    let finish!: (value: PersonalAgentSnapshot)=>void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    signalPersonalAgentUpdate('client-1');
    await waitFor(()=>expect(api.getPersonalAgent).toHaveBeenCalledTimes(2));
    api.updatePersonalAgentProfile.mockResolvedValueOnce({profile:{...snapshot.profile,name:'Willow',updatedAt:'2026-10-07T12:00:00Z'}});
    fireEvent.click(screen.getByRole('button',{name:'save'}));
    const header=await screen.findByRole('button',{name:'personalSourceOpenActivity'});
    await waitFor(()=>expect(header.textContent).toContain('Willow'));
    await act(async()=>finish(snapshot));
    expect(header.textContent).toContain('Willow');
    fireEvent.click(within(screen.getByTestId('personal-agent-profile-summary')).getByRole('button',{name:'edit'}));
    expect((screen.getByLabelText('personalAgentName') as HTMLInputElement).value).toBe('Willow');
  });

  it('opens the chat without waiting for notification, review or connection services', async () => {
    const pending = new Promise(() => {});
    api.getCodexConnectionStatus.mockReturnValueOnce(pending);
    api.readPersonalAgentNotifications.mockReturnValueOnce(pending);
    api.readPersonalAgentPending.mockReturnValueOnce(pending);
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('Muse');
    expect(callbacks.onRoomSelect).toHaveBeenCalledWith(snapshot.rooms[0]);
  });

  it('keeps the latest profile when an older focus refresh finishes last', async () => {
    let finish!: (value: PersonalAgentSnapshot) => void;
    api.getPersonalAgent.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<PersonalAgentView {...props()} />);
    api.getPersonalAgent.mockResolvedValueOnce({ ...snapshot, profile: { ...snapshot.profile, name: 'Current name' } });
    fireEvent.focus(window);
    await screen.findByText('Current name');
    await act(async () => { finish(snapshot); });
    expect(screen.queryByText('Muse')).toBeNull();
    expect(screen.getByText('Current name')).toBeTruthy();
  });

  it('does not show an unavailable connection as connected', async () => {
    api.getCodexConnectionStatus.mockRejectedValue(new Error('unavailable'));
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    fireEvent.click(screen.getByRole('button',{name:'personalAgentApps'}));
    await screen.findByText('personalCodexUnavailable');
    expect(screen.queryByText('personalAgentConnectCodex')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalComputerTitle'})).toBeNull();
    expect(screen.queryByText('personalAgentReadyToHelp')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'personalAgentGoals' }));
    expect(screen.queryByRole('button',{name:'personalAgentRunNow'})).toBeNull();
  });

  it('retries a failed connection refresh in place without sending a connected user to settings', async () => {
    const callbacks=props();
    render(<PersonalAgentView {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalAgentApps'}));
    await screen.findByRole('button',{name:'personalComputerTitle'});
    api.getCodexConnectionStatus.mockRejectedValueOnce(Object.assign(new Error('unavailable'),{status:503}));
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByText('personalCodexUnavailable')).toBeTruthy();
    expect(screen.queryByText('personalAgentConnectCodex')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/retry/}));
    expect(await screen.findByRole('button',{name:'personalComputerTitle'})).toBeTruthy();
    expect(screen.queryByText('personalCodexUnavailable')).toBeNull();
    expect(api.getCodexConnectionStatus).toHaveBeenCalledTimes(3);
    expect(callbacks.onOpenConnections).not.toHaveBeenCalled();
  });

  it('refreshes clean memory from the agent after a background update', async () => {
    render(<PersonalAgentView {...props()} />);
    await screen.findByText('Muse');
    openMemorySettings();
    api.getPersonalAgent.mockResolvedValue({ ...snapshot, profile: { ...snapshot.profile, name: 'Updated name' } });
    fireEvent.click(screen.getByRole('button',{name:'personalAgentConversations'}));
    fireEvent.click(screen.getByRole('button',{name:'personalAgentRefreshWorkspace'}));
    await waitFor(() => expect((screen.getByLabelText('personalAgentName') as HTMLTextAreaElement).value).toBe('Updated name'));
  });

  it('guides guest accounts to sign in when private provisioning fails', async () => {
    api.getPersonalAgent.mockRejectedValue(Object.assign(new Error('Sign in required'), { status: 401 }));
    const callbacks = props();
    render(<PersonalAgentView {...callbacks} />);
    await screen.findByText('personalAgentSignInHint');
    api.getPersonalAgent.mockReturnValueOnce(new Promise(()=>{}));
    const retry=screen.getByRole('button',{name:'retry'});
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(api.getPersonalAgent).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toBe('personalAgentSignInHint');
    fireEvent.click(screen.getByRole('button',{name:'settings'}));
    expect(callbacks.onOpenConnections).toHaveBeenCalled();
  });
  it('shows memory text immediately and edits a correction inline with its saved revision',async()=>{
    const entry={id:'memory-1',clientId:'client-1',kind:'fact',title:'Saved context',content:'Earlier information',source:'Added by you',createdAt:snapshot.profile.createdAt,updatedAt:snapshot.profile.updatedAt};
    api.readPersonalAgentMemories.mockResolvedValue({memories:[entry],total:1});
    api.savePersonalAgentMemory.mockResolvedValue({memory:{...entry,content:'Corrected information'}});
    render(<PersonalAgentView {...props()} />);await screen.findByText('Muse');openMemorySettings();
    const row=await screen.findByTestId('personal-memory-entry');
    expect(within(row).getByText('Earlier information')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button',{name:'edit'}));
    fireEvent.change(within(row).getByLabelText('personalAgentMemory'),{target:{value:'Corrected information'}});
    fireEvent.click(within(row).getByRole('button',{name:'personalMemorySaveCorrection'}));
    await waitFor(()=>expect(api.savePersonalAgentMemory).toHaveBeenCalledWith('client-1',{kind:'fact',title:'Saved context',content:'Corrected information'},entry));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
