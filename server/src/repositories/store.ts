import type { PersonalGoogleCredential, PersonalGoogleOAuthState, PersonalGoogleRecord } from '../services/personalAgentGoogleTypes';
import { PersonalAgentInputRequest, PersonalAgentPendingItem } from '../types';
import { AICost, AIModelOption, AIModelProvider, CodeAgentBackend, CodeAgentQueuedInput, CodeAgentQueueState, MediaAsset, Message, PersonalAgentGoal, PersonalAgentWatch, PersonalAgentWatchOutcome, PersonalAgentNotification, PersonalAgentIdea, PersonalAgentIdeaSource, PersonalAgentIdeaSourceKind, PersonalAgentMemory, PersonalAgentProfile, PersonalAgentBrowserSession, PersonalAgentBrowserObservation, PersonalAgentResult, PersonalAgentFile, Room, RoomAgentTurn, RoomAICostTotal, RoomEvent, RoomEventPage, RoomMember, RoomMemberRole, RoomMessagePage, RoomOnlineMember, RoomPostingSchedule, RoomSandboxStatus, RoomSnapshot } from '../types';
import { InterruptedStreamingMessageRecoveryOptions } from '../services/aiStreamRecovery';
import { CodeAgentWorkspaceCheckpointManifest } from '../services/codeAgentSandboxService';
import {
  AccountCreditState,
  AccountEntitlement,
  MembershipStatus,
  MembershipTier,
  SchedulingTier,
} from '../services/accountEntitlements';

export const DEFAULT_ROOM_MESSAGE_PAGE_LIMIT = 80;

export class PersonalAgentGoalConflictError extends Error {}
export class PersonalAgentIdeaConflictError extends Error {}
export class PersonalAgentMemoryConflictError extends Error {
  constructor(message: string, readonly existingMemory?: PersonalAgentMemory) { super(message); }
}
export interface PersonalGoogleAttachment {
  clientId: string; connectionId: string; reference: string;
  claim?: { roomId: string; turnId: string };
}
export class PersonalGoogleAttachmentRollback extends Error {
  constructor(readonly reason: unknown) { super('Google attachment was not saved'); }
}

export type ClientPresenceEventAction = 'online' | 'offline';

// This is an audit record for an authenticated Socket.IO session, rather than
// the Redis-backed current-presence projection used by the room UI.
export class PersonalAgentTaskControlError extends Error {}
export interface PersonalAgentRound {
  clientId: string;
  roomId: string;
  turnId: string;
}
export type PersonalAgentRoundResult = { room: Room } | { notification: PersonalAgentNotification } | null;
export type PersonalAgentRoundInput = PersonalAgentInputRequest & { continuationPending?: boolean; savedAnswerCount?: number };
export type PersonalAgentSavedAnswer = Required<Pick<PersonalAgentInputRequest, 'id' | 'question' | 'answer' | 'answeredAt'>>;
export interface PersonalAgentResultPageOptions {
  roomId: string;
  limit: number;
  beforeId?: string;
  afterId?: string;
}
export type PersonalAgentWatchVersion = string | Pick<PersonalAgentWatch, 'epoch' | 'status'>;

export interface ClientPresenceEventInput {
  clientId: string;
  socketId: string;
  action: ClientPresenceEventAction;
  browserInstanceId?: string;
  reason?: string;
}

export type MessageHistoryCursor = { date: string; timeZone: string } | { before: string } | { after: number };
export type MessageContext = RoomMessagePage & { anchorId?: string; hasNewer: boolean };

export interface RoomMessagePageOptions {
  // A complete agent turn counts as one unit. Messages without turnId each
  // count as one unit, so a page never splits an agent turn at its boundary.
  limit?: number;
  beforeMessageId?: string;
  // Select only delivered history before counting page units for a model turn.
  agentContext?: boolean;
}

export interface RoomEventPageOptions {
  afterSeq: number;
  limit?: number;
  maxBytes?: number;
}

export interface RoomEventRetentionOptions {
  olderThan: string;
  maxEventsPerRoom: number;
}

export class RoomEventCursorExpiredError extends Error {
  readonly code = 'CURSOR_EXPIRED';

  constructor(
    readonly roomId: string,
    readonly afterSeq: number,
    readonly minAvailableSeq: number,
  ) {
    super(`Room event cursor ${afterSeq} is older than retained sequence ${minAvailableSeq} for ${roomId}`);
    this.name = 'RoomEventCursorExpiredError';
  }
}

export class RoomEventCursorAheadError extends Error {
  readonly code = 'CURSOR_AHEAD';

  constructor(
    readonly roomId: string,
    readonly afterSeq: number,
    readonly headSeq: number,
  ) {
    super(`Room event cursor ${afterSeq} is ahead of sequence ${headSeq} for ${roomId}`);
    this.name = 'RoomEventCursorAheadError';
  }
}

export class RoomEventPayloadInvalidError extends Error {
  readonly code = 'EVENT_PAYLOAD_INVALID';

  constructor(
    readonly roomId: string,
    readonly seq: number,
    readonly reason: string,
  ) {
    super(`Invalid room event payload for ${roomId}:${seq}: ${reason}`);
    this.name = 'RoomEventPayloadInvalidError';
  }
}

export class RoomEventTooLargeError extends Error {
  readonly code = 'EVENT_TOO_LARGE';

  constructor(
    readonly roomId: string,
    readonly seq: number,
    readonly eventBytes: number,
    readonly maxBytes: number,
  ) {
    super(`Room event ${roomId}:${seq} is ${eventBytes} bytes and exceeds the ${maxBytes} byte page limit`);
    this.name = 'RoomEventTooLargeError';
  }
}

export class RoomPaginationBoundaryExpiredError extends Error {
  readonly code = 'PAGINATION_BOUNDARY_EXPIRED';

  constructor(readonly roomId: string, readonly beforeMessageId: string) {
    super(`Message pagination boundary ${beforeMessageId} no longer exists in room ${roomId}`);
    this.name = 'RoomPaginationBoundaryExpiredError';
  }
}

export interface MessageUpdateResult {
  room: Room;
  found: boolean;
  updatedMessage?: Message;
}

export type AITerminalTransitionResult =
  | {
      outcome: 'applied';
      room: Room;
      message: Message;
    }
  | {
      outcome: 'obsolete';
    };

export interface AIStreamOwnership {
  ownerId: string | null;
  fence: number;
}

export type AIStreamClaimResult =
  | {
      outcome: 'claimed';
      room: Room;
    }
  | {
      outcome: 'obsolete';
    };

export interface CodeAgentQueueClaimResult {
  room: Room;
  message: Message;
}

export type CodeAgentQueueRetryCheck = (room: Room, message: Message) => Promise<boolean>;

export interface CodeAgentRoomLease {
  roomId: string;
  turnId: string;
  ownerId: string;
  fence: number;
  expiresAt: string;
}

export interface CodeAgentTurnClaim {
  roomId: string;
  turnId: string;
  ownerId: string;
  fence: number;
}

export type PersonalComputerRecords = Pick<DurableRoomStore,
  'readPersonalComputerRecords' | 'readPersonalComputerCommands' | 'putPersonalComputerRecord' | 'patchPersonalComputerRecord'>;

export type PersonalAgentHistoryReplacement = { messageId: string; turnId?: string } & (
  | { kind: 'retry' }
  | { kind: 'edit'; content: string }
);

export interface CodeAgentTurnStartInput {
  roomId: string;
  turn: RoomAgentTurn;
  placeholder: Message;
  ownerId: string;
  now: string;
  leaseTtlMs: number;
  captureWorkspaceRevision?: boolean;
  backendSessionIdBefore?: string;
  backendLastTurnIdBefore?: string;
  queuedMessageId?: string;
  personalReplacement?: PersonalAgentHistoryReplacement;
  personalChoice?: {
    message: Message;
    // Use only the transaction's records here. No adapter calls or network I/O.
    accept(records: PersonalComputerRecords): Promise<string>;
  };
}

export interface CodeAgentWorkspaceActivity {
  messages: Message[];
  summary: {
    toolCalls: number;
    toolResults: number;
    toolErrors: number;
    lastToolName?: string;
  };
}

export interface CodeAgentWorkspaceCheckpointRecord {
  schemaVersion: 1;
  status: 'ready' | 'unavailable';
  objectKey?: string;
  archiveByteSize?: number;
  manifest?: CodeAgentWorkspaceCheckpointManifest;
  error?: string;
}

export type CodeAgentWorkspaceRevisionKind = 'root' | 'turn' | 'restore';
export type CodeAgentCheckpointBoundary = 'before' | 'after';

export interface CodeAgentWorkspaceRevisionRecord {
  id: string;
  roomId: string;
  parentRevisionId?: string;
  kind: CodeAgentWorkspaceRevisionKind;
  turnId?: string;
  restoreId?: string;
  restoredFromRevisionId?: string;
  restoreTargetRevisionId?: string;
  backendSessionId?: string;
  backendLastTurnId?: string;
  traversable: boolean;
  createdAt: string;
}

export interface CodeAgentCheckpointRestoreStep {
  revisionId: string;
  turnId: string;
  direction: 'before' | 'after';
  checkpoint: CodeAgentWorkspaceCheckpointRecord;
}

export interface CodeAgentCheckpointRestorePlan {
  roomId: string;
  checkpointTurnId: string;
  targetBoundary: CodeAgentCheckpointBoundary;
  currentRevisionId: string;
  targetRevisionId: string;
  alreadyAtTarget: boolean;
  targetBackend?: CodeAgentBackend;
  targetBackendSessionId?: string;
  targetBackendLastTurnId?: string;
  steps: CodeAgentCheckpointRestoreStep[];
}

export type CodeAgentTurnStartResult =
  | {
      outcome: 'started';
      room: Room;
      turn: RoomAgentTurn;
      placeholder: Message;
      lease: CodeAgentRoomLease;
      materializedPrompt?: Message;
      choicePrompt?: string;
    }
  | {
      outcome: 'busy' | 'missing_room' | 'queue_conflict' | 'personal_input_removed' | 'invalid_replacement';
    };

export type CodeAgentMessageMutationResult =
  | {
      outcome: 'applied';
      room: Room;
      message: Message;
      roomCostTotal: RoomAICostTotal;
    }
  | {
      outcome: 'stale' | 'obsolete';
    };

/**
 * The terminal transaction deliberately retains the fenced room lease.
 * Its caller must release that lease only after runner and sandbox cleanup.
 */
export interface CodeAgentTurnTerminalInput {
  claim: CodeAgentTurnClaim;
  outcome: 'complete' | 'error' | 'cancelled';
  completedAt: string;
  finalMessageId?: string;
  /** Finalize an existing streaming segment in the terminal transaction. */
  message?: Message;
  expectedMessageOwnership?: AIStreamOwnership;
  /** Append a new terminal error after tool history in the same transaction. */
  appendMessage?: Message;
  deleteMessageIds?: string[];
  sessionId?: string;
  backendTurnId?: string;
  workspaceCheckpoint?: CodeAgentWorkspaceCheckpointRecord;
  cost?: AICost | null;
}

export interface CodeAgentCheckpointRestoreCommitInput {
  roomId: string;
  checkpointTurnId: string;
  restoreId: string;
  restoredByClientId: string;
  lease: CodeAgentRoomLease;
  sourceRevisionId: string;
  targetRevisionId: string;
  resultRevisionId: string;
  targetBoundary: CodeAgentCheckpointBoundary;
  sessionId?: string;
  lastTurnId?: string;
  restoredPaths: string[];
  conflictPaths: string[];
  unavailablePaths: string[];
  restoredAt: string;
}

export interface CodeAgentCheckpointRestoreCommitResult {
  room: Room;
  turn: RoomAgentTurn;
  revision: CodeAgentWorkspaceRevisionRecord;
}

export type CodeAgentTurnTerminalResult =
  | {
      outcome: 'applied' | 'obsolete';
      room: Room;
      turn: RoomAgentTurn;
      message?: Message;
      roomCostTotal: RoomAICostTotal;
    }
  | {
      outcome: 'stale';
    };

export interface CodeAgentQueueMessageUpdate {
  expectedState: CodeAgentQueueState;
  queuedInput: CodeAgentQueuedInput | null;
  content?: string;
  updatedAt?: string;
}

export interface MessageDeleteResult {
  room: Room;
  deleted: boolean;
}

export interface MessageTruncateResult {
  room: Room;
  messages: Message[];
  targetFound: boolean;
  blocked?: boolean;
  aiMessageId?: string;
  imageModelRequired?: boolean;
}

export interface MessageUpdateAndTruncateResult extends MessageTruncateResult {
  updatedMessage?: Message;
}

export interface MediaMessageAppendResult {
  room: Room;
  message: Message;
  asset: MediaAsset;
}

export interface RoomSandboxReplacement {
  sandboxId: string;
  sandboxStatus: RoomSandboxStatus;
  sandboxUpdatedAt: string;
  sandboxArtifactVersion?: string;
  sandboxCodeAgentSourceRef?: string;
}

export interface MediaHistoryPageCursor {
  createdAt: string;
  assetId: string;
}

export interface MediaHistoryPageOptions {
  limit?: number;
  before?: MediaHistoryPageCursor | null;
  after?: MediaHistoryPageCursor | null;
  since?: string;
  kinds?: Array<MediaAsset['kind']>;
}

export interface MediaHistoryPage {
  assets: MediaAsset[];
  /** More results in the requested direction. Assets are always newest first. */
  hasMore: boolean;
}

export interface PendingMediaUpload {
  assetId: string;
  roomId: string;
  objectKey: string;
  kind: MediaAsset['kind'];
  mimeType: string;
  byteSize: number;
  filename?: string;
  uploadedByClientId: string;
  expiresAt: string;
  createdAt: string;
}

export type AudioTranscriptionStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface AudioTranscriptionRecord {
  assetId: string;
  roomId: string;
  messageId: string;
  requestedByClientId: string;
  status: AudioTranscriptionStatus;
  transcript?: string;
  languageCode?: string;
  provider: 'assemblyai';
  providerTranscriptId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AudioTranscriptionUpdate {
  status?: AudioTranscriptionStatus;
  transcript?: string | null;
  languageCode?: string | null;
  providerTranscriptId?: string | null;
  error?: string | null;
  updatedAt?: string;
  completedAt?: string | null;
}

export interface PushSubscriptionRecord {
  clientId: string;
  browserInstanceId?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavePushSubscriptionInput {
  clientId: string;
  browserInstanceId?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}

export type AssistantRunStatus = 'queued' | 'running' | 'finalizing' | 'complete' | 'error' | 'cancelled';

export interface AssistantRunRequestPayloadV1 {
  schemaVersion: 1;
  model: AIModelOption;
  roleName: string;
  systemPrompt: string;
  contextMessages: Message[];
}

export interface AssistantRunTerminalPayloadV1 {
  schemaVersion: 1;
  outcome: 'complete' | 'error';
  message: Message;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface AssistantRunRecord {
  id: string;
  roomId: string;
  requestedByClientId: string;
  aiMessageId: string;
  status: AssistantRunStatus;
  modelId: string;
  apiModel: string;
  provider: AIModelProvider;
  roleName?: string;
  userMessageId?: string;
  systemPrompt?: string;
  maxContextMessages?: number;
  retryForMessageId?: string;
  editedMessageId?: string;
  error?: string;
  createdAt: string;
  queuedAt: string;
  startedAt?: string;
  completedAt?: string;
  updatedAt: string;
  metadata?: Record<string, unknown>;
  requestPayload?: AssistantRunRequestPayloadV1;
  terminalPayload?: AssistantRunTerminalPayloadV1;
  generation: number;
  attempt: number;
  availableAt: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  billingAccountId?: string;
  membershipTier?: SchedulingTier;
  creditState?: AccountCreditState;
  queuePriority?: number;
  chargedCostUsd?: number;
  creditAppliedUsd?: number;
}

export interface AssistantRunClaimToken {
  workerId: string;
  generation: number;
}

export interface AssistantRunClaim {
  run: AssistantRunRecord;
  token: AssistantRunClaimToken;
  phase: 'execute' | 'project';
}

export interface AssistantRunClaimOptions {
  workerId: string;
  leaseMs?: number;
  now?: string;
}

export interface AssistantRunCreationResult {
  room: Room;
  message: Message;
  run: AssistantRunRecord;
}

export type TaskDispatchStatus = 'pending' | 'processing' | 'dispatched';

export interface TaskDispatchRecord {
  runId: string;
  status: TaskDispatchStatus;
  attempts: number;
  availableAt: string;
  createdAt: string;
  updatedAt: string;
  lockedAt?: string;
  lockedBy?: string;
  dispatchedAt?: string;
  lastError?: string;
  queuePriority?: number;
}

export interface TaskDispatchClaimOptions {
  workerId: string;
  limit?: number;
  lockMs?: number;
  now?: string;
}

export interface ActiveTaskDispatchQueryOptions {
  limit?: number;
  graceMs?: number;
  now?: string;
  afterRunId?: string;
}

export interface TaskDispatchClaimToken {
  workerId: string;
  attempt: number;
}

export interface TaskDispatchMetrics {
  pendingCount: number;
  processingCount: number;
  oldestPendingAt?: string;
}

export type AssistantRunProjectionResult =
  | {
      outcome: 'applied';
      room: Room;
      message: Message;
      run: AssistantRunRecord;
      roomCostTotal: RoomAICostTotal;
    }
  | {
      outcome: 'obsolete';
      run: AssistantRunRecord;
    }
  | {
      outcome: 'stale';
    };

export type OutboxEventStatus = 'pending' | 'processing' | 'processed' | 'failed';

export interface OutboxEventRecord {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  roomId?: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attempts: number;
  availableAt: string;
  lockedAt?: string;
  lockedBy?: string;
  processedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboxClaimOptions {
  workerId: string;
  eventTypes?: string[];
  limit?: number;
  now?: string;
  lockMs?: number;
}

export interface OutboxClaimToken {
  workerId: string;
  attempt: number;
}

export interface OutboxFailOptions {
  retryDelayMs?: number;
  maxAttempts?: number;
  now?: string;
}

export type ClientAuthMethod = 'password' | 'google';

export interface ClientAuthTokenRecord {
  clientId: string;
  tokenHash: string;
  createdAt: string;
  accountId?: string;
  authMethod?: ClientAuthMethod;
  expiresAt?: string;
}

export interface GoogleAccountProfile {
  providerSubject: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  avatarUrl?: string;
}

export interface ClientAccount {
  accountId: string;
  primaryClientId: string;
  provider: 'google' | 'password';
  providerSubject: string;
  googleLinked?: boolean;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  avatarUrl?: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export type AccountRole = 'admin';

export interface GrantAccountRoleInput {
  id: string;
  accountId: string;
  role: AccountRole;
  grantedByAccountId?: string;
  metadata?: Record<string, unknown>;
  now?: string;
}

export interface DisconnectGoogleAccountInput {
  id: string;
  clientId: string;
  now?: string;
}

export type DisconnectGoogleAccountResult =
  | 'disconnected'
  | 'password_required'
  | 'not_linked'
  | 'account_not_found';

export interface CreateGoogleAccountInput extends GoogleAccountProfile {
  accountId: string;
  clientId: string;
  now?: string;
}

export interface CreatePasswordAccountInput {
  accountId: string;
  clientId: string;
  now?: string;
}

export interface SetPasswordAccountCredentialsInput extends CreatePasswordAccountInput {
  passwordHash: string;
  authToken: ClientAuthTokenRecord;
}

export interface UpdateAccountMembershipInput {
  accountId: string;
  tier: MembershipTier;
  status: MembershipStatus;
  priorityOverride?: number | null;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  externalProvider?: string | null;
  externalCustomerId?: string | null;
  externalSubscriptionId?: string | null;
  now?: string;
}

export interface AccountMembershipChangeInput extends UpdateAccountMembershipInput {
  id: string;
  idempotencyKey: string;
  creditGrantUsd?: number;
  creditNote?: string;
  metadata?: Record<string, unknown>;
}

export interface AccountCreditGrantInput {
  id: string;
  accountId: string;
  amountUsd: number;
  idempotencyKey: string;
  note?: string;
  metadata?: Record<string, unknown>;
  now?: string;
}

export type AccountAIUsageSource = 'assistant_run' | 'code_agent_gateway' | 'ai_role_draft' | 'personal_chat_title';

export interface AccountAIUsageInput {
  id: string;
  clientId: string;
  source: AccountAIUsageSource;
  costUsd: number;
  provider: AIModelProvider;
  modelId: string;
  roomId?: string;
  turnId?: string;
  messageId?: string;
  now?: string;
}

export interface AccountAIUsageSettlement {
  accountId?: string;
  membershipTier: SchedulingTier;
  costUsd: number;
  creditAppliedUsd: number;
  creditBalanceUsd: number;
  duplicate: boolean;
}

export interface RoomAIUsageInput {
  id: string;
  roomId: string;
  turnId: string;
  costUsd: number;
  provider: AIModelProvider;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
  now?: string;
}

export interface RoomAIUsageSettlement {
  id: string;
  roomCostTotal: RoomAICostTotal;
  duplicate: boolean;
}

export interface RoomAITurnUsageSummary {
  roomId: string;
  turnId: string;
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens: number;
}

export interface RoomSettingsUpdate {
  passwordHash?: string | null;
  postingSchedule?: RoomPostingSchedule | null;
  codeAgentAccess?: Room['codeAgentAccess'] | null;
  codeAgentMode?: Room['codeAgentMode'] | null;
  codeAgentBackend?: Room['codeAgentBackend'] | null;
}

export interface ChatPromptRun {
  placeholder: Message;
  run: AssistantRunRecord;
}

export type IdempotentMessageAppendResult = { removed: true } | {
  aiMessageId?: string;
  aiError?: string;
  room: Room;
  message: Message;
  inserted: boolean;
};

export interface DurableRoomStore {
  createPersonalAgentWatch?(watch: PersonalAgentWatch, room: Room, claim?: {roomId: string;turnId: string}): Promise<PersonalAgentWatch>;
  readPersonalAgentWatches?(clientId: string, options?: { id?: string; roomId?:string; limit?: number; offset?: number }): Promise<{ watches: PersonalAgentWatch[]; total: number }>;
  readDuePersonalAgentWatches?(limit: number): Promise<PersonalAgentWatch[]>;
  controlPersonalAgentWatch?(clientId: string, id: string, action: 'pause' | 'resume' | 'check' | 'stop', expected: PersonalAgentWatchVersion): Promise<PersonalAgentWatch | null>;
  finishPersonalAgentWatchCheck?(outcome: PersonalAgentWatchOutcome): Promise<{ watch: PersonalAgentWatch; notification?: PersonalAgentNotification } | null>;
  savePersonalAgentNotification?(notification: PersonalAgentNotification): Promise<{ notification: PersonalAgentNotification; created: boolean }>;
  readPersonalAgentNotifications?(clientId: string, options?: { unread?: boolean; limit?: number; offset?: number }): Promise<{ notifications: PersonalAgentNotification[]; total: number; unread: number }>;
  readPersonalAgentNotification?(clientId: string, id: string): Promise<PersonalAgentNotification | null>;
  markPersonalAgentNotificationRead?(clientId: string, id: string): Promise<PersonalAgentNotification | null>;

  readPersonalAgentIdeaSource?(clientId: string, kind: PersonalAgentIdeaSourceKind, id: string): Promise<PersonalAgentIdeaSource | null>;
  readPersonalAgentIdeas?(clientId: string, options?: { id?: string; status?: PersonalAgentIdea['status']; limit?: number; offset?: number }): Promise<{ ideas: PersonalAgentIdea[]; total: number }>;
  savePersonalAgentIdea?(idea: PersonalAgentIdea, claim?: { roomId: string; turnId: string }): Promise<PersonalAgentIdea | null>;
  dismissPersonalAgentIdea?(clientId: string, id: string, expectedUpdatedAt: string): Promise<PersonalAgentIdea | null>;
  acceptPersonalAgentIdea?(input: { clientId: string; id: string; expectedUpdatedAt: string; room: Room; message: Message }): Promise<{ idea: PersonalAgentIdea; room: Room } | null>;
  getPersonalAgentBrowserSession?(clientId: string, roomId: string): Promise<PersonalAgentBrowserSession | null>;
  readPersonalAgentBrowserSessions?(clientId: string): Promise<PersonalAgentBrowserSession[]>;
  readPersonalAgentTaskBrowsers?(clientId: string, roomId: string, turnId?: string): Promise<PersonalAgentBrowserSession[]>;
  savePersonalAgentBrowser?(session: PersonalAgentBrowserSession, leaseTurnId: string, observation?: PersonalAgentBrowserObservation): Promise<boolean>;
  readPersonalAgentBrowserObservations?(clientId: string, options: { roomId?: string; turnId?: string; id?: string; limit?: number; offset?: number }): Promise<{ observations: PersonalAgentBrowserObservation[]; total: number }>;
  readPersonalGoogleCredential?(clientId: string): Promise<PersonalGoogleCredential | null>;
  rotatePersonalGoogleCredential?(clientId: string, generation: string): Promise<PersonalGoogleCredential>;
  disconnectPersonalGoogleCredential?(clientId: string, expectedConnectionId: string | null, generation: string): Promise<boolean>;
  savePersonalGoogleCredential?(credential: PersonalGoogleCredential, expectedGeneration: string): Promise<boolean>;
  refreshPersonalGoogleCredential?(clientId: string, connectionId: string, secret: NonNullable<PersonalGoogleCredential['secret']>): Promise<boolean>;
  savePersonalGoogleOAuthState?(state: PersonalGoogleOAuthState): Promise<void>;
  takePersonalGoogleOAuthState?(id: string): Promise<PersonalGoogleOAuthState | null>;
  readPersonalGoogleRecords?(clientId: string, kind: PersonalGoogleRecord['kind'], id?: string): Promise<PersonalGoogleRecord[]>;
  readPersonalAgentPending?(clientId: string, options: { limit: number; offset: number }): Promise<{ items: PersonalAgentPendingItem[]; total: number }>;
  readPersonalAgentTaskReviews?(clientId: string, roomId: string): Promise<PersonalGoogleRecord[]>;
  readPersonalAgentReview?(clientId: string, id: string, onlyActive?: boolean): Promise<PersonalGoogleRecord | null>;
  savePersonalGoogleRecord?(record: PersonalGoogleRecord, expectedUpdatedAt?: string, source?: {roomId:string;turnId:string}): Promise<PersonalGoogleRecord | null>;
  claimPersonalGoogleAction?(clientId: string, id: string, expectedUpdatedAt: string, status: string): Promise<PersonalGoogleRecord | null>;
  savePersonalAgentInputRequest?(input: PersonalAgentInputRequest): Promise<PersonalAgentInputRequest | null>;
  readPersonalAgentInputRequest?(clientId: string,roomId: string,id: string): Promise<PersonalAgentInputRequest|null>;
  readPersonalAgentInputRequests?(clientId: string, roomId: string): Promise<PersonalAgentRoundInput[]>;
  readPersonalAgentAnswers?(clientId: string, roomId: string, beforeAnswerId?: string): Promise<{answers: PersonalAgentSavedAnswer[]; total: number; hasMore: boolean} | null>;
  answerPersonalAgentInputRequest?(clientId: string, id: string, answer: NonNullable<PersonalAgentInputRequest['answer']>, continuation: Message): Promise<{ request: PersonalAgentInputRequest; outcome: PersonalAgentRoundResult; changed: boolean } | null>;
  savePersonalAgentFile?(file: PersonalAgentFile, claim?: { roomId: string; turnId: string }): Promise<PersonalAgentFile | null>;
  // 'missing' permits a first download. A null result rejects a stale connection or turn.
  resolvePersonalGoogleAttachment?(source: PersonalGoogleAttachment, candidate?: PersonalAgentFile): Promise<PersonalAgentFile | 'missing' | null>;
  linkPersonalAgentTaskFile?(clientId:string,fileId:string,claim:{roomId:string;turnId:string}):Promise<boolean>;
  readPersonalAgentFiles?(clientId: string, options?: { id?: string; roomId?:string; limit?: number; offset?: number }): Promise<{ files: PersonalAgentFile[]; total: number }>;
  savePersonalAgentResult?(result: PersonalAgentResult): Promise<PersonalAgentResult | null>;
  readPersonalAgentResultPage?(clientId: string, options: PersonalAgentResultPageOptions): Promise<{ results: PersonalAgentResult[]; hasMore: boolean } | null>;
  readPersonalAgentResults?(clientId: string, options?: { id?: string; roomId?: string; turnId?: string; limit?: number; offset?: number }): Promise<{ results: PersonalAgentResult[]; total: number }>;
  getPersonalAgentProfile?(clientId: string): Promise<PersonalAgentProfile | null>;
  ensurePersonalAgentProfile?(clientId: string): Promise<PersonalAgentProfile>;
  updatePersonalAgentProfile?(clientId: string, updates: Partial<Pick<PersonalAgentProfile, 'name' | 'avatar' | 'instructions' | 'memory' | 'showUpdates' | 'pushEnabled' | 'tone'>>, expectedUpdatedAt?: string): Promise<PersonalAgentProfile | null>;
  readPersonalAgentMemories?(clientId: string, options?: { id?: string; query?: string; kind?: string; limit?: number; offset?: number }): Promise<{ memories: PersonalAgentMemory[]; total: number }>;
  savePersonalAgentMemory?(memory: PersonalAgentMemory, expectedUpdatedAt?: string): Promise<PersonalAgentMemory | null>;
  mergePersonalAgentMemories?(memory: PersonalAgentMemory, entries: { id: string; updatedAt: string }[]): Promise<PersonalAgentMemory | null>;
  deletePersonalAgentMemory?(clientId: string, id: string, expectedUpdatedAt: string): Promise<boolean>;
  readPersonalAgentRooms?(clientId: string): Promise<Room[]>;
  createPersonalAgentThread?(clientId: string, name: string, memoryId?: string): Promise<Room>;
  updatePersonalAgentThread?(clientId: string, roomId: string, updates: { name?: string; archived?: boolean; autoTitle?: boolean }): Promise<Room | null>;
  readPersonalAgentGoals?(clientId: string): Promise<PersonalAgentGoal[]>;
  readPersonalAgentGoalVersion?(clientId: string, goalId: string): Promise<string | null>;
  savePersonalAgentGoal?(goal: PersonalAgentGoal, expectedUpdatedAt?: string): Promise<PersonalAgentGoal>;
  pausePersonalAgentGoal?(goal: PersonalAgentGoal, expectedUpdatedAt: string): Promise<{goal: PersonalAgentGoal; runningTurns: {roomId: string; turnId: string}[]}>;
  stopPersonalAgentGoal?(clientId: string, goalId: string, expectedUpdatedAt: string, remove: boolean): Promise<{goal: PersonalAgentGoal; runningRoomIds: string[]; changedRoomIds: string[]}>;
  deletePersonalAgentGoal?(clientId: string, goalId: string, expectedUpdatedAt?: string): Promise<boolean>;
  readDuePersonalAgentGoals?(now: string, limit?: number): Promise<PersonalAgentGoal[]>;
  readPersonalComputerRecords?(clientId:string,kind:string,id?:string):Promise<{id:string;data:Record<string,unknown>}[]>;
  /** Newest commands plus every running receipt, including those outside the requested history. */
  readPersonalComputerCommands?(clientId:string,kind:string,limit:number):Promise<{id:string;data:Record<string,unknown>}[]>;
  putPersonalComputerRecord?(clientId:string,kind:string,id:string,data:Record<string,unknown>,insertOnly?:boolean):Promise<{id:string;data:Record<string,unknown>}|null>;
  patchPersonalComputerRecord?(clientId:string,kind:string,id:string,expected:Record<string,unknown>,patch:Record<string,unknown>):Promise<{id:string;data:Record<string,unknown>}|null>;
  startPersonalAgentTask?(task:import('../types').PersonalAgentTask,room:Room,message:Message,expectedGoalUpdatedAt?:string):Promise<Room>;
  readReadyPersonalAgentRounds?(): Promise<PersonalAgentRound[]>;
  continuePersonalAgentRound?(round: PersonalAgentRound, message: Message): Promise<PersonalAgentRoundResult>;
  controlPersonalAgentTask?(clientId:string,roomId:string,action:'pause'|'resume'|'cancel'|'retry',continuation:Message):Promise<{room:Room;interruptTurnId?:string}>;
  readPersonalAgentTask?(clientId:string,roomId:string):Promise<import('../types').PersonalAgentTask|null>;
  readRoomByIdStrict?(roomId: string): Promise<Room | null>;
  readPersonalAgentTaskMessages?(roomId: string, beforeMessageId?: string): Promise<Pick<RoomMessagePage, 'messages' | 'hasMore'>>;
  readPersonalAgentTaskTurns?(roomId: string, latestOnly?: boolean): Promise<RoomAgentTurn[]>;
  startPersonalAgentGoalRun?(input: {
    clientId: string;
    goalId: string;
    room: Room;
    message: Message;
    nextRunAt?: string;
    expectedNextRunAt?: string;
    expectedUpdatedAt?: string;
  }): Promise<{ goal: PersonalAgentGoal; room: Room } | null>;
  generateUniqueRoomId(): Promise<string>;
  appendMessage(message: Message): Promise<Room | null>;
  appendMessageIdempotent(message: Message, assistant?: ChatPromptRun): Promise<IdempotentMessageAppendResult | null>;
  appendMessageWithAtomicPosition(message: Message): Promise<Room | null>;
  appendMediaMessageWithAsset(message: Message, asset: MediaAsset, mode?: 'complete-upload'): Promise<MediaMessageAppendResult | 'conflict' | null>;
  upsertMessage(message: Message): Promise<Room | null>;
  claimAIMessageStream(roomId: string, messageId: string, ownership: AIStreamOwnership): Promise<AIStreamClaimResult>;
  finalizeAIMessage(message: Message, expectedOwnership: AIStreamOwnership): Promise<AITerminalTransitionResult>;
  updateMessageContent(roomId: string, messageId: string, updatedContent: string, updatedAt?: string): Promise<MessageUpdateResult | null>;
  setMessageReaction?(
    roomId: string,
    messageId: string,
    clientId: string,
    reaction: 'like' | 'dislike' | null,
  ): Promise<MessageUpdateResult | null>;
  updateCodeAgentQueuedMessage?(roomId: string, messageId: string, update: CodeAgentQueueMessageUpdate): Promise<MessageUpdateResult | null>;
  materializeCodeAgentQueuedMessage?(roomId: string, messageId: string, expectedState: CodeAgentQueueState, turnId?: string, insertedAt?: string): Promise<MessageUpdateResult | null>;
  materializeCodeAgentQueuedMessageForTurn?(roomId: string, messageId: string, expectedState: CodeAgentQueueState, claim: CodeAgentTurnClaim, insertedAt?: string): Promise<MessageUpdateResult | null>;
  claimNextCodeAgentQueuedMessage?(roomId: string, updatedAt?: string, retryRejected?: CodeAgentQueueRetryCheck): Promise<CodeAgentQueueClaimResult | null>;
  deleteCodeAgentQueuedMessage?(roomId: string, messageId: string, expectedState?: CodeAgentQueueState): Promise<MessageDeleteResult | null>;
  findRoomsWithQueuedCodeAgentMessages?(): Promise<string[]>;
  deleteMessageById(roomId: string, messageId: string): Promise<MessageDeleteResult | null>;
  truncateBeforeMessage(roomId: string, messageId: string, assistant?: ChatPromptRun): Promise<MessageTruncateResult | null>;
  truncateAfterMessage(roomId: string, messageId: string, assistant?: ChatPromptRun): Promise<MessageTruncateResult | null>;
  updateMessageAndTruncateAfter(roomId: string, messageId: string, newContent: string, updatedAt?: string, assistant?: ChatPromptRun): Promise<MessageUpdateAndTruncateResult | null>;
  saveMessageHistory(roomId: string, messages: Message[]): Promise<Room | null>;
  clearRoomMessages(roomId: string): Promise<number>;
  readMessageByClientMessageId(roomId: string, clientId: string, clientMessageId: string): Promise<Message | null>;
  wasPersonalInputRemoved?(roomId: string, clientId: string, clientMessageId: string): Promise<boolean>;
  readMessagesByRoom(roomId: string, messageIds?: string[]): Promise<Message[]>;
  readMessageDates(roomId: string, timeZone: string): Promise<string[]>;
  readMessageContext(roomId: string, cursor: MessageHistoryCursor): Promise<MessageContext>;
  readMessagePageByRoom(roomId: string, options?: RoomMessagePageOptions): Promise<RoomMessagePage>;
  readRoomSnapshot?(roomId: string, options?: RoomMessagePageOptions): Promise<RoomSnapshot>;
  readRoomEvents?(roomId: string, options: RoomEventPageOptions): Promise<RoomEventPage>;
  readRoomEvent?(roomId: string, seq: number): Promise<RoomEvent | null>;
  readRoomEventHead?(roomId: string): Promise<number>;
  canReadRoomEvents?(roomId: string, clientId: string): Promise<boolean>;
  readRoomMemberClientIds?(roomId: string, clientIds: string[]): Promise<Set<string>>;
  pruneRoomEvents?(options: RoomEventRetentionOptions): Promise<number>;
  upsertRoomAgentTurn?(turn: RoomAgentTurn): Promise<RoomAgentTurn | null>;
  readRoomAgentTurns?(roomId: string, turnIds?: string[]): Promise<RoomAgentTurn[]>;
  readCodeAgentWorkspaceActivity?(roomId: string, commandLimit?: number): Promise<CodeAgentWorkspaceActivity>;
  beginCodeAgentTurn?(input: CodeAgentTurnStartInput): Promise<CodeAgentTurnStartResult>;
  updateCodeAgentTurn?(turn: RoomAgentTurn, claim: CodeAgentTurnClaim): Promise<RoomAgentTurn | null>;
  appendCodeAgentMessage?(message: Message, claim: CodeAgentTurnClaim, cost?: AICost | null): Promise<CodeAgentMessageMutationResult>;
  finalizeCodeAgentMessage?(message: Message, expectedOwnership: AIStreamOwnership, claim: CodeAgentTurnClaim, cost?: AICost | null): Promise<CodeAgentMessageMutationResult>;
  finishCodeAgentTurn?(input: CodeAgentTurnTerminalInput): Promise<CodeAgentTurnTerminalResult>;
  readCodeAgentWorkspaceCheckpoint?(roomId: string, turnId: string): Promise<{
    turn: RoomAgentTurn;
    backendSessionIdBefore?: string;
    backendLastTurnIdBefore?: string;
    checkpoint: CodeAgentWorkspaceCheckpointRecord;
  } | null>;
  readCodeAgentCheckpointRestorePlan?(roomId: string, turnId: string, targetBoundary?: CodeAgentCheckpointBoundary): Promise<CodeAgentCheckpointRestorePlan | null>;
  commitCodeAgentCheckpointRestore?(input: CodeAgentCheckpointRestoreCommitInput): Promise<CodeAgentCheckpointRestoreCommitResult | null>;
  recoverStaleCodeAgentQueuedMessages?(staleBefore: string, updatedAt?: string): Promise<number>;
  recoverInterruptedCodeAgentRoomStates?(now?: string): Promise<number>;
  failInterruptedRoomAgentTurns?(completedAt?: string): Promise<number>;
  acquireCodeAgentRoomLease?(roomId: string, turnId: string, ownerId: string, now: string, ttlMs: number): Promise<CodeAgentRoomLease | null>;
  hasActiveCodeAgentRoomLease?(roomId: string, now: string, turnId?: string): Promise<boolean>;
  renewCodeAgentRoomLease?(roomId: string, turnId: string, ownerId: string, now: string, ttlMs: number, fence?: number): Promise<CodeAgentRoomLease | null>;
  releaseCodeAgentRoomLease?(roomId: string, turnId: string, ownerId: string, fence?: number): Promise<boolean>;
  saveMediaAsset(asset: MediaAsset): Promise<MediaAsset | null>;
  replaceMessageMediaAsset(roomId: string, messageId: string, asset: MediaAsset): Promise<MessageUpdateResult | null>;
  getMediaAsset(assetId: string): Promise<MediaAsset | null>;
  getMediaAssetByMessageId(messageId: string): Promise<MediaAsset | null>;
  readMediaAssetsByRoom(roomId: string): Promise<MediaAsset[]>;
  readMediaHistoryPageByRoom(roomId: string, options?: MediaHistoryPageOptions): Promise<MediaHistoryPage>;
  deleteMediaAsset(assetId: string): Promise<void>;
  savePendingMediaUpload(upload: PendingMediaUpload): Promise<void>;
  getPendingMediaUpload(assetId: string): Promise<PendingMediaUpload | null>;
  /** True only when this caller claimed an unreferenced object for deletion. */
  deletePendingMediaUpload(assetId: string): Promise<boolean>;
  claimExpiredPendingMediaUploads(now: string, limit?: number): Promise<PendingMediaUpload[]>;
  getAudioTranscription(assetId: string): Promise<AudioTranscriptionRecord | null>;
  createAudioTranscription(record: AudioTranscriptionRecord): Promise<AudioTranscriptionRecord>;
  updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate): Promise<AudioTranscriptionRecord | null>;
  readRoomAICost(roomId: string): Promise<RoomAICostTotal>;
  incrementRoomAICost(roomId: string, cost: AICost | null): Promise<RoomAICostTotal>;
  settleRoomAIUsage?(input: RoomAIUsageInput): Promise<RoomAIUsageSettlement>;
  readRoomAIUsageForTurn?(roomId: string, turnId: string): Promise<RoomAITurnUsageSummary | null>;
  getAssistantRun?(runId: string): Promise<AssistantRunRecord | null>;
  createOutboxEvent?(event: OutboxEventRecord): Promise<OutboxEventRecord | null>;
  createAssistantRunWithMessage?(message: Message, run: AssistantRunRecord): Promise<AssistantRunCreationResult | null>;
  claimAssistantRun?(options: AssistantRunClaimOptions): Promise<AssistantRunClaim | null>;
  claimAssistantRunById?(runId: string, options: AssistantRunClaimOptions): Promise<AssistantRunClaim | null>;
  renewAssistantRunLease?(runId: string, claim: AssistantRunClaimToken, leaseMs: number, now?: string): Promise<boolean>;
  stageAssistantRunTerminal?(runId: string, claim: AssistantRunClaimToken, terminal: AssistantRunTerminalPayloadV1): Promise<AssistantRunRecord | null>;
  projectAssistantRunTerminal?(runId: string, claim: AssistantRunClaimToken): Promise<AssistantRunProjectionResult>;
  releaseAssistantRunClaim?(runId: string, claim: AssistantRunClaimToken, error: string, retryDelayMs: number, now?: string): Promise<boolean>;
  claimTaskDispatches?(options: TaskDispatchClaimOptions): Promise<TaskDispatchRecord[]>;
  markTaskDispatchDispatched?(runId: string, claim: TaskDispatchClaimToken, now?: string): Promise<boolean>;
  releaseTaskDispatch?(runId: string, claim: TaskDispatchClaimToken, error: string, retryDelayMs: number, now?: string): Promise<boolean>;
  readActiveDispatchedTaskDispatches?(options?: ActiveTaskDispatchQueryOptions): Promise<TaskDispatchRecord[]>;
  readTaskDispatchMetrics?(): Promise<TaskDispatchMetrics>;
  claimOutboxEvents?(options: OutboxClaimOptions): Promise<OutboxEventRecord[]>;
  renewOutboxEventLease?(eventId: string, claim: OutboxClaimToken, now?: string): Promise<boolean>;
  markOutboxEventProcessed?(eventId: string, claim: OutboxClaimToken, processedAt?: string): Promise<OutboxEventRecord | null>;
  markOutboxEventFailed?(eventId: string, error: string, claim: OutboxClaimToken, options?: OutboxFailOptions): Promise<OutboxEventRecord | null>;
  saveRoom(room: Room): Promise<Room | null>;
  addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt?: string): Promise<RoomMember | null>;
  removeRoomMember(roomId: string, clientId: string): Promise<boolean>;
  getRoomMember(roomId: string, clientId: string): Promise<RoomMember | null>;
  setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null): Promise<RoomMember | null>;
  isRoomMember(roomId: string, clientId: string): Promise<boolean>;
  readRoomMembers(roomId: string): Promise<RoomMember[]>;
  savePushSubscription(subscription: SavePushSubscriptionInput): Promise<void>;
  deletePushSubscription(clientId: string, endpoint: string): Promise<boolean>;
  readPushSubscriptionsByRoom(roomId: string): Promise<PushSubscriptionRecord[]>;
  setRoomNotificationsMuted(roomId: string, clientId: string, muted: boolean): Promise<boolean>;
  isRoomNotificationsMuted(roomId: string, clientId: string): Promise<boolean>;
  readMutedNotificationClientIdsByRoom(roomId: string): Promise<string[]>;
  getAccountByClientId(clientId: string): Promise<ClientAccount | null>;
  getAccountByGoogleSubject(providerSubject: string): Promise<ClientAccount | null>;
  getAccountRoles(accountId: string): Promise<AccountRole[]>;
  grantAccountRole(input: GrantAccountRoleInput): Promise<boolean | null>;
  createPasswordAccountForClient(input: CreatePasswordAccountInput): Promise<ClientAccount | null>;
  setPasswordAccountCredentials(input: SetPasswordAccountCredentialsInput): Promise<ClientAccount | null>;
  createGoogleAccountForClient(input: CreateGoogleAccountInput): Promise<ClientAccount | null>;
  updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now?: string): Promise<ClientAccount | null>;
  disconnectGoogleAccount(input: DisconnectGoogleAccountInput): Promise<DisconnectGoogleAccountResult>;
  getAccountEntitlementByClientId(clientId: string, now?: string): Promise<AccountEntitlement | null>;
  updateAccountMembership(input: UpdateAccountMembershipInput): Promise<AccountEntitlement | null>;
  applyAccountMembershipChange(input: AccountMembershipChangeInput): Promise<AccountEntitlement | null>;
  grantAccountCredits(input: AccountCreditGrantInput): Promise<AccountEntitlement | null>;
  settleAccountAIUsage(input: AccountAIUsageInput): Promise<AccountAIUsageSettlement | null>;
  setClientPasswordHash(clientId: string, passwordHash: string): Promise<void>;
  getClientPasswordHash(clientId: string): Promise<string | null>;
  saveClientAuthToken(token: ClientAuthTokenRecord): Promise<void>;
  isClientAuthTokenValid(clientId: string, tokenHash: string): Promise<boolean>;
  deleteClientAuthToken(clientId: string, tokenHash: string): Promise<boolean>;
  deleteClientAuthTokens(clientId: string): Promise<void>;
  readRoomPasswordHash(roomId: string): Promise<string | null>;
  updateRoomSettings(roomId: string, updates: RoomSettingsUpdate): Promise<Room | null>;
  updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt?: string): Promise<RoomMember | null>;
  transferRoomOwnership(roomId: string, newOwnerClientId: string, previousOwnerRole?: Exclude<RoomMemberRole, 'owner'>): Promise<Room | null>;
  readRoomsByUser(clientId: string): Promise<Room[]>;
  saveRoomForUser(roomId: string, clientId: string, savedAt?: string): Promise<Room | null>;
  removeSavedRoomForUser(roomId: string, clientId: string): Promise<boolean>;
  readSavedRoomsByUser(clientId: string): Promise<Room[]>;
  readRoomSaverClientIds(roomId: string): Promise<string[]>;
  getRoomById(roomId: string): Promise<Room | null>;
  updateRoomName(roomId: string, creatorId: string, name: string): Promise<Room | null>;
  deleteRoom(roomId: string, creatorId: string): Promise<boolean>;
  countRooms(): Promise<number>;
  compareAndSetRoomSandboxStatus(
    roomId: string,
    expectedStatuses: RoomSandboxStatus[],
    nextStatus: RoomSandboxStatus,
    updatedAt?: string,
    expectedSandboxId?: string
  ): Promise<Room | null>;
  replaceRoomSandbox(roomId: string, expectedSandboxId: string, next: RoomSandboxReplacement): Promise<Room | null>;
  findInterruptedCodeAgentRooms(now?: string): Promise<Room[]>;
  findDanglingToolCalls(): Promise<Message[]>;
  // Durable client profile data. Nicknames live in the durable store so they
  // survive Redis flushes; presence (who is online) stays in the realtime store.
  setClientNickname(clientId: string, nickname: string): Promise<void>;
  getClientNicknames(clientIds: string[]): Promise<Record<string, string>>;
  recordClientPresenceEvent?(event: ClientPresenceEventInput): Promise<void>;
  resetAllDataForTests?(): Promise<void>;
  failInterruptedStreamingMessages?(content: string, options?: InterruptedStreamingMessageRecoveryOptions): Promise<number>;
  heartbeatAIStreamOwner?(ownerId: string, instanceId: string, now: string | undefined, ttlMs: number): Promise<void>;
  releaseAIStreamOwner?(ownerId: string): Promise<void>;
  failOrphanedStreamingMessages?(content: string, now?: string): Promise<number>;
  withMaintenanceLock?<T>(lockName: string, operation: () => Promise<T>): Promise<{ acquired: boolean; result?: T }>;
}

export interface RealtimeRoomStore {
  withRoomAccessMutationLock?<T>(roomId: string, operation: () => Promise<T>): Promise<T>;
  updateRoomMemberCount(roomId: string, clientId: string, socketId: string, isJoining: boolean): Promise<number>;
  updateRoomBrowserPresence(roomId: string, browserInstanceId: string, socketId: string, isJoining: boolean): Promise<void>;
  getRoomMemberCount(roomId: string): Promise<number>;
  getRoomOnlineMemberIds(roomId: string): Promise<string[]>;
  getRoomActiveBrowserInstanceIds(roomId: string): Promise<string[]>;
  clearRealtimeRoomMembers?(): Promise<void>;
  heartbeatRealtimeInstance?(instanceId: string, ttlMs: number): Promise<{ reacquired: boolean }>;
  cleanupExpiredRealtimeInstances?(activeInstanceId: string): Promise<number>;
  getClientIds?(socketIds: string[]): Promise<Map<string, string>>;
  storeClientSession(socketId: string, userId: string, browserInstanceId?: string): Promise<void>;
  getClientId(socketId: string): Promise<string | null>;
  getBrowserInstanceId(socketId: string): Promise<string | null>;
  removeClientSession(socketId: string): Promise<void>;
  storeUserRooms(socketId: string, roomIds: string[]): Promise<void>;
  getUserRooms(socketId: string): Promise<string[]>;
  resetAllDataForTests?(): Promise<void>;
}

// Joins realtime presence (online member ids) with durable nicknames.
export interface RoomPresenceStore {
  getRoomOnlineMembers(roomId: string): Promise<RoomOnlineMember[]>;
}

export interface RoomMessageCacheStore {
  readCachedRoomMessages(roomId: string, eventSeq: number): Promise<Message[] | null>;
  writeRoomMessagesCache(roomId: string, messages: Message[], eventSeq: number): Promise<void>;
  invalidateRoomMessagesCache(roomId: string): Promise<void>;
  invalidateAllRoomMessagesCaches(): Promise<void>;
}

export type RoomStore = DurableRoomStore & RealtimeRoomStore & RoomPresenceStore;

export class CompositeRoomStore implements RoomStore {
  getPersonalAgentProfile(clientId: string) {
    return this.durableStore.getPersonalAgentProfile?.(clientId) || Promise.resolve(null);
  }

  ensurePersonalAgentProfile(clientId: string) {
    if (!this.durableStore.ensurePersonalAgentProfile) throw new Error('Personal agents require PostgreSQL');
    return this.durableStore.ensurePersonalAgentProfile(clientId);
  }

  async updatePersonalAgentProfile(clientId: string, updates: Partial<Pick<PersonalAgentProfile, 'name' | 'avatar' | 'instructions' | 'memory' | 'showUpdates' | 'pushEnabled' | 'tone'>>, expectedUpdatedAt?: string) {
    const profile = await this.durableStore.updatePersonalAgentProfile?.(clientId, updates, expectedUpdatedAt);
    if (profile) this.signalPersonalAgentChange(clientId);
    return profile ?? null;
  }

  createPersonalAgentWatch(watch: PersonalAgentWatch, room: Room, claim?: {roomId: string;turnId: string}) { return this.durableStore.createPersonalAgentWatch!(watch, room, claim); }
  readPersonalAgentWatches(clientId: string, options?: { id?: string; roomId?:string; limit?: number; offset?: number }) { return this.durableStore.readPersonalAgentWatches!(clientId, options); }
  readDuePersonalAgentWatches(limit: number) { return this.durableStore.readDuePersonalAgentWatches!(limit); }
  async controlPersonalAgentWatch(clientId: string, id: string, action: 'pause' | 'resume' | 'check' | 'stop', expected: PersonalAgentWatchVersion) {
    const watch = await this.durableStore.controlPersonalAgentWatch!(clientId, id, action, expected);
    if (watch) this.signalPersonalAgentChange(clientId);
    return watch;
  }
  finishPersonalAgentWatchCheck(outcome: PersonalAgentWatchOutcome) { return this.durableStore.finishPersonalAgentWatchCheck!(outcome); }
  savePersonalAgentNotification(notification: PersonalAgentNotification) { return this.durableStore.savePersonalAgentNotification!(notification); }
  readPersonalAgentNotifications(clientId: string, options?: { unread?: boolean; limit?: number; offset?: number }) { return this.durableStore.readPersonalAgentNotifications!(clientId, options); }
  readPersonalAgentNotification(clientId: string, id: string) { return this.durableStore.readPersonalAgentNotification!(clientId, id); }
  async markPersonalAgentNotificationRead(clientId: string, id: string) {
    const notice = await this.durableStore.markPersonalAgentNotificationRead!(clientId, id);
    if (notice) this.signalPersonalAgentChange(clientId);
    return notice;
  }

  readPersonalAgentIdeaSource(clientId: string, kind: PersonalAgentIdeaSourceKind, id: string) {
    return this.durableStore.readPersonalAgentIdeaSource!(clientId, kind, id);
  }
  readPersonalAgentIdeas(clientId: string, options?: { id?: string; status?: PersonalAgentIdea['status']; limit?: number; offset?: number }) {
    return this.durableStore.readPersonalAgentIdeas!(clientId, options);
  }
  async savePersonalAgentIdea(idea: PersonalAgentIdea, claim?: { roomId: string; turnId: string }) {
    const saved = await this.durableStore.savePersonalAgentIdea!(idea, claim);
    if (claim && saved) this.signalPersonalAgentChange(idea.clientId);
    return saved;
  }
  dismissPersonalAgentIdea(clientId: string, id: string, expectedUpdatedAt: string) {
    return this.durableStore.dismissPersonalAgentIdea!(clientId, id, expectedUpdatedAt);
  }
  acceptPersonalAgentIdea(input: { clientId: string; id: string; expectedUpdatedAt: string; room: Room; message: Message }) {
    return this.durableStore.acceptPersonalAgentIdea!(input);
  }
  getPersonalAgentBrowserSession(clientId: string, roomId: string) {
    if (!this.durableStore.getPersonalAgentBrowserSession) throw new Error('Personal browsing requires PostgreSQL');
    return this.durableStore.getPersonalAgentBrowserSession(clientId, roomId);
  }

  readPersonalAgentBrowserSessions(clientId: string) {
    if (!this.durableStore.readPersonalAgentBrowserSessions) throw new Error('Personal browsing requires PostgreSQL');
    return this.durableStore.readPersonalAgentBrowserSessions(clientId);
  }

  readPersonalAgentTaskBrowsers(clientId: string, roomId: string, turnId?: string) {
    if (!this.durableStore.readPersonalAgentTaskBrowsers) throw new Error('Personal browsing requires PostgreSQL');
    return this.durableStore.readPersonalAgentTaskBrowsers(clientId, roomId, turnId);
  }

  savePersonalAgentBrowser(session: PersonalAgentBrowserSession, leaseTurnId: string, observation?: PersonalAgentBrowserObservation) {
    if (!this.durableStore.savePersonalAgentBrowser) throw new Error('Personal browsing requires PostgreSQL');
    return this.durableStore.savePersonalAgentBrowser(session, leaseTurnId, observation);
  }

  readPersonalAgentBrowserObservations(clientId: string, options: { roomId?: string; turnId?: string; id?: string; limit?: number; offset?: number }) {
    if (!this.durableStore.readPersonalAgentBrowserObservations) throw new Error('Personal browsing requires PostgreSQL');
    return this.durableStore.readPersonalAgentBrowserObservations(clientId, options);
  }

  readPersonalGoogleCredential(clientId: string) { return this.durableStore.readPersonalGoogleCredential!(clientId); }
  rotatePersonalGoogleCredential(clientId: string, generation: string) { return this.durableStore.rotatePersonalGoogleCredential!(clientId, generation); }
  async disconnectPersonalGoogleCredential(clientId: string, expectedConnectionId: string | null, generation: string) {
    const saved = await this.durableStore.disconnectPersonalGoogleCredential!(clientId, expectedConnectionId, generation);
    if (saved) this.signalPersonalAgentChange(clientId);
    return saved;
  }
  async savePersonalGoogleCredential(credential: PersonalGoogleCredential, expectedGeneration: string) {
    const saved = await this.durableStore.savePersonalGoogleCredential!(credential, expectedGeneration);
    if (saved) this.signalPersonalAgentChange(credential.clientId);
    return saved;
  }
  refreshPersonalGoogleCredential(clientId: string, connectionId: string, secret: NonNullable<PersonalGoogleCredential['secret']>) { return this.durableStore.refreshPersonalGoogleCredential!(clientId,connectionId,secret); }
  savePersonalGoogleOAuthState(state: PersonalGoogleOAuthState) { return this.durableStore.savePersonalGoogleOAuthState!(state); }
  takePersonalGoogleOAuthState(id: string) { return this.durableStore.takePersonalGoogleOAuthState!(id); }
  readPersonalGoogleRecords(clientId: string, kind: PersonalGoogleRecord['kind'], id?: string) { return this.durableStore.readPersonalGoogleRecords!(clientId,kind,id); }
  readPersonalAgentPending(clientId: string, options: { limit: number; offset: number }) { return this.durableStore.readPersonalAgentPending!(clientId,options); }
  readPersonalAgentTaskReviews(clientId: string, roomId: string) { return this.durableStore.readPersonalAgentTaskReviews!(clientId, roomId); }
  readPersonalAgentReview(clientId: string, id: string, onlyActive?: boolean) { return this.durableStore.readPersonalAgentReview!(clientId,id,onlyActive); }
  async savePersonalGoogleRecord(record: PersonalGoogleRecord, expectedUpdatedAt?: string, source?: {roomId:string;turnId:string}) {
    const saved = await this.durableStore.savePersonalGoogleRecord!(record, expectedUpdatedAt, source);
    if (saved?.kind === 'action') this.signalPersonalAgentChange(record.clientId);
    return saved;
  }
  async claimPersonalGoogleAction(clientId: string, id: string, expectedUpdatedAt: string, status: string) {
    const action = await this.durableStore.claimPersonalGoogleAction!(clientId, id, expectedUpdatedAt, status);
    if (action) this.signalPersonalAgentChange(clientId);
    return action;
  }
  async savePersonalAgentInputRequest(input: PersonalAgentInputRequest) {
    const saved = await this.durableStore.savePersonalAgentInputRequest!(input);
    if (saved) this.signalPersonalAgentChange(input.clientId);
    return saved;
  }
  readPersonalAgentInputRequest(clientId: string,roomId: string,id: string) { return this.durableStore.readPersonalAgentInputRequest!(clientId,roomId,id); }
  readPersonalAgentInputRequests(clientId: string,roomId: string) { return this.durableStore.readPersonalAgentInputRequests!(clientId,roomId); }
  readPersonalAgentAnswers(clientId: string, roomId: string, beforeAnswerId?: string) {
    return this.durableStore.readPersonalAgentAnswers!(clientId,roomId,beforeAnswerId);
  }
  async answerPersonalAgentInputRequest(clientId:string,id:string,answer:NonNullable<PersonalAgentInputRequest['answer']>,continuation:Message){
    const saved=await this.durableStore.answerPersonalAgentInputRequest!(clientId,id,answer,continuation);
    if(saved?.outcome && 'room' in saved.outcome)await this.invalidateRoomMessagesCache(continuation.roomId);
    if (saved?.changed) this.signalPersonalAgentChange(clientId);
    return saved;
  }
  savePersonalAgentFile(file: PersonalAgentFile, claim?: { roomId: string; turnId: string }) {
    if (!this.durableStore.savePersonalAgentFile) throw new Error('Personal files require PostgreSQL');
    return this.durableStore.savePersonalAgentFile(file, claim);
  }

  resolvePersonalGoogleAttachment(source: PersonalGoogleAttachment, candidate?: PersonalAgentFile) {
    return this.durableStore.resolvePersonalGoogleAttachment!(source, candidate);
  }

  linkPersonalAgentTaskFile(clientId:string,fileId:string,claim:{roomId:string;turnId:string}){
    if(!this.durableStore.linkPersonalAgentTaskFile)throw new Error('Personal files require PostgreSQL');
    return this.durableStore.linkPersonalAgentTaskFile(clientId,fileId,claim);
  }

  readPersonalAgentFiles(clientId: string, options?: { id?: string; roomId?:string; limit?: number; offset?: number }) {
    if (!this.durableStore.readPersonalAgentFiles) throw new Error('Personal files require PostgreSQL');
    return this.durableStore.readPersonalAgentFiles(clientId, options);
  }

  savePersonalAgentResult(result: PersonalAgentResult) {
    if (!this.durableStore.savePersonalAgentResult) throw new Error('Personal results require PostgreSQL');
    return this.durableStore.savePersonalAgentResult(result);
  }

  readPersonalAgentResultPage(clientId: string, options: PersonalAgentResultPageOptions) {
    return this.durableStore.readPersonalAgentResultPage!(clientId, options);
  }

  readPersonalAgentResults(clientId: string, options?: { id?: string; roomId?: string; turnId?: string; limit?: number; offset?: number }) {
    if (!this.durableStore.readPersonalAgentResults) throw new Error('Personal results require PostgreSQL');
    return this.durableStore.readPersonalAgentResults(clientId, options);
  }

  readPersonalAgentMemories(clientId: string, options?: { id?: string; query?: string; kind?: string; limit?: number; offset?: number }) {
    return this.durableStore.readPersonalAgentMemories?.(clientId, options) || Promise.resolve({ memories: [], total: 0 });
  }

  async savePersonalAgentMemory(memory: PersonalAgentMemory, expectedUpdatedAt?: string) {
    if (!this.durableStore.savePersonalAgentMemory) throw new Error('Personal memory requires PostgreSQL');
    const saved = await this.durableStore.savePersonalAgentMemory(memory, expectedUpdatedAt);
    if (saved) this.signalPersonalAgentChange(memory.clientId);
    return saved;
  }

  async mergePersonalAgentMemories(memory: PersonalAgentMemory, entries: { id: string; updatedAt: string }[]) {
    if (!this.durableStore.mergePersonalAgentMemories) throw new Error('Personal memory requires PostgreSQL');
    const merged = await this.durableStore.mergePersonalAgentMemories(memory, entries);
    if (merged) this.signalPersonalAgentChange(memory.clientId);
    return merged;
  }

  async deletePersonalAgentMemory(clientId: string, id: string, expectedUpdatedAt: string) {
    const deleted = await this.durableStore.deletePersonalAgentMemory?.(clientId, id, expectedUpdatedAt);
    if (deleted) this.signalPersonalAgentChange(clientId);
    return deleted ?? false;
  }

  readPersonalAgentRooms(clientId: string) {
    return this.durableStore.readPersonalAgentRooms?.(clientId) || Promise.resolve([]);
  }

  createPersonalAgentThread(clientId: string, name: string, memoryId?: string) {
    if (!this.durableStore.createPersonalAgentThread) throw new Error('Personal agents require PostgreSQL');
    return this.durableStore.createPersonalAgentThread(clientId, name, memoryId);
  }

  updatePersonalAgentThread(clientId: string, roomId: string, updates: { name?: string; archived?: boolean; autoTitle?: boolean }) {
    if (!this.durableStore.updatePersonalAgentThread) throw new Error('Personal agents require PostgreSQL');
    return this.durableStore.updatePersonalAgentThread(clientId, roomId, updates);
  }

  readPersonalAgentGoals(clientId: string) {
    return this.durableStore.readPersonalAgentGoals?.(clientId) || Promise.resolve([]);
  }
  readPersonalAgentGoalVersion(clientId: string, goalId: string) {
    return this.durableStore.readPersonalAgentGoalVersion!(clientId, goalId);
  }

  async savePersonalAgentGoal(goal: PersonalAgentGoal, expectedUpdatedAt?: string) {
    if (!this.durableStore.savePersonalAgentGoal) throw new Error('Personal agents require PostgreSQL');
    const saved = await this.durableStore.savePersonalAgentGoal(goal, expectedUpdatedAt);
    this.signalPersonalAgentChange(goal.clientId);
    return saved;
  }

  async pausePersonalAgentGoal(goal: PersonalAgentGoal, expectedUpdatedAt: string) {
    if (!this.durableStore.pausePersonalAgentGoal) throw new Error('Personal agents require PostgreSQL');
    const result = await this.durableStore.pausePersonalAgentGoal(goal, expectedUpdatedAt);
    this.signalPersonalAgentChange(goal.clientId);
    return result;
  }

  async stopPersonalAgentGoal(clientId: string, goalId: string, expectedUpdatedAt: string, remove: boolean) {
    if (!this.durableStore.stopPersonalAgentGoal) throw new Error('Personal agents require PostgreSQL');
    const result = await this.durableStore.stopPersonalAgentGoal(clientId, goalId, expectedUpdatedAt, remove);
    await Promise.all(result.changedRoomIds.map(id => this.invalidateRoomMessagesCache(id)));
    this.signalPersonalAgentChange(clientId);
    return result;
  }

  deletePersonalAgentGoal(clientId: string, goalId: string, expectedUpdatedAt?: string) {
    return this.durableStore.deletePersonalAgentGoal?.(clientId, goalId, expectedUpdatedAt) || Promise.resolve(false);
  }

  readDuePersonalAgentGoals(now: string, limit?: number) {
    return this.durableStore.readDuePersonalAgentGoals?.(now, limit) || Promise.resolve([]);
  }

  readPersonalComputerRecords(clientId:string,kind:string,id?:string){return this.durableStore.readPersonalComputerRecords!(clientId,kind,id);}
  readPersonalComputerCommands(clientId:string,kind:string,limit:number){return this.durableStore.readPersonalComputerCommands!(clientId,kind,limit);}
  putPersonalComputerRecord(clientId:string,kind:string,id:string,data:Record<string,unknown>,insertOnly?:boolean){return this.durableStore.putPersonalComputerRecord!(clientId,kind,id,data,insertOnly);}
  patchPersonalComputerRecord(clientId:string,kind:string,id:string,expected:Record<string,unknown>,patch:Record<string,unknown>){return this.durableStore.patchPersonalComputerRecord!(clientId,kind,id,expected,patch);}
  startPersonalAgentTask(task:import('../types').PersonalAgentTask,room:Room,message:Message,expectedGoalUpdatedAt?:string){
    return this.durableStore.startPersonalAgentTask!(task,room,message,expectedGoalUpdatedAt);
  }
  readReadyPersonalAgentRounds() { return this.durableStore.readReadyPersonalAgentRounds!(); }
  async continuePersonalAgentRound(round: PersonalAgentRound, message: Message) {
    const outcome = await this.durableStore.continuePersonalAgentRound!(round, message);
    if (outcome && 'room' in outcome) {
      await this.invalidateRoomMessagesCache(outcome.room.id);
      this.signalPersonalAgentChange(round.clientId);
    }
    return outcome;
  }
  async controlPersonalAgentTask(clientId:string,roomId:string,action:'pause'|'resume'|'cancel'|'retry',continuation:Message){
    const result=await this.durableStore.controlPersonalAgentTask!(clientId,roomId,action,continuation);
    await this.invalidateRoomMessagesCache(roomId);
    this.signalPersonalAgentChange(clientId);
    return result;
  }
  readPersonalAgentTask(clientId:string,roomId:string){return this.durableStore.readPersonalAgentTask!(clientId,roomId);}
  readRoomByIdStrict(roomId: string) { return this.durableStore.readRoomByIdStrict!(roomId); }
  readPersonalAgentTaskMessages(roomId: string, beforeMessageId?: string) {
    return this.durableStore.readPersonalAgentTaskMessages!(roomId, beforeMessageId);
  }
  readPersonalAgentTaskTurns(roomId: string, latestOnly?: boolean) {
    return this.durableStore.readPersonalAgentTaskTurns!(roomId, latestOnly);
  }
  startPersonalAgentGoalRun(input: { clientId: string; goalId: string; room: Room; message: Message; nextRunAt?: string; expectedNextRunAt?: string; expectedUpdatedAt?: string }) {
    if (!this.durableStore.startPersonalAgentGoalRun) throw new Error('Personal agents require PostgreSQL');
    return this.durableStore.startPersonalAgentGoalRun(input);
  }

  constructor(
    private readonly durableStore: DurableRoomStore,
    private readonly realtimeStore: RealtimeRoomStore,
    private readonly messageCacheStore?: RoomMessageCacheStore,
    private readonly onPersonalAgentChange?: (clientId: string) => void,
  ) {}

  private signalPersonalAgentChange(clientId: string) {
    // UI and tool writes share this boundary. A hint carries no user content
    // and a socket failure must not turn a committed mutation into a retry.
    try {
      this.onPersonalAgentChange?.(clientId);
    } catch {
      // Clients also refresh from the durable store on reconnect and focus.
    }
  }

  private async ignoreCacheFailure(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch {
      // Cache failures must not affect durable writes.
    }
  }

  private async invalidateRoomMessagesCache(roomId: string): Promise<void> {
    if (!this.messageCacheStore) {
      return;
    }

    await this.ignoreCacheFailure(() => this.messageCacheStore!.invalidateRoomMessagesCache(roomId));
  }

  withRoomAccessMutationLock<T>(roomId: string, operation: () => Promise<T>): Promise<T> {
    return this.realtimeStore.withRoomAccessMutationLock
      ? this.realtimeStore.withRoomAccessMutationLock(roomId, operation)
      : operation();
  }

  generateUniqueRoomId() {
    return this.durableStore.generateUniqueRoomId();
  }

  async appendMessage(message: Message) {
    const updatedRoom = await this.durableStore.appendMessage(message);
    if (updatedRoom) {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return updatedRoom;
  }

  async appendMessageIdempotent(message: Message, assistant?: ChatPromptRun) {
    const result = await this.durableStore.appendMessageIdempotent(message, assistant);
    if (result && !('removed' in result) && result.inserted) {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  async appendMessageWithAtomicPosition(message: Message) {
    const updatedRoom = await this.durableStore.appendMessageWithAtomicPosition(message);
    if (updatedRoom) {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return updatedRoom;
  }

  async appendMediaMessageWithAsset(message: Message, asset: MediaAsset, mode?: 'complete-upload') {
    const result = await this.durableStore.appendMediaMessageWithAsset(message, asset, mode);
    if (result && result !== 'conflict') {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  async upsertMessage(message: Message) {
    const updatedRoom = await this.durableStore.upsertMessage(message);
    if (updatedRoom) {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return updatedRoom;
  }

  async claimAIMessageStream(roomId: string, messageId: string, ownership: AIStreamOwnership) {
    const result = await this.durableStore.claimAIMessageStream(roomId, messageId, ownership);
    if (result.outcome === 'claimed') {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async finalizeAIMessage(message: Message, expectedOwnership: AIStreamOwnership) {
    const result = await this.durableStore.finalizeAIMessage(message, expectedOwnership);
    if (result.outcome === 'applied') {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  async saveMessageHistory(roomId: string, messages: Message[]) {
    const updatedRoom = await this.durableStore.saveMessageHistory(roomId, messages);
    if (updatedRoom) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return updatedRoom;
  }

  async updateMessageContent(roomId: string, messageId: string, updatedContent: string, updatedAt?: string) {
    const result = await this.durableStore.updateMessageContent(roomId, messageId, updatedContent, updatedAt);
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async setMessageReaction(
    roomId: string,
    messageId: string,
    clientId: string,
    reaction: 'like' | 'dislike' | null,
  ) {
    if (!this.durableStore.setMessageReaction) {
      return null;
    }
    const result = await this.durableStore.setMessageReaction(roomId, messageId, clientId, reaction);
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async updateCodeAgentQueuedMessage(roomId: string, messageId: string, update: CodeAgentQueueMessageUpdate) {
    if (!this.durableStore.updateCodeAgentQueuedMessage) {
      return null;
    }
    const result = await this.durableStore.updateCodeAgentQueuedMessage(roomId, messageId, update);
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async materializeCodeAgentQueuedMessage(roomId: string, messageId: string, expectedState: CodeAgentQueueState, turnId?: string, insertedAt?: string) {
    if (!this.durableStore.materializeCodeAgentQueuedMessage) {
      return null;
    }
    const result = await this.durableStore.materializeCodeAgentQueuedMessage(roomId, messageId, expectedState, turnId, insertedAt);
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async materializeCodeAgentQueuedMessageForTurn(
    roomId: string,
    messageId: string,
    expectedState: CodeAgentQueueState,
    claim: CodeAgentTurnClaim,
    insertedAt?: string,
  ) {
    if (!this.durableStore.materializeCodeAgentQueuedMessageForTurn) {
      throw new Error('The durable store does not support fenced code-agent queue materialization');
    }
    const result = await this.durableStore.materializeCodeAgentQueuedMessageForTurn(
      roomId,
      messageId,
      expectedState,
      claim,
      insertedAt,
    );
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async claimNextCodeAgentQueuedMessage(roomId: string, updatedAt?: string, retryRejected?: CodeAgentQueueRetryCheck) {
    if (!this.durableStore.claimNextCodeAgentQueuedMessage) {
      return null;
    }
    const result = await this.durableStore.claimNextCodeAgentQueuedMessage(roomId, updatedAt, retryRejected);
    if (result) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async deleteCodeAgentQueuedMessage(roomId: string, messageId: string, expectedState?: CodeAgentQueueState) {
    if (!this.durableStore.deleteCodeAgentQueuedMessage) {
      return null;
    }
    const result = await this.durableStore.deleteCodeAgentQueuedMessage(roomId, messageId, expectedState);
    if (result?.deleted) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  findRoomsWithQueuedCodeAgentMessages() {
    return this.durableStore.findRoomsWithQueuedCodeAgentMessages?.() || Promise.resolve([]);
  }

  async deleteMessageById(roomId: string, messageId: string) {
    const result = await this.durableStore.deleteMessageById(roomId, messageId);
    if (result?.deleted) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async truncateBeforeMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
    const result = await this.durableStore.truncateBeforeMessage(roomId, messageId, assistant);
    if (result?.targetFound && !result.blocked) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async truncateAfterMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
    const result = await this.durableStore.truncateAfterMessage(roomId, messageId, assistant);
    if (result?.targetFound && !result.blocked) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async updateMessageAndTruncateAfter(roomId: string, messageId: string, newContent: string, updatedAt?: string, assistant?: ChatPromptRun) {
    const result = await this.durableStore.updateMessageAndTruncateAfter(roomId, messageId, newContent, updatedAt, assistant);
    if (result?.targetFound && !result.blocked) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  async clearRoomMessages(roomId: string) {
    const count = await this.durableStore.clearRoomMessages(roomId);
    await this.invalidateRoomMessagesCache(roomId);
    return count;
  }

  readMessageByClientMessageId(roomId: string, clientId: string, clientMessageId: string) {
    return this.durableStore.readMessageByClientMessageId(roomId, clientId, clientMessageId);
  }

  wasPersonalInputRemoved(roomId: string, clientId: string, clientMessageId: string) {
    return this.durableStore.wasPersonalInputRemoved!(roomId, clientId, clientMessageId);
  }

  async readMessagesByRoom(roomId: string, messageIds?: string[]) {
    // The cache holds complete rooms only. Never serve or populate it with a subset.
    if (messageIds) return this.durableStore.readMessagesByRoom(roomId, messageIds);

    let cacheEventSeq: number | undefined;

    if (this.messageCacheStore && this.durableStore.readRoomEventHead) {
      try {
        cacheEventSeq = await this.durableStore.readRoomEventHead(roomId);
        const cachedMessages = await this.messageCacheStore.readCachedRoomMessages(roomId, cacheEventSeq);
        if (cachedMessages) {
          return cachedMessages;
        }
      } catch {
        // Cache failures must fall through to durable reads.
      }
    }

    const messages = await this.durableStore.readMessagesByRoom(roomId);
    if (this.messageCacheStore && this.durableStore.readRoomEventHead && cacheEventSeq !== undefined) {
      await this.ignoreCacheFailure(async () => {
        const currentEventSeq = await this.durableStore.readRoomEventHead!(roomId);
        if (currentEventSeq === cacheEventSeq) {
          await this.messageCacheStore!.writeRoomMessagesCache(roomId, messages, cacheEventSeq);
        }
      });
    }
    return messages;
  }

  readMessageDates(roomId: string, timeZone: string) {
    return this.durableStore.readMessageDates(roomId, timeZone);
  }

  readMessageContext(roomId: string, cursor: MessageHistoryCursor) {
    return this.durableStore.readMessageContext(roomId, cursor);
  }

  readMessagePageByRoom(roomId: string, options?: RoomMessagePageOptions) {
    return this.durableStore.readMessagePageByRoom(roomId, options);
  }

  readRoomSnapshot(roomId: string, options?: RoomMessagePageOptions) {
    if (!this.durableStore.readRoomSnapshot) {
      throw new Error('The durable store does not support room event snapshots');
    }
    return this.durableStore.readRoomSnapshot(roomId, options);
  }

  readRoomEvents(roomId: string, options: RoomEventPageOptions) {
    if (!this.durableStore.readRoomEvents) {
      throw new Error('The durable store does not support room event replay');
    }
    return this.durableStore.readRoomEvents(roomId, options);
  }

  readRoomEvent(roomId: string, seq: number) {
    return this.durableStore.readRoomEvent?.(roomId, seq) || Promise.resolve(null);
  }

  readRoomEventHead(roomId: string) {
    return this.durableStore.readRoomEventHead?.(roomId) || Promise.resolve(0);
  }

  canReadRoomEvents(roomId: string, clientId: string) {
    if (this.durableStore.canReadRoomEvents) {
      return this.durableStore.canReadRoomEvents(roomId, clientId);
    }
    return this.durableStore.getRoomMember(roomId, clientId).then(member => Boolean(member));
  }

  readRoomMemberClientIds(roomId: string, clientIds: string[]) {
    return this.durableStore.readRoomMemberClientIds?.(roomId, clientIds) || Promise.resolve(new Set<string>());
  }

  pruneRoomEvents(options: RoomEventRetentionOptions) {
    return this.durableStore.pruneRoomEvents?.(options) || Promise.resolve(0);
  }

  upsertRoomAgentTurn(turn: RoomAgentTurn) {
    return this.durableStore.upsertRoomAgentTurn?.(turn) || Promise.resolve(null);
  }

  readRoomAgentTurns(roomId: string, turnIds?: string[]) {
    return this.durableStore.readRoomAgentTurns?.(roomId, turnIds) || Promise.resolve([]);
  }

  readCodeAgentWorkspaceActivity(roomId: string, commandLimit?: number) {
    return this.durableStore.readCodeAgentWorkspaceActivity?.(roomId, commandLimit) || Promise.resolve({
      messages: [],
      summary: { toolCalls: 0, toolResults: 0, toolErrors: 0 },
    });
  }

  async beginCodeAgentTurn(input: CodeAgentTurnStartInput) {
    if (!this.durableStore.beginCodeAgentTurn) {
      throw new Error('The durable store does not support atomic code-agent turns');
    }
    const result = await this.durableStore.beginCodeAgentTurn(input);
    if (result.outcome === 'started') {
      await this.invalidateRoomMessagesCache(input.roomId);
    }
    return result;
  }

  updateCodeAgentTurn(turn: RoomAgentTurn, claim: CodeAgentTurnClaim) {
    if (!this.durableStore.updateCodeAgentTurn) {
      throw new Error('The durable store does not support fenced code-agent turn updates');
    }
    return this.durableStore.updateCodeAgentTurn(turn, claim);
  }

  async appendCodeAgentMessage(message: Message, claim: CodeAgentTurnClaim, cost?: AICost | null) {
    if (!this.durableStore.appendCodeAgentMessage) {
      throw new Error('The durable store does not support fenced code-agent messages');
    }
    const result = await this.durableStore.appendCodeAgentMessage(message, claim, cost);
    if (result.outcome === 'applied') {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  async finalizeCodeAgentMessage(
    message: Message,
    expectedOwnership: AIStreamOwnership,
    claim: CodeAgentTurnClaim,
    cost?: AICost | null,
  ) {
    if (!this.durableStore.finalizeCodeAgentMessage) {
      throw new Error('The durable store does not support fenced code-agent message finalization');
    }
    const result = await this.durableStore.finalizeCodeAgentMessage(message, expectedOwnership, claim, cost);
    if (result.outcome === 'applied') {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  async finishCodeAgentTurn(input: CodeAgentTurnTerminalInput) {
    if (!this.durableStore.finishCodeAgentTurn) {
      throw new Error('The durable store does not support atomic code-agent completion');
    }
    const result = await this.durableStore.finishCodeAgentTurn(input);
    if (result.outcome !== 'stale') {
      await this.invalidateRoomMessagesCache(input.claim.roomId);
    }
    return result;
  }

  readCodeAgentWorkspaceCheckpoint(roomId: string, turnId: string) {
    return this.durableStore.readCodeAgentWorkspaceCheckpoint?.(roomId, turnId) || Promise.resolve(null);
  }

  readCodeAgentCheckpointRestorePlan(roomId: string, turnId: string, targetBoundary?: CodeAgentCheckpointBoundary) {
    return this.durableStore.readCodeAgentCheckpointRestorePlan?.(roomId, turnId, targetBoundary) || Promise.resolve(null);
  }

  commitCodeAgentCheckpointRestore(input: CodeAgentCheckpointRestoreCommitInput) {
    if (!this.durableStore.commitCodeAgentCheckpointRestore) {
      throw new Error('The durable store does not support code-agent checkpoint restore');
    }
    return this.durableStore.commitCodeAgentCheckpointRestore(input);
  }

  recoverStaleCodeAgentQueuedMessages(staleBefore: string, updatedAt?: string) {
    return this.durableStore.recoverStaleCodeAgentQueuedMessages?.(staleBefore, updatedAt) || Promise.resolve(0);
  }

  recoverInterruptedCodeAgentRoomStates(now?: string) {
    return this.durableStore.recoverInterruptedCodeAgentRoomStates?.(now) || Promise.resolve(0);
  }

  failInterruptedRoomAgentTurns(completedAt?: string) {
    return this.durableStore.failInterruptedRoomAgentTurns?.(completedAt) || Promise.resolve(0);
  }

  acquireCodeAgentRoomLease(roomId: string, turnId: string, ownerId: string, now: string, ttlMs: number) {
    return this.durableStore.acquireCodeAgentRoomLease?.(roomId, turnId, ownerId, now, ttlMs) || Promise.resolve(null);
  }

  hasActiveCodeAgentRoomLease(roomId: string, now: string, turnId?: string) {
    return this.durableStore.hasActiveCodeAgentRoomLease?.(roomId, now, turnId) || Promise.resolve(false);
  }

  renewCodeAgentRoomLease(roomId: string, turnId: string, ownerId: string, now: string, ttlMs: number, fence?: number) {
    return this.durableStore.renewCodeAgentRoomLease?.(roomId, turnId, ownerId, now, ttlMs, fence) || Promise.resolve(null);
  }

  releaseCodeAgentRoomLease(roomId: string, turnId: string, ownerId: string, fence?: number) {
    return this.durableStore.releaseCodeAgentRoomLease?.(roomId, turnId, ownerId, fence) || Promise.resolve(false);
  }

  saveMediaAsset(asset: MediaAsset) {
    return this.durableStore.saveMediaAsset(asset);
  }

  async replaceMessageMediaAsset(roomId: string, messageId: string, asset: MediaAsset) {
    const result = await this.durableStore.replaceMessageMediaAsset(roomId, messageId, asset);
    if (result?.found) {
      await this.invalidateRoomMessagesCache(roomId);
    }
    return result;
  }

  getMediaAsset(assetId: string) {
    return this.durableStore.getMediaAsset(assetId);
  }

  getMediaAssetByMessageId(messageId: string) {
    return this.durableStore.getMediaAssetByMessageId(messageId);
  }

  readMediaAssetsByRoom(roomId: string) {
    return this.durableStore.readMediaAssetsByRoom(roomId);
  }

  readMediaHistoryPageByRoom(roomId: string, options?: MediaHistoryPageOptions) {
    return this.durableStore.readMediaHistoryPageByRoom(roomId, options);
  }

  deleteMediaAsset(assetId: string) {
    return this.durableStore.deleteMediaAsset(assetId);
  }

  savePendingMediaUpload(upload: PendingMediaUpload) {
    return this.durableStore.savePendingMediaUpload(upload);
  }

  getPendingMediaUpload(assetId: string) {
    return this.durableStore.getPendingMediaUpload(assetId);
  }

  deletePendingMediaUpload(assetId: string) {
    return this.durableStore.deletePendingMediaUpload(assetId);
  }

  claimExpiredPendingMediaUploads(now: string, limit?: number) {
    return this.durableStore.claimExpiredPendingMediaUploads(now, limit);
  }

  getAudioTranscription(assetId: string) {
    return this.durableStore.getAudioTranscription(assetId);
  }

  createAudioTranscription(record: AudioTranscriptionRecord) {
    return this.durableStore.createAudioTranscription(record);
  }

  updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate) {
    return this.durableStore.updateAudioTranscription(assetId, updates);
  }

  readRoomAICost(roomId: string) {
    return this.durableStore.readRoomAICost(roomId);
  }

  incrementRoomAICost(roomId: string, cost: AICost | null) {
    return this.durableStore.incrementRoomAICost(roomId, cost);
  }

  settleRoomAIUsage(input: RoomAIUsageInput) {
    if (!this.durableStore.settleRoomAIUsage) {
      throw new Error('Room AI usage settlement is unavailable');
    }
    return this.durableStore.settleRoomAIUsage(input);
  }

  readRoomAIUsageForTurn(roomId: string, turnId: string) {
    return this.durableStore.readRoomAIUsageForTurn?.(roomId, turnId) || Promise.resolve(null);
  }

  getAssistantRun(runId: string) {
    return this.durableStore.getAssistantRun?.(runId) || Promise.resolve(null);
  }

  createOutboxEvent(event: OutboxEventRecord) {
    return this.durableStore.createOutboxEvent?.(event) || Promise.resolve(null);
  }

  async createAssistantRunWithMessage(message: Message, run: AssistantRunRecord) {
    const result = await this.durableStore.createAssistantRunWithMessage?.(message, run) || null;
    if (result) {
      await this.invalidateRoomMessagesCache(message.roomId);
    }
    return result;
  }

  claimAssistantRun(options: AssistantRunClaimOptions) {
    return this.durableStore.claimAssistantRun?.(options) || Promise.resolve(null);
  }

  claimAssistantRunById(runId: string, options: AssistantRunClaimOptions) {
    return this.durableStore.claimAssistantRunById?.(runId, options) || Promise.resolve(null);
  }

  renewAssistantRunLease(runId: string, claim: AssistantRunClaimToken, leaseMs: number, now?: string) {
    return this.durableStore.renewAssistantRunLease?.(runId, claim, leaseMs, now) || Promise.resolve(false);
  }

  stageAssistantRunTerminal(runId: string, claim: AssistantRunClaimToken, terminal: AssistantRunTerminalPayloadV1) {
    return this.durableStore.stageAssistantRunTerminal?.(runId, claim, terminal) || Promise.resolve(null);
  }

  async projectAssistantRunTerminal(runId: string, claim: AssistantRunClaimToken) {
    const result = await this.durableStore.projectAssistantRunTerminal?.(runId, claim) || { outcome: 'stale' as const };
    if (result.outcome === 'applied') {
      await this.invalidateRoomMessagesCache(result.message.roomId);
    }
    return result;
  }

  releaseAssistantRunClaim(runId: string, claim: AssistantRunClaimToken, error: string, retryDelayMs: number, now?: string) {
    return this.durableStore.releaseAssistantRunClaim?.(runId, claim, error, retryDelayMs, now) || Promise.resolve(false);
  }

  claimTaskDispatches(options: TaskDispatchClaimOptions) {
    return this.durableStore.claimTaskDispatches?.(options) || Promise.resolve([]);
  }

  markTaskDispatchDispatched(runId: string, claim: TaskDispatchClaimToken, now?: string) {
    return this.durableStore.markTaskDispatchDispatched?.(runId, claim, now) || Promise.resolve(false);
  }

  releaseTaskDispatch(runId: string, claim: TaskDispatchClaimToken, error: string, retryDelayMs: number, now?: string) {
    return this.durableStore.releaseTaskDispatch?.(runId, claim, error, retryDelayMs, now) || Promise.resolve(false);
  }

  readActiveDispatchedTaskDispatches(options?: ActiveTaskDispatchQueryOptions) {
    return this.durableStore.readActiveDispatchedTaskDispatches?.(options) || Promise.resolve([]);
  }

  readTaskDispatchMetrics() {
    return this.durableStore.readTaskDispatchMetrics?.() || Promise.resolve({
      pendingCount: 0,
      processingCount: 0,
    });
  }

  claimOutboxEvents(options: OutboxClaimOptions) {
    return this.durableStore.claimOutboxEvents?.(options) || Promise.resolve([]);
  }

  renewOutboxEventLease(eventId: string, claim: OutboxClaimToken, now?: string) {
    return this.durableStore.renewOutboxEventLease?.(eventId, claim, now) || Promise.resolve(false);
  }

  markOutboxEventProcessed(eventId: string, claim: OutboxClaimToken, processedAt?: string) {
    return this.durableStore.markOutboxEventProcessed?.(eventId, claim, processedAt) || Promise.resolve(null);
  }

  markOutboxEventFailed(eventId: string, error: string, claim: OutboxClaimToken, options?: OutboxFailOptions) {
    return this.durableStore.markOutboxEventFailed?.(eventId, error, claim, options) || Promise.resolve(null);
  }

  saveRoom(room: Room) {
    return this.durableStore.saveRoom(room);
  }

  addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt?: string) {
    return this.durableStore.addRoomMember(roomId, clientId, role, joinedAt);
  }

  removeRoomMember(roomId: string, clientId: string) {
    return this.durableStore.removeRoomMember(roomId, clientId);
  }

  getRoomMember(roomId: string, clientId: string) {
    return this.durableStore.getRoomMember(roomId, clientId);
  }

  setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null) {
    return this.durableStore.setRoomMemberNickname(roomId, clientId, nickname);
  }

  isRoomMember(roomId: string, clientId: string) {
    return this.durableStore.isRoomMember(roomId, clientId);
  }

  readRoomMembers(roomId: string) {
    return this.durableStore.readRoomMembers(roomId);
  }

  savePushSubscription(subscription: SavePushSubscriptionInput) {
    return this.durableStore.savePushSubscription(subscription);
  }

  deletePushSubscription(clientId: string, endpoint: string) {
    return this.durableStore.deletePushSubscription(clientId, endpoint);
  }

  readPushSubscriptionsByRoom(roomId: string) {
    return this.durableStore.readPushSubscriptionsByRoom(roomId);
  }

  setRoomNotificationsMuted(roomId: string, clientId: string, muted: boolean) {
    return this.durableStore.setRoomNotificationsMuted(roomId, clientId, muted);
  }

  isRoomNotificationsMuted(roomId: string, clientId: string) {
    return this.durableStore.isRoomNotificationsMuted(roomId, clientId);
  }

  readMutedNotificationClientIdsByRoom(roomId: string) {
    return this.durableStore.readMutedNotificationClientIdsByRoom(roomId);
  }

  getAccountByClientId(clientId: string) {
    return this.durableStore.getAccountByClientId(clientId);
  }

  getAccountByGoogleSubject(providerSubject: string) {
    return this.durableStore.getAccountByGoogleSubject(providerSubject);
  }

  getAccountRoles(accountId: string) {
    return this.durableStore.getAccountRoles(accountId);
  }

  grantAccountRole(input: GrantAccountRoleInput) {
    return this.durableStore.grantAccountRole(input);
  }

  createPasswordAccountForClient(input: CreatePasswordAccountInput) {
    return this.durableStore.createPasswordAccountForClient(input);
  }

  setPasswordAccountCredentials(input: SetPasswordAccountCredentialsInput) {
    return this.durableStore.setPasswordAccountCredentials(input);
  }

  createGoogleAccountForClient(input: CreateGoogleAccountInput) {
    return this.durableStore.createGoogleAccountForClient(input);
  }

  updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now?: string) {
    return this.durableStore.updateGoogleAccountLogin(accountId, profile, now);
  }

  disconnectGoogleAccount(input: DisconnectGoogleAccountInput) {
    return this.durableStore.disconnectGoogleAccount(input);
  }

  getAccountEntitlementByClientId(clientId: string, now?: string) {
    return this.durableStore.getAccountEntitlementByClientId(clientId, now);
  }

  updateAccountMembership(input: UpdateAccountMembershipInput) {
    return this.durableStore.updateAccountMembership(input);
  }

  applyAccountMembershipChange(input: AccountMembershipChangeInput) {
    return this.durableStore.applyAccountMembershipChange(input);
  }

  grantAccountCredits(input: AccountCreditGrantInput) {
    return this.durableStore.grantAccountCredits(input);
  }

  settleAccountAIUsage(input: AccountAIUsageInput) {
    return this.durableStore.settleAccountAIUsage(input);
  }

  setClientPasswordHash(clientId: string, passwordHash: string) {
    return this.durableStore.setClientPasswordHash(clientId, passwordHash);
  }

  getClientPasswordHash(clientId: string) {
    return this.durableStore.getClientPasswordHash(clientId);
  }

  saveClientAuthToken(token: ClientAuthTokenRecord) {
    return this.durableStore.saveClientAuthToken(token);
  }

  isClientAuthTokenValid(clientId: string, tokenHash: string) {
    return this.durableStore.isClientAuthTokenValid(clientId, tokenHash);
  }

  deleteClientAuthToken(clientId: string, tokenHash: string) {
    return this.durableStore.deleteClientAuthToken(clientId, tokenHash);
  }

  deleteClientAuthTokens(clientId: string) {
    return this.durableStore.deleteClientAuthTokens(clientId);
  }

  readRoomPasswordHash(roomId: string) {
    return this.durableStore.readRoomPasswordHash(roomId);
  }

  updateRoomSettings(roomId: string, updates: RoomSettingsUpdate) {
    return this.durableStore.updateRoomSettings(roomId, updates);
  }

  updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt?: string) {
    return this.durableStore.updateRoomMemberRole(roomId, clientId, role, joinedAt);
  }

  transferRoomOwnership(roomId: string, newOwnerClientId: string, previousOwnerRole?: Exclude<RoomMemberRole, 'owner'>) {
    return this.durableStore.transferRoomOwnership(roomId, newOwnerClientId, previousOwnerRole);
  }

  readRoomsByUser(clientId: string) {
    return this.durableStore.readRoomsByUser(clientId);
  }

  saveRoomForUser(roomId: string, clientId: string, savedAt?: string) {
    return this.durableStore.saveRoomForUser(roomId, clientId, savedAt);
  }

  removeSavedRoomForUser(roomId: string, clientId: string) {
    return this.durableStore.removeSavedRoomForUser(roomId, clientId);
  }

  readRoomSaverClientIds(roomId: string) {
    return this.durableStore.readRoomSaverClientIds(roomId);
  }

  readSavedRoomsByUser(clientId: string) {
    return this.durableStore.readSavedRoomsByUser(clientId);
  }

  getRoomById(roomId: string) {
    return this.durableStore.getRoomById(roomId);
  }

  updateRoomName(roomId: string, creatorId: string, name: string) {
    return this.durableStore.updateRoomName(roomId, creatorId, name);
  }

  async deleteRoom(roomId: string, creatorId: string) {
    const deleted = await this.durableStore.deleteRoom(roomId, creatorId);
    await this.invalidateRoomMessagesCache(roomId);
    return deleted;
  }

  countRooms() {
    return this.durableStore.countRooms();
  }

  compareAndSetRoomSandboxStatus(
    roomId: string,
    expectedStatuses: RoomSandboxStatus[],
    nextStatus: RoomSandboxStatus,
    updatedAt?: string,
    expectedSandboxId?: string
  ) {
    return this.durableStore.compareAndSetRoomSandboxStatus(
      roomId,
      expectedStatuses,
      nextStatus,
      updatedAt,
      expectedSandboxId,
    );
  }

  replaceRoomSandbox(roomId: string, expectedSandboxId: string, next: RoomSandboxReplacement) {
    return this.durableStore.replaceRoomSandbox(roomId, expectedSandboxId, next);
  }

  findInterruptedCodeAgentRooms(now?: string) {
    return this.durableStore.findInterruptedCodeAgentRooms(now);
  }

  findDanglingToolCalls() {
    return this.durableStore.findDanglingToolCalls();
  }

  async resetAllDataForTests() {
    let firstError: unknown;
    try {
      await this.durableStore.resetAllDataForTests?.();
    } catch (error) {
      firstError = error;
    }

    try {
      await this.realtimeStore.resetAllDataForTests?.();
    } catch (error) {
      firstError = firstError || error;
    }

    if (firstError) {
      throw firstError;
    }
  }

  async failInterruptedStreamingMessages(content: string, options?: InterruptedStreamingMessageRecoveryOptions) {
    const updatedCount = await (this.durableStore.failInterruptedStreamingMessages?.(content, options) || Promise.resolve(0));
    if (updatedCount > 0 && this.messageCacheStore) {
      await this.ignoreCacheFailure(() => this.messageCacheStore!.invalidateAllRoomMessagesCaches());
    }
    return updatedCount;
  }

  heartbeatAIStreamOwner(ownerId: string, instanceId: string, now: string | undefined, ttlMs: number) {
    return this.durableStore.heartbeatAIStreamOwner?.(ownerId, instanceId, now, ttlMs) || Promise.resolve();
  }

  releaseAIStreamOwner(ownerId: string) {
    return this.durableStore.releaseAIStreamOwner?.(ownerId) || Promise.resolve();
  }

  async failOrphanedStreamingMessages(content: string, now?: string) {
    const updatedCount = await (this.durableStore.failOrphanedStreamingMessages?.(content, now) || Promise.resolve(0));
    if (updatedCount > 0 && this.messageCacheStore) {
      await this.ignoreCacheFailure(() => this.messageCacheStore!.invalidateAllRoomMessagesCaches());
    }
    return updatedCount;
  }

  withMaintenanceLock<T>(lockName: string, operation: () => Promise<T>) {
    if (this.durableStore.withMaintenanceLock) {
      return this.durableStore.withMaintenanceLock(lockName, operation);
    }
    return operation().then(result => ({ acquired: true, result }));
  }

  updateRoomMemberCount(roomId: string, clientId: string, socketId: string, isJoining: boolean) {
    return this.realtimeStore.updateRoomMemberCount(roomId, clientId, socketId, isJoining);
  }

  updateRoomBrowserPresence(roomId: string, browserInstanceId: string, socketId: string, isJoining: boolean) {
    return this.realtimeStore.updateRoomBrowserPresence(roomId, browserInstanceId, socketId, isJoining);
  }

  getRoomMemberCount(roomId: string) {
    return this.realtimeStore.getRoomMemberCount(roomId);
  }

  async getRoomOnlineMembers(roomId: string): Promise<RoomOnlineMember[]> {
    const clientIds = await this.realtimeStore.getRoomOnlineMemberIds(roomId);
    const [members, nicknames] = await Promise.all([
      this.durableStore.readRoomMembers(roomId),
      this.durableStore.getClientNicknames(clientIds),
    ]);
    const roomNicknames = new Map(members.map(member => [member.clientId, member.nickname]));
    return clientIds.map((clientId) => ({
      clientId,
      nickname: roomNicknames.get(clientId) || nicknames[clientId],
    }));
  }

  getRoomOnlineMemberIds(roomId: string) {
    return this.realtimeStore.getRoomOnlineMemberIds(roomId);
  }

  getRoomActiveBrowserInstanceIds(roomId: string) {
    return this.realtimeStore.getRoomActiveBrowserInstanceIds(roomId);
  }

  setClientNickname(clientId: string, nickname: string) {
    return this.durableStore.setClientNickname(clientId, nickname);
  }

  getClientNicknames(clientIds: string[]) {
    return this.durableStore.getClientNicknames(clientIds);
  }

  recordClientPresenceEvent(event: ClientPresenceEventInput) {
    return this.durableStore.recordClientPresenceEvent?.(event) || Promise.resolve();
  }

  clearRealtimeRoomMembers() {
    return this.realtimeStore.clearRealtimeRoomMembers?.() || Promise.resolve();
  }

  heartbeatRealtimeInstance(instanceId: string, ttlMs: number) {
    return this.realtimeStore.heartbeatRealtimeInstance?.(instanceId, ttlMs) || Promise.resolve({ reacquired: false });
  }

  cleanupExpiredRealtimeInstances(activeInstanceId: string) {
    return this.realtimeStore.cleanupExpiredRealtimeInstances?.(activeInstanceId) || Promise.resolve(0);
  }

  getClientIds(socketIds: string[]) {
    if (this.realtimeStore.getClientIds) return this.realtimeStore.getClientIds(socketIds);
    return Promise.all(socketIds.map(async socketId => [socketId, await this.realtimeStore.getClientId(socketId)] as const))
      .then(entries => new Map(entries.filter((entry): entry is readonly [string, string] => Boolean(entry[1]))));
  }

  storeClientSession(socketId: string, userId: string, browserInstanceId?: string) {
    return this.realtimeStore.storeClientSession(socketId, userId, browserInstanceId);
  }

  getClientId(socketId: string) {
    return this.realtimeStore.getClientId(socketId);
  }

  getBrowserInstanceId(socketId: string) {
    return this.realtimeStore.getBrowserInstanceId(socketId);
  }

  removeClientSession(socketId: string) {
    return this.realtimeStore.removeClientSession(socketId);
  }

  storeUserRooms(socketId: string, roomIds: string[]) {
    return this.realtimeStore.storeUserRooms(socketId, roomIds);
  }

  getUserRooms(socketId: string) {
    return this.realtimeStore.getUserRooms(socketId);
  }
}
