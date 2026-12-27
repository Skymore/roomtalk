import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import express from 'express';
import { registerClientAssets } from './clientAssets';

it('caches versioned Vite assets but never substitutes HTML for a missing chunk', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'roomtalk-assets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'assets'));
  writeFileSync(path.join(root, 'assets/index-BnNugG74.js'), 'export default 1');
  writeFileSync(path.join(root, 'index.html'), '<html></html>');
  writeFileSync(path.join(root, 'sw.js'), '/* worker */');
  const app = express();
  registerClientAssets(app, root);
  app.get('*', (_req, res) => res.sendFile(path.join(root, 'index.html')));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const chunk = await fetch(base + '/assets/index-BnNugG74.js');
  assert.equal(chunk.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(await chunk.text(), 'export default 1');
  const stale = await fetch(base + '/assets/old.js');
  assert.equal(stale.status, 404);
  assert.equal(stale.headers.get('cache-control'), 'no-store');
  for (const url of ['/', '/room', '/sw.js']) {
    const response = await fetch(base + url);
    assert.equal(response.status, 200);
    assert.doesNotMatch(response.headers.get('cache-control') || '', /immutable/);
  }
});
