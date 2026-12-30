import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AddressInfo } from 'node:net';
import express from 'express';
import { registerPersonalAgentRoutes, PersonalAgentRouteOptions } from './personalAgentRoutes';
import { PersonalAgentIdeaService } from '../services/personalAgentIdeas';
import { PersonalAgentResultService } from '../services/personalAgentResults';
import { PersonalAgentTaskService } from '../services/personalAgentTasks';
import { RoomPaginationBoundaryExpiredError } from '../repositories/store';
import { PersonalAgentGoogleService } from '../services/personalAgentGoogle';
import { PersonalGoogleError } from '../services/personalAgentGoogleAuth';
import { getRoomActor, authorizeRoomAction } from '../socket/roomAuthorization';
import { PersonalAgentGoal, PersonalAgentIdea, PersonalAgentProfile, Room } from '../types';

const now = '2026-10-05T12:00:00.000Z';
const privateRoom: Room = {
  id: 'private-main', name: 'My Agent', description: '', creatorId: 'owner', createdAt: now,
  type: 'codeAgent', codeAgentBackend: 'codex-app-server', codeAgentAccess: 'owner',
  personalAgentOwnerId: 'owner', personalAgentThreadKind: 'main',
};
const profile: PersonalAgentProfile = {
  clientId: 'owner', name: 'My Agent', avatar: '✦', instructions: '', memory: '',
  mainRoomId: privateRoom.id, createdAt: now, updatedAt: now,
};
const closes: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(closes.splice(0).map(close => close())); });

async function startServer(services: Pick<PersonalAgentRouteOptions, 'google' | 'ideas' | 'tasks' | 'results' | 'reviewDecided'> = {}, overrides: Partial<PersonalAgentRouteOptions['store']> = {}) {
  const profiles = new Map([['owner', { ...profile }], ['other', { ...profile, clientId: 'other', mainRoomId: 'other-main' }]]);
  const goals = new Map<string, PersonalAgentGoal>();
  const interrupted: string[] = [];
  const rooms = new Map<string, Room>([[privateRoom.id, { ...privateRoom }]]);
  const store = {
    getAccountByClientId: async (clientId: string) => clientId === 'guest' ? null : { primaryClientId: clientId },
    ensurePersonalAgentProfile: async (clientId: string) => profiles.get(clientId),
    readPersonalAgentRooms: async (clientId: string) => [...rooms.values()].filter(room => room.personalAgentOwnerId === clientId),
    readPersonalAgentGoals: async (clientId: string) => [...goals.values()].filter(goal => goal.clientId === clientId),
    updatePersonalAgentProfile: async (clientId: string, updates: Partial<PersonalAgentProfile>) => {
      const updated = { ...profiles.get(clientId)!, ...updates };
      profiles.set(clientId, updated); return updated;
    },
    savePersonalAgentGoal: async (goal: PersonalAgentGoal) => { goals.set(goal.id, goal); return goal; },
    pausePersonalAgentGoal: async (goal: PersonalAgentGoal, expected: string) => {
      assert.equal(goals.get(goal.id)?.updatedAt, expected);
      goals.set(goal.id, goal);
      return { goal, runningTurns: [{ roomId: 'goal-task', turnId: 'active' }] };
    },
    stopPersonalAgentGoal: async (owner: string, id: string, expected: string, remove: boolean) => {
      const goal = goals.get(id)!;
      assert.equal(owner, goal.clientId);
      assert.equal(expected, goal.updatedAt);
      if (remove) goals.delete(id);
      return { goal: { ...goal, enabled: false }, changedRoomIds: [], runningRoomIds: [] };
    },
    deletePersonalAgentGoal: async (clientId: string, id: string) => goals.get(id)?.clientId === clientId && goals.delete(id),
    createPersonalAgentThread: async (clientId: string, name: string) => {
      const room: Room = { ...privateRoom, id: 'task', name, creatorId: clientId, personalAgentOwnerId: clientId, personalAgentThreadKind: 'task' };
      rooms.set(room.id, room); return room;
    },
    updatePersonalAgentThread: async (clientId: string, id: string, updates: { name?: string; archived?: boolean }) => {
      const room = rooms.get(id);
      if (!room || room.personalAgentOwnerId !== clientId || room.personalAgentThreadKind !== 'task') return null;
      const updated = { ...room, ...(updates.name ? { name: updates.name } : {}),
        ...(updates.archived !== undefined ? { personalAgentArchivedAt: updates.archived ? now : undefined } : {}) };
      rooms.set(id, updated); return updated;
    },
    ...overrides,
  };
  const app = express(); app.use(express.json());
  registerPersonalAgentRoutes(app, {
    ...services,
    store: store as any, logger: { error() {}, warn() {} } as any,
    getClientId: req => String(req.query.clientId || req.body?.clientId || ''),
    authorizeClientRequest: async (req, res, clientId) => {
      if (req.header('x-client-auth-token') === `${clientId}-token`) return true;
      res.status(401).json({ error: 'Invalid token' }); return false;
    },
    goalExecution: {
      startGoal: async () => ({ room: { ...privateRoom, id: 'goal-task', personalAgentThreadKind: 'task' } }),
      interruptTurn: async (roomId, clientId, _reason, turnId) => {
        interrupted.push([roomId, clientId, turnId].join('/'));
        return { success: true };
      },
    },
  });
  const server = app.listen(0); await new Promise<void>(resolve => server.once('listening', resolve));
  closes.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = async (path: string, clientId = 'owner', method = 'GET', body?: unknown) => fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-client-auth-token': `${clientId}-token` },
    ...(body ? { body: JSON.stringify({ ...(body as object), clientId }) } : {}),
  });
  return { request, base, goals, profiles, interrupted };
}

describe('personal agent API', () => {
  it('keeps saved answers separate from message and single-question reads', async () => {
    const page = {answers:[{id:'first', question:'City?', answer:{text:'Osaka',fields:{}}, answeredAt:now}], total:21, hasMore:false};
    const tasks = new PersonalAgentTaskService({
      readRoomByIdStrict: async () => privateRoom,
      readPersonalAgentWatches: async () => ({watches:[]}),
      readPersonalAgentAnswers: async (owner:string, room:string, before?:string) => {
        assert.equal(owner, 'owner');
        assert.equal(room, privateRoom.id);
        if (before === 'offline') throw new Error('offline');
        return before === 'second' ? page : null;
      },
    } as any);
    const {request} = await startServer({tasks});
    const url = '/api/personal-agent/tasks/private-main?clientId=owner&view=answers';
    for (const invalid of ['beforeAnswerId=', 'beforeAnswerId=a&beforeAnswerId=b', 'beforeMessageId=m', 'requestId=q']) {
      assert.equal((await request(url + '&' + invalid)).status, 400);
    }
    assert.equal((await request(url + '&beforeAnswerId=missing')).status, 409);
    assert.equal((await request(url + '&beforeAnswerId=offline')).status, 500);
    assert.equal((await request(url, 'other')).status, 401);
    assert.deepEqual(await (await request(url + '&beforeAnswerId=second')).json(), page);
  });

  it('requires a task history boundary and separates expired, unavailable and failed reads', async () => {
    const tasks = new PersonalAgentTaskService({
      readRoomByIdStrict: async () => privateRoom,
      readPersonalAgentWatches: async () => ({ watches: [] }),
      readPersonalAgentInputRequest: async (_owner: string, _room: string, id: string) => id === 'old' ? {answeredAt: now} : null,
      readPersonalAgentTaskMessages: async (room: string, before: string) => {
        if (before === 'expired') throw new RoomPaginationBoundaryExpiredError(room, before);
        if (before === 'offline') throw new Error('unavailable');
        return {messages: [{id:'first'}], hasMore:false};
      },
    } as any);
    const { request } = await startServer({tasks});
    const page = '/api/personal-agent/tasks/private-main?view=history&clientId=owner';
    for (const invalid of ['', '&beforeMessageId=', '&beforeMessageId=a&beforeMessageId=b', '&beforeMessageId=a&requestId=']) {
      assert.equal((await request(page + invalid)).status, 400);
    }
    assert.equal((await request(page + '&beforeMessageId=expired')).status, 409);
    assert.equal((await request(page + '&beforeMessageId=offline')).status, 500);
    assert.equal((await request(page + '&beforeMessageId=a&requestId=missing')).status, 404);
    assert.deepEqual(await (await request(page + '&beforeMessageId=a&requestId=old')).json(), {messages:[{id:'first'}], hasMore:false});
  });

  it('serves newest results only for an authenticated room and rejects mixed pagination', async () => {
    const calls: unknown[] = [];
    const results = new PersonalAgentResultService({
      async readPersonalAgentResultPage(clientId: string, page: { beforeId?: string }) {
        calls.push([clientId, page]);
        if (page.beforeId) return null;
        return { results: [{ id: 'new', clientId, objectKey: 'private' }], hasMore: false };
      },
      async readPersonalAgentResults() { return { results: [], total: 0 }; },
    } as any, {} as any, {} as any);
    const { request, base } = await startServer({ results });
    const path = '/api/personal-agent/results?clientId=owner';
    const newest = path + '&roomId=room&order=newest';
    assert.equal((await fetch(base + newest)).status, 401);
    assert.equal((await request(newest, 'other')).status, 401);
    assert.equal((await request(path + '&order=newest')).status, 400);
    assert.equal((await request(path + '&roomId=room&beforeId=a')).status, 400);
    for (const invalid of ['offset=0', 'turnId=turn', 'id=id', 'beforeId=a&afterId=b', 'beforeId=', 'afterId=a&afterId=b', 'limit=0', 'limit=101']) {
      assert.equal((await request(newest + '&' + invalid)).status, 400, invalid);
    }
    assert.deepEqual(await (await request(path + '&turnId=turn&offset=50')).json(), { results: [], total: 0 });
    const page = await request(newest + '&afterId=old');
    assert.match(page.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(await page.json(), { results: [{ id: 'new' }], hasMore: false });
    assert.equal((await request(newest + '&beforeId=gone&limit=5')).status, 404);
    assert.deepEqual(calls, [['owner', { roomId: 'room', limit: 10, afterId: 'old' }], ['owner', { roomId: 'room', limit: 5, beforeId: 'gone' }]]);
  });

  it('passes the displayed connection to thread and events reads and rejects ambiguous sources', async () => {
    const grants: (string | undefined)[] = [];
    const read = async (owner: string, _resource: unknown, expected?: string) => {
      assert.equal(owner, 'owner');
      grants.push(expected);
      if (expected === 'old') throw new PersonalGoogleError('Account changed', 409);
      return {};
    };
    const { request } = await startServer({ google: { thread: read, events: read } as unknown as PersonalAgentGoogleService });
    for (const endpoint of ['mail/threads/selected', 'calendar/events']) {
      const path = '/api/personal-agent/' + endpoint + '?clientId=owner';
      assert.equal((await request(path + '&expectedConnectionId=old')).status, 409);
      assert.equal((await request(path + '&expectedConnectionId=current')).status, 200);
      assert.equal((await request(path)).status, 200);
      assert.equal((await request(path + '&expectedConnectionId=')).status, 400);
      assert.equal((await request(path + '&expectedConnectionId=a&expectedConnectionId=b')).status, 400);
    }
    assert.deepEqual(grants, ['old', 'current', undefined, 'old', 'current', undefined]);
  });

  it('binds attachment imports to the exact displayed grant while accepting legacy callers', async () => {
    const google = { importAttachment: async (_owner: string, _ref: string, _claim: unknown, expected?: string) => {
      if (expected !== undefined && expected !== 'current') throw new PersonalGoogleError('Changed grant', 409);
      return {file:{id:'original'}};
    }} as PersonalAgentGoogleService;
    const { request } = await startServer({ google });
    const post = (expectedConnectionId?: unknown) => request('/api/personal-agent/mail/attachments','owner','POST',
      {reference:'mail:part:Form.pdf', expectedConnectionId});
    for (const invalid of [null, '', ['current']]) assert.equal((await post(invalid)).status, 400);
    for (const old of ['stale', ' current ']) assert.equal((await post(old)).status, 409);
    for (const grant of ['current', undefined]) {
      const reply = await post(grant);
      assert.equal(reply.status, 201);
      assert.deepEqual(await reply.json(), {file:{id:'original'}});
    }
  });

  it('requires the displayed Google grant and wakes tasks only on committed connection changes', async () => {
    let wakes = 0;
    const attempts: string[] = [];
    const google = {auth: {
      status: async (owner: string) => ({connected: true, connectionId: owner + '-current'}),
      callback: async () => {},
      disconnect: async (owner: string, id: string, committed: () => void) => {
        attempts.push(owner + '/' + id);
        if (id !== owner + '-current') throw new PersonalGoogleError('Changed', 409);
        committed();
        throw new PersonalGoogleError('Disconnected locally', 502, 'google_revocation_unconfirmed');
      },
    }} as unknown as PersonalAgentGoogleService;
    const {request, base} = await startServer({google, reviewDecided: async () => { wakes++; throw Error('busy'); }});
    const path = '/api/personal-agent/google';
    const status = await request(path + '?clientId=owner');
    assert.match(status.headers.get('cache-control')!, /private, no-store/);
    assert.equal((await status.json()).connectionId, 'owner-current');
    const disconnect = (expectedConnectionId?: unknown) => request(path + '/disconnect', 'owner', 'POST', {expectedConnectionId});
    for (const invalid of [undefined, null, ' ', 42]) assert.equal((await disconnect(invalid)).status, 409);
    assert.equal((await disconnect('other-current')).status, 409);
    assert.deepEqual(attempts, ['owner/other-current']);
    assert.equal((await fetch(base + path + '/callback?error=access_denied')).status, 400);
    assert.equal(wakes, 0);
    const result = await disconnect('owner-current');
    assert.equal(result.status, 502);
    assert.equal((await result.json()).code, 'google_revocation_unconfirmed');
    assert.equal(wakes, 1);
    assert.equal((await fetch(base + path + '/callback?state=test&code=synthetic')).status, 200);
    assert.equal(wakes, 2);
  });

  it('authenticates pending reads and validates the page before querying the owner', async () => {
    const calls: unknown[] = [];
    const { request, base } = await startServer({}, {
      readPersonalAgentPending: async (owner, page) => {
        calls.push([owner, page]);
        return { items: [], total: 0 };
      },
    });
    const path = '/api/personal-agent/pending?clientId=owner';
    assert.equal((await fetch(base + path)).status, 401);
    assert.equal((await request(path, 'other')).status, 401);
    assert.equal((await request('/api/personal-agent/pending?clientId=guest', 'guest')).status, 401);
    for (const invalid of ['limit=0', 'limit=51', 'limit=1.5', 'limit=2&limit=3', 'offset=-1', 'offset=0.5', 'offset=bad']) {
      assert.equal((await request(path + '&' + invalid)).status, 400, invalid);
    }
    const page = await request(path);
    assert.match(page.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(await page.json(), { items: [], total: 0 });
    assert.equal((await request('/api/personal-agent/pending?clientId=other&offset=10&limit=50', 'other')).status, 200);
    assert.deepEqual(calls, [['owner', { limit: 20, offset: 0 }], ['other', { limit: 50, offset: 10 }]]);
  });

  it('returns the exact review version and passes the selected question through to its room', async () => {
    const action = { id: 'pending', status: 'awaiting_review', data: { body: 'review text' } };
    const google = new PersonalAgentGoogleService({
      readPersonalAgentReview: async (who: string, id: string) => who === 'owner' && id === action.id
        ? { clientId: who, kind: 'action', id, data: action, updatedAt: now } : null,
    } as any, {} as any, {} as any);
    const { request } = await startServer({ google, tasks: {
      detail: async (...args: unknown[]) => ({ args }),
    } as any });
    const path = '/api/personal-agent/actions/';
    assert.equal((await request(path + 'pending?clientId=other', 'other')).status, 404);
    assert.equal((await request(path + 'missing?clientId=owner')).status, 404);
    const response = await request(path + 'pending?clientId=owner');
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(await response.json(), { action: { ...action, updatedAt: now } });
    const selected = await request('/api/personal-agent/tasks/main?clientId=owner&beforeMessageId=cursor&requestId=input');
    assert.deepEqual(await selected.json(), { args: ['owner', 'main', 'cursor', 'input'] });
  });

  it('reuses the snapshot and skips mail and task reads for disconnected accounts', async () => {
    const reads = { rooms: 0, goals: 0, mail: 0, tasks: 0 };
    const chats: Room[] = Array.from({ length: 100 }, (_, i) => ({
      ...privateRoom, id: 'side-' + i, personalAgentThreadKind: 'task', personalAgentTaskStatus: 'complete',
    }));
    const store = {
      readPersonalAgentRooms: async () => { reads.rooms++; return [privateRoom, ...chats]; },
      readPersonalAgentGoals: async () => { reads.goals++; return []; },
      readPersonalGoogleCredential: async () => null,
      readPersonalGoogleRecords: async () => { reads.mail++; return []; },
      readPersonalAgentTask: async () => { reads.tasks++; return null; },
      readPersonalAgentIdeas: async () => ({ ideas: [], total: 0 }),
    };
    const { request } = await startServer({ ideas: new PersonalAgentIdeaService(store as any) }, store);
    const response = await request('/api/personal-agent?clientId=owner');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).rooms.length, 101);
    assert.deepEqual(reads, { rooms: 1, goals: 1, mail: 0, tasks: 0 });
  });

  it('returns the full idea count with the first page, including dismissed entries', async () => {
    const ideas = Array.from({ length: 50 }, (_, index) => ({ id: String(index), status: 'dismissed' }));
    const { request } = await startServer({ ideas: { refresh: async (clientId: string, options: { status: string }) => {
      assert.equal(clientId, 'owner');
      assert.equal(options.status, 'all');
      return { ideas, total: 52 };
    } } as any });
    const snapshot = await (await request('/api/personal-agent?clientId=owner')).json();
    assert.deepEqual(snapshot.ideas, ideas);
    assert.equal(snapshot.ideasTotal, 52);
  });

  it('loads the conversation list with oversized mail headers while preserving manual validation', async () => {
    const subject = '📅'.repeat(9000);
    const source = { id: 'mail-id', title: subject, excerpt: 'Can we meet?', recordedAt: now, kind: 'mail' as const };
    const saved: PersonalAgentIdea[] = [];
    const store = {
      readPersonalAgentRooms: async () => [privateRoom],
      readPersonalAgentGoals: async () => [],
      readPersonalGoogleCredential: async () => ({ connectionId: 'current' }),
      readPersonalGoogleRecords: async () => [{ connectionId: 'current', data: {
        id: source.id, label: 'Inbox', subject, sender: 'S'.repeat(2000), body: source.excerpt, attachments: [],
      } }],
      readPersonalAgentIdeaSource: async () => source,
      savePersonalAgentIdea: async (idea: PersonalAgentIdea) => { saved.push(idea); return idea; },
      readPersonalAgentIdeas: async () => ({ ideas: saved, total: saved.length }),
    };
    const ideas = new PersonalAgentIdeaService(store as any);
    const { request } = await startServer({ ideas });
    const response = await request('/api/personal-agent?clientId=owner');
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.rooms[0].id, privateRoom.id);
    assert.equal(snapshot.ideas.length, 1);
    const [idea] = saved;
    assert.equal(idea.source.title, subject);
    assert.ok(idea.title.length <= 160 && idea.reason.length <= 2000 && idea.prompt.length <= 16000);
    assert.match(idea.prompt, /before preparing a reply\.$/);
    assert.doesNotThrow(() => encodeURIComponent(idea.title + idea.reason + idea.prompt));
    await assert.rejects(ideas.propose('owner', {
      sourceKind: 'mail', sourceId: source.id, title: subject, reason: 'Follow up', prompt: 'Prepare a reply',
    }), /Invalid title/);
  });

  it('retires a handled mail suggestion outside the recent mail page without reading ordinary chats', async () => {
    const source = { id: 'older-mail', kind: 'mail' as const, recordedAt: now };
    const idea = { id: 'pending', status: 'new', taskKind: 'plan', source, updatedAt: now };
    const reads: string[] = [];
    const store = {
      readPersonalAgentGoals: async () => [],
      readPersonalAgentRooms: async () => [
        { id: 'chat', personalAgentTaskStatus: 'complete' },
        { id: 'watch', personalAgentTaskKind: 'monitor', personalAgentTaskStatus: 'complete' },
        { id: 'task', personalAgentTaskKind: 'plan', personalAgentTaskStatus: 'complete' },
      ],
      readPersonalGoogleCredential: async () => ({ connectionId: 'current' }),
      readPersonalGoogleRecords: async () => [],
      readPersonalAgentTask: async (_owner: string, id: string) => {
        reads.push(id);
        return { kind: 'plan', input: { messageId: source.id } };
      },
      readPersonalAgentIdeas: async (_owner: string, { status }: { status?: string }) =>
        status && status !== idea.status ? { ideas: [], total: 0 } : { ideas: [idea], total: 1 },
      readPersonalAgentIdeaSource: async () => source,
      dismissPersonalAgentIdea: async () => { idea.status = 'dismissed'; return idea; },
    };
    const { request } = await startServer({ ideas: new PersonalAgentIdeaService(store as any) }, store as any);
    const response = await request('/api/personal-agent?clientId=owner');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ideas[0].status, 'dismissed');
    assert.deepEqual(reads, ['task']);
  });

  it('reads snapshots without synchronizing Gmail, even when Gmail is over quota', async () => {
    let mailCalls = 0;
    let localRefreshes = 0;
    const { request } = await startServer({
      google: { auth: { status: async () => ({ connected: true }) }, mail: async () => {
        mailCalls++; throw new PersonalGoogleError('Gmail quota exceeded', 403);
      } } as any,
      ideas: { refresh: async () => { localRefreshes++; return { ideas: [], total: 0 }; } } as any,
    });
    for (let poll = 0; poll < 2; poll++) {
      const response = await request('/api/personal-agent?clientId=owner');
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).ideas, []);
    }
    assert.equal(localRefreshes, 2);
    assert.equal(mailCalls, 0);
    const refresh = await request('/api/personal-agent/ideas/refresh', 'owner', 'POST', {});
    assert.equal(refresh.status, 403);
    assert.equal((await refresh.json()).error, 'Gmail quota exceeded');
    assert.equal(mailCalls, 1);
    assert.equal(localRefreshes, 2);
  });

  it('synchronizes connected mail before explicitly refreshing suggestions', async () => {
    const calls: string[] = [];
    let connected = true;
    const { request } = await startServer({
      google: { auth: { status: async () => ({ connected }) }, mail: async (clientId: string) => {
        assert.equal(clientId, 'owner'); calls.push('mail');
      } } as any,
      ideas: { refresh: async (_id: string, options: { status: string }) => {
        assert.equal(options.status, 'all'); calls.push('ideas'); return { ideas: [], total: 0 };
      } } as any,
    });
    assert.equal((await request('/api/personal-agent/ideas/refresh', 'owner', 'POST', {})).status, 200);
    assert.deepEqual(calls, ['mail', 'ideas']);
    connected = false;
    calls.length = 0;
    assert.equal((await request('/api/personal-agent/ideas/refresh', 'owner', 'POST', {})).status, 200);
    assert.deepEqual(calls, ['ideas']);
  });

  it('requires a signed-in account and rejects impersonation', async () => {
    const { base, request } = await startServer();
    assert.equal((await fetch(`${base}/api/personal-agent?clientId=owner`)).status, 401);
    assert.equal((await request('/api/personal-agent?clientId=owner', 'other')).status, 401);
    assert.equal((await request('/api/personal-agent?clientId=guest', 'guest')).status, 401);
    const response = await request('/api/personal-agent?clientId=owner');
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.profile.mainRoomId, privateRoom.id);
    assert.equal(snapshot.ideasTotal, 0);
  });

  it('persists profile and routine edits, while another user cannot edit or run the goal', async () => {
    const { request, interrupted } = await startServer();
    const edit = await request('/api/personal-agent/profile', 'owner', 'PUT', { name: 'Atlas', memory: 'Prefer Chinese' });
    assert.equal((await edit.json()).profile.memory, 'Prefer Chinese');
    const create = await request('/api/personal-agent/goals', 'owner', 'POST', { title: 'Morning', prompt: 'Read the news', schedule: 'daily', time: '09:00', timezone: 'America/Los_Angeles' });
    const goal = (await create.json()).goal;
    assert.equal(create.status, 201); assert.ok(goal.nextRunAt);
    assert.equal((await request(`/api/personal-agent/goals/${goal.id}`, 'other', 'PATCH', { title: 'Stolen' })).status, 404);
    assert.equal((await request(`/api/personal-agent/goals/${goal.id}/run`, 'other', 'POST', {})).status, 404);
    const pause = await request(`/api/personal-agent/goals/${goal.id}`, 'owner', 'PATCH', { enabled: false });
    assert.equal((await pause.json()).goal.nextRunAt, undefined);
    assert.deepEqual(interrupted, ['goal-task/owner/active']);
    assert.equal((await request(`/api/personal-agent/goals/${goal.id}/run`, 'owner', 'POST', {})).status, 202);
    assert.equal((await request(`/api/personal-agent/goals/${goal.id}`, 'owner', 'PATCH', { title: 'New name' })).status, 200);
    assert.deepEqual(interrupted, ['goal-task/owner/active']);
    assert.equal((await request(`/api/personal-agent/goals/${goal.id}`, 'owner', 'DELETE', {})).status, 200);
  });

  it('rejects invalid times and oversized memory before saving', async () => {
    const { request, profiles } = await startServer();
    assert.equal((await request('/api/personal-agent/goals', 'owner', 'POST', { title: 'Bad', prompt: 'Run', time: '25:00' })).status, 400);
    assert.equal((await request('/api/personal-agent/profile', 'owner', 'PUT', { memory: 'x'.repeat(16001) })).status, 400);
    assert.equal(profiles.get('owner')!.memory, '');
  });

  it('creates explicit weekly and one-time schedules and rejects a stale form edit', async () => {
    const { request } = await startServer();
    const input = { title: 'Friday report', prompt: 'Review progress', schedule: 'weekly', weekday: 5, time: '09:00', timezone: 'America/Los_Angeles' };
    const weekly = (await (await request('/api/personal-agent/goals', 'owner', 'POST', input)).json()).goal;
    assert.equal(weekly.weekday, 5); assert.ok(weekly.nextRunAt);
    assert.equal((await request(`/api/personal-agent/goals/${weekly.id}`, 'owner', 'PATCH', { title: 'Stale', expectedUpdatedAt: now })).status, 409);
    const runAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const response = await request('/api/personal-agent/goals', 'owner', 'POST', { ...input, schedule: 'once', runAt });
    assert.equal(response.status, 201);
    const once = (await response.json()).goal;
    assert.equal(once.runAt, runAt); assert.equal(once.nextRunAt, runAt); assert.equal(once.weekday, undefined);
    assert.equal((await request('/api/personal-agent/goals', 'owner', 'POST', { ...input, weekday: undefined })).status, 400);
  });

  it('renames, archives and restores only owned side conversations, preserving the main chat', async () => {
    const { request } = await startServer();
    const created = await request('/api/personal-agent/threads', 'owner', 'POST', { name: 'Trip planning' });
    const { room } = await created.json();
    const path = `/api/personal-agent/threads/${room.id}`;
    assert.equal((await request(path, 'other', 'PATCH', { name: 'Stolen' })).status, 404);
    const renamed = await request(path, 'owner', 'PATCH', { name: '  Summer trip  ' });
    assert.equal((await renamed.json()).room.name, 'Summer trip');
    const archived = (await (await request(path, 'owner', 'PATCH', { archived: true })).json()).room;
    assert.ok(archived.personalAgentArchivedAt);
    assert.equal(archived.name, 'Summer trip');
    const snapshot = await (await request('/api/personal-agent?clientId=owner')).json();
    assert.ok(snapshot.rooms.find((item: Room) => item.id === room.id).personalAgentArchivedAt);
    const restored = (await (await request(path, 'owner', 'PATCH', { archived: false })).json()).room;
    assert.equal(restored.id, room.id);
    assert.equal(restored.personalAgentArchivedAt, undefined);
    assert.equal((await request(`/api/personal-agent/threads/${privateRoom.id}`, 'owner', 'PATCH', { archived: true })).status, 400);
    for (const body of [{}, { name: '' }, { name: 'x'.repeat(101) }, { archived: 'true' }]) {
      assert.equal((await request(path, 'owner', 'PATCH', body)).status, 400);
    }
  });
});

describe('personal room access', () => {
  it('denies reads and subscriptions even when a second user has an old membership row', async () => {
    const store = { getRoomById: async () => privateRoom, getRoomMember: async () => ({ roomId: privateRoom.id, clientId: 'other', role: 'admin' }) };
    assert.equal(await getRoomActor(store as any, privateRoom.id, 'other'), null);
  });

  it('prevents the owner from transferring or inviting administrators', async () => {
    const store = { getRoomById: async () => privateRoom, getRoomMember: async () => ({ roomId: privateRoom.id, clientId: 'owner', role: 'owner' }) };
    for (const action of [{ type: 'room.transferOwnership', targetClientId: 'other' }, { type: 'room.manageAdmins' }, { type: 'room.manageMembers' }] as const) {
      assert.equal((await authorizeRoomAction({ store: store as any, roomId: privateRoom.id, clientId: 'owner', action })).ok, false);
    }
  });
});
