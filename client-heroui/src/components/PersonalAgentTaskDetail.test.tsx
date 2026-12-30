import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
import type {PersonalAgentTaskDetail,PersonalGoogleAction} from '../utils/personalAgent';

const api=vi.hoisted(()=>({readPersonalAgentTask:vi.fn(),readPersonalAgentTaskHistory:vi.fn(),controlPersonalAgentTask:vi.fn(),readPersonalAgentAction:vi.fn(),personalGoogleRequest:vi.fn()}));
vi.mock('../utils/personalAgent',async importOriginal=>({...await importOriginal<typeof import('../utils/personalAgent')>(),...api}));
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'zh'},t:(key:string,args?:Record<string,unknown>)=>
  key.startsWith('personalWatch') && args ? [key,...Object.values(args)].join(' ').trim() : key})}));
vi.mock('@iconify/react',()=>({Icon:()=>null}));
vi.mock('./MarkdownContent',()=>({MarkdownContent:({content}:{content:string})=><div>{content}</div>}));
vi.mock('./PersonalAgentFiles',()=>({PersonalAgentFiles:()=>null}));
vi.mock('./PersonalAgentComputer',()=>({PersonalAgentBrowserSessionCard:()=>null}));
vi.mock('./PersonalAgentBrowser',()=>({PersonalAgentBrowserControl:()=>null}));
vi.mock('./PersonalAgentResults',()=>({PersonalAgentResults:({turnId}:{turnId?:string})=>
  <div data-testid="saved-result" data-turn={turnId}>Saved plan file</div>}));

const now='2026-10-07T12:00:00Z';
const receipt = (status:string, id=status):PersonalGoogleAction => ({
  id, status, sourceRoomId:'task',sourceTurnId:'run',kind:'email.send', title:'Email '+id, account:'owner@example.com',
  data:{},createdAt:now,updatedAt:now,expiresAt:new Date(Date.now()+600000).toISOString(),
});
const searchResult={results:[{url:'https://example.com/resort',title:'Resort opening dates',excerpts:['December opening confirmed.']}],warnings:[],truncated:false};
function detail():PersonalAgentTaskDetail {
  return {
    room:{id:'task',name:'December ski trip',creatorId:'owner',createdAt:now,personalAgentTaskStatus:'complete'},
    task:{kind:'plan',prompt:'Give me ski trip options'},requests:[],actions:[],hasMore:false,canRetry:false,
    turns:[{id:'run',roomId:'task',status:'complete',startedAt:now,updatedAt:now,backend:'codex-app-server',assistantName:'My Agent',finalMessageId:'answer'}],
    messages:[
      {id:'plan',roomId:'task',turnId:'run',clientId:'owner',timestamp:now,messageType:'tool_call',toolName:'update_plan',toolArgs:{plan:[{step:'Compare resorts',status:'completed'}]},content:''},
      {id:'search',roomId:'task',clientId:'owner',timestamp:now,messageType:'tool_call',toolName:'search_web',toolCallId:'search-call',content:''},
      {id:'receipt',roomId:'task',clientId:'owner',timestamp:now,messageType:'tool_result',toolCallId:'search-call',content:JSON.stringify(searchResult)},
      {id:'progress',roomId:'task',clientId:'owner',turnId:'run',timestamp:now,messageType:'ai',content:'Checking resort dates'},
      {id:'answer',roomId:'task',clientId:'owner',turnId:'run',timestamp:now,messageType:'ai',content:'Three confirmed ski trip options'},
    ],
    files:[{id:'pdf',name:'Ski trip.pdf',byteSize:200,pageCount:1,fields:[],source:'task',createdAt:now}],
  };
}
beforeEach(()=>{
  localStorage.setItem('clientId','owner');
  vi.clearAllMocks();
  api.readPersonalAgentTask.mockReset().mockResolvedValue(detail());
  api.readPersonalAgentTaskHistory.mockReset();
});
afterEach(()=>{cleanup();localStorage.clear();});
const open=()=>render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);

it.each([
  ['change','','personalWatchChange'],
  ['contains','In stock','personalWatchContainsSummary In stock'],
  ['price_below','90','personalWatchPriceSummary 90'],
] as const)('shows the %s watch condition and a single page link instead of a generated prompt and empty runs',async(condition,value,summary)=>{
  const url='http://127.0.0.1:8080/stock',prompt=`Watch ${url}. Notify me when it changes.`;
  const data:PersonalAgentTaskDetail={
    room:{...detail().room,name:'Stock',personalAgentTaskKind:'monitor',personalAgentTaskStatus:'scheduled'},
    task:{kind:'monitor',prompt},watch:{id:'watch',roomId:'task',title:'Stock',url,condition,value,
      intervalMinutes:15,status:'active',checks:2,failures:1,lastCheckedAt:now,lastExcerpt:'Available for $90',
      error:'Latest check failed',createdAt:now,updatedAt:now},
    turns:[],messages:[],actions:[],requests:[],hasMore:false,canRetry:false,
  };
  api.readPersonalAgentTask.mockResolvedValue(data);
  open();
  await screen.findByRole('heading',{name:'personalAgentTracking'});
  expect(screen.queryByText(prompt)).toBeNull();
  expect(screen.queryByTestId('personal-task-timeline')).toBeNull();
  expect(screen.getByText(summary)).toBeTruthy();
  expect(screen.getByText('personalWatchSourceChecks 15 2')).toBeTruthy();
  const stamp=new Date(now).toLocaleString('zh');
  expect(screen.getByText(stamp)).toBeTruthy();
  expect(screen.getByText('personalWatchLastChecked '+stamp)).toBeTruthy();
  expect(screen.getByText('Available for $90')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe('Latest check failed');
  expect(screen.getByRole('button',{name:'personalAgentPause'})).toBeTruthy();
  expect(screen.getByRole('button',{name:'personalTaskCancel'})).toBeTruthy();
  expect(screen.getByRole('link',{name:url}).getAttribute('href')).toBe(url);
  expect(screen.getAllByText(url)).toHaveLength(1);
});

it('opens the source title or URL directly and keeps the excerpt outside each link',async()=>{
  const data=detail(), first=searchResult.results[0], url='https://example.org/'+ 'trip'.repeat(70);
  data.messages[2].content=JSON.stringify({results:[first,{url,title:'   '}]});
  api.readPersonalAgentTask.mockResolvedValue(data);
  open();
  const sources=within(await screen.findByTestId('personal-task-sources'));
  expect(screen.getByText(data.task!.prompt)).toBeTruthy();
  expect(sources.queryByText('personalTaskOpenSource')).toBeNull();
  const links=sources.getAllByRole('link');
  expect(links).toEqual([sources.getByRole('link',{name:first.title}),sources.getByRole('link',{name:url})]);
  expect(links.map(link=>link.getAttribute('href'))).toEqual([first.url,url]);
  expect(sources.getByText(first.excerpts[0]).closest('a')).toBeNull();
  for(const link of links){
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  }
});

describe('task history refresh', () => {
  it('does not present an internal continuation as the user prompt on a partial page', async () => {
    const data = detail();
    data.task = undefined;
    data.hasMore = true;
    data.requests = [{
      id:'answered', roomId:'task', turnId:'previous', question:'Which city?', createdAt:now, answeredAt:now,
      fields:[], answer:{text:'Vancouver', fields:{}},
    }];
    data.actions = [{...receipt('succeeded'), sourceTurnId:'previous'}];
    data.messages.unshift({
      id:'automatic', roomId:'task', clientId:'owner', turnId:'run', timestamp:now, messageType:'text',
      content:'Internal continuation summary',
      codeAgentQueuedInput:{state:'started', turnId:'run', queuedAt:now, updatedAt:now, personalAgentContinuation:true},
    }, {
      id:'later', roomId:'task', clientId:'owner', timestamp:now, messageType:'text', content:'Later queued follow-up',
      codeAgentQueuedInput:{state:'queued', queuedAt:now, updatedAt:now},
    });
    api.readPersonalAgentTask.mockResolvedValue(data);
    await act(async () => { open(); });
    expect(screen.getByText('Three confirmed ski trip options')).toBeTruthy();
    expect(screen.queryByText('Internal continuation summary')).toBeNull();
    expect(screen.queryByText('Later queued follow-up')).toBeNull();
    expect(screen.getByText('personalTaskMoreHistory')).toBeTruthy();
    const saved = screen.getByText('Which city?').closest('details')!;
    expect(saved.open).toBe(false);
    fireEvent.click(saved.querySelector('summary')!);
    expect(saved.open).toBe(true);
    expect(within(saved).getByText('Vancouver')).toBeTruthy();
    expect(screen.getByText('Email succeeded')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'personalTaskContinue'})).toBeNull();
  });

  // The server returns every turn header, but only the requested page of messages.
  function page(first: number, last: number, total = last) {
    const data = detail();
    const turn = data.turns[0], answer = data.messages.at(-1)!;
    data.turns = Array.from({length:total}, (_,i) => ({...turn, id:'t'+(i+1), finalMessageId:'m'+(i+1)}));
    data.messages = data.turns.slice(first-1,last).map(item => ({
      ...answer, id:item.finalMessageId!, turnId:item.id, content:'Answer '+item.id,
    }));
    if (first === 1) data.messages.unshift(...detail().messages.slice(1,3).map(message=>({...message,turnId:'t1'})));
    data.hasMore = first > 1;
    return data;
  }
  const more = () => fireEvent.click(screen.getByText('personalTaskMoreHistory'));
  const refresh = () => act(async () => { fireEvent.focus(window); });

  it('shows only the currently loaded runs on a partial timeline',async()=>{
    api.readPersonalAgentTask.mockResolvedValue(page(102,201));
    await act(async()=>{open();});
    const timeline=screen.getByTestId('personal-task-timeline');
    expect(timeline.querySelectorAll('article')).toHaveLength(100);
    expect(timeline.querySelector('article p')?.textContent).toBe('Answer t102');
  });

  it('keeps statuses in the loaded window and never guesses a missing turn boundary',async()=>{
    const data=page(3,6);
    data.messages=data.messages.filter(message=>message.turnId!=='t4');
    const next=page(2,6);
    next.messages[0].turnId=undefined;
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockResolvedValue(next);
    await act(async()=>{open();});
    const timeline=screen.getByTestId('personal-task-timeline');
    expect(timeline.querySelectorAll('article')).toHaveLength(4);
    await refresh();
    expect(timeline.querySelectorAll('article')).toHaveLength(6);
    expect(screen.getByText('Answer t6')).toBeTruthy();
  });

  it('keeps the snapshot retry and the focused button when an older page succeeds',async()=>{
    api.readPersonalAgentTask.mockResolvedValueOnce(page(5,6)).mockRejectedValueOnce({status:503});
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(3,4));
    await act(async()=>{open();});
    await refresh();
    const button=screen.getByText('personalTaskMoreHistory');
    await act(async()=>{button.focus();more();});
    expect(screen.getByText('Answer t3')).toBeTruthy();
    expect(screen.getByText('personalTaskRefreshFailed')).toBeTruthy();
    expect(screen.getByRole('button',{name:'refresh'})).toBeTruthy();
    expect(screen.getByText('personalTaskHistoryLoaded')).toBeTruthy();
    expect(document.activeElement).toBe(button);
  });

  it('keeps history errors and keyboard focus at the timeline even across independent refreshes',async()=>{
    const failure=Object.assign(new Error('History request unavailable'),{status:503});
    api.readPersonalAgentTask.mockResolvedValueOnce(page(3,4))
      .mockRejectedValueOnce(new Error('Snapshot failed')).mockResolvedValue(page(4,5));
    api.readPersonalAgentTaskHistory.mockRejectedValueOnce(failure).mockResolvedValueOnce(page(1,2));
    await act(async()=>{open();});
    const timeline=screen.getByTestId('personal-task-timeline');
    const button=screen.getByText('personalTaskMoreHistory');
    await act(async()=>{button.focus(); more();});
    expect(within(timeline).queryByRole('alert')?.textContent).toBe('personalTaskHistoryFailed');
    expect(document.activeElement).toBe(within(timeline).getByText('retry'));
    await refresh();
    expect(screen.getByText('personalTaskRefreshFailed')).toBeTruthy();
    await act(async()=>{fireEvent.click(screen.getByText('refresh'));});
    expect(screen.getByText('Answer t5')).toBeTruthy();
    await act(async()=>{button.focus();fireEvent.click(within(timeline).getByText('retry'));});
    expect(api.readPersonalAgentTaskHistory.mock.calls).toEqual(Array(2).fill(['owner','task','m3',undefined]));
    expect(screen.getByText('Answer t1')).toBeTruthy();
    expect(document.activeElement).toBe(within(timeline).getByText('personalTaskRuns'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('replaces a stale cursor and all earlier messages instead of joining to an overlapping snapshot',async()=>{
    const conflict=Object.assign(new Error('Stale anchor'),{status:409});
    api.readPersonalAgentTask.mockResolvedValueOnce(page(5,6)).mockResolvedValue(page(5,7));
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(3,4)).mockRejectedValueOnce(conflict);
    await act(async()=>{open();});
    await act(async()=>{more();});
    expect(screen.getByText('Answer t3')).toBeTruthy();
    await act(async()=>{more();});
    expect(screen.queryByText('Answer t3')).toBeNull();
    expect(screen.getByText('Answer t7')).toBeTruthy();
    expect(screen.getByText('personalTaskMoreHistory')).toBeTruthy();
  });

  it('retries the snapshot and not the lost anchor after an offline recovery',async()=>{
    api.readPersonalAgentTask.mockResolvedValueOnce(page(5,6))
      .mockRejectedValueOnce({status:503}).mockResolvedValue(page(5,7));
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(3,4)).mockRejectedValueOnce({status:409});
    await act(async()=>{open();});
    await act(async()=>{more();});
    await act(async()=>{more();});
    const timeline=screen.getByTestId('personal-task-timeline');
    expect(within(timeline).getByText('Answer t3')).toBeTruthy();
    await act(async()=>{fireEvent.click(within(timeline).getByText('retry'));});
    expect(api.readPersonalAgentTaskHistory).toHaveBeenCalledTimes(2);
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('Answer t3')).toBeNull();
    expect(screen.getByText('Answer t7')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('paginates the selected question without moving focus out of the answer',async()=>{
    const data=page(3,4);
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=[{id:'question',roomId:'task',turnId:'t4',question:'Airport?',fields:[],createdAt:now}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    let finish!:()=>void;
    api.readPersonalAgentTaskHistory.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve(page(1,2));}));
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" requestId="question" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);
    await screen.findByText('Airport?');
    const button=screen.getByText('personalTaskMoreHistory');
    await act(async()=>{button.focus(); more();});
    expect(document.activeElement).toBe(button);
    expect(api.readPersonalAgentTaskHistory).toHaveBeenCalledWith('owner','task','m3','question');
    const answer=screen.getByRole('textbox');
    answer.focus();
    fireEvent.change(answer,{target:{value:'YVR'}});
    await act(async()=>finish());
    expect(document.activeElement).toBe(answer);
    expect(screen.getByDisplayValue('YVR')).toBeTruthy();
    expect(screen.getByText('Answer t1')).toBeTruthy();
  });

  it('keeps the newest evidence for a repeated URL when older turns are prepended', async () => {
    const recent = page(101,200);
    recent.messages.push(...detail().messages.slice(1,3).map(message=>({
      ...message, id: 'latest-'+message.id, turnId:'t200', toolCallId:'latest-search',
      content: message.messageType==='tool_result' ? JSON.stringify({results:[
        {...searchResult.results[0], title:'Updated opening dates', excerpts:['Now open in November.']},
      ]}) : '',
    })));
    api.readPersonalAgentTask.mockResolvedValueOnce(recent);
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(1,100,200));
    await act(async () => { open(); });
    await screen.findByText('Now open in November.');
    await act(async () => { more(); });
    const sources = screen.getByTestId('personal-task-sources');
    expect(sources.querySelectorAll('a')).toHaveLength(1);
    expect(sources.textContent).toContain('Updated opening dates');
    expect(sources.textContent).toContain('Now open in November.');
    expect(sources.textContent).not.toContain('December opening confirmed.');
  });

  it('keeps all 201 answers when a refresh shifts the latest page after loading history', async () => {
    const latest = page(102,201);
    latest.messages[0].content = 'Updated t102';
    api.readPersonalAgentTask.mockResolvedValueOnce(page(101,200)).mockResolvedValue(latest);
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(1,100,200));
    await act(async () => { open(); });
    await act(async () => { more(); });
    expect(api.readPersonalAgentTaskHistory.mock.calls[0][2]).toBe('m101');
    expect(screen.getAllByText(/^Answer t/)).toHaveLength(200);
    await refresh();
    const timeline = screen.getByTestId('personal-task-timeline');
    expect(within(timeline).getAllByText(/personalTaskSucceeded/)).toHaveLength(201);
    expect([...timeline.querySelectorAll('article p')].map(item=>item.textContent))
      .toEqual(Array.from({length:200}, (_,i) => i === 101 ? 'Updated t102' : 'Answer t'+(i+1)));
    expect(screen.getByTestId('personal-task-outcome').textContent).toBe('Answer t201');
    expect(screen.getByText('Resort opening dates')).toBeTruthy();
    expect(screen.queryByText('personalTaskMoreHistory')).toBeNull();
  });

  it.each(['empty','unrelated'])('resets old sources and pagination on an %s snapshot', async kind => {
    const next = kind === 'empty' ? {...detail(),turns:[],messages:[]} : page(201,300);
    api.readPersonalAgentTask.mockResolvedValueOnce(page(101,200)).mockResolvedValue(next);
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(1,100,200));
    await act(async () => { open(); });
    await act(async () => { more(); });
    expect(screen.getByText('Resort opening dates')).toBeTruthy();
    await refresh();
    expect(screen.queryByText('Resort opening dates')).toBeNull();
    expect(screen.queryByText('Answer t1')).toBeNull();
    expect(Boolean(screen.queryByText('personalTaskMoreHistory'))).toBe(next.hasMore);
  });

  it.each([201,300])('only prepends a delayed page if its boundary still exists at turn %i', async total => {
    let finish!: (data:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockResolvedValueOnce(page(101,200)).mockResolvedValue(page(total-99,total));
    api.readPersonalAgentTaskHistory.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    await act(async () => { open(); });
    more();
    await refresh();
    await act(async () => finish(page(1,100,200)));
    expect(Boolean(screen.queryByText('Resort opening dates'))).toBe(total === 201);
    expect(Boolean(screen.queryByText('personalTaskMoreHistory'))).toBe(total === 300);
    expect(screen.getByTestId('personal-task-outcome').textContent).toBe('Answer t'+total);
  });

  it.each([401,403,404])('clears the view on a page %i and ignores a late snapshot', async status => {
    let deny!: () => void, finish!: (data:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockResolvedValueOnce(page(2,3)).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.readPersonalAgentTaskHistory.mockReturnValueOnce(new Promise((_,reject)=>{deny=()=>reject({status});}));
    await act(async () => { open(); });
    more();
    await refresh();
    await act(async () => deny());
    await act(async () => finish(page(2,3)));
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(screen.queryByTestId('saved-result')).toBeNull();
    expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
  });

  it('does not restore old pages or their sources after access is restored', async () => {
    api.readPersonalAgentTask.mockResolvedValueOnce(page(3,4)).mockRejectedValueOnce({status:403}).mockResolvedValue(page(3,4));
    api.readPersonalAgentTaskHistory.mockResolvedValueOnce(page(1,2,4));
    await act(async () => { open(); });
    await act(async () => { more(); });
    expect(screen.getByText('Resort opening dates')).toBeTruthy();
    await refresh();
    expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByText('retry')); });
    expect(screen.getByText('personalTaskMoreHistory')).toBeTruthy();
    expect(screen.queryByText('Resort opening dates')).toBeNull();
    expect(screen.queryByText('Answer t1')).toBeNull();
  });
});

describe('task controls and confirmation reads',()=>{
  function running(){
    const data=detail();
    data.room.personalAgentTaskStatus='running';
    data.turns[0].status='running';
    delete data.turns[0].finalMessageId;
    return data;
  }
  const failure=(status:number)=>Object.assign(new Error('Request interrupted'),{status});
  const click=(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}));});

  function monitor(status:'active'|'paused',controlVersion:string):PersonalAgentTaskDetail {
    return {
      room:{...detail().room,name:'Tickets',personalAgentTaskKind:'monitor',personalAgentTaskStatus:status==='active'?'scheduled':'paused'},
      watch:{id:'watch',roomId:'task',title:'Tickets',url:'https://example.org',condition:'change',value:'',
        intervalMinutes:15,checks:2,failures:0,createdAt:now,updatedAt:now,status,controlVersion},
      turns:[],messages:[],actions:[],requests:[],hasMore:false,canRetry:false,
    };
  }

  it('refreshes a conflicting watch once and leaves the next action to the user',async()=>{
    const paused=monitor('paused','0:paused');
    api.readPersonalAgentTask.mockResolvedValueOnce(monitor('active','0:active')).mockResolvedValueOnce(paused);
    api.controlPersonalAgentTask.mockRejectedValueOnce(failure(409));
    await act(async()=>{open();});
    screen.getByRole('button',{name:'personalTaskCancel'}).focus();
    await click('personalTaskCancel');
    expect(api.controlPersonalAgentTask.mock.calls).toEqual([['owner','task','cancel','0:active']]);
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toBe('personalWatchChanged');
    expect(screen.getByText('personalAgentPaused')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByText('Tickets'));
    const active=monitor('active','1:active');
    api.controlPersonalAgentTask.mockResolvedValueOnce({room:active.room});
    api.readPersonalAgentTask.mockResolvedValueOnce(active);
    await click('personalAgentResume');
    expect(api.controlPersonalAgentTask).toHaveBeenLastCalledWith('owner','task','resume','0:paused');
    expect(screen.queryByText('personalWatchChanged')).toBeNull();
  });

  it('keeps stale controls locked after a conflict read fails, then uses the refreshed version',async()=>{
    api.readPersonalAgentTask.mockResolvedValueOnce(monitor('active','0:active')).mockRejectedValueOnce(failure(503))
      .mockResolvedValueOnce(monitor('active','2:active'));
    api.controlPersonalAgentTask.mockRejectedValueOnce(failure(409)).mockRejectedValueOnce(failure(403));
    await act(async()=>{open();});
    await click('personalTaskCancel');
    expect(screen.getByText('personalTaskRefreshFailed')).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalTaskCancel'})).toHaveProperty('disabled',true);
    await click('refresh');
    expect(api.controlPersonalAgentTask).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toBe('personalWatchChanged');
    await click('personalAgentPause');
    expect(api.controlPersonalAgentTask).toHaveBeenLastCalledWith('owner','task','pause','2:active');
    expect(screen.getByRole('alert').textContent).toBe('personalPendingUnavailable');
    expect(screen.queryByText('Tickets')).toBeNull();
  });

  it('clears the watch when the conflict refresh loses access',async()=>{
    const onUnavailable=vi.fn();
    api.readPersonalAgentTask.mockResolvedValueOnce(monitor('active','0:active')).mockRejectedValueOnce(failure(401));
    api.controlPersonalAgentTask.mockRejectedValueOnce(failure(409));
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onUnavailable={onUnavailable} onClose={vi.fn()} onSubmit={vi.fn()}/>);
    await screen.findByText('Tickets');
    await click('personalAgentPause');
    expect(onUnavailable).toHaveBeenCalledWith(false,401);
    expect(screen.getByRole('alert').textContent).toBe('personalPendingUnavailable');
    expect(screen.queryByText('Tickets')).toBeNull();
    expect(api.controlPersonalAgentTask).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pause','personalAgentPause','paused','personalTaskPausing'],
    ['cancel','personalTaskCancel','cancelled','personalAgentStopped'],
  ] as const)('keeps an acknowledged %s when the follow-up read fails',async(action,button,status,label)=>{
    const data=running();
    const room={...data.room,personalAgentTaskStatus:status,personalAgentTaskControl:status};
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockRejectedValueOnce(failure(503))
      .mockResolvedValue({...data,room,turns:[{...data.turns[0],status:'cancelled'}]});
    api.controlPersonalAgentTask.mockResolvedValueOnce({room});
    await act(async()=>{open();});
    await click(button);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('personalTaskRefreshFailed')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'personalAgentPause'})).toBeNull();
    if(action==='pause') expect(screen.getByRole('button',{name:'personalAgentResume'})).toHaveProperty('disabled',true);
    const cancel=screen.queryByRole('button',{name:'personalTaskCancel'});
    if(cancel) expect(cancel).toHaveProperty('disabled',true);
    await click('refresh');
    expect(api.controlPersonalAgentTask.mock.calls).toEqual([['owner','task',action]]);
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('personalTaskRefreshFailed')).toBeNull();
    if(action==='pause') expect(screen.getByRole('button',{name:'personalAgentResume'})).toHaveProperty('disabled',false);
    else expect(screen.getByText('personalAgentStopped')).toBeTruthy();
  });

  it('checks the task without replaying a control whose outcome was not received',async()=>{
    api.readPersonalAgentTask.mockResolvedValueOnce(running()).mockRejectedValue(failure(503));
    api.controlPersonalAgentTask.mockRejectedValueOnce(failure(503));
    await act(async()=>{open();});
    await click('personalTaskCancel');
    expect(screen.getByText('Request interrupted')).toBeTruthy();
    for(const old of screen.queryAllByRole('button',{name:/personalTaskCancel|personalAgentPause/})) {
      expect(old).toHaveProperty('disabled',true);
    }
    const reads=api.readPersonalAgentTask.mock.calls.length;
    api.readPersonalAgentTask.mockResolvedValueOnce(detail());
    await click('refresh');
    expect(api.controlPersonalAgentTask.mock.calls).toEqual([['owner','task','cancel']]);
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(reads+1);
    expect(screen.getByTestId('personal-task-outcome')).toBeTruthy();
    expect(screen.queryByText('Request interrupted')).toBeNull();
  });

  it.each([401,403,404])('drops old content and a pending history page on control %i',async status=>{
    const onUnavailable=vi.fn();
    let finish!:(value:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockResolvedValueOnce({...running(),hasMore:true});
    api.readPersonalAgentTaskHistory.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    api.controlPersonalAgentTask.mockRejectedValueOnce(failure(status));
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onUnavailable={onUnavailable} onClose={vi.fn()} onSubmit={vi.fn()}/>);
    await screen.findByTestId('saved-result');
    await click('personalTaskMoreHistory');
    await click('personalAgentPause');
    const earlier={...detail().messages.at(-1)!,id:'old',content:'Old page'};
    await act(async()=>finish({...detail(),messages:[earlier]}));
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
    expect(screen.queryByText('December ski trip')).toBeNull();
    expect(screen.queryByText('Old page')).toBeNull();
    expect(screen.queryByTestId('saved-result')).toBeNull();
    expect(screen.queryByRole('button',{name:/personalAgentPause|personalTaskCancel/})).toBeNull();
  });

  it('ignores a late control response after a history read lost access',async()=>{
    let deny!:()=>void, finish!:()=>void;
    const data={...running(),hasMore:true};
    api.readPersonalAgentTask.mockResolvedValueOnce(data);
    api.readPersonalAgentTaskHistory.mockReturnValueOnce(new Promise((_,reject)=>{deny=()=>reject(failure(403));}));
    api.controlPersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{
      finish=()=>resolve({room:{...data.room,personalAgentTaskStatus:'paused',personalAgentTaskControl:'paused'}});
    }));
    await act(async()=>{open();});
    await click('personalTaskMoreHistory');
    await click('personalAgentPause');
    await act(async()=>deny());
    await act(async()=>finish());
    expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
    expect(screen.queryByTestId('saved-result')).toBeNull();
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(1);
    expect(api.readPersonalAgentTaskHistory).toHaveBeenCalledTimes(1);
  });
});

describe('task answer revalidation',()=>{
  const question={id:'station',roomId:'task',turnId:'run',question:'Which station?',fields:[],createdAt:now};
  const waiting=detail();
  waiting.room.personalAgentTaskStatus='waiting_input';
  waiting.requests=[question];
  const failure=(status:number)=>Object.assign(new Error('Request rejected'),{status});
  const submit=()=>act(async()=>{fireEvent.click(screen.getByText('personalTaskContinue'));});
  async function start(requestId?:string,task=waiting) {
    api.readPersonalAgentTask.mockResolvedValue(task);
    const props={clientId:'owner',roomId:'task',requestId,isOpen:true,onClose:vi.fn(),onSubmit:vi.fn(),onUnavailable:vi.fn(),onAnswered:vi.fn()};
    const view=render(<PersonalAgentTaskDetailView {...props}/>);
    const input=within(await screen.findByRole('form',{name:question.question})).getByLabelText('personalTaskAnswer');
    fireEvent.change(input,{target:{value:'North'}});
    return {props,view,input};
  }

  it.each([401,403,404])('withdraws an answer after POST %i and keeps only a missing question’s draft',async status=>{
    const {props}=await start(question.id);
    props.onSubmit.mockRejectedValueOnce(failure(status));
    await submit();
    expect(screen.queryByText(waiting.room.name)).toBeNull();
    expect(screen.queryByText('personalTaskContinue')).toBeNull();
    expect(screen.queryByTestId('saved-result')).toBeNull();
    expect(screen.queryByDisplayValue('North')).toBeNull();
    if (status===404) {
      expect(props.onUnavailable).toHaveBeenCalledWith(true,404);
      expect(screen.getByTestId('personal-answer-draft').textContent).toContain('North');
    }
    else {
      expect(props.onUnavailable).toHaveBeenCalledExactlyOnceWith(false,status);
      expect(screen.queryByText(question.question)).toBeNull();
      expect(screen.queryByTestId('personal-answer-draft')).toBeNull();
    }
    expect(props.onSubmit).toHaveBeenCalledOnce();
    expect(props.onAnswered).not.toHaveBeenCalled();
  });

  it('keeps only the local draft after a refresh loses the question, then clears it on denial',async()=>{
    const {props}=await start();
    api.readPersonalAgentTask.mockRejectedValueOnce(failure(404)).mockRejectedValue(failure(403));
    await act(async()=>{fireEvent.focus(window);});
    expect(props.onUnavailable).toHaveBeenCalledWith(true,404);
    expect(screen.getByTestId('personal-answer-draft').textContent).toContain('North');
    expect(screen.queryByText(waiting.room.name)).toBeNull();
    await act(async()=>{fireEvent.click(screen.getByText('retry'));});
    expect(props.onUnavailable).toHaveBeenLastCalledWith(false,403);
    expect(screen.queryByTestId('personal-answer-draft')).toBeNull();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it.each(['close','room','account','denial','restored'])('ignores a late successful answer after %s',async action=>{
    const {props,view}=await start();
    let finish!:()=>void;
    props.onSubmit.mockReturnValueOnce(new Promise<void>(resolve=>{finish=resolve;}));
    await submit();
    if (action==='denial' || action==='restored') {
      api.readPersonalAgentTask.mockRejectedValueOnce(failure(403));
      await act(async()=>{fireEvent.focus(window);});
      expect(props.onUnavailable).toHaveBeenCalledOnce();
      if (action==='restored') await act(async()=>{fireEvent.click(screen.getByText('retry'));});
    } else {
      const next=action==='close'?{isOpen:false}:action==='room'?{roomId:'other'}:{clientId:'other'};
      await act(async()=>{view.rerender(<PersonalAgentTaskDetailView {...props} {...next}/>);});
    }
    const reads=api.readPersonalAgentTask.mock.calls.length;
    await act(async()=>finish());
    expect(props.onAnswered).not.toHaveBeenCalled();
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(reads);
    expect(screen.queryByDisplayValue('North')).toBeNull();
    expect(screen.queryByText('personalPendingAnswered')).toBeNull();
  });

  it('still confirms an answer across an ordinary refresh',async()=>{
    const {props}=await start();
    let finish!:()=>void;
    props.onSubmit.mockReturnValueOnce(new Promise<void>(resolve=>{finish=resolve;}));
    await submit();
    await act(async()=>{fireEvent.focus(window);});
    await act(async()=>finish());
    expect(props.onAnswered).toHaveBeenCalledOnce();
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('personal-saved-answer').textContent).toContain('North');
  });

  it('checks a 409 once, then keeps a copy of the answer when the task was paused elsewhere',async()=>{
    const {props,input}=await start();
    props.onSubmit.mockRejectedValueOnce(failure(409));
    let finish!:(data:PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    await submit();
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(2);
    fireEvent.submit(input.closest('form')!);
    expect(props.onSubmit).toHaveBeenCalledOnce();
    await act(async()=>finish({...waiting,room:{...waiting.room,personalAgentTaskStatus:'paused',personalAgentTaskControl:'paused'}}));
    expect(screen.getByTestId('personal-answer-draft').textContent).toContain('North');
    expect(screen.queryByText('personalTaskContinue')).toBeNull();
    expect(screen.queryByText('Request rejected')).toBeNull();
  });

  it('keeps the conflicted form locked until the latest read without blocking a second question',async()=>{
    const other={...question,id:'date',question:'Which day?'};
    const task={...waiting,requests:[question,other]};
    const {props,input}=await start(undefined,task);
    const second=screen.getByRole('form',{name:other.question});
    fireEvent.change(within(second).getByLabelText('personalTaskAnswer'),{target:{value:'Friday'}});
    props.onSubmit.mockRejectedValueOnce(failure(409)).mockResolvedValueOnce(undefined);
    let earlier!:()=>void,latest!:()=>void;
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{earlier=()=>resolve(task);}))
      .mockReturnValueOnce(new Promise(resolve=>{latest=()=>resolve(waiting);}));
    await act(async()=>{fireEvent.submit(input.closest('form')!);});
    await act(async()=>{fireEvent.submit(second);});
    expect(props.onSubmit).toHaveBeenLastCalledWith(other,{text:'Friday',fields:{}});
    await act(async()=>earlier());
    expect(within(input.closest('form')!).getByRole('button')).toHaveProperty('disabled',true);
    fireEvent.submit(input.closest('form')!);
    expect(props.onSubmit).toHaveBeenCalledTimes(2);
    await act(async()=>latest());
    expect(within(input.closest('form')!).getByRole('button')).toHaveProperty('disabled',false);
    expect(screen.getByDisplayValue('North')).toBe(input);
    expect(screen.getByTestId('personal-saved-answer').textContent).toContain('Friday');
    expect(props.onAnswered).toHaveBeenCalledOnce();
  });

  it.each(['accepted','different'])('preserves only unsaved drafts when the answer is %s and the task goes missing',async response=>{
    const other={...question,id:'date',question:'Which day?'};
    const {props,input}=await start(undefined,{...waiting,requests:[question,other]});
    const second=screen.getByRole('form',{name:other.question});
    fireEvent.change(within(second).getByLabelText('personalTaskAnswer'),{target:{value:'Friday'}});
    if (response==='different') {
      const {PersonalAgentAnswerConflict}=await import('../utils/personalAgent');
      props.onSubmit.mockRejectedValueOnce(new PersonalAgentAnswerConflict({text:'South',fields:{}}));
    }
    api.readPersonalAgentTask.mockRejectedValue(failure(404));
    await act(async()=>{fireEvent.submit(input.closest('form')!);});
    expect(screen.getByText('Friday')).toBeTruthy();
    expect(Boolean(screen.queryByText('North'))).toBe(response==='different');
    expect(screen.queryByText('South')).toBeNull();
    expect(screen.queryByText('personalTaskContinue')).toBeNull();
    expect(props.onUnavailable).toHaveBeenCalledWith(true,404);
  });

  it('requires a successful read after a conflict, but keeps an ordinary offline answer editable',async()=>{
    const {props,input}=await start(question.id);
    props.onSubmit.mockRejectedValueOnce(failure(503)).mockRejectedValueOnce(failure(409));
    await submit();
    expect(screen.getByDisplayValue('North')).toBe(input);
    expect(screen.getByText('Request rejected')).toBeTruthy();
    expect(api.readPersonalAgentTask).toHaveBeenCalledOnce();
    api.readPersonalAgentTask.mockRejectedValue(failure(503));
    await submit();
    expect(screen.getByRole('button',{name:'personalTaskContinue'})).toHaveProperty('disabled',true);
    expect(screen.getByRole('alert').textContent).toBe('personalPendingLoadFailed');
    api.readPersonalAgentTask.mockResolvedValue(waiting);
    await act(async()=>{fireEvent.click(screen.getByText('refresh'));});
    expect(screen.getByDisplayValue('North')).toBe(input);
    expect(screen.getByRole('button',{name:'personalTaskContinue'})).toHaveProperty('disabled',false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(props.onSubmit).toHaveBeenCalledTimes(2);
    expect(api.readPersonalAgentTask).toHaveBeenLastCalledWith('owner','task',undefined,question.id);
  });
});

describe('OpenMuse task detail layout',()=>{
  it('calls onLoaded once per displayed task and never for an obsolete response or load error', async () => {
    const onLoaded=vi.fn(),onClose=vi.fn(),onSubmit=vi.fn();
    const renderFor=(clientId:string,roomId:string)=><PersonalAgentTaskDetailView {...{clientId,roomId,onLoaded,onClose,onSubmit}} isOpen/>;
    let finish!: (value: PersonalAgentTaskDetail)=>void;
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}))
      .mockRejectedValueOnce(Object.assign(new Error('Unavailable'),{status:404}));
    const view=render(renderFor('previous','other'));
    view.rerender(renderFor('owner','task'));
    await screen.findByText('personalPendingUnavailable');
    await act(async()=>finish(detail()));
    expect(onLoaded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'retry'}));
    await screen.findByTestId('personal-task-outcome');
    expect(onLoaded).toHaveBeenCalledTimes(1);
    await act(async()=>{fireEvent.focus(window);});
    expect(onLoaded).toHaveBeenCalledTimes(1);
  });

  it.each([false,true])('validates the selected answer without losing the original text (fields %s)', async pdf=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    const request:PersonalAgentTaskDetail['requests'][number]={id:'q',roomId:'task',turnId:'run',question:'Departure',createdAt:now,
      fields:pdf ? [{name:'Express',type:'checkbox'},{name:'Station',type:'text'}] : []};
    data.requests=[request];
    api.readPersonalAgentTask.mockResolvedValue(data);
    const onSubmit=vi.fn().mockResolvedValue(undefined);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onClose={()=>{}} onSubmit={onSubmit}/>);
    const form=await screen.findByRole('form',{name:'Departure'});
    const input=within(form).getByRole('textbox') as HTMLInputElement;
    const send=()=>act(async()=>{fireEvent.submit(form);});
    fireEvent.change(input,{target:{value:'   '}});
    await send();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(within(form).getByText('personalTaskAnswerRequired')).toBeTruthy();
    expect(input.getAttribute('aria-describedby')?.split(' ').map(id=>document.getElementById(id)?.textContent)).toContain('personalTaskAnswerRequired');
    if (pdf) expect(within(form).getByRole('textbox',{name:/^Station\*?$/})).toBe(input);
    const limit=pdf?10000:16000;
    const valid=' '+'駅'.repeat(limit-4)+'🚆 ';
    fireEvent.change(input,{target:{value:valid+'X'}});
    await send();
    expect(input.value).toBe(valid+'X');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(within(form).getByText('personalTaskAnswerTooLong')).toBeTruthy();
    fireEvent.change(input,{target:{value:valid}});
    expect(within(form).queryByText('personalTaskAnswerTooLong')).toBeNull();
    const answer=pdf?{text:'',fields:{Express:false,Station:valid}}:{text:valid,fields:{}};
    api.readPersonalAgentTask.mockResolvedValue({...data,requests:[{...request,answer,answeredAt:now}]});
    await send();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(request,answer);
    const receipt=screen.getByTestId('personal-saved-answer');
    const group=receipt.closest('details')!;
    expect(group.open).toBe(false);
    expect(group.querySelector('summary')?.textContent).toContain('Departure');
    expect(receipt.textContent).toContain(valid);
    if(pdf)expect(within(receipt).getByText('personalTaskUnchecked')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('identifies each required answer by question and submits only the selected form', async () => {
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=['Departure city','Departure date'].map(question=>({
      id:question,roomId:'task',turnId:'run',question,fields:[],createdAt:now,
    }));
    api.readPersonalAgentTask.mockResolvedValue(data);
    const onSubmit=vi.fn().mockResolvedValue(undefined);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onClose={()=>{}} onSubmit={onSubmit}/>);
    const city=await screen.findByRole('textbox',{name:'personalTaskAnswer',description:'Departure city'}) as HTMLTextAreaElement;
    const date=screen.getByRole('textbox',{name:'personalTaskAnswer',description:'Departure date'}) as HTMLTextAreaElement;
    expect(city.required && date.required).toBe(true);
    expect(screen.queryByText('personalTaskAnswer')).toBeNull();
    fireEvent.change(city,{target:{value:'Vancouver'}});
    fireEvent.change(date,{target:{value:'Tomorrow'}});
    const dateForm=screen.getByRole('form',{name:'Departure date'});
    await act(async()=>{
      fireEvent.click(within(dateForm).getByRole('button',{name:'personalTaskContinue',description:'Departure date'}));
    });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(data.requests[1],{text:'Tomorrow',fields:{}});
    expect(within(screen.getByRole('form',{name:'Departure city'})).getByLabelText('personalTaskAnswer')).toBe(city);
    expect(city.value).toBe('Vancouver');
  });

  it('keeps each local draft alongside the answer saved while the task was open', async () => {
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=['City','Date'].map(id=>({id,roomId:'task',turnId:'run',question:id,fields:[],createdAt:now}));
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const [city,date]=await screen.findAllByLabelText('personalTaskAnswer');
    expect(document.querySelectorAll('form[data-personal-answer]')).toHaveLength(2);
    fireEvent.change(date,{target:{value:'Tomorrow'}});
    expect(screen.getAllByLabelText('personalTaskAnswer')[1]).toBe(date);
    fireEvent.change(city,{target:{value:'Vancouver'}});
    date.focus();
    api.readPersonalAgentTask.mockResolvedValue({...data,requests:[
      {...data.requests[0],answeredAt:now,answer:{text:'Seattle',fields:{}}}, data.requests[1],
    ]});
    fireEvent.focus(window);
    expect(within(await screen.findByTestId('personal-saved-answer')).getByText('Seattle')).toBeTruthy();
    expect(within(screen.getByTestId('personal-answer-draft')).getByText('Vancouver')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('personalTaskAnswerConflict');
    expect((screen.getByLabelText('personalTaskAnswer') as HTMLTextAreaElement).value).toBe('Tomorrow');
    expect(document.activeElement === date).toBe(true);
    expect(screen.getAllByRole('button',{name:'personalTaskContinue'})).toHaveLength(1);
  });

  it('shows a running task question from a room notification and preserves a confirmed submission during an offline refresh', async () => {
    const data=detail();
    data.room.personalAgentTaskStatus='running';
    data.turns[0].status='running';
    data.requests=[{id:'question',roomId:'task',turnId:'run',question:'Destination',fields:[],createdAt:now}];
    let finish!: ()=>void;
    const onSubmit=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockRejectedValue(new Error('Offline'));
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onClose={()=>{}} onSubmit={onSubmit}/>);
    const field=await screen.findByLabelText('personalTaskAnswer');
    fireEvent.change(field,{target:{value:'Toronto'}});
    const form=field.closest('form')!;
    within(form).getByRole('button').focus();
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(document.activeElement === screen.getByRole('dialog')).toBe(true);
    const close=screen.getByRole('button',{name:'Close'});
    close.focus();
    await act(async()=>finish());
    expect(document.activeElement === close).toBe(true);
    expect(within(screen.getByTestId('personal-saved-answer')).getByText('Toronto')).toBeTruthy();
    expect(document.querySelector('[data-personal-answer]')).toBeNull();
    expect(screen.queryByTestId('personal-answer-draft')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskContinue'})).toBeNull();
  });

  it('keeps the submitted PDF fields for copying even if a later read fails after a conflicting reply', async () => {
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=[{id:'question',roomId:'task',turnId:'run',question:'Confirm form',fileId:'pdf',
      fields:[{name:'Name',type:'text'},{name:'Member',type:'checkbox'}],createdAt:now}];
    const {PersonalAgentAnswerConflict}=await import('../utils/personalAgent');
    const onSubmit=vi.fn().mockRejectedValue(new PersonalAgentAnswerConflict({text:'',fields:{Name:'Lee',Member:false}}));
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockRejectedValue(new Error('Offline'));
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" requestId="question" isOpen onClose={()=>{}} onSubmit={onSubmit}/>);
    fireEvent.change(await screen.findByLabelText('Name'),{target:{value:'Alex'}});
    expect(document.querySelector('form[data-personal-answer]')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox',{name:'Member'}));
    fireEvent.click(screen.getByRole('button',{name:'personalTaskContinue'}));
    const saved=within(await screen.findByTestId('personal-saved-answer'));
    expect(saved.getByText('Lee')).toBeTruthy();
    expect(saved.getByText('personalTaskUnchecked')).toBeTruthy();
    const local=within(screen.getByTestId('personal-answer-draft'));
    expect(document.querySelector('[data-personal-answer]')).toBe(screen.getByTestId('personal-answer-draft'));
    expect(local.getByText('Alex')).toBeTruthy();
    expect(local.getByText('personalTaskChecked')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'personalTaskContinue'})).toBeNull();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it('shows an empty side chat without task controls until a message is actually queued', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const empty: PersonalAgentTaskDetail = {
        room: { id: 'task', name: 'Side chat', creatorId: 'owner', createdAt: now, personalAgentThreadKind: 'task' },
        turns: [], messages: [], requests: [], actions: [], hasMore: false, canRetry: false,
      };
      api.readPersonalAgentTask.mockResolvedValueOnce(empty).mockResolvedValueOnce({
        ...empty, room: { ...empty.room, personalAgentTaskStatus: 'queued' },
      } satisfies PersonalAgentTaskDetail);
      await act(async () => { open(); });
      expect(screen.getByText('Side chat')).toBeTruthy();
      expect(screen.queryByText('personalAgentWorking')).toBeNull();
      expect(screen.queryByText('personalTaskQueued')).toBeNull();
      expect(screen.getByText('personalTaskActivityEmptyHint')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /personalAgentPause|personalAgentResume|personalTaskRetry|personalTaskCancel/ })).toBeNull();

      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(screen.queryByText('personalTaskActivityEmptyHint')).toBeNull();
      expect(screen.getByText('personalTaskQueued')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'personalAgentPause' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'personalTaskCancel' })).toBeTruthy();
      expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps existing files accessible before the first task starts', async () => {
    api.readPersonalAgentTask.mockResolvedValueOnce({
      room: { id: 'task', name: 'Side chat', creatorId: 'owner', createdAt: now, personalAgentThreadKind: 'task' },
      files: detail().files, turns: [], messages: [], requests: [], actions: [], hasMore: false, canRetry: false,
    } satisfies PersonalAgentTaskDetail);
    open();
    expect(await screen.findByText('Ski trip.pdf')).toBeTruthy();
    expect(screen.queryByText('personalAgentWorking')).toBeNull();
  });

  it('never shows another task’s result or actions while loading a new task', async () => {
    const view = open();
    await screen.findByTestId('personal-task-outcome');
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(() => {}));
    view.rerender(<PersonalAgentTaskDetailView clientId="owner" roomId="second" isOpen onClose={() => {}} onSubmit={vi.fn()} />);
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(screen.queryByText('December ski trip')).toBeNull();
  });

  it('waits for a remote worker to stop before enabling an explicit resume', async () => {
    const pausing = detail();
    pausing.room.personalAgentTaskStatus = 'paused';
    pausing.room.personalAgentTaskControl = 'paused';
    pausing.turns[0].status = 'running';
    const stopped = {...pausing, turns: [{...pausing.turns[0], status:'cancelled' as const}]};
    api.readPersonalAgentTask.mockResolvedValueOnce(pausing).mockResolvedValue(stopped);
    api.controlPersonalAgentTask.mockResolvedValue({room:stopped.room});
    open();
    const resume = await screen.findByRole('button',{name:'personalAgentResume'});
    expect((resume as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('personalTaskPausing')).toBeTruthy();
    expect(screen.getByText('personalTaskCancel')).toBeTruthy();
    fireEvent.click(resume);
    await act(async () => { fireEvent.focus(window); });
    expect((resume as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('personalTaskPausing')).toBeNull();
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(resume); });
    expect(api.controlPersonalAgentTask).toHaveBeenCalledWith('owner','task','resume');
  });

  it('does not undo a successful pause when a slower poll finishes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const active = detail();
      active.room.personalAgentTaskStatus = 'scheduled';
      const paused = detail();
      paused.room.personalAgentTaskStatus = 'paused';
      let resolvePoll!: (value: PersonalAgentTaskDetail) => void;
      api.readPersonalAgentTask.mockResolvedValueOnce(active)
        .mockReturnValueOnce(new Promise(resolve => { resolvePoll = resolve; }))
        .mockResolvedValue(paused);
      api.controlPersonalAgentTask.mockResolvedValue({ room: paused.room });
      await act(async () => { open(); });
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(2);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'personalAgentPause' })); });
      expect(screen.getByRole('button', { name: 'personalAgentResume' })).toBeTruthy();
      await act(async () => resolvePoll(active));
      expect(screen.getByRole('button', { name: 'personalAgentResume' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the final outcome and deliverables before sources and timeline without duplicating chat search cards',async()=>{
    const data=detail();
    data.messages.push({...data.messages[1],id:'second-search',toolCallId:'second-call'}, {...data.messages[2],id:'second-receipt',toolCallId:'second-call',content:JSON.stringify({...searchResult,results:[{...searchResult.results[0],title:'Repeated source'}]})});
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const outcome=await screen.findByTestId('personal-task-outcome');
    expect(screen.getAllByText('Three confirmed ski trip options')).toHaveLength(1);
    const files=screen.getByTestId('personal-file-thread-card'),saved=screen.getByTestId('saved-result');
    const sources=screen.getByTestId('personal-task-sources'),timeline=screen.getByTestId('personal-task-timeline');
    for(const [before,after] of [[outcome,files],[files,saved],[saved,sources],[sources,timeline]])expect(before.compareDocumentPosition(after)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(sources).getAllByRole('link')).toHaveLength(1);
    expect(within(sources).getByText('Repeated source')).toBeTruthy();
    expect(within(sources).queryByText('Resort opening dates')).toBeNull();
    expect(within(sources).getByText('December opening confirmed.')).toBeTruthy();
    expect(within(sources).getByRole('link').getAttribute('href')).toBe(searchResult.results[0].url);
    expect(within(timeline).getByText('Checking resort dates')).toBeTruthy();
    expect(within(timeline).queryByText('Three confirmed ski trip options')).toBeNull();
    expect(screen.queryByTestId('personal-search-tool-card')).toBeNull();
  });
  it('shows only a plan issued during the current turn, even after a refresh',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='running';
    const next={...data.turns[0],id:'next',status:'running' as const};
    data.turns.push(next);
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByRole('button',{name:'personalAgentPause'});
    expect(screen.queryByText('Compare resorts')).toBeNull();
    expect(screen.queryByText('personalTaskSteps')).toBeNull();
    const current={...data.messages[0],id:'new-plan',turnId:next.id,toolArgs:{plan:[{step:'Check train times',status:'in_progress'}]}};
    api.readPersonalAgentTask.mockResolvedValue({...data,messages:[...data.messages,current]});
    await act(async()=>{fireEvent.focus(window);});
    expect(await screen.findByText('Check train times')).toBeTruthy();
    expect(screen.queryByText('Compare resorts')).toBeNull();
  });
  it('keeps running commentary in the timeline and retains the pause action',async()=>{
    const data=detail();data.room.personalAgentTaskStatus='running';data.turns[0].status='running';delete data.turns[0].finalMessageId;
    const room={...data.room,personalAgentTaskStatus:'paused',personalAgentTaskControl:'paused'};
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockResolvedValue({...data,room});
    api.controlPersonalAgentTask.mockResolvedValueOnce({room});
    open();await screen.findByText('Compare resorts');
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(within(screen.getByTestId('personal-task-timeline')).getByText('Three confirmed ski trip options')).toBeTruthy();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));});
    expect(api.controlPersonalAgentTask).toHaveBeenCalledWith('owner','task','pause');
  });
  it('translates a confirmed interruption before retry and keeps partial output in the timeline',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='error';
    data.turns[0].status='error';
    data.canRetry=true;
    const failure=data.messages.at(-1)!;
    failure.content='Response interrupted.';
    failure.status='error';
    failure.isError=true;
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toBe('personalTaskInterrupted');
    expect(alert.compareDocumentPosition(screen.getByText('personalTaskRetry')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(failure.content)).toBeNull();
    const partial={...failure,content:'My unfinished report'};
    api.readPersonalAgentTask.mockResolvedValue({...data,turns:[{...data.turns[0],finalMessageId:undefined}],messages:[partial]});
    await act(async()=>{fireEvent.focus(window);});
    expect(within(screen.getByTestId('personal-task-timeline')).getByText(partial.content)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
  });
  it('retains the exact original text when the final message lacks an error marker',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='error';
    data.turns[0].status='error';
    data.messages.at(-1)!.content='Response interrupted.';
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    expect((await screen.findByRole('alert')).textContent).toBe('Response interrupted.');
  });
  it('shows failed execution as an error instead of a completed result, while retaining retry',async()=>{
    const data=detail();data.room.personalAgentTaskStatus='error';data.canRetry=true;data.turns[0].status='error';data.messages.at(-1)!.content='Could not save the result';
    data.turns[0].startedAt='2026-10-07T11:55:00Z';
    const room={...data.room,personalAgentTaskStatus:'queued'};
    api.readPersonalAgentTask.mockResolvedValueOnce(data).mockResolvedValue({...data,room,canRetry:false});
    api.controlPersonalAgentTask.mockResolvedValueOnce({room});
    open();
    const failure=await screen.findByRole('alert');expect(failure.textContent).toBe('Could not save the result');
    expect(screen.getAllByText('Could not save the result')).toHaveLength(1);
    expect(screen.getAllByText(/personalAgentTaskFailed/)).toHaveLength(1);
    const timeline=screen.getByTestId('personal-task-timeline');
    expect(timeline.querySelector('time')?.dateTime).toBe(data.turns[0].startedAt);
    expect(within(timeline).getByText('Checking resort dates')).toBeTruthy();
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'personalTaskRetry'}));});
    expect(api.controlPersonalAgentTask).toHaveBeenCalledWith('owner','task','retry');
  });
  it('shows each external result with the correct account and never replays a mixed outcome',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='error';
    data.canRetry=false;
    data.actions=[
      {...receipt('succeeded'),result:'Sent message 123'},
      {...receipt('denied')},
      {...receipt('failed'),error:'Account permission expired'},
      {...receipt('outcome_unknown'),kind:'calendar.create',account:'calendar@example.com',title:'Calendar invitation',error:'Disconnected during update'},
    ];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText('personalTaskCheckBeforeRestart');
    expect(screen.getAllByTestId('personal-action-receipt')).toHaveLength(4);
    expect(screen.getAllByText(/owner@example.com/)).toHaveLength(3);
    const calendar=within(screen.getByText('Calendar invitation').closest('article')!);
    expect(calendar.getByText(/calendar@example.com/)).toBeTruthy();
    expect(calendar.getByText(new Date(now).toLocaleString('zh')).getAttribute('datetime')).toBe(now);
    expect(calendar.getByText('Disconnected during update')).toBeTruthy();
    expect(calendar.getByText('personalTaskCheckCalendar')).toBeTruthy();
    for(const text of ['Sent message 123','personalGoogleAction_denied','Account permission expired','personalTaskCheckSent']){
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByRole('button',{name:'personalTaskRetry'})).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(screen.getAllByText(/personalAgentTaskFailed/)).toHaveLength(1);
    const timeline=screen.getByTestId('personal-task-timeline');
    expect(within(timeline).getByText('Three confirmed ski trip options')).toBeTruthy();
    expect(timeline.querySelector('time')?.dateTime).toBe(now);
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
  });
  it.each(['complete','error'] as const)('omits an otherwise empty single-turn timeline for %s',async status=>{
    const data=detail();
    data.room.personalAgentTaskStatus=status;
    data.turns[0].status=status;
    data.messages=[data.messages.at(-1)!];
    if(status==='error') data.messages[0].content='Could not save the result';
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText(data.messages[0].content);
    expect(screen.queryByTestId('personal-task-timeline')).toBeNull();
    expect(document.querySelector('time')?.dateTime).toBe(now);
  });
  it('keeps earlier receipts read-only and does not block retry for a separate later failure',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='error';
    data.canRetry=true;
    data.actions=[{...receipt('outcome_unknown'),sourceTurnId:'earlier'}, {...receipt('awaiting_review'),sourceTurnId:'earlier'}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByRole('button',{name:'personalTaskRetry'});
    expect(screen.getByText('personalTaskCheckSent').closest('details')?.open).toBe(false);
    expect(screen.queryByText('personalTaskCheckBeforeRestart')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
  });
  it.each(['paused','cancelled'] as const)('disables approvals and keeps confirmed results on %s tasks',async status=>{
    const data=detail();
    data.room.personalAgentTaskStatus=status;
    data.actions=[receipt('awaiting_review'),{...receipt('succeeded'),result:'Sent at 12:00'}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText('Sent at 12:00');
    expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
    expect(Boolean(screen.queryByText('personalTaskResumeReview'))).toBe(status==='paused');
    expect(Boolean(screen.queryByText('personalTaskCheckSent'))).toBe(status==='cancelled');
  });
  it('retires an open approval when the task fails even if the action read is still stale',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_review';
    const action=receipt('awaiting_review');
    data.actions=[action];
    api.readPersonalAgentTask.mockResolvedValue(data);
    api.readPersonalAgentAction.mockResolvedValue({action});
    open();
    fireEvent.click(await screen.findByRole('button',{name:'personalTaskReviewAction'}));
    await screen.findByRole('button',{name:'personalGoogleSend'});
    const failed=detail();
    failed.room.personalAgentTaskStatus='error';
    failed.turns[0].status='error';
    failed.actions=[{...action,status:'expired'},receipt('executing')];
    api.readPersonalAgentTask.mockResolvedValue(failed);
    await act(async()=>{fireEvent.focus(window);});
    await screen.findByText('personalGoogleAction_expired');
    expect(screen.queryByRole('button',{name:'personalGoogleSend'})).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
    expect(screen.getByText('personalGoogleAction_executing')).toBeTruthy();
    expect(api.personalGoogleRequest).not.toHaveBeenCalled();
  });
  it('only offers current, unexpired approvals and keeps all visible receipts distinct',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_review';
    data.actions=[receipt('executing'),receipt('awaiting_review','today'),{...receipt('awaiting_review','yesterday'),expiresAt:now}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText('personalGoogleAction_expired');
    const approve=screen.getByRole('button',{name:'personalTaskReviewAction'});
    expect(approve.closest('article')?.textContent).toContain('Email today');
    expect(screen.getByText('personalGoogleAction_executing')).toBeTruthy();
  });
  it('puts actionable reviews before other receipts and task controls without changing the order within each group',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_review';
    data.actions=[receipt('executing'),{...receipt('awaiting_review','old'),expiresAt:now},
      receipt('awaiting_review','first'),receipt('succeeded'),receipt('awaiting_review','second')];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText('personalGoogleAction_expired');
    const rows=screen.getAllByTestId('personal-action-receipt');
    expect(rows.map(row=>within(row).getByRole('heading').textContent)).toEqual([
      'Email first','Email second','Email executing','Email old','Email succeeded',
    ]);
    const buttons=screen.getAllByRole('button').map(button=>button.textContent);
    expect(buttons.filter(text=>['personalTaskReviewAction','personalAgentPause','personalTaskCancel'].includes(text || '')))
      .toEqual(['personalTaskReviewAction','personalTaskReviewAction','personalAgentPause','personalTaskCancel']);
  });
  it('shows a pending question once when the timeline only repeats its status',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=[{id:'question',roomId:'task',turnId:'run',question:'Departure city',fields:[],createdAt:now}];
    data.messages=[];
    data.hasMore=false;
    api.readPersonalAgentTask.mockResolvedValue(data);open();await screen.findByText('Departure city');
    expect(screen.getByText('personalTaskWaitingInput')).toBeTruthy();
    expect(screen.queryByTestId('personal-task-timeline')).toBeNull();
    expect(screen.getByRole('button',{name:'personalTaskContinue'})).toBeTruthy();
  });
  it.each(['running','waiting_review'] as const)('omits a repeated %s timeline until there is history to show',async status=>{
    const data=detail();
    data.room.personalAgentTaskStatus=status;
    data.messages=[];
    if (status==='running') data.turns[0].status='running';
    else data.actions=[receipt('executing')];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByRole('button',{name:'personalAgentPause'});
    expect(screen.queryByTestId('personal-task-timeline')).toBeNull();
    if (status==='waiting_review') {
      expect(screen.getByText('Email executing')).toBeTruthy();
      expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
    }
  });
  it('does not present a request for missing information as a completed outcome',async()=>{
    const data=detail();data.room.personalAgentTaskStatus='waiting_input';data.messages.at(-1)!.content='Which departure city should I use?';
    data.requests=[{id:'question',roomId:'task',turnId:'run',question:'Departure city',fields:[],createdAt:now}];
    api.readPersonalAgentTask.mockResolvedValue(data);open();await screen.findByText('Departure city');
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(screen.getByRole('button',{name:'personalTaskContinue'})).toBeTruthy();
    expect(within(screen.getByTestId('personal-task-timeline')).getByText('Which departure city should I use?')).toBeTruthy();
  });
  it('loads only results from the selected question’s turn when opened from a long chat',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.turns=Array.from({length:150},(_,index)=>({...data.turns[0],id:String(index)}));
    data.requests=[{id:'question',roomId:'task',turnId:'149',question:'Airport?',fields:[],createdAt:now}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" requestId="question" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);
    await screen.findByText('Airport?');
    expect(screen.getByTestId('saved-result').getAttribute('data-turn')).toBe('149');
    expect(screen.getByTestId('personal-task-timeline').querySelectorAll('article')).toHaveLength(150);
  });
  it('limits search sources to the selected question even with earlier results in the same room', async () => {
    const data = detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.turns.unshift({...data.turns[0],id:'first'});
    data.requests=[{id:'question',roomId:'task',turnId:'run',question:'Airport?',fields:[],createdAt:now}];
    data.messages[1].turnId='run';
    data.messages[2].turnId='run';
    data.messages.unshift(...detail().messages.slice(1,3).map(message=>({
      ...message, id:'old-'+message.id, turnId:'first', toolCallId:'old-search',
      content:message.messageType==='tool_result'?JSON.stringify({results:[{
        url:'https://example.org/old',title:'Other request',excerpts:['Old inquiry.'],
      }]}):'',
    })));
    api.readPersonalAgentTask.mockResolvedValue(data);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" requestId="question" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);
    const sources = await screen.findByTestId('personal-task-sources');
    expect(sources.textContent).toContain('December opening confirmed.');
    expect(sources.textContent).not.toContain('Other request');
    expect(sources.querySelectorAll('a')).toHaveLength(1);
  });
  it('does not open room artifacts when the requested turn is unavailable', async () => {
    const data = detail();
    data.requests = [{id:'question',roomId:'task',turnId:'removed',question:'Airport?',fields:[],createdAt:now}];
    api.readPersonalAgentTask.mockResolvedValue(data);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" requestId="question" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);
    await screen.findByText('personalPendingUnavailable');
    expect(screen.queryByTestId('personal-file-thread-card')).toBeNull();
    expect(screen.queryByTestId('saved-result')).toBeNull();
    expect(screen.queryByTestId('personal-task-sources')).toBeNull();
  });
  it('keeps source excerpts to the original 500 character evidence limit',async()=>{
    const data=detail();data.messages[2].content=JSON.stringify({...searchResult,results:[{...searchResult.results[0],excerpts:['A'.repeat(300),'B'.repeat(900)]}]});
    api.readPersonalAgentTask.mockResolvedValue(data);open();
    const sources=await screen.findByTestId('personal-task-sources');
    const excerpt=sources.querySelector('p.text-default-500')!;
    expect(excerpt.textContent).toBe('A'.repeat(300)+'\n'+'B'.repeat(199));
  });
});

describe('goal task timestamps and queue access',()=>{
  it('shows a short matching instruction once in the selectable, focusable dialog title',async()=>{
    const data=detail(), prompt='整理本周工作';
    data.room.name=prompt;
    data.task!.prompt=prompt;
    data.room.personalAgentTaskStatus='queued';
    api.readPersonalAgentTask.mockResolvedValue({...data,queueIssue:'credits',turns:[],messages:[]});
    open();
    const dialog=await screen.findByRole('dialog',{name:prompt});
    const title=within(dialog).getByText(prompt);
    expect(title.classList.contains('select-text')).toBe(true);
    title.focus();
    expect(document.activeElement).toBe(title);
    expect(within(dialog).getByText('personalTaskNeedsCredits')).toBeTruthy();
    expect(within(dialog).getByRole('button',{name:'personalAgentPause'})).toBeTruthy();
  });

  it.each([
    ['truncated','查'.repeat(100),'查'.repeat(100)+'全文'],
    ['multiline','A\nB','A\nB'],
    ['spacing','A  B','A  B'],
    ['whitespace difference','A B',' A B '],
    ['long','查'.repeat(101),'查'.repeat(101)],
  ])('keeps the complete instruction text for a %s title',async(_,name,prompt)=>{
    const data=detail();
    data.room.name=name;
    data.task!.prompt=prompt;
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const body=await screen.findByText(prompt,{selector:'p',normalizer:text=>text});
    expect(body.classList.contains('whitespace-pre-wrap')).toBe(true);
  });

  it('distinguishes the creation date from a later update in the goal time zone',async()=>{
    const data=detail();
    const start='2026-12-26T01:00:00Z',end='2026-12-29T18:00:00Z';
    data.room={...data.room,personalAgentGoalId:'goal',createdAt:start};
    data.turns[0]={...data.turns[0],startedAt:start,updatedAt:end};
    api.readPersonalAgentTask.mockResolvedValue(data);
    render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen goalTimeZone="Asia/Shanghai" onClose={()=>{}} onSubmit={vi.fn()}/>);
    const created=await screen.findByText('personalRunCreated');
    const updated=screen.getByText('personalRunUpdated');
    expect(created.querySelector('time')?.dateTime).toBe(start);
    expect(created.textContent).toMatch(/12月26日.*09:00:00/);
    expect(created.textContent).toContain('GMT+8');
    expect(updated.querySelector('time')?.dateTime).toBe(end);
    expect(updated.textContent).toMatch(/12月30日.*02:00:00/);
    expect(updated.textContent).toContain('GMT+8');
    expect(screen.getByTestId('personal-task-timeline').textContent).toContain('09:00:00');
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(1);
  });

  it('shows the device offset on a direct visit and merges matching creation and update times',async()=>{
    const data=detail();
    data.room.personalAgentGoalId='goal';
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const created=await screen.findByText('personalRunCreated');
    expect(created.textContent).toContain('GMT');
    expect(screen.queryByText('personalRunUpdated')).toBeNull();
  });

  it.each([
    ['credits','personalTaskNeedsCredits'],['limit','aiModelCreditLimitReached'],
    ['unavailable','aiModelCreditsUnavailable'],['membership','aiModelMembershipRequired'],
  ] as const)('reports %s without starting another task',async(queueIssue,label)=>{
    const data=detail();
    data.room.personalAgentTaskStatus='queued';
    api.readPersonalAgentTask.mockResolvedValue({...data,queueIssue,turns:[],messages:[]});
    open();
    await screen.findByText(label);
    expect(screen.getByText('personalTaskQueueWait')).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalAgentPause'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalTaskCancel'})).toBeTruthy();
    expect(screen.queryByText('personalTaskRetry')).toBeNull();
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
  });

  it('keeps the completed turn separate from the queued continuation and retains subsecond updates',async()=>{
    const data=detail();
    data.room={...data.room,personalAgentGoalId:'goal',personalAgentTaskStatus:'queued',updatedAt:'2026-10-07T12:00:00.882Z'};
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const created=await screen.findByText('personalRunCreated');
    const header=created.closest('p')!;
    expect([...header.querySelectorAll('time')].map(time=>time.dateTime)).toEqual([now,data.room.updatedAt]);
    expect(header.querySelector('time:last-of-type')?.textContent).toBeTruthy();
    expect(within(header).getByText('personalRunUpdated').hidden).toBe(true);
    const history=within(screen.getByTestId('personal-task-timeline'));
    expect(history.queryByText(/personalTaskQueued/)).toBeNull();
    expect(history.getByText(/personalTaskSucceeded/)).toBeTruthy();
  });

  it('keeps the previous failure in history when a retry waits for credit and clears the warning on refresh',async()=>{
    const data=detail();
    data.room.personalAgentTaskStatus='queued';
    data.turns[0].status='error';
    data.messages.at(-1)!.content='Previous attempt failed';
    api.readPersonalAgentTask.mockResolvedValueOnce({...data,queueIssue:'credits',hasMore:true}).mockResolvedValue(detail());
    api.readPersonalAgentTaskHistory.mockResolvedValue({messages:[],hasMore:false,queueIssue:'membership'});
    open();
    await screen.findByText('personalTaskNeedsCredits');
    expect(screen.queryByRole('alert')).toBeNull();
    const history=within(screen.getByTestId('personal-task-timeline'));
    expect(history.getByText('Previous attempt failed')).toBeTruthy();
    expect(history.getByText(/personalAgentTaskFailed/)).toBeTruthy();
    await act(async()=>{fireEvent.click(screen.getByText('personalTaskMoreHistory'));});
    expect(screen.getByText('personalTaskNeedsCredits')).toBeTruthy();
    expect(screen.queryByText('aiModelMembershipRequired')).toBeNull();
    await act(async()=>{window.dispatchEvent(new Event('focus'));});
    await screen.findByTestId('personal-task-outcome');
    expect(screen.queryByText('personalTaskQueueWait')).toBeNull();
    expect(screen.queryByText('personalTaskNeedsCredits')).toBeNull();
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
  });
});
