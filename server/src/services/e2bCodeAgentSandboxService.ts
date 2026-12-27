import {
  CodeAgentRunnerProcess,
  CodeAgentRunnerProcessExit,
  CodeAgentSandboxHandle,
  CodeAgentSandboxService,
  CodeAgentWorkspaceChanges,
  CodeAgentWorkspaceAsset,
  CodeAgentWorkspaceArchive,
  CodeAgentWorkspaceCheckpointArchive,
  CodeAgentWorkspaceCheckpointManifest,
  CodeAgentWorkspaceCheckpointPreview,
  CodeAgentWorkspaceDiff,
  CodeAgentWorkspaceEntry,
  CodeAgentWorkspaceFile,
  CodeAgentWorkspaceRef,
  CodeAgentWorkspaceRefs,
  CreateCodeAgentSandboxInput,
  ListCodeAgentWorkspaceRefsOptions,
  ListCodeAgentWorkspaceEntriesOptions,
  RenameCodeAgentWorkspaceEntryInput,
  ExportCodeAgentWorkspaceArchiveOptions,
  ImportCodeAgentWorkspaceArchiveOptions,
  ReadCodeAgentWorkspaceAssetOptions,
  ReadCodeAgentSandboxSecretFileOptions,
  ReadCodeAgentWorkspaceDiffOptions,
  ReadCodeAgentWorkspaceFileOptions,
  ResolveCodeAgentWorkspacePreviewTargetInput,
  CodeAgentWorkspacePreviewServer,
  CodeAgentWorkspacePreviewTargetResolution,
  CodeAgentWorkspaceTerminal,
  CodeAgentSandboxTimeoutUpdateOptions,
  SearchCodeAgentWorkspaceEntriesOptions,
  StartCodeAgentRunnerInput,
  StartCodeAgentWorkspaceCommandInput,
  StartCodeAgentWorkspaceTerminalInput,
  WriteCodeAgentSandboxSecretFileInput,
  WriteCodeAgentWorkspaceFileInput,
  searchCodeAgentWorkspaceEntries,
} from './codeAgentSandboxService';
import { Readable, Writable } from 'stream';

export interface E2BSandboxDriverHandle {
  id: string;
  downloadUrl?(path: string, options: { useSignatureExpiration: number }): Promise<string>;
  getHost?(port: number): string;
  setTimeout?(timeoutMs: number, options?: CodeAgentSandboxTimeoutUpdateOptions): Promise<void>;
  commands?: {
    run(command: string, options?: { env?: Record<string, string>; timeoutMs?: number }): Promise<E2BCommandResult>;
  };
  pty?: {
    create(options: E2BTerminalCreateOptions): Promise<E2BTerminalResult>;
  };
  files?: {
    list(path: string, options?: { depth?: number }): Promise<E2BFileEntry[]>;
    read?(path: string, options?: { format?: 'text' | 'bytes' | 'stream' }): Promise<string | Uint8Array | ReadableStream<Uint8Array>>;
    write?(path: string, data: string | Uint8Array): Promise<unknown>;
    makeDir?(path: string): Promise<unknown>;
    rename?(oldPath: string, newPath: string): Promise<E2BFileEntry | unknown>;
    remove?(path: string): Promise<void>;
  };
  kill?(): Promise<void>;
}

export interface E2BFileEntry {
  name?: string;
  path: string;
  type?: string;
  size?: number;
  modifiedAt?: string | Date;
  updatedAt?: string | Date;
}

export interface E2BListedSandbox {
  id: string;
  metadata: Record<string, string>;
}

export interface E2BSandboxLifecyclePolicy {
  onTimeout: 'kill' | 'pause';
  autoResume?: boolean;
  keepMemory?: boolean;
}

export interface E2BCommandResult {
  pid?: number;
  stdin?: Writable;
  stdout?: Readable;
  stderr?: Readable;
  completed?: Promise<CodeAgentRunnerProcessExit>;
  stop?(): Promise<void>;
}

export interface E2BTerminalCreateOptions {
  cols: number;
  rows: number;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  onData(data: Uint8Array): void | Promise<void>;
}

export interface E2BTerminalResult {
  pid?: number;
  write(data: string | Uint8Array): Promise<void>;
  resize(size: { cols: number; rows: number }): Promise<void>;
  stop(): Promise<void>;
}

export interface E2BSandboxDriver {
  create(input: {
    templateId: string;
    timeoutMs: number;
    metadata: Record<string, string>;
    lifecycle?: E2BSandboxLifecyclePolicy;
  }): Promise<E2BSandboxDriverHandle>;
  connect(sandboxId: string, input?: {
    timeoutMs?: number;
    requestTimeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<E2BSandboxDriverHandle>;
  list?(input?: { metadata?: Record<string, string> }): Promise<E2BListedSandbox[]>;
}

export interface E2BCodeAgentSandboxServiceOptions {
  templateId: string;
  workspace?: string;
  artifactVersion?: string;
  codeAgentSourceRef?: string;
  lifecycle?: E2BSandboxLifecyclePolicy;
  logger?: {
    warn(message: string, meta?: unknown): void;
  };
}

// A single Git process can diff thousands of new files. Keep intent-to-add
// entries and the empty blob outside the user's index and object database.
const untrackedDiff = (flags: string) => `(
  tmp=$(mktemp -d) || exit 1
  trap 'rm -rf "$tmp"' EXIT
  git ls-files --others --exclude-standard -z > "$tmp/paths" || exit 1
  test -s "$tmp/paths" || exit 0
  export GIT_INDEX_FILE="$tmp/index" GIT_OBJECT_DIRECTORY="$tmp"
  git --literal-pathspecs add --intent-to-add --force --pathspec-from-file="$tmp/paths" --pathspec-file-nul || exit 1
  git diff --no-ext-diff --diff-filter=A ${flags} --
)`;

export class E2BCodeAgentSandboxService implements CodeAgentSandboxService {
  constructor(
    private readonly driver: E2BSandboxDriver,
    private readonly options: E2BCodeAgentSandboxServiceOptions,
    private readonly now: () => Date = () => new Date()
  ) {
    if (!options.templateId) {
      throw new Error('E2B code-agent sandbox templateId is required');
    }
  }

  async create(input: CreateCodeAgentSandboxInput): Promise<CodeAgentSandboxHandle> {
    const handle = await this.driver.create({
      templateId: this.options.templateId,
      timeoutMs: input.ttlMs,
      metadata: {
        roomId: input.roomId,
        creatorId: input.creatorId,
        ...(this.options.artifactVersion ? { artifactVersion: this.options.artifactVersion } : {}),
        ...(this.options.codeAgentSourceRef ? { codeAgentSourceRef: this.options.codeAgentSourceRef } : {}),
      },
      ...(this.options.lifecycle ? { lifecycle: this.options.lifecycle } : {}),
    });
    const createdAt = this.now().toISOString();
    return {
      id: handle.id,
      provider: 'e2b',
      roomId: input.roomId,
      creatorId: input.creatorId,
      workspace: this.options.workspace || '/workspace',
      createdAt,
      expiresAt: new Date(this.now().getTime() + input.ttlMs).toISOString(),
    };
  }

  async connect(sandboxId: string): Promise<CodeAgentSandboxHandle> {
    const handle = await this.driver.connect(sandboxId);
    const connectedAt = this.now().toISOString();
    return {
      id: handle.id,
      provider: 'e2b',
      roomId: '',
      creatorId: '',
      workspace: this.options.workspace || '/workspace',
      createdAt: connectedAt,
    };
  }

  async initializeWorkspaceVersionControl(handle: CodeAgentSandboxHandle): Promise<void> {
    const timeoutMs = 120_000;
    const connected = await this.driver.connect(handle.id, { timeoutMs });
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const command = [
      'set -eu',
      `cd ${workspace}`,
      'if ! command -v git >/dev/null 2>&1; then exit 0; fi',
      'git config --global --add safe.directory "$PWD" >/dev/null 2>&1 || true',
      'workspace_has_entries=false',
      'for entry in ./* ./.[!.]* ./..?*; do',
      '  if [ -e "$entry" ] || [ -L "$entry" ]; then',
      '    workspace_has_entries=true',
      '    break',
      '  fi',
      'done',
      'if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
      '  git config user.email "roomtalk-code-agent@example.invalid"',
      '  git config user.name "RoomTalk Coco Agent"',
      '  if git rev-parse --verify HEAD >/dev/null 2>&1; then',
      '    exit 0',
      '  fi',
      'else',
      '  git init -b main >/dev/null 2>&1 || git init >/dev/null',
      '  git config user.email "roomtalk-code-agent@example.invalid"',
      '  git config user.name "RoomTalk Coco Agent"',
      'fi',
      'mkdir -p .git/info',
      'touch .git/info/exclude',
      'for pattern in node_modules/ .npm/ .pnpm-store/ .yarn/ dist/ build/ .next/ .nuxt/ coverage/ .cache/; do',
      '  if ! grep -qxF "$pattern" .git/info/exclude; then',
      '    printf "%s\\n" "$pattern" >> .git/info/exclude',
      '  fi',
      'done',
      'if [ "$workspace_has_entries" = "false" ]; then',
      '  git commit --allow-empty -m "workspace baseline" >/dev/null',
      'else',
      '  git add -A',
      '  if git diff --cached --quiet; then',
      '    git commit --allow-empty -m "workspace baseline" >/dev/null',
      '  else',
      '    git commit -m "workspace baseline" >/dev/null',
      '  fi',
      'fi',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs });
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace version control initialization failed with exit code ${completed.exitCode}`);
    }
  }

  async setSandboxTimeout(
    handle: CodeAgentSandboxHandle,
    ttlMs: number,
    options?: CodeAgentSandboxTimeoutUpdateOptions
  ): Promise<CodeAgentSandboxHandle> {
    options?.signal?.throwIfAborted();
    const connected = await this.driver.connect(handle.id, {
      ...(options?.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!connected.setTimeout) {
      throw new Error('E2B sandbox driver handle does not support timeout updates');
    }
    options?.signal?.throwIfAborted();
    await connected.setTimeout(ttlMs, options);
    return {
      ...handle,
      expiresAt: new Date(this.now().getTime() + ttlMs).toISOString(),
    };
  }

  async startRunner(input: StartCodeAgentRunnerInput): Promise<CodeAgentRunnerProcess> {
    return this.startCommand(input);
  }

  async startWorkspaceCommand(input: StartCodeAgentWorkspaceCommandInput): Promise<CodeAgentRunnerProcess> {
    return this.startCommand({
      ...input,
      timeoutMs: input.timeoutMs ?? 0,
    });
  }

  async startWorkspaceTerminal(input: StartCodeAgentWorkspaceTerminalInput): Promise<CodeAgentWorkspaceTerminal> {
    const connected = await this.driver.connect(input.handle.id);
    if (!connected.pty?.create) {
      throw new Error('E2B sandbox driver handle does not support terminal PTYs');
    }
    return connected.pty.create({
      cols: input.cols,
      rows: input.rows,
      cwd: input.handle.workspace || this.options.workspace || '/workspace',
      env: workspaceProcessEnv(connected, input.env),
      timeoutMs: input.timeoutMs ?? 0,
      onData: input.onData,
    });
  }

  private async startCommand(input: StartCodeAgentRunnerInput | StartCodeAgentWorkspaceCommandInput): Promise<CodeAgentRunnerProcess> {
    const handle = await this.driver.connect(input.handle.id);
    if (!handle.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }
    const commandResult = await handle.commands.run(input.command, {
      env: workspaceProcessEnv(handle, input.env),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });
    return {
      pid: commandResult?.pid,
      command: input.command,
      stdin: commandResult?.stdin,
      stdout: commandResult?.stdout,
      stderr: commandResult?.stderr,
      completed: commandResult?.completed,
      stop: async () => {
        await commandResult?.stop?.();
      },
    };
  }

  async wasCodexOomKilled(handle: CodeAgentSandboxHandle, elapsedMs: number): Promise<boolean> {
    const connected = await this.driver.connect(handle.id, { requestTimeoutMs: 2000 });
    if (!connected.commands?.run) return false;
    // Kernel timestamps and uptime share a clock even after sandbox suspension.
    // Only return a marker, never the kernel log or unrelated process details.
    const seconds = Math.min(20, Math.max(0, elapsedMs / 1000));
    const result = await connected.commands.run([
      'read -r uptime rest < /proc/uptime',
      `dmesg 2>/dev/null | awk -v now="$uptime" -v age=${seconds} '`,
      '  /Out of memory: Killed process [0-9]+ [(]codex[)] / {',
      '    sub(/^\\[ */, ""); delta = now - ($1 + 0)',
      '    if (delta >= 0 && delta <= age) found = 1',
      '  }',
      '  END { if (found) print "codex_oom" }\'',
    ].join('\n'), { timeoutMs: 2000 });
    const output = await collectReadableText(result.stdout, 32);
    return (await result.completed)?.exitCode === 0 && output.trim() === 'codex_oom';
  }

  async getWorkspaceChanges(handle: CodeAgentSandboxHandle): Promise<CodeAgentWorkspaceChanges> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const command = [
      'set -u',
      `cd ${workspace}`,
      'if ! command -v git >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_CHANGES_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'git config --global --add safe.directory "$PWD" >/dev/null 2>&1 || true',
      'if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_CHANGES_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'printf "__ROOMTALK_STATUS__\\n"',
      'git status --porcelain=v1 -z || true',
      'printf "__ROOMTALK_NUMSTAT__\\n"',
      'if git rev-parse --verify HEAD >/dev/null 2>&1; then',
      '  git diff --numstat HEAD -- || true',
      'fi',
      untrackedDiff('--numstat'),
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableText(result.stdout, 2 * 1024 * 1024);
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace changes query failed with exit code ${completed.exitCode}`);
    }
    return parseWorkspaceChanges(stdout);
  }

  async getWorkspaceDiff(
    handle: CodeAgentSandboxHandle,
    options: ReadCodeAgentWorkspaceDiffOptions = {}
  ): Promise<CodeAgentWorkspaceDiff> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const whitespaceFlag = options.ignoreWhitespace ? ' --ignore-all-space' : '';
    const trimmedBaseRef = typeof options.baseRef === 'string' && options.baseRef.trim()
      ? options.baseRef.trim()
      : '';
    const isBranchScope = options.scope !== 'unstaged';
    const isExplicitBranchRange = isBranchScope && Boolean(trimmedBaseRef);
    const diffTarget = options.scope === 'unstaged' ? '--' : 'HEAD --';
    const fallbackDiffCommand = `git diff --no-ext-diff --patch --minimal${whitespaceFlag} --src-prefix=a/ --dst-prefix=b/ ${diffTarget} || true`;
    const untrackedDiffCommand = untrackedDiff(`--patch --minimal${whitespaceFlag} --src-prefix=a/ --dst-prefix=b/`);
    const printDiffMetadataLines = [
      'printf "__ROOMTALK_HEAD_REF__\\n%s\\n" "$head_ref"',
      'printf "__ROOMTALK_BASE_REF__\\n%s\\n" "$base_ref"',
      'printf "__ROOMTALK_DIFF__\\n"',
    ];
    const automaticBaseRefLines = [
      'if [ -n "$current_branch" ]; then',
      '  configured_base=$(git config --get "branch.$current_branch.gh-merge-base" 2>/dev/null || true)',
      '  primary_remote=""',
      '  if git remote get-url origin >/dev/null 2>&1; then',
      '    primary_remote="origin"',
      '  else',
      '    primary_remote=$(git remote | sed -n "1p" || true)',
      '  fi',
      '  default_branch=""',
      '  if [ -n "$primary_remote" ]; then',
      '    default_branch=$(git symbolic-ref --quiet "refs/remotes/$primary_remote/HEAD" 2>/dev/null | sed "s#^refs/remotes/$primary_remote/##" || true)',
      '  fi',
      '  for candidate in "$configured_base" "$default_branch" main master; do',
      '    if [ -z "$candidate" ]; then continue; fi',
      '    normalized="$candidate"',
      '    case "$normalized" in origin/*) normalized="${normalized#origin/}" ;; esac',
      '    if [ -n "$primary_remote" ] && [ "$primary_remote" != "origin" ]; then',
      '      remote_prefix="$primary_remote/"',
      '      case "$normalized" in "$remote_prefix"*) normalized="${normalized#$remote_prefix}" ;; esac',
      '    fi',
      '    if [ -z "$normalized" ] || [ "$normalized" = "$current_branch" ]; then continue; fi',
      '    if [ -n "$primary_remote" ] && git show-ref --verify --quiet "refs/remotes/$primary_remote/$normalized"; then',
      '      base_ref="$primary_remote/$normalized"',
      '      break',
      '    fi',
      '    if git show-ref --verify --quiet "refs/heads/$normalized"; then',
      '      base_ref="$normalized"',
      '      break',
      '    fi',
      '  done',
      'fi',
    ];
    const diffLines = isExplicitBranchRange
      ? [
        `base_ref=${shellQuote(trimmedBaseRef)}`,
        ...printDiffMetadataLines,
        `git diff --no-ext-diff --patch --minimal${whitespaceFlag} --src-prefix=a/ --dst-prefix=b/ ${shellQuote(trimmedBaseRef)}...HEAD || true`,
      ]
      : isBranchScope
        ? [
          ...automaticBaseRefLines,
          ...printDiffMetadataLines,
          'if [ -n "$base_ref" ]; then',
          `  git diff --no-ext-diff --patch --minimal${whitespaceFlag} --src-prefix=a/ --dst-prefix=b/ "\${base_ref}...HEAD" || true`,
          'else',
          `  ${fallbackDiffCommand}`,
          `  ${untrackedDiffCommand}`,
          'fi',
        ]
        : [
          ...printDiffMetadataLines,
          fallbackDiffCommand,
          untrackedDiffCommand,
        ];
    const command = [
      'set -u',
      `cd ${workspace}`,
      'if ! command -v git >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_DIFF_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'git config --global --add safe.directory "$PWD" >/dev/null 2>&1 || true',
      'if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_DIFF_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'if ! git rev-parse --verify HEAD >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_DIFF_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'current_branch=$(git branch --show-current 2>/dev/null || true)',
      'head_ref="$current_branch"',
      'if [ -z "$head_ref" ]; then head_ref=$(git rev-parse --short HEAD 2>/dev/null || true); fi',
      'base_ref=""',
      ...diffLines,
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableTextWithLimit(result.stdout, options.maxBytes ?? 10 * 1024 * 1024);
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace diff query failed with exit code ${completed.exitCode}`);
    }
    return parseWorkspaceDiff(stdout.text, stdout.truncated, stdout.byteSize);
  }

  async listWorkspaceRefs(
    handle: CodeAgentSandboxHandle,
    options: ListCodeAgentWorkspaceRefsOptions = {}
  ): Promise<CodeAgentWorkspaceRefs> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const command = [
      'set -u',
      `cd ${workspace}`,
      'if ! command -v git >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_REFS_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'git config --global --add safe.directory "$PWD" >/dev/null 2>&1 || true',
      'if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_REFS_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'printf "__ROOMTALK_HEAD_REF__\\n"',
      'git branch --show-current || true',
      'primary_remote=""',
      'if git remote get-url origin >/dev/null 2>&1; then',
      '  primary_remote="origin"',
      'else',
      '  primary_remote=$(git remote | sed -n "1p" || true)',
      'fi',
      'printf "__ROOMTALK_DEFAULT_REF__\\n"',
      'if [ -n "$primary_remote" ]; then',
      '  git symbolic-ref --quiet "refs/remotes/$primary_remote/HEAD" 2>/dev/null | sed "s#^refs/remotes/$primary_remote/##" || true',
      'fi',
      'printf "__ROOMTALK_REFS__\\n"',
      'git for-each-ref --format="%(refname:short)%09%(refname)%09%(committerdate:unix)" refs/heads refs/remotes || true',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableText(result.stdout);
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace refs query failed with exit code ${completed.exitCode}`);
    }
    return filterWorkspaceRefs(parseWorkspaceRefs(stdout), options);
  }

  async listWorkspaceEntries(handle: CodeAgentSandboxHandle, options: ListCodeAgentWorkspaceEntriesOptions = {}): Promise<CodeAgentWorkspaceEntry[]> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.list) {
      throw new Error('E2B sandbox driver handle does not support filesystem listing');
    }

    const entries = await connected.files.list(handle.workspace, {
      depth: options.maxDepth ?? 5,
    });
    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const maxEntries = options.maxEntries ?? 5000;
    const normalizedEntries = normalizeRawWorkspaceEntries(entries, workspacePrefix);
    const ignoredPaths = await this.loadIgnoredWorkspacePaths(connected, handle, normalizedEntries);
    return prepareWorkspaceEntries(normalizedEntries, maxEntries, ignoredPaths);
  }

  async searchWorkspaceEntries(
    handle: CodeAgentSandboxHandle,
    options: SearchCodeAgentWorkspaceEntriesOptions
  ): Promise<CodeAgentWorkspaceEntry[]> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.list) {
      throw new Error('E2B sandbox driver handle does not support filesystem listing');
    }

    const entries = await connected.files.list(handle.workspace, {
      depth: options.maxDepth ?? 24,
    });
    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const normalizedEntries = normalizeRawWorkspaceEntries(entries, workspacePrefix);
    const ignoredPaths = await this.loadIgnoredWorkspacePaths(connected, handle, normalizedEntries);

    return searchCodeAgentWorkspaceEntries(
      prepareWorkspaceEntries(normalizedEntries, undefined, ignoredPaths),
      options.query,
      options.maxEntries ?? 200,
    );
  }

  async readWorkspaceFile(
    handle: CodeAgentSandboxHandle,
    workspacePath: string,
    options: ReadCodeAgentWorkspaceFileOptions = {}
  ): Promise<CodeAgentWorkspaceFile> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.read) {
      throw new Error('E2B sandbox driver handle does not support filesystem reads');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const relativePath = normalizeWorkspaceInputPath(workspacePath, workspacePrefix);
    const absolutePath = `${workspacePrefix}/${relativePath}`;
    const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
    await this.assertCanonicalWorkspaceFile(connected, handle, workspacePrefix, absolutePath, relativePath);
    const { buffer, truncated, byteSize } = await readWorkspaceFileBytes(connected.files.read, absolutePath, maxBytes);
    const contentBuffer = truncated ? buffer.subarray(0, maxBytes) : buffer;
    const textContent = contentBuffer.includes(0) ? null : decodeUtf8(contentBuffer);
    return {
      path: relativePath,
      content: textContent ?? contentBuffer.toString('base64'),
      byteSize,
      truncated,
      encoding: textContent === null ? 'base64' : 'utf-8',
    };
  }

  async readWorkspaceAsset(
    handle: CodeAgentSandboxHandle,
    workspacePath: string,
    options: ReadCodeAgentWorkspaceAssetOptions = {}
  ): Promise<CodeAgentWorkspaceAsset> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.read) {
      throw new Error('E2B sandbox driver handle does not support filesystem reads');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const relativePath = normalizeWorkspaceInputPath(workspacePath, workspacePrefix);
    const absolutePath = `${workspacePrefix}/${relativePath}`;
    const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
    await this.assertCanonicalWorkspaceFile(connected, handle, workspacePrefix, absolutePath, relativePath);
    const { buffer, truncated, byteSize } = await readWorkspaceFileBytes(connected.files.read, absolutePath, maxBytes);
    return {
      path: relativePath,
      body: truncated ? buffer.subarray(0, maxBytes) : buffer,
      byteSize,
      truncated,
    };
  }

  async exportWorkspaceArchive(
    handle: CodeAgentSandboxHandle,
    options: ExportCodeAgentWorkspaceArchiveOptions = {}
  ): Promise<CodeAgentWorkspaceArchive> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    // The source must remain available for both export and the replacement's download.
    const connected = await this.driver.connect(handle.id, { timeoutMs: timeoutMs * 2 });
    if (!connected.commands?.run || !connected.downloadUrl || !connected.files?.remove) {
      throw new Error('E2B sandbox driver handle does not support workspace archive export');
    }

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const archivePath = `/tmp/roomtalk-codex/workspace-export-${Date.now()}.tar.gz`;
    const quotedArchive = shellQuote(archivePath);
    const command = [
      'set -eu',
      `workspace=${workspace}`,
      `archive=${quotedArchive}`,
      'export ROOMTALK_WORKSPACE="$workspace"',
      'export ROOMTALK_ARCHIVE="$archive"',
      'mkdir -p "$(dirname "$archive")"',
      'rm -f "$archive"',
      'python - <<\'PY\'',
      'import os',
      'import stat',
      'import sys',
      'import tarfile',
      'from pathlib import Path',
      '',
      'workspace = Path(os.environ["ROOMTALK_WORKSPACE"])',
      'archive = os.environ["ROOMTALK_ARCHIVE"]',
      'skip_dir_names = {".git", "node_modules", ".npm", ".npm-cache", ".pnpm-store"}',
      'skipped = 0',
      '',
      'def skip_directory(parent: Path, name: str) -> bool:',
      '    if name in skip_dir_names:',
      '        return True',
      '    path = parent / name',
      '    if parent.name == "uv-cache" and name.startswith(("archive-v", "wheels-v", "sdists-v", "simple-v", "interpreter-v")):',
      '        return (parent / "CACHEDIR.TAG").is_file()',
      '    if parent.name == "npm-cache" and name in {"_cacache", "_logs"}:',
      '        return (parent / "_cacache").is_dir()',
      '    if parent.name == "pip-cache" and name in {"http-v2", "selfcheck", "wheels"}:',
      '        return (parent / "http-v2").is_dir()',
      '    if name.startswith(("chromium-", "chromium_headless_shell-", "ffmpeg-")):',
      '        return (parent / ".links").is_dir() and (path / "INSTALLATION_COMPLETE").is_file()',
      '    return False',
      '',
      'def to_arcname(path: Path) -> str:',
      '    relative = path.relative_to(workspace)',
      '    return "." if str(relative) == "." else relative.as_posix()',
      '',
      'def add_entry(tar: tarfile.TarFile, path: Path) -> None:',
      '    global skipped',
      '    mode = os.lstat(path).st_mode',
      '    if stat.S_ISSOCK(mode) or stat.S_ISFIFO(mode) or stat.S_ISCHR(mode) or stat.S_ISBLK(mode):',
      '        skipped += 1',
      '        return',
      '    tar.add(path, arcname=to_arcname(path), recursive=False)',
      '',
      'def fail_walk(error: OSError) -> None:',
      '    raise error',
      '',
      'with tarfile.open(archive, "w:gz", dereference=False, compresslevel=1) as tar:',
      '    for root, dirs, files in os.walk(workspace, topdown=True, followlinks=False, onerror=fail_walk):',
      '        root_path = Path(root)',
      '        dirs[:] = [dirname for dirname in dirs if not skip_directory(root_path, dirname)]',
      '        if root_path != workspace:',
      '            add_entry(tar, root_path)',
      '        for dirname in list(dirs):',
      '            dir_path = root_path / dirname',
      '            if dir_path.is_symlink():',
      '                add_entry(tar, dir_path)',
      '        for filename in files:',
      '            if root_path.name == "__pycache__" and filename.endswith(".pyc"):',
      '                continue',
      '            add_entry(tar, root_path / filename)',
      '',
      'if skipped:',
      '    print(f"__ROOMTALK_WORKSPACE_ARCHIVE_SKIPPED__ {skipped}", file=sys.stderr)',
      'PY',
      'printf "__ROOMTALK_WORKSPACE_ARCHIVE_BYTES__\\n"',
      'wc -c < "$archive" | tr -d " "',
      'printf "\\n"',
    ].join('\n');

    const dispose = async () => {
      await connected.files!.remove!(archivePath).catch(error => {
        this.options.logger?.warn('Unable to delete E2B workspace export archive', { error, sandboxId: handle.id, archivePath });
      });
    };
    try {
      const result = await connected.commands.run(command, { timeoutMs });
      const stdoutPromise = collectReadableText(result.stdout, 64 * 1024);
      const stderrPromise = collectReadableText(result.stderr, 64 * 1024);
      const completed = await result.completed;
      const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
      if (completed && completed.exitCode !== 0) {
        throw new Error(formatE2BCommandFailure('E2B workspace archive export', completed.exitCode, stdout, stderr));
      }
      const maxBytes = options.maxBytes ?? 200 * 1024 * 1024;
      const byteSize = Number(stdout.match(/__ROOMTALK_WORKSPACE_ARCHIVE_BYTES__\s+(\d+)/)?.[1]);
      if (!Number.isSafeInteger(byteSize) || byteSize <= 0) throw new Error('Invalid E2B workspace archive size');
      if (byteSize > maxBytes) {
        throw new Error(`E2B workspace archive exceeds max size: ${byteSize} bytes`);
      }
      const downloadUrl = await connected.downloadUrl(archivePath, {
        useSignatureExpiration: Math.ceil(timeoutMs / 1000),
      });
      return { downloadUrl, byteSize, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async importWorkspaceArchive(
    handle: CodeAgentSandboxHandle,
    archive: CodeAgentWorkspaceArchive,
    options: ImportCodeAgentWorkspaceArchiveOptions = {}
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const connected = await this.driver.connect(handle.id, { timeoutMs });
    if (!connected.commands?.run || !connected.files?.remove || !('downloadUrl' in archive)) {
      throw new Error('E2B sandbox driver handle does not support workspace archive import');
    }

    const archivePath = `/tmp/roomtalk-codex/workspace-import-${Date.now()}.tar.gz`;
    await this.ensureSecretDirectory(connected, archivePath);

    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const quotedArchive = shellQuote(archivePath);
    const command = [
      'set -eu',
      `workspace=${workspace}`,
      `archive=${quotedArchive}`,
      'export ROOMTALK_WORKSPACE="$workspace"',
      'export ROOMTALK_ARCHIVE="$archive"',
      'curl -fsS --max-filesize "${ROOMTALK_ARCHIVE_BYTES}" -o "$archive" "$ROOMTALK_ARCHIVE_URL"',
      'test "$(wc -c < "$archive")" -eq "$ROOMTALK_ARCHIVE_BYTES"',
      'mkdir -p "$workspace"',
      'python - <<\'PY\'',
      'import os',
      'import shutil',
      'import tarfile',
      'from pathlib import Path',
      '',
      'workspace = Path(os.environ["ROOMTALK_WORKSPACE"])',
      'archive = os.environ["ROOMTALK_ARCHIVE"]',
      '',
      'for entry in workspace.iterdir():',
      '    if entry.is_dir() and not entry.is_symlink():',
      '        shutil.rmtree(entry)',
      '    else:',
      '        entry.unlink()',
      '',
      'def safe_members(tar: tarfile.TarFile):',
      '    root = workspace.resolve()',
      '    for member in tar:',
      '        member_path = Path(member.name)',
      '        if member_path.is_absolute() or ".." in member_path.parts:',
      '            raise RuntimeError(f"Unsafe archive member: {member.name}")',
      '        target = (workspace / member.name).resolve()',
      '        if root != target and root not in target.parents:',
      '            raise RuntimeError(f"Archive member escapes workspace: {member.name}")',
      '        yield member',
      '',
      'with tarfile.open(archive, "r:gz") as tar:',
      '    tar.extractall(workspace, members=safe_members(tar))',
      'PY',
    ].join('\n');

    try {
      const result = await connected.commands.run(command, {
        timeoutMs,
        env: { ROOMTALK_ARCHIVE_URL: archive.downloadUrl, ROOMTALK_ARCHIVE_BYTES: String(archive.byteSize) },
      });
      const stdoutPromise = collectReadableText(result.stdout, 64 * 1024);
      const stderrPromise = collectReadableText(result.stderr, 64 * 1024);
      const completed = await result.completed;
      const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
      if (completed && completed.exitCode !== 0) {
        throw new Error(formatE2BCommandFailure('E2B workspace archive import', completed.exitCode, stdout, stderr));
      }
    } finally {
      await connected.files.remove?.(archivePath).catch(error => {
        this.options.logger?.warn('Unable to delete E2B workspace import archive', { error, sandboxId: handle.id, archivePath });
      });
    }
  }

  async beginWorkspaceCheckpoint(handle: CodeAgentSandboxHandle, checkpointId: string): Promise<void> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support workspace checkpoints');
    }
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(checkpointId)) {
      throw new Error('Workspace checkpoint id is invalid');
    }
    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const checkpointRoot = shellQuote(`/tmp/roomtalk-checkpoints/${checkpointId}`);
    const command = [
      'set -eu',
      `workspace=${workspace}`,
      `checkpoint=${checkpointRoot}`,
      'rm -rf "$checkpoint"',
      'mkdir -p "$checkpoint"',
      'git init -q --bare "$checkpoint/repo.git"',
      'cat > "$checkpoint/repo.git/info/exclude" <<\'EOF\'',
      '.git/',
      '.env',
      '.env.*',
      '*.pem',
      '*.key',
      'node_modules/',
      '.next/',
      '.nuxt/',
      'dist/',
      'build/',
      'coverage/',
      '.cache/',
      '.venv/',
      'venv/',
      'target/',
      '__pycache__/',
      'EOF',
      'export GIT_DIR="$checkpoint/repo.git"',
      'export GIT_WORK_TREE="$workspace"',
      'export GIT_INDEX_FILE="$checkpoint/index"',
      'cd "$workspace"',
      'git read-tree --empty',
      'git add -A -- .',
      'git write-tree > "$checkpoint/before-tree"',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 120_000 });
    const stdoutPromise = collectReadableText(result.stdout, 64 * 1024);
    const stderrPromise = collectReadableText(result.stderr, 64 * 1024);
    const completed = await result.completed;
    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
    if (completed && completed.exitCode !== 0) {
      throw new Error(formatE2BCommandFailure('E2B workspace checkpoint start', completed.exitCode, stdout, stderr));
    }
  }

  async finalizeWorkspaceCheckpoint(
    handle: CodeAgentSandboxHandle,
    checkpointId: string
  ): Promise<CodeAgentWorkspaceCheckpointArchive> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run || !connected.files?.read) {
      throw new Error('E2B sandbox driver handle does not support workspace checkpoint finalization');
    }
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(checkpointId)) {
      throw new Error('Workspace checkpoint id is invalid');
    }
    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const checkpointRootPath = `/tmp/roomtalk-checkpoints/${checkpointId}`;
    const checkpointRoot = shellQuote(checkpointRootPath);
    const command = [
      'set -eu',
      `workspace=${workspace}`,
      `checkpoint=${checkpointRoot}`,
      'test -s "$checkpoint/before-tree"',
      'export GIT_DIR="$checkpoint/repo.git"',
      'export GIT_WORK_TREE="$workspace"',
      'export GIT_INDEX_FILE="$checkpoint/index"',
      'cd "$workspace"',
      'git read-tree --empty',
      'git add -A -- .',
      'git write-tree > "$checkpoint/after-tree"',
      'export ROOMTALK_CHECKPOINT_ID=' + shellQuote(checkpointId),
      'export ROOMTALK_CHECKPOINT_ROOT="$checkpoint"',
      'python - <<\'PY\'',
      'import hashlib',
      'import io',
      'import json',
      'import os',
      'import subprocess',
      'import tarfile',
      'from datetime import datetime, timezone',
      'from pathlib import PurePosixPath',
      '',
      'root = os.environ["ROOMTALK_CHECKPOINT_ROOT"]',
      'checkpoint_id = os.environ["ROOMTALK_CHECKPOINT_ID"]',
      'before_tree = open(os.path.join(root, "before-tree"), encoding="utf-8").read().strip()',
      'after_tree = open(os.path.join(root, "after-tree"), encoding="utf-8").read().strip()',
      '',
      'def git(*args: str) -> bytes:',
      '    return subprocess.check_output(["git", f"--git-dir={root}/repo.git", *args])',
      '',
      'def entry(tree: str, path: str):',
      '    raw = git("ls-tree", tree, "--", path).decode("utf-8", "surrogateescape").rstrip("\\n")',
      '    if not raw:',
      '        return None',
      '    meta, _ = raw.split("\\t", 1)',
      '    mode, kind, object_id = meta.split(" ", 2)',
      '    return mode, kind, object_id',
      '',
      'def blob(object_id: str) -> bytes:',
      '    return git("cat-file", "blob", object_id)',
      '',
      'changed_raw = git("diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", "-z", before_tree, after_tree)',
      'paths = [part.decode("utf-8", "surrogateescape") for part in changed_raw.split(b"\\0") if part]',
      'files = []',
      'stored = {}',
      'total_bytes = 0',
      'max_file_bytes = 8 * 1024 * 1024',
      'max_total_bytes = 64 * 1024 * 1024',
      '',
      'for path in paths:',
      '    pure = PurePosixPath(path)',
      '    before = entry(before_tree, path)',
      '    after = entry(after_tree, path)',
      '    item = {',
      '        "path": path,',
      '        "beforeExists": before is not None,',
      '        "afterExists": after is not None,',
      '        "restorable": True,',
      '    }',
      '    if pure.is_absolute() or ".." in pure.parts:',
      '        item.update(restorable=False, reason="excluded")',
      '        files.append(item)',
      '        continue',
      '    entries = [value for value in (before, after) if value is not None]',
      '    if any(kind != "blob" or mode not in ("100644", "100755") for mode, kind, _ in entries):',
      '        item.update(restorable=False, reason="unsupported_type")',
      '        files.append(item)',
      '        continue',
      '    payloads = []',
      '    for label, value in (("before", before), ("after", after)):',
      '        if value is None:',
      '            continue',
      '        mode, _, object_id = value',
      '        body = blob(object_id)',
      '        digest = hashlib.sha256(body).hexdigest()',
      '        item[f"{label}Sha256"] = digest',
      '        item[f"{label}ByteSize"] = len(body)',
      '        item[f"{label}Mode"] = int(mode, 8)',
      '        payloads.append((label, digest, body))',
      '    logical_bytes = sum(len(body) for _, _, body in payloads)',
      '    if any(len(body) > max_file_bytes for _, _, body in payloads) or total_bytes + logical_bytes > max_total_bytes:',
      '        item.update(restorable=False, reason="too_large")',
      '        files.append(item)',
      '        continue',
      '    total_bytes += logical_bytes',
      '    for label, digest, body in payloads:',
      '        stored[f"blobs/{digest}"] = body',
      '    files.append(item)',
      '',
      'manifest = {',
      '    "schemaVersion": 1,',
      '    "checkpointId": checkpoint_id,',
      '    "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),',
      '    "files": files,',
      '    "totalArchiveBytes": total_bytes,',
      '}',
      'manifest_body = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")',
      'with open(os.path.join(root, "manifest.json"), "wb") as output:',
      '    output.write(manifest_body)',
      'with tarfile.open(os.path.join(root, "checkpoint.tar.gz"), "w:gz") as archive:',
      '    info = tarfile.TarInfo("manifest.json")',
      '    info.size = len(manifest_body)',
      '    info.mode = 0o600',
      '    archive.addfile(info, io.BytesIO(manifest_body))',
      '    for name, body in stored.items():',
      '        info = tarfile.TarInfo(name)',
      '        info.size = len(body)',
      '        info.mode = 0o600',
      '        archive.addfile(info, io.BytesIO(body))',
      'PY',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 120_000 });
    const stdoutPromise = collectReadableText(result.stdout, 64 * 1024);
    const stderrPromise = collectReadableText(result.stderr, 64 * 1024);
    const completed = await result.completed;
    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
    if (completed && completed.exitCode !== 0) {
      throw new Error(formatE2BCommandFailure('E2B workspace checkpoint finalization', completed.exitCode, stdout, stderr));
    }
    const archive = await readWorkspaceFileBytes(connected.files.read, `${checkpointRootPath}/checkpoint.tar.gz`, 80 * 1024 * 1024);
    if (archive.truncated) throw new Error('Workspace checkpoint archive is too large');
    const manifestFile = await readWorkspaceFileBytes(connected.files.read, `${checkpointRootPath}/manifest.json`, 4 * 1024 * 1024);
    if (manifestFile.truncated) throw new Error('Workspace checkpoint manifest is too large');
    const manifest = JSON.parse(manifestFile.buffer.toString('utf8')) as CodeAgentWorkspaceCheckpointManifest;
    if (manifest.schemaVersion !== 1 || manifest.checkpointId !== checkpointId || !Array.isArray(manifest.files)) {
      throw new Error('Workspace checkpoint manifest is invalid');
    }
    return { body: archive.buffer, byteSize: archive.byteSize, manifest };
  }

  async previewWorkspaceCheckpoint(
    handle: CodeAgentSandboxHandle,
    archive: CodeAgentWorkspaceCheckpointArchive,
    target: 'before' | 'after' = 'before',
  ): Promise<CodeAgentWorkspaceCheckpointPreview> {
    return this.runWorkspaceCheckpointOperation(handle, archive, [], target === 'before' ? 'preview-before' : 'preview-after');
  }

  async restoreWorkspaceCheckpoint(
    handle: CodeAgentSandboxHandle,
    archive: CodeAgentWorkspaceCheckpointArchive,
    paths: string[],
    target: 'before' | 'after'
  ): Promise<void> {
    await this.runWorkspaceCheckpointOperation(handle, archive, paths, target);
  }

  async discardWorkspaceCheckpoint(handle: CodeAgentSandboxHandle, checkpointId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(checkpointId)) return;
    const connected = await this.driver.connect(handle.id);
    await connected.files?.remove?.(`/tmp/roomtalk-checkpoints/${checkpointId}`).catch(() => undefined);
  }

  private async runWorkspaceCheckpointOperation(
    handle: CodeAgentSandboxHandle,
    archive: CodeAgentWorkspaceCheckpointArchive,
    paths: string[],
    operation: 'preview-before' | 'preview-after' | 'before' | 'after'
  ): Promise<CodeAgentWorkspaceCheckpointPreview> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run || !connected.files?.write || !connected.files?.read) {
      throw new Error('E2B sandbox driver handle does not support workspace checkpoint restore');
    }
    const operationId = `${archive.manifest.checkpointId}-${Date.now()}`;
    const rootPath = `/tmp/roomtalk-checkpoint-restore/${operationId}`;
    await connected.files.write(`${rootPath}.tar.gz`, archive.body);
    await connected.files.write(`${rootPath}.paths.json`, Buffer.from(JSON.stringify(paths), 'utf8'));
    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const command = [
      'set -eu',
      `workspace=${workspace}`,
      `archive=${shellQuote(`${rootPath}.tar.gz`)}`,
      `paths_file=${shellQuote(`${rootPath}.paths.json`)}`,
      `result_file=${shellQuote(`${rootPath}.result.json`)}`,
      `operation=${shellQuote(operation)}`,
      'export ROOMTALK_WORKSPACE="$workspace" ROOMTALK_ARCHIVE="$archive" ROOMTALK_PATHS_FILE="$paths_file" ROOMTALK_RESULT_FILE="$result_file" ROOMTALK_OPERATION="$operation"',
      'python - <<\'PY\'',
      'import hashlib',
      'import json',
      'import os',
      'import shutil',
      'import tarfile',
      'import tempfile',
      'from pathlib import Path, PurePosixPath',
      '',
      'workspace = Path(os.environ["ROOMTALK_WORKSPACE"]).resolve()',
      'selected = set(json.load(open(os.environ["ROOMTALK_PATHS_FILE"], encoding="utf-8")))',
      'operation = os.environ["ROOMTALK_OPERATION"]',
      '',
      'with tarfile.open(os.environ["ROOMTALK_ARCHIVE"], "r:gz") as archive:',
      '    manifest_member = archive.getmember("manifest.json")',
      '    manifest = json.load(archive.extractfile(manifest_member))',
      '    blobs = {}',
      '    for member in archive.getmembers():',
      '        if member.isfile() and member.name.startswith("blobs/"):',
      '            blobs[member.name.removeprefix("blobs/")] = archive.extractfile(member).read()',
      '',
      'safe = []',
      'conflicts = []',
      'unavailable = []',
      'items = {}',
      'for item in manifest.get("files", []):',
      '    path = item.get("path")',
      '    if not isinstance(path, str):',
      '        continue',
      '    items[path] = item',
      '    pure = PurePosixPath(path)',
      '    target = (workspace / path).resolve()',
      '    if pure.is_absolute() or ".." in pure.parts or (target != workspace and workspace not in target.parents) or not item.get("restorable"):',
      '        unavailable.append(path)',
      '        continue',
      '    exists = target.is_file() and not target.is_symlink()',
      '    target_label = "after" if operation in ("after", "preview-after") else "before"',
      '    compare_label = "before" if target_label == "after" else "after"',
      '    expected_exists = bool(item.get(f"{compare_label}Exists"))',
      '    current_hash = hashlib.sha256(target.read_bytes()).hexdigest() if exists else None',
      '    if exists == expected_exists and (not exists or current_hash == item.get(f"{compare_label}Sha256")):',
      '        safe.append(path)',
      '    else:',
      '        conflicts.append(path)',
      '',
      'def apply_state(path, item, label):',
      '    target = workspace / path',
      '    desired_exists = bool(item.get(f"{label}Exists"))',
      '    digest = item.get(f"{label}Sha256")',
      '    if desired_exists:',
      '        body = blobs.get(digest)',
      '        if body is None or hashlib.sha256(body).hexdigest() != digest:',
      '            raise RuntimeError(f"Checkpoint blob is missing or corrupt: {path}")',
      '        target.parent.mkdir(parents=True, exist_ok=True)',
      '        fd, temporary = tempfile.mkstemp(prefix=".roomtalk-restore-", dir=target.parent)',
      '        try:',
      '            with os.fdopen(fd, "wb") as output:',
      '                output.write(body)',
      '            os.chmod(temporary, int(item.get(f"{label}Mode") or 0o644) & 0o777)',
      '            os.replace(temporary, target)',
      '        finally:',
      '            if os.path.exists(temporary):',
      '                os.unlink(temporary)',
      '    elif target.exists() or target.is_symlink():',
      '        if target.is_dir() and not target.is_symlink():',
      '            shutil.rmtree(target)',
      '        else:',
      '            target.unlink()',
      '',
      'if operation in ("before", "after"):',
      '    for path in selected:',
      '        if path not in safe:',
      '            raise RuntimeError(f"Checkpoint path is no longer safe to restore: {path}")',
      '    applied = []',
      '    rollback_label = "before" if operation == "after" else "after"',
      '    try:',
      '        for path in sorted(selected):',
      '            apply_state(path, items[path], operation)',
      '            applied.append(path)',
      '    except Exception as restore_error:',
      '        rollback_errors = []',
      '        for path in reversed(applied):',
      '            try:',
      '                apply_state(path, items[path], rollback_label)',
      '            except Exception as rollback_error:',
      '                rollback_errors.append(f"{path}: {rollback_error}")',
      '        if rollback_errors:',
      '            raise RuntimeError(f"{restore_error}; checkpoint rollback also failed: {\'; \'.join(rollback_errors)}") from restore_error',
      '        raise',
      '',
      'json.dump({"safePaths": safe, "conflictPaths": conflicts, "unavailablePaths": unavailable}, open(os.environ["ROOMTALK_RESULT_FILE"], "w", encoding="utf-8"), ensure_ascii=False)',
      'PY',
    ].join('\n');
    try {
      const result = await connected.commands.run(command, { timeoutMs: 120_000 });
      const stdoutPromise = collectReadableText(result.stdout, 64 * 1024);
      const stderrPromise = collectReadableText(result.stderr, 64 * 1024);
      const completed = await result.completed;
      const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
      if (completed && completed.exitCode !== 0) {
        throw new Error(formatE2BCommandFailure('E2B workspace checkpoint operation', completed.exitCode, stdout, stderr));
      }
      const resultFile = await readWorkspaceFileBytes(connected.files.read, `${rootPath}.result.json`, 2 * 1024 * 1024);
      const parsed = JSON.parse(resultFile.buffer.toString('utf8')) as CodeAgentWorkspaceCheckpointPreview;
      return {
        safePaths: Array.isArray(parsed.safePaths) ? parsed.safePaths : [],
        conflictPaths: Array.isArray(parsed.conflictPaths) ? parsed.conflictPaths : [],
        unavailablePaths: Array.isArray(parsed.unavailablePaths) ? parsed.unavailablePaths : [],
      };
    } finally {
      await Promise.all([
        connected.files.remove?.(`${rootPath}.tar.gz`).catch(() => undefined),
        connected.files.remove?.(`${rootPath}.paths.json`).catch(() => undefined),
        connected.files.remove?.(`${rootPath}.result.json`).catch(() => undefined),
      ]);
    }
  }

  async resolveWorkspacePreviewTarget(
    handle: CodeAgentSandboxHandle,
    input: ResolveCodeAgentWorkspacePreviewTargetInput
  ): Promise<CodeAgentWorkspacePreviewTargetResolution> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.getHost) {
      throw new Error('E2B sandbox driver handle does not support preview port URLs');
    }
    const host = connected.getHost(input.port);
    if (!host || typeof host !== 'string') {
      throw new Error('E2B sandbox driver returned an invalid preview host');
    }
    const path = normalizePreviewPortPath(input.path);
    const requestedProtocol = input.protocol ?? 'http';
    return {
      requestedUrl: `${requestedProtocol}://localhost:${input.port}${path}`,
      resolvedUrl: resolveE2BPreviewHostUrl(host, path),
      resolutionKind: 'e2b-port-host',
    };
  }

  async listWorkspacePreviewServers(handle: CodeAgentSandboxHandle): Promise<CodeAgentWorkspacePreviewServer[]> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support command execution');
    }

    const command = [
      'set -u',
      'printf "__ROOMTALK_PREVIEW_SERVERS__\\n"',
      'if command -v ss >/dev/null 2>&1; then',
      '  ss -H -ltnp 2>/dev/null || ss -H -ltn 2>/dev/null || true',
      'elif command -v netstat >/dev/null 2>&1; then',
      '  netstat -ltnp 2>/dev/null || netstat -ltn 2>/dev/null || true',
      'else',
      '  true',
      'fi',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableText(result.stdout);
    const candidates = parseWorkspacePreviewServers(stdout);
    if (candidates.length === 0) {
      return [];
    }
    const previewablePorts = await probeWorkspacePreviewServerPorts(
      connected,
      candidates.map((server) => server.port),
    );
    return candidates.filter((server) => previewablePorts.has(server.port));
  }

  async writeWorkspaceFile(handle: CodeAgentSandboxHandle, input: WriteCodeAgentWorkspaceFileInput): Promise<CodeAgentWorkspaceEntry> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.write) {
      throw new Error('E2B sandbox driver handle does not support filesystem writes');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const relativePath = normalizeWorkspaceInputPath(input.path, workspacePrefix);
    const absolutePath = `${workspacePrefix}/${relativePath}`;
    await this.assertCanonicalWorkspaceMutationPath(
      connected,
      workspacePrefix,
      absolutePath,
      relativePath,
      false
    );
    const content = input.encoding === 'base64'
      ? Buffer.from(input.content, 'base64')
      : input.content;
    await connected.files.write(absolutePath, content);
    return {
      path: relativePath,
      name: relativePath.split('/').pop() || relativePath,
      type: 'file',
      size: Buffer.isBuffer(content) ? content.byteLength : Buffer.byteLength(content),
    };
  }

  async writeSecretFile(handle: CodeAgentSandboxHandle, input: WriteCodeAgentSandboxSecretFileInput): Promise<void> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.write) {
      throw new Error('E2B sandbox driver handle does not support secret file writes');
    }
    const secretPath = normalizeSecretFilePath(input.path);
    await this.ensureSecretDirectory(connected, secretPath);
    const content = input.encoding === 'base64'
      ? Buffer.from(input.content, 'base64')
      : input.content;
    await connected.files.write(secretPath, content);
    await this.chmodSecretFile(connected, secretPath);
  }

  async readSecretFile(
    handle: CodeAgentSandboxHandle,
    filePath: string,
    options: ReadCodeAgentSandboxSecretFileOptions = {}
  ): Promise<string> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.read) {
      throw new Error('E2B sandbox driver handle does not support secret file reads');
    }
    const secretPath = normalizeSecretFilePath(filePath);
    const maxBytes = options.maxBytes ?? 1024 * 1024;
    const { buffer, truncated, byteSize } = await readWorkspaceFileBytes(connected.files.read, secretPath, maxBytes);
    if (truncated || byteSize > maxBytes) {
      throw new Error(`Secret file is too large: ${secretPath}`);
    }
    const content = decodeUtf8(buffer);
    if (content === null) {
      throw new Error(`Secret file is not valid UTF-8: ${secretPath}`);
    }
    return content;
  }

  async deleteSecretFile(handle: CodeAgentSandboxHandle, filePath: string): Promise<void> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.remove) {
      return;
    }
    const secretPath = normalizeSecretFilePath(filePath);
    await connected.files.remove(secretPath).catch(error => {
      this.options.logger?.warn('Unable to delete E2B secret file', { error, sandboxId: handle.id, path: secretPath });
    });
  }

  async createWorkspaceDirectory(handle: CodeAgentSandboxHandle, workspacePath: string): Promise<CodeAgentWorkspaceEntry> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.makeDir) {
      throw new Error('E2B sandbox driver handle does not support directory creation');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const relativePath = normalizeWorkspaceInputPath(workspacePath, workspacePrefix);
    const absolutePath = `${workspacePrefix}/${relativePath}`;
    await this.assertCanonicalWorkspaceMutationPath(connected, workspacePrefix, absolutePath, relativePath, false);
    await connected.files.makeDir(absolutePath);
    return {
      path: relativePath,
      name: relativePath.split('/').pop() || relativePath,
      type: 'directory',
    };
  }

  async renameWorkspaceEntry(handle: CodeAgentSandboxHandle, input: RenameCodeAgentWorkspaceEntryInput): Promise<CodeAgentWorkspaceEntry> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.rename) {
      throw new Error('E2B sandbox driver handle does not support filesystem rename');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const fromPath = normalizeWorkspaceInputPath(input.fromPath, workspacePrefix);
    const toPath = normalizeWorkspaceInputPath(input.toPath, workspacePrefix);
    const absoluteFromPath = `${workspacePrefix}/${fromPath}`;
    const absoluteToPath = `${workspacePrefix}/${toPath}`;
    await this.assertCanonicalWorkspaceMutationPath(connected, workspacePrefix, absoluteFromPath, fromPath, true);
    await this.assertCanonicalWorkspaceMutationPath(connected, workspacePrefix, absoluteToPath, toPath, false);
    const result = await connected.files.rename(absoluteFromPath, absoluteToPath);
    const normalizedResult = result && typeof result === 'object' && 'path' in result
      ? normalizeWorkspaceEntry(result as E2BFileEntry, workspacePrefix)
      : null;
    return normalizedResult || {
      path: toPath,
      name: toPath.split('/').pop() || toPath,
      type: 'file',
    };
  }

  async deleteWorkspaceEntry(handle: CodeAgentSandboxHandle, workspacePath: string): Promise<void> {
    const connected = await this.driver.connect(handle.id);
    if (!connected.files?.remove) {
      throw new Error('E2B sandbox driver handle does not support filesystem deletion');
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const relativePath = normalizeWorkspaceInputPath(workspacePath, workspacePrefix);
    const absolutePath = `${workspacePrefix}/${relativePath}`;
    await this.assertCanonicalWorkspaceMutationPath(connected, workspacePrefix, absolutePath, relativePath, true);
    await connected.files.remove(absolutePath);
  }

  private async loadIgnoredWorkspacePaths(
    connected: E2BSandboxDriverHandle,
    handle: CodeAgentSandboxHandle,
    entries: readonly CodeAgentWorkspaceEntry[]
  ): Promise<ReadonlySet<string>> {
    if (!connected.commands?.run || entries.length === 0) {
      return new Set();
    }

    const workspacePrefix = handle.workspace.replace(/\/+$/, '');
    const workspace = shellQuote(handle.workspace || this.options.workspace || '/workspace');
    const command = [
      'set -u',
      `cd ${workspace}`,
      'if ! command -v git >/dev/null 2>&1; then exit 0; fi',
      'git config --global --add safe.directory "$PWD" >/dev/null 2>&1 || true',
      'if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then exit 0; fi',
      'git check-ignore --no-index -z --stdin || true',
    ].join('\n');

    try {
      const result = await connected.commands.run(command, { timeoutMs: 10_000 });
      const completion = result.completed?.then(
        exit => ({ ok: true as const, exit }),
        error => ({ ok: false as const, error })
      );
      if (!result.stdin) {
        throw new Error('E2B git ignore query does not expose stdin');
      }
      await endWritableStream(result.stdin, entries.map(entry => entry.path).join('\0') + '\0');
      const stdout = await collectReadableTextWithLimit(result.stdout, 2 * 1024 * 1024);
      const commandExit = await completion;
      if (commandExit && !commandExit.ok) {
        throw commandExit.error;
      }
      if (commandExit && commandExit.exit.exitCode !== 0) {
        return new Set();
      }
      return parseGitIgnoredWorkspacePaths(stdout.text, workspacePrefix);
    } catch (error) {
      this.options.logger?.warn('Unable to load ignored E2B workspace paths', { error, sandboxId: handle.id });
      return new Set();
    }
  }

  private async assertCanonicalWorkspaceFile(
    connected: E2BSandboxDriverHandle,
    handle: CodeAgentSandboxHandle,
    workspacePrefix: string,
    absolutePath: string,
    relativePath: string
  ): Promise<void> {
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support canonical workspace file checks');
    }

    const command = [
      'set -u',
      `workspace=${shellQuote(workspacePrefix)}`,
      `target=${shellQuote(absolutePath)}`,
      'if ! command -v realpath >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_WORKSPACE_FILE_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'root_real=$(realpath -e -- "$workspace" 2>/dev/null) || { printf "__ROOMTALK_WORKSPACE_FILE_NOT_FOUND__\\n"; exit 0; }',
      'target_real=$(realpath -e -- "$target" 2>/dev/null) || { printf "__ROOMTALK_WORKSPACE_FILE_NOT_FOUND__\\n"; exit 0; }',
      'case "$target_real" in',
      '  "$root_real"/*) ;;',
      '  *) printf "__ROOMTALK_WORKSPACE_FILE_OUTSIDE__\\n"; exit 0 ;;',
      'esac',
      'if [ ! -f "$target_real" ]; then',
      '  printf "__ROOMTALK_WORKSPACE_FILE_NOT_FILE__\\n"',
      '  exit 0',
      'fi',
      'printf "__ROOMTALK_WORKSPACE_FILE_OK__\\n"',
    ].join('\n');

    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableText(result.stdout, 4096);
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace file inspection failed with exit code ${completed.exitCode}`);
    }

    if (stdout.includes('__ROOMTALK_WORKSPACE_FILE_OK__')) {
      return;
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_FILE_OUTSIDE__')) {
      throw new Error(`Workspace file path resolves outside workspace root: ${relativePath}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_FILE_NOT_FILE__')) {
      throw new Error(`Workspace path is not a file: ${relativePath}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_FILE_NOT_FOUND__')) {
      throw new Error(`Workspace file was not found: ${relativePath}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_FILE_UNAVAILABLE__')) {
      throw new Error('E2B sandbox does not support canonical workspace file checks');
    }

    this.options.logger?.warn('Unexpected E2B workspace file inspection output', {
      sandboxId: handle.id,
      relativePath,
      stdout,
    });
    throw new Error(`Unable to inspect workspace file path: ${relativePath}`);
  }

  private async assertCanonicalWorkspaceMutationPath(
    connected: E2BSandboxDriverHandle,
    workspacePrefix: string,
    absolutePath: string,
    relativePath: string,
    requireExisting: boolean
  ): Promise<void> {
    if (!connected.commands?.run) {
      throw new Error('E2B sandbox driver handle does not support canonical workspace mutation checks');
    }
    const command = [
      'set -u',
      `workspace=${shellQuote(workspacePrefix)}`,
      `target=${shellQuote(absolutePath)}`,
      `require_existing=${requireExisting ? '1' : '0'}`,
      'if ! command -v realpath >/dev/null 2>&1; then',
      '  printf "__ROOMTALK_WORKSPACE_MUTATION_UNAVAILABLE__\\n"',
      '  exit 0',
      'fi',
      'root_real=$(realpath -e -- "$workspace" 2>/dev/null) || { printf "__ROOMTALK_WORKSPACE_MUTATION_UNAVAILABLE__\\n"; exit 0; }',
      'probe="$target"',
      'if [ "$require_existing" = "1" ]; then',
      '  probe_real=$(realpath -e -- "$probe" 2>/dev/null) || { printf "__ROOMTALK_WORKSPACE_MUTATION_NOT_FOUND__\\n"; exit 0; }',
      'else',
      '  while [ ! -e "$probe" ] && [ ! -L "$probe" ]; do',
      '    parent=$(dirname -- "$probe")',
      '    [ "$parent" != "$probe" ] || { printf "__ROOMTALK_WORKSPACE_MUTATION_OUTSIDE__\\n"; exit 0; }',
      '    probe="$parent"',
      '  done',
      '  probe_real=$(realpath -e -- "$probe" 2>/dev/null) || { printf "__ROOMTALK_WORKSPACE_MUTATION_NOT_FOUND__\\n"; exit 0; }',
      'fi',
      'case "$probe_real" in',
      '  "$root_real"|"$root_real"/*) ;;',
      '  *) printf "__ROOMTALK_WORKSPACE_MUTATION_OUTSIDE__\\n"; exit 0 ;;',
      'esac',
      'printf "__ROOMTALK_WORKSPACE_MUTATION_OK__\\n"',
    ].join('\n');
    const result = await connected.commands.run(command, { timeoutMs: 10_000 });
    const stdout = await collectReadableText(result.stdout, 4096);
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B workspace mutation inspection failed with exit code ${completed.exitCode}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_MUTATION_OK__')) return;
    if (stdout.includes('__ROOMTALK_WORKSPACE_MUTATION_OUTSIDE__')) {
      throw new Error(`Workspace mutation path resolves outside workspace root: ${relativePath}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_MUTATION_NOT_FOUND__')) {
      throw new Error(`Workspace mutation path was not found: ${relativePath}`);
    }
    if (stdout.includes('__ROOMTALK_WORKSPACE_MUTATION_UNAVAILABLE__')) {
      throw new Error('E2B sandbox does not support canonical workspace mutation checks');
    }
    throw new Error(`Unable to inspect workspace mutation path: ${relativePath}`);
  }

  async destroy(sandboxId: string): Promise<void> {
    const handle = await this.driver.connect(sandboxId);
    if (!handle.kill) {
      throw new Error('E2B sandbox driver handle does not support kill');
    }
    await handle.kill();
  }

  private async ensureSecretDirectory(connected: E2BSandboxDriverHandle, filePath: string): Promise<void> {
    const directory = filePath.slice(0, filePath.lastIndexOf('/')) || CODEX_SECRET_ROOT;
    if (connected.commands?.run) {
      const result = await connected.commands.run([
        'set -eu',
        `mkdir -p ${shellQuote(directory)}`,
        `chmod 700 ${shellQuote(CODEX_SECRET_ROOT)} ${shellQuote(directory)}`,
      ].join('\n'), { timeoutMs: 10_000 });
      const completed = await result.completed;
      if (completed && completed.exitCode !== 0) {
        throw new Error(`E2B secret directory setup failed with exit code ${completed.exitCode}`);
      }
      return;
    }
    if (connected.files?.makeDir) {
      await connected.files.makeDir(directory);
    }
  }

  private async chmodSecretFile(connected: E2BSandboxDriverHandle, filePath: string): Promise<void> {
    if (!connected.commands?.run) {
      return;
    }
    const result = await connected.commands.run(`chmod 600 ${shellQuote(filePath)}`, { timeoutMs: 10_000 });
    const completed = await result.completed;
    if (completed && completed.exitCode !== 0) {
      throw new Error(`E2B secret file chmod failed with exit code ${completed.exitCode}`);
    }
  }

  async countActiveSandboxes(): Promise<number | undefined> {
    const sandboxes = await this.listActiveSandboxes();
    return sandboxes?.length;
  }

  async countActiveSandboxesForUser(creatorId: string): Promise<number | undefined> {
    const sandboxes = await this.listActiveSandboxes({ metadata: { creatorId } });
    return sandboxes?.length;
  }

  private async listActiveSandboxes(input?: { metadata?: Record<string, string> }): Promise<E2BListedSandbox[] | undefined> {
    try {
      return await this.driver.list?.(input);
    } catch (error) {
      this.options.logger?.warn('Unable to count active E2B sandboxes', {
        error,
        metadata: input?.metadata,
      });
      return undefined;
    }
  }
}

const portHostTemplateEnv = (handle: E2BSandboxDriverHandle): Record<string, string> => {
  if (!handle.getHost) {
    return {};
  }
  const placeholderPort = 45999;
  const host = handle.getHost(placeholderPort);
  if (!host || !host.includes(String(placeholderPort))) {
    return {};
  }
  const normalizedHost = host.trim().replace(/\.$/, '');
  const firstDot = normalizedHost.indexOf('.');
  return {
    ROOMTALK_E2B_PORT_HOST_TEMPLATE: normalizedHost.replace(String(placeholderPort), '{port}'),
    ...(firstDot > 0 ? {
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: normalizedHost.slice(firstDot),
    } : {}),
  };
};

const workspaceProcessEnv = (
  handle: E2BSandboxDriverHandle,
  env: Record<string, string> = {}
): Record<string, string> => {
  const hostEnv = portHostTemplateEnv(handle);
  return {
    ...env,
    ...hostEnv,
    ...('__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS' in env ? {
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS,
    } : {}),
  };
};

const CODEX_SECRET_ROOT = '/tmp/roomtalk-codex';

const normalizeSecretFilePath = (value: string): string => {
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!normalized.startsWith(`${CODEX_SECRET_ROOT}/`)) {
    throw new Error(`Secret file path must stay under ${CODEX_SECRET_ROOT}`);
  }
  const parts = normalized.slice(CODEX_SECRET_ROOT.length + 1).split('/').filter(Boolean);
  if (parts.length === 0 || parts.some(part => part === '.' || part === '..')) {
    throw new Error('Secret file path is invalid');
  }
  return `${CODEX_SECRET_ROOT}/${parts.join('/')}`;
};

const normalizePreviewPortPath = (value: string | undefined): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return '/';
  }
  if (trimmed.startsWith('?') || trimmed.startsWith('#')) {
    return `/${trimmed}`;
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeadingSlash.replace(/^\/{2,}/, '/');
};

const resolveE2BPreviewHostUrl = (host: string, path: string): string => {
  const trimmedHost = host.trim();
  const baseUrl = /^https?:\/\//i.test(trimmedHost)
    ? trimmedHost
    : `https://${trimmedHost}`;
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
};

const parseWorkspacePreviewServers = (stdout: string): CodeAgentWorkspacePreviewServer[] => {
  const marker = '__ROOMTALK_PREVIEW_SERVERS__';
  const body = stdout.includes(marker) ? stdout.slice(stdout.indexOf(marker) + marker.length) : stdout;
  const servers = new Map<number, CodeAgentWorkspacePreviewServer>();
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^Proto\b/i.test(trimmed)) {
      continue;
    }
    const address = parseListeningAddress(trimmed);
    if (!address) {
      continue;
    }
    const process = parseListeningProcess(trimmed);
    const existing = servers.get(address.port);
    servers.set(address.port, {
      host: existing?.host || 'localhost',
      port: address.port,
      url: `http://localhost:${address.port}/`,
      processName: process.processName ?? existing?.processName ?? null,
      pid: process.pid ?? existing?.pid ?? null,
    });
  }
  return [...servers.values()].sort((a, b) => a.port - b.port);
};

const probeWorkspacePreviewServerPorts = async (
  handle: E2BSandboxDriverHandle,
  ports: readonly number[],
): Promise<Set<number>> => {
  if (!handle.commands?.run || ports.length === 0) {
    return new Set();
  }
  const uniquePorts = [...new Set(ports)]
    .filter((port) => Number.isInteger(port) && port > 0 && port < 65536)
    .slice(0, 32);
  if (uniquePorts.length === 0) {
    return new Set();
  }
  const command = [
    'set -u',
    'printf "__ROOMTALK_PREVIEW_SERVER_PROBE__\\n"',
    `ports=${shellQuote(uniquePorts.join(' '))}`,
    'if command -v curl >/dev/null 2>&1; then',
    '  for port in $ports; do',
    '    code="$(curl --max-time 1 --silent --output /dev/null --write-out "%{http_code}" "http://127.0.0.1:${port}/" 2>/dev/null || true)"',
    '    case "$code" in',
    '      [1-5][0-9][0-9]) printf "%s\\t%s\\n" "$port" "$code" ;;',
    '    esac',
    '  done',
    'elif command -v python3 >/dev/null 2>&1; then',
    '  python3 - "$ports" <<\'PY\'',
    'import http.client',
    'import socket',
    'import sys',
    'for raw_port in sys.argv[1].split():',
    '    try:',
    '        port = int(raw_port)',
    '        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)',
    '        conn.request("GET", "/")',
    '        response = conn.getresponse()',
    '        print(f"{port}\\t{response.status}")',
    '        conn.close()',
    '    except (OSError, ValueError, http.client.HTTPException, socket.timeout):',
    '        pass',
    'PY',
    'fi',
  ].join('\n');
  const result = await handle.commands.run(command, { timeoutMs: 10_000 });
  const stdout = await collectReadableText(result.stdout);
  return parseWorkspacePreviewServerProbePorts(stdout);
};

const parseWorkspacePreviewServerProbePorts = (stdout: string): Set<number> => {
  const marker = '__ROOMTALK_PREVIEW_SERVER_PROBE__';
  const body = stdout.includes(marker) ? stdout.slice(stdout.indexOf(marker) + marker.length) : stdout;
  const ports = new Set<number>();
  for (const line of body.split(/\r?\n/)) {
    const [rawPort, rawStatus] = line.trim().split(/\s+/, 2);
    const port = Number.parseInt(rawPort || '', 10);
    const status = Number.parseInt(rawStatus || '', 10);
    if (
      Number.isInteger(port)
      && port > 0
      && port < 65536
      && Number.isInteger(status)
      && status >= 100
      && status < 600
    ) {
      ports.add(port);
    }
  }
  return ports;
};

const parseListeningAddress = (line: string): { port: number } | null => {
  for (const token of line.split(/\s+/)) {
    const parsed = parseListeningAddressToken(token);
    if (parsed) {
      return parsed;
    }
  }
  return null;
};

const parseListeningAddressToken = (token: string): { port: number } | null => {
  const cleaned = token.trim().replace(/,$/, '');
  const bracketed = cleaned.match(/^\[([^\]]+)\]:(\d{1,5})$/);
  const generic = bracketed ? null : cleaned.match(/^(.*):(\d{1,5})$/);
  const host = bracketed ? bracketed[1] : generic?.[1];
  const rawPort = bracketed ? bracketed[2] : generic?.[2];
  if (!host || !rawPort) {
    return null;
  }
  const normalizedHost = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (normalizedHost === '127.0.0.11') {
    return null;
  }
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
    return null;
  }
  return { port };
};

const parseListeningProcess = (line: string): { processName: string | null; pid: number | null } => {
  const ssProcess = line.match(/\("([^"]+)".*?pid=(\d+)/);
  if (ssProcess) {
    return {
      processName: ssProcess[1] || null,
      pid: Number.parseInt(ssProcess[2], 10) || null,
    };
  }
  const netstatProcess = line.match(/\b(\d+)\/([^\s/]+)\b/);
  if (netstatProcess) {
    return {
      processName: netstatProcess[2] === '-' ? null : netstatProcess[2],
      pid: Number.parseInt(netstatProcess[1], 10) || null,
    };
  }
  return { processName: null, pid: null };
};

const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

const collectReadableText = async (stream: Readable | undefined, maxBytes = 256 * 1024): Promise<string> => {
  const result = await collectReadableTextWithLimit(stream, maxBytes);
  return result.text;
};

const formatE2BCommandFailure = (action: string, exitCode: number | null | undefined, stdout: string, stderr: string): string => {
  const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n').slice(0, 4096);
  return `${action} failed with exit code ${exitCode ?? 'unknown'}${details ? `: ${details}` : ''}`;
};

const collectReadableTextWithLimit = async (
  stream: Readable | undefined,
  maxBytes: number
): Promise<{ text: string; byteSize: number; truncated: boolean }> => {
  if (!stream) {
    return { text: '', byteSize: 0, truncated: false };
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let byteSize = 0;
    let truncated = false;
    let settled = false;

    const settle = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({
        text: Buffer.concat(chunks).toString('utf8'),
        byteSize,
        truncated,
      });
    };

    stream.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      byteSize += buffer.byteLength;
      if (truncated) {
        return;
      }
      const currentBytes = chunks.reduce((total, item) => total + item.byteLength, 0);
      const remainingBytes = maxBytes - currentBytes;
      if (remainingBytes <= 0) {
        truncated = true;
        return;
      }
      if (buffer.byteLength > remainingBytes) {
        chunks.push(buffer.subarray(0, remainingBytes));
        truncated = true;
        return;
      }
      chunks.push(buffer);
    });
    stream.on('end', settle);
    stream.on('close', settle);
    stream.on('error', reject);
  });
};

const parseWorkspaceChanges = (stdout: string): CodeAgentWorkspaceChanges => {
  if (!stdout || stdout.includes('__ROOMTALK_CHANGES_UNAVAILABLE__')) {
    return {
      available: false,
      changedFiles: [],
      changedFileStats: [],
      diffSummary: null,
    };
  }

  const statusOutput = sectionBetweenRaw(stdout, '__ROOMTALK_STATUS__', '__ROOMTALK_NUMSTAT__');
  const numstatOutput = sectionAfter(stdout, '__ROOMTALK_NUMSTAT__');
  const changedFiles = parseGitStatusFiles(statusOutput);
  const diffStats = parseGitNumstat(numstatOutput);
  const fileStatMap = new Map(diffStats.files.map((file) => [file.path, file]));
  const changedFileStats = changedFiles.map((path) => {
    const stat = fileStatMap.get(path);
    return {
      path,
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
    };
  });

  return {
    available: true,
    changedFiles,
    changedFileStats,
    diffSummary: {
      files: changedFiles.length,
      additions: diffStats.additions,
      deletions: diffStats.deletions,
    },
  };
};

const parseWorkspaceDiff = (stdout: string, truncated: boolean, stdoutByteSize: number): CodeAgentWorkspaceDiff => {
  if (!stdout || stdout.includes('__ROOMTALK_DIFF_UNAVAILABLE__')) {
    return {
      available: false,
      patch: '',
      byteSize: 0,
      truncated: false,
    };
  }

  const patch = sectionAfterRaw(stdout, '__ROOMTALK_DIFF__');
  const hasDiffMetadata = stdout.includes('__ROOMTALK_HEAD_REF__') && stdout.includes('__ROOMTALK_BASE_REF__');
  const headRef = hasDiffMetadata
    ? sectionBetween(stdout, '__ROOMTALK_HEAD_REF__', '__ROOMTALK_BASE_REF__').trim()
    : '';
  const baseRef = hasDiffMetadata
    ? sectionBetween(stdout, '__ROOMTALK_BASE_REF__', '__ROOMTALK_DIFF__').trim()
    : '';
  return {
    available: true,
    patch,
    byteSize: truncated ? stdoutByteSize : Buffer.byteLength(patch, 'utf8'),
    truncated,
    ...(headRef ? { headRef } : {}),
    ...(baseRef ? { baseRef } : {}),
  };
};

const parseWorkspaceRefs = (stdout: string): CodeAgentWorkspaceRefs => {
  if (!stdout || stdout.includes('__ROOMTALK_REFS_UNAVAILABLE__')) {
    return {
      available: false,
      refs: [],
    };
  }

  const hasDefaultRefMarker = stdout.includes('__ROOMTALK_DEFAULT_REF__');
  const headRef = sectionBetween(
    stdout,
    '__ROOMTALK_HEAD_REF__',
    hasDefaultRefMarker ? '__ROOMTALK_DEFAULT_REF__' : '__ROOMTALK_REFS__',
  ).trim();
  const defaultBranch = hasDefaultRefMarker
    ? sectionBetween(stdout, '__ROOMTALK_DEFAULT_REF__', '__ROOMTALK_REFS__').trim()
    : '';
  const refs = sectionAfter(stdout, '__ROOMTALK_REFS__')
    .split(/\r?\n/)
    .flatMap((line): ParsedWorkspaceRef[] => {
      const [shortName, fullName, lastCommitValue] = line.split('\t');
      const name = shortName?.trim();
      const refName = fullName?.trim();
      if (!name || !refName) {
        return [];
      }
      const lastCommit = parseRefLastCommit(lastCommitValue);
      if (refName.startsWith('refs/remotes/')) {
        if (name.endsWith('/HEAD')) {
          return [];
        }
        const remoteName = name.split('/', 1)[0];
        return [{
          name,
          kind: 'remote',
          ...(remoteName ? { remoteName } : {}),
          current: false,
          isDefault: false,
          lastCommit,
        }];
      }
      if (refName.startsWith('refs/heads/')) {
        return [{
          name,
          kind: 'local',
          current: name === headRef,
          isDefault: name === defaultBranch,
          lastCommit,
        }];
      }
      return [];
    });

  return {
    available: true,
    refs: refs.sort(compareWorkspaceRefs).map(stripParsedWorkspaceRef),
    ...(headRef ? { headRef } : {}),
  };
};

const filterWorkspaceRefs = (
  value: CodeAgentWorkspaceRefs,
  options: ListCodeAgentWorkspaceRefsOptions,
): CodeAgentWorkspaceRefs => {
  if (!value.available) {
    return value;
  }
  const query = options.query?.trim().toLowerCase() || '';
  const maxRefs = Math.max(0, options.maxRefs ?? 200);
  const refs = value.refs
    .filter((ref) => (
      !query ||
      ref.name.toLowerCase().includes(query) ||
      ref.remoteName?.toLowerCase().includes(query) === true
    ))
    .slice(0, maxRefs);

  return {
    ...value,
    refs,
  };
};

type ParsedWorkspaceRef = CodeAgentWorkspaceRef & {
  current: boolean;
  isDefault: boolean;
  lastCommit: number;
};

const parseRefLastCommit = (value: string | undefined): number => {
  const timestamp = Number.parseInt(value?.trim() || '', 10);
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
};

const stripParsedWorkspaceRef = (ref: ParsedWorkspaceRef): CodeAgentWorkspaceRef => ({
  name: ref.name,
  kind: ref.kind,
  ...(ref.remoteName ? { remoteName: ref.remoteName } : {}),
});

const compareWorkspaceRefs = (left: ParsedWorkspaceRef, right: ParsedWorkspaceRef): number => {
  if (left.kind !== right.kind) {
    return left.kind === 'local' ? -1 : 1;
  }
  if (left.kind === 'local') {
    const leftPriority = left.current ? 0 : left.isDefault ? 1 : 2;
    const rightPriority = right.current ? 0 : right.isDefault ? 1 : 2;
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }
  }
  if (left.lastCommit !== right.lastCommit) {
    return right.lastCommit - left.lastCommit;
  }
  return left.name.localeCompare(right.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
};

const sectionBetween = (value: string, startMarker: string, endMarker: string): string => {
  const start = value.indexOf(startMarker);
  if (start < 0) {
    return '';
  }
  const contentStart = start + startMarker.length;
  const end = value.indexOf(endMarker, contentStart);
  return (end < 0 ? value.slice(contentStart) : value.slice(contentStart, end)).trim();
};

const sectionBetweenRaw = (value: string, startMarker: string, endMarker: string): string => {
  const start = value.indexOf(startMarker);
  if (start < 0) {
    return '';
  }
  const contentStart = start + startMarker.length;
  const end = value.indexOf(endMarker, contentStart);
  const raw = end < 0 ? value.slice(contentStart) : value.slice(contentStart, end);
  return raw.startsWith('\r\n') ? raw.slice(2) : raw.startsWith('\n') ? raw.slice(1) : raw;
};

const sectionAfter = (value: string, marker: string): string => {
  const start = value.indexOf(marker);
  return start < 0 ? '' : value.slice(start + marker.length).trim();
};

const sectionAfterRaw = (value: string, marker: string): string => {
  const start = value.indexOf(marker);
  if (start < 0) {
    return '';
  }
  const rest = value.slice(start + marker.length);
  return rest.startsWith('\r\n') ? rest.slice(2) : rest.startsWith('\n') ? rest.slice(1) : rest;
};

const parseGitStatusFiles = (statusOutput: string): string[] => {
  const files = new Set<string>();
  if (statusOutput.includes('\0')) {
    const records = statusOutput.split('\0');
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (!record || record.length < 4 || record[2] !== ' ') {
        continue;
      }
      const status = record.slice(0, 2);
      if (!/^[ MADRCU?!]{2}$/.test(status)) {
        continue;
      }
      const rawPath = record.slice(3);
      if (rawPath) {
        files.add(rawPath);
      }
      if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
        index += 1;
      }
    }
    return [...files].sort((left, right) => left.localeCompare(right, undefined, {
      numeric: true,
      sensitivity: 'base',
    }));
  }

  for (const line of statusOutput.split(/\r?\n/)) {
    const match = /^[ MADRCU?!]{1,2}\s+(.+)$/.exec(line);
    if (!match) {
      continue;
    }
    const rawPath = match[1].trim();
    if (!rawPath) {
      continue;
    }
    const renamedPath = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop() || rawPath : rawPath;
    files.add(unquoteGitPath(renamedPath));
  }
  return [...files].sort((left, right) => left.localeCompare(right, undefined, {
    numeric: true,
    sensitivity: 'base',
  }));
};

const parseGitNumstat = (numstatOutput: string): {
  additions: number;
  deletions: number;
  files: Array<{ path: string; additions: number; deletions: number }>;
} => {
  let additions = 0;
  let deletions = 0;
  const fileStats = new Map<string, { path: string; additions: number; deletions: number }>();
  for (const line of numstatOutput.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const [added, deleted, ...pathParts] = line.split('\t');
    const rawPath = pathParts.length > 1
      ? (pathParts.at(-1) || '').trim()
      : pathParts.join('\t').trim();
    if (!rawPath) {
      continue;
    }
    const addedCount = Number.parseInt(added || '', 10);
    const deletedCount = Number.parseInt(deleted || '', 10);
    const fileAdditions = Number.isFinite(addedCount) ? addedCount : 0;
    const fileDeletions = Number.isFinite(deletedCount) ? deletedCount : 0;
    const renameArrowIndex = rawPath.indexOf(' => ');
    const normalizedPath = renameArrowIndex >= 0
      ? rawPath.slice(renameArrowIndex + ' => '.length).trim()
      : rawPath;
    const path = normalizedPath || rawPath;
    additions += fileAdditions;
    deletions += fileDeletions;
    const existing = fileStats.get(path) || { path, additions: 0, deletions: 0 };
    existing.additions += fileAdditions;
    existing.deletions += fileDeletions;
    fileStats.set(path, existing);
  }
  return {
    additions,
    deletions,
    files: [...fileStats.values()].sort((left, right) => left.path.localeCompare(right.path, undefined, {
      numeric: true,
      sensitivity: 'base',
    })),
  };
};

const unquoteGitPath = (path: string): string => path
  .replace(/^"|"$/g, '')
  .replace(/\\"/g, '"')
  .replace(/\\\\/g, '\\');

const normalizeWorkspaceEntry = (entry: E2BFileEntry, workspacePrefix: string): CodeAgentWorkspaceEntry | null => {
  const entryPath = normalizeWorkspaceEntryPath(entry.path, workspacePrefix);
  if (!entryPath) {
    return null;
  }

  const entryType = normalizeEntryType(entry.type);
  return {
    path: entryPath,
    name: entry.name || entryPath.split('/').pop() || entryPath,
    type: entryType,
    ...(typeof entry.size === 'number' && entryType === 'file' ? { size: entry.size } : {}),
    ...(normalizeEntryDate(entry.updatedAt || entry.modifiedAt) ? { updatedAt: normalizeEntryDate(entry.updatedAt || entry.modifiedAt) } : {}),
  };
};

const normalizeWorkspaceEntryPath = (entryPath: string, workspacePrefix: string): string | null => {
  const normalized = entryPath.trim().replace(/\\/g, '/');
  if (!normalized || normalized === workspacePrefix) {
    return null;
  }
  const relative = normalized.startsWith(`${workspacePrefix}/`)
    ? normalized.slice(workspacePrefix.length + 1)
    : normalized.replace(/^\/+/, '');
  const parts = relative.split('/').filter(part => part && part !== '.' && part !== '..');
  return parts.length > 0 ? parts.join('/') : null;
};

const normalizeEntryType = (type: string | undefined): CodeAgentWorkspaceEntry['type'] => {
  const normalized = (type || 'file').toLowerCase();
  return normalized === 'dir' || normalized === 'directory' || normalized === 'folder' ? 'directory' : 'file';
};

const normalizeEntryDate = (value: string | Date | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const T3_WORKSPACE_INDEX_EXCLUDED_SEGMENTS = new Set(['.git', 'node_modules', '.convex']);

const isT3WorkspaceIndexNoise = (entryPath: string): boolean => (
  entryPath.split('/').some(part => T3_WORKSPACE_INDEX_EXCLUDED_SEGMENTS.has(part))
);

const isGitIgnoredWorkspaceEntry = (entryPath: string, ignoredPaths: ReadonlySet<string>): boolean => {
  if (ignoredPaths.size === 0) {
    return false;
  }
  const parts = entryPath.split('/').filter(Boolean);
  for (let index = 1; index <= parts.length; index += 1) {
    if (ignoredPaths.has(parts.slice(0, index).join('/'))) {
      return true;
    }
  }
  return false;
};

const workspaceAncestorDirectories = (entryPath: string): CodeAgentWorkspaceEntry[] => {
  const parts = entryPath.split('/').filter(Boolean);
  const ancestors: CodeAgentWorkspaceEntry[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    const path = parts.slice(0, index).join('/');
    if (!isT3WorkspaceIndexNoise(path)) {
      ancestors.push({
        path,
        name: parts[index - 1],
        type: 'directory',
      });
    }
  }
  return ancestors;
};

const normalizeRawWorkspaceEntries = (
  entries: readonly E2BFileEntry[],
  workspacePrefix: string,
): CodeAgentWorkspaceEntry[] => {
  return entries
    .map(entry => normalizeWorkspaceEntry(entry, workspacePrefix))
    .filter((entry): entry is CodeAgentWorkspaceEntry => Boolean(entry));
};

const prepareWorkspaceEntries = (
  entries: readonly CodeAgentWorkspaceEntry[],
  maxEntries?: number,
  ignoredPaths: ReadonlySet<string> = new Set()
): CodeAgentWorkspaceEntry[] => {
  const uniqueEntries = new Map<string, CodeAgentWorkspaceEntry>();
  for (const entry of entries) {
    if (isT3WorkspaceIndexNoise(entry.path) || isGitIgnoredWorkspaceEntry(entry.path, ignoredPaths)) {
      continue;
    }
    for (const ancestor of workspaceAncestorDirectories(entry.path)) {
      if (!uniqueEntries.has(ancestor.path)) {
        uniqueEntries.set(ancestor.path, ancestor);
      }
    }
    uniqueEntries.set(entry.path, entry);
  }

  const sorted = Array.from(uniqueEntries.values()).sort(compareWorkspaceEntries);
  return maxEntries === undefined ? sorted : sorted.slice(0, maxEntries);
};

const parseGitIgnoredWorkspacePaths = (stdout: string, workspacePrefix: string): ReadonlySet<string> => {
  const paths = new Set<string>();
  for (const rawPath of stdout.split('\0')) {
    const path = normalizeWorkspaceEntryPath(rawPath, workspacePrefix);
    if (path && !isT3WorkspaceIndexNoise(path)) {
      paths.add(path);
    }
  }
  return paths;
};

const endWritableStream = (stream: Writable, data: string | Uint8Array): Promise<void> => (
  new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      stream.removeListener('error', onError);
    };
    const finish = (error?: Error | null) => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        setImmediate(cleanup);
        reject(error);
      } else {
        cleanup();
        resolve();
      }
    };
    const onError = (error: Error) => finish(error);
    stream.once('error', onError);
    try {
      stream.end(data, finish);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  })
);

const normalizeWorkspaceInputPath = (value: string, workspacePrefix: string): string => {
  const normalizedValue = value.trim().replace(/\\/g, '/');
  const normalized = normalizedValue.startsWith(`${workspacePrefix}/`)
    ? normalizedValue.slice(workspacePrefix.length + 1)
    : normalizedValue.replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (!normalized || parts.some(part => part === '.' || part === '..')) {
    throw new Error('Workspace file path is invalid');
  }
  return parts.join('/');
};

const readWorkspaceFileBytes = async (
  read: NonNullable<NonNullable<E2BSandboxDriverHandle['files']>['read']>,
  absolutePath: string,
  maxBytes: number
): Promise<{ buffer: Buffer; truncated: boolean; byteSize: number }> => {
  const raw = await read(absolutePath, { format: 'stream' }).catch(() => read(absolutePath, { format: 'bytes' }));
  if (isReadableStream(raw)) {
    return readLimitedStream(raw, maxBytes);
  }

  const buffer = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw);
  const truncated = buffer.byteLength > maxBytes;
  return {
    buffer: truncated ? buffer.subarray(0, maxBytes) : buffer,
    truncated,
    byteSize: buffer.byteLength,
  };
};

const isReadableStream = (value: unknown): value is ReadableStream<Uint8Array> => (
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as { getReader?: unknown }).getReader === 'function'
);

const readLimitedStream = async (
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<{ buffer: Buffer; truncated: boolean; byteSize: number }> => {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let byteSize = 0;
  let truncated = false;

  try {
    while (byteSize <= maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = Buffer.from(value);
      byteSize += chunk.byteLength;
      chunks.push(chunk);
      if (byteSize > maxBytes) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const buffer = Buffer.concat(chunks);
  return {
    buffer: truncated ? buffer.subarray(0, maxBytes) : buffer,
    truncated,
    byteSize,
  };
};

const decodeUtf8 = (buffer: Buffer): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
};

const compareWorkspaceEntries = (a: CodeAgentWorkspaceEntry, b: CodeAgentWorkspaceEntry) => {
  if (a.type !== b.type) {
    return a.type === 'directory' ? -1 : 1;
  }
  return a.path.localeCompare(b.path);
};
