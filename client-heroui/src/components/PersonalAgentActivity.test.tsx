import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {PersonalAgentActivity} from './PersonalAgentActivity';
import type {Room} from '../utils/types';

vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key,i18n:{language:'en-US'}})}));
vi.mock('./PersonalAgentGoogleActivity',()=>({PersonalAgentGoogleActivity:()=>null}));
afterEach(cleanup);

const room:Room = {
  id:'task', name:'Review notes', creatorId:'owner', createdAt:'2026-12-28T00:00:00Z',
  personalAgentTaskKind:'plan', personalAgentTaskStatus:'waiting_input',
};

it.each([
  ['waiting_input','personalTaskWaitingInput','personalTaskInputNeeded'],
  ['waiting_review','personalGoogleNeedsReview','personalTaskReviewRequested'],
] as const)('describes a %s task once and opens the matching room', (status, label, duplicate) => {
  const onTask = vi.fn();
  render(<PersonalAgentActivity clientId="owner" rooms={[{...room,personalAgentTaskStatus:status}]} onTask={onTask}/>);
  expect(screen.queryByText(duplicate)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'personalTaskOpen',description:label}));
  expect(onTask).toHaveBeenCalledWith(room.id);
});

it('distinguishes an empty filter from a workspace without tasks', () => {
  const view = render(<PersonalAgentActivity clientId="owner" rooms={[room]} onTask={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'personalTaskFilter_finished'}));
  expect(screen.getByRole('button',{name:'personalTaskFilter_finished',pressed:true})).toBeTruthy();
  expect(screen.getByText('personalTaskFilterEmpty')).toBeTruthy();
  expect(screen.queryByTestId('personal-activity-room')).toBeNull();
  view.rerender(<PersonalAgentActivity clientId="owner" rooms={[]} onTask={vi.fn()}/>);
  expect(screen.getByText('personalTaskActivityEmpty')).toBeTruthy();
  expect(screen.queryByText('personalTaskActivityEmptyHint')).toBeNull();
});

it('translates only the exact interrupted task error summary',()=>{
  const interrupted={...room,personalAgentTaskStatus:'error' as const,personalAgentTaskSummary:'Response interrupted.'};
  render(<PersonalAgentActivity clientId="owner" onTask={vi.fn()} rooms={[
    interrupted,
    {...interrupted,id:'done',personalAgentTaskStatus:'complete'},
    {...interrupted,id:'other',personalAgentTaskSummary:'Response interrupted. Check your file.'},
  ]}/>);
  expect(screen.getByText('personalTaskInterrupted').closest('button')?.dataset.roomId).toBe('task');
  expect(screen.getByText('Response interrupted.').closest('button')?.dataset.roomId).toBe('done');
  expect(screen.getByText('Response interrupted. Check your file.')).toBeTruthy();
});

it('distinguishes identically named runs in the repeated hour and opens the second task',()=>{
  const onTask=vi.fn();
  const run={...room,personalAgentGoalId:'trip',personalAgentTaskStatus:'error' as const};
  const rooms=[{...run,id:'late',createdAt:'2026-11-01T09:30:00Z'},{...run,id:'early',createdAt:'2026-11-01T08:30:00Z'}];
  const goalRuns=new Map(rooms.map(item=>[item.id,{createdAt:item.createdAt,timeZone:'America/Los_Angeles'}]));
  const view=render(<PersonalAgentActivity clientId="owner" rooms={rooms} goalRuns={goalRuns} onTask={onTask}/>);
  const rows=screen.getAllByRole('button',{name:'personalTaskOpen'});
  expect(rows.map(row=>row.querySelector('time')?.dateTime)).toEqual(rooms.map(item=>item.createdAt));
  expect(rows[0]).toBe(screen.getByRole('button',{name:'personalTaskOpen',description:/personalAgentTaskFailed.*personalRunCreated.*01:30.*GMT-8/}));
  expect(rows[1]).toBe(screen.getByRole('button',{name:'personalTaskOpen',description:/personalAgentTaskFailed.*personalRunCreated.*01:30.*GMT-7/}));
  fireEvent.click(rows[1]);
  expect(onTask.mock.calls).toEqual([['early']]);
  view.rerender(<PersonalAgentActivity clientId="owner" rooms={rooms} goalRuns={new Map()} onTask={onTask}/>);
  expect(screen.getAllByRole('button',{name:'personalTaskOpen',description:'personalAgentTaskFailed'})).toHaveLength(2);
  expect(document.querySelector('time')).toBeNull();
});
