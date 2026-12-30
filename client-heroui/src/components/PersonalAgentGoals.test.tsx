import {HeroUIProvider} from '@heroui/react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PersonalAgentGoals} from './PersonalAgentGoals';
import type {PersonalAgentGoal} from '../utils/personalAgent';
import type {Room} from '../utils/types';

const api=vi.hoisted(()=>({delegatePersonalAgentTask:vi.fn(),updatePersonalAgentGoal:vi.fn(),runPersonalAgentGoal:vi.fn(),createPersonalAgentGoal:vi.fn(),deletePersonalAgentGoal:vi.fn()}));
vi.mock('../utils/personalAgent',()=>api);
vi.mock('react-i18next',()=>({useTranslation:()=>({
  i18n:{language:'en-US'},
  t:(key:string,values?:{title?:string;date?:string;day?:string})=>[key,values?.title,values?.date,values?.day].filter(Boolean).join(' '),
})}));
vi.mock('./PersonalAgentGoogleActivity',()=>({PersonalAgentGoogleActivity:()=>null}));
vi.mock('./PersonalAgentTaskDetail',()=>({PersonalAgentTaskDetailView:({clientId,roomId,goalTimeZone,onClose}:{clientId:string;roomId:string;goalTimeZone?:string;onClose:()=>void})=>
  <button data-zone={goalTimeZone} onClick={onClose}>{clientId} {roomId}</button>}));

afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});

const goal:PersonalAgentGoal={
  clientId:'owner',id:'brief',title:'Weekly report',prompt:'Include next steps',schedule:'manual',
  time:'09:00',timezone:'UTC',enabled:false,createdAt:'2026-12-28',updatedAt:'2026-12-28',
  milestones:[{id:'draft',title:'Draft report',done:false},{id:'review',title:'Review',done:false}],
};
const button=(name:string)=>screen.getByRole('button',{name});
const page=(item:PersonalAgentGoal|PersonalAgentGoal[],rooms:Room[]=[],animate=false) => <HeroUIProvider disableAnimation={!animate}>
  <PersonalAgentGoals clientId={goal.clientId} goals={Array.isArray(item)?item:[item]} rooms={rooms} isConnected
    onRoomSelect={vi.fn()} onGoalsChange={vi.fn()} onRefresh={vi.fn()} showSuccess={vi.fn()} showError={vi.fn()}/>
</HeroUIProvider>;
function openGoal(title=goal.title){
  render(page({...goal,title}));
  fireEvent.click(button('personalGoalOpen '+title));
}

it('distinguishes failed runs by creation time and opens the selected room in the supplied order',async()=>{
  const first:Room={id:'first',creatorId:'owner',personalAgentOwnerId:'owner',personalAgentGoalId:goal.id,
    name:goal.title,personalAgentTaskStatus:'error',createdAt:'2026-12-31T18:30:00Z',updatedAt:'2027-01-09T05:30:00Z'};
  const second={...first,id:'second',createdAt:'2027-01-01T18:30:00Z'};
  const custom={...first,id:'custom',name:'Weekly report PDF',personalAgentTaskStatus:'complete' as const,createdAt:'2027-01-01T21:30:00Z'};
  render(page({...goal,schedule:'daily',timezone:'Asia/Kathmandu'},[first,second,custom,{...first,id:'other',personalAgentGoalId:'other'}]));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  const dialog=within(screen.getByRole('dialog'));
  const failures=dialog.getAllByRole('button',{name:/personalAgentTaskFailed/});
  expect(failures.map(row=>row.querySelector('time')?.dateTime)).toEqual([first.createdAt,second.createdAt]);
  expect(failures[0]).toBe(dialog.getByRole('button',{name:/Jan 1, 2027.*00:15.*personalAgentTaskFailed/}));
  expect(failures[1]).toBe(dialog.getByRole('button',{name:/Jan 2, 2027.*00:15.*personalAgentTaskFailed/}));
  expect(dialog.getByRole('button',{name:/Weekly report PDF.*03:15.*personalTaskSucceeded/})).toBeTruthy();
  expect(dialog.getAllByText(goal.title)).toHaveLength(1);
  expect(dialog.queryByText(/personalAgentViewWork/)).toBeNull();
  act(()=>failures[1].focus());
  expect(document.activeElement).toBe(failures[1]);
  fireEvent.click(failures[1]);
  const task=await screen.findByRole('button',{name:'owner second'});
  expect(task.dataset.zone).toBe('Asia/Kathmandu');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(task);
  expect(screen.queryByRole('button',{name:'owner second'})).toBeNull();
  for(const action of Object.values(api)) expect(action).not.toHaveBeenCalled();
});

it('keeps the room name when an execution has no creation time',()=>{
  render(page(goal,[{id:'missing',name:goal.title,personalAgentGoalId:goal.id,creatorId:'owner',createdAt:''}]));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  const row=within(screen.getByRole('dialog')).getByRole('button',{name:goal.title});
  expect(row.querySelector('time')).toBeNull();
});

it('describes a Sunday schedule and shows the server slot after the spring gap',()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2027-03-13T12:00:00Z')});
  const weekly={...goal,enabled:true,schedule:'weekly' as const,weekday:0,time:'02:30',
    timezone:'America/Los_Angeles',nextRunAt:'2027-03-21T09:30:00.000Z'};
  const view=render(page(weekly));
  const row=screen.getByRole('button',{name:'personalGoalOpen '+goal.title,description:/Sunday/});
  for(const text of ['personalGoalWeeklyOn Sunday',weekly.time,'Pacific Time']) expect(row.textContent).toContain(text);
  expect(row.querySelector('[title="America/Los_Angeles"]')).toBeTruthy();
  fireEvent.click(row);
  const dialog=screen.getByRole('dialog');
  for(const text of [goal.prompt,'Draft report','personalAgentNextRun','Pacific Time','Mar 21, 2027','02:30']) {
    expect(dialog.textContent).toContain(text);
  }
  expect(dialog.querySelector('time')?.dateTime).toBe(weekly.nextRunAt);
  view.rerender(page({...weekly,enabled:false,nextRunAt:undefined}));
  expect(dialog.textContent).toContain('personalAgentPaused');
  expect(dialog.textContent).not.toContain('personalAgentNextRun');
  fireEvent.keyDown(dialog,{key:'Escape',code:'Escape'});
  for(const action of Object.values(api)) expect(action).not.toHaveBeenCalled();
});

const runAt='2026-12-31T18:30:00.000Z';
const once={...goal,schedule:'once' as const,timezone:'Asia/Kathmandu',enabled:true,runAt};
it('distinguishes the two local 01:30 slots in the goal list and details',()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2027-01-01T00:00:00Z')});
  const slot=(runAt:string)=>page({...once,timezone:'US/Eastern',runAt,nextRunAt:runAt});
  const early='2027-11-07T05:30:00.000Z', late='2027-11-07T06:30:00.000Z';
  const view=render(slot(early));
  const row=screen.getByRole('button',{name:'personalGoalOpen '+goal.title,description:/01:30.*GMT-4/});
  expect(row.querySelector('time')?.dateTime).toBe(early);
  fireEvent.click(row);
  const dialog=screen.getByRole('dialog');
  expect(dialog.textContent).toMatch(/01:30.*GMT-4/);
  view.rerender(slot(late));
  expect(row.textContent).toMatch(/01:30.*GMT-5/);
  expect(dialog.textContent).toMatch(/01:30.*GMT-5/);
  expect(dialog.querySelector('time')?.dateTime).toBe(late);
  expect(dialog.querySelectorAll('time')).toHaveLength(1);
});

it('keeps recorded seconds visible without repeating the UTC label',()=>{
  const runAt='2027-12-01T09:12:45.123Z';
  render(page({...once,timezone:'UTC',runAt,nextRunAt:runAt}));
  const row=button('personalGoalOpen '+goal.title);
  expect(row.textContent).toContain('09:12:45 UTC');
  expect(row.textContent).not.toContain('GMT');
  fireEvent.click(row);
  const dialog=screen.getByRole('dialog');
  expect(dialog.querySelector('time')?.dateTime).toBe(runAt);
  expect(dialog.textContent).toContain('09:12:45 UTC');
});

it('shows the local year and time once, then stops advertising an early claimed slot',()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2026-12-30T00:00:00Z')});
  const view=render(page({...once,nextRunAt:runAt}));
  const row=screen.getByRole('button',{name:'personalGoalOpen '+goal.title,description:/Nepal Time/});
  expect(row.textContent).toContain('personalAgentSchedule_once');
  expect(row.textContent).toContain('00:15');
  fireEvent.click(row);
  const dialog=screen.getByRole('dialog');
  expect(dialog.querySelector('time')?.dateTime).toBe(runAt);
  expect(dialog.textContent?.match(/Jan 1, 2027/g)).toHaveLength(1);
  expect(dialog.textContent?.match(/00:15/g)).toHaveLength(1);
  expect(dialog.textContent).not.toContain(goal.time);
  view.rerender(page({...once,lastRun:{status:'queued'}}));
  expect(dialog.textContent).toContain('personalGoalNoNextRun');
  expect(dialog.textContent).not.toContain('personalAgentNextRun');
});

it('distinguishes an overdue slot from a failed run or an expired paused goal',()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2027-01-01T00:00:00Z')});
  const view=render(page({...once,nextRunAt:runAt}));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  const dialog=screen.getByRole('dialog');
  expect(dialog.textContent).toContain('personalGoalAwaitingRun');
  view.rerender(page({...once,lastRun:{status:'error'}}));
  expect(dialog.textContent).toContain('personalGoalNoNextRun');
  expect(dialog.textContent).not.toContain('personalAgentGoalCompleted');
  view.rerender(page({...once,enabled:false}));
  expect(dialog.textContent).toContain('personalGoalNeedsReschedule');
  expect(dialog.textContent).not.toContain('personalAgentNextRun');
  for(const action of Object.values(api)) expect(action).not.toHaveBeenCalled();
});

it('hides placeholder times for manual goals and gives completion priority over pause',()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2026-12-29T00:00:00Z')});
  const view=render(page(goal));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  const dialog=screen.getByRole('dialog');
  expect(dialog.textContent).not.toMatch(/09:00|UTC/);
  view.rerender(page({...goal,schedule:'daily',enabled:true,nextRunAt:'2026-12-29T09:00:00Z'}));
  expect(dialog.textContent).toContain('personalAgentSchedule_daily');
  expect(dialog.textContent).toContain('personalAgentNextRun');
  view.rerender(page({...goal,schedule:'daily',completedAt:'2026-12-29T00:00:00Z'}));
  expect(dialog.textContent).toContain('personalAgentGoalCompleted');
  expect(dialog.textContent).not.toMatch(/personalAgentPaused|personalAgentNextRun/);
});

const editSchedule=(item:PersonalAgentGoal)=>{
  const view=render(page(item));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  fireEvent.click(button('personalGoalEditSchedule'));
  return view;
};
const change=(name:string,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}});

it('creates a weekly goal with the chosen day and time and never runs it on submit',async()=>{
  render(page(goal));
  fireEvent.click(screen.getAllByRole('button',{name:'personalGoalCreateCategory'})[0]);
  fireEvent.change(screen.getByRole('textbox',{name:'personalGoalYourGoal'}),{target:{value:'  My plan  '}});
  expect((screen.getByLabelText('personalAgentSchedule') as HTMLSelectElement).value).toBe('manual');
  change('personalAgentSchedule','weekly');
  change('personalAgentWeekday','0');
  change('personalAgentScheduleTime','12:40');
  change('personalAgentTimezone','Europe/Berlin');
  api.createPersonalAgentGoal.mockResolvedValue({goal});
  await act(async()=>fireEvent.click(button('personalGoalCreateButton')));
  expect(api.createPersonalAgentGoal).toHaveBeenCalledWith('owner',{
    title:'My plan',prompt:'',category:'Health',schedule:'weekly',weekday:0,time:'12:40',timezone:'Europe/Berlin',milestones:[],
  });
  expect(api.createPersonalAgentGoal).toHaveBeenCalledTimes(1);
  expect(api.runPersonalAgentGoal).not.toHaveBeenCalled();
});

it('reschedules an expired paused slot only with explicit activation and a new future time',async()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2027-01-01T00:00:00Z')});
  const paused={...once,enabled:false};
  render(page(paused));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  expect(screen.queryByRole('button',{name:'personalAgentResume'})).toBeNull();
  fireEvent.click(button('personalGoalEditSchedule'));
  await act(async()=>fireEvent.click(button('personalGoalSaveAndEnable')));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalFutureSlot');
  expect(api.updatePersonalAgentGoal).not.toHaveBeenCalled();
  change('personalAgentExecutionDate','2027-01-02');
  api.updatePersonalAgentGoal.mockResolvedValue({goal:once});
  await act(async()=>fireEvent.click(button('personalGoalSaveAndEnable')));
  expect(api.updatePersonalAgentGoal).toHaveBeenCalledWith('owner',goal.id,{
    schedule:'once',timezone:once.timezone,time:'00:15',runAt:'2027-01-01T18:30:00.000Z',enabled:true,
  },paused.updatedAt);
  expect(api.runPersonalAgentGoal).not.toHaveBeenCalled();
});

it('does not re-arm an early consumed slot and switching to manual does not pause work',async()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2026-12-29T00:00:00Z')});
  editSchedule({...once,lastRun:{status:'running'}});
  await act(async()=>fireEvent.click(button('save')));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalSelectNewSlot');
  expect(api.updatePersonalAgentGoal).not.toHaveBeenCalled();
  change('personalAgentSchedule','manual');
  api.updatePersonalAgentGoal.mockResolvedValue({goal});
  await act(async()=>fireEvent.click(button('save')));
  expect(api.updatePersonalAgentGoal.mock.calls).toEqual([['owner',goal.id,{schedule:'manual'},goal.updatedAt]]);
});

it('cannot re-arm a consumed second occurrence by picking another name for the same zone',async()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date('2027-01-01T00:00:00Z')});
  editSchedule({...once,timezone:'US/Eastern',runAt:'2027-11-07T06:30:00.000Z',lastRun:{status:'queued'}});
  change('personalAgentTimezone','America/New_York');
  await act(async()=>fireEvent.click(button('save')));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalSelectNewSlot');
  expect(api.updatePersonalAgentGoal).not.toHaveBeenCalled();
  change('personalAgentScheduleTime','01:35');
  api.updatePersonalAgentGoal.mockResolvedValue({goal});
  await act(async()=>fireEvent.click(button('save')));
  expect(api.updatePersonalAgentGoal.mock.calls).toEqual([['owner',goal.id,{
    schedule:'once',time:'01:35',timezone:'America/New_York',runAt:'2027-11-07T05:35:00.000Z',
  },goal.updatedAt]]);
});

it('keeps the schedule draft but blocks stale saves after another device changes the goal',()=>{
  const active={...goal,schedule:'daily' as const,enabled:true};
  const view=editSchedule(active);
  expect(document.activeElement).toBe(screen.getByLabelText('personalAgentSchedule'));
  const field=screen.getByLabelText('personalAgentScheduleTime');
  act(()=>field.focus());
  change('personalAgentScheduleTime','10:45');
  view.rerender(page(active));
  expect(document.activeElement).toBe(field);
  view.rerender(page({...active,time:'11:00',updatedAt:'2027-01-01'}));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalScheduleChanged');
  expect(document.activeElement).toBe(screen.getByRole('alert'));
  expect((screen.getByLabelText('personalAgentScheduleTime') as HTMLInputElement).value).toBe('10:45');
  expect((button('save') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button('cancel'));
  expect(document.activeElement).toBe(button('personalGoalEditSchedule'));
  fireEvent.click(button('personalGoalEditSchedule'));
  expect((screen.getByLabelText('personalAgentScheduleTime') as HTMLInputElement).value).toBe('11:00');
  expect(api.updatePersonalAgentGoal).not.toHaveBeenCalled();
});

it('keeps focus on cancel if a goal changes after leaving the schedule fields',()=>{
  const view=editSchedule(goal);
  const cancel=button('cancel');
  act(()=>cancel.focus());
  view.rerender(page({...goal,updatedAt:'2027-01-01'}));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalScheduleChanged');
  expect(document.activeElement).toBe(cancel);
});

it('keeps focus in the dialog when a goal completes while a schedule save is pending',async()=>{
  const view=editSchedule({...goal,schedule:'daily',enabled:true});
  let finish!:(value:unknown)=>void;
  api.updatePersonalAgentGoal.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  change('personalAgentScheduleTime','10:45');
  act(()=>button('save').focus());
  fireEvent.click(button('save'));
  view.rerender(page({...goal,updatedAt:'2027-01-02',completedAt:'2027-01-02'}));
  expect(document.activeElement).toBe(screen.getByRole('alert'));
  await act(async()=>finish({goal:{...goal,time:'10:45',updatedAt:'2027-01-01'}}));
  expect(document.activeElement).toBe(within(screen.getByRole('dialog')).getByText('personalAgentGoalCompleted'));
  expect(api.updatePersonalAgentGoal).toHaveBeenCalledTimes(1);
});

it('allows retry after a network failure and locks the same draft after a 409',async()=>{
  editSchedule({...goal,schedule:'daily',enabled:true});
  change('personalAgentScheduleTime','13:15');
  api.updatePersonalAgentGoal.mockRejectedValueOnce(new Error('Offline'))
    .mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}));
  await act(async()=>fireEvent.click(button('save')));
  expect(screen.getByRole('alert').textContent).toBe('Offline');
  act(()=>button('save').focus());
  await act(async()=>fireEvent.click(button('save')));
  expect(screen.getByRole('alert').textContent).toBe('personalGoalScheduleChanged');
  expect(document.activeElement).toBe(screen.getByRole('alert'));
  expect((screen.getByLabelText('personalAgentScheduleTime') as HTMLInputElement).value).toBe('13:15');
  expect((button('save') as HTMLButtonElement).disabled).toBe(true);
  expect(api.updatePersonalAgentGoal.mock.calls).toEqual(Array(2).fill(['owner',goal.id,{schedule:'daily',time:'13:15',timezone:'UTC'},goal.updatedAt]));
  fireEvent.keyDown(screen.getByRole('alert'),{key:'Escape',code:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});

it('keeps the full goal name accessible in the list, details and delete confirmation',()=>{
  const title='W'.repeat(160);
  openGoal(title);
  expect(screen.getByRole('dialog',{name:title})).toBeTruthy();
  fireEvent.click(button('personalGoalDelete'));
  expect(screen.getByRole('heading',{name:title})).toBeTruthy();
  expect(screen.getByText('personalGoalExternalHint')).toBeTruthy();
  fireEvent.click(button('personalGoalBack'));
  expect(screen.getByRole('dialog',{name:title})).toBeTruthy();
});

it.each(['create','delete','removed'])('blocks a second action during the %s exit animation',async mode=>{
  const view=render(page(goal,[],true));
  if(mode==='create'){
    fireEvent.click(screen.getAllByRole('button',{name:'personalGoalCreateCategory'})[0]);
    change('personalGoalYourGoal','New report');
  }else{
    fireEvent.click(button('personalGoalOpen '+goal.title));
    fireEvent.click(button('personalGoalDelete'));
  }
  const target=button(mode==='create'?'personalGoalCreateButton':'personalGoalConfirmDelete');
  act(()=>target.focus());
  // Wait for HeroUI's lazy motion features before starting the exit transition.
  await act(async()=>{await vi.dynamicImportSettled();});
  if(mode==='removed') view.rerender(page([],[],true));
  else fireEvent.keyDown(target,{key:'Escape',code:'Escape'});
  expect(target.isConnected).toBe(true);
  fireEvent.click(target);
  expect(api.deletePersonalAgentGoal).not.toHaveBeenCalled();
  expect(api.createPersonalAgentGoal).not.toHaveBeenCalled();
});

it.each(['first','last','only','completed'])('restores a nearby keyboard target when the %s goal moves out of the list',async mode=>{
  const other={...goal,id:'other',title:'Another report'};
  const view=render(page(mode==='last'?[other,goal]:mode==='first'?[goal,other]:[goal]));
  const trigger=button('personalGoalOpen '+goal.title);
  act(()=>trigger.focus());
  fireEvent.click(trigger);
  const completed={...goal,updatedAt:'2027-01-01',completedAt:'2027-01-01'};
  view.rerender(page(mode==='completed'?[completed]:mode==='only'?[]:[other]));
  if(mode==='completed')fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape',code:'Escape'});
  const expected=mode==='completed'?screen.getByTestId('personal-completed-goals').querySelector('summary'):
    mode==='only'?screen.getByRole('heading',{name:'personalGoalCreate'}):button('personalGoalOpen '+other.title);
  await waitFor(()=>expect(document.activeElement).toBe(expected));
});

it.each(['personalGoalConfirmDelete','personalGoalBack'])('keeps focus in a changed confirmation from %s',async name=>{
  const view=render(page(goal));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  fireEvent.click(button('personalGoalDelete'));
  act(()=>button(name).focus());
  view.rerender(page({...goal,updatedAt:'2027-01-01'}));
  const alert=screen.getByRole('alert');
  expect(alert.textContent).toBe('personalGoalChanged');
  expect(document.activeElement).toBe(name==='personalGoalBack'?button(name):alert);
  fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.deletePersonalAgentGoal).not.toHaveBeenCalled();
});

it.each([true,false])('returns from a deleted history item with other history = %s',async more=>{
  const completed={...goal,completedAt:'2027-01-01'};
  const last={...goal,id:'last',title:'Last active goal'};
  const remaining=[{...goal,id:'first',title:'First active goal'},last];
  if(more)remaining.push({...completed,id:'other',title:'Other completed goal'});
  const view=render(page([...remaining,completed]));
  fireEvent.click(screen.getByTestId('personal-completed-goals').querySelector('summary')!);
  fireEvent.click(button('personalGoalOpen '+goal.title));
  fireEvent.click(button('personalGoalDelete'));
  api.deletePersonalAgentGoal.mockResolvedValueOnce({success:true});
  await act(async()=>{
    fireEvent.click(button('personalGoalConfirmDelete'));
    view.rerender(page(remaining));
  });
  const expected=more?screen.getByTestId('personal-completed-goals').querySelector('summary'):button('personalGoalOpen '+last.title);
  await waitFor(()=>expect(document.activeElement).toBe(expected));
});

it('does not open a late plan over a different goal after the original was removed',async()=>{
  const view=render(page(goal));
  fireEvent.click(button('personalGoalOpen '+goal.title));
  let finish!:(reply:unknown)=>void;
  api.delegatePersonalAgentTask.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  fireEvent.click(button('personalGoalPlan'));
  const other={...goal,id:'other',title:'Another report'};
  view.rerender(page(other));
  fireEvent.click(button('personalGoalOpen '+other.title));
  await act(async()=>finish({room:{id:'late-room'}}));
  expect(screen.getByRole('dialog',{name:other.title})).toBeTruthy();
  expect(screen.queryByText('owner late-room')).toBeNull();
  expect(api.delegatePersonalAgentTask).toHaveBeenCalledTimes(1);
});

it.each([154,155,160])('preserves a %i character goal when planning a new task',async length=>{
  const title='周'.repeat(length-1)+'报';
  api.delegatePersonalAgentTask.mockResolvedValue({room:{id:'task'}});
  openGoal(title);
  await act(async()=>{fireEvent.click(button('personalGoalPlan'));});
  expect(api.delegatePersonalAgentTask).toHaveBeenCalledWith(goal.clientId,{
    kind:'plan',title:length===154?'Plan: '+title:title,
    prompt:'Create a practical plan for this goal: '+title+'. '+goal.prompt,goalId:goal.id,expectedGoalUpdatedAt:goal.updatedAt,input:{},
  });
});

it.each(['personalGoalPlan','personalAgentResume','personalAgentCompleteGoal','Draft report'])(
  'only marks %s busy and keeps focus available for Escape after a failure',async name=>{
    let reject!:(error:Error)=>void;
    const request=name==='personalGoalPlan'?api.delegatePersonalAgentTask:api.updatePersonalAgentGoal;
    request.mockReturnValue(new Promise((_,fail)=>{reject=fail;}));
    openGoal();
    const target=name==='Draft report'?screen.getByRole('checkbox',{name}):button(name);
    const dialog=screen.getByRole('dialog');
    act(()=>target.focus());
    fireEvent.click(target);
    expect(dialog.querySelectorAll('[aria-busy=true]')).toHaveLength(1);
    expect(target.closest('[aria-busy=true]')).toBeTruthy();
    expect((button('personalGoalDelete') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(target);
    expect(request).toHaveBeenCalledTimes(1);
    await act(async()=>reject(new Error('Try again')));
    expect(screen.getByRole('alert').textContent).toBe('Try again');
    expect(document.activeElement).toBe(target);
    expect(dialog.querySelector('[aria-busy=true]')).toBeNull();
    fireEvent.keyDown(target,{key:'Escape',code:'Escape'});
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  });
