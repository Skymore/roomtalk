import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
import type {PersonalAgentTaskDetail,PersonalGoogleAction} from '../utils/personalAgent';

const api=vi.hoisted(()=>({readPersonalAgentTask:vi.fn(),controlPersonalAgentTask:vi.fn()}));
vi.mock('../utils/personalAgent',async importOriginal=>({...await importOriginal<typeof import('../utils/personalAgent')>(),...api}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('@iconify/react',()=>({Icon:()=>null}));
vi.mock('./MarkdownContent',()=>({MarkdownContent:({content}:{content:string})=><div>{content}</div>}));
vi.mock('./PersonalAgentGoogleReview',()=>({PersonalAgentGoogleReview:()=>null}));
vi.mock('./PersonalAgentFiles',()=>({PersonalAgentFiles:()=>null}));
vi.mock('./PersonalAgentComputer',()=>({PersonalAgentBrowserSessionCard:()=>null}));
vi.mock('./PersonalAgentBrowser',()=>({PersonalAgentBrowserControl:()=>null}));
vi.mock('./PersonalAgentResults',()=>({PersonalAgentResults:()=> <div data-testid="saved-result">Saved plan file</div>}));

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
      {id:'plan',roomId:'task',clientId:'owner',timestamp:now,messageType:'tool_call',toolName:'update_plan',toolArgs:{plan:[{step:'Compare resorts',status:'completed'}]},content:''},
      {id:'search',roomId:'task',clientId:'owner',timestamp:now,messageType:'tool_call',toolName:'search_web',toolCallId:'search-call',content:''},
      {id:'receipt',roomId:'task',clientId:'owner',timestamp:now,messageType:'tool_result',toolCallId:'search-call',content:JSON.stringify(searchResult)},
      {id:'progress',roomId:'task',clientId:'owner',turnId:'run',timestamp:now,messageType:'ai',content:'Checking resort dates'},
      {id:'answer',roomId:'task',clientId:'owner',turnId:'run',timestamp:now,messageType:'ai',content:'Three confirmed ski trip options'},
    ],
    files:[{id:'pdf',name:'Ski trip.pdf',byteSize:200,pageCount:1,fields:[],source:'task',createdAt:now}],
  };
}
beforeEach(()=>{localStorage.setItem('clientId','owner');vi.clearAllMocks();api.readPersonalAgentTask.mockResolvedValue(detail());});
afterEach(()=>{cleanup();localStorage.clear();});
const open=()=>render(<PersonalAgentTaskDetailView clientId="owner" roomId="task" isOpen onClose={()=>{}} onSubmit={vi.fn()}/>);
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

  it('keeps each local draft alongside the answer saved while the task was open', async () => {
    const data=detail();
    data.room.personalAgentTaskStatus='waiting_input';
    data.requests=['City','Date'].map(id=>({id,roomId:'task',turnId:'run',question:id,fields:[],createdAt:now}));
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    const [city,date]=await screen.findAllByLabelText('personalTaskAnswer');
    fireEvent.change(date,{target:{value:'Tomorrow'}});
    expect(screen.getAllByLabelText('personalTaskAnswer')[1]).toBe(date);
    fireEvent.change(city,{target:{value:'Vancouver'}});
    api.readPersonalAgentTask.mockResolvedValue({...data,requests:[
      {...data.requests[0],answeredAt:now,answer:{text:'Seattle',fields:{}}}, data.requests[1],
    ]});
    fireEvent.focus(window);
    expect(within(await screen.findByTestId('personal-saved-answer')).getByText('Seattle')).toBeTruthy();
    expect(within(screen.getByTestId('personal-answer-draft')).getByText('Vancouver')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('personalTaskAnswerConflict');
    expect((screen.getByLabelText('personalTaskAnswer') as HTMLTextAreaElement).value).toBe('Tomorrow');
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
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async()=>finish());
    expect(within(screen.getByTestId('personal-saved-answer')).getByText('Toronto')).toBeTruthy();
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
    fireEvent.click(screen.getByRole('checkbox',{name:'Member'}));
    fireEvent.click(screen.getByRole('button',{name:'personalTaskContinue'}));
    const saved=within(await screen.findByTestId('personal-saved-answer'));
    expect(saved.getByText('Lee')).toBeTruthy();
    expect(saved.getByText('personalTaskUnchecked')).toBeTruthy();
    const local=within(screen.getByTestId('personal-answer-draft'));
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
    expect(within(sources).getByText('Resort opening dates')).toBeTruthy();
    expect(within(sources).getByText('December opening confirmed.')).toBeTruthy();
    expect(within(sources).getByRole('link').getAttribute('href')).toBe(searchResult.results[0].url);
    expect(within(timeline).getByText('Checking resort dates')).toBeTruthy();
    expect(within(timeline).queryByText('Three confirmed ski trip options')).toBeNull();
    expect(screen.queryByTestId('personal-search-tool-card')).toBeNull();
  });
  it('keeps running commentary in the timeline and retains the pause action',async()=>{
    const data=detail();data.room.personalAgentTaskStatus='running';data.turns[0].status='running';delete data.turns[0].finalMessageId;
    api.readPersonalAgentTask.mockResolvedValue(data);api.controlPersonalAgentTask.mockResolvedValue({});
    open();await screen.findByText('Compare resorts');
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(within(screen.getByTestId('personal-task-timeline')).getByText('Three confirmed ski trip options')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'personalAgentPause'}));
    expect(api.controlPersonalAgentTask).toHaveBeenCalledWith('owner','task','pause');
  });
  it('shows failed execution as an error instead of a completed result, while retaining retry',async()=>{
    const data=detail();data.room.personalAgentTaskStatus='error';data.canRetry=true;data.turns[0].status='error';data.messages.at(-1)!.content='Could not save the result';
    api.readPersonalAgentTask.mockResolvedValue(data);open();
    const failure=await screen.findByRole('alert');expect(failure.textContent).toBe('Could not save the result');
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalTaskRetry'}));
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
      {...receipt('outcome_unknown'),kind:'calendar.create',title:'Calendar invitation',error:'Disconnected during update'},
    ];
    api.readPersonalAgentTask.mockResolvedValue(data);
    open();
    await screen.findByText('personalTaskCheckBeforeRestart');
    expect(screen.getAllByTestId('personal-action-receipt')).toHaveLength(4);
    expect(screen.getAllByText(/owner@example.com/)).toHaveLength(4);
    for(const text of ['Sent message 123','personalGoogleAction_denied','Account permission expired','Disconnected during update','personalTaskCheckSent','personalTaskCheckCalendar']){
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByRole('button',{name:'personalTaskRetry'})).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskReviewAction'})).toBeNull();
    expect(screen.queryByTestId('personal-task-outcome')).toBeNull();
    expect(within(screen.getByTestId('personal-task-timeline')).getByText(/personalAgentTaskFailed/)).toBeTruthy();
    expect(api.controlPersonalAgentTask).not.toHaveBeenCalled();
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
    expect(screen.getAllByTestId('saved-result')).toHaveLength(1);
    expect(screen.getByTestId('personal-task-timeline').querySelectorAll('article')).toHaveLength(150);
  });
  it('keeps source excerpts to the original 500 character evidence limit',async()=>{
    const data=detail();data.messages[2].content=JSON.stringify({...searchResult,results:[{...searchResult.results[0],excerpts:['A'.repeat(300),'B'.repeat(900)]}]});
    api.readPersonalAgentTask.mockResolvedValue(data);open();
    const sources=await screen.findByTestId('personal-task-sources');
    const excerpt=sources.querySelector('p.text-default-500')!;
    expect(excerpt.textContent).toBe('A'.repeat(300)+'\n'+'B'.repeat(199));
  });
});
