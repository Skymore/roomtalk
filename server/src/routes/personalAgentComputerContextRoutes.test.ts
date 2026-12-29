import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { it, type TestContext } from 'node:test';
import express from 'express';
import { CodeAgentRoomContextService } from '../services/codeAgentRoomContext';
import { PersonalAgentComputerService } from '../services/personalAgentComputer';
import { ComputerService } from '../services/personalComputer/computer';
import { DockerComputer } from '../services/personalComputer/computer-backend';
import { registerPersonalAgentComputerContextRoutes } from './personalAgentComputerContextRoutes';
import { registerPersonalAgentRoutes } from './personalAgentRoutes';
import { parseRequestJson } from './requestJson';

async function startComputerRoutes(t: TestContext, computer: PersonalAgentComputerService) {
  let active = true;
  const store = {
    async getRoomMember() { return null; },
    async getRoomById() { return { id: 'private', creatorId: 'owner', personalAgentOwnerId: 'owner', type: 'codeAgent', codeAgentAccess: 'owner' }; },
    async hasActiveCodeAgentRoomLease() { return active; },
    async getAccountByClientId() { return { primaryClientId: 'owner' }; },
    async ensurePersonalAgentProfile() { return { clientId: 'owner' }; },
  } as any;
  const roomContext = new CodeAgentRoomContextService(store, { tokenSecret: 'computer-route-test' });
  const app = express();
  app.set('env', 'test');
  const logger = { error() {} } as any;
  app.use(parseRequestJson);
  registerPersonalAgentComputerContextRoutes(app, { store, computer, roomContext, logger });
  registerPersonalAgentRoutes(app, {
    store, computer, logger, getClientId: () => 'owner',
    authorizeClientRequest: async req => req.header('x-client-auth-token') === 'owner-token',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const user = `${base}/api/personal-agent/computer`;
  const tool = `${base}/api/code-agent/room-context/personal-computer`;
  const headers = (mode: 'plan' | 'fullAccess') => ({
    'content-type': 'application/json',
    authorization: `Bearer ${roomContext.issueTurnToken({ roomId: 'private', clientId: 'owner', turnId: 'turn', mode })}`,
  });
  return { user, tool, headers, endTurn() { active = false; } };
}

it('keeps the interactive desktop link on the signed-in user route and preserves scoped computer tools', async t => {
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
  const { user, tool, headers, endTurn } = await startComputerRoutes(t, computer);
  const desktop = `${user}?operation=desktop-url`;
  assert.equal((await fetch(desktop)).status, 401);
  const viewer = await fetch(desktop, { headers: { 'x-client-auth-token': 'owner-token' } });
  assert.equal(viewer.status, 200);
  assert.match(viewer.headers.get('cache-control')!, /no-store/);
  assert.deepEqual(await viewer.json(), { url: link });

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
  endTurn();
  assert.equal((await run('fullAccess')).status, 403);
  assert.equal(execute.mock.callCount(), 1);
});

it('allows JSON escaping of 256 KiB workspace files only on the two authorized write routes', async t => {
  const writes: { operation: string; path: string; text: string }[] = [];
  const leases = { get: async () => null, insertIfAbsent: async () => true, compareAndSwap: async () => true };
  t.mock.method(DockerComputer.prototype, 'state', async () => 'running' as const);
  const files = new ComputerService(leases as any, { publicUrl: 'http://localhost', computerEnabled: true }, {} as any,
    async (_args, { input }) => {
      const write = JSON.parse(input!);
      writes.push(write);
      return { stdout: JSON.stringify({ path: write.path }), stderr: '', exitCode: 0, timedOut: false, interrupted: false, truncated: false };
    });
  const { user, tool, headers, endTurn } = await startComputerRoutes(t, new PersonalAgentComputerService(files, {} as any));
  const path = '/workspace/时刻表.txt';
  const send = (url: string, method: string, text: string, auth: Record<string, string> = {}) =>
    fetch(url, { method, headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ operation: 'write', path, text }) });
  const limit = 256 * 1024;
  const chinese = '站'.repeat(40_000);
  const overLimit = '站'.repeat(Math.floor(limit / 3)) + 'ab';
  assert.equal(Buffer.byteLength(overLimit), limit + 1);
  const routes = [
    [user, 'POST', { 'x-client-auth-token': 'owner-token' }],
    [tool, 'PATCH', headers('fullAccess')],
  ] as const;
  for (const [url, method, auth] of routes) {
    assert.equal((await send(url, method, chinese)).status, 401);
    for (const text of [chinese, 'a'.repeat(limit), '\u0001'.repeat(limit)]) {
      const response = await send(url, method, text, auth);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { path });
      assert.deepEqual(writes.splice(0), [{ operation: 'write', path, text }]);
    }
    const tooLarge = await send(url, method, overLimit, auth);
    assert.equal(tooLarge.status, 413);
    assert.match((await tooLarge.json()).error, /256 KB/);
    assert.equal((await send(url, method, 'a'.repeat(2 * 1024 * 1024))).status, 413);
  }
  assert.equal((await send(tool, 'PATCH', chinese, headers('plan'))).status, 403);
  endTurn();
  assert.equal((await send(tool, 'PATCH', chinese, headers('fullAccess'))).status, 403);
  assert.equal((await send(user, 'PATCH', chinese)).status, 413);
  assert.equal((await send(tool, 'POST', chinese)).status, 413);
  assert.equal((await send(user + '/other', 'POST', chinese)).status, 413);
  assert.equal((await send(new URL('/api/personal-agent/tasks', user).href, 'POST', chinese)).status, 413);
  assert.deepEqual(writes, []);
});
