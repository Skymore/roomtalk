import {useId,useMemo,useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {PersonalAgentGoal,PersonalAgentGoalInput,PersonalAgentSchedule} from '../utils/personalAgent';
import {localDateTime} from '../utils/personalAgentDateTime';
import {goalRunAt} from '../utils/personalGoalTime';

export type GoalScheduleDraft = {
  schedule:PersonalAgentSchedule;
  time:string;
  timezone:string;
  date:string;
  weekday:number;
};

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function goalScheduleDraft(goal?:PersonalAgentGoal):GoalScheduleDraft {
  // Manual goals store placeholder values, not the user's chosen zone.
  const scheduled = goal?.schedule==='manual' ? undefined : goal;
  const timezone = scheduled?.timezone ?? deviceZone();
  const slot = scheduled?.schedule==='once' && scheduled.runAt
    ? localDateTime(scheduled.runAt,timezone) : undefined;
  return {
    schedule:scheduled?.schedule ?? 'manual', timezone,
    date:slot?.date ?? '', time:slot?.time ?? scheduled?.time ?? '09:00', weekday:scheduled?.weekday ?? 1,
  };
}

type ScheduleInput = Pick<PersonalAgentGoalInput,'schedule'|'time'|'timezone'|'weekday'|'runAt'>;
export function goalScheduleInput(draft:GoalScheduleDraft,goal?:PersonalAgentGoal):{fields:ScheduleInput}|{error:string} {
  const {schedule,time,timezone,date,weekday} = draft;
  if (schedule==='manual') return {fields:{schedule,time:'09:00',timezone:'UTC'}};
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return {error:'personalGoalTimeRequired'};
  if (schedule==='weekly') return {fields:{schedule,time,timezone,weekday}};
  if (schedule==='daily') return {fields:{schedule,time,timezone}};

  // Minute-precision inputs cannot reproduce seconds or the second occurrence of a repeated hour.
  const previous = goal?.schedule==='once' && goal.timezone===timezone ? goalScheduleDraft(goal) : undefined;
  const unchanged = previous?.date===date && previous.time===time;
  const runAt = unchanged ? goal?.runAt : goalRunAt(date,time,timezone);
  if (!runAt) return {error:'personalGoalInvalidSlot'};
  if (Date.parse(runAt)<=Date.now()) return {error:'personalGoalFutureSlot'};
  return {fields:{schedule,time:unchanged && goal ? goal.time : time,timezone,runAt}};
}

const label = 'flex min-w-0 flex-col gap-1 text-sm font-medium';
const control = 'min-h-11 w-full min-w-0 max-w-full rounded-lg border border-default-300 bg-content1 px-2 text-base font-normal text-foreground focus-visible:outline-2 focus-visible:outline-secondary disabled:opacity-50';

export function PersonalGoalScheduleFields({draft,onChange}:{
  draft:GoalScheduleDraft; onChange:(draft:GoalScheduleDraft)=>void;
}) {
  const {t,i18n}=useTranslation();
  const hint=useId();
  const [originalZone]=useState(draft.timezone);
  // The browser list can omit UTC and aliases saved by another device.
  const zones=useMemo(()=>Array.from(new Set([deviceZone(),'UTC',originalZone,...Intl.supportedValuesOf('timeZone')]),
    zone=><option key={zone} value={zone}>{zone}</option>),[originalZone]);
  const {schedule}=draft;
  return <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
    <label className={schedule==='daily'?label:`${label} col-span-full`}>{t('personalAgentSchedule')}
      <select className={control} value={schedule} aria-describedby={schedule==='manual'?undefined:hint}
        onChange={event=>onChange({...draft,schedule:event.target.value as PersonalAgentSchedule})}>
        {['manual','once','daily','weekly'].map(mode=>
          <option key={mode} value={mode}>{t(`personalAgentSchedule_${mode}`)}</option>)}
      </select>
    </label>
    {schedule!=='manual' && <>
      {schedule==='once' && <label className={label}>{t('personalAgentExecutionDate')}
        <input type="date" className={control} value={draft.date} onChange={event=>onChange({...draft,date:event.target.value})}/>
      </label>}
      {schedule==='weekly' && <label className={label}>{t('personalAgentWeekday')}
        <select className={control} value={draft.weekday} onChange={event=>onChange({...draft,weekday:Number(event.target.value)})}>
          {Array.from({length:7},(_,day)=><option key={day} value={day}>
            {new Date(Date.UTC(2023,0,day+1)).toLocaleDateString(i18n.language,{weekday:'long',timeZone:'UTC'})}
          </option>)}
        </select>
      </label>}
      <label className={label}>{t('personalAgentScheduleTime')}
        <input type="time" className={control} value={draft.time} onChange={event=>onChange({...draft,time:event.target.value})}/>
      </label>
      <label className={`${label} col-span-full`}>{t('personalAgentTimezone')}
        <select className={control} value={draft.timezone} onChange={event=>onChange({...draft,timezone:event.target.value})}>
          {zones}
        </select>
      </label>
      <p id={hint} className="col-span-full text-sm text-default-600">{t('personalAgentScheduleHint')}</p>
    </>}
  </div>;
}
