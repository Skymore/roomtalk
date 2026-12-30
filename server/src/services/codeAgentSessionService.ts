import { v4 as uuidv4 } from 'uuid';
import { Logger } from '../logger';
import { AIStreamOwnership, CodeAgentCheckpointBoundary, CodeAgentCheckpointRestorePlan, CodeAgentCheckpointRestoreStep, CodeAgentMessageMutationResult, CodeAgentTurnClaim, CodeAgentTurnTerminalResult, CodeAgentWorkspaceCheckpointRecord, MessageUpdateResult, PersonalAgentHistoryReplacement, RoomStore } from '../repositories/store';
import { AICost, AIModelOption, CodeAgentBackend, CodeAgentQueuedInput, CodeAgentQueueState, Message, Room, RoomAgentTurn, RoomAgentTurnPhase, RoomAICostTotal, RoomMemberRole } from '../types';
import { calculateAICost, getMessageAIModel } from './aiModels';
import { MAX_CONTEXT_MESSAGES, MAX_CONTEXT_TOKENS, normalizeAIContextMessageLimit, selectAIHistory } from './aiHistory';
import { CodeAgentSandboxLifecycleService, EnsureCodeAgentSandboxResult } from './codeAgentSandboxLifecycle';
import { CodeAgentSandboxHandle, CodeAgentSandboxService, CodeAgentRunnerProcess, CodeAgentWorkspaceCheckpointArchive } from './codeAgentSandboxService';
import { mapCodeAgentRunnerEvent } from './codeAgentEventMapper';
import { CodeAgentRunner } from './codeAgentRunner';
import { CodeAgentDaemonProcessRegistry } from './codeAgentDaemonRegistry';
import {
  CODE_AGENT_RUNNER_SCHEMA_VERSION,
  CodeAgentRunnerApprovalDecision,
  CodeAgentRunnerControlRequest,
  CodeAgentRunnerEvent,
  CodeAgentRunnerJsonlParser,
  CodeAgentRunnerModelStepEvent,
  CodeAgentRunnerMode,
  CodeAgentRunnerRunRequest,
  CodeAgentRunnerThreadListRequest,
  CodeAgentRunnerThreadListResultEvent,
  CodeAgentRunnerThreadForkRequest,
  CodeAgentRunnerThreadForkResultEvent,
  CodeAgentRunnerThreadReadRequest,
  CodeAgentRunnerThreadReadResultEvent,
} from './codeAgentRunnerProtocol';
import {
  CodeAgentRunnerClientKind,
  DEFAULT_CODEX_APP_SERVER_RUNNER_COMMAND,
  DEFAULT_CODEX_CLI_RUNNER_COMMAND,
  DEFAULT_CODE_AGENT_DAEMON_COMMAND,
  DEFAULT_CODE_AGENT_RUNNER_COMMAND,
  DEFAULT_HERMES_AGENT_RUNNER_COMMAND,
  DEFAULT_OPENCODE_RUNNER_COMMAND,
} from './codeAgentRuntimeConfig';
import { createAIPlaceholderMessage, isDeliveredAgentMessage } from './messageDomain';
import { getAIStreamFence, stripAIStreamRecoveryMetadata, withAIStreamRecoveryMetadata } from './aiStreamRecovery';
import { CodeAgentModelGateway } from './codeAgentModelGateway';
import type { MediaObjectStorage } from './mediaObjectStorage';
import { buildCodeAgentPriorMessages } from './codeAgentTranscript';
import { MAX_TURN_IMAGE_BYTES, TURN_IMAGE_MIME_TYPES } from './codeAgentTurnImages';
import { PublishedStaticSiteService } from './publishedStaticSite';
import { CODE_AGENT_ROOM_CONTEXT_API_PREFIX, CodeAgentRoomContextService } from './codeAgentRoomContext';
import { ObservabilityEventInput, ObservabilityEventRecorder } from './observabilityEvents';
import { canUseCodeAgentRoom, CODE_AGENT_ACCESS_DENIED_MESSAGE } from './codeAgentRoomAccess';
import { CODE_AGENT_CODEX_AUTH_API_PREFIX, CodexConnectionError, CodexConnectionService } from './codexConnection';
import { GitHubConnectionService } from './githubConnection';
import { CodeAgentRunnerHandlers, CodeAgentRunnerRunResult } from './fakeCodeAgentRunner';
import { writeCodeAgentRunnerRequest } from './jsonlCodeAgentRunner';
import { CodeAgentThreadQueryRunnerError, JsonlCodeAgentDaemonRunnerClient } from './jsonlCodeAgentDaemonRunner';
import {
  CodeAgentRunnerErrorSummary,
  summarizeCodeAgentRunnerError,
} from './codeAgentRunnerErrorSummary';
import { AI_MODEL_ACCESS_ERRORS, getAIModelAccessError } from './accountEntitlements';
import { REQUESTED_AI_MODEL_CATALOG, LEGACY_AI_MODEL_CATALOG } from './aiModels';
import { CodexRunSettings, getCodexMessageAIModel, normalizeCodexRunSettings } from './codexRunSettings';
import {
  codeAgentModeAllowsShell,
  codeAgentModeAllowsStaticPublish,
  codeAgentModeAllowsWriteTools,
  normalizeCodeAgentMode,
  normalizeCodeAgentModeSet,
} from './codeAgentModes';
import {
  buildCocoModelStepCost,
  CocoModelStepCostRecord,
  summarizeCocoModelStepCosts,
} from './codeAgentModelStepCosts';
import {
  codeAgentBackendSupportsApprovals,
  codeAgentBackendSupportsInterrupt,
  codeAgentBackendSupportsSteer,
  displayNameForCodeAgentBackend,
  isCodexCodeAgentBackend,
} from './codeAgentBackends';
import { jevActionPrefix } from './personalChoices/domain';
import { Store as PersonalComputerStore } from './personalComputer/store';
import type { JevService } from './personalChoices/service';
import { buildPersonalAgentPrompt } from './personalAgentContext';

const isCodexBackend = (backend: CodeAgentBackend) => (
  isCodexCodeAgentBackend(backend)
);

const accessModelForTurn = (backend: CodeAgentBackend, codexModel: string, selectedModel: AIModelOption) =>
  isCodexBackend(backend)
    ? [...REQUESTED_AI_MODEL_CATALOG, ...LEGACY_AI_MODEL_CATALOG].find(model => model.id === codexModel)
      || { id: codexModel }
    : selectedModel;

const SAFE_OBSERVABILITY_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const OPENCODE_INVALID_TOOL_LOOP_THRESHOLD = 3;
const OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE = 'opencode_invalid_tool_loop';
const OPENCODE_INVALID_TOOL_LOOP_MESSAGE = 'OpenCode repeatedly returned an invalid tool request. Retry the task, or switch models if the problem continues.';

interface OpenCodeToolCandidate {
  kind: string;
  signature: string;
  legacySentinel: boolean;
}

const openCodeToolCandidate = (
  event: Extract<CodeAgentRunnerEvent, { type: 'tool_call' }>,
): OpenCodeToolCandidate => {
  const normalizedName = event.name.trim().toLowerCase();
  const kind = typeof event.args.kind === 'string' ? event.args.kind : '';
  return {
    kind,
    signature: `${normalizedName}\u0000${kind.trim().toLowerCase()}`,
    legacySentinel: normalizedName === 'invalid' && kind === 'other',
  };
};

const observabilityToolName = (
  event: Extract<CodeAgentRunnerEvent, { type: 'tool_call' | 'tool_result' }>,
): string => {
  const rawName = event.name.trim();
  if (SAFE_OBSERVABILITY_TOOL_NAME.test(rawName)) {
    return rawName;
  }
  const kind = event.type === 'tool_call' && typeof event.args.kind === 'string'
    ? event.args.kind.trim().toLowerCase()
    : '';
  if (kind === 'execute' || /^(?:bash|shell|terminal)\s*:/i.test(rawName)) {
    return 'terminal';
  }
  if (kind === 'read' || /^read\s*:/i.test(rawName)) {
    return 'read';
  }
  if (kind === 'edit' || kind === 'write' || /^(?:edit|write|replace)\s*:/i.test(rawName)) {
    return 'write';
  }
  if (kind === 'search' || /^(?:grep|glob|search)\s*:/i.test(rawName)) {
    return 'search';
  }
  return kind && SAFE_OBSERVABILITY_TOOL_NAME.test(kind) ? kind : 'tool';
};

const githubGitConfig = () => [
  '[credential "https://github.com"]',
  '  helper =',
  '  helper = !gh auth git-credential',
  '[url "https://github.com/"]',
  '  insteadOf = git@github.com:',
  '  insteadOf = ssh://git@github.com/',
  '',
].join('\n');

export interface CodeAgentRoomEmitter {
  to(roomId: string): {
    emit(event: string, ...args: unknown[]): void;
  };
}

export interface CodeAgentSessionServiceOptions {
  enabled: boolean;
  allowedClientIds?: string[];
  mode?: CodeAgentRunnerMode;
  availableModes?: CodeAgentRunnerMode[];
  defaultMode?: CodeAgentRunnerMode;
  availableBackends?: CodeAgentBackend[];
  modelGateway?: CodeAgentModelGateway;
  backend?: CodeAgentBackend;
  runnerClient?: CodeAgentRunnerClientKind;
  runnerCommand?: string;
  runnerCommandByBackend?: Partial<Record<CodeAgentBackend, string>>;
  daemonCommand?: string;
  daemonRegistry?: CodeAgentDaemonProcessRegistry;
  daemonRunnerClient?: JsonlCodeAgentDaemonRunnerClient;
  allowedPaths?: string[];
  runnerEnv?: Record<string, string>;
  runnerEnvByBackend?: Partial<Record<CodeAgentBackend, Record<string, string>>>;
  runnerProviderEnvByProvider?: Partial<Record<AIModelOption['provider'], Record<string, string>>>;
  codexBackendEnabled?: boolean;
  codexConnectionService?: Pick<CodexConnectionService, 'withCodexAuth'>;
  githubConnectionService?: Pick<GitHubConnectionService, 'getAccessToken'>;
  staticSitePublisher?: PublishedStaticSiteService;
  roomContext?: CodeAgentRoomContextService;
  observability?: ObservabilityEventRecorder;
  mediaObjectStorage?: Pick<MediaObjectStorage, 'createReadUrl' | 'headObject' | 'putMediaObject' | 'getMediaObject'>;
  aiStreamOwnerId?: string;
  leaseOwnerId?: string;
  roomLeaseTtlMs?: number;
  /** Hard application deadline. Production clamps this below the active sandbox TTL. */
  turnTimeoutMs?: number;
  scheduleTurnDeadline?: (callback: () => void, delayMs: number) => unknown;
  clearTurnDeadline?: (handle: unknown) => void;
  personalChoices?: JevService;
  personalSearchEnabled?:boolean;
  onPersonalAgentPrompt?: (room: Room) => Promise<void>;
  onPersonalAgentTurnCompleted?: (room: Room, message: Message) => Promise<void>;
  now?: () => Date;
  createId?: () => string;
}

export interface CodeAgentTurnInput {
  roomId: string;
  clientId: string;
  selectedModel: AIModelOption;
  codexRunSettings?: CodexRunSettings;
  maxContextMessages?: number;
  requestedMode?: CodeAgentRunnerMode;
  requestedModeSource?: 'originalTurn';
  clientOrigin?: string;
  serverOrigin?: string;
  promptMessageId?: string;
  promptMessage?: Message;
  personalChoice?: true;
  personalReplacement?: PersonalAgentHistoryReplacement;
}

function samePersonalInput(stored: Message, submitted: Message) {
  const images = stored.codeAgentImageMessageIds ?? [];
  const incoming = submitted.codeAgentImageMessageIds ?? [];
  return stored.content.trim() === submitted.content.trim()
    && images.length === incoming.length && images.every((id, index) => id === incoming[index]);
}

function stoppedPersonalTask(control: NonNullable<Room['personalAgentTaskControl']>) {
  const error = {
    paused: 'Resume the task before sending this message.',
    cancelled: 'This task was cancelled. Start a new chat to continue.',
    error: 'Retry the failed task before sending this message.',
  }[control];
  return { success: false, code: 'PERSONAL_TASK_' + control.toUpperCase(), error };
}

const removedPersonalInput = { success: false, code: 'PERSONAL_INPUT_REMOVED', error: 'This input was removed.' } as const;

export type CodeAgentTurnAck = { success: boolean; messageId?: string; userMessage?: Message; code?: string; error?: string };
export type CodeAgentTurnAckCallback = (response: CodeAgentTurnAck) => void;

export type CodeAgentControlAck = { success: boolean; error?: string };

export type CodeAgentCheckpointRestoreResult = {
  success: boolean;
  error?: string;
  restoredPaths?: string[];
  conflictPaths?: string[];
  unavailablePaths?: string[];
  sessionId?: string;
  sourceRevisionId?: string;
  targetRevisionId?: string;
  resultRevisionId?: string;
  alreadyAtTarget?: boolean;
};

export interface CodeAgentThreadListResult {
  threads: unknown[];
  nextCursor?: string | null;
  backwardsCursor?: string | null;
}

export interface CodeAgentThreadReadResult {
  thread: unknown;
}

interface ActiveCodeAgentTurn {
  roomId: string;
  clientId: string;
  turnId: string;
  backend: CodeAgentBackend;
  leaseFence: number;
  personalAgent: boolean;
  sandbox?: CodeAgentSandboxHandle;
  process?: CodeAgentRunnerProcess;
  interruptedByUser: boolean;
  terminationReason?: 'user_interrupt' | 'lease_lost' | 'timeout' | 'invalid_tool_loop';
  terminalClosing?: {
    promise: Promise<void>;
    resolve: () => void;
  };
  pendingSteerMessageIds: Set<string>;
  pendingControls: Map<string, {
    resolve: (result: CodeAgentControlAck) => void;
    timeout: NodeJS.Timeout;
  }>;
}

const CODE_AGENT_TURN_HEARTBEAT_MS = Math.max(
  5_000,
  Number.parseInt(process.env.CODE_AGENT_TURN_HEARTBEAT_MS || '15000', 10) || 15_000,
);
const DEFAULT_CODE_AGENT_ROOM_LEASE_TTL_MS = Math.max(60_000, CODE_AGENT_TURN_HEARTBEAT_MS * 4);
export const DEFAULT_CODE_AGENT_TURN_DEADLINE_SAFETY_MS = 30_000;

export const resolveCodeAgentTurnTimeoutMs = (
  activeSandboxTtlMs: number,
  requestedTurnTimeoutMs?: number,
  requestedSafetyMs = DEFAULT_CODE_AGENT_TURN_DEADLINE_SAFETY_MS,
) => {
  const activeTtlMs = Math.max(2, Math.floor(activeSandboxTtlMs));
  const safetyMs = Math.max(1, Math.min(
    Math.floor(requestedSafetyMs),
    Math.max(1, Math.floor(activeTtlMs / 2)),
  ));
  const infrastructureSafeMaximumMs = Math.max(1, activeTtlMs - safetyMs);
  const requestedMs = requestedTurnTimeoutMs === undefined
    ? infrastructureSafeMaximumMs
    : Math.max(1, Math.floor(requestedTurnTimeoutMs));
  return Math.min(requestedMs, infrastructureSafeMaximumMs);
};

class CodeAgentTurnTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Code-agent turn exceeded its ${timeoutMs}ms application deadline`);
    this.name = 'CodeAgentTurnTimeoutError';
  }
}

class CodeAgentTurnInterruptedError extends Error {
  constructor() {
    super('Code-agent turn was interrupted by the user');
    this.name = 'CodeAgentTurnInterruptedError';
  }
}

class CodeAgentSegmentSupersededError extends Error {
  constructor(readonly outcome: 'stale' | 'obsolete', messageId: string) {
    super(`Code-agent segment was superseded: ${messageId}`);
  }
}

class OpenCodeInvalidToolLoopError extends Error {
  readonly code = OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE;
  readonly count = OPENCODE_INVALID_TOOL_LOOP_THRESHOLD;
  readonly threshold = OPENCODE_INVALID_TOOL_LOOP_THRESHOLD;

  constructor() {
    super(OPENCODE_INVALID_TOOL_LOOP_MESSAGE);
    this.name = 'OpenCodeInvalidToolLoopError';
  }
}

const CODE_AGENT_INTERRUPT_CONTROL_TIMEOUT_MS = 2_000;
const CODE_AGENT_INTERRUPT_GRACE_TIMEOUT_MS = 2_000;

interface CodeAgentTurnStreamState {
  activeMessageId: string;
  lastMessageId: string;
  segmentContent: string;
  fullContent: string;
  segmentHasUnsealedText: boolean;
  needsNewSegment: boolean;
  activeMessageCreatedAt: string;
  segmentIds: string[];
  nonEmptySegmentIds: Set<string>;
  hasToolHistory: boolean;
  pendingToolCalls: Map<string, { name: string; startedAtMs: number }>;
  opencodeToolCandidates: Map<string, OpenCodeToolCandidate>;
  opencodeInvalidToolLoopSignature?: string;
  opencodeInvalidToolLoopCount: number;
  modelSteps: Map<string, CocoModelStepCostRecord & {
    hasText: boolean;
    toolCallIds: string[];
    aiModel: Message['aiModel'];
    costCommitted?: boolean;
  }>;
  modelStepIdByToolCallId: Map<string, string>;
  completedAIMessageById: Map<string, Message>;
  roomCostTotal?: RoomAICostTotal;
}

export class CodeAgentSessionService {
  private readonly activeTurns = new Map<string, ActiveCodeAgentTurn>();
  private readonly queueDrains = new Set<string>();
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly leaseOwnerId: string;
  private readonly roomLeaseTtlMs: number;
  private readonly turnTimeoutMs: number;
  private readonly scheduleTurnDeadline: (callback: () => void, delayMs: number) => unknown;
  private readonly clearTurnDeadline: (handle: unknown) => void;

  private static readonly TURN_IMAGE_URL_TTL_SECONDS = 2 * 60 * 60;
  private static readonly STATIC_PUBLISH_REFRESH_TOKEN_TTL_SECONDS = 2 * 60 * 60;
  private static readonly CODEX_AUTH_REFRESH_TOKEN_TTL_SECONDS = 24 * 60 * 60;

  constructor(
    private readonly store: RoomStore,
    private readonly emitter: CodeAgentRoomEmitter,
    private readonly sandboxLifecycle: CodeAgentSandboxLifecycleService,
    private readonly sandboxService: CodeAgentSandboxService,
    private readonly runner: CodeAgentRunner,
    private readonly logger: Logger,
    private readonly options: CodeAgentSessionServiceOptions
  ) {
    this.now = options.now || (() => new Date());
    this.createId = options.createId || (() => uuidv4());
    this.leaseOwnerId = options.leaseOwnerId || options.aiStreamOwnerId || uuidv4();
    this.roomLeaseTtlMs = Math.max(30_000, options.roomLeaseTtlMs || DEFAULT_CODE_AGENT_ROOM_LEASE_TTL_MS);
    this.turnTimeoutMs = Math.max(
      1,
      Math.floor(options.turnTimeoutMs || resolveCodeAgentTurnTimeoutMs(60 * 60 * 1000)),
    );
    this.scheduleTurnDeadline = options.scheduleTurnDeadline || ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return timer;
    });
    this.clearTurnDeadline = options.clearTurnDeadline || (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  async startTurn(input: CodeAgentTurnInput, callback?: CodeAgentTurnAckCallback): Promise<CodeAgentTurnAck> {
    let callbackSent = false;
    const ack = (response: CodeAgentTurnAck) => {
      if (!callbackSent) {
        callbackSent = true;
        callback?.(response);
      }
      return response;
    };

    const turnStartedAtMs = this.now().getTime();
    const rejectTurn = async (error: string, payload: Record<string, unknown> = {}, code?: string) => {
      await this.recordObservabilityEvent({
        level: 'warn',
        event: 'code_agent.turn.rejected',
        roomId: input.roomId,
        clientId: input.clientId,
        provider: input.selectedModel.provider,
        model: input.selectedModel.id,
        errorMessage: error,
        payload,
      });
      return ack({ success: false, error, ...(code ? { code } : {}) });
    };

    if (!this.options.enabled) {
      return rejectTurn('Workspace is disabled', { reason: 'disabled' });
    }
    if (this.options.allowedClientIds?.length && !this.options.allowedClientIds.includes(input.clientId)) {
      return rejectTurn('Workspace is not enabled for this user', { reason: 'not_allowed' });
    }

    const closingBeforeRoomRead = this.activeTurns.get(input.roomId)?.terminalClosing;
    if (closingBeforeRoomRead) {
      await closingBeforeRoomRead.promise;
    }
    const room = await this.store.getRoomById(input.roomId);
    const member = room ? await this.store.getRoomMember(input.roomId, input.clientId) : null;
    const validation = this.validateRoom(room, input.clientId, member?.role);
    if (!validation.success) {
      return rejectTurn(validation.error || 'code-agent turn rejected', { reason: 'room_validation_failed' });
    }

    const replacement = input.personalReplacement;
    if (replacement && (room!.personalAgentOwnerId !== input.clientId || input.personalChoice || input.promptMessage)) {
      return rejectTurn('Invalid personal agent history replacement');
    }
    const choice = input.personalChoice ? input.promptMessage : undefined;
    const choices = this.options.personalChoices;
    const acceptedChoice = async () => {
      if (!choice?.clientMessageId || !choices) return null;
      const saved = await this.store.readMessageByClientMessageId(input.roomId, input.clientId, choice.clientMessageId);
      if (!saved) return null;
      if (!samePersonalInput(saved, choice) || !saved.turnId || !await choices.userMessage(input.clientId, input.roomId, saved.turnId)) {
        return rejectTurn('This message does not confirm the choice');
      }
      return ack({ success: true, userMessage: saved });
    };
    if (input.personalChoice) {
      if (room!.personalAgentOwnerId !== input.clientId || !choices || !choice?.clientMessageId
        || !choice.content.startsWith(jevActionPrefix)) return rejectTurn('Choices are unavailable in this conversation');
      const replay = await acceptedChoice();
      if (replay) return replay;
    }

    if (room!.personalAgentTaskControl) {
      const { error, code } = stoppedPersonalTask(room!.personalAgentTaskControl);
      return rejectTurn(error, { reason: 'personal_task_stopped' }, code);
    }

    if (this.activeTurns.has(input.roomId)) {
      return rejectTurn('An agent task is already running in this workspace', { reason: 'room_already_running' });
    }

    const turnMode = room!.personalAgentOwnerId ? { ok: true as const, mode: 'fullAccess' as const } : this.resolveTurnMode(input.requestedMode ?? room!.codeAgentMode, input.requestedModeSource);
    if (!turnMode.ok) {
      return rejectTurn(turnMode.error, { reason: 'mode_rejected', requestedMode: input.requestedMode ?? room!.codeAgentMode });
    }
    const turnBackend = this.resolveTurnBackend(room!);
    const backendValidation = this.validateTurnBackend(turnBackend);
    if (!backendValidation.ok) {
      return rejectTurn(backendValidation.error, { reason: 'backend_rejected', backend: turnBackend });
    }
    const codexRunSettings = normalizeCodexRunSettings(
      input.codexRunSettings?.model,
      input.codexRunSettings?.reasoningEffort,
      room!.personalAgentOwnerId ? 'fullAccess' : input.codexRunSettings?.permissionMode,
      input.codexRunSettings?.serviceTier
    );
    try {
      const accessModel = accessModelForTurn(turnBackend, codexRunSettings.model, input.selectedModel);
      const accessError = getAIModelAccessError(
        await this.store.getAccountEntitlementByClientId(input.clientId), accessModel,
      );
      if (accessError) return rejectTurn(accessError, { reason: 'model_access_denied' });
    } catch (error) {
      this.logger.error('Unable to check code agent account entitlement', { error });
      return rejectTurn(AI_MODEL_ACCESS_ERRORS.entitlementUnavailable, { reason: 'entitlement_unavailable' });
    }
    const captureWorkspaceRevision = codeAgentModeAllowsWriteTools(turnMode.mode);

    let aiMessageId = '';
    let turnId = '';
    let aiMessage: Message | null = null;
    let runnerProcess: CodeAgentRunnerProcess | null = null;
    let turnSandbox: CodeAgentSandboxHandle | null = null;
    let placeholderAnnounced = false;
    let roomMarkedRunning = false;
    let streamState: CodeAgentTurnStreamState | null = null;
    let turnRecord: RoomAgentTurn | null = null;
    let pendingTerminalRealtime: (
      | {
          kind: 'complete';
          turn: RoomAgentTurn;
          room: Room;
          message?: Message;
          streamEnd?: Record<string, unknown>;
          roomCostTotal: RoomAICostTotal;
        }
      | {
          kind: 'failed';
          turn: RoomAgentTurn;
          room: Room;
          message?: Message;
          streamError: Record<string, unknown>;
        }
    ) | undefined;
    let publicFailureMessage: string | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let roomLeaseFence: number | undefined;
    let turnClaim: CodeAgentTurnClaim | undefined;
    let checkpointStarted = false;
    let workspaceCheckpoint: CodeAgentWorkspaceCheckpointRecord | undefined;
    let leaseLost = false;
    let turnTimedOut = false;
    let turnDeadlineTimer: unknown;
    let turnDeadlinePromise: Promise<never> | undefined;
    let abortRunner!: (error: Error) => void;
    const runnerAborted = new Promise<never>((_resolve, reject) => {
      abortRunner = reject;
    });
    void runnerAborted.catch(() => undefined);
    let deadlineTermination: Promise<void> = Promise.resolve();
    let leaseRenewalChain: Promise<void> = Promise.resolve();
    let turnUpdateChain: Promise<void> = Promise.resolve();
    let lastRunnerErrorSummary: CodeAgentRunnerErrorSummary | undefined;
    const freezeTurnDeadlineForTerminal = () => {
      if (turnDeadlineTimer !== undefined) {
        this.clearTurnDeadline(turnDeadlineTimer);
        turnDeadlineTimer = undefined;
      }
    };
    const stopTurnHeartbeatForTerminal = async () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      await leaseRenewalChain;
      await turnUpdateChain;
    };
    const stopTurnTimersForTerminal = async () => {
      freezeTurnDeadlineForTerminal();
      await stopTurnHeartbeatForTerminal();
    };
    const markTerminalClosing = () => {
      const active = this.activeTurns.get(input.roomId);
      if (active?.turnId !== turnId || active.terminalClosing) return;
      let resolve!: () => void;
      const promise = new Promise<void>(done => {
        resolve = done;
      });
      active.terminalClosing = { promise, resolve };
    };
    const markLeaseLost = () => {
      leaseLost = true;
      const active = this.activeTurns.get(input.roomId);
      if (active?.turnId === turnId) {
        if (active.terminationReason !== 'invalid_tool_loop') {
          active.terminationReason = 'lease_lost';
        }
      }
    };
    const abortOnLeaseLoss = () => {
      markLeaseLost();
      publicFailureMessage = 'Workspace agent lease was lost';
      const active = this.activeTurns.get(input.roomId);
      if (active?.turnId !== turnId || active.terminationReason !== 'lease_lost') return;
      abortRunner(new Error(publicFailureMessage));
      // A shared daemon's stop() is intentionally a no-op. Revoke only this
      // turn's handle and unblock the turn even if its output stream stays open.
      if (active.process && active.process === runnerProcess) {
        runnerProcess = null;
        deadlineTermination = this.terminateActiveRunner(active, input.roomId).then(() => undefined);
      }
    };
    const assertTurnWithinDeadline = () => {
      const active = this.activeTurns.get(input.roomId);
      if (active?.terminationReason === 'invalid_tool_loop') {
        throw new OpenCodeInvalidToolLoopError();
      }
      if (active?.terminationReason === 'lease_lost' || (leaseLost && !active?.terminationReason)) {
        throw new Error('Workspace agent lease was lost before the next turn phase');
      }
      if (turnTimedOut || active?.terminationReason === 'timeout') {
        throw new CodeAgentTurnTimeoutError(this.turnTimeoutMs);
      }
      if (
        active?.turnId === turnId
        && (active.terminationReason === 'user_interrupt' || (active.interruptedByUser && !leaseLost && !turnTimedOut))
      ) {
        throw new CodeAgentTurnInterruptedError();
      }
    };
    const updateTurn = (patch: Partial<RoomAgentTurn>) => {
      turnUpdateChain = turnUpdateChain.then(async () => {
        if (!turnRecord || !turnClaim) return;
        const now = this.now().toISOString();
        const nextTurn: RoomAgentTurn = {
          ...turnRecord,
          ...patch,
          updatedAt: patch.updatedAt || now,
        };
        if (nextTurn.status !== 'running') {
          throw new Error('Terminal code-agent turns must use the atomic completion transaction');
        }
        const persisted = await this.store.updateCodeAgentTurn?.(nextTurn, turnClaim);
        if (!persisted) {
          abortOnLeaseLoss();
          throw new Error('Workspace agent lease was lost before the turn update');
        }
        turnRecord = persisted;
        this.emitter.to(turnRecord.roomId).emit('agent_turn_updated', turnRecord);
      }).catch(error => {
        this.logger.error('Failed to update active room agent turn', { error, roomId: input.roomId, turnId });
      });
      return turnUpdateChain;
    };
    const updatePhase = (phase: RoomAgentTurnPhase, phaseMessage?: string) => updateTurn({
      phase,
      phaseMessage,
      lastHeartbeatAt: this.now().toISOString(),
    });

    try {
      aiMessageId = this.createId();
      turnId = this.createId();
      const placeholderMessage = createAIPlaceholderMessage({
          id: aiMessageId,
          roomId: input.roomId,
          roleName: this.displayBackendName(turnBackend),
          model: input.selectedModel,
          now: this.now(),
      });
      placeholderMessage.aiModel = this.messageAIModelForBackend(turnBackend, input.selectedModel, codexRunSettings);
      aiMessage = withAIStreamRecoveryMetadata({
        ...placeholderMessage,
        turnId,
        codeAgentMode: turnMode.mode,
      }, this.options.aiStreamOwnerId);
      const turnStartedAt = new Date(turnStartedAtMs).toISOString();
      const initialTurn: RoomAgentTurn = {
        id: turnId,
        roomId: input.roomId,
        status: 'running',
        phase: 'preparing_context',
        phaseMessage: 'Reading recent room context',
        startedAt: turnStartedAt,
        backend: turnBackend,
        assistantName: this.displayBackendName(turnBackend),
        lastHeartbeatAt: turnStartedAt,
        updatedAt: turnStartedAt,
      };
      if (!this.store.beginCodeAgentTurn) {
        throw new Error('Atomic code-agent turn storage is unavailable');
      }
      publicFailureMessage = 'Unable to start a durable agent response';
      const started = await this.store.beginCodeAgentTurn({
        roomId: input.roomId,
        turn: initialTurn,
        placeholder: aiMessage,
        ownerId: this.leaseOwnerId,
        now: turnStartedAt,
        leaseTtlMs: this.roomLeaseTtlMs,
        captureWorkspaceRevision,
        ...(room!.codeAgentSessionId ? { backendSessionIdBefore: room!.codeAgentSessionId } : {}),
        ...(room!.codeAgentLastTurnId ? { backendLastTurnIdBefore: room!.codeAgentLastTurnId } : {}),
        personalReplacement: replacement,
        personalChoice: choice && choices ? {
          message: choice,
          accept: async records => {
            publicFailureMessage = 'This choice is no longer available. Check the latest options.';
            const prompt = await choices.beginTurn(input.clientId, input.roomId, turnId, choice.content, new PersonalComputerStore(records));
            publicFailureMessage = 'Unable to start a durable agent response';
            return prompt;
          },
        } : undefined,
        ...(input.promptMessageId && input.promptMessage?.codeAgentQueuedInput?.state === 'starting'
          ? { queuedMessageId: input.promptMessageId }
          : {}),
      });
      if (started.outcome !== 'started') {
        if (started.outcome === 'personal_input_removed') return ack(removedPersonalInput);
        if (choice) {
          // A concurrent retry may have waited for the original transaction to commit.
          const replay = await acceptedChoice();
          if (replay) return replay;
        }
        if (started.outcome === 'invalid_replacement') {
          return rejectTurn('This message can no longer be changed. Check the latest conversation.', { reason: 'invalid_replacement' });
        }
        if (started.outcome === 'busy') {
          return rejectTurn('An agent task is already running in this workspace', { reason: 'room_lease_unavailable' });
        }
        publicFailureMessage = started.outcome === 'queue_conflict'
          ? 'Queued agent input changed before the turn started'
          : 'Workspace room no longer exists';
        throw new Error(publicFailureMessage);
      }
      publicFailureMessage = undefined;
      roomLeaseFence = started.lease.fence;
      turnClaim = {
        roomId: input.roomId,
        turnId,
        ownerId: this.leaseOwnerId,
        fence: started.lease.fence,
      };
      turnRecord = started.turn;
      aiMessage = started.placeholder;
      roomMarkedRunning = true;
      placeholderAnnounced = true;
      this.activeTurns.set(input.roomId, {
        roomId: input.roomId,
        clientId: input.clientId,
        turnId,
        backend: turnBackend,
        leaseFence: started.lease.fence,
        personalAgent: Boolean(room!.personalAgentOwnerId),
        interruptedByUser: false,
        terminationReason: undefined,
        pendingSteerMessageIds: new Set(),
        pendingControls: new Map(),
      });
      turnDeadlinePromise = new Promise<never>((_resolve, reject) => {
        const remainingMs = Math.max(0, this.turnTimeoutMs - (this.now().getTime() - turnStartedAtMs));
        turnDeadlineTimer = this.scheduleTurnDeadline(() => {
          const active = this.activeTurns.get(input.roomId);
          if (active?.turnId !== turnId) return;
          if (active.terminationReason === 'invalid_tool_loop') {
            reject(new OpenCodeInvalidToolLoopError());
            return;
          }
          if (leaseLost || active.terminationReason === 'lease_lost') {
            if (!active.terminationReason) active.terminationReason = 'lease_lost';
            reject(new Error('Workspace agent lease was lost at the turn deadline'));
            return;
          }
          if (active.terminationReason === 'user_interrupt') {
            reject(new CodeAgentTurnInterruptedError());
            return;
          }
          if (!active.terminationReason) active.terminationReason = 'timeout';
          if (active.terminationReason !== 'timeout') return;
          turnTimedOut = true;
          publicFailureMessage = `${this.displayBackendName(turnBackend)} task reached the task time limit and was stopped. Start a new task to continue.`;
          const processAtDeadline = active.process;
          deadlineTermination = processAtDeadline
            ? this.terminateRunnerProcess(processAtDeadline, input.roomId).finally(() => {
                if (runnerProcess === processAtDeadline) runnerProcess = null;
                const current = this.activeTurns.get(input.roomId);
                if (current?.turnId === turnId && current.process === processAtDeadline) {
                  current.process = undefined;
                }
              })
            : Promise.resolve();
          reject(new CodeAgentTurnTimeoutError(this.turnTimeoutMs));
        }, remainingMs);
      });
      // The deadline can fire during context or sandbox preparation, before the
      // runner race is installed. Keep the rejection handled and check the
      // absolute deadline before every subsequent phase.
      void turnDeadlinePromise.catch(() => undefined);
      this.emitter.to(started.room.creatorId).emit('room_updated', started.room);
      if (replacement) {
        this.emitter.to(input.roomId).emit('message_history_invalidated', {
          roomId: input.roomId, reason: replacement.kind === 'retry' ? 'code-agent-retry-truncated' : 'edit-and-ask-truncated',
        });
      }
      this.emitter.to(started.turn.roomId).emit('agent_turn_updated', started.turn);
      // A stop may commit before local registration or on a different app.
      // Reuse the active lease heartbeat, never the post-completion cleanup lease.
      const checkPersonalTaskControl = async (phase: 'preparing' | 'heartbeat' | 'finishing') => {
        const current = await this.store.getRoomById(input.roomId);
        const active = this.activeTurns.get(input.roomId);
        if (active?.turnId !== turnId || active.terminalClosing || active.terminationReason) return;
        if (!current) throw new Error('Could not verify the personal task state');
        if (current.personalAgentTaskControl !== 'cancelled' && current.personalAgentTaskControl !== 'paused') return;
        if (phase === 'heartbeat' && active.process) {
          await this.interruptTurn(input.roomId, input.clientId, 'Stopped from your personal agent');
        } else {
          active.interruptedByUser = true;
          active.terminationReason = 'user_interrupt';
        }
      };
      heartbeatTimer = setInterval(() => {
        leaseRenewalChain = leaseRenewalChain.then(async () => {
          if (leaseLost) return;
          const renewed = await this.store.renewCodeAgentRoomLease?.(
            input.roomId,
            turnId,
            this.leaseOwnerId,
            this.now().toISOString(),
            this.roomLeaseTtlMs,
            roomLeaseFence,
          );
          if (renewed && renewed.fence === roomLeaseFence) {
            await updateTurn({ lastHeartbeatAt: this.now().toISOString() });
            if (room!.personalAgentOwnerId && !leaseLost) await checkPersonalTaskControl('heartbeat');
            return;
          }
          abortOnLeaseLoss();
          this.logger.error('Code-agent room lease was lost during an active turn', {
            roomId: input.roomId,
            turnId,
            leaseOwnerId: this.leaseOwnerId,
            leaseFence: roomLeaseFence,
          });
        }).catch(error => {
          this.logger.error('Failed to renew code-agent room lease', { error, roomId: input.roomId, turnId });
        });
      }, CODE_AGENT_TURN_HEARTBEAT_MS);
      heartbeatTimer.unref?.();
      // A committed replacement owns its new turn even if context loading later fails.
      if (replacement) {
        ack({ success: true, messageId: aiMessageId });
      } else if (choice && started.materializedPrompt) {
        ack({ success: true, messageId: aiMessageId, userMessage: started.materializedPrompt });
      }
      if (room!.personalAgentOwnerId) {
        await checkPersonalTaskControl('preparing');
        assertTurnWithinDeadline();
      } else {
        ack({ success: true, messageId: aiMessageId });
      }

      const promptContext = await this.readLatestPromptContext(
        input.roomId,
        input.clientId,
        input.maxContextMessages,
        started.materializedPrompt?.id ?? input.promptMessageId,
        started.materializedPrompt ?? input.promptMessage,
        aiMessageId,
      );
      assertTurnWithinDeadline();
      if (!promptContext) {
        await this.recordTurnEvent('warn', 'code_agent.turn.rejected', input, turnId, turnStartedAtMs, {
          errorMessage: 'Workspace requires a text prompt in the room history',
          payload: { reason: 'missing_prompt', mode: turnMode.mode },
        });
        publicFailureMessage = 'Workspace requires the saved text prompt';
        throw new Error(publicFailureMessage);
      }
      if (room!.personalAgentOwnerId && this.options.onPersonalAgentPrompt) {
        void this.options.onPersonalAgentPrompt(room!).catch(error => this.logger.warn('Could not generate personal chat title', { error, roomId: input.roomId }));
      }
      if (room!.personalAgentOwnerId && !choice && !replacement) {
        if (promptContext.prompt.startsWith(jevActionPrefix)) {
          publicFailureMessage = 'Select a current option in the conversation';
          throw new Error(publicFailureMessage);
        }
        ack({ success: true, messageId: aiMessageId });
      }
      if (turnBackend === 'codex' && promptContext.imageMessageIds.length > 0) {
        const error = 'Image input requires Codex app-server or Coco';
        await this.recordTurnEvent('warn', 'code_agent.turn.rejected', input, turnId, turnStartedAtMs, {
          errorMessage: error,
          payload: { reason: 'legacy_codex_image_unsupported', backend: turnBackend },
        });
        publicFailureMessage = error;
        throw new Error(error);
      }

      await this.recordTurnEvent('info', 'code_agent.turn.started', input, turnId, turnStartedAtMs, {
        payload: {
          backend: turnBackend,
          mode: turnMode.mode,
          promptLength: promptContext.prompt.length,
          imageCount: promptContext.imageMessageIds.length,
          priorMessageCount: promptContext.priorMessages.length,
          maxContextMessages: input.maxContextMessages,
          usesModelGateway: Boolean(this.options.modelGateway),
          previousSessionId: room!.codeAgentSessionId || null,
          codexRunSettings: isCodexBackend(turnBackend) ? codexRunSettings : undefined,
        },
      });

      await updatePhase('preparing_sandbox', 'Connecting to the workspace');
      assertTurnWithinDeadline();

      const sandbox = await this.sandboxLifecycle.ensureReadySandbox(input.roomId, input.clientId);
      assertTurnWithinDeadline();
      if (!sandbox.ok) {
        const error = this.describeSandboxFailure(sandbox);
        publicFailureMessage = error;
        await this.recordTurnEvent('warn', 'code_agent.sandbox.ensure_failed', input, turnId, turnStartedAtMs, {
          errorCode: sandbox.reason,
          errorMessage: error,
          payload: {
            reason: sandbox.reason,
            sandboxStatus: sandbox.room?.sandboxStatus,
            sandboxId: sandbox.room?.sandboxId,
          },
        });
        throw new Error(error);
      }
      await this.recordTurnEvent('info', 'code_agent.sandbox.ensure', input, turnId, turnStartedAtMs, {
        payload: {
          backend: turnBackend,
          sandboxId: sandbox.handle.id,
          sandboxProvider: sandbox.handle.provider,
          sandboxCreated: sandbox.created,
          workspace: sandbox.handle.workspace,
        },
      });
      turnSandbox = await this.sandboxLifecycle.extendSandboxForActiveTurn(sandbox.handle);
      assertTurnWithinDeadline();
      const activeTurn = this.activeTurns.get(input.roomId);
      if (activeTurn) {
        activeTurn.sandbox = turnSandbox;
      }
      if (captureWorkspaceRevision) {
        if (
          this.sandboxService.beginWorkspaceCheckpoint
          && this.sandboxService.finalizeWorkspaceCheckpoint
          && this.options.mediaObjectStorage?.putMediaObject
        ) {
          await this.sandboxService.beginWorkspaceCheckpoint(turnSandbox, turnId);
          checkpointStarted = true;
        } else {
          this.logger.warn('Workspace checkpoint capture is unavailable for write-capable agent turn', {
            roomId: input.roomId,
            turnId,
            sandboxId: turnSandbox.id,
          });
        }
      }
      const turnImages = await this.createTurnImageUrls(
        input.roomId,
        promptContext.imageMessageIds,
      );
      assertTurnWithinDeadline();
      await updatePhase('starting_agent', 'Starting the agent');
      assertTurnWithinDeadline();
      const runnerSessionId = sandbox.created || replacement ? null : (sandbox.room.codeAgentSessionId || null);

      streamState = {
        activeMessageId: aiMessageId,
        lastMessageId: aiMessageId,
        segmentContent: '',
        fullContent: '',
        segmentHasUnsealedText: false,
        needsNewSegment: false,
        activeMessageCreatedAt: aiMessage.timestamp,
        segmentIds: [aiMessageId],
        nonEmptySegmentIds: new Set(),
        hasToolHistory: false,
        pendingToolCalls: new Map(),
        opencodeToolCandidates: new Map(),
        opencodeInvalidToolLoopSignature: undefined,
        opencodeInvalidToolLoopCount: 0,
        modelSteps: new Map(),
        modelStepIdByToolCallId: new Map(),
        completedAIMessageById: new Map(),
      };
      const runnerEnv = {
        ...this.buildRunnerEnv(input.selectedModel, {
          roomId: input.roomId,
          clientId: input.clientId,
          codexAuthClientId: room!.creatorId,
          turnId,
          backend: turnBackend,
          mode: turnMode.mode,
          personalAgent: Boolean(room!.personalAgentOwnerId),
          clientOrigin: input.clientOrigin,
          serverOrigin: input.serverOrigin,
        }),
        ...(this.options.runnerEnvByBackend?.[turnBackend] || {}),
      };
      const runnerRequest: CodeAgentRunnerRunRequest = {
        schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
        type: 'run',
        roomId: input.roomId,
        clientId: input.clientId,
        turnId,
        sessionId: runnerSessionId,
        prompt: promptContext.prompt,
        priorMessages: promptContext.priorMessages,
        mode: turnMode.mode,
        provider: input.selectedModel.provider,
        modelId: input.selectedModel.id,
        apiModel: input.selectedModel.apiModel,
        ...(isCodexBackend(turnBackend)
          ? {
              codexModel: codexRunSettings.model,
              codexReasoningEffort: codexRunSettings.reasoningEffort,
              codexPermissionMode: codexRunSettings.permissionMode,
              codexServiceTier: codexRunSettings.serviceTier,
            }
          : {}),
        workspace: turnSandbox.workspace,
        allowedPaths: this.options.allowedPaths || ['.'],
        ...(turnImages.length > 0 ? { images: turnImages } : {}),
      };
      if (room!.personalAgentOwnerId) {
        const profile = await this.store.getPersonalAgentProfile?.(room!.personalAgentOwnerId);
        if (!profile || profile.clientId !== input.clientId) {
          throw new Error('Personal agent profile is unavailable for this workspace');
        }
        const [preferences, relevant, topic] = await Promise.all([
          this.store.readPersonalAgentMemories?.(profile.clientId, { kind: 'preference', limit: 20 }),
          this.store.readPersonalAgentMemories?.(profile.clientId, { query: promptContext.prompt.slice(0, 500), limit: 12 }),
          room!.personalAgentMemoryId ? this.store.readPersonalAgentMemories?.(profile.clientId, { id: room!.personalAgentMemoryId, kind: 'topic', limit: 1 }) : undefined,
        ]);
        const memories = [...new Map([...(preferences?.memories || []), ...(relevant?.memories || [])].map(memory => [memory.id, memory])).values()];
        const personalPrompt = started.choicePrompt ?? (this.options.personalChoices
          ? await this.options.personalChoices.beginTurn(profile.clientId, input.roomId, turnId, promptContext.prompt)
          : promptContext.prompt);
        runnerRequest.prompt = buildPersonalAgentPrompt(
          profile, personalPrompt, Boolean(this.options.roomContext && codeAgentModeAllowsWriteTools(turnMode.mode)), memories, room!.personalAgentGoalId, topic?.memories[0], Boolean(this.options.personalChoices),
          this.options.personalSearchEnabled,
        );
        assertTurnWithinDeadline();
      }
      const startRunnerProcess = async (env: Record<string, string>) => {
        if (room!.personalAgentOwnerId) await checkPersonalTaskControl('preparing');
        assertTurnWithinDeadline();
        if (leaseLost) {
          throw new Error('Workspace agent lease was lost before the runner started');
        }
        const command = this.runnerCommandForBackend(turnBackend);
        if (this.options.runnerClient === 'daemon') {
          runnerProcess = await this.startDaemonProcess(turnSandbox!, env);
        } else {
          runnerProcess = await this.sandboxService.startRunner({
            handle: turnSandbox!,
            command,
            env,
            timeoutMs: 0,
          });
        }
        const active = this.activeTurns.get(input.roomId);
        const leaseIsActive = this.store.hasActiveCodeAgentRoomLease
          ? await this.store.hasActiveCodeAgentRoomLease(input.roomId, this.now().toISOString(), turnId)
          : true;
        if (leaseLost || !leaseIsActive) {
          markLeaseLost();
          if (runnerProcess) {
            await this.terminateRunnerProcess(runnerProcess, input.roomId);
            runnerProcess = null;
          }
          throw new Error('Workspace agent lease was lost before the runner started');
        }
        if (
          !runnerProcess
          || !active
          || active.turnId !== turnId
          || active.terminationReason === 'user_interrupt'
          || (active.interruptedByUser && !leaseLost && !turnTimedOut)
        ) {
          if (runnerProcess) {
            await this.terminateRunnerProcess(runnerProcess, input.roomId);
            runnerProcess = null;
          }
          throw new CodeAgentTurnInterruptedError();
        }
        active.process = runnerProcess;
        active.sandbox = turnSandbox!;
        const startedProcess = runnerProcess;
        try {
          assertTurnWithinDeadline();
          await this.recordTurnEvent('info', 'code_agent.runner.started', input, turnId, turnStartedAtMs, {
            payload: {
              backend: turnBackend,
              sandboxId: turnSandbox!.id,
              mode: turnMode.mode,
              runnerClient: this.options.runnerClient || 'jsonl',
            },
          });
          assertTurnWithinDeadline();
          await updatePhase('running', 'Agent is working');
          assertTurnWithinDeadline();
          return startedProcess;
        } catch (error) {
          if (error instanceof CodeAgentTurnInterruptedError || error instanceof CodeAgentTurnTimeoutError || leaseLost) {
            if (active.process === startedProcess) {
              active.process = undefined;
              await this.terminateRunnerProcess(startedProcess, input.roomId);
              runnerProcess = null;
            }
          }
          throw error;
        }
      };
      const runnerHandlers = {
        onEvent: async (event: CodeAgentRunnerEvent) => {
          if (turnTimedOut || leaseLost) return;
          if (this.activeTurns.get(input.roomId)?.terminationReason === 'invalid_tool_loop') return;
          if (event.type === 'error') {
            const runnerErrorSummary = summarizeCodeAgentRunnerError(event, { backend: turnBackend });
            if (runnerErrorSummary.code === 'codex_auth_required' || lastRunnerErrorSummary?.code !== 'codex_auth_required') {
              lastRunnerErrorSummary = runnerErrorSummary;
            }
            if (isCodexBackend(turnBackend) && runnerErrorSummary.code === 'codex_auth_required') {
              publicFailureMessage = this.describeCodexAuthRequired(input.clientId === room!.creatorId);
            }
          }
          if (event.type === 'approval_request') {
            await updatePhase('waiting_approval', event.title);
          } else if (event.type === 'tool_result' && event.name === 'approval_request') {
            await updatePhase('running', 'Agent is working');
          }
          if (!turnClaim) throw new Error('Code-agent turn claim is unavailable');
          const disposition = await this.handleRunnerEvent(
            event,
            input.roomId,
            turnId,
            turnClaim,
            aiMessage!,
            input.selectedModel,
            streamState!,
            turnBackend,
            codexRunSettings,
            publicFailureMessage,
          );
          if (disposition !== OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE) return;

          const loopError = new OpenCodeInvalidToolLoopError();
          const active = this.activeTurns.get(input.roomId);
          if (
            active?.turnId !== turnId
            || (active.terminationReason && active.terminationReason !== 'invalid_tool_loop')
          ) {
            return;
          }
          active.terminationReason = 'invalid_tool_loop';
          publicFailureMessage = loopError.message;
          const processAtLoop = active.process;
          const count = streamState!.opencodeInvalidToolLoopCount;
          this.logger.warn('OpenCode invalid tool loop threshold reached', {
            roomId: input.roomId,
            turnId,
            backend: turnBackend,
            count,
            threshold: OPENCODE_INVALID_TOOL_LOOP_THRESHOLD,
          });
          abortRunner(loopError);
          const termination = processAtLoop
            ? this.terminateRunnerProcess(processAtLoop, input.roomId).finally(() => {
                if (runnerProcess === processAtLoop) runnerProcess = null;
                const current = this.activeTurns.get(input.roomId);
                if (current?.turnId === turnId && current.process === processAtLoop) {
                  current.process = undefined;
                }
              })
            : Promise.resolve();
          const observation = this.recordObservabilityEvent({
            level: 'error',
            event: 'code_agent.opencode.invalid_tool_loop',
            roomId: input.roomId,
            turnId,
            provider: input.selectedModel.provider,
            model: input.selectedModel.id,
            errorCode: OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE,
            errorMessage: OPENCODE_INVALID_TOOL_LOOP_MESSAGE,
            payload: {
              backend: turnBackend,
              count,
              threshold: OPENCODE_INVALID_TOOL_LOOP_THRESHOLD,
            },
          });
          deadlineTermination = Promise.all([termination, observation]).then(() => undefined);
          await deadlineTermination;
        },
      };
      const runnerExecution = this.runRunnerWithConnections({
        backend: turnBackend,
        credentialOwnerClientId: room!.creatorId,
        turnId,
        runnerEnv,
        request: runnerRequest,
        handlers: runnerHandlers,
        sandbox: turnSandbox,
        startRunnerProcess,
      });
      const runResult = await Promise.race([
        runnerExecution,
        turnDeadlinePromise!,
        runnerAborted,
      ]);
      if (room!.personalAgentOwnerId) await checkPersonalTaskControl('finishing');
      assertTurnWithinDeadline();

      if (runResult.errorEvent) {
        const codexAuthErrorSummary = isCodexBackend(turnBackend)
          ? runResult.events
            .filter((event): event is Extract<CodeAgentRunnerEvent, { type: 'error' }> => event.type === 'error')
            .map(event => summarizeCodeAgentRunnerError(event, { backend: turnBackend }))
            .find(summary => summary.code === 'codex_auth_required')
          : undefined;
        lastRunnerErrorSummary = codexAuthErrorSummary
          || lastRunnerErrorSummary
          || summarizeCodeAgentRunnerError(runResult.errorEvent, { backend: turnBackend });
        if (codexAuthErrorSummary) {
          publicFailureMessage = this.describeCodexAuthRequired(input.clientId === room!.creatorId);
        }
        throw new Error(lastRunnerErrorSummary.message);
      }
      if (!runResult.finalEvent) {
        throw new Error('code agent runner exited without a final event');
      }

      const streamedAnswer = streamState.segmentContent || streamState.fullContent;
      const finalEventAnswer = runResult.finalEvent.answer;
      if (!streamedAnswer.trim() && finalEventAnswer.trim() && turnBackend !== 'code-agent') {
        streamState.segmentContent = finalEventAnswer;
        streamState.fullContent = finalEventAnswer;
        streamState.segmentHasUnsealedText = true;
        streamState.nonEmptySegmentIds.add(streamState.activeMessageId);
      } else if (
        !streamedAnswer.trim()
        && !finalEventAnswer.trim()
        && streamState.lastMessageId === aiMessageId
        && streamState.modelSteps.size === 0
      ) {
        throw new Error('Agent runner returned an empty response without tool activity');
      }

      if (checkpointStarted && turnSandbox) {
        workspaceCheckpoint = await this.finalizeTurnWorkspaceCheckpoint(input.roomId, turnId, turnSandbox);
        assertTurnWithinDeadline();
      }

      const activeAtFinal = this.activeTurns.get(input.roomId);
      if (activeAtFinal?.turnId === turnId && activeAtFinal.interruptedByUser) {
        await this.flushInterruptedToolCalls(
          input.roomId,
          turnId,
          turnClaim!,
          streamState,
          new Error('agent turn was interrupted by the user'),
          aiMessage!,
          turnBackend
        );
      } else {
        await this.flushIncompleteToolCallsAtFinal(
          input.roomId,
          turnId,
          turnClaim!,
          streamState,
          aiMessage!,
          turnBackend,
        );
      }
      assertTurnWithinDeadline();

      const answer = streamState.segmentContent || streamState.fullContent;
      const usage = runResult.finalEvent.usage;
      if (turnBackend === 'code-agent' && usage?.source !== 'reported') {
        throw new Error('Coco runner completed without provider-reported usage');
      }
      const completionMetadata = this.completionMetadataForBackend(turnBackend, input.selectedModel, codexRunSettings, usage);
      let turnUsage = completionMetadata.usage;
      let turnCost = completionMetadata.cost;
      if (turnBackend === 'code-agent') {
        const uncommittedStep = Array.from(streamState.modelSteps.values()).find(step => !step.costCommitted);
        if (uncommittedStep) {
          throw new Error(`Coco model-step cost was not committed: ${uncommittedStep.stepId}`);
        }
        const stepSummary = summarizeCocoModelStepCosts(Array.from(streamState.modelSteps.values()), usage!);
        turnUsage = stepSummary.usage;
        turnCost = stepSummary.cost;
      } else if (this.modelGatewaySettlesRoomCost(turnBackend) && this.store.readRoomAIUsageForTurn) {
        try {
          const settledUsage = await this.store.readRoomAIUsageForTurn(input.roomId, turnId);
          if (settledUsage) {
            turnUsage = {
              ...(turnUsage || {}),
              promptTokens: settledUsage.promptTokens,
              completionTokens: settledUsage.completionTokens,
              totalTokens: settledUsage.totalTokens,
              cachedPromptTokens: settledUsage.cachedPromptTokens,
              cacheHitRate: settledUsage.promptTokens > 0
                ? Math.min(settledUsage.cachedPromptTokens, settledUsage.promptTokens) / settledUsage.promptTokens
                : 0,
              source: 'reported',
            };
            const calculatedCost = calculateAICost(input.selectedModel, turnUsage);
            turnCost = calculatedCost
              ? { ...calculatedCost, totalUsd: settledUsage.costUsd }
              : undefined;
          }
        } catch (error) {
          this.logger.warn('Unable to reconcile agent turn display cost with provider settlements', {
            error,
            roomId: input.roomId,
            turnId,
            backend: turnBackend,
          });
        }
      }

      const finalActiveId = streamState.activeMessageId;
      const hasVisibleText = streamState.nonEmptySegmentIds.size > 0;
      let finalMessage: Message | null = null;
      if (hasVisibleText) {
        if (turnBackend === 'code-agent') {
          finalMessage = streamState.completedAIMessageById.get(finalActiveId) || null;
          if (!finalMessage) {
            throw new Error(`Coco final AI segment has no model-step accounting: ${finalActiveId}`);
          }
        } else {
          finalMessage = {
            ...aiMessage!,
            id: finalActiveId,
            content: answer,
            status: 'complete',
            timestamp: streamState.activeMessageCreatedAt,
            updatedAt: this.now().toISOString(),
            aiModel: completionMetadata.aiModel,
            usage: turnUsage,
            cost: turnCost,
          };
        }
      }

      const deleteMessageIds = this.buildTerminalSegmentCleanup(streamState);

      await updatePhase('completing', 'Saving the result');
      assertTurnWithinDeadline();
      await stopTurnTimersForTerminal();
      if (room!.personalAgentOwnerId) assertTurnWithinDeadline();
      markTerminalClosing();
      if (!turnClaim || !this.store.finishCodeAgentTurn) {
        throw new Error('Atomic code-agent completion is unavailable');
      }
      const turnCompletedAt = this.now().toISOString();
      const terminal = await this.store.finishCodeAgentTurn({
        claim: turnClaim,
        outcome: 'complete',
        completedAt: turnCompletedAt,
        ...(finalMessage && turnBackend !== 'code-agent'
          ? {
              message: finalMessage,
              expectedMessageOwnership: this.aiStreamOwnership(finalMessage),
            }
          : {}),
        ...(finalMessage ? { finalMessageId: finalMessage.id } : {}),
        ...(deleteMessageIds.length > 0 ? { deleteMessageIds } : {}),
        sessionId: runResult.finalEvent.sessionId,
        backendTurnId: runResult.finalEvent.backendTurnId,
        ...(workspaceCheckpoint ? { workspaceCheckpoint } : {}),
        cost: this.modelGatewaySettlesRoomCost(turnBackend) ? null : (
          turnBackend === 'code-agent' ? null : (turnCost || null)
        ),
      });
      if (terminal.outcome === 'stale') {
        leaseLost = true;
        throw new Error('Workspace agent lease was lost before completion');
      }
      if (terminal.outcome === 'obsolete') {
        await this.recordTurnEvent('warn', 'code_agent.turn.superseded', input, turnId, turnStartedAtMs, {
          payload: { backend: turnBackend, messageId: finalActiveId },
        });
        return {
          success: false,
          messageId: aiMessageId,
          error: 'Agent response was superseded before completion',
        };
      }
      turnRecord = terminal.turn;
      finalMessage = terminal.message || finalMessage;
      const roomCostTotal = terminal.roomCostTotal;
      pendingTerminalRealtime = {
        kind: 'complete',
        turn: turnRecord,
        room: terminal.room,
        ...(finalMessage ? { message: finalMessage } : {}),
        roomCostTotal,
        ...(finalMessage ? { streamEnd: {
          messageId: finalActiveId,
          roomId: input.roomId,
          content: finalMessage.content,
          aiModel: finalMessage.aiModel,
          usage: finalMessage.usage,
          cost: finalMessage.cost,
          sessionCost: roomCostTotal,
        } } : {}),
      };
      await this.recordTurnEvent('info', 'code_agent.turn.completed', input, turnId, turnStartedAtMs, {
        sessionId: runResult.finalEvent.sessionId,
        provider: isCodexBackend(turnBackend) ? 'codex' : input.selectedModel.provider,
        model: isCodexBackend(turnBackend) ? codexRunSettings.model : input.selectedModel.id,
        costUsd: turnCost?.totalUsd,
        payload: {
          backend: turnBackend,
          messageId: finalActiveId,
          initialMessageId: aiMessageId,
          sessionId: runResult.finalEvent.sessionId,
          segmentCount: streamState.segmentIds.length,
          answerLength: answer.length,
          roomCostTotalUsd: roomCostTotal.totalUsd,
          codexRunSettings: isCodexBackend(turnBackend) ? codexRunSettings : undefined,
          usage: turnUsage,
          cost: turnCost,
        },
      });
      return { success: true, messageId: aiMessageId };
    } catch (error) {
      await deadlineTermination;
      freezeTurnDeadlineForTerminal();
      if (error instanceof CodeAgentSegmentSupersededError && error.outcome === 'stale') markLeaseLost();
      const activeAtFailure = this.activeTurns.get(input.roomId);
      const terminationReason = activeAtFailure?.turnId === turnId
        ? activeAtFailure.terminationReason
        : undefined;
      const openCodeInvalidToolLoop = error instanceof OpenCodeInvalidToolLoopError
        ? error
        : (terminationReason === 'invalid_tool_loop' ? new OpenCodeInvalidToolLoopError() : undefined);
      if (openCodeInvalidToolLoop) publicFailureMessage = openCodeInvalidToolLoop.message;
      const publicCodexError = error instanceof CodexConnectionError
        ? this.describeCodexConnectionError(error, input.clientId === room!.creatorId)
        : undefined;
      if (publicCodexError) publicFailureMessage = publicCodexError;
      if (isCodexBackend(turnBackend) && lastRunnerErrorSummary?.code === 'codex_auth_required') {
        publicFailureMessage = this.describeCodexAuthRequired(input.clientId === room!.creatorId);
      }
      const failedSegmentId = streamState?.activeMessageId || aiMessageId;
      const interruptedByUser = Boolean(activeAtFailure?.turnId === turnId && activeAtFailure.interruptedByUser);
      const userInterrupted = terminationReason
        ? terminationReason === 'user_interrupt'
        : interruptedByUser && !leaseLost && !turnTimedOut;
      if (userInterrupted) {
        publicFailureMessage = 'Agent task was interrupted by the user. Start a new task to continue.';
      }
      const codexOom = !userInterrupted && !terminationReason && !leaseLost && !turnTimedOut
        && isCodexBackend(turnBackend) && turnSandbox && lastRunnerErrorSummary?.code === 'runner_process_failure'
        && await this.sandboxService.wasCodexOomKilled?.(turnSandbox, this.now().getTime() - turnStartedAtMs)
          .catch(() => false);
      if (codexOom) {
        publicFailureMessage = 'The workspace ran out of memory and stopped Codex. Check any partial changes before retrying.';
      }
      const visibleFailureMessage = publicFailureMessage
        || `${this.displayBackendName(turnBackend)} task failed. Retry, or switch engines if the problem continues.`;
      const reportedError = new Error(visibleFailureMessage);
      const terminalOutcome = userInterrupted ? 'cancelled' as const : 'error' as const;
      const errorCode = userInterrupted
        ? 'turn_interrupted'
        : terminationReason === 'lease_lost' || (!terminationReason && leaseLost)
          ? 'room_lease_lost'
          : terminationReason === 'timeout' || (!terminationReason && turnTimedOut)
            ? 'turn_timeout'
            : codexOom ? 'codex_out_of_memory' : openCodeInvalidToolLoop?.code || 'turn_failed';
      const failureDetailLength = openCodeInvalidToolLoop
        ? openCodeInvalidToolLoop.message.length
        : lastRunnerErrorSummary?.detailLength ?? (error instanceof Error
          ? error.message.length
          : (typeof error === 'string' ? error.length : 0));
      this.logger.error('Code agent turn failed', {
        roomId: input.roomId,
        messageId: failedSegmentId,
        backend: turnBackend,
        errorCode,
        failureKind: openCodeInvalidToolLoop
          ? 'opencode_invalid_tool_loop'
          : (lastRunnerErrorSummary
              ? 'runner'
              : (error instanceof CodexConnectionError ? 'codex_connection' : 'application')),
        failureDetailLength,
        ...(lastRunnerErrorSummary ? { runnerErrorCode: lastRunnerErrorSummary.code } : {}),
      });
      await this.recordTurnEvent('error', 'code_agent.turn.failed', input, turnId, turnStartedAtMs, {
        errorCode,
        errorMessage: openCodeInvalidToolLoop || codexOom
          ? visibleFailureMessage
          : (lastRunnerErrorSummary?.message || visibleFailureMessage),
        payload: {
          backend: turnBackend,
          messageId: failedSegmentId,
          placeholderAnnounced,
          roomMarkedRunning,
          ...(lastRunnerErrorSummary ? {
            runnerErrorCode: lastRunnerErrorSummary.code,
            runnerErrorDetailLength: lastRunnerErrorSummary.detailLength,
          } : {}),
          ...(turnTimedOut ? { turnTimeoutMs: this.turnTimeoutMs } : {}),
          ...(openCodeInvalidToolLoop ? {
            invalidToolLoopCount: openCodeInvalidToolLoop.count,
            invalidToolLoopThreshold: openCodeInvalidToolLoop.threshold,
          } : {}),
          ...(error instanceof CodexConnectionError ? { codexConnectionErrorCode: error.code } : {}),
        },
      });
      if (placeholderAnnounced && aiMessage) {
        // Never retry a rejected model step as a successful, unaccounted text segment.
        let sealFailed = error instanceof CodeAgentSegmentSupersededError;
        if (streamState && turnClaim && !leaseLost && !sealFailed) {
          try {
            await this.sealCurrentSegment(input.roomId, turnClaim, aiMessage, streamState);
          } catch (sealError) {
            sealFailed = true;
            if (sealError instanceof CodeAgentSegmentSupersededError && sealError.outcome === 'stale') markLeaseLost();
            this.logger.warn('Unable to preserve partial text during code-agent failure', {
              roomId: input.roomId,
              turnId,
              messageId: failedSegmentId,
              reason: sealError instanceof CodeAgentSegmentSupersededError ? sealError.outcome : 'storage_error',
            });
          }
        }
        if (streamState && turnClaim && !leaseLost) {
          await this.flushInterruptedToolCalls(
            input.roomId,
            turnId,
            turnClaim,
            streamState,
            reportedError,
            aiMessage,
            turnBackend,
            { timedOut: turnTimedOut },
          )
            .catch(flushError => {
              this.logger.warn('Unable to persist every interrupted tool result', {
                error: flushError,
                roomId: input.roomId,
                turnId,
              });
            });
        }
        const content = visibleFailureMessage;
        const completedAt = this.now().toISOString();
        // Resolve an unsealed placeholder in the fenced terminal transaction.
        // A recovered or removed message yields an obsolete turn, not a second error.
        const canFinalizeExistingSegment = sealFailed || !streamState || (
          streamState.segmentIds.length === 1
          && streamState.nonEmptySegmentIds.size === 0
          && !streamState.hasToolHistory
        );
        const errorTargetId = canFinalizeExistingSegment
          ? (streamState?.activeMessageId || aiMessageId)
          : this.createId();
        const terminalErrorMessage: Message = stripAIStreamRecoveryMetadata({
          ...aiMessage,
          id: errorTargetId,
          content,
          status: 'error',
          isError: true,
          timestamp: canFinalizeExistingSegment
            ? (streamState?.activeMessageCreatedAt || aiMessage.timestamp)
            : completedAt,
          updatedAt: completedAt,
        });
        const deleteMessageIds = streamState
          ? this.buildTerminalSegmentCleanup(
              streamState,
              canFinalizeExistingSegment ? errorTargetId : undefined,
            )
          : [];
        let terminal: CodeAgentTurnTerminalResult = { outcome: 'stale' };
        if (!leaseLost && checkpointStarted && turnSandbox && !workspaceCheckpoint) {
          workspaceCheckpoint = await this.finalizeTurnWorkspaceCheckpoint(input.roomId, turnId, turnSandbox)
            .catch(checkpointError => ({
              schemaVersion: 1 as const,
              status: 'unavailable' as const,
              error: checkpointError instanceof Error ? checkpointError.message : String(checkpointError),
            }));
        }
        if (turnClaim && turnRecord && this.store.finishCodeAgentTurn) {
          await stopTurnHeartbeatForTerminal();
          markTerminalClosing();
          terminal = await this.store.finishCodeAgentTurn({
            claim: turnClaim,
            outcome: terminalOutcome,
            completedAt,
            finalMessageId: errorTargetId,
            ...(workspaceCheckpoint ? { workspaceCheckpoint } : {}),
            ...(deleteMessageIds.length > 0 ? { deleteMessageIds } : {}),
            ...(canFinalizeExistingSegment
              ? {
                  message: terminalErrorMessage,
                  expectedMessageOwnership: this.aiStreamOwnership(aiMessage),
                }
              : { appendMessage: terminalErrorMessage }),
          }).catch(saveError => {
            this.logger.error('Failed to persist atomic code-agent error state', {
              error: saveError,
              roomId: input.roomId,
              turnId,
              messageId: errorTargetId,
            });
            return { outcome: 'stale' as const };
          });
        }
        const persistedMessage = terminal.outcome === 'applied' ? terminal.message : undefined;
        if (terminal.outcome === 'stale') {
          leaseLost = true;
        }
        if (terminal.outcome !== 'stale') {
          turnRecord = terminal.turn;
          pendingTerminalRealtime = {
            kind: 'failed',
            turn: turnRecord,
            room: terminal.room,
            ...(persistedMessage ? { message: stripAIStreamRecoveryMetadata(persistedMessage) } : {}),
            streamError: {
              messageId: errorTargetId,
              error: content,
              roomId: input.roomId,
              persisted: Boolean(persistedMessage),
              ...(persistedMessage ? { message: stripAIStreamRecoveryMetadata(persistedMessage) } : {}),
            },
          };
        }
      }
      if (!callbackSent) {
        ack({ success: false, error: publicFailureMessage || `${this.displayBackendName(turnBackend)} task failed` });
      }
      return {
        success: false,
        ...(!publicFailureMessage && placeholderAnnounced && aiMessageId ? { messageId: aiMessageId } : {}),
        error: publicFailureMessage || `${this.displayBackendName(turnBackend)} task failed`,
      };
    } finally {
      const active = this.activeTurns.get(input.roomId);
      const isCurrentTurn = active?.turnId === turnId;
      const terminalClosing = isCurrentTurn ? active.terminalClosing : undefined;
      const shouldDrainQueue = Boolean(
        isCurrentTurn &&
        !leaseLost &&
        !active.interruptedByUser &&
        (!input.promptMessageId || placeholderAnnounced)
      );
      let ownsCleanupLease = false;
      let cleanupSucceeded = true;
      let releasedCleanupLease = roomLeaseFence === undefined;
      let cleanupLeaseReleaseThrew = false;
      let cleanupLeaseLost = false;
      let cleanupLeaseHeartbeat: ReturnType<typeof setInterval> | undefined;
      let cleanupLeaseRenewalChain: Promise<void> = Promise.resolve();
      const cleanupMutationAbortController = new AbortController();
      // E2B connect and setTimeout each receive this bound. Their combined
      // request budget stays strictly inside the freshly-renewed lease.
      const cleanupMutationRequestTimeoutMs = Math.max(
        1_000,
        Math.min(10_000, Math.floor((this.roomLeaseTtlMs - 2_000) / 2)),
      );
      const markCleanupLeaseLost = () => {
        cleanupLeaseLost = true;
        cleanupSucceeded = false;
        cleanupMutationAbortController.abort();
        markLeaseLost();
      };
      const renewCleanupLease = () => {
        cleanupLeaseRenewalChain = cleanupLeaseRenewalChain.then(async () => {
          if (
            cleanupLeaseLost
            || leaseLost
            || !isCurrentTurn
            || roomLeaseFence === undefined
            || !this.store.renewCodeAgentRoomLease
          ) {
            return;
          }
          try {
            const renewed = await this.store.renewCodeAgentRoomLease(
              input.roomId,
              turnId,
              this.leaseOwnerId,
              this.now().toISOString(),
              this.roomLeaseTtlMs,
              roomLeaseFence,
            );
            const cleanupLeaseSafetyMarginMs = 2_000;
            const requiredCleanupLeaseWindowMs = (2 * cleanupMutationRequestTimeoutMs) + cleanupLeaseSafetyMarginMs;
            const remainingCleanupLeaseMs = renewed
              ? Date.parse(renewed.expiresAt) - this.now().getTime()
              : 0;
            if (
              !renewed
              || renewed.fence !== roomLeaseFence
              || !Number.isFinite(remainingCleanupLeaseMs)
              || remainingCleanupLeaseMs <= requiredCleanupLeaseWindowMs
            ) {
              markCleanupLeaseLost();
            }
          } catch {
            markCleanupLeaseLost();
            this.logger.warn('Code-agent cleanup lease renewal failed', {
              roomId: input.roomId,
              turnId,
              leaseFence: roomLeaseFence,
            });
          }
        });
        return cleanupLeaseRenewalChain;
      };
      const stopCleanupLeaseHeartbeat = async () => {
        if (cleanupLeaseHeartbeat) {
          clearInterval(cleanupLeaseHeartbeat);
          cleanupLeaseHeartbeat = undefined;
        }
        await cleanupLeaseRenewalChain;
      };
      try {
        await stopTurnTimersForTerminal();
        if (isCurrentTurn && roomLeaseFence !== undefined) {
          if (
            !leaseLost
            && active.terminationReason !== 'lease_lost'
            && this.store.renewCodeAgentRoomLease
          ) {
            await renewCleanupLease();
            ownsCleanupLease = !cleanupLeaseLost && !leaseLost;
            if (ownsCleanupLease) {
              cleanupLeaseHeartbeat = setInterval(
                () => { void renewCleanupLease(); },
                Math.max(1_000, Math.min(CODE_AGENT_TURN_HEARTBEAT_MS, Math.floor(this.roomLeaseTtlMs / 3))),
              );
              cleanupLeaseHeartbeat.unref?.();
            }
          }
          if (!ownsCleanupLease) {
            cleanupSucceeded = false;
            markLeaseLost();
          }
        }
        if (runnerProcess) {
          await this.stopRunnerProcess(runnerProcess, input.roomId);
        }
        if (ownsCleanupLease) {
          await renewCleanupLease();
          ownsCleanupLease = !cleanupLeaseLost && !leaseLost;
        }
        if (turnSandbox && ownsCleanupLease) {
          if (checkpointStarted) {
            await this.sandboxService.discardWorkspaceCheckpoint?.(turnSandbox, turnId).catch(() => undefined);
          }
          await renewCleanupLease();
          ownsCleanupLease = !cleanupLeaseLost && !leaseLost;
          if (ownsCleanupLease) {
            try {
              await this.sandboxLifecycle.shortenSandboxAfterTurn(turnSandbox, {
                signal: cleanupMutationAbortController.signal,
                requestTimeoutMs: cleanupMutationRequestTimeoutMs,
                failClosed: true,
              });
            } catch {
              cleanupSucceeded = false;
              cleanupMutationAbortController.abort();
              this.logger.warn('Code-agent sandbox idle cleanup failed', {
                roomId: input.roomId,
                turnId,
                leaseFence: roomLeaseFence,
              });
            }
          }
        }
        if (isCurrentTurn && ownsCleanupLease) {
          await renewCleanupLease();
          ownsCleanupLease = !cleanupLeaseLost && !leaseLost;
        }
        if (isCurrentTurn && ownsCleanupLease) {
          try {
            await this.requeuePendingSteers(active);
          } catch {
            cleanupSucceeded = false;
            this.logger.warn('Code-agent pending steer cleanup failed', {
              roomId: input.roomId,
              turnId,
              leaseFence: roomLeaseFence,
            });
          }
        }
        if (isCurrentTurn) {
          this.rejectPendingControls(active, 'The target turn is no longer active');
        }
      } catch {
        cleanupSucceeded = false;
        this.logger.warn('Code-agent runtime cleanup failed', {
          roomId: input.roomId,
          turnId,
          leaseFence: roomLeaseFence,
        });
      } finally {
        await stopCleanupLeaseHeartbeat();
        cleanupMutationAbortController.abort();
        ownsCleanupLease = ownsCleanupLease && !cleanupLeaseLost && !leaseLost;
        if (roomLeaseFence !== undefined) {
          try {
            releasedCleanupLease = Boolean(await this.store.releaseCodeAgentRoomLease?.(
              input.roomId,
              turnId,
              this.leaseOwnerId,
              roomLeaseFence,
            ));
          } catch {
            releasedCleanupLease = false;
            cleanupLeaseReleaseThrew = true;
            this.logger.warn('Code-agent cleanup lease release failed', {
              roomId: input.roomId,
              turnId,
              leaseFence: roomLeaseFence,
            });
          }
        }
        if (ownsCleanupLease && !releasedCleanupLease) {
          leaseLost = true;
          cleanupSucceeded = false;
          if (!cleanupLeaseReleaseThrew) {
            this.logger.warn('Code-agent cleanup lease was not released', {
              roomId: input.roomId,
              turnId,
              leaseFence: roomLeaseFence,
            });
          }
        }
        if (isCurrentTurn) {
          this.activeTurns.delete(input.roomId);
          terminalClosing?.resolve();
        }
      }
      if (!releasedCleanupLease) {
        cleanupSucceeded = false;
      }
      const canEmitTerminalReadiness = Boolean(
        cleanupSucceeded
        && pendingTerminalRealtime
        && ownsCleanupLease
        && releasedCleanupLease
        && !leaseLost
        && !this.activeTurns.has(input.roomId)
      );
      if (canEmitTerminalReadiness && pendingTerminalRealtime) {
        this.emitter.to(pendingTerminalRealtime.turn.roomId).emit('agent_turn_updated', pendingTerminalRealtime.turn);
        if (pendingTerminalRealtime.kind === 'complete') {
          if (pendingTerminalRealtime.streamEnd) {
            this.emitter.to(input.roomId).emit('ai_stream_end', pendingTerminalRealtime.streamEnd);
          }
          this.emitter.to(input.roomId).emit('ai_cost_total', pendingTerminalRealtime.roomCostTotal);
          this.emitter.to(pendingTerminalRealtime.room.creatorId).emit('room_updated', pendingTerminalRealtime.room);
        } else {
          this.emitter.to(pendingTerminalRealtime.room.creatorId).emit('room_updated', pendingTerminalRealtime.room);
          this.emitter.to(input.roomId).emit('ai_stream_error', pendingTerminalRealtime.streamError);
        }
      }
      if (cleanupSucceeded && shouldDrainQueue && releasedCleanupLease && !leaseLost) {
        this.scheduleQueuedTurn(input.roomId);
      }
      if (canEmitTerminalReadiness && pendingTerminalRealtime) {
        const terminalMessage = pendingTerminalRealtime.message;
        if (pendingTerminalRealtime.room.personalAgentOwnerId && terminalMessage && this.options.onPersonalAgentTurnCompleted) {
          try {
            await this.options.onPersonalAgentTurnCompleted(pendingTerminalRealtime.room, terminalMessage);
          } catch (error) {
            this.logger.warn('Personal agent completion notification failed', { error, roomId: input.roomId, turnId });
          }
        }
      }
    }
  }

  async queueTurn(input: CodeAgentTurnInput, message: Message): Promise<{ success: boolean; message?: Message; code?: string; error?: string }> {
    if (!this.store.updateCodeAgentQueuedMessage || !this.store.claimNextCodeAgentQueuedMessage || !this.store.materializeCodeAgentQueuedMessage) {
      return { success: false, error: 'Queued agent inputs are unavailable' };
    }

    const now = this.now().toISOString();
    const queuedInput: CodeAgentQueuedInput = {
      state: 'queued',
      queuedAt: now,
      updatedAt: now,
      selectedModel: input.selectedModel,
      ...(input.codexRunSettings?.model ? { codexModel: input.codexRunSettings.model } : {}),
      ...(input.codexRunSettings?.reasoningEffort ? { codexReasoningEffort: input.codexRunSettings.reasoningEffort } : {}),
      ...(input.codexRunSettings?.permissionMode ? { codexPermissionMode: input.codexRunSettings.permissionMode } : {}),
      ...(input.codexRunSettings?.serviceTier ? { codexServiceTier: input.codexRunSettings.serviceTier } : {}),
      ...(input.maxContextMessages !== undefined ? { maxContextMessages: input.maxContextMessages } : {}),
      ...(input.requestedMode ? { requestedMode: input.requestedMode } : {}),
      ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
      ...(input.serverOrigin ? { serverOrigin: input.serverOrigin } : {}),
    };
    const queuedMessage: Message = {
      ...message,
      codeAgentQueuedInput: queuedInput,
    };
    const appendResult = await this.store.appendMessageIdempotent(queuedMessage);
    if (!appendResult) {
      const room = await this.store.getRoomById(input.roomId);
      if (room?.personalAgentTaskControl) {
        return stoppedPersonalTask(room.personalAgentTaskControl);
      }
      return { success: false, error: 'Failed to save queued agent input' };
    }
    if ('removed' in appendResult) return removedPersonalInput;
    const persistedMessage = appendResult.message;
    if (appendResult.room.personalAgentOwnerId && !appendResult.inserted) {
      if (!samePersonalInput(persistedMessage, message) || persistedMessage.content.trim().startsWith(jevActionPrefix)) {
        return { success: false, error: 'A different message was already sent with this ID' };
      }
      if (!persistedMessage.codeAgentQueuedInput && !persistedMessage.turnId) {
        return { success: false, error: 'This message has no confirmed delivery. Send it again as a new message.' };
      }
    }
    if (appendResult.inserted) {
      this.emitter.to(appendResult.room.creatorId).emit('room_updated', appendResult.room);
    }

    // Queue is also valid in the completion race: it becomes the next turn immediately.
    if (!this.activeTurns.has(input.roomId)) {
      this.scheduleQueuedTurn(input.roomId);
    }
    return { success: true, message: persistedMessage };
  }

  async editQueuedTurn(roomId: string, clientId: string, messageId: string, content: string): Promise<CodeAgentControlAck> {
    const message = await this.readOwnedQueuedMessage(roomId, clientId, messageId, 'queued');
    const trimmed = content.trim();
    if (!message || !message.codeAgentQueuedInput) {
      return { success: false, error: 'Queued agent input is no longer editable' };
    }
    if (!trimmed) {
      return { success: false, error: 'Queued agent input cannot be empty' };
    }
    const updatedAt = this.now().toISOString();
    const result = await this.store.updateCodeAgentQueuedMessage?.(roomId, messageId, {
      expectedState: 'queued',
      content: trimmed,
      updatedAt,
      queuedInput: { ...message.codeAgentQueuedInput, updatedAt, lastError: undefined },
    });
    return this.emitQueuedMessageTransition(roomId, result, 'Queued agent input is no longer editable');
  }

  async cancelQueuedTurn(roomId: string, clientId: string, messageId: string): Promise<CodeAgentControlAck> {
    const message = await this.readOwnedQueuedMessage(roomId, clientId, messageId, 'queued');
    if (!message) {
      return { success: false, error: 'Queued agent input is no longer cancellable' };
    }
    const result = await this.store.deleteCodeAgentQueuedMessage?.(roomId, messageId, 'queued');
    if (!result?.deleted) {
      return { success: false, error: 'Queued agent input is no longer cancellable' };
    }
    this.emitter.to(result.room.creatorId).emit('room_updated', result.room);
    return { success: true };
  }

  async steerQueuedTurn(roomId: string, clientId: string, messageId: string): Promise<CodeAgentControlAck> {
    const message = await this.readOwnedQueuedMessage(roomId, clientId, messageId, 'queued');
    if (!message?.codeAgentQueuedInput) {
      return { success: false, error: 'Queued agent input is no longer available to steer' };
    }
    if (message.codeAgentImageMessageIds?.length) {
      return { success: false, error: 'Queued image inputs must run as the next turn' };
    }
    const steeringAt = this.now().toISOString();
    const steering = await this.store.updateCodeAgentQueuedMessage?.(roomId, messageId, {
      expectedState: 'queued',
      updatedAt: steeringAt,
      queuedInput: { ...message.codeAgentQueuedInput, state: 'steering', updatedAt: steeringAt, lastError: undefined },
    });
    const steeringAck = this.emitQueuedMessageTransition(roomId, steering, 'Queued agent input is no longer available to steer');
    if (!steeringAck.success) {
      return steeringAck;
    }

    const response = await this.steerTurn(roomId, clientId, message.content, messageId);
    const latest = steering?.updatedMessage?.codeAgentQueuedInput;
    if (!response.success) {
      const updatedAt = this.now().toISOString();
      const settled = await this.store.updateCodeAgentQueuedMessage?.(roomId, messageId, {
        expectedState: 'steering',
        updatedAt,
        queuedInput: {
          ...(latest || message.codeAgentQueuedInput),
          state: 'queued',
          updatedAt,
          lastError: response.error,
        },
      });
      this.emitQueuedMessageTransition(roomId, settled, response.error || 'Unable to settle queued steer input');
      if (!this.activeTurns.has(roomId)) {
        this.scheduleQueuedTurn(roomId);
      }
    }
    return response;
  }

  async resumeQueuedTurns(): Promise<void> {
    const roomIds = await this.store.findRoomsWithQueuedCodeAgentMessages?.() || [];
    for (const roomId of roomIds) {
      this.scheduleQueuedTurn(roomId);
    }
  }

  async interruptTurn(roomId: string, clientId: string, reason?: string, expectedTurnId?: string): Promise<CodeAgentControlAck> {
    const active = this.activeTurns.get(roomId);
    if (!active || (expectedTurnId !== undefined && active.turnId !== expectedTurnId) || (active.personalAgent && active.terminalClosing)) {
      return { success: false, error: 'No agent turn is running in this workspace' };
    }
    if (active.clientId !== clientId) {
      this.logger.info('Code agent interrupt requested by another room member', { roomId, startedBy: active.clientId, requestedBy: clientId });
    }
    if (codeAgentBackendSupportsInterrupt(active.backend)) {
      if (
        active.terminationReason === 'lease_lost'
        || active.terminationReason === 'timeout'
        || active.terminationReason === 'invalid_tool_loop'
      ) {
        return { success: true };
      }
      active.interruptedByUser = true;
      if (!active.terminationReason) active.terminationReason = 'user_interrupt';
      const response = await this.writeActiveControl(roomId, {
        schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
        type: 'interrupt',
        turnId: active.turnId,
        ...(reason ? { reason } : {}),
      }, { timeoutMs: CODE_AGENT_INTERRUPT_CONTROL_TIMEOUT_MS });
      if (response.success) {
        if (active.process) {
          void this.ensureInterruptedRunnerStops(active, roomId, active.process);
        }
        return response;
      }
      await this.terminateActiveRunner(active, roomId);
      return { success: true };
    }
    if (active.backend === 'codex') {
      if (
        active.terminationReason === 'lease_lost'
        || active.terminationReason === 'timeout'
        || active.terminationReason === 'invalid_tool_loop'
      ) {
        return { success: true };
      }
      active.interruptedByUser = true;
      if (!active.terminationReason) active.terminationReason = 'user_interrupt';
      if (active.process) {
        await this.stopRunnerProcess(active.process, roomId);
        return { success: true };
      }
      return { success: true };
    }
    return { success: false, error: 'The current engine does not support interactive interrupt yet' };
  }

  async steerTurn(roomId: string, clientId: string, prompt: string, messageId?: string): Promise<CodeAgentControlAck> {
    const active = this.activeTurns.get(roomId);
    if (!active) {
      return { success: false, error: 'No agent turn is running in this workspace' };
    }
    if (active.personalAgent) {
      return { success: false, error: 'Send a follow-up for the next turn' };
    }
    if (!codeAgentBackendSupportsSteer(active.backend)) {
      return { success: false, error: 'The current engine does not support turn steering' };
    }
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      return { success: false, error: 'Steer prompt is required' };
    }
    if (active.clientId !== clientId) {
      this.logger.info('Code agent steer requested by another room member', { roomId, startedBy: active.clientId, requestedBy: clientId });
    }
    if (messageId) {
      active.pendingSteerMessageIds.add(messageId);
    }
    const response = await this.writeActiveControl(roomId, {
      schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
      type: 'steer',
      turnId: active.turnId,
      ...(messageId ? { messageId } : {}),
      prompt: trimmedPrompt,
    });
    if (!response.success && messageId) {
      active.pendingSteerMessageIds.delete(messageId);
    }
    return response;
  }

  async respondToApproval(
    roomId: string,
    clientId: string,
    approvalId: string,
    decision: CodeAgentRunnerApprovalDecision
  ): Promise<CodeAgentControlAck> {
    const active = this.activeTurns.get(roomId);
    if (!active) {
      return { success: false, error: 'No agent turn is running in this workspace' };
    }
    if (!codeAgentBackendSupportsApprovals(active.backend)) {
      return { success: false, error: 'The current engine does not support interactive approval' };
    }
    if (active.clientId !== clientId) {
      const member = await this.store.getRoomMember(roomId, clientId);
      if (member?.role !== 'owner' && member?.role !== 'admin') {
        return { success: false, error: 'Only the task starter, room owner, or room admin can respond to this approval' };
      }
      this.logger.info('Code agent approval response authorized for room manager', { roomId, startedBy: active.clientId, requestedBy: clientId, approvalId, role: member.role });
    }
    return this.writeActiveControl(roomId, {
      schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
      type: 'approval_response',
      turnId: active.turnId,
      approvalId,
      decision,
    });
  }

  async listCodexThreads(input: {
    roomId: string;
    clientId: string;
    cursor?: string | null;
    limit?: number;
    searchTerm?: string;
  }): Promise<CodeAgentThreadListResult> {
    const prepared = await this.prepareCodexThreadQuery(input.roomId, input.clientId);
    const request: CodeAgentRunnerThreadListRequest = {
      schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
      type: 'thread_list',
      roomId: input.roomId,
      clientId: input.clientId,
      workspace: prepared.sandbox.workspace,
      cursor: input.cursor || null,
      limit: input.limit,
      searchTerm: input.searchTerm,
    };
    const event = await this.runCodexThreadQuery<CodeAgentRunnerThreadListResultEvent>({
      codexClientId: prepared.room.creatorId,
      sandbox: prepared.sandbox,
      request,
      expectedType: 'thread_list_result',
    });
    return {
      threads: event.threads,
      nextCursor: event.nextCursor,
      backwardsCursor: event.backwardsCursor,
    };
  }

  async readCodexThread(input: {
    roomId: string;
    clientId: string;
    threadId: string;
    includeTurns?: boolean;
  }): Promise<CodeAgentThreadReadResult> {
    const prepared = await this.prepareCodexThreadQuery(input.roomId, input.clientId);
    const request: CodeAgentRunnerThreadReadRequest = {
      schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
      type: 'thread_read',
      roomId: input.roomId,
      clientId: input.clientId,
      workspace: prepared.sandbox.workspace,
      threadId: input.threadId,
      includeTurns: input.includeTurns,
    };
    const event = await this.runCodexThreadQuery<CodeAgentRunnerThreadReadResultEvent>({
      codexClientId: prepared.room.creatorId,
      sandbox: prepared.sandbox,
      request,
      expectedType: 'thread_read_result',
    });
    return { thread: event.thread };
  }

  async restoreWorkspaceCheckpoint(input: {
    roomId: string;
    clientId: string;
    turnId: string;
    targetBoundary?: CodeAgentCheckpointBoundary;
  }): Promise<CodeAgentCheckpointRestoreResult> {
    if (this.activeTurns.has(input.roomId)) {
      return { success: false, error: 'Wait for the current agent turn to finish before restoring a checkpoint' };
    }
    const room = await this.store.getRoomById(input.roomId);
    const member = room ? await this.store.getRoomMember(input.roomId, input.clientId) : null;
    const validation = this.validateRoom(room, input.clientId, member?.role);
    if (!validation.success || !room) return { success: false, error: validation.error || 'Room not found' };
    if (this.resolveTurnBackend(room) !== 'codex-app-server') {
      return { success: false, error: 'Exact checkpoint restore currently requires Codex app-server' };
    }
    if (
      !this.store.readCodeAgentCheckpointRestorePlan
      || !this.store.acquireCodeAgentRoomLease
      || !this.store.renewCodeAgentRoomLease
      || !this.store.commitCodeAgentCheckpointRestore
      || !this.sandboxService.previewWorkspaceCheckpoint
      || !this.sandboxService.restoreWorkspaceCheckpoint
    ) {
      return { success: false, error: 'Workspace checkpoint restore is unavailable' };
    }

    const restoreId = this.createId();
    const leaseTurnId = `checkpoint_restore_${restoreId}`;
    const restoreLeaseTtlMs = Math.max(this.roomLeaseTtlMs, 5 * 60 * 1000);
    const lease = await this.store.acquireCodeAgentRoomLease(
      input.roomId,
      leaseTurnId,
      this.leaseOwnerId,
      this.now().toISOString(),
      restoreLeaseTtlMs,
    );
    if (!lease) return { success: false, error: 'The workspace is busy' };

    let restoreLeaseLost = false;
    let leaseRenewalChain = Promise.resolve();
    const queueLeaseRenewal = () => {
      leaseRenewalChain = leaseRenewalChain.then(async () => {
        if (restoreLeaseLost) return;
        const renewed = await this.store.renewCodeAgentRoomLease!(
          input.roomId,
          lease.turnId,
          lease.ownerId,
          this.now().toISOString(),
          restoreLeaseTtlMs,
          lease.fence,
        );
        if (!renewed || renewed.fence !== lease.fence) {
          restoreLeaseLost = true;
        }
      }).catch(error => {
        restoreLeaseLost = true;
        this.logger.error('Failed to renew workspace revision restore lease', {
          error,
          roomId: input.roomId,
          turnId: input.turnId,
          leaseFence: lease.fence,
        });
      });
      return leaseRenewalChain;
    };
    const requireLiveRestoreLease = async () => {
      await queueLeaseRenewal();
      if (restoreLeaseLost) throw new Error('The workspace revision restore lease was lost');
    };
    const leaseHeartbeat = setInterval(
      () => { void queueLeaseRenewal(); },
      Math.max(10_000, Math.min(60_000, Math.floor(restoreLeaseTtlMs / 3))),
    );
    leaseHeartbeat.unref?.();

    type LoadedRestoreStep = CodeAgentCheckpointRestoreStep & {
      archive: CodeAgentWorkspaceCheckpointArchive;
      paths: string[];
    };
    let plan: CodeAgentCheckpointRestorePlan | null = null;
    let appliedSteps: LoadedRestoreStep[] = [];
    let turnSandbox: CodeAgentSandboxHandle | null = null;
    const rollbackAppliedSteps = async () => {
      if (!turnSandbox || appliedSteps.length === 0) return;
      const rollbackSteps = [...appliedSteps].reverse();
      for (const step of rollbackSteps) {
        const inverse = step.direction === 'before' ? 'after' : 'before';
        if (step.paths.length === 0) continue;
        const preview = await this.sandboxService.previewWorkspaceCheckpoint!(
          turnSandbox,
          step.archive,
          inverse,
        );
        if (preview.conflictPaths.length > 0 || preview.unavailablePaths.length > 0) {
          throw new Error(`Workspace revision rollback conflicted at ${[...preview.conflictPaths, ...preview.unavailablePaths].join(', ')}`);
        }
        await this.sandboxService.restoreWorkspaceCheckpoint!(
          turnSandbox,
          step.archive,
          step.paths,
          inverse,
        );
      }
      appliedSteps = [];
    };
    try {
      plan = await this.store.readCodeAgentCheckpointRestorePlan(
        input.roomId,
        input.turnId,
        input.targetBoundary || 'before',
      );
      if (!plan) {
        return { success: false, error: 'This turn is not connected to the workspace revision graph' };
      }
      const targetBackend = plan.targetBackend || (plan.targetBackendSessionId ? 'codex-app-server' : undefined);
      if (
        targetBackend === 'codex-app-server'
        && Boolean(plan.targetBackendSessionId) !== Boolean(plan.targetBackendLastTurnId)
      ) {
        return { success: false, error: 'This checkpoint predates the recorded Codex turn boundary and cannot restore context safely' };
      }
      if (plan.alreadyAtTarget) {
        return {
          success: true,
          restoredPaths: [],
          conflictPaths: [],
          unavailablePaths: [],
          sourceRevisionId: plan.currentRevisionId,
          targetRevisionId: plan.targetRevisionId,
          resultRevisionId: plan.currentRevisionId,
          alreadyAtTarget: true,
        };
      }

      const getObject = this.options.mediaObjectStorage?.getMediaObject;
      const loadedSteps: LoadedRestoreStep[] = [];
      for (const step of plan.steps) {
        const manifest = step.checkpoint.manifest;
        if (!manifest || manifest.files.some(file => !file.restorable)) {
          return { success: false, error: `Workspace revision ${step.revisionId} is incomplete` };
        }
        const paths = manifest.files.map(file => file.path);
        let archive: CodeAgentWorkspaceCheckpointArchive;
        if (paths.length === 0) {
          archive = { body: Buffer.from('{}'), byteSize: 2, manifest };
        } else {
          if (!step.checkpoint.objectKey || !getObject) {
            return { success: false, error: `Workspace archive for revision ${step.revisionId} is unavailable` };
          }
          const object = await getObject.call(this.options.mediaObjectStorage, step.checkpoint.objectKey);
          archive = { body: object.body, byteSize: object.byteSize, manifest };
        }
        loadedSteps.push({ ...step, archive, paths });
      }

      const sandbox = await this.sandboxLifecycle.ensureReadySandbox(input.roomId, input.clientId);
      if (!sandbox.ok) return { success: false, error: this.describeSandboxFailure(sandbox) };
      turnSandbox = sandbox.handle;
      await requireLiveRestoreLease();
      const restoredPathSet = new Set<string>();
      for (const step of loadedSteps) {
        if (step.paths.length === 0) {
          appliedSteps.push(step);
          continue;
        }
        const preview = await this.sandboxService.previewWorkspaceCheckpoint(
          turnSandbox,
          step.archive,
          step.direction,
        );
        if (
          preview.conflictPaths.length > 0
          || preview.unavailablePaths.length > 0
          || preview.safePaths.length !== step.paths.length
        ) {
          await rollbackAppliedSteps();
          return {
            success: false,
            error: 'Workspace changed outside the selected revision path; no files or Codex context were changed',
            restoredPaths: [],
            conflictPaths: preview.conflictPaths,
            unavailablePaths: preview.unavailablePaths,
            sourceRevisionId: plan.currentRevisionId,
            targetRevisionId: plan.targetRevisionId,
          };
        }
        await this.sandboxService.restoreWorkspaceCheckpoint(
          turnSandbox,
          step.archive,
          step.paths,
          step.direction,
        );
        step.paths.forEach(path => restoredPathSet.add(path));
        appliedSteps.push(step);
        await requireLiveRestoreLease();
      }

      let sessionId: string | undefined;
      if (targetBackend === 'codex-app-server' && plan.targetBackendSessionId) {
        const request: CodeAgentRunnerThreadForkRequest = {
          schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
          type: 'thread_fork',
          roomId: input.roomId,
          clientId: input.clientId,
          workspace: sandbox.handle.workspace,
          threadId: plan.targetBackendSessionId,
          lastTurnId: plan.targetBackendLastTurnId,
        };
        const event = await this.runCodexThreadQuery<CodeAgentRunnerThreadForkResultEvent>({
          codexClientId: room.creatorId,
          sandbox: sandbox.handle,
          request,
          expectedType: 'thread_fork_result',
        });
        sessionId = event.threadId;
        await requireLiveRestoreLease();
      }

      const resultRevisionId = `restore:${restoreId}`;
      const restoredPaths = Array.from(restoredPathSet).sort();
      await requireLiveRestoreLease();
      const committed = await this.store.commitCodeAgentCheckpointRestore({
        roomId: input.roomId,
        checkpointTurnId: input.turnId,
        restoreId,
        restoredByClientId: input.clientId,
        lease,
        sourceRevisionId: plan.currentRevisionId,
        targetRevisionId: plan.targetRevisionId,
        resultRevisionId,
        targetBoundary: plan.targetBoundary,
        ...(sessionId ? { sessionId } : {}),
        ...(sessionId && plan.targetBackendLastTurnId ? { lastTurnId: plan.targetBackendLastTurnId } : {}),
        restoredPaths,
        conflictPaths: [],
        unavailablePaths: [],
        restoredAt: this.now().toISOString(),
      });
      if (!committed) {
        await rollbackAppliedSteps();
        return { success: false, error: 'The checkpoint restore lost its workspace lease' };
      }
      appliedSteps = [];
      this.emitter.to(committed.room.creatorId).emit('room_updated', committed.room);
      return {
        success: true,
        restoredPaths,
        conflictPaths: [],
        unavailablePaths: [],
        ...(sessionId ? { sessionId } : {}),
        sourceRevisionId: plan.currentRevisionId,
        targetRevisionId: plan.targetRevisionId,
        resultRevisionId: committed.revision.id,
      };
    } catch (error) {
      await rollbackAppliedSteps().catch(rollbackError => {
        this.logger.error('Failed to roll back workspace after checkpoint restore error', { rollbackError, roomId: input.roomId, turnId: input.turnId });
      });
      this.logger.error('Failed to restore code-agent workspace checkpoint', { error, roomId: input.roomId, turnId: input.turnId });
      return { success: false, error: error instanceof Error ? error.message : 'Failed to restore workspace checkpoint' };
    } finally {
      clearInterval(leaseHeartbeat);
      await leaseRenewalChain;
      await this.store.releaseCodeAgentRoomLease?.(input.roomId, lease.turnId, lease.ownerId, lease.fence);
    }
  }

  private async finalizeTurnWorkspaceCheckpoint(
    roomId: string,
    turnId: string,
    sandbox: CodeAgentSandboxHandle
  ): Promise<CodeAgentWorkspaceCheckpointRecord> {
    try {
      const archive = await this.sandboxService.finalizeWorkspaceCheckpoint!(sandbox, turnId);
      if (archive.manifest.files.length === 0) {
        return { schemaVersion: 1, status: 'ready', manifest: archive.manifest, archiveByteSize: 0 };
      }
      const objectKey = `code-agent-checkpoints/v1/${encodeURIComponent(roomId)}/${encodeURIComponent(turnId)}.tar.gz`;
      await this.options.mediaObjectStorage!.putMediaObject({
        objectKey,
        body: archive.body,
        mimeType: 'application/gzip',
        byteSize: archive.byteSize,
      });
      return {
        schemaVersion: 1,
        status: 'ready',
        objectKey,
        archiveByteSize: archive.byteSize,
        manifest: archive.manifest,
      };
    } catch (error) {
      this.logger.error('Failed to finalize workspace checkpoint', { error, roomId, turnId, sandboxId: sandbox.id });
      return {
        schemaVersion: 1,
        status: 'unavailable',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async stopRunnerProcess(runnerProcess: CodeAgentRunnerProcess, roomId: string) {
    await runnerProcess.stop().catch(error => {
      this.logger.warn('Failed to stop code agent runner process', { error, roomId });
    });
  }

  private async terminateRunnerProcess(runnerProcess: CodeAgentRunnerProcess, roomId: string) {
    const terminate = runnerProcess.terminate?.bind(runnerProcess) || runnerProcess.stop.bind(runnerProcess);
    await terminate().catch(error => {
      this.logger.warn('Failed to terminate code agent runner at its application deadline', { error, roomId });
    });
  }

  private async terminateActiveRunner(active: ActiveCodeAgentTurn, roomId: string): Promise<boolean> {
    const runnerProcess = active.process;
    if (!runnerProcess) {
      return false;
    }
    active.process = undefined;
    await this.terminateRunnerProcess(runnerProcess, roomId);
    return true;
  }

  private async ensureInterruptedRunnerStops(
    active: ActiveCodeAgentTurn,
    roomId: string,
    runnerProcess: CodeAgentRunnerProcess,
  ): Promise<void> {
    const completed = runnerProcess.completed
      ? runnerProcess.completed.then(() => undefined, () => undefined)
      : undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>(resolve => {
      graceTimer = setTimeout(resolve, CODE_AGENT_INTERRUPT_GRACE_TIMEOUT_MS);
      graceTimer.unref?.();
    });
    try {
      await Promise.race(completed ? [completed, grace] : [grace]);
    } finally {
      if (graceTimer) clearTimeout(graceTimer);
    }
    if (this.activeTurns.get(roomId) === active && active.process === runnerProcess && active.interruptedByUser) {
      await this.terminateActiveRunner(active, roomId);
    }
  }

  private async writeActiveControl(
    roomId: string,
    request: CodeAgentRunnerControlRequest,
    options: { timeoutMs?: number } = {},
  ): Promise<CodeAgentControlAck> {
    const active = this.activeTurns.get(roomId);
    const stdin = active?.process?.stdin;
    if (!active || !stdin) {
      return { success: false, error: 'The running agent is not ready for control input' };
    }
    const controlId = this.createId();
    const timeoutMs = options.timeoutMs ?? 10_000;
    const result = new Promise<CodeAgentControlAck>(resolve => {
      const timeout = setTimeout(() => {
        active.pendingControls.delete(controlId);
        resolve({ success: false, error: 'Timed out waiting for the running agent to accept control input' });
      }, timeoutMs);
      active.pendingControls.set(controlId, { resolve, timeout });
    });
    try {
      const write = writeCodeAgentRunnerRequest(stdin, { ...request, controlId });
      const response = await Promise.race([
        write.then(() => undefined),
        result,
      ]);
      return response || await result;
    } catch (error) {
      const pending = active.pendingControls.get(controlId);
      if (pending) {
        clearTimeout(pending.timeout);
        active.pendingControls.delete(controlId);
      }
      this.logger.warn('Failed to write code agent control request', {
        error,
        roomId,
        turnId: active.turnId,
        requestType: request.type,
      });
      return { success: false, error: 'Failed to send control request to the running agent' };
    }
  }

  private async prepareCodexThreadQuery(roomId: string, clientId: string): Promise<{ room: Room; sandbox: CodeAgentSandboxHandle }> {
    if (this.activeTurns.has(roomId)) {
      throw new Error('Codex thread browser is available after the current turn finishes');
    }
    const room = await this.store.getRoomById(roomId);
    const member = room ? await this.store.getRoomMember(roomId, clientId) : null;
    const validation = this.validateRoom(room, clientId, member?.role);
    if (!validation.success || !room) {
      throw new Error(validation.error || 'Room not found');
    }
    const backend = this.resolveTurnBackend(room);
    if (backend !== 'codex-app-server') {
      throw new Error('Codex thread browser requires the Codex engine');
    }
    const sandbox = await this.sandboxLifecycle.ensureReadySandbox(roomId, clientId);
    if (!sandbox.ok) {
      throw new Error(this.describeSandboxFailure(sandbox));
    }
    return { room, sandbox: sandbox.handle };
  }

  private async runCodexThreadQuery<T extends CodeAgentRunnerThreadListResultEvent | CodeAgentRunnerThreadReadResultEvent | CodeAgentRunnerThreadForkResultEvent>(input: {
    codexClientId: string;
    sandbox: CodeAgentSandboxHandle;
    request: CodeAgentRunnerThreadListRequest | CodeAgentRunnerThreadReadRequest | CodeAgentRunnerThreadForkRequest;
    expectedType: T['type'];
  }): Promise<T> {
    if (this.options.codexBackendEnabled === false) {
      throw new Error('Codex CLI backend is not enabled');
    }
    const connectionService = this.options.codexConnectionService;
    if (!connectionService) {
      throw new Error('Codex connection service is not configured');
    }
    if (!this.sandboxService.writeSecretFile || !this.sandboxService.deleteSecretFile) {
      throw new Error('Codex backend requires sandbox secret file support');
    }

    const queryId = this.createId();
    try {
      type CodexThreadQueryReauthResult = { type: 'reauth_required'; message: string };
      const result = await connectionService.withCodexAuth<T | CodexThreadQueryReauthResult>(input.codexClientId, queryId, async (authJson, snapshot) => {
        const authPath = this.codexSecretFilePath(queryId, 'auth.json');
        const refreshedAuthPath = this.codexSecretFilePath(queryId, 'refreshed-auth.json');
        let refreshedAuthJson: string | undefined;
        try {
          await this.sandboxService.writeSecretFile!(input.sandbox, {
            path: authPath,
            content: authJson,
          });
          const runnerEnv = {
            PYTHONUNBUFFERED: '1',
            ...(this.options.runnerEnv || {}),
            ...(this.options.runnerEnvByBackend?.['codex-app-server'] || {}),
            ROOMTALK_CODEX_AUTH_JSON_PATH: authPath,
            ROOMTALK_CODEX_REFRESHED_AUTH_JSON_PATH: refreshedAuthPath,
            ROOMTALK_CODEX_AUTH_VERSION: String(snapshot.authVersion),
          };
          const runnerProcess = this.options.runnerClient === 'daemon'
            ? await this.startDaemonProcess(input.sandbox, runnerEnv)
            : await this.sandboxService.startRunner({
                handle: input.sandbox,
                command: DEFAULT_CODEX_APP_SERVER_RUNNER_COMMAND,
                env: runnerEnv,
                timeoutMs: 0,
              });
          try {
            let result: T;
            try {
              result = this.options.runnerClient === 'daemon'
                ? await this.collectCodexDaemonThreadQueryResult<T>(runnerProcess, input.request, input.expectedType, runnerEnv)
                : await this.collectCodexThreadQueryResult<T>(runnerProcess, input.request, input.expectedType);
            } catch (error) {
              if (error instanceof CodeAgentThreadQueryRunnerError) {
                const summary = summarizeCodeAgentRunnerError(error.event, { backend: 'codex-app-server' });
                if (summary.code === 'codex_auth_required') {
                  const publicMessage = this.describeCodexAuthRequired(input.request.clientId === input.codexClientId);
                  return {
                    result: { type: 'reauth_required' as const, message: publicMessage },
                    reauthRequired: true,
                  };
                }
                throw new Error(summary.message);
              }
              throw error;
            }
            refreshedAuthJson = await this.readOptionalCodexRefreshedAuth(input.sandbox, refreshedAuthPath);
            return {
              result,
              ...(refreshedAuthJson ? { refreshedAuthJson } : {}),
            };
          } finally {
            if (this.options.runnerClient !== 'daemon') {
              await this.stopRunnerProcess(runnerProcess, input.request.roomId);
            }
          }
        } finally {
          await Promise.all([
            this.deleteCodexSecretFile(input.sandbox, authPath),
            this.deleteCodexSecretFile(input.sandbox, refreshedAuthPath),
          ]);
        }
      });
      if (result.type === 'reauth_required') {
        throw new Error(result.message);
      }
      return result;
    } catch (error) {
      if (error instanceof CodexConnectionError) {
        throw new Error(this.describeCodexConnectionError(
          error,
          input.request.clientId === input.codexClientId
        ));
      }
      throw error;
    }
  }

  private async startDaemonProcess(
    sandbox: CodeAgentSandboxHandle,
    env: Record<string, string>
  ): Promise<CodeAgentRunnerProcess> {
    if (!this.options.daemonRegistry) {
      throw new Error('Daemon process registry is not configured');
    }
    return this.options.daemonRegistry.ensure({
      handle: sandbox,
      command: this.daemonCommand(),
      env,
      start: daemonEnv => this.sandboxService.startRunner({
        handle: sandbox,
        command: this.daemonCommand(),
        env: daemonEnv,
        timeoutMs: 0,
      }),
    });
  }

  private async collectCodexDaemonThreadQueryResult<T extends CodeAgentRunnerThreadListResultEvent | CodeAgentRunnerThreadReadResultEvent | CodeAgentRunnerThreadForkResultEvent>(
    runnerProcess: CodeAgentRunnerProcess,
    request: CodeAgentRunnerThreadListRequest | CodeAgentRunnerThreadReadRequest | CodeAgentRunnerThreadForkRequest,
    expectedType: T['type'],
    runnerEnv: Record<string, string>
  ): Promise<T> {
    if (!this.options.daemonRunnerClient) {
      throw new Error('Daemon runner client is not configured');
    }
    return this.options.daemonRunnerClient.query<T>(runnerProcess, request, expectedType, runnerEnv);
  }

  private async collectCodexThreadQueryResult<T extends CodeAgentRunnerThreadListResultEvent | CodeAgentRunnerThreadReadResultEvent | CodeAgentRunnerThreadForkResultEvent>(
    runnerProcess: CodeAgentRunnerProcess,
    request: CodeAgentRunnerThreadListRequest | CodeAgentRunnerThreadReadRequest | CodeAgentRunnerThreadForkRequest,
    expectedType: T['type']
  ): Promise<T> {
    if (!runnerProcess.stdin || !runnerProcess.stdout || !runnerProcess.completed) {
      throw new Error('Codex thread browser requires a runner process with stdin, stdout, and completion');
    }
    await writeCodeAgentRunnerRequest(runnerProcess.stdin, request);
    const parser = new CodeAgentRunnerJsonlParser();
    let result: T | undefined;
    for await (const chunk of runnerProcess.stdout) {
      for (const event of parser.push(bufferToString(chunk))) {
        if (event.type === 'error') {
          throw new CodeAgentThreadQueryRunnerError(event);
        }
        if (event.type === expectedType) {
          result = event as T;
        }
      }
    }
    for (const event of parser.flush()) {
      if (event.type === 'error') {
        throw new CodeAgentThreadQueryRunnerError(event);
      }
      if (event.type === expectedType) {
        result = event as T;
      }
    }
    const completed = await runnerProcess.completed;
    if (completed.exitCode !== 0) {
      throw new Error(`Codex thread browser exited with code ${completed.exitCode ?? 'null'}`);
    }
    if (!result) {
      throw new Error('Codex thread browser did not return a result');
    }
    return result;
  }

  private async runRunnerWithBackendAuth(input: {
    backend: CodeAgentBackend;
    credentialOwnerClientId: string;
    turnId: string;
    runnerEnv: Record<string, string>;
    request: CodeAgentRunnerRunRequest;
    handlers: CodeAgentRunnerHandlers;
    sandbox: CodeAgentSandboxHandle;
    startRunnerProcess: (env: Record<string, string>) => Promise<CodeAgentRunnerProcess>;
  }): Promise<CodeAgentRunnerRunResult> {
    if (!isCodexBackend(input.backend)) {
      const process = await input.startRunnerProcess(input.runnerEnv);
      return this.runner.run(input.request, input.handlers, {
        process,
        sandbox: input.sandbox,
        backend: input.backend,
        runnerEnv: input.runnerEnv,
      });
    }
    if (this.options.codexBackendEnabled === false) {
      throw new Error('Codex CLI backend is not enabled');
    }

    const connectionService = this.options.codexConnectionService;
    if (!connectionService) {
      throw new Error('Codex connection service is not configured');
    }
    if (!this.sandboxService.writeSecretFile || !this.sandboxService.deleteSecretFile) {
      throw new Error('Codex backend requires sandbox secret file support');
    }

    return connectionService.withCodexAuth(input.credentialOwnerClientId, input.turnId, async (authJson, snapshot) => {
      const authPath = this.codexSecretFilePath(input.turnId, 'auth.json');
      const refreshedAuthPath = this.codexSecretFilePath(input.turnId, 'refreshed-auth.json');
      let refreshedAuthJson: string | undefined;
      let handlerObservedCodexAuthError = false;
      try {
        await this.sandboxService.writeSecretFile!(input.sandbox, {
          path: authPath,
          content: authJson,
        });
        const effectiveRunnerEnv = {
          ...input.runnerEnv,
          ROOMTALK_CODEX_AUTH_JSON_PATH: authPath,
          ROOMTALK_CODEX_REFRESHED_AUTH_JSON_PATH: refreshedAuthPath,
          ROOMTALK_CODEX_AUTH_VERSION: String(snapshot.authVersion),
        };
        const process = await input.startRunnerProcess(effectiveRunnerEnv);
        const result = await this.runner.run(input.request, {
          onEvent: async event => {
            if (
              event.type === 'error'
              && summarizeCodeAgentRunnerError(event, { backend: input.backend }).code === 'codex_auth_required'
            ) {
              handlerObservedCodexAuthError = true;
            }
            await input.handlers.onEvent(event);
          },
        }, {
          process,
          sandbox: input.sandbox,
          backend: input.backend,
          runnerEnv: effectiveRunnerEnv,
        });
        refreshedAuthJson = await this.readOptionalCodexRefreshedAuth(input.sandbox, refreshedAuthPath);
        const reauthRequired = handlerObservedCodexAuthError || result.events.some(event => (
          event.type === 'error'
          && summarizeCodeAgentRunnerError(event, { backend: input.backend }).code === 'codex_auth_required'
        )) || (
          result.errorEvent !== undefined
          && summarizeCodeAgentRunnerError(result.errorEvent, { backend: input.backend }).code === 'codex_auth_required'
        );
        return {
          result,
          ...(refreshedAuthJson ? { refreshedAuthJson } : {}),
          ...(reauthRequired ? { reauthRequired: true } : {}),
        };
      } finally {
        await Promise.all([
          this.deleteCodexSecretFile(input.sandbox, authPath),
          this.deleteCodexSecretFile(input.sandbox, refreshedAuthPath),
        ]);
      }
    });
  }

  private async runRunnerWithConnections(input: {
    backend: CodeAgentBackend;
    credentialOwnerClientId: string;
    turnId: string;
    runnerEnv: Record<string, string>;
    request: CodeAgentRunnerRunRequest;
    handlers: CodeAgentRunnerHandlers;
    sandbox: CodeAgentSandboxHandle;
    startRunnerProcess: (env: Record<string, string>) => Promise<CodeAgentRunnerProcess>;
  }): Promise<CodeAgentRunnerRunResult> {
    const token = await this.options.githubConnectionService?.getAccessToken(input.credentialOwnerClientId);
    if (!token) {
      return this.runRunnerWithBackendAuth(input);
    }
    if (!this.sandboxService.writeSecretFile || !this.sandboxService.deleteSecretFile) {
      throw new Error('GitHub connection requires sandbox secret file support');
    }

    const tokenPath = this.connectionSecretFilePath(input.turnId, 'github-token');
    const gitConfigPath = this.connectionSecretFilePath(input.turnId, 'github-gitconfig');
    try {
      // Wait for both writes before cleanup so a late token cannot outlive a failed config write.
      const writes = await Promise.allSettled([
        this.sandboxService.writeSecretFile(input.sandbox, { path: tokenPath, content: token }),
        this.sandboxService.writeSecretFile(input.sandbox, { path: gitConfigPath, content: githubGitConfig() }),
      ]);
      for (const write of writes) {
        if (write.status === 'rejected') throw write.reason;
      }
      return await this.runRunnerWithBackendAuth({
        ...input,
        runnerEnv: {
          ...input.runnerEnv,
          ROOMTALK_GITHUB_TOKEN_PATH: tokenPath,
          GIT_CONFIG_GLOBAL: gitConfigPath,
          GIT_TERMINAL_PROMPT: '0',
        },
      });
    } finally {
      await Promise.all([
        this.deleteConnectionSecretFile(input.sandbox, tokenPath, 'GitHub token'),
        this.deleteConnectionSecretFile(input.sandbox, gitConfigPath, 'GitHub Git config'),
      ]);
    }
  }

  private async readOptionalCodexRefreshedAuth(sandbox: CodeAgentSandboxHandle, path: string): Promise<string | undefined> {
    if (!this.sandboxService.readSecretFile) {
      return undefined;
    }
    try {
      const value = await this.sandboxService.readSecretFile(sandbox, path, { maxBytes: 1024 * 1024 });
      return value.trim() ? value : undefined;
    } catch (error) {
      this.logger.warn('Codex runner did not provide refreshed auth JSON', {
        error,
        sandboxId: sandbox.id,
      });
      return undefined;
    }
  }

  private async deleteCodexSecretFile(sandbox: CodeAgentSandboxHandle, path: string): Promise<void> {
    await this.sandboxService.deleteSecretFile?.(sandbox, path).catch(error => {
      this.logger.warn('Failed to delete Codex sandbox secret file', {
        error,
        sandboxId: sandbox.id,
      });
    });
  }

  private codexSecretFilePath(turnId: string, suffix: string): string {
    const safeTurnId = turnId.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const safeSuffix = suffix.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return `/tmp/roomtalk-codex/${safeTurnId}-${safeSuffix}`;
  }

  private connectionSecretFilePath(turnId: string, suffix: string): string {
    return this.codexSecretFilePath(turnId, suffix);
  }

  private async deleteConnectionSecretFile(
    sandbox: CodeAgentSandboxHandle,
    path: string,
    label: string
  ): Promise<void> {
    await this.sandboxService.deleteSecretFile?.(sandbox, path).catch(error => {
      this.logger.warn(`Failed to delete ${label} sandbox secret file`, {
        error,
        sandboxId: sandbox.id,
      });
    });
  }

  private validateRoom(room: Room | null, clientId: string, memberRole?: RoomMemberRole): CodeAgentTurnAck {
    if (!room) {
      return { success: false, error: 'Room not found' };
    }
    if (room.type !== 'codeAgent') {
      return { success: false, error: 'Room is not a Workspace room' };
    }
    if (!canUseCodeAgentRoom(room, clientId, memberRole)) {
      return { success: false, error: CODE_AGENT_ACCESS_DENIED_MESSAGE };
    }
    return { success: true };
  }

  private resolveTurnMode(
    requestedMode?: unknown,
    source?: 'originalTurn',
  ): { ok: true; mode: CodeAgentRunnerMode } | { ok: false; error: string } {
    const availableModes = this.availableModes();
    const defaultMode = this.defaultMode(availableModes);
    if (!requestedMode) {
      return { ok: true, mode: defaultMode };
    }
    const normalizedMode = normalizeCodeAgentMode(requestedMode);
    if (!normalizedMode) {
      return { ok: false, error: `Agent mode is not enabled: ${requestedMode}` };
    }
    if (availableModes.includes(normalizedMode)) {
      return { ok: true, mode: normalizedMode };
    }
    if (normalizedMode === 'edit') {
      if (source === 'originalTurn') {
        return { ok: false, error: 'This response was originally run in Edit mode, but Edit mode is no longer available.' };
      }
      return { ok: false, error: 'Agent edit mode is not enabled' };
    }
    return { ok: false, error: `Agent mode is not enabled: ${normalizedMode}` };
  }

  private resolveTurnBackend(room: Room): CodeAgentBackend {
    if (room.codeAgentBackend) {
      return room.codeAgentBackend;
    }
    if ((room.type as string | undefined) === 'codex') {
      return 'codex-app-server';
    }
    return this.options.backend || this.runner.backend || 'code-agent';
  }

  private validateTurnBackend(backend: CodeAgentBackend): { ok: true } | { ok: false; error: string } {
    if (this.options.availableBackends && !this.options.availableBackends.includes(backend)) {
      return { ok: false, error: `${this.displayBackendName(backend)} backend is not enabled` };
    }
    if (isCodexBackend(backend) && this.options.codexBackendEnabled === false) {
      return { ok: false, error: 'Codex CLI backend is not enabled' };
    }
    return { ok: true };
  }

  private displayBackendName(backend: CodeAgentBackend): string {
    return displayNameForCodeAgentBackend(backend);
  }

  private describeCodexConnectionError(error: CodexConnectionError, requesterIsOwner: boolean): string {
    if (error.code === 'connection_not_found' || error.code === 'connection_not_ready') {
      return requesterIsOwner
        ? 'Connect Codex in Settings before using this workspace'
        : 'The room owner must connect Codex before members can use this workspace';
    }
    return requesterIsOwner
      ? 'Your Codex connection is unavailable. Reconnect it in Settings and try again'
      : "The room owner's Codex connection is unavailable. Ask the owner to reconnect it";
  }

  private describeCodexAuthRequired(requesterIsOwner: boolean): string {
    return requesterIsOwner
      ? 'Your Codex sign-in expired. Reconnect Codex in Settings and try again'
      : "The room owner's Codex sign-in expired. Ask the owner to reconnect it in Settings";
  }

  private messageAIModelForBackend(
    backend: CodeAgentBackend,
    selectedModel: AIModelOption,
    codexRunSettings: CodexRunSettings
  ): Message['aiModel'] {
    if (isCodexBackend(backend)) {
      return getCodexMessageAIModel(codexRunSettings);
    }
    return getMessageAIModel(selectedModel);
  }

  private completionMetadataForBackend(
    backend: CodeAgentBackend,
    selectedModel: AIModelOption,
    codexRunSettings: CodexRunSettings,
    usage?: Message['usage']
  ): Pick<Message, 'aiModel' | 'usage' | 'cost'> {
    const aiModel = this.messageAIModelForBackend(backend, selectedModel, codexRunSettings);
    if (isCodexBackend(backend)) {
      return { aiModel, usage };
    }
    const cost = usage ? calculateAICost(selectedModel, usage) : undefined;
    return { aiModel, usage, cost };
  }

  private runnerCommandForBackend(backend: CodeAgentBackend): string {
    const command = this.options.runnerCommandByBackend?.[backend];
    if (command) {
      return command;
    }
    const defaultBackend = this.options.backend || this.runner.backend || 'code-agent';
    if (backend === defaultBackend && this.options.runnerCommand) {
      return this.options.runnerCommand;
    }
    if (backend === 'codex') {
      return DEFAULT_CODEX_CLI_RUNNER_COMMAND;
    }
    if (backend === 'codex-app-server') {
      return DEFAULT_CODEX_APP_SERVER_RUNNER_COMMAND;
    }
    if (backend === 'opencode') {
      return DEFAULT_OPENCODE_RUNNER_COMMAND;
    }
    if (backend === 'hermes-agent') {
      return DEFAULT_HERMES_AGENT_RUNNER_COMMAND;
    }
    return DEFAULT_CODE_AGENT_RUNNER_COMMAND;
  }

  private daemonCommand(): string {
    return this.options.daemonCommand || DEFAULT_CODE_AGENT_DAEMON_COMMAND;
  }

  private availableModes(): CodeAgentRunnerMode[] {
    if (this.options.availableModes?.length) {
      return normalizeCodeAgentModeSet(this.options.availableModes);
    }
    return normalizeCodeAgentModeSet([this.options.mode || 'plan']);
  }

  private defaultMode(availableModes: CodeAgentRunnerMode[]): CodeAgentRunnerMode {
    const defaultMode = normalizeCodeAgentMode(this.options.defaultMode);
    if (defaultMode && availableModes.includes(defaultMode)) {
      return defaultMode;
    }
    const configuredMode = normalizeCodeAgentMode(this.options.mode);
    if (configuredMode && availableModes.includes(configuredMode)) {
      return configuredMode;
    }
    return 'plan';
  }

  private async readLatestPromptContext(
    roomId: string,
    clientId: string,
    maxContextMessages?: number,
    promptMessageId?: string,
    promptMessage?: Message,
    contextEndMessageId?: string,
  ) {
    const limit = normalizeAIContextMessageLimit(maxContextMessages, MAX_CONTEXT_MESSAGES);
    if (promptMessageId && promptMessage?.id === promptMessageId) {
      const message = promptMessage;
      if (
        message.clientId !== clientId ||
        message.messageType !== 'text' ||
        typeof message.content !== 'string' ||
        !message.content.trim()
      ) {
        return null;
      }
      const prior = limit > 0 ? await this.readContextPage(roomId, limit, promptMessageId) : [];
      const limited = limit > 0
        ? selectAIHistory(prior, {
            maxContextMessages: limit,
            maxContextTokens: MAX_CONTEXT_TOKENS,
          }).contextMessages
        : [];
      return {
        prompt: message.content.trim(),
        imageMessageIds: this.normalizePromptImageMessageIds(message.codeAgentImageMessageIds),
        priorMessages: buildCodeAgentPriorMessages(limited),
      };
    }
    const messages = await this.readContextPage(roomId, Math.max(1, limit), contextEndMessageId);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (
        message.clientId === clientId &&
        message.messageType === 'text' &&
        typeof message.content === 'string' &&
        message.content.trim().length > 0
      ) {
        const prior = messages.slice(0, index);
        const limited = limit > 0
          ? selectAIHistory(prior, {
              maxContextMessages: limit,
              maxContextTokens: MAX_CONTEXT_TOKENS,
            }).contextMessages
          : [];
        return {
          prompt: message.content.trim(),
          imageMessageIds: this.normalizePromptImageMessageIds(message.codeAgentImageMessageIds),
          priorMessages: buildCodeAgentPriorMessages(limited),
        };
      }
    }
    return null;
  }

  private async readContextPage(roomId: string, limit: number, beforeMessageId?: string): Promise<Message[]> {
    if (typeof this.store.readMessagePageByRoom === 'function') {
      return (await this.store.readMessagePageByRoom(roomId, { limit, beforeMessageId, agentContext: true })).messages;
    }
    const messages = await this.store.readMessagesByRoom(roomId);
    const end = beforeMessageId
      ? Math.max(0, messages.findIndex(message => message.id === beforeMessageId))
      : messages.length;
    return messages.slice(0, end).filter(isDeliveredAgentMessage).slice(-limit);
  }

  private normalizePromptImageMessageIds(value: string[] | undefined): string[] {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))].slice(0, 9);
  }

  private async createTurnImageUrls(roomId: string, imageMessageIds: string[]) {
    if (imageMessageIds.length === 0) return [];
    const mediaObjectStorage = this.options.mediaObjectStorage;
    if (!mediaObjectStorage) {
      throw new Error('Workspace image inputs are unavailable');
    }

    const images: Array<{ url: string }> = [];
    for (const messageId of imageMessageIds) {
      const asset = await this.store.getMediaAssetByMessageId(messageId);
      if (!asset || asset.roomId !== roomId || asset.kind !== 'image' || !TURN_IMAGE_MIME_TYPES.includes(asset.mimeType)) {
        throw new Error('An attached image is unavailable or unsupported');
      }
      if (asset.byteSize > MAX_TURN_IMAGE_BYTES) {
        throw new Error('An attached image is too large for an agent turn');
      }
      const object = await mediaObjectStorage.headObject({ objectKey: asset.objectKey });
      if (!object.exists) {
        throw new Error('An attached image is unavailable or unsupported');
      }
      if (typeof object.byteSize === 'number' && object.byteSize > MAX_TURN_IMAGE_BYTES) {
        throw new Error('An attached image is too large for an agent turn');
      }
      if (object.mimeType && object.mimeType !== asset.mimeType) {
        throw new Error('An attached image has inconsistent media metadata');
      }
      const signed = await mediaObjectStorage.createReadUrl({
        objectKey: asset.objectKey,
        expiresInSeconds: CodeAgentSessionService.TURN_IMAGE_URL_TTL_SECONDS,
      });
      let url: URL;
      try {
        url = new URL(signed.url);
      } catch {
        throw new Error('Workspace image storage did not return an absolute URL');
      }
      if (url.protocol !== 'https:') {
        throw new Error('Workspace image storage returned an unsupported URL');
      }
      images.push({ url: signed.url });
    }
    return images;
  }

  private async readOwnedQueuedMessage(
    roomId: string,
    clientId: string,
    messageId: string,
    expectedState: CodeAgentQueueState
  ): Promise<Message | null> {
    const message = (await this.store.readMessagesByRoom(roomId)).find(item => item.id === messageId);
    if (message?.clientId !== clientId || message.codeAgentQueuedInput?.state !== expectedState) {
      return null;
    }
    return message;
  }

  private emitQueuedMessageTransition(
    roomId: string,
    result: MessageUpdateResult | null | undefined,
    missingError: string
  ): CodeAgentControlAck {
    if (!result?.found || !result.updatedMessage) {
      return { success: false, error: missingError };
    }
    this.emitter.to(result.room.creatorId).emit('room_updated', result.room);
    return { success: true };
  }

  private scheduleQueuedTurn(roomId: string): void {
    if (this.activeTurns.has(roomId) || this.queueDrains.has(roomId)) {
      return;
    }
    this.queueDrains.add(roomId);
    void this.drainQueuedTurn(roomId).catch(error => {
      this.logger.error('Failed to drain queued code-agent input', { error, roomId });
    }).finally(() => {
      this.queueDrains.delete(roomId);
    });
  }

  private async drainQueuedTurn(roomId: string): Promise<void> {
    if (this.activeTurns.has(roomId)) {
      return;
    }
    const claim = await this.store.claimNextCodeAgentQueuedMessage?.(roomId, this.now().toISOString(), async (room, message) => {
      // Only suppress an unchanged rejection. startTurn still authorizes every actual attempt.
      const queued = message.codeAgentQueuedInput!;
      const backend = this.resolveTurnBackend(room);
      if (!this.validateTurnBackend(backend).ok) return true;
      const model = accessModelForTurn(backend, normalizeCodexRunSettings(queued.codexModel).model, queued.selectedModel);
      const entitlement = await this.store.getAccountEntitlementByClientId(message.clientId);
      return getAIModelAccessError(entitlement, model) !== queued.lastError;
    });
    const queuedInput = claim?.message.codeAgentQueuedInput;
    if (!claim || !queuedInput || queuedInput.state !== 'starting') {
      return;
    }
    this.emitter.to(claim.room.creatorId).emit('room_updated', claim.room);

    const hasCodexSettings = Boolean(
      queuedInput.codexModel ||
      queuedInput.codexReasoningEffort ||
      queuedInput.codexPermissionMode ||
      queuedInput.codexServiceTier
    );
    const input: CodeAgentTurnInput = {
      roomId,
      clientId: claim.message.clientId,
      selectedModel: queuedInput.selectedModel,
      ...(hasCodexSettings ? {
        codexRunSettings: normalizeCodexRunSettings(
          queuedInput.codexModel,
          queuedInput.codexReasoningEffort,
          queuedInput.codexPermissionMode,
          queuedInput.codexServiceTier
        ),
      } : {}),
      maxContextMessages: queuedInput.maxContextMessages,
      requestedMode: queuedInput.requestedMode,
      clientOrigin: queuedInput.clientOrigin,
      serverOrigin: queuedInput.serverOrigin,
      promptMessageId: claim.message.id,
      promptMessage: claim.message,
    };

    await new Promise<void>(resolve => {
      let settled = false;
      const settle = (response: CodeAgentTurnAck) => {
        if (settled) {
          return;
        }
        settled = true;
        const startedTurnId = response.success
          ? this.activeTurns.get(roomId)?.turnId
          : undefined;
        void this.settleClaimedQueuedTurn(claim.message, response, startedTurnId).finally(resolve);
      };
      void this.startTurn(input, settle).then(response => {
        if (!settled) {
          settle(response);
        }
      }).catch(error => {
        settle({ success: false, error: error instanceof Error ? error.message : String(error) });
      });
    });
  }

  private async settleClaimedQueuedTurn(
    message: Message,
    response: CodeAgentTurnAck,
    startedTurnId?: string
  ): Promise<void> {
    const queuedInput = message.codeAgentQueuedInput;
    if (!queuedInput) {
      return;
    }
    if (response.success && startedTurnId) {
      return;
    }
    const updatedAt = this.now().toISOString();
    const result = await this.store.updateCodeAgentQueuedMessage?.(message.roomId, message.id, {
      expectedState: 'starting',
      updatedAt,
      queuedInput: {
        ...queuedInput,
        state: 'queued',
        updatedAt,
        lastError: response.error || 'Unable to start queued agent turn',
      },
    });
    this.emitQueuedMessageTransition(message.roomId, result, 'Queued agent input changed before the turn started');
  }

  private describeSandboxFailure(result: EnsureCodeAgentSandboxResult) {
    if (result.ok) {
      return '';
    }
    switch (result.reason) {
      case 'creating':
        return 'Workspace sandbox is still being prepared';
      case 'limit_exceeded':
        return 'Workspace sandbox limit exceeded';
      case 'forbidden':
        return 'You do not have access to this Workspace room';
      case 'not_code_agent_room':
        return 'Room is not a Workspace room';
      case 'missing_room':
        return 'Room not found';
      case 'store_conflict':
        return 'Unable to reserve a Workspace sandbox';
      case 'sandbox_error':
        return 'Unable to prepare a Workspace sandbox';
    }
  }

  private async handleRunnerEvent(
    event: CodeAgentRunnerEvent,
    roomId: string,
    turnId: string,
    claim: CodeAgentTurnClaim,
    baseAIMessage: Message,
    selectedModel: AIModelOption,
    state: CodeAgentTurnStreamState,
    backend: CodeAgentBackend,
    codexRunSettings: CodexRunSettings,
    publicFailureMessage?: string,
  ): Promise<typeof OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE | undefined> {
    const observedAtMs = this.now().getTime();
    const publicRunnerFailureMessage = publicFailureMessage
      || `${this.displayBackendName(backend)} task failed. Retry, or switch engines if the problem continues.`;
    const observableEvent: CodeAgentRunnerEvent = event.type === 'status' && event.status === 'error'
      ? { ...event, message: publicRunnerFailureMessage }
      : event;
    const toolDurationMs = event.type === 'tool_result'
      ? Math.max(0, observedAtMs - (state.pendingToolCalls.get(event.id)?.startedAtMs || observedAtMs))
      : undefined;
    await this.recordRunnerEvent(
      observableEvent,
      roomId,
      turnId,
      selectedModel,
      backend,
      codexRunSettings,
      toolDurationMs,
    );
    if (event.type === 'control_result') {
      const active = this.activeTurns.get(roomId);
      if (active?.turnId !== turnId) {
        return;
      }
      const pending = active.pendingControls.get(event.controlId);
      if (!pending) {
        return;
      }
      clearTimeout(pending.timeout);
      active.pendingControls.delete(event.controlId);
      pending.resolve(event.accepted
        ? { success: true }
        : { success: false, error: event.message || 'Control input was rejected' });
      return;
    }
    if (event.type === 'user_input_inserted') {
      const active = this.activeTurns.get(roomId);
      if (active?.turnId !== turnId || event.turnId !== turnId || !active.pendingSteerMessageIds.has(event.messageId)) {
        return;
      }
      const materialized = await this.store.materializeCodeAgentQueuedMessageForTurn?.(
        roomId,
        event.messageId,
        'steering',
        claim,
        this.now().toISOString()
      );
      if (!materialized?.found || !materialized.updatedMessage) {
        this.logger.warn('Unable to materialize inserted steer input', { roomId, turnId, messageId: event.messageId });
        return;
      }
      if (backend === 'opencode') {
        state.opencodeInvalidToolLoopCount = 0;
        state.opencodeInvalidToolLoopSignature = undefined;
        state.opencodeToolCandidates.clear();
      }
      active.pendingSteerMessageIds.delete(event.messageId);
      this.emitter.to(materialized.room.creatorId).emit('room_updated', materialized.room);
      return;
    }
    if (event.type === 'usage') {
      this.emitter.to(roomId).emit('ai_usage_update', {
        messageId: state.activeMessageId,
        roomId,
        usage: event.usage,
      });
      return;
    }
    if (event.type === 'model_step') {
      if (backend !== 'code-agent') {
        throw new Error(`Unexpected model_step event from ${backend}`);
      }
      await this.handleCocoModelStep(event, roomId, turnId, claim, baseAIMessage, selectedModel, state);
      return;
    }
    if (event.type === 'error') {
      await this.flushInterruptedToolCalls(
        roomId,
        turnId,
        claim,
        state,
        new Error(publicRunnerFailureMessage),
        baseAIMessage,
        backend,
      );
    }
    const publicEvent: CodeAgentRunnerEvent = event.type === 'error'
      || (event.type === 'status' && event.status === 'error')
      ? { ...event, message: publicRunnerFailureMessage }
      : event;
    const mapped = mapCodeAgentRunnerEvent(publicEvent, {
      roomId,
      turnId,
      username: this.displayBackendName(backend),
      now: this.now(),
      createMessageId: prefix => `${prefix}_${this.createId()}`,
    });

    if (mapped.kind === 'ai_delta') {
      if (backend === 'opencode' && mapped.delta.trim()) {
        state.opencodeInvalidToolLoopCount = 0;
        state.opencodeInvalidToolLoopSignature = undefined;
        state.opencodeToolCandidates.clear();
      }
      if (state.needsNewSegment) {
        await this.sealCurrentSegment(roomId, claim, baseAIMessage, state);
        const newId = this.createId();
        const segmentMessage: Message = {
          ...baseAIMessage,
          id: newId,
          content: '',
          status: 'streaming',
          timestamp: this.now().toISOString(),
          aiModel: this.messageAIModelForBackend(backend, selectedModel, codexRunSettings),
        };
        const segmentResult = await this.appendFencedCodeAgentMessage(segmentMessage, claim);
        if (segmentResult.outcome !== 'applied') {
          throw new Error('Unable to create new AI segment message');
        }
        this.emitter.to(segmentResult.room.creatorId).emit('room_updated', segmentResult.room);
        state.activeMessageId = newId;
        state.activeMessageCreatedAt = segmentMessage.timestamp;
        state.lastMessageId = newId;
        state.segmentContent = '';
        state.segmentHasUnsealedText = false;
        state.needsNewSegment = false;
        state.segmentIds.push(newId);
      }
      state.segmentContent += mapped.delta;
      state.fullContent += mapped.delta;
      if (mapped.delta.length > 0) {
        state.segmentHasUnsealedText = true;
      }
      if (state.segmentContent.trim()) {
        state.nonEmptySegmentIds.add(state.activeMessageId);
      }
      this.emitter.to(roomId).emit('ai_chunk', { messageId: state.activeMessageId, chunk: mapped.delta, roomId });
      return;
    }

    if (mapped.kind === 'message') {
      if (mapped.message.messageType === 'tool_call') {
        state.needsNewSegment = true;
      }
      if (baseAIMessage.codeAgentMode) {
        mapped.message.codeAgentMode = baseAIMessage.codeAgentMode;
      }
      if (backend === 'code-agent' && (event.type === 'tool_call' || event.type === 'tool_result')) {
        const stepId = state.modelStepIdByToolCallId.get(event.id);
        const step = stepId ? state.modelSteps.get(stepId) : undefined;
        if (!stepId || !step) {
          throw new Error(`Coco tool event has no model-step accounting: ${event.id}`);
        }
        mapped.message.modelStepId = step.stepId;
        mapped.message.modelStepSequence = step.sequence;
        if (event.type === 'tool_call' && !step.anchorMessageId) {
          if (step.hasText || event.id !== step.toolCallIds[0]) {
            throw new Error(`Coco model step cannot anchor tool call ${event.id}: ${step.stepId}`);
          }
          mapped.message.aiModel = step.aiModel;
          mapped.message.usage = step.usage;
          mapped.message.cost = step.cost;
          step.anchorMessageId = mapped.message.id;
        }
      }

      let stepCost: AICost | null | undefined;
      if (event.type === 'tool_call' && backend === 'code-agent') {
        const stepId = state.modelStepIdByToolCallId.get(event.id)!;
        const step = state.modelSteps.get(stepId)!;
        if (step.anchorMessageId === mapped.message.id) {
          stepCost = step.cost;
        }
      }
      const appendResult = await this.appendFencedCodeAgentMessage(
        mapped.message,
        claim,
        this.modelGatewaySettlesRoomCost(backend) ? null : stepCost,
      )
        .catch(error => {
          this.logger.error('Unable to persist code-agent runner message', {
            error,
            roomId,
            turnId,
            messageType: mapped.message.messageType,
          });
          throw new Error(`Unable to persist agent ${mapped.message.messageType} event`);
        });
      if (appendResult.outcome !== 'applied') {
        throw new Error(`Unable to persist agent ${mapped.message.messageType} event`);
      }
      let openCodeInvalidToolLoopDetected = false;
      if (event.type === 'tool_call' || event.type === 'approval_request') {
        state.hasToolHistory = true;
        state.pendingToolCalls.set(event.id, {
          name: event.type === 'approval_request' ? 'approval_request' : observabilityToolName(event),
          startedAtMs: observedAtMs,
        });
        if (event.type === 'tool_call' && backend === 'code-agent') {
          const stepId = state.modelStepIdByToolCallId.get(event.id)!;
          const step = state.modelSteps.get(stepId)!;
          if (step.anchorMessageId === mapped.message.id) {
            step.costCommitted = true;
            state.roomCostTotal = appendResult.roomCostTotal;
            this.emitter.to(roomId).emit('ai_cost_total', appendResult.roomCostTotal);
          }
        }
        if (event.type === 'tool_call' && backend === 'opencode') {
          state.opencodeToolCandidates.set(event.id, openCodeToolCandidate(event));
        }
      } else if (event.type === 'tool_result') {
        state.hasToolHistory = true;
        state.pendingToolCalls.delete(event.id);
        if (backend === 'opencode') {
          const candidate = state.opencodeToolCandidates.get(event.id);
          state.opencodeToolCandidates.delete(event.id);
          const isInvalidToolFailure = !event.success && candidate && (
            candidate.legacySentinel
            || (event.failureCode === 'invalid_tool' && candidate.kind === 'execute')
          );
          if (!isInvalidToolFailure) {
            state.opencodeInvalidToolLoopCount = 0;
            state.opencodeInvalidToolLoopSignature = undefined;
            state.opencodeToolCandidates.clear();
          } else {
            if (state.opencodeInvalidToolLoopSignature === candidate.signature) {
              state.opencodeInvalidToolLoopCount += 1;
            } else {
              state.opencodeInvalidToolLoopSignature = candidate.signature;
              state.opencodeInvalidToolLoopCount = 1;
            }
            openCodeInvalidToolLoopDetected = (
              state.opencodeInvalidToolLoopCount >= OPENCODE_INVALID_TOOL_LOOP_THRESHOLD
            );
          }
        }
      }
      state.lastMessageId = mapped.message.id;
      this.emitter.to(appendResult.room.creatorId).emit('room_updated', appendResult.room);
      if (openCodeInvalidToolLoopDetected) {
        return OPENCODE_INVALID_TOOL_LOOP_ERROR_CODE;
      }
    }
    return undefined;
  }

  private async handleCocoModelStep(
    event: CodeAgentRunnerModelStepEvent,
    roomId: string,
    turnId: string,
    claim: CodeAgentTurnClaim,
    baseAIMessage: Message,
    selectedModel: AIModelOption,
    state: CodeAgentTurnStreamState
  ) {
    if (event.turnId !== turnId) {
      throw new Error(`Coco model-step turn mismatch: expected ${turnId}, got ${event.turnId}`);
    }
    if (state.modelSteps.has(event.stepId)) {
      throw new Error(`Duplicate Coco model step: ${event.stepId}`);
    }
    if (event.sequence !== state.modelSteps.size + 1) {
      throw new Error(`Out-of-order Coco model step: ${event.stepId}`);
    }
    if (new Set(event.toolCallIds).size !== event.toolCallIds.length) {
      throw new Error(`Coco model step repeats a tool call id: ${event.stepId}`);
    }
    for (const toolCallId of event.toolCallIds) {
      if (state.modelStepIdByToolCallId.has(toolCallId)) {
        throw new Error(`Coco tool call belongs to multiple model steps: ${toolCallId}`);
      }
    }

    const step: CocoModelStepCostRecord & {
      hasText: boolean;
      toolCallIds: string[];
      aiModel: Message['aiModel'];
      costCommitted?: boolean;
    } = {
      ...buildCocoModelStepCost(event, selectedModel),
      hasText: event.hasText,
      toolCallIds: [...event.toolCallIds],
      aiModel: getMessageAIModel(selectedModel),
    };
    state.modelSteps.set(step.stepId, step);
    for (const toolCallId of step.toolCallIds) {
      state.modelStepIdByToolCallId.set(toolCallId, step.stepId);
    }

    if (event.hasText) {
      if (!state.segmentHasUnsealedText || !state.segmentContent.trim()) {
        throw new Error(`Coco model step reported text without a streamed AI segment: ${event.stepId}`);
      }
      const completedMessage: Message = {
        ...baseAIMessage,
        id: state.activeMessageId,
        content: state.segmentContent,
        status: 'complete',
        timestamp: state.activeMessageCreatedAt,
        updatedAt: this.now().toISOString(),
        modelStepId: event.stepId,
        modelStepSequence: event.sequence,
        aiModel: step.aiModel,
        usage: step.usage,
        cost: step.cost,
      };
      const completedResult = await this.finalizeFencedCodeAgentMessage(
        completedMessage,
        claim,
        this.modelGatewaySettlesRoomCost('code-agent') ? null : step.cost,
      );
      const updatedRoom = completedResult.room;
      if (!updatedRoom) {
        throw new Error(`Unable to persist Coco model-step message: ${event.stepId}`);
      }
      step.anchorMessageId = completedMessage.id;
      state.completedAIMessageById.set(completedMessage.id, completedMessage);
      state.segmentHasUnsealedText = false;
      step.costCommitted = true;
      state.roomCostTotal = completedResult.roomCostTotal;
      this.emitter.to(roomId).emit('ai_cost_total', completedResult.roomCostTotal);
      this.emitter.to(updatedRoom.creatorId).emit('room_updated', updatedRoom);
    } else if (event.toolCallIds.length === 0) {
      throw new Error(`Coco model step has no text or tool calls: ${event.stepId}`);
    }
    state.needsNewSegment = true;
  }

  private async flushInterruptedToolCalls(
    roomId: string,
    turnId: string,
    claim: CodeAgentTurnClaim,
    state: CodeAgentTurnStreamState,
    error: unknown,
    baseAIMessage: Message,
    backend: CodeAgentBackend,
    classification: { timedOut?: boolean } = {},
  ) {
    if (state.pendingToolCalls.size === 0) {
      return;
    }
    const reason = error instanceof Error ? error.message : String(error);
    const pending = Array.from(state.pendingToolCalls.entries());
    for (const [toolCallId, toolCall] of pending) {
      const durationMs = Math.max(0, this.now().getTime() - toolCall.startedAtMs);
      const modelStepId = state.modelStepIdByToolCallId.get(toolCallId);
      const message: Message = {
        id: `tool_result_${toolCallId}_${this.createId()}`,
        clientId: 'code_agent_runner',
        content: `Tool interrupted before completion: ${reason}`,
        roomId,
        timestamp: this.now().toISOString(),
        messageType: 'tool_result',
        username: this.displayBackendName(backend),
        status: 'error',
        turnId,
        modelStepId,
        modelStepSequence: modelStepId ? state.modelSteps.get(modelStepId)?.sequence : undefined,
        toolCallId,
        toolName: toolCall.name,
        toolOutputPreview: `Tool interrupted before completion: ${reason}`,
        exitCode: 1,
        isError: true,
        codeAgentMode: baseAIMessage.codeAgentMode,
      };
      const appendResult = await this.appendFencedCodeAgentMessage(message, claim);
      if (appendResult.outcome !== 'applied') {
        throw new Error(`Unable to persist interrupted tool result ${toolCallId}`);
      }
      state.pendingToolCalls.delete(toolCallId);
      this.emitter.to(appendResult.room.creatorId).emit('room_updated', appendResult.room);
      await this.recordObservabilityEvent({
        level: 'warn',
        event: 'code_agent.runner.tool_result',
        roomId,
        turnId,
        durationMs,
        payload: {
          backend,
          toolCallId,
          toolName: toolCall.name,
          success: false,
          exitCode: 1,
          interrupted: true,
          ...(classification.timedOut ? { timedOut: true } : {}),
          reason,
        },
      });
    }
  }

  private async flushIncompleteToolCallsAtFinal(
    roomId: string,
    turnId: string,
    claim: CodeAgentTurnClaim,
    state: CodeAgentTurnStreamState,
    baseAIMessage: Message,
    backend: CodeAgentBackend,
  ) {
    if (state.pendingToolCalls.size === 0) {
      return;
    }
    const pending = Array.from(state.pendingToolCalls.entries());
    for (const [toolCallId, toolCall] of pending) {
      const durationMs = Math.max(0, this.now().getTime() - toolCall.startedAtMs);
      const modelStepId = state.modelStepIdByToolCallId.get(toolCallId);
      const content = 'The agent finished without reporting a terminal result for this tool.';
      const message: Message = {
        id: `tool_result_${toolCallId}_${this.createId()}`,
        clientId: 'code_agent_runner',
        content,
        roomId,
        timestamp: this.now().toISOString(),
        messageType: 'tool_result',
        username: this.displayBackendName(backend),
        status: 'error',
        turnId,
        modelStepId,
        modelStepSequence: modelStepId ? state.modelSteps.get(modelStepId)?.sequence : undefined,
        toolCallId,
        toolName: toolCall.name,
        toolOutputPreview: content,
        exitCode: 1,
        isError: true,
        codeAgentMode: baseAIMessage.codeAgentMode,
      };
      const appendResult = await this.appendFencedCodeAgentMessage(message, claim);
      if (appendResult.outcome !== 'applied') {
        throw new Error(`Unable to persist incomplete tool result ${toolCallId}`);
      }
      state.pendingToolCalls.delete(toolCallId);
      this.emitter.to(appendResult.room.creatorId).emit('room_updated', appendResult.room);
      await this.recordObservabilityEvent({
        level: 'warn',
        event: 'code_agent.runner.tool_result_missing',
        roomId,
        turnId,
        durationMs,
        payload: {
          backend,
          toolCallId,
          toolName: toolCall.name,
          terminalTurnEvent: 'final',
        },
      });
    }
  }

  private async sealCurrentSegment(
    roomId: string,
    claim: CodeAgentTurnClaim,
    baseAIMessage: Message,
    state: CodeAgentTurnStreamState,
  ) {
    if (!state.segmentHasUnsealedText || !state.segmentContent.trim()) return;

    const sealedMessage: Message = {
      ...baseAIMessage,
      id: state.activeMessageId,
      content: state.segmentContent,
      status: 'complete',
      timestamp: state.activeMessageCreatedAt,
      updatedAt: this.now().toISOString(),
    };
    await this.finalizeFencedCodeAgentMessage(sealedMessage, claim);
    this.emitter.to(roomId).emit('ai_stream_end', {
      messageId: state.activeMessageId,
      roomId,
      content: state.segmentContent,
    });
    state.segmentHasUnsealedText = false;
  }

  private buildTerminalSegmentCleanup(
    state: CodeAgentTurnStreamState,
    preservedMessageId?: string,
  ): string[] {
    return Array.from(new Set(state.segmentIds)).filter(messageId => (
      messageId !== preservedMessageId
      && !state.nonEmptySegmentIds.has(messageId)
    ));
  }

  private async appendFencedCodeAgentMessage(
    message: Message,
    claim: CodeAgentTurnClaim,
    cost?: AICost | null,
  ): Promise<CodeAgentMessageMutationResult> {
    if (!this.store.appendCodeAgentMessage) {
      throw new Error('Fenced code-agent message storage is unavailable');
    }
    return this.store.appendCodeAgentMessage(message, claim, cost);
  }

  private modelGatewaySettlesRoomCost(backend: CodeAgentBackend): boolean {
    return Boolean(this.options.modelGateway) && !isCodexBackend(backend);
  }

  private async finalizeFencedCodeAgentMessage(
    message: Message,
    claim: CodeAgentTurnClaim,
    cost?: AICost | null,
  ) {
    if (!this.store.finalizeCodeAgentMessage) {
      throw new Error('Fenced code-agent message finalization is unavailable');
    }
    const result = await this.store.finalizeCodeAgentMessage(
      message,
      this.aiStreamOwnership(message),
      claim,
      cost,
    );
    if (result.outcome !== 'applied') throw new CodeAgentSegmentSupersededError(result.outcome, message.id);
    return result;
  }

  private async requeuePendingSteers(active: ActiveCodeAgentTurn) {
    if (active.pendingSteerMessageIds.size === 0) {
      return;
    }
    const messages = await this.store.readMessagesByRoom(active.roomId);
    for (const messageId of active.pendingSteerMessageIds) {
      const message = messages.find(item => item.id === messageId);
      if (!message?.codeAgentQueuedInput || message.codeAgentQueuedInput.state !== 'steering') {
        continue;
      }
      const updatedAt = this.now().toISOString();
      const result = await this.store.updateCodeAgentQueuedMessage?.(active.roomId, messageId, {
        expectedState: 'steering',
        updatedAt,
        queuedInput: {
          ...message.codeAgentQueuedInput,
          state: 'queued',
          updatedAt,
          lastError: 'The active turn ended before the steer input was inserted',
        },
      });
      this.emitQueuedMessageTransition(active.roomId, result, 'Unable to restore pending steer input');
    }
    active.pendingSteerMessageIds.clear();
  }

  private aiStreamOwnership(message: Message): AIStreamOwnership {
    return {
      ownerId: this.options.aiStreamOwnerId || null,
      fence: getAIStreamFence(message),
    };
  }

  private rejectPendingControls(active: ActiveCodeAgentTurn | undefined, error: string) {
    if (!active) {
      return;
    }
    for (const pending of active.pendingControls.values()) {
      clearTimeout(pending.timeout);
      pending.resolve({ success: false, error });
    }
    active.pendingControls.clear();
  }

  private async recordTurnEvent(
    level: ObservabilityEventInput['level'],
    event: string,
    input: CodeAgentTurnInput,
    turnId: string,
    startedAtMs: number,
    extra: Partial<ObservabilityEventInput> = {}
  ) {
    await this.recordObservabilityEvent({
      level,
      event,
      roomId: input.roomId,
      turnId,
      clientId: input.clientId,
      provider: input.selectedModel.provider,
      model: input.selectedModel.id,
      durationMs: Math.max(0, this.now().getTime() - startedAtMs),
      ...extra,
    });
  }

  private async recordRunnerEvent(
    event: CodeAgentRunnerEvent,
    roomId: string,
    turnId: string,
    selectedModel: AIModelOption,
    backend: CodeAgentBackend,
    codexRunSettings: CodexRunSettings,
    durationMs?: number,
  ) {
    if (event.type === 'text_delta') {
      return;
    }

    const payload = this.summarizeRunnerEvent(event, backend);
    const errorSummary = event.type === 'error'
      ? summarizeCodeAgentRunnerError(event, { backend })
      : undefined;
    await this.recordObservabilityEvent({
      level: event.type === 'error' ? 'error' : 'info',
      event: `code_agent.runner.${event.type}`,
      roomId,
      turnId,
      provider: isCodexBackend(backend) ? 'codex' : selectedModel.provider,
      model: isCodexBackend(backend) ? codexRunSettings.model : selectedModel.id,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(errorSummary ? {
        errorCode: errorSummary.code,
        errorMessage: errorSummary.message,
      } : {}),
      payload: { backend, ...payload },
    });
  }

  private summarizeRunnerEvent(event: CodeAgentRunnerEvent, backend: CodeAgentBackend): Record<string, unknown> {
    switch (event.type) {
      case 'status':
        return { status: event.status, messageLength: event.message?.length };
      case 'control_result':
        return {
          controlId: event.controlId,
          controlType: event.controlType,
          accepted: event.accepted,
          messageLength: event.message?.length,
        };
      case 'user_input_inserted':
        return { messageId: event.messageId };
      case 'model_step':
        return {
          stepId: event.stepId,
          sequence: event.sequence,
          hasText: event.hasText,
          toolCallIds: event.toolCallIds,
          usage: event.usage,
        };
      case 'tool_call':
        return {
          toolCallId: event.id,
          toolName: observabilityToolName(event),
          argsLength: JSON.stringify(event.args || {}).length,
        };
      case 'tool_result':
        return {
          toolCallId: event.id,
          toolName: observabilityToolName(event),
          success: event.success,
          exitCode: event.exitCode,
          outputLength: event.output.length,
          truncated: event.truncated,
        };
      case 'final':
        return {
          messageId: event.messageId,
          sessionId: event.sessionId,
          answerLength: event.answer.length,
          usage: event.usage,
        };
      case 'usage':
        return { usage: event.usage };
      case 'error': {
        const summary = summarizeCodeAgentRunnerError(event, { backend });
        return {
          code: summary.code,
          message: summary.message,
          detailLength: summary.detailLength,
          retryable: summary.retryable,
        };
      }
      case 'approval_request':
        return {
          approvalId: event.id,
          approvalType: event.approvalType,
          titleLength: event.title.length,
        };
      case 'thread_list_result':
        return {
          roomId: event.roomId,
          threadCount: event.threads.length,
          nextCursor: event.nextCursor,
        };
      case 'thread_read_result':
        return {
          roomId: event.roomId,
          hasThread: Boolean(event.thread),
        };
      case 'thread_fork_result':
        return {
          roomId: event.roomId,
          threadId: event.threadId,
        };
      case 'text_delta':
        return { deltaLength: event.delta.length };
    }
  }

  private async recordObservabilityEvent(event: ObservabilityEventInput) {
    if (!this.options.observability) {
      return;
    }
    await this.options.observability.recordEvent(event).catch(error => {
      this.logger.error('Failed to record code-agent session observability event', {
        error,
        event: event.event,
        roomId: event.roomId,
        turnId: event.turnId,
      });
    });
  }

  private buildRunnerEnv(selectedModel: AIModelOption, context: {
    roomId: string;
    clientId: string;
    codexAuthClientId: string;
    turnId: string;
    backend: CodeAgentBackend;
    mode: CodeAgentRunnerMode;
    personalAgent?: boolean;
    clientOrigin?: string;
    serverOrigin?: string;
  }) {
    // This is the complete runner environment. Do not merge process.env here:
    // code-agent subprocesses must only receive explicit sandbox/model credentials.
    const env: Record<string, string> = {
      PYTHONUNBUFFERED: '1',
      ...(this.options.runnerEnv || {}),
    };
    const normalizedMode = normalizeCodeAgentMode(context.mode) || 'plan';
    if (this.options.modelGateway) {
      env.CODE_AGENT_MODEL_PROXY_URL = `${this.options.modelGateway.publicBaseUrl}/v1`;
      env.CODE_AGENT_MODEL_PROXY_TOKEN = this.options.modelGateway.issueTurnToken({
        roomId: context.roomId,
        clientId: context.clientId,
        turnId: context.turnId,
        mode: normalizedMode,
        model: selectedModel,
      });
    } else {
      Object.assign(env, this.options.runnerProviderEnvByProvider?.[selectedModel.provider] || {});
    }

    if (codeAgentModeAllowsStaticPublish(normalizedMode) && this.options.staticSitePublisher?.isConfigured()) {
      const staticPublishPublicBaseUrl = this.options.staticSitePublisher.publicBaseUrlForRequest(
        context.clientOrigin,
        context.serverOrigin
      );
      env.ROOMTALK_CODE_AGENT_ENABLE_STATIC_PUBLISH = 'true';
      env.ROOMTALK_STATIC_PUBLISH_URL = this.options.staticSitePublisher.publishApiUrlForRequest(
        context.clientOrigin,
        context.serverOrigin
      );
      env.ROOMTALK_STATIC_PUBLISH_PUBLIC_BASE_URL = staticPublishPublicBaseUrl || '';
      env.ROOMTALK_STATIC_PUBLISH_TOKEN = this.options.staticSitePublisher.issueTurnToken({
        roomId: context.roomId,
        clientId: context.clientId,
        turnId: context.turnId,
        mode: normalizedMode,
      });
      if (this.options.roomContext && staticPublishPublicBaseUrl) {
        env.ROOMTALK_STATIC_PUBLISH_REFRESH_URL = `${env.ROOMTALK_STATIC_PUBLISH_URL}/token`;
        env.ROOMTALK_STATIC_PUBLISH_REFRESH_TOKEN = this.options.roomContext.issueTurnToken({
          roomId: context.roomId,
          clientId: context.clientId,
          turnId: context.turnId,
          mode: normalizedMode,
        }, { ttlSeconds: CodeAgentSessionService.STATIC_PUBLISH_REFRESH_TOKEN_TTL_SECONDS });
      }
    }

    if (this.options.roomContext) {
      const publicBaseUrl = this.options.staticSitePublisher?.publicBaseUrlForRequest(
        context.clientOrigin,
        context.serverOrigin
      );
      const turnToken = this.options.roomContext.issueTurnToken({
        roomId: context.roomId,
        clientId: context.clientId,
        turnId: context.turnId,
        mode: normalizedMode,
      }, context.personalAgent ? { ttlSeconds: Math.ceil(this.turnTimeoutMs / 1000) } : {});
      env.ROOMTALK_ROOM_CONTEXT_URL = publicBaseUrl
        ? `${publicBaseUrl}${CODE_AGENT_ROOM_CONTEXT_API_PREFIX}`
        : CODE_AGENT_ROOM_CONTEXT_API_PREFIX;
      env.ROOMTALK_ROOM_CONTEXT_TOKEN = turnToken;
      if (context.backend === 'codex-app-server' && publicBaseUrl) {
        env.ROOMTALK_CODEX_AUTH_REFRESH_URL = `${publicBaseUrl}${CODE_AGENT_CODEX_AUTH_API_PREFIX}/refresh`;
        env.ROOMTALK_CODEX_AUTH_REFRESH_TOKEN = this.options.roomContext.issueTurnToken({
          roomId: context.roomId,
          clientId: context.clientId,
          codexAuthClientId: context.codexAuthClientId,
          turnId: context.turnId,
          mode: normalizedMode,
        }, { ttlSeconds: CodeAgentSessionService.CODEX_AUTH_REFRESH_TOKEN_TTL_SECONDS });
      }
    }

    if (codeAgentModeAllowsWriteTools(normalizedMode)) {
      env.ROOMTALK_CODE_AGENT_ALLOW_WRITE_TOOLS = 'true';
    } else if (env.ROOMTALK_CODE_AGENT_ALLOW_WRITE_TOOLS === 'true') {
      delete env.ROOMTALK_CODE_AGENT_ALLOW_WRITE_TOOLS;
    }
    if (codeAgentModeAllowsShell(normalizedMode)) {
      env.ROOMTALK_CODE_AGENT_ALLOW_SHELL = 'true';
    } else if (env.ROOMTALK_CODE_AGENT_ALLOW_SHELL === 'true') {
      delete env.ROOMTALK_CODE_AGENT_ALLOW_SHELL;
    }

    return env;
  }
}

const bufferToString = (chunk: unknown) => {
  return Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
};
