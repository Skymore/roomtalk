import { normalizeAIContextMessageLimit, selectAIHistory } from '../services/aiHistory';
import { jevActionPrefix } from '../services/personalChoices/domain';
import { supportsChatImages } from '../services/aiModels';
import { MAX_TURN_IMAGE_BYTES, TURN_IMAGE_MIME_TYPES } from '../services/codeAgentTurnImages';
import type { ChatPromptRun, CodeAgentQueueRetryCheck, MessageUpdateAndTruncateResult, PersonalAgentHistoryReplacement, PersonalAgentResultPageOptions, PersonalAgentWatchVersion, PersonalComputerRecords } from './store';
import { PersonalAgentRound, PersonalAgentRoundInput, PersonalAgentRoundResult, PersonalAgentTaskControlError } from './store';
import type { PersonalGoogleAction, PersonalGoogleCredential, PersonalGoogleOAuthState, PersonalGoogleRecord } from '../services/personalAgentGoogleTypes';
import { PersonalAgentInputRequest, PersonalAgentPendingItem } from '../types';
import { customAlphabet } from 'nanoid';
import { createHash } from 'node:crypto';
import { Logger } from '../logger';
import { AICost, CodeAgentQueueState, MediaAsset, Message, MessageMediaAsset, PersonalAgentGoal, PersonalAgentWatch, PersonalAgentWatchOutcome, PersonalAgentNotification, PersonalAgentIdea, PersonalAgentIdeaSource, PersonalAgentIdeaSourceKind, PersonalAgentMemory, PersonalAgentProfile, PersonalAgentBrowserSession, PersonalAgentBrowserObservation, PersonalAgentResult, PersonalAgentFile, Room, RoomAgentTurn, RoomAICostTotal, RoomCodeAgentStatus, RoomEvent, RoomEventPage, RoomEventType, RoomMember, RoomMemberRole, RoomPostingSchedule, RoomSandboxStatus, RoomSnapshot, RoomType } from '../types';
import { getAIStreamFence, getAIStreamOwnerId, InterruptedStreamingMessageRecoveryOptions, withAIStreamRecoveryMetadata } from '../services/aiStreamRecovery';
import { AccountAIUsageInput, AccountAIUsageSettlement, AccountCreditGrantInput, AccountMembershipChangeInput, AccountRole, ActiveTaskDispatchQueryOptions, AIStreamClaimResult, AIStreamOwnership, AITerminalTransitionResult, AssistantRunClaim, AssistantRunClaimOptions, AssistantRunClaimToken, AssistantRunProjectionResult, AssistantRunRecord, AssistantRunTerminalPayloadV1, AudioTranscriptionRecord, AudioTranscriptionUpdate, ClientAccount, ClientAuthTokenRecord, ClientPresenceEventInput, CodeAgentCheckpointBoundary, CodeAgentCheckpointRestoreCommitInput, CodeAgentCheckpointRestoreCommitResult, CodeAgentCheckpointRestorePlan, CodeAgentCheckpointRestoreStep, CodeAgentMessageMutationResult, CodeAgentQueueMessageUpdate, CodeAgentRoomLease, CodeAgentTurnClaim, CodeAgentTurnStartInput, CodeAgentTurnStartResult, CodeAgentTurnTerminalInput, CodeAgentTurnTerminalResult, CodeAgentWorkspaceCheckpointRecord, CodeAgentWorkspaceRevisionRecord, CreateGoogleAccountInput, CreatePasswordAccountInput, DEFAULT_ROOM_MESSAGE_PAGE_LIMIT, DisconnectGoogleAccountInput, DisconnectGoogleAccountResult, DurableRoomStore, GoogleAccountProfile, GrantAccountRoleInput, IdempotentMessageAppendResult, MediaHistoryPage, MediaHistoryPageOptions, MediaMessageAppendResult, MessageUpdateResult, OutboxClaimOptions, OutboxClaimToken, OutboxEventRecord, OutboxFailOptions, PendingMediaUpload, PushSubscriptionRecord, RoomAIUsageInput, RoomAIUsageSettlement, RoomEventCursorAheadError, RoomEventCursorExpiredError, RoomEventPageOptions, RoomEventPayloadInvalidError, RoomEventRetentionOptions, RoomEventTooLargeError, MessageContext, MessageHistoryCursor, RoomMessagePageOptions, RoomPaginationBoundaryExpiredError, RoomSandboxReplacement, RoomSettingsUpdate, SavePushSubscriptionInput, SetPasswordAccountCredentialsInput, TaskDispatchClaimOptions, TaskDispatchClaimToken, TaskDispatchMetrics, TaskDispatchRecord, UpdateAccountMembershipInput } from './store';
import { POSTGRES_MIGRATIONS, POSTGRES_SCHEMA_SQL } from './postgresSchema';
import { PersonalAgentGoalConflictError, PersonalAgentMemoryConflictError, PersonalGoogleAttachment, PersonalGoogleAttachmentRollback } from './store';
import { nextPersonalAgentGoalRunAt } from '../services/personalAgentSchedule';
import { personalAgentGoalPrompt } from '../services/personalAgentGoals';
import { personalIdeaGoalTitle } from '../services/personalAgentIdeas';
import { MediaObjectStorage } from '../services/mediaObjectStorage';
import { getMediaThumbnailObjectKey } from '../services/mediaThumbnail';
import { orderMessageBatches } from '../services/messageDomain';
import { validateStoredRoomEventPayload } from './roomEventPayload';
import { decodeAssistantRunRequestPayload, decodeAssistantRunTerminalPayload } from './assistantRunPayload';
import {
  AccountEntitlement,
  AI_MODEL_ACCESS_ERRORS,
  MONTHLY_CREDIT_USD,
  CREDIT_OVERDRAFT_LIMIT_USD,
  getAIModelAccessError,
  MembershipStatus,
  MembershipTier,
  resolveAssistantRunScheduling,
  resolveEffectiveMembershipTier,
} from '../services/accountEntitlements';

const nanoid = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 10);

// The scheduler may not have marked a timed-out proposal expired yet.
const AWAITING_TASK_REVIEW = `action.data->>'status' = 'awaiting_review' AND
  (action.data->>'expiresAt' IS NULL OR (action.data->>'expiresAt')::timestamptz > statement_timestamp())`;

const CURRENT_GOOGLE_CONNECTION = `EXISTS (
  SELECT 1 FROM personal_google_credentials credential
  WHERE credential.client_id = action.client_id AND credential.connection_id = action.connection_id
)`;

// An unsubmitted standalone proposal belongs to one grant, even after expiry.
// Keep task history, actual receipts and older records without a connection.
const VISIBLE_GOOGLE_ACTION = `(
  action.connection_id IS NULL OR action.data->>'sourceRoomId' IS NOT NULL
  OR action.data->>'status' NOT IN ('awaiting_review', 'expired') OR ${CURRENT_GOOGLE_CONNECTION}
)`;

// The list and a subsequently opened review must agree, even after a pause,
// account switch or expiry. A standalone action has no source turn.
const ACTIVE_PERSONAL_REVIEW = `
  (action.data->>'expiresAt')::timestamptz > statement_timestamp()
  AND ${CURRENT_GOOGLE_CONNECTION}
  AND (
    (action.data->>'sourceRoomId' IS NULL AND action.data->>'sourceTurnId' IS NULL)
    OR EXISTS (
      SELECT 1 FROM rooms room
      JOIN LATERAL (
        SELECT id, status FROM room_agent_turns WHERE room_id = room.id ORDER BY started_at DESC, id DESC LIMIT 1
      ) latest ON TRUE
      WHERE room.id = action.data->>'sourceRoomId'
        AND room.personal_agent_owner_id = action.client_id AND room.creator_id = action.client_id
        AND room.personal_agent_task_control IS NULL
        AND latest.id = action.data->>'sourceTurnId'
        AND (latest.status IN ('running', 'complete') OR (latest.status = 'cancelled' AND room.personal_agent_resumed_turn_id = latest.id))
    )
  )`;

const checksumStatements = (statements: string[]) => createHash('sha256')
  .update(statements.join('\u0000'))
  .digest('hex');

const fingerprintAccountMembershipChange = (input: AccountMembershipChangeInput) => (
  createHash('sha256')
    .update(JSON.stringify({
      accountId: input.accountId,
      tier: input.tier,
      status: input.status,
      priorityOverride: input.priorityOverride ?? null,
      currentPeriodStart: input.currentPeriodStart ?? null,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      externalProvider: input.externalProvider ?? null,
      externalCustomerId: input.externalCustomerId ?? null,
      externalSubscriptionId: input.externalSubscriptionId ?? null,
      creditGrantUsd: input.creditGrantUsd ?? 0,
      creditNote: input.creditNote ?? null,
    }))
    .digest('hex')
);

const REQUIRED_POSTGRES_MIGRATIONS = [
  {
    id: '0000_roomtalk_schema',
    statements: POSTGRES_SCHEMA_SQL,
    checksum: checksumStatements(POSTGRES_SCHEMA_SQL),
  },
  ...POSTGRES_MIGRATIONS.map(migration => ({
    id: migration.id,
    statements: [migration.sql],
    checksum: checksumStatements([migration.sql]),
  })),
];

export interface PostgresQueryResult<T = any> {
  rows: T[];
  rowCount: number | null;
}

export interface PostgresClient {
  query<T = any>(sql: string, params?: unknown[]): Promise<PostgresQueryResult<T>>;
  release(): void;
}

export interface PostgresPool {
  query<T = any>(sql: string, params?: unknown[]): Promise<PostgresQueryResult<T>>;
  connect(): Promise<PostgresClient>;
  on?(event: 'error', listener: (error: Error) => void): this;
  end?(): Promise<void>;
}

type PostgresQueryable = Pick<PostgresPool, 'query'>;

function personalComputerRecords(db: PostgresQueryable): Required<PersonalComputerRecords> {
  return {
    async readPersonalComputerRecords(clientId, kind, id) {
      return (await db.query(`SELECT id, data FROM personal_agent_computer_records
        WHERE client_id = $1 AND kind = $2 AND ($3::text IS NULL OR id = $3) ORDER BY updated_at DESC, id`,
      [clientId, kind, id ?? null])).rows;
    },
    async readPersonalComputerCommands(clientId, kind, limit) {
      // A zero window only needs running receipts. Filter before ranking to avoid sorting completed history.
      return (await db.query(`SELECT id, data FROM (
        SELECT id, data, row_number() OVER (ORDER BY data->>'startedAt' DESC, updated_at DESC, id ASC) AS ordinal
        FROM personal_agent_computer_records
        WHERE client_id = $1 AND kind = $2 AND ($3 > 0 OR data->>'status' = 'running')
      ) commands WHERE ordinal <= $3 OR data->>'status' = 'running'
      ORDER BY ordinal`, [clientId, kind, limit])).rows;
    },
    async putPersonalComputerRecord(clientId, kind, id, data, insertOnly = false) {
      return (await db.query(`INSERT INTO personal_agent_computer_records (client_id, kind, id, data)
        VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (client_id, kind, id)
        ${insertOnly ? 'DO NOTHING' : 'DO UPDATE SET data = EXCLUDED.data, updated_at = clock_timestamp()'}
        RETURNING id, data`, [clientId, kind, id, JSON.stringify(data)])).rows[0] ?? null;
    },
    async patchPersonalComputerRecord(clientId, kind, id, expected, patch) {
      return (await db.query(`UPDATE personal_agent_computer_records SET data = data || $5::jsonb, updated_at = clock_timestamp()
        WHERE client_id = $1 AND kind = $2 AND id = $3 AND data @> $4::jsonb RETURNING id, data`,
      [clientId, kind, id, JSON.stringify(expected), JSON.stringify(patch)])).rows[0] ?? null;
    },
  };
}

type RoundAnswerRow = {
  id: string;
  question: string;
  answer: PersonalAgentInputRequest['answer'];
  answered_at: Date | null;
  continuation_pending: boolean;
  continuation_message_id: string | null;
};
type RoundReviewRow = {
  id: string;
  data: Pick<PersonalGoogleAction, 'status' | 'error' | 'result'> & {
    taskContinuationMessageId?: string;
    taskOutcomeRecorded?: boolean;
  };
};
type RoomRow = {
  id: string;
  name: string;
  description: string | null;
  created_at: string | Date;
  last_activity_at: string | Date;
  creator_id: string;
  personal_agent_owner_id?: string | null;
  personal_agent_task_status?: Room['personalAgentTaskStatus'];
  personal_agent_action_executing?: boolean;
  personal_agent_task_control?: Room['personalAgentTaskControl'];
  personal_agent_resumed_turn_id?: string;
  personal_agent_task_kind?: Room['personalAgentTaskKind'];
  personal_agent_task_plan?: Room['personalAgentTaskPlan'];
  personal_agent_task_summary?: string;
  personal_agent_auto_title?: boolean;
  personal_agent_thread_kind?: 'main' | 'task' | null;
  personal_agent_goal_id?: string | null;
  personal_agent_memory_id?: string | null;
  personal_agent_archived_at?: string | Date | null;
  password_hash?: string | null;
  posting_schedule?: unknown;
  type?: RoomType | null;
  sandbox_id?: string | null;
  sandbox_status?: RoomSandboxStatus | null;
  sandbox_updated_at?: string | Date | null;
  sandbox_artifact_version?: string | null;
  sandbox_code_agent_source_ref?: string | null;
  code_agent_session_id?: string | null;
  code_agent_last_turn_id?: string | null;
  code_agent_workspace_revision_id?: string | null;
  code_agent_status?: RoomCodeAgentStatus | null;
  code_agent_access?: string | null;
  code_agent_mode?: string | null;
  code_agent_backend?: string | null;
  updated_at?: string | Date | null;
};

type RoomEventRow = {
  room_id: string;
  seq: number | string;
  event_type: RoomEventType;
  schema_version: number | string;
  payload: unknown;
  created_at: string | Date;
};

type StoredMediaAssetSnapshotRow = {
  id: string;
  message_id: string;
  kind: MediaAsset['kind'];
  mime_type: string;
  byte_size: number | string;
  filename?: string | null;
  width?: number | string | null;
  height?: number | string | null;
  duration_ms?: number | string | null;
};

type MessageRow = {
  id: string;
  room_id: string;
  client_id: string;
  client_message_id?: string | null;
  client_batch_id?: string | null;
  client_batch_index?: number | string | null;
  content: string;
  timestamp: string | Date;
  updated_at?: string | Date | null;
  message_type: Message['messageType'];
  username: string | null;
  avatar: unknown;
  mime_type: string | null;
  status: Message['status'] | null;
  turn_id?: string | null;
  model_step_id?: string | null;
  model_step_sequence?: number | string | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  tool_args?: unknown;
  tool_output_preview?: string | null;
  exit_code?: number | string | null;
  is_error?: boolean | null;
  ai_model: unknown;
  usage: unknown;
  cost: unknown;
  reply_to: unknown;
  ui_payload?: unknown;
  ai_stream_owner_id?: string | null;
  ai_stream_fence?: number | string;
  code_agent_mode?: string | null;
  code_agent_queued_input?: unknown;
  code_agent_image_message_ids?: unknown;
  position?: number | string | null;
  reactions?: unknown;
};

type RoomMemberRow = {
  room_id: string;
  client_id: string;
  role: RoomMemberRole;
  joined_at: string | Date;
  nickname: string | null;
};

type CodeAgentRoomLeaseRow = {
  room_id: string;
  turn_id: string;
  owner_id: string;
  fence: number | string;
  expires_at: string | Date;
};

type MediaAssetRow = {
  id: string;
  room_id: string;
  message_id: string | null;
  object_key: string;
  kind: MediaAsset['kind'];
  mime_type: string;
  byte_size: number | string;
  filename: string | null;
  width: number | string | null;
  height: number | string | null;
  duration_ms: number | string | null;
  uploaded_by_client_id: string | null;
  created_at: string | Date;
};

type PendingMediaUploadRow = {
  id: string;
  room_id: string;
  object_key: string;
  kind: MediaAsset['kind'];
  mime_type: string;
  byte_size: number | string;
  filename: string | null;
  uploaded_by_client_id: string;
  expires_at: string | Date;
  created_at: string | Date;
};

type AudioTranscriptionRow = {
  asset_id: string;
  room_id: string;
  message_id: string;
  requested_by_client_id: string;
  status: AudioTranscriptionRecord['status'];
  transcript: string | null;
  language_code: string | null;
  provider: AudioTranscriptionRecord['provider'];
  provider_transcript_id: string | null;
  error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  completed_at: string | Date | null;
};

type AssistantRunRow = {
  id: string;
  room_id: string;
  requested_by_client_id: string;
  user_message_id: string | null;
  ai_message_id: string;
  status: AssistantRunRecord['status'];
  model_id: string;
  api_model: string;
  provider: AssistantRunRecord['provider'];
  role_name: string | null;
  system_prompt: string | null;
  max_context_messages: number | string | null;
  retry_for_message_id: string | null;
  edited_message_id: string | null;
  error: string | null;
  metadata: unknown;
  created_at: string | Date;
  queued_at: string | Date;
  started_at: string | Date | null;
  completed_at: string | Date | null;
  updated_at: string | Date;
  request_payload: unknown;
  terminal_payload: unknown;
  generation: number | string;
  attempt: number | string;
  available_at: string | Date;
  lease_owner: string | null;
  lease_expires_at: string | Date | null;
  billing_account_id: string | null;
  membership_tier: AssistantRunRecord['membershipTier'];
  credit_state: AssistantRunRecord['creditState'];
  queue_priority: number | string;
  charged_cost_usd: number | string;
  credit_applied_usd: number | string;
};

type RoomAgentTurnRow = {
  id: string;
  room_id: string;
  status: RoomAgentTurn['status'];
  started_at: string | Date;
  completed_at: string | Date | null;
  final_message_id: string | null;
  backend: RoomAgentTurn['backend'];
  assistant_name: string;
  phase: RoomAgentTurn['phase'] | null;
  phase_message: string | null;
  last_heartbeat_at: string | Date | null;
  updated_at: string | Date;
  lease_owner?: string | null;
  lease_fence?: number | string | null;
  backend_session_id_before?: string | null;
  backend_last_turn_id_before?: string | null;
  backend_session_id_after?: string | null;
  backend_turn_id_after?: string | null;
  workspace_checkpoint?: unknown;
  workspace_parent_revision_id?: string | null;
  workspace_revision_id?: string | null;
};

type CodeAgentWorkspaceRevisionRow = {
  id: string;
  room_id: string;
  parent_revision_id: string | null;
  kind: CodeAgentWorkspaceRevisionRecord['kind'];
  turn_id: string | null;
  restore_id: string | null;
  restored_from_revision_id: string | null;
  restore_target_revision_id: string | null;
  backend_session_id: string | null;
  backend_last_turn_id: string | null;
  traversable: boolean;
  created_at: string | Date;
};

type OutboxEventRow = {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  room_id: string | null;
  payload: unknown;
  status: OutboxEventRecord['status'];
  attempts: number | string;
  available_at: string | Date;
  locked_at: string | Date | null;
  locked_by: string | null;
  processed_at: string | Date | null;
  last_error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type TaskDispatchRow = {
  run_id: string;
  status: TaskDispatchRecord['status'];
  attempts: number | string;
  available_at: string | Date;
  locked_at: string | Date | null;
  locked_by: string | null;
  dispatched_at: string | Date | null;
  last_error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  queue_priority: number | string;
};

type PushSubscriptionRow = {
  endpoint: string;
  client_id: string;
  browser_instance_id: string | null;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type ClientAccountRow = {
  account_id: string;
  primary_client_id: string;
  display_name: string | null;
  avatar_url: string | null;
  account_created_at: string | Date;
  account_updated_at: string | Date;
  last_login_at: string | Date | null;
  provider: 'google' | 'password';
  provider_subject: string;
  google_linked: boolean;
  email: string | null;
  email_verified: boolean | null;
};

type AccountEntitlementRow = {
  account_id: string;
  tier: MembershipTier;
  status: MembershipStatus;
  priority_override: number | string | null;
  current_period_start: string | Date | null;
  current_period_end: string | Date | null;
  external_provider: string | null;
  available_usd: number | string;
  lifetime_usage_usd: number | string;
  monthly_credit_period_start: string | Date | null;
  monthly_credit_granted_usd: number | string;
  monthly_credit_remaining_usd: number | string;
  is_admin: boolean;
  updated_at: string | Date;
};

const ROOM_COLUMNS = 'personal_agent_auto_title, personal_agent_resumed_turn_id, personal_agent_task_control, id, name, description, created_at, last_activity_at, creator_id, personal_agent_owner_id, personal_agent_thread_kind, personal_agent_goal_id, personal_agent_memory_id, personal_agent_archived_at, password_hash, posting_schedule, type, sandbox_id, sandbox_status, sandbox_updated_at, sandbox_artifact_version, sandbox_code_agent_source_ref, code_agent_session_id, code_agent_last_turn_id, code_agent_workspace_revision_id, code_agent_status, code_agent_access, code_agent_mode, code_agent_backend, updated_at';
const MESSAGE_COLUMNS = 'id, room_id, client_id, client_message_id, client_batch_id, client_batch_index, content, timestamp, updated_at, message_type, username, avatar, mime_type, status, turn_id, tool_call_id, tool_name, tool_args, tool_output_preview, exit_code, is_error, ai_model, usage, cost, reply_to, ai_stream_owner_id, ai_stream_fence, ui_payload, code_agent_mode, code_agent_queued_input, code_agent_image_message_ids, model_step_id, model_step_sequence, position, reactions';
const ROOM_MEMBER_COLUMNS = 'room_id, client_id, role, joined_at, nickname';
const MEDIA_ASSET_COLUMNS = 'id, room_id, message_id, object_key, kind, mime_type, byte_size, filename, width, height, duration_ms, uploaded_by_client_id, created_at';
const PENDING_MEDIA_UPLOAD_COLUMNS = 'id, room_id, object_key, kind, mime_type, byte_size, filename, uploaded_by_client_id, expires_at, created_at';
// Old completions could commit the asset and leave a pending row behind.
// Retire these rows as well, but never hand their object to the deleter.
const UNREFERENCED_UPLOADS_SQL = `SELECT p.* FROM claimed p
  WHERE NOT EXISTS (SELECT 1 FROM media_assets a WHERE a.id = p.id OR a.object_key = p.object_key)`;
const AUDIO_TRANSCRIPTION_COLUMNS = 'asset_id, room_id, message_id, requested_by_client_id, status, transcript, language_code, provider, provider_transcript_id, error, created_at, updated_at, completed_at';
const ASSISTANT_RUN_COLUMNS = 'id, room_id, requested_by_client_id, user_message_id, ai_message_id, status, model_id, api_model, provider, role_name, system_prompt, max_context_messages, retry_for_message_id, edited_message_id, error, metadata, created_at, queued_at, started_at, completed_at, updated_at, request_payload, terminal_payload, generation, attempt, available_at, lease_owner, lease_expires_at, billing_account_id, membership_tier, credit_state, queue_priority, charged_cost_usd, credit_applied_usd';
const CLAIMED_ASSISTANT_RUN_COLUMNS = ASSISTANT_RUN_COLUMNS
  .split(', ')
  .map(column => `run.${column}`)
  .join(', ');
const ROOM_AGENT_TURN_COLUMNS = 'id, room_id, status, started_at, completed_at, final_message_id, backend, assistant_name, phase, phase_message, last_heartbeat_at, updated_at, backend_session_id_before, backend_last_turn_id_before, backend_session_id_after, backend_turn_id_after, workspace_checkpoint, workspace_parent_revision_id, workspace_revision_id';
const CODE_AGENT_WORKSPACE_REVISION_COLUMNS = 'id, room_id, parent_revision_id, kind, turn_id, restore_id, restored_from_revision_id, restore_target_revision_id, backend_session_id, backend_last_turn_id, traversable, created_at';
const OUTBOX_EVENT_COLUMNS = 'id, event_type, aggregate_type, aggregate_id, room_id, payload, status, attempts, available_at, locked_at, locked_by, processed_at, last_error, created_at, updated_at';
const CLAIMED_OUTBOX_EVENT_COLUMNS = 'e.id, e.event_type, e.aggregate_type, e.aggregate_id, e.room_id, e.payload, e.status, e.attempts, e.available_at, e.locked_at, e.locked_by, e.processed_at, e.last_error, e.created_at, e.updated_at';
const PUSH_SUBSCRIPTION_COLUMNS = 'endpoint, client_id, browser_instance_id, p256dh, auth, user_agent, created_at, updated_at';
const ACCOUNT_SELECT_COLUMNS = `
  a.id AS account_id,
  a.primary_client_id,
  a.display_name,
  a.avatar_url,
  a.created_at AS account_created_at,
  a.updated_at AS account_updated_at,
  a.last_login_at,
  CASE WHEN google_identity.provider_subject IS NULL THEN 'password' ELSE 'google' END AS provider,
  COALESCE(google_identity.provider_subject, a.primary_client_id) AS provider_subject,
  (google_identity.provider_subject IS NOT NULL) AS google_linked,
  google_identity.email,
  google_identity.email_verified`;

const parseTime = (timestamp?: string): number => {
  const time = Date.parse(timestamp || '');
  return Number.isFinite(time) ? time : 0;
};

const getLatestMessageTimestamp = (messages: Message[]): string | undefined => {
  return messages.reduce<string | undefined>((latest, message) => {
    if (!latest || parseTime(message.timestamp) > parseTime(latest)) {
      return message.timestamp;
    }

    return latest;
  }, undefined);
};

const toIsoString = (value: string | Date): string => {
  if (value instanceof Date) {
    return value.toISOString();
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
};

const toDateOnly = (value: string | Date): string => {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const getUtcMonthPeriod = (now: string): { start: string; end: string } => {
  const parsed = new Date(now);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Monthly credit reconciliation requires a valid timestamp');
  }
  const start = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), 1));
  const end = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, 1));
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
};

const normalizeMessagePageLimit = (limit?: number): number => {
  if (!Number.isFinite(limit)) {
    return DEFAULT_ROOM_MESSAGE_PAGE_LIMIT;
  }

  return Math.min(200, Math.max(1, Math.floor(limit || DEFAULT_ROOM_MESSAGE_PAGE_LIMIT)));
};

const normalizeMediaHistoryPageLimit = (limit?: number): number => {
  if (!Number.isFinite(limit)) {
    return 40;
  }

  return Math.min(200, Math.max(1, Math.floor(limit || 40)));
};

const parseJsonValue = <T>(value: unknown): T | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return undefined;
    }
  }

  return value as T;
};

const toJsonb = (value: unknown) => value === undefined ? null : JSON.stringify(value);

const mapRoom = (row: RoomRow): Room => {
  const room: Room = {
    id: row.id,
    name: row.name,
    description: row.description || '',
    createdAt: toIsoString(row.created_at),
    lastActivityAt: toIsoString(row.last_activity_at || row.created_at),
    creatorId: row.creator_id,
  };
  if (row.password_hash) room.hasPassword = true;
  if (row.personal_agent_owner_id) room.personalAgentOwnerId = row.personal_agent_owner_id;
  if (row.personal_agent_owner_id) room.personalAgentAutoTitle = Boolean(row.personal_agent_auto_title);
  if (row.personal_agent_thread_kind) room.personalAgentThreadKind = row.personal_agent_thread_kind;
  if (row.personal_agent_goal_id) room.personalAgentGoalId = row.personal_agent_goal_id;
  if (row.personal_agent_memory_id) room.personalAgentMemoryId = row.personal_agent_memory_id;
  if (row.personal_agent_archived_at) room.personalAgentArchivedAt = toIsoString(row.personal_agent_archived_at);
  const postingSchedule = parseJsonValue<RoomPostingSchedule>(row.posting_schedule);
  if (postingSchedule) room.postingSchedule = postingSchedule;
  if (row.type && row.type !== 'chat') room.type = row.type;
  if (row.sandbox_id) room.sandboxId = row.sandbox_id;
  if (row.sandbox_status) room.sandboxStatus = row.sandbox_status;
  if (row.sandbox_updated_at) room.sandboxUpdatedAt = toIsoString(row.sandbox_updated_at);
  if (row.sandbox_artifact_version) room.sandboxArtifactVersion = row.sandbox_artifact_version;
  if (row.sandbox_code_agent_source_ref) room.sandboxCodeAgentSourceRef = row.sandbox_code_agent_source_ref;
  if (row.code_agent_session_id) room.codeAgentSessionId = row.code_agent_session_id;
  if (row.code_agent_last_turn_id) room.codeAgentLastTurnId = row.code_agent_last_turn_id;
  if (row.code_agent_status) room.codeAgentStatus = row.code_agent_status;
  if (row.personal_agent_resumed_turn_id)room.personalAgentResumedTurnId=row.personal_agent_resumed_turn_id;
  if (row.personal_agent_task_control) room.personalAgentTaskControl=row.personal_agent_task_control;
  if (row.personal_agent_task_plan) room.personalAgentTaskPlan=row.personal_agent_task_plan;
  if (row.personal_agent_task_summary) room.personalAgentTaskSummary=row.personal_agent_task_summary;
  if (row.personal_agent_task_kind) room.personalAgentTaskKind=row.personal_agent_task_kind;
  if (row.personal_agent_task_status) room.personalAgentTaskStatus = row.personal_agent_task_status;
  if (room.personalAgentTaskStatus === 'waiting_review' && row.personal_agent_action_executing) room.personalAgentActionExecuting = true;
  if (row.code_agent_access) room.codeAgentAccess = row.code_agent_access as Room['codeAgentAccess'];
  if (row.code_agent_mode) room.codeAgentMode = row.code_agent_mode as Room['codeAgentMode'];
  if (row.code_agent_backend) room.codeAgentBackend = row.code_agent_backend as Room['codeAgentBackend'];
  if (row.updated_at) room.updatedAt = toIsoString(row.updated_at);
  return room;
};

const mapPersonalAgentBrowserSummary = (row: Record<string, any>): PersonalAgentBrowserSession => ({
  id: row.id, clientId: row.client_id, roomId: row.room_id, url: row.url, title: row.title,
  status: row.status, previewObjectKey: row.preview_object_key || undefined, updatedAt: toIsoString(row.updated_at),
});

const mapPersonalAgentProfile = (row: Record<string, any>): PersonalAgentProfile => ({
  clientId: row.client_id,
  name: row.name,
  avatar: row.avatar,
  tone: row.tone,
  instructions: row.instructions,
  memory: row.memory,
  mainRoomId: row.main_room_id || '',
  showUpdates: row.show_updates, pushEnabled: row.push_enabled,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const mapPersonalAgentMemory = (row: Record<string, any>): PersonalAgentMemory => ({
  id: row.id, clientId: row.client_id, kind: row.kind, title: row.title, content: row.content, provenance: row.provenance || [],
  source: row.source, ...(row.source_room_id ? { sourceRoomId: row.source_room_id } : {}),
  ...(row.source_turn_id ? { sourceTurnId: row.source_turn_id } : {}),
  createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
});

const mapPersonalAgentIdea = (row: Record<string, any>): PersonalAgentIdea => ({
  id: row.id, clientId: row.client_id, title: row.title, reason: row.reason, prompt: row.prompt,
  taskKind:row.task_kind,input:row.input,
  source: parseJsonValue<PersonalAgentIdeaSource>(row.source)!, automatic: row.automatic, status: row.status,
  acceptedRoomId: row.accepted_room_id || undefined, createdAt: toIsoString(row.created_at), updatedAt: toIsoString(row.updated_at),
});

const mapPersonalAgentGoal = (row: Record<string, any>): PersonalAgentGoal => ({
  id: row.id,
  clientId: row.client_id,
  title: row.title,
  prompt: row.prompt,
  category: row.category,
  schedule: row.schedule,
  time: row.time,
  timezone: row.timezone,
  enabled: row.enabled,
  milestones: parseJsonValue<PersonalAgentGoal['milestones']>(row.milestones) || [],
  ...(row.completed_at ? { completedAt: toIsoString(row.completed_at) } : {}),
  ...(row.run_status ? { lastRun: { status: row.run_status,
    ...(row.run_completed_at ? { completedAt: toIsoString(row.run_completed_at) } : {}),
    ...(row.run_final_message_id ? { finalMessageId: row.run_final_message_id } : {}),
    ...(row.run_phase_message ? { phaseMessage: row.run_phase_message } : {}),
  } } : {}),
  ...(row.weekday !== null && row.weekday !== undefined ? { weekday: Number(row.weekday) } : {}),
  ...(row.run_at ? { runAt: toIsoString(row.run_at) } : {}),
  ...(row.last_run_at ? { lastRunAt: toIsoString(row.last_run_at) } : {}),
  ...(row.next_run_at ? { nextRunAt: toIsoString(row.next_run_at) } : {}),
  ...(row.last_run_room_id ? { lastRunRoomId: row.last_run_room_id } : {}),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const mapRoomMember = (row: RoomMemberRow): RoomMember => ({
  roomId: row.room_id,
  clientId: row.client_id,
  role: row.role,
  joinedAt: toIsoString(row.joined_at),
  ...(row.nickname ? { nickname: row.nickname } : {}),
});

const mapCodeAgentRoomLease = (row: CodeAgentRoomLeaseRow): CodeAgentRoomLease => ({
  roomId: row.room_id,
  turnId: row.turn_id,
  ownerId: row.owner_id,
  fence: Number(row.fence),
  expiresAt: toIsoString(row.expires_at),
});

const mapCodeAgentWorkspaceRevision = (
  row: CodeAgentWorkspaceRevisionRow,
): CodeAgentWorkspaceRevisionRecord => ({
  id: row.id,
  roomId: row.room_id,
  ...(row.parent_revision_id ? { parentRevisionId: row.parent_revision_id } : {}),
  kind: row.kind,
  ...(row.turn_id ? { turnId: row.turn_id } : {}),
  ...(row.restore_id ? { restoreId: row.restore_id } : {}),
  ...(row.restored_from_revision_id ? { restoredFromRevisionId: row.restored_from_revision_id } : {}),
  ...(row.restore_target_revision_id ? { restoreTargetRevisionId: row.restore_target_revision_id } : {}),
  ...(row.backend_session_id ? { backendSessionId: row.backend_session_id } : {}),
  ...(row.backend_last_turn_id ? { backendLastTurnId: row.backend_last_turn_id } : {}),
  traversable: row.traversable,
  createdAt: toIsoString(row.created_at),
});

const toOptionalNumber = (value: number | string | null): number | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const mapMediaAsset = (row: MediaAssetRow): MediaAsset => {
  const asset: MediaAsset = {
    id: row.id,
    roomId: row.room_id,
    objectKey: row.object_key,
    kind: row.kind,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size) || 0,
    createdAt: toIsoString(row.created_at),
  };

  if (row.message_id) asset.messageId = row.message_id;
  if (row.filename) asset.filename = row.filename;
  if (row.uploaded_by_client_id) asset.uploadedByClientId = row.uploaded_by_client_id;
  const width = toOptionalNumber(row.width);
  const height = toOptionalNumber(row.height);
  const durationMs = toOptionalNumber(row.duration_ms);
  if (width !== undefined) asset.width = width;
  if (height !== undefined) asset.height = height;
  if (durationMs !== undefined) asset.durationMs = durationMs;
  return asset;
};

const mapPendingMediaUpload = (row: PendingMediaUploadRow): PendingMediaUpload => {
  const upload: PendingMediaUpload = {
    assetId: row.id,
    roomId: row.room_id,
    objectKey: row.object_key,
    kind: row.kind,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size) || 0,
    uploadedByClientId: row.uploaded_by_client_id,
    expiresAt: toIsoString(row.expires_at),
    createdAt: toIsoString(row.created_at),
  };
  if (row.filename) upload.filename = row.filename;
  return upload;
};

const mapAudioTranscription = (row: AudioTranscriptionRow): AudioTranscriptionRecord => {
  const record: AudioTranscriptionRecord = {
    assetId: row.asset_id,
    roomId: row.room_id,
    messageId: row.message_id,
    requestedByClientId: row.requested_by_client_id,
    status: row.status,
    provider: row.provider,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
  if (row.transcript) record.transcript = row.transcript;
  if (row.language_code) record.languageCode = row.language_code;
  if (row.provider_transcript_id) record.providerTranscriptId = row.provider_transcript_id;
  if (row.error) record.error = row.error;
  if (row.completed_at) record.completedAt = toIsoString(row.completed_at);
  return record;
};

const decodeAssistantRunRequestRow = (row: AssistantRunRow) => (
  decodeAssistantRunRequestPayload(row.request_payload, {
    roomId: row.room_id,
    modelId: row.model_id,
    apiModel: row.api_model,
    provider: row.provider,
  })
);

const decodeAssistantRunTerminalRow = (
  row: AssistantRunRow,
  value: unknown,
): AssistantRunTerminalPayloadV1 | null => {
  const request = decodeAssistantRunRequestRow(row);
  if (request) {
    return decodeAssistantRunTerminalPayload(value, {
      roomId: row.room_id,
      messageId: row.ai_message_id,
      model: request.model,
    });
  }

  const recovery = decodeAssistantRunTerminalPayload(value, {
    roomId: row.room_id,
    messageId: row.ai_message_id,
  });
  if (
    (row.status === 'complete' || row.status === 'error')
    && recovery?.outcome === row.status
  ) return recovery;
  if (
    recovery?.outcome !== 'error'
    || recovery.metadata?.invalidRequestPayload !== true
    || recovery.message.usage !== undefined
    || recovery.message.cost !== undefined
    || recovery.message.aiModel?.id !== row.model_id
    || recovery.message.aiModel.apiModel !== row.api_model
    || recovery.message.aiModel.provider !== row.provider
  ) return null;
  return recovery;
};

const mapAssistantRun = (row: AssistantRunRow): AssistantRunRecord => {
  const run: AssistantRunRecord = {
    id: row.id,
    roomId: row.room_id,
    requestedByClientId: row.requested_by_client_id,
    aiMessageId: row.ai_message_id,
    status: row.status,
    modelId: row.model_id,
    apiModel: row.api_model,
    provider: row.provider,
    createdAt: toIsoString(row.created_at),
    queuedAt: toIsoString(row.queued_at),
    updatedAt: toIsoString(row.updated_at),
    generation: Number(row.generation) || 0,
    attempt: Number(row.attempt) || 0,
    availableAt: toIsoString(row.available_at),
    membershipTier: row.membership_tier || 'guest',
    creditState: row.credit_state || 'none',
    queuePriority: Number(row.queue_priority) || 100,
    chargedCostUsd: Number(row.charged_cost_usd) || 0,
    creditAppliedUsd: Number(row.credit_applied_usd) || 0,
  };

  if (row.user_message_id) run.userMessageId = row.user_message_id;
  if (row.role_name) run.roleName = row.role_name;
  if (row.system_prompt) run.systemPrompt = row.system_prompt;
  const maxContextMessages = toOptionalNumber(row.max_context_messages);
  if (maxContextMessages !== undefined) run.maxContextMessages = maxContextMessages;
  if (row.retry_for_message_id) run.retryForMessageId = row.retry_for_message_id;
  if (row.edited_message_id) run.editedMessageId = row.edited_message_id;
  if (row.error) run.error = row.error;
  if (row.started_at) run.startedAt = toIsoString(row.started_at);
  if (row.completed_at) run.completedAt = toIsoString(row.completed_at);
  const metadata = parseJsonValue<Record<string, unknown>>(row.metadata);
  if (metadata) run.metadata = metadata;
  const requestPayload = decodeAssistantRunRequestRow(row);
  if (requestPayload) run.requestPayload = requestPayload;
  const terminalPayload = decodeAssistantRunTerminalRow(row, row.terminal_payload);
  if (terminalPayload) run.terminalPayload = terminalPayload;
  if (row.lease_owner) run.leaseOwner = row.lease_owner;
  if (row.lease_expires_at) run.leaseExpiresAt = toIsoString(row.lease_expires_at);
  if (row.billing_account_id) run.billingAccountId = row.billing_account_id;
  return run;
};

const mapRoomAgentTurn = (row: RoomAgentTurnRow): RoomAgentTurn => {
  const checkpoint = parseJsonValue<CodeAgentWorkspaceCheckpointRecord>(row.workspace_checkpoint);
  return {
    id: row.id,
    roomId: row.room_id,
    status: row.status,
    startedAt: toIsoString(row.started_at),
    ...(row.completed_at ? { completedAt: toIsoString(row.completed_at) } : {}),
    ...(row.final_message_id ? { finalMessageId: row.final_message_id } : {}),
    backend: row.backend,
    assistantName: row.assistant_name,
    ...(row.phase ? { phase: row.phase } : {}),
    ...(row.phase_message ? { phaseMessage: row.phase_message } : {}),
    ...(row.last_heartbeat_at ? { lastHeartbeatAt: toIsoString(row.last_heartbeat_at) } : {}),
    ...(checkpoint ? {
      workspaceCheckpoint: {
        status: checkpoint.status,
        fileCount: checkpoint.manifest?.files.length || 0,
        restorableFileCount: checkpoint.manifest?.files.filter(file => file.restorable).length || 0,
      },
    } : {}),
    updatedAt: toIsoString(row.updated_at),
  };
};

const mapOutboxEvent = (row: OutboxEventRow): OutboxEventRecord => {
  const event: OutboxEventRecord = {
    id: row.id,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    payload: parseJsonValue<Record<string, unknown>>(row.payload) || {},
    status: row.status,
    attempts: Number(row.attempts) || 0,
    availableAt: toIsoString(row.available_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };

  if (row.room_id) event.roomId = row.room_id;
  if (row.locked_at) event.lockedAt = toIsoString(row.locked_at);
  if (row.locked_by) event.lockedBy = row.locked_by;
  if (row.processed_at) event.processedAt = toIsoString(row.processed_at);
  if (row.last_error) event.lastError = row.last_error;
  return event;
};

const mapTaskDispatch = (row: TaskDispatchRow): TaskDispatchRecord => ({
  runId: row.run_id,
  status: row.status,
  attempts: Number(row.attempts) || 0,
  availableAt: toIsoString(row.available_at),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
  ...(row.locked_at ? { lockedAt: toIsoString(row.locked_at) } : {}),
  ...(row.locked_by ? { lockedBy: row.locked_by } : {}),
  ...(row.dispatched_at ? { dispatchedAt: toIsoString(row.dispatched_at) } : {}),
  ...(row.last_error ? { lastError: row.last_error } : {}),
  queuePriority: Number(row.queue_priority) || 100,
});

const mapPushSubscription = (row: PushSubscriptionRow): PushSubscriptionRecord => ({
  clientId: row.client_id,
  browserInstanceId: row.browser_instance_id || undefined,
  endpoint: row.endpoint,
  p256dh: row.p256dh,
  auth: row.auth,
  userAgent: row.user_agent || undefined,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const mapClientAccount = (row: ClientAccountRow): ClientAccount => {
  const account: ClientAccount = {
    accountId: row.account_id,
    primaryClientId: row.primary_client_id,
    provider: row.provider,
    providerSubject: row.provider_subject,
    googleLinked: row.google_linked,
    emailVerified: Boolean(row.email_verified),
    createdAt: toIsoString(row.account_created_at),
    updatedAt: toIsoString(row.account_updated_at),
  };
  if (row.email) account.email = row.email;
  if (row.display_name) account.displayName = row.display_name;
  if (row.avatar_url) account.avatarUrl = row.avatar_url;
  if (row.last_login_at) account.lastLoginAt = toIsoString(row.last_login_at);
  return account;
};

const mapAccountEntitlement = (row: AccountEntitlementRow): AccountEntitlement => {
  const creditBalanceUsd = Number(row.available_usd) || 0;
  const priorityOverride = toOptionalNumber(row.priority_override);
  const creditUnlimited = Boolean(row.is_admin);
  const effectiveTier = creditUnlimited
    ? 'priority'
    : resolveEffectiveMembershipTier(row.tier, row.status);
  const scheduling = resolveAssistantRunScheduling({
    accountId: row.account_id,
    tier: row.tier,
    status: row.status,
    creditBalanceUsd,
    creditUnlimited,
    ...(priorityOverride !== undefined ? { priorityOverride } : {}),
  });
  return {
    accountId: row.account_id,
    tier: row.tier,
    status: row.status,
    effectiveTier,
    creditBalanceUsd,
    lifetimeUsageUsd: Number(row.lifetime_usage_usd) || 0,
    creditState: creditUnlimited || creditBalanceUsd > 0 ? 'available' : 'exhausted',
    queuePriority: scheduling.queuePriority,
    creditUnlimited,
    monthlyCreditAllowanceUsd: creditUnlimited ? 0 : MONTHLY_CREDIT_USD[effectiveTier],
    monthlyCreditRemainingUsd: Number(row.monthly_credit_remaining_usd) || 0,
    ...(priorityOverride !== undefined ? { priorityOverride } : {}),
    ...(row.current_period_start ? { currentPeriodStart: toIsoString(row.current_period_start) } : {}),
    ...(row.current_period_end ? { currentPeriodEnd: toIsoString(row.current_period_end) } : {}),
    ...(row.external_provider ? { externalProvider: row.external_provider } : {}),
    ...(row.monthly_credit_period_start ? {
      monthlyCreditPeriodStart: toDateOnly(row.monthly_credit_period_start),
      monthlyCreditPeriodEnd: getUtcMonthPeriod(
        `${toDateOnly(row.monthly_credit_period_start)}T00:00:00.000Z`,
      ).end,
    } : {}),
    updatedAt: toIsoString(row.updated_at),
  };
};

const toMessageMediaAsset = (asset: MediaAsset): MessageMediaAsset => {
  const messageAsset: MessageMediaAsset = {
    id: asset.id,
    kind: asset.kind,
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
  };
  if (asset.filename !== undefined) messageAsset.filename = asset.filename;
  if (asset.width !== undefined) messageAsset.width = asset.width;
  if (asset.height !== undefined) messageAsset.height = asset.height;
  if (asset.durationMs !== undefined) messageAsset.durationMs = asset.durationMs;
  return messageAsset;
};

const mapMessage = (row: MessageRow): Message => {
  const avatar = parseJsonValue<Message['avatar']>(row.avatar);
  const aiModel = parseJsonValue<Message['aiModel']>(row.ai_model);
  const usage = parseJsonValue<Message['usage']>(row.usage);
  const cost = parseJsonValue<Message['cost']>(row.cost);
  const replyTo = parseJsonValue<Message['replyTo']>(row.reply_to);
  const uiPayload = parseJsonValue<Message['uiPayload']>(row.ui_payload);
  const codeAgentQueuedInput = parseJsonValue<Message['codeAgentQueuedInput']>(row.code_agent_queued_input);
  const codeAgentImageMessageIds = parseJsonValue<Message['codeAgentImageMessageIds']>(row.code_agent_image_message_ids);
  const reactions = parseJsonValue<Message['reactions']>(row.reactions);

  const message: Message = {
    id: row.id,
    clientId: row.client_id,
    content: row.content,
    roomId: row.room_id,
    timestamp: toIsoString(row.timestamp),
    messageType: row.message_type,
  };

  const position = toOptionalNumber(row.position ?? null);
  if (position !== undefined) message.position = position;
  if (row.client_message_id) message.clientMessageId = row.client_message_id;
  if (row.client_batch_id) message.clientBatchId = row.client_batch_id;
  const clientBatchIndex = toOptionalNumber(row.client_batch_index ?? null);
  if (clientBatchIndex !== undefined) message.clientBatchIndex = clientBatchIndex;
  if (row.updated_at) message.updatedAt = toIsoString(row.updated_at);
  if (row.username) message.username = row.username;
  if (avatar) message.avatar = avatar;
  if (row.mime_type) message.mimeType = row.mime_type;
  if (row.status) message.status = row.status;
  if (row.turn_id) message.turnId = row.turn_id;
  if (row.model_step_id) message.modelStepId = row.model_step_id;
  const modelStepSequence = toOptionalNumber(row.model_step_sequence ?? null);
  if (modelStepSequence !== undefined) message.modelStepSequence = modelStepSequence;
  if (row.tool_call_id) message.toolCallId = row.tool_call_id;
  if (row.tool_name) message.toolName = row.tool_name;
  const toolArgs = parseJsonValue<Record<string, unknown>>(row.tool_args);
  if (toolArgs) message.toolArgs = toolArgs;
  if (row.tool_output_preview) message.toolOutputPreview = row.tool_output_preview;
  const exitCode = toOptionalNumber(row.exit_code ?? null);
  if (exitCode !== undefined) message.exitCode = exitCode;
  if (typeof row.is_error === 'boolean') message.isError = row.is_error;
  if (aiModel) message.aiModel = aiModel;
  if (usage) message.usage = usage;
  if (cost) message.cost = cost;
  if (row.code_agent_mode) message.codeAgentMode = row.code_agent_mode as Message['codeAgentMode'];
  if (codeAgentQueuedInput) message.codeAgentQueuedInput = codeAgentQueuedInput;
  if (codeAgentImageMessageIds?.length) message.codeAgentImageMessageIds = codeAgentImageMessageIds;
  if (replyTo) message.replyTo = replyTo;
  if (Array.isArray(reactions)) message.reactions = reactions;
  if (uiPayload) message.uiPayload = uiPayload;

  return message;
};

const messageParams = (message: Message, position: number): unknown[] => [
  message.id,
  message.roomId,
  message.clientId,
  message.content,
  message.timestamp,
  message.updatedAt || null,
  message.messageType,
  message.username || null,
  toJsonb(message.avatar),
  message.mimeType || null,
  message.status || null,
  message.turnId || null,
  message.toolCallId || null,
  message.toolName || null,
  toJsonb(message.toolArgs),
  message.toolOutputPreview || null,
  message.exitCode ?? null,
  message.isError ?? null,
  toJsonb(message.aiModel),
  toJsonb(message.usage),
  toJsonb(message.cost),
  toJsonb(message.replyTo),
  toJsonb(message.uiPayload),
  getAIStreamOwnerId(message) || null,
  getAIStreamFence(message),
  message.codeAgentMode || null,
  toJsonb(message.codeAgentQueuedInput),
  toJsonb(message.codeAgentImageMessageIds),
  position,
  message.modelStepId || null,
  message.modelStepSequence ?? null,
  message.clientMessageId || null,
  message.clientBatchId || null,
  message.clientBatchIndex ?? null,
  toJsonb(message.reactions || []),
];

const assistantRunParams = (run: AssistantRunRecord): unknown[] => [
  run.id,
  run.roomId,
  run.requestedByClientId,
  run.userMessageId || null,
  run.aiMessageId,
  run.status,
  run.modelId,
  run.apiModel,
  run.provider,
  run.roleName || null,
  run.systemPrompt || null,
  run.maxContextMessages ?? null,
  run.retryForMessageId || null,
  run.editedMessageId || null,
  run.error || null,
  toJsonb(run.metadata),
  run.createdAt,
  run.queuedAt,
  run.startedAt || null,
  run.completedAt || null,
  run.updatedAt,
  toJsonb(run.requestPayload),
  toJsonb(run.terminalPayload),
  run.generation ?? 0,
  run.attempt ?? 0,
  run.availableAt || run.queuedAt,
  run.leaseOwner || null,
  run.leaseExpiresAt || null,
  run.billingAccountId || null,
  run.membershipTier || 'guest',
  run.creditState || 'none',
  run.queuePriority || 100,
  run.chargedCostUsd || 0,
  run.creditAppliedUsd || 0,
];

const outboxEventParams = (event: OutboxEventRecord): unknown[] => [
  event.id,
  event.eventType,
  event.aggregateType,
  event.aggregateId,
  event.roomId || null,
  toJsonb(event.payload),
  event.status,
  event.attempts,
  event.availableAt,
  event.lockedAt || null,
  event.lockedBy || null,
  event.processedAt || null,
  event.lastError || null,
  event.createdAt,
  event.updatedAt,
];

const INSERT_MESSAGE_ROW_SQL = `INSERT INTO room_messages (
  id,
  room_id,
  client_id,
  content,
  timestamp,
  updated_at,
  message_type,
  username,
  avatar,
  mime_type,
  status,
  turn_id,
  tool_call_id,
  tool_name,
  tool_args,
  tool_output_preview,
  exit_code,
  is_error,
  ai_model,
  usage,
  cost,
  reply_to,
  ui_payload,
  ai_stream_owner_id,
  ai_stream_fence,
  code_agent_mode,
  code_agent_queued_input,
  code_agent_image_message_ids,
  position,
  model_step_id,
  model_step_sequence,
  client_message_id,
  client_batch_id,
  client_batch_index,
  reactions
) VALUES (
  $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, $18, $19::jsonb, $20::jsonb, $21::jsonb, $22::jsonb, $23::jsonb, $24, $25, $26, $27::jsonb, $28::jsonb, $29, $30, $31, $32, $33, $34, $35::jsonb
)`;

const UPSERT_MESSAGE_SQL = `${INSERT_MESSAGE_ROW_SQL} ON CONFLICT (id) DO UPDATE SET
  room_id = EXCLUDED.room_id,
  client_id = EXCLUDED.client_id,
  content = EXCLUDED.content,
  timestamp = EXCLUDED.timestamp,
  updated_at = EXCLUDED.updated_at,
  message_type = EXCLUDED.message_type,
  username = EXCLUDED.username,
  avatar = EXCLUDED.avatar,
  mime_type = EXCLUDED.mime_type,
  status = EXCLUDED.status,
  turn_id = EXCLUDED.turn_id,
  model_step_id = EXCLUDED.model_step_id,
  model_step_sequence = EXCLUDED.model_step_sequence,
  tool_call_id = EXCLUDED.tool_call_id,
  tool_name = EXCLUDED.tool_name,
  tool_args = EXCLUDED.tool_args,
  tool_output_preview = EXCLUDED.tool_output_preview,
  exit_code = EXCLUDED.exit_code,
  is_error = EXCLUDED.is_error,
  ai_model = EXCLUDED.ai_model,
  usage = EXCLUDED.usage,
  cost = EXCLUDED.cost,
  reply_to = EXCLUDED.reply_to,
  ui_payload = EXCLUDED.ui_payload,
  ai_stream_owner_id = EXCLUDED.ai_stream_owner_id,
  ai_stream_fence = EXCLUDED.ai_stream_fence,
  code_agent_mode = EXCLUDED.code_agent_mode,
  code_agent_queued_input = EXCLUDED.code_agent_queued_input,
  code_agent_image_message_ids = EXCLUDED.code_agent_image_message_ids,
  client_message_id = EXCLUDED.client_message_id,
  client_batch_id = EXCLUDED.client_batch_id,
  client_batch_index = EXCLUDED.client_batch_index,
  position = room_messages.position`;

const INSERT_ASSISTANT_RUN_SQL = `INSERT INTO assistant_runs (
  id,
  room_id,
  requested_by_client_id,
  user_message_id,
  ai_message_id,
  status,
  model_id,
  api_model,
  provider,
  role_name,
  system_prompt,
  max_context_messages,
  retry_for_message_id,
  edited_message_id,
  error,
  metadata,
  created_at,
  queued_at,
  started_at,
  completed_at,
  updated_at,
  request_payload,
  terminal_payload,
  generation,
  attempt,
  available_at,
  lease_owner,
  lease_expires_at,
  billing_account_id,
  membership_tier,
  credit_state,
  queue_priority,
  charged_cost_usd,
  credit_applied_usd
) VALUES (
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, $18, $19, $20, $21,
  $22::jsonb, $23::jsonb, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34
) ON CONFLICT (id) DO NOTHING
RETURNING ${ASSISTANT_RUN_COLUMNS}`;

const INSERT_OUTBOX_EVENT_SQL = `INSERT INTO outbox_events (
  id,
  event_type,
  aggregate_type,
  aggregate_id,
  room_id,
  payload,
  status,
  attempts,
  available_at,
  locked_at,
  locked_by,
  processed_at,
  last_error,
  created_at,
  updated_at
) VALUES (
  $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15
) ON CONFLICT (id) DO UPDATE SET
  payload = EXCLUDED.payload,
  status = EXCLUDED.status,
  attempts = EXCLUDED.attempts,
  available_at = EXCLUDED.available_at,
  locked_at = EXCLUDED.locked_at,
  locked_by = EXCLUDED.locked_by,
  processed_at = EXCLUDED.processed_at,
  last_error = EXCLUDED.last_error,
  updated_at = EXCLUDED.updated_at
RETURNING ${OUTBOX_EVENT_COLUMNS}`;

export class PostgresStore implements DurableRoomStore {
  constructor(
    private readonly pool: PostgresPool,
    private readonly logger: Logger,
    private readonly mediaObjectStorage?: MediaObjectStorage
  ) {}

  private mapPersonalWatch(row: Record<string, any>): PersonalAgentWatch {
    return { id: row.id, clientId: row.client_id, roomId: row.room_id, title: row.title, url: row.url,
      condition: row.condition, value: row.value, intervalMinutes: row.interval_minutes, status: row.status,
      epoch: row.epoch, checks: row.checks, failures: row.failures, failureStreak: row.failure_streak, matched: row.matched,
      ...(row.next_check_at ? { nextCheckAt: toIsoString(row.next_check_at) } : {}),
      ...(row.last_checked_at ? { lastCheckedAt: toIsoString(row.last_checked_at) } : {}),
      ...(row.last_url ? { lastUrl: row.last_url, lastTitle: row.last_title, lastText: row.last_text } : {}),
      ...(row.error ? { error: row.error } : {}), createdAt: toIsoString(row.created_at), updatedAt: toIsoString(row.updated_at) };
  }
  private mapPersonalNotification(row: Record<string, any>): PersonalAgentNotification {
    return { id: row.id, clientId: row.client_id, eventKey: row.event_key, kind: row.kind, title: row.title, body: row.body,
      ...(row.room_id ? { roomId: row.room_id } : {}), ...(row.watch_id ? { watchId: row.watch_id } : {}),
      ...(row.source ? { source: typeof row.source === 'string' ? JSON.parse(row.source) : row.source } : {}),
      ...(row.read_at ? { readAt: toIsoString(row.read_at) } : {}), createdAt: toIsoString(row.created_at) };
  }
  async createPersonalAgentWatch(watch: PersonalAgentWatch, room: Room, claim?: {roomId: string;turnId: string}): Promise<PersonalAgentWatch> {
    if (room.id !== watch.roomId || room.creatorId !== watch.clientId || room.personalAgentOwnerId !== watch.clientId || room.personalAgentThreadKind !== 'watch') throw new RangeError('Invalid watch room');
    return this.transaction(async client => {
      if (claim) {
        const active=await client.query(`SELECT room.id FROM rooms room WHERE room.id=$1 AND room.creator_id=$2 AND room.personal_agent_owner_id=$2
          AND EXISTS (SELECT 1 FROM code_agent_room_leases lease WHERE lease.room_id=room.id AND lease.turn_id=$3 AND lease.expires_at>clock_timestamp()) FOR SHARE`,[claim.roomId,watch.clientId,claim.turnId]);
        if(!active.rows[0])throw new RangeError('This agent turn ended before the watch was saved');
      }
      // Return the conflicting row under the same lock, without changing its settings or version.
      const saved = await client.query(`INSERT INTO personal_agent_watches(id,client_id,room_id,title,url,condition,value,interval_minutes,next_check_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (client_id,url,condition,value) WHERE status<>'stopped'
        DO UPDATE SET title=personal_agent_watches.title RETURNING *`,
        [watch.id,watch.clientId,watch.roomId,watch.title,watch.url,watch.condition,watch.value,watch.intervalMinutes,watch.nextCheckAt]);
      // Only the newly admitted watch needs a room. The room FK is deferred until commit.
      if (saved.rows[0].id === watch.id) await this.insertPersonalAgentRoom(client, room);
      return this.mapPersonalWatch(saved.rows[0]);
    });
  }
  async readPersonalAgentWatches(clientId: string, options: { id?: string; roomId?:string; limit?: number; offset?: number } = {}) {
    // Count and page the same snapshot. Fetch stored page text only for the selected IDs.
    const result = await this.pool.query(`WITH matched AS (
        SELECT id, created_at FROM personal_agent_watches
        WHERE client_id=$1 AND ($2::text IS NULL OR id=$2) AND ($3::text IS NULL OR room_id=$3)
      )
      SELECT totals.total, watch.* FROM (SELECT count(*) AS total FROM matched) totals
      LEFT JOIN (SELECT * FROM matched ORDER BY created_at DESC, id LIMIT $4 OFFSET $5) page ON TRUE
      LEFT JOIN LATERAL (SELECT * FROM personal_agent_watches WHERE id=page.id LIMIT 1) watch ON TRUE
      ORDER BY page.created_at DESC, page.id`,
      [clientId, options.id ?? null, options.roomId ?? null, options.limit ?? 50, options.offset ?? 0]);
    const watches = result.rows.filter(row => row.id != null).map(row => this.mapPersonalWatch(row));
    return { watches, total: Number(result.rows[0].total) };
  }
  async readDuePersonalAgentWatches(limit: number) {
    const rows=await this.pool.query(`SELECT watch.* FROM personal_agent_watches watch WHERE status='active' AND next_check_at <= clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM code_agent_room_leases lease WHERE lease.room_id=watch.room_id AND lease.expires_at>clock_timestamp())
      ORDER BY next_check_at,id LIMIT $1`,[limit]);
    return rows.rows.map(row => this.mapPersonalWatch(row));
  }
  async controlPersonalAgentWatch(clientId: string, id: string, action: 'pause' | 'resume' | 'check' | 'stop', expected: PersonalAgentWatchVersion) {
    // Checks update the timestamp. Only controls advance the epoch, but a failed check can auto-pause.
    const [updatedAt, epoch, status] = typeof expected === 'string'
      ? [expected, null, null] : [null, expected.epoch, expected.status];
    const rows=await this.pool.query(`UPDATE personal_agent_watches SET
      status=CASE WHEN $3='pause' THEN 'paused' WHEN $3 IN ('resume','check') THEN 'active' WHEN $3='stop' THEN 'stopped' ELSE status END,
      next_check_at=CASE WHEN $3 IN ('pause','stop') THEN NULL ELSE clock_timestamp() END,
      failures=CASE WHEN $3='resume' THEN 0 ELSE failures END,error=CASE WHEN $3='resume' THEN NULL ELSE error END,
      epoch=epoch+1,updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond')
      WHERE client_id=$1 AND id=$2 AND status<>'stopped'
        AND CASE WHEN $4::timestamptz IS NULL THEN epoch=$5 AND status=$6
                 ELSE date_trunc('milliseconds',updated_at)=$4::timestamptz END
      RETURNING *`,[clientId,id,action,updatedAt,epoch,status]);
    return rows.rows[0] ? this.mapPersonalWatch(rows.rows[0]) : null;
  }
  private async insertPersonalNotification(query: PostgresQueryable, notice: PersonalAgentNotification) {
    const inserted=await query.query(`INSERT INTO personal_agent_notifications(id,client_id,event_key,kind,title,body,room_id,watch_id,source)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT(client_id,event_key) DO NOTHING RETURNING *`,
      [notice.id,notice.clientId,notice.eventKey,notice.kind,notice.title,notice.body,notice.roomId ?? null,notice.watchId ?? null,notice.source ? JSON.stringify(notice.source) : null]);
    if (inserted.rows[0]) return { notification:this.mapPersonalNotification(inserted.rows[0]),created:true };
    const existing=await query.query('SELECT * FROM personal_agent_notifications WHERE client_id=$1 AND event_key=$2',[notice.clientId,notice.eventKey]);
    return {notification:this.mapPersonalNotification(existing.rows[0]),created:false};
  }
  async finishPersonalAgentWatchCheck(outcome: PersonalAgentWatchOutcome) {
    return this.transaction(async client => {
      const found=await client.query('SELECT * FROM personal_agent_watches WHERE client_id=$1 AND id=$2 FOR UPDATE',[outcome.clientId,outcome.id]);
      if (!found.rows[0]) return null;
      const watch=this.mapPersonalWatch(found.rows[0]);
      if (watch.status!=='active' || watch.epoch!==outcome.epoch || watch.checks!==outcome.checks) return null;
      const lease=await client.query(`SELECT room_id FROM code_agent_room_leases WHERE room_id=$1 AND turn_id=$2 AND fence=$3
        AND expires_at>clock_timestamp() FOR SHARE`,[watch.roomId,`browser-control:${outcome.control.id}`,outcome.control.fence]);
      if (!lease.rows[0]) return null;
      const success=outcome.observation, failures=success ? 0 : watch.failures+1;
      const failureStreak=watch.failureStreak+(!success && watch.failures===0 ? 1 : 0);
      const paused=failures>=5;
      const next=new Date(Date.parse(outcome.checkedAt)+(success ? watch.intervalMinutes : Math.min(60,2**failures))*60000).toISOString();
      const changed=await client.query(`UPDATE personal_agent_watches SET checks=checks+1,failures=$3,failure_streak=$4,
        status=CASE WHEN $5 THEN 'paused' ELSE status END,next_check_at=CASE WHEN $5 THEN NULL ELSE $6::timestamptz END,
        last_checked_at=$7,error=$8,last_url=COALESCE($9,last_url),last_title=COALESCE($10,last_title),last_text=COALESCE($11,last_text),
        matched=COALESCE($12,matched),updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond')
        WHERE client_id=$1 AND id=$2 RETURNING *`,[watch.clientId,watch.id,failures,failureStreak,paused,next,outcome.checkedAt,
        success ? null : (outcome.error || 'Page check failed').slice(0,500),success?.url ?? null,success?.title ?? null,success?.text ?? null,success?.matched ?? null]);
      const updated=this.mapPersonalWatch(changed.rows[0]);
      let notification: PersonalAgentNotification | undefined;
      if (success?.notify || (!success && (failures===1 || paused))) {
        const notice: PersonalAgentNotification={id:nanoid(),clientId:watch.clientId,roomId:watch.roomId,watchId:watch.id,
          eventKey:success ? `watch:${watch.id}:${updated.checks}` : `watch-error:${watch.id}:${failureStreak}:${paused ? 'paused' : 'retry'}`,
          kind:success ? 'watch_match' : 'watch_error',title:watch.title,
          body:success ? success.text.slice(0,500) : (outcome.error || 'Page check failed').slice(0,500),
          ...(success ? {source:{url:success.url,title:success.title,excerpt:success.text.slice(0,1000),checkedAt:outcome.checkedAt}} : {}),createdAt:outcome.checkedAt};
        const saved=await this.insertPersonalNotification(client,notice); if (saved.created) notification=saved.notification;
      }
      return {watch:updated,...(notification ? {notification} : {})};
    });
  }
  async savePersonalAgentNotification(notice: PersonalAgentNotification) { return this.insertPersonalNotification(this.pool,notice); }
  async readPersonalAgentNotifications(clientId: string, options: { unread?: boolean; limit?: number; offset?: number } = {}) {
    const [rows,count]=await Promise.all([
      this.pool.query(`SELECT * FROM personal_agent_notifications WHERE client_id=$1 AND ($2::boolean=false OR read_at IS NULL)
        ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,[clientId,options.unread===true,options.limit ?? 50,options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total,count(*) FILTER (WHERE read_at IS NULL) AS unread FROM personal_agent_notifications WHERE client_id=$1`,[clientId]),
    ]);
    return {notifications:rows.rows.map(row=>this.mapPersonalNotification(row)),total:Number(options.unread ? count.rows[0].unread : count.rows[0].total),unread:Number(count.rows[0].unread)};
  }
  async readPersonalAgentNotification(clientId: string, id: string) {
    const found=await this.pool.query('SELECT * FROM personal_agent_notifications WHERE client_id=$1 AND id=$2',[clientId,id]);
    return found.rows[0] ? this.mapPersonalNotification(found.rows[0]) : null;
  }
  async markPersonalAgentNotificationRead(clientId: string, id: string) {
    const found=await this.pool.query('UPDATE personal_agent_notifications SET read_at=COALESCE(read_at,clock_timestamp()) WHERE client_id=$1 AND id=$2 RETURNING *',[clientId,id]);
    return found.rows[0] ? this.mapPersonalNotification(found.rows[0]) : null;
  }

  async readPersonalAgentIdeaSource(clientId: string, kind: PersonalAgentIdeaSourceKind, id: string): Promise<PersonalAgentIdeaSource | null> {
    return this.personalIdeaSource(this.pool, clientId, kind, id);
  }
  private async personalIdeaSource(query: PostgresQueryable, clientId: string, kind: PersonalAgentIdeaSourceKind, id: string, lock = false): Promise<PersonalAgentIdeaSource | null> {
    if(kind==='mail'){
      const found=await query.query(`SELECT record.* FROM personal_google_records record JOIN personal_google_credentials credential ON credential.client_id=record.client_id AND credential.connection_id=record.connection_id
        WHERE record.client_id=$1 AND record.kind='mail' AND record.id=$2${lock?' FOR SHARE OF record,credential':''}`,[clientId,id]);
      const row=found.rows[0];if(!row)return null;
      const mail=row.data as import('../services/personalAgentGoogleTypes').Mail;
      if(/^Sent\b/i.test(mail.label))return null;
      return {kind,id,title:mail.subject,excerpt:mail.body.slice(0,1000),recordedAt:mail.date};
    }
    const tables = { goal: 'personal_agent_goals', memory: 'personal_agent_memories', result: 'personal_agent_results', browser: 'personal_agent_browser_observations' };
    const found = await query.query(`SELECT * FROM ${tables[kind]} WHERE client_id = $1 AND id = $2${lock ? ' FOR SHARE' : ''}`, [clientId,id]);
    const row = found.rows[0]; if (!row) return null;
    // A goal already being handled or completed is not new work to propose.
    if (kind === 'goal' && (!row.enabled || row.completed_at)) return null;
    return { kind, id, title: row.title, excerpt: String(row.prompt ?? row.content ?? row.summary ?? row.url ?? '').slice(0,1000),
      recordedAt: toIsoString(row.updated_at ?? row.created_at), ...(row.room_id || row.source_room_id ? { roomId: row.room_id || row.source_room_id } : {}),
      ...(row.turn_id || row.source_turn_id ? { turnId: row.turn_id || row.source_turn_id } : {}), ...(row.url ? { url: row.url } : {}) };
  }
  async readPersonalAgentIdeas(clientId: string, options: { id?: string; status?: PersonalAgentIdea['status']; limit?: number; offset?: number } = {}): Promise<{ ideas: PersonalAgentIdea[]; total: number }> {
    const where = 'client_id=$1 AND ($2::text IS NULL OR id=$2) AND ($3::text IS NULL OR status=$3)';
    const params = [clientId,options.id ?? null,options.status ?? null];
    const [rows,count] = await Promise.all([
      this.pool.query(`SELECT * FROM personal_agent_ideas WHERE ${where} ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`, [...params, options.limit ?? 50, options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total FROM personal_agent_ideas WHERE ${where}`,params),
    ]);
    return { ideas: rows.rows.map(mapPersonalAgentIdea), total: Number(count.rows[0].total) };
  }
  async savePersonalAgentIdea(idea: PersonalAgentIdea, claim?: { roomId: string; turnId: string }): Promise<PersonalAgentIdea | null> {
    return this.transaction(async client => {
      if (claim) {
        const active = await client.query(`SELECT room.id FROM rooms room WHERE room.id=$1 AND room.creator_id=$2 AND room.personal_agent_owner_id=$2
          AND EXISTS (SELECT 1 FROM code_agent_room_leases lease WHERE lease.room_id=room.id AND lease.turn_id=$3 AND lease.expires_at>clock_timestamp()) FOR SHARE`,[claim.roomId,idea.clientId,claim.turnId]);
        if (!active.rows.length) return null;
      }
      const source = await this.personalIdeaSource(client,idea.clientId,idea.source.kind,idea.source.id,true);
      if (!source || source.recordedAt !== idea.source.recordedAt) return null;
      const inserted = await client.query(`INSERT INTO personal_agent_ideas(id,client_id,title,reason,prompt,source_kind,source_id,source_recorded_at,source,automatic,task_kind,input)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb) ON CONFLICT (client_id,source_kind,source_id,source_recorded_at,task_kind) DO NOTHING RETURNING *`,
        [idea.id,idea.clientId,idea.title,idea.reason,idea.prompt,source.kind,source.id,source.recordedAt,JSON.stringify(source),idea.automatic,idea.taskKind ?? 'plan',JSON.stringify(idea.input ?? (source.kind==='goal'?{goalId:source.id}:{}))]);
      if (inserted.rows[0]) return mapPersonalAgentIdea(inserted.rows[0]);
      const existing = await client.query('SELECT * FROM personal_agent_ideas WHERE client_id=$1 AND source_kind=$2 AND source_id=$3 AND source_recorded_at=$4 AND task_kind=$5',[idea.clientId,source.kind,source.id,source.recordedAt,idea.taskKind ?? 'plan']);
      return mapPersonalAgentIdea(existing.rows[0]);
    });
  }
  async dismissPersonalAgentIdea(clientId: string, id: string, expectedUpdatedAt: string): Promise<PersonalAgentIdea | null> {
    const changed = await this.pool.query(`UPDATE personal_agent_ideas SET status='dismissed',updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond')
      WHERE client_id=$1 AND id=$2 AND status='new' AND date_trunc('milliseconds',updated_at)=$3::timestamptz RETURNING *`,[clientId,id,expectedUpdatedAt]);
    if (changed.rows[0]) return mapPersonalAgentIdea(changed.rows[0]);
    const current = (await this.readPersonalAgentIdeas(clientId,{id})).ideas[0];
    return current?.status === 'new' ? null : current ?? null;
  }
  async acceptPersonalAgentIdea(input: { clientId: string; id: string; expectedUpdatedAt: string; room: Room; message: Message }): Promise<{ idea: PersonalAgentIdea; room: Room } | null> {
    return this.transaction(async client => {
      await client.query('SELECT client_id FROM personal_agent_profiles WHERE client_id=$1 FOR UPDATE',[input.clientId]);
      const found = await client.query('SELECT * FROM personal_agent_ideas WHERE client_id=$1 AND id=$2 FOR UPDATE',[input.clientId,input.id]);
      if (!found.rows[0]) return null;
      const idea = mapPersonalAgentIdea(found.rows[0]);
      if (idea.status === 'accepted') {
        const saved = await client.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM rooms WHERE id=$1 AND personal_agent_owner_id=$2`,[idea.acceptedRoomId,input.clientId]);
        return saved.rows[0] ? { idea,room:mapRoom(saved.rows[0]) } : null;
      }
      if (idea.status !== 'new' || idea.updatedAt !== input.expectedUpdatedAt) return null;
      const source = await this.personalIdeaSource(client,input.clientId,idea.source.kind,idea.source.id,true);
      if (!source || source.recordedAt !== idea.source.recordedAt) return null;
      if (input.room.creatorId !== input.clientId || input.room.personalAgentOwnerId !== input.clientId || input.message.clientId !== input.clientId || input.message.roomId !== input.room.id) return null;
      if(idea.input?.messageId){
        const handling=await client.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM rooms WHERE id IN(SELECT task.room_id FROM personal_agent_tasks task WHERE task.client_id=$1 AND task.kind=$2 AND task.input->>'messageId'=$3)
          AND COALESCE((SELECT status FROM room_agent_turns turn WHERE turn.room_id=rooms.id ORDER BY started_at DESC,id DESC LIMIT 1),'queued') NOT IN ('error','cancelled') ORDER BY created_at DESC LIMIT 1`,[input.clientId,idea.taskKind,idea.input.messageId]);
        if(handling.rows[0]){
          const room=mapRoom(handling.rows[0]);const saved=await client.query(`UPDATE personal_agent_ideas SET status='accepted',accepted_room_id=$2,updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1 RETURNING *`,[idea.id,room.id]);
          return {idea:mapPersonalAgentIdea(saved.rows[0]),room};
        }
      }
      const title = personalIdeaGoalTitle(idea.title);
      const goalId=`idea-goal-${idea.id}`;
      await client.query(`INSERT INTO personal_agent_goals(id,client_id,title,prompt,schedule,time,timezone,enabled,created_at,category) VALUES($1,$2,$3,$4,'manual','09:00','UTC',TRUE,$5,'Personal')`,[goalId,input.clientId,title,idea.reason,input.message.timestamp]);
      const room = await this.insertPersonalAgentRoom(client,{...input.room,name:title,personalAgentGoalId:goalId});
      await client.query(INSERT_MESSAGE_ROW_SQL,messageParams(input.message,0));
      await client.query(`INSERT INTO personal_agent_tasks(room_id,client_id,kind,prompt,input,created_at) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[room.id,input.clientId,idea.taskKind ?? 'plan',input.message.content,JSON.stringify(idea.input ?? {}),input.message.timestamp]);
      await client.query(`UPDATE personal_agent_goals SET last_run_room_id=$1,last_run_at=$2 WHERE client_id=$3 AND id=$4`,[room.id,input.message.timestamp,input.clientId,goalId]);
      const saved = await client.query(`UPDATE personal_agent_ideas SET status='accepted',accepted_room_id=$1,prompt=$2,updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$3 RETURNING *`,[room.id,input.message.content,idea.id]);
      return { idea:mapPersonalAgentIdea(saved.rows[0]),room };
    });
  }

  async getPersonalAgentProfile(clientId: string): Promise<PersonalAgentProfile | null> {
    const result = await this.pool.query('SELECT * FROM personal_agent_profiles WHERE client_id = $1', [clientId]);
    return result.rows[0] ? mapPersonalAgentProfile(result.rows[0]) : null;
  }

  async ensurePersonalAgentProfile(clientId: string): Promise<PersonalAgentProfile> {
    return this.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`personal-agent:${clientId}`]);
      const existing = await client.query('SELECT * FROM personal_agent_profiles WHERE client_id = $1 FOR UPDATE', [clientId]);
      if (existing.rows[0]?.main_room_id) return mapPersonalAgentProfile(existing.rows[0]);
      const now = new Date().toISOString();
      const room = await this.insertPersonalAgentRoom(client, {
        id: nanoid(), name: existing.rows[0]?.name || 'My Agent', description: '',
        creatorId: clientId, personalAgentOwnerId: clientId, personalAgentThreadKind: 'main', createdAt: now,
      });
      const result = await client.query(
        `INSERT INTO personal_agent_profiles (client_id, main_room_id) VALUES ($1, $2)
        ON CONFLICT (client_id) DO UPDATE SET main_room_id = EXCLUDED.main_room_id, updated_at = clock_timestamp()
        RETURNING *`, [clientId, room.id],
      );
      return mapPersonalAgentProfile(result.rows[0]);
    });
  }

  async updatePersonalAgentProfile(clientId: string, updates: Partial<Pick<PersonalAgentProfile, 'name' | 'avatar' | 'instructions' | 'memory' | 'showUpdates' | 'pushEnabled' | 'tone'>>, expectedUpdatedAt?: string): Promise<PersonalAgentProfile | null> {
    const result = await this.pool.query(
      `UPDATE personal_agent_profiles SET
        name = COALESCE($2, name), avatar = COALESCE($3, avatar),
        instructions = COALESCE($4, instructions), memory = COALESCE($5, memory),
        show_updates = COALESCE($7, show_updates), push_enabled = COALESCE($8, push_enabled), tone=COALESCE($9,tone),
        updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
      WHERE client_id = $1 AND ($6::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $6::timestamptz)
      RETURNING *`,
      [clientId, updates.name ?? null, updates.avatar ?? null, updates.instructions ?? null, updates.memory ?? null, expectedUpdatedAt ?? null, updates.showUpdates ?? null, updates.pushEnabled ?? null, updates.tone ?? null],
    );
    return result.rows[0] ? mapPersonalAgentProfile(result.rows[0]) : null;
  }

  async getPersonalAgentBrowserSession(clientId: string, roomId: string): Promise<PersonalAgentBrowserSession | null> {
    const found = await this.pool.query('SELECT * FROM personal_agent_browser_sessions WHERE client_id=$1 AND (room_id=$2 OR id=$2)', [clientId,roomId]);
    const row = found.rows[0];
    return row ? { id: row.id, clientId: row.client_id, roomId: row.room_id, url: row.url, title: row.title,
      encryptedState: row.encrypted_state || undefined,status:row.status,previewObjectKey:row.preview_object_key || undefined, updatedAt: toIsoString(row.updated_at) } : null;
  }

  async readPersonalAgentBrowserSessions(clientId: string): Promise<PersonalAgentBrowserSession[]> {
    const result = await this.pool.query(`
      SELECT s.id,s.client_id,s.room_id,s.url,s.title,s.status,s.preview_object_key,s.updated_at
      FROM personal_agent_browser_sessions s
      JOIN rooms room ON room.id=s.room_id
      WHERE s.client_id=$1 AND room.personal_agent_owner_id=$1 AND room.creator_id=$1
      ORDER BY room.personal_agent_thread_kind='main' DESC, room.last_activity_at DESC, room.created_at DESC`, [clientId]);
    return result.rows.map(mapPersonalAgentBrowserSummary);
  }

  async readPersonalAgentTaskBrowsers(clientId: string, roomId: string, turnId?: string): Promise<PersonalAgentBrowserSession[]> {
    const result = await this.pool.query(`
      SELECT s.id,s.client_id,s.room_id,s.url,s.title,s.status,s.preview_object_key,s.updated_at
      FROM (
        SELECT DISTINCT ON (o.browser_session_id) o.browser_session_id,o.created_at,o.id
        FROM personal_agent_browser_observations o
        JOIN rooms source ON source.id=o.room_id AND source.personal_agent_owner_id=$1 AND source.creator_id=$1
        WHERE o.client_id=$1 AND o.room_id=$2 AND ($3::text IS NULL OR o.turn_id=$3) AND o.browser_session_id IS NOT NULL
        ORDER BY o.browser_session_id,o.created_at DESC,o.id
      ) latest
      JOIN personal_agent_browser_sessions s ON s.id=latest.browser_session_id AND s.client_id=$1
      JOIN rooms target ON target.id=s.room_id AND target.personal_agent_owner_id=$1 AND target.creator_id=$1
      ORDER BY latest.created_at DESC,latest.id`, [clientId, roomId, turnId ?? null]);
    return result.rows.map(mapPersonalAgentBrowserSummary);
  }

  async savePersonalAgentBrowser(session: PersonalAgentBrowserSession, leaseTurnId: string, observation?: PersonalAgentBrowserObservation): Promise<boolean> {
    return this.transaction(async client => {
      const owned = await client.query(`SELECT room.id FROM rooms room
        JOIN code_agent_room_leases lease ON lease.room_id=room.id AND lease.turn_id=$3
        WHERE room.id=$1 AND room.personal_agent_owner_id=$2 AND room.creator_id=$2
          AND lease.expires_at>clock_timestamp() FOR UPDATE OF room`, [session.roomId,session.clientId,leaseTurnId]);
      if (!owned.rows[0]) return false;
      if (observation) {
        if (observation.clientId !== session.clientId) return false;
        const turn = await client.query(`SELECT turn.id FROM room_agent_turns turn JOIN rooms room ON room.id=turn.room_id JOIN code_agent_room_leases lease ON lease.room_id=turn.room_id AND lease.turn_id=turn.id WHERE turn.id=$1 AND turn.room_id=$2 AND turn.status='running' AND room.personal_agent_owner_id=$3 AND room.creator_id=$3 AND room.personal_agent_task_control IS NULL AND lease.expires_at>clock_timestamp()`,[observation.turnId,observation.roomId,session.clientId]);
        if (!turn.rows[0]) return false;
      }
      await client.query(`INSERT INTO personal_agent_browser_sessions (room_id,id,client_id,url,title,encrypted_state,status,preview_object_key,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()) ON CONFLICT (room_id) DO UPDATE SET
          id=EXCLUDED.id,url=EXCLUDED.url,title=EXCLUDED.title,encrypted_state=EXCLUDED.encrypted_state,status=EXCLUDED.status,preview_object_key=EXCLUDED.preview_object_key,updated_at=EXCLUDED.updated_at`,
        [session.roomId,session.id,session.clientId,session.url,session.title,session.encryptedState || null,session.status || 'active',session.previewObjectKey || null]);
      if (observation) await client.query(`INSERT INTO personal_agent_browser_observations (id,client_id,room_id,turn_id,url,title,object_key,browser_session_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [observation.id,observation.clientId,observation.roomId,observation.turnId,observation.url,observation.title,observation.objectKey,session.id]);
      return true;
    });
  }

  async readPersonalAgentBrowserObservations(clientId: string, options: { roomId?: string; turnId?: string; id?: string; limit?: number; offset?: number }): Promise<{ observations: PersonalAgentBrowserObservation[]; total: number }> {
    const where = `client_id=$1 AND ($2::text IS NULL OR room_id=$2) AND ($3::text IS NULL OR turn_id=$3) AND ($4::text IS NULL OR id=$4)`;
    const params = [clientId,options.roomId || null,options.turnId || null,options.id || null];
    const [rows, count] = await Promise.all([
      this.pool.query(`SELECT observation.*,session.room_id AS browser_room_id FROM (SELECT * FROM personal_agent_browser_observations WHERE ${where} ORDER BY created_at DESC,id LIMIT $5 OFFSET $6) observation LEFT JOIN personal_agent_browser_sessions session ON session.id=observation.browser_session_id ORDER BY observation.created_at DESC,observation.id`, [...params,options.limit ?? 50,options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total FROM personal_agent_browser_observations WHERE ${where}`, params),
    ]);
    return { observations: rows.rows.map(row => ({ id: row.id,clientId: row.client_id,roomId: row.room_id,turnId: row.turn_id,
      sessionId:row.browser_session_id || undefined,browserRoomId:row.browser_room_id || undefined,url: row.url,title: row.title,objectKey: row.object_key,createdAt: toIsoString(row.created_at) })),total: Number(count.rows[0].total) };
  }

  async readPersonalGoogleCredential(clientId: string): Promise<PersonalGoogleCredential | null> {
    const rows = await this.pool.query('SELECT * FROM personal_google_credentials WHERE client_id=$1',[clientId]);
    const row = rows.rows[0];
    return row ? {clientId: row.client_id,generation: row.generation,connectionId: row.connection_id,secret: row.secret} : null;
  }
  async rotatePersonalGoogleCredential(clientId: string, generation: string): Promise<PersonalGoogleCredential> {
    // Starting OAuth only supersedes earlier callbacks. The old connection still works.
    const rows = await this.pool.query(`INSERT INTO personal_google_credentials(client_id,generation)
      VALUES($1,$2) ON CONFLICT(client_id) DO UPDATE SET generation=$2 RETURNING *`,[clientId,generation]);
    const row = rows.rows[0];
    return {clientId,generation:row.generation,connectionId:row.connection_id,secret:row.secret};
  }
  async disconnectPersonalGoogleCredential(clientId: string, expectedConnectionId: string | null, generation: string): Promise<boolean> {
    return this.transaction(async client => {
      const changed = await client.query(`UPDATE personal_google_credentials SET generation=$3,connection_id=NULL,secret=NULL
        WHERE client_id=$1 AND connection_id IS NOT DISTINCT FROM $2::text`, [clientId,expectedConnectionId,generation]);
      if (!changed.rowCount) return false;
      await this.closeInactiveGoogleReviews(client, clientId);
      return true;
    });
  }
  async savePersonalGoogleCredential(value: PersonalGoogleCredential, expectedGeneration: string): Promise<boolean> {
    return this.transaction(async client => {
      const changed = await client.query(`UPDATE personal_google_credentials SET generation=$3,connection_id=$4,secret=$5::jsonb
        WHERE client_id=$1 AND generation=$2`,[value.clientId,expectedGeneration,value.generation,value.connectionId,JSON.stringify(value.secret)]);
      if (!changed.rowCount) return false;
      await this.closeInactiveGoogleReviews(client, value.clientId);
      return true;
    });
  }
  // Credential writes must finish all linked reviews before committing. The
  // scheduler also recovers older disconnected tasks during its expiry sweep.
  private async closeInactiveGoogleReviews(db: PostgresQueryable, clientId?: string) {
    await db.query(`WITH stale AS (
        SELECT action.client_id, action.id, state.disconnected
        FROM personal_google_records action
        LEFT JOIN personal_google_credentials credential ON credential.client_id=action.client_id
        CROSS JOIN LATERAL (SELECT action.connection_id IS NOT NULL
          AND action.connection_id IS DISTINCT FROM credential.connection_id
          AND action.data->>'sourceRoomId' IS NOT NULL AND action.data->>'sourceTurnId' IS NOT NULL AS disconnected) state
        WHERE action.kind='action' AND action.data->>'status'='awaiting_review'
          AND ($1::text IS NULL OR action.client_id=$1)
          AND (state.disconnected OR ($1 IS NULL AND (action.data->>'expiresAt')::timestamptz <= statement_timestamp()))
        ORDER BY action.client_id, action.data->>'sourceRoomId', action.id FOR UPDATE OF action ${clientId === undefined ? 'SKIP LOCKED' : ''}
      )
      UPDATE personal_google_records action SET data = action.data || CASE WHEN stale.disconnected
        THEN '{"status":"failed","error":"Google connection changed. No action was sent or executed. Prepare a new action."}'::jsonb
        ELSE '{"status":"expired"}'::jsonb END,
        updated_at=GREATEST(clock_timestamp(),date_trunc('milliseconds',action.updated_at)+INTERVAL '1 millisecond')
      FROM stale WHERE action.client_id=stale.client_id AND action.kind='action' AND action.id=stale.id`, [clientId ?? null]);
  }
  async refreshPersonalGoogleCredential(clientId: string, connectionId: string, secret: NonNullable<PersonalGoogleCredential['secret']>): Promise<boolean> {
    const rows = await this.pool.query('UPDATE personal_google_credentials SET secret=$3::jsonb WHERE client_id=$1 AND connection_id=$2',[clientId,connectionId,JSON.stringify(secret)]);
    return rows.rowCount === 1;
  }
  async savePersonalGoogleOAuthState(state: PersonalGoogleOAuthState): Promise<void> {
    await this.pool.query('DELETE FROM personal_google_oauth_states WHERE expires_at < clock_timestamp()');
    await this.pool.query(`INSERT INTO personal_google_oauth_states(id,client_id,generation,verifier,scopes,expires_at)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[state.id,state.clientId,state.generation,state.verifier,JSON.stringify(state.scopes),new Date(state.expiresAt).toISOString()]);
  }
  async takePersonalGoogleOAuthState(id: string): Promise<PersonalGoogleOAuthState | null> {
    const rows = await this.pool.query('DELETE FROM personal_google_oauth_states WHERE id=$1 RETURNING *',[id]);
    const row = rows.rows[0];
    return row ? {id:row.id,clientId:row.client_id,generation:row.generation,verifier:row.verifier,scopes:row.scopes,expiresAt:new Date(row.expires_at).getTime()} : null;
  }
  private mapPersonalGoogleRecord(row: any): PersonalGoogleRecord {
    return {clientId:row.client_id,kind:row.kind,id:row.id,data:row.data,connectionId:row.connection_id ?? undefined,updatedAt:new Date(row.updated_at).toISOString()};
  }
  async readPersonalGoogleRecords(clientId: string, kind: PersonalGoogleRecord['kind'], id?: string): Promise<PersonalGoogleRecord[]> {
    const rows = await this.pool.query(`SELECT * FROM personal_google_records action WHERE client_id=$1 AND kind=$2
      AND ($3::text IS NULL OR id=$3)
      ${kind === 'action' && id === undefined ? `AND ${VISIBLE_GOOGLE_ACTION}` : ''}
      ORDER BY updated_at DESC,id LIMIT 500`,[clientId,kind,id ?? null]);
    return rows.rows.map(row => this.mapPersonalGoogleRecord(row));
  }
  async readPersonalAgentTaskReviews(clientId: string, roomId: string): Promise<PersonalGoogleRecord[]> {
    // Keep the entire current turn, plus a bounded history from this room only.
    const result = await this.pool.query(`WITH scoped AS (
        SELECT *, data->>'sourceTurnId' = (SELECT id FROM room_agent_turns WHERE room_id = $2
          ORDER BY started_at DESC, id DESC LIMIT 1) AS current_turn
        FROM personal_google_records WHERE client_id = $1 AND kind = 'action' AND data->>'sourceRoomId' = $2
      )
      SELECT * FROM scoped WHERE current_turn
      UNION ALL
      (SELECT * FROM scoped WHERE current_turn IS NOT TRUE ORDER BY updated_at DESC, id LIMIT 100)
      ORDER BY updated_at DESC, id`, [clientId, roomId]);
    return result.rows.map(row => this.mapPersonalGoogleRecord(row));
  }

  async readPersonalAgentReview(clientId: string, id: string, onlyActive = false): Promise<PersonalGoogleRecord | null> {
    const result = await this.pool.query(`SELECT action.* FROM personal_google_records action
      WHERE action.client_id = $1 AND action.kind = 'action' AND action.id = $2
        AND ((NOT $3::boolean AND action.data->>'status' <> 'awaiting_review' AND ${VISIBLE_GOOGLE_ACTION})
          OR (${ACTIVE_PERSONAL_REVIEW}))`, [clientId, id, onlyActive]);
    return result.rows[0] ? this.mapPersonalGoogleRecord(result.rows[0]) : null;
  }

  async readPersonalAgentPending(clientId: string, options: { limit: number; offset: number }) {
    // Count and page one snapshot, including when the last item on a page
    // was handled on another device. Never select the draft or input fields.
    // Open rooms before inputs, matching task writers and test resets.
    const result = await this.pool.query(`WITH pending AS (
        SELECT 'input' AS kind, input.id, input.room_id, left(input.question, 120) AS title, input.created_at
        FROM rooms room
        JOIN personal_agent_input_requests input ON input.room_id = room.id
        JOIN LATERAL (
          SELECT id, status FROM room_agent_turns WHERE room_id = room.id ORDER BY started_at DESC, id DESC LIMIT 1
        ) latest ON TRUE
        WHERE input.client_id = $1 AND input.answered_at IS NULL
          AND room.personal_agent_owner_id = $1 AND room.creator_id = $1 AND room.personal_agent_task_control IS NULL
          AND latest.id = input.turn_id
          AND (latest.status IN ('running', 'complete') OR (latest.status = 'cancelled' AND room.personal_agent_resumed_turn_id = latest.id))
        UNION ALL
        SELECT 'review', action.id, action.data->>'sourceRoomId', left(action.data->>'title', 120),
          (action.data->>'createdAt')::timestamptz
        FROM personal_google_records action
        WHERE action.client_id = $1 AND action.kind = 'action' AND action.data->>'status' = 'awaiting_review'
          AND ${ACTIVE_PERSONAL_REVIEW}
      )
      SELECT totals.total, page.* FROM (SELECT count(*) AS total FROM pending) totals
      LEFT JOIN (SELECT * FROM pending ORDER BY created_at DESC, kind, id LIMIT $2 OFFSET $3) page ON TRUE
      ORDER BY page.created_at DESC, page.kind, page.id`, [clientId, options.limit, options.offset]);
    const items: PersonalAgentPendingItem[] = result.rows.filter(row => row.id != null).map(row => ({
      kind: row.kind, id: row.id, ...(row.room_id ? { roomId: row.room_id } : {}),
      title: (row.title || '').split(/[\r\n]/, 1)[0].replace(/https?:\/\/\S+/gi, '').trim(),
      createdAt: toIsoString(row.created_at),
    }));
    return { items, total: Number(result.rows[0].total) };
  }

  async savePersonalGoogleRecord(value: PersonalGoogleRecord, expectedUpdatedAt?: string, source?: {roomId:string;turnId:string}): Promise<PersonalGoogleRecord | null> {
    // Calendar and attachment reads can outlive a connection or a task. Lock
    // room, credential, then review in that order. Receipts keep their old connection.
    if (source || (!expectedUpdatedAt && value.kind === 'action' && value.connectionId && value.data.status === 'awaiting_review')) return this.transaction(async client => {
      if (source) {
        const {room, latest} = await this.lockPersonalAgentRound(client, value.clientId, source.roomId);
        if (!room || room.personal_agent_task_control || latest?.id !== source.turnId || latest.status !== 'running') return null;
      }
      const active = await client.query(`SELECT 1 FROM personal_google_credentials WHERE client_id=$1 AND connection_id=$2 FOR SHARE`,
        [value.clientId, value.connectionId]);
      if (!active.rowCount) return null;
      const saved = await client.query(`INSERT INTO personal_google_records(client_id, kind, id, data, connection_id)
        SELECT $1, 'action', $2, $3::jsonb, $4 ${source ? `FROM code_agent_room_leases
        WHERE room_id=$5 AND turn_id=$6 AND expires_at>clock_timestamp() FOR SHARE` : ''} RETURNING *`,
        [value.clientId, value.id, JSON.stringify(value.data), value.connectionId, ...(source ? [source.roomId, source.turnId] : [])]);
      return saved.rows[0] ? this.mapPersonalGoogleRecord(saved.rows[0]) : null;
    });
    // A delayed Google read must not replace a newer grant's cache. Hold the
    // credential only for this statement, after any provider requests finish.
    const currentGrant = value.kind === 'mail' || value.kind === 'event'
      ? 'EXISTS (SELECT 1 FROM personal_google_credentials WHERE client_id=$1 AND connection_id=$5 FOR SHARE)'
      : 'TRUE';
    const rows = expectedUpdatedAt
      ? await this.pool.query(`UPDATE personal_google_records SET
          data=CASE WHEN kind='action' AND data ? 'taskOutcomeRecorded'
            THEN $4::jsonb || '{"taskOutcomeRecorded":true}'::jsonb ELSE $4::jsonb END,
          connection_id=$5,updated_at=GREATEST(clock_timestamp(),date_trunc('milliseconds',personal_google_records.updated_at)+INTERVAL '1 millisecond')
          WHERE client_id=$1 AND kind=$2 AND id=$3 AND date_trunc('milliseconds',updated_at)=$6::timestamptz AND ${currentGrant} RETURNING *`,
          [value.clientId,value.kind,value.id,JSON.stringify(value.data),value.connectionId ?? null,expectedUpdatedAt])
      : await this.pool.query(`INSERT INTO personal_google_records(client_id,kind,id,data,connection_id)
          SELECT $1,$2,$3,$4::jsonb,$5 WHERE ${currentGrant}
          ON CONFLICT(client_id,kind,id) DO UPDATE SET data=EXCLUDED.data,connection_id=EXCLUDED.connection_id,updated_at=GREATEST(clock_timestamp(),date_trunc('milliseconds',personal_google_records.updated_at)+INTERVAL '1 millisecond') RETURNING *`,
          [value.clientId,value.kind,value.id,JSON.stringify(value.data),value.connectionId ?? null]);
    return rows.rows[0] ? this.mapPersonalGoogleRecord(rows.rows[0]) : null;
  }
  async claimPersonalGoogleAction(clientId: string, id: string, expectedUpdatedAt: string, status: string): Promise<PersonalGoogleRecord | null> {
    return this.transaction(async client => {
      if (status === 'executing') {
        // Obtain a fresh snapshot for ACTIVE_PERSONAL_REVIEW after waiting on
        // a task control or a concurrent credential replacement.
        await client.query(`SELECT 1 FROM rooms room JOIN personal_google_records action
          ON room.id=action.data->>'sourceRoomId' AND room.personal_agent_owner_id=action.client_id
          WHERE action.client_id=$1 AND action.kind='action' AND action.id=$2 FOR SHARE OF room`, [clientId,id]);
      }
      await client.query('SELECT 1 FROM personal_google_credentials WHERE client_id=$1 FOR SHARE', [clientId]);
      const rows = await client.query(`UPDATE personal_google_records AS action SET data=jsonb_set(data,'{status}',to_jsonb($4::text)),updated_at=GREATEST(clock_timestamp(),date_trunc('milliseconds',action.updated_at)+INTERVAL '1 millisecond')
        WHERE client_id=$1 AND kind='action' AND id=$2 AND date_trunc('milliseconds',updated_at)=$3::timestamptz AND data->>'status'='awaiting_review'
          AND CASE WHEN $4='executing' THEN (${ACTIVE_PERSONAL_REVIEW}) ELSE ${VISIBLE_GOOGLE_ACTION} END
        RETURNING *`,[clientId,id,expectedUpdatedAt,status]);
      return rows.rows[0] ? this.mapPersonalGoogleRecord(rows.rows[0]) : null;
    });
  }

  async savePersonalAgentInputRequest(input: PersonalAgentInputRequest): Promise<PersonalAgentInputRequest | null> {
    const saved=await this.pool.query(`WITH saved AS (INSERT INTO personal_agent_input_requests (id,client_id,room_id,turn_id,question,fields,file_id)
      SELECT $1,$2,$3,$4,$5,$6::jsonb,$7 FROM rooms room
      JOIN room_agent_turns turn ON turn.room_id=room.id AND turn.id=$4
      JOIN code_agent_room_leases lease ON lease.room_id=room.id AND lease.turn_id=turn.id
      WHERE room.id=$3 AND room.creator_id=$2 AND room.personal_agent_owner_id=$2 AND room.personal_agent_task_control IS NULL AND turn.status='running'
        AND lease.expires_at>clock_timestamp()
        AND ($7::text IS NULL OR EXISTS(SELECT 1 FROM personal_agent_files WHERE id=$7 AND client_id=$2))
      RETURNING *), linked AS (INSERT INTO personal_agent_task_files(room_id,file_id,turn_id) SELECT room_id,file_id,turn_id FROM saved WHERE file_id IS NOT NULL ON CONFLICT(room_id,file_id) DO UPDATE SET turn_id=EXCLUDED.turn_id RETURNING file_id) SELECT * FROM saved`,[input.id,input.clientId,input.roomId,input.turnId,input.question,JSON.stringify(input.fields),input.fileId || null]);
    return saved.rows[0] ? this.mapPersonalAgentInputRequest(saved.rows[0]) : null;
  }
  private mapPersonalAgentInputRequest(row: any): PersonalAgentInputRequest {
    return { id:row.id,clientId:row.client_id,roomId:row.room_id,turnId:row.turn_id,question:row.question,fields:row.fields,
      fileId:row.file_id || undefined,answer:row.answer || undefined,createdAt:toIsoString(row.created_at),answeredAt:row.answered_at ? toIsoString(row.answered_at) : undefined };
  }
  async readPersonalAgentInputRequest(clientId: string,roomId: string,id: string): Promise<PersonalAgentInputRequest|null> {
    const result=await this.pool.query('SELECT * FROM personal_agent_input_requests WHERE client_id=$1 AND room_id=$2 AND id=$3',[clientId,roomId,id]);
    return result.rows[0] ? this.mapPersonalAgentInputRequest(result.rows[0]) : null;
  }
  async readPersonalAgentInputRequests(clientId: string, roomId: string): Promise<PersonalAgentRoundInput[]> {
    // Count before the mixed window, where unanswered inputs can displace every saved answer.
    const rows = await this.pool.query(`SELECT * FROM (
      SELECT *, count(*) FILTER (WHERE answered_at IS NOT NULL AND answer IS NOT NULL) OVER () AS saved_answer_count
      FROM personal_agent_input_requests WHERE client_id = $1 AND room_id = $2
      ORDER BY (turn_id = (SELECT id FROM room_agent_turns WHERE room_id = $2 ORDER BY started_at DESC, id DESC LIMIT 1)
        AND (answered_at IS NULL OR continuation_pending)) DESC, (answered_at IS NULL) DESC, created_at DESC, id DESC LIMIT 100
    ) recent ORDER BY answered_at DESC NULLS FIRST, CASE WHEN answered_at IS NOT NULL THEN id END DESC,
        created_at, id`, [clientId, roomId]);
    return rows.rows.map(row => ({ ...this.mapPersonalAgentInputRequest(row), continuationPending: row.continuation_pending,
      savedAnswerCount: Number(row.saved_answer_count) }));
  }

  async readPersonalAgentAnswers(clientId: string, roomId: string, beforeAnswerId?: string) {
    const limit = 20;
    // Keep the cursor at database precision. An invalid anchor yields no rows,
    // while an exhausted page still yields its total through the left join.
    const {rows} = await this.pool.query(`WITH saved AS NOT MATERIALIZED (
        SELECT id, question, answer, answered_at FROM personal_agent_input_requests
        WHERE client_id = $1 AND room_id = $2 AND answered_at IS NOT NULL AND answer IS NOT NULL
      )
      SELECT page.*, (SELECT count(*) FROM saved) AS total FROM (
        SELECT id, answered_at FROM saved WHERE id = $3
        UNION ALL SELECT NULL, NULL WHERE $3::text IS NULL
      ) anchor
      LEFT JOIN saved page ON anchor.id IS NULL OR (page.answered_at, page.id) < (anchor.answered_at, anchor.id)
      ORDER BY page.answered_at DESC, page.id DESC LIMIT $4`, [clientId, roomId, beforeAnswerId ?? null, limit + 1]);
    if (!rows.length) return null;
    const answers = rows[0].id ? rows.slice(0, limit).map(row => ({
      id:row.id, question:row.question, answer:row.answer, answeredAt:toIsoString(row.answered_at),
    })) : [];
    return {answers, total:Number(rows[0].total), hasMore:rows.length > limit};
  }

  async answerPersonalAgentInputRequest(clientId: string, id: string, answer: NonNullable<PersonalAgentInputRequest['answer']>, continuation: Message) {
    if (continuation.clientId !== clientId || continuation.codeAgentQueuedInput?.state !== 'queued') throw new Error('Invalid task continuation');
    const { roomId } = continuation;
    return this.transaction(async client => {
      const { room, latest } = await this.lockPersonalAgentRound(client, clientId, roomId);
      if (!room) return null;
      const existing = await client.query(`SELECT * FROM personal_agent_input_requests
        WHERE id = $1 AND client_id = $2 AND room_id = $3 FOR UPDATE`, [id, clientId, roomId]);
      const input = existing.rows[0];
      if (!input) return null;
      // A concurrent answer may already have started the next turn. Return its receipt before checking eligibility.
      if (input.answered_at) return { request: this.mapPersonalAgentInputRequest(input), outcome: null, changed: false };
      if (room.personal_agent_task_control) {
        throw new PersonalAgentTaskControlError('Resume the task before continuing. Cancelled tasks cannot continue.');
      }
      if (!latest || latest.id !== input.turn_id) return null;
      if (latest.status === 'cancelled') {
        if (room.personal_agent_resumed_turn_id !== latest.id) throw new PersonalAgentTaskControlError('Cancelled tasks cannot continue');
      } else if (latest.status !== 'running' && latest.status !== 'complete') return null;

      const saved = await client.query(`UPDATE personal_agent_input_requests
        SET answer = $2::jsonb, answered_at = clock_timestamp(), continuation_pending = TRUE
        WHERE id = $1 RETURNING *`, [id, JSON.stringify(answer)]);
      const outcome = latest.status === 'running' ? null
        : await this.finishPersonalAgentRound(client, room, latest.id, continuation);
      return { request: this.mapPersonalAgentInputRequest(saved.rows[0]), outcome, changed: true };
    });
  }

  async resolvePersonalGoogleAttachment(source: PersonalGoogleAttachment, candidate?: PersonalAgentFile): Promise<PersonalAgentFile | 'missing' | null> {
    const { clientId, connectionId, reference, claim } = source;
    const legacy = !reference.includes(':');
    let adopting = false;
    try {
      return await this.transaction(async client => {
        if (claim) {
          const { room, latest } = await this.lockPersonalAgentRound(client, clientId, claim.roomId);
          if (!room || room.personal_agent_task_control || latest?.id !== claim.turnId || latest.status !== 'running') return null;
        }
        // Serialize only the database work. The following statement gets a fresh
        // snapshot after waiting for another importer or a grant replacement.
        const grant = await client.query(`SELECT 1 FROM personal_google_credentials
          WHERE client_id=$1 AND connection_id=$2 FOR UPDATE`, [clientId, connectionId]);
        if (!grant.rowCount) return null;
        if (claim && !(await client.query(`SELECT 1 FROM code_agent_room_leases
          WHERE room_id=$1 AND turn_id=$2 AND expires_at>clock_timestamp() FOR SHARE`, [claim.roomId, claim.turnId])).rowCount) return null;
        const mapped = await client.query(`SELECT file.* FROM personal_google_records attachment
          JOIN personal_agent_files file ON file.client_id=attachment.client_id AND file.id=attachment.data->>'fileId'
          WHERE attachment.client_id=$1 AND attachment.connection_id=$2 AND attachment.kind='attachment'
            AND ${legacy ? 'file.id' : 'attachment.id'}=$3 LIMIT 1`, [clientId, connectionId, reference]);
        if (mapped.rows.length) {
          const file = this.mapPersonalAgentFile(mapped.rows[0]);
          if (claim && !await this.linkPersonalAgentTaskFile(clientId, file.id, claim, client)) return null;
          return file;
        }
        if (!candidate) return 'missing';
        if (legacy || candidate.clientId !== clientId) return null;
        const saved = await this.savePersonalAgentFile(candidate, claim, client);
        if (!saved) return null;
        await client.query(`INSERT INTO personal_google_records(client_id,kind,id,connection_id,data)
          VALUES($1,'attachment',$2,$3,jsonb_build_object('fileId',$4::text))
          ON CONFLICT(client_id,kind,id) DO UPDATE SET connection_id=EXCLUDED.connection_id,
            data=EXCLUDED.data, updated_at=clock_timestamp()`, [clientId, reference, connectionId, saved.id]);
        adopting = true;
        return saved;
      });
    } catch (error) {
      // Once COMMIT may have been sent, losing its acknowledgement does not
      // establish a rollback. Keep the object until the outcome is known.
      if (candidate && !adopting) throw new PersonalGoogleAttachmentRollback(error);
      throw error;
    }
  }

  async savePersonalAgentFile(file: PersonalAgentFile, claim?: { roomId: string; turnId: string }, db: PostgresQueryable = this.pool): Promise<PersonalAgentFile | null> {
    const result = await db.query(`WITH saved AS (INSERT INTO personal_agent_files
      (id,client_id,name,byte_size,page_count,fields,object_key,source,parent_id)
      SELECT $1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9
      WHERE ($9::text IS NULL OR EXISTS(SELECT 1 FROM personal_agent_files WHERE id=$9 AND client_id=$2))
        AND ($10::text IS NULL OR EXISTS (
          SELECT 1 FROM rooms room JOIN room_agent_turns turn ON turn.room_id=room.id AND turn.id=$11
          JOIN code_agent_room_leases lease ON lease.room_id=room.id AND lease.turn_id=turn.id
          WHERE room.id=$10 AND room.creator_id=$2 AND room.personal_agent_owner_id=$2
            AND room.personal_agent_task_control IS NULL AND turn.status='running' AND lease.expires_at>clock_timestamp()
        )) RETURNING *), linked AS (INSERT INTO personal_agent_task_files(room_id,file_id,turn_id) SELECT $10,id,$11 FROM saved WHERE $10::text IS NOT NULL RETURNING file_id) SELECT * FROM saved`, [file.id,file.clientId,file.name,file.byteSize,file.pageCount,JSON.stringify(file.fields),file.objectKey,file.source,file.parentId || null,claim?.roomId || null,claim?.turnId || null]);
    return result.rows[0] ? this.mapPersonalAgentFile(result.rows[0]) : null;
  }

  private mapPersonalAgentFile(row: any): PersonalAgentFile {
    return { id: row.id,clientId: row.client_id,name: row.name,byteSize: Number(row.byte_size),pageCount: Number(row.page_count),
      fields: row.fields,objectKey: row.object_key,source: row.source,parentId: row.parent_id || undefined,createdAt: toIsoString(row.created_at) };
  }

  async linkPersonalAgentTaskFile(clientId:string,fileId:string,claim:{roomId:string;turnId:string},db:PostgresQueryable = this.pool):Promise<boolean>{
    const saved=await db.query(`INSERT INTO personal_agent_task_files(room_id,file_id,turn_id)
      SELECT room.id,file.id,turn.id FROM rooms room
      JOIN room_agent_turns turn ON turn.room_id=room.id AND turn.id=$4
      JOIN code_agent_room_leases lease ON lease.room_id=room.id AND lease.turn_id=turn.id
      JOIN personal_agent_files file ON file.id=$2 AND file.client_id=$1
      WHERE room.id=$3 AND room.creator_id=$1 AND room.personal_agent_owner_id=$1
        AND room.personal_agent_task_control IS NULL AND turn.status='running' AND lease.expires_at>clock_timestamp()
      ON CONFLICT(room_id,file_id) DO UPDATE SET turn_id=EXCLUDED.turn_id RETURNING file_id`,[clientId,fileId,claim.roomId,claim.turnId]);
    return saved.rowCount===1;
  }

  async readPersonalAgentFiles(clientId: string, options: { id?: string; roomId?:string; limit?: number; offset?: number } = {}): Promise<{ files: PersonalAgentFile[]; total: number }> {
    const params = [clientId,options.id || null,options.roomId || null];
    const where = 'client_id=$1 AND ($2::text IS NULL OR id=$2) AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM personal_agent_task_files linked WHERE linked.file_id=personal_agent_files.id AND linked.room_id=$3))';
    const [rows,count] = await Promise.all([
      this.pool.query(`SELECT * FROM personal_agent_files WHERE ${where} ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`, [...params,options.limit ?? 50,options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total FROM personal_agent_files WHERE ${where}`, params),
    ]);
    return { files: rows.rows.map(row => this.mapPersonalAgentFile(row)),total: Number(count.rows[0].total) };
  }

  async savePersonalAgentResult(result: PersonalAgentResult): Promise<PersonalAgentResult | null> {
    const saved = await this.pool.query(`INSERT INTO personal_agent_results
      (id,client_id,room_id,turn_id,kind,title,summary,filename,mime_type,byte_size,object_key,data)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb FROM rooms room
      JOIN room_agent_turns turn ON turn.room_id = room.id AND turn.id = $4
      JOIN code_agent_room_leases lease ON lease.room_id = room.id AND lease.turn_id = turn.id
      WHERE room.id = $3 AND room.personal_agent_owner_id = $2 AND room.creator_id = $2
        AND room.personal_agent_task_control IS NULL AND turn.status = 'running' AND lease.expires_at > clock_timestamp()
      RETURNING *`, [result.id,result.clientId,result.roomId,result.turnId,result.kind,result.title,result.summary,result.filename,result.mimeType,result.byteSize,result.objectKey,result.data ? JSON.stringify(result.data) : null]);
    return saved.rows[0] ? this.mapPersonalAgentResult(saved.rows[0]) : null;
  }

  private mapPersonalAgentResult(row: any): PersonalAgentResult {
    return { id: row.id, clientId: row.client_id, roomId: row.room_id, turnId: row.turn_id,
      kind: row.kind, ...(row.data ? { data: row.data } : {}), title: row.title, summary: row.summary, filename: row.filename, mimeType: row.mime_type,
      byteSize: Number(row.byte_size), objectKey: row.object_key, createdAt: toIsoString(row.created_at) };
  }

  async readPersonalAgentResultPage(clientId: string, { roomId, limit, beforeId, afterId }: PersonalAgentResultPageOptions) {
    // Compare the stored timestamps directly to retain sub-millisecond precision.
    // A missing anchor has no row. A valid but exhausted page has one null match.
    const order = afterId ? 'ASC' : 'DESC';
    const { rows } = await this.pool.query(`
      SELECT r.* FROM (
        SELECT created_at, id FROM personal_agent_results WHERE client_id = $1 AND room_id = $2 AND id = $3
        UNION ALL SELECT NULL, NULL WHERE $3::text IS NULL
      ) anchor
      LEFT JOIN personal_agent_results r ON r.client_id = $1 AND r.room_id = $2
        AND (anchor.id IS NULL OR (r.created_at, r.id) ${afterId ? '>' : '<'} (anchor.created_at, anchor.id))
      ORDER BY r.created_at ${order}, r.id ${order}
      LIMIT $4`, [clientId, roomId, beforeId ?? afterId ?? null, limit + 1]);
    if (!rows.length) return null;
    const results = rows[0].id ? rows.slice(0, limit).map(row => this.mapPersonalAgentResult(row)) : [];
    return { results: afterId ? results.reverse() : results, hasMore: rows.length > limit };
  }

  async readPersonalAgentResults(clientId: string, options: { id?: string; roomId?: string; turnId?: string; limit?: number; offset?: number } = {}): Promise<{ results: PersonalAgentResult[]; total: number }> {
    const where = `client_id = $1 AND ($2::text IS NULL OR id = $2) AND ($3::text IS NULL OR room_id = $3) AND ($4::text IS NULL OR turn_id = $4)`;
    const params = [clientId, options.id || null, options.roomId || null, options.turnId || null];
    const [rows, count] = await Promise.all([
      this.pool.query(`SELECT * FROM personal_agent_results WHERE ${where} ORDER BY created_at, id LIMIT $5 OFFSET $6`, [...params, options.limit ?? 50, options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total FROM personal_agent_results WHERE ${where}`, params),
    ]);
    return { results: rows.rows.map(row => this.mapPersonalAgentResult(row)), total: Number(count.rows[0].total) };
  }

  async readPersonalAgentMemories(clientId: string, options: { id?: string; query?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<{ memories: PersonalAgentMemory[]; total: number }> {
    const terms = (options.query || '').trim().split(/\s+/).filter(Boolean).slice(0, 12);
    const patterns = terms.map(term => `%${term.replace(/[\\%_]/g, '\\$&')}%`);
    const where = `client_id = $1 AND ($2::text IS NULL OR kind = $2) AND ($4::text IS NULL OR id = $4)
      AND (cardinality($3::text[]) = 0 OR (title || ' ' || content) ILIKE ANY($3::text[]))`;
    const [result, count] = await Promise.all([
      this.pool.query(`SELECT * FROM personal_agent_memories WHERE ${where} ORDER BY updated_at DESC, id
        LIMIT $5 OFFSET $6`, [clientId, options.kind || null, patterns, options.id || null, options.limit ?? 50, options.offset ?? 0]),
      this.pool.query(`SELECT count(*) AS total FROM personal_agent_memories WHERE ${where}`, [clientId, options.kind || null, patterns, options.id || null]),
    ]);
    return { memories: result.rows.map(mapPersonalAgentMemory), total: Number(count.rows[0].total) };
  }

  async savePersonalAgentMemory(memory: PersonalAgentMemory, expectedUpdatedAt?: string): Promise<PersonalAgentMemory | null> {
    return this.transaction(async client => {
      // Serialize memory organization for this owner without changing another account's notes.
      await client.query('SELECT client_id FROM personal_agent_profiles WHERE client_id = $1 FOR UPDATE', [memory.clientId]);
      const current = await client.query('SELECT * FROM personal_agent_memories WHERE client_id = $1 AND id = $2 FOR UPDATE', [memory.clientId, memory.id]);
      if (expectedUpdatedAt && (!current.rows[0] || toIsoString(current.rows[0].updated_at) !== expectedUpdatedAt)) return null;
      return this.writePersonalAgentMemory(client, memory, current.rows.map(mapPersonalAgentMemory), expectedUpdatedAt);
    });
  }

  async mergePersonalAgentMemories(memory: PersonalAgentMemory, entries: { id: string; updatedAt: string }[]): Promise<PersonalAgentMemory | null> {
    return this.transaction(async client => {
      await client.query('SELECT client_id FROM personal_agent_profiles WHERE client_id = $1 FOR UPDATE', [memory.clientId]);
      const selected = await client.query('SELECT * FROM personal_agent_memories WHERE client_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR UPDATE', [memory.clientId, entries.map(entry => entry.id)]);
      const notes = selected.rows.map(mapPersonalAgentMemory);
      if (notes.length !== entries.length || !notes.some(note => note.id === memory.id)
        || notes.some(note => note.updatedAt !== entries.find(entry => entry.id === note.id)?.updatedAt)) return null;
      if (notes.some(note => note.kind !== memory.kind)) throw new RangeError('Merge memories of the same kind');
      const updated = await this.writePersonalAgentMemory(client, memory, notes, entries.find(entry => entry.id === memory.id)!.updatedAt);
      if (!updated) return null;
      const removedIds = entries.filter(entry => entry.id !== memory.id).map(entry => entry.id);
      await client.query('UPDATE rooms SET personal_agent_memory_id = $1 WHERE personal_agent_owner_id = $2 AND personal_agent_memory_id = ANY($3::text[])', [memory.id, memory.clientId, removedIds]);
      await client.query('DELETE FROM personal_agent_memories WHERE client_id = $1 AND id = ANY($2::text[])', [memory.clientId, removedIds]);
      return updated;
    });
  }

  private async writePersonalAgentMemory(client: PostgresClient, memory: PersonalAgentMemory, previous: PersonalAgentMemory[], expectedUpdatedAt?: string): Promise<PersonalAgentMemory | null> {
    const duplicate = await client.query(`SELECT * FROM personal_agent_memories WHERE client_id = $1 AND kind = $2 AND NOT (id = ANY($4::text[]))
      AND lower(regexp_replace(normalize(btrim(title), NFKC), '[[:space:]]+', ' ', 'g'))
        = lower(regexp_replace(normalize(btrim($3::text), NFKC), '[[:space:]]+', ' ', 'g')) LIMIT 1`,
      [memory.clientId, memory.kind, memory.title, previous.map(note => note.id)]);
    if (duplicate.rows[0]) throw new PersonalAgentMemoryConflictError('A memory with this title already exists. Read and update it or explicitly merge the related notes.', mapPersonalAgentMemory(duplicate.rows[0]));
    const source = { label: memory.source, ...(memory.sourceRoomId ? { roomId: memory.sourceRoomId } : {}),
      ...(memory.sourceTurnId ? { turnId: memory.sourceTurnId } : {}), recordedAt: new Date().toISOString() };
    const provenance = [...new Map([...previous.flatMap(note => note.provenance || []), source]
      .map(item => [JSON.stringify([item.label, item.roomId, item.turnId, item.recordedAt]), item])).values()];
    const values = [memory.id, memory.clientId, memory.kind, memory.title, memory.content, memory.source,
      memory.sourceRoomId ?? null, memory.sourceTurnId ?? null, JSON.stringify(provenance)];
    const result = expectedUpdatedAt
      ? await client.query(`UPDATE personal_agent_memories SET kind = $3, title = $4, content = $5,
          source = $6, source_room_id = $7, source_turn_id = $8, provenance = $9::jsonb,
          updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
        WHERE id = $1 AND client_id = $2 AND date_trunc('milliseconds', updated_at) = $10::timestamptz RETURNING *`, [...values, expectedUpdatedAt])
      : await client.query(`INSERT INTO personal_agent_memories
          (id, client_id, kind, title, content, source, source_room_id, source_turn_id, provenance)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING *`, values);
    return result.rows[0] ? mapPersonalAgentMemory(result.rows[0]) : null;
  }

  async deletePersonalAgentMemory(clientId: string, id: string, expectedUpdatedAt: string): Promise<boolean> {
    const result = await this.pool.query(`DELETE FROM personal_agent_memories WHERE client_id = $1 AND id = $2
      AND date_trunc('milliseconds', updated_at) = $3::timestamptz`, [clientId, id, expectedUpdatedAt]);
    return (result.rowCount || 0) > 0;
  }

  async readPersonalAgentRooms(clientId: string): Promise<Room[]> {
    const result = await this.pool.query<RoomRow & { last_turn_failed: boolean | null }>(
      `SELECT ${ROOM_COLUMNS.split(', ').map(column=>`room.${column}`).join(', ')},
        turn.status='error' AS last_turn_failed,
        COALESCE((SELECT kind FROM personal_agent_tasks WHERE room_id=room.id),CASE WHEN watch.id IS NOT NULL THEN 'monitor' END) AS personal_agent_task_kind,
        COALESCE(watch.updated_at,room.updated_at) AS updated_at,
        review.executing AND NOT review.awaiting AS personal_agent_action_executing,
        (SELECT tool_args->'plan' FROM room_messages WHERE room_id=room.id AND turn_id=turn.id AND tool_name='update_plan' AND jsonb_typeof(tool_args->'plan')='array' ORDER BY position DESC LIMIT 1) AS personal_agent_task_plan,
        COALESCE(watch.error,left(watch.last_text,1000),
          CASE WHEN turn.status='error' THEN (
            SELECT content FROM room_messages WHERE room_id=room.id AND turn_id=turn.id AND id=turn.final_message_id
          ) ELSE COALESCE(
            (SELECT question FROM personal_agent_input_requests WHERE room_id=room.id AND turn_id=turn.id AND answered_at IS NULL ORDER BY created_at DESC LIMIT 1),
            (SELECT content FROM room_messages WHERE room_id=room.id AND message_type='ai' ORDER BY position DESC LIMIT 1)
          ) END) AS personal_agent_task_summary,
        CASE WHEN watch.id IS NOT NULL THEN CASE watch.status WHEN 'stopped' THEN 'cancelled' WHEN 'paused' THEN 'paused' ELSE 'scheduled' END
          WHEN room.personal_agent_task_control IS NOT NULL THEN room.personal_agent_task_control
          WHEN turn.status='running' THEN 'running'
          WHEN (turn.status='complete' OR (turn.status='cancelled' AND room.personal_agent_resumed_turn_id=turn.id)) AND
            EXISTS(SELECT 1 FROM personal_agent_input_requests input WHERE input.room_id=room.id AND input.turn_id=turn.id AND input.answered_at IS NULL) THEN 'waiting_input'
          WHEN (turn.status='complete' OR (turn.status='cancelled' AND room.personal_agent_resumed_turn_id=turn.id)) AND
            (review.awaiting OR review.executing) THEN 'waiting_review'
          WHEN EXISTS(SELECT 1 FROM room_messages WHERE room_id=room.id AND code_agent_queued_input->>'state' IN ('queued','starting')) THEN 'queued'
          WHEN turn.status='error' OR (turn.status='cancelled' AND room.personal_agent_resumed_turn_id IS DISTINCT FROM turn.id) THEN turn.status
          WHEN review.failed THEN 'error'
          WHEN EXISTS(SELECT 1 FROM personal_agent_input_requests input WHERE input.room_id=room.id AND input.turn_id=turn.id AND input.continuation_pending) THEN 'queued'
          WHEN review.pending THEN 'queued'
          ELSE turn.status END AS personal_agent_task_status
      FROM rooms room
      LEFT JOIN personal_agent_watches watch ON watch.room_id=room.id AND watch.client_id=room.personal_agent_owner_id
      LEFT JOIN LATERAL(SELECT id,status,final_message_id FROM room_agent_turns WHERE room_id=room.id ORDER BY started_at DESC,id DESC LIMIT 1) turn ON TRUE
      LEFT JOIN (
        SELECT data->>'sourceRoomId' AS room_id, data->>'sourceTurnId' AS turn_id,
          bool_or(${AWAITING_TASK_REVIEW}) AS awaiting,
          bool_or(data->>'status' = 'executing') AS executing,
          bool_or(data->>'status' IN ('failed','denied','expired','outcome_unknown')) AS failed,
          bool_or(NOT (data ? 'taskContinuationMessageId' OR data ? 'taskOutcomeRecorded')) AS pending
        FROM personal_google_records action WHERE client_id=$1 AND kind='action'
        GROUP BY data->>'sourceRoomId', data->>'sourceTurnId'
      ) review ON review.room_id=room.id AND review.turn_id=turn.id
      WHERE room.personal_agent_owner_id = $1
      ORDER BY room.personal_agent_thread_kind = 'main' DESC, room.last_activity_at DESC, room.created_at DESC`, [clientId],
    );
    return result.rows.map(row => {
      if (row.last_turn_failed && row.personal_agent_task_status === 'queued') row.personal_agent_task_summary = undefined;
      return mapRoom(row);
    });
  }

  async createPersonalAgentThread(clientId: string, name: string, memoryId?: string): Promise<Room> {
    return this.transaction(async client => {
      if (memoryId) {
        const topic = await client.query("SELECT id FROM personal_agent_memories WHERE id = $1 AND client_id = $2 AND kind = 'topic' FOR UPDATE", [memoryId, clientId]);
        if (!topic.rows[0]) throw new RangeError('Topic memory is unavailable');
      }
      return this.insertPersonalAgentRoom(client, {
      id: nanoid(), name, description: '', creatorId: clientId, personalAgentOwnerId: clientId,
      personalAgentThreadKind: 'task', personalAgentAutoTitle: ['Side chat', '侧聊天'].includes(name), personalAgentMemoryId: memoryId, createdAt: new Date().toISOString(),
      });
    });
  }

  async updatePersonalAgentThread(clientId: string, roomId: string, updates: { name?: string; archived?: boolean; autoTitle?: boolean }): Promise<Room | null> {
    return this.transaction(async client => {
      const result = await client.query<RoomRow>(
        `UPDATE rooms SET name = COALESCE($3::text, name),
          personal_agent_auto_title = CASE WHEN $3::text IS NULL THEN personal_agent_auto_title ELSE FALSE END,
          personal_agent_archived_at = CASE WHEN $4::boolean IS NULL THEN personal_agent_archived_at
            WHEN $4 THEN COALESCE(personal_agent_archived_at, clock_timestamp()) ELSE NULL END
        WHERE id = $1 AND personal_agent_owner_id = $2 AND personal_agent_thread_kind = 'task'
          AND ($5::boolean = FALSE OR personal_agent_auto_title = TRUE)
        RETURNING ${ROOM_COLUMNS}`, [roomId, clientId, updates.name ?? null, updates.archived ?? null, Boolean(updates.autoTitle)],
      );
      return result.rows[0] ? mapRoom(result.rows[0]) : null;
    });
  }

  async readPersonalAgentGoals(clientId: string): Promise<PersonalAgentGoal[]> {
    const result = await this.pool.query(`SELECT goal.*,
        CASE WHEN room.id IS NULL THEN NULL
          WHEN room.personal_agent_task_control = 'paused' THEN 'not_running'
          WHEN room.personal_agent_task_control IN ('cancelled','error') THEN room.personal_agent_task_control
          WHEN turn.status = 'running' THEN 'running'
          WHEN queued.state IS NOT NULL THEN 'queued' ELSE COALESCE(turn.status, 'not_running') END AS run_status,
        turn.completed_at AS run_completed_at, turn.final_message_id AS run_final_message_id,
        turn.phase_message AS run_phase_message
      FROM personal_agent_goals AS goal
      LEFT JOIN rooms AS room ON room.id = goal.last_run_room_id AND room.personal_agent_owner_id = goal.client_id
      LEFT JOIN LATERAL (SELECT status, completed_at, final_message_id, phase_message FROM room_agent_turns
        WHERE room_id = room.id ORDER BY started_at DESC, id DESC LIMIT 1) AS turn ON TRUE
      LEFT JOIN LATERAL (SELECT code_agent_queued_input->>'state' AS state FROM room_messages
        WHERE room_id = room.id AND code_agent_queued_input->>'state' IN ('queued', 'starting', 'steering')
        ORDER BY position DESC LIMIT 1) AS queued ON TRUE
      WHERE goal.client_id = $1 ORDER BY goal.created_at DESC`, [clientId]);
    return result.rows.map(mapPersonalAgentGoal);
  }

  async savePersonalAgentGoal(goal: PersonalAgentGoal, expectedUpdatedAt?: string): Promise<PersonalAgentGoal> {
    return this.writePersonalAgentGoal(this.pool, goal, expectedUpdatedAt);
  }

  private async writePersonalAgentGoal(db: PostgresQueryable, goal: PersonalAgentGoal, expectedUpdatedAt?: string, pause = false) {
    const values = [goal.id, goal.clientId, goal.title, goal.prompt, goal.schedule, goal.time,
      goal.timezone, goal.enabled, goal.nextRunAt ?? null];
    const result = expectedUpdatedAt
      ? await db.query(
        `UPDATE personal_agent_goals SET title = $3, prompt = $4, schedule = $5, time = $6,
          timezone = $7, enabled = $8, next_run_at = $9, weekday = $11, run_at = $12,
          milestones = $13::jsonb, completed_at = $14, category = $15,
          updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
        WHERE id = $1 AND client_id = $2 AND date_trunc('milliseconds', updated_at) = $10::timestamptz
          ${pause ? 'AND enabled AND completed_at IS NULL' : ''}
        RETURNING *`,
        [...values, expectedUpdatedAt, goal.weekday ?? null, goal.runAt ?? null, JSON.stringify(goal.milestones || []), goal.completedAt ?? null, goal.category ?? 'Personal'],
      )
      : await db.query(
        `INSERT INTO personal_agent_goals (id, client_id, title, prompt, schedule, time, timezone, enabled, next_run_at, created_at, weekday, run_at, milestones, completed_at, category)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
        ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, prompt = EXCLUDED.prompt,
          schedule = EXCLUDED.schedule, time = EXCLUDED.time, timezone = EXCLUDED.timezone,
          enabled = EXCLUDED.enabled, next_run_at = EXCLUDED.next_run_at,
          weekday = EXCLUDED.weekday, run_at = EXCLUDED.run_at,
          milestones = EXCLUDED.milestones, completed_at = EXCLUDED.completed_at, category = EXCLUDED.category,
          updated_at = GREATEST(clock_timestamp(), personal_agent_goals.updated_at + INTERVAL '1 millisecond')
        WHERE personal_agent_goals.client_id = EXCLUDED.client_id
        RETURNING *`,
        [...values, goal.createdAt, goal.weekday ?? null, goal.runAt ?? null, JSON.stringify(goal.milestones || []), goal.completedAt ?? null, goal.category ?? 'Personal'],
      );
    if (!result.rows[0]) throw new PersonalAgentGoalConflictError('This goal changed. Refresh and try again.');
    return mapPersonalAgentGoal(result.rows[0]);
  }

  // Finishing a turn locks its room before appending a milestone to the goal.
  private async lockGoalRooms(client: PostgresClient, clientId: string, goalId: string) {
    const locked = await client.query<{ id: string }>(`SELECT id FROM rooms
      WHERE personal_agent_owner_id = $1 AND creator_id = $1 AND personal_agent_goal_id = $2
      ORDER BY id FOR UPDATE`, [clientId, goalId]);
    return locked.rows.map(room => room.id);
  }

  private async checkGoalRooms(client: PostgresClient, clientId: string, goalId: string, ids: string[]) {
    const added = await client.query(`SELECT 1 FROM rooms WHERE personal_agent_owner_id = $1
      AND personal_agent_goal_id = $2 AND NOT (id = ANY($3::text[])) LIMIT 1`, [clientId, goalId, ids]);
    if (added.rows.length) throw new PersonalAgentGoalConflictError('New work started. Refresh before continuing.');
  }

  async pausePersonalAgentGoal(goal: PersonalAgentGoal, expectedUpdatedAt: string) {
    if (goal.enabled || goal.completedAt || !expectedUpdatedAt) throw new PersonalAgentGoalConflictError('Invalid goal pause');
    return this.transaction(async client => {
      const ids = await this.lockGoalRooms(client, goal.clientId, goal.id);
      const saved = await this.writePersonalAgentGoal(client, goal, expectedUpdatedAt, true);
      await this.checkGoalRooms(client, goal.clientId, goal.id, ids);
      if (!ids.length) return { goal: saved, runningTurns: [] };

      const states = await this.personalTaskStates(client, goal.clientId, ids);
      const paused = states.filter(item => item.canPause);
      if (!paused.length) return { goal: saved, runningTurns: [] };
      const leases = await client.query<{roomId: string; turnId: string}>(`WITH changed AS (
          UPDATE rooms room SET personal_agent_task_control = 'paused',
            updated_at = GREATEST(clock_timestamp(), room.updated_at + INTERVAL '1 millisecond')
          FROM unnest($1::text[], $2::text[]) task(room_id, turn_id)
          WHERE room.id = task.room_id AND room.personal_agent_task_control IS NULL
          RETURNING task.room_id, task.turn_id
        )
        SELECT room_id AS "roomId", turn_id AS "turnId"
        FROM changed JOIN code_agent_room_leases USING (room_id, turn_id)
        WHERE expires_at > clock_timestamp()`, [paused.map(item => item.room_id),
        paused.map(item => item.turn_status === 'running' ? item.turn_id : null)]);
      return { goal: saved, runningTurns: leases.rows };
    });
  }

  async stopPersonalAgentGoal(clientId: string, goalId: string, expectedUpdatedAt: string, remove: boolean) {
    return this.transaction(async client => {
      const ids = await this.lockGoalRooms(client, clientId, goalId);
      const saved = await client.query(`UPDATE personal_agent_goals SET enabled = FALSE, next_run_at = NULL,
        updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
        WHERE client_id = $1 AND id = $2 AND date_trunc('milliseconds', updated_at) = $3::timestamptz
        RETURNING *`, [clientId, goalId, expectedUpdatedAt]);
      if (!saved.rows.length) throw new PersonalAgentGoalConflictError('Goal changed. Refresh before cancelling.');
      const goal = mapPersonalAgentGoal(saved.rows[0]);

      await this.checkGoalRooms(client, clientId, goalId, ids);

      const stopped = await client.query<{ id: string; created_at: Date }>(`UPDATE rooms room
        SET personal_agent_task_control = 'cancelled', updated_at = clock_timestamp()
        WHERE room.id = ANY($2::text[]) AND (
          room.personal_agent_task_control = 'paused'
          OR EXISTS (SELECT 1 FROM room_messages WHERE room_id = room.id
            AND code_agent_queued_input->>'state' IN ('queued', 'starting', 'steering'))
          OR EXISTS (
            SELECT 1 FROM (SELECT id, status FROM room_agent_turns WHERE room_id = room.id
              ORDER BY started_at DESC, id DESC LIMIT 1) latest
            WHERE latest.status = 'running'
              OR EXISTS (SELECT 1 FROM personal_agent_input_requests WHERE room_id = room.id
                AND turn_id = latest.id AND (answered_at IS NULL OR continuation_pending))
              OR EXISTS (SELECT 1 FROM personal_google_records WHERE client_id = $1 AND kind = 'action'
                AND data->>'sourceRoomId' = room.id AND data->>'sourceTurnId' = latest.id
                AND NOT (data ? 'taskContinuationMessageId') AND NOT (data ? 'taskOutcomeRecorded'))
          )
        ) RETURNING id, created_at`, [clientId, ids]);
      const stoppedIds = stopped.rows.map(room => room.id);
      let changedRoomIds: string[] = [];
      if (stoppedIds.length) {
        await client.query(`WITH waiting AS (
            SELECT id FROM personal_google_records WHERE client_id=$1 AND kind='action'
              AND data->>'sourceRoomId' = ANY($2::text[]) AND data->>'status'='awaiting_review'
            ORDER BY data->>'sourceRoomId', id FOR UPDATE
          )
          UPDATE personal_google_records SET data = data || '{"status":"denied"}'::jsonb,
          updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
          WHERE client_id=$1 AND kind='action' AND id IN (SELECT id FROM waiting)`, [clientId, stoppedIds]);
        await client.query(`UPDATE personal_agent_input_requests SET continuation_pending = FALSE
          WHERE room_id = ANY($1::text[]) AND continuation_pending`, [stoppedIds]);
        const removed = await client.query<{ room_id: string }>(`DELETE FROM room_messages
          WHERE room_id = ANY($1::text[]) AND code_agent_queued_input->>'state' IN ('queued', 'starting', 'steering')
          RETURNING room_id`, [stoppedIds]);
        const changed = new Set(removed.rows.map(message => message.room_id));
        changedRoomIds = [...changed];
        for (const room of stopped.rows) {
          if (changed.has(room.id)) await this.updateRoomLastActivityFromMessages(client, room.id, toIsoString(room.created_at));
        }
        if (goal.lastRunRoomId && stoppedIds.includes(goal.lastRunRoomId)) goal.lastRun = { status: 'cancelled' };
      }
      if (remove) await client.query('DELETE FROM personal_agent_goals WHERE client_id = $1 AND id = $2', [clientId, goalId]);
      const active = await client.query<{room_id: string}>(`SELECT lease.room_id FROM code_agent_room_leases lease
        JOIN room_agent_turns turn ON turn.room_id = lease.room_id AND turn.id = lease.turn_id
        WHERE lease.room_id = ANY($1::text[]) AND lease.expires_at > clock_timestamp() AND turn.status = 'running'`, [stoppedIds]);
      return { goal, changedRoomIds, runningRoomIds: active.rows.map(row => row.room_id) };
    });
  }

  async deletePersonalAgentGoal(clientId: string, goalId: string, expectedUpdatedAt?: string): Promise<boolean> {
    const result = await this.pool.query(`DELETE FROM personal_agent_goals WHERE client_id = $1 AND id = $2
      AND ($3::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $3::timestamptz)`, [clientId, goalId, expectedUpdatedAt ?? null]);
    return Boolean(result.rowCount);
  }

  async readDuePersonalAgentGoals(now: string, limit = 20): Promise<PersonalAgentGoal[]> {
    // Check the owner's one main room before LIMIT so the due index can stop at a full batch.
    const result = await this.pool.query(
      `SELECT goal.* FROM personal_agent_goals goal
      WHERE goal.enabled AND goal.next_run_at <= $1
        AND goal.client_id = (
          SELECT main.personal_agent_owner_id FROM personal_agent_profiles profile
          JOIN rooms main ON main.id = profile.main_room_id
          WHERE profile.client_id = goal.client_id
        )
      ORDER BY goal.next_run_at LIMIT $2`, [now, limit],
    );
    return result.rows.map(mapPersonalAgentGoal);
  }

  readPersonalComputerRecords(clientId: string, kind: string, id?: string) {
    return personalComputerRecords(this.pool).readPersonalComputerRecords(clientId, kind, id);
  }

  readPersonalComputerCommands(clientId: string, kind: string, limit: number) {
    return personalComputerRecords(this.pool).readPersonalComputerCommands(clientId, kind, limit);
  }

  putPersonalComputerRecord(clientId: string, kind: string, id: string, data: Record<string, unknown>, insertOnly = false) {
    return personalComputerRecords(this.pool).putPersonalComputerRecord(clientId, kind, id, data, insertOnly);
  }

  patchPersonalComputerRecord(clientId: string, kind: string, id: string, expected: Record<string, unknown>, patch: Record<string, unknown>) {
    return personalComputerRecords(this.pool).patchPersonalComputerRecord(clientId, kind, id, expected, patch);
  }

  async readPersonalAgentGoalVersion(clientId: string, goalId: string) {
    const {rows} = await this.pool.query(`SELECT updated_at FROM personal_agent_goals
      WHERE client_id=$1 AND id=$2 AND completed_at IS NULL`, [clientId,goalId]);
    return rows.length ? toIsoString(rows[0].updated_at) : null;
  }

  async startPersonalAgentTask(task:import('../types').PersonalAgentTask,room:Room,message:Message,expectedGoalUpdatedAt?:string):Promise<Room>{
    if(task.clientId!==room.creatorId || room.personalAgentOwnerId!==task.clientId || task.roomId!==room.id || message.roomId!==room.id || message.clientId!==task.clientId || message.codeAgentQueuedInput?.state!=='queued')throw new Error('Invalid personal task');
    return this.transaction(async client=>{
      await client.query('SELECT client_id FROM personal_agent_profiles WHERE client_id=$1 FOR UPDATE',[task.clientId]);
      if(room.personalAgentGoalId){
        // A new child changes the scope of any open cancel or delete confirmation.
        const goal=await client.query(`UPDATE personal_agent_goals
          SET updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
          WHERE client_id = $1 AND id = $2 AND completed_at IS NULL
            AND ($3::timestamptz IS NULL OR date_trunc('milliseconds',updated_at) = $3::timestamptz)
          RETURNING id`,[task.clientId,room.personalAgentGoalId,expectedGoalUpdatedAt ?? null]);
        if(!goal.rows.length)throw new PersonalAgentGoalConflictError('Goal not found or changed. Refresh before planning.');
      }
      const saved=await this.insertPersonalAgentRoom(client,room);
      await client.query(`INSERT INTO personal_agent_tasks(room_id,client_id,kind,prompt,input,created_at) VALUES($1,$2,$3,$4,$5,$6)`,[task.roomId,task.clientId,task.kind,task.prompt,JSON.stringify(task.input),task.createdAt]);
      await client.query(INSERT_MESSAGE_ROW_SQL,messageParams(message,0));
      return saved;
    });
  }
  async readReadyPersonalAgentRounds(): Promise<PersonalAgentRound[]> {
    await this.pool.query(`UPDATE personal_google_records
      SET data = data || '{"status":"outcome_unknown","error":"Execution was interrupted. Check Google before trying again."}'::jsonb,
        updated_at = clock_timestamp()
      WHERE kind = 'action' AND data->>'status' = 'executing' AND updated_at < statement_timestamp() - INTERVAL '2 minutes'`);
    await this.closeInactiveGoogleReviews(this.pool);
    // Filter held work before limiting rounds, or 50 old receipts can starve
    // every runnable task. The transaction checks these conditions again.
    const result = await this.pool.query<PersonalAgentRound>(`WITH work AS (
        SELECT client_id, data->>'sourceRoomId' AS room_id, data->>'sourceTurnId' AS turn_id, updated_at AS ready_at
        FROM personal_google_records
        WHERE kind = 'action' AND data ? 'sourceTurnId'
          AND data->>'status' IN ('succeeded', 'failed', 'denied', 'expired', 'outcome_unknown')
          AND NOT (data ? 'taskContinuationMessageId') AND NOT (data ? 'taskOutcomeRecorded')
        UNION ALL
        SELECT client_id, room_id, turn_id, answered_at FROM personal_agent_input_requests WHERE continuation_pending
      ), rounds AS (
        SELECT client_id, room_id, turn_id, min(ready_at) AS ready_at FROM work GROUP BY client_id, room_id, turn_id
      )
      SELECT r.client_id AS "clientId", r.room_id AS "roomId", r.turn_id AS "turnId"
      FROM rounds r JOIN rooms room ON room.id = r.room_id
      JOIN LATERAL (
        SELECT id, status FROM room_agent_turns WHERE room_id = r.room_id ORDER BY started_at DESC, id DESC LIMIT 1
      ) latest ON latest.id = r.turn_id
      WHERE room.personal_agent_owner_id = r.client_id AND room.creator_id = r.client_id AND room.personal_agent_task_control IS NULL
        AND (latest.status = 'complete' OR (latest.status = 'cancelled' AND room.personal_agent_resumed_turn_id = latest.id))
        AND NOT EXISTS (SELECT 1 FROM personal_agent_input_requests input
          WHERE input.client_id = r.client_id AND input.room_id = r.room_id AND input.turn_id = r.turn_id AND input.answered_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM personal_google_records sibling
          WHERE sibling.client_id = r.client_id AND sibling.kind = 'action' AND sibling.data->>'sourceRoomId' = r.room_id
            AND sibling.data->>'sourceTurnId' = r.turn_id AND sibling.data->>'status' IN ('awaiting_review', 'executing'))
      ORDER BY r.ready_at, r.room_id LIMIT 50`);
    return result.rows;
  }

  private async lockPersonalAgentRoom(client: PostgresClient, clientId: string, roomId: string) {
    const rooms = await client.query<RoomRow>(`SELECT ${ROOM_COLUMNS},
        (SELECT kind FROM personal_agent_tasks WHERE room_id = rooms.id) AS personal_agent_task_kind
      FROM rooms WHERE id = $1 AND creator_id = $2 AND personal_agent_owner_id = $2 FOR UPDATE`, [roomId, clientId]);
    return rooms.rows[0];
  }

  private async lockPersonalAgentRound(client: PostgresClient, clientId: string, roomId: string) {
    const room = await this.lockPersonalAgentRoom(client, clientId, roomId);
    const turns = await client.query<Pick<RoomAgentTurnRow, 'id' | 'status'>>(`SELECT id, status FROM room_agent_turns
      WHERE room_id = $1 ORDER BY started_at DESC, id DESC LIMIT 1`, [roomId]);
    return { room, latest: turns.rows[0] };
  }

  async continuePersonalAgentRound(round: PersonalAgentRound, message: Message): Promise<PersonalAgentRoundResult> {
    const { clientId, roomId, turnId } = round;
    if (message.clientId !== clientId || message.roomId !== roomId || message.codeAgentQueuedInput?.state !== 'queued') {
      throw new Error('Invalid personal task continuation');
    }
    return this.transaction(async client => {
      const { room, latest } = await this.lockPersonalAgentRound(client, clientId, roomId);
      if (!room || room.personal_agent_task_control || latest?.id !== turnId
        || !(latest.status === 'complete' || (latest.status === 'cancelled' && room.personal_agent_resumed_turn_id === turnId))) return null;
      return this.finishPersonalAgentRound(client, room, turnId, message);
    });
  }

  // Called with the room locked, either by the scheduler or the last answer.
  // Re-read all siblings so stale candidates and concurrent submissions are harmless.
  private async finishPersonalAgentRound(client: PostgresClient, room: RoomRow, turnId: string, message: Message): Promise<PersonalAgentRoundResult> {
    const { clientId, roomId } = message;
    const params = [clientId, roomId, turnId];
    const { rows: inputs } = await client.query<RoundAnswerRow>(`SELECT id, question, answer, answered_at, continuation_pending, continuation_message_id
      FROM personal_agent_input_requests WHERE client_id = $1 AND room_id = $2 AND turn_id = $3 ORDER BY created_at, id FOR UPDATE`, params);
    if (inputs.some(input => !input.answered_at)) return null;
    const { rows: actions } = await client.query<RoundReviewRow>(`SELECT id, data FROM personal_google_records
      WHERE client_id = $1 AND kind = 'action' AND data->>'sourceRoomId' = $2 AND data->>'sourceTurnId' = $3
      ORDER BY id FOR UPDATE`, params);
    if (actions.some(({ data }) => data.status === 'awaiting_review' || data.status === 'executing')) return null;
    const answers = inputs.filter(input => input.continuation_pending);
    const receipts = actions.filter(({ data }) => !data.taskContinuationMessageId && !data.taskOutcomeRecorded);
    if (!answers.length && !receipts.length) return null;

    const failure = actions.find(({ data }) => data.status !== 'succeeded');
    // A pre-upgrade single-action run may already have a continuation.
    const priorId = actions.find(item => item.data.taskContinuationMessageId)?.data.taskContinuationMessageId
      || inputs.find(input => input.continuation_message_id)?.continuation_message_id;
    const messageId = failure ? null : priorId || message.id;
    if (answers.length) await client.query(`UPDATE personal_agent_input_requests
      SET continuation_pending = FALSE, continuation_message_id = $2 WHERE id = ANY($1::text[])`,
      [answers.map(input => input.id), messageId]);
    if (receipts.length) await client.query(`UPDATE personal_google_records
      SET data = data || $3::jsonb, updated_at = clock_timestamp()
      WHERE client_id = $1 AND kind = 'action' AND id = ANY($2::text[])`, [clientId, receipts.map(item => item.id),
      JSON.stringify(failure ? { taskOutcomeRecorded: true } : { taskContinuationMessageId: messageId })]);

    if (failure) {
      // A main or side chat remains usable. Only a dedicated task has a
      // persistent failure control which must fence retries.
      if (room.personal_agent_goal_id || room.personal_agent_task_kind) {
        await client.query("UPDATE rooms SET personal_agent_task_control = 'error', updated_at = clock_timestamp() WHERE id = $1", [roomId]);
      }
      const id = 'review:' + failure.id;
      const saved = await this.insertPersonalNotification(client, { id, clientId, roomId, eventKey: id, kind: 'task_error',
        title: 'Task needs attention', body: `Reviewed action ${failure.data.status}: ${failure.data.error || 'No further action was taken'}`,
        createdAt: new Date().toISOString() });
      return saved.created ? { notification: saved.notification } : null;
    }
    if (priorId) return null;

    const parts = answers.map(({ question, answer }) => `${question}\n${answer!.text}\n${JSON.stringify(answer!.fields)}`);
    if (receipts.length) {
      parts.push(...receipts.map(({ id, data }) => `Reviewed action ${id} succeeded. ${data.result || ''}`));
      parts.push('Continue the saved task using the recorded receipts. Do not execute the reviewed actions again.');
    }
    const position = await client.query<{ position: number }>('SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1', [roomId]);
    await client.query(INSERT_MESSAGE_ROW_SQL, messageParams({
      ...message, content: parts.join('\n\n'),
      codeAgentQueuedInput: { ...message.codeAgentQueuedInput!, personalAgentContinuation: true },
    }, Number(position.rows[0].position)));
    const updated = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.created_at));
    if (!updated) throw new Error('Missing locked personal task room');
    return { room: updated };
  }

  // Both a runner error and a lost lease end this round. A later queued
  // supplement cannot turn a failed reviewed task into a completed goal.
  private async finishFailedPersonalRound(
    client: PostgresClient, clientId: string, roomId: string, turnId: string, completedAt: string,
    hasFinalMessage: boolean,
  ) {
    const { room, latest } = await this.lockPersonalAgentRound(client, clientId, roomId);
    if (!room || latest?.id !== turnId || latest.status !== 'error' || room.personal_agent_task_control === 'cancelled') return;
    await client.query(`UPDATE personal_agent_input_requests SET continuation_pending = FALSE
      WHERE room_id = $1 AND turn_id = $2 AND continuation_pending`, [roomId, turnId]);

    // An in-flight write owns its version until its receipt arrives. Keep
    // that version and its timeout intact, even as we close the model round.
    const reviews = await client.query(`WITH affected AS (
        SELECT id FROM personal_google_records
        WHERE client_id=$1 AND kind='action' AND data->>'sourceRoomId'=$2 AND data->>'sourceTurnId'=$3
        ORDER BY id FOR UPDATE
      )
      UPDATE personal_google_records SET
        data = data || '{"taskOutcomeRecorded":true}'::jsonb ||
          CASE WHEN data->>'status'='awaiting_review' THEN '{"status":"denied"}'::jsonb ELSE '{}'::jsonb END,
        updated_at = CASE WHEN data->>'status'='executing' THEN updated_at
          ELSE GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond') END
      WHERE client_id=$1 AND kind='action' AND id IN (SELECT id FROM affected)`,
      [clientId, roomId, turnId]);
    if (room.personal_agent_task_control || !(room.personal_agent_goal_id || room.personal_agent_task_kind)) return;
    // Normal final messages already create their own task notification.
    if (!hasFinalMessage) {
      const id = 'task:' + turnId;
      await this.insertPersonalNotification(client, {
        id, clientId, roomId, eventKey: id, kind: 'task_error', title: reviews.rowCount ? 'Task needs attention' : room.name,
        body: reviews.rowCount ? 'This task stopped. Check its action receipts before starting again.' : 'Response interrupted.',
        createdAt: completedAt,
      });
    }
    // Only reviewed actions need a permanent stop against automatic replay.
    if (!reviews.rowCount) return;
    const updated = await client.query<RoomRow>(`UPDATE rooms SET personal_agent_task_control='error', updated_at=clock_timestamp()
      WHERE id=$1 RETURNING ${ROOM_COLUMNS}`, [roomId]);
    return updated.rows[0];
  }

  // Callers already hold the room locks. Read the latest work for one task or a whole goal
  // together, locking only reviews for the selected turns in a consistent order.
  private async personalTaskStates(client: PostgresClient, clientId: string, roomIds: string[], resume = false) {
    const result = await client.query<{
      room_id: string; turn_id: string | null; turn_status: RoomAgentTurn['status'] | null;
      control: Room['personalAgentTaskControl'] | null; resumed: boolean | null; queued: boolean;
      waiting_input: boolean; pending_input: boolean; action_ids: string[];
      waiting_review: boolean | null; failed_review: boolean | null; pending_review: boolean | null;
    }>(`WITH latest AS (
        SELECT room.id AS room_id, room.personal_agent_task_control AS control,
          turn.id AS turn_id, turn.status AS turn_status, room.personal_agent_resumed_turn_id = turn.id AS resumed
        FROM rooms room LEFT JOIN LATERAL (
          SELECT id, status FROM room_agent_turns WHERE room_id = room.id ORDER BY started_at DESC, id DESC LIMIT 1
        ) turn ON TRUE
        WHERE room.personal_agent_owner_id = $1 AND room.id = ANY($2::text[])
      ), reviews AS (
        SELECT latest.room_id, action.id, action.data->>'status' AS status,
          ${AWAITING_TASK_REVIEW} AS awaiting,
          NOT (action.data ? 'taskContinuationMessageId' OR action.data ? 'taskOutcomeRecorded') AS pending
        FROM personal_google_records action JOIN latest ON latest.room_id = action.data->>'sourceRoomId'
          AND latest.turn_id = action.data->>'sourceTurnId'
        WHERE action.client_id = $1 AND action.kind = 'action' ORDER BY latest.room_id, action.id FOR UPDATE OF action
      )
      SELECT latest.*, EXISTS (SELECT 1 FROM room_messages WHERE room_id = latest.room_id
          AND code_agent_queued_input->>'state' IN ('queued','starting','steering')) AS queued,
        EXISTS (SELECT 1 FROM personal_agent_input_requests WHERE room_id = latest.room_id AND turn_id = latest.turn_id
          AND answered_at IS NULL) AS waiting_input,
        EXISTS (SELECT 1 FROM personal_agent_input_requests WHERE room_id = latest.room_id AND turn_id = latest.turn_id
          AND continuation_pending) AS pending_input,
        COALESCE(actions.ids, '{}') AS action_ids, actions.waiting_review, actions.failed_review, actions.pending_review
      FROM latest LEFT JOIN (
        SELECT room_id, array_agg(id) AS ids, bool_or(awaiting OR status = 'executing') AS waiting_review,
          bool_or(status IN ('denied','failed','expired','outcome_unknown')) AS failed_review, bool_or(pending) AS pending_review
        FROM reviews GROUP BY room_id
      ) actions USING (room_id)`, [clientId, roomIds]);

    return result.rows.map(item => {
      const interrupted = item.turn_status === 'cancelled' && !item.resumed;
      const canContinue = item.turn_status === 'complete' || (item.turn_status === 'cancelled' && (!interrupted || resume));
      const taskStatus: NonNullable<Room['personalAgentTaskStatus']> = item.turn_status === 'running' ? 'running'
        : canContinue && item.waiting_input ? 'waiting_input' : canContinue && item.waiting_review ? 'waiting_review'
        : item.queued ? 'queued' : item.turn_status === 'error' || item.failed_review ? 'error'
        : item.pending_input || item.pending_review ? 'queued' : item.turn_status || 'queued';
      const status = item.control || (interrupted && !item.queued ? 'cancelled' : taskStatus);
      const canPause = !['complete','error','cancelled','paused'].includes(status);
      return { ...item, interrupted, taskStatus, status, canPause };
    });
  }

  async controlPersonalAgentTask(clientId:string,roomId:string,action:'pause'|'resume'|'cancel'|'retry',continuation:Message):Promise<{room:Room;interruptTurnId?:string}>{
    return this.transaction(async client=>{
      const row = await this.lockPersonalAgentRoom(client, clientId, roomId);
      if (!row) throw new PersonalAgentTaskControlError('Task not found');
      const [work] = await this.personalTaskStates(client, clientId, [roomId], action === 'resume');
      const { turn_id: turnId, turn_status: turnStatus, action_ids: actions, interrupted, status, taskStatus } = work;
      const dedicated = row.personal_agent_goal_id || row.personal_agent_task_kind;
      if (!turnId && !work.queued && !dedicated) throw new PersonalAgentTaskControlError('No task has started in this conversation');
      // Another app may still own this turn. Clearing the pause before it observes
      // the control would let it finish and then run a second, generic prompt.
      if (action === 'resume' && status === 'paused' && turnStatus === 'running') {
        throw new PersonalAgentTaskControlError('This task is still pausing. Wait for it to stop, then resume.');
      }
      if(action==='cancel' && status==='complete')throw new PersonalAgentTaskControlError('This task is already complete');
      if(action==='retry' && status!=='error')throw new PersonalAgentTaskControlError('Only failed tasks can be retried');
      if(action==='resume' && status!=='paused')throw new PersonalAgentTaskControlError('Only paused tasks can be resumed');
      if(action==='pause' && !work.canPause)return {room:{...mapRoom(row),personalAgentTaskStatus:status}};
      if(action==='retry' && actions.length)throw new PersonalAgentTaskControlError('Check the reviewed action before retrying; its outcome may be uncertain. Start a new task when reconciled.');
      const reviewedError = action === 'resume' && turnStatus === 'error' && actions.length && dedicated;
      const control=action==='pause'?'paused':action==='cancel'?'cancelled':reviewedError?'error':null;
      const updated=await client.query<RoomRow>(`UPDATE rooms SET personal_agent_task_control=$3,personal_agent_resumed_turn_id=CASE WHEN $4 THEN $5 ELSE personal_agent_resumed_turn_id END,updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1 AND personal_agent_owner_id=$2 RETURNING ${ROOM_COLUMNS}`,[roomId,clientId,control,action==='resume' && interrupted,turnId]);
      if(action==='cancel')await client.query(`UPDATE personal_google_records SET data=jsonb_set(data,'{status}','"denied"'::jsonb),updated_at=clock_timestamp() WHERE client_id=$1 AND kind='action' AND id=ANY($2::text[]) AND data->>'status'='awaiting_review'`,[clientId,actions]);
      if (action === 'cancel' || action === 'retry') {
        await client.query(`UPDATE personal_agent_input_requests SET continuation_pending = FALSE
          WHERE room_id = $1 AND continuation_pending`, [roomId]);
      }
      // Questions and reviews resume through their own recorded answers and receipts.
      const enqueue = !work.queued && (action === 'retry' ||
        (action === 'resume' && interrupted && !work.waiting_input && !work.pending_input && !actions.length));
      if (enqueue) {
        if(continuation.clientId!==clientId || continuation.roomId!==roomId || continuation.codeAgentQueuedInput?.state!=='queued')throw new Error('Invalid task continuation');
        const position=await client.query<{position:number}>('SELECT COALESCE(MAX(position),-1)+1 AS position FROM room_messages WHERE room_id=$1',[roomId]);
        await client.query(INSERT_MESSAGE_ROW_SQL,messageParams(continuation,Number(position.rows[0].position)));
      }
      const room = mapRoom(updated.rows[0]);
      room.personalAgentTaskStatus = control || (enqueue ? 'queued' : taskStatus);
      // Another window can resume the task before the post-commit interrupt arrives.
      if ((action === 'pause' || action === 'cancel') && turnStatus === 'running' && turnId) {
        return {room,interruptTurnId:turnId};
      }
      return {room};
    });
  }

  async readPersonalAgentTask(clientId:string,roomId:string):Promise<import('../types').PersonalAgentTask|null>{
    const found=await this.pool.query('SELECT * FROM personal_agent_tasks WHERE client_id=$1 AND room_id=$2',[clientId,roomId]);
    const row=found.rows[0];return row?{roomId:row.room_id,clientId:row.client_id,kind:row.kind,prompt:row.prompt,input:row.input,createdAt:toIsoString(row.created_at)}:null;
  }

  async startPersonalAgentGoalRun(input: { clientId: string; goalId: string; room: Room; message: Message; nextRunAt?: string; expectedNextRunAt?: string; expectedUpdatedAt?: string }): Promise<{ goal: PersonalAgentGoal; room: Room } | null> {
    if (input.room.creatorId !== input.clientId || input.room.personalAgentOwnerId !== input.clientId
      || input.message.clientId !== input.clientId || input.message.roomId !== input.room.id
      || input.message.codeAgentQueuedInput?.state !== 'queued') throw new Error('Invalid personal agent goal run');
    return this.transaction(async client => {
      const existing = await client.query('SELECT * FROM personal_agent_goals WHERE id = $1 AND client_id = $2 FOR UPDATE', [input.goalId, input.clientId]);
      if (!existing.rows[0]) return null;
      const goal = mapPersonalAgentGoal(existing.rows[0]);
      if (goal.completedAt) throw new PersonalAgentGoalConflictError('Reopen the completed goal before running it');
      if (input.expectedNextRunAt && (!goal.enabled || goal.nextRunAt !== input.expectedNextRunAt)) return null;
      if (!input.expectedNextRunAt && goal.lastRunRoomId) {
        const pending = await client.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1
          AND personal_agent_owner_id = $2 AND personal_agent_task_control IS NULL AND (
            EXISTS (SELECT 1 FROM code_agent_room_leases lease JOIN room_agent_turns turn
              ON turn.room_id = lease.room_id AND turn.id = lease.turn_id
              WHERE lease.room_id = rooms.id AND lease.expires_at > clock_timestamp() AND turn.status = 'running')
            OR EXISTS (SELECT 1 FROM room_messages WHERE room_id = rooms.id AND code_agent_queued_input->>'state' IN ('queued', 'starting', 'steering'))
          )`, [goal.lastRunRoomId, input.clientId]);
        if (pending.rows[0]) return { goal, room: mapRoom(pending.rows[0]) };
      }
      // A second click can reuse work admitted by the first. Starting new work
      // requires the version read by the manual request before it prepared the room.
      if (!input.expectedNextRunAt && goal.updatedAt !== input.expectedUpdatedAt) return null;
      const room = await this.insertPersonalAgentRoom(client, { ...input.room, name: goal.title, personalAgentThreadKind: 'task', personalAgentGoalId: goal.id });
      await client.query(INSERT_MESSAGE_ROW_SQL, messageParams({ ...input.message, content: personalAgentGoalPrompt(goal) }, 0));
      const updated = await client.query(
        `UPDATE personal_agent_goals SET last_run_at = $3, next_run_at = $4, last_run_room_id = $5,
          updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond') WHERE id = $1 AND client_id = $2 RETURNING *`,
        [goal.id, input.clientId, input.message.timestamp, goal.schedule === 'once' ? null : nextPersonalAgentGoalRunAt(goal, new Date(input.message.timestamp)) ?? null, room.id],
      );
      return { goal: mapPersonalAgentGoal(updated.rows[0]), room };
    });
  }

  private async insertPersonalAgentRoom(client: PostgresClient, room: Room): Promise<Room> {
    const result = await client.query<RoomRow>(
      `INSERT INTO rooms (id, name, description, creator_id, created_at, last_activity_at, type,
        code_agent_backend, code_agent_access, code_agent_mode, sandbox_status, code_agent_status,
        personal_agent_owner_id, personal_agent_thread_kind, personal_agent_goal_id, personal_agent_memory_id, personal_agent_auto_title)
      VALUES ($1, $2, $3, $4, $5, $5, 'codeAgent', 'codex-app-server', 'owner', $6, 'none', 'idle', $4, $7, $8, $9, $10)
      RETURNING ${ROOM_COLUMNS}`,
      [room.id, room.name, room.description || '', room.creatorId, room.createdAt, 'fullAccess', room.personalAgentThreadKind || 'task', room.personalAgentGoalId ?? null, room.personalAgentMemoryId ?? null, Boolean(room.personalAgentAutoTitle)],
    );
    await client.query("INSERT INTO room_members (room_id, client_id, role, joined_at) VALUES ($1, $2, 'owner', $3)", [room.id, room.creatorId, room.createdAt]);
    return mapRoom(result.rows[0]);
  }

  // Best-effort removal of S3 objects whose media_assets rows were already
  // deleted in a committed transaction. Runs AFTER commit so a storage failure
  // never rolls back the durable delete; orphaned objects are logged, not fatal.
  private async deleteOrphanedMediaObjects(objectKeys: string[]): Promise<void> {
    if (objectKeys.length === 0 || !this.mediaObjectStorage?.deleteMediaObject) {
      return;
    }

    for (const objectKey of objectKeys) {
      for (const derivedObjectKey of [objectKey, getMediaThumbnailObjectKey(objectKey)]) {
        try {
          await this.mediaObjectStorage.deleteMediaObject(derivedObjectKey);
        } catch (error) {
          this.logger.error('Failed to delete orphaned media object', { error, objectKey: derivedObjectKey });
        }
      }
    }
  }

  private async deleteOrphanedCheckpointObjects(objectKeys: string[]): Promise<void> {
    if (objectKeys.length === 0 || !this.mediaObjectStorage?.deleteMediaObject) {
      return;
    }

    for (const objectKey of Array.from(new Set(objectKeys))) {
      try {
        await this.mediaObjectStorage.deleteMediaObject(objectKey);
      } catch (error) {
        this.logger.error('Failed to delete orphaned workspace checkpoint object', { error, objectKey });
      }
    }
  }

  async initializeSchema(): Promise<void> {
    await this.migrateSchema();
  }

  async migrateSchema(): Promise<void> {
    const appliedMigrations = await this.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('roomtalk_schema_initialization'))");
      return this.runMigrations(client);
    });
    for (const id of appliedMigrations) {
      this.logger.info('Applied PostgreSQL migration', { id });
    }
    this.logger.info('PostgreSQL schema migrations complete');
  }

  async verifySchema(): Promise<void> {
    const ledger = await this.pool.query<{ id: string; checksum: string | null }>(
      `SELECT id, checksum
      FROM schema_migrations
      WHERE id = ANY($1::text[])`,
      [REQUIRED_POSTGRES_MIGRATIONS.map(migration => migration.id)],
    );
    const applied = new Map(ledger.rows.map(row => [row.id, row.checksum]));
    for (const migration of REQUIRED_POSTGRES_MIGRATIONS) {
      const checksum = applied.get(migration.id);
      if (!checksum) {
        throw new Error(`PostgreSQL schema migration ${migration.id} is missing; run npm run migrate:schema before starting the app`);
      }
      if (checksum !== migration.checksum) {
        throw new Error(`PostgreSQL schema migration checksum mismatch for ${migration.id}`);
      }
    }
    this.logger.info('PostgreSQL schema verified', { migrations: REQUIRED_POSTGRES_MIGRATIONS.length });
  }

  private async runMigrations(client: PostgresQueryable): Promise<string[]> {
    const appliedMigrations: string[] = [];
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`
    );
    await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT');

    for (const migration of REQUIRED_POSTGRES_MIGRATIONS) {
      const applied = await client.query<{ checksum: string | null }>(
        'SELECT checksum FROM schema_migrations WHERE id = $1 LIMIT 1',
        [migration.id]
      );
      if (applied.rows.length > 0) {
        const checksum = applied.rows[0].checksum;
        if (checksum && checksum !== migration.checksum) {
          throw new Error(`PostgreSQL schema migration checksum mismatch for ${migration.id}`);
        }
        if (!checksum) {
          await client.query('UPDATE schema_migrations SET checksum = $2 WHERE id = $1', [migration.id, migration.checksum]);
        }
        continue;
      }

      for (const sql of migration.statements) await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)',
        [migration.id, migration.checksum]
      );
      appliedMigrations.push(migration.id);
    }
    return appliedMigrations;
  }

  async generateUniqueRoomId(): Promise<string> {
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      const id = nanoid();
      const exists = await this.pool.query('SELECT 1 FROM rooms WHERE id = $1 LIMIT 1', [id]);
      if (exists.rows.length === 0) {
        return id;
      }
      attempts++;
      this.logger.debug('PostgreSQL room ID collision detected, retrying', { attempt: attempts, maxAttempts });
    }

    attempts = 0;
    while (attempts < maxAttempts) {
      const id = nanoid(12);
      const exists = await this.pool.query('SELECT 1 FROM rooms WHERE id = $1 LIMIT 1', [id]);
      if (exists.rows.length === 0) {
        return id;
      }
      attempts++;
      this.logger.debug('PostgreSQL long room ID collision detected, retrying', { attempt: attempts, maxAttempts });
    }

    return nanoid(16);
  }

  async appendMessage(message: Message): Promise<Room | null> {
    const result = await this.appendMessageIdempotent(message);
    return result && !('removed' in result) ? result.room : null;
  }

  // Read only the retained context, under the transaction's room lock. An
  // explicit prompt always occupies the last slot, even with history disabled.
  private async readChatHistory(
    client: PostgresClient, roomId: string, position: number, limit: number | undefined, prompt?: Message,
  ) {
    const count = Math.max(1, normalizeAIContextMessageLimit(limit)) - (prompt ? 1 : 0);
    const prior = count ? await client.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM room_messages
       WHERE room_id = $1 AND position < $2 ORDER BY position DESC LIMIT $3`,
      [roomId, position, count],
    ) : null;
    const history = prior?.rows.length
      ? orderMessageBatches(await this.attachMediaAssetsWithQueryable(client, roomId, prior.rows.reverse().map(mapMessage)))
      : [];
    if (prompt) history.push(prompt);
    return history;
  }

  private async queueChatHistory(client: PostgresClient, assistant: ChatPromptRun, history: Message[], position: number) {
    const { placeholder, run } = assistant;
    if (!run.requestPayload) throw new Error('Missing assistant request');
    const { contextMessages } = selectAIHistory(history, { maxContextMessages: run.maxContextMessages });
    const queued = {
      ...run,
      userMessageId: contextMessages.at(-1)?.id,
      requestPayload: { ...run.requestPayload, contextMessages },
    };
    this.validateAssistantRun(placeholder, queued);
    return this.insertAssistantRun(client, placeholder, queued, position);
  }

  // The same room lock serializes removal, a delayed send and a choice submission.
  async wasPersonalInputRemoved(roomId: string, clientId: string, clientMessageId: string, db: PostgresQueryable = this.pool) {
    const result = await db.query(
      'SELECT 1 FROM personal_agent_removed_inputs WHERE room_id = $1 AND client_id = $2 AND client_message_id = $3',
      [roomId, clientId, clientMessageId],
    );
    return result.rows.length > 0;
  }

  async appendMessageIdempotent(message: Message, assistant?: ChatPromptRun): Promise<IdempotentMessageAppendResult | null> {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [message.roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot append message to missing PostgreSQL room', { roomId: message.roomId, messageId: message.id });
          return null;
        }

        if (message.clientMessageId) {
          if (room.rows[0].personal_agent_owner_id &&
            await this.wasPersonalInputRemoved(message.roomId, message.clientId, message.clientMessageId, client)) {
            return { removed: true as const };
          }
          const existing = await client.query<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS}
            FROM room_messages
            WHERE room_id = $1 AND client_id = $2 AND client_message_id = $3
            LIMIT 1`,
            [message.roomId, message.clientId, message.clientMessageId]
          );
          if (existing.rows[0]) {
            return {
              room: mapRoom(room.rows[0]),
              message: mapMessage(existing.rows[0]),
              inserted: false,
            };
          }
        }

        // An already accepted message remains deliverable even if a pause won the next lock.
        if (room.rows[0].personal_agent_owner_id && message.codeAgentQueuedInput && message.clientMessageId
          && room.rows[0].personal_agent_task_control) return null;

        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [message.roomId]
        );
        const position = Number(nextPosition.rows[0]?.position || 0);
        const inserted = await client.query<MessageRow>(
          `${UPSERT_MESSAGE_SQL} RETURNING ${MESSAGE_COLUMNS}`,
          messageParams(message, position),
        );
        if (!inserted.rows[0]) {
          throw new Error(`Failed to append message ${message.id}`);
        }

        const prompt = mapMessage(inserted.rows[0]);
        let aiError: string | undefined;
        if (assistant) {
          // Keep an explicitly rejected prompt visible, but never commit half a run on process loss.
          await client.query('SAVEPOINT chat_prompt');
          try {
            const { run } = assistant;
            if (run.userMessageId !== prompt.id || run.roomId !== prompt.roomId || run.requestedByClientId !== prompt.clientId) {
              throw new Error('Assistant run does not match the saved prompt');
            }
            const history = await this.readChatHistory(client, prompt.roomId, position, run.maxContextMessages, prompt);
            const created = await this.queueChatHistory(client, assistant, history, position + 1);
            return { room: created.room, message: prompt, inserted: true, aiMessageId: created.message.id };
          } catch (error) {
            await client.query('ROLLBACK TO SAVEPOINT chat_prompt');
            this.logger.error('Failed to queue AI response for saved prompt', {
              error, roomId: prompt.roomId, messageId: prompt.id, runId: assistant.run.id,
            });
            aiError = 'Unable to queue AI response';
          }
        }

        const updatedRoom = await client.query<RoomRow>(
          `UPDATE rooms
          SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
            updated_at = NOW()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [message.roomId, message.timestamp]
        );
        this.logger.debug('Message appended to PostgreSQL', { roomId: message.roomId, messageId: message.id });
        return updatedRoom.rows[0]
          ? { room: mapRoom(updatedRoom.rows[0]), message: prompt, inserted: true, ...(aiError ? { aiError } : {}) }
          : null;
      });
    } catch (error) {
      this.logger.error('Error appending message to PostgreSQL', { error, roomId: message.roomId, messageId: message.id });
      return null;
    }
  }

  async appendMessageWithAtomicPosition(message: Message): Promise<Room | null> {
    return this.appendMessage(message);
  }

  async appendMediaMessageWithAsset(
    message: Message, asset: MediaAsset, mode?: 'complete-upload',
  ): Promise<MediaMessageAppendResult | 'conflict' | null> {
    const mediaMessage: Message = {
      ...message,
      messageType: 'media',
    };
    const mediaAsset: MediaAsset = {
      ...asset,
      roomId: mediaMessage.roomId,
      messageId: mediaMessage.id,
    };

    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [mediaMessage.roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot append media message to missing PostgreSQL room', { roomId: mediaMessage.roomId, messageId: mediaMessage.id, assetId: mediaAsset.id });
          return null;
        }

        // Under the room lock, consume the upload in the same transaction as its message.
        // A concurrent completion or expiry sweep can win the pending row, never both.
        if (mode === 'complete-upload') {
          const claimed = await client.query(
            `DELETE FROM pending_media_uploads p
             WHERE p.id = $1 AND p.room_id = $2 AND p.uploaded_by_client_id = $3
               AND p.object_key = $4 AND p.kind = $5 AND p.mime_type = $6 AND p.byte_size = $7
               AND p.expires_at > clock_timestamp()
               AND NOT EXISTS (SELECT 1 FROM media_assets a WHERE a.id = p.id OR a.object_key = p.object_key)
               AND NOT EXISTS (
                 SELECT 1 FROM room_messages
                 WHERE room_id = $2 AND client_id = $3 AND client_message_id = $8
               )`,
            [mediaAsset.id, mediaMessage.roomId, mediaMessage.clientId, mediaAsset.objectKey, mediaAsset.kind,
              mediaAsset.mimeType, mediaAsset.byteSize, mediaMessage.clientMessageId || null],
          );
          if (!claimed.rowCount) return 'conflict';
        }

        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [mediaMessage.roomId]
        );
        const position = Number(nextPosition.rows[0]?.position || 0);
        const inserted = await client.query<MessageRow>(
          `${UPSERT_MESSAGE_SQL} RETURNING ${MESSAGE_COLUMNS}`,
          messageParams(mediaMessage, position),
        );
        if (!inserted.rows[0]) {
          throw new Error(`Failed to append media message ${mediaMessage.id}`);
        }

        const savedAsset = await this.saveMediaAssetWithClient(client, mediaAsset, 'insert');
        if (!savedAsset) {
          throw new Error('Failed to save media asset');
        }

        const updatedRoom = await client.query<RoomRow>(
          `UPDATE rooms
          SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
            updated_at = NOW()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [mediaMessage.roomId, mediaMessage.timestamp]
        );
        const roomResult = updatedRoom.rows[0] ? mapRoom(updatedRoom.rows[0]) : null;
        if (!roomResult) {
          throw new Error('Failed to update room after media message append');
        }

        const savedMessage = this.attachMediaAssetsFromAssets([mapMessage(inserted.rows[0])], [savedAsset])[0];
        this.logger.debug('Media message and asset appended to PostgreSQL', { roomId: mediaMessage.roomId, messageId: mediaMessage.id, assetId: savedAsset.id, kind: savedAsset.kind });
        return { room: roomResult, message: savedMessage, asset: savedAsset };
      });
    } catch (error) {
      this.logger.error('Error appending PostgreSQL media message and asset', { error, roomId: mediaMessage.roomId, messageId: mediaMessage.id, assetId: mediaAsset.id });
      return null;
    }
  }

  async upsertMessage(message: Message): Promise<Room | null> {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [message.roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot upsert message for missing PostgreSQL room', { roomId: message.roomId, messageId: message.id });
          return null;
        }

        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [message.roomId]
        );
        const position = Number(nextPosition.rows[0]?.position || 0);
        await client.query(UPSERT_MESSAGE_SQL, messageParams(message, position));

        const updatedRoom = await client.query<RoomRow>(
          `UPDATE rooms
          SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
            updated_at = NOW()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [message.roomId, message.timestamp]
        );
        this.logger.debug('Message upserted in PostgreSQL', { roomId: message.roomId, messageId: message.id });
        return updatedRoom.rows[0] ? mapRoom(updatedRoom.rows[0]) : null;
      });
    } catch (error) {
      this.logger.error('Error upserting message in PostgreSQL', { error, roomId: message.roomId, messageId: message.id });
      return null;
    }
  }

  async claimAIMessageStream(
    roomId: string,
    messageId: string,
    ownership: AIStreamOwnership,
  ): Promise<AIStreamClaimResult> {
    if (!Number.isSafeInteger(ownership.fence) || ownership.fence <= 0 || !ownership.ownerId) {
      throw new Error('AI worker claim requires a positive fence and owner ID');
    }
    return this.transaction(async client => {
      const claimed = await client.query(
        `UPDATE room_messages
        SET ai_stream_owner_id = $3,
          ai_stream_fence = $4
        WHERE id = $1
          AND room_id = $2
          AND status = 'streaming'
          AND (
            ai_stream_fence < $4
            OR (ai_stream_fence = $4 AND ai_stream_owner_id = $3)
          )
        RETURNING id`,
        [messageId, roomId, ownership.ownerId, ownership.fence],
      );
      if (!claimed.rows[0]) return { outcome: 'obsolete' };

      const room = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1`,
        [roomId],
      );
      if (!room.rows[0]) return { outcome: 'obsolete' };
      return { outcome: 'claimed', room: mapRoom(room.rows[0]) };
    });
  }

  async finalizeAIMessage(
    message: Message,
    expectedOwnership: AIStreamOwnership,
  ): Promise<AITerminalTransitionResult> {
    if (message.status !== 'complete' && message.status !== 'error') {
      throw new Error('AI terminal transition requires complete or error status');
    }
    if (!Number.isSafeInteger(expectedOwnership.fence) || expectedOwnership.fence < 0) {
      throw new Error('AI terminal transition requires a non-negative ownership fence');
    }

    return this.transaction(async client => {
      const updated = await client.query<MessageRow>(
        `UPDATE room_messages
        SET content = $4,
          updated_at = COALESCE($6::timestamptz, $5::timestamptz),
          status = $7,
          is_error = $8,
          ai_model = $9::jsonb,
          usage = $10::jsonb,
          cost = $11::jsonb,
          ui_payload = $12::jsonb,
          model_step_id = $13,
          model_step_sequence = $14,
          ai_stream_owner_id = NULL
        WHERE id = $1
          AND room_id = $2
          AND status = 'streaming'
          AND ai_stream_owner_id IS NOT DISTINCT FROM $3
          AND ai_stream_fence = $15
        RETURNING ${MESSAGE_COLUMNS}`,
        [
          message.id,
          message.roomId,
          expectedOwnership.ownerId,
          message.content,
          message.timestamp,
          message.updatedAt || null,
          message.status,
          message.isError ?? null,
          toJsonb(message.aiModel),
          toJsonb(message.usage),
          toJsonb(message.cost),
          toJsonb(message.uiPayload),
          message.modelStepId || null,
          message.modelStepSequence ?? null,
          expectedOwnership.fence,
        ],
      );
      if (!updated.rows[0]) {
        return { outcome: 'obsolete' };
      }

      const room = await client.query<RoomRow>(
        `UPDATE rooms
        SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
          updated_at = NOW()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [message.roomId, message.updatedAt || message.timestamp],
      );
      if (!room.rows[0]) {
        throw new Error(`AI terminal transition lost room ${message.roomId}`);
      }
      return {
        outcome: 'applied',
        room: mapRoom(room.rows[0]),
        message: mapMessage(updated.rows[0]),
      };
    });
  }

  async updateMessageContent(roomId: string, messageId: string, updatedContent: string, updatedAt = new Date().toISOString()) {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot update message for missing PostgreSQL room', { roomId, messageId });
          return null;
        }

        const updated = await client.query<MessageRow>(
          `UPDATE room_messages
          SET content = $3,
            updated_at = $4,
            ui_payload = NULL
          WHERE room_id = $1 AND id = $2
          RETURNING ${MESSAGE_COLUMNS}`,
          [roomId, messageId, updatedContent, updatedAt]
        );
        if (updated.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), found: false };
        }

        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        if (!updatedRoom) {
          return null;
        }

        this.logger.debug('Message updated in PostgreSQL', { roomId, messageId });
        return { room: updatedRoom, found: true, updatedMessage: mapMessage(updated.rows[0]) };
      });
    } catch (error) {
      this.logger.error('Error updating message in PostgreSQL', { error, roomId, messageId });
      return null;
    }
  }

  async setMessageReaction(
    roomId: string,
    messageId: string,
    clientId: string,
    reaction: 'like' | 'dislike' | null,
  ) {
    try {
      return await this.transaction(async transaction => {
        const room = await transaction.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId],
        );
        if (room.rows.length === 0) {
          return null;
        }

        const updated = await transaction.query<MessageRow>(
          `UPDATE room_messages AS target
          SET reactions = COALESCE(
              (
                SELECT jsonb_agg(existing.reaction ORDER BY existing.ordinality)
                FROM jsonb_array_elements(target.reactions)
                  WITH ORDINALITY AS existing(reaction, ordinality)
                WHERE existing.reaction->>'clientId' <> $3
              ),
              '[]'::jsonb
            ) || CASE
              WHEN $4::text IS NULL THEN '[]'::jsonb
              ELSE jsonb_build_array(jsonb_build_object('clientId', $3, 'type', $4::text))
            END
          WHERE room_id = $1 AND id = $2
          RETURNING ${MESSAGE_COLUMNS}`,
          [roomId, messageId, clientId, reaction],
        );

        if (updated.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), found: false };
        }

        return {
          room: mapRoom(room.rows[0]),
          found: true,
          updatedMessage: mapMessage(updated.rows[0]),
        };
      });
    } catch (error) {
      this.logger.error('Error updating message reaction in PostgreSQL', { error, roomId, messageId, clientId });
      return null;
    }
  }

  // The caller holds the room lock. Pick one exact ID before taking a message
  // lock so SKIP LOCKED cannot advance past a claimed or locked continuation.
  private async personalAgentQueueState(client: PostgresClient, room: RoomRow) {
    const result = await client.query<{ id: string | null; continuation: boolean; blocked: boolean }>(`WITH latest AS (
        SELECT id, status FROM room_agent_turns WHERE room_id = $1 ORDER BY started_at DESC, id DESC LIMIT 1
      ), resumable AS (
        SELECT id FROM latest WHERE status = 'complete' OR (status = 'cancelled' AND id = $3)
      ), work AS (
        SELECT continuation_message_id AS message_id, answered_at IS NULL OR continuation_pending AS pending
        FROM personal_agent_input_requests
        WHERE client_id = $2 AND room_id = $1 AND turn_id = (SELECT id FROM resumable)
        UNION ALL
        SELECT data->>'taskContinuationMessageId', data->>'status' IN ('awaiting_review','executing')
          OR NOT (data ? 'taskContinuationMessageId' OR data ? 'taskOutcomeRecorded')
        FROM personal_google_records
        WHERE client_id = $2 AND kind = 'action' AND data->>'sourceRoomId' = $1
          AND data->>'sourceTurnId' = (SELECT id FROM resumable)
      ), head AS (
        SELECT message.id, EXISTS (SELECT 1 FROM work WHERE message_id = message.id) AS continuation
        FROM room_messages message
        WHERE message.room_id = $1 AND message.code_agent_queued_input->>'state' IN ('queued','starting','steering')
        ORDER BY continuation DESC, message.position LIMIT 1
      )
      SELECT (SELECT id FROM head) AS id, COALESCE((SELECT continuation FROM head), false) AS continuation,
        EXISTS (SELECT 1 FROM latest WHERE status = 'running')
          OR EXISTS (SELECT 1 FROM work WHERE pending)
          OR EXISTS (SELECT 1 FROM code_agent_room_leases WHERE room_id = $1 AND expires_at > clock_timestamp())
        AS blocked`,
    [room.id, room.personal_agent_owner_id, room.personal_agent_resumed_turn_id ?? null]);
    return result.rows[0];
  }

  // Look up the durable association, including messages queued before the UI
  // marker was added. A user's own message may have exactly the same text.
  private async isPersonalAgentContinuation(client: PostgresClient, room: RoomRow, messageId: string) {
    if (!room.personal_agent_owner_id) return false;
    const result = await client.query(`SELECT 1 FROM personal_agent_input_requests
        WHERE client_id = $1 AND room_id = $2 AND continuation_message_id = $3
      UNION ALL SELECT 1 FROM personal_google_records
        WHERE client_id = $1 AND kind = 'action' AND data->>'sourceRoomId' = $2
          AND data->>'taskContinuationMessageId' = $3 LIMIT 1`,
    [room.personal_agent_owner_id, room.id, messageId]);
    return result.rows.length > 0;
  }

  async updateCodeAgentQueuedMessage(
    roomId: string,
    messageId: string,
    update: CodeAgentQueueMessageUpdate
  ) {
    const updatedAt = update.updatedAt || new Date().toISOString();
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          return null;
        }

        if (room.rows[0].personal_agent_owner_id &&
          (update.queuedInput?.state === 'steering' || update.content?.trim().startsWith(jevActionPrefix))) return null;
        if (update.expectedState === 'queued' && await this.isPersonalAgentContinuation(client, room.rows[0], messageId)) {
          return null;
        }
        const updated = await client.query<MessageRow>(
          `UPDATE room_messages
          SET code_agent_queued_input = $5::jsonb,
            updated_at = $4,
            content = CASE WHEN $6::boolean THEN $7 ELSE content END
          WHERE room_id = $1
            AND id = $2
            AND code_agent_queued_input->>'state' = $3
          RETURNING ${MESSAGE_COLUMNS}`,
          [
            roomId,
            messageId,
            update.expectedState,
            updatedAt,
            toJsonb(update.queuedInput),
            update.content !== undefined,
            update.content || '',
          ]
        );
        if (updated.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), found: false };
        }

        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        return updatedRoom
          ? { room: updatedRoom, found: true, updatedMessage: mapMessage(updated.rows[0]) }
          : null;
      });
    } catch (error) {
      this.logger.error('Error transitioning PostgreSQL queued code-agent message', { error, roomId, messageId, expectedState: update.expectedState });
      return null;
    }
  }

  async materializeCodeAgentQueuedMessage(
    roomId: string,
    messageId: string,
    expectedState: CodeAgentQueueState,
    turnId?: string,
    insertedAt = new Date().toISOString()
  ) {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          return null;
        }

        const updated = await client.query<MessageRow>(
          `WITH next_position AS (
            SELECT COALESCE(MAX(position), -1) + 1 AS position
            FROM room_messages
            WHERE room_id = $1
          )
          UPDATE room_messages
          SET position = next_position.position,
            timestamp = $5,
            updated_at = $5,
            turn_id = $4,
            code_agent_queued_input = NULL
          FROM next_position
          WHERE room_id = $1
            AND id = $2
            AND code_agent_queued_input->>'state' = $3
          RETURNING ${MESSAGE_COLUMNS}`,
          [roomId, messageId, expectedState, turnId || null, insertedAt]
        );
        if (updated.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), found: false };
        }

        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        return updatedRoom
          ? { room: updatedRoom, found: true, updatedMessage: mapMessage(updated.rows[0]) }
          : null;
      });
    } catch (error) {
      this.logger.error('Error materializing PostgreSQL queued code-agent message', { error, roomId, messageId, expectedState, turnId });
      return null;
    }
  }

  async materializeCodeAgentQueuedMessageForTurn(
    roomId: string,
    messageId: string,
    expectedState: CodeAgentQueueState,
    claim: CodeAgentTurnClaim,
    insertedAt = new Date().toISOString(),
  ): Promise<MessageUpdateResult | null> {
    if (roomId !== claim.roomId) {
      throw new Error('Queued code-agent message does not match its turn claim');
    }
    return this.transaction(async client => {
      const room = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
        [roomId],
      );
      if (!room.rows[0]) return null;
      if (!await this.lockCodeAgentTurnClaim(client, claim)) {
        return { room: mapRoom(room.rows[0]), found: false };
      }

      const nextPosition = await client.query<{ position: number | string }>(
        'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
        [roomId],
      );
      const updated = await client.query<MessageRow>(
        `UPDATE room_messages
        SET position = $5,
          timestamp = $6::timestamptz,
          updated_at = $6::timestamptz,
          turn_id = $4,
          code_agent_queued_input = NULL
        WHERE room_id = $1
          AND id = $2
          AND code_agent_queued_input->>'state' = $3
        RETURNING ${MESSAGE_COLUMNS}`,
        [
          roomId,
          messageId,
          expectedState,
          claim.turnId,
          Number(nextPosition.rows[0]?.position || 0),
          insertedAt,
        ],
      );
      if (!updated.rows[0]) {
        return { room: mapRoom(room.rows[0]), found: false };
      }
      const updatedRoom = await this.updateRoomLastActivityFromMessages(
        client,
        roomId,
        toIsoString(room.rows[0].created_at),
      );
      return updatedRoom
        ? { room: updatedRoom, found: true, updatedMessage: mapMessage(updated.rows[0]) }
        : null;
    });
  }

  async claimNextCodeAgentQueuedMessage(roomId: string, updatedAt = new Date().toISOString(), retryRejected?: CodeAgentQueueRetryCheck) {
    try {
      const claim = (checked?: Message) => this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0 || room.rows[0].personal_agent_task_control) {
          return null;
        }

        const personal = room.rows[0].personal_agent_owner_id;
        const next = personal ? await this.personalAgentQueueState(client, room.rows[0]) : undefined;
        if (personal && (next?.blocked || !next?.id)) return null;
        const queued = await client.query<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS}
          FROM room_messages
          WHERE room_id = $1 AND code_agent_queued_input->>'state' = 'queued'
            AND ($2::text IS NULL OR id = $2)
          ORDER BY position ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
          [roomId, next?.id ?? null]
        );
        if (queued.rows.length === 0) {
          return null;
        }
        const message = mapMessage(queued.rows[0]);
        if (!message.codeAgentQueuedInput) {
          return null;
        }
        const { lastError } = message.codeAgentQueuedInput;
        if (checked) {
          // A competing claim, pause or change of head invalidates the earlier check.
          if (message.id !== checked.id || message.clientId !== checked.clientId || personal !== checked.clientId ||
              message.updatedAt !== checked.updatedAt || lastError !== checked.codeAgentQueuedInput?.lastError ||
              message.codeAgentQueuedInput.updatedAt !== checked.codeAgentQueuedInput?.updatedAt) return null;
        } else if (retryRejected && personal === message.clientId && room.rows[0].creator_id === personal &&
                   (lastError === AI_MODEL_ACCESS_ERRORS.credits || lastError === AI_MODEL_ACCESS_ERRORS.limit ||
                    lastError === AI_MODEL_ACCESS_ERRORS.membership)) {
          const task = room.rows[0].personal_agent_goal_id || (await client.query(
            'SELECT 1 FROM personal_agent_tasks WHERE room_id=$1 AND client_id=$2', [roomId, personal]
          )).rowCount;
          if (task) return { room: mapRoom(room.rows[0]), message };
        }
        const claimedInput = {
          ...message.codeAgentQueuedInput,
          ...(next?.continuation ? { personalAgentContinuation: true as const } : {}),
          state: 'starting' as const,
          updatedAt,
          lastError: undefined,
        };
        const claimed = await client.query<MessageRow>(
          `UPDATE room_messages
          SET code_agent_queued_input = $3::jsonb, updated_at = $4
          WHERE room_id = $1 AND id = $2 AND code_agent_queued_input->>'state' = 'queued'
          RETURNING ${MESSAGE_COLUMNS}`,
          [roomId, message.id, toJsonb(claimedInput), updatedAt]
        );
        if (claimed.rows.length === 0) {
          return null;
        }
        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        return updatedRoom ? { room: updatedRoom, message: mapMessage(claimed.rows[0]) } : null;
      });
      const result = await claim();
      if (!retryRejected || result?.message.codeAgentQueuedInput?.state !== 'queued') return result;
      // Entitlement lookup uses its own transaction. Release the room and connection first.
      if (!await retryRejected(result.room, result.message)) return null;
      return await claim(result.message);
    } catch (error) {
      this.logger.error('Error claiming PostgreSQL queued code-agent message', { error, roomId });
      return null;
    }
  }

  async deleteCodeAgentQueuedMessage(
    roomId: string,
    messageId: string,
    expectedState: CodeAgentQueueState = 'queued'
  ) {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          return null;
        }
        if (await this.isPersonalAgentContinuation(client, room.rows[0], messageId)) return null;
        const deleted = await client.query<{ client_id: string; client_message_id: string | null }>(
          `DELETE FROM room_messages
          WHERE room_id = $1 AND id = $2 AND code_agent_queued_input->>'state' = $3
          RETURNING client_id, client_message_id`,
          [roomId, messageId, expectedState]
        );
        if (deleted.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), deleted: false };
        }
        const removed = deleted.rows[0];
        if (room.rows[0].personal_agent_owner_id && removed.client_message_id) {
          await client.query(
            `INSERT INTO personal_agent_removed_inputs (room_id, client_id, client_message_id)
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [roomId, removed.client_id, removed.client_message_id],
          );
        }
        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        return updatedRoom ? { room: updatedRoom, deleted: true } : null;
      });
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL queued code-agent message', { error, roomId, messageId, expectedState });
      return null;
    }
  }

  async findRoomsWithQueuedCodeAgentMessages(): Promise<string[]> {
    try {
      const result = await this.pool.query<{ room_id: string }>(
        `SELECT DISTINCT message.room_id
        FROM room_messages message JOIN rooms room ON room.id=message.room_id
        WHERE message.code_agent_queued_input->>'state' = 'queued' AND room.personal_agent_task_control IS NULL`
      );
      return result.rows.map(row => row.room_id);
    } catch (error) {
      this.logger.error('Error finding PostgreSQL rooms with queued code-agent messages', { error });
      throw error;
    }
  }

  async recoverStaleCodeAgentQueuedMessages(
    staleBefore: string,
    updatedAt = new Date().toISOString(),
  ): Promise<number> {
    try {
      const result = await this.pool.query(
        `UPDATE room_messages AS message
        SET code_agent_queued_input =
            jsonb_set(
              jsonb_set(
                jsonb_set(
                  message.code_agent_queued_input,
                  '{state}',
                  to_jsonb('queued'::text),
                  true
                ),
                '{updatedAt}',
                to_jsonb($2::text),
                true
              ),
              '{lastError}',
              to_jsonb(
                CASE message.code_agent_queued_input->>'state'
                  WHEN 'steering' THEN 'The active turn ended before the steer input was inserted'
                  ELSE 'The queued turn did not finish starting and was restored'
                END
              ),
              true
            ),
          updated_at = $2::timestamptz
        WHERE message.code_agent_queued_input->>'state' IN ('starting', 'steering')
          AND message.updated_at <= $1::timestamptz
          AND NOT EXISTS (
            SELECT 1
            FROM code_agent_room_leases AS lease
            WHERE lease.room_id = message.room_id
              AND lease.expires_at > clock_timestamp()
          )`,
        [staleBefore, updatedAt],
      );
      return result.rowCount || 0;
    } catch (error) {
      this.logger.error('Error recovering stale PostgreSQL code-agent queue states', {
        error,
        staleBefore,
      });
      throw error;
    }
  }

  async deleteMessageById(roomId: string, messageId: string) {
    let orphanedObjectKeys: string[] = [];
    try {
      const result = await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot delete message for missing PostgreSQL room', { roomId, messageId });
          return null;
        }

        // Remove the asset row first, while message_id still links it; the
        // room_messages FK would otherwise SET NULL and strand both the row and
        // its S3 object.
        const orphaned = await client.query<{ object_key: string }>(
          'DELETE FROM media_assets WHERE room_id = $1 AND message_id = $2 RETURNING object_key',
          [roomId, messageId]
        );

        const deleted = await client.query<{ id: string }>(
          'DELETE FROM room_messages WHERE room_id = $1 AND id = $2 RETURNING id',
          [roomId, messageId]
        );
        if (deleted.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), deleted: false };
        }

        orphanedObjectKeys = orphaned.rows.map(row => row.object_key);

        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        if (!updatedRoom) {
          return null;
        }

        this.logger.debug('Message deleted from PostgreSQL', { roomId, messageId });
        return { room: updatedRoom, deleted: true };
      });

      await this.deleteOrphanedMediaObjects(orphanedObjectKeys);
      return result;
    } catch (error) {
      this.logger.error('Error deleting message from PostgreSQL', { error, roomId, messageId });
      return null;
    }
  }

  // The room lock protects both the cut and the new turn. Older continuations
  // can have a durable source but no queue marker on the message itself.
  private async hasProtectedPersonalInput(client: PostgresClient, room: RoomRow, from: number) {
    const result = await client.query(
      `SELECT 1 FROM room_messages
        WHERE room_id = $1 AND client_id = $2 AND position >= $3 AND message_type = 'text'
          AND (code_agent_queued_input->>'state' IS NOT NULL
            OR starts_with(ltrim(content, E' \\t\\r\\n'), $4)
            OR id IN (
              SELECT continuation_message_id FROM personal_agent_input_requests WHERE room_id = $1 AND client_id = $2
              UNION ALL SELECT data->>'taskContinuationMessageId' FROM personal_google_records
                WHERE client_id = $2 AND kind = 'action' AND data->>'sourceRoomId' = $1
            )) LIMIT 1`,
      [room.id, room.personal_agent_owner_id, from, jevActionPrefix],
    );
    return result.rows.length > 0;
  }

  private async personalReplacementTarget(client: PostgresClient, room: RoomRow, change: PersonalAgentHistoryReplacement) {
    const target = (await client.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM room_messages
        WHERE room_id = $1 AND id = $2 AND turn_id IS NOT DISTINCT FROM $3`,
      [room.id, change.messageId, change.turnId ?? null],
    )).rows[0];
    if (!target) return null;

    let prompt = target;
    let cut = Number(target.position) + 1;
    if (change.kind === 'retry') {
      if (target.message_type !== 'ai') return null;
      // A reply may span multiple text segments and tool calls. Keep the
      // question even when it shares the answer's turn ID.
      cut = Number(target.position);
      if (target.turn_id) {
        const first = await client.query<{ position: string }>(
          `SELECT min(position) AS position FROM room_messages WHERE room_id = $1 AND turn_id = $2
            AND message_type IN ('ai', 'tool_call', 'tool_result', 'sandbox_status')`,
          [room.id, target.turn_id],
        );
        cut = Number(first.rows[0].position);
      }
      prompt = (await client.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE room_id = $1 AND position < $2
          AND message_type NOT IN ('media', 'sticker') ORDER BY position DESC LIMIT 1`,
        [room.id, cut],
      )).rows[0];
      if (!prompt || (prompt.turn_id && prompt.turn_id !== target.turn_id)) return null;
    }
    const content = (change.kind === 'edit' ? change.content : prompt.content).trim();
    if (prompt.message_type !== 'text' || prompt.client_id !== room.personal_agent_owner_id
      || !content || content.startsWith(jevActionPrefix)
      || await this.hasProtectedPersonalInput(client, room, Number(prompt.position))) return null;

    const images = mapMessage(prompt).codeAgentImageMessageIds;
    if (images?.length) {
      const retained = await client.query(
        `SELECT image.id FROM room_messages image
          JOIN media_assets asset ON asset.room_id = image.room_id AND asset.message_id = image.id
          WHERE image.room_id = $1 AND image.client_id = $2 AND image.id = ANY($3::text[])
            AND image.position < $4 AND image.message_type = 'media' AND asset.kind = 'image'
            AND asset.byte_size <= $5 AND asset.mime_type = ANY($6::text[])`,
        [room.id, room.personal_agent_owner_id, images, cut, MAX_TURN_IMAGE_BYTES, TURN_IMAGE_MIME_TYPES],
      );
      if (retained.rows.length !== images.length) return null;
    }
    return { id: prompt.id, edit: change.kind === 'edit' ? content : null, cut, hasImages: Boolean(images?.length) };
  }

  private async deleteMessageSuffix(client: PostgresClient, roomId: string, from: number) {
    // Delete asset rows before the FK clears message_id. Delete objects after commit.
    const orphaned = await client.query<{ object_key: string }>(
      `DELETE FROM media_assets
        WHERE room_id = $1 AND message_id IN (
          SELECT id FROM room_messages WHERE room_id = $1 AND position >= $2
        ) RETURNING object_key`,
      [roomId, from],
    );
    await client.query('DELETE FROM room_messages WHERE room_id = $1 AND position >= $2', [roomId, from]);
    return orphaned.rows.map(row => row.object_key);
  }

  private async truncateMessages(
    roomId: string,
    messageId: string,
    mode: 'before' | 'after',
    assistant?: ChatPromptRun,
    edit?: { content: string; updatedAt: string },
  ): Promise<MessageUpdateAndTruncateResult | null> {
    let orphanedObjectKeys: string[] = [];
    try {
      const result = await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId],
        );
        if (!room.rows.length) return null;
        const target = await client.query<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE room_id = $1 AND id = $2`,
          [roomId, messageId],
        );
        if (!target.rows.length) {
          const messages = assistant ? [] : await this.readMessagesByRoomInTransaction(client, roomId);
          return { room: mapRoom(room.rows[0]), messages, targetFound: false };
        }

        const position = Number(target.rows[0].position);
        if (room.rows[0].personal_agent_owner_id) {
          const next = await this.personalAgentQueueState(client, room.rows[0]);
          const blocked = { room: mapRoom(room.rows[0]), messages: [], targetFound: true, blocked: true };
          if (room.rows[0].personal_agent_task_control || next.blocked || next.id) return blocked;
          const from = mode === 'after' ? position : (await client.query<{ position: string }>(
            `SELECT position FROM room_messages WHERE room_id = $1 AND position < $2
              AND client_id = $3 AND message_type = 'text' ORDER BY position DESC LIMIT 1`,
            [roomId, position, room.rows[0].personal_agent_owner_id],
          )).rows[0]?.position;
          if (from == null || edit?.content.trim().startsWith(jevActionPrefix)
            || await this.hasProtectedPersonalInput(client, room.rows[0], Number(from))) return blocked;
        }
        const history = assistant ? await this.readChatHistory(
          client, roomId, position, assistant.run.maxContextMessages,
          mode === 'after' ? mapMessage(target.rows[0]) : undefined,
        ) : undefined;
        if (assistant) {
          const { run } = assistant;
          if (run.roomId !== roomId || !run.requestPayload) throw new Error('Invalid replacement request');
          const prompt = history?.at(-1);
          if (prompt?.codeAgentImageMessageIds?.length && prompt.clientId === run.requestedByClientId
            && !supportsChatImages(run.requestPayload.model)) {
            return { room: mapRoom(room.rows[0]), messages: [], targetFound: true, imageModelRequired: true };
          }
        }

        let updatedMessage: Message | undefined;
        if (edit) {
          const updated = await client.query<MessageRow>(
            `UPDATE room_messages SET content = $3, updated_at = $4, ui_payload = NULL
             WHERE room_id = $1 AND id = $2 RETURNING ${MESSAGE_COLUMNS}`,
            [roomId, messageId, edit.content, edit.updatedAt],
          );
          if (!updated.rows.length) throw new Error('Missing message during edit');
          updatedMessage = mapMessage(updated.rows[0]);
          if (history) history[history.length - 1] = updatedMessage;
        }

        const nextPosition = mode === 'before' ? position : position + 1;
        orphanedObjectKeys = await this.deleteMessageSuffix(client, roomId, nextPosition);

        // A replacement must either queue successfully or roll back the entire edit and deletion.
        if (assistant && history) {
          const created = await this.queueChatHistory(client, assistant, history, nextPosition);
          return { room: created.room, messages: history, updatedMessage, targetFound: true, aiMessageId: created.message.id };
        }
        const updatedRoom = await this.updateRoomLastActivityFromMessages(client, roomId, toIsoString(room.rows[0].created_at));
        if (!updatedRoom) throw new Error('Lost room during history truncation');
        const messages = await this.readMessagesByRoomInTransaction(client, roomId);
        return { room: updatedRoom, messages, targetFound: true, ...(updatedMessage ? { updatedMessage } : {}) };
      });

      await this.deleteOrphanedMediaObjects(orphanedObjectKeys);
      return result;
    } catch (error) {
      this.logger.error('Error truncating messages in PostgreSQL', { error, roomId, messageId, mode });
      return null;
    }
  }

  truncateBeforeMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
    return this.truncateMessages(roomId, messageId, 'before', assistant);
  }

  truncateAfterMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
    return this.truncateMessages(roomId, messageId, 'after', assistant);
  }

  updateMessageAndTruncateAfter(
    roomId: string, messageId: string, content: string, updatedAt = new Date().toISOString(), assistant?: ChatPromptRun,
  ) {
    return this.truncateMessages(roomId, messageId, 'after', assistant, { content, updatedAt });
  }

  async saveMessageHistory(roomId: string, messages: Message[]): Promise<Room | null> {
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot save message history for missing PostgreSQL room', { roomId });
          return null;
        }

        await client.query('DELETE FROM room_messages WHERE room_id = $1', [roomId]);
        for (const [index, message] of messages.entries()) {
          await client.query(UPSERT_MESSAGE_SQL, messageParams({ ...message, roomId }, index));
        }

        const lastActivityAt = getLatestMessageTimestamp(messages) || toIsoString(room.rows[0].created_at);
        const updatedRoom = await client.query<RoomRow>(
          `UPDATE rooms
          SET last_activity_at = $2,
            updated_at = NOW()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [roomId, lastActivityAt]
        );
        this.logger.debug('Message history saved to PostgreSQL', { roomId, count: messages.length });
        return updatedRoom.rows[0] ? mapRoom(updatedRoom.rows[0]) : null;
      });
    } catch (error) {
      this.logger.error('Error saving message history to PostgreSQL', { error, roomId });
      return null;
    }
  }

  async clearRoomMessages(roomId: string): Promise<number> {
    let orphanedObjectKeys: string[] = [];
    let orphanedCheckpointObjectKeys: string[] = [];
    try {
      const deleted = await this.transaction(async client => {
        // Lock the room before collecting assets, just as appends lock it before
        // inserting messages. A concurrent append must be entirely in or out of the clear.
        const room = await client.query<{ personal_agent_owner_id: string | null }>(
          'UPDATE rooms SET code_agent_workspace_revision_id = NULL WHERE id = $1 RETURNING personal_agent_owner_id',
          [roomId],
        );
        const owner = room.rows[0]?.personal_agent_owner_id;
        if (owner) {
          await client.query(
            `INSERT INTO personal_agent_removed_inputs (room_id, client_id, client_message_id)
             SELECT room_id, client_id, client_message_id FROM room_messages
             WHERE room_id = $1 AND client_id = $2 AND client_message_id IS NOT NULL
               AND code_agent_queued_input->>'state' IN ('queued', 'starting')
               AND code_agent_queued_input->>'personalAgentContinuation' IS DISTINCT FROM 'true'
             ON CONFLICT DO NOTHING`,
            [roomId, owner],
          );
        }

        const orphaned = await client.query<{ object_key: string }>(
          'DELETE FROM media_assets WHERE room_id = $1 RETURNING object_key',
          [roomId]
        );
        orphanedObjectKeys = orphaned.rows.map(row => row.object_key);
        const checkpoints = await client.query<{ object_key: string }>(
          `SELECT DISTINCT workspace_checkpoint->>'objectKey' AS object_key
          FROM room_agent_turns
          WHERE room_id = $1
            AND workspace_checkpoint->>'objectKey' IS NOT NULL
          UNION SELECT object_key FROM personal_agent_results WHERE room_id = $1
          UNION SELECT object_key FROM personal_agent_browser_observations WHERE room_id = $1`,
          [roomId],
        );
        orphanedCheckpointObjectKeys = checkpoints.rows.map(row => row.object_key);

        await client.query('DELETE FROM code_agent_workspace_revisions WHERE room_id = $1', [roomId]);
        await client.query('DELETE FROM personal_agent_browser_sessions WHERE room_id = $1', [roomId]);
        await client.query('DELETE FROM room_agent_turns WHERE room_id = $1', [roomId]);
        const result = await client.query('DELETE FROM room_messages WHERE room_id = $1', [roomId]);
        const removed = result.rowCount || 0;
        if (removed > 0) {
          await client.query(
            `UPDATE rooms
            SET last_activity_at = created_at,
              updated_at = NOW()
            WHERE id = $1`,
            [roomId]
          );
        }
        return removed;
      });

      await this.deleteOrphanedMediaObjects(orphanedObjectKeys);
      await this.deleteOrphanedCheckpointObjects(orphanedCheckpointObjectKeys);
      return deleted;
    } catch (error) {
      this.logger.error('Error clearing PostgreSQL room messages', { error, roomId });
      throw error;
    }
  }

  async readMessageByClientMessageId(roomId: string, clientId: string, clientMessageId: string): Promise<Message | null> {
    const result = await this.pool.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM room_messages
       WHERE room_id = $1 AND client_id = $2 AND client_message_id = $3`,
      [roomId, clientId, clientMessageId],
    );
    if (!result.rows.length) return null;
    const [message] = await this.attachMediaAssetsWithQueryable(this.pool, roomId, result.rows.map(mapMessage));
    return message;
  }

  async readMessagesByRoom(roomId: string, messageIds?: string[]): Promise<Message[]> {
    try {
      const result = await this.pool.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
        FROM room_messages
        WHERE room_id = $1${messageIds ? ' AND id = ANY($2::text[])' : ''}
        ORDER BY position ASC, timestamp ASC`,
        messageIds ? [roomId, messageIds] : [roomId]
      );
      const messages = result.rows.map(mapMessage);
      return orderMessageBatches(messageIds
        ? await this.attachMediaAssetsWithQueryable(this.pool, roomId, messages)
        : await this.attachMediaAssets(roomId, messages));
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room messages', { error, roomId });
      return [];
    }
  }

  async readMessageDates(roomId: string, timeZone: string) {
    const result = await this.pool.query<{ day: string }>(
      `SELECT DISTINCT to_char(timestamp AT TIME ZONE $2, 'YYYY-MM-DD') AS day
       FROM room_messages WHERE room_id = $1 ORDER BY day`,
      [roomId, timeZone]
    );
    return result.rows.map(row => row.day);
  }

  async readMessageContext(roomId: string, cursor: MessageHistoryCursor): Promise<MessageContext> {
    return this.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const limit = 80;
      if ('before' in cursor) {
        const page = await this.readMessagePageWithQueryable(client, roomId, { beforeMessageId: cursor.before, limit });
        return { ...page, hasNewer: true };
      }

      let anchorId: string | undefined;
      let start: number;
      if ('date' in cursor) {
        const { rows } = await client.query<{ id: string; position: string }>(
          `SELECT id, position FROM room_messages
           WHERE room_id = $1 AND (timestamp AT TIME ZONE $2)::date = $3::date
           ORDER BY position LIMIT 1`,
          [roomId, cursor.timeZone, cursor.date]
        );
        if (!rows.length) return { roomId, messages: [], hasMore: false, hasNewer: false };
        anchorId = rows[0].id;
        start = Number(rows[0].position);
      } else {
        start = cursor.after + 1;
      }

      // Pick the exclusive upper bound in the same units as normal chat pagination.
      // A date jump leaves half the page for the conversation before the anchor.
      const boundary = await client.query<{ id: string }>(
        `SELECT (array_agg(id ORDER BY position))[1] AS id
         FROM room_messages WHERE room_id = $1 AND position >= $2
         GROUP BY CASE
           WHEN turn_id IS NOT NULL THEN 'turn:' || turn_id
           WHEN client_batch_id IS NOT NULL THEN 'batch:' || client_id || ':' || client_batch_id
           ELSE 'message:' || id
         END
         ORDER BY MIN(position) OFFSET $3 LIMIT 1`,
        [roomId, start, anchorId ? limit / 2 : limit - 1]
      );
      const beforeMessageId = boundary.rows[0]?.id;
      const page = await this.readMessagePageWithQueryable(client, roomId, { beforeMessageId, limit });
      return { ...page, anchorId, hasNewer: Boolean(beforeMessageId) };
    });
  }

  async readMessagePageByRoom(roomId: string, options: RoomMessagePageOptions = {}) {
    try {
      return await this.readMessagePageWithQueryable(this.pool, roomId, options);
    } catch (error) {
      if (error instanceof RoomPaginationBoundaryExpiredError) throw error;
      this.logger.error('Error reading PostgreSQL room message page', { error, roomId, options });
      return { roomId, messages: [], hasMore: false };
    }
  }

  async readRoomSnapshot(roomId: string, options: RoomMessagePageOptions = {}): Promise<RoomSnapshot> {
    return this.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const page = await this.readMessagePageWithQueryable(client, roomId, options);
      const stream = await client.query<{ head_seq: number | string }>(
        'SELECT head_seq FROM room_event_streams WHERE room_id = $1',
        [roomId]
      );
      if (!page.room) {
        throw new Error(`Cannot read a snapshot for missing room ${roomId}`);
      }
      return {
        roomId,
        room: page.room,
        messages: page.messages,
        turns: page.turns,
        hasMore: page.hasMore,
        oldestMessageId: page.oldestMessageId,
        snapshotSeq: Number(stream.rows[0]?.head_seq || 0),
      };
    });
  }

  async readRoomEventHead(roomId: string): Promise<number> {
    const result = await this.pool.query<{ head_seq: number | string }>(
      'SELECT head_seq FROM room_event_streams WHERE room_id = $1',
      [roomId]
    );
    return Number(result.rows[0]?.head_seq || 0);
  }

  async canReadRoomEvents(roomId: string, clientId: string): Promise<boolean> {
    const result = await this.pool.query<{ allowed: boolean }>(
      `SELECT (
        EXISTS (
          SELECT 1 FROM room_members
          INNER JOIN rooms ON rooms.id = room_members.room_id
          WHERE room_id = $1 AND client_id = $2
            AND (rooms.personal_agent_owner_id IS NULL OR rooms.personal_agent_owner_id = $2)
        )
        OR EXISTS (
          SELECT 1 FROM room_event_streams
          WHERE room_id = $1 AND $2 = ANY(deleted_reader_ids)
        )
      ) AS allowed`,
      [roomId, clientId],
    );
    return Boolean(result.rows[0]?.allowed);
  }

  async readRoomMemberClientIds(roomId: string, clientIds: string[]): Promise<Set<string>> {
    if (clientIds.length === 0) return new Set();
    const result = await this.pool.query<{ client_id: string }>(
      `SELECT client_id FROM room_members INNER JOIN rooms ON rooms.id = room_members.room_id
      WHERE room_id = $1 AND client_id = ANY($2::text[])
        AND (rooms.personal_agent_owner_id IS NULL OR rooms.personal_agent_owner_id = room_members.client_id)`,
      [roomId, clientIds],
    );
    return new Set(result.rows.map(row => row.client_id));
  }

  async readRoomEvents(roomId: string, options: RoomEventPageOptions): Promise<RoomEventPage> {
    const afterSeq = Number(options.afterSeq);
    const limit = Math.min(500, Math.max(1, Math.floor(options.limit || 100)));
    const maxBytes = Math.min(1024 * 1024, Math.max(16 * 1024, Math.floor(options.maxBytes || 256 * 1024)));
    // Read the replay window and its payloads in the same statement. A concurrent
    // append or prune between separate reads can put an event beyond the reported
    // head or skip the first event in the page.
    const page = await this.pool.query<RoomEventRow & {
      head_seq: number | string;
      min_available_seq: number | string;
      deleted_at: string | Date | null;
    }>(
      `SELECT stream.head_seq, stream.min_available_seq, stream.deleted_at, events.*
      FROM room_event_streams AS stream
      LEFT JOIN LATERAL (
        SELECT room_id, seq, event_type, schema_version, payload, created_at
        FROM room_events
        WHERE room_id = stream.room_id
          AND (stream.deleted_at IS NOT NULL OR $2::bigint >= stream.min_available_seq - 1)
          AND seq > CASE WHEN stream.deleted_at IS NULL THEN $2::bigint
                         ELSE GREATEST($2::bigint, stream.head_seq - 1) END
        ORDER BY seq ASC
        LIMIT $3
      ) AS events ON TRUE
      WHERE stream.room_id = $1
      ORDER BY events.seq ASC`,
      [roomId, afterSeq, limit]
    );
    const stream = page.rows[0];
    const headSeq = Number(stream?.head_seq || 0);
    const minAvailableSeq = Number(stream?.min_available_seq || 1);
    // Deleted rooms have no snapshot, so even expired cursors get the final tombstone.
    if (afterSeq < minAvailableSeq - 1 && !stream?.deleted_at) {
      throw new RoomEventCursorExpiredError(roomId, afterSeq, minAvailableSeq);
    }
    if (afterSeq > headSeq) {
      throw new RoomEventCursorAheadError(roomId, afterSeq, headSeq);
    }

    const decoded = stream?.seq == null ? [] : this.decodeRoomEvents(page.rows);
    const events: RoomEvent[] = [];
    let usedBytes = 0;
    for (const event of decoded) {
      const eventBytes = Buffer.byteLength(JSON.stringify(event), 'utf8');
      if (events.length === 0 && eventBytes > maxBytes) {
        throw new RoomEventTooLargeError(roomId, event.seq, eventBytes, maxBytes);
      }
      if (usedBytes + eventBytes > maxBytes) break;
      events.push(event);
      usedBytes += eventBytes;
    }
    const lastSeq = events.length > 0 ? events[events.length - 1].seq : afterSeq;
    return {
      roomId,
      events,
      headSeq,
      minAvailableSeq,
      hasMore: lastSeq < headSeq,
    };
  }

  async readRoomEvent(roomId: string, seq: number): Promise<RoomEvent | null> {
    if (!Number.isSafeInteger(seq) || seq <= 0) return null;
    const result = await this.pool.query<RoomEventRow>(
      `SELECT room_id, seq, event_type, schema_version, payload, created_at
      FROM room_events
      WHERE room_id = $1 AND seq = $2
      LIMIT 1`,
      [roomId, seq]
    );
    return result.rows[0] ? this.decodeRoomEvents([result.rows[0]])[0] : null;
  }

  async pruneRoomEvents(options: RoomEventRetentionOptions): Promise<number> {
    return this.transaction(async client => {
      // Each stream retains a contiguous suffix. Its head gives the count cutoff
      // without ranking every event. Age can be out of order, so take the later
      // cutoff and advance only the streams that actually lose a prefix.
      const deleted = await client.query(
        `WITH candidates AS (
          SELECT room_id, MAX(seq) AS delete_through
          FROM room_events
          WHERE created_at < $1::timestamptz
          GROUP BY room_id
          UNION ALL
          SELECT room_id, head_seq - $2::bigint
          FROM room_event_streams
          WHERE head_seq - $2::bigint >= min_available_seq
        ), cutoffs AS (
          SELECT room_id, MAX(delete_through) AS delete_through
          FROM candidates
          GROUP BY room_id
        ), advanced AS (
          UPDATE room_event_streams AS stream
          SET min_available_seq = cutoffs.delete_through + 1, updated_at = NOW()
          FROM cutoffs
          WHERE stream.room_id = cutoffs.room_id AND stream.min_available_seq <= cutoffs.delete_through
          RETURNING stream.room_id, stream.min_available_seq
        )
        DELETE FROM room_events AS event
        USING advanced
        WHERE event.room_id = advanced.room_id AND event.seq < advanced.min_available_seq`,
        [options.olderThan, Math.max(1, Math.floor(options.maxEventsPerRoom))]
      );
      await client.query(
        `DELETE FROM room_event_streams AS stream
        WHERE stream.deleted_at IS NOT NULL
          AND stream.deleted_at < $1::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM room_events AS event WHERE event.room_id = stream.room_id
          )`,
        [options.olderThan],
      );
      return deleted.rowCount || 0;
    });
  }

  async beginCodeAgentTurn(input: CodeAgentTurnStartInput): Promise<CodeAgentTurnStartResult> {
    if (
      input.turn.id !== input.placeholder.turnId
      || input.turn.roomId !== input.roomId
      || input.placeholder.roomId !== input.roomId
      || input.turn.status !== 'running'
      || input.placeholder.status !== 'streaming'
      || !input.ownerId
      || !Number.isFinite(input.leaseTtlMs)
      || input.leaseTtlMs <= 0
    ) {
      throw new Error('Invalid atomic code-agent turn start');
    }

    let orphanedObjectKeys: string[] = [];
    try {
      const result = await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [input.roomId],
        );
        if (!room.rows[0]) return { outcome: 'missing_room' as const };
        if (room.rows[0].personal_agent_task_control) return { outcome: 'busy' as const };
        let continuation = false;
        if (room.rows[0].personal_agent_owner_id) {
          const next = await this.personalAgentQueueState(client, room.rows[0]);
          if (next.blocked || next.id !== (input.queuedMessageId ?? null)) return { outcome: 'busy' as const };
          continuation = next.continuation;
        }

        const change = input.personalReplacement;
        let replacement;
        if (change) {
          if (!room.rows[0].personal_agent_owner_id || input.personalChoice || input.queuedMessageId) {
            return { outcome: 'invalid_replacement' as const };
          }
          replacement = await this.personalReplacementTarget(client, room.rows[0], change);
          if (!replacement || (replacement.hasImages && input.turn.backend === 'codex')) {
            return { outcome: 'invalid_replacement' as const };
          }
        }

        if (input.personalChoice) {
          const { message } = input.personalChoice;
          if (input.queuedMessageId || !message.clientMessageId || message.roomId !== input.roomId
            || room.rows[0].personal_agent_owner_id !== message.clientId) return { outcome: 'queue_conflict' as const };
          if (await this.wasPersonalInputRemoved(input.roomId, message.clientId, message.clientMessageId, client)) {
            return { outcome: 'personal_input_removed' as const };
          }
          const existing = await client.query(
            'SELECT 1 FROM room_messages WHERE room_id = $1 AND client_id = $2 AND client_message_id = $3',
            [input.roomId, message.clientId, message.clientMessageId],
          );
          if (existing.rows.length) return { outcome: 'queue_conflict' as const };
        }

        let workspaceParentRevisionId: string | null = null;
        if (input.captureWorkspaceRevision) {
          const rootRevisionId = `root:${input.roomId}`;
          await client.query(
            `INSERT INTO code_agent_workspace_revisions (
              id, room_id, kind, traversable, created_at
            ) VALUES ($1, $2, 'root', TRUE, $3::timestamptz)
            ON CONFLICT (id) DO NOTHING`,
            [rootRevisionId, input.roomId, room.rows[0].created_at],
          );
          workspaceParentRevisionId = room.rows[0].code_agent_workspace_revision_id || rootRevisionId;
        }

        let queuedMessage: MessageRow | undefined;
        if (input.queuedMessageId) {
          const queued = await client.query<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS}
            FROM room_messages
            WHERE room_id = $1
              AND id = $2
              AND code_agent_queued_input->>'state' = 'starting'
            FOR UPDATE`,
            [input.roomId, input.queuedMessageId],
          );
          queuedMessage = queued.rows[0];
          if (!queuedMessage) return { outcome: 'queue_conflict' as const };
        }

        const lease = await client.query<CodeAgentRoomLeaseRow>(
          `INSERT INTO code_agent_room_leases (room_id, turn_id, owner_id, fence, expires_at)
          VALUES ($1, $2, $3, 1, $4::timestamptz + ($5::bigint * interval '1 millisecond'))
          ON CONFLICT (room_id) DO UPDATE SET
            turn_id = EXCLUDED.turn_id,
            owner_id = EXCLUDED.owner_id,
            fence = code_agent_room_leases.fence + 1,
            expires_at = EXCLUDED.expires_at
          WHERE code_agent_room_leases.expires_at <= $4::timestamptz
          RETURNING room_id, turn_id, owner_id, fence, expires_at`,
          [input.roomId, input.turn.id, input.ownerId, input.now, Math.floor(input.leaseTtlMs)],
        );
        const leaseRow = lease.rows[0];
        if (!leaseRow) return { outcome: 'busy' as const };

        let materializedPrompt: Message | undefined;
        if (replacement) {
          const saved = await client.query<MessageRow>(
            `UPDATE room_messages SET turn_id = $3, content = COALESCE($4, content),
                updated_at = CASE WHEN $4::text IS NULL THEN updated_at ELSE $5 END,
                ui_payload = CASE WHEN $4::text IS NULL THEN ui_payload END
              WHERE room_id = $1 AND id = $2 RETURNING ${MESSAGE_COLUMNS}`,
            [input.roomId, replacement.id, input.turn.id, replacement.edit, input.now],
          );
          if (!saved.rows[0]) throw new Error('Missing personal prompt during replacement');
          materializedPrompt = mapMessage(saved.rows[0]);
          orphanedObjectKeys = await this.deleteMessageSuffix(client, input.roomId, replacement.cut);
        } else if (queuedMessage && input.queuedMessageId) {
          const nextPosition = await client.query<{ position: number | string }>(
            `SELECT COALESCE(MAX(position), -1) + 1 AS position
            FROM room_messages
            WHERE room_id = $1`,
            [input.roomId],
          );
          const materialized = await client.query<MessageRow>(
            `UPDATE room_messages
            SET position = $3,
              timestamp = $4::timestamptz,
              updated_at = $4::timestamptz,
              turn_id = $5,
              code_agent_queued_input = CASE WHEN $6::boolean THEN code_agent_queued_input ||
                jsonb_build_object('state', 'started', 'turnId', $5::text, 'updatedAt', $4::timestamptz,
                  'personalAgentContinuation', TRUE) END
            WHERE room_id = $1
              AND id = $2
              AND code_agent_queued_input->>'state' = 'starting'
            RETURNING ${MESSAGE_COLUMNS}`,
            [
              input.roomId,
              input.queuedMessageId,
              Number(nextPosition.rows[0]?.position || 0),
              input.now,
              input.turn.id,
              continuation,
            ],
          );
          if (!materialized.rows[0]) {
            throw new Error(`Queued code-agent input ${input.queuedMessageId} lost its start claim`);
          }
          materializedPrompt = mapMessage(materialized.rows[0]);
        }

        // Do not publish the selection, the user message or the placeholder separately.
        let choicePrompt: string | undefined;
        if (input.personalChoice) {
          choicePrompt = await input.personalChoice.accept(personalComputerRecords(client));
        }
        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [input.roomId],
        );
        let position = Number(nextPosition.rows[0].position);
        if (input.personalChoice) {
          const prompt = { ...input.personalChoice.message, turnId: input.turn.id };
          const saved = await client.query<MessageRow>(
            `${INSERT_MESSAGE_ROW_SQL} RETURNING ${MESSAGE_COLUMNS}`,
            messageParams(prompt, position++),
          );
          materializedPrompt = mapMessage(saved.rows[0]);
        }
        const placeholder = await client.query<MessageRow>(
          `${INSERT_MESSAGE_ROW_SQL} RETURNING ${MESSAGE_COLUMNS}`,
          messageParams(input.placeholder, position),
        );
        if (!placeholder.rows[0]) throw new Error('Failed to insert code-agent placeholder');

        const turn = await client.query<RoomAgentTurnRow>(
          `INSERT INTO room_agent_turns (
            ${ROOM_AGENT_TURN_COLUMNS},
            lease_owner,
            lease_fence
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21
          )
          RETURNING ${ROOM_AGENT_TURN_COLUMNS}`,
          [
            input.turn.id,
            input.turn.roomId,
            input.turn.status,
            input.turn.startedAt,
            input.turn.completedAt || null,
            input.turn.finalMessageId || null,
            input.turn.backend,
            input.turn.assistantName,
            input.turn.phase || null,
            input.turn.phaseMessage || null,
            input.turn.lastHeartbeatAt || null,
            input.turn.updatedAt,
            input.backendSessionIdBefore || null,
            input.backendLastTurnIdBefore || null,
            null,
            null,
            null,
            workspaceParentRevisionId,
            null,
            input.ownerId,
            Number(leaseRow.fence),
          ],
        );
        if (!turn.rows[0]) throw new Error('Failed to insert code-agent turn');

        const updatedRoom = await client.query<RoomRow>(
          `UPDATE rooms
          SET code_agent_status = 'running',
            code_agent_session_id = CASE WHEN $4 THEN NULL ELSE code_agent_session_id END,
            code_agent_last_turn_id = CASE WHEN $4 THEN NULL ELSE code_agent_last_turn_id END,
            code_agent_workspace_revision_id = COALESCE(code_agent_workspace_revision_id, $3),
            last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
            updated_at = clock_timestamp()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [input.roomId, input.now, workspaceParentRevisionId, Boolean(replacement)],
        );
        if (!updatedRoom.rows[0]) throw new Error('Failed to mark code-agent room running');

        return {
          outcome: 'started' as const,
          room: mapRoom(updatedRoom.rows[0]),
          turn: mapRoomAgentTurn(turn.rows[0]),
          placeholder: withAIStreamRecoveryMetadata(
            mapMessage(placeholder.rows[0]),
            placeholder.rows[0].ai_stream_owner_id || undefined,
            Number(placeholder.rows[0].ai_stream_fence),
          ),
          lease: mapCodeAgentRoomLease(leaseRow),
          ...(materializedPrompt ? { materializedPrompt } : {}),
          ...(choicePrompt ? { choicePrompt } : {}),
        };
      });
      // Object storage must not hold up the first heartbeat of the new lease.
      if (orphanedObjectKeys.length) void this.deleteOrphanedMediaObjects(orphanedObjectKeys);
      return result;
    } catch (error) {
      this.logger.error('Error starting atomic PostgreSQL code-agent turn', {
        error,
        roomId: input.roomId,
        turnId: input.turn.id,
        messageId: input.placeholder.id,
      });
      throw error;
    }
  }

  async updateCodeAgentTurn(turn: RoomAgentTurn, claim: CodeAgentTurnClaim): Promise<RoomAgentTurn | null> {
    if (
      turn.id !== claim.turnId
      || turn.roomId !== claim.roomId
      || turn.status !== 'running'
      || !claim.ownerId
      || !Number.isSafeInteger(claim.fence)
      || claim.fence <= 0
    ) {
      throw new Error('Invalid fenced code-agent turn update');
    }

    const result = await this.pool.query<RoomAgentTurnRow>(
      `UPDATE room_agent_turns AS turn
      SET phase = $5,
        phase_message = $6,
        last_heartbeat_at = $7::timestamptz,
        updated_at = $8::timestamptz
      WHERE turn.id = $1
        AND turn.room_id = $2
        AND turn.status = 'running'
        AND turn.lease_owner = $3
        AND turn.lease_fence = $4
        AND EXISTS (
          SELECT 1
          FROM code_agent_room_leases AS lease
          WHERE lease.room_id = turn.room_id
            AND lease.turn_id = turn.id
            AND lease.owner_id = $3
            AND lease.fence = $4
            AND lease.expires_at > clock_timestamp()
        )
      RETURNING ${ROOM_AGENT_TURN_COLUMNS}`,
      [
        turn.id,
        turn.roomId,
        claim.ownerId,
        claim.fence,
        turn.phase || null,
        turn.phaseMessage || null,
        turn.lastHeartbeatAt || null,
        turn.updatedAt,
      ],
    );
    return result.rows[0] ? mapRoomAgentTurn(result.rows[0]) : null;
  }

  async appendCodeAgentMessage(
    message: Message,
    claim: CodeAgentTurnClaim,
    cost?: AICost | null,
  ): Promise<CodeAgentMessageMutationResult> {
    if (message.roomId !== claim.roomId || message.turnId !== claim.turnId) {
      throw new Error('Code-agent message does not match its turn claim');
    }

    return this.transaction(async client => {
      const room = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
        [claim.roomId],
      );
      if (!room.rows[0] || !await this.lockCodeAgentTurnClaim(client, claim)) {
        return { outcome: 'stale' as const };
      }

      const nextPosition = await client.query<{ position: number | string }>(
        'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
        [message.roomId],
      );
      const inserted = await client.query<MessageRow>(
        `${INSERT_MESSAGE_ROW_SQL} RETURNING ${MESSAGE_COLUMNS}`,
        messageParams(message, Number(nextPosition.rows[0]?.position || 0)),
      );
      if (!inserted.rows[0]) throw new Error(`Failed to append code-agent message ${message.id}`);

      const roomCostTotal = await this.incrementRoomAICostWithClient(client, message.roomId, cost);
      const updatedRoom = await client.query<RoomRow>(
        `UPDATE rooms
        SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
          updated_at = clock_timestamp()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [message.roomId, message.timestamp],
      );
      if (!updatedRoom.rows[0]) throw new Error(`Code-agent append lost room ${message.roomId}`);
      return {
        outcome: 'applied' as const,
        room: mapRoom(updatedRoom.rows[0]),
        message: mapMessage(inserted.rows[0]),
        roomCostTotal,
      };
    });
  }

  async finalizeCodeAgentMessage(
    message: Message,
    expectedOwnership: AIStreamOwnership,
    claim: CodeAgentTurnClaim,
    cost?: AICost | null,
  ): Promise<CodeAgentMessageMutationResult> {
    if (
      message.roomId !== claim.roomId
      || message.turnId !== claim.turnId
      || (message.status !== 'complete' && message.status !== 'error')
    ) {
      throw new Error('Invalid fenced code-agent message finalization');
    }

    return this.transaction(async client => {
      const room = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
        [claim.roomId],
      );
      if (!room.rows[0] || !await this.lockCodeAgentTurnClaim(client, claim)) {
        return { outcome: 'stale' as const };
      }

      const updated = await this.finalizeAIMessageWithClient(client, message, expectedOwnership);
      if (!updated) return { outcome: 'obsolete' as const };

      const roomCostTotal = await this.incrementRoomAICostWithClient(client, message.roomId, cost);
      const updatedRoom = await client.query<RoomRow>(
        `UPDATE rooms
        SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
          updated_at = clock_timestamp()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [message.roomId, message.updatedAt || message.timestamp],
      );
      if (!updatedRoom.rows[0]) throw new Error(`Code-agent finalization lost room ${message.roomId}`);
      return {
        outcome: 'applied' as const,
        room: mapRoom(updatedRoom.rows[0]),
        message: mapMessage(updated),
        roomCostTotal,
      };
    });
  }

  async finishCodeAgentTurn(input: CodeAgentTurnTerminalInput): Promise<CodeAgentTurnTerminalResult> {
    const { claim } = input;
    if (
      !claim.ownerId
      || !Number.isSafeInteger(claim.fence)
      || claim.fence <= 0
      || (input.message && (
        input.message.roomId !== claim.roomId
        || input.message.turnId !== claim.turnId
        || (input.message.status !== 'complete' && input.message.status !== 'error')
        || !input.expectedMessageOwnership
      ))
      || (input.appendMessage && (
        input.message !== undefined
        || (input.outcome !== 'error' && input.outcome !== 'cancelled')
        || input.appendMessage.roomId !== claim.roomId
        || input.appendMessage.turnId !== claim.turnId
        || input.appendMessage.clientId !== 'ai_assistant'
        || input.appendMessage.messageType !== 'ai'
        || input.appendMessage.status !== 'error'
        || input.appendMessage.isError !== true
        || !input.appendMessage.content.trim()
        || input.deleteMessageIds?.includes(input.appendMessage.id)
      ))
    ) {
      throw new Error('Invalid atomic code-agent terminal transition');
    }

    return this.transaction(async client => {
      const roomLock = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
        [claim.roomId],
      );
      if (!roomLock.rows[0] || !await this.lockCodeAgentTurnClaim(client, claim)) {
        return { outcome: 'stale' as const };
      }

      let savedMessage: Message | undefined;
      let actualOutcome = input.outcome;
      let finalizationObsoleted = false;
      if (input.message && input.expectedMessageOwnership) {
        const updated = await this.finalizeAIMessageWithClient(
          client,
          input.message,
          input.expectedMessageOwnership,
        );
        if (!updated) {
          actualOutcome = 'cancelled';
          finalizationObsoleted = true;
        } else {
          savedMessage = mapMessage(updated);
        }
      } else if (input.appendMessage) {
        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [claim.roomId],
        );
        const inserted = await client.query<MessageRow>(
          `${INSERT_MESSAGE_ROW_SQL} RETURNING ${MESSAGE_COLUMNS}`,
          messageParams(input.appendMessage, Number(nextPosition.rows[0]?.position || 0)),
        );
        if (!inserted.rows[0]) {
          throw new Error(`Failed to append terminal code-agent message ${input.appendMessage.id}`);
        }
        savedMessage = mapMessage(inserted.rows[0]);
      }

      const deleteMessageIds = Array.from(new Set(input.deleteMessageIds || []))
        .filter(messageId => messageId && messageId !== savedMessage?.id);
      if (deleteMessageIds.length > 0) {
        const deleted = await client.query<{ id: string }>(
          `DELETE FROM room_messages
          WHERE room_id = $1
            AND turn_id = $2
            AND id = ANY($3::text[])
            AND status = 'streaming'
            AND content = ''
          RETURNING id`,
          [claim.roomId, claim.turnId, deleteMessageIds],
        );
        if ((deleted.rowCount || 0) !== deleteMessageIds.length) {
          throw new Error(`Refused unsafe code-agent segment cleanup for turn ${claim.turnId}`);
        }
      }

      const remainingStreaming = await client.query<{ id: string }>(
        `SELECT id
        FROM room_messages
        WHERE room_id = $1
          AND turn_id = $2
          AND status = 'streaming'
        FOR UPDATE`,
        [claim.roomId, claim.turnId],
      );
      if (remainingStreaming.rows.length > 0) {
        throw new Error(`Code-agent terminal transition left streaming messages for turn ${claim.turnId}`);
      }

      const danglingToolCalls = await client.query<{ id: string }>(
        `SELECT tool_call.id
        FROM room_messages AS tool_call
        WHERE tool_call.room_id = $1
          AND tool_call.turn_id = $2
          AND tool_call.message_type = 'tool_call'
          AND tool_call.tool_call_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM room_messages AS tool_result
            WHERE tool_result.room_id = tool_call.room_id
              AND tool_result.turn_id = tool_call.turn_id
              AND tool_result.message_type = 'tool_result'
              AND tool_result.tool_call_id = tool_call.tool_call_id
          )
        FOR UPDATE OF tool_call`,
        [claim.roomId, claim.turnId],
      );
      if (danglingToolCalls.rows.length > 0) {
        throw new Error(`Code-agent terminal transition left pending tools for turn ${claim.turnId}`);
      }

      const shouldSettleCost = actualOutcome === 'complete';
      const roomCostTotal = await this.incrementRoomAICostWithClient(
        client,
        claim.roomId,
        shouldSettleCost ? input.cost : null,
      );
      const roomStatus = actualOutcome === 'complete' || actualOutcome === 'cancelled'
        ? 'idle'
        : 'error';
      let room = await client.query<RoomRow>(
        `UPDATE rooms
        SET code_agent_status = $2,
          code_agent_session_id = CASE
            WHEN $2 = 'idle' AND $3::text IS NOT NULL THEN $3
            ELSE code_agent_session_id
          END,
          code_agent_last_turn_id = CASE
            WHEN $2 = 'idle' AND $3::text IS NOT NULL THEN $4
            ELSE code_agent_last_turn_id
          END,
          last_activity_at = GREATEST(last_activity_at, $5::timestamptz),
          updated_at = clock_timestamp()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [claim.roomId, roomStatus, input.sessionId || null, input.backendTurnId || null, input.completedAt],
      );
      if (!room.rows[0]) throw new Error(`Code-agent terminal transition lost room ${claim.roomId}`);

      const finalMessageId = actualOutcome === 'cancelled'
        ? null
        : (savedMessage?.id || input.finalMessageId || null);
      let turn = await client.query<RoomAgentTurnRow>(
        `UPDATE room_agent_turns
        SET status = $5,
          completed_at = $6::timestamptz,
          final_message_id = $7,
          phase = NULL,
          phase_message = NULL,
          last_heartbeat_at = $6::timestamptz,
          updated_at = $6::timestamptz,
          backend_session_id_after = $8,
          backend_turn_id_after = $9,
          workspace_checkpoint = $10::jsonb
        WHERE id = $1
          AND room_id = $2
          AND status = 'running'
          AND lease_owner = $3
          AND lease_fence = $4
        RETURNING ${ROOM_AGENT_TURN_COLUMNS}`,
        [
          claim.turnId,
          claim.roomId,
          claim.ownerId,
          claim.fence,
          actualOutcome,
          input.completedAt,
          finalMessageId,
          input.sessionId || null,
          input.backendTurnId || null,
          toJsonb(input.workspaceCheckpoint),
        ],
      );
      if (!turn.rows[0]) throw new Error(`Code-agent turn ${claim.turnId} lost its terminal fence`);
      const paused = room.rows[0].personal_agent_task_control === 'paused';
      if (savedMessage && room.rows[0].personal_agent_owner_id && room.rows[0].personal_agent_thread_kind === 'task'
        && actualOutcome !== 'cancelled' && (!room.rows[0].personal_agent_task_control || paused)) {
        const inputs = await client.query<{ question: string; continuation_pending: boolean }>(`SELECT question, continuation_pending
          FROM personal_agent_input_requests WHERE room_id = $1 AND turn_id = $2 AND (answered_at IS NULL OR continuation_pending)
          ORDER BY created_at, id`, [claim.roomId, claim.turnId]);
        const question = inputs.rows.find(input => !input.continuation_pending);
        const reviews=await client.query<RoundReviewRow>(`SELECT id, data FROM personal_google_records WHERE client_id=$1 AND kind='action' AND data->>'sourceRoomId'=$2 AND data->>'sourceTurnId'=$3`,[room.rows[0].personal_agent_owner_id,claim.roomId,claim.turnId]);
        const pendingInput=actualOutcome==='complete' && !!question;
        const pendingReview=actualOutcome==='complete' && reviews.rows.some(item=>['awaiting_review','executing'].includes(item.data.status));
        const pendingOutcome = actualOutcome === 'complete' && (inputs.rows.some(input => input.continuation_pending)
          || reviews.rows.some(item => !item.data.taskContinuationMessageId && !item.data.taskOutcomeRecorded));
        // A pause can arrive after the runner's final check. Record its real result
        // only if no further work is being held for resume.
        const publish = !paused || (!inputs.rows.length && !reviews.rows.length && !(await client.query(
          `SELECT 1 FROM room_messages WHERE room_id = $1 AND code_agent_queued_input->>'state' IN ('queued','starting','steering') LIMIT 1`,
          [claim.roomId],
        )).rows.length);
        // A quick approval can finish while the proposing model is still running.
        // Its receipt must continue the task before publishing the final outcome.
        if (publish && (!pendingOutcome || pendingInput || pendingReview)) await this.insertPersonalNotification(client, {
          id: `task:${savedMessage.id}`, clientId: room.rows[0].personal_agent_owner_id,
          eventKey: `task:${savedMessage.id}`, kind: actualOutcome!=='complete'?'task_error':pendingInput?'task_input':pendingReview?'task_review':'task_complete',
          title: actualOutcome!=='complete'?'Task needs attention':pendingInput?'Your details are needed':pendingReview?'Ready for your review':room.rows[0].name,
          body: pendingInput?question.question:pendingReview?room.rows[0].name:savedMessage.content.slice(0,500), roomId: claim.roomId, createdAt: input.completedAt,
        });
        if (publish && actualOutcome === 'complete' && !pendingInput && !pendingOutcome && room.rows[0].personal_agent_goal_id) {
          await client.query(`UPDATE personal_agent_goals SET milestones = milestones || $3::jsonb,
              updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 millisecond')
            WHERE id = $1 AND client_id = $2 AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(milestones) milestone WHERE milestone->>'id' = $4
            )`,[room.rows[0].personal_agent_goal_id,room.rows[0].personal_agent_owner_id,JSON.stringify([{id:claim.roomId,title:room.rows[0].name,done:true}]),claim.roomId]);
        }
      }
      if (room.rows[0].personal_agent_owner_id && actualOutcome === 'error') {
        const failed = await this.finishFailedPersonalRound(client, room.rows[0].personal_agent_owner_id,
          claim.roomId, claim.turnId, input.completedAt, !!savedMessage);
        if (failed) room.rows[0] = failed;
      } else if (room.rows[0].personal_agent_owner_id && actualOutcome === 'cancelled'
        && !paused && room.rows[0].personal_agent_resumed_turn_id !== claim.turnId) {
        await client.query(`UPDATE personal_agent_input_requests SET continuation_pending = FALSE
          WHERE room_id = $1 AND turn_id = $2 AND continuation_pending`, [claim.roomId, claim.turnId]);
      }

      if (turn.rows[0].workspace_parent_revision_id) {
        const parentRevisionId = turn.rows[0].workspace_parent_revision_id;
        const revisionId = `turn:${claim.turnId}`;
        const checkpoint = input.workspaceCheckpoint;
        const traversable = Boolean(
          checkpoint?.status === 'ready'
          && checkpoint.manifest
          && checkpoint.manifest.files.every(file => file.restorable)
          && (checkpoint.manifest.files.length === 0 || Boolean(checkpoint.objectKey))
        );
        await client.query(
          `INSERT INTO code_agent_workspace_revisions (
            id, room_id, parent_revision_id, kind, turn_id,
            backend_session_id, backend_last_turn_id, traversable, created_at
          ) VALUES ($1, $2, $3, 'turn', $4, $5, $6, $7, $8::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            revisionId,
            claim.roomId,
            parentRevisionId,
            claim.turnId,
            input.sessionId || null,
            input.backendTurnId || null,
            traversable,
            input.completedAt,
          ],
        );
        turn = await client.query<RoomAgentTurnRow>(
          `UPDATE room_agent_turns
          SET workspace_revision_id = $3
          WHERE id = $1 AND room_id = $2
          RETURNING ${ROOM_AGENT_TURN_COLUMNS}`,
          [claim.turnId, claim.roomId, revisionId],
        );
        if (!turn.rows[0]) throw new Error(`Code-agent turn ${claim.turnId} lost its workspace revision`);
        room = await client.query<RoomRow>(
          `UPDATE rooms
          SET code_agent_workspace_revision_id = $3,
            updated_at = clock_timestamp()
          WHERE id = $1
            AND code_agent_workspace_revision_id = $2
          RETURNING ${ROOM_COLUMNS}`,
          [claim.roomId, parentRevisionId, revisionId],
        );
        if (!room.rows[0]) {
          throw new Error(`Code-agent turn ${claim.turnId} lost the workspace revision head`);
        }
      }

      return {
        outcome: finalizationObsoleted ? 'obsolete' as const : 'applied' as const,
        room: mapRoom(room.rows[0]),
        turn: mapRoomAgentTurn(turn.rows[0]),
        ...(savedMessage ? { message: savedMessage } : {}),
        roomCostTotal,
      };
    });
  }

  async upsertRoomAgentTurn(turn: RoomAgentTurn): Promise<RoomAgentTurn | null> {
    try {
      const result = await this.pool.query<RoomAgentTurnRow>(
        `INSERT INTO room_agent_turns (${ROOM_AGENT_TURN_COLUMNS})
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL, NULL, NULL, NULL, NULL, NULL, NULL)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          completed_at = EXCLUDED.completed_at,
          final_message_id = EXCLUDED.final_message_id,
          backend = EXCLUDED.backend,
          assistant_name = EXCLUDED.assistant_name,
          phase = EXCLUDED.phase,
          phase_message = EXCLUDED.phase_message,
          last_heartbeat_at = EXCLUDED.last_heartbeat_at,
          updated_at = EXCLUDED.updated_at
        RETURNING ${ROOM_AGENT_TURN_COLUMNS}`,
        [turn.id, turn.roomId, turn.status, turn.startedAt, turn.completedAt || null, turn.finalMessageId || null, turn.backend, turn.assistantName, turn.phase || null, turn.phaseMessage || null, turn.lastHeartbeatAt || null, turn.updatedAt]
      );
      return result.rows[0] ? mapRoomAgentTurn(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error upserting PostgreSQL room agent turn', { error, roomId: turn.roomId, turnId: turn.id });
      throw error;
    }
  }

  async readRoomAgentTurns(roomId: string, turnIds?: string[]): Promise<RoomAgentTurn[]> {
    if (turnIds && turnIds.length === 0) return [];
    try {
      const result = turnIds
        ? await this.pool.query<RoomAgentTurnRow>(
          `SELECT ${ROOM_AGENT_TURN_COLUMNS} FROM room_agent_turns WHERE room_id = $1 AND id = ANY($2::text[]) ORDER BY started_at ASC, id ASC`,
          [roomId, turnIds]
        )
        : await this.pool.query<RoomAgentTurnRow>(
          `SELECT ${ROOM_AGENT_TURN_COLUMNS} FROM room_agent_turns WHERE room_id = $1 ORDER BY started_at ASC, id ASC`,
          [roomId]
        );
      return result.rows.map(mapRoomAgentTurn);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room agent turns', { error, roomId });
      return [];
    }
  }

  async readCodeAgentWorkspaceActivity(roomId: string, commandLimit = 20) {
    const limit = Math.min(100, Math.max(1, Math.floor(commandLimit || 20)));
    try {
      const [summaryResult, toolIdsResult] = await Promise.all([
        this.pool.query<{
          tool_calls: number | string;
          tool_results: number | string;
          tool_errors: number | string;
          last_tool_name: string | null;
        }>(
          `SELECT
            COUNT(*) FILTER (WHERE message_type = 'tool_call') AS tool_calls,
            COUNT(*) FILTER (WHERE message_type = 'tool_result') AS tool_results,
            COUNT(*) FILTER (WHERE message_type = 'tool_result' AND is_error = TRUE) AS tool_errors,
            (
              SELECT recent.tool_name
              FROM room_messages AS recent
              WHERE recent.room_id = $1
                AND recent.message_type IN ('tool_call', 'tool_result')
                AND recent.tool_name IS NOT NULL
              ORDER BY recent.position DESC
              LIMIT 1
            ) AS last_tool_name
          FROM room_messages
          WHERE room_id = $1
            AND message_type IN ('tool_call', 'tool_result')`,
          [roomId],
        ),
        this.pool.query<{ tool_call_id: string }>(
          `SELECT tool_call_id
          FROM room_messages
          WHERE room_id = $1
            AND message_type IN ('tool_call', 'tool_result')
            AND tool_call_id IS NOT NULL
          GROUP BY tool_call_id
          ORDER BY MAX(position) DESC
          LIMIT $2`,
          [roomId, limit],
        ),
      ]);
      const toolCallIds = toolIdsResult.rows.map(row => row.tool_call_id);
      const messageRows = toolCallIds.length > 0
        ? (await this.pool.query<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS}
            FROM room_messages
            WHERE room_id = $1
              AND tool_call_id = ANY($2::text[])
              AND message_type IN ('tool_call', 'tool_result')
            ORDER BY position ASC, timestamp ASC`,
            [roomId, toolCallIds],
          )).rows
        : [];
      const summary = summaryResult.rows[0];
      return {
        messages: orderMessageBatches(messageRows.map(mapMessage)),
        summary: {
          toolCalls: Number(summary?.tool_calls || 0),
          toolResults: Number(summary?.tool_results || 0),
          toolErrors: Number(summary?.tool_errors || 0),
          ...(summary?.last_tool_name ? { lastToolName: summary.last_tool_name } : {}),
        },
      };
    } catch (error) {
      this.logger.error('Error reading PostgreSQL code-agent workspace activity', { error, roomId, commandLimit: limit });
      return {
        messages: [],
        summary: { toolCalls: 0, toolResults: 0, toolErrors: 0 },
      };
    }
  }

  async readCodeAgentWorkspaceCheckpoint(roomId: string, turnId: string): Promise<{
    turn: RoomAgentTurn;
    backendSessionIdBefore?: string;
    backendLastTurnIdBefore?: string;
    checkpoint: CodeAgentWorkspaceCheckpointRecord;
  } | null> {
    const result = await this.pool.query<RoomAgentTurnRow>(
      `SELECT ${ROOM_AGENT_TURN_COLUMNS}
      FROM room_agent_turns
      WHERE room_id = $1 AND id = $2
      LIMIT 1`,
      [roomId, turnId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const checkpoint = parseJsonValue<CodeAgentWorkspaceCheckpointRecord>(row.workspace_checkpoint);
    if (!checkpoint || checkpoint.schemaVersion !== 1) return null;
    return {
      turn: mapRoomAgentTurn(row),
      ...(row.backend_session_id_before ? { backendSessionIdBefore: row.backend_session_id_before } : {}),
      ...(row.backend_last_turn_id_before ? { backendLastTurnIdBefore: row.backend_last_turn_id_before } : {}),
      checkpoint,
    };
  }

  async readCodeAgentCheckpointRestorePlan(
    roomId: string,
    turnId: string,
    targetBoundary: CodeAgentCheckpointBoundary = 'before',
  ): Promise<CodeAgentCheckpointRestorePlan | null> {
    const [roomResult, turnResult, revisionResult, checkpointResult] = await Promise.all([
      this.pool.query<Pick<RoomRow, 'code_agent_workspace_revision_id'>>(
        `SELECT code_agent_workspace_revision_id FROM rooms WHERE id = $1 LIMIT 1`,
        [roomId],
      ),
      this.pool.query<RoomAgentTurnRow>(
        `SELECT ${ROOM_AGENT_TURN_COLUMNS}
        FROM room_agent_turns
        WHERE room_id = $1 AND id = $2
        LIMIT 1`,
        [roomId, turnId],
      ),
      this.pool.query<CodeAgentWorkspaceRevisionRow>(
        `SELECT ${CODE_AGENT_WORKSPACE_REVISION_COLUMNS}
        FROM code_agent_workspace_revisions
        WHERE room_id = $1`,
        [roomId],
      ),
      this.pool.query<Pick<RoomAgentTurnRow, 'id' | 'workspace_checkpoint'>>(
        `SELECT id, workspace_checkpoint
        FROM room_agent_turns
        WHERE room_id = $1 AND workspace_checkpoint IS NOT NULL`,
        [roomId],
      ),
    ]);
    const selectedTurn = turnResult.rows[0];
    const currentRevisionId = roomResult.rows[0]?.code_agent_workspace_revision_id;
    if (!selectedTurn || !currentRevisionId || !selectedTurn.workspace_revision_id) return null;

    const revisions = new Map(
      revisionResult.rows.map(row => [row.id, row] as const),
    );
    const selectedRevision = revisions.get(selectedTurn.workspace_revision_id);
    const targetRevisionId = targetBoundary === 'after'
      ? selectedRevision?.id
      : selectedRevision?.parent_revision_id;
    if (!selectedRevision || selectedRevision.turn_id !== turnId || !targetRevisionId) return null;
    if (!revisions.has(currentRevisionId) || !revisions.has(targetRevisionId)) {
      throw new Error('Workspace revision graph is incomplete');
    }

    const sourcePath: CodeAgentWorkspaceRevisionRow[] = [];
    const sourceIndex = new Map<string, number>();
    const sourceVisited = new Set<string>();
    let cursor: string | null = currentRevisionId;
    while (cursor) {
      if (sourceVisited.has(cursor)) throw new Error('Workspace revision graph contains a cycle');
      sourceVisited.add(cursor);
      const revision = revisions.get(cursor);
      if (!revision) throw new Error(`Workspace revision ${cursor} is missing`);
      sourceIndex.set(cursor, sourcePath.length);
      sourcePath.push(revision);
      cursor = revision.parent_revision_id;
    }

    const targetBranch: CodeAgentWorkspaceRevisionRow[] = [];
    const targetVisited = new Set<string>();
    cursor = targetRevisionId;
    while (cursor && !sourceIndex.has(cursor)) {
      if (targetVisited.has(cursor)) throw new Error('Workspace revision graph contains a cycle');
      targetVisited.add(cursor);
      const revision = revisions.get(cursor);
      if (!revision) throw new Error(`Workspace revision ${cursor} is missing`);
      targetBranch.push(revision);
      cursor = revision.parent_revision_id;
    }
    if (!cursor) throw new Error('Workspace revision branches do not share a root');

    const commonAncestorIndex = sourceIndex.get(cursor);
    if (commonAncestorIndex === undefined) throw new Error('Workspace revision common ancestor is missing');
    const undoRevisions = sourcePath.slice(0, commonAncestorIndex);
    const redoRevisions = targetBranch.reverse();
    const traversedRevisions = [...undoRevisions, ...redoRevisions];
    const blockedRevision = traversedRevisions.find(revision => !revision.traversable);
    if (blockedRevision) {
      throw new Error(`Workspace history crosses incomplete revision ${blockedRevision.id}`);
    }

    const checkpointByTurnId = new Map<string, CodeAgentWorkspaceCheckpointRecord>();
    checkpointResult.rows.forEach(row => {
      const checkpoint = parseJsonValue<CodeAgentWorkspaceCheckpointRecord>(row.workspace_checkpoint);
      if (checkpoint?.schemaVersion === 1) checkpointByTurnId.set(row.id, checkpoint);
    });
    const toStep = (
      revision: CodeAgentWorkspaceRevisionRow,
      direction: CodeAgentCheckpointRestoreStep['direction'],
    ): CodeAgentCheckpointRestoreStep | null => {
      if (revision.kind !== 'turn') return null;
      if (!revision.turn_id) throw new Error(`Workspace revision ${revision.id} has no turn`);
      const checkpoint = checkpointByTurnId.get(revision.turn_id);
      if (
        !checkpoint
        || checkpoint.status !== 'ready'
        || !checkpoint.manifest
        || checkpoint.manifest.files.some(file => !file.restorable)
      ) {
        throw new Error(`Workspace revision ${revision.id} has no complete checkpoint`);
      }
      return {
        revisionId: revision.id,
        turnId: revision.turn_id,
        direction,
        checkpoint,
      };
    };
    const steps = [
      ...undoRevisions.map(revision => toStep(revision, 'before')),
      ...redoRevisions.map(revision => toStep(revision, 'after')),
    ].filter((step): step is CodeAgentCheckpointRestoreStep => Boolean(step));

    return {
      roomId,
      checkpointTurnId: turnId,
      targetBoundary,
      currentRevisionId,
      targetRevisionId,
      alreadyAtTarget: traversedRevisions.every(revision => revision.kind === 'restore'),
      targetBackend: selectedTurn.backend,
      ...((targetBoundary === 'before' ? selectedTurn.backend_session_id_before : selectedRevision.backend_session_id)
        ? { targetBackendSessionId: (targetBoundary === 'before' ? selectedTurn.backend_session_id_before : selectedRevision.backend_session_id)! }
        : {}),
      ...((targetBoundary === 'before' ? selectedTurn.backend_last_turn_id_before : selectedRevision.backend_last_turn_id)
        ? { targetBackendLastTurnId: (targetBoundary === 'before' ? selectedTurn.backend_last_turn_id_before : selectedRevision.backend_last_turn_id)! }
        : {}),
      steps,
    };
  }

  async commitCodeAgentCheckpointRestore(
    input: CodeAgentCheckpointRestoreCommitInput
  ): Promise<CodeAgentCheckpointRestoreCommitResult | null> {
    return this.transaction(async client => {
      const room = await client.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
        [input.roomId],
      );
      if (
        !room.rows[0]
        || room.rows[0].code_agent_status === 'running'
        || room.rows[0].code_agent_workspace_revision_id !== input.sourceRevisionId
      ) return null;
      const lease = await client.query<CodeAgentRoomLeaseRow>(
        `SELECT room_id, turn_id, owner_id, fence, expires_at
        FROM code_agent_room_leases
        WHERE room_id = $1
          AND turn_id = $2
          AND owner_id = $3
          AND fence = $4
          AND expires_at > clock_timestamp()
        FOR UPDATE`,
        [input.roomId, input.lease.turnId, input.lease.ownerId, input.lease.fence],
      );
      if (!lease.rows[0]) return null;
      const turn = await client.query<RoomAgentTurnRow>(
        `SELECT ${ROOM_AGENT_TURN_COLUMNS}
        FROM room_agent_turns
        WHERE room_id = $1
          AND id = $2
          AND workspace_checkpoint->>'status' = 'ready'
          AND (
            ($4 = 'before' AND workspace_parent_revision_id = $3)
            OR ($4 = 'after' AND workspace_revision_id = $3)
          )
        FOR UPDATE`,
        [input.roomId, input.checkpointTurnId, input.targetRevisionId, input.targetBoundary],
      );
      if (!turn.rows[0]) return null;

      const revision = await client.query<CodeAgentWorkspaceRevisionRow>(
        `INSERT INTO code_agent_workspace_revisions (
          id, room_id, parent_revision_id, kind, restore_id,
          restored_from_revision_id, restore_target_revision_id,
          backend_session_id, backend_last_turn_id, traversable, created_at
        ) VALUES ($1, $2, $3, 'restore', $4, $5, $3, $6, $7, TRUE, $8::timestamptz)
        RETURNING ${CODE_AGENT_WORKSPACE_REVISION_COLUMNS}`,
        [
          input.resultRevisionId,
          input.roomId,
          input.targetRevisionId,
          input.restoreId,
          input.sourceRevisionId,
          input.sessionId || null,
          input.lastTurnId || null,
          input.restoredAt,
        ],
      );
      if (!revision.rows[0]) throw new Error(`Checkpoint restore lost revision ${input.resultRevisionId}`);

      const updatedRoom = await client.query<RoomRow>(
        `UPDATE rooms
        SET code_agent_session_id = $2,
          code_agent_last_turn_id = $3,
          code_agent_workspace_revision_id = $4,
          code_agent_status = 'idle',
          updated_at = clock_timestamp()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [input.roomId, input.sessionId || null, input.lastTurnId || null, input.resultRevisionId],
      );
      if (!updatedRoom.rows[0]) throw new Error(`Checkpoint restore lost room ${input.roomId}`);
      await client.query(
        `INSERT INTO code_agent_checkpoint_restores (
          id, room_id, checkpoint_turn_id, restored_by_client_id,
          backend_session_id_after, backend_last_turn_id_after,
          restored_paths, conflict_paths, unavailable_paths, restored_at,
          source_revision_id, target_revision_id, result_revision_id, target_boundary
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::timestamptz, $11, $12, $13, $14)`,
        [
          input.restoreId,
          input.roomId,
          input.checkpointTurnId,
          input.restoredByClientId,
          input.sessionId || null,
          input.lastTurnId || null,
          JSON.stringify(input.restoredPaths),
          JSON.stringify(input.conflictPaths),
          JSON.stringify(input.unavailablePaths),
          input.restoredAt,
          input.sourceRevisionId,
          input.targetRevisionId,
          input.resultRevisionId,
          input.targetBoundary,
        ],
      );
      await client.query(
        `DELETE FROM code_agent_room_leases
        WHERE room_id = $1 AND turn_id = $2 AND owner_id = $3 AND fence = $4`,
        [input.roomId, input.lease.turnId, input.lease.ownerId, input.lease.fence],
      );
      return {
        room: mapRoom(updatedRoom.rows[0]),
        turn: mapRoomAgentTurn(turn.rows[0]),
        revision: mapCodeAgentWorkspaceRevision(revision.rows[0]),
      };
    });
  }

  async failInterruptedRoomAgentTurns(completedAt = new Date().toISOString()): Promise<number> {
    try {
      return await this.transaction(async client => {
        // Avoid locking healthy rooms while an interrupted task waits on its
        // receipts. Recheck the exact lease under lock before recovery.
        const candidates = await client.query<{
          id: string;
          room_id: string;
          personal_agent_owner_id: string | null;
          is_active_task: boolean;
          lease_owner: string | null;
          lease_fence: number | string | null;
        }>(
          `SELECT turn.id, turn.room_id, turn.lease_owner, turn.lease_fence, room.personal_agent_owner_id,
            room.personal_agent_task_control IS NULL AND (room.personal_agent_goal_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM personal_agent_tasks task WHERE task.room_id = room.id)) AS is_active_task
          FROM rooms room JOIN room_agent_turns turn ON turn.room_id = room.id
          WHERE turn.status = 'running' AND NOT EXISTS (
            SELECT 1 FROM code_agent_room_leases live
            WHERE live.room_id = room.id AND live.turn_id = turn.id
              AND (turn.lease_owner IS NULL OR live.owner_id = turn.lease_owner)
              AND (turn.lease_fence IS NULL OR live.fence = turn.lease_fence)
              AND live.expires_at > $1::timestamptz
          )
          ORDER BY room.id, turn.id
          FOR UPDATE OF room, turn SKIP LOCKED`, [completedAt],
        );
        const turnIds: string[] = [];
        for (const candidate of candidates.rows) {
          const lease = await client.query<{ live: boolean }>(
            `SELECT expires_at > $5::timestamptz AS live
            FROM code_agent_room_leases
            WHERE room_id = $1
              AND turn_id = $2
              AND ($3::text IS NULL OR owner_id = $3)
              AND ($4::bigint IS NULL OR fence = $4)
            FOR UPDATE`,
            [
              candidate.room_id,
              candidate.id,
              candidate.lease_owner,
              candidate.lease_fence === null ? null : Number(candidate.lease_fence),
              completedAt,
            ],
          );
          if (lease.rows[0]?.live) continue;

          await client.query(
            `DELETE FROM code_agent_room_leases
            WHERE room_id = $1
              AND turn_id = $2
              AND ($3::text IS NULL OR owner_id = $3)
              AND ($4::bigint IS NULL OR fence = $4)`,
            [
              candidate.room_id,
              candidate.id,
              candidate.lease_owner,
              candidate.lease_fence === null ? null : Number(candidate.lease_fence),
            ],
          );
          // Only an empty placeholder will be replaced by the interruption
          // message below. Partial output belongs in history, not the error.
          const recovered = await client.query<{ id: string }>(
            `UPDATE room_agent_turns
            SET status = 'error',
              final_message_id = CASE WHEN $3::boolean AND final_message_id IS NULL THEN (
                SELECT CASE WHEN btrim(content) = '' THEN id END
                FROM room_messages WHERE room_id = room_agent_turns.room_id AND turn_id = $1
                  AND message_type = 'ai' AND status = 'streaming'
                ORDER BY position DESC LIMIT 1
              ) ELSE final_message_id END,
              completed_at = $2::timestamptz,
              phase = NULL,
              phase_message = NULL,
              last_heartbeat_at = $2::timestamptz,
              updated_at = $2::timestamptz
            WHERE id = $1
              AND status = 'running'
            RETURNING id`,
            [candidate.id, completedAt, candidate.is_active_task],
          );
          if (!recovered.rows[0]) continue;
          turnIds.push(candidate.id);
          if (candidate.personal_agent_owner_id) {
            await this.finishFailedPersonalRound(client, candidate.personal_agent_owner_id,
              candidate.room_id, candidate.id, completedAt, false);
          }
        }
        if (turnIds.length > 0) {
          await client.query(
            `UPDATE room_messages
            SET content = CASE
                  WHEN btrim(content) = '' THEN 'Response interrupted.'
                  ELSE content
                END,
              status = 'error',
              is_error = true,
              ai_stream_owner_id = NULL,
              updated_at = $2::timestamptz
            WHERE turn_id = ANY($1::text[])
              AND message_type = 'ai'
              AND status = 'streaming'`,
            [turnIds, completedAt],
          );
        }
        return turnIds.length;
      });
    } catch (error) {
      this.logger.error('Error recovering interrupted PostgreSQL room agent turns', { error });
      throw error;
    }
  }

  async acquireCodeAgentRoomLease(
    roomId: string,
    turnId: string,
    ownerId: string,
    now: string,
    ttlMs: number
  ): Promise<CodeAgentRoomLease | null> {
    try {
      const result = await this.pool.query<CodeAgentRoomLeaseRow>(
        `INSERT INTO code_agent_room_leases (room_id, turn_id, owner_id, fence, expires_at)
        VALUES ($1, $2, $3, 1, $4::timestamptz + ($5::bigint * interval '1 millisecond'))
        ON CONFLICT (room_id) DO UPDATE SET
          turn_id = EXCLUDED.turn_id,
          owner_id = EXCLUDED.owner_id,
          fence = code_agent_room_leases.fence + 1,
          expires_at = EXCLUDED.expires_at
        WHERE code_agent_room_leases.expires_at <= $4::timestamptz
        RETURNING room_id, turn_id, owner_id, fence, expires_at`,
        [roomId, turnId, ownerId, now, ttlMs]
      );
      return result.rows[0] ? mapCodeAgentRoomLease(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error acquiring PostgreSQL code-agent room lease', { error, roomId, turnId, ownerId });
      return null;
    }
  }

  async hasActiveCodeAgentRoomLease(roomId: string, now: string, turnId?: string): Promise<boolean> {
    const result = await this.pool.query<{ active: boolean }>(
      `SELECT EXISTS (
        SELECT 1
        FROM code_agent_room_leases
        WHERE room_id = $1
          AND expires_at > $2::timestamptz
          AND ($3::text IS NULL OR turn_id = $3)
      ) AS active`,
      [roomId, now, turnId || null],
    );
    return result.rows[0]?.active === true;
  }

  async renewCodeAgentRoomLease(
    roomId: string,
    turnId: string,
    ownerId: string,
    now: string,
    ttlMs: number,
    fence?: number,
  ): Promise<CodeAgentRoomLease | null> {
    try {
      const result = await this.pool.query<CodeAgentRoomLeaseRow>(
        `UPDATE code_agent_room_leases
        SET expires_at = $4::timestamptz + ($5::bigint * interval '1 millisecond')
        WHERE room_id = $1 AND turn_id = $2 AND owner_id = $3
          AND expires_at > $4::timestamptz
          AND ($6::bigint IS NULL OR fence = $6)
        RETURNING room_id, turn_id, owner_id, fence, expires_at`,
        [roomId, turnId, ownerId, now, ttlMs, fence ?? null]
      );
      return result.rows[0] ? mapCodeAgentRoomLease(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error renewing PostgreSQL code-agent room lease', { error, roomId, turnId, ownerId, fence });
      return null;
    }
  }

  async releaseCodeAgentRoomLease(
    roomId: string,
    turnId: string,
    ownerId: string,
    fence?: number,
  ): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `DELETE FROM code_agent_room_leases
        WHERE room_id = $1
          AND turn_id = $2
          AND owner_id = $3
          AND ($4::bigint IS NULL OR fence = $4)`,
        [roomId, turnId, ownerId, fence ?? null]
      );
      return (result.rowCount || 0) > 0;
    } catch (error) {
      this.logger.error('Error releasing PostgreSQL code-agent room lease', { error, roomId, turnId, ownerId, fence });
      return false;
    }
  }

  async saveMediaAsset(asset: MediaAsset): Promise<MediaAsset | null> {
    try {
      return await this.saveMediaAssetWithClient(this.pool, asset);
    } catch (error) {
      this.logger.error('Error saving PostgreSQL media asset', { error, assetId: asset.id, roomId: asset.roomId, kind: asset.kind });
      return null;
    }
  }

  async replaceMessageMediaAsset(roomId: string, messageId: string, asset: MediaAsset) {
    const mediaAsset: MediaAsset = {
      ...asset,
      roomId,
      messageId,
    };

    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (room.rows.length === 0) {
          this.logger.warn('Cannot replace media asset for missing PostgreSQL room', { roomId, messageId, assetId: asset.id });
          return null;
        }

        const updated = await client.query<MessageRow>(
          `UPDATE room_messages
          SET content = $3,
            message_type = 'media',
            mime_type = $4
          WHERE room_id = $1 AND id = $2
            AND message_type = 'media'
          RETURNING ${MESSAGE_COLUMNS}`,
          [roomId, messageId, '', mediaAsset.mimeType]
        );
        if (updated.rows.length === 0) {
          return { room: mapRoom(room.rows[0]), found: false };
        }

        const savedAsset = await this.saveMediaAssetWithClient(client, mediaAsset);
        if (!savedAsset) {
          return null;
        }

        const updatedMessage = this.attachMediaAssetsFromAssets([mapMessage(updated.rows[0])], [savedAsset])[0];
        this.logger.debug('Media message asset replaced in PostgreSQL', { roomId, messageId, assetId: mediaAsset.id, kind: mediaAsset.kind });
        return { room: mapRoom(room.rows[0]), found: true, updatedMessage };
      });
    } catch (error) {
      this.logger.error('Error replacing PostgreSQL media message asset', { error, roomId, messageId, assetId: asset.id });
      return null;
    }
  }

  async getMediaAsset(assetId: string): Promise<MediaAsset | null> {
    try {
      const result = await this.pool.query<MediaAssetRow>(
        `SELECT ${MEDIA_ASSET_COLUMNS}
        FROM media_assets
        WHERE id = $1`,
        [assetId]
      );
      return result.rows[0] ? mapMediaAsset(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL media asset', { error, assetId });
      return null;
    }
  }

  async getMediaAssetByMessageId(messageId: string): Promise<MediaAsset | null> {
    try {
      const result = await this.pool.query<MediaAssetRow>(
        `SELECT ${MEDIA_ASSET_COLUMNS}
        FROM media_assets
        WHERE message_id = $1`,
        [messageId]
      );
      return result.rows[0] ? mapMediaAsset(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL media asset by message id', { error, messageId });
      return null;
    }
  }

  async readMediaAssetsByRoom(roomId: string): Promise<MediaAsset[]> {
    try {
      const result = await this.pool.query<MediaAssetRow>(
        `SELECT ${MEDIA_ASSET_COLUMNS}
        FROM media_assets
        WHERE room_id = $1
        ORDER BY created_at ASC`,
        [roomId]
      );
      return result.rows.map(mapMediaAsset);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL media assets by room', { error, roomId });
      return [];
    }
  }

  async readMediaHistoryPageByRoom(roomId: string, options: MediaHistoryPageOptions = {}): Promise<MediaHistoryPage> {
    const limit = normalizeMediaHistoryPageLimit(options.limit);
    const kinds = options.kinds?.length ? options.kinds : ['image', 'video', 'audio'];
    const params: unknown[] = [roomId, kinds];
    const conditions = ['room_id = $1', 'kind = ANY($2::text[])'];
    const sinceTime = Date.parse(options.since || '');
    const cursor = options.after ?? options.before;
    const newer = Boolean(options.after);
    const order = newer ? 'ASC' : 'DESC';

    if (Number.isFinite(sinceTime)) {
      params.push(options.since);
      conditions.push(`created_at >= $${params.length}`);
    }

    if (cursor && Number.isFinite(Date.parse(cursor.createdAt))) {
      params.push(cursor.createdAt, cursor.assetId);
      const comparison = newer ? '>' : '<';
      const createdAtParam = params.length - 1;
      const assetIdParam = params.length;
      conditions.push(`(created_at ${comparison} $${createdAtParam} OR (created_at = $${createdAtParam} AND id ${comparison} $${assetIdParam}))`);
    }

    params.push(limit + 1);

    try {
      const result = await this.pool.query<MediaAssetRow>(
        `SELECT ${MEDIA_ASSET_COLUMNS}
        FROM media_assets
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at ${order}, id ${order}
        LIMIT $${params.length}`,
        params
      );
      const assets = result.rows.slice(0, limit).map(mapMediaAsset);
      return {
        assets: newer ? assets.reverse() : assets,
        hasMore: result.rows.length > limit,
      };
    } catch (error) {
      this.logger.error('Error reading PostgreSQL media history page by room', { error, roomId, options });
      return { assets: [], hasMore: false };
    }
  }

  async deleteMediaAsset(assetId: string): Promise<void> {
    try {
      await this.pool.query('DELETE FROM media_assets WHERE id = $1', [assetId]);
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL media asset', { error, assetId });
    }
  }

  async savePendingMediaUpload(upload: PendingMediaUpload): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO pending_media_uploads (
          id,
          room_id,
          object_key,
          kind,
          mime_type,
          byte_size,
          filename,
          uploaded_by_client_id,
          expires_at,
          created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO UPDATE SET
          room_id = EXCLUDED.room_id,
          object_key = EXCLUDED.object_key,
          kind = EXCLUDED.kind,
          mime_type = EXCLUDED.mime_type,
          byte_size = EXCLUDED.byte_size,
          filename = EXCLUDED.filename,
          uploaded_by_client_id = EXCLUDED.uploaded_by_client_id,
          expires_at = EXCLUDED.expires_at`,
        [
          upload.assetId,
          upload.roomId,
          upload.objectKey,
          upload.kind,
          upload.mimeType,
          upload.byteSize,
          upload.filename || null,
          upload.uploadedByClientId,
          upload.expiresAt,
          upload.createdAt,
        ]
      );
    } catch (error) {
      this.logger.error('Error saving PostgreSQL pending media upload', { error, assetId: upload.assetId, roomId: upload.roomId });
      throw error;
    }
  }

  async getPendingMediaUpload(assetId: string): Promise<PendingMediaUpload | null> {
    try {
      const result = await this.pool.query<PendingMediaUploadRow>(
        `SELECT ${PENDING_MEDIA_UPLOAD_COLUMNS}
        FROM pending_media_uploads
        WHERE id = $1`,
        [assetId]
      );
      return result.rows[0] ? mapPendingMediaUpload(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL pending media upload', { error, assetId });
      throw error;
    }
  }

  async deletePendingMediaUpload(assetId: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `WITH claimed AS (DELETE FROM pending_media_uploads WHERE id = $1 RETURNING id, object_key)
         ${UNREFERENCED_UPLOADS_SQL}`,
        [assetId],
      );
      return result.rowCount === 1;
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL pending media upload', { error, assetId });
      return false;
    }
  }

  async claimExpiredPendingMediaUploads(now: string, limit = 50): Promise<PendingMediaUpload[]> {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    try {
      const result = await this.pool.query<PendingMediaUploadRow>(
        `WITH claimed AS (
          DELETE FROM pending_media_uploads
          WHERE id IN (
            SELECT id
            FROM pending_media_uploads
            WHERE expires_at <= $1
            ORDER BY expires_at ASC
            LIMIT $2
            FOR UPDATE SKIP LOCKED
          )
          RETURNING ${PENDING_MEDIA_UPLOAD_COLUMNS}
        )
        ${UNREFERENCED_UPLOADS_SQL}`,
        [now, safeLimit]
      );
      return result.rows.map(mapPendingMediaUpload);
    } catch (error) {
      this.logger.error('Error claiming expired PostgreSQL pending media uploads', { error, now, limit: safeLimit });
      return [];
    }
  }

  async getAudioTranscription(assetId: string): Promise<AudioTranscriptionRecord | null> {
    try {
      const result = await this.pool.query<AudioTranscriptionRow>(
        `SELECT ${AUDIO_TRANSCRIPTION_COLUMNS}
        FROM audio_transcriptions
        WHERE asset_id = $1`,
        [assetId]
      );
      return result.rows[0] ? mapAudioTranscription(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL audio transcription', { error, assetId });
      return null;
    }
  }

  async createAudioTranscription(record: AudioTranscriptionRecord): Promise<AudioTranscriptionRecord> {
    try {
      const result = await this.pool.query<AudioTranscriptionRow>(
        `INSERT INTO audio_transcriptions (
          asset_id,
          room_id,
          message_id,
          requested_by_client_id,
          status,
          transcript,
          language_code,
          provider,
          provider_transcript_id,
          error,
          created_at,
          updated_at,
          completed_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ON CONFLICT (asset_id) DO NOTHING
        RETURNING ${AUDIO_TRANSCRIPTION_COLUMNS}`,
        [
          record.assetId,
          record.roomId,
          record.messageId,
          record.requestedByClientId,
          record.status,
          record.transcript ?? null,
          record.languageCode ?? null,
          record.provider,
          record.providerTranscriptId ?? null,
          record.error ?? null,
          record.createdAt,
          record.updatedAt,
          record.completedAt ?? null,
        ]
      );
      if (result.rows[0]) {
        return mapAudioTranscription(result.rows[0]);
      }

      const existing = await this.getAudioTranscription(record.assetId);
      if (existing) {
        return existing;
      }
      throw new Error('Audio transcription insert conflicted but no existing row was found');
    } catch (error) {
      this.logger.error('Error creating PostgreSQL audio transcription', { error, assetId: record.assetId, roomId: record.roomId, messageId: record.messageId });
      throw error;
    }
  }

  async updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate): Promise<AudioTranscriptionRecord | null> {
    const assignments: string[] = [];
    const values: unknown[] = [assetId];
    const addAssignment = (column: string, value: unknown) => {
      values.push(value);
      assignments.push(`${column} = $${values.length}`);
    };

    if (updates.status !== undefined) addAssignment('status', updates.status);
    if (updates.transcript !== undefined) addAssignment('transcript', updates.transcript);
    if (updates.languageCode !== undefined) addAssignment('language_code', updates.languageCode);
    if (updates.providerTranscriptId !== undefined) addAssignment('provider_transcript_id', updates.providerTranscriptId);
    if (updates.error !== undefined) addAssignment('error', updates.error);
    if (updates.completedAt !== undefined) addAssignment('completed_at', updates.completedAt);
    addAssignment('updated_at', updates.updatedAt || new Date().toISOString());

    try {
      const result = await this.pool.query<AudioTranscriptionRow>(
        `UPDATE audio_transcriptions
        SET ${assignments.join(', ')}
        WHERE asset_id = $1
        RETURNING ${AUDIO_TRANSCRIPTION_COLUMNS}`,
        values
      );
      return result.rows[0] ? mapAudioTranscription(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error updating PostgreSQL audio transcription', { error, assetId, updates });
      throw error;
    }
  }

  async readRoomAICost(roomId: string): Promise<RoomAICostTotal> {
    try {
      const result = await this.pool.query<{ total_usd: string | number }>(
        'SELECT total_usd FROM room_ai_cost_totals WHERE room_id = $1',
        [roomId]
      );
      const totalUsd = Number.parseFloat(String(result.rows[0]?.total_usd || '0'));
      return {
        roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(totalUsd) ? totalUsd : 0,
      };
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room AI cost total', { error, roomId });
      throw error;
    }
  }

  async incrementRoomAICost(roomId: string, cost: AICost | null): Promise<RoomAICostTotal> {
    if (!cost || !Number.isFinite(cost.totalUsd) || cost.totalUsd <= 0) {
      return this.readRoomAICost(roomId);
    }

    try {
      const result = await this.pool.query<{ total_usd: string | number }>(
        `INSERT INTO room_ai_cost_totals (room_id, total_usd)
        VALUES ($1, $2)
        ON CONFLICT (room_id) DO UPDATE SET
          total_usd = room_ai_cost_totals.total_usd + EXCLUDED.total_usd,
          updated_at = NOW()
        RETURNING total_usd`,
        [roomId, cost.totalUsd]
      );
      const totalUsd = Number.parseFloat(String(result.rows[0]?.total_usd || cost.totalUsd));
      return {
        roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(totalUsd) ? totalUsd : cost.totalUsd,
      };
    } catch (error) {
      this.logger.error('Error incrementing PostgreSQL room AI cost total', { error, roomId, cost });
      throw error;
    }
  }

  async settleRoomAIUsage(input: RoomAIUsageInput): Promise<RoomAIUsageSettlement> {
    if (!Number.isFinite(input.costUsd) || input.costUsd <= 0 || input.costUsd > 999_999_999) {
      throw new Error('Room AI usage cost must be a positive bounded USD value');
    }
    if (
      !input.id
      || !input.roomId
      || !input.turnId
      || !input.provider
      || !input.modelId
      || !Number.isSafeInteger(input.promptTokens)
      || input.promptTokens < 0
      || !Number.isSafeInteger(input.completionTokens)
      || input.completionTokens < 0
      || !Number.isSafeInteger(input.totalTokens)
      || input.totalTokens < 0
      || (input.cachedPromptTokens !== undefined && (
        !Number.isSafeInteger(input.cachedPromptTokens) || input.cachedPromptTokens < 0
      ))
    ) {
      throw new Error('Room AI usage requires bounded identity, model, and token fields');
    }
    const now = input.now || new Date().toISOString();
    return this.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.id]);
      const existing = await client.query<{
        room_id: string;
        turn_id: string;
        cost_usd: number | string;
        provider: string;
        model_id: string;
        prompt_tokens: number | string;
        completion_tokens: number | string;
        total_tokens: number | string;
        cached_prompt_tokens: number | string;
      }>(
        `SELECT room_id, turn_id, cost_usd, provider, model_id,
          prompt_tokens, completion_tokens, total_tokens, cached_prompt_tokens
        FROM room_ai_usage_events
        WHERE id = $1`,
        [input.id],
      );
      const row = existing.rows[0];
      let duplicate = false;
      if (row) {
        duplicate = true;
        if (
          row.room_id !== input.roomId
          || row.turn_id !== input.turnId
          || row.provider !== input.provider
          || row.model_id !== input.modelId
          || Math.abs(Number(row.cost_usd) - input.costUsd) >= 0.0000000005
          || Number(row.prompt_tokens) !== input.promptTokens
          || Number(row.completion_tokens) !== input.completionTokens
          || Number(row.total_tokens) !== input.totalTokens
          || Number(row.cached_prompt_tokens) !== (input.cachedPromptTokens || 0)
        ) {
          throw new Error('Room AI usage id is already bound to different usage');
        }
      } else {
        const inserted = await client.query(
          `INSERT INTO room_ai_usage_events (
            id, room_id, turn_id, cost_usd, provider, model_id,
            prompt_tokens, completion_tokens, total_tokens, cached_prompt_tokens, created_at
          )
          SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz
          WHERE EXISTS (SELECT 1 FROM rooms WHERE id = $2)`,
          [
            input.id,
            input.roomId,
            input.turnId,
            input.costUsd,
            input.provider,
            input.modelId,
            input.promptTokens,
            input.completionTokens,
            input.totalTokens,
            input.cachedPromptTokens || 0,
            now,
          ],
        );
        if (inserted.rowCount !== 1) {
          throw new Error(`Room ${input.roomId} does not exist for AI usage settlement`);
        }
        await this.incrementRoomAICostWithClient(client, input.roomId, {
          currency: 'USD',
          inputUsd: input.costUsd,
          outputUsd: 0,
          totalUsd: input.costUsd,
          inputPerMillion: 0,
          outputPerMillion: 0,
          estimated: false,
        });
      }
      return {
        id: input.id,
        roomCostTotal: await this.incrementRoomAICostWithClient(client, input.roomId),
        duplicate,
      };
    });
  }

  async readRoomAIUsageForTurn(roomId: string, turnId: string) {
    const result = await this.pool.query<{
      cost_usd: string | number;
      prompt_tokens: string | number;
      completion_tokens: string | number;
      total_tokens: string | number;
      cached_prompt_tokens: string | number;
    }>(
      `SELECT
        SUM(cost_usd) AS cost_usd,
        SUM(prompt_tokens) AS prompt_tokens,
        SUM(completion_tokens) AS completion_tokens,
        SUM(total_tokens) AS total_tokens,
        SUM(cached_prompt_tokens) AS cached_prompt_tokens
      FROM room_ai_usage_events
      WHERE room_id = $1 AND turn_id = $2
      HAVING COUNT(*) > 0`,
      [roomId, turnId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const summary = {
      roomId,
      turnId,
      costUsd: Number(row.cost_usd),
      promptTokens: Number(row.prompt_tokens),
      completionTokens: Number(row.completion_tokens),
      totalTokens: Number(row.total_tokens),
      cachedPromptTokens: Number(row.cached_prompt_tokens),
    };
    if (
      !Number.isFinite(summary.costUsd)
      || summary.costUsd <= 0
      || !Number.isSafeInteger(summary.promptTokens)
      || summary.promptTokens < 0
      || !Number.isSafeInteger(summary.completionTokens)
      || summary.completionTokens < 0
      || !Number.isSafeInteger(summary.totalTokens)
      || summary.totalTokens < 0
      || !Number.isSafeInteger(summary.cachedPromptTokens)
      || summary.cachedPromptTokens < 0
    ) {
      throw new Error(`Invalid room AI usage summary for turn ${turnId}`);
    }
    return summary;
  }

  async setRoomAICostTotal(roomId: string, totalUsd: number): Promise<RoomAICostTotal> {
    if (!Number.isFinite(totalUsd) || totalUsd <= 0) {
      try {
        await this.pool.query('DELETE FROM room_ai_cost_totals WHERE room_id = $1', [roomId]);
      } catch (error) {
        this.logger.error('Error clearing PostgreSQL room AI cost total', { error, roomId, totalUsd });
        throw error;
      }
      return { roomId, currency: 'USD', totalUsd: 0 };
    }

    try {
      const result = await this.pool.query<{ total_usd: string | number }>(
        `INSERT INTO room_ai_cost_totals (room_id, total_usd)
        VALUES ($1, $2)
        ON CONFLICT (room_id) DO UPDATE SET
          total_usd = EXCLUDED.total_usd,
          updated_at = NOW()
        RETURNING total_usd`,
        [roomId, totalUsd]
      );
      const savedTotalUsd = Number.parseFloat(String(result.rows[0]?.total_usd || totalUsd));
      return {
        roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(savedTotalUsd) ? savedTotalUsd : totalUsd,
      };
    } catch (error) {
      this.logger.error('Error setting PostgreSQL room AI cost total', { error, roomId, totalUsd });
      throw error;
    }
  }

  async getAssistantRun(runId: string): Promise<AssistantRunRecord | null> {
    try {
      const result = await this.pool.query<AssistantRunRow>(
        `SELECT ${ASSISTANT_RUN_COLUMNS} FROM assistant_runs WHERE id = $1`,
        [runId]
      );
      return result.rows[0] ? mapAssistantRun(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL assistant run', { error, runId });
      throw error;
    }
  }

  async createOutboxEvent(event: OutboxEventRecord): Promise<OutboxEventRecord | null> {
    try {
      const result = await this.pool.query<OutboxEventRow>(INSERT_OUTBOX_EVENT_SQL, outboxEventParams(event));
      return result.rows[0] ? mapOutboxEvent(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error creating PostgreSQL outbox event', { error, eventId: event.id, eventType: event.eventType });
      return null;
    }
  }

  private validateAssistantRun(message: Message, run: AssistantRunRecord) {
    if (
      message.roomId !== run.roomId
      || message.id !== run.aiMessageId
      || message.messageType !== 'ai'
      || message.clientId !== 'ai_assistant'
      || message.status !== 'streaming'
      || run.status !== 'queued'
      || !decodeAssistantRunRequestPayload(run.requestPayload, {
        roomId: run.roomId,
        modelId: run.modelId,
        apiModel: run.apiModel,
        provider: run.provider,
      })
    ) {
      throw new Error('Assistant run creation requires one queued run and its streaming placeholder');
    }
  }

  private async insertAssistantRun(client: PostgresClient, message: Message, run: AssistantRunRecord, position: number) {
    const billingLink = await client.query<{ account_id: string }>(
      `SELECT account_id FROM client_account_links WHERE client_id = $1 LIMIT 1`,
      [run.requestedByClientId],
    );
    if (billingLink.rows[0]?.account_id) {
      await this.reconcileMonthlyCredits(
        client,
        billingLink.rows[0].account_id,
        run.createdAt,
      );
    }
    const entitlementResult = await client.query<AccountEntitlementRow>(
      `SELECT membership.account_id,
        membership.tier,
        membership.status,
        membership.priority_override,
        membership.current_period_start,
        membership.current_period_end,
        membership.external_provider,
        balance.available_usd,
        balance.lifetime_usage_usd,
        balance.monthly_credit_period_start,
        balance.monthly_credit_granted_usd,
        balance.monthly_credit_remaining_usd,
        EXISTS (
          SELECT 1 FROM account_roles role
          WHERE role.account_id = membership.account_id
            AND role.role = 'admin'
        ) AS is_admin,
        GREATEST(membership.updated_at, balance.updated_at) AS updated_at
      FROM client_account_links AS link
      JOIN account_memberships AS membership
        ON membership.account_id = link.account_id
      JOIN account_credit_balances AS balance
        ON balance.account_id = link.account_id
      WHERE link.client_id = $1
      LIMIT 1
      FOR SHARE OF membership, balance`,
      [run.requestedByClientId],
    );
    const entitlement = entitlementResult.rows[0]
      ? mapAccountEntitlement(entitlementResult.rows[0])
      : await this.getGuestEntitlement(client, run.requestedByClientId, run.createdAt);
    const request = run.requestPayload!;
    const accessError = getAIModelAccessError(entitlement, request.model);
    if (accessError) throw new Error(accessError);
    const scheduling = resolveAssistantRunScheduling(entitlement ? {
      accountId: entitlement.accountId,
      tier: entitlement.tier,
      status: entitlement.status,
      creditBalanceUsd: entitlement.creditBalanceUsd,
      creditUnlimited: entitlement.creditUnlimited,
      ...(entitlement.priorityOverride !== undefined
        ? { priorityOverride: entitlement.priorityOverride }
        : {}),
    } : null);
    const scheduledRun: AssistantRunRecord = {
      ...run,
      billingAccountId: scheduling.accountId,
      membershipTier: scheduling.membershipTier,
      creditState: scheduling.creditState,
      queuePriority: scheduling.queuePriority,
      chargedCostUsd: 0,
      creditAppliedUsd: 0,
    };
    const insertedMessage = await client.query<MessageRow>(
      `${INSERT_MESSAGE_ROW_SQL} RETURNING ${MESSAGE_COLUMNS}`,
      messageParams(message, position),
    );
    const runResult = await client.query<AssistantRunRow>(
      INSERT_ASSISTANT_RUN_SQL,
      assistantRunParams(scheduledRun),
    );
    if (!insertedMessage.rows[0] || !runResult.rows[0]) {
      throw new Error('Failed to create assistant run and placeholder');
    }
    await client.query(
      `INSERT INTO task_dispatch_outbox (
        run_id, status, available_at, queue_priority
      ) VALUES ($1, 'pending', $2::timestamptz, $3)`,
      [run.id, run.availableAt, scheduling.queuePriority],
    );

    const updatedRoom = await client.query<RoomRow>(
      `UPDATE rooms
      SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
        updated_at = clock_timestamp()
      WHERE id = $1
      RETURNING ${ROOM_COLUMNS}`,
      [message.roomId, message.timestamp],
    );
    if (!updatedRoom.rows[0]) throw new Error('Failed to update room for assistant run creation');

    return {
      room: mapRoom(updatedRoom.rows[0]),
      message: mapMessage(insertedMessage.rows[0]),
      run: mapAssistantRun(runResult.rows[0]),
    };
  }

  async createAssistantRunWithMessage(message: Message, run: AssistantRunRecord) {
    this.validateAssistantRun(message, run);
    try {
      return await this.transaction(async client => {
        const room = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [message.roomId],
        );
        if (!room.rows[0]) return null;

        const nextPosition = await client.query<{ position: number | string }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM room_messages WHERE room_id = $1',
          [message.roomId],
        );
        return this.insertAssistantRun(client, message, run, Number(nextPosition.rows[0]?.position || 0));
      });
    } catch (error) {
      this.logger.error('Error creating PostgreSQL assistant run with placeholder', {
        error,
        runId: run.id,
        messageId: message.id,
        roomId: message.roomId,
      });
      return null;
    }
  }

  async claimAssistantRun(options: AssistantRunClaimOptions): Promise<AssistantRunClaim | null> {
    const lockMs = Math.max(1_000, options.leaseMs || 60_000);
    try {
      const result = await this.transaction(async client => client.query<AssistantRunRow & { claimed_status: AssistantRunRecord['status'] }>(
        `WITH runtime_clock AS (
          SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now
        ), candidate AS (
          SELECT id, status AS claimed_status
          FROM assistant_runs, runtime_clock
          WHERE (
            (status = 'queued' AND available_at <= runtime_clock.now)
            OR (
              status IN ('running', 'finalizing')
              AND available_at <= runtime_clock.now
              AND (lease_expires_at IS NULL OR lease_expires_at <= runtime_clock.now)
            )
          )
          ORDER BY CASE WHEN status = 'finalizing' THEN 0 ELSE 1 END,
            available_at ASC,
            created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE assistant_runs AS run
        SET status = CASE WHEN candidate.claimed_status = 'finalizing' THEN 'finalizing' ELSE 'running' END,
          generation = run.generation + 1,
          attempt = run.attempt + CASE WHEN candidate.claimed_status = 'finalizing' THEN 0 ELSE 1 END,
          started_at = COALESCE(run.started_at, runtime_clock.now),
          lease_owner = $2,
          lease_expires_at = runtime_clock.now + ($3::bigint * interval '1 millisecond'),
          error = CASE WHEN candidate.claimed_status = 'finalizing' THEN run.error ELSE NULL END,
          updated_at = runtime_clock.now
        FROM candidate, runtime_clock
        WHERE run.id = candidate.id
        RETURNING ${CLAIMED_ASSISTANT_RUN_COLUMNS}, candidate.claimed_status`,
        [options.now || null, options.workerId, lockMs],
      ));
      const row = result.rows[0];
      if (!row) return null;
      const run = mapAssistantRun(row);
      return {
        run,
        token: { workerId: options.workerId, generation: run.generation },
        phase: row.claimed_status === 'finalizing' ? 'project' : 'execute',
      };
    } catch (error) {
      this.logger.error('Error claiming PostgreSQL assistant run', { error, options });
      throw error;
    }
  }

  async claimAssistantRunById(
    runId: string,
    options: AssistantRunClaimOptions,
  ): Promise<AssistantRunClaim | null> {
    const lockMs = Math.max(1_000, options.leaseMs || 60_000);
    try {
      const result = await this.transaction(async client => client.query<AssistantRunRow & { claimed_status: AssistantRunRecord['status'] }>(
        `WITH runtime_clock AS (
          SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now
        ), candidate AS (
          SELECT id, status AS claimed_status
          FROM assistant_runs, runtime_clock
          WHERE id = $2
            AND (
              status = 'queued'
              OR (
                status IN ('running', 'finalizing')
                AND (lease_expires_at IS NULL OR lease_expires_at <= runtime_clock.now)
              )
            )
          FOR UPDATE
        )
        UPDATE assistant_runs AS run
        SET status = CASE WHEN candidate.claimed_status = 'finalizing' THEN 'finalizing' ELSE 'running' END,
          generation = run.generation + 1,
          attempt = run.attempt + CASE WHEN candidate.claimed_status = 'finalizing' THEN 0 ELSE 1 END,
          started_at = COALESCE(run.started_at, runtime_clock.now),
          lease_owner = $3,
          lease_expires_at = runtime_clock.now + ($4::bigint * interval '1 millisecond'),
          error = CASE WHEN candidate.claimed_status = 'finalizing' THEN run.error ELSE NULL END,
          updated_at = runtime_clock.now
        FROM candidate, runtime_clock
        WHERE run.id = candidate.id
        RETURNING ${CLAIMED_ASSISTANT_RUN_COLUMNS}, candidate.claimed_status`,
        [options.now || null, runId, options.workerId, lockMs],
      ));
      const row = result.rows[0];
      if (!row) return null;
      const run = mapAssistantRun(row);
      return {
        run,
        token: { workerId: options.workerId, generation: run.generation },
        phase: row.claimed_status === 'finalizing' ? 'project' : 'execute',
      };
    } catch (error) {
      this.logger.error('Error claiming PostgreSQL assistant run by id', { error, runId, options });
      throw error;
    }
  }

  async renewAssistantRunLease(
    runId: string,
    claim: AssistantRunClaimToken,
    leaseMs: number,
    now?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE assistant_runs
      SET lease_expires_at = COALESCE($4::timestamptz, clock_timestamp()) + ($5::bigint * interval '1 millisecond'),
        updated_at = COALESCE($4::timestamptz, clock_timestamp())
      WHERE id = $1
        AND status IN ('running', 'finalizing')
        AND lease_owner = $2
        AND generation = $3`,
      [runId, claim.workerId, claim.generation, now || null, Math.max(1_000, leaseMs)],
    );
    return (result.rowCount || 0) === 1;
  }

  async stageAssistantRunTerminal(
    runId: string,
    claim: AssistantRunClaimToken,
    terminal: AssistantRunTerminalPayloadV1,
  ): Promise<AssistantRunRecord | null> {
    return this.transaction(async client => {
      const locked = await client.query<AssistantRunRow>(
        `SELECT ${ASSISTANT_RUN_COLUMNS}
        FROM assistant_runs
        WHERE id = $1
          AND status IN ('running', 'finalizing')
          AND lease_owner = $2
          AND generation = $3
        FOR UPDATE`,
        [runId, claim.workerId, claim.generation],
      );
      const runRow = locked.rows[0];
      if (!runRow) return null;
      // The previous commit may have succeeded even though the worker lost its connection.
      if (runRow.status === 'finalizing') return mapAssistantRun(runRow);

      if (!decodeAssistantRunTerminalRow(runRow, terminal)) {
        throw new Error(`Assistant run ${runId} produced an invalid terminal payload`);
      }

      const result = await client.query<AssistantRunRow>(
        `UPDATE assistant_runs
        SET status = 'finalizing',
          terminal_payload = $4::jsonb,
          error = $5,
          available_at = clock_timestamp(),
          updated_at = clock_timestamp()
        WHERE id = $1
          AND status = 'running'
          AND lease_owner = $2
          AND generation = $3
        RETURNING ${ASSISTANT_RUN_COLUMNS}`,
        [runId, claim.workerId, claim.generation, toJsonb(terminal), terminal.error || null],
      );
      if (!result.rows[0]) throw new Error(`Assistant run ${runId} lost its terminal staging fence`);
      return mapAssistantRun(result.rows[0]);
    });
  }

  async projectAssistantRunTerminal(
    runId: string,
    claim: AssistantRunClaimToken,
  ): Promise<AssistantRunProjectionResult> {
    return this.transaction(async client => {
      // Deleting or truncating messages takes the room lock first, then cancels
      // runs via a delete trigger. Lock in the same order before checking the lease.
      await client.query(
        'SELECT id FROM rooms WHERE id = (SELECT room_id FROM assistant_runs WHERE id = $1) FOR UPDATE',
        [runId],
      );
      const locked = await client.query<AssistantRunRow>(
        `SELECT ${ASSISTANT_RUN_COLUMNS}
        FROM assistant_runs
        WHERE id = $1
        FOR UPDATE`,
        [runId],
      );
      const runRow = locked.rows[0];
      if (
        !runRow
        || runRow.status !== 'finalizing'
        || runRow.lease_owner !== claim.workerId
        || Number(runRow.generation) !== claim.generation
      ) {
        return { outcome: 'stale' as const };
      }

      const terminal = decodeAssistantRunTerminalRow(runRow, runRow.terminal_payload);
      if (!terminal) throw new Error(`Assistant run ${runId} has an invalid staged terminal payload`);

      const message = terminal.message;
      const updatedMessage = await client.query<MessageRow>(
        `UPDATE room_messages
        SET content = $3,
          updated_at = COALESCE($5::timestamptz, $4::timestamptz),
          status = $6,
          is_error = $7,
          ai_model = $8::jsonb,
          usage = $9::jsonb,
          cost = $10::jsonb,
          ui_payload = $11::jsonb,
          model_step_id = $12,
          model_step_sequence = $13,
          ai_stream_owner_id = NULL
        WHERE id = $1
          AND room_id = $2
          AND status = 'streaming'
        RETURNING ${MESSAGE_COLUMNS}`,
        [
          message.id,
          message.roomId,
          message.content,
          message.timestamp,
          message.updatedAt || null,
          message.status,
          message.isError ?? (message.status === 'error'),
          toJsonb(message.aiModel),
          toJsonb(message.usage),
          toJsonb(message.cost),
          toJsonb(message.uiPayload),
          message.modelStepId || null,
          message.modelStepSequence ?? null,
        ],
      );

      if (!updatedMessage.rows[0]) {
        const cancelled = await client.query<AssistantRunRow>(
          `UPDATE assistant_runs
          SET status = 'cancelled',
            error = 'AI placeholder was deleted or superseded before terminal projection',
            completed_at = clock_timestamp(),
            lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = clock_timestamp()
          WHERE id = $1
            AND status = 'finalizing'
            AND lease_owner = $2
            AND generation = $3
          RETURNING ${ASSISTANT_RUN_COLUMNS}`,
          [runId, claim.workerId, claim.generation],
        );
        if (!cancelled.rows[0]) return { outcome: 'stale' as const };
        return { outcome: 'obsolete' as const, run: mapAssistantRun(cancelled.rows[0]) };
      }

      const totalUsd = Number.isFinite(message.cost?.totalUsd) && Number(message.cost?.totalUsd) > 0
        ? Number(message.cost!.totalUsd)
        : 0;
      let creditAppliedUsd = 0;
      if (totalUsd > 0) {
        await client.query(
          `INSERT INTO room_ai_cost_totals (room_id, total_usd, updated_at)
          VALUES ($1, $2, clock_timestamp())
          ON CONFLICT (room_id) DO UPDATE SET
            total_usd = room_ai_cost_totals.total_usd + EXCLUDED.total_usd,
            updated_at = clock_timestamp()`,
          [message.roomId, totalUsd],
        );
      }

      if (
        totalUsd > 0
        && runRow.billing_account_id
        && runRow.membership_tier
        && runRow.membership_tier !== 'guest'
      ) {
        const existingUsage = await client.query<{ assistant_run_id: string }>(
          `SELECT assistant_run_id
          FROM account_ai_usage_events
          WHERE assistant_run_id = $1
          LIMIT 1`,
          [runId],
        );
        if (!existingUsage.rows[0]) {
          const balance = await client.query<{
            available_usd: number | string;
            monthly_credit_remaining_usd: number | string;
            is_admin: boolean;
          }>(
            `SELECT balance.available_usd,
              balance.monthly_credit_remaining_usd,
              EXISTS (
                SELECT 1 FROM account_roles role
                WHERE role.account_id = balance.account_id
                  AND role.role = 'admin'
              ) AS is_admin
            FROM account_credit_balances AS balance
            WHERE balance.account_id = $1
            FOR UPDATE OF balance`,
            [runRow.billing_account_id],
          );
          if (!balance.rows[0]) {
            throw new Error(`Assistant run ${runId} billing account has no credit balance`);
          }
          const availableUsd = Number(balance.rows[0].available_usd) || 0;
          creditAppliedUsd = balance.rows[0].is_admin
            ? 0
            : Math.min(Math.max(0, availableUsd + CREDIT_OVERDRAFT_LIMIT_USD), totalUsd);
          const monthlyCreditAppliedUsd = Math.min(
            Number(balance.rows[0].monthly_credit_remaining_usd) || 0,
            creditAppliedUsd,
          );
          const usage = await client.query(
            `INSERT INTO account_ai_usage_events (
              assistant_run_id,
              account_id,
              cost_usd,
              credit_applied_usd,
              membership_tier,
              provider,
              model_id,
              source,
              room_id,
              message_id
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'assistant_run', $8, $9)
            ON CONFLICT (assistant_run_id) DO NOTHING`,
            [
              runId,
              runRow.billing_account_id,
              totalUsd,
              creditAppliedUsd,
              balance.rows[0].is_admin ? 'priority' : runRow.membership_tier,
              runRow.provider,
              runRow.model_id,
              runRow.room_id,
              runRow.ai_message_id,
            ],
          );
          if ((usage.rowCount || 0) === 1) {
            const updatedBalance = await client.query(
              `UPDATE account_credit_balances
              SET available_usd = GREATEST(-5, available_usd - $2),
                monthly_credit_remaining_usd = GREATEST(0, monthly_credit_remaining_usd - $4),
                lifetime_usage_usd = lifetime_usage_usd + $3,
                updated_at = clock_timestamp()
              WHERE account_id = $1`,
              [runRow.billing_account_id, creditAppliedUsd, totalUsd, monthlyCreditAppliedUsd],
            );
            if ((updatedBalance.rowCount || 0) !== 1) {
              throw new Error(`Assistant run ${runId} lost its billing account balance`);
            }
          }
        } else {
          const previousUsage = await client.query<{ credit_applied_usd: number | string }>(
            `SELECT credit_applied_usd
            FROM account_ai_usage_events
            WHERE assistant_run_id = $1`,
            [runId],
          );
          creditAppliedUsd = Number(previousUsage.rows[0]?.credit_applied_usd) || 0;
        }
      }

      if (totalUsd > 0 && runRow.membership_tier === 'guest') {
        const settlement = await this.settleGuestAIUsage(client, {
          id: runId, clientId: runRow.requested_by_client_id,
          source: 'assistant_run', costUsd: totalUsd,
          provider: runRow.provider, modelId: runRow.model_id,
          roomId: runRow.room_id, messageId: runRow.ai_message_id,
        }, new Date().toISOString());
        creditAppliedUsd = settlement.creditAppliedUsd;
      }

      const costTotal = await client.query<{ total_usd: number | string }>(
        'SELECT total_usd FROM room_ai_cost_totals WHERE room_id = $1',
        [message.roomId],
      );
      const parsedTotal = Number.parseFloat(String(costTotal.rows[0]?.total_usd || '0'));

      const room = await client.query<RoomRow>(
        `UPDATE rooms
        SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
          updated_at = clock_timestamp()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [message.roomId, message.updatedAt || message.timestamp],
      );
      if (!room.rows[0]) throw new Error(`Assistant run projection lost room ${message.roomId}`);

      const completed = await client.query<AssistantRunRow>(
        `UPDATE assistant_runs
        SET status = $4,
          error = $5,
          charged_cost_usd = $6,
          credit_applied_usd = $7,
          completed_at = clock_timestamp(),
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = clock_timestamp()
        WHERE id = $1
          AND status = 'finalizing'
          AND lease_owner = $2
          AND generation = $3
        RETURNING ${ASSISTANT_RUN_COLUMNS}`,
        [
          runId,
          claim.workerId,
          claim.generation,
          terminal.outcome,
          terminal.error || null,
          totalUsd,
          creditAppliedUsd,
        ],
      );
      if (!completed.rows[0]) throw new Error(`Assistant run ${runId} lost its terminal projection fence`);

      return {
        outcome: 'applied' as const,
        room: mapRoom(room.rows[0]),
        message: mapMessage(updatedMessage.rows[0]),
        run: mapAssistantRun(completed.rows[0]),
        roomCostTotal: {
          roomId: message.roomId,
          currency: 'USD' as const,
          totalUsd: Number.isFinite(parsedTotal) ? parsedTotal : 0,
        },
      };
    });
  }

  async releaseAssistantRunClaim(
    runId: string,
    claim: AssistantRunClaimToken,
    errorMessage: string,
    retryDelayMs: number,
    now?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE assistant_runs
      SET status = CASE WHEN status = 'running' THEN 'queued' ELSE status END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        available_at = COALESCE($4::timestamptz, clock_timestamp()) + ($5::bigint * interval '1 millisecond'),
        error = $6,
        updated_at = COALESCE($4::timestamptz, clock_timestamp())
      WHERE id = $1
        AND status IN ('running', 'finalizing')
        AND lease_owner = $2
        AND generation = $3`,
      [runId, claim.workerId, claim.generation, now || null, Math.max(0, retryDelayMs), errorMessage],
    );
    return (result.rowCount || 0) === 1;
  }

  async claimTaskDispatches(options: TaskDispatchClaimOptions): Promise<TaskDispatchRecord[]> {
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit || 20)));
    const lockMs = Math.max(1_000, options.lockMs || 60_000);
    // A single statement holds the row locks through the update. RETURNING has no
    // ordering guarantee, so order the claimed batch before the relay enqueues it.
    const result = await this.pool.query<TaskDispatchRow>(
      `WITH runtime_clock AS (
        SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now
      ), candidates AS (
        SELECT dispatch.run_id
        FROM task_dispatch_outbox AS dispatch
        JOIN assistant_runs AS run ON run.id = dispatch.run_id
        CROSS JOIN runtime_clock
        WHERE run.status IN ('queued', 'running', 'finalizing')
          AND dispatch.available_at <= runtime_clock.now
          AND (
            dispatch.status = 'pending'
            OR (
              dispatch.status = 'processing'
              AND dispatch.locked_at <= runtime_clock.now - ($4::bigint * interval '1 millisecond')
            )
          )
        ORDER BY dispatch.queue_priority, dispatch.created_at, dispatch.run_id
        LIMIT $3
        FOR UPDATE OF dispatch SKIP LOCKED
      ), claimed AS (
        UPDATE task_dispatch_outbox AS dispatch
        SET status = 'processing',
          attempts = dispatch.attempts + 1,
          locked_at = runtime_clock.now,
          locked_by = $2,
          last_error = NULL,
          updated_at = runtime_clock.now
        FROM candidates, runtime_clock
        WHERE dispatch.run_id = candidates.run_id
        RETURNING dispatch.*
      )
      SELECT * FROM claimed ORDER BY queue_priority, created_at, run_id`,
      [options.now || null, options.workerId, limit, lockMs],
    );
    return result.rows.map(mapTaskDispatch);
  }

  async markTaskDispatchDispatched(
    runId: string,
    claim: TaskDispatchClaimToken,
    now?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE task_dispatch_outbox
      SET status = 'dispatched',
        locked_at = NULL,
        locked_by = NULL,
        dispatched_at = COALESCE($4::timestamptz, clock_timestamp()),
        last_error = NULL,
        updated_at = COALESCE($4::timestamptz, clock_timestamp())
      WHERE run_id = $1
        AND status = 'processing'
        AND locked_by = $2
        AND attempts = $3`,
      [runId, claim.workerId, claim.attempt, now || null],
    );
    return (result.rowCount || 0) === 1;
  }

  async releaseTaskDispatch(
    runId: string,
    claim: TaskDispatchClaimToken,
    errorMessage: string,
    retryDelayMs: number,
    now?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE task_dispatch_outbox
      SET status = 'pending',
        available_at = COALESCE($4::timestamptz, clock_timestamp()) + ($5::bigint * interval '1 millisecond'),
        locked_at = NULL,
        locked_by = NULL,
        last_error = $6,
        updated_at = COALESCE($4::timestamptz, clock_timestamp())
      WHERE run_id = $1
        AND status = 'processing'
        AND locked_by = $2
        AND attempts = $3`,
      [runId, claim.workerId, claim.attempt, now || null, Math.max(0, retryDelayMs), errorMessage],
    );
    return (result.rowCount || 0) === 1;
  }

  async readActiveDispatchedTaskDispatches(
    options: ActiveTaskDispatchQueryOptions = {},
  ): Promise<TaskDispatchRecord[]> {
    const limit = Math.min(1_000, Math.max(1, Math.floor(options.limit || 200)));
    const graceMs = Math.max(0, options.graceMs ?? 30_000);
    const result = await this.pool.query<TaskDispatchRow>(
      `WITH runtime_clock AS (
        SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now
      )
      SELECT dispatch.*
      FROM task_dispatch_outbox AS dispatch
      JOIN assistant_runs AS run ON run.id = dispatch.run_id
      CROSS JOIN runtime_clock
      WHERE run.status IN ('queued', 'running', 'finalizing')
        AND dispatch.status = 'dispatched'
        AND dispatch.dispatched_at <= runtime_clock.now - ($3::bigint * interval '1 millisecond')
        AND ($4::text IS NULL OR dispatch.run_id > $4)
      ORDER BY dispatch.run_id ASC
      LIMIT $2`,
      [options.now || null, limit, graceMs, options.afterRunId || null],
    );
    return result.rows.map(mapTaskDispatch);
  }

  async readTaskDispatchMetrics(): Promise<TaskDispatchMetrics> {
    const result = await this.pool.query<{
      pending_count: number | string;
      processing_count: number | string;
      oldest_pending_at: string | Date | null;
    }>(
      `SELECT
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
        COUNT(*) FILTER (WHERE status = 'processing') AS processing_count,
        MIN(created_at) AS oldest_pending_at
      FROM task_dispatch_outbox
      WHERE status IN ('pending', 'processing')`,
    );
    const row = result.rows[0];
    return {
      pendingCount: Number(row?.pending_count) || 0,
      processingCount: Number(row?.processing_count) || 0,
      ...(row?.oldest_pending_at ? { oldestPendingAt: toIsoString(row.oldest_pending_at) } : {}),
    };
  }

  async claimOutboxEvents(options: OutboxClaimOptions): Promise<OutboxEventRecord[]> {
    const now = options.now || null;
    const lockMs = Math.max(1000, options.lockMs || 60_000);
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit || 10)));
    const eventTypes = options.eventTypes?.filter(Boolean);

    try {
      const result = await this.transaction(async client => {
        const params: unknown[] = [now, options.workerId, limit, lockMs];
        const eventTypeClause = eventTypes && eventTypes.length > 0
          ? `AND event_type = ANY($5::text[])`
          : '';
        if (eventTypes && eventTypes.length > 0) {
          params.push(eventTypes);
        }

        return client.query<OutboxEventRow>(
          `WITH runtime_clock AS (
            SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now
          ), candidates AS (
            SELECT outbox_events.id
            FROM outbox_events, runtime_clock
            WHERE (
              status = 'pending'
              OR (
                status = 'processing'
                AND locked_at < (runtime_clock.now - (($4::int || ' milliseconds')::interval))
              )
            )
            AND available_at <= runtime_clock.now
            ${eventTypeClause}
            ORDER BY created_at ASC
            LIMIT $3
            FOR UPDATE SKIP LOCKED
          )
          UPDATE outbox_events e
          SET status = 'processing',
            attempts = e.attempts + 1,
            locked_at = runtime_clock.now,
            locked_by = $2,
            updated_at = runtime_clock.now
          FROM candidates, runtime_clock
          WHERE e.id = candidates.id
          RETURNING ${CLAIMED_OUTBOX_EVENT_COLUMNS}`,
          params
        );
      });
      return result.rows.map(mapOutboxEvent);
    } catch (error) {
      this.logger.error('Error claiming PostgreSQL outbox events', { error, options });
      return [];
    }
  }

  async renewOutboxEventLease(
    eventId: string,
    claim: OutboxClaimToken,
    now?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE outbox_events
      SET locked_at = COALESCE($4::timestamptz, clock_timestamp()),
        updated_at = COALESCE($4::timestamptz, clock_timestamp())
      WHERE id = $1
        AND status = 'processing'
        AND locked_by = $2
        AND attempts = $3`,
      [eventId, claim.workerId, claim.attempt, now],
    );
    return (result.rowCount || 0) === 1;
  }

  async markOutboxEventProcessed(
    eventId: string,
    claim: OutboxClaimToken,
    processedAt?: string,
  ): Promise<OutboxEventRecord | null> {
    try {
      const result = await this.pool.query<OutboxEventRow>(
        `UPDATE outbox_events
        SET status = 'processed',
          processed_at = COALESCE($2::timestamptz, clock_timestamp()),
          locked_at = NULL,
          locked_by = NULL,
          last_error = NULL,
          updated_at = COALESCE($2::timestamptz, clock_timestamp())
        WHERE id = $1
          AND status = 'processing'
          AND locked_by = $3
          AND attempts = $4
        RETURNING ${OUTBOX_EVENT_COLUMNS}`,
        [eventId, processedAt, claim.workerId, claim.attempt]
      );
      return result.rows[0] ? mapOutboxEvent(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error marking PostgreSQL outbox event processed', { error, eventId });
      return null;
    }
  }

  async markOutboxEventFailed(
    eventId: string,
    errorMessage: string,
    claim: OutboxClaimToken,
    options: OutboxFailOptions = {},
  ): Promise<OutboxEventRecord | null> {
    const now = options.now || null;
    const retryDelayMs = Math.max(0, options.retryDelayMs || 30_000);
    const maxAttempts = Math.max(1, options.maxAttempts || 10);

    try {
      const result = await this.pool.query<OutboxEventRow>(
        `UPDATE outbox_events
        SET status = CASE WHEN attempts >= $5 THEN 'failed' ELSE 'pending' END,
          available_at = CASE WHEN attempts >= $5 THEN available_at ELSE (COALESCE($2::timestamptz, clock_timestamp()) + (($4::int || ' milliseconds')::interval)) END,
          locked_at = NULL,
          locked_by = NULL,
          last_error = $3,
          updated_at = COALESCE($2::timestamptz, clock_timestamp())
        WHERE id = $1
          AND status = 'processing'
          AND locked_by = $6
          AND attempts = $7
        RETURNING ${OUTBOX_EVENT_COLUMNS}`,
        [eventId, now, errorMessage, retryDelayMs, maxAttempts, claim.workerId, claim.attempt]
      );
      return result.rows[0] ? mapOutboxEvent(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error marking PostgreSQL outbox event failed', { error, eventId, errorMessage });
      return null;
    }
  }

  async saveRoom(room: Room): Promise<Room | null> {
    try {
      return await this.transaction(async client => {
        const result = await client.query<RoomRow>(
          `INSERT INTO rooms (
            id,
            name,
            description,
            created_at,
            last_activity_at,
            creator_id,
            type,
            sandbox_id,
            sandbox_status,
            sandbox_updated_at,
            sandbox_artifact_version,
            sandbox_code_agent_source_ref,
            code_agent_session_id,
            code_agent_status,
            code_agent_access,
            code_agent_mode,
            code_agent_backend,
            personal_agent_owner_id,
            personal_agent_thread_kind,
            personal_agent_goal_id,
            personal_agent_memory_id,
            updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $19, $20, $21, $22, NOW())
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            last_activity_at = GREATEST(rooms.last_activity_at, EXCLUDED.last_activity_at),
            type = CASE WHEN $18::boolean THEN EXCLUDED.type ELSE rooms.type END,
            sandbox_id = COALESCE(EXCLUDED.sandbox_id, rooms.sandbox_id),
            sandbox_status = COALESCE(EXCLUDED.sandbox_status, rooms.sandbox_status),
            sandbox_updated_at = COALESCE(EXCLUDED.sandbox_updated_at, rooms.sandbox_updated_at),
            sandbox_artifact_version = COALESCE(EXCLUDED.sandbox_artifact_version, rooms.sandbox_artifact_version),
            sandbox_code_agent_source_ref = COALESCE(EXCLUDED.sandbox_code_agent_source_ref, rooms.sandbox_code_agent_source_ref),
            code_agent_session_id = COALESCE(EXCLUDED.code_agent_session_id, rooms.code_agent_session_id),
            code_agent_status = COALESCE(EXCLUDED.code_agent_status, rooms.code_agent_status),
            code_agent_access = COALESCE(EXCLUDED.code_agent_access, rooms.code_agent_access),
            code_agent_mode = COALESCE(EXCLUDED.code_agent_mode, rooms.code_agent_mode),
            code_agent_backend = COALESCE(EXCLUDED.code_agent_backend, rooms.code_agent_backend),
            personal_agent_owner_id = COALESCE(rooms.personal_agent_owner_id, EXCLUDED.personal_agent_owner_id),
            personal_agent_thread_kind = COALESCE(rooms.personal_agent_thread_kind, EXCLUDED.personal_agent_thread_kind),
            personal_agent_goal_id = COALESCE(rooms.personal_agent_goal_id, EXCLUDED.personal_agent_goal_id),
            personal_agent_memory_id = rooms.personal_agent_memory_id,
            updated_at = NOW()
          RETURNING ${ROOM_COLUMNS}`,
          [
            room.id,
            room.name,
            room.description || '',
            room.createdAt,
            room.lastActivityAt || room.createdAt,
            room.creatorId,
            room.type || 'chat',
            room.sandboxId || null,
            room.sandboxStatus || null,
            room.sandboxUpdatedAt || null,
            room.sandboxArtifactVersion || null,
            room.sandboxCodeAgentSourceRef || null,
            room.codeAgentSessionId || null,
            room.codeAgentStatus || null,
            room.codeAgentAccess || null,
            room.codeAgentMode || null,
            room.codeAgentBackend || null,
            room.type !== undefined,
            room.personalAgentOwnerId || null,
            room.personalAgentThreadKind || null,
            room.personalAgentGoalId || null,
            room.personalAgentMemoryId || null,
          ]
        );

        if (result.rows[0]) {
          await client.query(
            `INSERT INTO room_members (room_id, client_id, role, joined_at)
            VALUES ($1, $2, 'owner', $3)
            ON CONFLICT (room_id, client_id) DO UPDATE SET
              role = 'owner'`,
            [room.id, room.creatorId, room.createdAt]
          );
        }

        this.logger.debug('Room saved to PostgreSQL', { roomId: room.id, creatorId: room.creatorId });
        return result.rows[0] ? mapRoom(result.rows[0]) : null;
      });
    } catch (error) {
      this.logger.error('Error saving room to PostgreSQL', { error, roomId: room.id, creatorId: room.creatorId });
      return null;
    }
  }

  async addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = new Date().toISOString()): Promise<RoomMember | null> {
    try {
      const result = await this.pool.query<RoomMemberRow>(
        `INSERT INTO room_members (room_id, client_id, role, joined_at)
        SELECT $1, $2, $3, $4 FROM rooms
        WHERE id = $1 AND (personal_agent_owner_id IS NULL OR personal_agent_owner_id = $2)
        ON CONFLICT (room_id, client_id) DO UPDATE SET
          role = CASE
            WHEN room_members.role = 'owner' THEN 'owner'
            WHEN EXCLUDED.role = 'owner' THEN 'owner'
            ELSE room_members.role
          END
        RETURNING ${ROOM_MEMBER_COLUMNS}`,
        [roomId, clientId, role, joinedAt]
      );
      return result.rows[0] ? mapRoomMember(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error adding PostgreSQL room member', { error, roomId, clientId, role });
      return null;
    }
  }

  async removeRoomMember(roomId: string, clientId: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `DELETE FROM room_members
        WHERE room_id = $1 AND client_id = $2 AND role <> 'owner'`,
        [roomId, clientId]
      );
      return (result.rowCount || 0) > 0;
    } catch (error) {
      this.logger.error('Error removing PostgreSQL room member', { error, roomId, clientId });
      return false;
    }
  }

  async getRoomMember(roomId: string, clientId: string): Promise<RoomMember | null> {
    try {
      const result = await this.pool.query<RoomMemberRow>(
        `SELECT ${ROOM_MEMBER_COLUMNS}
        FROM room_members
        WHERE room_id = $1 AND client_id = $2`,
        [roomId, clientId]
      );
      return result.rows[0] ? mapRoomMember(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room member', { error, roomId, clientId });
      return null;
    }
  }

  async setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null): Promise<RoomMember | null> {
    try {
      const result = await this.pool.query<RoomMemberRow>(
        `UPDATE room_members
        SET nickname = $3
        WHERE room_id = $1 AND client_id = $2
        RETURNING ${ROOM_MEMBER_COLUMNS}`,
        [roomId, clientId, nickname],
      );
      return result.rows[0] ? mapRoomMember(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error updating PostgreSQL room member nickname', { error, roomId, clientId });
      return null;
    }
  }

  async isRoomMember(roomId: string, clientId: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'SELECT 1 FROM room_members WHERE room_id = $1 AND client_id = $2 LIMIT 1',
        [roomId, clientId]
      );
      return result.rows.length > 0;
    } catch (error) {
      this.logger.error('Error checking PostgreSQL room membership', { error, roomId, clientId });
      return false;
    }
  }

  async readRoomMembers(roomId: string): Promise<RoomMember[]> {
    try {
      const result = await this.pool.query<RoomMemberRow>(
        `SELECT ${ROOM_MEMBER_COLUMNS}
        FROM room_members
        WHERE room_id = $1
        ORDER BY joined_at ASC`,
        [roomId]
      );
      return result.rows.map(mapRoomMember);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room members', { error, roomId });
      return [];
    }
  }

  async savePushSubscription(subscription: SavePushSubscriptionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO push_subscriptions (endpoint, client_id, browser_instance_id, p256dh, auth, user_agent, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
      ON CONFLICT (endpoint) DO UPDATE SET
        client_id = EXCLUDED.client_id,
        browser_instance_id = EXCLUDED.browser_instance_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        updated_at = EXCLUDED.updated_at`,
      [
        subscription.endpoint,
        subscription.clientId,
        subscription.browserInstanceId || null,
        subscription.p256dh,
        subscription.auth,
        subscription.userAgent || null,
      ]
    );
  }

  async deletePushSubscription(clientId: string, endpoint: string): Promise<boolean> {
    const result = await this.pool.query(
      'DELETE FROM push_subscriptions WHERE client_id = $1 AND endpoint = $2',
      [clientId, endpoint]
    );
    return (result.rowCount || 0) > 0;
  }

  async readPushSubscriptionsByRoom(roomId: string): Promise<PushSubscriptionRecord[]> {
    try {
      const result = await this.pool.query<PushSubscriptionRow>(
        `SELECT ps.${PUSH_SUBSCRIPTION_COLUMNS.replace(/, /g, ', ps.')}
        FROM push_subscriptions ps
        INNER JOIN room_members rm ON rm.client_id = ps.client_id
        WHERE rm.room_id = $1
        ORDER BY ps.updated_at DESC`,
        [roomId]
      );
      return result.rows.map(mapPushSubscription);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room push subscriptions', { error, roomId });
      return [];
    }
  }

  async setRoomNotificationsMuted(roomId: string, clientId: string, muted: boolean): Promise<boolean> {
    try {
      if (muted) {
        const result = await this.pool.query(
          `INSERT INTO room_notification_preferences (room_id, client_id, muted, updated_at)
          SELECT room_id, client_id, TRUE, NOW()
          FROM room_members
          WHERE room_id = $1 AND client_id = $2
          ON CONFLICT (room_id, client_id) DO UPDATE SET
            muted = TRUE,
            updated_at = NOW()`,
          [roomId, clientId],
        );
        return (result.rowCount || 0) > 0;
      }

      const member = await this.getRoomMember(roomId, clientId);
      if (!member) return false;
      await this.pool.query(
        'DELETE FROM room_notification_preferences WHERE room_id = $1 AND client_id = $2',
        [roomId, clientId],
      );
      return true;
    } catch (error) {
      this.logger.error('Error updating PostgreSQL room notification preference', { error, roomId, clientId, muted });
      return false;
    }
  }

  async isRoomNotificationsMuted(roomId: string, clientId: string): Promise<boolean> {
    const result = await this.pool.query<{ muted: boolean }>(
      `SELECT muted
      FROM room_notification_preferences
      WHERE room_id = $1 AND client_id = $2`,
      [roomId, clientId],
    );
    return result.rows[0]?.muted === true;
  }

  async readMutedNotificationClientIdsByRoom(roomId: string): Promise<string[]> {
    const result = await this.pool.query<{ client_id: string }>(
      `SELECT client_id
      FROM room_notification_preferences
      WHERE room_id = $1 AND muted = TRUE`,
      [roomId],
    );
    return result.rows.map(row => row.client_id);
  }

  async getAccountByClientId(clientId: string): Promise<ClientAccount | null> {
    try {
      const result = await this.pool.query<ClientAccountRow>(
        `SELECT ${ACCOUNT_SELECT_COLUMNS}
        FROM client_account_links cal
        INNER JOIN accounts a ON a.id = cal.account_id
        LEFT JOIN account_identities google_identity
          ON google_identity.account_id = a.id
          AND google_identity.provider = 'google'
        WHERE cal.client_id = $1
        LIMIT 1`,
        [clientId]
      );
      return result.rows[0] ? mapClientAccount(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL account by client ID', { error, clientId });
      throw error;
    }
  }

  async getAccountByGoogleSubject(providerSubject: string): Promise<ClientAccount | null> {
    try {
      const result = await this.pool.query<ClientAccountRow>(
        `SELECT ${ACCOUNT_SELECT_COLUMNS}
        FROM account_identities matched_identity
        INNER JOIN accounts a ON a.id = matched_identity.account_id
        LEFT JOIN account_identities google_identity
          ON google_identity.account_id = a.id
          AND google_identity.provider = 'google'
        WHERE matched_identity.provider = 'google'
          AND matched_identity.provider_subject = $1
        LIMIT 1`,
        [providerSubject]
      );
      return result.rows[0] ? mapClientAccount(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL account by Google subject', { error });
      throw error;
    }
  }

  async getAccountRoles(accountId: string): Promise<AccountRole[]> {
    try {
      const result = await this.pool.query<{ role: AccountRole }>(
        `SELECT role
        FROM account_roles
        WHERE account_id = $1
        ORDER BY role`,
        [accountId],
      );
      return result.rows.map(row => row.role);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL account roles', { error, accountId });
      throw error;
    }
  }

  async grantAccountRole(input: GrantAccountRoleInput): Promise<boolean | null> {
    const now = input.now || new Date().toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const account = await client.query(
        'SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE',
        [input.accountId],
      );
      if (account.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      const inserted = await client.query(
        `INSERT INTO account_roles (
          account_id, role, granted_by_account_id, granted_at
        ) VALUES ($1, $2, $3, $4)
        ON CONFLICT (account_id, role) DO NOTHING
        RETURNING account_id`,
        [input.accountId, input.role, input.grantedByAccountId || null, now],
      );
      if (inserted.rows.length > 0) {
        await client.query(
          `INSERT INTO account_role_events (
            id, account_id, role, action, actor_account_id, metadata, created_at
          ) VALUES ($1, $2, $3, 'grant', $4, $5::jsonb, $6)`,
          [
            input.id,
            input.accountId,
            input.role,
            input.grantedByAccountId || null,
            JSON.stringify(input.metadata || {}),
            now,
          ],
        );
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error granting PostgreSQL account role', {
        error,
        accountId: input.accountId,
        role: input.role,
      });
      throw error;
    } finally {
      client.release();
    }
  }

  async createPasswordAccountForClient(input: CreatePasswordAccountInput): Promise<ClientAccount | null> {
    const now = input.now || new Date().toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ account_id: string }>(
        `SELECT account_id
        FROM client_account_links
        WHERE client_id = $1
        FOR UPDATE`,
        [input.clientId],
      );
      const accountId = existing.rows[0]?.account_id || input.accountId;
      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO accounts (
            id, primary_client_id, created_at, updated_at, last_login_at
          ) VALUES ($1, $2, $3, $3, $3)`,
          [accountId, input.clientId, now],
        );
        await client.query(
          `INSERT INTO client_account_links (client_id, account_id, linked_at)
          VALUES ($1, $2, $3)`,
          [input.clientId, accountId, now],
        );
      }
      await client.query(
        `INSERT INTO account_identities (
          account_id, provider, provider_subject, created_at, updated_at
        ) VALUES ($1, 'password', $2, $3, $3)
        ON CONFLICT (provider, provider_subject) DO UPDATE SET
          account_id = EXCLUDED.account_id,
          updated_at = EXCLUDED.updated_at`,
        [accountId, input.clientId, now],
      );
      await client.query(
        `INSERT INTO account_memberships (account_id, created_at, updated_at)
        VALUES ($1, $2, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query(
        `INSERT INTO account_credit_balances (account_id, updated_at)
        VALUES ($1, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query('COMMIT');
      return this.getAccountByClientId(input.clientId);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error creating PostgreSQL password account', { error, clientId: input.clientId });
      return null;
    } finally {
      client.release();
    }
  }

  async setPasswordAccountCredentials(
    input: SetPasswordAccountCredentialsInput,
  ): Promise<ClientAccount | null> {
    if (
      !input.passwordHash
      || input.authToken.clientId !== input.clientId
      || input.authToken.accountId !== input.accountId
      || input.authToken.authMethod !== 'password'
    ) {
      throw new Error('Password account credentials do not match their account and client');
    }
    const now = input.now || input.authToken.createdAt;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ account_id: string }>(
        `SELECT account_id
        FROM client_account_links
        WHERE client_id = $1
        FOR UPDATE`,
        [input.clientId],
      );
      const accountId = existing.rows[0]?.account_id || input.accountId;
      if (existing.rows[0] && accountId !== input.accountId) {
        throw new Error('Password credential update targeted a different account');
      }
      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO accounts (
            id, primary_client_id, created_at, updated_at, last_login_at
          ) VALUES ($1, $2, $3, $3, $3)`,
          [accountId, input.clientId, now],
        );
        await client.query(
          `INSERT INTO client_account_links (client_id, account_id, linked_at)
          VALUES ($1, $2, $3)`,
          [input.clientId, accountId, now],
        );
      } else {
        await client.query(
          `UPDATE accounts
          SET updated_at = $2::timestamptz,
            last_login_at = $2::timestamptz
          WHERE id = $1`,
          [accountId, now],
        );
      }
      await client.query(
        `INSERT INTO account_identities (
          account_id, provider, provider_subject, created_at, updated_at
        ) VALUES ($1, 'password', $2, $3, $3)
        ON CONFLICT (provider, provider_subject) DO UPDATE SET
          account_id = EXCLUDED.account_id,
          updated_at = EXCLUDED.updated_at`,
        [accountId, input.clientId, now],
      );
      await client.query(
        `INSERT INTO account_memberships (account_id, created_at, updated_at)
        VALUES ($1, $2, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query(
        `INSERT INTO account_credit_balances (account_id, updated_at)
        VALUES ($1, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query(
        `INSERT INTO client_passwords (client_id, password_hash, created_at, updated_at)
        VALUES ($1, $2, $3, $3)
        ON CONFLICT (client_id) DO UPDATE SET
          password_hash = EXCLUDED.password_hash,
          updated_at = EXCLUDED.updated_at`,
        [input.clientId, input.passwordHash, now],
      );
      await client.query(
        'DELETE FROM client_auth_tokens WHERE client_id = $1',
        [input.clientId],
      );
      await client.query(
        `INSERT INTO client_auth_tokens (
          token_hash, client_id, account_id, auth_method,
          created_at, last_used_at, expires_at
        ) VALUES ($1, $2, $3, 'password', $4, $4, $5)`,
        [
          input.authToken.tokenHash,
          input.clientId,
          accountId,
          input.authToken.createdAt,
          input.authToken.expiresAt || null,
        ],
      );
      await client.query('COMMIT');
      return this.getAccountByClientId(input.clientId);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error setting atomic PostgreSQL password account credentials', {
        error,
        clientId: input.clientId,
        accountId: input.accountId,
      });
      throw error;
    } finally {
      client.release();
    }
  }

  async createGoogleAccountForClient(input: CreateGoogleAccountInput): Promise<ClientAccount | null> {
    const now = input.now || new Date().toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ account_id: string }>(
        `SELECT account_id
        FROM client_account_links
        WHERE client_id = $1
        FOR UPDATE`,
        [input.clientId],
      );
      const accountId = existing.rows[0]?.account_id || input.accountId;
      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO accounts (id, primary_client_id, display_name, avatar_url, created_at, updated_at, last_login_at)
          VALUES ($1, $2, $3, $4, $5, $5, $5)`,
          [
            accountId,
            input.clientId,
            input.displayName || null,
            input.avatarUrl || null,
            now,
          ],
        );
        await client.query(
          `INSERT INTO client_account_links (client_id, account_id, linked_at)
          VALUES ($1, $2, $3)`,
          [input.clientId, accountId, now],
        );
      } else {
        await client.query(
          `UPDATE accounts
          SET display_name = COALESCE($2, display_name),
            avatar_url = COALESCE($3, avatar_url),
            updated_at = $4,
            last_login_at = $4
          WHERE id = $1`,
          [accountId, input.displayName || null, input.avatarUrl || null, now],
        );
      }
      await client.query(
        `INSERT INTO account_identities (account_id, provider, provider_subject, email, email_verified, created_at, updated_at)
        VALUES ($1, 'google', $2, $3, $4, $5, $5)`,
        [
          accountId,
          input.providerSubject,
          input.email || null,
          Boolean(input.emailVerified),
          now,
        ]
      );
      await client.query(
        `INSERT INTO account_memberships (account_id, created_at, updated_at)
        VALUES ($1, $2, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query(
        `INSERT INTO account_credit_balances (account_id, updated_at)
        VALUES ($1, $2)
        ON CONFLICT (account_id) DO NOTHING`,
        [accountId, now],
      );
      await client.query('COMMIT');
      return this.getAccountByClientId(input.clientId);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error creating PostgreSQL Google account', { error, clientId: input.clientId });
      if ((error as { code?: string })?.code === '23505') {
        const racedAccount = await this.getAccountByGoogleSubject(input.providerSubject);
        if (racedAccount) return racedAccount;
        return null;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now = new Date().toISOString()): Promise<ClientAccount | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const account = await client.query<{ id: string }>(
        `SELECT id FROM accounts WHERE id = $1 FOR UPDATE`,
        [accountId],
      );
      if (!account.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      const identity = await client.query<{ account_id: string }>(
        `SELECT account_id
        FROM account_identities
        WHERE account_id = $1
          AND provider = 'google'
          AND provider_subject = $2
        FOR UPDATE`,
        [accountId, profile.providerSubject],
      );
      if (!identity.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query(
        `UPDATE accounts
        SET display_name = COALESCE($2, display_name),
            avatar_url = COALESCE($3, avatar_url),
            updated_at = $4,
            last_login_at = $4
        WHERE id = $1`,
        [accountId, profile.displayName || null, profile.avatarUrl || null, now]
      );
      await client.query(
        `UPDATE account_identities
        SET email = COALESCE($2, email),
            email_verified = $3,
            updated_at = $4
        WHERE account_id = $1 AND provider = 'google' AND provider_subject = $5`,
        [
          accountId,
          profile.email || null,
          Boolean(profile.emailVerified),
          now,
          profile.providerSubject,
        ]
      );
      const result = await client.query<ClientAccountRow>(
        `SELECT ${ACCOUNT_SELECT_COLUMNS}
        FROM accounts a
        LEFT JOIN account_identities google_identity
          ON google_identity.account_id = a.id
          AND google_identity.provider = 'google'
        WHERE a.id = $1
        LIMIT 1`,
        [accountId]
      );
      await client.query('COMMIT');
      return result.rows[0] ? mapClientAccount(result.rows[0]) : null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error updating PostgreSQL Google account login', { error, accountId });
      throw error;
    } finally {
      client.release();
    }
  }

  async disconnectGoogleAccount(
    input: DisconnectGoogleAccountInput,
  ): Promise<DisconnectGoogleAccountResult> {
    const now = input.now || new Date().toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const state = await client.query<{
        account_id: string;
        has_password: boolean;
        google_linked: boolean;
      }>(
        `SELECT link.account_id,
          EXISTS (
            SELECT 1 FROM client_passwords password
            WHERE password.client_id = link.client_id
          ) AS has_password,
          EXISTS (
            SELECT 1 FROM account_identities identity
            WHERE identity.account_id = link.account_id
              AND identity.provider = 'google'
          ) AS google_linked
        FROM client_account_links link
        INNER JOIN accounts a ON a.id = link.account_id
        WHERE link.client_id = $1
        FOR UPDATE OF link, a`,
        [input.clientId],
      );
      const account = state.rows[0];
      if (!account) {
        await client.query('ROLLBACK');
        return 'account_not_found';
      }
      if (!account.google_linked) {
        await client.query('ROLLBACK');
        return 'not_linked';
      }
      if (!account.has_password) {
        await client.query('ROLLBACK');
        return 'password_required';
      }

      await client.query(
        `DELETE FROM account_identities
        WHERE account_id = $1 AND provider = 'google'`,
        [account.account_id],
      );
      await client.query(
        `UPDATE accounts
        SET display_name = NULL,
          avatar_url = NULL,
          updated_at = $2
        WHERE id = $1`,
        [account.account_id, now],
      );
      await client.query(
        `INSERT INTO account_identity_events (
          id, account_id, provider, action, actor_client_id, metadata, created_at
        ) VALUES ($1, $2, 'google', 'disconnect', $3, $4::jsonb, $5)`,
        [
          input.id,
          account.account_id,
          input.clientId,
          JSON.stringify({ source: 'account_settings' }),
          now,
        ],
      );
      await client.query('COMMIT');
      return 'disconnected';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error('Error disconnecting PostgreSQL Google account', {
        error,
        clientId: input.clientId,
      });
      throw error;
    } finally {
      client.release();
    }
  }

  private async getGuestEntitlement(
    client: PostgresClient,
    clientId: string,
    now: string,
  ): Promise<AccountEntitlement> {
    let period = getUtcMonthPeriod(now);
    await client.query(
      `INSERT INTO guest_credit_balances (client_id, updated_at)
      VALUES ($1, $2::timestamptz) ON CONFLICT (client_id) DO NOTHING`,
      [clientId, now],
    );
    const state = await client.query<{
      available_usd: number | string;
      lifetime_usage_usd: number | string;
      monthly_credit_period_start: string | Date | null;
      monthly_credit_remaining_usd: number | string;
      updated_at: string | Date;
    }>(
      'SELECT * FROM guest_credit_balances WHERE client_id = $1 FOR UPDATE',
      [clientId],
    );
    const row = state.rows[0];
    if (row.monthly_credit_period_start && toDateOnly(row.monthly_credit_period_start) > period.start) {
      period = getUtcMonthPeriod(`${toDateOnly(row.monthly_credit_period_start)}T00:00:00.000Z`);
    }
    let availableUsd = Number(row.available_usd);
    let remainingUsd = Number(row.monthly_credit_remaining_usd);
    if (!row.monthly_credit_period_start || toDateOnly(row.monthly_credit_period_start) !== period.start) {
      availableUsd = availableUsd - remainingUsd + MONTHLY_CREDIT_USD.free;
      remainingUsd = Math.min(MONTHLY_CREDIT_USD.free, Math.max(0, availableUsd));
      await client.query(
        `UPDATE guest_credit_balances SET available_usd = $2,
          monthly_credit_period_start = $3::date, monthly_credit_remaining_usd = $4,
          updated_at = $5::timestamptz WHERE client_id = $1`,
        [clientId, availableUsd, period.start, remainingUsd, now],
      );
      row.updated_at = now;
    }
    return {
      tier: 'guest', status: 'active', effectiveTier: 'guest',
      creditBalanceUsd: availableUsd,
      lifetimeUsageUsd: Number(row.lifetime_usage_usd),
      creditState: availableUsd > 0 ? 'available' : 'exhausted',
      queuePriority: 100,
      monthlyCreditAllowanceUsd: MONTHLY_CREDIT_USD.free,
      monthlyCreditRemainingUsd: remainingUsd,
      monthlyCreditPeriodStart: period.start,
      monthlyCreditPeriodEnd: period.end,
      updatedAt: toIsoString(row.updated_at),
    };
  }

  private async settleGuestAIUsage(
    client: PostgresClient,
    input: AccountAIUsageInput,
    now: string,
  ): Promise<AccountAIUsageSettlement> {
    const entitlement = await this.getGuestEntitlement(client, input.clientId, now);
    const existing = await client.query<{
      client_id: string; source: string; provider: string; model_id: string;
      cost_usd: number | string; credit_applied_usd: number | string;
    }>('SELECT * FROM guest_ai_usage_events WHERE id = $1', [input.id]);
    const row = existing.rows[0];
    if (row) {
      if (row.client_id !== input.clientId || row.source !== input.source
        || row.provider !== input.provider || row.model_id !== input.modelId
        || Math.abs(Number(row.cost_usd) - input.costUsd) >= 0.0000000005) {
        throw new Error('Guest AI usage id is already bound to different usage');
      }
      return {
        membershipTier: 'guest', costUsd: Number(row.cost_usd),
        creditAppliedUsd: Number(row.credit_applied_usd),
        creditBalanceUsd: entitlement.creditBalanceUsd, duplicate: true,
      };
    }
    const creditAppliedUsd = Math.min(
      Math.max(0, entitlement.creditBalanceUsd + CREDIT_OVERDRAFT_LIMIT_USD), input.costUsd,
    );
    await client.query(
      `INSERT INTO guest_ai_usage_events
        (id, client_id, cost_usd, credit_applied_usd, provider, model_id, source, room_id, turn_id, message_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)`,
      [input.id, input.clientId, input.costUsd, creditAppliedUsd, input.provider, input.modelId,
        input.source, input.roomId || null, input.turnId || null, input.messageId || null, now],
    );
    const updated = await client.query<{ available_usd: number | string }>(
      `UPDATE guest_credit_balances SET available_usd = GREATEST(-5, available_usd - $2),
        monthly_credit_remaining_usd = GREATEST(0, monthly_credit_remaining_usd - $3),
        lifetime_usage_usd = lifetime_usage_usd + $4, updated_at = $5::timestamptz
      WHERE client_id = $1 RETURNING available_usd`,
      [input.clientId, creditAppliedUsd,
        Math.min(entitlement.monthlyCreditRemainingUsd || 0, creditAppliedUsd), input.costUsd, now],
    );
    return {
      membershipTier: 'guest', costUsd: input.costUsd, creditAppliedUsd,
      creditBalanceUsd: Number(updated.rows[0].available_usd), duplicate: false,
    };
  }

  private async reconcileMonthlyCredits(
    client: PostgresClient,
    accountId: string,
    now: string,
  ): Promise<void> {
    const period = getUtcMonthPeriod(now);
    const state = await client.query<{
      tier: MembershipTier;
      status: MembershipStatus;
      available_usd: number | string;
      monthly_credit_period_start: string | Date | null;
      monthly_credit_granted_usd: number | string;
      monthly_credit_remaining_usd: number | string;
      is_admin: boolean;
    }>(
      `SELECT membership.tier,
        membership.status,
        balance.available_usd,
        balance.monthly_credit_period_start,
        balance.monthly_credit_granted_usd,
        balance.monthly_credit_remaining_usd,
        EXISTS (
          SELECT 1 FROM account_roles role
          WHERE role.account_id = membership.account_id
            AND role.role = 'admin'
        ) AS is_admin
      FROM account_memberships AS membership
      JOIN account_credit_balances AS balance
        ON balance.account_id = membership.account_id
      WHERE membership.account_id = $1
      FOR UPDATE OF membership, balance`,
      [accountId],
    );
    const row = state.rows[0];
    if (!row) return;

    let availableUsd = Number(row.available_usd) || 0;
    let grantedUsd = Number(row.monthly_credit_granted_usd) || 0;
    let remainingUsd = Number(row.monthly_credit_remaining_usd) || 0;
    const previousPeriodStart = row.monthly_credit_period_start
      ? toDateOnly(row.monthly_credit_period_start)
      : null;
    let changed = false;

    if (previousPeriodStart !== period.start) {
      if (remainingUsd > 0 && previousPeriodStart) {
        availableUsd -= remainingUsd;
        const expirationKey = `free-monthly-expiration:${accountId}:${previousPeriodStart}`;
        await client.query(
          `INSERT INTO account_credit_ledger (
            id, account_id, kind, amount_usd, balance_after_usd,
            idempotency_key, note, metadata, created_at
          ) VALUES ($1, $2, 'expiration', $3, $4, $1, $5, $6::jsonb, $7)`,
          [
            expirationKey,
            accountId,
            -remainingUsd,
            availableUsd,
            'Unused monthly credits expired',
            toJsonb({
              source: 'monthly_allowance',
              periodStart: previousPeriodStart,
            }),
            now,
          ],
        );
      }
      grantedUsd = 0;
      remainingUsd = 0;
      changed = true;
    }

    const effectiveTier = resolveEffectiveMembershipTier(row.tier, row.status);
    const allowanceUsd = row.is_admin ? 0 : MONTHLY_CREDIT_USD[effectiveTier];
    if (grantedUsd < allowanceUsd) {
      const grantUsd = allowanceUsd - grantedUsd;
      availableUsd += grantUsd;
      grantedUsd += grantUsd;
      remainingUsd = Math.min(remainingUsd + grantUsd, Math.max(0, availableUsd));
      const grantKey = `monthly-grant:${accountId}:${period.start}:${allowanceUsd}`;
      await client.query(
        `INSERT INTO account_credit_ledger (
          id, account_id, kind, amount_usd, balance_after_usd,
          idempotency_key, note, metadata, created_at
        ) VALUES ($1, $2, 'grant', $3, $4, $1, $5, $6::jsonb, $7)`,
        [
          grantKey,
          accountId,
          grantUsd,
          availableUsd,
          `Monthly ${effectiveTier} account credits`,
          toJsonb({
            source: 'monthly_allowance',
            periodStart: period.start,
            periodEnd: period.end,
          }),
          now,
        ],
      );
      changed = true;
    }

    if (changed) {
      await client.query(
        `UPDATE account_credit_balances
        SET available_usd = $2,
          monthly_credit_period_start = $3::date,
          monthly_credit_granted_usd = $4,
          monthly_credit_remaining_usd = $5,
          updated_at = $6::timestamptz
        WHERE account_id = $1`,
        [accountId, availableUsd, period.start, grantedUsd, remainingUsd, now],
      );
    }
  }

  private async getAccountEntitlementByAccountId(
    accountId: string,
    now = new Date().toISOString(),
  ): Promise<AccountEntitlement | null> {
    return this.transaction(async client => {
      await this.reconcileMonthlyCredits(client, accountId, now);
      const result = await client.query<AccountEntitlementRow>(
        `SELECT membership.account_id,
          membership.tier,
          membership.status,
          membership.priority_override,
          membership.current_period_start,
          membership.current_period_end,
          membership.external_provider,
          balance.available_usd,
          balance.lifetime_usage_usd,
          balance.monthly_credit_period_start,
          balance.monthly_credit_granted_usd,
          balance.monthly_credit_remaining_usd,
          EXISTS (
            SELECT 1 FROM account_roles role
            WHERE role.account_id = membership.account_id
              AND role.role = 'admin'
          ) AS is_admin,
          GREATEST(membership.updated_at, balance.updated_at) AS updated_at
        FROM account_memberships AS membership
        JOIN account_credit_balances AS balance
          ON balance.account_id = membership.account_id
        WHERE membership.account_id = $1
        LIMIT 1`,
        [accountId],
      );
      return result.rows[0] ? mapAccountEntitlement(result.rows[0]) : null;
    });
  }

  async getAccountEntitlementByClientId(
    clientId: string,
    now = new Date().toISOString(),
  ): Promise<AccountEntitlement | null> {
    try {
      return await this.transaction(async client => {
        const link = await client.query<{ account_id: string }>(
          `SELECT account_id FROM client_account_links WHERE client_id = $1 LIMIT 1`,
          [clientId],
        );
        const accountId = link.rows[0]?.account_id;
        if (!accountId) return this.getGuestEntitlement(client, clientId, now);
        await this.reconcileMonthlyCredits(client, accountId, now);
        const result = await client.query<AccountEntitlementRow>(
          `SELECT membership.account_id,
            membership.tier,
            membership.status,
            membership.priority_override,
            membership.current_period_start,
            membership.current_period_end,
            membership.external_provider,
            balance.available_usd,
            balance.lifetime_usage_usd,
            balance.monthly_credit_period_start,
            balance.monthly_credit_granted_usd,
            balance.monthly_credit_remaining_usd,
            EXISTS (
              SELECT 1 FROM account_roles role
              WHERE role.account_id = membership.account_id
                AND role.role = 'admin'
            ) AS is_admin,
            GREATEST(membership.updated_at, balance.updated_at) AS updated_at
          FROM account_memberships AS membership
          JOIN account_credit_balances AS balance
            ON balance.account_id = membership.account_id
          WHERE membership.account_id = $1
          LIMIT 1`,
          [accountId],
        );
        return result.rows[0] ? mapAccountEntitlement(result.rows[0]) : null;
      });
    } catch (error) {
      this.logger.error('Error reading PostgreSQL account entitlement', { error, clientId });
      throw error;
    }
  }

  async updateAccountMembership(input: UpdateAccountMembershipInput): Promise<AccountEntitlement | null> {
    const now = input.now || new Date().toISOString();
    try {
      const updated = await this.transaction(async client => {
        const result = await client.query(
          `INSERT INTO account_memberships (
            account_id,
            tier,
            status,
            priority_override,
            current_period_start,
            current_period_end,
            external_provider,
            external_customer_id,
            external_subscription_id,
            created_at,
            updated_at
          )
          SELECT
            account.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10
          FROM accounts AS account
          WHERE account.id = $1
          ON CONFLICT (account_id) DO UPDATE SET
            tier = EXCLUDED.tier,
            status = EXCLUDED.status,
            priority_override = EXCLUDED.priority_override,
            current_period_start = EXCLUDED.current_period_start,
            current_period_end = EXCLUDED.current_period_end,
            external_provider = EXCLUDED.external_provider,
            external_customer_id = EXCLUDED.external_customer_id,
            external_subscription_id = EXCLUDED.external_subscription_id,
            updated_at = EXCLUDED.updated_at`,
          [
            input.accountId,
            input.tier,
            input.status,
            input.priorityOverride ?? null,
            input.currentPeriodStart ?? null,
            input.currentPeriodEnd ?? null,
            input.externalProvider ?? null,
            input.externalCustomerId ?? null,
            input.externalSubscriptionId ?? null,
            now,
          ],
        );
        if ((result.rowCount || 0) === 0) return false;
        await client.query(
          `INSERT INTO account_credit_balances (account_id, updated_at)
          VALUES ($1, $2)
          ON CONFLICT (account_id) DO NOTHING`,
          [input.accountId, now],
        );
        return true;
      });
      if (!updated) return null;
      return this.getAccountEntitlementByAccountId(input.accountId, now);
    } catch (error) {
      this.logger.error('Error updating PostgreSQL account membership', { error, accountId: input.accountId });
      throw error;
    }
  }

  async applyAccountMembershipChange(
    input: AccountMembershipChangeInput,
  ): Promise<AccountEntitlement | null> {
    if (!input.id || !input.idempotencyKey) {
      throw new Error('Membership change requires an id and idempotency key');
    }
    if (
      input.creditGrantUsd !== undefined
      && (
        !Number.isFinite(input.creditGrantUsd)
        || input.creditGrantUsd <= 0
        || input.creditGrantUsd > 999_999_999
      )
    ) {
      throw new Error('Membership credit grant must be a positive bounded USD value');
    }
    const now = input.now || new Date().toISOString();
    const requestFingerprint = fingerprintAccountMembershipChange(input);
    try {
      return await this.transaction(async client => {
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtext($1))',
          [`membership:${input.idempotencyKey}`],
        );
        const existingEvent = await client.query<{
          request_fingerprint: string;
          entitlement_snapshot: AccountEntitlement;
        }>(
          `SELECT request_fingerprint, entitlement_snapshot
          FROM account_membership_events
          WHERE idempotency_key = $1
          LIMIT 1`,
          [input.idempotencyKey],
        );
        if (existingEvent.rows[0]) {
          if (existingEvent.rows[0].request_fingerprint !== requestFingerprint) {
            throw new Error('Membership idempotency key is already bound to a different change');
          }
          return existingEvent.rows[0].entitlement_snapshot;
        }

        const membershipResult = await client.query(
          `INSERT INTO account_memberships (
            account_id,
            tier,
            status,
            priority_override,
            current_period_start,
            current_period_end,
            external_provider,
            external_customer_id,
            external_subscription_id,
            created_at,
            updated_at
          )
          SELECT
            account.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10
          FROM accounts AS account
          WHERE account.id = $1
          ON CONFLICT (account_id) DO UPDATE SET
            tier = EXCLUDED.tier,
            status = EXCLUDED.status,
            priority_override = EXCLUDED.priority_override,
            current_period_start = EXCLUDED.current_period_start,
            current_period_end = EXCLUDED.current_period_end,
            external_provider = EXCLUDED.external_provider,
            external_customer_id = EXCLUDED.external_customer_id,
            external_subscription_id = EXCLUDED.external_subscription_id,
            updated_at = EXCLUDED.updated_at`,
          [
            input.accountId,
            input.tier,
            input.status,
            input.priorityOverride ?? null,
            input.currentPeriodStart ?? null,
            input.currentPeriodEnd ?? null,
            input.externalProvider ?? null,
            input.externalCustomerId ?? null,
            input.externalSubscriptionId ?? null,
            now,
          ],
        );
        if ((membershipResult.rowCount || 0) === 0) return null;

        await client.query(
          `INSERT INTO account_credit_balances (account_id, updated_at)
          VALUES ($1, $2)
          ON CONFLICT (account_id) DO NOTHING`,
          [input.accountId, now],
        );
        const balanceResult = await client.query<{ available_usd: string | number }>(
          `SELECT available_usd
          FROM account_credit_balances
          WHERE account_id = $1
          FOR UPDATE`,
          [input.accountId],
        );
        if (!balanceResult.rows[0]) {
          throw new Error(`Account ${input.accountId} has no credit balance`);
        }

        if (input.creditGrantUsd !== undefined) {
          const existingCredit = await client.query<{
            account_id: string;
            amount_usd: string | number;
          }>(
            `SELECT account_id, amount_usd
            FROM account_credit_ledger
            WHERE idempotency_key = $1
            LIMIT 1`,
            [input.idempotencyKey],
          );
          if (existingCredit.rows[0]) {
            if (
              existingCredit.rows[0].account_id !== input.accountId
              || Math.abs(Number(existingCredit.rows[0].amount_usd) - input.creditGrantUsd) >= 0.0000000005
            ) {
              throw new Error('Membership credit idempotency key is already bound to a different grant');
            }
          } else {
            const currentBalance = Number(balanceResult.rows[0].available_usd) || 0;
            const nextBalance = currentBalance + input.creditGrantUsd;
            await client.query(
              `INSERT INTO account_credit_ledger (
                id,
                account_id,
                kind,
                amount_usd,
                balance_after_usd,
                idempotency_key,
                note,
                metadata,
                created_at
              ) VALUES ($1, $2, 'grant', $3, $4, $5, $6, $7::jsonb, $8)`,
              [
                `membership-credit:${input.id}`,
                input.accountId,
                input.creditGrantUsd,
                nextBalance,
                input.idempotencyKey,
                input.creditNote || null,
                toJsonb(input.metadata || {}),
                now,
              ],
            );
            await client.query(
              `UPDATE account_credit_balances
              SET available_usd = $2,
                updated_at = $3
              WHERE account_id = $1`,
              [input.accountId, nextBalance, now],
            );
          }
        }

        await this.reconcileMonthlyCredits(client, input.accountId, now);
        const entitlementResult = await client.query<AccountEntitlementRow>(
          `SELECT membership.account_id,
            membership.tier,
            membership.status,
            membership.priority_override,
            membership.current_period_start,
            membership.current_period_end,
            membership.external_provider,
            balance.available_usd,
            balance.lifetime_usage_usd,
            balance.monthly_credit_period_start,
            balance.monthly_credit_granted_usd,
            balance.monthly_credit_remaining_usd,
            EXISTS (
              SELECT 1 FROM account_roles role
              WHERE role.account_id = membership.account_id
                AND role.role = 'admin'
            ) AS is_admin,
            GREATEST(membership.updated_at, balance.updated_at) AS updated_at
          FROM account_memberships AS membership
          JOIN account_credit_balances AS balance
            ON balance.account_id = membership.account_id
          WHERE membership.account_id = $1
          LIMIT 1`,
          [input.accountId],
        );
        if (!entitlementResult.rows[0]) {
          throw new Error('Membership change did not produce an entitlement');
        }
        const entitlement = mapAccountEntitlement(entitlementResult.rows[0]);
        await client.query(
          `INSERT INTO account_membership_events (
            id,
            account_id,
            idempotency_key,
            request_fingerprint,
            tier,
            status,
            credit_grant_usd,
            entitlement_snapshot,
            metadata,
            created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)`,
          [
            input.id,
            input.accountId,
            input.idempotencyKey,
            requestFingerprint,
            input.tier,
            input.status,
            input.creditGrantUsd || 0,
            toJsonb(entitlement),
            toJsonb(input.metadata || {}),
            now,
          ],
        );
        return entitlement;
      });
    } catch (error) {
      this.logger.error('Error applying atomic PostgreSQL account membership change', {
        error,
        accountId: input.accountId,
        idempotencyKey: input.idempotencyKey,
      });
      throw error;
    }
  }

  async grantAccountCredits(input: AccountCreditGrantInput): Promise<AccountEntitlement | null> {
    if (!Number.isFinite(input.amountUsd) || input.amountUsd <= 0) {
      throw new Error('Credit grant amount must be a positive USD value');
    }
    const now = input.now || new Date().toISOString();
    await this.transaction(async client => {
      // Serialize concurrent webhook retries for the same idempotency key so
      // every caller observes the first committed grant instead of racing the
      // unique index and receiving a spurious failure.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [input.idempotencyKey],
      );
      const existing = await client.query<{ account_id: string; amount_usd: number | string }>(
        `SELECT account_id, amount_usd
        FROM account_credit_ledger
        WHERE idempotency_key = $1
        LIMIT 1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].account_id !== input.accountId) {
          throw new Error('Credit idempotency key is already bound to another account');
        }
        if (Math.abs(Number(existing.rows[0].amount_usd) - input.amountUsd) >= 0.0000000005) {
          throw new Error('Credit idempotency key is already bound to another amount');
        }
        return;
      }

      const balance = await client.query<{ available_usd: number | string }>(
        `SELECT available_usd
        FROM account_credit_balances
        WHERE account_id = $1
        FOR UPDATE`,
        [input.accountId],
      );
      if (!balance.rows[0]) {
        throw new Error(`Account ${input.accountId} has no credit balance`);
      }
      const currentBalance = Number(balance.rows[0].available_usd) || 0;
      const nextBalance = currentBalance + input.amountUsd;
      await client.query(
        `INSERT INTO account_credit_ledger (
          id,
          account_id,
          kind,
          amount_usd,
          balance_after_usd,
          idempotency_key,
          note,
          metadata,
          created_at
        ) VALUES ($1, $2, 'grant', $3, $4, $5, $6, $7::jsonb, $8)`,
        [
          input.id,
          input.accountId,
          input.amountUsd,
          nextBalance,
          input.idempotencyKey,
          input.note || null,
          toJsonb(input.metadata || {}),
          now,
        ],
      );
      await client.query(
        `UPDATE account_credit_balances
        SET available_usd = $2,
          updated_at = $3
        WHERE account_id = $1`,
        [input.accountId, nextBalance, now],
      );
    });
    return this.getAccountEntitlementByAccountId(input.accountId, now);
  }

  async settleAccountAIUsage(input: AccountAIUsageInput): Promise<AccountAIUsageSettlement | null> {
    if (!Number.isFinite(input.costUsd) || input.costUsd <= 0 || input.costUsd > 999_999_999) {
      throw new Error('Account AI usage cost must be a positive bounded USD value');
    }
    if (!input.id || !input.clientId || !input.provider || !input.modelId) {
      throw new Error('Account AI usage requires an id, client, provider, and model');
    }
    const now = input.now || new Date().toISOString();
    return this.transaction(async client => {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [input.id],
      );
      const accountLink = await client.query<{ account_id: string }>(
        `SELECT account_id
        FROM client_account_links
        WHERE client_id = $1
        LIMIT 1`,
        [input.clientId],
      );
      const accountId = accountLink.rows[0]?.account_id;
      if (!accountId) return this.settleGuestAIUsage(client, input, now);
      const previousGuestUsage = await client.query('SELECT id FROM guest_ai_usage_events WHERE id = $1', [input.id]);
      if (previousGuestUsage.rows[0]) return this.settleGuestAIUsage(client, input, now);
      await this.reconcileMonthlyCredits(client, accountId, now);

      const existing = await client.query<{
        account_id: string;
        source: AccountAIUsageInput['source'];
        cost_usd: number | string;
        credit_applied_usd: number | string;
        membership_tier: MembershipTier;
        provider: string;
        model_id: string;
      }>(
        `SELECT account_id, source, cost_usd, credit_applied_usd,
          membership_tier, provider, model_id
        FROM account_ai_usage_events
        WHERE assistant_run_id = $1
        LIMIT 1`,
        [input.id],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (
          row.account_id !== accountId
          || row.source !== input.source
          || row.provider !== input.provider
          || row.model_id !== input.modelId
          || Math.abs(Number(row.cost_usd) - input.costUsd) >= 0.0000000005
        ) {
          throw new Error('Account AI usage id is already bound to different usage');
        }
        const balance = await client.query<{ available_usd: number | string }>(
          `SELECT available_usd
          FROM account_credit_balances
          WHERE account_id = $1`,
          [accountId],
        );
        if (!balance.rows[0]) {
          throw new Error(`Account ${accountId} has no credit balance`);
        }
        return {
          accountId,
          membershipTier: row.membership_tier,
          costUsd: Number(row.cost_usd),
          creditAppliedUsd: Number(row.credit_applied_usd),
          creditBalanceUsd: Number(balance.rows[0].available_usd),
          duplicate: true,
        };
      }

      const entitlement = await client.query<{
        tier: MembershipTier;
        status: MembershipStatus;
        available_usd: number | string;
        monthly_credit_remaining_usd: number | string;
        is_admin: boolean;
      }>(
        `SELECT membership.tier,
          membership.status,
          balance.available_usd,
          balance.monthly_credit_remaining_usd,
          EXISTS (
            SELECT 1 FROM account_roles role
            WHERE role.account_id = membership.account_id
              AND role.role = 'admin'
          ) AS is_admin
        FROM account_memberships AS membership
        JOIN account_credit_balances AS balance
          ON balance.account_id = membership.account_id
        WHERE membership.account_id = $1
        FOR UPDATE OF membership, balance`,
        [accountId],
      );
      if (!entitlement.rows[0]) {
        throw new Error(`Account ${accountId} has no membership or credit balance`);
      }
      const membershipTier = resolveEffectiveMembershipTier(
        entitlement.rows[0].is_admin ? 'priority' : entitlement.rows[0].tier,
        entitlement.rows[0].is_admin ? 'active' : entitlement.rows[0].status,
      );
      const availableUsd = Number(entitlement.rows[0].available_usd) || 0;
      const creditAppliedUsd = entitlement.rows[0].is_admin
        ? 0
        : Math.min(Math.max(0, availableUsd + CREDIT_OVERDRAFT_LIMIT_USD), input.costUsd);
      const monthlyCreditAppliedUsd = Math.min(
        Number(entitlement.rows[0].monthly_credit_remaining_usd) || 0,
        creditAppliedUsd,
      );
      await client.query(
        `INSERT INTO account_ai_usage_events (
          assistant_run_id,
          account_id,
          cost_usd,
          credit_applied_usd,
          membership_tier,
          provider,
          model_id,
          source,
          room_id,
          turn_id,
          message_id,
          created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz)`,
        [
          input.id,
          accountId,
          input.costUsd,
          creditAppliedUsd,
          membershipTier,
          input.provider,
          input.modelId,
          input.source,
          input.roomId || null,
          input.turnId || null,
          input.messageId || null,
          now,
        ],
      );
      const updatedBalance = await client.query<{ available_usd: number | string }>(
        `UPDATE account_credit_balances
        SET available_usd = GREATEST(-5, available_usd - $2),
          monthly_credit_remaining_usd = GREATEST(0, monthly_credit_remaining_usd - $5),
          lifetime_usage_usd = lifetime_usage_usd + $3,
          updated_at = $4::timestamptz
        WHERE account_id = $1
        RETURNING available_usd`,
        [accountId, creditAppliedUsd, input.costUsd, now, monthlyCreditAppliedUsd],
      );
      if (!updatedBalance.rows[0]) {
        throw new Error(`Account ${accountId} lost its credit balance during usage settlement`);
      }
      return {
        accountId,
        membershipTier,
        costUsd: input.costUsd,
        creditAppliedUsd,
        creditBalanceUsd: Number(updatedBalance.rows[0].available_usd),
        duplicate: false,
      };
    });
  }

  async setClientPasswordHash(clientId: string, passwordHash: string): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO client_passwords (client_id, password_hash, created_at, updated_at)
        VALUES ($1, $2, NOW(), NOW())
        ON CONFLICT (client_id) DO UPDATE SET
          password_hash = EXCLUDED.password_hash,
          updated_at = EXCLUDED.updated_at`,
        [clientId, passwordHash]
      );
    } catch (error) {
      this.logger.error('Error setting PostgreSQL client password hash', { error, clientId });
      throw error;
    }
  }

  async getClientPasswordHash(clientId: string): Promise<string | null> {
    try {
      const result = await this.pool.query<{ password_hash: string }>(
        'SELECT password_hash FROM client_passwords WHERE client_id = $1',
        [clientId]
      );
      return result.rows[0]?.password_hash || null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL client password hash', { error, clientId });
      throw error;
    }
  }

  async saveClientAuthToken(token: ClientAuthTokenRecord): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO client_auth_tokens (token_hash, client_id, account_id, auth_method, created_at, last_used_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $5, $6)
        ON CONFLICT (token_hash) DO UPDATE SET
          client_id = EXCLUDED.client_id,
          account_id = EXCLUDED.account_id,
          auth_method = EXCLUDED.auth_method,
          last_used_at = EXCLUDED.last_used_at,
          expires_at = EXCLUDED.expires_at`,
        [
          token.tokenHash,
          token.clientId,
          token.accountId || null,
          token.authMethod || null,
          token.createdAt,
          token.expiresAt || null,
        ]
      );
    } catch (error) {
      this.logger.error('Error saving PostgreSQL client auth token', { error, clientId: token.clientId });
      throw error;
    }
  }

  async isClientAuthTokenValid(clientId: string, tokenHash: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `UPDATE client_auth_tokens
        SET last_used_at = NOW()
        WHERE client_id = $1
          AND token_hash = $2
          AND (expires_at IS NULL OR expires_at > NOW())`,
        [clientId, tokenHash]
      );
      return (result.rowCount || 0) > 0;
    } catch (error) {
      this.logger.error('Error checking PostgreSQL client auth token', { error, clientId });
      throw error;
    }
  }

  async deleteClientAuthToken(clientId: string, tokenHash: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM client_auth_tokens WHERE client_id = $1 AND token_hash = $2',
        [clientId, tokenHash]
      );
      return (result.rowCount || 0) > 0;
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL client auth token', { error, clientId });
      throw error;
    }
  }

  async deleteClientAuthTokens(clientId: string): Promise<void> {
    try {
      await this.pool.query('DELETE FROM client_auth_tokens WHERE client_id = $1', [clientId]);
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL client auth tokens', { error, clientId });
      throw error;
    }
  }

  async readRoomPasswordHash(roomId: string): Promise<string | null> {
    try {
      const result = await this.pool.query<{ password_hash: string | null }>(
        'SELECT password_hash FROM rooms WHERE id = $1',
        [roomId]
      );
      return result.rows[0]?.password_hash || null;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room password hash', { error, roomId });
      return null;
    }
  }

  async updateRoomSettings(roomId: string, updates: RoomSettingsUpdate): Promise<Room | null> {
    const hasPasswordHashUpdate = Object.prototype.hasOwnProperty.call(updates, 'passwordHash');
    const hasPostingScheduleUpdate = Object.prototype.hasOwnProperty.call(updates, 'postingSchedule');
    const hasCodeAgentAccessUpdate = Object.prototype.hasOwnProperty.call(updates, 'codeAgentAccess');
    const hasCodeAgentModeUpdate = Object.prototype.hasOwnProperty.call(updates, 'codeAgentMode');
    const hasCodeAgentBackendUpdate = Object.prototype.hasOwnProperty.call(updates, 'codeAgentBackend');

    try {
      const result = await this.pool.query<RoomRow>(
        `UPDATE rooms
        SET password_hash = CASE WHEN $2::boolean THEN $3 ELSE password_hash END,
          posting_schedule = CASE WHEN $4::boolean THEN $5::jsonb ELSE posting_schedule END,
          code_agent_access = CASE WHEN $6::boolean THEN $7 ELSE code_agent_access END,
          code_agent_mode = CASE WHEN $8::boolean THEN $9 ELSE code_agent_mode END,
          code_agent_backend = CASE WHEN $10::boolean THEN $11 ELSE code_agent_backend END,
          code_agent_session_id = CASE
            WHEN $10::boolean AND code_agent_backend IS DISTINCT FROM $11 THEN NULL
            ELSE code_agent_session_id
          END,
          code_agent_last_turn_id = CASE
            WHEN $10::boolean AND code_agent_backend IS DISTINCT FROM $11 THEN NULL
            ELSE code_agent_last_turn_id
          END,
          updated_at = NOW()
        WHERE id = $1
        RETURNING ${ROOM_COLUMNS}`,
        [
          roomId,
          hasPasswordHashUpdate,
          updates.passwordHash ?? null,
          hasPostingScheduleUpdate,
          toJsonb(updates.postingSchedule ?? null),
          hasCodeAgentAccessUpdate,
          updates.codeAgentAccess ?? null,
          hasCodeAgentModeUpdate,
          updates.codeAgentMode ?? null,
          hasCodeAgentBackendUpdate,
          updates.codeAgentBackend ?? null,
        ]
      );
      return result.rows[0] ? mapRoom(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error updating PostgreSQL room settings', { error, roomId });
      return null;
    }
  }

  async updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = new Date().toISOString()): Promise<RoomMember | null> {
    try {
      const result = await this.pool.query<RoomMemberRow>(
        `INSERT INTO room_members (room_id, client_id, role, joined_at)
        SELECT id, $2, $3, $4
        FROM rooms
        WHERE id = $1
        ON CONFLICT (room_id, client_id) DO UPDATE SET
          role = EXCLUDED.role
        RETURNING ${ROOM_MEMBER_COLUMNS}`,
        [roomId, clientId, role, joinedAt]
      );
      return result.rows[0] ? mapRoomMember(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error updating PostgreSQL room member role', { error, roomId, clientId, role });
      return null;
    }
  }

  async transferRoomOwnership(
    roomId: string,
    newOwnerClientId: string,
    previousOwnerRole: Exclude<RoomMemberRole, 'owner'> = 'admin',
  ): Promise<Room | null> {
    try {
      return await this.transaction(async client => {
        const roomResult = await client.query<RoomRow>(
          `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 FOR UPDATE`,
          [roomId]
        );
        if (roomResult.rows.length === 0) {
          return null;
        }

        const previousOwnerId = roomResult.rows[0].creator_id;

        await client.query(
          `UPDATE room_members
          SET role = $3
          WHERE room_id = $1 AND client_id = $2`,
          [roomId, previousOwnerId, previousOwnerRole]
        );

        await client.query(
          `INSERT INTO room_members (room_id, client_id, role, joined_at)
          VALUES ($1, $2, 'owner', NOW())
          ON CONFLICT (room_id, client_id) DO UPDATE SET
            role = 'owner'`,
          [roomId, newOwnerClientId]
        );

        const updated = await client.query<RoomRow>(
          `UPDATE rooms
          SET creator_id = $2, updated_at = NOW()
          WHERE id = $1
          RETURNING ${ROOM_COLUMNS}`,
          [roomId, newOwnerClientId]
        );
        return updated.rows[0] ? mapRoom(updated.rows[0]) : null;
      });
    } catch (error) {
      this.logger.error('Error transferring PostgreSQL room ownership', { error, roomId, newOwnerClientId });
      return null;
    }
  }

  async setClientNickname(clientId: string, nickname: string): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO client_profiles (client_id, nickname, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (client_id) DO UPDATE SET
          nickname = EXCLUDED.nickname,
          updated_at = EXCLUDED.updated_at`,
        [clientId, nickname]
      );
    } catch (error) {
      this.logger.error('Error setting PostgreSQL client nickname', { error, clientId });
    }
  }

  async getClientNicknames(clientIds: string[]): Promise<Record<string, string>> {
    if (clientIds.length === 0) {
      return {};
    }
    try {
      const result = await this.pool.query<{ client_id: string; nickname: string }>(
        'SELECT client_id, nickname FROM client_profiles WHERE client_id = ANY($1)',
        [clientIds]
      );
      const nicknames: Record<string, string> = {};
      for (const row of result.rows) {
        nicknames[row.client_id] = row.nickname;
      }
      return nicknames;
    } catch (error) {
      this.logger.error('Error reading PostgreSQL client nicknames', { error });
      return {};
    }
  }

  async recordClientPresenceEvent(event: ClientPresenceEventInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO client_presence_events (
        id, client_id, socket_id, browser_instance_id, action, reason, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp())`,
      [
        nanoid(16),
        event.clientId,
        event.socketId,
        event.browserInstanceId || null,
        event.action,
        event.reason || null,
      ]
    );
  }

  async readRoomsByUser(clientId: string): Promise<Room[]> {
    const result = await this.pool.query<RoomRow>(
      `SELECT ${ROOM_COLUMNS}
      FROM rooms
      WHERE creator_id = $1 AND personal_agent_owner_id IS NULL
      ORDER BY last_activity_at DESC, created_at DESC`,
      [clientId]
    );
    return result.rows.map(mapRoom);
  }

  async saveRoomForUser(roomId: string, clientId: string, savedAt = new Date().toISOString()): Promise<Room | null> {
    const result = await this.pool.query<RoomRow>(
      `WITH saved AS (
        INSERT INTO room_saves (room_id, client_id, saved_at)
        SELECT id, $2, $3 FROM rooms
        WHERE id = $1 AND personal_agent_owner_id IS NULL
        ON CONFLICT (room_id, client_id) DO UPDATE SET saved_at = EXCLUDED.saved_at
        RETURNING room_id
      )
      SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = (SELECT room_id FROM saved)`,
      [roomId, clientId, savedAt],
    );
    return result.rows[0] ? mapRoom(result.rows[0]) : null;
  }

  async removeSavedRoomForUser(roomId: string, clientId: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM room_saves
      WHERE room_id = $1 AND client_id = $2`,
      [roomId, clientId]
    );
    return (result.rowCount || 0) > 0;
  }

  async readRoomSaverClientIds(roomId: string): Promise<string[]> {
    const result = await this.pool.query<{ client_id: string }>(
      'SELECT client_id FROM room_saves WHERE room_id = $1', [roomId],
    );
    return result.rows.map(row => row.client_id);
  }

  async readSavedRoomsByUser(clientId: string): Promise<Room[]> {
    const result = await this.pool.query<RoomRow>(
      `SELECT r.${ROOM_COLUMNS.replace(/, /g, ', r.')}
      FROM rooms r
      INNER JOIN room_saves rs ON rs.room_id = r.id
      WHERE rs.client_id = $1 AND r.personal_agent_owner_id IS NULL
      ORDER BY rs.saved_at DESC, r.last_activity_at DESC, r.created_at DESC`,
      [clientId]
    );
    return result.rows.map(mapRoom);
  }

  async readRoomByIdStrict(roomId: string): Promise<Room | null> {
    const result = await this.pool.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1`, [roomId]);
    return result.rows[0] ? mapRoom(result.rows[0]) : null;
  }

  async getRoomById(roomId: string): Promise<Room | null> {
    try {
      return await this.readRoomByIdStrict(roomId);
    } catch (error) {
      this.logger.error('Error reading PostgreSQL room by id', { error, roomId });
      return null;
    }
  }

  async updateRoomName(roomId: string, creatorId: string, name: string): Promise<Room | null> {
    try {
      const result = await this.pool.query<RoomRow>(
        `UPDATE rooms
        SET name = $3, updated_at = NOW()
        WHERE id = $1 AND creator_id = $2
        RETURNING ${ROOM_COLUMNS}`,
        [roomId, creatorId, name]
      );
      const updatedRoom = result.rows[0] ? mapRoom(result.rows[0]) : null;
      if (!updatedRoom) {
        this.logger.warn('PostgreSQL room rename skipped because room was missing or unauthorized', { roomId, creatorId });
      }
      return updatedRoom;
    } catch (error) {
      this.logger.error('Error renaming PostgreSQL room', { error, roomId, creatorId });
      return null;
    }
  }

  async deleteRoom(roomId: string, creatorId: string): Promise<boolean> {
    let orphanedObjectKeys: string[] = [];
    let orphanedCheckpointObjectKeys: string[] = [];
    let deleted = false;
    try {
      await this.transaction(async client => {
        // Only the owner may delete; gate the media cleanup on the same check so
        // we never strand objects for a room that wasn't actually removed.
        const owned = await client.query(
          'SELECT 1 FROM rooms WHERE id = $1 AND creator_id = $2',
          [roomId, creatorId]
        );
        if (owned.rows.length === 0) {
          return;
        }

        // Capture keys before deleting the room: the media_assets rows cascade
        // away with it, so we cannot read them afterward.
        const orphaned = await client.query<{ object_key: string }>(
          'DELETE FROM media_assets WHERE room_id = $1 RETURNING object_key',
          [roomId]
        );
        orphanedObjectKeys = orphaned.rows.map(row => row.object_key);
        const checkpoints = await client.query<{ object_key: string }>(
          `SELECT DISTINCT workspace_checkpoint->>'objectKey' AS object_key
          FROM room_agent_turns
          WHERE room_id = $1
            AND workspace_checkpoint->>'objectKey' IS NOT NULL
          UNION SELECT object_key FROM personal_agent_results WHERE room_id = $1
          UNION SELECT object_key FROM personal_agent_browser_observations WHERE room_id = $1`,
          [roomId],
        );
        orphanedCheckpointObjectKeys = checkpoints.rows.map(row => row.object_key);

        const removed = await client.query('DELETE FROM rooms WHERE id = $1 AND creator_id = $2', [roomId, creatorId]);
        deleted = (removed.rowCount || 0) > 0;
      });

      if (!deleted) {
        return false;
      }
      await this.deleteOrphanedMediaObjects(orphanedObjectKeys);
      await this.deleteOrphanedCheckpointObjects(orphanedCheckpointObjectKeys);
      this.logger.debug('Room deleted from PostgreSQL', { roomId, creatorId });
      return true;
    } catch (error) {
      this.logger.error('Error deleting PostgreSQL room', { error, roomId, creatorId });
      return false;
    }
  }

  async countRooms(): Promise<number> {
    const result = await this.pool.query<{ count: string | number }>('SELECT COUNT(*) AS count FROM rooms');
    const rawCount = result.rows[0]?.count;
    const count = Number.parseInt(String(rawCount), 10);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`PostgreSQL returned an invalid room count: ${String(rawCount)}`);
    }
    return count;
  }

  async compareAndSetRoomSandboxStatus(
    roomId: string,
    expectedStatuses: RoomSandboxStatus[],
    nextStatus: RoomSandboxStatus,
    updatedAt = new Date().toISOString(),
    expectedSandboxId?: string
  ): Promise<Room | null> {
    if (expectedStatuses.length === 0) {
      return null;
    }

    try {
      const result = await this.pool.query<RoomRow>(
        `UPDATE rooms
        SET sandbox_status = $3,
          sandbox_updated_at = $4::timestamptz,
          updated_at = NOW()
        WHERE id = $1
          AND COALESCE(sandbox_status, 'none') = ANY($2::text[])
          AND ($5::text IS NULL OR sandbox_id IS NOT DISTINCT FROM NULLIF($5, ''))
        RETURNING ${ROOM_COLUMNS}`,
        [roomId, expectedStatuses, nextStatus, updatedAt, expectedSandboxId ?? null]
      );
      return result.rows[0] ? mapRoom(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error comparing and setting PostgreSQL room sandbox status', {
        error,
        roomId,
        expectedStatuses,
        nextStatus,
        expectedSandboxId,
      });
      return null;
    }
  }

  async replaceRoomSandbox(
    roomId: string,
    expectedSandboxId: string,
    next: RoomSandboxReplacement
  ): Promise<Room | null> {
    try {
      const result = await this.pool.query<RoomRow>(
        `UPDATE rooms
        SET sandbox_id = $3,
          sandbox_status = $4,
          sandbox_updated_at = $5::timestamptz,
          sandbox_artifact_version = $6,
          sandbox_code_agent_source_ref = $7,
          code_agent_session_id = NULL,
          code_agent_last_turn_id = NULL,
          updated_at = NOW()
        WHERE id = $1
          AND sandbox_id IS NOT DISTINCT FROM NULLIF($2, '')
        RETURNING ${ROOM_COLUMNS}`,
        [
          roomId,
          expectedSandboxId,
          next.sandboxId,
          next.sandboxStatus,
          next.sandboxUpdatedAt,
          next.sandboxArtifactVersion || null,
          next.sandboxCodeAgentSourceRef || null,
        ]
      );
      return result.rows[0] ? mapRoom(result.rows[0]) : null;
    } catch (error) {
      this.logger.error('Error replacing PostgreSQL room sandbox', { error, roomId, expectedSandboxId, nextSandboxId: next.sandboxId });
      return null;
    }
  }

  async findInterruptedCodeAgentRooms(now = new Date().toISOString()): Promise<Room[]> {
    try {
      const result = await this.pool.query<RoomRow>(
        `SELECT ${ROOM_COLUMNS}
        FROM rooms
        WHERE type = 'codeAgent'
          AND (sandbox_status = 'creating' OR code_agent_status = 'running')
          AND NOT EXISTS (
            SELECT 1 FROM code_agent_room_leases AS lease
            WHERE lease.room_id = rooms.id
              AND lease.expires_at > $1::timestamptz
          )`,
        [now]
      );
      return result.rows.map(mapRoom);
    } catch (error) {
      this.logger.error('Error finding interrupted PostgreSQL code-agent rooms', { error });
      throw error;
    }
  }

  async recoverInterruptedCodeAgentRoomStates(now = new Date().toISOString()): Promise<number> {
    try {
      return await this.transaction(async client => {
        const candidates = await client.query<{ id: string }>(
          `SELECT id
          FROM rooms
          WHERE type = 'codeAgent'
            AND (sandbox_status = 'creating' OR code_agent_status = 'running')
          ORDER BY id
          FOR UPDATE SKIP LOCKED`,
        );
        let recovered = 0;
        for (const candidate of candidates.rows) {
          const lease = await client.query<{ live: boolean }>(
            `SELECT expires_at > $2::timestamptz AS live
            FROM code_agent_room_leases
            WHERE room_id = $1
            FOR UPDATE`,
            [candidate.id, now],
          );
          if (lease.rows[0]?.live) continue;

          await client.query(
            `DELETE FROM code_agent_room_leases
            WHERE room_id = $1
              AND expires_at <= $2::timestamptz`,
            [candidate.id, now],
          );
          const updated = await client.query(
            `UPDATE rooms
            SET sandbox_status = CASE
                  WHEN sandbox_status = 'creating' THEN 'error'
                  ELSE sandbox_status
                END,
              code_agent_status = CASE
                  WHEN code_agent_status = 'running' THEN 'error'
                  ELSE code_agent_status
                END,
              sandbox_updated_at = CASE
                  WHEN sandbox_status = 'creating' THEN $2::timestamptz
                  ELSE sandbox_updated_at
                END,
              updated_at = clock_timestamp()
            WHERE id = $1
              AND (sandbox_status = 'creating' OR code_agent_status = 'running')`,
            [candidate.id, now],
          );
          recovered += updated.rowCount || 0;
        }
        return recovered;
      });
    } catch (error) {
      this.logger.error('Error atomically recovering interrupted PostgreSQL code-agent room states', { error });
      throw error;
    }
  }

  async findDanglingToolCalls(): Promise<Message[]> {
    try {
      const result = await this.pool.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
        FROM room_messages call
        WHERE call.message_type = 'tool_call'
          AND call.tool_call_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM room_messages result
            WHERE result.room_id = call.room_id
              AND result.message_type = 'tool_result'
              AND result.tool_call_id = call.tool_call_id
          )
        ORDER BY call.timestamp ASC`
      );
      return result.rows.map(mapMessage);
    } catch (error) {
      this.logger.error('Error finding dangling PostgreSQL tool calls', { error });
      return [];
    }
  }

  async resetAllDataForTests(): Promise<void> {
    // Keep the live server's stream lease. The reconciler can run before its next heartbeat.
    // Match room writers (rooms → messages → assets) and the dispatch relay (outbox → runs).
    // CASCADE alone would lock the outbox too late. Keep trigger-written event tables last.
    // A closing task page can still be reading inputs or reviews. Both queries
    // lock their own table before looking up the latest room_agent_turns row.
    await this.pool.query(`TRUNCATE rooms, task_dispatch_outbox, assistant_runs, room_messages, media_assets, room_ai_cost_totals,
      personal_agent_input_requests, personal_google_records, room_agent_turns,
      github_connections, codex_connections, outbox_events, client_presence_events, guest_ai_usage_events,
      guest_credit_balances, account_ai_usage_events, audio_transcriptions, pending_media_uploads, room_saves,
      room_members, client_auth_tokens, client_passwords, account_identity_events, account_role_events,
      account_roles, account_membership_events, account_credit_ledger, account_credit_balances, account_memberships,
      client_account_links, account_identities, accounts, client_profiles, room_event_pending_changes,
      room_events, room_event_streams RESTART IDENTITY CASCADE`);
  }

  async failInterruptedStreamingMessages(content: string, options: InterruptedStreamingMessageRecoveryOptions = {}): Promise<number> {
    try {
      const result = await this.pool.query(
        `UPDATE room_messages
        SET status = 'error',
          content = $1,
          updated_at = NOW(),
          is_error = TRUE
        WHERE status = 'streaming'
          AND ($2::text IS NULL OR ai_stream_owner_id = $2)`,
        [content, options.aiStreamOwnerId || null]
      );
      const updatedCount = result.rowCount || 0;
      if (updatedCount > 0) {
        this.logger.warn('Marked interrupted PostgreSQL streaming messages as error', { count: updatedCount, aiStreamOwnerId: options.aiStreamOwnerId });
      }
      return updatedCount;
    } catch (error) {
      this.logger.error('Error marking interrupted PostgreSQL streaming messages', { error });
      return 0;
    }
  }

  async heartbeatAIStreamOwner(ownerId: string, instanceId: string, now: string | undefined, ttlMs: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_stream_owner_leases (owner_id, instance_id, last_heartbeat_at, expires_at)
      VALUES (
        $1,
        $2,
        COALESCE($3::timestamptz, clock_timestamp()),
        COALESCE($3::timestamptz, clock_timestamp()) + ($4::bigint * interval '1 millisecond')
      )
      ON CONFLICT (owner_id) DO UPDATE SET
        instance_id = EXCLUDED.instance_id,
        last_heartbeat_at = EXCLUDED.last_heartbeat_at,
        expires_at = EXCLUDED.expires_at`,
      [ownerId, instanceId, now, ttlMs],
    );
  }

  async releaseAIStreamOwner(ownerId: string): Promise<void> {
    await this.pool.query('DELETE FROM ai_stream_owner_leases WHERE owner_id = $1', [ownerId]);
  }

  async failOrphanedStreamingMessages(content: string, now?: string): Promise<number> {
    const result = await this.pool.query(
      `WITH recovery_clock AS (
        SELECT COALESCE($2::timestamptz, clock_timestamp()) AS now
      )
      UPDATE room_messages AS message
      SET status = 'error',
        content = $1,
        updated_at = recovery_clock.now,
        is_error = TRUE,
        ai_stream_owner_id = NULL
      FROM recovery_clock
      WHERE message.status = 'streaming'
        AND NOT EXISTS (
          SELECT 1 FROM room_agent_turns AS turn
          WHERE message.message_type = 'ai' AND turn.room_id = message.room_id
            AND turn.id = message.turn_id AND turn.status = 'running'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM assistant_runs AS run
          WHERE run.room_id = message.room_id
            AND run.ai_message_id = message.id
            AND run.status IN ('queued', 'running', 'finalizing')
        )
        AND (
          message.ai_stream_owner_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM ai_stream_owner_leases AS owner
            WHERE owner.owner_id = message.ai_stream_owner_id
              AND owner.expires_at > recovery_clock.now
          )
        )`,
      [content, now],
    );
    await this.pool.query(
      `DELETE FROM ai_stream_owner_leases
      WHERE expires_at <= COALESCE($1::timestamptz, clock_timestamp())
        AND NOT EXISTS (
          SELECT 1 FROM room_messages
          WHERE room_messages.ai_stream_owner_id = ai_stream_owner_leases.owner_id
            AND room_messages.status = 'streaming'
        )`,
      [now],
    );
    return result.rowCount || 0;
  }

  async withMaintenanceLock<T>(lockName: string, operation: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const client = await this.pool.connect();
    try {
      const lock = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        [lockName],
      );
      if (!lock.rows[0]?.acquired) return { acquired: false };
      try {
        return { acquired: true, result: await operation() };
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockName]);
      }
    } finally {
      client.release();
    }
  }

  private async lockCodeAgentTurnClaim(
    client: PostgresClient,
    claim: CodeAgentTurnClaim,
  ): Promise<boolean> {
    const result = await client.query<{ id: string }>(
      `SELECT turn.id
      FROM room_agent_turns AS turn
      JOIN code_agent_room_leases AS lease
        ON lease.room_id = turn.room_id
        AND lease.turn_id = turn.id
      WHERE turn.id = $1
        AND turn.room_id = $2
        AND turn.status = 'running'
        AND turn.lease_owner = $3
        AND turn.lease_fence = $4
        AND lease.owner_id = $3
        AND lease.fence = $4
        AND lease.expires_at > clock_timestamp()
      FOR UPDATE OF turn, lease`,
      [claim.turnId, claim.roomId, claim.ownerId, claim.fence],
    );
    return Boolean(result.rows[0]);
  }

  private async finalizeAIMessageWithClient(
    client: PostgresClient,
    message: Message,
    expectedOwnership: AIStreamOwnership,
  ): Promise<MessageRow | null> {
    const updated = await client.query<MessageRow>(
      `UPDATE room_messages
      SET content = $4,
        updated_at = COALESCE($6::timestamptz, $5::timestamptz),
        status = $7,
        is_error = $8,
        ai_model = $9::jsonb,
        usage = $10::jsonb,
        cost = $11::jsonb,
        ui_payload = $12::jsonb,
        model_step_id = $13,
        model_step_sequence = $14,
        ai_stream_owner_id = NULL
      WHERE id = $1
        AND room_id = $2
        AND (
          (status = 'streaming' AND ai_stream_owner_id IS NOT DISTINCT FROM $3)
          OR (status = $7 AND ai_stream_owner_id IS NULL)
        )
        AND ai_stream_fence = $15
      RETURNING ${MESSAGE_COLUMNS}`,
      [
        message.id,
        message.roomId,
        expectedOwnership.ownerId,
        message.content,
        message.timestamp,
        message.updatedAt || null,
        message.status,
        message.isError ?? (message.status === 'error'),
        toJsonb(message.aiModel),
        toJsonb(message.usage),
        toJsonb(message.cost),
        toJsonb(message.uiPayload),
        message.modelStepId || null,
        message.modelStepSequence ?? null,
        expectedOwnership.fence,
      ],
    );
    return updated.rows[0] || null;
  }

  private async incrementRoomAICostWithClient(
    client: PostgresClient,
    roomId: string,
    cost?: AICost | null,
  ): Promise<RoomAICostTotal> {
    const totalUsd = Number.isFinite(cost?.totalUsd) && Number(cost?.totalUsd) > 0
      ? Number(cost!.totalUsd)
      : 0;
    if (totalUsd > 0) {
      await client.query(
        `INSERT INTO room_ai_cost_totals (room_id, total_usd, updated_at)
        VALUES ($1, $2, clock_timestamp())
        ON CONFLICT (room_id) DO UPDATE SET
          total_usd = room_ai_cost_totals.total_usd + EXCLUDED.total_usd,
          updated_at = clock_timestamp()`,
        [roomId, totalUsd],
      );
    }
    const result = await client.query<{ total_usd: number | string }>(
      'SELECT total_usd FROM room_ai_cost_totals WHERE room_id = $1',
      [roomId],
    );
    const parsedTotal = Number.parseFloat(String(result.rows[0]?.total_usd || '0'));
    return {
      roomId,
      currency: 'USD',
      totalUsd: Number.isFinite(parsedTotal) ? parsedTotal : 0,
    };
  }

  private async transaction<T>(work: (client: PostgresClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async updateRoomLastActivityFromMessages(client: PostgresClient, roomId: string, fallbackTimestamp: string): Promise<Room | null> {
    const latestMessage = await client.query<{ timestamp: string | Date }>(
      'SELECT timestamp FROM room_messages WHERE room_id = $1 ORDER BY timestamp DESC LIMIT 1',
      [roomId]
    );
    const lastActivityAt = latestMessage.rows[0]?.timestamp
      ? toIsoString(latestMessage.rows[0].timestamp)
      : fallbackTimestamp;

    const updatedRoom = await client.query<RoomRow>(
      `UPDATE rooms
      SET last_activity_at = $2,
        updated_at = NOW()
      WHERE id = $1
      RETURNING ${ROOM_COLUMNS}`,
      [roomId, lastActivityAt]
    );
    return updatedRoom.rows[0] ? mapRoom(updatedRoom.rows[0]) : null;
  }

  private async saveMediaAssetWithClient(
    client: PostgresQueryable, asset: MediaAsset, mode: 'insert' | 'upsert' = 'upsert',
  ): Promise<MediaAsset | null> {
    const result = await client.query<MediaAssetRow>(
      `INSERT INTO media_assets (
        id,
        room_id,
        message_id,
        object_key,
        kind,
        mime_type,
        byte_size,
        filename,
        width,
        height,
        duration_ms,
        uploaded_by_client_id,
        created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ${mode === 'insert' ? '' : `ON CONFLICT (id) DO UPDATE SET
        message_id = EXCLUDED.message_id,
        object_key = EXCLUDED.object_key,
        kind = EXCLUDED.kind,
        mime_type = EXCLUDED.mime_type,
        byte_size = EXCLUDED.byte_size,
        filename = EXCLUDED.filename,
        width = EXCLUDED.width,
        height = EXCLUDED.height,
        duration_ms = EXCLUDED.duration_ms,
        uploaded_by_client_id = EXCLUDED.uploaded_by_client_id`}
      RETURNING ${MEDIA_ASSET_COLUMNS}`,
      [
        asset.id,
        asset.roomId,
        asset.messageId || null,
        asset.objectKey,
        asset.kind,
        asset.mimeType,
        asset.byteSize,
        asset.filename || null,
        asset.width ?? null,
        asset.height ?? null,
        asset.durationMs ?? null,
        asset.uploadedByClientId || null,
        asset.createdAt,
      ]
    );
    return result.rows[0] ? mapMediaAsset(result.rows[0]) : null;
  }

  private async attachMediaAssets(roomId: string, messages: Message[]): Promise<Message[]> {
    if (!messages.some(message => message.messageType === 'media')) {
      return messages;
    }

    const assets = await this.readMediaAssetsByRoom(roomId);
    if (assets.length === 0) {
      return messages;
    }

    return this.attachMediaAssetsFromAssets(messages, assets);
  }

  private attachMediaAssetsFromAssets(messages: Message[], assets: MediaAsset[]): Message[] {
    const assetsByMessageId = new Map(assets.filter(asset => asset.messageId).map(asset => [asset.messageId!, asset]));
    const assetsById = new Map(assets.map(asset => [asset.id, asset]));

    return messages.map(message => {
      if (message.messageType !== 'media') {
        return message;
      }

      const asset = assetsByMessageId.get(message.id) || assetsById.get(message.content);
      if (!asset) {
        return message;
      }

      return {
        ...message,
        content: message.content || '',
        mimeType: asset.mimeType,
        mediaAsset: toMessageMediaAsset(asset),
      };
    });
  }

  readPersonalAgentTaskTurns(roomId: string, latestOnly = false) {
    return this.readRoomAgentTurnsWithQueryable(this.pool, roomId, undefined, latestOnly);
  }

  readPersonalAgentTaskMessages(roomId: string, beforeMessageId?: string) {
    return this.readMessageRowsWithQueryable(this.pool, roomId, { limit: 100, beforeMessageId });
  }

  private async readMessagePageWithQueryable(
    queryable: PostgresQueryable,
    roomId: string,
    options: RoomMessagePageOptions,
  ) {
    const room = await queryable.query<RoomRow>(
      `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1`,
      [roomId]
    );
    if (room.rows.length === 0) {
      return { roomId, messages: [], turns: [], hasMore: false };
    }
    const { messages, hasMore } = await this.readMessageRowsWithQueryable(queryable, roomId, options);
    const turnIds = Array.from(new Set(messages.map(message => message.turnId).filter((id): id is string => Boolean(id))));
    const turns = await this.readRoomAgentTurnsWithQueryable(queryable, roomId, turnIds);
    return { roomId, messages, turns, hasMore, oldestMessageId: messages[0]?.id, room: mapRoom(room.rows[0]) };
  }

  private async readMessageRowsWithQueryable(queryable: PostgresQueryable, roomId: string, options: RoomMessagePageOptions) {
    const limit = normalizeMessagePageLimit(options.limit);
    let boundaryPosition: number | undefined;
    if (options.beforeMessageId) {
      const target = await queryable.query<{ position: number | string; turn_id: string | null; client_id: string; client_batch_id: string | null }>(
        'SELECT position, turn_id, client_id, client_batch_id FROM room_messages WHERE room_id = $1 AND id = $2',
        [roomId, options.beforeMessageId]
      );
      if (target.rows.length === 0) {
        throw new RoomPaginationBoundaryExpiredError(roomId, options.beforeMessageId);
      }
      boundaryPosition = Number(target.rows[0].position);
      if (target.rows[0].turn_id) {
        const turnStart = await queryable.query<{ position: number | string }>(
          'SELECT MIN(position) AS position FROM room_messages WHERE room_id = $1 AND turn_id = $2',
          [roomId, target.rows[0].turn_id]
        );
        boundaryPosition = Number(turnStart.rows[0]?.position ?? boundaryPosition);
      } else if (target.rows[0].client_batch_id) {
        const batchStart = await queryable.query<{ position: number | string }>(
          'SELECT MIN(position) AS position FROM room_messages WHERE room_id = $1 AND client_id = $2 AND client_batch_id = $3',
          [roomId, target.rows[0].client_id, target.rows[0].client_batch_id]
        );
        boundaryPosition = Number(batchStart.rows[0]?.position ?? boundaryPosition);
      }
    }

    // Select whole turns/batches by their most recent message, then keep every
    // intervening position. Compute the bounds and rows in one snapshot.
    const page = await queryable.query<MessageRow & { has_more: boolean }>(
      `WITH history AS NOT MATERIALIZED (
        SELECT * FROM room_messages
        WHERE room_id = $1 AND ($2::bigint IS NULL OR position < $2)
          AND (NOT $4::boolean OR (status IS DISTINCT FROM 'streaming'
            AND (code_agent_queued_input IS NULL OR code_agent_queued_input->>'state' = 'started')))
      ), recent_units AS (
        SELECT MIN(position) AS first_position
        FROM history
        GROUP BY CASE
          WHEN turn_id IS NOT NULL THEN 'turn:' || turn_id
          WHEN client_batch_id IS NOT NULL THEN 'batch:' || client_id || ':' || client_batch_id
          ELSE 'message:' || id
        END
        ORDER BY MAX(position) DESC
        LIMIT $3
      ), page_start AS (
        SELECT MIN(first_position) AS first_position FROM recent_units
      )
      SELECT ${MESSAGE_COLUMNS}, EXISTS (
        SELECT 1 FROM history WHERE position < (SELECT first_position FROM page_start)
      ) AS has_more
      FROM history
      WHERE position >= (SELECT first_position FROM page_start)
      ORDER BY position ASC, timestamp ASC`,
      [roomId, boundaryPosition ?? null, limit, options.agentContext === true]
    );
    const hasMore = Boolean(page.rows[0]?.has_more);
    const messages = orderMessageBatches(await this.attachMediaAssetsWithQueryable(queryable, roomId, page.rows.map(mapMessage)));
    return { messages, hasMore };
  }

  private decodeRoomEvents(rows: RoomEventRow[]): RoomEvent[] {
    return rows.map(row => {
      const schemaVersion = Number(row.schema_version);
      if (schemaVersion !== 1) {
        throw new RoomEventPayloadInvalidError(
          row.room_id,
          Number(row.seq),
          `unsupported schema version ${schemaVersion}`,
        );
      }
      const seq = Number(row.seq);
      const parsedPayload = parseJsonValue<unknown>(row.payload);
      const invalidReason = validateStoredRoomEventPayload(row.event_type, parsedPayload, row.room_id);
      if (invalidReason) {
        throw new RoomEventPayloadInvalidError(row.room_id, seq, invalidReason);
      }
      const rawPayload = parsedPayload as Record<string, unknown>;
      const payload: RoomEvent['payload'] = {};
      switch (row.event_type) {
        case 'messages.upserted': {
          const messages = orderMessageBatches((rawPayload.messageRows as MessageRow[]).map(mapMessage));
          const mediaByMessageId = new Map(
            (rawPayload.mediaAssets as StoredMediaAssetSnapshotRow[]).map(asset => {
              const media: MessageMediaAsset = {
                id: asset.id,
                kind: asset.kind,
                mimeType: asset.mime_type,
                byteSize: Number(asset.byte_size) || 0,
              };
              if (asset.filename) media.filename = asset.filename;
              const width = toOptionalNumber(asset.width ?? null);
              const height = toOptionalNumber(asset.height ?? null);
              const durationMs = toOptionalNumber(asset.duration_ms ?? null);
              if (width !== undefined) media.width = width;
              if (height !== undefined) media.height = height;
              if (durationMs !== undefined) media.durationMs = durationMs;
              return [asset.message_id, media] as const;
            })
          );
          payload.messages = messages.map(message => {
            const mediaAsset = mediaByMessageId.get(message.id);
            return mediaAsset ? { ...message, mediaAsset } : message;
          });
          payload.messageIds = payload.messages.map(message => message.id);
          break;
        }
        case 'messages.deleted':
          payload.messageIds = rawPayload.messageIds as string[];
          break;
        case 'agent_turns.upserted':
          payload.turns = (rawPayload.turnRows as RoomAgentTurnRow[]).map(mapRoomAgentTurn);
          payload.turnIds = payload.turns.map(turn => turn.id);
          break;
        case 'agent_turns.deleted':
          payload.turnIds = rawPayload.turnIds as string[];
          break;
        case 'members.changed':
          break;
        case 'room.updated': {
          payload.roomId = row.room_id;
          const roomRow = rawPayload.roomRow;
          if (roomRow && typeof roomRow === 'object') {
            const storedRoom = roomRow as RoomRow & { has_password?: boolean };
            payload.room = mapRoom({
              ...storedRoom,
              password_hash: storedRoom.has_password ? '__event_has_password__' : null,
            });
          }
          break;
        }
        case 'room.deleted':
          payload.roomId = row.room_id;
          break;
      }
      if (typeof rawPayload.deletedAt === 'string') payload.deletedAt = rawPayload.deletedAt;
      return {
        id: `${row.room_id}:${seq}`,
        roomId: row.room_id,
        seq,
        schemaVersion: 1,
        type: row.event_type,
        payload,
        createdAt: toIsoString(row.created_at),
      };
    });
  }

  private async readRoomAgentTurnsWithQueryable(
    queryable: PostgresQueryable,
    roomId: string,
    turnIds?: string[],
    latestOnly = false,
  ): Promise<RoomAgentTurn[]> {
    if (turnIds && turnIds.length === 0) return [];
    const result = turnIds
      ? await queryable.query<RoomAgentTurnRow>(
        `SELECT ${ROOM_AGENT_TURN_COLUMNS} FROM room_agent_turns WHERE room_id = $1 AND id = ANY($2::text[]) ORDER BY started_at ASC, id ASC`,
        [roomId, turnIds]
      )
      : await queryable.query<RoomAgentTurnRow>(
        `SELECT ${ROOM_AGENT_TURN_COLUMNS} FROM room_agent_turns WHERE room_id = $1
         ORDER BY ${latestOnly ? 'started_at DESC, id DESC LIMIT 1' : 'started_at ASC, id ASC'}`,
        [roomId]
      );
    return result.rows.map(mapRoomAgentTurn);
  }

  private async attachMediaAssetsWithQueryable(
    queryable: PostgresQueryable,
    roomId: string,
    messages: Message[],
  ): Promise<Message[]> {
    const media = messages.filter(message => message.messageType === 'media');
    if (!media.length) return messages;
    const assets = await queryable.query<MediaAssetRow>(
      `SELECT ${MEDIA_ASSET_COLUMNS}
      FROM media_assets
      WHERE room_id = $1 AND (message_id = ANY($2::text[]) OR id = ANY($3::text[]))`,
      [roomId, media.map(message => message.id), media.map(message => message.content)]
    );
    return this.attachMediaAssetsFromAssets(messages, assets.rows.map(mapMediaAsset));
  }

  private async readMessagesByRoomInTransaction(client: PostgresClient, roomId: string): Promise<Message[]> {
    const result = await client.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS}
      FROM room_messages
      WHERE room_id = $1
      ORDER BY position ASC, timestamp ASC`,
      [roomId]
    );
    const messages = result.rows.map(mapMessage);
    if (!messages.some(message => message.messageType === 'media')) {
      return messages;
    }

    const assets = await client.query<MediaAssetRow>(
      `SELECT ${MEDIA_ASSET_COLUMNS}
      FROM media_assets
      WHERE room_id = $1
      ORDER BY created_at ASC`,
      [roomId]
    );
    return this.attachMediaAssetsFromAssets(messages, assets.rows.map(mapMediaAsset));
  }
}
