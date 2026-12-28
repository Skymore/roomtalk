import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { it } from 'node:test';
import express from 'express';
import { CodeAgentRoomContextService } from '../services/codeAgentRoomContext';
import { PersonalAgentComputerService } from '../services/personalAgentComputer';
import { registerPersonalAgentComputerContextRoutes } from './personalAgentComputerContextRoutes';
import { registerPersonalAgentRoutes } from './personalAgentRoutes';

it('keeps the interactive desktop link on the signed-in user route and preserves scoped computer tools', async t => {
  let active = true;
  const store = {
    async getRoomMember() { return null; },
    async getRoomById() { return { id: 'private', creatorId: 'owner', personalAgentOwnerId: 'owner', type: 'codeAgent', codeAgentAccess: 'owner' }; },
    async hasActiveCodeAgentRoomLease() { return active; },
    async getAccountByClientId() { return { primaryClientId: 'owner' }; },
    async ensurePersonalAgentProfile() { return { clientId: 'owner' }; },
  } as any;
  const link = 'https://desktop.example.test/session';
  const desktopUrl = t.mock.fn(async () => ({ url: link }));
  const execute = t.mock.fn(async () => ({ status: 'succeeded' }));
  const computer = new PersonalAgentComputerService({
    desktopUrl, execute,
    snapshot: async () => ({ status: 'running' }),
    list: async () => [],
    read: async () => ({ text: 'saved' }),
    latestScreenshot: async () => ({ mimeType: 'image/jpeg', bytes: Buffer.from('screen') }),
  } as any, {} as any);
  const roomContext = new CodeAgentRoomContextService(store, { tokenSecret: 'computer-route-test' });
  const app = express();
  const logger = { error() {} } as any;
  app.use(express.json());
  registerPersonalAgentComputerContextRoutes(app, { store, computer, roomContext, logger });
  registerPersonalAgentRoutes(app, {
    store, computer, logger, getClientId: () => 'owner',
    authorizeClientRequest: async req => req.header('x-client-auth-token') === 'owner-token',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const desktop = `${base}/api/personal-agent/computer?operation=desktop-url`;
  assert.equal((await fetch(desktop)).status, 401);
  const viewer = await fetch(desktop, { headers: { 'x-client-auth-token': 'owner-token' } });
  assert.equal(viewer.status, 200);
  assert.match(viewer.headers.get('cache-control')!, /no-store/);
  assert.deepEqual(await viewer.json(), { url: link });

  const tool = `${base}/api/code-agent/room-context/personal-computer`;
  const headers = (mode: 'plan' | 'fullAccess') => ({
    'content-type': 'application/json',
    authorization: `Bearer ${roomContext.issueTurnToken({ roomId: 'private', clientId: 'owner', turnId: 'turn', mode })}`,
  });
  for (const mode of ['plan', 'fullAccess'] as const) {
    const response = await fetch(`${tool}?operation=desktop-url`, { headers: headers(mode) });
    assert.equal(response.status, 403);
    assert.ok(!(await response.text()).includes(link));
  }
  assert.equal(desktopUrl.mock.callCount(), 1);
  for (const query of ['', '?operation=status', '?operation=list', '?operation=read&path=/workspace/note', '?operation=screenshot']) {
    assert.equal((await fetch(tool + query, { headers: headers('plan') })).status, 200);
  }
  const run = (mode: 'plan' | 'fullAccess') => fetch(tool, {
    method: 'PATCH', headers: headers(mode), body: JSON.stringify({ operation: 'run', command: 'pwd', operationId: 'check' }),
  });
  assert.equal((await run('plan')).status, 403);
  assert.equal((await run('fullAccess')).status, 200);
  active = false;
  assert.equal((await run('fullAccess')).status, 403);
  assert.equal(execute.mock.callCount(), 1);
});
