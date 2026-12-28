import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentTaskFiles} from './PersonalAgentTaskFiles';

vi.mock('@iconify/react', () => ({Icon: () => null}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key, i18n:{language:'en'}})}));
afterEach(() => {cleanup(); vi.unstubAllGlobals();});

const file = (index: number) => ({
  id: String(index), name: index + '.pdf', pageCount: 1, fields: [], source: 'upload', byteSize: 60,
  createdAt: new Date(index * 1000).toISOString(),
});
function task(latest: number, total = latest, newestFileOnly = false) {
  const files = Array.from({length: Math.min(100, total)}, (_, i) => file(latest - i));
  const detail: PersonalAgentTaskDetail = {
    room: {id: 'this/room', name: 'Task', creatorId: 'owner', createdAt: file(1).createdAt},
    files, fileTotal: total, turns: [], messages: [], hasMore: false, requests: [], actions: [], canRetry: false,
  };
  return <PersonalAgentTaskFiles detail={detail} clientId="owner" newestFileOnly={newestFileOnly}/>;
}
const ids = () => screen.queryAllByTestId('personal-file-thread-card').map(card => card.querySelector('h3')?.textContent);

describe('task files', () => {
  it('starts with the embedded page and preserves its displaced last item across a concurrent upload', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({files: [file(2), file(1)], total: 102}));
    vi.stubGlobal('fetch', fetch);
    const {rerender} = render(task(101));
    expect(ids()).toHaveLength(100);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('loadMore'));
    rerender(task(102));
    await waitFor(() => expect(ids()).toHaveLength(102));
    expect(new URL(fetch.mock.calls[0][0], location.href).pathname).toMatch(/\/files$/);
    expect(Object.fromEntries(new URL(fetch.mock.calls[0][0], location.href).searchParams))
      .toEqual({roomId: 'this/room', limit: '50', offset: '100'});
    expect(ids()).toEqual(Array.from({length: 102}, (_, i) => String(102 - i)));
    expect(screen.queryByText('loadMore')).toBeNull();
    rerender(task(201, 1));
    expect(ids()).toEqual(['201']);
  });

  it('reads the tail again when an existing older PDF is attached below an unchanged first page', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({files: [file(1)], total: 101}))
      .mockResolvedValueOnce(Response.json({files: [file(2), file(1)], total: 102}));
    vi.stubGlobal('fetch',fetch);
    const {rerender} = render(task(102, 101));
    fireEvent.click(screen.getByText('loadMore'));
    await waitFor(() => expect(ids()).toHaveLength(101));
    rerender(task(102, 102));
    fireEvent.click(screen.getByText('loadMore'));
    await waitFor(() => expect(ids()).toHaveLength(102));
    expect(fetch.mock.calls.map(([url])=>new URL(url,location.href).searchParams.get('offset'))).toEqual(['100','100']);
    expect(ids().slice(-3)).toEqual(['3','2','1']);
  });

  it('retries network errors and drops file details if access was revoked', async () => {
    vi.stubGlobal('fetch',vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('',{status: 403})));
    render(task(101));
    fireEvent.click(screen.getByText('loadMore'));
    fireEvent.click(await screen.findByText('retry'));
    await waitFor(() => expect(ids()).toEqual([]));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('loadMore')).toBeNull();
  });

  it('keeps the delegated receipt restricted to its latest file', () => {
    render(task(101, 101, true));
    expect(ids()).toEqual(['101']);
    expect(screen.queryByText('loadMore')).toBeNull();
  });

  it('lets the user retry a failed preview, then hides stale fields when the file is gone', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({files: [], total: 0}));
    vi.stubGlobal('fetch',fetch);
    render(task(1));
    fireEvent.click(screen.getByTestId('personal-file-thread-card'));
    await screen.findByText('offline');
    fireEvent.click(screen.getByTestId('personal-file-thread-card'));
    await screen.findByText('personalPendingUnavailable');
    expect(ids()).toHaveLength(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
