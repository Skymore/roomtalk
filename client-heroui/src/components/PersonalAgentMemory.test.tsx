import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentMemory } from './PersonalAgentMemory';
import { signalPersonalAgentUpdate } from '../utils/personalAgentUpdates';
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
const duplicate = () => Response.json({
  code:'personal_memory_duplicate', error:'Choose a title or explicitly merge the related notes.',
  existingMemory:{...entry, id:'elsewhere', content:'Other saved content'},
}, {status:409});
const request = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
const params = (index: number) => new URL(request.mock.calls[index][0], 'http://test.invalid').searchParams;
const body = (index: number) => JSON.parse(String(request.mock.calls[index][1].body));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
const wake = () => act(async () => {fireEvent.focus(window);});
const memory = (id: number) => ({...entry, id:String(id), title:'Travel '+id, content:'Travel '+id});
const visible = () => screen.getAllByTestId('personal-memory-entry').map(row => row.querySelector('p')?.textContent);
const delayed = () => {
  let finish!: (value:Response) => void;
  const promise = new Promise<Response>(resolve => {finish=resolve;});
  return {promise, finish};
};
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
  it('submits the first line and the full itinerary only on an explicit save', async () => {
    const saving=delayed();
    const content='出差安排\n  北京 3 月 8 日\n\n  上海 3 月 10 日';
    const saved={...entry,title:'出差安排',content};
    request.mockResolvedValueOnce(page([])).mockReturnValueOnce(saving.promise).mockResolvedValueOnce(page([saved]));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText('personalMemoryEmpty');
    const input=screen.getByLabelText('personalMemoryRememberAboutMe');
    expect(input.getAttribute('placeholder')).toBeNull();
    const save=screen.getByRole('button',{name:'personalMemoryRemember'});
    expect(screen.queryByLabelText('personalMemorySearch')).toBeNull();
    fill('personalMemoryRememberAboutMe',' \n ');
    fireEvent.click(save);
    fill('personalMemoryRememberAboutMe','  '+content+'  ');
    fireEvent.keyDown(input,{key:'Enter',code:'Enter'});
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    fireEvent.click(save);
    expect(request).toHaveBeenCalledTimes(2);
    expect(body(1)).toMatchObject({title:saved.title,content});
    await act(async()=>saving.finish(Response.json({memory:saved})));
    await wake();
    expect(visible()).toEqual([content]);
    expect(screen.getByLabelText('personalMemorySearch')).toBeTruthy();
    expect(input).toBe(screen.getByRole('textbox',{name:'personalMemoryRememberAboutMe'}));
    expect(input).toBeInstanceOf(HTMLTextAreaElement);
    expect((input as HTMLTextAreaElement).maxLength).toBe(8000);
    expect((input as HTMLTextAreaElement).value).toBe('');
    click('edit');
    expect((screen.getByRole('textbox',{name:'personalAgentMemory'}) as HTMLTextAreaElement).value).toBe(content);
    expect((screen.getByRole('textbox',{name:'personalMemoryTitle'}) as HTMLInputElement).value).toBe('');
  });

  it('keeps whole characters on either side of the automatic title limit when adding and correcting', async () => {
    const title='甲'.repeat(199), content=title+'🚆车站';
    const next='乙'.repeat(198)+'𠮷';
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(Response.json({memory:{...entry,title,content}}))
      .mockResolvedValueOnce(Response.json({memory:{...entry,title:next,content:next+'野'}}));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText('personalMemoryEmpty');
    fill('personalMemoryRememberAboutMe',content);
    click('personalMemoryRemember');
    await correct(next+'野');
    expect(body(1)).toMatchObject({title,content});
    expect(body(2)).toMatchObject({title:next,content:next+'野',expectedUpdatedAt:now});
    await waitFor(()=>expect(visible()).toEqual([next+'野']));
  });

  it.each(['account','single memory'])('keeps an offline draft only until switching %s', async change => {
    const callbacks=props(),draft='Station codes\n  NYP\n  BOS';
    request.mockResolvedValueOnce(page([])).mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(page(change==='account'?[]:[entry])).mockResolvedValueOnce(page([]));
    const view=render(<PersonalAgentMemory {...callbacks}/>);
    await screen.findByText('personalMemoryEmpty');
    fill('personalMemoryRememberAboutMe',draft);
    await act(async()=>{click('personalMemoryRemember');});
    expect(callbacks.showError).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Offline');
    expect((screen.getByLabelText('personalMemoryRememberAboutMe') as HTMLTextAreaElement).value).toBe(draft);
    if(change==='account'){
      localStorage.setItem('clientId','new');
      view.rerender(<PersonalAgentMemory {...callbacks} clientId="new"/>);
    } else {
      view.rerender(<PersonalAgentMemory {...callbacks} memoryId={entry.id}/>);
      await screen.findByText(entry.content);
      expect(screen.queryByLabelText('personalMemoryRememberAboutMe')).toBeNull();
      view.rerender(<PersonalAgentMemory {...callbacks}/>);
    }
    await screen.findByText('personalMemoryEmpty');
    expect(screen.queryByText('Offline')).toBeNull();
    expect((screen.getByLabelText('personalMemoryRememberAboutMe') as HTMLTextAreaElement).value).toBe('');
  });

  it('keeps a duplicate new memory editable and refocuses it on every rejected attempt', async () => {
    const callbacks=props();
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(duplicate()).mockResolvedValueOnce(duplicate())
      .mockResolvedValueOnce(Response.json({memory:entry}));
    render(<PersonalAgentMemory {...callbacks}/>);
    await screen.findByText('personalMemoryEmpty');
    const field=screen.getByLabelText('personalMemoryRememberAboutMe') as HTMLTextAreaElement;
    const save=screen.getByRole('button',{name:'personalMemoryRemember'});
    const draft='STATION   codes\n  NYP\n\n  BOS';
    fill('personalMemoryRememberAboutMe',draft);
    for (let attempt=0;attempt<2;attempt++){
      save.focus();
      fireEvent.click(save);
      await waitFor(()=>expect(document.activeElement).toBe(field));
      expect(screen.getByRole('alert').textContent).toBe('personalMemoryDuplicateStart');
      expect(screen.getByRole('textbox',{description:'personalMemoryDuplicateStart'})).toBe(field);
      expect(field.value).toBe(draft);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(callbacks.showError).not.toHaveBeenCalled();
      expect(screen.queryByText('Other saved content')).toBeNull();
    }
    fill('personalMemoryRememberAboutMe',entry.content);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(save);
    await screen.findByText(entry.content);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('clears the previous save confirmation before a second note can fail', async () => {
    const callbacks=props();
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(Response.json({memory:entry})).mockResolvedValueOnce(duplicate());
    render(<PersonalAgentMemory {...callbacks}/>);
    await screen.findByText('personalMemoryEmpty');
    fill('personalMemoryRememberAboutMe',entry.content);
    click('personalMemoryRemember');
    await screen.findByText(entry.content);
    expect(screen.getByRole('status').textContent).toBe('personalMemorySaved');
    expect(callbacks.showSuccess).not.toHaveBeenCalled();
    fill('personalMemoryRememberAboutMe',entry.content+'\nNew details');
    expect(screen.queryByText('personalMemorySaved')).toBeNull();
    click('personalMemoryRemember');
    expect((await screen.findByRole('alert')).textContent).toBe('personalMemoryDuplicateStart');
    expect(screen.queryByText('personalMemorySaved')).toBeNull();
  });

  it.each(['title','firstLine'])('focuses the duplicate %s without losing the correction or its revision',async mode=>{
    const title='STATION   codes',content=title+'\nKeep my draft',manual=mode==='title';
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(duplicate())
      .mockResolvedValueOnce(Response.json({memory:{...entry,title:'Platform',content}}));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'edit'}));
    fill('personalMemoryTitle',manual?title:'');
    fill('personalAgentMemory',content);
    const field=screen.getByLabelText(manual?'personalMemoryTitle':'personalAgentMemory');
    click('personalMemorySaveCorrection');
    const hint=manual?'personalMemoryDuplicateTitle':'personalMemoryDuplicateFirstLine';
    expect((await screen.findByRole('alert')).textContent).toBe(hint);
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('textbox',{description:new RegExp(hint)})).toBe(field);
    expect((screen.getByLabelText('personalAgentMemory') as HTMLTextAreaElement).value).toBe(content);
    expect(request).toHaveBeenCalledTimes(2);
    fill('personalMemoryTitle','Platform');
    expect(screen.queryByRole('alert')).toBeNull();
    click('personalMemorySaveCorrection');
    await waitFor(()=>expect(screen.queryByLabelText('personalMemoryTitle')).toBeNull());
    expect(body(2)).toMatchObject({title:'Platform',content,expectedUpdatedAt:now});
  });

  it('leaves focus elsewhere and handles a version conflict after correcting a duplicate',async()=>{
    const pending=delayed();
    const latest={...entry,content:'New elsewhere',updatedAt:'2026-12-28T13:00:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({error:'Conflict',code:'personal_memory_conflict'},{status:409}))
      .mockResolvedValueOnce(page([latest]));
    render(<><PersonalAgentMemory {...props()}/><button>Other action</button></>);
    await correct('My text');
    const other=screen.getByText('Other action');
    other.focus();
    await act(async()=>pending.finish(duplicate()));
    await screen.findByText('personalMemoryDuplicateFirstLine');
    expect(document.activeElement).toBe(other);
    fill('personalAgentMemory','My correction');
    click('personalMemorySaveCorrection');
    await screen.findByText('personalEditConflict');
    expect(screen.getByDisplayValue('My correction')).toBeTruthy();
    expect(screen.getByText(latest.content)).toBeTruthy();
    click('cancel');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByDisplayValue('My correction')).toBeNull();
  });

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

  it.each([
    ['Home', 'Home'],
    ['An updated title', 'An updated title'],
    ['', 'First line'],
  ])('can keep, correct or reset a legacy title (%s) without dropping the revision', async (title,expected) => {
    const legacy = {...entry, title:'Home'};
    const content = 'First line\nSecond line';
    request.mockResolvedValueOnce(page([legacy]))
      .mockResolvedValueOnce(Response.json({memory:{...legacy,title:expected,content}}));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'edit'}));
    const field = screen.getByLabelText('personalMemoryTitle') as HTMLInputElement;
    expect(field.value).toBe('Home');
    expect(field.maxLength).toBe(200);
    fill('personalMemoryTitle',title);
    fill('personalAgentMemory',content);
    click('personalMemorySaveCorrection');
    await waitFor(()=>expect(screen.queryByLabelText('personalMemoryTitle')).toBeNull());
    expect(body(1)).toMatchObject({title:expected,content,expectedUpdatedAt:now});
  });

  it('compares a conflicted draft with the latest version without overwriting it', async () => {
    const latest = {...entry, title: '居住地', content: '我住在深圳', updatedAt: '2026-12-28T13:00:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(Response.json({error:'Conflict'}, {status:409}))
      .mockResolvedValueOnce(page([latest])).mockResolvedValueOnce(Response.json({success:true}));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'edit'}));
    fill('personalMemoryTitle','个人地址');
    fill('personalAgentMemory','我住在杭州');
    click('personalMemorySaveCorrection');
    await screen.findByText(latest.content);
    expect(screen.getByRole('alert').textContent).toContain('personalEditConflict');
    expect(screen.getByDisplayValue('我住在杭州')).toBeTruthy();
    expect((screen.getByDisplayValue('个人地址') as HTMLInputElement).readOnly).toBe(true);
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
    request.mockResolvedValueOnce(page([entry])).mockReturnValueOnce(new Promise(resolve => {finish = resolve;}))
      .mockResolvedValueOnce(page(first, 51)).mockResolvedValueOnce(page([{...entry, id:'50', content:'Travel 50'}], 51))
      .mockResolvedValueOnce(page([entry]));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText(entry.content);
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

  it.each(['insert','delete','merge','move'])('repairs the loaded prefix after a remote %s moved the next page', async change => {
    let rows = Array.from({length:51}, (_,i) => memory(i));
    request.mockImplementation(async url => {
      const offset = Number(new URL(url,location.href).searchParams.get('offset'));
      return page(rows.slice(offset,offset+50), rows.length);
    });
    render(<PersonalAgentMemory {...props()}/>);
    const more = await screen.findByText('loadMore');
    if (change === 'insert') rows.unshift(memory(99));
    if (change === 'delete') rows.shift();
    if (change === 'merge') rows.splice(0,2,{...memory(99),sourceRoomId:room.id});
    if (change === 'move') rows.unshift({...rows.pop()!,content:'Revised'});
    await act(async()=>{fireEvent.click(more);});
    expect(visible()).toEqual(rows.map(item=>item.content));
    if (change === 'merge') expect(screen.getByText(room.name)).toBeTruthy();
    expect(params(1).get('offset')).toBe('50');
    expect(screen.queryByText('loadMore')).toBeNull();
  });

  it('keeps focus in search after clearing an empty result without touching the new note', async () => {
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([entry]));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText(entry.content);
    fill('personalMemoryRememberAboutMe','Weekend\n  Pick up tickets');
    fill('personalMemorySearch','absent');
    await screen.findByText('personalMemoryNoResults');
    const search=screen.getByLabelText('personalMemorySearch');
    const clear=screen.getByLabelText('personalMemoryClearSearch');
    clear.focus();
    fireEvent.click(clear);
    await screen.findByText(entry.content);
    expect(document.activeElement).toBe(search);
    expect((screen.getByLabelText('personalMemoryRememberAboutMe') as HTMLTextAreaElement).value).toBe('Weekend\n  Pick up tickets');
  });

  it('rechecks every loaded page with the active query and keeps a focused draft and pagination', async () => {
    const rows = Array.from({length:101}, (_,i)=>memory(i));
    request.mockImplementation(async url => {
      const search = new URL(url,location.href).searchParams;
      const offset = Number(search.get('offset'));
      return search.has('query') ? page(rows.slice(offset,offset+50), rows.length) : page([entry]);
    });
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText(entry.content);
    fill('personalMemorySearch','Travel');
    fireEvent.click(await screen.findByText('loadMore'));
    await screen.findByText('Travel 99');
    const input = screen.getByLabelText('personalMemoryRememberAboutMe');
    input.focus();
    fill('personalMemoryRememberAboutMe','Local draft');
    rows[51] = {...rows[51], content:'Travel updated'};
    await wake();
    expect(visible()).toEqual(rows.slice(0,100).map(row=>row.content));
    expect(screen.getByDisplayValue('Local draft')).toBe(document.activeElement);
    fireEvent.click(screen.getByText('loadMore'));
    await screen.findByText('Travel 100');
    expect(visible()).toEqual(rows.map(row=>row.content));
    expect(request.mock.calls.slice(1).map((_call,i)=>[params(i+1).get('query'),params(i+1).get('offset')]))
      .toEqual(['0','50','0','50','100'].map(offset=>['Travel',offset]));
  });

  it('coalesces hints, sleeps when hidden and resolves only the exact ID on wake and while a read is slow', async () => {
    const read=delayed();
    request.mockResolvedValueOnce(page([entry])).mockReturnValueOnce(read.promise).mockResolvedValueOnce(page([]));
    render(<PersonalAgentMemory {...props()} memoryId={entry.id}/>);
    await screen.findByText(entry.content);
    const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(true);
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    try {
      signalPersonalAgentUpdate(clientId);
      await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
      expect(request).toHaveBeenCalledTimes(1);
      hidden.mockReturnValue(false);
      await wake();
      for (let i=0;i<3;i++) {
        signalPersonalAgentUpdate(clientId);
        signalPersonalAgentUpdate(clientId);
        await act(async()=>{await vi.advanceTimersByTimeAsync(150);});
      }
      expect(request).toHaveBeenCalledTimes(2);
      await act(async()=>read.finish(page([entry])));
      expect(request).toHaveBeenCalledTimes(3);
      expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
      expect([0,1,2].map(index=>params(index).get('id'))).toEqual([entry.id,entry.id,entry.id]);
    } finally {hidden.mockRestore();vi.useRealTimers();}
  });

  it('does not let a late read overwrite a newer successful correction', async () => {
    const old = delayed();
    const saved = {...entry,content:'Edited here',title:'Edited here',updatedAt:'2026-12-28T13:00:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(Response.json({memory:saved})).mockImplementation(async()=>page([saved]));
    render(<PersonalAgentMemory {...props()}/>);
    const edit = await screen.findByRole('button',{name:'edit'});
    edit.focus();
    await wake();
    expect(document.activeElement).toBe(edit);
    expect((edit as HTMLButtonElement).disabled).toBe(false);
    await correct(saved.content);
    await screen.findByText(saved.content);
    await act(async()=>old.finish(page([entry])));
    expect(screen.getByText(saved.content)).toBeTruthy();
    expect(body(2).expectedUpdatedAt).toBe(now);
  });

  it('queues an explicit page request behind a slow refresh and uses the new prefix once', async () => {
    const old=delayed();
    const first=Array.from({length:50},(_,i)=>memory(i));
    const latest=[memory(99),...first.slice(1)];
    request.mockResolvedValueOnce(page(first,51)).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(page([memory(50)],51));
    render(<PersonalAgentMemory {...props()}/>);
    const more = await screen.findByText('loadMore');
    await wake();
    fireEvent.click(more);
    expect(request).toHaveBeenCalledTimes(2);
    await act(async()=>old.finish(page(latest,51)));
    expect(visible()).toEqual([...latest,memory(50)].map(row=>row.content));
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('preserves the current button when an update moves the focused memory', async () => {
    request.mockResolvedValueOnce(page([entry,memory(1)])).mockResolvedValueOnce(page([memory(1),entry]));
    render(<PersonalAgentMemory {...props()}/>);
    const edit=(await screen.findAllByRole('button',{name:'edit'}))[0];
    edit.focus();
    await wake();
    expect(visible()).toEqual([memory(1).content,entry.content]);
    expect(document.activeElement).toBe(edit);
  });

  it('does not navigate to a late source after access was revoked during a background check', async () => {
    const old = delayed();
    const callbacks=props();
    let lookup!: (result:Room)=>void;
    getRoomById.mockReturnValueOnce(new Promise(resolve=>{lookup=resolve;}));
    request.mockResolvedValueOnce(page([{...entry,sourceRoomId:room.id}])).mockReturnValueOnce(old.promise);
    render(<PersonalAgentMemory {...callbacks}/>);
    await screen.findByText(entry.content);
    await wake();
    click(room.name);
    await act(async()=>old.finish(new Response('',{status:403})));
    await act(async()=>lookup(room));
    expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
    expect(screen.queryByText(entry.content)).toBeNull();
  });

  it('allows a source lookup to finish while an incoming update waits', async () => {
    const callbacks=props();
    let lookup!: (result:Room)=>void;
    getRoomById.mockReturnValueOnce(new Promise(resolve=>{lookup=resolve;}));
    request.mockResolvedValueOnce(page([{...entry,sourceRoomId:room.id}])).mockResolvedValueOnce(page([]));
    render(<PersonalAgentMemory {...callbacks}/>);
    await screen.findByText(entry.content);
    click(room.name);
    await wake();
    await act(async()=>lookup(room));
    expect(callbacks.onRoomSelect).toHaveBeenCalledWith(room);
    expect(screen.queryByText(entry.content)).toBeNull();
  });

  it('keeps the original version through an update arriving before a conflicting save', async () => {
    const latest = {...entry,content:'New elsewhere',updatedAt:'2026-12-28T13:01:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockImplementation(async (_url,options)=> options.method==='PATCH'
      ? Response.json({error:'Conflict'},{status:409}) : page([latest]));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'edit'}));
    fill('personalAgentMemory','My draft');
    await wake();
    click('personalMemorySaveCorrection');
    await screen.findByText('personalEditConflict');
    expect(screen.getByDisplayValue('My draft')).toBeTruthy();
    expect(screen.getByText(latest.content)).toBeTruthy();
    expect(body(1).expectedUpdatedAt).toBe(now);
  });

  it('preserves the edit revision and focus across updates, then refreshes after cancelling', async () => {
    const latest = {...entry,content:'Saved elsewhere',updatedAt:'2026-12-28T13:00:00Z'};
    request.mockResolvedValueOnce(page([entry])).mockImplementation(async()=>page([latest]));
    render(<PersonalAgentMemory {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'edit'}));
    const input=screen.getByLabelText('personalAgentMemory');
    input.focus();
    fill('personalAgentMemory','Unsent');
    await wake();
    expect(screen.getByDisplayValue('Unsent')).toBe(document.activeElement);
    click('cancel');
    await screen.findByText(latest.content);
    expect(request.mock.calls.every(([,options])=>options.method==='GET')).toBe(true);
  });

  it('defers a hint during a write and rechecks after the new value has committed', async () => {
    const save = delayed();
    request.mockResolvedValueOnce(page([entry])).mockReturnValueOnce(save.promise)
      .mockResolvedValueOnce(page([memory(2),memory(1)]));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText(entry.content);
    fill('personalMemoryRememberAboutMe',memory(1).content);
    click('personalMemoryRemember');
    await wake();
    expect(request).toHaveBeenCalledTimes(2);
    await act(async()=>save.finish(Response.json({memory:memory(1)})));
    expect(visible()).toEqual([memory(2).content,memory(1).content]);
  });

  it('keeps usable records on failure and retries the same lookup', async () => {
    request.mockResolvedValueOnce(page([entry])).mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(page([{...entry,content:'Latest'}]));
    render(<PersonalAgentMemory {...props()} memoryId={entry.id}/>);
    await screen.findByText(entry.content);
    await wake();
    expect(screen.getByText(entry.content)).toBeTruthy();
    click('retry');
    await screen.findByText('Latest');
    expect(params(2).get('id')).toBe(entry.id);
  });

  it.each([401,403])('clears private content and local input on access loss %i', async status => {
    request.mockResolvedValueOnce(page([entry])).mockResolvedValueOnce(new Response('', {status}));
    render(<PersonalAgentMemory {...props()}/>);
    await screen.findByText(entry.content);
    fill('personalMemoryRememberAboutMe','Private draft');
    await wake();
    expect(screen.queryByText(entry.content)).toBeNull();
    expect(screen.queryByDisplayValue('Private draft')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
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

  it('looks up missing sources only on demand, without exposing their labels or identifiers', async () => {
    const callbacks = props();
    const side = {...room, id:'missing-from-home', name:'New side chat'};
    const provenance = [
      {label:'Private source', roomId:'removed-room', recordedAt:now},
      {label:side.name, roomId:side.id, recordedAt:'2026-10-01T12:00:00Z'},
    ];
    request.mockResolvedValueOnce(page([{...entry, provenance}]));
    getRoomById.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Timeout')).mockResolvedValueOnce(side);
    render(<PersonalAgentMemory {...callbacks}/>);
    const buttons = await screen.findAllByRole('button', {name:'personalMemoryOpenSource'});
    expect(buttons).toHaveLength(2);
    expect(getRoomById).not.toHaveBeenCalled();
    expect(screen.queryByText('personalMemorySourceUnavailable')).toBeNull();
    buttons.forEach((button,index) => {
      const source = provenance[index];
      expect(document.body.textContent).not.toContain(source.label);
      expect(document.body.textContent).not.toContain(source.roomId);
      const description = document.getElementById(button.getAttribute('aria-describedby')!);
      expect(description?.querySelector('time')?.dateTime).toBe(source.recordedAt);
    });
    fireEvent.click(buttons[0]);
    await screen.findByText('personalMemorySourceUnavailable');
    click('personalMemoryOpenSource');
    await waitFor(() => expect(callbacks.showError).toHaveBeenCalledWith('errorLoading'));
    expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
    click('personalMemoryOpenSource');
    await waitFor(() => expect(callbacks.onRoomSelect).toHaveBeenCalledWith(side));
    expect(getRoomById.mock.calls).toEqual([['removed-room'], [side.id], [side.id]]);
  });

  it('ignores a late source when the search changes', async () => {
    const callbacks = props();
    let finish!: (room:Room) => void;
    request.mockResolvedValueOnce(page([{...entry, sourceRoomId:room.id}])).mockResolvedValueOnce(page([]));
    getRoomById.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
    render(<PersonalAgentMemory {...callbacks} rooms={[]}/>);
    fireEvent.click(await screen.findByRole('button', {name:'personalMemoryOpenSource'}));
    fill('personalMemorySearch', 'another topic');
    await act(async () => finish(room));
    expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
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
    expect(screen.queryByRole('button',{name:'personalMemoryOpenSource'})).toBeNull();
    click(room.name);
    await waitFor(() => expect(callbacks.onRoomSelect).toHaveBeenCalledWith(archived));
    expect(getRoomById).toHaveBeenCalledWith(room.id);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([null, {...room, id:'another'}, {...room, creatorId:'other'}, {...room, personalAgentOwnerId:'other'}])(
    'does not open a deleted or reassigned room (%o)', async latest => {
      const callbacks = props();
      request.mockResolvedValueOnce(page([{...entry, sourceRoomId:room.id}]));
      getRoomById.mockResolvedValueOnce(latest);
      render(<PersonalAgentMemory {...callbacks}/>);
      fireEvent.click(await screen.findByRole('button', {name:room.name}));
      await screen.findByText('personalMemorySourceUnavailable');
      expect(screen.queryByText(room.name)).toBeNull();
      expect(callbacks.onRoomSelect).not.toHaveBeenCalled();
    },
  );

  it.each(['unmount','switch account'])('drops a late lookup on %s', async mode => {
    let finish!: (room:Room) => void;
    const callbacks = props();
    request.mockResolvedValueOnce(page([{...entry, sourceRoomId:room.id}])).mockResolvedValueOnce(page([]));
    getRoomById.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
    const view = render(<PersonalAgentMemory {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button', {name:room.name}));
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
