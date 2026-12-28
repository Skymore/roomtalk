import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonalAgentCalendar } from './PersonalAgentCalendar';

const request = vi.hoisted(() => vi.fn());
vi.mock('../utils/personalAgent', () => ({personalGoogleRequest:request}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t:(key:string)=>key,i18n:{language:'en'}})}));
vi.mock('./PersonalAgentGoogleReview', () => ({PersonalAgentGoogleReview:()=>null}));
afterEach(cleanup);

it('marks the selected calendar and date range, and keeps shared calendars read only', async () => {
  request.mockImplementation(async (_owner,path)=>path==='/calendars' ? {calendars:[
    {id:'primary',name:'Personal',timeZone:'UTC',accessRole:'owner'},
    {id:'team',name:'Shared',timeZone:'UTC',accessRole:'reader'},
  ]} : {events:[{title:'Holiday',id:'day',calendarId:'team',allDay:true,start:'2026-12-28',end:'2026-12-29',timeZone:'UTC',attendees:[]}]});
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
