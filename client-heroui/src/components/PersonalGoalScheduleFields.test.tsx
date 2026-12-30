import {useState} from 'react';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {PersonalAgentGoal} from '../utils/personalAgent';
import {goalScheduleDraft,goalScheduleInput,PersonalGoalScheduleFields} from './PersonalGoalScheduleFields';

vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key,i18n:{language:'en-US'}})}));

const goal:PersonalAgentGoal={
  id:'brief',clientId:'owner',title:'Brief',prompt:'',enabled:true,schedule:'manual',
  timezone:'UTC',time:'09:00',createdAt:'2026-12-29',updatedAt:'2026-12-29',
};
beforeEach(()=>{vi.useFakeTimers({toFake:['Date'],now:new Date('2026-12-29T04:00:00Z')});});
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();});

function Fields({item}:{item?:PersonalAgentGoal}) {
  const [draft,setDraft]=useState(()=>goalScheduleDraft(item));
  return <PersonalGoalScheduleFields draft={draft} goal={item} onChange={setDraft}/>;
}
const change=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});

it('keeps manual requests unchanged and starts new schedules in the device zone',()=>{
  const options=Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype,'resolvedOptions').mockReturnValue({...options,timeZone:'Pacific/Auckland'});
  for (const item of [undefined,goal]) {
    const draft=goalScheduleDraft(item);
    expect(goalScheduleInput(draft)).toEqual({fields:{schedule:'manual',time:'09:00',timezone:'UTC'}});
    expect(goalScheduleInput({...draft,schedule:'daily'})).toEqual({fields:{schedule:'daily',time:'09:00',timezone:'Pacific/Auckland'}});
  }
});

it('shows only applicable controls and keeps Sunday and entered values across mode switches',()=>{
  render(<Fields/>);
  expect(screen.getAllByRole('combobox')).toHaveLength(1);
  expect(screen.queryByLabelText('personalAgentScheduleTime')).toBeNull();
  expect(screen.queryByText('personalAgentScheduleHint')).toBeNull();
  change('personalAgentSchedule','once');
  expect(screen.getByRole('combobox',{name:'personalAgentSchedule',description:'personalAgentScheduleHint'})).toBeTruthy();
  change('personalAgentExecutionDate','2027-10-31');
  change('personalAgentScheduleTime','02:30');
  change('personalAgentSchedule','weekly');
  expect(screen.queryByLabelText('personalAgentExecutionDate')).toBeNull();
  change('personalAgentWeekday','0');
  expect(screen.getByDisplayValue('Sunday')).toBeTruthy();
  change('personalAgentSchedule','daily');
  expect(screen.queryByLabelText('personalAgentWeekday')).toBeNull();
  change('personalAgentSchedule','once');
  expect(screen.getByDisplayValue('2027-10-31')).toBeTruthy();
  expect(screen.getByDisplayValue('02:30')).toBeTruthy();
});

it('keeps the saved alias and UTC selectable even when missing from the browser list',()=>{
  vi.spyOn(Intl,'supportedValuesOf').mockReturnValue(['Europe/Berlin']);
  const weekly={...goal,schedule:'weekly' as const,timezone:'US/Eastern',time:'08:45',weekday:0};
  render(<Fields item={weekly}/>);
  const zone=screen.getByLabelText('personalAgentTimezone') as HTMLSelectElement;
  expect(zone.value).toBe(weekly.timezone);
  change('personalAgentTimezone','UTC');
  expect(zone.value).toBe('UTC');
  change('personalAgentTimezone',weekly.timezone);
  expect(zone.value).toBe(weekly.timezone);
  expect(goalScheduleInput(goalScheduleDraft(weekly))).toEqual({fields:{
    schedule:'weekly',timezone:'US/Eastern',time:'08:45',weekday:0,
  }});
});

it('preserves the exact recorded second overlap and resolves changed dates in the chosen zone',()=>{
  const once={...goal,schedule:'once' as const,timezone:'Europe/Berlin',runAt:'2027-10-31T02:30:45.123+01:00'};
  const draft=goalScheduleDraft(once);
  expect(draft).toMatchObject({date:'2027-10-31',time:'02:30'});
  expect(goalScheduleInput(draft,once)).toEqual({fields:{
    schedule:'once',timezone:once.timezone,time:once.time,runAt:once.runAt,
  }});
  expect(goalScheduleInput(draft)).toEqual({fields:{
    schedule:'once',timezone:once.timezone,time:draft.time,runAt:'2027-10-31T00:30:00.000Z',
  }});
  expect(goalScheduleInput({...draft,date:'2027-01-01',time:'00:15',timezone:'Asia/Kathmandu'},once))
    .toMatchObject({fields:{runAt:'2026-12-31T18:30:00.000Z'}});
});

it.each([
  ['US/Eastern','America/New_York','2027-11-07T01:30:00-05:00','2027-11-07','01:30'],
  ['Etc/UTC','UTC','2027-12-01T09:12:45.123Z','2027-12-01','09:12'],
  ['UTC','Asia/Shanghai','2027-12-30T17:15:43.321Z','2027-12-31','01:15'],
])('preserves the exact instant when its minute in %s is entered in %s',(original,timezone,runAt,date,time)=>{
  const once={...goal,schedule:'once' as const,timezone:original,runAt};
  const draft={...goalScheduleDraft(once),timezone,date,time};
  expect(goalScheduleInput(draft,once)).toEqual({fields:{schedule:'once',timezone,time,runAt}});
});

it('resolves a genuinely different instant and checks gaps in the selected zone',()=>{
  const once={...goal,schedule:'once' as const,timezone:'US/Eastern',runAt:'2027-12-01T14:12:45.123Z'};
  const timezone='America/Los_Angeles';
  const draft={...goalScheduleDraft(once),timezone};
  expect(goalScheduleInput(draft,once)).toEqual({fields:{
    schedule:'once',timezone,time:'09:12',runAt:'2027-12-01T17:12:00.000Z',
  }});
  expect(goalScheduleInput({...draft,date:'2027-03-14',time:'02:30'},once)).toEqual({error:'personalGoalInvalidSlot'});
});

it('previews the actual offset when editing a repeated minute without changing field names',()=>{
  render(<Fields item={{...goal,schedule:'once',timezone:'US/Eastern',runAt:'2027-11-07T06:30:00Z'}}/>);
  const zone=(description:string)=>screen.getByRole('combobox',{name:'personalAgentTimezone',description});
  expect(zone('GMT-5')).toBeTruthy();
  change('personalAgentScheduleTime','01:31');
  expect(zone('GMT-4')).toBeTruthy();
  change('personalAgentScheduleTime','01:30');
  expect(zone('GMT-5')).toBeTruthy();
  change('personalAgentExecutionDate','2027-03-14');
  change('personalAgentScheduleTime','02:30');
  expect(zone('')).toBeTruthy();
  change('personalAgentTimezone','UTC');
  expect(zone('')).toBeTruthy();
  change('personalAgentSchedule','daily');
  change('personalAgentTimezone','US/Eastern');
  expect(zone('')).toBeTruthy();
});

it('requires a valid future instant only for one-time goals',()=>{
  const draft={...goalScheduleDraft(),schedule:'once' as const,date:'2027-03-28',time:'02:30',timezone:'Europe/Berlin'};
  for (const date of ['',draft.date,'2027-02-30']) {
    expect(goalScheduleInput({...draft,date})).toEqual({error:'personalGoalInvalidSlot'});
  }
  expect(goalScheduleInput({...draft,date:'2026-12-29',time:'05:00'})).toEqual({error:'personalGoalFutureSlot'});
  expect(goalScheduleInput({...draft,schedule:'daily',time:''})).toEqual({error:'personalGoalTimeRequired'});
  expect(goalScheduleInput({...draft,schedule:'daily'})).toEqual({fields:{schedule:'daily',timezone:draft.timezone,time:draft.time}});
});
