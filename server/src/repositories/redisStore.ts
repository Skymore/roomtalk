import { customAlphabet } from 'nanoid';
import { createHash } from 'node:crypto';
import { RedisClientType } from 'redis';
import { Logger } from '../logger';
import { AICost, CodeAgentQueueState, MediaAsset, Message, MessageMediaAsset, Room, RoomAgentTurn, RoomAICostTotal, RoomMember, RoomMemberRole, RoomOnlineMember, RoomSandboxStatus } from '../types';
import { getAIStreamOwnerId, InterruptedStreamingMessageRecoveryOptions, stripAIStreamRecoveryMetadata } from '../services/aiStreamRecovery';
import { isDeliveredAgentMessage, orderMessageBatches } from '../services/messageDomain';
import { AccountAIUsageInput, AccountAIUsageSettlement, AccountCreditGrantInput, AccountMembershipChangeInput, AccountRole, AudioTranscriptionRecord, AudioTranscriptionUpdate, ClientAccount, ClientAuthTokenRecord, CodeAgentQueueMessageUpdate, CodeAgentRoomLease, CreateGoogleAccountInput, CreatePasswordAccountInput, DEFAULT_ROOM_MESSAGE_PAGE_LIMIT, DisconnectGoogleAccountInput, DisconnectGoogleAccountResult, GoogleAccountProfile, GrantAccountRoleInput, MediaHistoryPage, MediaHistoryPageCursor, MediaHistoryPageOptions, MediaMessageAppendResult, OutboxClaimOptions, OutboxClaimToken, OutboxEventRecord, OutboxFailOptions, PendingMediaUpload, PushSubscriptionRecord, RoomAIUsageInput, RoomAIUsageSettlement, RoomMessageCacheStore, MessageContext, MessageHistoryCursor, RoomMessagePageOptions, RoomPaginationBoundaryExpiredError, RoomSandboxReplacement, RoomSettingsUpdate, RoomStore, SavePushSubscriptionInput, SetPasswordAccountCredentialsInput, UpdateAccountMembershipInput } from './store';
import { AccountEntitlement, FREE_MONTHLY_CREDIT_USD, resolveAssistantRunScheduling, resolveEffectiveMembershipTier } from '../services/accountEntitlements';

const nanoid = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 10);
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
const DEFAULT_ROOM_MESSAGES_CACHE_TTL_SECONDS = 30;
const ROOM_AI_USAGE_EVENTS_KEY = 'room_ai_usage_events';
export const DEFAULT_ROOM_MESSAGES_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const ROOM_MESSAGES_CACHE_KEY_PREFIX = 'cache:v3:room:';
const ROOM_MESSAGES_CACHE_KEY_SUFFIX = ':messages';
const getRoomClientMessageIdsKey = (roomId: string) => `room:${roomId}:client_message_ids`;
const getClientMessageIdField = (clientId: string, clientMessageId: string) => (
  `${clientId.length}:${clientId}${clientMessageId}`
);
const getPersistentRoomMembersKey = (roomId: string) => `room:${roomId}:room_members`;
const CLIENT_NICKNAMES_KEY = 'client:nicknames';
const getRoomMediaAssetsKey = (roomId: string) => `room:${roomId}:media_assets`;
const getRoomMediaAssetsTimelineKey = (roomId: string) => `room:${roomId}:media_assets_by_time`;
const PENDING_MEDIA_UPLOADS_KEY = 'pending_media_uploads';
const PENDING_MEDIA_UPLOADS_BY_EXPIRY_KEY = 'pending_media_uploads_by_expiry';
const AUDIO_TRANSCRIPTIONS_KEY = 'audio_transcriptions';
const ROOM_AGENT_TURN_ROOMS_KEY = 'room_agent_turn_rooms';
const getRoomAgentTurnsKey = (roomId: string) => `room:${roomId}:agent_turns`;
const getCodeAgentRoomLeaseKey = (roomId: string) => `room:${roomId}:agent_lease`;
const getCodeAgentRoomLeaseFenceKey = (roomId: string) => `room:${roomId}:agent_lease_fence`;
const getRoomAccessMutationLockKey = (roomId: string) => `room:${roomId}:access_mutation_lock`;
const ROOM_ACCESS_MUTATION_LOCK_TTL_MS = 10_000;
const ROOM_ACCESS_MUTATION_LOCK_RETRY_MS = 50;
const OUTBOX_EVENTS_KEY = 'outbox_events';
const OUTBOX_EVENTS_BY_AVAILABLE_KEY = 'outbox_events_by_available';
const getSavedRoomsKey = (clientId: string) => `user:${clientId}:saved_rooms`;
const getRoomSavedByKey = (roomId: string) => `room:${roomId}:saved_by`;
const getRoomPasswordHashKey = (roomId: string) => `room:${roomId}:password_hash`;
const getRoomActiveBrowserInstancesKey = (roomId: string) => `room:${roomId}:active_browser_instances`;
const getRoomBrowserInstanceSocketsKey = (roomId: string, browserInstanceId: string) => `room:${roomId}:browser_instance_sockets:${browserInstanceId}`;
const getRoomNotificationMutesKey = (roomId: string) => `room:${roomId}:notification_mutes`;
const PUSH_SUBSCRIPTIONS_KEY = 'push_subscriptions';
const CLIENT_PASSWORDS_KEY = 'client:passwords';
const CLIENT_AUTH_TOKENS_KEY = 'client:auth_tokens';
const getClientAuthTokensKey = (clientId: string) => `client:${clientId}:auth_tokens`;
const CLIENT_ACCOUNTS_KEY = 'client:accounts';
const CLIENT_ACCOUNT_LINKS_KEY = 'client:account_links';
const GOOGLE_ACCOUNT_SUBJECTS_KEY = 'account:google_subjects';
const ACCOUNT_ENTITLEMENTS_KEY = 'account:entitlements';
const ACCOUNT_AI_USAGE_KEY = 'account:ai_usage';
const ACCOUNT_MEMBERSHIP_EVENTS_KEY = 'account:membership_events';
const ACCOUNT_ADMIN_ROLES_KEY = 'account:roles:admin';
const ACCOUNT_ROLE_EVENTS_KEY = 'account:role_events';
const ACCOUNT_IDENTITY_EVENTS_KEY = 'account:identity_events';
const REALTIME_INSTANCES_KEY = 'realtime:instances';
const SOCKET_INSTANCES_KEY = 'socket:instances';
const getRealtimeInstanceHeartbeatKey = (instanceId: string) => `realtime:instance:${instanceId}:heartbeat`;
const getRealtimeInstanceSocketsKey = (instanceId: string) => `realtime:instance:${instanceId}:sockets`;

const HEARTBEAT_REALTIME_INSTANCE_SCRIPT = `
-- HEARTBEAT_REALTIME_INSTANCE
local existed = redis.call('EXISTS', KEYS[2])
redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[2])
redis.call('SADD', KEYS[1], ARGV[1])
return existed == 0 and 1 or 0
`;

const CLEANUP_EXPIRED_REALTIME_INSTANCE_SCRIPT = `
-- CLEANUP_EXPIRED_REALTIME_INSTANCE
if redis.call('EXISTS', KEYS[2]) == 1 then
  return 0
end

local socketIds = redis.call('SMEMBERS', KEYS[3])
local cleaned = 0
for _, socketId in ipairs(socketIds) do
  local currentOwner = redis.call('HGET', KEYS[4], socketId)
  if currentOwner == ARGV[1] then
    local clientId = redis.call('HGET', KEYS[5], socketId)
    local browserId = redis.call('HGET', KEYS[6], socketId)
    local roomIdsJson = redis.call('HGET', KEYS[7], socketId)
    local roomIds = {}
    if roomIdsJson then
      local ok, decoded = pcall(cjson.decode, roomIdsJson)
      if ok and type(decoded) == 'table' then roomIds = decoded end
    end

    for _, roomId in ipairs(roomIds) do
      if type(roomId) == 'string' then
        if clientId then
          local memberSocketsKey = 'room:' .. roomId .. ':member_sockets:' .. clientId
          redis.call('SREM', memberSocketsKey, socketId)
          if redis.call('SCARD', memberSocketsKey) == 0 then
            redis.call('DEL', memberSocketsKey)
            redis.call('SREM', 'room:' .. roomId .. ':members', clientId)
          end
        end
        if browserId then
          local browserSocketsKey = 'room:' .. roomId .. ':browser_instance_sockets:' .. browserId
          redis.call('SREM', browserSocketsKey, socketId)
          if redis.call('SCARD', browserSocketsKey) == 0 then
            redis.call('DEL', browserSocketsKey)
            redis.call('SREM', 'room:' .. roomId .. ':active_browser_instances', browserId)
          end
        end
      end
    end

    redis.call('HDEL', KEYS[5], socketId)
    redis.call('HDEL', KEYS[6], socketId)
    redis.call('HDEL', KEYS[7], socketId)
    redis.call('HDEL', KEYS[4], socketId)
    cleaned = cleaned + 1
  end
end

redis.call('DEL', KEYS[3])
redis.call('SREM', KEYS[1], ARGV[1])
return cleaned
`;

const SETTLE_ACCOUNT_AI_USAGE_SCRIPT = `
local existing_usage = redis.call('HGET', KEYS[1], ARGV[1])
local entitlement_json = redis.call('HGET', KEYS[2], ARGV[2])
if not entitlement_json then
  return {-1, '', ''}
end
if existing_usage then
  return {0, existing_usage, entitlement_json}
end

local usage = cjson.decode(ARGV[3])
local entitlement = cjson.decode(entitlement_json)
local cost_usd = tonumber(usage.costUsd)
local available_usd = tonumber(entitlement.creditBalanceUsd or 0)
local credit_applied_usd = math.min(available_usd, cost_usd)
local next_available_usd = math.max(0, available_usd - credit_applied_usd)
local effective_tier = entitlement.status == 'active' and entitlement.tier or 'free'
local credit_state = next_available_usd > 0 and 'available' or 'exhausted'
local priorities = {
  free = { available = 60, exhausted = 80 },
  pro = { available = 20, exhausted = 40 },
  priority = { available = 1, exhausted = 10 }
}

usage.accountId = ARGV[2]
usage.membershipTier = effective_tier
usage.creditAppliedUsd = credit_applied_usd
entitlement.effectiveTier = effective_tier
entitlement.creditBalanceUsd = next_available_usd
entitlement.lifetimeUsageUsd = tonumber(entitlement.lifetimeUsageUsd or 0) + cost_usd
entitlement.creditState = credit_state
entitlement.queuePriority = entitlement.priorityOverride
  or priorities[effective_tier][credit_state]
entitlement.updatedAt = ARGV[4]

local next_usage_json = cjson.encode(usage)
local next_entitlement_json = cjson.encode(entitlement)
redis.call('HSET', KEYS[1], ARGV[1], next_usage_json)
redis.call('HSET', KEYS[2], ARGV[2], next_entitlement_json)
return {1, next_usage_json, next_entitlement_json}
`;

const SET_PASSWORD_ACCOUNT_CREDENTIALS_SCRIPT = `
local existing_account_id = redis.call('HGET', KEYS[2], ARGV[1])
if existing_account_id and existing_account_id ~= ARGV[2] then
  return {-1, ''}
end

local account_json = ARGV[3]
if existing_account_id then
  local current_account_json = redis.call('HGET', KEYS[1], existing_account_id)
  if not current_account_json then
    return {-2, ''}
  end
  local current_account = cjson.decode(current_account_json)
  current_account.updatedAt = ARGV[7]
  current_account.lastLoginAt = ARGV[7]
  account_json = cjson.encode(current_account)
end

redis.call('HSET', KEYS[1], ARGV[2], account_json)
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
redis.call('HSET', KEYS[3], ARGV[1], ARGV[4])

local old_token_hashes = redis.call('SMEMBERS', KEYS[5])
for _, token_hash in ipairs(old_token_hashes) do
  redis.call('HDEL', KEYS[4], token_hash)
end
redis.call('DEL', KEYS[5])
redis.call('HSET', KEYS[4], ARGV[5], ARGV[6])
redis.call('SADD', KEYS[5], ARGV[5])

if redis.call('HEXISTS', KEYS[6], ARGV[2]) == 0 then
  redis.call('HSET', KEYS[6], ARGV[2], ARGV[8])
end

return {1, account_json}
`;

const APPLY_ACCOUNT_MEMBERSHIP_CHANGE_SCRIPT = `
local existing_event_json = redis.call('HGET', KEYS[3], ARGV[1])
if existing_event_json then
  local existing_event = cjson.decode(existing_event_json)
  if existing_event.requestFingerprint ~= ARGV[3] then
    return {-2, ''}
  end
  return {0, cjson.encode(existing_event.entitlement)}
end
if redis.call('HEXISTS', KEYS[1], ARGV[2]) == 0 then
  return {-1, ''}
end

local request = cjson.decode(ARGV[4])
local entitlement_json = redis.call('HGET', KEYS[2], ARGV[2])
local entitlement = entitlement_json and cjson.decode(entitlement_json) or {
  accountId = ARGV[2],
  creditBalanceUsd = 0,
  lifetimeUsageUsd = 0
}
local next_balance = tonumber(entitlement.creditBalanceUsd or 0)
  + tonumber(request.creditGrantUsd or 0)
local effective_tier = request.status == 'active' and request.tier or 'free'
local credit_state = next_balance > 0 and 'available' or 'exhausted'
local priority_override = request.priorityOverride
if priority_override == cjson.null then priority_override = nil end
local current_period_start = request.currentPeriodStart
if current_period_start == cjson.null then current_period_start = nil end
local current_period_end = request.currentPeriodEnd
if current_period_end == cjson.null then current_period_end = nil end
local external_provider = request.externalProvider
if external_provider == cjson.null then external_provider = nil end
local priorities = {
  free = { available = 60, exhausted = 80 },
  pro = { available = 20, exhausted = 40 },
  priority = { available = 1, exhausted = 10 }
}

entitlement.accountId = ARGV[2]
entitlement.tier = request.tier
entitlement.status = request.status
entitlement.effectiveTier = effective_tier
entitlement.creditBalanceUsd = next_balance
entitlement.lifetimeUsageUsd = tonumber(entitlement.lifetimeUsageUsd or 0)
entitlement.creditState = credit_state
entitlement.priorityOverride = priority_override
entitlement.currentPeriodStart = current_period_start
entitlement.currentPeriodEnd = current_period_end
entitlement.externalProvider = external_provider
entitlement.queuePriority = priority_override
  or priorities[effective_tier][credit_state]
entitlement.updatedAt = ARGV[5]

local event = {
  id = request.id,
  accountId = ARGV[2],
  requestFingerprint = ARGV[3],
  entitlement = entitlement,
  metadata = request.metadata,
  createdAt = ARGV[5]
}
local next_entitlement_json = cjson.encode(entitlement)
redis.call('HSET', KEYS[2], ARGV[2], next_entitlement_json)
redis.call('HSET', KEYS[3], ARGV[1], cjson.encode(event))
return {1, next_entitlement_json}
`;

interface RoomMessagesCachePayload {
  eventSeq: number;
  messages: Array<Partial<Message>>;
}

const deriveToolCallContent = (message: Partial<Message>): string | null => {
  if (message.messageType !== 'tool_call' || !message.toolName || !message.toolArgs) {
    return null;
  }
  try {
    return `${message.toolName} ${JSON.stringify(message.toolArgs, null, 2)}`;
  } catch {
    return null;
  }
};

const deriveToolOutputPreview = (content: string): string => (
  content.length <= 4096
    ? content
    : `${content.slice(0, 4096)}\n[display truncated]`
);

const compactRoomMessageForCache = (message: Message): Partial<Message> => {
  const compact: Partial<Message> = { ...message };
  const derivedToolCallContent = deriveToolCallContent(message);
  if (derivedToolCallContent !== null && message.content === derivedToolCallContent) {
    delete compact.content;
  }
  if (
    message.messageType === 'tool_result'
    && typeof message.content === 'string'
    && message.toolOutputPreview === deriveToolOutputPreview(message.content)
  ) {
    delete compact.toolOutputPreview;
  }
  return compact;
};

const restoreRoomMessageFromCache = (cached: Partial<Message>): Message => {
  const derivedToolCallContent = deriveToolCallContent(cached);
  const content = typeof cached.content === 'string'
    ? cached.content
    : derivedToolCallContent || '';
  const restored: Message = { ...cached, content } as Message;
  if (
    restored.messageType === 'tool_result'
    && !restored.toolOutputPreview
    && content
  ) {
    restored.toolOutputPreview = deriveToolOutputPreview(content);
  }
  return stripAIStreamRecoveryMetadata(restored);
};

const normalizeMediaHistoryPageLimit = (limit?: number): number => {
  if (!Number.isFinite(limit)) {
    return 40;
  }

  return Math.min(200, Math.max(1, Math.floor(limit || 40)));
};

const getMediaAssetTimelineScore = (asset: MediaAsset): number => {
  const parsed = Date.parse(asset.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
};

const isBeyondMediaHistoryCursor = (asset: MediaAsset, cursor: MediaHistoryPageCursor, newer: boolean): boolean => {
  const assetTime = Date.parse(asset.createdAt);
  const cursorTime = Date.parse(cursor.createdAt);
  if (!Number.isFinite(assetTime) || !Number.isFinite(cursorTime)) {
    return false;
  }

  if (assetTime === cursorTime) return newer ? asset.id > cursor.assetId : asset.id < cursor.assetId;
  return newer ? assetTime > cursorTime : assetTime < cursorTime;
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

export const resolveRoomMessagesCacheTtlSeconds = (env: NodeJS.ProcessEnv = process.env): number => {
  const rawValue = env.ROOM_MESSAGES_CACHE_TTL_SECONDS;
  if (!rawValue) {
    return DEFAULT_ROOM_MESSAGES_CACHE_TTL_SECONDS;
  }

  const parsed = Number.parseInt(rawValue, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

export const resolveRoomMessagesCacheMaxBytes = (env: NodeJS.ProcessEnv = process.env): number => {
  const parsed = Number.parseInt(env.ROOM_MESSAGES_CACHE_MAX_BYTES || '', 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_ROOM_MESSAGES_CACHE_MAX_BYTES;
};

const WRITE_ROOM_RECORD_SCRIPT = `
local incomingJson = ARGV[2]
local ok, room = pcall(cjson.decode, incomingJson)
if not ok then
  return ''
end
local encoded = cjson.encode(room)
redis.call('HSET', KEYS[1], ARGV[1], encoded)
return encoded
`;

const REPLACE_ROOM_SANDBOX_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return ''
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return ''
end

if (room['sandboxId'] or '') ~= ARGV[2] then
  return ''
end

room['sandboxId'] = ARGV[3]
room['sandboxStatus'] = ARGV[4]
room['sandboxUpdatedAt'] = ARGV[5]
room['codeAgentSessionId'] = nil
room['codeAgentLastTurnId'] = nil
if ARGV[6] == '' then
  room['sandboxArtifactVersion'] = nil
else
  room['sandboxArtifactVersion'] = ARGV[6]
end
if ARGV[7] == '' then
  room['sandboxCodeAgentSourceRef'] = nil
else
  room['sandboxCodeAgentSourceRef'] = ARGV[7]
end
room['updatedAt'] = ARGV[8]

local encoded = cjson.encode(room)
redis.call('HSET', KEYS[1], ARGV[1], encoded)
return encoded
`;

const UPDATE_ROOM_SETTINGS_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return ''
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return ''
end

local passwordMode = ARGV[3]
if passwordMode == 'set' then
  redis.call('SET', KEYS[2], ARGV[4])
  room['hasPassword'] = true
elseif passwordMode == 'clear' then
  redis.call('DEL', KEYS[2])
  room['hasPassword'] = nil
end

local postingScheduleMode = ARGV[5]
if postingScheduleMode == 'set' then
  local okSchedule, postingSchedule = pcall(cjson.decode, ARGV[6])
  if not okSchedule then
    return ''
  end
  room['postingSchedule'] = postingSchedule
elseif postingScheduleMode == 'clear' then
  room['postingSchedule'] = nil
end

local codeAgentAccessMode = ARGV[7]
if codeAgentAccessMode == 'set' then
  room['codeAgentAccess'] = ARGV[8]
elseif codeAgentAccessMode == 'clear' then
  room['codeAgentAccess'] = nil
end

local codeAgentModeMode = ARGV[9]
if codeAgentModeMode == 'set' then
  room['codeAgentMode'] = ARGV[10]
elseif codeAgentModeMode == 'clear' then
  room['codeAgentMode'] = nil
end

local codeAgentBackendMode = ARGV[11]
if codeAgentBackendMode == 'set' then
  if room['codeAgentBackend'] ~= ARGV[12] then
    room['codeAgentSessionId'] = nil
    room['codeAgentLastTurnId'] = nil
  end
  room['codeAgentBackend'] = ARGV[12]
elseif codeAgentBackendMode == 'clear' then
  if room['codeAgentBackend'] ~= nil then
    room['codeAgentSessionId'] = nil
    room['codeAgentLastTurnId'] = nil
  end
  room['codeAgentBackend'] = nil
end

room['updatedAt'] = ARGV[2]
local encoded = cjson.encode(room)
redis.call('HSET', KEYS[1], ARGV[1], encoded)
return encoded
`;

const UPDATE_ROOM_NAME_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, '' }
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return { 0, '' }
end

local expectedCreatorId = ARGV[2]
if room['creatorId'] ~= expectedCreatorId then
  return { 2, room['creatorId'] or '' }
end

room['name'] = ARGV[3]
room['updatedAt'] = ARGV[4]
local encoded = cjson.encode(room)
redis.call('HSET', KEYS[1], ARGV[1], encoded)
return { 1, encoded }
`;

const UPDATE_ROOM_MEMBER_COUNT_SCRIPT = `
local clientId = ARGV[1]
local socketId = ARGV[2]
local isJoining = ARGV[3]

if isJoining == '1' then
  redis.call('SADD', KEYS[2], socketId)
  redis.call('SADD', KEYS[1], clientId)
else
  redis.call('SREM', KEYS[2], socketId)
  local remainingSockets = redis.call('SCARD', KEYS[2])
  if remainingSockets == 0 then
    redis.call('DEL', KEYS[2])
    redis.call('SREM', KEYS[1], clientId)
  end
end

return redis.call('SCARD', KEYS[1])
`;

const APPEND_MESSAGE_LIST_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, '', '' }
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return { 0, '', '' }
end

local messagePayload = ARGV[2]
local dedupeField = ARGV[4]
if dedupeField ~= '' then
  local existingMessageId = redis.call('HGET', KEYS[3], dedupeField)
  local indexReadyField = '__roomtalk_index_ready__'
  local indexReady = redis.call('HEXISTS', KEYS[3], indexReadyField)
  if existingMessageId or indexReady == 0 then
    local existing = redis.call('LRANGE', KEYS[2], 0, -1)
    local canonicalPayload = ''
    for i = 1, #existing do
      local existingOk, decoded = pcall(cjson.decode, existing[i])
      if existingOk then
        if existingMessageId and decoded['id'] == existingMessageId then
          canonicalPayload = existing[i]
        end
        if indexReady == 0 and decoded['clientId'] and decoded['clientMessageId'] and decoded['id'] then
          local clientId = tostring(decoded['clientId'])
          local historicalField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(decoded['clientMessageId'])
          redis.call('HSETNX', KEYS[3], historicalField, tostring(decoded['id']))
          if historicalField == dedupeField and canonicalPayload == '' then
            canonicalPayload = existing[i]
          end
        end
      end
    end
    if indexReady == 0 then
      redis.call('HSET', KEYS[3], indexReadyField, '1')
    end
    if canonicalPayload ~= '' then
      return { 2, roomJson, canonicalPayload }
    end
    if existingMessageId then
      redis.call('HDEL', KEYS[3], dedupeField)
    end
  end
end

local currentLastActivityAt = room['lastActivityAt'] or room['createdAt'] or ''
if ARGV[3] > currentLastActivityAt then
  room['lastActivityAt'] = ARGV[3]
end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
redis.call('RPUSH', KEYS[2], messagePayload)
if dedupeField ~= '' then
  redis.call('HSET', KEYS[3], dedupeField, ARGV[5])
  redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
end
return { 1, cjson.encode(room), messagePayload }
`;

const APPEND_MEDIA_MESSAGE_WITH_ASSET_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, '' }
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return { 0, '' }
end

local currentLastActivityAt = room['lastActivityAt'] or room['createdAt'] or ''
if ARGV[3] > currentLastActivityAt then
  room['lastActivityAt'] = ARGV[3]
end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
redis.call('RPUSH', KEYS[2], ARGV[2])
redis.call('HSET', KEYS[3], ARGV[4], ARGV[5])
redis.call('SADD', KEYS[4], ARGV[4])
redis.call('ZADD', KEYS[5], ARGV[6], ARGV[4])
return { 1, cjson.encode(room) }
`;

const REPLACE_MESSAGE_LIST_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '' }
end

local ok, room = pcall(cjson.decode, roomJson)
if not ok then
  return { 0, 0, '' }
end

room['lastActivityAt'] = ARGV[2]
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
for i = 3, #ARGV do
  redis.call('RPUSH', KEYS[2], ARGV[i])
  local messageOk, message = pcall(cjson.decode, ARGV[i])
  if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
    local clientId = tostring(message['clientId'])
    local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
    redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
  end
end
return { 1, #ARGV - 2, cjson.encode(room) }
`;

const REPLACE_MESSAGE_LIST_ONLY_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0 }
end

redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
for i = 2, #ARGV do
  redis.call('RPUSH', KEYS[2], ARGV[i])
  local messageOk, message = pcall(cjson.decode, ARGV[i])
  if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
    local clientId = tostring(message['clientId'])
    local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
    redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
  end
end
return { 1, #ARGV - 1 }
`;

const UPSERT_MESSAGE_LIST_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, 0, '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, 0, '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local targetId = ARGV[2]
local payload = ARGV[3]
local found = 0

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    existing[i] = payload
    found = 1
    break
  end
end

if found == 0 then
  table.insert(existing, payload)
end

local currentLastActivityAt = room['lastActivityAt'] or room['createdAt'] or ''
if ARGV[4] > currentLastActivityAt then
  room['lastActivityAt'] = ARGV[4]
end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
for i = 1, #existing do
  redis.call('RPUSH', KEYS[2], existing[i])
  local messageOk, message = pcall(cjson.decode, existing[i])
  if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
    local clientId = tostring(message['clientId'])
    local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
    redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
  end
end

return { 1, found, #existing, cjson.encode(room) }
`;

const FINALIZE_AI_MESSAGE_SCRIPT = `
-- FINALIZE_AI_MESSAGE
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local updatedPayload = ''
local found = 0
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == ARGV[2] and decoded['status'] == 'streaming' then
    local owner = decoded['aiStreamOwnerId']
    local ownerMatches = (ARGV[4] == '' and owner == nil)
      or (owner ~= nil and tostring(owner) == ARGV[4])
    local currentFence = tonumber(decoded['aiStreamFence'] or 0)
    if ownerMatches and currentFence == tonumber(ARGV[5]) then
      local updatedOk, updated = pcall(cjson.decode, ARGV[3])
      if updatedOk then
        updated['timestamp'] = decoded['timestamp']
        updated['updatedAt'] = ARGV[6]
        updatedPayload = cjson.encode(updated)
        redis.call('LSET', KEYS[2], i - 1, updatedPayload)
        found = 1
      end
    end
    break
  end
end

if found == 1 then
  local currentLastActivityAt = room['lastActivityAt'] or room['createdAt'] or ''
  if ARGV[6] > currentLastActivityAt then
    room['lastActivityAt'] = ARGV[6]
  end
  room['updatedAt'] = ARGV[6]
  roomJson = cjson.encode(room)
  redis.call('HSET', KEYS[1], ARGV[1], roomJson)
end

return { 1, found, roomJson, updatedPayload }
`;

const CLAIM_AI_MESSAGE_STREAM_SCRIPT = `
-- CLAIM_AI_MESSAGE_STREAM
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local claimed = 0
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == ARGV[2] and decoded['status'] == 'streaming' then
    local currentFence = tonumber(decoded['aiStreamFence'] or 0)
    local nextFence = tonumber(ARGV[4])
    local currentOwner = decoded['aiStreamOwnerId']
    if currentFence < nextFence
      or (currentFence == nextFence and currentOwner ~= nil and tostring(currentOwner) == ARGV[3]) then
      decoded['aiStreamOwnerId'] = ARGV[3]
      decoded['aiStreamFence'] = nextFence
      redis.call('LSET', KEYS[2], i - 1, cjson.encode(decoded))
      claimed = 1
    end
    break
  end
end
return { 1, claimed, roomJson }
`;

const UPDATE_MESSAGE_CONTENT_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local targetId = ARGV[2]
local updatedPayload = ''
local found = 0

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    decoded['content'] = ARGV[3]
    decoded['updatedAt'] = ARGV[4]
    decoded['uiPayload'] = nil
    updatedPayload = cjson.encode(decoded)
    redis.call('LSET', KEYS[2], i - 1, updatedPayload)
    found = 1
    break
  end
end

if found == 1 then
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
end

return { 1, found, cjson.encode(room), updatedPayload }
`;

const UPDATE_MESSAGE_REACTION_SCRIPT = `
-- UPDATE_MESSAGE_REACTION
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local targetId = ARGV[2]
local reactingClientId = ARGV[3]
local nextReaction = ARGV[4]
local updatedPayload = ''
local found = 0

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    local nextReactions = {}
    local currentReactions = decoded['reactions']
    if type(currentReactions) == 'table' then
      for reactionIndex = 1, #currentReactions do
        local currentReaction = currentReactions[reactionIndex]
        if type(currentReaction) == 'table'
          and tostring(currentReaction['clientId'] or '') ~= reactingClientId then
          table.insert(nextReactions, currentReaction)
        end
      end
    end
    if nextReaction ~= '' then
      table.insert(nextReactions, { clientId = reactingClientId, type = nextReaction })
    end
    if #nextReactions > 0 then
      decoded['reactions'] = nextReactions
    else
      decoded['reactions'] = nil
    end
    updatedPayload = cjson.encode(decoded)
    redis.call('LSET', KEYS[2], i - 1, updatedPayload)
    found = 1
    break
  end
end

return { 1, found, cjson.encode(room), updatedPayload }
`;

const REPLACE_MEDIA_MESSAGE_ASSET_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local mediaMessageId = ARGV[2]
local mediaMimeType = ARGV[3]
local updatedPayload = ''
local found = 0

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == mediaMessageId and decoded['messageType'] == 'media' then
    decoded['content'] = ''
    decoded['messageType'] = 'media'
    decoded['mimeType'] = mediaMimeType
    decoded['mediaAsset'] = nil
    updatedPayload = cjson.encode(decoded)
    redis.call('LSET', KEYS[2], i - 1, updatedPayload)
    found = 1
    break
  end
end

return { 1, found, cjson.encode(room), updatedPayload }
`;

const DELETE_MESSAGE_BY_ID_SCRIPT = `
-- DELETE_MESSAGE_BY_ID
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, 0, '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, 0, '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local remaining = {}
local targetId = ARGV[2]
local found = 0
local latestTimestamp = ''

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    found = 1
    if decoded['clientId'] and decoded['clientMessageId'] then
      local clientId = tostring(decoded['clientId'])
      local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(decoded['clientMessageId'])
      redis.call('HDEL', KEYS[3], dedupeField)
    end
  else
    table.insert(remaining, existing[i])
    if ok and decoded['timestamp'] and decoded['timestamp'] > latestTimestamp then
      latestTimestamp = decoded['timestamp']
    end
  end
end

if found == 1 then
  room['lastActivityAt'] = latestTimestamp ~= '' and latestTimestamp or room['createdAt']
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[3])
  redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
  for i = 1, #remaining do
    redis.call('RPUSH', KEYS[2], remaining[i])
    local messageOk, message = pcall(cjson.decode, remaining[i])
    if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
      local clientId = tostring(message['clientId'])
      local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
      redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
    end
  end
end

return { 1, found, #remaining, cjson.encode(room) }
`;

const UPDATE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end
local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local updatedPayload = ''
local found = 0
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  local queued = ok and decoded['codeAgentQueuedInput'] or nil
  if ok and decoded['id'] == ARGV[2] and queued and queued['state'] == ARGV[3] then
    if ARGV[4] == '' then
      decoded['codeAgentQueuedInput'] = nil
    else
      local nextOk, nextQueued = pcall(cjson.decode, ARGV[4])
      if not nextOk then
        return { 0, 0, '', '' }
      end
      decoded['codeAgentQueuedInput'] = nextQueued
    end
    decoded['updatedAt'] = ARGV[5]
    if ARGV[6] == '1' then
      decoded['content'] = ARGV[7]
    end
    updatedPayload = cjson.encode(decoded)
    redis.call('LSET', KEYS[2], i - 1, updatedPayload)
    found = 1
    break
  end
end

if found == 1 then
  room['updatedAt'] = ARGV[5]
  roomJson = cjson.encode(room)
  redis.call('HSET', KEYS[1], ARGV[1], roomJson)
end
return { 1, found, roomJson, updatedPayload }
`;

const MATERIALIZE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end
local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local remaining = {}
local materializedPayload = ''
local found = 0
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  local queued = ok and decoded['codeAgentQueuedInput'] or nil
  if ok and decoded['id'] == ARGV[2] and queued and queued['state'] == ARGV[3] then
    decoded['codeAgentQueuedInput'] = nil
    if ARGV[4] == '' then
      decoded['turnId'] = nil
    else
      decoded['turnId'] = ARGV[4]
    end
    decoded['timestamp'] = ARGV[5]
    decoded['updatedAt'] = ARGV[5]
    materializedPayload = cjson.encode(decoded)
    found = 1
  else
    table.insert(remaining, existing[i])
  end
end

if found == 1 then
  redis.call('DEL', KEYS[2])
  for i = 1, #remaining do
    redis.call('RPUSH', KEYS[2], remaining[i])
  end
  redis.call('RPUSH', KEYS[2], materializedPayload)
  room['lastActivityAt'] = ARGV[5]
  room['updatedAt'] = ARGV[5]
  roomJson = cjson.encode(room)
  redis.call('HSET', KEYS[1], ARGV[1], roomJson)
end
return { 1, found, roomJson, materializedPayload }
`;

const CLAIM_CODE_AGENT_QUEUED_MESSAGE_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', '' }
end
local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local claimedPayload = ''
local found = 0
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  local queued = ok and decoded['codeAgentQueuedInput'] or nil
  if ok and queued and queued['state'] == 'queued' then
    queued['state'] = 'starting'
    queued['updatedAt'] = ARGV[2]
    queued['lastError'] = nil
    decoded['codeAgentQueuedInput'] = queued
    decoded['updatedAt'] = ARGV[2]
    claimedPayload = cjson.encode(decoded)
    redis.call('LSET', KEYS[2], i - 1, claimedPayload)
    found = 1
    break
  end
end

if found == 1 then
  room['updatedAt'] = ARGV[2]
  roomJson = cjson.encode(room)
  redis.call('HSET', KEYS[1], ARGV[1], roomJson)
end
return { 1, found, roomJson, claimedPayload }
`;

const ACQUIRE_CODE_AGENT_ROOM_LEASE_SCRIPT = `
-- ACQUIRE_CODE_AGENT_ROOM_LEASE
local currentJson = redis.call('GET', KEYS[1])
local nowMs = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])
if currentJson then
  local ok, current = pcall(cjson.decode, currentJson)
  if ok and tonumber(current['expiresAtMs']) > nowMs then
    return ''
  end
end
local fence = redis.call('INCR', KEYS[2])
local lease = {
  roomId = ARGV[1],
  turnId = ARGV[2],
  ownerId = ARGV[3],
  fence = fence,
  expiresAtMs = nowMs + ttlMs
}
local encoded = cjson.encode(lease)
redis.call('SET', KEYS[1], encoded, 'PX', ttlMs)
return encoded
`;

const RENEW_CODE_AGENT_ROOM_LEASE_SCRIPT = `
-- RENEW_CODE_AGENT_ROOM_LEASE
local currentJson = redis.call('GET', KEYS[1])
if not currentJson then return '' end
local ok, current = pcall(cjson.decode, currentJson)
if not ok then return '' end
local nowMs = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])
if current['roomId'] ~= ARGV[1] or current['turnId'] ~= ARGV[2] or current['ownerId'] ~= ARGV[3] then
  return ''
end
if tonumber(current['expiresAtMs']) <= nowMs then return '' end
current['expiresAtMs'] = nowMs + ttlMs
local encoded = cjson.encode(current)
redis.call('SET', KEYS[1], encoded, 'PX', ttlMs)
return encoded
`;

const RELEASE_CODE_AGENT_ROOM_LEASE_SCRIPT = `
-- RELEASE_CODE_AGENT_ROOM_LEASE
local currentJson = redis.call('GET', KEYS[1])
if not currentJson then return 0 end
local ok, current = pcall(cjson.decode, currentJson)
if not ok then return 0 end
if current['roomId'] ~= ARGV[1] or current['turnId'] ~= ARGV[2] or current['ownerId'] ~= ARGV[3] then
  return 0
end
return redis.call('DEL', KEYS[1])
`;

const RENEW_ROOM_ACCESS_MUTATION_LOCK_SCRIPT = `
-- RENEW_ROOM_ACCESS_MUTATION_LOCK
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])
`;

const RELEASE_ROOM_ACCESS_MUTATION_LOCK_SCRIPT = `
-- RELEASE_ROOM_ACCESS_MUTATION_LOCK
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

const DELETE_ROOM_RECORD_SCRIPT = `
-- DELETE_ROOM_RECORD
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then return 0 end
local ok, room = pcall(cjson.decode, roomJson)
if not ok or room['creatorId'] ~= ARGV[2] then return 0 end
return redis.call('HDEL', KEYS[1], ARGV[1])
`;

const DELETE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, '', 0 }
end
local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, '', 0 }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local remaining = {}
local found = 0
local latestTimestamp = ''
for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  local queued = ok and decoded['codeAgentQueuedInput'] or nil
  if ok and decoded['id'] == ARGV[2] and queued and queued['state'] == ARGV[3] then
    found = 1
  else
    table.insert(remaining, existing[i])
    if ok and decoded['timestamp'] and decoded['timestamp'] > latestTimestamp then
      latestTimestamp = decoded['timestamp']
    end
  end
end

if found == 1 then
  room['lastActivityAt'] = latestTimestamp ~= '' and latestTimestamp or room['createdAt']
  room['updatedAt'] = ARGV[4]
  roomJson = cjson.encode(room)
  redis.call('HSET', KEYS[1], ARGV[1], roomJson)
  redis.call('DEL', KEYS[2])
  for i = 1, #remaining do
    redis.call('RPUSH', KEYS[2], remaining[i])
  end
end
return { 1, found, roomJson, #remaining }
`;

const TRUNCATE_MESSAGE_LIST_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, 0, '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, 0, '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local targetId = ARGV[2]
local mode = ARGV[3]
local targetIndex = 0

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    targetIndex = i
    break
  end
end

local remaining = {}
local found = targetIndex > 0 and 1 or 0

if found == 1 then
  local keepCount = mode == 'before' and targetIndex - 1 or targetIndex
  local latestTimestamp = ''
  for i = 1, keepCount do
    table.insert(remaining, existing[i])
    local ok, decoded = pcall(cjson.decode, existing[i])
    if ok and decoded['timestamp'] and decoded['timestamp'] > latestTimestamp then
      latestTimestamp = decoded['timestamp']
    end
  end

  room['lastActivityAt'] = latestTimestamp ~= '' and latestTimestamp or room['createdAt']
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[3])
  redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
  for i = 1, #remaining do
    redis.call('RPUSH', KEYS[2], remaining[i])
    local messageOk, message = pcall(cjson.decode, remaining[i])
    if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
      local clientId = tostring(message['clientId'])
      local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
      redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
    end
  end
else
  remaining = existing
end

local response = { 1, found, #remaining, cjson.encode(room) }
for i = 1, #remaining do
  table.insert(response, remaining[i])
end
return response
`;

const UPDATE_AND_TRUNCATE_AFTER_SCRIPT = `
local roomJson = redis.call('HGET', KEYS[1], ARGV[1])
if not roomJson then
  return { 0, 0, 0, '', '' }
end

local roomOk, room = pcall(cjson.decode, roomJson)
if not roomOk then
  return { 0, 0, 0, '', '' }
end

local existing = redis.call('LRANGE', KEYS[2], 0, -1)
local targetId = ARGV[2]
local targetIndex = 0
local updatedPayload = ''

for i = 1, #existing do
  local ok, decoded = pcall(cjson.decode, existing[i])
  if ok and decoded['id'] == targetId then
    decoded['content'] = ARGV[3]
    decoded['updatedAt'] = ARGV[4]
    decoded['uiPayload'] = nil
    updatedPayload = cjson.encode(decoded)
    existing[i] = updatedPayload
    targetIndex = i
    break
  end
end

local remaining = {}
local found = targetIndex > 0 and 1 or 0

if found == 1 then
  local latestTimestamp = ''
  for i = 1, targetIndex do
    table.insert(remaining, existing[i])
    local ok, decoded = pcall(cjson.decode, existing[i])
    if ok and decoded['timestamp'] and decoded['timestamp'] > latestTimestamp then
      latestTimestamp = decoded['timestamp']
    end
  end

  room['lastActivityAt'] = latestTimestamp ~= '' and latestTimestamp or room['createdAt']
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(room))
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[3])
  redis.call('HSET', KEYS[3], '__roomtalk_index_ready__', '1')
  for i = 1, #remaining do
    redis.call('RPUSH', KEYS[2], remaining[i])
    local messageOk, message = pcall(cjson.decode, remaining[i])
    if messageOk and message['clientId'] and message['clientMessageId'] and message['id'] then
      local clientId = tostring(message['clientId'])
      local dedupeField = tostring(string.len(clientId)) .. ':' .. clientId .. tostring(message['clientMessageId'])
      redis.call('HSETNX', KEYS[3], dedupeField, tostring(message['id']))
    end
  end
else
  remaining = existing
end

local response = { 1, found, #remaining, cjson.encode(room), updatedPayload }
for i = 1, #remaining do
  table.insert(response, remaining[i])
end
return response
`;

const parseTime = (timestamp?: string): number => {
  const time = Date.parse(timestamp || '');
  return Number.isFinite(time) ? time : 0;
};

const getRoomActivityTime = (room: Room): number => parseTime(room.lastActivityAt || room.createdAt);

const getLatestMessageTimestamp = (messages: Message[]): string | undefined => {
  return messages.reduce<string | undefined>((latest, message) => {
    if (!latest || parseTime(message.timestamp) > parseTime(latest)) {
      return message.timestamp;
    }

    return latest;
  }, undefined);
};

const normalizeMessagePageLimit = (limit?: number): number => {
  if (!Number.isFinite(limit)) {
    return DEFAULT_ROOM_MESSAGE_PAGE_LIMIT;
  }

  return Math.min(200, Math.max(1, Math.floor(limit || DEFAULT_ROOM_MESSAGE_PAGE_LIMIT)));
};

const stampRoomRecord = (room: Room): Room => ({
  ...room,
  updatedAt: new Date().toISOString(),
});

const parseScriptRoom = (result: unknown, index: number, successStatuses: readonly number[] = [1]): Room | null => {
  if (!Array.isArray(result) || !successStatuses.includes(Number(result[0])) || typeof result[index] !== 'string' || !result[index]) {
    return null;
  }

  try {
    return JSON.parse(result[index]) as Room;
  } catch {
    return null;
  }
};

const parseScriptMessage = (value: unknown): Message | undefined => {
  if (typeof value !== 'string' || !value) {
    return undefined;
  }

  try {
    return stripAIStreamRecoveryMetadata(JSON.parse(value) as Message);
  } catch {
    return undefined;
  }
};

const parseCodeAgentRoomLease = (value: unknown): CodeAgentRoomLease | null => {
  if (typeof value !== 'string' || !value) {
    return null;
  }
  try {
    const lease = JSON.parse(value) as Partial<CodeAgentRoomLease> & { expiresAtMs?: number };
    if (
      typeof lease.roomId !== 'string' ||
      typeof lease.turnId !== 'string' ||
      typeof lease.ownerId !== 'string' ||
      !Number.isFinite(lease.fence) ||
      !Number.isFinite(lease.expiresAtMs)
    ) {
      return null;
    }
    return {
      roomId: lease.roomId,
      turnId: lease.turnId,
      ownerId: lease.ownerId,
      fence: Number(lease.fence),
      expiresAt: new Date(Number(lease.expiresAtMs)).toISOString(),
    };
  } catch {
    return null;
  }
};

const parseScriptMessages = (result: unknown, startIndex: number): Message[] => {
  if (!Array.isArray(result)) {
    return [];
  }

  return result
    .slice(startIndex)
    .map(parseScriptMessage)
    .filter((message): message is Message => !!message);
};

export class RedisStore implements RoomStore, RoomMessageCacheStore {
  constructor(
    private readonly redisClient: RedisClientType,
    private readonly logger: Logger,
    private readonly roomMessagesCacheTtlSeconds = resolveRoomMessagesCacheTtlSeconds(),
    private readonly roomMessagesCacheMaxBytes = resolveRoomMessagesCacheMaxBytes(),
    private readonly realtimeInstanceId = 'legacy-instance',
  ) {}

  getRoomMessagesCacheKey(roomId: string): string {
    return `${ROOM_MESSAGES_CACHE_KEY_PREFIX}${roomId}${ROOM_MESSAGES_CACHE_KEY_SUFFIX}`;
  }

  async withRoomAccessMutationLock<T>(roomId: string, operation: () => Promise<T>): Promise<T> {
    const key = getRoomAccessMutationLockKey(roomId);
    const token = nanoid();
    while (true) {
      const acquired = await this.redisClient.set(key, token, {
        NX: true,
        PX: ROOM_ACCESS_MUTATION_LOCK_TTL_MS,
      });
      if (acquired === 'OK') break;
      await new Promise<void>(resolve => setTimeout(resolve, ROOM_ACCESS_MUTATION_LOCK_RETRY_MS));
    }

    const renewal = setInterval(() => {
      void (this.redisClient as any).eval(RENEW_ROOM_ACCESS_MUTATION_LOCK_SCRIPT, {
        keys: [key],
        arguments: [token, String(ROOM_ACCESS_MUTATION_LOCK_TTL_MS)],
      }).catch((error: unknown) => {
        this.logger.error('Error renewing Redis room access mutation lock', { error, roomId });
      });
    }, Math.floor(ROOM_ACCESS_MUTATION_LOCK_TTL_MS / 3));
    renewal.unref?.();

    try {
      return await operation();
    } finally {
      clearInterval(renewal);
      try {
        await (this.redisClient as any).eval(RELEASE_ROOM_ACCESS_MUTATION_LOCK_SCRIPT, {
          keys: [key],
          arguments: [token],
        });
      } catch (error) {
        this.logger.error('Error releasing Redis room access mutation lock', { error, roomId });
      }
    }
  }

  async readCachedRoomMessages(roomId: string, eventSeq: number): Promise<Message[] | null> {
    const cacheKey = this.getRoomMessagesCacheKey(roomId);

    try {
      const cached = await this.redisClient.get(cacheKey);
      if (!cached) {
        this.logger.debug('Room message cache miss', { roomId, eventSeq });
        return null;
      }

      const parsed = JSON.parse(cached) as unknown;
      const payload = parsed && typeof parsed === 'object'
        ? parsed as Partial<RoomMessagesCachePayload>
        : null;
      if (!payload || payload.eventSeq !== eventSeq || !Array.isArray(payload.messages)) {
        await this.redisClient.del(cacheKey);
        this.logger.debug('Stale or invalid room message cache payload discarded', {
          roomId,
          cachedEventSeq: payload?.eventSeq,
          expectedEventSeq: eventSeq,
        });
        return null;
      }

      this.logger.debug('Room message cache hit', { roomId, count: payload.messages.length, eventSeq });
      return payload.messages.map(restoreRoomMessageFromCache);
    } catch (error) {
      this.logger.error('Error reading room message cache', { error, roomId });
      return null;
    }
  }

  async writeRoomMessagesCache(roomId: string, messages: Message[], eventSeq: number): Promise<void> {
    if (this.roomMessagesCacheTtlSeconds <= 0) {
      return;
    }

    try {
      const serializedPayload = JSON.stringify({
        eventSeq,
        messages: messages.map(compactRoomMessageForCache),
      } satisfies RoomMessagesCachePayload);
      const byteSize = Buffer.byteLength(serializedPayload, 'utf8');
      if (byteSize > this.roomMessagesCacheMaxBytes) {
        await this.redisClient.del(this.getRoomMessagesCacheKey(roomId));
        this.logger.warn('Room message cache skipped because payload is too large', {
          roomId,
          count: messages.length,
          eventSeq,
          byteSize,
          maxBytes: this.roomMessagesCacheMaxBytes,
        });
        return;
      }
      await this.redisClient.setEx(
        this.getRoomMessagesCacheKey(roomId),
        this.roomMessagesCacheTtlSeconds,
        serializedPayload
      );
      this.logger.debug('Room message cache written', { roomId, count: messages.length, eventSeq, ttlSeconds: this.roomMessagesCacheTtlSeconds });
    } catch (error) {
      this.logger.error('Error writing room message cache', { error, roomId });
    }
  }

  async invalidateRoomMessagesCache(roomId: string): Promise<void> {
    try {
      await this.redisClient.del(this.getRoomMessagesCacheKey(roomId));
      this.logger.debug('Room message cache invalidated', { roomId });
    } catch (error) {
      this.logger.error('Error invalidating room message cache', { error, roomId });
    }
  }

  async invalidateAllRoomMessagesCaches(): Promise<void> {
    try {
      const pattern = `${ROOM_MESSAGES_CACHE_KEY_PREFIX}*${ROOM_MESSAGES_CACHE_KEY_SUFFIX}`;
      const scanIterator = (this.redisClient as any).scanIterator;
      const pendingKeys: string[] = [];

      if (typeof scanIterator === 'function') {
        for await (const keyOrKeys of scanIterator.call(this.redisClient, {
          MATCH: pattern,
          COUNT: 100,
        })) {
          if (Array.isArray(keyOrKeys)) {
            pendingKeys.push(...keyOrKeys.map(String));
          } else {
            pendingKeys.push(String(keyOrKeys));
          }

          if (pendingKeys.length >= 100) {
            await this.redisClient.del(pendingKeys.splice(0));
          }
        }
      } else if (typeof (this.redisClient as any).keys === 'function') {
        this.logger.warn('Redis scanIterator unavailable; falling back to KEYS for room message cache invalidation');
        const keys = await (this.redisClient as any).keys(pattern);
        if (Array.isArray(keys)) {
          pendingKeys.push(...keys.map(String));
        }
      } else {
        this.logger.error('Cannot invalidate all room message caches because Redis client supports neither scanIterator nor keys');
        return;
      }

      if (pendingKeys.length > 0) {
        await this.redisClient.del(pendingKeys);
      }
      this.logger.debug('All room message caches invalidated');
    } catch (error) {
      this.logger.error('Error invalidating all room message caches', { error });
    }
  }

  async generateUniqueRoomId(): Promise<string> {
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      const id = nanoid();
      const exists = await this.redisClient.hExists('rooms', id);
      if (!exists) {
        return id;
      }
      attempts++;
      this.logger.debug('Room ID collision detected, retrying', { attempt: attempts, maxAttempts });
    }

    this.logger.warn('Multiple collisions detected, using longer ID');
    attempts = 0;
    while (attempts < maxAttempts) {
      const id = nanoid(12);
      const exists = await this.redisClient.hExists('rooms', id);
      if (!exists) {
        return id;
      }
      attempts++;
      this.logger.debug('Long room ID collision detected, retrying', { attempt: attempts, maxAttempts });
    }

    this.logger.warn('Multiple long room ID collisions detected, using extra-long ID');
    return nanoid(16);
  }

  async appendMessage(message: Message): Promise<Room | null> {
    const result = await this.appendMessageIdempotent(message);
    return result?.room || null;
  }

  async appendMessageIdempotent(message: Message) {
    try {
      const dedupeField = message.clientMessageId
        ? getClientMessageIdField(message.clientId, message.clientMessageId)
        : '';
      const result = await (this.redisClient as any).eval(APPEND_MESSAGE_LIST_SCRIPT, {
        keys: ['rooms', `room:${message.roomId}:messages`, getRoomClientMessageIdsKey(message.roomId)],
        arguments: [message.roomId, JSON.stringify(message), message.timestamp, dedupeField, message.id],
      });
      const updatedRoom = parseScriptRoom(result, 1, [1, 2]);
      const persistedMessage = parseScriptMessage(Array.isArray(result) ? result[2] : undefined);
      if (!updatedRoom || !persistedMessage) {
        this.logger.warn('Cannot append message for missing or invalid Redis room', { messageId: message.id, roomId: message.roomId });
        return null;
      }
      const inserted = Array.isArray(result) && Number(result[0]) === 1;
      this.logger.debug(inserted ? 'Message appended to Redis list' : 'Duplicate client message resolved from Redis list', {
        messageId: persistedMessage.id,
        clientMessageId: message.clientMessageId,
        roomId: message.roomId,
      });
      return { room: updatedRoom, message: persistedMessage, inserted };
    } catch (error) {
      this.logger.error('Error appending message idempotently to Redis', { error, messageId: message.id, roomId: message.roomId });
      return null;
    }
  }

  async appendMessageWithAtomicPosition(message: Message): Promise<Room | null> {
    return this.appendMessage(message);
  }

  async appendMediaMessageWithAsset(message: Message, asset: MediaAsset): Promise<MediaMessageAppendResult | null> {
    const mediaMessage: Message = {
      ...message,
      messageType: 'media',
    };
    const mediaAsset: MediaAsset = {
      ...asset,
      roomId: mediaMessage.roomId,
      messageId: mediaMessage.id,
    };
    const savedMessage: Message = {
      ...mediaMessage,
      content: mediaMessage.content || '',
      mimeType: mediaAsset.mimeType as Message['mimeType'],
      mediaAsset: toMessageMediaAsset(mediaAsset),
    };

    try {
      const result = await (this.redisClient as any).eval(APPEND_MEDIA_MESSAGE_WITH_ASSET_SCRIPT, {
        keys: ['rooms', `room:${mediaMessage.roomId}:messages`, 'media_assets', getRoomMediaAssetsKey(mediaMessage.roomId), getRoomMediaAssetsTimelineKey(mediaMessage.roomId)],
        arguments: [
          mediaMessage.roomId,
          JSON.stringify(savedMessage),
          mediaMessage.timestamp,
          mediaAsset.id,
          JSON.stringify(mediaAsset),
          String(getMediaAssetTimelineScore(mediaAsset)),
        ],
      });
      const updatedRoom = parseScriptRoom(result, 1);
      if (!updatedRoom) {
        this.logger.warn('Cannot append media message for missing or invalid Redis room', { messageId: mediaMessage.id, roomId: mediaMessage.roomId, assetId: mediaAsset.id });
        return null;
      }
      await this.invalidateRoomMessagesCache(mediaMessage.roomId);
      this.logger.debug('Media message and asset appended to Redis list', { messageId: mediaMessage.id, roomId: mediaMessage.roomId, assetId: mediaAsset.id, kind: mediaAsset.kind });
      return { room: updatedRoom, message: savedMessage, asset: mediaAsset };
    } catch (error) {
      this.logger.error('Error appending media message and asset to Redis', { error, messageId: mediaMessage.id, roomId: mediaMessage.roomId, assetId: mediaAsset.id });
      return null;
    }
  }

  async upsertMessage(message: Message): Promise<Room | null> {
    try {
      const messageKey = `room:${message.roomId}:messages`;
      const result = await (this.redisClient as any).eval(UPSERT_MESSAGE_LIST_SCRIPT, {
        keys: ['rooms', messageKey, getRoomClientMessageIdsKey(message.roomId)],
        arguments: [message.roomId, message.id, JSON.stringify(message), message.timestamp],
      });

      const updatedRoom = parseScriptRoom(result, 3);
      if (!updatedRoom) {
        this.logger.warn('Cannot upsert message for missing or invalid Redis room', { messageId: message.id, roomId: message.roomId });
        return null;
      }
      const replaced = Array.isArray(result) ? Number(result[1]) === 1 : false;
      this.logger.debug('Message upserted in Redis list', { messageId: message.id, roomId: message.roomId, replaced });
      return updatedRoom;
    } catch (error) {
      this.logger.error('Error upserting message in Redis', { error, messageId: message.id, roomId: message.roomId });
      return null;
    }
  }

  async claimAIMessageStream(roomId: string, messageId: string, ownership: { ownerId: string | null; fence: number }) {
    if (!ownership.ownerId || !Number.isSafeInteger(ownership.fence) || ownership.fence <= 0) {
      throw new Error('AI worker claim requires a positive fence and owner ID');
    }
    const result = await (this.redisClient as any).eval(CLAIM_AI_MESSAGE_STREAM_SCRIPT, {
      keys: ['rooms', `room:${roomId}:messages`],
      arguments: [roomId, messageId, ownership.ownerId, String(ownership.fence)],
    });
    const claimed = Array.isArray(result) && Number(result[1]) === 1;
    if (!claimed) return { outcome: 'obsolete' as const };
    const room = parseScriptRoom(result, 2);
    if (!room) throw new Error('Redis AI worker claim returned an invalid room');
    await this.invalidateRoomMessagesCache(roomId);
    return { outcome: 'claimed' as const, room };
  }

  async finalizeAIMessage(
    message: Message,
    expectedOwnership: { ownerId: string | null; fence: number },
  ) {
    if (message.status !== 'complete' && message.status !== 'error') {
      throw new Error('AI terminal transition requires complete or error status');
    }
    if (!Number.isSafeInteger(expectedOwnership.fence) || expectedOwnership.fence < 0) {
      throw new Error('AI terminal transition requires a non-negative ownership fence');
    }

    try {
      const publicMessage = stripAIStreamRecoveryMetadata(message);
      const result = await (this.redisClient as any).eval(FINALIZE_AI_MESSAGE_SCRIPT, {
        keys: ['rooms', `room:${message.roomId}:messages`],
        arguments: [
          message.roomId,
          message.id,
          JSON.stringify(publicMessage),
          expectedOwnership.ownerId || '',
          String(expectedOwnership.fence),
          message.updatedAt || message.timestamp,
        ],
      });
      const found = Array.isArray(result) && Number(result[1]) === 1;
      if (!found) return { outcome: 'obsolete' as const };

      const room = parseScriptRoom(result, 2);
      const updatedMessage = parseScriptMessage(Array.isArray(result) ? result[3] : undefined);
      if (!room || !updatedMessage) {
        throw new Error('Redis AI terminal transition returned an invalid result');
      }
      await this.invalidateRoomMessagesCache(message.roomId);
      return { outcome: 'applied' as const, room, message: updatedMessage };
    } catch (error) {
      this.logger.error('Error finalizing Redis AI message', { error, messageId: message.id, roomId: message.roomId });
      throw error;
    }
  }

  async updateMessageContent(roomId: string, messageId: string, updatedContent: string, updatedAt = new Date().toISOString()) {
    try {
      const result = await (this.redisClient as any).eval(UPDATE_MESSAGE_CONTENT_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, messageId, updatedContent, updatedAt],
      });
      const updatedRoom = parseScriptRoom(result, 2);
      if (!updatedRoom) {
        this.logger.warn('Cannot update message for missing or invalid Redis room', { messageId, roomId });
        return null;
      }

      const found = Array.isArray(result) ? Number(result[1]) === 1 : false;
      if (!found) {
        return { room: updatedRoom, found: false };
      }

      const updatedMessage = parseScriptMessage(Array.isArray(result) ? result[3] : undefined);
      if (!updatedMessage) {
        this.logger.warn('Redis message update succeeded without returning an updated message', { messageId, roomId });
        return null;
      }

      this.logger.debug('Message updated in Redis list', { messageId, roomId });
      return { room: updatedRoom, found: true, updatedMessage };
    } catch (error) {
      this.logger.error('Error updating message in Redis', { error, messageId, roomId });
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
      const result = await (this.redisClient as any).eval(UPDATE_MESSAGE_REACTION_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, messageId, clientId, reaction || ''],
      });
      const updatedRoom = parseScriptRoom(result, 2);
      if (!updatedRoom) {
        this.logger.warn('Cannot update reaction for missing or invalid Redis room', { messageId, roomId });
        return null;
      }

      const found = Array.isArray(result) ? Number(result[1]) === 1 : false;
      if (!found) {
        return { room: updatedRoom, found: false };
      }

      const updatedMessage = parseScriptMessage(Array.isArray(result) ? result[3] : undefined);
      if (!updatedMessage) {
        this.logger.warn('Redis reaction update succeeded without returning a message', { messageId, roomId });
        return null;
      }

      await this.invalidateRoomMessagesCache(roomId);
      return { room: updatedRoom, found: true, updatedMessage };
    } catch (error) {
      this.logger.error('Error updating message reaction in Redis', { error, messageId, roomId, clientId });
      return null;
    }
  }

  async updateCodeAgentQueuedMessage(
    roomId: string,
    messageId: string,
    update: CodeAgentQueueMessageUpdate
  ) {
    const updatedAt = update.updatedAt || new Date().toISOString();
    try {
      const result = await (this.redisClient as any).eval(UPDATE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [
          roomId,
          messageId,
          update.expectedState,
          update.queuedInput ? JSON.stringify(update.queuedInput) : '',
          updatedAt,
          update.content !== undefined ? '1' : '0',
          update.content || '',
        ],
      });
      const room = parseScriptRoom(result, 2);
      if (!room) {
        return null;
      }
      const found = Array.isArray(result) ? Number(result[1]) === 1 : false;
      const updatedMessage = found ? parseScriptMessage(result[3]) : null;
      return found && updatedMessage
        ? { room, found: true, updatedMessage }
        : { room, found: false };
    } catch (error) {
      this.logger.error('Error transitioning Redis queued code-agent message', { error, roomId, messageId, expectedState: update.expectedState });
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
      const result = await (this.redisClient as any).eval(MATERIALIZE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, messageId, expectedState, turnId || '', insertedAt],
      });
      const room = parseScriptRoom(result, 2);
      if (!room) {
        return null;
      }
      const found = Array.isArray(result) ? Number(result[1]) === 1 : false;
      const updatedMessage = found ? parseScriptMessage(result[3]) : null;
      return found && updatedMessage
        ? { room, found: true, updatedMessage }
        : { room, found: false };
    } catch (error) {
      this.logger.error('Error materializing Redis queued code-agent message', { error, roomId, messageId, expectedState, turnId });
      return null;
    }
  }

  async claimNextCodeAgentQueuedMessage(roomId: string, updatedAt = new Date().toISOString()) {
    try {
      const result = await (this.redisClient as any).eval(CLAIM_CODE_AGENT_QUEUED_MESSAGE_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, updatedAt],
      });
      const room = parseScriptRoom(result, 2);
      const message = parseScriptMessage(Array.isArray(result) ? result[3] : undefined);
      return room && message ? { room, message } : null;
    } catch (error) {
      this.logger.error('Error claiming Redis queued code-agent message', { error, roomId });
      return null;
    }
  }

  async deleteCodeAgentQueuedMessage(
    roomId: string,
    messageId: string,
    expectedState: CodeAgentQueueState = 'queued'
  ) {
    try {
      const result = await (this.redisClient as any).eval(DELETE_CODE_AGENT_QUEUED_MESSAGE_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, messageId, expectedState, new Date().toISOString()],
      });
      const room = parseScriptRoom(result, 2);
      if (!room) {
        return null;
      }
      return { room, deleted: Array.isArray(result) ? Number(result[1]) === 1 : false };
    } catch (error) {
      this.logger.error('Error deleting Redis queued code-agent message', { error, roomId, messageId, expectedState });
      return null;
    }
  }

  async findRoomsWithQueuedCodeAgentMessages(): Promise<string[]> {
    try {
      const roomIds = await this.redisClient.hKeys('rooms');
      const queuedRoomIds: string[] = [];
      for (const roomId of roomIds) {
        const messages = await this.readMessagesByRoom(roomId);
        if (messages.some(message => message.codeAgentQueuedInput?.state === 'queued')) {
          queuedRoomIds.push(roomId);
        }
      }
      return queuedRoomIds;
    } catch (error) {
      this.logger.error('Error finding Redis rooms with queued code-agent messages', { error });
      return [];
    }
  }

  async deleteMessageById(roomId: string, messageId: string) {
    try {
      const result = await (this.redisClient as any).eval(DELETE_MESSAGE_BY_ID_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`, getRoomClientMessageIdsKey(roomId)],
        arguments: [roomId, messageId],
      });
      const updatedRoom = parseScriptRoom(result, 3);
      if (!updatedRoom) {
        this.logger.warn('Cannot delete message for missing or invalid Redis room', { messageId, roomId });
        return null;
      }

      const deleted = Array.isArray(result) ? Number(result[1]) === 1 : false;
      this.logger.debug('Message delete processed in Redis list', { messageId, roomId, deleted });
      return { room: updatedRoom, deleted };
    } catch (error) {
      this.logger.error('Error deleting message in Redis', { error, messageId, roomId });
      return null;
    }
  }

  private async truncateMessages(roomId: string, messageId: string, mode: 'before' | 'after') {
    try {
      const result = await (this.redisClient as any).eval(TRUNCATE_MESSAGE_LIST_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`, getRoomClientMessageIdsKey(roomId)],
        arguments: [roomId, messageId, mode],
      });
      const updatedRoom = parseScriptRoom(result, 3);
      if (!updatedRoom) {
        this.logger.warn('Cannot truncate messages for missing or invalid Redis room', { messageId, roomId, mode });
        return null;
      }

      const targetFound = Array.isArray(result) ? Number(result[1]) === 1 : false;
      const messages = parseScriptMessages(result, 4);
      this.logger.debug('Message truncation processed in Redis list', { messageId, roomId, mode, targetFound, count: messages.length });
      return { room: updatedRoom, messages, targetFound };
    } catch (error) {
      this.logger.error('Error truncating messages in Redis', { error, messageId, roomId, mode });
      return null;
    }
  }

  truncateBeforeMessage(roomId: string, messageId: string) {
    return this.truncateMessages(roomId, messageId, 'before');
  }

  truncateAfterMessage(roomId: string, messageId: string) {
    return this.truncateMessages(roomId, messageId, 'after');
  }

  async updateMessageAndTruncateAfter(roomId: string, messageId: string, updatedContent: string, updatedAt = new Date().toISOString()) {
    try {
      const result = await (this.redisClient as any).eval(UPDATE_AND_TRUNCATE_AFTER_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`, getRoomClientMessageIdsKey(roomId)],
        arguments: [roomId, messageId, updatedContent, updatedAt],
      });
      const updatedRoom = parseScriptRoom(result, 3);
      if (!updatedRoom) {
        this.logger.warn('Cannot update and truncate message for missing or invalid Redis room', { messageId, roomId });
        return null;
      }

      const targetFound = Array.isArray(result) ? Number(result[1]) === 1 : false;
      const messages = parseScriptMessages(result, 5);
      if (!targetFound) {
        return { room: updatedRoom, messages, targetFound: false };
      }

      const updatedMessage = parseScriptMessage(Array.isArray(result) ? result[4] : undefined);
      if (!updatedMessage) {
        this.logger.warn('Redis update-and-truncate succeeded without returning an updated message', { messageId, roomId });
        return null;
      }

      this.logger.debug('Message updated and history truncated in Redis list', { messageId, roomId, count: messages.length });
      return { room: updatedRoom, messages, targetFound: true, updatedMessage };
    } catch (error) {
      this.logger.error('Error updating and truncating message in Redis', { error, messageId, roomId });
      return null;
    }
  }

  async saveMessageHistory(roomId: string, messages: Message[]): Promise<Room | null> {
    try {
      const messageKey = `room:${roomId}:messages`;
      const fallbackRoom = await this.getRoomById(roomId);
      const result = await (this.redisClient as any).eval(REPLACE_MESSAGE_LIST_SCRIPT, {
        keys: ['rooms', messageKey, getRoomClientMessageIdsKey(roomId)],
        arguments: [
          roomId,
          getLatestMessageTimestamp(messages) || fallbackRoom?.createdAt || new Date().toISOString(),
          ...messages.map(message => JSON.stringify(message)),
        ],
      });
      const updatedRoom = parseScriptRoom(result, 2);
      if (!updatedRoom) {
        this.logger.warn('Cannot save message history for missing or invalid Redis room', { roomId, count: messages.length });
        return null;
      }
      this.logger.debug('Message history saved/overwritten to Redis', { roomId, count: messages.length });
      return updatedRoom;
    } catch (error) {
      this.logger.error('Error saving message history to Redis', { error, roomId });
      return null;
    }
  }

  async clearRoomMessages(roomId: string): Promise<number> {
    const messageKey = `room:${roomId}:messages`;
    const count = await this.redisClient.del(messageKey);
    await Promise.all([
      this.redisClient.del(getRoomAgentTurnsKey(roomId)),
      this.redisClient.sRem(ROOM_AGENT_TURN_ROOMS_KEY, roomId),
      this.redisClient.del(getRoomClientMessageIdsKey(roomId)),
    ]);
    if (count > 0) {
      const room = await this.getRoomById(roomId);
      if (room) {
        await this.writeRoomRecord(roomId, {
          ...room,
          lastActivityAt: room.createdAt,
        });
      }
    }
    return count;
  }

  async readMessageByClientMessageId(roomId: string, clientId: string, clientMessageId: string) {
    const messages = await this.readMessagesByRoom(roomId);
    return messages.find(item => item.clientId === clientId && item.clientMessageId === clientMessageId) || null;
  }

  async readMessagesByRoom(roomId: string): Promise<Message[]> {
    try {
      const messages = await this.redisClient.lRange(`room:${roomId}:messages`, 0, -1);
      this.logger.debug('Messages read from Redis', { roomId, count: messages.length });
      return orderMessageBatches(await this.attachMediaAssets(roomId, messages.map((message: string) => stripAIStreamRecoveryMetadata(JSON.parse(message)))));
    } catch (error) {
      this.logger.error('Error reading messages from Redis', { error, roomId });
      return [];
    }
  }

  async readMessageDates(roomId: string, timeZone: string) {
    const format = new Intl.DateTimeFormat('sv-SE', { timeZone });
    const messages = await this.readMessagesByRoom(roomId);
    return [...new Set(messages.map(message => format.format(new Date(message.timestamp))))].sort();
  }

  async readMessageContext(roomId: string, cursor: MessageHistoryCursor): Promise<MessageContext> {
    const messages = (await this.readMessagesByRoom(roomId)).map((message, index) => ({
      ...message, position: message.position ?? index,
    }));
    let start: number;
    let anchorId: string | undefined;
    if ('date' in cursor) {
      const format = new Intl.DateTimeFormat('sv-SE', { timeZone: cursor.timeZone });
      start = messages.findIndex(message => format.format(new Date(message.timestamp)) === cursor.date);
      if (start < 0) return { roomId, messages: [], hasMore: false, hasNewer: false };
      anchorId = messages[start].id;
      start = Math.max(0, start - 40);
    } else if ('after' in cursor) {
      start = messages.findIndex(message => message.position > cursor.after);
      if (start < 0) start = messages.length;
    } else {
      const end = messages.findIndex(message => message.id === cursor.before);
      if (end < 0) throw new RoomPaginationBoundaryExpiredError(roomId, cursor.before);
      return { roomId, messages: messages.slice(Math.max(0, end - 80), end), hasMore: end > 80, hasNewer: true };
    }
    return { roomId, anchorId, messages: messages.slice(start, start + 80), hasMore: start > 0, hasNewer: start + 80 < messages.length };
  }

  async readMessagePageByRoom(roomId: string, options: RoomMessagePageOptions = {}) {
    const limit = normalizeMessagePageLimit(options.limit);

    try {
      const room = await this.getRoomById(roomId);
      if (!room) {
        return { roomId, messages: [], hasMore: false };
      }

      let allMessages = await this.readMessagesByRoom(roomId);
      let endIndex = allMessages.length;
      if (options.beforeMessageId) {
        const targetIndex = allMessages.findIndex(message => message.id === options.beforeMessageId);
        if (targetIndex === -1) {
          return { roomId, messages: [], hasMore: false };
        }
        const target = allMessages[targetIndex];
        endIndex = target.turnId
          ? allMessages.findIndex(message => message.turnId === target.turnId)
          : target.clientBatchId
            ? allMessages.findIndex(message => message.clientId === target.clientId && message.clientBatchId === target.clientBatchId)
            : targetIndex;
      }

      if (options.agentContext) {
        allMessages = allMessages.slice(0, endIndex).filter(isDeliveredAgentMessage);
        endIndex = allMessages.length;
      }
      const selectedUnits = new Set<string>();
      let startIndex = endIndex;
      for (let index = endIndex - 1; index >= 0; index--) {
        const message = allMessages[index];
        const unitKey = message.turnId
          ? `turn:${message.turnId}`
          : message.clientBatchId
            ? `batch:${message.clientId}:${message.clientBatchId}`
            : `message:${message.id}`;
        if (!selectedUnits.has(unitKey)) {
          if (selectedUnits.size >= limit) break;
          selectedUnits.add(unitKey);
        }
        startIndex = index;
      }
      for (const unitKey of selectedUnits) {
        if (unitKey.startsWith('turn:')) {
          const turnId = unitKey.slice(5);
          const turnStart = allMessages.findIndex(message => message.turnId === turnId);
          if (turnStart >= 0) startIndex = Math.min(startIndex, turnStart);
        } else if (unitKey.startsWith('batch:')) {
          const batchStart = allMessages.findIndex(message => (
            message.clientBatchId && `batch:${message.clientId}:${message.clientBatchId}` === unitKey
          ));
          if (batchStart >= 0) startIndex = Math.min(startIndex, batchStart);
        }
      }
      const messages = allMessages.slice(startIndex, endIndex);
      const turns = await this.readRoomAgentTurns(roomId, Array.from(new Set(messages.map(message => message.turnId).filter((id): id is string => Boolean(id)))));
      return {
        roomId,
        messages,
        turns,
        hasMore: startIndex > 0,
        oldestMessageId: messages[0]?.id,
      };
    } catch (error) {
      this.logger.error('Error reading Redis room message page', { error, roomId, options });
      return { roomId, messages: [], hasMore: false };
    }
  }

  async upsertRoomAgentTurn(turn: RoomAgentTurn): Promise<RoomAgentTurn | null> {
    try {
      await Promise.all([
        this.redisClient.hSet(getRoomAgentTurnsKey(turn.roomId), turn.id, JSON.stringify(turn)),
        this.redisClient.sAdd(ROOM_AGENT_TURN_ROOMS_KEY, turn.roomId),
      ]);
      return turn;
    } catch (error) {
      this.logger.error('Error upserting Redis room agent turn', { error, roomId: turn.roomId, turnId: turn.id });
      return null;
    }
  }

  async readRoomAgentTurns(roomId: string, turnIds?: string[]): Promise<RoomAgentTurn[]> {
    if (turnIds && turnIds.length === 0) return [];
    try {
      const ids = turnIds || await this.redisClient.hKeys(getRoomAgentTurnsKey(roomId));
      const rawTurns = await Promise.all(ids.map(turnId => this.redisClient.hGet(getRoomAgentTurnsKey(roomId), turnId)));
      return rawTurns
        .filter((raw): raw is string => Boolean(raw))
        .map(raw => JSON.parse(raw) as RoomAgentTurn)
        .sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
    } catch (error) {
      this.logger.error('Error reading Redis room agent turns', { error, roomId });
      return [];
    }
  }

  async failInterruptedRoomAgentTurns(completedAt = new Date().toISOString()): Promise<number> {
    try {
      const roomIds = await this.redisClient.sMembers(ROOM_AGENT_TURN_ROOMS_KEY);
      let updated = 0;
      for (const roomId of roomIds) {
        const turns = await this.readRoomAgentTurns(roomId);
        for (const turn of turns) {
          if (turn.status !== 'running') continue;
          const next = {
            ...turn,
            status: 'error' as const,
            phase: undefined,
            phaseMessage: undefined,
            lastHeartbeatAt: completedAt,
            completedAt,
            updatedAt: completedAt,
          };
          await this.redisClient.hSet(getRoomAgentTurnsKey(roomId), turn.id, JSON.stringify(next));
          updated++;
        }
      }
      return updated;
    } catch (error) {
      this.logger.error('Error recovering interrupted Redis room agent turns', { error });
      return 0;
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
      const result = await (this.redisClient as any).eval(ACQUIRE_CODE_AGENT_ROOM_LEASE_SCRIPT, {
        keys: [getCodeAgentRoomLeaseKey(roomId), getCodeAgentRoomLeaseFenceKey(roomId)],
        arguments: [roomId, turnId, ownerId, String(Date.parse(now)), String(ttlMs)],
      });
      return parseCodeAgentRoomLease(result);
    } catch (error) {
      this.logger.error('Error acquiring Redis code-agent room lease', { error, roomId, turnId, ownerId });
      return null;
    }
  }

  async renewCodeAgentRoomLease(
    roomId: string,
    turnId: string,
    ownerId: string,
    now: string,
    ttlMs: number
  ): Promise<CodeAgentRoomLease | null> {
    try {
      const result = await (this.redisClient as any).eval(RENEW_CODE_AGENT_ROOM_LEASE_SCRIPT, {
        keys: [getCodeAgentRoomLeaseKey(roomId)],
        arguments: [roomId, turnId, ownerId, String(Date.parse(now)), String(ttlMs)],
      });
      return parseCodeAgentRoomLease(result);
    } catch (error) {
      this.logger.error('Error renewing Redis code-agent room lease', { error, roomId, turnId, ownerId });
      return null;
    }
  }

  async releaseCodeAgentRoomLease(roomId: string, turnId: string, ownerId: string): Promise<boolean> {
    try {
      const result = await (this.redisClient as any).eval(RELEASE_CODE_AGENT_ROOM_LEASE_SCRIPT, {
        keys: [getCodeAgentRoomLeaseKey(roomId)],
        arguments: [roomId, turnId, ownerId],
      });
      return Number(result) === 1;
    } catch (error) {
      this.logger.error('Error releasing Redis code-agent room lease', { error, roomId, turnId, ownerId });
      return false;
    }
  }

  private async indexMediaAsset(asset: MediaAsset): Promise<void> {
    await (this.redisClient as any).zAdd(getRoomMediaAssetsTimelineKey(asset.roomId), {
      score: getMediaAssetTimelineScore(asset),
      value: asset.id,
    });
  }

  private async ensureRoomMediaAssetTimeline(roomId: string): Promise<void> {
    const timelineKey = getRoomMediaAssetsTimelineKey(roomId);
    const [timelineCount, assetCount] = await Promise.all([
      (this.redisClient as any).zCard(timelineKey),
      this.redisClient.sCard(getRoomMediaAssetsKey(roomId)),
    ]);
    if (timelineCount >= assetCount) {
      return;
    }

    const assetIds = await this.redisClient.sMembers(getRoomMediaAssetsKey(roomId));
    if (assetIds.length === 0) {
      return;
    }

    const assets = await Promise.all(assetIds.map(assetId => this.getMediaAsset(assetId)));
    const members = assets
      .filter((asset): asset is MediaAsset => !!asset)
      .map(asset => ({
        score: getMediaAssetTimelineScore(asset),
        value: asset.id,
      }));
    if (members.length > 0) {
      await (this.redisClient as any).zAdd(timelineKey, members);
    }
  }

  async saveMediaAsset(asset: MediaAsset): Promise<MediaAsset | null> {
    try {
      await this.redisClient.hSet('media_assets', asset.id, JSON.stringify(asset));
      await this.redisClient.sAdd(getRoomMediaAssetsKey(asset.roomId), asset.id);
      await this.indexMediaAsset(asset);
      return asset;
    } catch (error) {
      this.logger.error('Error saving Redis media asset', { error, assetId: asset.id, roomId: asset.roomId, kind: asset.kind });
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
      const result = await (this.redisClient as any).eval(REPLACE_MEDIA_MESSAGE_ASSET_SCRIPT, {
        keys: ['rooms', `room:${roomId}:messages`],
        arguments: [roomId, messageId, mediaAsset.mimeType],
      });
      const updatedRoom = parseScriptRoom(result, 2);
      if (!updatedRoom) {
        this.logger.warn('Cannot replace media asset for missing or invalid Redis room', { messageId, roomId, assetId: mediaAsset.id });
        return null;
      }

      const found = Array.isArray(result) ? Number(result[1]) === 1 : false;
      if (!found) {
        return { room: updatedRoom, found: false };
      }

      const updatedMessage = parseScriptMessage(Array.isArray(result) ? result[3] : undefined);
      if (!updatedMessage) {
        this.logger.warn('Redis media asset replacement succeeded without returning an updated message', { messageId, roomId, assetId: mediaAsset.id });
        return null;
      }

      const savedAsset = await this.saveMediaAsset(mediaAsset);
      if (!savedAsset) {
        return null;
      }

      await this.invalidateRoomMessagesCache(roomId);
      this.logger.debug('Media message asset replaced in Redis list', { messageId, roomId, assetId: mediaAsset.id, kind: mediaAsset.kind });
      return {
        room: updatedRoom,
        found: true,
        updatedMessage: {
          ...updatedMessage,
          content: updatedMessage.content || '',
          mimeType: savedAsset.mimeType as Message['mimeType'],
          mediaAsset: toMessageMediaAsset(savedAsset),
        },
      };
    } catch (error) {
      this.logger.error('Error replacing Redis media message asset', { error, messageId, roomId, assetId: asset.id });
      return null;
    }
  }

  async getMediaAsset(assetId: string): Promise<MediaAsset | null> {
    try {
      const rawAsset = await this.redisClient.hGet('media_assets', assetId);
      return rawAsset ? JSON.parse(rawAsset) : null;
    } catch (error) {
      this.logger.error('Error reading Redis media asset', { error, assetId });
      return null;
    }
  }

  async getMediaAssetByMessageId(messageId: string): Promise<MediaAsset | null> {
    try {
      const assetIds = await this.redisClient.hKeys('media_assets');
      for (const assetId of assetIds) {
        const asset = await this.getMediaAsset(assetId);
        if (asset?.messageId === messageId) {
          return asset;
        }
      }
      return null;
    } catch (error) {
      this.logger.error('Error reading Redis media asset by message id', { error, messageId });
      return null;
    }
  }

  async readMediaAssetsByRoom(roomId: string): Promise<MediaAsset[]> {
    try {
      const assetIds = await this.redisClient.sMembers(getRoomMediaAssetsKey(roomId));
      const assets = await Promise.all(assetIds.map(assetId => this.getMediaAsset(assetId)));
      return assets
        .filter((asset): asset is MediaAsset => !!asset)
        .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
    } catch (error) {
      this.logger.error('Error reading Redis media assets by room', { error, roomId });
      return [];
    }
  }

  async readMediaHistoryPageByRoom(roomId: string, options: MediaHistoryPageOptions = {}): Promise<MediaHistoryPage> {
    const limit = normalizeMediaHistoryPageLimit(options.limit);
    const kinds = new Set(options.kinds?.length ? options.kinds : ['image', 'video', 'audio']);
    const sinceTime = Date.parse(options.since || '');
    const cursor = options.after ?? options.before;
    const cursorTime = Date.parse(cursor?.createdAt || '');
    const newer = Boolean(options.after && Number.isFinite(cursorTime));
    const minScore = Number.isFinite(sinceTime) ? sinceTime : '-inf';
    const cursorScore = Number.isFinite(cursorTime) ? cursorTime : '+inf';
    const startScore = newer && Number.isFinite(sinceTime) ? Math.max(sinceTime, cursorTime) : cursorScore;
    const batchSize = Math.max(limit + 1, 40);
    const pageAssets: MediaAsset[] = [];
    let offset = 0;
    let hasMore = false;

    try {
      await this.ensureRoomMediaAssetTimeline(roomId);

      while (pageAssets.length <= limit) {
        const assetIds = await (this.redisClient as any).zRange(
          getRoomMediaAssetsTimelineKey(roomId),
          startScore,
          newer ? '+inf' : minScore,
          {
            BY: 'SCORE',
            REV: !newer,
            LIMIT: { offset, count: batchSize },
          }
        ) as Array<string | Buffer>;
        if (assetIds.length === 0) {
          break;
        }

        offset += assetIds.length;
        const assets = await Promise.all(assetIds.map(assetId => this.getMediaAsset(assetId.toString())));
        for (const asset of assets) {
          if (!asset || asset.roomId !== roomId || !kinds.has(asset.kind)) {
            continue;
          }

          if (Number.isFinite(sinceTime) && getMediaAssetTimelineScore(asset) < sinceTime) {
            continue;
          }

          if (cursor && Number.isFinite(cursorTime) && !isBeyondMediaHistoryCursor(asset, cursor, newer)) {
            continue;
          }

          pageAssets.push(asset);
          if (pageAssets.length > limit) {
            hasMore = true;
            break;
          }
        }

        if (assetIds.length < batchSize || hasMore) {
          break;
        }
      }

      const assets = pageAssets.slice(0, limit);
      return { assets: newer ? assets.reverse() : assets, hasMore };
    } catch (error) {
      this.logger.error('Error reading Redis media history page by room', { error, roomId, options });
      return { assets: [], hasMore: false };
    }
  }

  async deleteMediaAsset(assetId: string): Promise<void> {
    try {
      const asset = await this.getMediaAsset(assetId);
      await this.redisClient.hDel('media_assets', assetId);
      await this.redisClient.hDel(AUDIO_TRANSCRIPTIONS_KEY, assetId);
      if (asset) {
        await this.redisClient.sRem(getRoomMediaAssetsKey(asset.roomId), assetId);
        await (this.redisClient as any).zRem(getRoomMediaAssetsTimelineKey(asset.roomId), assetId);
      }
    } catch (error) {
      this.logger.error('Error deleting Redis media asset', { error, assetId });
    }
  }

  async savePendingMediaUpload(upload: PendingMediaUpload): Promise<void> {
    try {
      await this.redisClient.hSet(PENDING_MEDIA_UPLOADS_KEY, upload.assetId, JSON.stringify(upload));
      await (this.redisClient as any).zAdd(PENDING_MEDIA_UPLOADS_BY_EXPIRY_KEY, {
        score: Date.parse(upload.expiresAt),
        value: upload.assetId,
      });
    } catch (error) {
      this.logger.error('Error saving Redis pending media upload', { error, assetId: upload.assetId, roomId: upload.roomId });
      throw error;
    }
  }

  async getPendingMediaUpload(assetId: string): Promise<PendingMediaUpload | null> {
    try {
      const rawUpload = await this.redisClient.hGet(PENDING_MEDIA_UPLOADS_KEY, assetId);
      return rawUpload ? JSON.parse(rawUpload) as PendingMediaUpload : null;
    } catch (error) {
      this.logger.error('Error reading Redis pending media upload', { error, assetId });
      return null;
    }
  }

  async deletePendingMediaUpload(assetId: string): Promise<boolean> {
    try {
      const removed = await this.redisClient.hDel(PENDING_MEDIA_UPLOADS_KEY, assetId);
      await (this.redisClient as any).zRem(PENDING_MEDIA_UPLOADS_BY_EXPIRY_KEY, assetId);
      return Boolean(removed) && !(await this.redisClient.hExists('media_assets', assetId));
    } catch (error) {
      this.logger.error('Error deleting Redis pending media upload', { error, assetId });
      return false;
    }
  }

  async claimExpiredPendingMediaUploads(now: string, limit = 50): Promise<PendingMediaUpload[]> {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const nowScore = Date.parse(now);
    if (!Number.isFinite(nowScore)) {
      return [];
    }

    try {
      const assetIds = await (this.redisClient as any).zRange(
        PENDING_MEDIA_UPLOADS_BY_EXPIRY_KEY,
        '-inf',
        nowScore,
        {
          BY: 'SCORE',
          LIMIT: { offset: 0, count: safeLimit },
        }
      ) as Array<string | Buffer>;
      const ids = assetIds.map(assetId => assetId.toString());
      if (ids.length === 0) {
        return [];
      }

      const uploads = (await Promise.all(ids.map(assetId => this.getPendingMediaUpload(assetId))))
        .filter((upload): upload is PendingMediaUpload => !!upload);
      const claimed = await Promise.all(ids.map(assetId => this.deletePendingMediaUpload(assetId)));
      const discarded = new Set(ids.filter((_, index) => claimed[index]));
      return uploads.filter(upload => discarded.has(upload.assetId));
    } catch (error) {
      this.logger.error('Error claiming expired Redis pending media uploads', { error, now, limit: safeLimit });
      return [];
    }
  }

  async getAudioTranscription(assetId: string): Promise<AudioTranscriptionRecord | null> {
    try {
      const rawRecord = await this.redisClient.hGet(AUDIO_TRANSCRIPTIONS_KEY, assetId);
      return rawRecord ? JSON.parse(rawRecord) as AudioTranscriptionRecord : null;
    } catch (error) {
      this.logger.error('Error reading Redis audio transcription', { error, assetId });
      return null;
    }
  }

  async createAudioTranscription(record: AudioTranscriptionRecord): Promise<AudioTranscriptionRecord> {
    try {
      const existing = await this.getAudioTranscription(record.assetId);
      if (existing) {
        return existing;
      }

      await this.redisClient.hSet(AUDIO_TRANSCRIPTIONS_KEY, record.assetId, JSON.stringify(record));
      return record;
    } catch (error) {
      this.logger.error('Error creating Redis audio transcription', { error, assetId: record.assetId, roomId: record.roomId, messageId: record.messageId });
      throw error;
    }
  }

  async updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate): Promise<AudioTranscriptionRecord | null> {
    try {
      const existing = await this.getAudioTranscription(assetId);
      if (!existing) {
        return null;
      }

      const nextRecord: AudioTranscriptionRecord = {
        ...existing,
        updatedAt: updates.updatedAt || new Date().toISOString(),
      };
      if (updates.status !== undefined) nextRecord.status = updates.status;
      if (updates.transcript !== undefined) {
        if (updates.transcript === null) delete nextRecord.transcript;
        else nextRecord.transcript = updates.transcript;
      }
      if (updates.languageCode !== undefined) {
        if (updates.languageCode === null) delete nextRecord.languageCode;
        else nextRecord.languageCode = updates.languageCode;
      }
      if (updates.providerTranscriptId !== undefined) {
        if (updates.providerTranscriptId === null) delete nextRecord.providerTranscriptId;
        else nextRecord.providerTranscriptId = updates.providerTranscriptId;
      }
      if (updates.error !== undefined) {
        if (updates.error === null) delete nextRecord.error;
        else nextRecord.error = updates.error;
      }
      if (updates.completedAt !== undefined) {
        if (updates.completedAt === null) delete nextRecord.completedAt;
        else nextRecord.completedAt = updates.completedAt;
      }

      await this.redisClient.hSet(AUDIO_TRANSCRIPTIONS_KEY, assetId, JSON.stringify(nextRecord));
      return nextRecord;
    } catch (error) {
      this.logger.error('Error updating Redis audio transcription', { error, assetId, updates });
      throw error;
    }
  }

  getRoomAICostKey(roomId: string): string {
    return `room:${roomId}:ai_cost_total_usd`;
  }

  async readRoomAICost(roomId: string): Promise<RoomAICostTotal> {
    try {
      const total = await this.redisClient.get(this.getRoomAICostKey(roomId));
      const totalUsd = Number.parseFloat(total || '0');

      return {
        roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(totalUsd) ? totalUsd : 0,
      };
    } catch (error) {
      this.logger.error('Error reading room AI cost total', { error, roomId });
      return { roomId, currency: 'USD', totalUsd: 0 };
    }
  }

  async incrementRoomAICost(roomId: string, cost: AICost | null): Promise<RoomAICostTotal> {
    if (!cost || !Number.isFinite(cost.totalUsd) || cost.totalUsd <= 0) {
      return this.readRoomAICost(roomId);
    }

    try {
      const total = await this.redisClient.incrByFloat(this.getRoomAICostKey(roomId), cost.totalUsd);
      const totalUsd = typeof total === 'number' ? total : Number.parseFloat(String(total));
      return {
        roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(totalUsd) ? totalUsd : cost.totalUsd,
      };
    } catch (error) {
      this.logger.error('Error incrementing room AI cost total', { error, roomId, cost });
      return this.readRoomAICost(roomId);
    }
  }

  async settleRoomAIUsage(input: RoomAIUsageInput): Promise<RoomAIUsageSettlement> {
    if (!Number.isFinite(input.costUsd) || input.costUsd <= 0) {
      throw new Error('Room AI usage cost must be positive');
    }
    const serialized = JSON.stringify(input);
    const result = await (this.redisClient as any).eval(
      `local existing = redis.call('HGET', KEYS[1], ARGV[1])
      if existing then
        return {0, existing, redis.call('GET', KEYS[2]) or '0'}
      end
      redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
      local total = redis.call('INCRBYFLOAT', KEYS[2], ARGV[3])
      return {1, ARGV[2], total}`,
      {
        keys: [ROOM_AI_USAGE_EVENTS_KEY, this.getRoomAICostKey(input.roomId)],
        arguments: [input.id, serialized, String(input.costUsd)],
      },
    ) as [number | string, string, string];
    const existing = JSON.parse(String(result[1])) as RoomAIUsageInput;
    if (JSON.stringify(existing) !== serialized) {
      throw new Error('Room AI usage id is already bound to different usage');
    }
    const totalUsd = Number.parseFloat(String(result[2]));
    return {
      id: input.id,
      roomCostTotal: {
        roomId: input.roomId,
        currency: 'USD',
        totalUsd: Number.isFinite(totalUsd) ? totalUsd : input.costUsd,
      },
      duplicate: Number(result[0]) === 0,
    };
  }

  async createOutboxEvent(event: OutboxEventRecord): Promise<OutboxEventRecord | null> {
    try {
      await this.redisClient.hSet(OUTBOX_EVENTS_KEY, event.id, JSON.stringify(event));
      await (this.redisClient as any).zAdd(OUTBOX_EVENTS_BY_AVAILABLE_KEY, {
        score: Date.parse(event.availableAt) || Date.now(),
        value: event.id,
      });
      return event;
    } catch (error) {
      this.logger.error('Error creating Redis outbox event', { error, eventId: event.id, eventType: event.eventType });
      return null;
    }
  }

  async claimOutboxEvents(options: OutboxClaimOptions): Promise<OutboxEventRecord[]> {
    const nowIso = options.now || new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();
    const lockMs = Math.max(1000, options.lockMs || 60_000);
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit || 10)));
    const eventTypeSet = options.eventTypes && options.eventTypes.length > 0 ? new Set(options.eventTypes) : null;

    try {
      const candidateIds = await (this.redisClient as any).zRangeByScore(
        OUTBOX_EVENTS_BY_AVAILABLE_KEY,
        0,
        nowMs,
        { LIMIT: { offset: 0, count: limit * 3 } }
      ) as string[];
      const claimed: OutboxEventRecord[] = [];

      for (const eventId of candidateIds) {
        if (claimed.length >= limit) break;
        const raw = await this.redisClient.hGet(OUTBOX_EVENTS_KEY, eventId);
        if (!raw) {
          await (this.redisClient as any).zRem(OUTBOX_EVENTS_BY_AVAILABLE_KEY, eventId);
          continue;
        }

        const event = JSON.parse(raw) as OutboxEventRecord;
        if (eventTypeSet && !eventTypeSet.has(event.eventType)) {
          continue;
        }
        const lockedAtMs = Date.parse(event.lockedAt || '');
        const lockExpired = Number.isFinite(lockedAtMs) && lockedAtMs + lockMs < nowMs;
        if (event.status !== 'pending' && !(event.status === 'processing' && lockExpired)) {
          continue;
        }

        const next: OutboxEventRecord = {
          ...event,
          status: 'processing',
          attempts: (event.attempts || 0) + 1,
          lockedAt: nowIso,
          lockedBy: options.workerId,
          updatedAt: nowIso,
        };
        await this.redisClient.hSet(OUTBOX_EVENTS_KEY, eventId, JSON.stringify(next));
        claimed.push(next);
      }

      return claimed;
    } catch (error) {
      this.logger.error('Error claiming Redis outbox events', { error, options });
      return [];
    }
  }

  async renewOutboxEventLease(
    eventId: string,
    claim: OutboxClaimToken,
    now = new Date().toISOString(),
  ): Promise<boolean> {
    const raw = await this.redisClient.hGet(OUTBOX_EVENTS_KEY, eventId);
    if (!raw) return false;
    const event = JSON.parse(raw) as OutboxEventRecord;
    if (event.status !== 'processing' || event.lockedBy !== claim.workerId || event.attempts !== claim.attempt) {
      return false;
    }
    await this.redisClient.hSet(OUTBOX_EVENTS_KEY, eventId, JSON.stringify({
      ...event,
      lockedAt: now,
      updatedAt: now,
    }));
    return true;
  }

  async markOutboxEventProcessed(
    eventId: string,
    claim: OutboxClaimToken,
    processedAt = new Date().toISOString(),
  ): Promise<OutboxEventRecord | null> {
    try {
      const raw = await this.redisClient.hGet(OUTBOX_EVENTS_KEY, eventId);
      if (!raw) return null;
      const event = JSON.parse(raw) as OutboxEventRecord;
      if (event.status !== 'processing' || event.lockedBy !== claim.workerId || event.attempts !== claim.attempt) {
        return null;
      }
      const next: OutboxEventRecord = {
        ...event,
        status: 'processed',
        processedAt,
        updatedAt: processedAt,
      };
      delete next.lockedAt;
      delete next.lockedBy;
      delete next.lastError;
      await this.redisClient.hSet(OUTBOX_EVENTS_KEY, eventId, JSON.stringify(next));
      await (this.redisClient as any).zRem(OUTBOX_EVENTS_BY_AVAILABLE_KEY, eventId);
      return next;
    } catch (error) {
      this.logger.error('Error marking Redis outbox event processed', { error, eventId });
      return null;
    }
  }

  async markOutboxEventFailed(
    eventId: string,
    errorMessage: string,
    claim: OutboxClaimToken,
    options: OutboxFailOptions = {},
  ): Promise<OutboxEventRecord | null> {
    const now = options.now || new Date().toISOString();
    const retryDelayMs = Math.max(0, options.retryDelayMs || 30_000);
    const maxAttempts = Math.max(1, options.maxAttempts || 10);
    try {
      const raw = await this.redisClient.hGet(OUTBOX_EVENTS_KEY, eventId);
      if (!raw) return null;
      const event = JSON.parse(raw) as OutboxEventRecord;
      if (event.status !== 'processing' || event.lockedBy !== claim.workerId || event.attempts !== claim.attempt) {
        return null;
      }
      const terminal = (event.attempts || 0) >= maxAttempts;
      const availableAt = terminal ? event.availableAt : new Date((Date.parse(now) || Date.now()) + retryDelayMs).toISOString();
      const next: OutboxEventRecord = {
        ...event,
        status: terminal ? 'failed' : 'pending',
        availableAt,
        lastError: errorMessage,
        updatedAt: now,
      };
      delete next.lockedAt;
      delete next.lockedBy;
      await this.redisClient.hSet(OUTBOX_EVENTS_KEY, eventId, JSON.stringify(next));
      if (terminal) {
        await (this.redisClient as any).zRem(OUTBOX_EVENTS_BY_AVAILABLE_KEY, eventId);
      } else {
        await (this.redisClient as any).zAdd(OUTBOX_EVENTS_BY_AVAILABLE_KEY, {
          score: Date.parse(availableAt) || Date.now(),
          value: eventId,
        });
      }
      return next;
    } catch (error) {
      this.logger.error('Error marking Redis outbox event failed', { error, eventId, errorMessage });
      return null;
    }
  }

  async saveRoom(room: Room): Promise<Room | null> {
    try {
      const existingRoom = room.type === undefined ? await this.getRoomById(room.id) : null;
      const roomToSave = existingRoom
        ? {
          ...room,
          type: existingRoom.type,
          sandboxId: room.sandboxId ?? existingRoom.sandboxId,
          sandboxStatus: room.sandboxStatus ?? existingRoom.sandboxStatus,
          sandboxUpdatedAt: room.sandboxUpdatedAt ?? existingRoom.sandboxUpdatedAt,
          sandboxArtifactVersion: room.sandboxArtifactVersion ?? existingRoom.sandboxArtifactVersion,
          sandboxCodeAgentSourceRef: room.sandboxCodeAgentSourceRef ?? existingRoom.sandboxCodeAgentSourceRef,
          codeAgentSessionId: room.codeAgentSessionId ?? existingRoom.codeAgentSessionId,
          codeAgentStatus: room.codeAgentStatus ?? existingRoom.codeAgentStatus,
          codeAgentAccess: room.codeAgentAccess ?? existingRoom.codeAgentAccess,
          codeAgentMode: room.codeAgentMode ?? existingRoom.codeAgentMode,
          codeAgentBackend: room.codeAgentBackend ?? existingRoom.codeAgentBackend,
        }
        : room;
      const storedRoom = await this.writeRoomRecord(room.id, roomToSave);
      await this.redisClient.sAdd(`user:${roomToSave.creatorId}:rooms`, room.id);
      await this.addRoomMember(room.id, roomToSave.creatorId, 'owner', roomToSave.createdAt);
      this.logger.debug('Room saved to Redis', { roomId: room.id, creatorId: roomToSave.creatorId });
      return storedRoom;
    } catch (error) {
      this.logger.error('Error saving room to Redis', { error, roomId: room.id });
      return null;
    }
  }

  async addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = new Date().toISOString()): Promise<RoomMember | null> {
    try {
      const existing = await this.getRoomMember(roomId, clientId);
      const member: RoomMember = {
        roomId,
        clientId,
        role: existing?.role === 'owner' || role === 'owner' ? 'owner' : 'member',
        joinedAt: existing?.joinedAt || joinedAt,
      };
      await this.redisClient.hSet(getPersistentRoomMembersKey(roomId), clientId, JSON.stringify(member));
      return member;
    } catch (error) {
      this.logger.error('Error adding Redis room member', { error, roomId, clientId, role });
      return null;
    }
  }

  async removeRoomMember(roomId: string, clientId: string): Promise<boolean> {
    try {
      const existing = await this.getRoomMember(roomId, clientId);
      if (!existing || existing.role === 'owner') {
        return false;
      }

      const removed = await this.redisClient.hDel(getPersistentRoomMembersKey(roomId), clientId);
      await this.redisClient.sRem(`user:${clientId}:rooms`, roomId);
      return removed > 0;
    } catch (error) {
      this.logger.error('Error removing Redis room member', { error, roomId, clientId });
      return false;
    }
  }

  async getRoomMember(roomId: string, clientId: string): Promise<RoomMember | null> {
    try {
      const rawMember = await this.redisClient.hGet(getPersistentRoomMembersKey(roomId), clientId);
      return rawMember ? JSON.parse(rawMember) : null;
    } catch (error) {
      this.logger.error('Error reading Redis room member', { error, roomId, clientId });
      return null;
    }
  }

  async setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null): Promise<RoomMember | null> {
    try {
      const member = await this.getRoomMember(roomId, clientId);
      if (!member) return null;
      const updated: RoomMember = { ...member };
      if (nickname) updated.nickname = nickname;
      else delete updated.nickname;
      await this.redisClient.hSet(getPersistentRoomMembersKey(roomId), clientId, JSON.stringify(updated));
      return updated;
    } catch (error) {
      this.logger.error('Error updating Redis room member nickname', { error, roomId, clientId });
      return null;
    }
  }

  async isRoomMember(roomId: string, clientId: string): Promise<boolean> {
    return !!(await this.getRoomMember(roomId, clientId));
  }

  async readRoomMembers(roomId: string): Promise<RoomMember[]> {
    try {
      const memberIds = await this.redisClient.hKeys(getPersistentRoomMembersKey(roomId));
      const members = await Promise.all(memberIds.map(clientId => this.getRoomMember(roomId, clientId)));
      return members
        .filter((member): member is RoomMember => !!member)
        .sort((first, second) => Date.parse(first.joinedAt) - Date.parse(second.joinedAt));
    } catch (error) {
      this.logger.error('Error reading Redis room members', { error, roomId });
      return [];
    }
  }

  async savePushSubscription(subscription: SavePushSubscriptionInput): Promise<void> {
    const now = new Date().toISOString();
    try {
      const existingRaw = await this.redisClient.hGet(PUSH_SUBSCRIPTIONS_KEY, subscription.endpoint);
      const existing = existingRaw ? JSON.parse(existingRaw) as PushSubscriptionRecord : null;
      const record: PushSubscriptionRecord = {
        clientId: subscription.clientId,
        browserInstanceId: subscription.browserInstanceId,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        userAgent: subscription.userAgent,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      await this.redisClient.hSet(PUSH_SUBSCRIPTIONS_KEY, subscription.endpoint, JSON.stringify(record));
    } catch (error) {
      this.logger.error('Error saving Redis push subscription', { error, clientId: subscription.clientId });
    }
  }

  async deletePushSubscription(clientId: string, endpoint: string): Promise<boolean> {
    try {
      const existingRaw = await this.redisClient.hGet(PUSH_SUBSCRIPTIONS_KEY, endpoint);
      if (!existingRaw) {
        return false;
      }

      const existing = JSON.parse(existingRaw) as PushSubscriptionRecord;
      if (existing.clientId !== clientId) {
        return false;
      }

      const removed = await this.redisClient.hDel(PUSH_SUBSCRIPTIONS_KEY, endpoint);
      return removed > 0;
    } catch (error) {
      this.logger.error('Error deleting Redis push subscription', { error, clientId });
      return false;
    }
  }

  async readPushSubscriptionsByRoom(roomId: string): Promise<PushSubscriptionRecord[]> {
    try {
      const members = await this.readRoomMembers(roomId);
      if (members.length === 0) {
        return [];
      }

      const memberIds = new Set(members.map(member => member.clientId));
      const rawSubscriptions = await this.redisClient.hVals(PUSH_SUBSCRIPTIONS_KEY);
      const subscriptions: PushSubscriptionRecord[] = [];
      for (const raw of rawSubscriptions) {
        try {
          const subscription = JSON.parse(raw) as PushSubscriptionRecord;
          if (memberIds.has(subscription.clientId)) {
            subscriptions.push(subscription);
          }
        } catch {
          // Ignore corrupted subscription records.
        }
      }
      return subscriptions.sort((first, second) => Date.parse(second.updatedAt) - Date.parse(first.updatedAt));
    } catch (error) {
      this.logger.error('Error reading Redis room push subscriptions', { error, roomId });
      return [];
    }
  }

  async setRoomNotificationsMuted(roomId: string, clientId: string, muted: boolean): Promise<boolean> {
    try {
      if (!(await this.isRoomMember(roomId, clientId))) return false;
      if (muted) {
        await this.redisClient.sAdd(getRoomNotificationMutesKey(roomId), clientId);
      } else {
        await this.redisClient.sRem(getRoomNotificationMutesKey(roomId), clientId);
      }
      return true;
    } catch (error) {
      this.logger.error('Error updating Redis room notification preference', { error, roomId, clientId, muted });
      return false;
    }
  }

  async isRoomNotificationsMuted(roomId: string, clientId: string): Promise<boolean> {
    try {
      return (await this.redisClient.sIsMember(getRoomNotificationMutesKey(roomId), clientId)) === 1;
    } catch (error) {
      this.logger.error('Error reading Redis room notification preference', { error, roomId, clientId });
      return false;
    }
  }

  async readMutedNotificationClientIdsByRoom(roomId: string): Promise<string[]> {
    try {
      return await this.redisClient.sMembers(getRoomNotificationMutesKey(roomId));
    } catch (error) {
      this.logger.error('Error reading Redis room notification mutes', { error, roomId });
      return [];
    }
  }

  async getAccountByClientId(clientId: string): Promise<ClientAccount | null> {
    try {
      const accountId = await this.redisClient.hGet(CLIENT_ACCOUNT_LINKS_KEY, clientId);
      if (!accountId) {
        return null;
      }
      const rawAccount = await this.redisClient.hGet(CLIENT_ACCOUNTS_KEY, accountId);
      return rawAccount ? JSON.parse(rawAccount) as ClientAccount : null;
    } catch (error) {
      this.logger.error('Error reading Redis account by client ID', { error, clientId });
      throw error;
    }
  }

  async getAccountByGoogleSubject(providerSubject: string): Promise<ClientAccount | null> {
    try {
      const accountId = await this.redisClient.hGet(GOOGLE_ACCOUNT_SUBJECTS_KEY, providerSubject);
      if (!accountId) {
        return null;
      }
      const rawAccount = await this.redisClient.hGet(CLIENT_ACCOUNTS_KEY, accountId);
      return rawAccount ? JSON.parse(rawAccount) as ClientAccount : null;
    } catch (error) {
      this.logger.error('Error reading Redis account by Google subject', { error });
      throw error;
    }
  }

  async getAccountRoles(accountId: string): Promise<AccountRole[]> {
    try {
      return await this.redisClient.sIsMember(ACCOUNT_ADMIN_ROLES_KEY, accountId)
        ? ['admin']
        : [];
    } catch (error) {
      this.logger.error('Error reading Redis account roles', { error, accountId });
      throw error;
    }
  }

  async grantAccountRole(input: GrantAccountRoleInput): Promise<boolean | null> {
    try {
      if (!(await this.redisClient.hExists(CLIENT_ACCOUNTS_KEY, input.accountId))) {
        return null;
      }
      const inserted = await this.redisClient.sAdd(ACCOUNT_ADMIN_ROLES_KEY, input.accountId);
      if (inserted > 0) {
        await this.redisClient.hSet(ACCOUNT_ROLE_EVENTS_KEY, input.id, JSON.stringify({
          id: input.id,
          accountId: input.accountId,
          role: input.role,
          action: 'grant',
          grantedByAccountId: input.grantedByAccountId,
          metadata: input.metadata || {},
          createdAt: input.now || new Date().toISOString(),
        }));
      }
      return true;
    } catch (error) {
      this.logger.error('Error granting Redis account role', {
        error,
        accountId: input.accountId,
        role: input.role,
      });
      throw error;
    }
  }

  async createPasswordAccountForClient(input: CreatePasswordAccountInput): Promise<ClientAccount | null> {
    const existing = await this.getAccountByClientId(input.clientId);
    if (existing) return existing;
    const now = input.now || new Date().toISOString();
    const account: ClientAccount = {
      accountId: input.accountId,
      primaryClientId: input.clientId,
      provider: 'password',
      providerSubject: input.clientId,
      googleLinked: false,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    try {
      await Promise.all([
        this.redisClient.hSet(CLIENT_ACCOUNTS_KEY, input.accountId, JSON.stringify(account)),
        this.redisClient.hSet(CLIENT_ACCOUNT_LINKS_KEY, input.clientId, input.accountId),
      ]);
      return account;
    } catch (error) {
      this.logger.error('Error creating Redis password account', { error, clientId: input.clientId });
      return null;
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
    const account: ClientAccount = {
      accountId: input.accountId,
      primaryClientId: input.clientId,
      provider: 'password',
      providerSubject: input.clientId,
      googleLinked: false,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    const scheduling = resolveAssistantRunScheduling({
      accountId: input.accountId,
      tier: 'free',
      status: 'active',
      creditBalanceUsd: 0,
    });
    const entitlement: AccountEntitlement = {
      accountId: input.accountId,
      tier: 'free',
      status: 'active',
      effectiveTier: 'free',
      creditBalanceUsd: 0,
      lifetimeUsageUsd: 0,
      creditState: 'exhausted',
      queuePriority: scheduling.queuePriority,
      updatedAt: now,
    };
    const tokenRecord = JSON.stringify({
      ...input.authToken,
      lastUsedAt: input.authToken.createdAt,
    });

    try {
      const result = await (this.redisClient as any).eval(
        SET_PASSWORD_ACCOUNT_CREDENTIALS_SCRIPT,
        {
          keys: [
            CLIENT_ACCOUNTS_KEY,
            CLIENT_ACCOUNT_LINKS_KEY,
            CLIENT_PASSWORDS_KEY,
            CLIENT_AUTH_TOKENS_KEY,
            getClientAuthTokensKey(input.clientId),
            ACCOUNT_ENTITLEMENTS_KEY,
          ],
          arguments: [
            input.clientId,
            input.accountId,
            JSON.stringify(account),
            input.passwordHash,
            input.authToken.tokenHash,
            tokenRecord,
            now,
            JSON.stringify(entitlement),
          ],
        },
      ) as [number | string, string];
      const outcome = Number(result[0]);
      if (outcome === -1) {
        throw new Error('Password credential update targeted a different account');
      }
      if (outcome === -2) {
        throw new Error('Password credential update found a missing linked account');
      }
      return JSON.parse(String(result[1])) as ClientAccount;
    } catch (error) {
      this.logger.error('Error setting atomic Redis password account credentials', {
        error,
        clientId: input.clientId,
        accountId: input.accountId,
      });
      throw error;
    }
  }

  async createGoogleAccountForClient(input: CreateGoogleAccountInput): Promise<ClientAccount | null> {
    const now = input.now || new Date().toISOString();
    const account: ClientAccount = {
      accountId: input.accountId,
      primaryClientId: input.clientId,
      provider: 'google',
      providerSubject: input.providerSubject,
      googleLinked: true,
      emailVerified: Boolean(input.emailVerified),
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    if (input.email) account.email = input.email;
    if (input.displayName) account.displayName = input.displayName;
    if (input.avatarUrl) account.avatarUrl = input.avatarUrl;

    try {
      const [existingClientAccountId, existingGoogleAccountId] = await Promise.all([
        this.redisClient.hGet(CLIENT_ACCOUNT_LINKS_KEY, input.clientId),
        this.redisClient.hGet(GOOGLE_ACCOUNT_SUBJECTS_KEY, input.providerSubject),
      ]);
      if (existingGoogleAccountId) {
        return this.getAccountByGoogleSubject(input.providerSubject);
      }
      if (existingClientAccountId) {
        const existing = await this.getAccountByClientId(input.clientId);
        if (!existing || existing.googleLinked) return existing;
        const linked = {
          ...existing,
          ...account,
          accountId: existing.accountId,
          createdAt: existing.createdAt,
        };
        await Promise.all([
          this.redisClient.hSet(CLIENT_ACCOUNTS_KEY, existing.accountId, JSON.stringify(linked)),
          this.redisClient.hSet(GOOGLE_ACCOUNT_SUBJECTS_KEY, input.providerSubject, existing.accountId),
        ]);
        return linked;
      }

      await Promise.all([
        this.redisClient.hSet(CLIENT_ACCOUNTS_KEY, input.accountId, JSON.stringify(account)),
        this.redisClient.hSet(CLIENT_ACCOUNT_LINKS_KEY, input.clientId, input.accountId),
        this.redisClient.hSet(GOOGLE_ACCOUNT_SUBJECTS_KEY, input.providerSubject, input.accountId),
      ]);
      return account;
    } catch (error) {
      this.logger.error('Error creating Redis Google account', { error, clientId: input.clientId });
      throw error;
    }
  }

  async updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now = new Date().toISOString()): Promise<ClientAccount | null> {
    try {
      const rawAccount = await this.redisClient.hGet(CLIENT_ACCOUNTS_KEY, accountId);
      if (!rawAccount) {
        return null;
      }
      const account = JSON.parse(rawAccount) as ClientAccount;
      const nextAccount: ClientAccount = {
        ...account,
        provider: 'google',
        googleLinked: true,
        providerSubject: profile.providerSubject || account.providerSubject,
        email: profile.email || account.email,
        emailVerified: profile.emailVerified === undefined ? account.emailVerified : Boolean(profile.emailVerified),
        displayName: profile.displayName || account.displayName,
        avatarUrl: profile.avatarUrl || account.avatarUrl,
        updatedAt: now,
        lastLoginAt: now,
      };
      await Promise.all([
        this.redisClient.hSet(CLIENT_ACCOUNTS_KEY, accountId, JSON.stringify(nextAccount)),
        this.redisClient.hSet(GOOGLE_ACCOUNT_SUBJECTS_KEY, nextAccount.providerSubject, accountId),
      ]);
      return nextAccount;
    } catch (error) {
      this.logger.error('Error updating Redis Google account login', { error, accountId });
      throw error;
    }
  }

  async disconnectGoogleAccount(
    input: DisconnectGoogleAccountInput,
  ): Promise<DisconnectGoogleAccountResult> {
    try {
      const account = await this.getAccountByClientId(input.clientId);
      if (!account) return 'account_not_found';
      if (!account.googleLinked) return 'not_linked';
      if (!(await this.redisClient.hExists(CLIENT_PASSWORDS_KEY, input.clientId))) {
        return 'password_required';
      }

      const providerSubject = account.providerSubject;
      const now = input.now || new Date().toISOString();
      const nextAccount: ClientAccount = {
        ...account,
        provider: 'password',
        providerSubject: input.clientId,
        googleLinked: false,
        updatedAt: now,
      };
      delete nextAccount.email;
      delete nextAccount.emailVerified;
      delete nextAccount.displayName;
      delete nextAccount.avatarUrl;

      await Promise.all([
        this.redisClient.hSet(CLIENT_ACCOUNTS_KEY, account.accountId, JSON.stringify(nextAccount)),
        this.redisClient.hDel(GOOGLE_ACCOUNT_SUBJECTS_KEY, providerSubject),
        this.redisClient.hSet(ACCOUNT_IDENTITY_EVENTS_KEY, input.id, JSON.stringify({
          id: input.id,
          accountId: account.accountId,
          provider: 'google',
          action: 'disconnect',
          actorClientId: input.clientId,
          metadata: { source: 'account_settings' },
          createdAt: now,
        })),
      ]);
      return 'disconnected';
    } catch (error) {
      this.logger.error('Error disconnecting Redis Google account', {
        error,
        clientId: input.clientId,
      });
      throw error;
    }
  }

  async getAccountEntitlementByClientId(clientId: string, _now?: string): Promise<AccountEntitlement | null> {
    const account = await this.getAccountByClientId(clientId);
    if (!account) return null;
    const isAdmin = (await this.getAccountRoles(account.accountId)).includes('admin');
    const raw = await this.redisClient.hGet(ACCOUNT_ENTITLEMENTS_KEY, account.accountId);
    if (raw) {
      const entitlement = JSON.parse(raw) as AccountEntitlement;
      if (!isAdmin) return entitlement;
      return {
        ...entitlement,
        effectiveTier: 'priority',
        creditState: 'available',
        queuePriority: 1,
        creditUnlimited: true,
      };
    }
    const now = _now || new Date().toISOString();
    const monthStart = new Date(Date.UTC(
      new Date(now).getUTCFullYear(),
      new Date(now).getUTCMonth(),
      1,
    ));
    const monthEnd = new Date(Date.UTC(
      monthStart.getUTCFullYear(),
      monthStart.getUTCMonth() + 1,
      1,
    ));
    const creditBalanceUsd = isAdmin ? 0 : FREE_MONTHLY_CREDIT_USD;
    const scheduling = resolveAssistantRunScheduling({
      accountId: account.accountId,
      tier: 'free',
      status: 'active',
      creditBalanceUsd,
      creditUnlimited: isAdmin,
    });
    return {
      accountId: account.accountId,
      tier: 'free',
      status: 'active',
      effectiveTier: isAdmin ? 'priority' : 'free',
      creditBalanceUsd,
      lifetimeUsageUsd: 0,
      creditState: 'available',
      queuePriority: scheduling.queuePriority,
      creditUnlimited: isAdmin,
      monthlyCreditAllowanceUsd: isAdmin ? 0 : FREE_MONTHLY_CREDIT_USD,
      monthlyCreditRemainingUsd: isAdmin ? 0 : FREE_MONTHLY_CREDIT_USD,
      monthlyCreditPeriodStart: monthStart.toISOString().slice(0, 10),
      monthlyCreditPeriodEnd: monthEnd.toISOString().slice(0, 10),
      updatedAt: now,
    };
  }

  async updateAccountMembership(input: UpdateAccountMembershipInput): Promise<AccountEntitlement | null> {
    const rawAccount = await this.redisClient.hGet(CLIENT_ACCOUNTS_KEY, input.accountId);
    if (!rawAccount) return null;
    const existingRaw = await this.redisClient.hGet(ACCOUNT_ENTITLEMENTS_KEY, input.accountId);
    const existing = existingRaw ? JSON.parse(existingRaw) as AccountEntitlement : null;
    const creditBalanceUsd = existing?.creditBalanceUsd || 0;
    const scheduling = resolveAssistantRunScheduling({
      accountId: input.accountId,
      tier: input.tier,
      status: input.status,
      creditBalanceUsd,
      ...(input.priorityOverride !== undefined && input.priorityOverride !== null
        ? { priorityOverride: input.priorityOverride }
        : {}),
    });
    const entitlement: AccountEntitlement = {
      accountId: input.accountId,
      tier: input.tier,
      status: input.status,
      effectiveTier: resolveEffectiveMembershipTier(input.tier, input.status),
      creditBalanceUsd,
      lifetimeUsageUsd: existing?.lifetimeUsageUsd || 0,
      creditState: creditBalanceUsd > 0 ? 'available' : 'exhausted',
      queuePriority: scheduling.queuePriority,
      ...(input.priorityOverride !== undefined && input.priorityOverride !== null
        ? { priorityOverride: input.priorityOverride }
        : {}),
      ...(input.currentPeriodStart ? { currentPeriodStart: input.currentPeriodStart } : {}),
      ...(input.currentPeriodEnd ? { currentPeriodEnd: input.currentPeriodEnd } : {}),
      ...(input.externalProvider ? { externalProvider: input.externalProvider } : {}),
      updatedAt: input.now || new Date().toISOString(),
    };
    await this.redisClient.hSet(ACCOUNT_ENTITLEMENTS_KEY, input.accountId, JSON.stringify(entitlement));
    return entitlement;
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
      const result = await (this.redisClient as any).eval(
        APPLY_ACCOUNT_MEMBERSHIP_CHANGE_SCRIPT,
        {
          keys: [
            CLIENT_ACCOUNTS_KEY,
            ACCOUNT_ENTITLEMENTS_KEY,
            ACCOUNT_MEMBERSHIP_EVENTS_KEY,
          ],
          arguments: [
            input.idempotencyKey,
            input.accountId,
            requestFingerprint,
            JSON.stringify({
              id: input.id,
              tier: input.tier,
              status: input.status,
              priorityOverride: input.priorityOverride ?? null,
              currentPeriodStart: input.currentPeriodStart ?? null,
              currentPeriodEnd: input.currentPeriodEnd ?? null,
              externalProvider: input.externalProvider ?? null,
              creditGrantUsd: input.creditGrantUsd || 0,
              metadata: input.metadata || {},
            }),
            now,
          ],
        },
      ) as [number | string, string];
      const outcome = Number(result[0]);
      if (outcome === -1) return null;
      if (outcome === -2) {
        throw new Error('Membership idempotency key is already bound to a different change');
      }
      return JSON.parse(String(result[1])) as AccountEntitlement;
    } catch (error) {
      this.logger.error('Error applying atomic Redis account membership change', {
        error,
        accountId: input.accountId,
        idempotencyKey: input.idempotencyKey,
      });
      throw error;
    }
  }

  async grantAccountCredits(input: AccountCreditGrantInput): Promise<AccountEntitlement | null> {
    const account = JSON.parse(
      await this.redisClient.hGet(CLIENT_ACCOUNTS_KEY, input.accountId) || 'null',
    ) as ClientAccount | null;
    if (!account) return null;
    const existing = await this.getAccountEntitlementByClientId(account.primaryClientId);
    if (!existing) return null;
    const creditBalanceUsd = existing.creditBalanceUsd + input.amountUsd;
    const scheduling = resolveAssistantRunScheduling({
      accountId: existing.accountId,
      tier: existing.tier,
      status: existing.status,
      creditBalanceUsd,
      ...(existing.priorityOverride !== undefined
        ? { priorityOverride: existing.priorityOverride }
        : {}),
    });
    const entitlement: AccountEntitlement = {
      ...existing,
      creditBalanceUsd,
      creditState: 'available',
      queuePriority: scheduling.queuePriority,
      updatedAt: input.now || new Date().toISOString(),
    };
    await this.redisClient.hSet(ACCOUNT_ENTITLEMENTS_KEY, input.accountId, JSON.stringify(entitlement));
    return entitlement;
  }

  async settleAccountAIUsage(input: AccountAIUsageInput): Promise<AccountAIUsageSettlement | null> {
    if (!Number.isFinite(input.costUsd) || input.costUsd <= 0 || input.costUsd > 999_999_999) {
      throw new Error('Account AI usage cost must be a positive bounded USD value');
    }
    const account = await this.getAccountByClientId(input.clientId);
    if (!account) return null;
    const now = input.now || new Date().toISOString();
    const result = await (this.redisClient as any).eval(SETTLE_ACCOUNT_AI_USAGE_SCRIPT, {
      keys: [ACCOUNT_AI_USAGE_KEY, ACCOUNT_ENTITLEMENTS_KEY],
      arguments: [
        input.id,
        account.accountId,
        JSON.stringify({
          id: input.id,
          clientId: input.clientId,
          source: input.source,
          costUsd: input.costUsd,
          provider: input.provider,
          modelId: input.modelId,
          roomId: input.roomId,
          turnId: input.turnId,
          messageId: input.messageId,
          createdAt: now,
        }),
        now,
      ],
    }) as [number | string, string, string];
    const outcome = Number(result[0]);
    if (outcome === -1) {
      throw new Error(`Account ${account.accountId} has no entitlement`);
    }
    const usage = JSON.parse(String(result[1])) as {
      accountId: string;
      source: AccountAIUsageInput['source'];
      costUsd: number;
      creditAppliedUsd: number;
      membershipTier: AccountAIUsageSettlement['membershipTier'];
      provider: string;
      modelId: string;
    };
    if (
      usage.accountId !== account.accountId
      || usage.source !== input.source
      || usage.provider !== input.provider
      || usage.modelId !== input.modelId
      || Math.abs(usage.costUsd - input.costUsd) >= 0.0000000005
    ) {
      throw new Error('Account AI usage id is already bound to different usage');
    }
    const entitlement = JSON.parse(String(result[2])) as AccountEntitlement;
    return {
      accountId: account.accountId,
      membershipTier: usage.membershipTier,
      costUsd: usage.costUsd,
      creditAppliedUsd: usage.creditAppliedUsd,
      creditBalanceUsd: entitlement.creditBalanceUsd,
      duplicate: outcome === 0,
    };
  }

  async setClientPasswordHash(clientId: string, passwordHash: string): Promise<void> {
    try {
      await this.redisClient.hSet(CLIENT_PASSWORDS_KEY, clientId, passwordHash);
    } catch (error) {
      this.logger.error('Error setting Redis client password hash', { error, clientId });
      throw error;
    }
  }

  async getClientPasswordHash(clientId: string): Promise<string | null> {
    try {
      return await this.redisClient.hGet(CLIENT_PASSWORDS_KEY, clientId) || null;
    } catch (error) {
      this.logger.error('Error reading Redis client password hash', { error, clientId });
      throw error;
    }
  }

  async saveClientAuthToken(token: ClientAuthTokenRecord): Promise<void> {
    try {
      const record = JSON.stringify({
        clientId: token.clientId,
        tokenHash: token.tokenHash,
        accountId: token.accountId,
        authMethod: token.authMethod,
        createdAt: token.createdAt,
        expiresAt: token.expiresAt,
        lastUsedAt: token.createdAt,
      });
      await Promise.all([
        this.redisClient.hSet(CLIENT_AUTH_TOKENS_KEY, token.tokenHash, record),
        this.redisClient.sAdd(getClientAuthTokensKey(token.clientId), token.tokenHash),
      ]);
    } catch (error) {
      this.logger.error('Error saving Redis client auth token', { error, clientId: token.clientId });
      throw error;
    }
  }

  async isClientAuthTokenValid(clientId: string, tokenHash: string): Promise<boolean> {
    try {
      const rawToken = await this.redisClient.hGet(CLIENT_AUTH_TOKENS_KEY, tokenHash);
      if (!rawToken) {
        return false;
      }

      const token = JSON.parse(rawToken) as { clientId?: string; createdAt?: string; expiresAt?: string };
      if (token.clientId !== clientId) {
        return false;
      }
      if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) {
        await this.redisClient.hDel(CLIENT_AUTH_TOKENS_KEY, tokenHash);
        await this.redisClient.sRem(getClientAuthTokensKey(clientId), tokenHash);
        return false;
      }

      await this.redisClient.hSet(CLIENT_AUTH_TOKENS_KEY, tokenHash, JSON.stringify({
        ...token,
        tokenHash,
        lastUsedAt: new Date().toISOString(),
      }));
      return true;
    } catch (error) {
      this.logger.error('Error checking Redis client auth token', { error, clientId });
      throw error;
    }
  }

  async deleteClientAuthToken(clientId: string, tokenHash: string): Promise<boolean> {
    try {
      const rawToken = await this.redisClient.hGet(CLIENT_AUTH_TOKENS_KEY, tokenHash);
      if (!rawToken) {
        return false;
      }

      const token = JSON.parse(rawToken) as { clientId?: string };
      if (token.clientId !== clientId) {
        return false;
      }

      const [removed] = await Promise.all([
        this.redisClient.hDel(CLIENT_AUTH_TOKENS_KEY, tokenHash),
        this.redisClient.sRem(getClientAuthTokensKey(clientId), tokenHash),
      ]);
      return removed > 0;
    } catch (error) {
      this.logger.error('Error deleting Redis client auth token', { error, clientId });
      throw error;
    }
  }

  async deleteClientAuthTokens(clientId: string): Promise<void> {
    try {
      const tokenHashes = await this.redisClient.sMembers(getClientAuthTokensKey(clientId));
      if (tokenHashes.length > 0) {
        await this.redisClient.hDel(CLIENT_AUTH_TOKENS_KEY, tokenHashes);
      }
      await this.redisClient.del(getClientAuthTokensKey(clientId));
    } catch (error) {
      this.logger.error('Error deleting Redis client auth tokens', { error, clientId });
      throw error;
    }
  }

  async readRoomPasswordHash(roomId: string): Promise<string | null> {
    try {
      return await this.redisClient.get(getRoomPasswordHashKey(roomId));
    } catch (error) {
      this.logger.error('Error reading Redis room password hash', { error, roomId });
      return null;
    }
  }

  async updateRoomSettings(roomId: string, updates: RoomSettingsUpdate): Promise<Room | null> {
    try {
      const passwordMode = Object.prototype.hasOwnProperty.call(updates, 'passwordHash')
        ? updates.passwordHash
          ? 'set'
          : 'clear'
        : 'keep';
      const postingScheduleMode = Object.prototype.hasOwnProperty.call(updates, 'postingSchedule')
        ? updates.postingSchedule
          ? 'set'
          : 'clear'
        : 'keep';
      const codeAgentAccessMode = Object.prototype.hasOwnProperty.call(updates, 'codeAgentAccess')
        ? updates.codeAgentAccess
          ? 'set'
          : 'clear'
        : 'keep';
      const codeAgentModeMode = Object.prototype.hasOwnProperty.call(updates, 'codeAgentMode')
        ? updates.codeAgentMode
          ? 'set'
          : 'clear'
        : 'keep';
      const codeAgentBackendMode = Object.prototype.hasOwnProperty.call(updates, 'codeAgentBackend')
        ? updates.codeAgentBackend
          ? 'set'
          : 'clear'
        : 'keep';
      const result = await (this.redisClient as any).eval(UPDATE_ROOM_SETTINGS_SCRIPT, {
        keys: ['rooms', getRoomPasswordHashKey(roomId)],
        arguments: [
          roomId,
          new Date().toISOString(),
          passwordMode,
          updates.passwordHash || '',
          postingScheduleMode,
          updates.postingSchedule ? JSON.stringify(updates.postingSchedule) : '',
          codeAgentAccessMode,
          updates.codeAgentAccess || '',
          codeAgentModeMode,
          updates.codeAgentMode || '',
          codeAgentBackendMode,
          updates.codeAgentBackend || '',
        ],
      });

      if (typeof result !== 'string' || !result) {
        return null;
      }

      return JSON.parse(result) as Room;
    } catch (error) {
      this.logger.error('Error updating Redis room settings', { error, roomId });
      return null;
    }
  }

  async updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = new Date().toISOString()): Promise<RoomMember | null> {
    try {
      const room = await this.getRoomById(roomId);
      if (!room) {
        return null;
      }

      const existing = await this.getRoomMember(roomId, clientId);
      const member: RoomMember = {
        roomId,
        clientId,
        role,
        joinedAt: existing?.joinedAt || joinedAt,
      };
      await this.redisClient.hSet(getPersistentRoomMembersKey(roomId), clientId, JSON.stringify(member));
      return member;
    } catch (error) {
      this.logger.error('Error updating Redis room member role', { error, roomId, clientId, role });
      return null;
    }
  }

  async transferRoomOwnership(
    roomId: string,
    newOwnerClientId: string,
    previousOwnerRole: Exclude<RoomMemberRole, 'owner'> = 'admin',
  ): Promise<Room | null> {
    try {
      const room = await this.getRoomById(roomId);
      if (!room) {
        return null;
      }

      const previousOwnerId = room.creatorId;
      const members = await this.readRoomMembers(roomId);
      await Promise.all(members.map(member => {
        if (member.role !== 'owner' || member.clientId === newOwnerClientId) {
          return Promise.resolve();
        }
        return this.updateRoomMemberRole(roomId, member.clientId, previousOwnerRole, member.joinedAt);
      }));
      await this.updateRoomMemberRole(roomId, newOwnerClientId, 'owner');

      const [storedRoom] = await Promise.all([
        this.writeRoomRecord(roomId, { ...room, creatorId: newOwnerClientId }),
        this.redisClient.sRem(`user:${previousOwnerId}:rooms`, roomId),
        this.redisClient.sAdd(`user:${newOwnerClientId}:rooms`, roomId),
      ]);
      return storedRoom;
    } catch (error) {
      this.logger.error('Error transferring Redis room ownership', { error, roomId, newOwnerClientId });
      return null;
    }
  }

  async readRoomsByUser(clientId: string): Promise<Room[]> {
    try {
      const userRoomsKey = `user:${clientId}:rooms`;
      const roomIds = await this.redisClient.sMembers(userRoomsKey);
      if (roomIds.length === 0) {
        this.logger.debug('Rooms read by user from Redis', { clientId, count: 0 });
        return [];
      }

      const roomEntries = await Promise.all(
        roomIds.map(async roomId => ({ roomId, roomJson: await this.redisClient.hGet('rooms', roomId) }))
      );
      const staleRoomIds: string[] = [];
      const rooms: Room[] = [];

      for (const { roomId, roomJson } of roomEntries) {
        if (!roomJson) {
          staleRoomIds.push(roomId);
          continue;
        }

        try {
          const room = JSON.parse(roomJson) as Room;
          if (room.creatorId === clientId) {
            rooms.push(room);
          } else {
            staleRoomIds.push(roomId);
          }
        } catch {
          staleRoomIds.push(roomId);
        }
      }

      await Promise.all(staleRoomIds.map(roomId => this.redisClient.sRem(userRoomsKey, roomId)));
      this.logger.debug('Rooms read by user from Redis', { clientId, count: rooms.length, staleCount: staleRoomIds.length });
      return rooms
        .sort((first: Room, second: Room) => getRoomActivityTime(second) - getRoomActivityTime(first));
    } catch (error) {
      this.logger.error('Error reading rooms for user from Redis', { error, clientId });
      return [];
    }
  }

  async saveRoomForUser(roomId: string, clientId: string, savedAt = new Date().toISOString()): Promise<Room | null> {
    try {
      const room = await this.getRoomById(roomId);
      if (!room) {
        return null;
      }

      await this.redisClient.hSet(getSavedRoomsKey(clientId), roomId, savedAt);
      await this.redisClient.sAdd(getRoomSavedByKey(roomId), clientId);
      return room;
    } catch (error) {
      this.logger.error('Error saving Redis room for user', { error, roomId, clientId });
      return null;
    }
  }

  async removeSavedRoomForUser(roomId: string, clientId: string): Promise<boolean> {
    try {
      const removed = await this.redisClient.hDel(getSavedRoomsKey(clientId), roomId);
      await this.redisClient.sRem(getRoomSavedByKey(roomId), clientId);
      return removed > 0;
    } catch (error) {
      this.logger.error('Error removing Redis saved room for user', { error, roomId, clientId });
      return false;
    }
  }

  async readRoomSaverClientIds(roomId: string): Promise<string[]> {
    return this.redisClient.sMembers(getRoomSavedByKey(roomId));
  }

  async readSavedRoomsByUser(clientId: string): Promise<Room[]> {
    try {
      const savedRoomIds = await this.redisClient.hKeys(getSavedRoomsKey(clientId));
      const savedRooms = await Promise.all(savedRoomIds.map(async roomId => {
        const [savedAt, roomJson] = await Promise.all([
          this.redisClient.hGet(getSavedRoomsKey(clientId), roomId),
          this.redisClient.hGet('rooms', roomId),
        ]);

        return roomJson
          ? { room: JSON.parse(roomJson) as Room, savedAt: savedAt || '' }
          : null;
      }));

      return savedRooms
        .filter((item): item is { room: Room; savedAt: string } => !!item)
        .sort((first, second) => {
          const savedTimeDelta = Date.parse(second.savedAt) - Date.parse(first.savedAt);
          return savedTimeDelta || getRoomActivityTime(second.room) - getRoomActivityTime(first.room);
        })
        .map(item => item.room);
    } catch (error) {
      this.logger.error('Error reading Redis saved rooms for user', { error, clientId });
      return [];
    }
  }

  // Redis durable migration helpers still stamp metadata consistently even
  // though production persistence now lives exclusively in PostgreSQL.
  private async writeRoomRecord(roomId: string, room: Room): Promise<Room> {
    const stamped = stampRoomRecord(room);
    const result = await (this.redisClient as any).eval(WRITE_ROOM_RECORD_SCRIPT, {
      keys: ['rooms'],
      arguments: [roomId, JSON.stringify(stamped)],
    });
    if (typeof result === 'string' && result) {
      return JSON.parse(result) as Room;
    }
    return stamped;
  }

  async getRoomById(roomId: string): Promise<Room | null> {
    try {
      const roomStr = await this.redisClient.hGet('rooms', roomId);
      this.logger.debug('Room read by ID from Redis', { roomId, found: !!roomStr });
      return roomStr ? JSON.parse(roomStr) : null;
    } catch (error) {
      this.logger.error('Error reading room by id from Redis', { error, roomId });
      return null;
    }
  }

  async updateRoomName(roomId: string, creatorId: string, name: string): Promise<Room | null> {
    try {
      const result = await (this.redisClient as any).eval(UPDATE_ROOM_NAME_SCRIPT, {
        keys: ['rooms'],
        arguments: [roomId, creatorId, name, new Date().toISOString()],
      });
      if (!Array.isArray(result) || Number(result[0]) === 0) {
        this.logger.warn('Cannot rename missing Redis room', { roomId, creatorId });
        return null;
      }

      if (Number(result[0]) === 2) {
        this.logger.warn('Cannot rename Redis room for non-creator', { roomId, creatorId, roomCreatorId: result[1] });
        return null;
      }

      const updatedRoom = parseScriptRoom(result, 1);
      if (!updatedRoom) {
        return null;
      }
      this.logger.debug('Room renamed in Redis', { roomId, creatorId });
      return updatedRoom;
    } catch (error) {
      this.logger.error('Error renaming room in Redis', { error, roomId, creatorId });
      return null;
    }
  }

  async updateRoomLastActivity(roomId: string, lastActivityAt?: string): Promise<Room | null> {
    try {
      const room = await this.getRoomById(roomId);
      if (!room) {
        this.logger.warn('Cannot update last activity for missing room', { roomId });
        return null;
      }

      return await this.writeRoomRecord(roomId, {
        ...room,
        lastActivityAt: lastActivityAt || room.createdAt,
      });
    } catch (error) {
      this.logger.error('Error updating room last activity', { error, roomId, lastActivityAt });
      return null;
    }
  }

  async updateRoomMemberCount(roomId: string, clientId: string, socketId: string, isJoining: boolean): Promise<number> {
    try {
      const roomMembersKey = `room:${roomId}:members`;
      const clientSocketsKey = `room:${roomId}:member_sockets:${clientId}`;
      const result = await (this.redisClient as any).eval(UPDATE_ROOM_MEMBER_COUNT_SCRIPT, {
        keys: [roomMembersKey, clientSocketsKey],
        arguments: [clientId, socketId, isJoining ? '1' : '0'],
      });
      return Number(result) || 0;
    } catch (error) {
      this.logger.error('Error updating room member count', { error, roomId, clientId, socketId, isJoining });
      return 0;
    }
  }

  async getRoomMemberCount(roomId: string): Promise<number> {
    try {
      return await this.redisClient.sCard(`room:${roomId}:members`);
    } catch (error) {
      this.logger.error('Error getting room member count', { error, roomId });
      return 0;
    }
  }

  async getRoomOnlineMemberIds(roomId: string): Promise<string[]> {
    try {
      return await this.redisClient.sMembers(`room:${roomId}:members`);
    } catch (error) {
      this.logger.error('Error getting room online member ids', { error, roomId });
      return [];
    }
  }

  async updateRoomBrowserPresence(roomId: string, browserInstanceId: string, socketId: string, isJoining: boolean): Promise<void> {
    try {
      await (this.redisClient as any).eval(UPDATE_ROOM_MEMBER_COUNT_SCRIPT, {
        keys: [getRoomActiveBrowserInstancesKey(roomId), getRoomBrowserInstanceSocketsKey(roomId, browserInstanceId)],
        arguments: [browserInstanceId, socketId, isJoining ? '1' : '0'],
      });
    } catch (error) {
      this.logger.error('Error updating room browser presence', { error, roomId, browserInstanceId, socketId, isJoining });
    }
  }

  async getRoomActiveBrowserInstanceIds(roomId: string): Promise<string[]> {
    try {
      return await this.redisClient.sMembers(getRoomActiveBrowserInstancesKey(roomId));
    } catch (error) {
      this.logger.error('Error getting room active browser instance ids', { error, roomId });
      return [];
    }
  }

  // Self-joined presence + nicknames, used when Redis is the only store.
  async getRoomOnlineMembers(roomId: string): Promise<RoomOnlineMember[]> {
    const clientIds = await this.getRoomOnlineMemberIds(roomId);
    const [members, nicknames] = await Promise.all([
      this.readRoomMembers(roomId),
      this.getClientNicknames(clientIds),
    ]);
    const roomNicknames = new Map(members.map(member => [member.clientId, member.nickname]));
    return clientIds.map((clientId) => ({ clientId, nickname: roomNicknames.get(clientId) || nicknames[clientId] }));
  }

  async setClientNickname(clientId: string, nickname: string): Promise<void> {
    try {
      await this.redisClient.hSet(CLIENT_NICKNAMES_KEY, clientId, nickname);
    } catch (error) {
      this.logger.error('Error setting client nickname', { error, clientId });
    }
  }

  async getClientNicknames(clientIds: string[]): Promise<Record<string, string>> {
    if (clientIds.length === 0) {
      return {};
    }
    try {
      const nicknames: Record<string, string> = {};
      await Promise.all(clientIds.map(async (clientId) => {
        const nickname = await this.redisClient.hGet(CLIENT_NICKNAMES_KEY, clientId);
        if (nickname) {
          nicknames[clientId] = nickname;
        }
      }));
      return nicknames;
    } catch (error) {
      this.logger.error('Error getting client nicknames', { error });
      return {};
    }
  }

  async clearRealtimeRoomMembers(): Promise<void> {
    try {
      const patterns = ['room:*:members', 'room:*:member_sockets:*', 'room:*:active_browser_instances', 'room:*:browser_instance_sockets:*'];
      const pendingKeys: string[] = [];
      let deletedKeyCount = 0;
      const scanIterator = (this.redisClient as any).scanIterator;

      if (typeof scanIterator === 'function') {
        for (const pattern of patterns) {
          for await (const keyOrKeys of scanIterator.call(this.redisClient, {
            MATCH: pattern,
            COUNT: 100,
          })) {
            if (Array.isArray(keyOrKeys)) {
              pendingKeys.push(...keyOrKeys.map(String));
            } else {
              pendingKeys.push(String(keyOrKeys));
            }

            if (pendingKeys.length >= 100) {
              const keysToDelete = pendingKeys.splice(0);
              deletedKeyCount += keysToDelete.length;
              await this.redisClient.del(keysToDelete);
            }
          }
        }
      } else if (typeof (this.redisClient as any).keys === 'function') {
        this.logger.warn('Redis scanIterator unavailable; falling back to KEYS for realtime room member cleanup');
        for (const pattern of patterns) {
          const keys = await (this.redisClient as any).keys(pattern);
          if (Array.isArray(keys)) {
            pendingKeys.push(...keys.map(String));
          }
        }
      } else {
        this.logger.error('Cannot clear realtime room members because Redis client supports neither scanIterator nor keys');
        return;
      }

      if (pendingKeys.length > 0) {
        deletedKeyCount += pendingKeys.length;
        await this.redisClient.del(pendingKeys);
      }
      this.logger.info('Realtime room member state cleared', { keyCount: deletedKeyCount });
    } catch (error) {
      this.logger.error('Error clearing realtime room member state', { error });
    }
  }

  async heartbeatRealtimeInstance(instanceId: string, ttlMs: number): Promise<{ reacquired: boolean }> {
    const result = await (this.redisClient as any).eval(HEARTBEAT_REALTIME_INSTANCE_SCRIPT, {
      keys: [REALTIME_INSTANCES_KEY, getRealtimeInstanceHeartbeatKey(instanceId)],
      arguments: [instanceId, String(ttlMs)],
    });
    return { reacquired: Number(result) === 1 };
  }

  async cleanupExpiredRealtimeInstances(activeInstanceId: string): Promise<number> {
    const instanceIds = await this.redisClient.sMembers(REALTIME_INSTANCES_KEY);
    let cleanedSockets = 0;
    for (const instanceId of instanceIds) {
      if (instanceId === activeInstanceId) continue;
      const cleaned = await (this.redisClient as any).eval(CLEANUP_EXPIRED_REALTIME_INSTANCE_SCRIPT, {
        keys: [
          REALTIME_INSTANCES_KEY,
          getRealtimeInstanceHeartbeatKey(instanceId),
          getRealtimeInstanceSocketsKey(instanceId),
          SOCKET_INSTANCES_KEY,
          'socket:clients',
          'socket:browser_instances',
          'socket:rooms',
        ],
        arguments: [instanceId],
      });
      cleanedSockets += Number(cleaned) || 0;
    }
    if (cleanedSockets > 0) {
      this.logger.info('Cleaned expired realtime instance presence', { activeInstanceId, cleanedSockets });
    }
    return cleanedSockets;
  }

  async storeClientSession(socketId: string, userId: string, browserInstanceId?: string): Promise<void> {
    try {
      const previousInstanceId = await this.redisClient.hGet(SOCKET_INSTANCES_KEY, socketId);
      if (previousInstanceId && previousInstanceId !== this.realtimeInstanceId) {
        await this.redisClient.sRem(getRealtimeInstanceSocketsKey(previousInstanceId), socketId);
      }
      await this.redisClient.hSet('socket:clients', socketId, userId);
      await this.redisClient.hSet(SOCKET_INSTANCES_KEY, socketId, this.realtimeInstanceId);
      await this.redisClient.sAdd(getRealtimeInstanceSocketsKey(this.realtimeInstanceId), socketId);
      if (browserInstanceId) {
        await this.redisClient.hSet('socket:browser_instances', socketId, browserInstanceId);
      } else {
        await this.redisClient.hDel('socket:browser_instances', socketId);
      }
    } catch (error) {
      this.logger.error('Error storing client session', { error, socketId, userId, browserInstanceId });
    }
  }

  async getClientId(socketId: string): Promise<string | null> {
    try {
      const clientId = await this.redisClient.hGet('socket:clients', socketId);
      return clientId || null;
    } catch (error) {
      this.logger.error('Error getting client ID', { error, socketId });
      throw error;
    }
  }

  async getClientIds(socketIds: string[]): Promise<Map<string, string>> {
    const entries = await Promise.all(socketIds.map(async socketId => (
      [socketId, await this.redisClient.hGet('socket:clients', socketId)] as const
    )));
    return new Map(entries.filter((entry): entry is readonly [string, string] => Boolean(entry[1])));
  }

  async getBrowserInstanceId(socketId: string): Promise<string | null> {
    try {
      const browserInstanceId = await this.redisClient.hGet('socket:browser_instances', socketId);
      return browserInstanceId || null;
    } catch (error) {
      this.logger.error('Error getting browser instance ID', { error, socketId });
      return null;
    }
  }

  async removeClientSession(socketId: string): Promise<void> {
    try {
      const instanceId = await this.redisClient.hGet(SOCKET_INSTANCES_KEY, socketId);
      await Promise.all([
        this.redisClient.hDel('socket:clients', socketId),
        this.redisClient.hDel('socket:browser_instances', socketId),
        this.redisClient.hDel(SOCKET_INSTANCES_KEY, socketId),
        ...(instanceId ? [this.redisClient.sRem(getRealtimeInstanceSocketsKey(instanceId), socketId)] : []),
      ]);
    } catch (error) {
      this.logger.error('Error removing client session', { error, socketId });
    }
  }

  async storeUserRooms(socketId: string, roomIds: string[]): Promise<void> {
    try {
      if (roomIds.length > 0) {
        await this.redisClient.hSet('socket:rooms', socketId, JSON.stringify(roomIds));
      } else {
        await this.redisClient.hDel('socket:rooms', socketId);
      }
    } catch (error) {
      this.logger.error('Error storing user rooms', { error, socketId, roomIds });
    }
  }

  async getUserRooms(socketId: string): Promise<string[]> {
    try {
      const roomsJson = await this.redisClient.hGet('socket:rooms', socketId);
      return roomsJson ? JSON.parse(roomsJson) : [];
    } catch (error) {
      this.logger.error('Error getting user rooms', { error, socketId });
      return [];
    }
  }

  async deleteRoom(roomId: string, creatorId: string): Promise<boolean> {
    let members: RoomMember[];
    let activeBrowserInstanceIds: string[];
    let mediaAssets: MediaAsset[];
    let savedByClientIds: string[];
    try {
      [members, activeBrowserInstanceIds, mediaAssets, savedByClientIds] = await Promise.all([
        this.readRoomMembers(roomId),
        this.getRoomActiveBrowserInstanceIds(roomId),
        this.readMediaAssetsByRoom(roomId),
        this.readRoomSaverClientIds(roomId),
      ]);
      const deleted = await (this.redisClient as any).eval(DELETE_ROOM_RECORD_SCRIPT, {
        keys: ['rooms'],
        arguments: [roomId, creatorId],
      });
      if (Number(deleted) !== 1) {
        return false;
      }
    } catch (error) {
      this.logger.error('Error committing Redis room deletion', { error, roomId, creatorId });
      return false;
    }

    try {
      await Promise.all([
        this.redisClient.del(`room:${roomId}:messages`),
        this.redisClient.del(getRoomAgentTurnsKey(roomId)),
        this.redisClient.del(getCodeAgentRoomLeaseKey(roomId)),
        this.redisClient.del(getCodeAgentRoomLeaseFenceKey(roomId)),
        this.redisClient.sRem(ROOM_AGENT_TURN_ROOMS_KEY, roomId),
        this.redisClient.del(getRoomClientMessageIdsKey(roomId)),
        this.redisClient.del(this.getRoomMessagesCacheKey(roomId)),
        this.redisClient.del(this.getRoomAICostKey(roomId)),
        this.redisClient.del(getRoomPasswordHashKey(roomId)),
        this.redisClient.del(`room:${roomId}:members`),
        this.redisClient.del(getRoomActiveBrowserInstancesKey(roomId)),
        this.redisClient.del(getPersistentRoomMembersKey(roomId)),
        this.redisClient.del(getRoomMediaAssetsKey(roomId)),
        this.redisClient.del(getRoomMediaAssetsTimelineKey(roomId)),
        ...members.map(member => this.redisClient.del(`room:${roomId}:member_sockets:${member.clientId}`)),
        ...activeBrowserInstanceIds.map(browserInstanceId => this.redisClient.del(getRoomBrowserInstanceSocketsKey(roomId, browserInstanceId))),
        ...mediaAssets.map(asset => this.redisClient.hDel('media_assets', asset.id)),
        ...mediaAssets.map(asset => this.redisClient.hDel(AUDIO_TRANSCRIPTIONS_KEY, asset.id)),
        ...members.map(member => this.redisClient.sRem(`user:${member.clientId}:rooms`, roomId)),
        ...savedByClientIds.map(clientId => this.redisClient.hDel(getSavedRoomsKey(clientId), roomId)),
        this.redisClient.del(getRoomSavedByKey(roomId)),
        this.redisClient.sRem(`user:${creatorId}:rooms`, roomId),
      ]);
      this.logger.debug('Room deleted from Redis', { roomId, creatorId });
    } catch (error) {
      this.logger.error('Redis room metadata cleanup failed after the room record was deleted', { error, roomId, creatorId });
    }
    return true;
  }

  async countRooms(): Promise<number> {
    try {
      return await this.redisClient.hLen('rooms');
    } catch (error) {
      this.logger.error('Error counting Redis rooms', { error });
      return 0;
    }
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
      const roomJson = await this.redisClient.hGet('rooms', roomId);
      if (!roomJson) {
        return null;
      }

      const room = JSON.parse(roomJson) as Room;
      const currentStatus = room.sandboxStatus || 'none';
      if (!expectedStatuses.includes(currentStatus)) {
        return null;
      }
      if (expectedSandboxId !== undefined && (room.sandboxId || '') !== expectedSandboxId) {
        return null;
      }

      return await this.writeRoomRecord(roomId, {
        ...room,
        sandboxStatus: nextStatus,
        sandboxUpdatedAt: updatedAt,
      });
    } catch (error) {
      this.logger.error('Error comparing and setting Redis room sandbox status', {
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
      const updatedAt = new Date().toISOString();
      const result = await (this.redisClient as any).eval(REPLACE_ROOM_SANDBOX_SCRIPT, {
        keys: ['rooms'],
        arguments: [
          roomId,
          expectedSandboxId,
          next.sandboxId,
          next.sandboxStatus,
          next.sandboxUpdatedAt,
          next.sandboxArtifactVersion || '',
          next.sandboxCodeAgentSourceRef || '',
          updatedAt,
        ],
      });
      return typeof result === 'string' && result ? JSON.parse(result) as Room : null;
    } catch (error) {
      this.logger.error('Error replacing Redis room sandbox', { error, roomId, expectedSandboxId, nextSandboxId: next.sandboxId });
      return null;
    }
  }

  async findInterruptedCodeAgentRooms(): Promise<Room[]> {
    try {
      const roomValues = await this.redisClient.hVals('rooms');
      return roomValues
        .map(value => {
          try {
            return JSON.parse(value) as Room;
          } catch {
            return null;
          }
        })
        .filter((room): room is Room => Boolean(
          room
          && room.type === 'codeAgent'
          && (room.sandboxStatus === 'creating' || room.codeAgentStatus === 'running')
        ));
    } catch (error) {
      this.logger.error('Error finding interrupted Redis code-agent rooms', { error });
      return [];
    }
  }

  async findDanglingToolCalls(): Promise<Message[]> {
    try {
      const roomIds = await this.redisClient.hKeys('rooms');
      const dangling: Message[] = [];

      for (const roomId of roomIds) {
        const rawMessages = await this.redisClient.lRange(`room:${roomId}:messages`, 0, -1);
        const messages = rawMessages.flatMap(rawMessage => {
          try {
            return [JSON.parse(rawMessage) as Message];
          } catch {
            return [];
          }
        });
        const fulfilledCallIds = new Set(
          messages
            .filter(message => message.messageType === 'tool_result' && message.toolCallId)
            .map(message => message.toolCallId!)
        );
        dangling.push(
          ...messages.filter(message => (
            message.messageType === 'tool_call'
            && Boolean(message.toolCallId)
            && !fulfilledCallIds.has(message.toolCallId!)
          ))
        );
      }

      return dangling.sort((first, second) => Date.parse(first.timestamp) - Date.parse(second.timestamp));
    } catch (error) {
      this.logger.error('Error finding dangling Redis tool calls', { error });
      return [];
    }
  }

  async resetAllDataForTests(): Promise<void> {
    try {
      await this.redisClient.flushDb();
    } catch (error) {
      this.logger.error('Error resetting Redis test data', { error });
    }
  }

  async failInterruptedStreamingMessages(content: string, options: InterruptedStreamingMessageRecoveryOptions = {}): Promise<number> {
    try {
      const roomIds = await this.redisClient.hKeys('rooms');
      let updatedCount = 0;

      for (const roomId of roomIds) {
        const rawMessages = await this.redisClient.lRange(`room:${roomId}:messages`, 0, -1);
        const messages = rawMessages.map(rawMessage => JSON.parse(rawMessage) as Message);
        let changed = false;
        let changedCount = 0;
        const updatedMessages = messages.map(message => {
          if (message.status !== 'streaming') {
            return message;
          }
          if (options.aiStreamOwnerId && getAIStreamOwnerId(message) !== options.aiStreamOwnerId) {
            return message;
          }
          changed = true;
          changedCount++;
          return {
            ...message,
            status: 'error' as const,
            content,
            updatedAt: new Date().toISOString(),
            isError: true,
          };
        });

        if (changed) {
          const result = await (this.redisClient as any).eval(REPLACE_MESSAGE_LIST_ONLY_SCRIPT, {
            keys: ['rooms', `room:${roomId}:messages`, getRoomClientMessageIdsKey(roomId)],
            arguments: [
              roomId,
              ...updatedMessages.map(message => JSON.stringify(message)),
            ],
          });
          const roomExists = Array.isArray(result) ? Number(result[0]) === 1 : false;
          if (roomExists) {
            updatedCount += changedCount;
            await this.invalidateRoomMessagesCache(roomId);
          }
        }
      }

      if (updatedCount > 0) {
        this.logger.warn('Marked interrupted Redis streaming messages as error', { count: updatedCount, aiStreamOwnerId: options.aiStreamOwnerId });
      }
      return updatedCount;
    } catch (error) {
      this.logger.error('Error marking interrupted Redis streaming messages', { error });
      return 0;
    }
  }

  private async attachMediaAssets(roomId: string, messages: Message[]): Promise<Message[]> {
    if (!messages.some(message => message.messageType === 'media')) {
      return messages;
    }

    const assets = await this.readMediaAssetsByRoom(roomId);
    if (assets.length === 0) {
      return messages;
    }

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
        mimeType: asset.mimeType as Message['mimeType'],
        mediaAsset: toMessageMediaAsset(asset),
      };
    });
  }
}
