import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PersonalAgentPendingItem, PersonalAgentTaskDetail, PersonalGoogleAction } from '../utils/personalAgent';
import { PersonalAgentInbox } from './PersonalAgentInbox';
import { PersonalAgentGoogleActivity } from './PersonalAgentGoogleActivity';

const api = vi.hoisted(() => ({
  readPersonalAgentPending: vi.fn(), readPersonalAgentNotifications: vi.fn(),
  markPersonalAgentNotificationRead: vi.fn(), readPersonalAgentTask: vi.fn(),
  answerPersonalAgentTaskInput: vi.fn(), personalGoogleRequest: vi.fn(), readPersonalAgentAction: vi.fn(),
}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string, data?: {count?:number}) => data?.count ? [key, data.count].join(' ') : key})}));
vi.mock('@iconify/react', () => ({Icon: () => null}));
vi.mock('./PersonalAgentTaskArtifacts', () => ({PersonalAgentTaskArtifacts: () => null}));
vi.mock('./MarkdownContent', () => ({MarkdownContent: () => null}));

const time = '2026-10-12T12:00:00Z';
const input = {id:'question', kind:'input', roomId:'main', title:'Which library?', createdAt:time} as const;
const review = {id:'action', kind:'review', title:'Pick a date', createdAt:time} as const;
function action(): PersonalGoogleAction {
  return {
    id:review.id, title:review.title, kind:'calendar.create', account:'test@example.org',
    createdAt:time, updatedAt:time, status:'awaiting_review', expiresAt:new Date(Date.now()+600000).toISOString(),
    data:{title:'Meet at the library', description:'Private draft details'},
  };
}
const task = (answered = false): PersonalAgentTaskDetail => ({
  room: {id:'main', name:'Main chat', creatorId:'owner', createdAt:time, personalAgentThreadKind:'main', personalAgentTaskStatus:'running'},
  turns:[{id:'run',roomId:'main',status:'running',startedAt:time,updatedAt:time,backend:'codex-app-server',assistantName:'Agent'}],
  messages:[], actions:[], hasMore:false, canRetry:false,
  requests: [
    {id:'other', roomId:'main', turnId:'run', question:'Which day?', fields:[], createdAt:time},
    {id:input.id, roomId:'main', turnId:'run', question:'Which library should I visit?', fields:[], createdAt:time, answeredAt:answered ? time : undefined},
  ],
});
const list = (...items:PersonalAgentPendingItem[]) => ({items,total:items.length});
const mount = () => {
  const callbacks = {onChange:vi.fn(), onTask:vi.fn(), showError:vi.fn()};
  render(<PersonalAgentInbox clientId="owner" rooms={[]} {...callbacks}/>);
  const bell = screen.getByRole('button',{name:'personalUpdates'});
  return {...callbacks, bell};
};

describe('Personal Agent pending items', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.readPersonalAgentPending.mockResolvedValue(list());
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[],total:0,unread:0});
    api.readPersonalAgentTask.mockResolvedValue(task());
  });
  afterEach(cleanup);

  it('resolves the selected question in a running main chat and returns to the other question',async()=>{
    const other = {...input,id:'other',title:'Which day?'};
    api.readPersonalAgentPending.mockResolvedValue(list(other,input));
    const {bell,onChange,onTask} = mount();
    fireEvent.click(bell);
    fireEvent.click(await screen.findByText(input.title));
    expect(await screen.findByRole('heading',{name:'Which library should I visit?'})).toBeTruthy();
    expect(api.readPersonalAgentTask).toHaveBeenCalledWith('owner','main',undefined,'question');
    expect(screen.queryByRole('heading',{name:other.title})).toBeNull();
    const field = screen.getByLabelText('personalTaskAnswer');
    fireEvent.change(field,{target:{value:'North branch'}});
    api.answerPersonalAgentTaskInput.mockRejectedValueOnce(new Error('Please reconnect')).mockResolvedValue({});
    fireEvent.click(screen.getByRole('button',{name:'personalTaskContinue'}));
    expect(await screen.findByText('Please reconnect')).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toBe('North branch');
    api.readPersonalAgentTask.mockResolvedValue(task(true));
    api.readPersonalAgentPending.mockResolvedValue(list(other));
    fireEvent.click(screen.getByRole('button',{name:'personalTaskContinue'}));
    await screen.findByText('personalPendingAnswered');
    expect(api.answerPersonalAgentTaskInput).toHaveBeenCalledWith('owner','main','question',{text:'North branch',fields:{}});
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onTask).not.toHaveBeenCalled();
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Close'}));
    await waitFor(()=>expect(screen.queryByText('personalPendingAnswered')).toBeNull());
    expect(screen.getByText(other.title)).toBeTruthy();
    expect(screen.queryByText(input.title)).toBeNull();
  });

  it('keeps an independent review visible without notifications and loads the exact action before deciding',async()=>{
    const pending = action();
    api.readPersonalAgentPending.mockResolvedValue(list(review));
    api.readPersonalAgentAction.mockResolvedValue({action:pending});
    const {bell,onChange} = mount();
    await waitFor(()=>expect(bell.nextElementSibling).not.toBeNull());
    fireEvent.click(bell);
    await screen.findByText(review.title);
    expect(screen.queryByText('personalNotificationCaughtUp')).toBeNull();
    expect(api.readPersonalAgentAction).not.toHaveBeenCalled();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(review.title));
    await screen.findByText('Private draft details');
    expect(api.readPersonalAgentAction).toHaveBeenCalledWith('owner',review.id);
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
    api.personalGoogleRequest.mockResolvedValue({action:{...pending,status:'succeeded',result:'Saved'}});
    api.readPersonalAgentPending.mockResolvedValue(list());
    fireEvent.click(screen.getByRole('button',{name:'personalGoogleConfirm'}));
    await screen.findByText('Saved');
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(1);
    expect(api.personalGoogleRequest).toHaveBeenCalledWith('owner','/actions/action/decide','POST',{expectedUpdatedAt:time,decision:'approve'});
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'close'}));
    await screen.findByText('personalNotificationCaughtUp');
    expect(bell.nextElementSibling).toBeNull();
  });

  it('uses the latest action after returning to the page and never revives an expired approval',async()=>{
    api.readPersonalAgentPending.mockResolvedValue(list(review));
    let resolve!: (value: {action: PersonalGoogleAction}) => void;
    api.readPersonalAgentAction.mockReturnValueOnce(new Promise(done=>{resolve=done;}))
      .mockRejectedValueOnce(Object.assign(new Error('Not found'),{status:404}));
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByText(review.title));
    await waitFor(()=>expect(api.readPersonalAgentAction).toHaveBeenCalledTimes(1));
    fireEvent(document,new Event('visibilitychange'));
    await screen.findByText('personalPendingUnavailable');
    await act(async()=>{resolve({action:action()});});
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(screen.queryByText('Private draft details')).toBeNull();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
    api.readPersonalAgentAction.mockResolvedValue({action:{...action(),status:'denied'}});
    fireEvent.click(screen.getByRole('button',{name:'retry'}));
    await screen.findByText('personalGoogleAction_denied');
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
  });

  it('prevents a decision on an expired review even when the server response arrived late', async () => {
    api.readPersonalAgentPending.mockResolvedValue(list(review));
    api.readPersonalAgentAction.mockResolvedValue({action:{...action(),expiresAt:new Date(Date.now()-1).toISOString()}});
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByText(review.title));
    await screen.findByText('personalPendingUnavailable');
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });

  it('opens a fresh saved receipt from Activity instead of approving the stale list entry', async () => {
    const pending = action();
    api.personalGoogleRequest.mockResolvedValueOnce({actions:[pending]}).mockResolvedValueOnce({activity:[]});
    api.readPersonalAgentAction.mockResolvedValue({action:{...pending,status:'denied',data:{title:'Receipt only'}}});
    render(<PersonalAgentGoogleActivity clientId="owner" showError={vi.fn()}/>);
    fireEvent.click(await screen.findByText(pending.title));
    await screen.findByText('personalGoogleAction_denied');
    expect(api.readPersonalAgentAction).toHaveBeenCalledWith('owner',pending.id);
    expect(screen.queryByText('Private draft details')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(2);
  });

  it('disables the open answer while returning online and drops a cancelled question', async () => {
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByText(input.title));
    const button = await screen.findByRole('button',{name:'personalTaskContinue'});
    let finish!: (detail:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.readPersonalAgentPending.mockResolvedValue(list());
    fireEvent(document,new Event('visibilitychange'));
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const cancelled = task();
    cancelled.room.personalAgentTaskStatus = 'cancelled';
    await act(async()=>finish(cancelled));
    await screen.findByText('personalPendingUnavailable');
    expect(screen.queryByRole('button',{name:'personalTaskContinue'})).toBeNull();
    expect(api.answerPersonalAgentTaskInput).not.toHaveBeenCalled();
  });

  it('reloads from the first page when another device empties the next page',async()=>{
    const inputs = Array.from({length:20},(_,index)=>({...input,id:String(index)}));
    api.readPersonalAgentPending.mockResolvedValue({items:inputs,total:21});
    fireEvent.click(mount().bell);
    const more = await screen.findByRole('button',{name:'loadMore'});
    api.readPersonalAgentPending.mockResolvedValue(list());
    fireEvent.click(more);
    await screen.findByText('personalNotificationCaughtUp');
    expect(api.readPersonalAgentPending).toHaveBeenLastCalledWith('owner',0,20);
    expect(screen.queryByTestId('personal-pending-item')).toBeNull();
  });

  it('counts unread separately and marking a notification read preserves pending input',async()=>{
    const notice = {id:'notice',kind:'task_input',title:'Question',createdAt:time,body:'Check the request'};
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    api.markPersonalAgentNotificationRead.mockResolvedValue({notification:{...notice,readAt:time}});
    const {bell}=mount();
    fireEvent.click(bell);
    await screen.findByText('personalNotificationsUnread 1');
    expect(within(screen.getByRole('region',{name:'personalPending'})).getByText('1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'personalUpdateRead'}));
    await screen.findByText('personalNotificationRead');
    expect(screen.queryByText('personalNotificationsUnread 1')).toBeNull();
    expect(screen.getByText(input.title)).toBeTruthy();
    expect(bell.nextElementSibling).not.toBeNull();
  });

  it('deduplicates overlapping pages by kind and id, and drops answered items on a fresh read',async()=>{
    const inputs=Array.from({length:20},(_,index)=>({...input,id:String(index),title:'Request '+index}));
    const second = {...review,id:inputs[0].id,title:''};
    api.readPersonalAgentPending.mockImplementation(async (_owner:string,offset:number) =>
      offset ? {items:[inputs[19],second],total:22} : {items:inputs,total:21});
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByRole('button',{name:'loadMore'}));
    await screen.findByText('personalGoogleNeedsReview');
    expect(screen.getAllByTestId('personal-pending-item')).toHaveLength(21);
    expect(api.readPersonalAgentPending).toHaveBeenLastCalledWith('owner',20,20);
    expect(screen.queryByRole('button',{name:'loadMore'})).toBeNull();
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    fireEvent(document,new Event('visibilitychange'));
    await screen.findByText(input.title);
    expect(api.readPersonalAgentPending).toHaveBeenLastCalledWith('owner',0,20);
    expect(screen.getAllByTestId('personal-pending-item')).toHaveLength(1);
  });

  it.each(['pending','notifications'])('only shows all caught up after %s and the other list both succeed',async kind=>{
    const source=kind==='pending' ? api.readPersonalAgentPending : api.readPersonalAgentNotifications;
    source.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(new Error('Offline'));
    fireEvent.click(mount().bell);
    await screen.findByRole('alert');
    expect(screen.queryByText('personalNotificationCaughtUp')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'retry'}));
    await screen.findByText('personalNotificationCaughtUp');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores stale results from both a badge read and an open list refresh',async()=>{
    let resolveBadge!: (v: ReturnType<typeof list>) => void;
    let resolveList!: typeof resolveBadge;
    api.readPersonalAgentPending.mockReturnValueOnce(new Promise(done=>{resolveBadge=done;}))
      .mockReturnValueOnce(new Promise(done=>{resolveList=done;}));
    const {bell}=mount();
    fireEvent.click(bell);
    await waitFor(()=>expect(api.readPersonalAgentPending).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('personalNotificationCaughtUp')).toBeNull();
    fireEvent.focus(window);
    await screen.findByText('personalNotificationCaughtUp');
    await act(async()=>{resolveList(list(input));resolveBadge(list(review));});
    expect(screen.queryByTestId('personal-pending-item')).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
  });
});
