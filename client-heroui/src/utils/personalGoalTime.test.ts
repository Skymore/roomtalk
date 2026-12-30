import {expect,it} from 'vitest';
import {goalRunAt} from './personalGoalTime';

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
