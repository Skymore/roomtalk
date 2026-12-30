import { apiPath } from './apiBase';
import type { Room } from './types';

export interface PersonalAgentProfile {
  clientId: string;
  name: string;
  avatar: string;
  tone?: 'warm' | 'concise' | 'thoughtful';
  instructions: string;
  memory: string;
  mainRoomId: string;
  showUpdates?: boolean;
  pushEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PersonalAgentSchedule = 'manual' | 'once' | 'daily' | 'weekly';

export interface PersonalAgentGoal {
  id: string;
  clientId: string;
  title: string;
  prompt: string;
  category?: string;
  schedule: PersonalAgentSchedule;
  time: string;
  timezone: string;
  weekday?: number;
  runAt?: string;
  enabled: boolean;
  milestones?: { id: string; title: string; done: boolean }[];
  completedAt?: string;
  lastRun?: { status: 'queued' | 'running' | 'complete' | 'error' | 'cancelled' | 'not_running';
    completedAt?: string; finalMessageId?: string; phaseMessage?: string };
  lastRunAt?: string;
  lastRunRoomId?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalAgentIdea {
  id: string;
  title: string;
  reason: string;
  prompt: string;
  automatic: boolean;
  source: { kind: 'goal' | 'memory' | 'result' | 'browser' | 'mail'; id: string; title: string; excerpt: string; recordedAt: string; roomId?: string; turnId?: string; url?: string };
  status: 'new' | 'accepted' | 'dismissed';
  acceptedRoomId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalAgentSnapshot {
  profile: PersonalAgentProfile;
  rooms: Room[];
  goals: PersonalAgentGoal[];
  ideas: PersonalAgentIdea[];
  ideasTotal: number;
}

export type PersonalAgentGoalInput = Pick<PersonalAgentGoal, 'title' | 'prompt' | 'schedule' | 'time' | 'timezone' | 'weekday' | 'runAt' | 'milestones' | 'category'>;

const checkRequestAccount = (clientId: string) => {
  // A sleeping tab may resume before the storage event reloads its old account.
  const account = localStorage.getItem('clientId');
  const accountChanged = () => Object.assign(new Error('Account changed'), {status: 401});
  if (account && account !== clientId) throw accountChanged();
  return () => {
    if (localStorage.getItem('clientId') !== account) throw accountChanged();
  };
};

const request = async <T>(clientId: string, path: string, method = 'GET', data?: Record<string, unknown>): Promise<T> => {
  const checkAccount = checkRequestAccount(clientId);
  const token = localStorage.getItem('clientAuthToken')?.trim();
  const response = await fetch(apiPath(`/api/personal-agent${path}`), {
    method,
    cache: 'no-store',
    headers: {
      'X-Client-Id': clientId,
      ...(token ? { 'X-Client-Auth-Token': token } : {}),
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method !== 'GET' ? { body: JSON.stringify({ clientId, ...data }) } : {}),
  });
  const payload = response.ok ? await response.json() : await response.json().catch(() => null);
  checkAccount();
  if (!response.ok) throw Object.assign(new Error(typeof payload?.error === 'string' ? payload.error : `Personal agent request failed (${response.status})`), {
    status: response.status, code: typeof payload?.code === 'string' ? payload.code : undefined,
  });
  return payload as T;
};

export const getPersonalAgent = (clientId: string) => request<PersonalAgentSnapshot>(clientId, `?clientId=${encodeURIComponent(clientId)}`);

export const updatePersonalAgentProfile = (
  clientId: string,
  profile: Pick<PersonalAgentProfile, 'name' | 'avatar' | 'instructions' | 'memory' | 'showUpdates' | 'pushEnabled' | 'tone'>,
  expectedUpdatedAt?: string,
) => request<{ profile: PersonalAgentProfile }>(clientId, '/profile', 'PUT', { ...profile, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) });

export const createPersonalAgentThread = (clientId: string, name: string, memoryId?: string) => request<{ room: Room }>(clientId, '/threads', 'POST', { name, ...(memoryId ? { memoryId } : {}) });

export const generatePersonalAgentChatTitle = (clientId: string, id: string) =>
  request<{ room: Room }>(clientId, `/threads/${encodeURIComponent(id)}/title`, 'POST', {});

export const updatePersonalAgentThread = (clientId: string, id: string, updates: { name?: string; archived?: boolean }) =>
  request<{ room: Room }>(clientId, `/threads/${encodeURIComponent(id)}`, 'PATCH', updates);

export const createPersonalAgentGoal = (clientId: string, goal: PersonalAgentGoalInput) => request<{ goal: PersonalAgentGoal }>(clientId, '/goals', 'POST', goal);

export const updatePersonalAgentGoal = (
  clientId: string,
  id: string,
  goal: Partial<PersonalAgentGoalInput> & { enabled?: boolean; completed?: boolean },
  expectedUpdatedAt?: string,
) => request<{ goal: PersonalAgentGoal }>(clientId, `/goals/${encodeURIComponent(id)}`, 'PATCH', { ...goal, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) });

export const deletePersonalAgentGoal = (clientId: string, id: string, expectedUpdatedAt?: string) => request<{ success: true }>(clientId, `/goals/${encodeURIComponent(id)}`, 'DELETE', { expectedUpdatedAt });

export const cancelPersonalAgentGoal = (clientId: string, id: string, expectedUpdatedAt: string) => request<{ goal: PersonalAgentGoal; cancellationRequested: true }>(clientId, `/goals/${encodeURIComponent(id)}/cancel`, 'POST', { expectedUpdatedAt });

export const runPersonalAgentGoal = (clientId: string, id: string) => request<{ room: Room }>(clientId, `/goals/${encodeURIComponent(id)}/run`, 'POST');

export interface PersonalAgentMemory {
  id: string;
  clientId: string;
  kind: 'preference' | 'fact' | 'topic';
  title: string;
  content: string;
  source: string;
  sourceRoomId?: string;
  sourceTurnId?: string;
  provenance?: { label: string; roomId?: string; turnId?: string; recordedAt: string }[];
  createdAt: string;
  updatedAt: string;
}
export const readPersonalAgentMemories = (clientId: string, query = '', offset = 0) =>
  request<{ memories: PersonalAgentMemory[]; total: number }>(clientId, `/memories?${new URLSearchParams({ ...(query.trim() ? { query: query.trim() } : {}), offset: String(offset), limit: '50' })}`);
export const readPersonalAgentMemory = async (clientId: string, id: string): Promise<PersonalAgentMemory | null> => {
  const { memories } = await request<{ memories: PersonalAgentMemory[] }>(clientId, `/memories?${new URLSearchParams({ id, limit: '1' })}`);
  return memories[0]?.id === id ? memories[0] : null;
};
export const savePersonalAgentMemory = (clientId: string, entry: Pick<PersonalAgentMemory, 'kind' | 'title' | 'content'>, existing?: PersonalAgentMemory) =>
  request<{ memory: PersonalAgentMemory }>(clientId, existing ? `/memories/${encodeURIComponent(existing.id)}` : '/memories', existing ? 'PATCH' : 'POST', { ...entry, ...(existing ? { expectedUpdatedAt: existing.updatedAt } : {}) });
export const forgetPersonalAgentMemory = (clientId: string, entry: PersonalAgentMemory) =>
  request<{ success: true }>(clientId, `/memories/${encodeURIComponent(entry.id)}`, 'DELETE', { expectedUpdatedAt: entry.updatedAt });
export const mergePersonalAgentMemories = (clientId: string, entry: Pick<PersonalAgentMemory, 'kind' | 'title' | 'content'>, selected: PersonalAgentMemory[]) =>
  request<{ memory: PersonalAgentMemory }>(clientId, '/memories/merge', 'POST', { ...entry, id: selected[0].id, entries: selected.map(({ id, updatedAt }) => ({ id, updatedAt })) });


export interface PersonalAgentResult {
  id: string;
  roomId: string;
  turnId: string;
  kind: 'plan' | 'document' | 'web' | 'comparison' | 'finance';
  data?: Record<string, unknown>;
  title: string;
  summary: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  createdAt: string;
}
export const readPersonalAgentResults = (clientId: string, roomId: string, turnId?: string, offset = 0) =>
  request<{ results: PersonalAgentResult[]; total: number }>(clientId, `/results?${new URLSearchParams({ roomId, ...(turnId === undefined ? {} : { turnId }), offset: String(offset), limit: '50' })}`);
export const readRecentPersonalAgentResults = (clientId: string, roomId: string, cursor?: {beforeId:string} | {afterId:string}) => {
  const query = new URLSearchParams({ roomId, order: 'newest', limit: '10', ...cursor });
  return request<{ results: PersonalAgentResult[]; hasMore: boolean }>(clientId, `/results?${query}`);
};
export const readPersonalAgentResultFile = (clientId: string, id: string) =>
  readPersonalAgentBlob(clientId, `/api/personal-agent/results/${encodeURIComponent(id)}/content?clientId=${encodeURIComponent(clientId)}`, 'Unable to open result');

async function readPersonalAgentBlob(clientId: string, path: string, error: string): Promise<Blob> {
  const checkAccount = checkRequestAccount(clientId);
  const token = localStorage.getItem('clientAuthToken')?.trim();
  const response = await fetch(apiPath(path), {
    cache: 'no-store', headers: { 'X-Client-Id': clientId, ...(token ? { 'X-Client-Auth-Token': token } : {}) },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    checkAccount();
    throw Object.assign(new Error(typeof payload?.error === 'string' ? payload.error : `${error} (${response.status})`), {status: response.status});
  }
  const file = await response.blob();
  checkAccount();
  return file;
}

export interface PersonalBrowserObservation {
  id: string; roomId: string; turnId: string; sessionId?:string;browserRoomId?:string;url: string; title: string; createdAt: string;
}
export interface PersonalBrowserControl { id: string; fence: number }
export interface PersonalBrowserFrame {
  downloads?: {id:string; name:string; byteSize:number; url:string}[];
  file?: PersonalAgentFile;
  session: {id:string;roomId:string;url:string;title:string;updatedAt:string;status?:'active'|'closed'|'error';previewUrl?:string};
  screenshot?: string; viewport?: { width: number; height: number }; closed: boolean;
}
export const readPersonalBrowserObservations = (clientId: string, roomId: string, turnId: string, offset = 0) =>
  request<{ observations: PersonalBrowserObservation[]; total: number }>(clientId, `/browser-observations?roomId=${encodeURIComponent(roomId)}&turnId=${encodeURIComponent(turnId)}&limit=10&offset=${offset}`);
export const takePersonalBrowserControl = (clientId: string, roomId: string) =>
  request<{ control: PersonalBrowserControl }>(clientId, `/browser/${encodeURIComponent(roomId)}/take-control`, 'POST');
export const releasePersonalBrowserControl = (clientId: string, roomId: string, control: PersonalBrowserControl) =>
  request<{ released: boolean }>(clientId, `/browser/${encodeURIComponent(roomId)}/release-control`, 'POST', { control });
export const actInPersonalBrowser = (clientId: string, roomId: string, control: PersonalBrowserControl, action: Record<string, unknown>) =>
  request<PersonalBrowserFrame>(clientId, `/browser/${encodeURIComponent(roomId)}/control`, 'PATCH', { control, ...action });
export const readPersonalBrowserPreview = (clientId: string, url: string) =>
  readPersonalAgentBlob(clientId, url, 'Browser preview unavailable');
export const readPersonalBrowserImage = (clientId: string, id: string) =>
  readPersonalAgentBlob(clientId, `/api/personal-agent/browser-observations/${encodeURIComponent(id)}/image`, 'Browser image unavailable');

export const refreshPersonalAgentIdeas = (clientId: string) => request<{ ideas: PersonalAgentIdea[]; total: number }>(clientId, '/ideas/refresh', 'POST');
export const acceptPersonalAgentIdea = (clientId: string, idea: PersonalAgentIdea, prompt: string) =>
  request<{ idea: PersonalAgentIdea; room: Room }>(clientId, `/ideas/${encodeURIComponent(idea.id)}`, 'PATCH', { action: 'accept', prompt, expectedUpdatedAt: idea.updatedAt });
export const dismissPersonalAgentIdea = (clientId: string, idea: PersonalAgentIdea) =>
  request<{ idea: PersonalAgentIdea }>(clientId, `/ideas/${encodeURIComponent(idea.id)}`, 'PATCH', { action: 'dismiss', expectedUpdatedAt: idea.updatedAt });

export const readPersonalAgentIdeas = (clientId: string, offset = 0) => request<{ ideas: PersonalAgentIdea[]; total: number }>(clientId, `/ideas?status=all&limit=50&offset=${offset}`);

export interface PersonalAgentWatch {
  id: string; roomId: string; title: string; url: string;
  condition: 'change' | 'contains' | 'price_below'; value: string; intervalMinutes: number;
  status: 'active' | 'paused' | 'stopped'; checks: number; failures: number;
  controlVersion?: string;
  nextCheckAt?: string; lastCheckedAt?: string; lastUrl?: string; lastTitle?: string; lastExcerpt?: string;
  error?: string; createdAt: string; updatedAt: string;
}
export interface PersonalAgentNotification {
  id: string; kind: 'task_complete' | 'task_error' | 'task_input' | 'task_review' | 'watch_match' | 'watch_error'; title: string; body: string;
  roomId?: string; watchId?: string; source?: {url: string; title: string; excerpt: string; checkedAt: string};
  readAt?: string; createdAt: string;
}
export type PersonalAgentPendingItem = {
  id: string; title: string; createdAt: string;
} & ({ kind: 'input'; roomId: string } | { kind: 'review'; roomId?: string });
export const readPersonalAgentPending = (clientId: string, offset = 0, limit = 20) =>
  request<{items: PersonalAgentPendingItem[]; total: number}>(clientId, `/pending?limit=${limit}&offset=${offset}`);
export const readPersonalAgentAction = (clientId: string, id: string) =>
  request<{action: PersonalGoogleAction}>(clientId, `/actions/${encodeURIComponent(id)}`);
export const readPersonalAgentWatches = (clientId: string, offset = 0) => request<{watches: PersonalAgentWatch[]; total: number}>(clientId, `/watches?limit=50&offset=${offset}`);
export const readPersonalAgentWatch = (clientId: string, id: string) => request<{watches: PersonalAgentWatch[]; total: number}>(clientId, `/watches?id=${encodeURIComponent(id)}`);
export const createPersonalAgentWatch = (clientId: string, body: Pick<PersonalAgentWatch,'title'|'url'|'condition'|'value'|'intervalMinutes'>) => request<{watch: PersonalAgentWatch}>(clientId, '/watches', 'POST', body);
export const controlPersonalAgentWatch = (clientId: string, watch: PersonalAgentWatch, action: 'pause'|'resume'|'check'|'stop') => request<{watch: PersonalAgentWatch}>(clientId, `/watches/${encodeURIComponent(watch.id)}`, 'PATCH', {action,expectedControlVersion:watch.controlVersion});
export const removePersonalAgentWatch = (clientId: string, id: string) => request<{removed: boolean}>(clientId, `/watches/${encodeURIComponent(id)}`, 'DELETE');
export const readPersonalAgentNotifications = (clientId: string, unread = false, offset = 0) => request<{notifications: PersonalAgentNotification[]; total: number; unread: number}>(clientId, `/notifications?unread=${unread}&limit=${unread ? 1 : 50}&offset=${offset}`);
export const markPersonalAgentNotificationRead = (clientId: string, id: string) => request<{notification: PersonalAgentNotification}>(clientId, `/notifications/${encodeURIComponent(id)}/read`, 'POST');
export const readPersonalAgentNotificationTarget = (clientId: string, id: string) =>
  request<{roomId: string}>(clientId, `/notifications/${encodeURIComponent(id)}/target`);

export interface PersonalAgentFile {
  id: string; name: string; byteSize: number; pageCount: number;
  fields: { name: string; value: string; type: 'text' | 'checkbox' | 'unsupported' }[];
  source: string; parentId?: string; createdAt: string;
}
export const readPersonalAgentFiles = (clientId: string, offset = 0,id?:string) =>
  request<{ files: PersonalAgentFile[]; total: number }>(clientId, `/files?limit=50&offset=${offset}${id?`&id=${encodeURIComponent(id)}`:''}`);
export const readPersonalAgentTaskFiles = (clientId: string, roomId: string, offset: number) =>
  request<{ files: PersonalAgentFile[]; total: number }>(clientId, `/files?${new URLSearchParams({ roomId, limit: '50', offset: String(offset) })}`);
export const fillPersonalAgentFile = (clientId: string,id: string,fields: Record<string,string | boolean>) =>
  request<{ file: PersonalAgentFile }>(clientId, `/files/${encodeURIComponent(id)}/fill`,'POST',{ fields });
export const importPersonalAgentFile = async (clientId: string,file: File): Promise<{ file: PersonalAgentFile }> => {
  const checkAccount = checkRequestAccount(clientId);
  const response = await fetch(apiPath(`/api/personal-agent/files?name=${encodeURIComponent(file.name)}`), {
    method: 'POST',headers: { 'Content-Type': 'application/pdf','X-Client-Id': clientId,'X-Client-Auth-Token': localStorage.getItem('clientAuthToken') || '' },body: file,
  });
  const payload = response.ok ? await response.json() : await response.json().catch(() => null);
  checkAccount();
  if (!response.ok) throw Object.assign(new Error(typeof payload?.error === 'string' ? payload.error : 'Unable to import PDF'), {
    status: response.status,
  });
  return payload;
};
export const readPersonalAgentFile = (clientId: string, id: string) =>
  readPersonalAgentBlob(clientId, `/api/personal-agent/files/${encodeURIComponent(id)}/content`, 'Unable to read PDF');

export interface PersonalAgentInputRequest {
  id:string; roomId:string; turnId:string; question:string; fields:{name:string;type:'text'|'checkbox'}[];
  fileId?:string; answer?:{text:string;fields:Record<string,string|boolean>}; createdAt:string; answeredAt?:string;
}
export type PersonalAgentSavedAnswer = Required<Pick<PersonalAgentInputRequest,'id'|'question'|'answeredAt'|'answer'>>;
export interface PersonalAgentAnswerPage {
  answers: PersonalAgentSavedAnswer[];
  total: number;
  hasMore: boolean;
}
export interface PersonalAgentTaskDetail {
  savedAnswerCount?: number;
  queueIssue?: 'unavailable' | 'limit' | 'credits' | 'membership';
  canRetry: boolean;
  task?:{prompt:string;kind:'plan'|'document'|'finance'|'agent'|'monitor'};
  watch?:PersonalAgentWatch;
  files?:PersonalAgentFile[];fileTotal?:number;browsers?:PersonalBrowserFrame['session'][];
  room:Room; turns:import('./types').RoomAgentTurn[]; messages:import('./types').Message[]; hasMore:boolean; requests:PersonalAgentInputRequest[];actions:PersonalGoogleAction[];
}
type TaskDelegation = {
  kind: 'plan'|'document'|'finance'|'agent';
  prompt: string;
  title?: string;
  input: {csv?:string;messageId?:string};
} & ({goalId:string;expectedGoalUpdatedAt:string} | {goalId?:never;expectedGoalUpdatedAt?:never});

export const delegatePersonalAgentTask = (clientId:string, input:TaskDelegation) =>
  request<{room:Room}>(clientId,'/tasks','POST',input);
export const readPersonalAgentTask = (clientId:string,roomId:string,beforeMessageId?:string,requestId?:string) => {
  const query = new URLSearchParams();
  if (beforeMessageId) query.set('beforeMessageId',beforeMessageId);
  if (requestId) query.set('requestId',requestId);
  return request<PersonalAgentTaskDetail>(clientId,`/tasks/${encodeURIComponent(roomId)}${query.size ? `?${query}` : ''}`);
};
export const readPersonalAgentTaskHistory = (clientId:string,roomId:string,beforeMessageId:string,requestId?:string) => {
  const query = new URLSearchParams({view:'history',beforeMessageId});
  if (requestId) query.set('requestId',requestId);
  return request<Pick<PersonalAgentTaskDetail,'messages'|'hasMore'>>(clientId,`/tasks/${encodeURIComponent(roomId)}?${query}`);
};
export const readPersonalAgentTaskAnswers = (clientId:string,roomId:string,beforeAnswerId?:string) => {
  const query = new URLSearchParams({view:'answers'});
  if (beforeAnswerId) query.set('beforeAnswerId',beforeAnswerId);
  return request<PersonalAgentAnswerPage>(clientId,`/tasks/${encodeURIComponent(roomId)}?${query}`);
};
export const controlPersonalAgentTask=(clientId:string,roomId:string,action:'pause'|'resume'|'cancel'|'retry',expectedControlVersion?:string)=>request<{room:Room}>(clientId,`/tasks/${encodeURIComponent(roomId)}/control`,'POST',{action,expectedControlVersion});
type PersonalAnswer = NonNullable<PersonalAgentInputRequest['answer']>;
export function samePersonalAgentAnswer(a: PersonalAnswer, b: PersonalAnswer) {
  return a.text === b.text && Object.keys(a.fields).length === Object.keys(b.fields).length &&
    Object.entries(a.fields).every(([name, value]) => b.fields[name] === value);
}

export class PersonalAgentAnswerConflict extends Error {
  constructor(readonly savedAnswer: PersonalAnswer) {
    super('A different answer was already saved.');
  }
}

export async function answerPersonalAgentTaskInput(clientId:string,roomId:string,id:string,answer:PersonalAnswer) {
  const result = await request<{request:PersonalAgentInputRequest}>(clientId,`/tasks/${encodeURIComponent(roomId)}/inputs/${encodeURIComponent(id)}`,'POST',answer);
  // A repeated POST is idempotent and returns the first saved answer.
  const saved = result.request.answer;
  if (saved && !samePersonalAgentAnswer(answer, saved)) throw new PersonalAgentAnswerConflict(saved);
  return result;
}

export interface PersonalMail {
  connectionId?: string;
  id: string; threadId: string; from: string; sender: string; to: string[]; subject: string;
  body: string; date: string; unread: boolean; label: string; attachments: string[];
}
export interface PersonalCalendarEvent {
  id: string; calendarId: string; title: string; start: string; end: string; allDay: boolean;
  timeZone: string; location: string; description: string; attendees: string[];
}
export interface PersonalEmailDraft {
  id?: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string;
  attachmentIds: string[]; threadId?: string; replyToMessageId?: string; replyConnectionId?: string; updatedAt?: string;
}
export interface PersonalGoogleSource { connectionId: string; account: string }
export interface PersonalGoogleAction {
  id: string; title: string; kind: 'email.send' | 'calendar.create' | 'calendar.update' | 'calendar.delete';
  data: Record<string,unknown>; account: string; status: string; createdAt:string;updatedAt: string;
  sourceRoomId?:string;sourceTurnId?:string;connectionId?:string;
  target?: PersonalCalendarEvent; result?: string; error?: string; expiresAt: string;
}
export interface PersonalGoogleStatus {
  configured: boolean; connected: boolean; connectionId?: string; account?: string; canSend: boolean; canEditCalendar: boolean;
}
export interface PersonalCalendarChoice { id: string; name: string; timeZone: string; accessRole: string; }
export const personalGoogleRequest = <T>(clientId: string,path: string,method = 'GET',data?: Record<string,unknown>) => request<T>(clientId,path,method,data);

export { request as requestPersonalAgent };
