import {HeroUIProvider} from '@heroui/react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PersonalAgentGoals} from './PersonalAgentGoals';
import type {PersonalAgentGoal} from '../utils/personalAgent';

const api=vi.hoisted(()=>({delegatePersonalAgentTask:vi.fn(),updatePersonalAgentGoal:vi.fn()}));
vi.mock('../utils/personalAgent',()=>api);
vi.mock('react-i18next',()=>({useTranslation:()=>({
  t:(key:string,values?:{title?:string})=>values?.title ? key+' '+values.title : key,
})}));
vi.mock('./PersonalAgentActivity',()=>({}));
vi.mock('./PersonalAgentTaskDetail',()=>({PersonalAgentTaskDetailView:()=>null}));

afterEach(()=>{cleanup();vi.resetAllMocks();});

const goal:PersonalAgentGoal={
  clientId:'owner',id:'brief',title:'Weekly report',prompt:'Include next steps',schedule:'manual',
  time:'09:00',timezone:'UTC',enabled:false,createdAt:'2026-12-28',updatedAt:'2026-12-28',
  milestones:[{id:'draft',title:'Draft report',done:false},{id:'review',title:'Review',done:false}],
};
const button=(name:string)=>screen.getByRole('button',{name});
function openGoal(title=goal.title){
  render(<HeroUIProvider disableAnimation>
    <PersonalAgentGoals clientId={goal.clientId} goals={[{...goal,title}]} rooms={[]} isConnected
      onRoomSelect={vi.fn()} onGoalsChange={vi.fn()} onRefresh={vi.fn()} showSuccess={vi.fn()} showError={vi.fn()}/>
  </HeroUIProvider>);
  fireEvent.click(button('personalGoalOpen '+title));
}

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

it.each([154,155,160])('preserves a %i character goal when planning a new task',async length=>{
  const title='周'.repeat(length-1)+'报';
  api.delegatePersonalAgentTask.mockResolvedValue({room:{id:'task'}});
  openGoal(title);
  await act(async()=>{fireEvent.click(button('personalGoalPlan'));});
  expect(api.delegatePersonalAgentTask).toHaveBeenCalledWith(goal.clientId,{
    kind:'plan',title:length===154?'Plan: '+title:title,
    prompt:'Create a practical plan for this goal: '+title+'. '+goal.prompt,goalId:goal.id,input:{},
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
