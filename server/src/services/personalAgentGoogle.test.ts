import assert from 'node:assert/strict';
import test from 'node:test';
import type { RoomStore } from '../repositories/store';
import type { PersonalAgentFileService } from './personalAgentFiles';
import { PersonalAgentGoogleService } from './personalAgentGoogle';
import { PersonalAgentGoogleAuth, PersonalGoogleError } from './personalAgentGoogleAuth';
import { GoogleApiError } from './personalAgentGoogleClient';

const owner = 'owner';
const message = { id: 'message', threadId: 'thread' };
const thread = { id: message.threadId, messages: [message] };
const conflict = (error: unknown) => error instanceof PersonalGoogleError && error.status === 409;

function fixture() {
  const state = {
    grant: 'first' as string | null,
    requests: [] as Request[],
    respond: () => Response.json(thread),
  };
  const store = {} as RoomStore;
  store.readPersonalGoogleRecords = async (_client, kind) => kind === 'mail' ? [{
    clientId: owner, kind, id: message.id, data: message, connectionId: 'first', updatedAt: new Date().toISOString(),
  }] : [];
  store.savePersonalGoogleRecord = async record => record;
  const auth = new PersonalAgentGoogleAuth(store, {});
  auth.tokens = async () => state.grant ? {
    connectionId: state.grant, account: 'same@example.org', scopes: [],
    accessToken: state.grant, expiresAt: Date.now() + 3600000,
  } : null;
  const service = new PersonalAgentGoogleService(store, auth, {} as PersonalAgentFileService, async (input, init) => {
    state.requests.push(new Request(input, init));
    return state.respond();
  });
  return { state, store, service };
}

test('stale detail links never query the newly connected account', async () => {
  const { state, service } = fixture();
  await assert.rejects(service.thread(owner, thread.id, 'old'), conflict);
  await assert.rejects(service.events(owner, { calendarId: 'primary' }, 'old'), conflict);
  assert.equal(state.requests.length, 0);
});

test('a cached message cannot switch grants while resolving its thread', async () => {
  const { state, store, service } = fixture();
  const records = store.readPersonalGoogleRecords!;
  store.readPersonalGoogleRecords = async (...args) => {
    const rows = await records(...args);
    state.grant = 'second';
    return rows;
  };
  await assert.rejects(service.message(owner, message.id), conflict);
  assert.equal(state.requests.length, 0);
});

for (const operation of ['mail', 'thread', 'calendars', 'events'] as const) {
  test(`rejects a late empty ${operation} response after reconnection or disconnect`, async () => {
    const { state, service } = fixture();
    state.respond = () => {
      state.grant = operation === 'calendars' ? null : 'second';
      return Response.json({ id: thread.id, messages: [], items: [] });
    };
    const read = () => operation === 'thread' ? service.thread(owner, thread.id, 'first')
      : operation === 'events' ? service.events(owner, {}, 'first') : service[operation](owner);
    await assert.rejects(read(), conflict);
    assert.equal(state.requests.length, 1);
  });
}

test('rechecks the grant after the last message cache write', async () => {
  const { state, store, service } = fixture();
  store.savePersonalGoogleRecord = async record => {
    assert.equal(record.connectionId, 'first');
    state.grant = 'second';
    return record;
  };
  await assert.rejects(service.message(owner, message.id), conflict);
  assert.equal(state.requests[0].headers.get('authorization'), 'Bearer first');
});

test('distinguishes a revoked in-flight attachment read from a provider authentication error', async () => {
  const { state, store, service } = fixture();
  const reference = 'message:part:Form.pdf';
  store.resolvePersonalGoogleAttachment = async () => 'missing';
  store.readPersonalGoogleRecords = async () => [{
    clientId: owner, kind: 'mail', id: message.id, connectionId: 'first',
    data: { attachments: [reference] }, updatedAt: new Date().toISOString(),
  }];
  state.respond = () => Response.json({}, { status: 401 });
  await assert.rejects(service.importAttachment(owner, reference), { status: 401 });
  state.respond = () => { state.grant = 'second'; return Response.json({}, { status: 401 }); };
  await assert.rejects(service.importAttachment(owner, reference), conflict);
});

test('returns the original message and preserves upstream errors for an unchanged grant', async () => {
  const { state, service } = fixture();
  assert.equal((await service.message(owner, message.id)).mail.id, message.id);
  for (const status of [401, 403, 404, 503]) {
    state.respond = () => Response.json({}, { status });
    await assert.rejects(service.thread(owner, thread.id, 'first'),
      error => error instanceof GoogleApiError && error.status === status);
  }
  state.respond = () => Response.json({ id: thread.id, messages: [] });
  await assert.rejects(service.thread(owner, thread.id, 'first'), { status: 404 });
});
