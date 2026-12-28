import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexCliDeviceAuthDriver } from './codexCliDeviceAuthDriver';
import { CodexConnectionError } from './codexConnection';

const fixture = async (login: string, status = '') => {
  const dir = await mkdtemp(path.join(tmpdir(), 'auth-cli-test-'));
  const scriptBin = path.join(dir, 'login');
  const cliBin = path.join(dir, 'status');
  await writeFile(scriptBin, '#!/usr/bin/env node\n' + login, { mode: 0o700 });
  await writeFile(cliBin, '#!/usr/bin/env node\n' + status, { mode: 0o700 });
  return {
    dir,
    driver: new CodexCliDeviceAuthDriver({ tmpDir: dir, scriptBin, cliBin }),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
};

const isCancelled = (error: unknown) =>
  error instanceof CodexConnectionError && error.code === 'device_auth_cancelled';

it('waits for the cancelled login to exit before removing its temporary home', async t => {
  const { driver, dir, cleanup } = await fixture(`
    const fs = require('node:fs');
    process.on('SIGTERM', () => setTimeout(() => {
      fs.writeFileSync(process.env.CODEX_HOME + '/late', 'done');
      fs.writeFileSync(__dirname + '/exited', 'yes');
      process.exit(0);
    }, 75));
    console.log('https://auth.openai.com/codex/device ABCD-EFGH');
    setTimeout(() => process.exit(1), 3000);
  `);
  t.after(cleanup);
  const controller = new AbortController();
  await assert.rejects(driver.runDeviceAuth({
    clientId: 'client',
    signal: controller.signal,
    onDeviceCode: () => controller.abort(),
  }), isCancelled);
  assert.equal(await readFile(path.join(dir, 'exited'), 'utf8'), 'yes');
  assert.ok(!(await readdir(dir)).some(file => file.startsWith('roomtalk-codex-device-auth-')));
});

it('honors cancellation during login status validation and removes the temporary home', async t => {
  const { driver, dir, cleanup } = await fixture(`
    require('node:fs').writeFileSync(process.env.CODEX_HOME + '/auth.json', '{}');
  `, `
    require('node:fs').writeFileSync(__dirname + '/validating', 'yes');
    setTimeout(() => console.log('Logged in using ChatGPT'), 800);
  `);
  t.after(cleanup);
  const controller = new AbortController();
  const validation = driver.runDeviceAuth({ clientId: 'client', signal: controller.signal });
  const completion = assert.rejects(validation, isCancelled);
  for (let i = 0; i < 200 && !(await readdir(dir)).includes('validating'); i++) await delay(10);
  assert.ok((await readdir(dir)).includes('validating'));
  controller.abort();
  await completion;
  assert.ok(!(await readdir(dir)).some(file => file.startsWith('roomtalk-codex-device-auth-')));
});

it('terminates a login process that ignores the initial cancellation signal', async t => {
  const { driver, dir, cleanup } = await fixture(`
    require('node:fs').writeFileSync(__dirname + '/pid', String(process.pid));
    process.on('SIGTERM', () => {});
    console.log('https://auth.openai.com/codex/device ABCD-EFGH');
    setTimeout(() => process.exit(1), 15000);
  `);
  t.after(cleanup);
  const controller = new AbortController();
  await assert.rejects(driver.runDeviceAuth({
    clientId: 'client',
    signal: controller.signal,
    onDeviceCode: () => controller.abort(),
  }), isCancelled);
  const pid = Number(await readFile(path.join(dir, 'pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
