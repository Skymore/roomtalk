export type AIModelProvider = 'openai' | 'openrouter' | 'deepseek' | 'anthropic';

export interface AIModelPricing {
  currency: 'USD';
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
}

export interface AIModelOption {
  id: string;
  apiModel: string;
  provider: AIModelProvider;
  label: string;
  description: string;
  pricing?: AIModelPricing;
  isPremium?: boolean;
  isDefault?: boolean;
}

export interface AIUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
  cacheHitRate?: number;
  reasoningOutputTokens?: number;
  modelContextWindow?: number;
  source: 'reported' | 'estimated';
}

export interface AICost {
  currency: 'USD';
  inputUsd: number;
  outputUsd: number;
  totalUsd: number;
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
  estimated: boolean;
}

export interface RoomAICostTotal {
  roomId: string;
  currency: 'USD';
  totalUsd: number;
}

export interface MessageReplyReference {
  messageId: string;
  username?: string;
  messageType: MessageType;
  mediaKind?: MediaKind;
  /** For sticker replies: the referenced stickerId (message.content). */
  stickerId?: string;
  mediaAsset?: MessageMediaAsset;
  preview: string;
}

export type MediaKind = 'image' | 'video' | 'audio' | 'file';
export type RoomType = 'chat' | 'codeAgent';
export type RoomSandboxStatus = 'none' | 'creating' | 'ready' | 'expired' | 'error';
export type RoomCodeAgentStatus = 'idle' | 'running' | 'error';
export type CodeAgentAccessLevel = 'owner' | 'admin' | 'member';
export type CodeAgentMode = 'plan' | 'edit' | 'approveForMe' | 'fullAccess' | 'acceptEdits';
export type CodeAgentBackend = 'code-agent' | 'codex' | 'codex-app-server' | 'opencode' | 'hermes-agent';
export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexPermissionMode = 'plan' | 'edit' | 'approveForMe' | 'fullAccess';
export type CodexServiceTier = 'default' | 'priority';
export type MessageType = 'text' | 'ai' | 'media' | 'sticker' | 'tool_call' | 'tool_result' | 'sandbox_status';
export type CodeAgentQueueState = 'queued' | 'steering' | 'starting' | 'started';

export interface CodeAgentQueuedInput {
  state: CodeAgentQueueState;
  personalAgentContinuation?: true;
  queuedAt: string;
  updatedAt: string;
  turnId?: string;
  selectedModel: AIModelOption;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  codexPermissionMode?: CodexPermissionMode;
  codexServiceTier?: CodexServiceTier;
  maxContextMessages?: number;
  requestedMode?: CodeAgentMode;
  clientOrigin?: string;
  serverOrigin?: string;
  lastError?: string;
}

export interface MessageMediaAsset {
  id: string;
  kind: MediaKind;
  mimeType: string;
  byteSize: number;
  filename?: string;
  width?: number;
  height?: number;
  durationMs?: number;
}

export type MessageReactionType = 'like' | 'dislike';

export interface MessageReaction {
  clientId: string;
  type: MessageReactionType;
}

export type A2UIVersion = 'v0.9';

export interface A2UIActionEvent {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp: string;
  context?: Record<string, unknown>;
}

export interface A2UIPayload {
  format: 'a2ui';
  version: A2UIVersion;
  messages: unknown[];
}

export interface MediaAsset extends MessageMediaAsset {
  roomId: string;
  messageId?: string;
  objectKey: string;
  uploadedByClientId?: string;
  createdAt: string;
}

export interface Message {
  id: string;
  clientId: string;
  content: string;
  roomId: string;
  /** Immutable room-local order assigned when the message becomes durable. */
  position?: number;
  timestamp: string;
  updatedAt?: string;
  messageType: MessageType;
  username?: string;
  avatar?: {
    text: string;
    color: string;
  };
  mimeType?: string;
  status?: 'streaming' | 'complete' | 'error';
  clientMessageId?: string;
  clientBatchId?: string;
  clientBatchIndex?: number;
  turnId?: string;
  modelStepId?: string;
  modelStepSequence?: number;
  toolCallId?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolOutputPreview?: string;
  exitCode?: number;
  isError?: boolean;
  aiModel?: {
    id: string;
    apiModel: string;
    provider: AIModelProvider;
    label: string;
    isPremium?: boolean;
  };
  usage?: AIUsage;
  cost?: AICost;
  codeAgentMode?: CodeAgentMode;
  codeAgentQueuedInput?: CodeAgentQueuedInput;
  codeAgentImageMessageIds?: string[];
  replyTo?: MessageReplyReference;
  mediaAsset?: MessageMediaAsset;
  reactions?: MessageReaction[];
  uiPayload?: A2UIPayload;
}

export type RoomAgentTurnStatus = 'running' | 'complete' | 'error' | 'cancelled';
export type RoomAgentTurnPhase =
  | 'preparing_context'
  | 'preparing_sandbox'
  | 'starting_agent'
  | 'running'
  | 'waiting_approval'
  | 'completing';

export interface RoomAgentTurn {
  id: string;
  roomId: string;
  status: RoomAgentTurnStatus;
  startedAt: string;
  completedAt?: string;
  finalMessageId?: string;
  backend: CodeAgentBackend;
  assistantName: string;
  phase?: RoomAgentTurnPhase;
  phaseMessage?: string;
  lastHeartbeatAt?: string;
  workspaceCheckpoint?: {
    status: 'ready' | 'unavailable';
    fileCount: number;
    restorableFileCount: number;
  };
  updatedAt: string;
}

export interface Room {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastActivityAt?: string;
  creatorId: string;
  personalAgentOwnerId?: string;
  personalAgentTaskStatus?: 'scheduled' | 'queued' | 'running' | 'complete' | 'error' | 'cancelled' | 'paused' | 'waiting_input' | 'waiting_review';
  personalAgentActionExecuting?: boolean;
  personalAgentTaskControl?: 'paused' | 'cancelled' | 'error';
  personalAgentResumedTurnId?:string;
  personalAgentTaskKind?: 'plan' | 'document' | 'finance' | 'agent' | 'monitor';
  personalAgentTaskPlan?: {step:string;status:string}[];
  personalAgentTaskSummary?: string;
  personalAgentThreadKind?: 'main' | 'task' | 'watch' | 'browser';
  personalAgentAutoTitle?: boolean;
  personalAgentGoalId?: string;
  personalAgentMemoryId?: string;
  personalAgentArchivedAt?: string;
  hasPassword?: boolean;
  postingSchedule?: RoomPostingSchedule;
  type?: RoomType;
  sandboxId?: string;
  sandboxStatus?: RoomSandboxStatus;
  sandboxUpdatedAt?: string;
  sandboxArtifactVersion?: string;
  sandboxCodeAgentSourceRef?: string;
  codeAgentSessionId?: string;
  codeAgentLastTurnId?: string;
  codeAgentStatus?: RoomCodeAgentStatus;
  codeAgentAccess?: CodeAgentAccessLevel;
  codeAgentMode?: CodeAgentMode;
  codeAgentBackend?: CodeAgentBackend;
  updatedAt?: string;
}

export interface PersonalAgentProfile {
  clientId: string;
  name: string;
  avatar: string;
  tone?: 'warm' | 'concise' | 'thoughtful';
  instructions: string;
  memory: string;
  mainRoomId: string;
  showUpdates?: boolean;
  pushEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalAgentTask {
  roomId:string;clientId:string;kind:'plan'|'document'|'finance'|'agent';prompt:string;
  input:{csv?:string;messageId?:string};createdAt:string;
}

export interface PersonalAgentMemory {
  id: string;
  clientId: string;
  kind: 'preference' | 'fact' | 'topic';
  title: string;
  content: string;
  source: string;
  sourceRoomId?: string;
  sourceTurnId?: string;
  provenance?: { label: string; roomId?: string; turnId?: string; recordedAt: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface PersonalAgentBrowserSession {
  id: string;
  clientId: string;
  roomId: string;
  url: string;
  title: string;
  encryptedState?: string;
  status?:'active'|'closed'|'error';
  previewObjectKey?:string;
  updatedAt: string;
}

export interface PersonalAgentBrowserObservation {
  id: string;
  sessionId?:string;
  browserRoomId?:string;
  clientId: string;
  roomId: string;
  turnId: string;
  url: string;
  title: string;
  objectKey: string;
  createdAt: string;
}

export interface PersonalAgentFile {
  id: string;
  clientId: string;
  name: string;
  byteSize: number;
  pageCount: number;
  fields: { name: string; value: string; type: 'text' | 'checkbox' | 'unsupported' }[];
  objectKey: string;
  source: string;
  parentId?: string;
  createdAt: string;
}

export interface PersonalAgentResult {
  id: string;
  clientId: string;
  roomId: string;
  turnId: string;
  kind: 'plan' | 'document' | 'web' | 'comparison' | 'finance';
  data?: Record<string, unknown>;
  title: string;
  summary: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  objectKey: string;
  createdAt: string;
}

export interface PersonalAgentWatch {
  id: string;
  clientId: string;
  roomId: string;
  title: string;
  url: string;
  condition: 'change' | 'contains' | 'price_below';
  value: string;
  intervalMinutes: number;
  status: 'active' | 'paused' | 'stopped';
  epoch: number;
  checks: number;
  failures: number;
  failureStreak: number;
  nextCheckAt?: string;
  lastCheckedAt?: string;
  lastUrl?: string;
  lastTitle?: string;
  lastText?: string;
  matched: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
}
export interface PersonalAgentNotification {
  id: string;
  clientId: string;
  eventKey: string;
  kind: 'task_complete' | 'task_error' | 'task_input' | 'task_review' | 'watch_match' | 'watch_error';
  title: string;
  body: string;
  roomId?: string;
  watchId?: string;
  source?: { url: string; title: string; excerpt: string; checkedAt: string };
  readAt?: string;
  createdAt: string;
}
export interface PersonalAgentWatchOutcome {
  clientId: string;
  id: string;
  epoch: number;
  checks: number;
  control: { id: string; fence: number };
  checkedAt: string;
  observation?: { url: string; title: string; text: string; matched: boolean; notify: boolean };
  error?: string;
}

export type PersonalAgentIdeaSourceKind = 'goal' | 'memory' | 'result' | 'browser' | 'mail';
export interface PersonalAgentIdeaSource {
  kind: PersonalAgentIdeaSourceKind;
  id: string;
  title: string;
  excerpt: string;
  recordedAt: string;
  roomId?: string;
  turnId?: string;
  url?: string;
}
export interface PersonalAgentIdea {
  id: string;
  clientId: string;
  title: string;
  reason: string;
  prompt: string;
  source: PersonalAgentIdeaSource;
  taskKind?: 'plan' | 'document' | 'finance' | 'agent';
  input?: {messageId?:string;goalId?:string};
  automatic: boolean;
  status: 'new' | 'accepted' | 'dismissed';
  acceptedRoomId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalAgentGoal {
  id: string;
  clientId: string;
  title: string;
  prompt: string;
  category?: string;
  schedule: 'manual' | 'once' | 'daily' | 'weekly';
  time: string;
  timezone: string;
  weekday?: number;
  runAt?: string;
  enabled: boolean;
  milestones?: { id: string; title: string; done: boolean }[];
  completedAt?: string;
  lastRun?: { status: 'queued' | 'running' | 'complete' | 'error' | 'cancelled' | 'not_running';
    completedAt?: string; finalMessageId?: string; phaseMessage?: string };
  lastRunAt?: string;
  nextRunAt?: string;
  lastRunRoomId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoomMessagePage {
  roomId: string;
  messages: Message[];
  turns?: RoomAgentTurn[];
  hasMore: boolean;
  oldestMessageId?: string;
}

export type RoomEventType =
  | 'messages.upserted'
  | 'messages.deleted'
  | 'agent_turns.upserted'
  | 'agent_turns.deleted'
  | 'members.changed'
  | 'room.updated'
  | 'room.deleted';

export interface RoomEvent {
  id: string;
  roomId: string;
  seq: number;
  schemaVersion: 1;
  type: RoomEventType;
  payload: {
    messages?: Message[];
    messageIds?: string[];
    turns?: RoomAgentTurn[];
    turnIds?: string[];
    room?: Room;
    roomId?: string;
    deletedAt?: string;
  };
  createdAt: string;
}

export interface RoomSnapshot extends RoomMessagePage {
  room: Room;
  snapshotSeq: number;
}

export interface RoomEventPage {
  roomId: string;
  events: RoomEvent[];
  headSeq: number;
  minAvailableSeq: number;
  hasMore: boolean;
}

export type RoomMemberRole = 'owner' | 'admin' | 'member';

export interface RoomPostingWindow {
  days: number[];
  start: string;
  end: string;
}

export interface RoomPostingSchedule {
  enabled: boolean;
  timezone: string;
  windows: RoomPostingWindow[];
}

export interface RoomPermissions {
  roomId: string;
  clientId: string;
  role: RoomMemberRole | null;
  canPost: boolean;
  canEditAnyMessage: boolean;
  canDeleteAnyMessage: boolean;
  canClearHistory: boolean;
  canManageRoom: boolean;
  canManageAdmins: boolean;
  canManageMembers: boolean;
  canTransferOwnership: boolean;
  canUseCodeAgent: boolean;
  postingRestrictionReason?: string;
}

export interface RoomMember {
  roomId: string;
  clientId: string;
  role: RoomMemberRole;
  joinedAt: string;
  nickname?: string;
}

export interface RoomRoleMember extends RoomMember {
  nickname?: string;
  displayId?: string;
}

export interface RoomClientLookup {
  clientId: string;
  exists: boolean;
  nickname?: string;
  displayId?: string;
  memberRole?: RoomMemberRole | null;
}

export interface UserInfo {
  id: string;
}

export interface RoomOnlineMember {
  clientId: string;
  nickname?: string;
  displayId?: string;
}

export interface RoomMemberEvent {
  roomId: string;
  user: UserInfo;
  count: number;
  action: 'join' | 'leave';
  timestamp: string;
}

export interface PersonalAgentPendingItem {
  kind: 'input' | 'review';
  id: string;
  roomId?: string;
  title: string;
  createdAt: string;
}

export interface PersonalAgentInputRequest {
  id: string; clientId: string; roomId: string; turnId: string;
  question: string; fields: {name:string; type:'text'|'checkbox'}[]; fileId?: string;
  answer?: {text:string; fields:Record<string,string|boolean>};
  createdAt: string; answeredAt?: string;
}
