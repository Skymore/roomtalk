import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonalAgentActivity } from './PersonalAgentActivity';
import { signalPersonalAgentUpdate } from '../utils/personalAgentUpdates';

const request = vi.hoisted(() => vi.fn());
vi.mock('../utils/personalAgent', () => ({ personalGoogleRequest: request }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./PersonalAgentGoogleReview', () => ({
  PersonalAgentGoogleReview: ({onClose}: {onClose: () => void}) => <button onClick={onClose}>Close</button>,
}));

const date = '2026-12-25T10:15:00Z';
const pending = { id:'review', kind:'email.send', title:'Invitation', createdAt:date, status:'awaiting_review' };
const sent = { ...pending, status:'succeeded' };
const entry = { id:'event', title:'Earlier', detail:'Saved receipt', status:'succeeded', date };
const view = (id = 'owner') => <PersonalAgentActivity clientId={id} rooms={[]} onTask={vi.fn()}/>;
const calls = (path: string) => request.mock.calls.filter(([,endpoint]) => endpoint === path).length;

beforeEach(() => {
  localStorage.setItem('clientId','owner');
  request.mockReset();
});
afterEach(() => { cleanup(); localStorage.clear(); });

it('shows the current review and handles account updates even while the timeline is stalled', async () => {
  let release!: () => void;
  const slow = new Promise(resolve => { release = () => resolve({activity:[entry]}); });
  let current = pending;
  request.mockImplementation((_id,path) => path === '/actions' ? Promise.resolve({actions:[current]}) : slow);
  render(view());
  const filter = await screen.findByRole('button',{name:/personalGoogleNeedsReview/});
  fireEvent.click(filter);
  fireEvent.click(screen.getByText(pending.title));
  current = sent;
  signalPersonalAgentUpdate('owner');
  await screen.findByText('personalWorkspaceReviewEmpty');
  expect(screen.getByText('Close')).toBeTruthy();
  expect(screen.queryByText(pending.title)).toBeNull();
  fireEvent.click(screen.getByText('Close'));
  await waitFor(() => expect(document.activeElement).toBe(filter));
  await act(async () => release());
  fireEvent.click(screen.getByText('personalGoogleAllActivity'));
  expect(screen.getByRole('button',{name:/Invitation.*personalGoogleAction_succeeded/})).toBeTruthy();
  expect(screen.getByText(entry.detail)).toBeTruthy();
  expect(request.mock.calls.every(([,path]) => ['/actions','/activity'].includes(path))).toBe(true);
});

it.each(['/actions','/activity'])('retains successful data and retries only the failing %s request', async path => {
  const failed = path === '/actions' ? 'personalGoogleActionsFailed' : 'personalGoogleTimelineFailed';
  const other = path === '/actions' ? '/activity' : '/actions';
  let failing = false;
  request.mockImplementation(async (_id,endpoint) => {
    if (failing && endpoint === path) throw Error('offline');
    return endpoint === '/actions' ? {actions:[pending]} : {activity:[entry]};
  });
  render(view());
  await screen.findByText(pending.title);
  await screen.findByText(entry.detail);
  failing = true;
  signalPersonalAgentUpdate('owner');
  await screen.findByText(failed);
  expect(screen.getByText(pending.title)).toBeTruthy();
  expect(screen.getByText(entry.detail)).toBeTruthy();
  const prior = calls(other);
  failing = false;
  fireEvent.click(screen.getByRole('button',{name:/retry/}));
  await waitFor(() => expect(screen.queryByText(failed)).toBeNull());
  expect(calls(other)).toBe(prior);
  expect(calls(path)).toBe(3);
});

it('keeps a timeline visible on a failed first list read without claiming there are no reviews', async () => {
  request.mockImplementation(async (_id,path) => {
    if (path === '/actions') throw Error('offline');
    return {activity:[entry]};
  });
  render(view());
  await screen.findByText(entry.detail);
  expect(screen.getByRole('alert').textContent).toContain('personalGoogleActionsFailed');
  expect(screen.queryByText('personalWorkspaceTimelineEmpty')).toBeNull();
  expect(screen.queryByText('personalWorkspaceReviewEmpty')).toBeNull();
});

it('lets a slow receipt list finish while continuing to poll the timeline', async () => {
  vi.useFakeTimers();
  try {
    let release!: () => void;
    const slow = new Promise(resolve => { release = () => resolve({actions:[pending]}); });
    request.mockImplementation((_id,path) => path === '/actions' ? slow : Promise.resolve({activity:[]}));
    render(view());
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(calls('/actions')).toBe(1);
    expect(calls('/activity')).toBe(3);
    await act(async () => release());
    expect(screen.getByText(pending.title)).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it('ignores an old account response and removes empty filters when both lists are empty', async () => {
  let release!: () => void;
  const slow = new Promise(resolve => { release = () => resolve({actions:[pending]}); });
  request.mockImplementation(async (id,path) => {
    if (id === 'owner') return path === '/actions' ? slow : {activity:[entry]};
    return path === '/actions' ? {actions:[]} : {activity:[]};
  });
  const surface = render(view());
  await screen.findByText(entry.detail);
  localStorage.setItem('clientId','other');
  surface.rerender(view('other'));
  expect(screen.queryByText(entry.detail)).toBeNull();
  await act(async () => release());
  expect(screen.queryByText(pending.title)).toBeNull();
  expect(screen.queryByText('personalGoogleAllActivity')).toBeNull();
  expect(screen.queryByText('personalTaskFilter_all')).toBeNull();
  expect(screen.getByText('personalTaskActivityEmpty')).toBeTruthy();
});
