import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import type { PersonalGoogleAction } from '../utils/personalAgent';
import { signalPersonalAgentUpdate } from '../utils/personalAgentUpdates';

const {request,read}=vi.hoisted(()=>({request:vi.fn(),read:vi.fn()}));
vi.mock('../utils/personalAgent', () => ({personalGoogleRequest: request, readPersonalAgentAction:read}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t:(key:string) => key})}));
beforeEach(()=>{vi.resetAllMocks();localStorage.setItem('clientId','owner');});
afterEach(()=>{cleanup();vi.useRealTimers();localStorage.clear();});

it('names the destructive calendar action and shows the original event once before approval', async () => {
  const action: PersonalGoogleAction = {
    kind:'calendar.delete', id:'review', account:'owner@example.org', status:'awaiting_review',
    title:'Delete Standup', data:{title:'Standup',eventId:'event',calendarId:'primary'},
    createdAt:'2026-12-20T12:00:00Z', updatedAt:'2026-12-20T12:01:00Z',
    expiresAt:new Date(Date.now()+60000).toISOString(),
    target:{id:'event',calendarId:'primary',title:'Standup',start:'2026-12-30T15:00:00Z',
      end:'2026-12-30T15:30:00Z',timeZone:'America/New_York',allDay:false,location:'',description:'',attendees:[]},
  };
  request.mockResolvedValue({action:{...action,status:'succeeded'}});
  render(<PersonalAgentGoogleReview clientId="owner" action={action} onClose={vi.fn()} onDone={vi.fn()}/>);
  expect(screen.getByText('personalGoogleDeleteEvent')).toBeTruthy();
  expect(screen.getByText(action.target!.title)).toBeTruthy();
  expect(screen.getByText(/owner@example.org/)).toBeTruthy();
  expect(screen.getByText(/2026-12-30T15:00:00Z/)).toBeTruthy();
  expect(screen.queryByText('personalGoogleConfirm')).toBeNull();
  expect(screen.queryByText('personalGoogleStart')).toBeNull();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'confirmDelete'}));
  await screen.findByText('personalGoogleAction_succeeded');
  expect(screen.queryByText('personalGoogleReviewDescription')).toBeNull();
  expect(request).toHaveBeenCalledExactlyOnceWith('owner','/actions/review/decide','POST',{expectedUpdatedAt:action.updatedAt,decision:'approve'});
});

const email=(status='awaiting_review'): PersonalGoogleAction=>({
  kind:'email.send',id:'message',account:'owner@example.org',status,title:'Weekly report',
  data:{to:['test@example.org'],subject:'Notes',body:'Report body'},createdAt:'2026-12-28T00:00:00Z',
  updatedAt:'2026-12-28T00:01:00Z',expiresAt:new Date(Date.now()+60000).toISOString(),
});
const receipt={...email('succeeded'),result:'Sent · receipt-123'};
const callbacks=()=>({clientId:'owner',onClose:vi.fn(),onDone:vi.fn(),onEdit:vi.fn()});
const conflict=()=>Object.assign(new Error('Stale approval'),{status:409});
const send=()=>screen.getByRole('button',{name:'personalGoogleSend'});

it.each(['signal','focus','timer'])('checks a previously unknown result on %s, then stops once confirmed',async source=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout','setInterval','clearInterval']});
  const props=callbacks();
  const unknown={...email('outcome_unknown'),error:'Check Google first'};
  read.mockResolvedValueOnce({action:unknown}).mockResolvedValue({action:receipt});
  await act(async()=>{render(<PersonalAgentGoogleReview {...props} actionId={unknown.id}/>);});
  expect(screen.getByText('Check Google first')).toBeTruthy();
  await act(async()=>{
    if(source==='signal'){signalPersonalAgentUpdate('owner');vi.advanceTimersByTime(130);}
    else if(source==='focus')fireEvent.focus(window);
    else vi.advanceTimersByTime(15000);
  });
  expect(screen.getByText(receipt.result)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async()=>{signalPersonalAgentUpdate('owner');vi.advanceTimersByTime(30000);fireEvent.focus(window);});
  expect(read).toHaveBeenCalledTimes(2);
  expect(request).not.toHaveBeenCalled();
  expect(props.onDone).not.toHaveBeenCalled();
  expect(props.onEdit).not.toHaveBeenCalled();
});

it('does not repeatedly replace a read that takes longer than the polling interval',async()=>{
  vi.useFakeTimers({toFake:['setInterval','clearInterval']});
  let finish!:(value:{action:PersonalGoogleAction})=>void;
  read.mockReturnValueOnce(new Promise(done=>{finish=done;}));
  render(<PersonalAgentGoogleReview {...callbacks()} action={email('executing')}/>);
  await act(async()=>{vi.advanceTimersByTime(45000);});
  expect(read).toHaveBeenCalledTimes(1);
  await act(async()=>finish({action:receipt}));
  expect(screen.getByText(receipt.result)).toBeTruthy();
});

it('shows the actual error after a failed decision and never replays the edit',async()=>{
  const props=callbacks();
  request.mockRejectedValue(conflict());
  read.mockResolvedValue({action:{...email('failed'),error:'Calendar conflict'}});
  render(<PersonalAgentGoogleReview {...props} action={email()}/>);
  fireEvent.click(screen.getByRole('button',{name:'edit'}));
  await screen.findByText('personalGoogleAction_failed');
  expect(screen.getByRole('alert').textContent).toBe('Calendar conflict');
  expect(request).toHaveBeenCalledTimes(1);
  expect(props.onDone).not.toHaveBeenCalled();
  expect(props.onEdit).not.toHaveBeenCalled();
});

it('keeps a long review in place while unchanged and brings a new receipt into view',async()=>{
  vi.useFakeTimers({toFake:['setInterval','clearInterval']});
  const proposal=email();
  read.mockResolvedValueOnce({action:proposal}).mockResolvedValue({action:receipt});
  render(<PersonalAgentGoogleReview {...callbacks()} action={proposal}/>);
  const body=screen.getByText(/owner@example.org/).parentElement!;
  body.scrollTop=600;
  await act(async()=>{vi.advanceTimersByTime(15000);});
  expect(body.scrollTop).toBe(600);
  await act(async()=>{vi.advanceTimersByTime(15000);});
  expect(screen.getByText(receipt.result).parentElement!.scrollTop).toBe(0);
});

it('rechecks a conflict after a failed read and requires an explicit decision on the latest version',async()=>{
  const latest={...email(),updatedAt:'2026-12-28T00:02:00Z',data:{subject:'Revised'}};
  read.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({action:latest});
  request.mockRejectedValueOnce(conflict()).mockResolvedValue({action:receipt});
  const props=callbacks();
  render(<PersonalAgentGoogleReview {...props} action={email()}/>);
  act(()=>send().focus());
  fireEvent.click(send());
  const retry=await screen.findByRole('button',{name:'retry'});
  expect(screen.queryByRole('button',{name:'personalGoogleSend'})).toBeNull();
  act(()=>retry.focus());
  fireEvent.click(retry);
  await screen.findByText('Revised');
  expect(screen.getByRole('alert').textContent).toBe('personalGoogleReviewChanged');
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  fireEvent.click(send());
  await screen.findByText(receipt.result);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(request).toHaveBeenLastCalledWith('owner','/actions/message/decide','POST',{decision:'approve',expectedUpdatedAt:latest.updatedAt});
  expect(props.onDone).toHaveBeenCalledTimes(1);
});

it('ignores a late decision after switching to a different review',async()=>{
  const props=callbacks();
  let finish!:(value:{action:PersonalGoogleAction})=>void;
  request.mockReturnValueOnce(new Promise(done=>{finish=done;}));
  const view=render(<PersonalAgentGoogleReview {...props} action={email()}/>);
  fireEvent.click(screen.getByRole('button',{name:'edit'}));
  view.rerender(<PersonalAgentGoogleReview {...props} action={{...email(),id:'other',data:{subject:'New proposal'}}}/>);
  await act(async()=>finish({action:email('denied')}));
  expect(screen.getByText('New proposal')).toBeTruthy();
  expect(props.onDone).not.toHaveBeenCalled();
  expect(props.onEdit).not.toHaveBeenCalled();
});
