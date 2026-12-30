import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionGlobalConfig } from 'framer-motion';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PersonalAgentPendingItem, PersonalAgentTaskDetail, PersonalGoogleAction } from '../utils/personalAgent';
import { PersonalAgentInbox } from './PersonalAgentInbox';
import { PersonalAgentGoogleActivity } from './PersonalAgentGoogleActivity';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import { PersonalAgentTaskDetailView } from './PersonalAgentTaskDetail';
import { signalPersonalAgentUpdate } from '../utils/personalAgentUpdates';

const api = vi.hoisted(() => ({
  readPersonalAgentPending: vi.fn(), readPersonalAgentNotifications: vi.fn(), readPersonalAgentFiles: vi.fn(),
  markPersonalAgentNotificationRead: vi.fn(), readPersonalAgentTask: vi.fn(),
  answerPersonalAgentTaskInput: vi.fn(), personalGoogleRequest: vi.fn(), readPersonalAgentAction: vi.fn(),
}));
vi.mock('../utils/personalAgent', async importOriginal=>({...await importOriginal<typeof import('../utils/personalAgent')>(),...api}));
vi.mock('react-i18next', () => ({useTranslation: () => ({i18n:{language:'zh'},t: (key: string, data?: {count?:number}) => data?.count ? [key, data.count].join(' ') : key})}));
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
const email = (...attachmentIds:string[]):PersonalGoogleAction => ({
  ...action(),kind:'email.send',data:{attachmentIds,to:['test@example.org']},
});
const sendButton = () => screen.getByRole('button',{name:'personalGoogleSend'}) as HTMLButtonElement;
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
  render(<PersonalAgentInbox clientId="owner" {...callbacks}/>);
  const bell = screen.getByRole('button',{name:'personalUpdates'});
  return {...callbacks, bell};
};

const openQuestion = async () => {
  const view = mount();
  view.bell.focus();
  fireEvent.click(view.bell);
  const trigger = (await screen.findByText(input.title)).closest('button')!;
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByLabelText('personalTaskAnswer');
  await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('dialog').querySelector('header')));
  return view;
};

describe('Personal Agent pending items', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('clientId','owner');
    api.readPersonalAgentPending.mockResolvedValue(list());
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[],total:0,unread:0});
    api.readPersonalAgentTask.mockResolvedValue(task());
  });
  afterEach(()=>{cleanup();localStorage.clear();});

  it('resolves the exact attachment outside the first page without fetching unrelated files again', async()=>{
    const mail = email('pdf-51');
    api.readPersonalAgentFiles.mockImplementation(async (_owner, _offset, id)=>({
      files: id==='pdf-51' ? [{id,name:'Signed copy.pdf'}] : [{id:'pdf-1',name:'Unrelated.pdf'}], total:1,
    }));
    api.readPersonalAgentAction.mockResolvedValue({action:{...mail,data:{...mail.data,attachmentIds:['pdf-51']}}});
    render(<PersonalAgentGoogleReview clientId="owner" action={mail} onClose={()=>{}} onDone={()=>{}}/>);
    expect(await screen.findByText('Signed copy.pdf')).toBeTruthy();
    expect(api.readPersonalAgentFiles).toHaveBeenCalledWith('owner',0,'pdf-51');
    signalPersonalAgentUpdate('owner');
    await waitFor(()=>expect(api.readPersonalAgentAction).toHaveBeenCalled());
    expect(sendButton().disabled).toBe(false);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(1);
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });

  it('waits for all attachment names, retries only the failed lookup and approves the reviewed revision', async()=>{
    const mail = email('pdf-1','pdf-51');
    let timeout!: () => void;
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[{id:'pdf-1',name:'First.pdf'}]})
      .mockReturnValueOnce(new Promise((_,reject)=>{timeout=()=>reject(new Error('Timeout'));}))
      .mockResolvedValueOnce({files:[{id:'pdf-51',name:'Last.pdf'}]});
    api.personalGoogleRequest.mockResolvedValue({action:{...mail,status:'succeeded'}});
    render(<PersonalAgentGoogleReview clientId="owner" action={mail} onClose={vi.fn()} onDone={vi.fn()}/>);
    await screen.findByText('First.pdf');
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
    await act(async()=>timeout());
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'retry'}));
    await screen.findByText('Last.pdf');
    expect(api.readPersonalAgentFiles.mock.calls).toEqual([
      ['owner',0,'pdf-1'],['owner',0,'pdf-51'],['owner',0,'pdf-51'],
    ]);
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await screen.findByText('personalGoogleAction_succeeded');
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(1);
    expect(api.personalGoogleRequest).toHaveBeenCalledWith('owner','/actions/action/decide','POST',{expectedUpdatedAt:time,decision:'approve'});
  });

  it.each(['missing','different','pending'])('allows only a decline when the attachment is %s', async state=>{
    const mail = email('pdf-51');
    api.readPersonalAgentAction.mockResolvedValue({action:mail});
    if (state==='pending') api.readPersonalAgentFiles.mockReturnValue(new Promise(()=>{}));
    else api.readPersonalAgentFiles.mockResolvedValue({files:state==='missing' ? [] : [{id:'pdf-1',name:'Unrelated.pdf'}]});
    api.personalGoogleRequest.mockResolvedValue({action:{...mail,status:'denied'}});
    render(<PersonalAgentGoogleReview clientId="owner" actionId={mail.id} onClose={vi.fn()} onDone={vi.fn()}/>);
    await screen.findByText('personalGoogleAttachments');
    expect(screen.queryByText('Unrelated.pdf')).toBeNull();
    expect(sendButton().disabled).toBe(true);
    if(state!=='pending')expect(screen.getByRole('button',{name:'retry'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'personalGoogleDecline'}));
    await screen.findByText('personalGoogleAction_denied');
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(1);
    expect(api.personalGoogleRequest).toHaveBeenCalledWith('owner','/actions/action/decide','POST',{expectedUpdatedAt:time,decision:'deny'});
  });

  it('checks newly attached files on refresh without blocking mail that has no attachments', async()=>{
    const mail = email();
    api.readPersonalAgentAction.mockResolvedValue({action:email('new')});
    api.readPersonalAgentFiles.mockReturnValue(new Promise(()=>{}));
    render(<PersonalAgentGoogleReview clientId="owner" action={mail} onClose={vi.fn()} onDone={vi.fn()}/>);
    expect(sendButton().disabled).toBe(false);
    expect(api.readPersonalAgentFiles).not.toHaveBeenCalled();
    fireEvent.focus(window);
    await screen.findByText('personalGoogleAttachments');
    expect(sendButton().disabled).toBe(true);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledWith('owner',0,'new');
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });

  it('shows a slow response during a continuing burst with at most one pending read in flight', async()=>{
    let peak=0,inFlight=0,completed=0;
    const {bell}=mount();
    await act(async()=>{});
    api.readPersonalAgentPending.mockClear().mockImplementation(async()=>{
      peak=Math.max(peak,++inFlight);
      await new Promise(resolve=>setTimeout(resolve,580));
      inFlight--;
      ++completed;
      return completed===1 ? list(input) : list();
    });
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    try {
      for(let index=0;index<6;index++){
        signalPersonalAgentUpdate('owner');
        await act(async()=>{await vi.advanceTimersByTimeAsync(150);});
      }
      expect(peak).toBe(1);
      expect(completed).toBe(1);
      expect(bell.nextElementSibling).not.toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
      expect(completed).toBe(3);
      expect(bell.nextElementSibling).toBeNull();
    } finally {vi.useRealTimers();}
  });

  it('keeps a question draft when the same task has an approval open',async()=>{
    const pending=task();
    const review={...action(),sourceRoomId:'main',sourceTurnId:'run'};
    pending.actions=[review];
    pending.requests=pending.requests.slice(0,1);
    api.readPersonalAgentTask.mockResolvedValue(pending);
    api.readPersonalAgentAction.mockResolvedValue({action:review});
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="main" isOpen onSubmit={vi.fn()} onClose={vi.fn()}/>);
    const field=await screen.findByLabelText('personalTaskAnswer');
    fireEvent.change(field,{target:{value:'Tomorrow'}});
    fireEvent.click(screen.getByRole('button',{name:'personalTaskReviewAction'}));
    await screen.findByText('Private draft details');
    await waitFor(()=>expect(screen.queryByRole('button',{name:'personalTaskContinue'})).toBeNull());
    fireEvent.click(screen.getByRole('button',{name:'Close'}));
    await screen.findByRole('button',{name:'personalTaskContinue'});
    expect((screen.getByLabelText('personalTaskAnswer') as HTMLTextAreaElement).value).toBe('Tomorrow');
  });

  it('never revives the unread badge when the local read receipt arrives after both devices cleared it',async()=>{
    const notices=['One','Two'].map(id=>({id,kind:'task_input',title:id,createdAt:time,body:'Notice'}));
    let reply!: (value: unknown)=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{reply=resolve;}));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:notices,total:2,unread:2});
    const {bell}=mount();
    fireEvent.click(bell);
    fireEvent.click((await screen.findAllByRole('button',{name:'personalUpdateRead'}))[0]);
    const read=notices.map(item=>({...item,readAt:time}));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:read,total:2,unread:0});
    signalPersonalAgentUpdate('owner');
    await waitFor(()=>expect(bell.nextElementSibling).toBeNull());
    await act(async()=>reply({notification:read[0]}));
    expect(bell.nextElementSibling).toBeNull();
    expect(screen.queryByText('personalNotificationsUnread 1')).toBeNull();
  });

  it('refreshes a remotely decided approval and remotely read notice together, keeping the receipt open',async()=>{
    const notice={id:'notice',kind:'task_input',title:'Question',createdAt:time,body:'Review this'};
    api.readPersonalAgentPending.mockResolvedValue(list(review));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    api.readPersonalAgentAction.mockResolvedValue({action:action()});
    const {bell}=mount();
    fireEvent.click(bell);
    await screen.findByText('personalNotificationsUnread 1');
    fireEvent.click(await screen.findByText(review.title));
    await screen.findByRole('button',{name:'personalGoogleConfirm'});
    api.readPersonalAgentPending.mockResolvedValue(list());
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[{...notice,readAt:time}],total:1,unread:0});
    api.readPersonalAgentAction.mockResolvedValue({action:{...action(),status:'succeeded',result:'Already added'}});
    signalPersonalAgentUpdate('owner');
    signalPersonalAgentUpdate('owner');
    await screen.findByText('Already added');
    expect(api.readPersonalAgentAction).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(screen.queryByText('personalNotificationsUnread 1')).toBeNull();
    expect(screen.queryByTestId('personal-pending-item')).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });

  it('keeps the open question when its inbox item disappears, showing an identical answer just once', async () => {
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    await openQuestion();
    const field=screen.getByLabelText('personalTaskAnswer');
    field.focus();
    fireEvent.change(field,{target:{value:'South branch'}});
    const answered=task(true);
    answered.requests[1].answer={text:'South branch',fields:{}};
    api.readPersonalAgentTask.mockResolvedValue(answered);
    api.readPersonalAgentPending.mockResolvedValue(list());
    signalPersonalAgentUpdate('owner');
    await screen.findByText('personalPendingAnswered');
    expect(screen.getAllByText('South branch')).toHaveLength(1);
    expect(screen.queryByTestId('personal-answer-draft')).toBeNull();
    expect(screen.queryByTestId('personal-pending-item')).toBeNull();
    expect(api.answerPersonalAgentTaskInput).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    await waitFor(()=>expect(screen.getByText('personalNotificationCaughtUp').closest('[role="dialog"]')?.contains(document.activeElement)).toBe(true));
  });

  it('renders a newly created review immediately and checks its current decision after a remote update', async()=>{
    const initial=action();
    api.readPersonalAgentAction.mockResolvedValue({action:{...initial,status:'denied'}});
    render(<PersonalAgentGoogleReview clientId="owner" action={initial} onClose={vi.fn()} onDone={vi.fn()} onEdit={vi.fn()}/>);
    await screen.findByRole('button',{name:'edit'});
    expect(api.readPersonalAgentAction).not.toHaveBeenCalled();
    signalPersonalAgentUpdate('owner');
    await screen.findByText('personalGoogleAction_denied');
    expect(api.readPersonalAgentAction).toHaveBeenCalledWith('owner',initial.id);
    expect(screen.queryByRole('button',{name:'edit'})).toBeNull();
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });

  it('resolves the selected question in a running main chat and returns to the other question',async()=>{
    const other = {...input,id:'other',title:'Which day?'};
    api.readPersonalAgentPending.mockResolvedValue(list(other,input));
    const {bell,onChange,onTask} = await openQuestion();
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
    const submit=screen.getByRole('button',{name:'personalTaskContinue'});
    submit.focus();
    fireEvent.click(submit);
    await screen.findByText('personalPendingAnswered');
    expect(screen.queryByRole('form',{name:'Which library should I visit?'})).toBeNull();
    await waitFor(()=>expect(screen.getByTestId('personal-saved-answer').closest('details')?.querySelector('summary')?.textContent).toContain('Which library should I visit?'));
    expect(screen.getByTestId('personal-saved-answer').textContent).toContain('North branch');
    expect(api.answerPersonalAgentTaskInput).toHaveBeenCalledWith('owner','main','question',{text:'North branch',fields:{}});
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onTask).not.toHaveBeenCalled();
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    await waitFor(()=>expect(screen.queryByText('personalPendingAnswered')).toBeNull());
    await waitFor(()=>expect(document.activeElement === screen.getByText(other.title).closest('button')).toBe(true));
    expect(screen.queryByText(input.title)).toBeNull();
    fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    await waitFor(()=>expect(document.activeElement === bell).toBe(true));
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

  it('returns to the remaining inbox item after another device completes an open review',async()=>{
    const pending=action();
    api.readPersonalAgentPending.mockResolvedValue(list(review,input));
    api.readPersonalAgentAction.mockResolvedValueOnce({action:pending})
      .mockResolvedValue({action:{...pending,status:'succeeded',result:'Saved elsewhere'}});
    api.personalGoogleRequest.mockRejectedValue(Object.assign(new Error('Stale approval'),{status:409}));
    const {bell,onChange}=mount();
    fireEvent.click(bell);
    const trigger=(await screen.findByText(review.title)).closest('button')!;
    trigger.focus();
    fireEvent.click(trigger);
    const approve=await screen.findByRole('button',{name:'personalGoogleConfirm'});
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    approve.focus();
    fireEvent.click(approve);
    await screen.findByText('Saved elsewhere');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});
    await waitFor(()=>expect(document.activeElement===screen.getByText(input.title).closest('button')).toBe(true));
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
    render(<PersonalAgentGoogleActivity clientId="owner"/>);
    fireEvent.click(await screen.findByText(pending.title));
    await screen.findByText('personalGoogleAction_denied');
    expect(api.readPersonalAgentAction).toHaveBeenCalledWith('owner',pending.id);
    expect(screen.queryByText('Private draft details')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalGoogleConfirm'})).toBeNull();
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(2);
  });

  it('disables the open answer while returning online and drops a cancelled question', async () => {
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    await openQuestion();
    const button = await screen.findByRole('button',{name:'personalTaskContinue'});
    let finish!: (detail:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.readPersonalAgentPending.mockResolvedValue(list());
    button.focus();
    fireEvent(document,new Event('visibilitychange'));
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement === screen.getByRole('dialog')).toBe(true);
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

  it('localizes only the interrupted error notice and opens its original task',async()=>{
    const notice={id:'task:m5',kind:'task_error',title:'Train times',body:'Response interrupted.',roomId:'daily-5',createdAt:time};
    const notifications=[notice,{...notice,id:'done',kind:'task_complete',roomId:'done'},
      {...notice,id:'other',body:'Response interrupted. Check your file.',roomId:'other'}];
    api.readPersonalAgentNotifications.mockResolvedValue({notifications,total:3,unread:3});
    api.markPersonalAgentNotificationRead.mockResolvedValue({notification:{...notice,readAt:time}});
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    const [first,second,third]=await screen.findAllByTestId('personal-update-card');
    expect(within(first).getByText('personalTaskInterrupted')).toBeTruthy();
    expect(within(second).getByText(notice.body)).toBeTruthy();
    expect(within(third).getByText(notifications[2].body)).toBeTruthy();
    fireEvent.click(within(first).getByRole('button',{name:'personalUpdateViewTask',description:notice.title}));
    await waitFor(()=>expect(onTask).toHaveBeenCalledWith(notice.roomId));
    expect(api.markPersonalAgentNotificationRead.mock.calls).toEqual([['owner',notice.id]]);
  });

  it('identifies same-title, same-time notifications by run and opens only the selected task',async()=>{
    const notice={id:'first',kind:'task_error',title:'Train times',body:'Response interrupted.',roomId:'new',createdAt:'2026-12-30T04:48:10Z'};
    const second={...notice,id:'second',roomId:'old'};
    const goalRuns=new Map([
      ['new',{createdAt:'2026-12-27T01:00:00Z',timeZone:'Asia/Shanghai'}],
      ['old',{createdAt:'2026-12-26T01:00:00Z',timeZone:'Asia/Shanghai'}],
    ]);
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice,second],total:2,unread:2});
    api.markPersonalAgentNotificationRead.mockResolvedValue({notification:{...second,readAt:time}});
    const onTask=vi.fn();
    render(<PersonalAgentInbox clientId="owner" goalRuns={goalRuns} onTask={onTask} onChange={vi.fn()} showError={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:'personalUpdates'}));
    const cards=await screen.findAllByTestId('personal-update-card');
    for (const [index,room] of ['new','old'].entries()) {
      const stamps=cards[index].querySelectorAll('time');
      expect([...stamps].map(stamp=>stamp.dateTime)).toEqual([goalRuns.get(room)!.createdAt,notice.createdAt]);
      expect(stamps[0].textContent).toMatch(/GMT\+8.*09:00/);
      expect(stamps[1].textContent).toMatch(/GMT\+8.*12:48/);
    }
    const action=within(cards[1]).getByRole('button',{name:'personalUpdateViewTask',description:/Train times.*personalRunCreated.*26.*09:00/});
    expect(api.readPersonalAgentTask).not.toHaveBeenCalled();
    fireEvent.click(action);
    await waitFor(()=>expect(onTask.mock.calls).toEqual([['old']]));
    expect(api.markPersonalAgentNotificationRead.mock.calls).toEqual([['owner','second']]);
  });

  it('merges matching times and leaves unrelated notifications on the standard display',async()=>{
    const notice={id:'first',kind:'task_complete',title:'Train times',body:'Saved',roomId:'new',createdAt:time};
    const other={...notice,id:'other',roomId:'unrelated'};
    const goalRuns=new Map([['new',{createdAt:time,timeZone:'Asia/Shanghai'}]]);
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice,other],total:2,unread:2});
    render(<PersonalAgentInbox clientId="owner" goalRuns={goalRuns} onTask={vi.fn()} onChange={vi.fn()} showError={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:'personalUpdates'}));
    const [first,second]=await screen.findAllByTestId('personal-update-card');
    expect(first.querySelectorAll('time')).toHaveLength(1);
    expect(first.textContent).toContain('personalRunCreated');
    expect(first.textContent).not.toContain('personalRunNotified');
    expect(second.querySelectorAll('time')).toHaveLength(1);
    expect(second.querySelector('time')?.textContent).toBe(new Date(time).toLocaleString('zh'));
    expect(within(second).getByRole('button',{name:'personalUpdateViewTask',description:notice.title})).toBeTruthy();
  });

  it('shows one action per pending item and formats both lists in the interface language',async()=>{
    const notice={id:'notice',title:'Trip',body:'Which station?',roomId:'main',createdAt:time};
    api.readPersonalAgentPending.mockResolvedValue(list(input,review));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    render(<PersonalAgentInbox clientId="owner" onTask={vi.fn()} onChange={vi.fn()} showError={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:'personalUpdates'}));
    const card=await screen.findByTestId('personal-update-card');
    const pending=await screen.findAllByTestId('personal-pending-item');
    expect(pending).toHaveLength(2);
    expect(within(pending[0]).getByText('personalPendingAnswer')).toBeTruthy();
    expect(within(pending[1]).getByText('personalPendingReview')).toBeTruthy();
    expect(screen.queryByText('personalTaskInputNeeded')).toBeNull();
    expect(screen.queryByText('personalGoogleNeedsReview')).toBeNull();
    for (const row of [...pending,card]) {
      const stamp=row.querySelector('time')!;
      expect(stamp.dateTime).toBe(time);
      expect(stamp.textContent).toBe(new Date(time).toLocaleString('zh'));
    }
    expect(within(card).getByRole('button',{name:'personalUpdateViewTask',description:notice.title})).toBeTruthy();
    const body=within(card).getByText(notice.body);
    expect(body.closest('button')).toBeNull();
    fireEvent.click(body);
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });

  it('distinguishes a task from a read-only receipt when paging through notices',async()=>{
    const first={id:'first',title:'Recorded',createdAt:time,body:'',readAt:time};
    const second={id:'second',title:'Next trip',createdAt:time,body:'New dates',readAt:time,roomId:'main'};
    api.readPersonalAgentNotifications.mockImplementation(async (_owner,_unread,offset)=>({
      notifications:offset ? [second] : [first],total:2,unread:0,
    }));
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    const receipt=await screen.findByTestId('personal-update-card');
    expect(within(receipt).getByText('personalNotificationRead')).toBeTruthy();
    expect(within(receipt).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'loadMore'}));
    fireEvent.click(await screen.findByRole('button',{name:'personalUpdateViewTask',description:second.title}));
    await waitFor(()=>expect(onTask).toHaveBeenCalledWith(second.roomId));
    expect(api.readPersonalAgentNotifications).toHaveBeenCalledWith('owner',false,1);
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });

  const archive=Array.from({length:49},(_,i)=>({id:String(i),title:'Past '+i,createdAt:time,body:'',readAt:time}));
  const boundary={id:'trip',title:'Trip',roomId:'main',createdAt:time,body:'Done'};
  const tail={id:'tail',title:'Other',createdAt:time,body:''};

  it('advances past overlapping rows and resets the offset on a new snapshot',async()=>{
    const removed={...boundary,roomId:undefined,readAt:time};
    api.readPersonalAgentNotifications.mockImplementation(async (_owner,_unread,offset)=>offset
      ? {notifications:[removed,tail],total:52,unread:2}
      : {notifications:[...archive,boundary],total:51,unread:2});
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByRole('button',{name:'loadMore'}));
    await screen.findByText('Other');
    expect(screen.getAllByTestId('personal-update-card')).toHaveLength(51);
    expect(screen.queryByRole('button',{name:'personalUpdateViewTask'})).toBeNull();
    expect(screen.queryByRole('button',{name:'loadMore'})).toBeNull();
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[tail],total:1,unread:1});
    fireEvent.focus(window);
    await waitFor(()=>expect(screen.getAllByTestId('personal-update-card')).toHaveLength(1));
    expect(api.readPersonalAgentNotifications).toHaveBeenLastCalledWith('owner',false,0);
  });

  it.each(['manual','background','overlap'])('keeps a pending receipt consistent across the page boundary (%s)',async mode=>{
    const background=mode!=='manual';
    const removed={...boundary,roomId:undefined,readAt:time};
    let refresh=false;
    api.readPersonalAgentNotifications.mockImplementation(async (_owner,_unread,offset)=>{
      if(!offset)return {notifications:[...archive,boundary],total:51,unread:2};
      if(refresh && mode==='overlap')return {notifications:[removed,tail],total:52,unread:1};
      return {notifications:[tail],total:51,unread:refresh ? 1 : 2};
    });
    let reply!: ()=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{
      reply=()=>resolve({notification:{...boundary,readAt:time}});
    }));
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    const more=await screen.findByRole('button',{name:'loadMore'});
    if(background){
      fireEvent.click(more);
      await screen.findByText(tail.title);
    }
    fireEvent.click(screen.getByRole('button',{name:'personalUpdateViewTask'}));
    refresh=true;
    if(background)fireEvent.focus(window);
    else fireEvent.click(more);
    await waitFor(()=>expect(api.readPersonalAgentNotifications).toHaveBeenCalledTimes(background ? 5 : 3));
    if(mode!=='overlap')screen.getByRole('button',{name:'Close'}).focus();
    await act(async()=>reply());
    expect(onTask).not.toHaveBeenCalled();
    expect(screen.getByText('personalNotificationsUnread 1')).toBeTruthy();
    if(mode==='overlap')expect(screen.queryByRole('button',{name:'personalUpdateViewTask'})).toBeNull();
  });

  it('opens a new task once after a successful receipt, even if the home page is behind',async()=>{
    const notice={id:'trip',title:'Trip',roomId:'new-room',createdAt:time,body:'Done'};
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    let reply!: ()=>void;
    api.markPersonalAgentNotificationRead.mockRejectedValueOnce(new Error('Offline'))
      .mockReturnValueOnce(new Promise(resolve=>{reply=()=>resolve({notification:{...notice,readAt:time}});}));
    const {bell,onTask,showError}=mount();
    fireEvent.click(bell);
    const button=await screen.findByRole('button',{name:'personalUpdateViewTask'});
    fireEvent.click(button);
    await waitFor(()=>expect(showError).toHaveBeenCalledWith('Offline'));
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onTask).not.toHaveBeenCalled();
    await act(async()=>reply());
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledTimes(2);
    expect(onTask).toHaveBeenCalledExactlyOnceWith(notice.roomId);
  });

  it.each(['receipt','refresh','reopen'])('keeps a deleted task out of the read notification (%s)',async when=>{
    const notice={id:'trip',title:'Trip',roomId:'main',createdAt:time,body:'Done'};
    const saved={...notice,readAt:time};
    const removed={...saved,roomId:undefined};
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    let reply!: ()=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{
      reply=()=>resolve({notification:when==='receipt'?removed:saved});
    }));
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    fireEvent.click(await screen.findByRole('button',{name:'personalUpdateViewTask'}));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[removed],total:1,unread:0});
    if(when==='refresh'){
      fireEvent.focus(window);
      await screen.findByText('personalNotificationRead');
    }
    await act(async()=>reply());
    expect(onTask).toHaveBeenCalledTimes(when==='reopen'?1:0);
    if(when==='reopen'){
      await waitFor(()=>expect(screen.queryByTestId('personal-update-card')).toBeNull());
      fireEvent.click(bell);
    }
    await screen.findByText('personalNotificationRead');
    expect(within(screen.getByTestId('personal-update-card')).queryByRole('button')).toBeNull();
  });

  it('keeps the read status without restoring a room lost on a later list refresh',async()=>{
    const notice={id:'trip',title:'Trip',roomId:'main',createdAt:time,body:'Done'};
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],total:1,unread:1});
    api.markPersonalAgentNotificationRead.mockResolvedValue({notification:{...notice,readAt:time}});
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByRole('button',{name:'personalUpdateViewTask'}));
    screen.getByTestId('personal-pending-item').focus();
    await waitFor(()=>expect(screen.queryByText('personalNotificationNew')).toBeNull());
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[{...notice,roomId:undefined,readAt:time}],total:1,unread:0});
    fireEvent.focus(window);
    await screen.findByText('personalNotificationRead');
    expect(within(screen.getByTestId('personal-update-card')).queryByRole('button')).toBeNull();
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
    expect(screen.queryByText('personalNotificationEmptyHint')).toBeNull();
    expect(screen.queryByText('notifications')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['pending','notifications'])('retries the failed third page of %s without losing earlier pages',async kind=>{
    const pending=kind==='pending', size=pending?20:50;
    const rows=Array.from({length:size*2+1},(_,i)=>({...input,id:String(i),title:'Row '+i,roomId:'task-'+i,readAt:time}));
    const offsets:number[]=[];
    let offline=true;
    const page=(offset:number)=>{
      offsets.push(offset);
      if(offset===size*2 && offline)throw {status:503};
      return {[pending?'items':'notifications']:rows.slice(offset,offset+size),total:rows.length,unread:0};
    };
    if(pending)api.readPersonalAgentPending.mockImplementation(async(_owner,offset,limit)=>limit===1?list(rows[0]):page(offset));
    else api.readPersonalAgentNotifications.mockImplementation(async(_owner,badge,offset)=>badge?{unread:0}:page(offset));
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    fireEvent.click(await screen.findByText('loadMore'));
    await screen.findByText('Row '+(size*2-1));
    fireEvent.click(screen.getByText('loadMore'));
    await screen.findByText('retry');
    const count=()=>screen.queryAllByTestId(pending?'personal-pending-item':'personal-update-card').length;
    expect(count()).toBe(size*2);
    expect(screen.queryByText('loadMore')).toBeNull();
    offline=false;
    await act(async()=>{fireEvent.focus(window);});
    expect(count()).toBe(size*2);
    const before=offsets.length;
    await act(async()=>{fireEvent.click(screen.getByText('retry'));});
    expect(offsets.slice(before)).toEqual([size*2]);
    expect(count()).toBe(rows.length);
    const last=rows[rows.length-1];
    const target=screen.getByText(last.title);
    if(pending){
      fireEvent.click(target);
      expect(api.readPersonalAgentTask).toHaveBeenCalledWith('owner',last.roomId,undefined,last.id);
    } else {
      await act(async()=>{fireEvent.click(target.closest('article')!.querySelector('button')!);});
      expect(onTask).toHaveBeenCalledExactlyOnceWith(last.roomId);
    }
  });

  const inboxNotice={id:'trip',title:'Private trip',roomId:'trip-room',createdAt:time,body:'Flight details'};
  const inboxPage={notifications:[inboxNotice],total:1,unread:1};
  it('rebuilds the whole open window when retrying a failed refresh',async()=>{
    const later={...inboxNotice,id:'later',title:'Later'};
    const offsets:number[]=[];
    let offline=false;
    api.readPersonalAgentNotifications.mockImplementation(async(_owner,badge,offset)=>{
      if(badge)return {unread:1};
      offsets.push(offset);
      if(offset && offline)throw {status:503};
      return {notifications:[offset?later:inboxNotice],total:2,unread:1};
    });
    fireEvent.click(mount().bell);
    fireEvent.click(await screen.findByText('loadMore'));
    await screen.findByText('Later');
    offline=true;
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByText('Later')).toBeTruthy();
    offline=false;
    later.title='Updated';
    await act(async()=>{fireEvent.click(screen.getByText('retry'));});
    expect(offsets).toEqual([0,1,0,1,0,1]);
    expect(screen.getByText('Updated')).toBeTruthy();
  });

  it.each(['pending','notifications'])('withdraws both lists after %s access loss and ignores a late receipt',async kind=>{
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    api.readPersonalAgentNotifications.mockResolvedValue(inboxPage);
    let finish!:()=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{
      finish=()=>resolve({notification:{...inboxNotice,readAt:time}});
    }));
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    fireEvent.click(await screen.findByText('personalUpdateViewTask'));
    const denied=kind==='pending'?api.readPersonalAgentPending:api.readPersonalAgentNotifications;
    denied.mockRejectedValueOnce({status:403});
    await act(async()=>{fireEvent.focus(window);});
    await act(async()=>finish());
    expect(onTask).not.toHaveBeenCalled();
    expect(screen.queryByText(input.title)).toBeNull();
    expect(screen.queryByText(inboxNotice.body)).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('personalAgentSignInHint');
    await act(async()=>{fireEvent.click(screen.getByText('retry'));});
    expect(screen.getByText(input.title)).toBeTruthy();
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledTimes(1);
  });

  it.each([401,403,404])('distinguishes account access loss from a single missing question on submit (%i)',async status=>{
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    api.readPersonalAgentNotifications.mockResolvedValue(inboxPage);
    api.answerPersonalAgentTaskInput.mockRejectedValueOnce({status});
    const {bell,onChange}=await openQuestion();
    fireEvent.change(screen.getByLabelText('personalTaskAnswer'),{target:{value:'Private draft'}});
    await act(async()=>{fireEvent.click(screen.getByText('personalTaskContinue'));});
    expect(onChange).not.toHaveBeenCalled();
    expect(api.answerPersonalAgentTaskInput).toHaveBeenCalledTimes(1);
    if(status===404){
      expect(screen.getByTestId('personal-answer-draft').textContent).toContain('Private draft');
      expect(screen.getByText(inboxNotice.title)).toBeTruthy();
      expect(screen.queryByText('personalAgentSignInHint')).toBeNull();
    }else{
      expect(screen.getByText('personalAgentSignInHint')).toBeTruthy();
      expect(screen.queryByDisplayValue('Private draft')).toBeNull();
      expect(screen.queryByTestId('personal-answer-draft')).toBeNull();
      expect(screen.queryByText(inboxNotice.title)).toBeNull();
      expect(bell.nextElementSibling).toBeNull();
    }
  });

  it('rejects late reads and independent polls until the user retries after denial',async()=>{
    // jsdom also uses setInterval for focus restoration via requestAnimationFrame.
    const timers=vi.spyOn(window,'setInterval');
    const cleared=vi.spyOn(window,'clearInterval');
    try{
      api.readPersonalAgentPending.mockResolvedValue(list(input));
      api.readPersonalAgentNotifications.mockResolvedValue(inboxPage);
      const {bell}=mount();
      fireEvent.click(bell);
      const action=await screen.findByText('personalUpdateViewTask');
      let release!:()=>void;
      const pending=new Promise<void>(done=>{release=done;});
      api.readPersonalAgentPending.mockReturnValueOnce(pending.then(()=>list(input)));
      api.readPersonalAgentNotifications.mockReturnValueOnce(pending.then(()=>inboxPage));
      api.markPersonalAgentNotificationRead.mockRejectedValueOnce({status:401});
      fireEvent.focus(window);
      await act(async()=>{fireEvent.click(action);});
      const reads=api.readPersonalAgentNotifications.mock.calls.length;
      await act(async()=>{release();});
      expect(timers.mock.calls.filter(([,ms])=>ms===15000)).toHaveLength(2);
      timers.mock.calls.forEach(([,ms],i)=>{
        if(ms===15000 || ms===30000)expect(cleared).toHaveBeenCalledWith(timers.mock.results[i].value);
      });
      await act(async()=>{fireEvent.focus(window);});
      expect(api.readPersonalAgentNotifications).toHaveBeenCalledTimes(reads);
      expect(screen.getByRole('alert').textContent).toBe('personalAgentSignInHint');
      expect(bell.nextElementSibling).toBeNull();
      await act(async()=>{fireEvent.click(screen.getByText('retry'));});
      expect(api.readPersonalAgentNotifications).toHaveBeenCalledTimes(reads+1);
    }finally{timers.mockRestore();cleared.mockRestore();}
  });

  it('retains the open answer on a temporary error but closes it after access is denied',async()=>{
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    const {bell}=await openQuestion();
    fireEvent.change(screen.getByLabelText('personalTaskAnswer'),{target:{value:'Private draft'}});
    api.readPersonalAgentNotifications.mockRejectedValueOnce({status:503});
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByDisplayValue('Private draft')).toBeTruthy();
    api.readPersonalAgentNotifications.mockRejectedValueOnce({status:401});
    signalPersonalAgentUpdate('owner');
    await screen.findByText('personalAgentSignInHint');
    await waitFor(()=>expect(screen.queryByDisplayValue('Private draft')).toBeNull());
    expect(screen.queryByText(input.title)).toBeNull();
    expect(bell.nextElementSibling).toBeNull();
    expect(api.answerPersonalAgentTaskInput).not.toHaveBeenCalled();
  });

  it.each([401,404])('distinguishes a rejected receipt (%i) from a missing notification',async status=>{
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    api.readPersonalAgentNotifications.mockResolvedValue(inboxPage);
    api.markPersonalAgentNotificationRead.mockRejectedValueOnce({status});
    const {bell,onTask}=mount();
    fireEvent.click(bell);
    const action=await screen.findByText('personalUpdateViewTask');
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[],total:0,unread:0});
    await act(async()=>{fireEvent.click(action);});
    expect(screen.queryByText(inboxNotice.title)).toBeNull();
    expect(Boolean(screen.queryByText(input.title))).toBe(status===404);
    expect(Boolean(screen.queryByText('personalAgentSignInHint'))).toBe(status===401);
    expect(onTask).not.toHaveBeenCalled();
  });

  it('returns to the bell after opening the full task from a notification', async({onTestFinished})=>{
    // Keep both focus scopes mounted through the handoff. Only skip the animation frames.
    const previous=MotionGlobalConfig.skipAnimations;
    MotionGlobalConfig.skipAnimations=true;
    onTestFinished(()=>{MotionGlobalConfig.skipAnimations=previous;});
    const notice={id:'earlier',roomId:'main',title:'Earlier update',body:'Done',createdAt:time};
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],unread:1,total:1});
    let reply!: ()=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{
      reply=()=>resolve({notification:{...notice,readAt:time}});
    }));
    function InboxWithTask(){
      const [id,setId]=useState<string>();
      return <>
        <PersonalAgentInbox clientId="owner" onChange={vi.fn()} onTask={setId} showError={vi.fn()}/>
        {id && <PersonalAgentTaskDetailView clientId="owner" roomId={id} isOpen onClose={()=>setId(undefined)} onSubmit={vi.fn()}/>}
      </>;
    }
    render(<InboxWithTask/>);
    const bell=screen.getByRole('button',{name:'personalUpdates'});
    bell.focus();
    fireEvent.click(bell);
    const trigger=await screen.findByRole('button',{name:'personalUpdateViewTask'});
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement === screen.getByRole('dialog')).toBe(true);
    await act(async()=>reply());
    await screen.findByText('Main chat');
    await waitFor(()=>expect(screen.queryByText(notice.title)).toBeNull());
    expect(screen.getAllByLabelText('personalTaskAnswer')).toHaveLength(2);
    fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    await waitFor(()=>expect(document.activeElement === bell).toBe(true));
  });

  it.each(['stay','touch','focus','answer','dismiss'])('limits a delayed notification receipt to the current choice (%s)', async choice=>{
    const notice={id:'earlier',roomId:'older-room',title:'Earlier update',body:'Done',createdAt:time};
    let reply!: (value: unknown)=>void;
    api.markPersonalAgentNotificationRead.mockReturnValueOnce(new Promise(resolve=>{reply=resolve;}));
    api.readPersonalAgentNotifications.mockResolvedValue({notifications:[notice],unread:1,total:1});
    api.readPersonalAgentPending.mockResolvedValue(list(input));
    const onTask=vi.fn();
    render(<PersonalAgentInbox clientId="owner"
      onChange={vi.fn()} onTask={onTask} showError={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:'personalUpdates'}));
    const trigger=await screen.findByRole('button',{name:'personalUpdateViewTask'});
    const question=screen.getByTestId('personal-pending-item');
    // A touch press need not transfer focus to the pressed button.
    if(choice==='touch')question.focus();
    else trigger.focus();
    fireEvent.click(trigger);
    if(choice==='dismiss')fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    if(choice==='focus'||choice==='answer')question.focus();
    if(choice==='answer'){
      fireEvent.click(await screen.findByText(input.title));
      fireEvent.change(await screen.findByLabelText('personalTaskAnswer'),{target:{value:'Unsent city'}});
    }
    await act(async()=>{reply({notification:{...notice,readAt:time}});});
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledTimes(1);
    if(choice==='stay'||choice==='touch')expect(onTask).toHaveBeenCalledWith('older-room');
    else {
      expect(onTask).not.toHaveBeenCalled();
      if(choice==='focus')expect(document.activeElement === question).toBe(true);
      if(choice==='answer')expect(screen.getByDisplayValue('Unsent city')).toBeTruthy();
    }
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
