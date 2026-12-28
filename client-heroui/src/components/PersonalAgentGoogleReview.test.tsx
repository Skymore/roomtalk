import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import type { PersonalGoogleAction } from '../utils/personalAgent';

const request = vi.hoisted(() => vi.fn());
vi.mock('../utils/personalAgent', () => ({personalGoogleRequest: request}));
vi.mock('../utils/personalAgentUpdates', () => ({subscribePersonalAgentUpdates: () => () => {}}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t:(key:string) => key})}));
afterEach(cleanup);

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
