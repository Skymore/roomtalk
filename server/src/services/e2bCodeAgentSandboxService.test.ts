import assert from 'assert/strict';
import { describe, it } from 'node:test';
import { spawnSync } from 'child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { PassThrough, Writable } from 'stream';
import { pathToFileURL } from 'url';
import { E2BCodeAgentSandboxService, E2BSandboxDriver, E2BSandboxDriverHandle } from './e2bCodeAgentSandboxService';

class FakeE2BDriver implements E2BSandboxDriver {
  readonly handles = new Map<string, E2BSandboxDriverHandle>();
  readonly metadata = new Map<string, Record<string, string>>();
  readonly killed: string[] = [];
  readonly commands: string[] = [];
  readonly commandOptions: Record<string, unknown>[] = [];
  readonly createInputs: unknown[] = [];
  readonly connectInputs: Array<{
    sandboxId: string;
    input?: { timeoutMs?: number; requestTimeoutMs?: number; signal?: AbortSignal };
  }> = [];
  readonly timeoutUpdates: Array<{
    sandboxId: string;
    timeoutMs: number;
    options?: { requestTimeoutMs?: number; signal?: AbortSignal };
  }> = [];
  readonly fileListRequests: Array<{ path: string; options?: { depth?: number } }> = [];
  readonly fileReadRequests: Array<{ path: string; options?: { format?: 'text' | 'bytes' | 'stream' } }> = [];
  readonly fileWriteRequests: Array<{ path: string; data: string | Uint8Array }> = [];
  readonly fileMakeDirRequests: string[] = [];
  readonly fileRenameRequests: Array<{ oldPath: string; newPath: string }> = [];
  readonly fileRemoveRequests: string[] = [];
  readonly fileReadBodies = new Map<string, Buffer>([
    ['/workspace/output/report.html', Buffer.from('<h1>Report</h1>', 'utf8')],
    ['/workspace/plot_output.png', Buffer.from('<h1>Report</h1>', 'utf8')],
  ]);
  workspaceEntries: Array<{ path: string; type?: string; size?: number; modifiedAt?: string | Date; updatedAt?: string | Date }> = [
    { path: '/workspace/plot_output.png', type: 'file', size: 42, modifiedAt: '2026-05-03T00:00:02.000Z' },
    { path: '/workspace/output', type: 'dir' },
    { path: '/workspace/output/report.html', type: 'file' },
  ];
  ignoredWorkspacePaths: string[] = [];
  ignoredWorkspaceStdinError?: Error;
  failList = false;

  async create(input: { templateId: string; timeoutMs: number; metadata: Record<string, string> }): Promise<E2BSandboxDriverHandle> {
    this.createInputs.push(input);
    const handle = this.createHandle(`e2b-${this.handles.size + 1}`);
    this.handles.set(handle.id, handle);
    this.metadata.set(handle.id, input.metadata);
    return handle;
  }

  async connect(
    sandboxId: string,
    input?: { timeoutMs?: number; requestTimeoutMs?: number; signal?: AbortSignal },
  ): Promise<E2BSandboxDriverHandle> {
    this.connectInputs.push({ sandboxId, ...(input ? { input } : {}) });
    const handle = this.handles.get(sandboxId);
    if (!handle) {
      throw new Error(`Missing sandbox: ${sandboxId}`);
    }
    return handle;
  }

  async list(input: { metadata?: Record<string, string> } = {}) {
    if (this.failList) {
      throw new Error('E2B list unavailable');
    }
    return [...this.handles.keys()]
      .map(id => ({ id, metadata: this.metadata.get(id) || {} }))
      .filter(item => Object.entries(input.metadata || {}).every(([key, value]) => item.metadata[key] === value));
  }

  createHandle(id: string): E2BSandboxDriverHandle {
    return {
      id,
      downloadUrl: async path => 'https://sandbox.test' + path,
      getHost: (port: number) => `${port}-${id}.sandbox.e2b.dev`,
      setTimeout: async (timeoutMs, options) => {
        this.timeoutUpdates.push({
          sandboxId: id,
          timeoutMs,
          ...(options ? { options } : {}),
        });
      },
      commands: {
        run: async (command, options) => {
          this.commands.push(command);
          this.commandOptions.push(options || {});
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          if (command.includes('git check-ignore')) {
            if (this.ignoredWorkspaceStdinError) {
              const writeError = this.ignoredWorkspaceStdinError;
              stdout.end();
              stderr.end();
              return {
                pid: 42,
                stdin: new Writable({
                  write(_chunk, _encoding, callback) {
                    setImmediate(() => callback(writeError));
                  },
                }),
                stdout,
                stderr,
                completed: Promise.reject(new Error('E2B command wait failed')),
              };
            }
            const stdin = new PassThrough();
            const chunks: Buffer[] = [];
            stdin.on('data', (chunk: Buffer | string) => {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            stdin.on('end', () => {
              const requestedPaths = Buffer.concat(chunks)
                .toString('utf8')
                .split('\0')
                .filter(Boolean);
              const ignoredPaths = requestedPaths.filter(path => (
                this.ignoredWorkspacePaths.some(ignoredPath => (
                  path === ignoredPath || path.startsWith(`${ignoredPath}/`)
                ))
              ));
              stdout.end(ignoredPaths.length > 0 ? `${ignoredPaths.join('\0')}\0` : '');
              stderr.end();
            });
            return {
              pid: 42,
              stdin,
              stdout,
              stderr,
              completed: Promise.resolve({ exitCode: 0, signal: null }),
            };
          }
          setTimeout(() => {
            if (command.includes('__ROOMTALK_WORKSPACE_ARCHIVE_BYTES__')) {
              stdout.end('__ROOMTALK_WORKSPACE_ARCHIVE_BYTES__\n536870912\n');
            } else if (command.includes('__ROOMTALK_WORKSPACE_MUTATION_OK__')) {
              stdout.end(command.includes('/workspace/escape')
                ? '__ROOMTALK_WORKSPACE_MUTATION_OUTSIDE__\n'
                : '__ROOMTALK_WORKSPACE_MUTATION_OK__\n');
            } else if (command.includes('__ROOMTALK_WORKSPACE_FILE_OK__')) {
              stdout.end(command.includes('/workspace/escape.html')
                ? '__ROOMTALK_WORKSPACE_FILE_OUTSIDE__\n'
                : '__ROOMTALK_WORKSPACE_FILE_OK__\n');
            } else if (command.includes('__ROOMTALK_DIFF__')) {
              stdout.end([
                '__ROOMTALK_HEAD_REF__',
                'feature/search',
                '__ROOMTALK_BASE_REF__',
                'origin/main',
                '__ROOMTALK_DIFF__',
                'diff --git a/src/App.tsx b/src/App.tsx',
                'index 1111111..2222222 100644',
                '--- a/src/App.tsx',
                '+++ b/src/App.tsx',
                '@@ -1 +1 @@',
                '-export default {}',
                '+export default function App() {}',
                '',
              ].join('\n'));
            } else if (command.includes('__ROOMTALK_PREVIEW_SERVERS__')) {
              stdout.end([
                '__ROOMTALK_PREVIEW_SERVERS__',
                'LISTEN 0      128        0.0.0.0:22        0.0.0.0:*    users:(("sshd",pid=22,fd=3))',
                'LISTEN 0      128        0.0.0.0:111       0.0.0.0:*    users:(("rpcbind",pid=111,fd=3))',
                'LISTEN 0      511        0.0.0.0:5173      0.0.0.0:*    users:(("node",pid=123,fd=18))',
                'LISTEN 0      511           [::]:5173         [::]:*    users:(("node",pid=123,fd=19))',
                'tcp        0      0 127.0.0.1:3000          0.0.0.0:*               LISTEN      456/python',
                'tcp        0      0 127.0.0.1:49983         0.0.0.0:*               LISTEN      789/python',
                'tcp        0      0 127.0.0.11:33337        0.0.0.0:*               LISTEN      -',
                '',
              ].join('\n'));
            } else if (command.includes('__ROOMTALK_PREVIEW_SERVER_PROBE__')) {
              stdout.end([
                '__ROOMTALK_PREVIEW_SERVER_PROBE__',
                '3000\t200',
                '5173\t404',
                '',
              ].join('\n'));
            } else if (command.includes('__ROOMTALK_STATUS__')) {
              stdout.end([
                '__ROOMTALK_STATUS__\n',
                ' M src/App.tsx\0',
                '?? src/New File.tsx\0',
                'R  src/New.tsx\0src/Old.tsx\0',
                '?? src/a -> b.ts\0',
                '?? src/line\nbreak.ts\0',
                '__ROOMTALK_NUMSTAT__\n',
                '10\t2\tsrc/App.tsx\n',
                '5\t0\tsrc/New.tsx\n',
                '-\t-\tpublic/logo.png\n',
              ].join(''));
            } else if (command.includes('__ROOMTALK_REFS__')) {
              stdout.end([
                '__ROOMTALK_HEAD_REF__',
                'feature/search',
                '__ROOMTALK_DEFAULT_REF__',
                'main',
                '__ROOMTALK_REFS__',
                'release\trefs/heads/release\t200',
                'main\trefs/heads/main\t100',
                'feature/search\trefs/heads/feature/search\t50',
                'origin/HEAD\trefs/remotes/origin/HEAD\t600',
                'upstream/main\trefs/remotes/upstream/main\t300',
                'origin/main\trefs/remotes/origin/main\t500',
                'origin/feature/search\trefs/remotes/origin/feature/search\t700',
                '',
              ].join('\n'));
            } else {
              stdout.end();
            }
            stderr.end();
          }, 0);
          return {
            pid: 42,
            stdin: new PassThrough(),
            stdout,
            stderr,
            completed: Promise.resolve({ exitCode: 0, signal: null }),
          };
        },
      },
      files: {
        list: async (path, options) => {
          this.fileListRequests.push({ path, options });
          return this.workspaceEntries;
        },
        read: async (path, options) => {
          this.fileReadRequests.push({ path, options });
          const body = this.fileReadBodies.get(path) || Buffer.from('<h1>Report</h1>', 'utf8');
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(body);
              controller.close();
            },
          });
        },
        write: async (path, data) => {
          this.fileWriteRequests.push({ path, data });
          this.fileReadBodies.set(path, typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));
          return {};
        },
        makeDir: async (path) => {
          this.fileMakeDirRequests.push(path);
          return true;
        },
        rename: async (oldPath, newPath) => {
          this.fileRenameRequests.push({ oldPath, newPath });
          return { path: newPath, type: 'file' };
        },
        remove: async (path) => {
          this.fileRemoveRequests.push(path);
          this.fileReadBodies.delete(path);
        },
      },
      kill: async () => {
        this.killed.push(id);
        this.handles.delete(id);
        this.metadata.delete(id);
      },
    };
  }
}

const runGit = (workspace: string, args: string[]) => spawnSync('git', args, {
  cwd: workspace,
  encoding: 'utf8',
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'RoomTalk Test',
    GIT_AUTHOR_EMAIL: 'roomtalk-test@example.invalid',
    GIT_COMMITTER_NAME: 'RoomTalk Test',
    GIT_COMMITTER_EMAIL: 'roomtalk-test@example.invalid',
  },
});

const captureWorkspaceVersionControlCommand = async (workspace: string): Promise<string> => {
  const driver = new FakeE2BDriver();
  const service = new E2BCodeAgentSandboxService(driver, {
    templateId: 'roomtalk-code-agent',
    workspace,
  });
  const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

  await service.initializeWorkspaceVersionControl(handle);

  return driver.commands[0];
};

describe('E2BCodeAgentSandboxService', () => {
  it('creates, starts commands, and destroys E2B sandboxes through the driver', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, {
      templateId: 'roomtalk-code-agent',
      artifactVersion: 'roomtalk-code-agent-2026-06-28-a4e70e6',
      codeAgentSourceRef: 'a4e70e674e46d59a63874371276f5fec0fcd3f41',
      lifecycle: { onTimeout: 'pause', autoResume: true, keepMemory: true },
    }, () => new Date('2026-05-03T00:00:00.000Z'));

    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    assert.equal(handle.id, 'e2b-1');
    assert.equal(handle.provider, 'e2b');
    assert.equal(handle.workspace, '/workspace');
    assert.equal(handle.createdAt, '2026-05-03T00:00:00.000Z');
    assert.equal(handle.expiresAt, '2026-05-03T00:01:00.000Z');
    assert.deepEqual(driver.createInputs[0], {
      templateId: 'roomtalk-code-agent',
      timeoutMs: 60_000,
      metadata: {
        roomId: 'room-1',
        creatorId: 'client-1',
        artifactVersion: 'roomtalk-code-agent-2026-06-28-a4e70e6',
        codeAgentSourceRef: 'a4e70e674e46d59a63874371276f5fec0fcd3f41',
      },
      lifecycle: { onTimeout: 'pause', autoResume: true, keepMemory: true },
    });

    const extendedHandle = await service.setSandboxTimeout(handle, 3_600_000);
    assert.equal(extendedHandle.expiresAt, '2026-05-03T01:00:00.000Z');
    assert.deepEqual(driver.timeoutUpdates, [{ sandboxId: 'e2b-1', timeoutMs: 3_600_000 }]);

    const cleanupAbort = new AbortController();
    await service.setSandboxTimeout(handle, 120_000, {
      requestTimeoutMs: 10_000,
      signal: cleanupAbort.signal,
    });
    assert.deepEqual(driver.timeoutUpdates[1], {
      sandboxId: 'e2b-1',
      timeoutMs: 120_000,
      options: {
        requestTimeoutMs: 10_000,
        signal: cleanupAbort.signal,
      },
    });
    assert.deepEqual(driver.connectInputs.at(-1), {
      sandboxId: 'e2b-1',
      input: {
        requestTimeoutMs: 10_000,
        signal: cleanupAbort.signal,
      },
    });

    const runner = await service.startRunner({
      handle,
      command: 'python -m roomtalk_code_agent_runner',
      env: { PYTHONUNBUFFERED: '1' },
      timeoutMs: 300_000,
    });
    assert.equal(runner.pid, 42);
    assert.ok(runner.stdin);
    assert.ok(runner.stdout);
    assert.ok(runner.stderr);
    assert.deepEqual(await runner.completed, { exitCode: 0, signal: null });
    assert.deepEqual(driver.commands, ['python -m roomtalk_code_agent_runner']);
    assert.deepEqual(driver.commandOptions, [{
      env: {
        PYTHONUNBUFFERED: '1',
        ROOMTALK_E2B_PORT_HOST_TEMPLATE: '{port}-e2b-1.sandbox.e2b.dev',
        __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: '.sandbox.e2b.dev',
      },
      timeoutMs: 300_000,
    }]);
    assert.deepEqual(await service.resolveWorkspacePreviewTarget(handle, {
      kind: 'environment-port',
      port: 5173,
      path: '//dashboard?tab=preview',
    }), {
      requestedUrl: 'http://localhost:5173/dashboard?tab=preview',
      resolvedUrl: 'https://5173-e2b-1.sandbox.e2b.dev/dashboard?tab=preview',
      resolutionKind: 'e2b-port-host',
    });
    assert.deepEqual(await service.listWorkspaceEntries(handle, { maxDepth: 3 }), [
      { path: 'output', name: 'output', type: 'directory' },
      { path: 'output/report.html', name: 'report.html', type: 'file' },
      {
        path: 'plot_output.png',
        name: 'plot_output.png',
        type: 'file',
        size: 42,
        updatedAt: '2026-05-03T00:00:02.000Z',
      },
    ]);
    assert.deepEqual(driver.fileListRequests, [{ path: '/workspace', options: { depth: 3 } }]);
    assert.deepEqual(await service.readWorkspaceFile(handle, 'output/report.html'), {
      path: 'output/report.html',
      content: '<h1>Report</h1>',
      byteSize: 15,
      truncated: false,
      encoding: 'utf-8',
    });
    assert.deepEqual(driver.fileReadRequests, [{ path: '/workspace/output/report.html', options: { format: 'stream' } }]);
    assert.equal((await service.readWorkspaceFile(handle, '/workspace/plot_output.png')).path, 'plot_output.png');
    assert.deepEqual(driver.fileReadRequests[1], { path: '/workspace/plot_output.png', options: { format: 'stream' } });
    assert.deepEqual(await service.writeWorkspaceFile(handle, {
      path: 'src/App.tsx',
      content: 'export default {}',
      encoding: 'utf-8',
    }), {
      path: 'src/App.tsx',
      name: 'App.tsx',
      type: 'file',
      size: 17,
    });
    assert.deepEqual(driver.fileWriteRequests, [{ path: '/workspace/src/App.tsx', data: 'export default {}' }]);
    assert.deepEqual(await service.createWorkspaceDirectory(handle, 'src/components'), {
      path: 'src/components',
      name: 'components',
      type: 'directory',
    });
    assert.deepEqual(driver.fileMakeDirRequests, ['/workspace/src/components']);
    assert.deepEqual(await service.renameWorkspaceEntry(handle, { fromPath: 'src/App.tsx', toPath: 'src/Main.tsx' }), {
      path: 'src/Main.tsx',
      name: 'Main.tsx',
      type: 'file',
    });
    assert.deepEqual(driver.fileRenameRequests, [{ oldPath: '/workspace/src/App.tsx', newPath: '/workspace/src/Main.tsx' }]);
    await service.deleteWorkspaceEntry(handle, 'src/Main.tsx');
    assert.deepEqual(driver.fileRemoveRequests, ['/workspace/src/Main.tsx']);
    assert.equal(await service.countActiveSandboxes(), 1);
    assert.equal(await service.countActiveSandboxesForUser('client-1'), 1);
    assert.equal(await service.countActiveSandboxesForUser('client-2'), 0);

    const warnings: unknown[] = [];
    const serviceWithLogger = new E2BCodeAgentSandboxService(driver, {
      templateId: 'roomtalk-code-agent',
      logger: { warn: (_message, meta) => warnings.push(meta) },
    });
    driver.failList = true;
    assert.equal(await serviceWithLogger.countActiveSandboxes(), undefined);
    assert.equal(await serviceWithLogger.countActiveSandboxesForUser('client-1'), undefined);
    assert.equal(warnings.length, 2);

    await service.destroy(handle.id);
    assert.deepEqual(driver.killed, [handle.id]);
  });

  it('does not send a timeout mutation when cleanup is aborted during connect', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const originalConnect = driver.connect.bind(driver);
    let markConnectStarted!: () => void;
    const connectStarted = new Promise<void>(resolve => {
      markConnectStarted = resolve;
    });
    let releaseConnect!: () => void;
    const connectBlocked = new Promise<void>(resolve => {
      releaseConnect = resolve;
    });
    driver.connect = async (sandboxId, input) => {
      markConnectStarted();
      await connectBlocked;
      return originalConnect(sandboxId, input);
    };
    const cleanupAbort = new AbortController();

    const timeoutUpdate = service.setSandboxTimeout(handle, 120_000, {
      requestTimeoutMs: 10_000,
      signal: cleanupAbort.signal,
    });
    await connectStarted;
    cleanupAbort.abort();
    releaseConnect();

    await assert.rejects(timeoutUpdate, error => (
      error instanceof Error && error.name === 'AbortError'
    ));
    assert.deepEqual(driver.timeoutUpdates, []);
  });

  it('preserves an exact Vite preview host for RoomTalk-started workspace commands', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.startWorkspaceCommand({
      handle,
      command: 'npm run dev',
      env: {
        __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: '5173-e2b-1.sandbox.e2b.dev',
      },
    });

    assert.deepEqual(driver.commandOptions, [{
      env: {
        ROOMTALK_E2B_PORT_HOST_TEMPLATE: '{port}-e2b-1.sandbox.e2b.dev',
        __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: '5173-e2b-1.sandbox.e2b.dev',
      },
      timeoutMs: 0,
    }]);
  });

  it('omits tool caches while keeping research files and similarly named project directories', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const source = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const root = mkdtempSync(path.join(tmpdir(), 'roomtalk-cache-'));
    const workspace = path.join(root, 'work');
    const archive = path.join(root, 'export.tar.gz');
    const keep = ['reports/data.pdf', 'browsers/check.cjs', 'browsers/.links/pkg', 'uv-cache/CACHEDIR.TAG',
      'npm-cache/notes.md', 'pip-cache/script.py', 'other/chromium-1/INSTALLATION_COMPLETE', 'other/uv-cache/archive-v0/data'];
    const skip = ['browsers/chromium-1/INSTALLATION_COMPLETE', 'browsers/chromium_headless_shell-1/INSTALLATION_COMPLETE',
      'uv-cache/archive-v0/pkg', 'npm-cache/_cacache/pkg', 'pip-cache/http-v2/pkg', '__pycache__/module.pyc'];
    try {
      for (const name of [...keep, ...skip]) {
        mkdirSync(path.dirname(path.join(workspace, name)), { recursive: true });
        writeFileSync(path.join(workspace, name), 'content');
      }
      linkSync(path.join(workspace, 'reports/data.pdf'), path.join(workspace, 'reports/copy.pdf'));
      symlinkSync('reports/data.pdf', path.join(workspace, 'latest.pdf'));
      const exported = await service.exportWorkspaceArchive(source, { maxBytes: 1024 ** 3 });
      const command = driver.commands[0].replace(/^workspace=.*$/m, `workspace='${workspace}'`)
        .replace(/^archive=.*$/m, `archive='${archive}'`);
      const result = spawnSync('bash', ['-c', command], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const names = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' }).stdout.split('\n');
      for (const name of keep) assert.ok(names.includes(name), name);
      for (const name of skip) assert.ok(!names.includes(name), name);

      const target = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
      await service.importWorkspaceArchive(target, exported);
      const restored = path.join(root, 'restored');
      const download = driver.commands.find(value => value.includes('ROOMTALK_ARCHIVE_URL'))!;
      const restore = download.replace(/^workspace=.*$/m, `workspace='${restored}'`)
        .replace(/^archive=.*$/m, `archive='${root}/import.tar.gz'`);
      const imported = spawnSync('bash', ['-c', restore], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ROOMTALK_ARCHIVE_URL: pathToFileURL(archive).href,
          ROOMTALK_ARCHIVE_BYTES: String(statSync(archive).size),
        },
      });
      assert.equal(imported.status, 0, imported.stderr);
      for (const name of [...keep, 'reports/copy.pdf', 'latest.pdf']) {
        assert.equal(readFileSync(path.join(restored, name), 'utf8'), 'content');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails migration instead of reporting success for a missing workspace or a file read error', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const source = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const root = mkdtempSync(path.join(tmpdir(), 'roomtalk-export-'));
    const workspace = path.join(root, 'source');
    try {
      await service.exportWorkspaceArchive(source, { maxBytes: 1024 ** 3 });
      const command = driver.commands[0].replace(/^workspace=.*$/m, `workspace='${workspace}'`)
        .replace(/^archive=.*$/m, `archive='${root}/export.tar.gz'`);
      const missing = spawnSync('bash', ['-c', command], { encoding: 'utf8' });
      assert.notEqual(missing.status, 0);
      mkdirSync(workspace);
      writeFileSync(path.join(workspace, 'report.txt'), 'content');
      const broken = command.replace('import tarfile', [
        'import tarfile',
        'from unittest.mock import Mock',
        'tarfile.TarFile.add = Mock(side_effect=OSError("read failed"))',
      ].join('\n'));
      const failed = spawnSync('bash', ['-c', broken], { encoding: 'utf8' });
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /read failed/);
      assert.doesNotMatch(failed.stdout, /__ROOMTALK_WORKSPACE_ARCHIVE_BYTES__/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes oversized archives before transfer', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const source = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    await assert.rejects(service.exportWorkspaceArchive(source, { maxBytes: 1024 }), /exceeds max size: 536870912/);
    assert.equal(driver.fileRemoveRequests.length, 1);
    assert.deepEqual(driver.fileReadRequests, []);
  });

  it('exports and imports workspace archives for sandbox migration', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const source = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const target = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const originalNow = Date.now;
    Date.now = () => 1;
    try {
      const archive = await service.exportWorkspaceArchive(source, { maxBytes: 1024 ** 3, timeoutMs: 300_000 });
      assert.equal(archive.byteSize, 512 * 1024 * 1024);
      assert.equal(driver.fileRemoveRequests.length, 0);
      await service.importWorkspaceArchive(target, archive, { timeoutMs: 300_000 });
      await archive.dispose?.();

      assert.deepEqual(driver.connectInputs, [
        { sandboxId: source.id, input: { timeoutMs: 600_000 } },
        { sandboxId: target.id, input: { timeoutMs: 300_000 } },
      ]);
      assert.deepEqual(driver.fileReadRequests, []);
      assert.deepEqual(driver.fileWriteRequests, []);
      assert.deepEqual(driver.commandOptions[driver.commands.findIndex(command => command.includes('ROOMTALK_ARCHIVE_URL'))].env, {
        ROOMTALK_ARCHIVE_URL: 'https://sandbox.test/tmp/roomtalk-codex/workspace-export-1.tar.gz',
        ROOMTALK_ARCHIVE_BYTES: '536870912',
      });
      assert.equal(driver.commands.some(command => command.includes('tarfile.open(archive, "w:gz"')), true);
      assert.equal(driver.commands.some(command => command.includes('skip_dir_names = {".git", "node_modules", ".npm", ".npm-cache", ".pnpm-store"}')), true);
      assert.equal(driver.commands.some(command => command.includes('tarfile.open(archive, "r:gz"')), true);
      for (const command of driver.commands.filter(command => command.includes('ROOMTALK_ARCHIVE'))) {
        const syntaxCheck = spawnSync('bash', ['-n'], { input: command, encoding: 'utf8' });
        assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);
      }
      assert.equal(driver.fileRemoveRequests.includes('/tmp/roomtalk-codex/workspace-export-1.tar.gz'), true);
      assert.equal(driver.fileRemoveRequests.includes('/tmp/roomtalk-codex/workspace-import-1.tar.gz'), true);
    } finally {
      Date.now = originalNow;
    }
  });

  it('builds checkpoint restore commands with an in-sandbox batch rollback journal', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    const checkpointId = 'turn-checkpoint';
    const operationId = `${checkpointId}-42`;
    driver.fileReadBodies.set(
      `/tmp/roomtalk-checkpoint-restore/${operationId}.result.json`,
      Buffer.from('{"safePaths":[],"conflictPaths":[],"unavailablePaths":[]}', 'utf8'),
    );
    const originalNow = Date.now;
    Date.now = () => 42;
    try {
      await service.previewWorkspaceCheckpoint(handle, {
        body: Buffer.from('checkpoint-archive', 'utf8'),
        byteSize: 18,
        manifest: {
          schemaVersion: 1,
          checkpointId,
          createdAt: '2026-07-29T00:00:00.000Z',
          files: [],
          totalArchiveBytes: 0,
        },
      });
    } finally {
      Date.now = originalNow;
    }

    const command = driver.commands.at(-1) || '';
    const syntaxCheck = spawnSync('bash', ['-n'], { input: command, encoding: 'utf8' });
    assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);
    const pythonBody = command.split("python - <<'PY'\n")[1]?.split('\nPY')[0] || '';
    const pythonSyntaxCheck = spawnSync('python', ['-c', 'import sys; compile(sys.stdin.read(), "checkpoint_restore.py", "exec")'], {
      input: pythonBody,
      encoding: 'utf8',
    });
    assert.equal(pythonSyntaxCheck.status, 0, pythonSyntaxCheck.stderr);
    assert.match(command, /applied = \[\]/);
    assert.match(command, /for path in reversed\(applied\)/);
    assert.match(command, /checkpoint rollback also failed/);
  });

  it('writes, reads, and deletes secret files under the Codex secret root only', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.writeSecretFile(handle, {
      path: '/tmp/roomtalk-codex/turn-1-auth.json',
      content: '{"token":"secret"}',
    });

    assert.equal(await service.readSecretFile(handle, '/tmp/roomtalk-codex/turn-1-auth.json'), '{"token":"secret"}');
    assert.deepEqual(driver.fileWriteRequests, [{ path: '/tmp/roomtalk-codex/turn-1-auth.json', data: '{"token":"secret"}' }]);
    assert.equal(driver.commands.some(command => command.includes('mkdir -p') && command.includes('/tmp/roomtalk-codex')), true);
    assert.equal(driver.commands.some(command => command.includes('chmod 600') && command.includes('/tmp/roomtalk-codex/turn-1-auth.json')), true);

    await assert.rejects(
      () => service.writeSecretFile(handle, { path: '/workspace/auth.json', content: 'secret' }),
      /Secret file path must stay under/
    );
    await assert.rejects(
      () => service.readSecretFile(handle, '/tmp/roomtalk-codex/../auth.json'),
      /Secret file path/
    );

    await service.deleteSecretFile(handle, '/tmp/roomtalk-codex/turn-1-auth.json');
    assert.equal(driver.fileRemoveRequests.includes('/tmp/roomtalk-codex/turn-1-auth.json'), true);
  });

  it('lists workspace preview servers from sandbox listening ports', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    assert.deepEqual(await service.listWorkspacePreviewServers(handle), [
      {
        host: 'localhost',
        port: 3000,
        url: 'http://localhost:3000/',
        processName: 'python',
        pid: 456,
      },
      {
        host: 'localhost',
        port: 5173,
        url: 'http://localhost:5173/',
        processName: 'node',
        pid: 123,
      },
    ]);
    assert.match(driver.commands[0], /ss -H -ltnp/);
    assert.match(driver.commands[1], /__ROOMTALK_PREVIEW_SERVER_PROBE__/);
    assert.match(driver.commands[1], /curl --max-time 1/);
    assert.match(driver.commands[1], /python3/);
    assert.deepEqual(driver.commandOptions, [{ timeoutMs: 10_000 }, { timeoutMs: 10_000 }]);
  });

  it('marks NUL-containing workspace file reads as binary like T3', async () => {
    const driver = new FakeE2BDriver();
    driver.fileReadBodies.set('/workspace/data.bin', Buffer.from([0x61, 0x00, 0x62]));
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    assert.deepEqual(await service.readWorkspaceFile(handle, 'data.bin'), {
      path: 'data.bin',
      content: Buffer.from([0x61, 0x00, 0x62]).toString('base64'),
      byteSize: 3,
      truncated: false,
      encoding: 'base64',
    });
    assert.deepEqual(driver.fileReadRequests, [{ path: '/workspace/data.bin', options: { format: 'stream' } }]);
  });

  it('normalizes workspace entries with T3-style index filtering and directory ancestors', async () => {
    const driver = new FakeE2BDriver();
    driver.workspaceEntries = [
      { path: '/workspace/src/components/Button.tsx', type: 'file', size: 128 },
      { path: '/workspace/.git/HEAD', type: 'file' },
      { path: '/workspace/node_modules/pkg/index.js', type: 'file' },
      { path: '/workspace/.convex/local-storage/data.json', type: 'file' },
      { path: '/workspace/convex/UOoS-l/convex_local_storage/modules/data.json', type: 'file' },
    ];
    driver.ignoredWorkspacePaths = ['convex/UOoS-l/convex_local_storage/modules/data.json'];
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    assert.deepEqual(await service.listWorkspaceEntries(handle, { maxDepth: 24 }), [
      { path: 'src', name: 'src', type: 'directory' },
      { path: 'src/components', name: 'components', type: 'directory' },
      { path: 'src/components/Button.tsx', name: 'Button.tsx', type: 'file', size: 128 },
    ]);
    assert.deepEqual(
      (await service.searchWorkspaceEntries(handle, {
        query: 'head',
        maxDepth: 24,
        maxEntries: 10,
      })).map(entry => entry.path),
      [],
    );
    assert.deepEqual(
      (await service.searchWorkspaceEntries(handle, {
        query: 'data',
        maxDepth: 24,
        maxEntries: 10,
      })).map(entry => entry.path),
      [],
    );
  });

  it('falls back to unfiltered workspace entries when the ignore process exits before stdin is written', async () => {
    const driver = new FakeE2BDriver();
    driver.workspaceEntries = [
      { path: '/workspace/src/App.tsx', type: 'file' },
      { path: '/workspace/generated/cache.json', type: 'file' },
    ];
    driver.ignoredWorkspaceStdinError = new Error('[not_found] process with pid 42 not found');
    const warnings: Array<{ error?: Error; sandboxId?: string }> = [];
    const service = new E2BCodeAgentSandboxService(driver, {
      templateId: 'roomtalk-code-agent',
      logger: {
        warn: (_message, meta) => warnings.push(meta as { error?: Error; sandboxId?: string }),
      },
    });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    const entries = await service.listWorkspaceEntries(handle, { maxDepth: 5 });

    assert.deepEqual(entries.map(entry => entry.path), [
      'generated',
      'src',
      'generated/cache.json',
      'src/App.tsx',
    ]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].sandboxId, handle.id);
    assert.match(warnings[0].error?.message || '', /process with pid 42 not found/);
  });

  it('initializes an empty workspace with a baseline commit', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.initializeWorkspaceVersionControl(handle);

    assert.equal(driver.commands.length, 1);
    assert.match(driver.commands[0], /cd '\/workspace'/);
    assert.match(driver.commands[0], /git init -b main/);
    assert.match(driver.commands[0], /git commit --allow-empty -m "workspace baseline"/);
    assert.match(driver.commands[0], /node_modules\/ \.npm\/ \.pnpm-store\/ \.yarn\/ dist\/ build\/ \.next\/ \.nuxt\/ coverage\/ \.cache\//);
    assert.match(driver.commands[0], /git add -A/);
    assert.match(driver.commands[0], /git commit -m "workspace baseline"/);
    assert.deepEqual(driver.commandOptions, [{ timeoutMs: 120_000 }]);
  });

  it('creates an empty baseline for a newly initialized empty workspace', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'roomtalk-empty-workspace-'));
    try {
      const command = await captureWorkspaceVersionControlCommand(workspace);

      const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(runGit(workspace, ['log', '--format=%s']).stdout.trim(), 'workspace baseline');
      assert.equal(runGit(workspace, ['status', '--porcelain=v1']).stdout, '');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('creates a baseline for a populated unborn git workspace without tracking dependency outputs', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'roomtalk-unborn-workspace-'));
    try {
      assert.equal(runGit(workspace, ['init', '-b', 'main']).status, 0);
      mkdirSync(path.join(workspace, 'src'), { recursive: true });
      mkdirSync(path.join(workspace, 'node_modules/pkg'), { recursive: true });
      mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      writeFileSync(path.join(workspace, 'package.json'), '{"scripts":{"dev":"vite"}}\n');
      writeFileSync(path.join(workspace, 'src/App.tsx'), 'export default function App() { return null }\n');
      writeFileSync(path.join(workspace, 'node_modules/pkg/index.js'), 'module.exports = {}\n');
      writeFileSync(path.join(workspace, 'dist/app.js'), 'console.log("built")\n');

      const command = await captureWorkspaceVersionControlCommand(workspace);
      const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8' });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(runGit(workspace, ['log', '--format=%s']).stdout.trim(), 'workspace baseline');
      assert.deepEqual(
        runGit(workspace, ['ls-files']).stdout.trim().split('\n').filter(Boolean).sort(),
        ['package.json', 'src/App.tsx'],
      );
      assert.equal(runGit(workspace, ['status', '--porcelain=v1']).stdout, '');
      const exclude = readFileSync(path.join(workspace, '.git/info/exclude'), 'utf8');
      assert.match(exclude, /^node_modules\/$/m);
      assert.match(exclude, /^dist\/$/m);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('creates a baseline for a populated workspace that is not yet a git repository', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'roomtalk-populated-workspace-'));
    try {
      mkdirSync(path.join(workspace, 'src'), { recursive: true });
      mkdirSync(path.join(workspace, 'node_modules/pkg'), { recursive: true });
      writeFileSync(path.join(workspace, 'src/App.tsx'), 'export default function App() { return null }\n');
      writeFileSync(path.join(workspace, 'node_modules/pkg/index.js'), 'module.exports = {}\n');

      const command = await captureWorkspaceVersionControlCommand(workspace);
      const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8' });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(runGit(workspace, ['log', '--format=%s']).stdout.trim(), 'workspace baseline');
      assert.deepEqual(runGit(workspace, ['ls-files']).stdout.trim().split('\n').filter(Boolean), ['src/App.tsx']);
      assert.equal(runGit(workspace, ['status', '--porcelain=v1']).stdout, '');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('does not create a new baseline for an imported workspace with existing git history', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'roomtalk-imported-workspace-'));
    try {
      assert.equal(runGit(workspace, ['init', '-b', 'main']).status, 0);
      writeFileSync(path.join(workspace, 'README.md'), 'before\n');
      assert.equal(runGit(workspace, ['add', 'README.md']).status, 0);
      assert.equal(runGit(workspace, ['commit', '-m', 'original baseline']).status, 0);
      writeFileSync(path.join(workspace, 'README.md'), 'after\n');

      const command = await captureWorkspaceVersionControlCommand(workspace);
      const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8' });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(runGit(workspace, ['rev-list', '--count', 'HEAD']).stdout.trim(), '1');
      assert.equal(runGit(workspace, ['log', '-1', '--format=%s']).stdout.trim(), 'original baseline');
      assert.match(runGit(workspace, ['status', '--porcelain=v1']).stdout, /^ M README\.md/m);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('reads workspace changed files from git status output', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    assert.deepEqual(await service.getWorkspaceChanges(handle), {
      available: true,
      changedFiles: ['src/a -> b.ts', 'src/App.tsx', 'src/line\nbreak.ts', 'src/New File.tsx', 'src/New.tsx'],
      changedFileStats: [
        { path: 'src/a -> b.ts', additions: 0, deletions: 0 },
        { path: 'src/App.tsx', additions: 10, deletions: 2 },
        { path: 'src/line\nbreak.ts', additions: 0, deletions: 0 },
        { path: 'src/New File.tsx', additions: 0, deletions: 0 },
        { path: 'src/New.tsx', additions: 5, deletions: 0 },
      ],
      diffSummary: { files: 5, additions: 15, deletions: 2 },
    });
    assert.match(driver.commands[0], /git status --porcelain=v1 -z/);
    assert.match(driver.commands[0], /git diff --numstat HEAD --/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --diff-filter=A --numstat/);
    assert.doesNotMatch(driver.commands[0], /git add -N -- \./);
    assert.deepEqual(driver.commandOptions, [{ timeoutMs: 10_000 }]);
  });

  it('batches untracked diffs without staging files or changing the real index', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'roomtalk-diff-'));
    try {
      runGit(workspace, ['init', '-b', 'main']);
      writeFileSync(path.join(workspace, 'staged'), 'before\n');
      runGit(workspace, ['add', 'staged']);
      runGit(workspace, ['commit', '-m', 'initial']);
      writeFileSync(path.join(workspace, 'staged'), 'after\n');
      runGit(workspace, ['add', 'staged']);
      writeFileSync(path.join(workspace, 'note [1].txt'), 'one\ntwo\n');
      writeFileSync(path.join(workspace, '-binary'), Buffer.from([0, 1, 2]));
      const before = runGit(workspace, ['ls-files', '--stage']).stdout;
      const driver = new FakeE2BDriver();
      const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
      const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
      await service.getWorkspaceChanges({ ...handle, workspace });
      await service.getWorkspaceDiff({ ...handle, workspace }, { scope: 'unstaged' });
      const execute = (cmd: string) => {
        const result = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', env: { ...process.env, HOME: workspace + '/.git' } });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
      };
      assert.match(execute(driver.commands[0]), /2\t0\tnote \[1\].txt/);
      const patch = execute(driver.commands[1]);
      assert.match(patch, /\+one\n\+two/);
      assert.match(patch, /Binary files/);
      assert.doesNotMatch(patch, /\+after/);
      assert.equal(runGit(workspace, ['ls-files', '--stage']).stdout, before);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('checks only recent Codex OOM kills and emits no kernel details', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    await service.wasCodexOomKilled(handle, 116000);
    const query = driver.commands[0].replace('read -r uptime rest < /proc/uptime', 'uptime=5000');
    const probe = (time: number, processName: string) => {
      const record = '[' + time + '.000] Out of memory: Killed process 321 (' + processName + ') total-vm:1234kB';
      return spawnSync('bash', ['-c', query.replace('dmesg 2>', 'echo "$1" 2>'), 'test', record], { encoding: 'utf8' }).stdout;
    };
    assert.equal(probe(4992, 'codex'), 'codex_oom\n');
    assert.equal(probe(4900, 'codex'), '');
    assert.equal(probe(4999, 'python'), '');
  });

  it('reads workspace diffs from git patch output', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    const patch = [
      'diff --git a/src/App.tsx b/src/App.tsx',
      'index 1111111..2222222 100644',
      '--- a/src/App.tsx',
      '+++ b/src/App.tsx',
      '@@ -1 +1 @@',
      '-export default {}',
      '+export default function App() {}',
      '',
    ].join('\n');

    assert.deepEqual(await service.getWorkspaceDiff(handle), {
      available: true,
      patch,
      byteSize: Buffer.byteLength(patch),
      truncated: false,
      headRef: 'feature/search',
      baseRef: 'origin/main',
    });
    assert.match(driver.commands[0], /git config --get "branch\.\$current_branch\.gh-merge-base"/);
    assert.match(driver.commands[0], /git symbolic-ref --quiet "refs\/remotes\/\$primary_remote\/HEAD"/);
    assert.match(driver.commands[0], /for candidate in "\$configured_base" "\$default_branch" main master/);
    assert.match(driver.commands[0], /printf "__ROOMTALK_HEAD_REF__\\n%s\\n" "\$head_ref"/);
    assert.match(driver.commands[0], /printf "__ROOMTALK_BASE_REF__\\n%s\\n" "\$base_ref"/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ "\$\{base_ref\}\.\.\.HEAD"/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ HEAD --/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --diff-filter=A --patch --minimal/);
    assert.doesNotMatch(driver.commands[0], /git add -N -- \./);
    assert.deepEqual(driver.commandOptions, [{ timeoutMs: 10_000 }]);
  });

  it('uses git whitespace filtering when reading workspace diffs with the T3 option', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.getWorkspaceDiff(handle, { ignoreWhitespace: true });

    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --ignore-all-space --src-prefix=a\/ --dst-prefix=b\/ "\$\{base_ref\}\.\.\.HEAD"/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --ignore-all-space --src-prefix=a\/ --dst-prefix=b\/ HEAD --/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --diff-filter=A --patch --minimal --ignore-all-space --src-prefix=a\/ --dst-prefix=b\/ --/);
    assert.doesNotMatch(driver.commands[0], / -w /);
  });

  it('reads T3 working tree diffs without the HEAD comparison target', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.getWorkspaceDiff(handle, { scope: 'unstaged' });

    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ --/);
    assert.match(driver.commands[0], /git diff --no-ext-diff --diff-filter=A --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ --/);
    assert.doesNotMatch(driver.commands[0], /git diff --no-ext-diff --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ HEAD --/);
    assert.doesNotMatch(driver.commands[0], /git add -N -- \./);
  });

  it('reads T3 branch diffs against a selected base ref', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await service.getWorkspaceDiff(handle, { baseRef: 'origin/main' });

    assert.match(driver.commands[0], /git diff --no-ext-diff --patch --minimal --src-prefix=a\/ --dst-prefix=b\/ 'origin\/main'\.\.\.HEAD/);
    assert.doesNotMatch(driver.commands[0], /git add -N -- \./);
    assert.doesNotMatch(driver.commands[0], /git diff --no-ext-diff --diff-filter=A --patch --minimal/);
    assert.doesNotMatch(driver.commands[0], /'origin\/main' --/);
  });

  it('lists T3-style local and remote workspace refs from git', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    assert.deepEqual(await service.listWorkspaceRefs(handle, { query: 'main', maxRefs: 3 }), {
      available: true,
      headRef: 'feature/search',
      refs: [
        { name: 'main', kind: 'local' },
        { name: 'origin/main', kind: 'remote', remoteName: 'origin' },
        { name: 'upstream/main', kind: 'remote', remoteName: 'upstream' },
      ],
    });
    assert.deepEqual((await service.listWorkspaceRefs(handle)).refs.map(ref => ref.name), [
      'feature/search',
      'main',
      'release',
      'origin/feature/search',
      'origin/main',
      'upstream/main',
    ]);
    assert.match(driver.commands[0], /__ROOMTALK_DEFAULT_REF__/);
    assert.match(driver.commands[0], /if git remote get-url origin >/);
    assert.match(driver.commands[0], /primary_remote=\$\(git remote \| sed -n "1p" \|\| true\)/);
    assert.match(driver.commands[0], /git symbolic-ref --quiet "refs\/remotes\/\$primary_remote\/HEAD"/);
    assert.doesNotMatch(driver.commands[0], /refs\/remotes\/origin\/HEAD/);
    assert.match(driver.commands[0], /git for-each-ref --format="%\(refname:short\)%09%\(refname\)%09%\(committerdate:unix\)" refs\/heads refs\/remotes/);
    assert.doesNotMatch(JSON.stringify(await service.listWorkspaceRefs(handle)), /origin\/HEAD/);
  });

  it('searches workspace entries with T3-style fuzzy path ranking', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    const results = await service.searchWorkspaceEntries(handle, {
      query: '@rpt',
      maxDepth: 24,
      maxEntries: 2,
    });

    assert.deepEqual(results.map(entry => entry.path), ['output/report.html']);
    assert.deepEqual(driver.fileListRequests, [{ path: '/workspace', options: { depth: 24 } }]);
  });

  it('rejects workspace file reads that resolve outside the workspace like T3', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await assert.rejects(
      () => service.readWorkspaceFile(handle, 'escape.html'),
      /outside workspace root/
    );

    assert.equal(driver.fileReadRequests.length, 0);
    assert.match(driver.commands[0], /realpath -e -- "\$target"/);
    assert.match(driver.commands[0], /__ROOMTALK_WORKSPACE_FILE_OUTSIDE__/);
  });

  it('rejects workspace asset reads that resolve outside the workspace like T3', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await assert.rejects(
      () => service.readWorkspaceAsset(handle, 'escape.html'),
      /outside workspace root/
    );

    assert.equal(driver.fileReadRequests.length, 0);
  });

  it('rejects workspace mutations whose canonical path escapes through a symlink', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });

    await assert.rejects(
      () => service.writeWorkspaceFile(handle, { path: 'escape/file.txt', content: 'blocked' }),
      /outside workspace root/
    );
    await assert.rejects(
      () => service.createWorkspaceDirectory(handle, 'escape/new-directory'),
      /outside workspace root/
    );
    await assert.rejects(
      () => service.renameWorkspaceEntry(handle, { fromPath: 'escape/source.txt', toPath: 'safe.txt' }),
      /outside workspace root/
    );
    await assert.rejects(
      () => service.deleteWorkspaceEntry(handle, 'escape/source.txt'),
      /outside workspace root/
    );

    assert.deepEqual(driver.fileWriteRequests, []);
    assert.deepEqual(driver.fileMakeDirRequests, []);
    assert.deepEqual(driver.fileRenameRequests, []);
    assert.equal(driver.fileRemoveRequests.length, 0);
  });

  it('fails loudly when the driver cannot execute commands or kill sandboxes', async () => {
    const driver = new FakeE2BDriver();
    const service = new E2BCodeAgentSandboxService(driver, { templateId: 'roomtalk-code-agent' });
    const handle = await service.create({ roomId: 'room-1', creatorId: 'client-1', ttlMs: 60_000 });
    driver.handles.set(handle.id, { id: handle.id });

    await assert.rejects(() => service.initializeWorkspaceVersionControl(handle), /command execution/);
    await assert.rejects(() => service.getWorkspaceChanges(handle), /command execution/);
    await assert.rejects(() => service.startRunner({ handle, command: 'python -m roomtalk_code_agent_runner' }), /command execution/);
    await assert.rejects(() => service.destroy(handle.id), /kill/);
  });
});
