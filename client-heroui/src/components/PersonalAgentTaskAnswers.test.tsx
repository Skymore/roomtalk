import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {PersonalAgentInputRequest,PersonalAgentTaskDetail} from '../utils/personalAgent';
import {signalPersonalAgentUpdate} from '../utils/personalAgentUpdates';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';

const api=vi.hoisted(()=>({
  readPersonalAgentTask:vi.fn(),readPersonalAgentTaskAnswers:vi.fn(),readPersonalAgentTaskHistory:vi.fn(),
}));
vi.mock('../utils/personalAgent',async original=>({...await original<typeof import('../utils/personalAgent')>(),...api}));
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'en'},t:(key:string)=>key})}));
vi.mock('./PersonalAgentTaskArtifacts',()=>({PersonalAgentTaskArtifacts:()=>null}));
vi.mock('./MarkdownContent',()=>({MarkdownContent:()=>null}));

const now='2026-10-07T12:00:00.000Z';
const question=(n:number)=>({
  id:'q'+String(n).padStart(3,'0'),question:'Question '+n,roomId:'task',turnId:'run',createdAt:now,fields:[],
});
const saved=(n:number)=>({...question(n),answeredAt:now,answer:{text:'Answer '+n,fields:{}}});
const rows=(total:number)=>Array.from({length:total},(_,i)=>saved(total-i));
const snapshot=(savedAnswerCount:number,requests:PersonalAgentInputRequest[]=[])=>({
  room:{id:'task',name:'Trip',creatorId:'owner',createdAt:now,personalAgentTaskStatus:'waiting_input'},
  turns:[{id:'run',roomId:'task',status:'running',startedAt:now,updatedAt:now,backend:'codex-app-server',assistantName:'Agent'}],
  requests,savedAnswerCount,canRetry:false,messages:[],actions:[],hasMore:false,
} satisfies PersonalAgentTaskDetail);

function serve(total:number,requests:PersonalAgentInputRequest[]=[]) {
  api.readPersonalAgentTask.mockResolvedValue(snapshot(total,requests));
  const all=rows(total).map(({id,question,answeredAt,answer})=>({id,question,answeredAt,answer}));
  api.readPersonalAgentTaskAnswers.mockImplementation(async(clientId:string,roomId:string,before?:string)=>{
    expect([clientId,roomId]).toEqual(['owner','task']);
    const start=before ? all.findIndex(row=>row.id===before)+1 : 0;
    if(before && !start)throw Object.assign(new Error('Lost answer boundary'),{status:409});
    return {answers:all.slice(start,start+20),total,hasMore:start+20<total};
  });
}
const props={clientId:'owner',roomId:'task',isOpen:true,onClose:vi.fn(),onSubmit:vi.fn()};
const open=()=>render(<PersonalAgentTaskDetailView {...props}/>);
const summary=(n:number)=>screen.getByText('personalTaskSavedAnswer ('+n+')');
const expand=(n:number)=>fireEvent.click(summary(n));
const refresh=()=>act(async()=>{fireEvent.focus(window);});
const more=()=>screen.findByRole('button',{name:'personalTaskMoreAnswers'});
const displayed=()=>screen.getAllByText(/^Answer \d+$/).map(node=>node.textContent);

beforeEach(()=>{vi.resetAllMocks();localStorage.setItem('clientId','owner');});
afterEach(()=>{cleanup();localStorage.clear();});

it('uses a complete snapshot when a short task grows and does not prefetch after collapse',async()=>{
  serve(1,rows(1));
  await act(async()=>{open();});
  expand(1);
  serve(2,rows(2));
  signalPersonalAgentUpdate('owner');
  await screen.findByText('Answer 2');
  expect(summary(2).closest('details')?.open).toBe(true);
  expect(displayed()).toEqual(['Answer 2','Answer 1']);
  fireEvent.click(summary(2));
  serve(3,rows(3).slice(0,2));
  signalPersonalAgentUpdate('owner');
  const closed=await screen.findByText('personalTaskSavedAnswer (3)');
  expect(closed.closest('details')?.open).toBe(false);
  expect(api.readPersonalAgentTaskAnswers).not.toHaveBeenCalled();
});

it('opens at one page when the device last saw an empty task',async()=>{
  serve(0,[question(1)]);
  await act(async()=>{open();});
  expect(screen.queryByText(/personalTaskSavedAnswer/)).toBeNull();
  serve(41);
  await refresh();
  expect(api.readPersonalAgentTaskAnswers).not.toHaveBeenCalled();
  expand(41);
  await screen.findByText('Answer 41');
  expect(displayed()).toHaveLength(20);
  expect(api.readPersonalAgentTaskAnswers).toHaveBeenCalledTimes(1);
  expect(await more()).toBeTruthy();
});

it('keeps the first 100 answers open as another device asks and answers the next question',async()=>{
  serve(100,rows(100));
  await act(async()=>{open();});
  expand(100);
  expect(screen.getByText('Answer 1')).toBeTruthy();
  serve(100,[question(101),...rows(100).slice(0,99)]);
  await refresh();
  expect(screen.getByRole('form',{name:'Question 101'})).toBeTruthy();
  expect(summary(100).closest('details')?.open).toBe(true);
  expect(screen.getByText('Answer 1')).toBeTruthy();
  serve(101,rows(101).slice(0,100));
  signalPersonalAgentUpdate('owner');
  await screen.findByText('Answer 101');
  expect(summary(101).closest('details')?.open).toBe(true);
  expect(displayed()).toEqual(rows(101).map(item=>item.answer.text));
  expect(props.onSubmit).not.toHaveBeenCalled();
});

it('reads missing answers only on expansion, independent of message history and the mixed window',async()=>{
  // Only one late-created question survived the mixed limit. It is not the answer cursor.
  serve(41,[saved(2),question(42)]);
  await act(async()=>{open();});
  expect(api.readPersonalAgentTaskAnswers).not.toHaveBeenCalled();
  expand(41);
  const next=await more();
  next.focus();
  fireEvent.click(next);
  await screen.findByText('Answer 3');
  expect(document.activeElement).toBe(await more());
  fireEvent.click(await more());
  await screen.findByText('Answer 1');
  expect(displayed()).toEqual(rows(41).map(item=>item.answer.text));
  expect(api.readPersonalAgentTaskAnswers.mock.calls.map(call=>call[2])).toEqual([undefined,'q022','q002']);
  expect(screen.queryByText('personalTaskMoreAnswers')).toBeNull();
  expect(api.readPersonalAgentTaskHistory).not.toHaveBeenCalled();
  expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(1);
  await refresh();
  expect(api.readPersonalAgentTaskAnswers).toHaveBeenCalledTimes(3);
});

it('recovers an answer displaced by expired questions without duplicating the direct question link',async()=>{
  serve(1,[question(2)]);
  const view=await act(async()=>open());
  expand(1);
  expect(await screen.findByText('Answer 1')).toBeTruthy();
  expect(screen.queryByText('personalTaskMoreAnswers')).toBeNull();
  serve(1,[saved(1)]);
  view.rerender(<PersonalAgentTaskDetailView {...props} requestId={question(1).id}/>);
  await screen.findByText('Question 1');
  expect(screen.getByText('Answer 1')).toBeTruthy();
  expect(screen.queryByText(/^personalTaskSavedAnswer \(/)).toBeNull();
  expect(api.readPersonalAgentTaskAnswers).toHaveBeenCalledTimes(1);
});

it('preserves the pages already read and bridges more than one page of new answers without losing a draft',async()=>{
  serve(23,[question(50)]);
  await act(async()=>{open();});
  expand(23);
  fireEvent.click(await more());
  await screen.findByText('Answer 1');
  const input=screen.getByLabelText('personalTaskAnswer');
  input.focus();
  fireEvent.change(input,{target:{value:'Local answer'}});
  serve(48,[question(50)]);
  await refresh();
  expect(displayed()).toEqual(rows(48).map(item=>item.answer.text));
  expect(screen.getByDisplayValue('Local answer')).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(screen.queryByText('personalTaskMoreAnswers')).toBeNull();
});

async function firstPage(){
  serve(21);
  const view=await act(async()=>open());
  expand(21);
  const button=await more();
  button.focus();
  return {view,button};
}

function deferLastPage(total:number){
  let finish!:()=>void;
  api.readPersonalAgentTaskAnswers.mockReturnValueOnce(new Promise(resolve=>{
    finish=()=>resolve({answers:[saved(1)],total,hasMore:false});
  }));
  return finish;
}

it('keeps a failed page retryable as a refresh announces a new answer',async()=>{
  const {button}=await firstPage();
  api.readPersonalAgentTaskAnswers.mockRejectedValueOnce({status:503});
  await act(async()=>{fireEvent.click(button);});
  expect(screen.getByText('personalTaskAnswersFailed')).toBeTruthy();
  expect(screen.getByText('Answer 2')).toBeTruthy();
  const retry=screen.getByRole('button',{name:'retry'});
  serve(22);
  await refresh();
  expect(api.readPersonalAgentTaskAnswers).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(retry);
  await act(async()=>{fireEvent.click(retry);});
  expect(api.readPersonalAgentTaskAnswers.mock.calls.map(call=>call[2])).toEqual([undefined,'q002','q002',undefined]);
  expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(2);
  expect(displayed()).toEqual(rows(22).map(item=>item.answer.text));
  expect(screen.queryByText('personalTaskAnswersFailed')).toBeNull();
  expect(document.activeElement).toBe(summary(22));
});

it('starts over at the newest answer after losing an older page boundary',async()=>{
  const {button}=await firstPage();
  serve(1);
  api.readPersonalAgentTaskAnswers.mockRejectedValueOnce({status:409});
  await act(async()=>{fireEvent.click(button);});
  expect(displayed()).toEqual(['Answer 1']);
  expect(screen.queryByText('personalTaskMoreAnswers')).toBeNull();
  expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(1);
  expect(api.readPersonalAgentTaskAnswers.mock.calls.map(call=>call[2])).toEqual([undefined,'q002',undefined]);
});

it.each(['first read','lost boundary'])('can retry a failed %s by keyboard and finish on the summary',async mode=>{
  if(mode==='lost boundary'){
    const {button}=await firstPage();
    serve(1);
    api.readPersonalAgentTaskAnswers.mockRejectedValueOnce({status:409}).mockRejectedValueOnce({status:503});
    await act(async()=>{fireEvent.click(button);});
  }else{
    serve(1);
    api.readPersonalAgentTaskAnswers.mockRejectedValueOnce({status:503});
    await act(async()=>{open();});
    summary(1).focus();
    expand(1);
  }
  const retry=await screen.findByRole('button',{name:'retry'});
  if(mode==='lost boundary')expect(document.activeElement).toBe(retry);
  const finish=deferLastPage(1);
  retry.focus();
  fireEvent.click(retry);
  await act(async()=>{finish();});
  expect(screen.getByText('Answer 1')).toBeTruthy();
  expect(document.activeElement).toBe(summary(1));
  expect(api.readPersonalAgentTaskAnswers.mock.calls.at(-1)?.[2]).toBeUndefined();
});

it('finishes an in-flight older page only once when a new reply is discovered',async()=>{
  const {button}=await firstPage();
  const finish=deferLastPage(21);
  fireEvent.click(button);
  serve(22);
  await refresh();
  await act(async()=>{finish();});
  expect(displayed()).toEqual(rows(22).map(item=>item.answer.text));
  expect(api.readPersonalAgentTaskAnswers.mock.calls.map(call=>call[2])).toEqual([undefined,'q002',undefined]);
});

it('compares a saved answer with a draft even when the answer page is newer than the task snapshot',async()=>{
  serve(21);
  api.readPersonalAgentTask.mockResolvedValue(snapshot(20,[question(21)]));
  await act(async()=>{open();});
  fireEvent.change(screen.getByLabelText('personalTaskAnswer'),{target:{value:'My answer'}});
  expand(20);
  await screen.findByText('Answer 21');
  expect(screen.queryByRole('form',{name:'Question 21'})).toBeNull();
  expect(screen.getByText('personalTaskAnswerConflict')).toBeTruthy();
  expect(screen.getByText('Answer 21').closest('details')).toBeNull();
  expect(within(screen.getByTestId('personal-answer-draft')).getByText('My answer')).toBeTruthy();
  expect(summary(20).closest('details')?.open).toBe(true);
});

it.each([401,403,404])('withdraws task content after an answer page returns %i',async status=>{
  const {button}=await firstPage();
  api.readPersonalAgentTaskAnswers.mockRejectedValueOnce({status});
  await act(async()=>{fireEvent.click(button);});
  expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
  expect(screen.queryByText('Trip')).toBeNull();
  expect(screen.queryByTestId('personal-saved-answer')).toBeNull();
});

it.each(['revocation','task','account'])('does not restore private answers when a page arrives after a change of %s',async change=>{
  const {view,button}=await firstPage();
  const finish=deferLastPage(21);
  fireEvent.click(button);
  if(change==='revocation'){
    api.readPersonalAgentTask.mockRejectedValueOnce({status:403});
    await refresh();
    expect(screen.getByText('personalPendingUnavailable')).toBeTruthy();
  }else{
    const roomId=change==='task'?'other':'task',clientId=change==='account'?'other':'owner';
    localStorage.setItem('clientId',clientId);
    const fresh=snapshot(0);
    api.readPersonalAgentTask.mockResolvedValue({...fresh,room:{...fresh.room,id:roomId,creatorId:clientId,name:'New task'}});
    view.rerender(<PersonalAgentTaskDetailView {...props} clientId={clientId} roomId={roomId}/>);
    await screen.findByText('New task');
  }
  await act(async()=>{finish();});
  expect(screen.queryByTestId('personal-saved-answer')).toBeNull();
  expect(screen.queryByText('Trip')).toBeNull();
});

it('keeps a conflicting answer next to the local draft and out of the expanded list',async()=>{
  serve(2,[question(3),...rows(2)]);
  await act(async()=>{open();});
  expand(2);
  fireEvent.change(screen.getByLabelText('personalTaskAnswer'),{target:{value:'My answer'}});
  serve(3,rows(3));
  await refresh();
  expect(screen.getByText('personalTaskAnswerConflict')).toBeTruthy();
  expect(within(screen.getByTestId('personal-answer-draft')).getByText('My answer')).toBeTruthy();
  expect(screen.getByText('Answer 3').closest('details')).toBeNull();
  expect(summary(2).closest('details')?.open).toBe(true);
  expect(api.readPersonalAgentTaskAnswers).not.toHaveBeenCalled();
  expect(props.onSubmit).not.toHaveBeenCalled();
});
