import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PersonalAgentGoalConflictError } from '../repositories/store';
import { PersonalAgentGoal } from '../types';
import { savePersonalAgentGoal } from './personalAgentGoals';

const now = new Date('2026-10-06T15:00:00Z');
const input = { title: 'Weekly plan', prompt: 'Review progress', schedule: 'weekly', weekday: 5, time: '09:00', timezone: 'America/Los_Angeles' };
const store = {
  savePersonalAgentGoal: async (goal: PersonalAgentGoal) => goal,
  pausePersonalAgentGoal: async (goal: PersonalAgentGoal) => ({ goal, runningTurns: [] }),
};

describe('personal goal saving', () => {
  it('saves the source form with an optional description and category', async()=>{
    const goal=await savePersonalAgentGoal(store,'owner',{title:'Emergency fund',category:'Finances'},undefined, { now });
    assert.equal(goal.prompt,'');assert.equal(goal.category,'Finances');assert.equal(goal.schedule,'manual');
  });
  it('saves a requested weekday and preserves its next run during a content edit', async () => {
    const goal = await savePersonalAgentGoal(store, 'owner', input, undefined, { now });
    assert.equal(goal.weekday, 5);
    assert.equal(goal.nextRunAt, '2026-10-09T16:00:00.000Z');
    const edited = await savePersonalAgentGoal(store, 'owner', { title: 'Changed', expectedUpdatedAt: goal.updatedAt }, goal, { now: new Date('2026-10-10T15:00:00Z') });
    assert.equal(edited.nextRunAt, goal.nextRunAt);
    assert.equal(edited.prompt, goal.prompt);
    await assert.rejects(savePersonalAgentGoal(store, 'owner', { title: 'Stale', expectedUpdatedAt: '2026-10-01T00:00:00Z' }, edited, { now }), PersonalAgentGoalConflictError);
  });
  it('saves an absolute one-time date, pauses it, and rejects past dates or unknown timezones', async () => {
    const goal = await savePersonalAgentGoal(store, 'owner', { ...input, schedule: 'once', runAt: '2026-10-07T09:00:00-07:00' }, undefined, { now });
    assert.equal(goal.runAt, '2026-10-07T16:00:00.000Z'); assert.equal(goal.nextRunAt, goal.runAt);
    const paused = await savePersonalAgentGoal(store, 'owner', { enabled: false }, goal, { now });
    assert.equal(paused.nextRunAt, undefined);
    await assert.rejects(savePersonalAgentGoal(store, 'owner', { enabled: true }, paused, { now: new Date('2026-10-08T00:00:00Z') }), RangeError);
    for (const body of [
      { ...input, weekday: 7 }, { ...input, weekday: undefined }, { ...input, timezone: 'Mars' },
      { ...input, timezone: undefined }, { ...input, schedule: 'once', runAt: '2026-10-07T09:00:00' },
      { ...input, schedule: 'once', runAt: '2026-10-05T09:00:00Z' },
    ]) await assert.rejects(savePersonalAgentGoal(store, 'owner', body, undefined, { now }), RangeError);
  });
  for (const [when, at] of [['before', now], ['after', new Date('2026-10-08T00:00:00Z')]] as const) {
    it(`preserves a claimed one-time slot when editing time or timezone ${when} it is due`, async () => {
      const runAt = '2026-10-07T09:00:19.251-07:00';
      const goal = await savePersonalAgentGoal(store, 'owner', { ...input, schedule: 'once', runAt }, undefined, { now });
      const claimed = { ...goal, lastRunAt: now.toISOString(), nextRunAt: undefined };
      for (const patch of [{ time: '11:00' }, { timezone: 'US/Pacific', runAt }]) {
        const edited = await savePersonalAgentGoal(store, 'owner', patch, claimed, { now: at });
        assert.equal(edited.enabled, true);
        assert.equal(edited.time, patch.time ?? goal.time);
        assert.equal(edited.timezone, patch.timezone ?? goal.timezone);
        assert.equal(edited.runAt, goal.runAt);
        assert.equal(edited.nextRunAt, undefined);
      }
    });
  }
  it('rearms a claimed one-time goal on explicit resume, a new date or a switch to recurring', async () => {
    const goal = await savePersonalAgentGoal(store, 'owner', { ...input, schedule: 'once', runAt: '2026-10-07T16:00:00Z' }, undefined, { now });
    const claimed = { ...goal, lastRunAt: now.toISOString(), nextRunAt: undefined };
    const paused = await savePersonalAgentGoal(store, 'owner', { enabled: false }, claimed, { now });
    const resumed = await savePersonalAgentGoal(store, 'owner', { enabled: true }, paused, { now });
    assert.equal(resumed.nextRunAt, goal.runAt);
    const runAt = '2026-10-08T16:00:00.000Z';
    const moved = await savePersonalAgentGoal(store, 'owner', { runAt }, claimed, { now });
    assert.equal(moved.nextRunAt, runAt);
    const daily = await savePersonalAgentGoal(store, 'owner', { schedule: 'daily' }, claimed, { now });
    assert.equal(daily.nextRunAt, '2026-10-06T16:00:00.000Z');
    assert.equal(daily.runAt, undefined);
  });
  it('checks the calendar date before applying the one-time offset', async () => {
    const once = { ...input, schedule: 'once' };
    for (const runAt of ['2027-02-29T09:00:00Z', '2028-02-30T00:15+05:30', '2027-04-31T23:30:00-07:00', '2100-02-29T12:00Z']) {
      await assert.rejects(savePersonalAgentGoal(store, 'owner', { ...once, runAt }, undefined, { now }), RangeError, runAt);
    }
    const leap = await savePersonalAgentGoal(store, 'owner', { ...once, runAt: '2028-02-29T00:15+05:30' }, undefined, { now });
    assert.equal(leap.nextRunAt, '2028-02-28T18:45:00.000Z');
    const edited = await savePersonalAgentGoal(store, 'owner', { runAt: '2028-02-29T23:30:00.123-07:00' }, leap, { now });
    assert.equal(edited.nextRunAt, '2028-03-01T06:30:00.123Z');
  });
  it('completes and reopens a goal without changing its milestone progress', async () => {
    const goal = await savePersonalAgentGoal(store, 'owner', { ...input, milestones: ['Collect sources', 'Write plan'] }, undefined, { now });
    assert.equal(goal.milestones!.length, 2); assert.equal(goal.milestones![0].done, false);
    const done = await savePersonalAgentGoal(store, 'owner', { completed: true }, goal, { now });
    assert.deepEqual(done.milestones, goal.milestones);
    assert.equal(done.enabled, false); assert.equal(done.nextRunAt, undefined); assert.ok(done.completedAt);
    assert.deepEqual(done.milestones!.map(item => item.id), goal.milestones!.map(item => item.id));
    const reopened = await savePersonalAgentGoal(store, 'owner', { completed: false, enabled: true }, done, { now });
    assert.equal(reopened.completedAt, undefined); assert.ok(reopened.nextRunAt);
  });

});
