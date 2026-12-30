import { Blob } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HeroUIProvider } from '@heroui/react';
import { PersonalAgentResults } from './PersonalAgentResults';
import type { PersonalAgentResult } from '../utils/personalAgent';
import type { RoomAgentTurn } from '../utils/types';

const api = vi.hoisted(() => ({
  readPersonalAgentResults: vi.fn(), readRecentPersonalAgentResults: vi.fn(), readPersonalAgentResultFile: vi.fn(),
  translate: (key: string, values?: Record<string, unknown>) => key === 'personalResultLimited' ? `${key} ${values?.count ?? values?.total}` : key,
}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: api.translate, i18n: { language: 'en' } }) }));
vi.mock('@iconify/react', () => ({ Icon: ({ icon }: { icon: string }) => <span data-icon={icon} /> }));
vi.mock('./MarkdownContent', () => ({ MarkdownContent: ({ content }: { content: string }) => <div>{content}</div> }));
const turn: RoomAgentTurn = { id: 'turn', roomId: 'room', status: 'complete', startedAt: '2026-10-06T10:00:00Z', updatedAt: '2026-10-06T10:01:00Z', backend: 'codex-app-server', assistantName: 'Codex' };
const result: PersonalAgentResult = { id: 'saved', roomId: 'room', turnId: 'turn', kind: 'plan', title: 'Confirmed plan', summary: 'Real next steps', filename: 'plan.md', mimeType: 'text/markdown', byteSize: 40, createdAt: turn.startedAt };
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });
describe('private result cards', () => {
  it('loads saved records on replay and opens the actual persisted plan', async () => {
    api.readPersonalAgentResults.mockResolvedValue({ results: [result], total: 1 });
    api.readPersonalAgentResultFile.mockResolvedValue(new Blob(['# Verified plan\nMonday: confirmed work']));
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    await screen.findByText(result.title);
    expect(api.readPersonalAgentResults).toHaveBeenCalledWith('owner', 'room', 'turn');
    fireEvent.click(screen.getByRole('button', { name: 'personalResultOpen' }));
    await screen.findByText(/Monday: confirmed work/);
    expect(api.readPersonalAgentResultFile).toHaveBeenCalledWith('owner', 'saved');
  });
  it('keeps missing files visible as an error and retries saved-record loading', async () => {
    api.readPersonalAgentResults.mockRejectedValueOnce(new Error('Temporary unavailable')).mockResolvedValue({ results: [result], total: 1 });
    api.readPersonalAgentResultFile.mockRejectedValue(new Error('Saved file unavailable'));
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    await screen.findByText('Temporary unavailable'); fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await screen.findByText(result.title); fireEvent.click(screen.getByRole('button', { name: 'personalResultOpen' }));
    await screen.findByText('Saved file unavailable'); expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('runs a web result in an opaque frame and stops requesting data after access is lost', async () => {
    const web = { ...result, kind: 'web' as const, filename: 'page.html', mimeType: 'text/html' };
    api.readPersonalAgentResults.mockResolvedValue({ results: [web], total: 1 });
    api.readPersonalAgentResultFile.mockResolvedValue(new Blob(['<h1>Actual saved web page</h1><script>document.body.dataset.loaded="yes"</script>']));
    const view = render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    await screen.findByText(result.title); fireEvent.click(screen.getByRole('button', { name: 'personalResultOpen' }));
    await waitFor(() => expect(screen.getByTitle(result.title).getAttribute('srcdoc')).toContain('Actual saved web page'));
    expect(screen.getByTitle(result.title).getAttribute('sandbox')).toBe('allow-scripts');
    expect(screen.getByTitle(result.title).getAttribute('srcdoc')).toContain('Content-Security-Policy');
    api.readPersonalAgentResults.mockClear();
    view.rerender(<PersonalAgentResults clientId="owner" turn={turn} canInteract={false} />);
    await waitFor(() => expect(screen.queryByTestId('personal-result-card')).toBeNull());
    expect(api.readPersonalAgentResults).not.toHaveBeenCalled();
  });
});

describe('comparison summaries', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, i) => `Option ${i + 1}`);
  const summary = { time: 'Saturday 08:30', place: 'Park', route: 'North', options: rows(5) };
  async function showComparison(data: Record<string, unknown>) {
    api.readPersonalAgentResults.mockResolvedValue({ results: [{ ...result, kind: 'comparison', data }], total: 1 });
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    await screen.findByRole('button', { name: 'personalResultDownload' });
  }

  it('offers only the download when four fields and five items fit', async () => {
    await showComparison(summary);
    expect(screen.getByText(summary.time)).toBeTruthy();
    expect(screen.getByText('Option 5')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it.each([
    { data: { ...summary, host: 'Avery' }, hidden: 'Avery' },
    { data: { options: rows(6) }, hidden: 'Option 6' },
  ])('expands and collapses the omitted value $hidden', async ({ data, hidden }) => {
    await showComparison(data);
    expect(screen.queryByText(hidden)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'personalResultExplore', expanded: false }));
    expect(screen.getByText(hidden)).toBeTruthy();
    expect(screen.queryByText(/^personalResultLimited/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'personalResultSummary', expanded: true }));
    expect(screen.queryByText(hidden)).toBeNull();
    expect(screen.getByRole('button', { name: 'personalResultExplore', expanded: false })).toBeTruthy();
  });

  it('shows the total when expanded items are capped and keeps the original available', async () => {
    await showComparison({ options: rows(101) });
    fireEvent.click(screen.getByRole('button', { name: 'personalResultExplore' }));
    expect(screen.getByText('Option 100')).toBeTruthy();
    expect(screen.queryByText('Option 101')).toBeNull();
    expect(screen.getByText('personalResultLimited 101')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'personalResultDownload' })).toBeTruthy();
    expect(api.readPersonalAgentResultFile).not.toHaveBeenCalled();
  });
});

function trackDownloads() {
  const urls = { createObjectURL: vi.fn((_file: Blob) => 'blob:private'), revokeObjectURL: vi.fn() };
  vi.stubGlobal('URL', Object.assign(class extends URL {}, urls));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return { ...urls, click };
}
function interceptPoll() {
  const timer = vi.spyOn(window, 'setInterval');
  return () => {
    const tick = timer.mock.calls.find(([, ms]) => ms === 5000)?.[0];
    if (typeof tick !== 'function') throw new Error('Expected a running turn timer');
    tick();
  };
}

describe('results from all turns of a task', () => {
  const current: RoomAgentTurn = {...turn,id:'latest',status:'running'};
  const view = (latest = current) => <PersonalAgentResults clientId="owner" roomId="room" turns={[turn,latest]} canInteract/>;
  const page = (from:number,to:number,hasMore=false) => ({
    results:Array.from({length:from-to+1},(_,i)=>{
      const n=from-i;
      return {...result,id:String(n),turnId:n>20?'latest':'turn',title:'Plan '+n,
        ...(n===4?{kind:'comparison',data:{choices:['one','two','three','four','five','six']}}:{})};
    }),hasMore,
  });
  const titles = () => screen.getAllByTestId('personal-result-card').map(row=>row.querySelector('h3')?.textContent);
  const click = (button:HTMLElement) => act(async()=>{ button.focus(); fireEvent.click(button); });
  const cursors = () => api.readRecentPersonalAgentResults.mock.calls.map(call=>call[2]);
  const offline = Object.assign(new Error('Page offline'),{status:503});

  it('keeps the failed older page and keyboard position through polls, insertions and completion', async()=>{
    const tick=interceptPoll();
    api.readRecentPersonalAgentResults.mockResolvedValueOnce(page(21,12,true))
      .mockRejectedValueOnce(offline).mockResolvedValueOnce(page(22,22))
      .mockResolvedValueOnce(page(11,2,true)).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(page(32,23,true)).mockResolvedValueOnce(page(33,33))
      .mockResolvedValueOnce(page(1,1)).mockResolvedValueOnce(page(34,34));
    const rendered=render(view());
    await screen.findByText('Plan 21');
    expect(titles()).toEqual(page(21,12).results.map(r=>r.title));
    expect(api.readPersonalAgentResults).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    await click(screen.getByText('personalResultMore'));
    expect(document.activeElement).toBe(screen.getByText('retry'));
    await act(async()=>tick());
    expect(screen.getByRole('alert').textContent).toContain(offline.message);
    await click(screen.getByText('retry'));
    expect(document.activeElement?.closest('article')?.textContent).toContain('Plan 11');
    await click(screen.getByText('personalResultMore'));
    await click(screen.getByText('personalResultExplore'));
    const summary=screen.getByText('personalResultSummary');
    expect(document.activeElement).toBe(summary);
    await act(async()=>tick());
    expect(document.activeElement).toBe(summary);
    expect(screen.getByText('six')).toBeTruthy();
    await click(screen.getByText('retry'));
    expect(document.activeElement?.closest('article')?.querySelector('h3')?.textContent).toBe('Plan 1');
    expect(screen.queryByText('personalResultMore')).toBeNull();
    await act(async()=>{rendered.rerender(view({...current,status:'complete'}));});
    expect(titles()).toEqual(page(34,1).results.map(r=>r.title));
    expect(cursors()).toEqual([undefined,{beforeId:'12'},{afterId:'21'},{beforeId:'12'},
      {beforeId:'2'},{afterId:'22'},{afterId:'32'},{beforeId:'2'},{afterId:'33'}]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resumes a partial forward read without replacing older cards and clears a missing anchor', async()=>{
    const tick=interceptPoll();
    api.readRecentPersonalAgentResults.mockResolvedValueOnce(page(21,12,true))
      .mockResolvedValueOnce(page(31,22,true)).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(page(32,32)).mockRejectedValueOnce(Object.assign(new Error('Gone'),{status:404}))
      .mockResolvedValueOnce(page(35,35));
    render(view());
    await screen.findByText('Plan 21');
    await act(async()=>tick());
    expect(titles()).toEqual(page(31,12).results.map(r=>r.title));
    await click(screen.getByText('retry'));
    expect(document.activeElement?.closest('article')?.textContent).toContain('Plan 32');
    await click(screen.getByText('personalResultMore'));
    expect(screen.queryByTestId('personal-result-card')).toBeNull();
    await click(screen.getByText('retry'));
    expect(titles()).toEqual(['Plan 35']);
    expect(cursors()).toEqual([undefined,{afterId:'21'},{afterId:'31'},{afterId:'31'},{beforeId:'12'},undefined]);
  });

  it('does not move focus back from another action while an older read finishes',async()=>{
    let finish!: (value: ReturnType<typeof page>)=>void;
    api.readRecentPersonalAgentResults.mockResolvedValueOnce(page(11,2,true))
      .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    render(view());
    await click(await screen.findByText('personalResultMore'));
    const other=screen.getByText('personalResultExplore');
    other.focus();
    await act(async()=>finish(page(1,1)));
    expect(document.activeElement).toBe(other);
    expect(titles()).toHaveLength(11);
  });

  it('keeps the summary with the title and identifies each open, download and failed action',async()=>{
    api.readRecentPersonalAgentResults.mockResolvedValue(page(2,1));
    api.readPersonalAgentResultFile.mockRejectedValue(offline);
    render(view());
    const name='Plan 1';
    const row=within((await screen.findByText(name)).closest('article')!);
    const open=row.getByRole('button',{name:'personalResultOpen',description:name});
    expect(row.getByRole('button',{name:'personalResultDownload',description:name})).toBeTruthy();
    expect(row.getByText(result.summary).compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click(open);
    expect(row.getByRole('button',{name:'retry',description:/Plan 1.*Page offline/})).toBeTruthy();
    expect(api.readPersonalAgentResultFile).toHaveBeenCalledWith('owner','1');
  });

  it('retries a failed final refresh even when the older page also fails',async()=>{
    api.readRecentPersonalAgentResults.mockResolvedValueOnce(page(11,2,true))
      .mockRejectedValueOnce(new Error('Newer offline')).mockRejectedValueOnce(new Error('Older offline'))
      .mockResolvedValueOnce(page(1,1)).mockResolvedValueOnce(page(12,12));
    const rendered=render(view());
    await screen.findByText('Plan 11');
    await act(async()=>{rendered.rerender(view({...current,status:'complete'}));});
    await click(screen.getByText('personalResultMore'));
    expect(screen.getByText('Older offline')).toBeTruthy();
    expect(screen.getByText('Newer offline')).toBeTruthy();
    await click(screen.getByRole('button',{name:'retry',description:'Older offline'}));
    await click(screen.getByRole('button',{name:'retry',description:'Newer offline'}));
    expect(titles()).toEqual(page(12,1).results.map(r=>r.title));
    expect(cursors()).toEqual([undefined,{afterId:'11'},{beforeId:'2'},{beforeId:'2'},{afterId:'11'}]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an explicitly requested older turn on its original endpoint and in server order',async()=>{
    api.readPersonalAgentResults.mockResolvedValue({results:page(2,1).results.reverse(),total:2});
    render(<PersonalAgentResults clientId="owner" roomId="room" turns={[turn,current]} turnId="turn" canInteract/>);
    await screen.findByText('Plan 1');
    expect(titles()).toEqual(['Plan 1','Plan 2']);
    expect(api.readPersonalAgentResults).toHaveBeenCalledWith('owner','room','turn');
    expect(api.readRecentPersonalAgentResults).not.toHaveBeenCalled();
  });
});

describe('result file actions', () => {
  const other = {...result,id:'sunday',title:'Sunday',filename:'sunday.md'};
  const page = {results:[result,other],total:2};
  const offline = Object.assign(new Error('File offline'), {status:503});
  const click = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
  const row = (item = result) => within(screen.getByText(item.title).closest('article')!);
  const dialog = () => within(screen.getByRole('dialog'));
  const show = async (current = turn) => {
    api.readPersonalAgentResults.mockResolvedValue(page);
    api.readPersonalAgentResultFile.mockImplementation(async (_client, id) => new Blob(['Plan ' + id]));
    render(<HeroUIProvider disableAnimation><PersonalAgentResults clientId="owner" turn={current} canInteract /></HeroUIProvider>);
    await screen.findByText(other.title);
  };
  const open = (item = result) => click(row(item).getByRole('button',{name:'personalResultOpen'}));

  it.each(['personalResultOpen','personalResultDownload'])('retries only %s on the failed row after a successful poll',async action=>{
    const tick = interceptPoll();
    const download = trackDownloads().click;
    await show({...turn,status:'running'});
    api.readPersonalAgentResultFile.mockRejectedValueOnce(offline);
    await click(row(other).getByRole('button',{name:action}));
    expect(row(other).getByRole('alert').textContent).toContain(offline.message);
    await act(async()=>tick());
    expect(api.readPersonalAgentResultFile).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
    expect(row(other).getByRole('alert').textContent).toContain(offline.message);
    await click(row(other).getByRole('button',{name:'retry'}));
    expect(api.readPersonalAgentResults).toHaveBeenCalledTimes(2);
    expect(api.readPersonalAgentResultFile.mock.calls).toEqual([['owner',other.id],['owner',other.id]]);
    if(action==='personalResultOpen'){
      expect(dialog().getByText('Plan sunday')).toBeTruthy();
      expect(download).not.toHaveBeenCalled();
    }else{
      expect(download).toHaveBeenCalledOnce();
      expect((download.mock.contexts[0] as HTMLAnchorElement).download).toBe(other.filename);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries the original and the next page independently',async()=>{
    const download = trackDownloads().click;
    api.readPersonalAgentResults.mockResolvedValueOnce({...page,total:3})
      .mockRejectedValueOnce(new Error('Page offline')).mockResolvedValueOnce({results:[{...result,id:'third',title:'Monday'}],total:3});
    await show();
    await click(screen.getByText('personalResultMore'));
    api.readPersonalAgentResultFile.mockRejectedValueOnce(offline);
    await click(row().getByRole('button',{name:'personalResultDownload'}));
    expect(screen.getByText('Page offline')).toBeTruthy();
    await click(row().getByRole('button',{name:'retry'}));
    expect(download).toHaveBeenCalledOnce();
    expect(api.readPersonalAgentResults).toHaveBeenCalledTimes(2);
    await click(screen.getByRole('button',{name:'retry'}));
    expect(api.readPersonalAgentResults).toHaveBeenLastCalledWith('owner','room','turn',2);
    expect(screen.getByText('Monday')).toBeTruthy();
    expect(download).toHaveBeenCalledOnce();
  });

  it('reports and retries a failed download inside the preview, then clears it on access loss',async()=>{
    const download = trackDownloads().click;
    await show();
    await open();
    api.readPersonalAgentResultFile.mockRejectedValueOnce(offline);
    await click(dialog().getByRole('button',{name:'personalResultDownload'}));
    expect(dialog().getByRole('alert').textContent).toContain(offline.message);
    await click(dialog().getByRole('button',{name:'retry'}));
    expect(download).toHaveBeenCalledOnce();
    expect(api.readPersonalAgentResults).toHaveBeenCalledOnce();
    expect(dialog().queryByRole('alert')).toBeNull();
    api.readPersonalAgentResultFile.mockRejectedValueOnce(Object.assign(new Error('Denied'),{status:403}));
    await click(dialog().getByRole('button',{name:'personalResultDownload'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(other.title)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Denied');
    expect(download).toHaveBeenCalledOnce();
  });

  it.each(['missing','refused'])('offers manual copy when clipboard access is %s and lets the user try again',async reason=>{
    await show();
    await open();
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
    vi.stubGlobal('navigator',{...navigator,clipboard:reason==='missing'?undefined:{writeText}});
    await click(dialog().getByRole('button',{name:'personalResultCopy'}));
    expect(dialog().getByRole('alert').textContent).toContain('personalResultCopyFailed');
    expect(dialog().getByText('Plan saved')).toBeTruthy();
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal('navigator',{...navigator,clipboard:{writeText}});
    await click(dialog().getByRole('button',{name:'personalResultCopy'}));
    expect(writeText).toHaveBeenCalledWith('Plan saved');
    expect(dialog().getByText('personalResultCopied')).toBeTruthy();
    expect(dialog().queryByRole('alert')).toBeNull();
  });

  it.each(['success','failure'])('ignores a late clipboard %s after switching or reopening the preview',async outcome=>{
    await show();
    let finish!:()=>void;
    const writeText=vi.fn(()=>new Promise<void>((resolve,reject)=>{
      finish=outcome==='success'?resolve:()=>reject(new Error('Old copy failed'));
    }));
    vi.stubGlobal('navigator',{...navigator,clipboard:{writeText}});
    for(const next of [other,result]){
      await open();
      await click(dialog().getByRole('button',{name:'personalResultCopy'}));
      expect(dialog().queryByText('personalResultCopied')).toBeNull();
      await click(dialog().getByRole('button',{name:'close'}));
      await open(next);
      await act(async()=>finish());
      expect(dialog().getByText('Plan '+next.id)).toBeTruthy();
      expect(dialog().queryByText('personalResultCopied')).toBeNull();
      expect(dialog().queryByRole('alert')).toBeNull();
      await click(dialog().getByRole('button',{name:'close'}));
      expect(screen.queryByRole('alert')).toBeNull();
    }
  });
});

describe('result refresh and authenticated files', () => {
  it.each(['complete','running'] as const)('retries the failed next page after a %s turn refresh', async status => {
    const tick = interceptPoll();
    const first = Array.from({length:50}, (_,i) => ({...result,id:String(i),title:'Plan '+i}));
    let offline = true;
    api.readPersonalAgentResults.mockImplementation(async (_client, _room, _turn, offset = 0) => {
      if (offset === 50 && offline) {
        offline = false;
        throw Object.assign(new Error('Temporarily unavailable'), {status:503});
      }
      return {results:offset ? [result] : first,total:51};
    });
    render(<PersonalAgentResults clientId="owner" turn={{...turn,status}} canInteract />);
    fireEvent.click(await screen.findByText('personalResultMore'));
    await screen.findByText('Temporarily unavailable');
    if (status === 'running') {
      api.readPersonalAgentResults.mockRejectedValueOnce(new Error('Background refresh failed'));
      await act(async () => tick());
      expect(screen.getByRole('alert').textContent).toContain('Temporarily unavailable');
      await act(async () => tick());
    }
    expect(screen.getByRole('alert').textContent).toContain('Temporarily unavailable');
    expect(screen.getAllByTestId('personal-result-card')).toHaveLength(50);
    await act(async () => { fireEvent.click(screen.getByText('retry')); });
    expect(api.readPersonalAgentResults.mock.calls.map(call => call[3] ?? 0))
      .toEqual(status === 'running' ? [0,50,0,0,50] : [0,50,50]);
    expect(screen.getAllByRole('heading').map(node=>node.textContent)).toEqual([...first,result].map(item=>item.title));
    expect(screen.queryByText('personalResultMore')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops a failed page and restarts at the beginning after losing access', async () => {
    const tick = interceptPoll();
    api.readPersonalAgentResults.mockResolvedValueOnce({results:[result],total:2})
      .mockRejectedValueOnce(new Error('Temporary outage'))
      .mockRejectedValueOnce(Object.assign(new Error('Access revoked'),{status:403}))
      .mockResolvedValueOnce({results:[{...result,title:'Current file'}],total:1});
    render(<PersonalAgentResults clientId="owner" turn={{...turn,status:'running'}} canInteract />);
    fireEvent.click(await screen.findByText('personalResultMore'));
    await screen.findByText('Temporary outage');
    await act(async () => tick());
    expect(screen.queryByText(result.title)).toBeNull();
    expect(screen.getByText('Access revoked')).toBeTruthy();
    fireEvent.click(screen.getByText('retry'));
    await screen.findByText('Current file');
    expect(api.readPersonalAgentResults.mock.calls.map(call => call[3] ?? 0)).toEqual([0,1,0,0]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps user-loaded pages in server order after a running turn refresh and completion', async () => {
    const tick = interceptPoll();
    const first = Array.from({length:50}, (_, index) => ({...result,id:'id'+index, title:'Item '+index}));
    const page = { results:first, total:51 };
    api.readPersonalAgentResults.mockResolvedValueOnce(page)
      .mockResolvedValueOnce({results:[result], total:51}).mockResolvedValue(page);
    const view = render(<PersonalAgentResults clientId="owner" turn={{ ...turn, status:'running' }} canInteract />);
    fireEvent.click(await screen.findByText('personalResultMore'));
    await screen.findByText(result.title);
    expect(api.readPersonalAgentResults).toHaveBeenNthCalledWith(2, 'owner','room','turn',50);
    await act(async () => tick());
    expect(api.readPersonalAgentResults).toHaveBeenCalledTimes(3);
    expect(screen.getAllByTestId('personal-result-card')).toHaveLength(51);
    view.rerender(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    await waitFor(() => expect(api.readPersonalAgentResults).toHaveBeenCalledTimes(4));
    expect(screen.getAllByRole('heading').map(node=>node.textContent)).toEqual([...first,result].map(item=>item.title));
    expect(screen.queryByText('personalResultMore')).toBeNull();
  });

  it('serializes a slow refresh with pagination and drops a repeated timer tick', async () => {
    const tick = interceptPoll();
    const first = Array.from({length:50}, (_, index) => ({...result,id:'id'+index, title:'Item '+index}));
    const page = { results:first, total:51 };
    let complete!: (reply: typeof page) => void;
    api.readPersonalAgentResults.mockResolvedValueOnce(page)
      .mockImplementationOnce(() => new Promise(resolve=>{complete=resolve;}))
      .mockResolvedValueOnce({results:[result], total:51});
    render(<PersonalAgentResults clientId="owner" turn={{...turn,status:'running'}} canInteract />);
    const more = await screen.findByText('personalResultMore');
    await act(async () => { tick(); tick(); });
    fireEvent.click(more);
    expect(api.readPersonalAgentResults).toHaveBeenCalledTimes(2);
    await act(async () => complete(page));
    expect(api.readPersonalAgentResults).toHaveBeenNthCalledWith(3,'owner','room','turn',50);
    expect(screen.getAllByTestId('personal-result-card')).toHaveLength(51);
    expect(screen.getAllByTestId('personal-result-card').at(-1)?.textContent).toContain(result.title);
  });

  it('does not restore private cards from a poll that finishes after a file access failure', async () => {
    const tick = interceptPoll();
    const page = {results:[result], total:1};
    let complete!: (reply: typeof page) => void;
    api.readPersonalAgentResults.mockResolvedValueOnce(page)
      .mockImplementationOnce(() => new Promise(resolve=>{complete=resolve;}));
    api.readPersonalAgentResultFile.mockRejectedValue(Object.assign(new Error('Unavailable'), {status:404}));
    render(<PersonalAgentResults clientId="owner" turn={{...turn,status:'running'}} canInteract />);
    const download = await screen.findByText('personalResultDownload');
    await act(async () => tick());
    fireEvent.click(download);
    await screen.findByText('Unavailable');
    expect(screen.queryByText(result.title)).toBeNull();
    await act(async () => complete(page));
    expect(screen.queryByText(result.title)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Unavailable');
  });

  it('shows the original unit once and keeps signed amounts and the 100-row limit in the breakdown', async () => {
    const transactions = Array.from({length:101}, (_,i) => ({
      id:String(i), description:`Purchase ${i}`, date:'2026-10-01', category:'Food', amount:i ? 10 : -15,
    }));
    const data = { income:15, spending:1000, saved:-985, transactions,
      categories:[{name:'Food',amount:1000}], period:{from:'2026-10-01',to:'2026-10-01'} };
    api.readPersonalAgentResults.mockResolvedValue({ results:[{...result,kind:'finance',data}], total:1 });
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    const summary = await screen.findByRole('button',{name:'personalResultKind_finance'});
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent?.match(/personalFinanceCurrency/g)).toHaveLength(1);
    expect(screen.getByText('-985.00')).toBeTruthy();
    expect(screen.getByText('2026-10-01')).toBeTruthy();
    fireEvent.click(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    const show = screen.getByRole('button',{name:'personalFinanceTransactions'});
    expect(show.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(show);
    await screen.findByText('Purchase 99');
    expect(show.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('Purchase 100')).toBeNull();
    expect(screen.getByText('personalFinanceFirst100')).toBeTruthy();
    expect(screen.getByText('personalFinanceConvention')).toBeTruthy();
    expect(screen.getByText('-15.00')).toBeTruthy();
    fireEvent.click(summary);
    expect(screen.queryByText('Purchase 99')).toBeNull();
    expect(summary.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    ['csv', 'finance', 'text/csv'],
    ['json', 'comparison', 'application/json'],
    ['docx', 'document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['xlsx', 'document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ])('downloads the original %s once without requesting a preview', async (extension, kind, mimeType) => {
    const { createObjectURL, click } = trackDownloads();
    const filename = 'original.' + extension;
    const original = new Blob(['original,not-preview']);
    const data = kind === 'document' ? undefined : { category: 'preview' };
    api.readPersonalAgentResults.mockResolvedValue({ results: [{...result,filename,kind,mimeType,data}], total:1 });
    api.readPersonalAgentResultFile.mockResolvedValue(original);
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    const download = await screen.findByRole('button', { name: 'personalResultDownload' });
    expect(screen.queryByRole('button', { name: 'personalResultOpen' })).toBeNull();
    if (kind === 'document') expect(screen.getByText(extension.toUpperCase())).toBeTruthy();
    expect(api.readPersonalAgentResultFile).not.toHaveBeenCalled();
    fireEvent.click(download);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(api.readPersonalAgentResultFile).toHaveBeenCalledExactlyOnceWith('owner','saved');
    expect(createObjectURL.mock.calls[0][0]).toBe(original);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(filename);
  });

  it.each([401,403,404])('clears a preview and releases its URL when refresh returns %s', async status => {
    const tick = interceptPoll();
    const {revokeObjectURL} = trackDownloads();
    api.readPersonalAgentResults.mockResolvedValueOnce({ results: [{...result,mimeType:'application/pdf'}], total:1 })
      .mockRejectedValue(Object.assign(new Error('No access'), {status}));
    api.readPersonalAgentResultFile.mockResolvedValue(new Blob(['private']));
    render(<PersonalAgentResults clientId="owner" turn={{...turn,status:'running'}} canInteract />);
    fireEvent.click(await screen.findByText('personalResultOpen'));
    await screen.findByTitle(result.title);
    await act(async () => tick());
    await waitFor(() => expect(screen.queryByTitle(result.title)).toBeNull());
    expect(screen.queryByText(result.title)).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:private');
  });

  it.each(['account','room','permission','denial'])('discards a late download after a change in %s', async change => {
    const tick = interceptPoll();
    const { click, createObjectURL } = trackDownloads();
    let complete!: (file: Blob) => void;
    api.readPersonalAgentResults.mockResolvedValueOnce({results:[result], total:1}).mockRejectedValue(Object.assign(new Error('Gone'), {status:403}));
    api.readPersonalAgentResultFile.mockImplementation(() => new Promise(resolve=>{complete=resolve;}));
    const view = render(<PersonalAgentResults clientId="owner" turn={{...turn,status:'running'}} canInteract />);
    fireEvent.click(await screen.findByText('personalResultDownload'));
    if (change==='denial') await act(async () => tick());
    else view.rerender(<PersonalAgentResults clientId={change==='account'?'other':'owner'}
      turn={change==='room'?{...turn,roomId:'other'}:turn} canInteract={change!=='permission'} />);
    await act(async () => complete(new Blob(['secret'])));
    expect(click).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByText(result.title)).toBeNull();
  });

  it('rechecks the account after asynchronous text decoding', async () => {
    localStorage.setItem('clientId','owner');
    api.readPersonalAgentResults.mockResolvedValue({results:[result], total:1});
    api.readPersonalAgentResultFile.mockResolvedValue({text: async ()=> {
      localStorage.setItem('clientId','other');
      return 'private preview';
    }});
    render(<PersonalAgentResults clientId="owner" turn={turn} canInteract />);
    fireEvent.click(await screen.findByText('personalResultOpen'));
    await waitFor(() => expect(screen.queryByTestId('personal-result-card')).toBeNull());
    expect(screen.queryByText('private preview')).toBeNull();
  });
});
