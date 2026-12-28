import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentMemory } from './PersonalAgentMemory';
import type { PersonalAgentMemory as Memory } from '../utils/personalAgent';
import type { Room } from '../utils/types';

const getRoomById = vi.hoisted(() => vi.fn());
vi.mock('../utils/socket', () => ({ getRoomById }));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const clientId = 'owner', now = '2026-12-28T12:00:00Z';
const room: Room = { id: 'main', name: 'My conversation', personalAgentOwnerId: clientId, creatorId: clientId, createdAt: now };
const entry: Memory = {
  id: 'home', clientId, kind: 'fact', title: '我住在上海', content: '我住在上海',
  source: 'Added by you', createdAt: now, updatedAt: now,
};
const props = () => ({ clientId, rooms: [room], onRoomSelect: vi.fn(), showSuccess: vi.fn(), showError: vi.fn() });
const page = (memories: Memory[], total = memories.length) => Response.json({ memories, total });
const request = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
const params = (index: number) => new URL(request.mock.calls[index][0], 'http://test.invalid').searchParams;
const body = (index: number) => JSON.parse(String(request.mock.calls[index][1].body));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
const correct = async (content: string) => {
  fireEvent.click(await screen.findByRole('button', {name: 'edit'}));
  fill('personalAgentMemory', content);
  click('personalMemorySaveCorrection');
};

beforeEach(() => {
  localStorage.setItem('clientId', clientId);
  getRoomById.mockReset();
  request.mockReset();
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('PersonalAgentMemory', () => {
  it('replaces the generated first-line title when correcting a newly remembered fact', async () => {
    const corrected = '我住在杭州\n周末去西湖';
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(Response.json({memory: entry}))
      .mockResolvedValueOnce(Response.json({memory: {...entry, title: '我住在杭州', content: corrected}}));
    render(<PersonalAgentMemory {...props()}/>);
    await waitFor(() => expect(screen.queryByText('personalAgentLoading')).toBeNull());
    fill('personalMemoryRememberAboutMe', entry.content);
    click('personalMemoryRemember');
    await correct(corrected);
    expect(body(1)).toMatchObject({title: entry.title, content: entry.content});
    expect(body(2)).toMatchObject({title: '我住在杭州', content: corrected, expectedUpdatedAt: now});
    await waitFor(() => expect(screen.queryByText('我住在上海')).toBeNull());
  });

  it('compares a conflicted draft with the latest version without overwriting it', async () => {
    const latest = {...entry, title: '居住地', content: '我住在深圳', updatedAt: '2026-12-28T13:00:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(Response.json({error:'Conflict'}, {status:409}))
      .mockResolvedValueOnce(page([latest])).mockResolvedValueOnce(Response.json({success:true}));
    render(<PersonalAgentMemory {...props()}/>);
    await correct('我住在杭州');
    await screen.findByText(latest.content);
    expect(screen.getByRole('alert').textContent).toContain('personalEditConflict');
    expect(screen.getByDisplayValue('我住在杭州')).toBeTruthy();
    expect(params(2).get('id')).toBe(entry.id);
    expect(request).toHaveBeenCalledTimes(3);
    click('cancel');
    expect(screen.getByText(latest.content)).toBeTruthy();
    click('personalMemoryForget');
    await waitFor(() => expect(screen.queryByTestId('personal-memory-entry')).toBeNull());
    expect(body(3).expectedUpdatedAt).toBe(latest.updatedAt);
  });

  it('keeps the draft editable if a title is duplicated but the source revision is unchanged', async () => {
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(Response.json({error:'Duplicate title'}, {status:409}))
      .mockResolvedValueOnce(page([entry]));
    render(<PersonalAgentMemory {...props()}/>);
    await correct('Updated title');
    await screen.findByText('Duplicate title');
    expect(screen.queryByText('personalEditConflict')).toBeNull();
    expect((screen.getByDisplayValue('Updated title') as HTMLTextAreaElement).readOnly).toBe(false);
  });

  it('pages the current query, ignores stale searches and restores the library after clearing', async () => {
    let finish!: (result: Response) => void;
    const first = Array.from({length:50}, (_, i) => ({...entry, id: String(i), content: 'Travel ' + i}));
    request.mockResolvedValueOnce(page([])).mockReturnValueOnce(new Promise(resolve => {finish = resolve;}))
      .mockResolvedValueOnce(page(first, 51)).mockResolvedValueOnce(page([{...entry, id:'50', content:'Travel 50'}], 51))
      .mockResolvedValueOnce(page([entry]));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText('personalMemoryEmpty');
    fill('personalMemorySearch','old');
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    fill('personalMemorySearch','Travel');
    await screen.findByText('Travel 0');
    await act(async () => finish(page([])));
    click('loadMore');
    await screen.findByText('Travel 50');
    expect(params(3).get('query')).toBe('Travel');
    expect(params(3).get('offset')).toBe('50');
    expect(screen.getAllByTestId('personal-memory-entry')).toHaveLength(51);
    click('personalMemoryClearSearch');
    await screen.findByText(entry.content);
    expect(params(4).has('query')).toBe(false);
    expect(screen.queryByText('Travel 50')).toBeNull();
  });

  it('stops at the server total even when a new memory shifted the last row onto both pages', async () => {
    const next = {...entry, id:'next', content:'Another fact'};
    request.mockResolvedValueOnce(page([entry], 2)).mockResolvedValueOnce(page([entry, next], 3));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'loadMore'}));
    await screen.findByText(next.content);
    expect(screen.getAllByTestId('personal-memory-entry')).toHaveLength(2);
    expect(screen.queryByRole('button',{name:'loadMore'})).toBeNull();
  });

  it('retains a draft for copying if another device deleted the memory', async () => {
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(Response.json({error:'Conflict'}, {status:409}))
      .mockResolvedValueOnce(page([]));
    render(<PersonalAgentMemory {...props()}/>);
    await correct('New draft');
    await screen.findByText('personalPendingUnavailable');
    expect(screen.getByDisplayValue('New draft')).toBeTruthy();
    expect(screen.queryByText('personalMemorySaveCorrection')).toBeNull();
    click('cancel');
    expect(screen.queryByTestId('personal-memory-entry')).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('shows sources with their recorded times after editing and checks archive access before navigating', async () => {
    const callbacks = props();
    const archived = {...room, personalAgentArchivedAt:now};
    const foreign = {...room, id:'other', name:'Private name', personalAgentOwnerId:'someone-else'};
    const recordedAt = '2026-10-01T12:00:00Z';
    const provenance = [
      {label:'From conversation', roomId:room.id, recordedAt},
      {label:foreign.name, roomId:foreign.id, recordedAt},
      {label:'Edited by you', recordedAt:now},
    ];
    request.mockResolvedValueOnce(page([{...entry, provenance}]));
    getRoomById.mockResolvedValueOnce(archived);
    render(<PersonalAgentMemory {...callbacks} rooms={[archived, foreign]}/>);
    await screen.findByText(room.name);
    expect(screen.queryByText(foreign.name)).toBeNull();
    expect(screen.getByText('personalAgentArchivedChats')).toBeTruthy();
    expect(screen.getByText('personalMemorySourceUnavailable')).toBeTruthy();
    expect(Array.from(document.querySelectorAll('time')).map(time => time.dateTime)).toEqual([recordedAt, recordedAt, now]);
    click('personalMemoryOpenSource');
    await waitFor(() => expect(callbacks.onRoomSelect).toHaveBeenCalledWith(archived));
    expect(getRoomById).toHaveBeenCalledWith(room.id);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([null, {...room, creatorId:'other'}, {...room, personalAgentOwnerId:'other'}])(
    'does not open a deleted or reassigned room (%o)', async latest => {
      const callbacks = props();
      request.mockResolvedValueOnce(page([{...entry, sourceRoomId:room.id}]));
      getRoomById.mockResolvedValueOnce(latest);
      render(<PersonalAgentMemory {...callbacks}/>);
      fireEvent.click(await screen.findByRole('button', {name:'personalMemoryOpenSource'}));
      await screen.findByText('personalMemorySourceUnavailable');
      expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
    },
  );

  it.each(['unmount','switch account'])('drops a late lookup on %s', async mode => {
    let finish!: (room:Room) => void;
    const callbacks = props();
    request.mockResolvedValueOnce(page([{...entry, sourceRoomId:room.id}])).mockResolvedValueOnce(page([]));
    getRoomById.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
    const view = render(<PersonalAgentMemory {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button', {name:'personalMemoryOpenSource'}));
    if (mode === 'unmount') view.unmount();
    else {
      localStorage.setItem('clientId','new');
      view.rerender(<PersonalAgentMemory {...callbacks} clientId="new" rooms={[]}/>);
    }
    await act(async () => finish(room));
    expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
    expect(screen.queryByText(entry.content)).toBeNull();
  });
});
