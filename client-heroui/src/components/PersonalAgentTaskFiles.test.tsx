import {afterEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import type {PersonalAgentTaskDetail} from '../utils/personalAgent';
import {PersonalAgentTaskFiles} from './PersonalAgentTaskFiles';
import {PersonalAgentTaskReceipt} from './PersonalAgentTaskReceipt';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';

vi.mock('../utils/personalAgentUpdates', () => ({subscribePersonalAgentUpdates: () => () => {}}));
vi.mock('./PersonalAgentActivity', () => ({PersonalAgentTaskCard: () => null, personalTaskStatusKey: () => ''}));
vi.mock('./PersonalAgentGoogleReview', () => ({PersonalAgentGoogleReview: () => null}));
vi.mock('./PersonalAgentComputer', () => ({PersonalAgentBrowserSessionCard: () => null}));
vi.mock('./PersonalAgentBrowser', () => ({PersonalAgentBrowserControl: () => null}));
vi.mock('./PersonalAgentResults', () => ({PersonalAgentResults: () => null}));
vi.mock('./MarkdownContent', () => ({MarkdownContent: () => null}));
vi.mock('@iconify/react', () => ({Icon: () => null}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key, i18n:{language:'en'}})}));
afterEach(() => {cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

const file = (index: number) => ({
  id: String(index), name: index + '.pdf', pageCount: 1, fields: [], source: 'upload', byteSize: 60,
  createdAt: new Date(index * 1000).toISOString(),
});
function detail(latest: number, total = latest): PersonalAgentTaskDetail {
  const files = Array.from({length: Math.min(100, total)}, (_, i) => file(latest - i));
  return {
    room: {id: 'this/room', name: 'Task', creatorId: 'owner', createdAt: file(1).createdAt},
    files, fileTotal: total, turns: [], messages: [], hasMore: false, requests: [], actions: [], canRetry: false,
  };
}
function task(latest: number, total = latest, newestFileOnly = false) {
  return <PersonalAgentTaskFiles detail={detail(latest,total)} clientId="owner" newestFileOnly={newestFileOnly}/>;
}
const ids = () => screen.queryAllByTestId('personal-file-thread-card').map(card => within(card).getByText(/\.pdf$/).textContent?.replace(/\.pdf$/, ''));

async function editFirstFile() {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:form');
    static revokeObjectURL = vi.fn();
  });
  const form = {...file(1), fields: [
    {name:'City', type:'text', value:'Original'},
    {name:'Confirmed', type:'checkbox', value:'false'},
  ]};
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({files:[form],total:1})).mockResolvedValueOnce(new Response('PDF'));
  fireEvent.click(await screen.findByLabelText('personalResultOpen: 1.pdf'));
  fireEvent.change(await screen.findByDisplayValue('Original'), {target:{value:'Local draft'}});
  fireEvent.click(screen.getByRole('checkbox', {name:'Confirmed'}));
  return screen.getByTitle('1.pdf');
}

function expectDraft(preview: HTMLElement) {
  expect(screen.getByTitle('1.pdf')).toBe(preview);
  expect(screen.getByDisplayValue('Local draft')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name:'Confirmed'}).checked).toBe(true);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
}

describe('task files', () => {
  it('shows the filename once, page count for plain PDFs and the first four fields for forms', () => {
    const data=detail(2);
    data.files![0].fields=[
      {name:'Full_name',type:'text',value:'Alex'},
      {name:'Confirmed',type:'checkbox',value:'false'},
      {name:'Read',type:'checkbox',value:'Yes'},
      {name:'City',type:'text',value:'Kyoto'},
      {name:'Notes',type:'text',value:'Fifth field'},
    ];
    render(<PersonalAgentTaskFiles clientId="owner" detail={data} newestFileOnly={false}/>);
    const form=screen.getByRole('button',{name:'personalResultOpen: 2.pdf'});
    expect(form.textContent?.match(/2/g)).toHaveLength(1);
    expect(form.textContent).not.toContain('personalFilesPdf');
    expect(form.textContent).toContain('Full name');
    expect(form.textContent).toContain('personalTaskUnchecked');
    expect(form.textContent).toContain('personalTaskChecked');
    expect(form.textContent).toContain('Kyoto');
    expect(form.textContent).not.toContain('Fifth field');
    expect(screen.getAllByText('personalFilesPages')).toHaveLength(1);
    expect(screen.getByRole('button',{name:'personalResultOpen: 1.pdf'}).textContent).toContain('personalFilesPages');
  });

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

  it('preserves an edited PDF while the receipt advances, then releases it on close', async () => {
    const timer = vi.spyOn(window, 'setInterval');
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(detail(1)));
    vi.stubGlobal('fetch',fetch);
    render(<PersonalAgentTaskReceipt clientId="owner" step={{id:'call',roomId:'this/room',loading:false}}/>);
    const preview = await editFirstFile();
    const poll = timer.mock.calls.find(([,ms]) => ms===15000)?.[0];
    if (typeof poll !== 'function') throw new Error('Expected a receipt timer');
    fetch.mockResolvedValueOnce(Response.json(detail(2)));
    await act(async () => poll());
    expect(ids()).toEqual(['2']);
    expectDraft(preview);
    expect(fetch).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByText('close'));
    expect(screen.queryByDisplayValue('Local draft')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:form');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('keeps drafts across a tail reset until the complete list confirms removal', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({files:[file(1)], total:101}));
    vi.stubGlobal('fetch',fetch);
    const {rerender} = render(task(102,101));
    fireEvent.click(screen.getByText('loadMore'));
    const preview = await editFirstFile();
    rerender(task(102,102));
    expect(ids()).toHaveLength(100);
    expectDraft(preview);
    expect(fetch).toHaveBeenCalledTimes(3);
    rerender(task(102,1));
    expect(screen.queryByTitle('1.pdf')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    rerender(task(1));
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(['account','room','question','revoked'])('clears an open preview on %s change', async change => {
    const timer = vi.spyOn(window,'setInterval');
    const data = detail(1);
    const date = file(1).createdAt;
    data.turns = [{id:'turn',roomId:data.room.id,status:'complete',startedAt:date,updatedAt:date,backend:'codex-app-server',assistantName:'Agent'}];
    data.requests = [{id:'q',roomId:data.room.id,turnId:'turn',fileId:'1',question:'Question',fields:[],createdAt:date}];
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(data));
    vi.stubGlobal('fetch',fetch);
    const props = {clientId:'owner',roomId:data.room.id,requestId:'q',isOpen:true,onClose:vi.fn(),onSubmit:vi.fn()};
    const view = render(<PersonalAgentTaskDetailView {...props}/>);
    await editFirstFile();
    if (change==='revoked') {
      const poll = timer.mock.calls.find(([,ms]) => ms===5000)?.[0];
      if (typeof poll !== 'function') throw new Error('Expected a task timer');
      fetch.mockResolvedValueOnce(new Response('',{status:403}));
      await act(async () => poll());
    } else {
      fetch.mockReturnValueOnce(new Promise(()=>{}));
      const next = change==='account' ? {clientId:'other'} : change==='room' ? {roomId:'other'} : {requestId:'other'};
      view.rerender(<PersonalAgentTaskDetailView {...props} {...next}/>);
    }
    expect(screen.queryByDisplayValue('Local draft')).toBeNull();
    expect(screen.queryByTitle('1.pdf')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(4);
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
    render(task(2));
    const card = screen.getByLabelText('personalResultOpen: 2.pdf');
    fireEvent.click(card);
    expect(await screen.findByText('offline')).toBe(card.nextElementSibling);
    fireEvent.click(card);
    await screen.findByText('personalPendingUnavailable');
    expect(ids()).toEqual(['1']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
