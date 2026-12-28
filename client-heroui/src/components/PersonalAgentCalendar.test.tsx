import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonalAgentCalendar } from './PersonalAgentCalendar';

const request = vi.hoisted(() => vi.fn());
vi.mock('../utils/personalAgent', () => ({personalGoogleRequest:request}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t:(key:string)=>key,i18n:{language:'en'}})}));
vi.mock('./PersonalAgentGoogleReview', () => ({PersonalAgentGoogleReview:()=>null}));
const source = {connectionId:'a',account:'owner@example.com'};
const calendar = {id:'team',name:'Team',accessRole:'writer',timeZone:'UTC'};
const meeting = {title:'Team meeting',id:'event',calendarId:'team',allDay:true,start:'2026-12-28',
  end:'2026-12-29',timeZone:'UTC',attendees:[],location:'Home',description:'Agenda'};
const posted = () => request.mock.calls.filter(([,path])=>path==='/actions').map(call=>call[3]);
afterEach(()=>{cleanup();request.mockReset();localStorage.clear();});

it('marks the selected calendar and date range, and keeps shared calendars read only', async () => {
  request.mockImplementation(async (_owner,path)=>path==='/calendars' ? {...source,calendars:[
    {id:'primary',name:'Personal',timeZone:'UTC',accessRole:'owner'},
    {id:'team',name:'Shared',timeZone:'UTC',accessRole:'reader'},
  ]} : {...source,events:[{title:'Holiday',id:'day',calendarId:'team',allDay:true,start:'2026-12-28',end:'2026-12-29',timeZone:'UTC',attendees:[]}]});
  render(<PersonalAgentCalendar clientId="owner"/>);
  await screen.findByRole('button',{name:'Personal',pressed:true});
  const create=screen.getByRole('button',{name:'personalGoogleNewEvent'});
  expect(create).toHaveProperty('disabled',false);
  fireEvent.click(screen.getByRole('button',{name:/Shared.*personalGoogleReadOnly/}));
  expect(create).toHaveProperty('disabled',true);
  expect(screen.getByRole('button',{name:/Shared/,pressed:true})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'personalGoogleUpcoming'}));
  await screen.findByText('Dec 28');
  expect(screen.getByRole('button',{name:'personalGoogleUpcoming',pressed:true})).toBeTruthy();
  expect(request.mock.calls.every(call=>call.length===2)).toBe(true);
});

it('discards events from a new connection even when the same email owns the same calendar', async () => {
  request.mockImplementation(async (_,path)=>path==='/calendars' ? {...source,calendars:[calendar]}
    : {...source,connectionId:'new',events:[meeting]});
  render(<PersonalAgentCalendar clientId="owner"/>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
  expect(screen.queryByText(meeting.title)).toBeNull();
  expect(screen.getByRole('button',{name:'personalGoogleNewEvent'})).toHaveProperty('disabled',true);
  expect(posted()).toEqual([]);
});

it.each(['/calendars','/calendar/events'])('clears switched calendars on a read conflict at %s and uses the refreshed connection',async endpoint=>{
  let current='first';
  request.mockImplementation(async (_,path)=>{
    if(current==='first' && path.startsWith(endpoint))throw Object.assign(new Error('Connection switched'),{status:409});
    return {...source,connectionId:current,...(path==='/calendars'?{calendars:[calendar]}:{events:[meeting]})};
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
  expect(screen.queryByText(calendar.name)).toBeNull();
  expect(screen.getByRole('button',{name:'personalGoogleNewEvent'})).toHaveProperty('disabled',true);
  current='second';
  fireEvent.click(screen.getByRole('button',{name:'refresh'}));
  await screen.findByText(meeting.title);
  const reads=request.mock.calls.map(([,path])=>path).filter(path=>path.startsWith('/calendar/events'));
  expect(reads.map(path=>new URLSearchParams(path.split('?')[1]).get('expectedConnectionId'))).toEqual(
    endpoint==='/calendars'?['second']:['first','second']);
  expect(posted()).toHaveLength(0);
});

it('keeps edits while an event read discovers a disconnect',async()=>{
  let reject!:(error:Error)=>void;
  const pending = new Promise((_,fail)=>{reject=fail;});
  request.mockImplementation(async (_,path)=>{
    if(path==='/calendars')return {...source,calendars:[calendar]};
    if(path==='/google')return {...source,connected:true};
    return pending;
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  await screen.findByText(calendar.name);
  fireEvent.click(screen.getByRole('button',{name:'personalGoogleNewEvent'}));
  const dialog=within(await screen.findByRole('dialog'));
  const title=dialog.getByLabelText('personalGoogleTitle');
  fireEvent.change(title,{target:{value:'Local plan'}});
  await act(async()=>reject(Object.assign(new Error('Disconnected'),{status:409})));
  expect(await dialog.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
  expect(title).toHaveProperty('value','Local plan');
  expect(dialog.getByRole('button',{name:'personalGoogleReviewEvent'})).toHaveProperty('disabled',true);
  expect(posted()).toHaveLength(0);
});

it('clears the previous calendar while switching and ignores a late event response', async () => {
  let finish!: (value:unknown)=>void;
  const pending = new Promise(resolve=>{finish=resolve;});
  const second = {...calendar,id:'holiday',name:'Holidays',accessRole:'reader'};
  let delayed = false;
  request.mockImplementation(async (_,path)=>{
    if (path==='/calendars') return {...source,calendars:[calendar,second]};
    if (path.includes('calendarId=holiday')) return pending;
    return {...source,events:[{...meeting,title:delayed?'Meeting rescheduled':meeting.title}]};
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  await screen.findByText(meeting.title);
  fireEvent.click(screen.getByRole('button',{name:/Holidays/}));
  expect(screen.queryByText(meeting.title)).toBeNull();
  await waitFor(()=>expect(request.mock.calls.some(([,path])=>path.includes('calendarId=holiday'))).toBe(true));
  delayed=true;
  fireEvent.click(screen.getByRole('button',{name:'Team'}));
  await screen.findByText('Meeting rescheduled');
  await act(async()=>finish({...source,events:[{...meeting,title:'Holiday',calendarId:'holiday'}]}));
  expect(screen.queryByText('Holiday')).toBeNull();
  expect(screen.getByText('Meeting rescheduled')).toBeTruthy();
});

it('keeps edits visible and locks both decisions after a same-address reconnect', async () => {
  localStorage.setItem('clientId','owner');
  let current = 'a';
  request.mockImplementation(async (_,path)=>{
    if (path==='/calendars') return {...source,calendars:[calendar]};
    if (path==='/google') return {...source,connected:true,connectionId:current};
    return {...source,events:[meeting]};
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  fireEvent.click(await screen.findByText(meeting.title));
  const dialog = within(await screen.findByRole('dialog'));
  const review = dialog.getByRole('button',{name:'personalGoogleReviewEvent'});
  const remove = dialog.getByRole('button',{name:'delete'});
  await waitFor(()=>expect(review).toHaveProperty('disabled',false));
  expect(remove).toHaveProperty('disabled',false);
  expect(dialog.getByText(source.account)).toBeTruthy();
  fireEvent.change(dialog.getByDisplayValue(meeting.title),{target:{value:'Private edits'}});
  current='b';
  act(()=>{window.dispatchEvent(new Event('focus'));});
  await waitFor(()=>expect(dialog.getByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged'));
  expect(review).toHaveProperty('disabled',true);
  expect(remove).toHaveProperty('disabled',true);
  expect(dialog.getByDisplayValue('Private edits')).toBeTruthy();
  expect(posted()).toEqual([]);
});

it.each([
  ['create','personalGoogleReviewEvent'], ['update','personalGoogleReviewEvent'], ['delete','delete'],
])('pins calendar.%s to the editor source and preserves it on a server conflict', async (kind,button)=>{
  request.mockImplementation(async (_,path)=>{
    if (path==='/calendars') return {...source,calendars:[calendar]};
    if (path==='/google') return {...source,connected:true};
    if (path==='/actions') throw Object.assign(new Error('409'),{status:409});
    return {...source,events:[meeting]};
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  await screen.findByText(meeting.title);
  fireEvent.click(kind==='create'?screen.getByRole('button',{name:'personalGoogleNewEvent'}):screen.getByText(meeting.title));
  const dialog=within(await screen.findByRole('dialog'));
  const confirm=dialog.getByRole('button',{name:button});
  await waitFor(()=>expect(confirm).toHaveProperty('disabled',false));
  const title=dialog.getByLabelText('personalGoogleTitle');
  fireEvent.change(title,{target:{value:'Edited'}});
  fireEvent.click(confirm);
  await waitFor(()=>expect(dialog.getByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged'));
  expect(posted()).toEqual([{kind:'calendar.'+kind,expectedConnectionId:'a',data:expect.objectContaining({
    title:'Edited',calendarId:'team',...(kind==='create'?{}:{eventId:'event'}),
  })}]);
  expect(title).toHaveProperty('value','Edited');
  expect(confirm).toHaveProperty('disabled',true);
});

it('does not replace a second editor with a late proposal after closing the first one', async () => {
  let finish!:(value:unknown)=>void;
  const pending = new Promise(resolve=>{finish=resolve;});
  request.mockImplementation(async (_,path)=>{
    if (path==='/calendars') return {...source,calendars:[calendar]};
    if (path==='/google') return {...source,connected:true};
    if (path==='/actions') return pending;
    return {...source,events:[meeting]};
  });
  render(<PersonalAgentCalendar clientId="owner"/>);
  fireEvent.click(await screen.findByText(meeting.title));
  const first = within(await screen.findByRole('dialog'));
  const review = first.getByRole('button',{name:'personalGoogleReviewEvent'});
  await waitFor(()=>expect(review).toHaveProperty('disabled',false));
  fireEvent.click(review);
  fireEvent.click(review);
  expect(posted()).toHaveLength(1);
  fireEvent.click(first.getByRole('button',{name:'Close'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'personalGoogleNewEvent'}));
  const second = within(await screen.findByRole('dialog'));
  fireEvent.change(second.getByLabelText('personalGoogleTitle'),{target:{value:'Another event'}});
  await act(async()=>finish({action:{id:'old'}}));
  expect(screen.getByDisplayValue('Another event')).toBeTruthy();
  expect(posted()).toHaveLength(1);
});
