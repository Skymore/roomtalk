import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {PersonalAgentActivity} from './PersonalAgentActivity';
import type {Room} from '../utils/types';

vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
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
  render(<PersonalAgentActivity clientId="owner" rooms={[{...room,personalAgentTaskStatus:status}]} onTask={onTask} showError={vi.fn()}/>);
  expect(screen.queryByText(duplicate)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'personalTaskOpen',description:label}));
  expect(onTask).toHaveBeenCalledWith(room.id);
});

it('distinguishes an empty filter from a workspace without tasks', () => {
  const view = render(<PersonalAgentActivity clientId="owner" rooms={[room]} onTask={vi.fn()} showError={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'personalTaskFilter_finished'}));
  expect(screen.getByRole('button',{name:'personalTaskFilter_finished',pressed:true})).toBeTruthy();
  expect(screen.getByText('personalTaskFilterEmpty')).toBeTruthy();
  expect(screen.queryByTestId('personal-activity-room')).toBeNull();
  view.rerender(<PersonalAgentActivity clientId="owner" rooms={[]} onTask={vi.fn()} showError={vi.fn()}/>);
  expect(screen.getByText('personalTaskActivityEmpty')).toBeTruthy();
  expect(screen.queryByText('personalTaskActivityEmptyHint')).toBeNull();
});
