import assert from 'assert/strict';
import { once } from 'events';
import { describe, it } from 'node:test';
import { CodeAgentSandboxNotFoundError } from './codeAgentSandboxService';
import { createE2BSdkDriver } from './e2bSdkDriver';

class FakeCommandHandle {
  killed = false;

  constructor(readonly pid: number, private readonly waitExitCode = 0, private readonly waitError?: Error) {}

  async wait() {
    if (this.waitError) {
      throw this.waitError;
    }
    return { exitCode: this.waitExitCode, stdout: '', stderr: '' };
  }

  async kill() {
    this.killed = true;
    return true;
  }
}

const createFakeSandboxClass = () => {
  const calls = {
    create: [] as Array<{ template: string; options: Record<string, unknown> }>,
    connect: [] as Array<{ sandboxId: string; options: Record<string, unknown> }>,
    run: [] as Array<{ command: string; options: Record<string, unknown> }>,
    filesList: [] as Array<{ path: string; options?: { depth?: number } }>,
    sentStdin: [] as Array<{ pid: number; data: string }>,
    closedStdin: [] as number[],
    setTimeouts: [] as Array<{
      sandboxId: string;
      timeoutMs: number;
      options?: { requestTimeoutMs?: number; signal?: AbortSignal };
    }>,
    killed: [] as string[],
    listed: [] as Record<string, unknown>[],
  };
  const sandboxes = new Map<string, any>();
  const commandHandles: FakeCommandHandle[] = [];

  const createSandbox = (sandboxId: string) => {
    const sandbox = {
      sandboxId,
      getHost: (port: number) => `${port}-${sandboxId}.e2b.dev`,
      setTimeout: async (
        timeoutMs: number,
        options?: { requestTimeoutMs?: number; signal?: AbortSignal },
      ) => {
        calls.setTimeouts.push({
          sandboxId,
          timeoutMs,
          ...(options ? { options } : {}),
        });
      },
      commands: {
        run: async (command: string, options: any) => {
          calls.run.push({ command, options });
          options.onStdout('{"type":"status"}\n');
          options.onStderr('runner warning\n');
          const handle = new FakeCommandHandle(77);
          commandHandles.push(handle);
          return handle;
        },
        sendStdin: async (pid: number, data: string | Uint8Array) => {
          calls.sentStdin.push({
            pid,
            data: typeof data === 'string' ? data : Buffer.from(data).toString('utf8'),
          });
        },
        closeStdin: async (pid: number) => {
          calls.closedStdin.push(pid);
        },
      },
      files: {
        list: async (path: string, options?: { depth?: number }) => {
          calls.filesList.push({ path, options });
          return [{ path: '/workspace/plot_output.png', type: 'file' }];
        },
      },
      kill: async () => {
        calls.killed.push(sandboxId);
      },
    };
    sandboxes.set(sandboxId, sandbox);
    return sandbox;
  };

  const sandboxClass = {
    create: async (template: string, options: Record<string, unknown>) => {
      calls.create.push({ template, options });
      return createSandbox('sdk-created-1');
    },
    connect: async (sandboxId: string, options: Record<string, unknown>) => {
      calls.connect.push({ sandboxId, options });
      return sandboxes.get(sandboxId) || createSandbox(sandboxId);
    },
    list: (options: Record<string, unknown>) => {
      calls.listed.push(options);
      let done = false;
      const query = options.query as { metadata?: Record<string, string> } | undefined;
      return {
        get hasNext() {
          return !done;
        },
        nextItems: async () => {
          done = true;
          const items: Array<{ sandboxId: string; metadata: Record<string, string> }> = [
            { sandboxId: 'sdk-created-1', metadata: { creatorId: 'client-1' } },
            { sandboxId: 'sdk-created-2', metadata: { creatorId: 'client-2' } },
          ];
          return items.filter(item => Object.entries(query?.metadata || {}).every(([key, value]) => item.metadata[key] === value));
        },
      };
    },
  };

  return { calls, commandHandles, sandboxClass };
};

const createRejectingCommandSandboxClass = () => {
  const fake = createFakeSandboxClass();
  const sandboxClass = {
    ...fake.sandboxClass,
    connect: async (sandboxId: string, options: Record<string, unknown>) => {
      const sandbox = await fake.sandboxClass.connect(sandboxId, options);
      return {
        ...sandbox,
        commands: {
          ...sandbox.commands,
          run: async (command: string, runOptions: any) => {
            fake.calls.run.push({ command, options: runOptions });
            runOptions.onStdout('runner stdout before failure\n');
            runOptions.onStderr('runner stderr before failure\n');
            const error = new Error('[unknown] terminated') as Error & { code?: number; metadata?: unknown };
            error.name = 'TimeoutError';
            error.code = 2;
            error.metadata = { phase: 'wait' };
            return new FakeCommandHandle(91, 0, error);
          },
        },
      };
    },
  };
  return { ...fake, sandboxClass };
};

describe('E2B SDK driver', () => {
  it('distinguishes a missing sandbox from a temporary SDK connection failure', async () => {
    const { SandboxNotFoundError, TimeoutError } = await import('e2b');
    const timeout = new TimeoutError('connection timed out');
    const driver = createE2BSdkDriver({
      sandboxClass: {
        ...createFakeSandboxClass().sandboxClass,
        async connect(id) {
          if (id === 'missing') throw new SandboxNotFoundError('not found');
          throw timeout;
        },
      },
    });
    await assert.rejects(driver.connect('missing'), CodeAgentSandboxNotFoundError);
    await assert.rejects(driver.connect('existing'), error => error === timeout);
  });

  it('wraps SDK create, connect, command streams, stdin, listing, and kill', async () => {
    const fake = createFakeSandboxClass();
    const driver = createE2BSdkDriver({
      sandboxClass: fake.sandboxClass,
      apiKey: 'e2b-test-key',
      requestTimeoutMs: 12_000,
    });

    const handle = await driver.create({
      templateId: 'roomtalk-code-agent',
      timeoutMs: 60_000,
      metadata: { roomId: 'room-1', creatorId: 'client-1' },
    });
    assert.equal(handle.id, 'sdk-created-1');
    assert.equal(handle.getHost?.(5000), '5000-sdk-created-1.e2b.dev');
    assert.deepEqual(fake.calls.create[0], {
      template: 'roomtalk-code-agent',
      options: {
        apiKey: 'e2b-test-key',
        requestTimeoutMs: 12_000,
        timeoutMs: 60_000,
        metadata: { roomId: 'room-1', creatorId: 'client-1' },
      },
    });

    await driver.create({
      templateId: 'roomtalk-code-agent',
      timeoutMs: 300_000,
      metadata: { roomId: 'room-2', creatorId: 'client-1' },
      lifecycle: { onTimeout: 'pause', autoResume: true, keepMemory: true },
    });
    assert.deepEqual(fake.calls.create[1], {
      template: 'roomtalk-code-agent',
      options: {
        apiKey: 'e2b-test-key',
        requestTimeoutMs: 12_000,
        timeoutMs: 300_000,
        metadata: { roomId: 'room-2', creatorId: 'client-1' },
        lifecycle: {
          onTimeout: { action: 'pause', keepMemory: true },
          autoResume: true,
        },
      },
    });

    const connected = await driver.connect(handle.id);
    assert.equal(connected.id, 'sdk-created-1');
    assert.deepEqual(fake.calls.connect[0], {
      sandboxId: 'sdk-created-1',
      options: { apiKey: 'e2b-test-key', requestTimeoutMs: 12_000 },
    });
    const cleanupAbort = new AbortController();
    await driver.connect(handle.id, {
      requestTimeoutMs: 10_000,
      signal: cleanupAbort.signal,
    });
    assert.deepEqual(fake.calls.connect[1], {
      sandboxId: 'sdk-created-1',
      options: {
        apiKey: 'e2b-test-key',
        requestTimeoutMs: 10_000,
        signal: cleanupAbort.signal,
      },
    });
    await connected.setTimeout?.(3_600_000);
    assert.deepEqual(fake.calls.setTimeouts, [{ sandboxId: 'sdk-created-1', timeoutMs: 3_600_000 }]);
    await connected.setTimeout?.(120_000, {
      requestTimeoutMs: 10_000,
      signal: cleanupAbort.signal,
    });
    assert.deepEqual(fake.calls.setTimeouts[1], {
      sandboxId: 'sdk-created-1',
      timeoutMs: 120_000,
      options: {
        requestTimeoutMs: 10_000,
        signal: cleanupAbort.signal,
      },
    });

    const command = await connected.commands!.run('python -m roomtalk_code_agent_runner', {
      env: { PYTHONUNBUFFERED: '1' },
      timeoutMs: 300_000,
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    command.stdout!.on('data', chunk => stdoutChunks.push(String(chunk)));
    command.stderr!.on('data', chunk => stderrChunks.push(String(chunk)));
    command.stdin!.end('{"schemaVersion":1}\n');
    await once(command.stdin!, 'finish');

    assert.equal(command.pid, 77);
    assert.deepEqual(await command.completed, { exitCode: 0, signal: null });
    assert.deepEqual(fake.calls.run[0], {
      command: 'python -m roomtalk_code_agent_runner',
      options: {
        background: true,
        stdin: true,
        envs: { PYTHONUNBUFFERED: '1' },
        timeoutMs: 300_000,
        onStdout: fake.calls.run[0].options.onStdout,
        onStderr: fake.calls.run[0].options.onStderr,
      },
    });
    assert.deepEqual(stdoutChunks, ['{"type":"status"}\n']);
    assert.deepEqual(stderrChunks, ['runner warning\n']);
    assert.deepEqual(fake.calls.sentStdin, [{ pid: 77, data: '{"schemaVersion":1}\n' }]);
    assert.deepEqual(fake.calls.closedStdin, [77]);
    assert.deepEqual(await connected.files!.list('/workspace', { depth: 2 }), [
      { path: '/workspace/plot_output.png', type: 'file' },
    ]);
    assert.deepEqual(fake.calls.filesList, [{ path: '/workspace', options: { depth: 2 } }]);

    await command.stop!();
    assert.equal(fake.commandHandles[0].killed, true);

    assert.deepEqual(await driver.list!({ metadata: { creatorId: 'client-1' } }), [
      { id: 'sdk-created-1', metadata: { creatorId: 'client-1' } },
    ]);
    assert.deepEqual(fake.calls.listed[0], {
      apiKey: 'e2b-test-key',
      requestTimeoutMs: 12_000,
      query: { metadata: { creatorId: 'client-1' }, state: ['running'] },
    });

    await connected.kill!();
    assert.deepEqual(fake.calls.killed, ['sdk-created-1']);
  });

  it('finalizes stdin when the SDK no longer exposes closeStdin', async () => {
    const fake = createFakeSandboxClass();
    const sandboxClass = {
      ...fake.sandboxClass,
      connect: async (sandboxId: string, options: Record<string, unknown>) => {
        const sandbox = await fake.sandboxClass.connect(sandboxId, options);
        return {
          ...sandbox,
          commands: {
            ...sandbox.commands,
            closeStdin: undefined,
          },
        };
      },
    };
    const driver = createE2BSdkDriver({ sandboxClass });
    const connected = await driver.connect('sdk-existing-1');
    const command = await connected.commands!.run('python -m roomtalk_code_agent_runner');

    command.stdin!.end('{"schemaVersion":1}\n');
    await once(command.stdin!, 'finish');

    assert.deepEqual(fake.calls.sentStdin, [{ pid: 77, data: '{"schemaVersion":1}\n' }]);
    assert.deepEqual(fake.calls.closedStdin, []);
  });

  it('treats E2B process-not-found during stdin close as already finalized', async () => {
    const fake = createFakeSandboxClass();
    const sandboxClass = {
      ...fake.sandboxClass,
      connect: async (sandboxId: string, options: Record<string, unknown>) => {
        const sandbox = await fake.sandboxClass.connect(sandboxId, options);
        return {
          ...sandbox,
          commands: {
            ...sandbox.commands,
            closeStdin: async () => {
              throw new Error('[not_found] process with pid 77 not found');
            },
          },
        };
      },
    };
    const driver = createE2BSdkDriver({ sandboxClass });
    const connected = await driver.connect('sdk-existing-1');
    const command = await connected.commands!.run('python -m roomtalk_code_agent_runner');

    command.stdin!.end('{"schemaVersion":1}\n');
    await once(command.stdin!, 'finish');

    assert.deepEqual(fake.calls.sentStdin, [{ pid: 77, data: '{"schemaVersion":1}\n' }]);
    assert.deepEqual(fake.calls.closedStdin, []);
  });

  it('enriches E2B command wait rejections with process context and output tails', async () => {
    const fake = createRejectingCommandSandboxClass();
    const driver = createE2BSdkDriver({ sandboxClass: fake.sandboxClass });
    const connected = await driver.connect('sdk-existing-1');
    const command = await connected.commands!.run('python -m roomtalk_code_agent_runner');

    await assert.rejects(
      command.completed!,
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /E2B command wait failed: TimeoutError: \[unknown\] terminated/);
        assert.match(error.message, /command=python -m roomtalk_code_agent_runner/);
        assert.match(error.message, /pid=91/);
        assert.match(error.message, /code=2/);
        assert.match(error.message, /metadata=\{"phase":"wait"\}/);
        assert.match(error.message, /stdoutTail=runner stdout before failure/);
        assert.match(error.message, /stderrTail=runner stderr before failure/);
        return true;
      }
    );
  });
});
