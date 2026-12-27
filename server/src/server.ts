import {SearchService} from './services/personalSearch';
import {registerPersonalSearchContextRoutes} from './routes/personalSearchContextRoutes';
import {createJevAdapter} from './services/personalChoices/adapter';
import {personalChoicesConfig} from './services/personalChoices/config';
import {JevService} from './services/personalChoices/service';
import {registerPersonalChoiceContextRoutes} from './routes/personalChoiceContextRoutes';
import {registerPersonalAgentComputerContextRoutes} from './routes/personalAgentComputerContextRoutes';
import {PersonalAgentComputerService} from './services/personalAgentComputer';
import {ComputerService} from './services/personalComputer/computer';
import {Store as PersonalComputerStore} from './services/personalComputer/store';
import {personalComputerConfig} from './services/personalComputer/config';
import { registerPersonalAgentGoogleContextRoutes } from './routes/personalAgentGoogleContextRoutes';
import { PersonalAgentGoogleService } from './services/personalAgentGoogle';
import { PersonalAgentGoogleAuth } from './services/personalAgentGoogleAuth';
import { PersonalAgentTaskService } from './services/personalAgentTasks';
import { registerPersonalAgentTaskContextRoutes } from './routes/personalAgentTaskContextRoutes';
import { PERSONAL_FILES_API_PATH, PersonalAgentFileService } from './services/personalAgentFiles';
import { registerPersonalAgentFileContextRoutes } from './routes/personalAgentFileContextRoutes';
import { registerPersonalAgentTrackingContextRoutes } from './routes/personalAgentTrackingContextRoutes';
import { PersonalAgentTrackingService } from './services/personalAgentTracking';
import { PersonalAgentNotificationService } from './services/personalAgentNotifications';
import { PersonalAgentChatTitleService } from './services/personalAgentChatTitles';
import { PersonalAgentIdeaService } from './services/personalAgentIdeas';
import { registerPersonalAgentIdeaContextRoutes } from './routes/personalAgentIdeaContextRoutes';
import { E2EPersonalBrowserSandbox } from './scripts/e2ePersonalBrowserSandbox';
import { PersonalAgentBrowserService } from './services/personalAgentBrowser';
import { registerPersonalAgentBrowserContextRoutes } from './routes/personalAgentBrowserContextRoutes';
import { PERSONAL_RESULT_API_PATH, PersonalAgentResultService } from './services/personalAgentResults';
import { registerPersonalAgentResultContextRoutes } from './routes/personalAgentResultContextRoutes';
// 导入日志类
import { Logger, httpLogger } from './logger';

import { randomUUID } from 'node:crypto';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { createClient, RedisClientType } from 'redis';
import dotenv from 'dotenv';
import { RedisStore } from './repositories/redisStore';
import { createPostgresPool } from './repositories/postgresPool';
import { PostgresPool, PostgresStore } from './repositories/postgresStore';
import { CompositeRoomStore, RoomAIUsageSettlement } from './repositories/store';
import { AI_ROLE_GENERATOR_MODEL_ID, calculateAICost, normalizeUsage, createAIModelRegistry, DEFAULT_AI_MODEL_ID } from './services/aiModels';
import { registerClientAssets } from './routes/clientAssets';
import { registerApiRoutes } from './routes/apiRoutes';
import { registerCodeWorkspaceAssetRoutes } from './routes/codeWorkspaceAssetRoutes';
import { registerPublishedStaticSiteRoutes } from './routes/publishedStaticSiteRoutes';
import { registerCodeAgentRoomContextRoutes } from './routes/codeAgentRoomContextRoutes';
import { cancelPersonalAgentGoal } from './services/personalAgentGoals';
import { registerPersonalAgentGoalContextRoutes } from './routes/personalAgentGoalContextRoutes';
import { registerPersonalAgentContextRoutes } from './routes/personalAgentContextRoutes';
import { PersonalAgentScheduler } from './services/personalAgentScheduler';
import { notifyPersonalAgentUpdate } from './services/pushNotifications';
import { registerCodeAgentCodexAuthRoutes } from './routes/codeAgentCodexAuthRoutes';
import { loadStickerCatalog } from './stickers/catalog';
import { registerSocketHandlers } from './socket/registerSocketHandlers';
import { createAIClients } from './services/aiClients';
import { createAIRoleDraftGenerator } from './services/aiRoleGenerator';
import { resolveAIStreamOwnerId } from './services/aiStreamRecovery';
import { createMediaObjectStorageFromEnv } from './services/mediaObjectStorage';
import { createAssemblyAIAudioTranscriptionRunner } from './services/audioTranscription';
import { resolveCorsOrigin } from './services/corsConfig';
import {
  createAssistantRunQueue,
  createQueueRedisConnection,
  readAssistantRunQueueHealth,
  resolveQueueRedisUrl,
} from './services/assistantRunQueue';
import { AssistantRunQueueReconciler } from './services/assistantRunQueueReconciler';
import { TaskDispatchRelay } from './services/taskDispatchRelay';
import { subscribeToAssistantRunEvents } from './services/assistantRunEvents';
import { createCodeAgentAccessControl } from './services/codeAgentAccessControl';
import { createCodeAgentRunner } from './services/codeAgentRunner';
import {
  CodeAgentSandboxLifecycleService,
  DEFAULT_ARTIFACT_MIGRATION_MAX_ARCHIVE_BYTES,
  DEFAULT_ARTIFACT_MIGRATION_TIMEOUT_MS,
} from './services/codeAgentSandboxLifecycle';
import {
  CodeAgentSessionService,
  DEFAULT_CODE_AGENT_TURN_DEADLINE_SAFETY_MS,
  resolveCodeAgentTurnTimeoutMs,
} from './services/codeAgentSessionService';
import { E2BCodeAgentSandboxService, E2BSandboxDriver } from './services/e2bCodeAgentSandboxService';
import { createE2BSdkDriver } from './services/e2bSdkDriver';
import { CODE_AGENT_RUNNER_SCHEMA_VERSION, CodeAgentRunnerEvent } from './services/codeAgentRunnerProtocol';
import { createCodeWorkspaceAssetAccessFromEnv } from './services/codeWorkspaceAssetAccess';
import {
  DEFAULT_CODE_AGENT_E2B_KILL_TIMEOUT_MS,
  DEFAULT_CODE_AGENT_RUNNER_PYTHONPATH,
  DEFAULT_CODE_AGENT_WORKSPACE_ROOT,
  resolveCodeAgentRuntimeConfig,
} from './services/codeAgentRuntimeConfig';
import {
  CodeAgentModelGateway,
  DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH,
  DEFAULT_CODE_AGENT_MODEL_GATEWAY_BODY_LIMIT,
  RedisCodeAgentModelGatewayTokenStateStore,
  registerCodeAgentModelGatewayRoutes,
} from './services/codeAgentModelGateway';
import { FakeCodeAgentRunnerClient } from './services/fakeCodeAgentRunner';
import { FakeCodeAgentSandboxService } from './services/fakeCodeAgentSandboxService';
import { CodeAgentDaemonProcessRegistry } from './services/codeAgentDaemonRegistry';
import { JsonlCodeAgentDaemonRunnerClient } from './services/jsonlCodeAgentDaemonRunner';
import { JsonlCodeAgentRunnerClient } from './services/jsonlCodeAgentRunner';
import {
  CODE_AGENT_STATIC_PUBLISH_API_PATH,
  createPublishedStaticSiteServiceFromEnv,
} from './services/publishedStaticSite';
import { NoopObservabilityEventRecorder, PostgresObservabilityEventRecorder } from './services/observabilityEvents';
import { createCodeAgentRoomContextServiceFromEnv } from './services/codeAgentRoomContext';
import { CodexAuthCipher, CodexConnectionService } from './services/codexConnection';
import { requireSafeE2EDatabaseUrl, requireSafeE2EQueueRedisUrl, requireSafeE2ERedisUrl } from './services/e2eSafety';
import { resolveCodexConnectionConfig } from './services/codexConnectionConfig';
import { CodexCliDeviceAuthDriver } from './services/codexCliDeviceAuthDriver';
import { assertCodexBackendStartupGate, resolveCodexCliRunnerConfig } from './services/codexCliRunnerConfig';
import { CodexDeviceAuthSessionManager } from './services/codexDeviceAuthSession';
import { PostgresCodexConnectionStore, RedisCodexConnectionStore } from './services/codexConnectionStore';
import { GitHubConnectionService, GitHubTokenCipher } from './services/githubConnection';
import { resolveGitHubConnectionConfig } from './services/githubConnectionConfig';
import { PostgresGitHubConnectionStore, RedisGitHubConnectionStore } from './services/githubConnectionStore';
import { emitRoomEventLocally, emitRoomSyncRequiredLocally, RoomEventBroadcaster } from './services/roomEventBroadcaster';
import { resolveAssistantRunScheduling } from './services/accountEntitlements';
import {
  RedisProviderAdmissionController,
  resolveProviderAdmissionLimits,
} from './services/providerAdmission';
import { RoomEventNotifier } from './services/roomEventNotifier';
import { resolveRuntimeInstanceId } from './services/runtimeInstance';
import { AITerminalPersistReconciler } from './services/aiTerminalPersistReconciler';
import { enforceRoomEventAuthorizationBarrier } from './services/roomEventAuthorizationBarrier';
import { AccountAIUsageSettlementQueue } from './services/accountAIUsageSettlementQueue';
import { RoomAIUsageSettlementQueue } from './services/roomAIUsageSettlementQueue';
import { availableCodeAgentBackends } from './services/codeAgentBackends';

dotenv.config();

// 创建各模块的日志记录器
const serverLogger = new Logger('Server');
const redisLogger = new Logger('Redis');
const postgresLogger = new Logger('PostgreSQL');
const socketLogger = new Logger('SocketIO');
const routeLogger = new Logger('Routes');
const openaiLogger = new Logger('OpenAI');
const assistantRunLogger = new Logger('AssistantRunQueue');
const codeAgentLogger = new Logger('CodeAgent');
const codexLogger = new Logger('Codex');
const mediaStorageLogger = new Logger('MediaStorage');
const staticPublishLogger = new Logger('StaticPublish');
const mediaObjectStorage = createMediaObjectStorageFromEnv(mediaStorageLogger);
const publishedStaticSiteService = createPublishedStaticSiteServiceFromEnv({
  mediaObjectStorage,
  logger: staticPublishLogger,
});
const codeWorkspaceAssetAccess = createCodeWorkspaceAssetAccessFromEnv();
const runtimeInstanceId = resolveRuntimeInstanceId();
const aiStreamOwnerId = resolveAIStreamOwnerId(process.env, runtimeInstanceId);

const aiModelRegistry = createAIModelRegistry({
  defaultModelId: process.env.AI_MODEL || process.env.OPENROUTER_MODEL || DEFAULT_AI_MODEL_ID,
  logger: openaiLogger,
});
const { normalizeAIModel, getAIModelResponse } = aiModelRegistry;
const { getAIClientForModel } = createAIClients(process.env);
const generateAIRoleDraft = createAIRoleDraftGenerator({
  model: normalizeAIModel(AI_ROLE_GENERATOR_MODEL_ID),
  getAIClientForModel,
  onUsage: async (clientId, reportedUsage) => {
    const model = normalizeAIModel(AI_ROLE_GENERATOR_MODEL_ID);
    const usage = normalizeUsage(reportedUsage, [], '');
    const cost = calculateAICost(model, usage, (reportedUsage as { cost?: number } | null)?.cost);
    if (cost) await store.settleAccountAIUsage({
      id: randomUUID(), clientId, source: 'ai_role_draft', costUsd: cost.totalUsd,
      provider: model.provider, modelId: model.id,
    });
  },
});

const resolveClientDistPath = () => {
  const candidates = [
    path.join(__dirname, '../../../client-heroui/dist'),
    path.join(__dirname, '../../client-heroui/dist'),
  ];

  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0];
};
const clientDistPath = resolveClientDistPath();
const corsOrigin = resolveCorsOrigin();

// 初始化 Express 应用
const app = express();
app.use(cors({
  origin: corsOrigin,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  credentials: true,
}));
console.log(`process.env.CLIENT_URL: ${process.env.CLIENT_URL}`);
console.log(`process.env.CLIENT_URLS: ${process.env.CLIENT_URLS}`);
const defaultJsonParser = express.json();
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.path === DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH || req.path.startsWith(`${DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH}/`)) {
    next();
    return;
  }
  if (req.path === CODE_AGENT_STATIC_PUBLISH_API_PATH || req.path.startsWith(`${CODE_AGENT_STATIC_PUBLISH_API_PATH}/`)) {
    next();
    return;
  }
  if (req.path === PERSONAL_RESULT_API_PATH || req.path === PERSONAL_FILES_API_PATH) { next(); return; }
  defaultJsonParser(req, res, next);
});

// 添加HTTP请求日志中间件
app.use(httpLogger);

// 提供前端构建后的静态文件服务
registerClientAssets(app, clientDistPath);

// 创建 HTTP 服务器
const server = http.createServer(app);

// 从环境变量获取 Redis URL
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

// 初始化 Redis 客户端
const redisClient: RedisClientType = createClient({
  url: REDIS_URL
});
const redisStore = new RedisStore(redisClient, redisLogger, undefined, undefined, runtimeInstanceId);

const PERSISTENCE_STORE = (process.env.PERSISTENCE_STORE || 'postgres').toLowerCase();
if (PERSISTENCE_STORE !== 'postgres') {
  throw new Error('Room event sync requires PERSISTENCE_STORE=postgres; Redis is realtime/cache only');
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('PostgreSQL persistence requires DATABASE_URL');
}
const activePersistenceStore = 'postgres';
const postgresPool: PostgresPool = createPostgresPool(databaseUrl, postgresLogger);
const postgresStore = new PostgresStore(postgresPool, postgresLogger, mediaObjectStorage);
const store = new CompositeRoomStore(postgresStore, redisStore, redisStore);
const accountAIUsageSettlementQueue = new AccountAIUsageSettlementQueue(
  redisClient,
  input => store.settleAccountAIUsage(input),
  codeAgentLogger,
);
let broadcastRoomAIUsageSettlement: (settlement: RoomAIUsageSettlement) => void = () => undefined;
const roomAIUsageSettlementQueue = new RoomAIUsageSettlementQueue(
  redisClient,
  input => store.settleRoomAIUsage(input),
  codeAgentLogger,
  settlement => broadcastRoomAIUsageSettlement(settlement),
);

const parsePositiveIntegerEnv = (name: string, fallback: number) => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const codexConnectionConfig = resolveCodexConnectionConfig(process.env);
const githubConnectionConfig = resolveGitHubConnectionConfig(process.env);
const codexCliRunnerConfig = resolveCodexCliRunnerConfig(process.env);
let codexConnectionService: CodexConnectionService | undefined;
let codexDeviceAuthSessions: CodexDeviceAuthSessionManager | undefined;
if (codexConnectionConfig.enabled) {
  const codexConnectionStore = postgresPool
    ? new PostgresCodexConnectionStore(postgresPool)
    : new RedisCodexConnectionStore(redisClient);
  codexConnectionService = new CodexConnectionService(
    codexConnectionStore,
    new CodexAuthCipher(codexConnectionConfig.authEncryptionKey, 'v1'),
    new CodexCliDeviceAuthDriver({
      cliBin: codexConnectionConfig.cliBin,
      loginTimeoutMs: codexConnectionConfig.authLoginTimeoutMs,
      scriptBin: codexConnectionConfig.authScriptBin,
    }),
    {
      authRefreshLockTtlMs: codexConnectionConfig.authRefreshLockTtlMs,
      authRefreshWaitMs: codexConnectionConfig.authRefreshWaitMs,
      refreshTokenUrl: codexConnectionConfig.refreshTokenUrl,
      oauthClientId: codexConnectionConfig.oauthClientId,
    }
  );
  codexDeviceAuthSessions = new CodexDeviceAuthSessionManager(codexConnectionService, {
    deviceCodeTimeoutMs: parsePositiveIntegerEnv('CODEX_DEVICE_CODE_TIMEOUT_MS', 30_000),
    onBackgroundError: (error, clientId) => {
      codexLogger.warn('Codex device auth background task failed', {
        error: error instanceof Error ? error.message : String(error),
        clientId,
      });
    },
  });
}

let githubConnectionService: GitHubConnectionService | undefined;
if (githubConnectionConfig.enabled) {
  const githubConnectionStore = postgresPool
    ? new PostgresGitHubConnectionStore(postgresPool)
    : new RedisGitHubConnectionStore(redisClient);
  githubConnectionService = new GitHubConnectionService(
    githubConnectionStore,
    new GitHubTokenCipher(githubConnectionConfig.authEncryptionKey, 'v1')
  );
}

const codeAgentRuntimeConfig = resolveCodeAgentRuntimeConfig(process.env);
const codeAgentRoomContextService = createCodeAgentRoomContextServiceFromEnv(store);
assertCodexBackendStartupGate({
  codeAgentRuntimeConfig,
  codexCliRunnerConfig,
  codexConnectionConfig,
  hasCodexConnectionService: Boolean(codexConnectionService),
});
const observabilityRecorder = postgresPool
  ? new PostgresObservabilityEventRecorder(postgresPool, new Logger('Observability'))
  : new NoopObservabilityEventRecorder();
const codeAgentAccess = createCodeAgentAccessControl({
  enabled: codeAgentRuntimeConfig.enabled,
  allowedClientIds: codeAgentRuntimeConfig.allowedClientIds,
});
const codeAgentProviderAdmissionConnection = codeAgentRuntimeConfig.modelGateway
  ? createQueueRedisConnection(resolveQueueRedisUrl(), 'producer')
  : undefined;
codeAgentProviderAdmissionConnection?.on('error', error => {
  codeAgentLogger.error('Code Agent provider admission Redis error', { error });
});
const codeAgentProviderAdmission = codeAgentProviderAdmissionConnection
  ? new RedisProviderAdmissionController(
      codeAgentProviderAdmissionConnection,
      resolveProviderAdmissionLimits(),
      codeAgentLogger,
    )
  : undefined;
const codeAgentModelGateway = codeAgentRuntimeConfig.modelGateway
  ? new CodeAgentModelGateway({
    publicBaseUrl: codeAgentRuntimeConfig.modelGateway.publicBaseUrl,
    tokenSecret: codeAgentRuntimeConfig.modelGateway.tokenSecret,
    tokenTtlSeconds: codeAgentRuntimeConfig.modelGateway.tokenTtlSeconds,
    maxRequestsPerTurn: codeAgentRuntimeConfig.modelGateway.maxRequestsPerTurn,
    turnBudgetUsd: codeAgentRuntimeConfig.modelGateway.turnBudgetUsd,
    providerApiKeys: {
      anthropic: process.env.ANTHROPIC_API_KEY,
      deepseek: process.env.DEEPSEEK_API_KEY,
      openai: process.env.OPENAI_API_KEY,
      openrouter: process.env.OPENROUTER_API_KEY,
    },
    providerBaseUrls: {
      anthropic: process.env.ANTHROPIC_BASE_URL,
      deepseek: process.env.DEEPSEEK_BASE_URL,
      openai: process.env.OPENAI_BASE_URL,
      openrouter: process.env.OPENROUTER_BASE_URL,
    },
    stateStore: new RedisCodeAgentModelGatewayTokenStateStore(redisClient),
    logger: codeAgentLogger,
    observability: observabilityRecorder,
    providerAdmission: codeAgentProviderAdmission,
    getAccountEntitlement: clientId => store.getAccountEntitlementByClientId(clientId),
    resolveAccountScheduling: async clientId => {
      const entitlement = await store.getAccountEntitlementByClientId(clientId);
      return resolveAssistantRunScheduling(entitlement ? {
        accountId: entitlement.accountId,
        tier: entitlement.tier,
        status: entitlement.status,
        creditBalanceUsd: entitlement.creditBalanceUsd,
        creditUnlimited: entitlement.creditUnlimited,
        ...(entitlement.priorityOverride !== undefined
          ? { priorityOverride: entitlement.priorityOverride }
          : {}),
      } : null);
    },
    settleAccountAIUsage: input => accountAIUsageSettlementQueue.settle(input),
    settleRoomAIUsage: input => roomAIUsageSettlementQueue.settle(input),
    isTurnActive: async (roomId, turnId) => {
      const [turns, hasLease] = await Promise.all([
        store.readRoomAgentTurns?.(roomId, [turnId]) || Promise.resolve([]),
        store.hasActiveCodeAgentRoomLease?.(roomId, new Date().toISOString(), turnId) || Promise.resolve(false),
      ]);
      return turns[0]?.status === 'running' && hasLease;
    },
  })
  : undefined;
const codexBackendEnabled = codexCliRunnerConfig.enabled && Boolean(codexConnectionService);
const acpBackendEnabled = Boolean(
  codeAgentModelGateway || (
    codeAgentRuntimeConfig.runnerEnv.CODE_AGENT_MODEL_PROXY_URL &&
    codeAgentRuntimeConfig.runnerEnv.CODE_AGENT_MODEL_PROXY_TOKEN
  )
);
const codeAgentAvailableBackends = availableCodeAgentBackends({
  codexEnabled: codexBackendEnabled,
  acpEnabled: acpBackendEnabled,
  artifactVersion: codeAgentRuntimeConfig.artifactVersion,
  developmentArtifact: codeAgentRuntimeConfig.artifactMode === 'development',
});

redisClient.on('error', (err: Error) => {
  redisLogger.error('Redis connection error', { error: err.message, stack: err.stack });
});

// 创建 Redis 适配器所需的客户端
const pubClient = createClient({ url: REDIS_URL });
const subClient = pubClient.duplicate();
const assistantRunEventSubClient = pubClient.duplicate();
let socketAdapterInstalled = false;

// 监听 Redis 客户端错误
pubClient.on('error', (err: Error) => {
  redisLogger.error('Redis Pub Client Error:', { error: err.message, stack: err.stack });
});

subClient.on('error', (err: Error) => {
  redisLogger.error('Redis Sub Client Error:', { error: err.message, stack: err.stack });
});

assistantRunEventSubClient.on('error', (err: Error) => {
  redisLogger.error('Assistant run transient subscriber error', { error: err.message, stack: err.stack });
});

// 初始化 Socket.IO 服务器（暂不设置适配器，等待 Redis 连接后再设置）
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  maxHttpBufferSize: parsePositiveIntegerEnv('SOCKET_MAX_HTTP_BUFFER_SIZE', 25 * 1024 * 1024),
  pingTimeout: 60000, // 60秒超时
  pingInterval: 25000 // 25秒ping一次
});
broadcastRoomAIUsageSettlement = settlement => {
  io.to(settlement.roomCostTotal.roomId).emit('ai_cost_total', settlement.roomCostTotal);
};
const aiTerminalPersistReconciler = new AITerminalPersistReconciler(store, openaiLogger, {
  onPersisted: message => {
    io.local.to(message.roomId).emit('room_sync_required', { reason: 'ai_terminal_reconciled' });
  },
});
const authorizeLocalRoomPayload = async (roomId: string) => {
  const localSocketIds = await io.local.in(roomId).allSockets();
  return enforceRoomEventAuthorizationBarrier({
    roomId,
    socketIds: Array.from(localSocketIds),
    getLocalSocket: socketId => io.sockets.sockets.get(socketId),
    readStoredClientIds: socketIds => store.getClientIds!(socketIds),
    readAuthorizedClientIds: clientIds => store.readRoomMemberClientIds!(roomId, clientIds),
    onUnavailable: context => postgresLogger.warn('Room fast-path authorization unavailable', {
      ...context,
      roomId,
      socketCount: localSocketIds.size,
    }),
  });
};
const roomEventBroadcaster = new RoomEventBroadcaster({
  store,
  logger: postgresLogger,
  maxPayloadBytes: parsePositiveIntegerEnv('ROOM_EVENT_FAST_PATH_MAX_BYTES', 256 * 1024),
  hasLocalSubscribers: async roomId => (await io.local.in(roomId).allSockets()).size > 0,
  authorizeLocalRoom: authorizeLocalRoomPayload,
  emit: event => emitRoomEventLocally(io, event),
});
const roomEventNotifier = new RoomEventNotifier(databaseUrl, postgresLogger, event => {
  roomEventBroadcaster.handle(event);
}, () => {
  emitRoomSyncRequiredLocally(io, { reason: 'postgres_listener_reconnected' });
});
let roomEventPruneTimer: ReturnType<typeof setInterval> | null = null;
let runtimeHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let recoveryReconcileTimer: ReturnType<typeof setInterval> | null = null;
let accountAIUsageSettlementTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribeAssistantRunEvents: (() => Promise<void>) | null = null;
let realtimeLeaseEstablished = false;
let realtimeRehydrateRequired = false;

const rehydrateLocalRealtimeState = async () => {
  const localSockets = Array.from(io.sockets.sockets.values());
  for (const localSocket of localSockets) {
    const clientId = typeof localSocket.data.roomtalkClientId === 'string'
      ? localSocket.data.roomtalkClientId
      : null;
    if (!clientId) continue;
    const browserInstanceId = typeof localSocket.data.roomtalkBrowserInstanceId === 'string'
      ? localSocket.data.roomtalkBrowserInstanceId
      : undefined;
    const candidateRoomIds = Array.from(localSocket.rooms).filter(roomId => (
      roomId !== localSocket.id && roomId !== clientId
    ));
    const roomIds = store.readRoomMemberClientIds
      ? (await Promise.all(candidateRoomIds.map(async roomId => (
        (await store.readRoomMemberClientIds!(roomId, [clientId])).has(clientId) ? roomId : null
      )))).filter((roomId): roomId is string => Boolean(roomId))
      : (await Promise.all(candidateRoomIds.map(async roomId => (
        await store.isRoomMember(roomId, clientId) ? roomId : null
      )))).filter((roomId): roomId is string => Boolean(roomId));

    await store.storeClientSession(localSocket.id, clientId, browserInstanceId);
    await store.storeUserRooms(localSocket.id, roomIds);
    for (const roomId of roomIds) {
      await store.updateRoomMemberCount(roomId, clientId, localSocket.id, true);
      if (browserInstanceId) {
        await store.updateRoomBrowserPresence(roomId, browserInstanceId, localSocket.id, true);
      }
    }
  }
  serverLogger.warn('Rehydrated local realtime state after Redis instance lease loss', {
    runtimeInstanceId,
    socketCount: localSockets.length,
  });
};

const createE2BDriver = (): E2BSandboxDriver => createE2BSdkDriver({
  apiKey: process.env.E2B_API_KEY,
  accessToken: process.env.E2B_ACCESS_TOKEN,
  domain: process.env.E2B_DOMAIN,
  apiUrl: process.env.E2B_API_URL,
  sandboxUrl: process.env.E2B_SANDBOX_URL,
  requestTimeoutMs: parsePositiveIntegerEnv('E2B_REQUEST_TIMEOUT_MS', 60_000),
});

if (codeAgentRuntimeConfig.enabled && codeAgentRuntimeConfig.sandboxProvider === 'e2b') {
  codeAgentLogger.info('E2B sandbox provider selected', { artifactMode: codeAgentRuntimeConfig.artifactMode });
}

const codeAgentSandboxService = codeAgentRuntimeConfig.enabled && codeAgentRuntimeConfig.sandboxProvider === 'e2b'
  ? new E2BCodeAgentSandboxService(createE2BDriver(), {
    templateId: codeAgentRuntimeConfig.e2bTemplateId || '',
    workspace: codeAgentRuntimeConfig.e2bWorkspace,
    artifactVersion: codeAgentRuntimeConfig.artifactVersion,
    codeAgentSourceRef: codeAgentRuntimeConfig.codeAgentSourceRef,
    lifecycle: codeAgentRuntimeConfig.e2bLifecycle,
    logger: codeAgentLogger,
  })
  : process.env.E2E_TEST_MODE === 'true' ? new E2EPersonalBrowserSandbox() : new FakeCodeAgentSandboxService();
const defaultCodeAgentIdleSandboxTtlMs = 2 * 60 * 1000;
const codeAgentIdleSandboxTtlMs = parsePositiveIntegerEnv(
  'CODE_AGENT_IDLE_SANDBOX_TTL_MS',
  parsePositiveIntegerEnv('CODE_AGENT_SANDBOX_TTL_MS', defaultCodeAgentIdleSandboxTtlMs)
);
const codeAgentActiveSandboxTtlMs = parsePositiveIntegerEnv(
  'CODE_AGENT_ACTIVE_SANDBOX_TTL_MS',
  DEFAULT_CODE_AGENT_E2B_KILL_TIMEOUT_MS
);
const codeAgentTurnDeadlineSafetyMs = parsePositiveIntegerEnv(
  'CODE_AGENT_TURN_DEADLINE_SAFETY_MS',
  DEFAULT_CODE_AGENT_TURN_DEADLINE_SAFETY_MS,
);
const codeAgentTurnTimeoutMs = resolveCodeAgentTurnTimeoutMs(
  codeAgentActiveSandboxTtlMs,
  parsePositiveIntegerEnv('CODE_AGENT_TURN_MAX_MS', codeAgentActiveSandboxTtlMs),
  codeAgentTurnDeadlineSafetyMs,
);
const codeAgentSandboxLifecycle = new CodeAgentSandboxLifecycleService(store, codeAgentSandboxService, codeAgentLogger, {
  sandboxTtlMs: codeAgentIdleSandboxTtlMs,
  idleSandboxTtlMs: codeAgentIdleSandboxTtlMs,
  activeSandboxTtlMs: codeAgentActiveSandboxTtlMs,
  creatingStaleMs: parsePositiveIntegerEnv('CODE_AGENT_CREATING_STALE_MS', 2 * 60 * 1000),
  maxActiveSandboxes: parsePositiveIntegerEnv('CODE_AGENT_MAX_ACTIVE_SANDBOXES', Number.POSITIVE_INFINITY),
  maxActiveSandboxesPerUser: parsePositiveIntegerEnv('CODE_AGENT_MAX_ACTIVE_SANDBOXES_PER_USER', Number.POSITIVE_INFINITY),
  reconnectTimedOutSandboxes: codeAgentRuntimeConfig.e2bLifecycle.onTimeout === 'pause',
  artifactVersion: codeAgentRuntimeConfig.artifactVersion,
  codeAgentSourceRef: codeAgentRuntimeConfig.codeAgentSourceRef,
  artifactMigrationMaxArchiveBytes: parsePositiveIntegerEnv(
    'CODE_AGENT_ARTIFACT_MIGRATION_MAX_ARCHIVE_BYTES',
    DEFAULT_ARTIFACT_MIGRATION_MAX_ARCHIVE_BYTES
  ),
  artifactMigrationTimeoutMs: parsePositiveIntegerEnv(
    'CODE_AGENT_ARTIFACT_MIGRATION_TIMEOUT_MS',
    DEFAULT_ARTIFACT_MIGRATION_TIMEOUT_MS
  ),
});
const fakeCodeAgentToolOutput = [
  'stdout: hello from Coco Agent fake runner',
  'stderr: simulated warning for UI coverage',
  'line '.repeat(260).trim(),
].join('\n');
const codeAgentDaemonRegistry = codeAgentRuntimeConfig.runnerClient === 'daemon'
  ? new CodeAgentDaemonProcessRegistry()
  : undefined;
const codeAgentDaemonRunnerClient = codeAgentRuntimeConfig.runnerClient === 'daemon'
  ? new JsonlCodeAgentDaemonRunnerClient()
  : undefined;
const codeAgentRunnerClient = codeAgentRuntimeConfig.runnerClient === 'daemon'
  ? codeAgentDaemonRunnerClient!
  : codeAgentRuntimeConfig.runnerClient === 'jsonl' ? new JsonlCodeAgentRunnerClient() : new FakeCodeAgentRunnerClient(([
  { schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION, type: 'status', turnId: 'fake', status: 'starting', message: 'Coco Agent fake runner starting' },
  { schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION, type: 'text_delta', messageId: 'fake-ai', delta: 'Coco Agent fake runner received the task.' },
  {
    schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
    type: 'model_step',
    turnId: 'fake',
    stepId: 'fake:step:1',
    sequence: 1,
    hasText: true,
    toolCallIds: ['fake-tool-1'],
    usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20, source: 'reported' },
  },
  { schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION, type: 'tool_call', id: 'fake-tool-1', name: 'Shell', args: { command: 'printf "hello from Coco Agent fake runner\\n"' } },
  { schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION, type: 'tool_result', id: 'fake-tool-1', name: 'Shell', success: false, output: fakeCodeAgentToolOutput, exitCode: 2, truncated: true },
  {
    schemaVersion: CODE_AGENT_RUNNER_SCHEMA_VERSION,
    type: 'final',
    messageId: 'fake-ai',
    answer: 'Coco Agent fake runner received the task.',
    sessionId: 'fake-code-agent-session',
    usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20, source: 'reported' },
  },
] satisfies CodeAgentRunnerEvent[]).filter(event => codeAgentRuntimeConfig.backend === 'code-agent' || event.type !== 'model_step'), {
  eventDelayMs: parsePositiveIntegerEnv('CODE_AGENT_FAKE_RUNNER_EVENT_DELAY_MS', 0),
});
const codeAgentRunner = createCodeAgentRunner(codeAgentRuntimeConfig.backend, codeAgentRunnerClient);
const codexRunnerEnv = {
  // The pinned Codex binary uses prefixed jemalloc. Release pages after decoding
  // large thread histories instead of retaining them through the next tool call.
  _RJEM_MALLOC_CONF: 'narenas:2,dirty_decay_ms:0,muzzy_decay_ms:0',
  PYTHONPATH: codeAgentRuntimeConfig.runnerEnv.PYTHONPATH || DEFAULT_CODE_AGENT_RUNNER_PYTHONPATH,
  CODE_AGENT_WORKSPACE_ROOT: codeAgentRuntimeConfig.runnerEnv.CODE_AGENT_WORKSPACE_ROOT || codeAgentRuntimeConfig.e2bWorkspace || DEFAULT_CODE_AGENT_WORKSPACE_ROOT,
  CODEX_CLI_BIN: codexCliRunnerConfig.cliBin,
};
const personalAgentNotifications = new PersonalAgentNotificationService(store, codeAgentLogger, async notification => {
  io.to(notification.clientId).emit('personal_agent_update', { notificationId: notification.id });
  await notifyPersonalAgentUpdate({store,notification,logger:codeAgentLogger});
});

const personalSearch = process.env.WEB_SEARCH_ENABLED==='false' ? undefined : new SearchService(new PersonalComputerStore(store));
const choicesConfig = personalChoicesConfig();
const choicesAdapter = createJevAdapter(choicesConfig);
const personalChoices = choicesAdapter ? new JevService({store:new PersonalComputerStore(store),adapter:choicesAdapter,mode:choicesConfig.jevMode as 'sample'|'live'}) : undefined;
const personalAgentChatTitles = new PersonalAgentChatTitleService(store, normalizeAIModel('gpt-6-luna'), getAIClientForModel,
  room => io.to(room.creatorId).emit('room_updated', room));
const codeAgentSessionService = new CodeAgentSessionService(
  store,
  io,
  codeAgentSandboxLifecycle,
  codeAgentSandboxService,
  codeAgentRunner,
  codeAgentLogger,
  {
    enabled: codeAgentRuntimeConfig.enabled,
    allowedClientIds: codeAgentRuntimeConfig.allowedClientIds,
    mode: codeAgentRuntimeConfig.mode,
    availableModes: codeAgentRuntimeConfig.availableModes,
    defaultMode: codeAgentRuntimeConfig.defaultMode,
    availableBackends: codeAgentAvailableBackends,
    modelGateway: codeAgentModelGateway,
    backend: codeAgentRuntimeConfig.backend,
    runnerClient: codeAgentRuntimeConfig.runnerClient,
    runnerCommand: codeAgentRuntimeConfig.runnerCommand,
    runnerCommandByBackend: codeAgentRuntimeConfig.runnerCommandByBackend,
    daemonCommand: codeAgentRuntimeConfig.daemonCommand,
    daemonRegistry: codeAgentDaemonRegistry,
    daemonRunnerClient: codeAgentDaemonRunnerClient,
    allowedPaths: codeAgentRuntimeConfig.allowedPaths,
    runnerEnv: codeAgentRuntimeConfig.runnerEnv,
    runnerEnvByBackend: {
      codex: codexRunnerEnv,
      'codex-app-server': codexRunnerEnv,
      opencode: codeAgentRuntimeConfig.runnerEnv,
      'hermes-agent': codeAgentRuntimeConfig.runnerEnv,
    },
    runnerProviderEnvByProvider: codeAgentRuntimeConfig.runnerProviderEnvByProvider,
    codexBackendEnabled,
    codexConnectionService,
    githubConnectionService,
    staticSitePublisher: publishedStaticSiteService,
    roomContext: codeAgentRoomContextService,
    observability: observabilityRecorder,
    mediaObjectStorage,
    aiStreamOwnerId,
    turnTimeoutMs: codeAgentTurnTimeoutMs,
    personalChoices,
    personalSearchEnabled:Boolean(personalSearch),
    onPersonalAgentPrompt: room => personalAgentChatTitles.generate(room.personalAgentOwnerId!, room.id).then(() => {}),
    onPersonalAgentTurnCompleted: (room, message) => personalAgentNotifications.completed(room, message),
  }
);

const personalAgentScheduler = new PersonalAgentScheduler(store, codeAgentSessionService, codeAgentLogger, {
  selectedModel: normalizeAIModel(DEFAULT_AI_MODEL_ID),
  serverOrigin: process.env.CLIENT_URL,
  onNotification:notice=>personalAgentNotifications.deliver(notice),
  onRunQueued: room => { io.to(room.creatorId).emit('room_updated', room); },
});

// 初始化 Redis、PostgreSQL schema 和 Socket.IO 适配器
const infrastructureReady = (async () => {
  try {
    // 连接所有 Redis 客户端
    await Promise.all([
      redisClient.connect(),
      pubClient.connect(),
      subClient.connect(),
      assistantRunEventSubClient.connect(),
    ]);
    
    // 设置 Socket.IO Redis 适配器
    io.adapter(createAdapter(pubClient, subClient));
    socketAdapterInstalled = true;

    unsubscribeAssistantRunEvents = await subscribeToAssistantRunEvents(
      assistantRunEventSubClient,
      async (target, batch) => {
        if (target.kind === 'room' && !(await authorizeLocalRoomPayload(target.id))) return;
        for (const event of batch) {
          io.local.to(target.id).emit(event.event, event.payload);
        }
      },
      value => assistantRunLogger.warn('Ignored invalid assistant run transient event', {
        bytes: Buffer.byteLength(value, 'utf8'),
      }),
      (error, event) => assistantRunLogger.warn('Assistant run transient event delivery failed', {
        error,
        event: event.event,
        target: event.target,
      }),
    );

    await postgresStore.verifySchema();
    await roomEventNotifier.start();
    if (codeAgentRuntimeConfig.modelGateway) {
      const drainAccountAIUsageSettlements = async () => {
        const batchSize = parsePositiveIntegerEnv('ACCOUNT_AI_USAGE_SETTLEMENT_BATCH_SIZE', 100);
        const [accountResult, roomResult] = await Promise.all([
          accountAIUsageSettlementQueue.drain(batchSize),
          roomAIUsageSettlementQueue.drain(batchSize),
        ]);
        if (accountResult.settled > 0 || accountResult.failed > 0) {
          codeAgentLogger.info('Processed deferred account AI usage settlements', accountResult);
        }
        if (roomResult.settled > 0 || roomResult.failed > 0) {
          codeAgentLogger.info('Processed deferred room AI usage settlements', roomResult);
        }
      };
      await drainAccountAIUsageSettlements();
      accountAIUsageSettlementTimer = setInterval(() => {
        void drainAccountAIUsageSettlements().catch(error => {
          codeAgentLogger.error('Deferred account AI usage settlement drain failed', { error });
        });
      }, parsePositiveIntegerEnv('ACCOUNT_AI_USAGE_SETTLEMENT_INTERVAL_MS', 5_000));
      accountAIUsageSettlementTimer.unref?.();
    }
    const instanceLeaseTtlMs = parsePositiveIntegerEnv('ROOMTALK_INSTANCE_LEASE_TTL_MS', 30_000);
    const instanceHeartbeatMs = Math.min(
      Math.max(1_000, parsePositiveIntegerEnv('ROOMTALK_INSTANCE_HEARTBEAT_MS', 10_000)),
      Math.max(1_000, Math.floor(instanceLeaseTtlMs / 2)),
    );
    const heartbeatRuntime = async () => {
      const [realtimeLease] = await Promise.all([
        store.heartbeatRealtimeInstance?.(runtimeInstanceId, instanceLeaseTtlMs),
        store.heartbeatAIStreamOwner?.(aiStreamOwnerId, runtimeInstanceId, undefined, instanceLeaseTtlMs),
      ]);
      if (realtimeLeaseEstablished && realtimeLease?.reacquired) {
        realtimeRehydrateRequired = true;
      }
      realtimeLeaseEstablished = true;
      if (realtimeRehydrateRequired) {
        await rehydrateLocalRealtimeState();
        realtimeRehydrateRequired = false;
      }
    };
    await heartbeatRuntime();
    runtimeHeartbeatTimer = setInterval(() => {
      void heartbeatRuntime().catch(error => serverLogger.error('Failed to heartbeat runtime instance leases', {
        error,
        runtimeInstanceId,
      }));
    }, instanceHeartbeatMs);
    runtimeHeartbeatTimer.unref?.();

    const runRecoveryReconciler = async () => {
      const maintenance = await postgresStore.withMaintenanceLock('roomtalk_recovery_reconciler', async () => {
        const now = new Date().toISOString();
        const queueStaleMs = parsePositiveIntegerEnv('CODE_AGENT_QUEUE_STALE_MS', 2 * 60 * 1000);
        const staleQueueBefore = new Date(Date.now() - queueStaleMs).toISOString();
        const [cleanedPresence, recoveredStreams, recoveredTurns, recoveredSandboxes, recoveredQueuedInputs] = await Promise.all([
          store.cleanupExpiredRealtimeInstances?.(runtimeInstanceId) || Promise.resolve(0),
          store.failOrphanedStreamingMessages?.('Response interrupted.') || Promise.resolve(0),
          store.failInterruptedRoomAgentTurns?.(now) || Promise.resolve(0),
          codeAgentSandboxLifecycle.recoverInterruptedSandboxes(),
          store.recoverStaleCodeAgentQueuedMessages?.(staleQueueBefore, now) || Promise.resolve(0),
        ]);
        if (cleanedPresence || recoveredStreams || recoveredTurns || recoveredSandboxes || recoveredQueuedInputs) {
          serverLogger.warn('Recovered expired runtime ownership', {
            cleanedPresence,
            recoveredStreams,
            recoveredTurns,
            recoveredSandboxes,
            recoveredQueuedInputs,
          });
        }
      });
      if (!maintenance.acquired) {
        serverLogger.debug('Skipped recovery reconciliation because another instance owns maintenance');
      } else {
        await codeAgentSessionService.resumeQueuedTurns();
      }
    };
    await runRecoveryReconciler();
    recoveryReconcileTimer = setInterval(() => {
      void runRecoveryReconciler().catch(error => serverLogger.error('Runtime recovery reconciliation failed', { error }));
    }, parsePositiveIntegerEnv('ROOMTALK_RECOVERY_INTERVAL_MS', 5_000));
    recoveryReconcileTimer.unref?.();

    const pruneRoomEvents = async () => {
      const maintenance = await postgresStore.withMaintenanceLock('roomtalk_retention_maintenance', async () => {
        const retentionDays = parsePositiveIntegerEnv('OBSERVABILITY_EVENT_RETENTION_DAYS', 60);
        const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
        const deletedCount = await (observabilityRecorder as PostgresObservabilityEventRecorder).deleteEventsBefore(cutoff);
        const roomEventRetentionDays = parsePositiveIntegerEnv('ROOM_EVENT_RETENTION_DAYS', 7);
        const maxEventsPerRoom = parsePositiveIntegerEnv('ROOM_EVENT_MAX_PER_ROOM', 10_000);
        const olderThan = new Date(Date.now() - roomEventRetentionDays * 24 * 60 * 60 * 1000).toISOString();
        const prunedCount = await postgresStore.pruneRoomEvents({ olderThan, maxEventsPerRoom });
        if (deletedCount > 0 || prunedCount > 0) {
          serverLogger.info('Completed singleton retention maintenance', {
            deletedCount,
            retentionDays,
            prunedCount,
            roomEventRetentionDays,
            maxEventsPerRoom,
          });
        }
      });
      if (!maintenance.acquired) {
        serverLogger.debug('Skipped retention maintenance because another instance owns it');
      }
      serverLogger.info('Room event delivery metrics', roomEventBroadcaster.getMetrics());
    };
    await pruneRoomEvents();
    roomEventPruneTimer = setInterval(() => {
      void pruneRoomEvents().catch(error => {
        serverLogger.error('Failed to prune retained room events', { error });
      });
    }, parsePositiveIntegerEnv('ROOM_EVENT_PRUNE_INTERVAL_MS', 60 * 60 * 1000));
    roomEventPruneTimer.unref?.();
    if (process.env.E2E_TEST_MODE === 'true' && process.env.E2E_RESET_ON_START === 'true') {
      requireSafeE2EDatabaseUrl(process.env);
      requireSafeE2ERedisUrl(process.env);
      requireSafeE2EQueueRedisUrl(process.env);
      await store.resetAllDataForTests?.();
      serverLogger.warn('E2E data reset on startup', { persistenceStore: activePersistenceStore });
    }
    await codeAgentSessionService.resumeQueuedTurns();
    
    redisLogger.info('Connected to Redis and Socket.IO adapter initialized', { persistenceStore: activePersistenceStore });
  } catch (err) {
    redisLogger.error('Failed to connect to Redis, PostgreSQL, or initialize adapter', {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined
    });
    throw err;
  }
})();

const assemblyAIApiKey = process.env.ASSEMBLYAI_API_KEY;
const audioTranscriptionRunner = createAssemblyAIAudioTranscriptionRunner({
  store,
  mediaObjectStorage,
  apiKey: assemblyAIApiKey,
  logger: routeLogger,
});

const assistantRunQueue = createAssistantRunQueue();
assistantRunQueue.on('error', error => {
  assistantRunLogger.error('Assistant run BullMQ producer error', { error });
});
const assistantRunDispatchRelay = new TaskDispatchRelay({
  store,
  queue: assistantRunQueue,
  logger: assistantRunLogger,
  relayId: `assistant-run-dispatch:${runtimeInstanceId}:${process.pid}`,
  pollIntervalMs: parsePositiveIntegerEnv('ASSISTANT_RUN_DISPATCH_POLL_INTERVAL_MS', 1_000),
  retryDelayMs: parsePositiveIntegerEnv('ASSISTANT_RUN_DISPATCH_RETRY_DELAY_MS', 5_000),
  lockMs: parsePositiveIntegerEnv('ASSISTANT_RUN_DISPATCH_LOCK_MS', 60_000),
  batchSize: parsePositiveIntegerEnv('ASSISTANT_RUN_DISPATCH_BATCH_SIZE', 20),
});
const assistantRunQueueReconciler = new AssistantRunQueueReconciler({
  store,
  queue: assistantRunQueue,
  logger: assistantRunLogger,
  pollIntervalMs: parsePositiveIntegerEnv('ASSISTANT_RUN_RECONCILE_INTERVAL_MS', 30_000),
  graceMs: parsePositiveIntegerEnv('ASSISTANT_RUN_RECONCILE_GRACE_MS', 30_000),
  batchSize: parsePositiveIntegerEnv('ASSISTANT_RUN_RECONCILE_BATCH_SIZE', 200),
});

registerSocketHandlers({
  io,
  store,
  socketLogger,
  openaiLogger,
  normalizeAIModel,
  getAIClientForModel,
  aiStreamOwnerId,
  aiTerminalPersistReconciler,
  onAssistantRunQueued: () => assistantRunDispatchRelay.wake(),
  assemblyAIApiKey,
  codeAgentSessionService,
  codeAgentAccess,
  codeAgentAvailableBackends,
  codeAgentDefaultBackend: codeAgentRuntimeConfig.backend,
  codeAgentSandboxLifecycle,
  codeAgentSandboxService,
  codeWorkspaceAssetAccess,
  publishedStaticSiteService,
});

infrastructureReady
  .then(() => {
    assistantRunDispatchRelay.start();
    assistantRunQueueReconciler.start();
    personalAgentScheduler.start();
    personalAgentTracking?.start();
  })
  .catch(error => {
    assistantRunLogger.error('Assistant run queue services did not start because infrastructure initialization failed', { error });
  });

loadStickerCatalog();

if (codeAgentModelGateway) {
  registerCodeAgentModelGatewayRoutes(
    app,
    codeAgentModelGateway,
    DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH,
    process.env.CODE_AGENT_MODEL_GATEWAY_BODY_LIMIT || DEFAULT_CODE_AGENT_MODEL_GATEWAY_BODY_LIMIT,
  );
}

const personalAgentGoogle = new PersonalAgentGoogleService(store,new PersonalAgentGoogleAuth(store,{
  clientId:process.env.GOOGLE_CLIENT_ID,clientSecret:process.env.GOOGLE_CLIENT_SECRET,
  redirectUri:process.env.GOOGLE_REDIRECT_URI,encryptionKey:codexConnectionConfig.authEncryptionKey,
}),new PersonalAgentFileService(store,mediaObjectStorage,codeAgentLogger));
const personalAgentIdeas = new PersonalAgentIdeaService(store);
const personalAgentBrowser = codexConnectionConfig.enabled ? new PersonalAgentBrowserService(
  store, codeAgentSandboxService, codeAgentSandboxLifecycle, mediaObjectStorage,
  new CodexAuthCipher(codexConnectionConfig.authEncryptionKey, 'v1'),
  new PersonalAgentFileService(store,mediaObjectStorage,codeAgentLogger),
) : undefined;

const personalAgentTracking = personalAgentBrowser ? new PersonalAgentTrackingService(store, personalAgentBrowser, codeAgentSandboxService,
  codeAgentLogger, notice => personalAgentNotifications.deliver(notice)) : undefined;

const personalAgentComputer=new PersonalAgentComputerService(new ComputerService(new PersonalComputerStore(store),personalComputerConfig(),mediaObjectStorage),new PersonalAgentFileService(store,mediaObjectStorage,codeAgentLogger));

const personalAgentTasks=new PersonalAgentTaskService(store,{create:(clientId,roomId,content)=>personalAgentScheduler.createQueuedMessage(clientId,roomId,content),wake:room=>personalAgentScheduler.wakeTask(room),interrupt:(roomId,clientId)=>codeAgentSessionService.interruptTurn(roomId,clientId),delegate:(clientId,input)=>personalAgentScheduler.delegate(clientId,input),google:personalAgentGoogle,tracking:personalAgentTracking});

registerApiRoutes(app, {
  personalAgentGoogle,
  personalAgentReviewDecided:()=>personalAgentScheduler.tick(),
  personalAgentTasks,
  personalAgentComputer, personalAgentBrowser,
  personalAgentIdeas, personalAgentChatTitles,
  personalAgentTracking, personalAgentNotifications,
  personalAgentAcceptIdea: (clientId, id, prompt, expectedUpdatedAt) => personalAgentScheduler.acceptIdea(clientId, id, prompt, expectedUpdatedAt),
  store,
  io,
  redisClient,
  socketAdapterReady: () => socketAdapterInstalled && pubClient.isReady && subClient.isReady,
  assistantQueueHealth: () => readAssistantRunQueueHealth(assistantRunQueue),
  routeLogger,
  getAIModelResponse,
  generateAIRoleDraft,
  persistenceStore: activePersistenceStore,
  mediaObjectStorage,
  audioTranscriptionRunner,
  codeAgentAccess,
  codeAgentMode: codeAgentRuntimeConfig.mode,
  codeAgentAvailableModes: codeAgentRuntimeConfig.availableModes,
  codeAgentDefaultMode: codeAgentRuntimeConfig.defaultMode,
  codeAgentAvailableBackends,
  codeAgentDefaultBackend: codeAgentRuntimeConfig.backend,
  personalAgentStartGoal: goal => personalAgentScheduler.startGoal(goal),
  personalAgentCancelGoal: (goal, expectedUpdatedAt) => cancelPersonalAgentGoal(store, goal, {
    interruptTurn: (roomId, clientId, reason) => codeAgentSessionService.interruptTurn(roomId, clientId, reason),
    cancelQueuedTurn: (roomId, clientId, messageId) => codeAgentSessionService.cancelQueuedTurn(roomId, clientId, messageId),
  }, expectedUpdatedAt),
  codexConnections: {
    enabled: codexConnectionConfig.enabled,
    service: codexConnectionService,
    deviceAuthSessions: codexDeviceAuthSessions,
  },
  githubConnections: {
    enabled: githubConnectionConfig.enabled,
    service: githubConnectionService,
  },
});

registerPublishedStaticSiteRoutes(app, {
  service: publishedStaticSiteService,
  logger: staticPublishLogger,
  getRoomById: roomId => store.getRoomById(roomId),
  refreshAuthorization: codeAgentRoomContextService,
  isTurnActive: async (roomId, turnId) => {
    const turns = await store.readRoomAgentTurns?.(roomId, [turnId]) || [];
    return turns[0]?.status === 'running';
  },
});

registerCodeAgentRoomContextRoutes(app, {
  service: codeAgentRoomContextService,
  logger: codeAgentLogger,
  listPublishedSites: (roomId, requestBaseUrl) => publishedStaticSiteService.listSitesForRoom(roomId, requestBaseUrl),
});

registerPersonalSearchContextRoutes(app,{store,roomContext:codeAgentRoomContextService,search:personalSearch,logger:codeAgentLogger});
registerPersonalChoiceContextRoutes(app,{store,roomContext:codeAgentRoomContextService,choices:personalChoices,logger:codeAgentLogger});
registerPersonalAgentComputerContextRoutes(app,{store,roomContext:codeAgentRoomContextService,computer:personalAgentComputer,logger:codeAgentLogger});
registerPersonalAgentGoogleContextRoutes(app,{choices:personalChoices,store,roomContext:codeAgentRoomContextService,logger:codeAgentLogger,google:personalAgentGoogle});
registerPersonalAgentTaskContextRoutes(app,{store,roomContext:codeAgentRoomContextService,tasks:personalAgentTasks,logger:codeAgentLogger});
if (personalAgentBrowser) registerPersonalAgentBrowserContextRoutes(app, {
  choices:personalChoices,store, roomContext: codeAgentRoomContextService, browser: personalAgentBrowser, logger: codeAgentLogger,
});

if(personalAgentTracking)registerPersonalAgentTrackingContextRoutes(app,{
  store,roomContext:codeAgentRoomContextService,tracking:personalAgentTracking,notifications:personalAgentNotifications,logger:codeAgentLogger,
});
registerPersonalAgentIdeaContextRoutes(app, { store, roomContext: codeAgentRoomContextService, ideas: personalAgentIdeas, logger: codeAgentLogger });
registerPersonalAgentFileContextRoutes(app, {
  store,roomContext: codeAgentRoomContextService,logger: codeAgentLogger,
  files: new PersonalAgentFileService(store,mediaObjectStorage,codeAgentLogger),
});
registerPersonalAgentResultContextRoutes(app, {
  store, roomContext: codeAgentRoomContextService, logger: codeAgentLogger,
  results: new PersonalAgentResultService(store, mediaObjectStorage, codeAgentLogger),
});

registerPersonalAgentContextRoutes(app, {
  store,
  roomContext: codeAgentRoomContextService,
  logger: codeAgentLogger,
});

registerPersonalAgentGoalContextRoutes(app, {
  tasks:personalAgentTasks,store, roomContext: codeAgentRoomContextService, logger: codeAgentLogger,
  execution: {
    startGoal: goal => personalAgentScheduler.startGoal(goal),
    interruptTurn: (roomId, clientId, reason) => codeAgentSessionService.interruptTurn(roomId, clientId, reason),
    cancelQueuedTurn: (roomId, clientId, messageId) => codeAgentSessionService.cancelQueuedTurn(roomId, clientId, messageId),
  },
});

if (codexConnectionService) {
  registerCodeAgentCodexAuthRoutes(app, {
    authorizationService: codeAgentRoomContextService,
    connectionService: codexConnectionService,
    logger: codexLogger,
  });
}

registerCodeWorkspaceAssetRoutes(app, {
  assetAccess: codeWorkspaceAssetAccess,
  logger: routeLogger,
  getRoomById: roomId => store.getRoomById(roomId),
  codeAgentSandboxService,
  maxAssetBytes: parsePositiveIntegerEnv('CODE_AGENT_WORKSPACE_ASSET_MAX_BYTES', 25 * 1024 * 1024),
});

// Catch-all 路由，返回前端应用的入口 HTML 文件（支持前端路由）
app.get('*', (req: Request, res: Response) => {
  routeLogger.debug('Serving client application', { path: req.path, ip: req.ip });
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

// 全局错误处理中间件
type HttpError = Error & {
  status?: number;
  statusCode?: number;
  type?: string;
};

app.use((err: HttpError, req: Request, res: Response, next: NextFunction) => {
  const errorLogger = new Logger('Error');
  errorLogger.error('Unhandled application error', { error: err.message, stack: err.stack, path: req.path, method: req.method, ip: req.ip });

  const statusCode = Number.isInteger(err.status) ? err.status as number : err.statusCode || 500;
  const safeStatusCode = statusCode >= 400 && statusCode < 600 ? statusCode : 500;
  const isPayloadTooLarge = safeStatusCode === 413 || err.type === 'entity.too.large';

  res.status(isPayloadTooLarge ? 413 : safeStatusCode).json({
    error: isPayloadTooLarge ? 'Payload too large' : 'Internal server error',
    message: process.env.NODE_ENV === 'production'
      ? (isPayloadTooLarge ? 'Request payload is too large' : 'An unexpected error occurred')
      : err.message
  });
});

// 记录未捕获的异常和拒绝的承诺
process.on('uncaughtException', (error) => {
  const errorLogger = new Logger('Process');
  errorLogger.error('Uncaught exception', { error: error.message, stack: error.stack });
  if (process.env.NODE_ENV === 'production') {
    // 根据需要处理，比如优雅退出
  }
});

process.on('unhandledRejection', (reason, promise) => {
  const errorLogger = new Logger('Process');
  errorLogger.error('Unhandled promise rejection', { 
    reason: reason instanceof Error ? reason.message : reason,
    stack: reason instanceof Error ? reason.stack : 'No stack trace available'
  });
});

let shutdownStarted = false;
const shutdown = () => {
  if (shutdownStarted) return;
  shutdownStarted = true;
  aiTerminalPersistReconciler.stop();
  if (roomEventPruneTimer) {
    clearInterval(roomEventPruneTimer);
    roomEventPruneTimer = null;
  }
  if (runtimeHeartbeatTimer) {
    clearInterval(runtimeHeartbeatTimer);
    runtimeHeartbeatTimer = null;
  }
  if (recoveryReconcileTimer) {
    clearInterval(recoveryReconcileTimer);
    recoveryReconcileTimer = null;
  }
  if (accountAIUsageSettlementTimer) {
    clearInterval(accountAIUsageSettlementTimer);
    accountAIUsageSettlementTimer = null;
  }
  server.close();
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();
  void Promise.allSettled([
    assistantRunDispatchRelay.stop(),
    assistantRunQueueReconciler.stop(),
    personalAgentScheduler.stop(),
    personalAgentTracking?.stop() || Promise.resolve(),
  ]).then(() => Promise.allSettled([
    assistantRunQueue.close(),
    codeAgentProviderAdmissionConnection?.quit() || Promise.resolve(),
    unsubscribeAssistantRunEvents?.() || Promise.resolve(),
    assistantRunEventSubClient.quit(),
    Promise.resolve(store.releaseAIStreamOwner?.(aiStreamOwnerId)),
    roomEventNotifier.stop(),
    codeAgentDaemonRegistry?.shutdownAll() || Promise.resolve(),
  ])).finally(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ---------------------- 启动服务器 ----------------------
const PORT: number = parseInt(process.env.PORT || '3012', 10);
const HOST: string = '0.0.0.0';

infrastructureReady
  .then(() => {
    server.listen(PORT, HOST, () => {
      serverLogger.info(`Server started`, { port: PORT, host: HOST, env: process.env.NODE_ENV || 'development', persistenceStore: activePersistenceStore });
    });
  })
  .catch((error) => {
    serverLogger.error('Server startup aborted', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      persistenceStore: activePersistenceStore,
    });
    process.exit(1);
  });
