import {expect,it} from 'vitest';
import {formatGoalRunTime,goalRunAt,goalRunsByRoom} from './personalGoalTime';

it.each([
  ['2027-10-31','02:30','Europe/Berlin','2027-10-31T00:30:00.000Z'],
  ['2027-11-07','01:30','America/Los_Angeles','2027-11-07T08:30:00.000Z'],
  ['2027-04-04','01:45','Australia/Lord_Howe','2027-04-03T14:45:00.000Z'],
  ['2028-02-29','00:15','Asia/Kathmandu','2028-02-28T18:30:00.000Z'],
])('selects the first matching instant for %s %s in %s',(date,time,zone,expected)=>{
  expect(goalRunAt(date,time,zone)).toBe(expected);
});

it.each([
  ['2027-03-28','02:30','Europe/Berlin'],
  ['2027-03-14','02:05','America/Los_Angeles'],
  ['2027-02-29','01:00','UTC'],
  ['2027-02-28','24:00','Asia/Tokyo'],
  ['','05:00','UTC'],
])('rejects a missing slot at %s %s in %s',(date,time,zone)=>{
  expect(goalRunAt(date,time,zone)).toBeUndefined();
});

it('uses the offset at each occurrence of a repeated local time',()=>{
  const stamps=['08','09'].map(hour=>formatGoalRunTime('2026-11-01T'+hour+':30:00Z','en-US','America/Los_Angeles'));
  expect(stamps[0]).toMatch(/01:30:00.*GMT-7/);
  expect(stamps[1]).toMatch(/01:30:00.*GMT-8/);
});

it('matches goal rooms by ID only and uses the device clock for manual goals',()=>{
  const createdAt='2026-12-26T01:00:00Z';
  const room={id:'r',creatorId:'user',name:'Travel',personalAgentGoalId:'route',createdAt};
  const goal={clientId:'user',id:'route',title:'Travel',prompt:'Check trains',schedule:'daily' as const,time:'09:00',enabled:true,
    timezone:'Asia/Shanghai',createdAt,updatedAt:createdAt};
  const rooms=[room,{...room,id:'other',personalAgentGoalId:'missing'},{...room,id:'empty',createdAt:''}];
  expect([...goalRunsByRoom(rooms,[goal])]).toEqual([['r',{createdAt,timeZone:'Asia/Shanghai'}]]);
  expect(goalRunsByRoom(rooms,[{...goal,schedule:'manual'}]).get('r')).toEqual({createdAt,timeZone:undefined});
  expect(goalRunsByRoom(rooms,[]).size).toBe(0);
});
