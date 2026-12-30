import { randomUUID } from 'node:crypto';
import { z } from 'openmuse-zod';
import { PersonalAgentGoalConflictError, RoomStore } from '../repositories/store';
import { PersonalAgentGoal } from '../types';
import { nextPersonalAgentGoalRunAt } from './personalAgentSchedule';

const text = (value: unknown, name: string, limit: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new RangeError(`Invalid ${name}`);
  return value.trim();
};

export const personalAgentGoalPrompt = (goal: PersonalAgentGoal) => goal.prompt.trim() || goal.title;

/** The form and conversation tools share the same schedule and revision rules. */
export const savePersonalAgentGoal = async (
  store: Pick<RoomStore, 'savePersonalAgentGoal' | 'pausePersonalAgentGoal'>,
  clientId: string, body: Record<string, unknown>, existing?: PersonalAgentGoal,
  { now = new Date(), interruptTurn }: { now?: Date; interruptTurn?: PersonalAgentGoalExecution['interruptTurn'] } = {},
): Promise<PersonalAgentGoal> => {
  const schedule = body.schedule ?? existing?.schedule ?? 'manual';
  if (!['manual', 'once', 'daily', 'weekly'].includes(String(schedule))) throw new RangeError('Invalid schedule');
  const time = body.time ?? existing?.time ?? '09:00';
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new RangeError('Invalid time');
  const timezone = text(body.timezone ?? existing?.timezone ?? (schedule === 'manual' ? 'UTC' : undefined), 'timezone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch { throw new RangeError('Invalid timezone'); }
  const completed = body.completed ?? Boolean(existing?.completedAt);
  if (typeof completed !== 'boolean') throw new RangeError('Invalid completed value');
  const enabled = completed ? false : body.enabled ?? existing?.enabled ?? true;
  if (typeof enabled !== 'boolean') throw new RangeError('Invalid enabled value');
  let milestones = existing?.milestones || [];
  if (body.milestones !== undefined) {
    if (!Array.isArray(body.milestones) || (!existing && body.milestones.length > 20)) throw new RangeError('Provide at most 20 milestones');
    milestones = body.milestones.map(value => {
      const item = typeof value === 'string' ? { title: value } : value;
      if (!item || typeof item !== 'object' || (item.done !== undefined && typeof item.done !== 'boolean')) throw new RangeError('Invalid milestone');
      return { id: item.id === undefined ? randomUUID() : text(item.id, 'milestone id', 100),
        title: text(item.title, 'milestone title', 200), done: item.done ?? false };
    });
    if (new Set(milestones.map(item => item.id)).size !== milestones.length) throw new RangeError('Milestone IDs must be distinct');
  }
  const weekday = schedule === 'weekly' ? body.weekday ?? existing?.weekday : undefined;
  if (schedule === 'weekly' && (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    throw new RangeError('Select a weekday from 0 (Sunday) to 6 (Saturday)');
  }
  let runAt: string | undefined;
  if (schedule === 'once') {
    const value = body.runAt ?? existing?.runAt;
    if (typeof value !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new RangeError('Provide a one-time execution date with a timezone offset');
    }
    // Date.parse can roll February 30 into March. Check the date in the supplied offset.
    if (!z.iso.date().safeParse(value.slice(0, 10)).success) throw new RangeError('Invalid one-time execution date');
    runAt = new Date(value).toISOString();
  }
  const expected = body.expectedUpdatedAt;
  if (expected !== undefined && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) throw new RangeError('Invalid expectedUpdatedAt');
  if (existing && expected !== undefined && expected !== existing.updatedAt) {
    throw new PersonalAgentGoalConflictError('This goal changed. Read it again before saving.');
  }
  const description = body.prompt ?? existing?.prompt ?? '';
  if (typeof description !== 'string' || description.length > (body.prompt===undefined && existing ? 16000 : 4000)) throw new RangeError('Invalid description');
  const goal: PersonalAgentGoal = {
    ...existing, id: existing?.id || randomUUID(), clientId,
    title: text(body.title ?? existing?.title, 'title', 160),
    prompt: description.trim(),
    category: text(body.category ?? existing?.category ?? 'Personal', 'category', 80),
    schedule: schedule as PersonalAgentGoal['schedule'], time, timezone, enabled, weekday: weekday as number | undefined, runAt,
    milestones, completedAt: completed ? existing?.completedAt || now.toISOString() : undefined,
    createdAt: existing?.createdAt || now.toISOString(), updatedAt: now.toISOString(),
  };
  // A claimed one-time slot stays consumed when only its display zone or fallback time changes.
  const changed = !existing || existing.schedule !== schedule || existing.enabled !== enabled
    || (schedule === 'once' ? existing.runAt !== runAt
      : existing.time !== time || existing.timezone !== timezone || existing.weekday !== weekday);
  if (changed) {
    if (enabled && schedule === 'once' && Date.parse(runAt!) <= now.getTime()) throw new RangeError('Choose a future execution date');
    goal.nextRunAt = nextPersonalAgentGoalRunAt(goal, now);
  }
  let saved: PersonalAgentGoal;
  if (existing?.enabled && !goal.enabled && !goal.completedAt) {
    const paused = await store.pausePersonalAgentGoal!(goal, existing.updatedAt);
    saved = paused.goal;
    // The transaction defines which work was paused. A later manual plan may
    // already exist by the time this process can contact its local runners.
    if (interruptTurn) await Promise.allSettled(paused.runningTurns.map(({ roomId, turnId }) =>
      interruptTurn(roomId, clientId, 'Paused from your personal agent', turnId)));
  } else {
    saved = await store.savePersonalAgentGoal!(goal, existing?.updatedAt);
  }
  return { ...saved, ...(existing?.lastRun ? { lastRun: existing.lastRun } : {}) };
};

export type PersonalAgentGoalExecution = {
  startGoal: (goal: PersonalAgentGoal) => Promise<{ room: import('../types').Room } | { roomId: string }>;
  interruptTurn: (roomId: string, clientId: string, reason?: string, expectedTurnId?: string) => Promise<{ success: boolean; error?: string }>;
};

/** Only contact runners after the goal, pending work and approvals commit together. */
export const cancelPersonalAgentGoal = async (
  store: RoomStore, goal: PersonalAgentGoal, execution: Pick<PersonalAgentGoalExecution, 'interruptTurn'>,
  expectedUpdatedAt?: unknown, remove = false,
): Promise<PersonalAgentGoal> => {
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== goal.updatedAt) {
    throw new PersonalAgentGoalConflictError('Goal changed. Refresh before cancelling.');
  }
  const stopped = await store.stopPersonalAgentGoal!(goal.clientId, goal.id, goal.updatedAt, remove);
  // An owner on a different App observes the committed control on its next
  // lease heartbeat. A missing local runner cannot undo the cancellation.
  await Promise.allSettled(stopped.runningRoomIds.map(roomId =>
    execution.interruptTurn(roomId, goal.clientId, 'Cancelled from your personal agent')));
  return stopped.goal;
};
