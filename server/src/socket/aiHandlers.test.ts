import type { ChatPromptRun, IdempotentMessageAppendResult } from '../repositories/store';
import { decodeAssistantRunTerminalPayload } from '../repositories/assistantRunPayload';
import assert from 'assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { executeAssistantRun, registerAIHandlers } from './aiHandlers';
import { AIModelOption, CodeAgentBackend, Message, Room, RoomAICostTotal } from '../types';
import { getAIStreamFence, getAIStreamOwnerId, stripAIStreamRecoveryMetadata, withAIStreamRecoveryMetadata } from '../services/aiStreamRecovery';

type SocketEmit = {
  event: string;
  args: unknown[];
};

type RoomEmit = {
  roomId: string;
  event: string;
  args: unknown[];
};

class FakeSocket {
  id = 'socket-1';
  handlers = new Map<string, (...args: any[]) => unknown>();
  emitted: SocketEmit[] = [];
  handshake: { headers: Record<string, string | string[] | undefined> };

  constructor(headers: Record<string, string | string[] | undefined> = {}) {
    this.handshake = { headers };
  }

  on(event: string, handler: (...args: any[]) => unknown) {
    this.handlers.set(event, handler);
  }

  emit(event: string, ...args: unknown[]) {
    this.emitted.push({ event, args });
  }

  async invoke(event: string, ...args: unknown[]) {
    const handler = this.handlers.get(event);
    assert.ok(handler, `Expected handler for ${event}`);
    return handler(...args);
  }
}

class FakeIo {
  roomEmits: RoomEmit[] = [];

  to(roomId: string) {
    return {
      emit: (event: string, ...args: unknown[]) => {
        this.roomEmits.push({ roomId, event, args });
      },
    };
  }
}

const logger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const roomtalkOriginHeaders = {
  origin: 'https://room.ruit.me',
  'x-forwarded-proto': 'https',
  'x-forwarded-host': 'room.ruit.me',
};

const selectedModel: AIModelOption = {
  id: 'deepseek-v4-pro',
  apiModel: 'deepseek-chat',
  provider: 'deepseek',
  label: 'DeepSeek V4 Pro',
  description: 'Test model',
  pricing: {
    currency: 'USD',
    inputPerMillion: 0.2,
    outputPerMillion: 0.8,
    cachedInputPerMillion: 0.02,
  },
};

const anthropicModel: AIModelOption = {
  id: 'claude-sonnet-4.6',
  apiModel: 'claude-sonnet-4-6',
  provider: 'anthropic',
  label: 'Claude Sonnet 4.6',
  description: 'Anthropic test model',
  pricing: {
    currency: 'USD',
    inputPerMillion: 3,
    outputPerMillion: 15,
  },
};

const a2uiToolArgs = JSON.stringify({
  messages: [
    {
      version: 'v0.9',
      createSurface: {
        surfaceId: 'tool-surface',
        catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json',
      },
    },
    {
      version: 'v0.9',
      updateComponents: {
        surfaceId: 'tool-surface',
        components: [
          { id: 'root', component: 'Card', child: 'body' },
          { id: 'body', component: 'Column', children: ['title'] },
          { id: 'title', component: 'Text', text: 'Tool UI', variant: 'h3' },
        ],
      },
    },
  ],
});

const asyncIterable = (items: any[]) => ({
  async *[Symbol.asyncIterator]() {
    for (const item of items) {
      yield item;
    }
  },
});

const expectedE2EFakeContent = (prompt: string) => (
  `E2E AI response: I received "${prompt}". The text stream is still moving while the UI surface updates. The card below includes live status, checklist items, and an action.`
);

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T00:00:00.000Z',
  lastActivityAt: '2026-05-03T00:00:00.000Z',
  creatorId: 'client-1',
  ...overrides,
});

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'message-1',
  clientId: 'client-1',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-03T00:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const roomCost = (roomId = 'room-1'): RoomAICostTotal => ({
  roomId,
  currency: 'USD',
  totalUsd: 0.0001,
});

const claimedAssistantRun = (overrides: Record<string, unknown> = {}) => ({
  id: 'run-1',
  roomId: 'room-1',
  requestedByClientId: 'client-1',
  aiMessageId: 'queued-ai-message',
  status: 'running' as const,
  modelId: selectedModel.id,
  apiModel: selectedModel.apiModel,
  provider: selectedModel.provider,
  roleName: 'Assistant',
  systemPrompt: 'You are helpful.',
  maxContextMessages: 100,
  createdAt: '2026-05-03T00:00:00.000Z',
  queuedAt: '2026-05-03T00:00:00.000Z',
  updatedAt: '2026-05-03T00:00:00.000Z',
  requestPayload: {
    schemaVersion: 1 as const,
    model: selectedModel,
    roleName: 'Assistant',
    systemPrompt: 'You are helpful.',
    contextMessages: [message()],
  },
  generation: 1,
  attempt: 1,
  availableAt: '2026-05-03T00:00:00.000Z',
  leaseOwner: 'worker-1',
  leaseExpiresAt: '2026-05-03T00:01:00.000Z',
  ...overrides,
});

const roomActivityForMessages = (messages: Message[]) => room({
  lastActivityAt: messages[messages.length - 1]?.timestamp || room().createdAt,
});

const createHarness = (options: {
  rejectSaves?: boolean;
  rejectSaveNumbers?: number[];
  rejectAppend?: boolean;
  autoRun?: boolean;
  clientId?: string | null;
  aiStreamOwnerId?: string;
  model?: AIModelOption;
  aiClientWrapper?: any;
  imageOwner?: string;
  imageRoom?: string;
  messages?: Message[];
  currentRoom?: Room | null;
  codeAgentSessionService?: {
    startTurn?: (...args: any[]) => Promise<unknown>;
    queueTurn?: (...args: any[]) => Promise<unknown>;
  };
  headers?: Record<string, string | string[] | undefined>;
} = {}) => {
  const socket = new FakeSocket(options.headers);
  const io = new FakeIo();
  const store = {
    getAccountEntitlementByClientId: async () => ({ accountId: 'test-account', tier: 'free' as const, status: 'active' as const, effectiveTier: 'free' as const, creditBalanceUsd: 5, lifetimeUsageUsd: 0, creditState: 'available' as const, queuePriority: 60, updatedAt: '2026-10-02T00:00:00.000Z' }),
    rooms: options.currentRoom === undefined
      ? [room()]
      : (options.currentRoom ? [options.currentRoom] : []),
    members: new Set(['room-1:client-1']),
    messages: options.messages || [message()],
    appendedMessages: [] as Message[],
    upsertedMessages: [] as Message[],
    savedHistories: [] as Message[][],
    assistantRuns: [] as any[],
    outboxEvents: [] as any[],
    projectionAttempts: 0,
    normalizeAIModelCalls: [] as unknown[],
    truncateBeforeCalls: [] as Array<{ roomId: string; messageId: string }>,
    truncateAfterCalls: [] as Array<{ roomId: string; messageId: string }>,
    editAndTruncateCalls: [] as Array<{ roomId: string; messageId: string; newContent: string }>,
    async getMediaAssetByMessageId(id: string) {
      return { roomId: options.imageRoom || 'room-1', uploadedByClientId: options.imageOwner || 'client-1',
        messageId: id, kind: 'image', objectKey: 'private/' + id, mimeType: 'image/jpeg', byteSize: 123 };
    },
    async getClientId() {
      return options.clientId === undefined ? 'client-1' : options.clientId;
    },
    async readMessagesByRoom(roomId: string) {
      return this.messages.filter(item => item.roomId === roomId);
    },
    async readMessagePageByRoom(roomId: string, options: { limit?: number; beforeMessageId?: string } = {}) {
      const limit = Math.max(1, Math.min(200, Math.floor(options.limit || 80)));
      const roomMessages = this.messages.filter(item => item.roomId === roomId);
      let endIndex = roomMessages.length;
      if (options.beforeMessageId) {
        const targetIndex = roomMessages.findIndex(item => item.id === options.beforeMessageId);
        if (targetIndex === -1) {
          return { roomId, messages: [], hasMore: false };
        }
        endIndex = targetIndex;
      }

      const startIndex = Math.max(0, endIndex - limit);
      const messages = roomMessages.slice(startIndex, endIndex);
      return { roomId, messages, hasMore: startIndex > 0, oldestMessageId: messages[0]?.id };
    },
    async addRoomMember(roomId: string, memberClientId: string, role: 'owner' | 'member', joinedAt = '2026-05-03T00:00:00.000Z') {
      this.members.add(`${roomId}:${memberClientId}`);
      return { roomId, clientId: memberClientId, role, joinedAt };
    },
    async getRoomMember(roomId: string, memberClientId: string) {
      return this.members.has(`${roomId}:${memberClientId}`)
        ? { roomId, clientId: memberClientId, role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }
        : null;
    },
    async isRoomMember(roomId: string, memberClientId: string) {
      return this.members.has(`${roomId}:${memberClientId}`);
    },
    async readRoomMembers(roomId: string) {
      return [...this.members]
        .filter(key => key.startsWith(`${roomId}:`))
        .map(key => ({ roomId, clientId: key.split(':')[1], role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }));
    },
    async getRoomById(roomId: string) {
      return this.rooms.find(item => item.id === roomId) || null;
    },
    async saveMessageHistory(_roomId: string, messages: Message[]) {
      this.savedHistories.push(messages);
      this.messages = messages;
      return room({ lastActivityAt: messages[messages.length - 1]?.timestamp || room().createdAt });
    },
    async appendMessage(newMessage: Message) {
      const result = await this.appendMessageIdempotent(newMessage);
      return result && !('removed' in result) ? result.room : null;
    },
    async appendMessageIdempotent(newMessage: Message, assistant?: ChatPromptRun): Promise<IdempotentMessageAppendResult | null> {
      const existing = newMessage.clientMessageId && this.messages.find(item =>
        item.roomId === newMessage.roomId && item.clientId === newMessage.clientId
        && item.clientMessageId === newMessage.clientMessageId);
      if (existing) return { room: room(), message: existing, inserted: false };
      this.appendedMessages.push(newMessage);
      if (options.rejectAppend) return null;
      this.messages.push(newMessage);
      const result = { room: room({ lastActivityAt: newMessage.timestamp }), message: newMessage, inserted: true };
      if (!assistant) return result;
      const { placeholder, run } = assistant;
      const limit = run.maxContextMessages || 0;
      try {
        const prior = limit > 1 ? (await this.readMessagePageByRoom(newMessage.roomId, {
          beforeMessageId: newMessage.id, limit: limit - 1,
        })).messages : [];
        run.requestPayload!.contextMessages = [...prior, newMessage];
      } catch {
        return { ...result, aiError: 'Unable to load durable AI context' };
      }
      const created = await this.createAssistantRunWithMessage(placeholder, run);
      return created ? { ...result, aiMessageId: created.message.id } : { ...result, aiError: 'Unable to queue AI response' };
    },
    async replaceHistory(
      roomId: string, messageId: string, mode: 'before' | 'after', assistant?: ChatPromptRun,
      edit?: { content: string; updatedAt: string },
    ) {
      const roomMessages = this.messages.filter(item => item.roomId === roomId);
      const index = roomMessages.findIndex(item => item.id === messageId);
      if (index < 0) return { room: room(), messages: roomMessages, targetFound: false };
      const retained = roomMessages.slice(0, mode === 'before' ? index : index + 1);
      const updatedMessage = edit ? { ...roomMessages[index], ...edit } : undefined;
      if (updatedMessage) retained[index] = updatedMessage;
      if (assistant && options.rejectSaves) return null;
      this.messages = this.messages.filter(item => item.roomId !== roomId).concat(retained);
      if (assistant) {
        assistant.run.requestPayload!.contextMessages = retained.slice(-Math.max(1, assistant.run.maxContextMessages || 0));
        assistant.run.userMessageId = retained.at(-1)?.id;
        await this.createAssistantRunWithMessage(assistant.placeholder, assistant.run);
      }
      return {
        room: roomActivityForMessages(retained), messages: retained, targetFound: true,
        updatedMessage, aiMessageId: assistant?.placeholder.id,
      };
    },
    async truncateBeforeMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
      this.truncateBeforeCalls.push({ roomId, messageId });
      return this.replaceHistory(roomId, messageId, 'before', assistant);
    },
    async truncateAfterMessage(roomId: string, messageId: string, assistant?: ChatPromptRun) {
      this.truncateAfterCalls.push({ roomId, messageId });
      return this.replaceHistory(roomId, messageId, 'after', assistant);
    },
    async updateMessageAndTruncateAfter(
      roomId: string, messageId: string, newContent: string, updatedAt = '2026-05-03T00:00:10.000Z', assistant?: ChatPromptRun,
    ) {
      this.editAndTruncateCalls.push({ roomId, messageId, newContent });
      return this.replaceHistory(roomId, messageId, 'after', assistant, { content: newContent, updatedAt });
    },
    async upsertMessage(newMessage: Message) {
      this.upsertedMessages.push(newMessage);
      if (options.rejectSaves || options.rejectSaveNumbers?.includes(this.upsertedMessages.length)) {
        return null;
      }
      const messageIndex = this.messages.findIndex(message => message.id === newMessage.id);
      this.messages = messageIndex === -1
        ? [...this.messages, newMessage]
        : this.messages.map(message => message.id === newMessage.id ? newMessage : message);
      return room({ lastActivityAt: newMessage.timestamp });
    },
    async claimAIMessageStream(roomId: string, messageId: string, ownership: { ownerId: string | null; fence: number }) {
      const current = this.messages.find(item => item.roomId === roomId && item.id === messageId);
      if (!current || current.status !== 'streaming') return { outcome: 'obsolete' as const };
      const currentFence = getAIStreamFence(current);
      const currentOwner = getAIStreamOwnerId(current);
      if (currentFence > ownership.fence || (currentFence === ownership.fence && currentOwner !== ownership.ownerId)) {
        return { outcome: 'obsolete' as const };
      }
      this.messages = this.messages.map(item => item.id === messageId
        ? withAIStreamRecoveryMetadata(item, ownership.ownerId || undefined, ownership.fence)
        : item);
      return { outcome: 'claimed' as const, room: room() };
    },
    async finalizeAIMessage(newMessage: Message, ownership: { ownerId: string | null; fence: number }) {
      this.upsertedMessages.push(newMessage);
      if (options.rejectSaves || options.rejectSaveNumbers?.includes(this.upsertedMessages.length)) {
        throw new Error('persistent store unavailable');
      }
      const current = this.messages.find(item => item.id === newMessage.id);
      if (
        !current
        || current.status !== 'streaming'
        || getAIStreamOwnerId(current) !== (ownership.ownerId || undefined)
        || getAIStreamFence(current) !== ownership.fence
      ) {
        return { outcome: 'obsolete' as const };
      }
      const publicMessage = stripAIStreamRecoveryMetadata(newMessage);
      this.messages = this.messages.map(item => item.id === newMessage.id ? publicMessage : item);
      return { outcome: 'applied' as const, room: room({ lastActivityAt: newMessage.timestamp }), message: publicMessage };
    },
    async incrementRoomAICost(roomId: string) {
      return roomCost(roomId);
    },
    async createAssistantRunWithMessage(message: Message, run: any) {
      this.upsertedMessages.push(message);
      if (options.rejectSaves) return null;
      this.messages.push(message);
      this.assistantRuns.push(run);
      return { room: room({ lastActivityAt: message.timestamp }), message, run };
    },
    async stageAssistantRunTerminal(runId: string, claim: { workerId: string; generation: number }, terminal: any) {
      const index = this.assistantRuns.findIndex(run => run.id === runId);
      const current = this.assistantRuns[index];
      if (
        !current
        || current.status !== 'running'
        || current.leaseOwner !== claim.workerId
        || current.generation !== claim.generation
      ) return null;
      const staged = { ...current, status: 'finalizing', terminalPayload: terminal };
      this.assistantRuns[index] = staged;
      return staged;
    },
    async projectAssistantRunTerminal(runId: string, claim: { workerId: string; generation: number }) {
      this.projectionAttempts += 1;
      const index = this.assistantRuns.findIndex(run => run.id === runId);
      const current = this.assistantRuns[index];
      if (
        !current
        || current.status !== 'finalizing'
        || current.leaseOwner !== claim.workerId
        || current.generation !== claim.generation
      ) return { outcome: 'stale' as const };
      const terminalMessage = current.terminalPayload.message as Message;
      const messageIndex = this.messages.findIndex(item => item.id === terminalMessage.id && item.status === 'streaming');
      if (messageIndex === -1) {
        const cancelled = { ...current, status: 'cancelled', leaseOwner: undefined, leaseExpiresAt: undefined };
        this.assistantRuns[index] = cancelled;
        return { outcome: 'obsolete' as const, run: cancelled };
      }
      if (options.rejectSaveNumbers?.includes(this.projectionAttempts)) {
        throw new Error('persistent store unavailable');
      }
      this.upsertedMessages.push(terminalMessage);
      this.messages[messageIndex] = terminalMessage;
      const completed = {
        ...current,
        status: current.terminalPayload.outcome,
        error: current.terminalPayload.error,
        leaseOwner: undefined,
        leaseExpiresAt: undefined,
      };
      this.assistantRuns[index] = completed;
      return {
        outcome: 'applied' as const,
        room: room({ lastActivityAt: terminalMessage.timestamp }),
        message: terminalMessage,
        run: completed,
        roomCostTotal: roomCost(terminalMessage.roomId),
      };
    },
  };

  const handlerDeps = {
    io: io as any,
    store: store as any,
    socketLogger: logger as any,
    openaiLogger: logger as any,
    mediaObjectStorage: {
      async createReadUrl({ objectKey }: { objectKey: string }) {
        return { url: 'https://storage.example/' + objectKey + '?token=temporary', expiresAt: '' };
      },
    },
    codeAgentAvailableBackends: ['code-agent'] as CodeAgentBackend[],
    codeAgentDefaultBackend: 'code-agent' as CodeAgentBackend,
    normalizeAIModel: (modelId?: unknown) => {
      store.normalizeAIModelCalls.push(modelId);
      return options.model || selectedModel;
    },
    getAIClientForModel: () => {
      if (options.aiClientWrapper) {
        return options.aiClientWrapper;
      }
      throw new Error('E2E fake AI should not request a real client');
    },
  };
  const executeNextRun = async () => {
    const runIndex = store.assistantRuns.findIndex(run => run.status === 'queued');
    if (runIndex === -1) return;
    const claimed = {
      ...store.assistantRuns[runIndex],
      status: 'running',
      generation: store.assistantRuns[runIndex].generation + 1,
      attempt: store.assistantRuns[runIndex].attempt + 1,
      leaseOwner: 'test-worker',
      leaseExpiresAt: '2026-05-03T00:01:00.000Z',
    };
    store.assistantRuns[runIndex] = claimed;
    await executeAssistantRun(
      {
        run: claimed,
        token: { workerId: 'test-worker', generation: claimed.generation },
        phase: 'execute',
      },
      handlerDeps,
      { signal: new AbortController().signal, maxAttempts: 10 },
    );
  };

  registerAIHandlers({
    ...handlerDeps,
    socket: socket as any,
    onAssistantRunQueued: options.autoRun === false ? undefined : executeNextRun,
    codeAgentSessionService: options.codeAgentSessionService as any,
    resolveClientId: () => store.getClientId(),
    now: () => new Date('2026-05-03T00:00:10.000Z'),
  });

  return { io, socket, store, executeNextRun };
};

describe('AI socket handlers', () => {
  const previousEnv = {
    e2eMode: process.env.E2E_TEST_MODE,
    fakeAI: process.env.E2E_FAKE_AI,
  };

  beforeEach(() => {
    process.env.E2E_TEST_MODE = 'true';
    process.env.E2E_FAKE_AI = 'true';
  });

  afterEach(() => {
    if (previousEnv.e2eMode === undefined) {
      delete process.env.E2E_TEST_MODE;
    } else {
      process.env.E2E_TEST_MODE = previousEnv.e2eMode;
    }

    if (previousEnv.fakeAI === undefined) {
      delete process.env.E2E_FAKE_AI;
    } else {
      process.env.E2E_FAKE_AI = previousEnv.fakeAI;
    }

  });

  it('rejects a queued expensive run after credits are exhausted, without starting generation', async () => {
    const { socket, store, executeNextRun } = createHarness({ autoRun: false });
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id }, () => {});
    assert.equal(store.assistantRuns.length, 1);
    const original = await store.getAccountEntitlementByClientId();
    store.getAccountEntitlementByClientId = async () => ({ ...original, creditBalanceUsd: -5 });
    await executeNextRun();
    assert.equal(store.assistantRuns[0].terminalPayload.outcome, 'error');
    assert.match(store.assistantRuns[0].terminalPayload.message.content, /-\$5 limit/);
    assert.equal(store.assistantRuns[0].terminalPayload.message.cost, undefined);
  });

  it('persists a streaming placeholder before completing an AI response', async () => {
    const { io, socket, store } = createHarness();

    let response: unknown;
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.upsertedMessages.length, 2);
    const streamingMessage = store.upsertedMessages[0];
    assert.equal(streamingMessage.clientId, 'ai_assistant');
    assert.equal(streamingMessage.status, 'streaming');
    assert.equal(streamingMessage.content, '');
    assert.equal((streamingMessage as any).aiStreamOwnerId, undefined);

    const finalMessage = store.upsertedMessages[1];
    assert.equal(finalMessage.id, streamingMessage.id);
    assert.equal(finalMessage.status, 'complete');
    assert.equal(finalMessage.content, expectedE2EFakeContent('hello'));
    assert.equal((finalMessage as any).aiStreamOwnerId, undefined);
    assert.equal(finalMessage.usage?.cacheHitRate, 0.25);
    assert.deepEqual(store.messages.map(item => item.id), ['message-1', streamingMessage.id]);
    assert.equal(store.messages[1].status, 'complete');

    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_end'), true);
    assert.deepEqual(response, { success: true, messageId: streamingMessage.id });
    const aiChunkEvents = io.roomEmits.filter(event => event.event === 'ai_chunk');
    assert.deepEqual(aiChunkEvents.map(event => (event.args[0] as { chunk: string }).chunk), [
      'E2E AI response: ',
      'I received "hello". ',
      'The text stream is still moving while the UI surface updates. ',
      'The card below includes live status, checklist items, and an action.',
    ]);
    assert.deepEqual(aiChunkEvents.map(event => (event.args[0] as any).generation), [1, 1, 1, 1]);
    assert.deepEqual(aiChunkEvents.map(event => (event.args[0] as any).chunkSeq), [2, 4, 6, 8]);
    const a2uiUpdateEvents = io.roomEmits.filter(event => event.event === 'a2ui_update');
    const streamEndIndex = io.roomEmits.findIndex(event => event.event === 'ai_stream_end');
    const lastA2UIUpdateIndex = io.roomEmits.map(event => event.event).lastIndexOf('a2ui_update');
    assert.equal(a2uiUpdateEvents.length, 5);
    assert.ok(lastA2UIUpdateIndex !== -1 && streamEndIndex !== -1 && lastA2UIUpdateIndex < streamEndIndex);
    assert.equal(finalMessage.uiPayload?.version, 'v0.9');
    assert.equal(finalMessage.uiPayload?.messages.length, 5);
    assert.equal((a2uiUpdateEvents[0].args[0] as any).uiPayload.messages[0].createSurface.catalogId, 'https://a2ui.org/specification/v0_9/basic_catalog.json');
  });

  it('atomically queues an assistant run without creating an AI outbox event', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const openAIClient = {
      chat: {
        completions: {
          create: () => {
            throw new Error('provider should not be called while queueing');
          },
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
      autoRun: false,
    });

    let response: unknown;
    await socket.invoke('ask_ai', {
      roomId: 'room-1',
      model: selectedModel.id,
      roleName: 'Assistant',
      codeAgentMode: 'plan',
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.upsertedMessages.length, 1);
    assert.equal(store.upsertedMessages[0].status, 'streaming');
    assert.equal(store.assistantRuns.length, 1);
    assert.equal(store.assistantRuns[0].status, 'queued');
    assert.deepEqual(store.assistantRuns[0].requestPayload.contextMessages.map((item: Message) => item.id), ['message-1']);
    assert.equal(store.outboxEvents.length, 0);
    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_chunk'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_end'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_error'), false);
    assert.deepEqual(response, { success: true, messageId: store.upsertedMessages[0].id });
  });

  it('routes code-agent room AI requests to the code-agent session service', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        const callback = args[1] as ((response: { success: boolean; messageId?: string }) => void) | undefined;
        callback?.({ success: true, messageId: 'code-agent-ai-1' });
        return { success: true, messageId: 'code-agent-ai-1' };
      },
    };
    const { socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
    });

    let response: unknown;
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id, codeAgentMode: 'plan' }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][0], {
      roomId: 'room-1',
      clientId: 'client-1',
      selectedModel,
      maxContextMessages: undefined,
      clientOrigin: 'https://room.ruit.me',
      serverOrigin: 'https://room.ruit.me',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0][0], 'roleName'), false);
    assert.deepEqual(response, { success: true, messageId: 'code-agent-ai-1' });
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(store.assistantRuns.length, 0);
    assert.equal(store.outboxEvents.length, 0);
  });

  it('queues a durable follow-up input without starting another concurrent turn', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async queueTurn(...args: unknown[]) {
        calls.push(args);
        return { success: true, message: args[1] };
      },
    };
    const imageMessage = message({
      id: 'image-message-1',
      clientId: 'client-1',
      messageType: 'media',
      content: '',
      mediaAsset: { id: 'asset-image-1', kind: 'image', mimeType: 'image/png', byteSize: 3 },
    });
    const { socket } = createHarness({
      currentRoom: room({ type: 'codeAgent', codeAgentStatus: 'running' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
      messages: [imageMessage],
    });

    let response: unknown;
    await socket.invoke('queue_code_agent_input', {
      roomId: 'room-1',
      content: 'use Bing for the next pass',
      model: selectedModel.id,
      codexModel: 'gpt-6.2-sol',
      codexReasoningEffort: 'high',
      codexPermissionMode: 'fullAccess',
      codexServiceTier: 'priority',
      codeAgentMode: 'fullAccess',
      clientMessageId: 'client-message-1',
      imageMessageIds: [imageMessage.id],
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][0], {
      roomId: 'room-1',
      clientId: 'client-1',
      selectedModel,
      codexRunSettings: {
        model: 'gpt-6.2-sol',
        reasoningEffort: 'high',
        permissionMode: 'fullAccess',
        serviceTier: 'priority',
      },
      maxContextMessages: undefined,
      clientOrigin: 'https://room.ruit.me',
      serverOrigin: 'https://room.ruit.me',
      requestedMode: 'fullAccess',
      requestedModeSource: 'originalTurn',
    });
    assert.equal((calls[0][1] as Message).content, 'use Bing for the next pass');
    assert.equal((calls[0][1] as Message).clientMessageId, 'client-message-1');
    assert.deepEqual((calls[0][1] as Message).codeAgentImageMessageIds, [imageMessage.id]);
    assert.deepEqual(response, { success: true, message: calls[0][1] });
  });

  it('queues a direct personal follow-up with its reply, images and settings and acknowledges the canonical message', async () => {
    const calls: [unknown, Message][] = [];
    const image = message({ id: 'photo', messageType: 'media', content: '',
      mediaAsset: { id: 'asset', kind: 'image', mimeType: 'image/png', byteSize: 3 } });
    const { socket, store, io } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1', personalAgentTaskStatus: 'waiting_input' }),
      headers: roomtalkOriginHeaders,
      messages: [message(), image],
      codeAgentSessionService: {
        startTurn: async () => assert.fail('a supplement must not start directly'),
        queueTurn: async (input, prompt) => {
          calls.push([input, prompt]);
          return { success: true, message: { ...prompt, id: 'persisted', codeAgentQueuedInput: {
            state: 'queued', selectedModel, queuedAt: prompt.timestamp, updatedAt: prompt.timestamp,
          } } };
        },
      },
    });
    const replies: any[] = [];
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1', content: 'Read this too', clientMessageId: 'send-1', imageMessageIds: ['photo'],
      replyToMessageId: 'message-1', model: selectedModel.id, maxContextMessages: 0, codeAgentMode: 'fullAccess',
      codexModel: 'gpt-6.1-terra', codexReasoningEffort: 'xhigh', codexPermissionMode: 'fullAccess', codexServiceTier: 'priority',
    }, (ack: unknown) => replies.push(ack));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][0], {
      roomId: 'room-1', clientId: 'client-1', selectedModel, maxContextMessages: 0,
      codexRunSettings: { model: 'gpt-6.1-terra', reasoningEffort: 'xhigh', permissionMode: 'fullAccess', serviceTier: 'priority' },
      clientOrigin: 'https://room.ruit.me', serverOrigin: 'https://room.ruit.me',
      requestedMode: 'fullAccess', requestedModeSource: 'originalTurn',
    });
    const prompt = calls[0][1];
    assert.equal(prompt.clientMessageId, 'send-1');
    assert.equal(prompt.content, 'Read this too');
    assert.equal(prompt.replyTo?.messageId, 'message-1');
    assert.deepEqual(prompt.codeAgentImageMessageIds, ['photo']);
    assert.equal(replies[0].userMessage.id, 'persisted');
    assert.equal(replies[0].userMessage.codeAgentQueuedInput.state, 'queued');
    assert.deepEqual(replies, [{ success: true, aiStarted: false, userMessage: replies[0].userMessage }]);
    assert.deepEqual(store.appendedMessages, []);
    assert.deepEqual(io.roomEmits, []);
  });

  it('reports personal queue rejection without first saving a plain message', async () => {
    const { socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: {
        startTurn: async () => assert.fail('unexpected direct start'),
        queueTurn: async () => ({ success: false, code: 'PERSONAL_TASK_PAUSED', error: 'Resume the task first' }),
      },
    });
    const replies: unknown[] = [];
    await socket.invoke('send_message_and_ask_ai', { roomId: 'room-1', clientMessageId: 'failed', content: 'later' },
      (ack: unknown) => replies.push(ack));
    assert.deepEqual(replies, [{ success: false, code: 'PERSONAL_TASK_PAUSED', error: 'Resume the task first' }]);
    assert.deepEqual(store.appendedMessages, []);
  });

  it('returns the removed input code on both personal submission paths and on choices', async () => {
    const removed = { success: false, code: 'PERSONAL_INPUT_REMOVED', error: 'This input was removed.' };
    const { socket, store, io } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: {
        queueTurn: async () => removed,
        startTurn: async (input, ack) => {
          assert.equal(input.personalChoice, true);
          ack(removed);
        },
      },
    });
    const replies: unknown[] = [];
    const record = (ack: unknown) => replies.push(ack);
    const input = { roomId: 'room-1', clientMessageId: 'removed', content: 'later' };
    await socket.invoke('send_message_and_ask_ai', input, record);
    await socket.invoke('queue_code_agent_input', input, record);
    await socket.invoke('send_message_and_ask_ai', { ...input, content: '[OpenMuse choice] {}' }, record);
    assert.deepEqual(replies, [removed, removed, removed]);
    assert.deepEqual(store.appendedMessages, []);
    assert.deepEqual(io.roomEmits, []);
  });

  it('checks removed personal input IDs when an image or quoted message no longer exists', async () => {
    const { socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: { queueTurn: async () => assert.fail('invalid input must not be queued') },
    });
    let checks = 0;
    Object.assign(store, {
      async wasPersonalInputRemoved(roomId: string, clientId: string, id: string) {
        assert.equal(roomId, 'room-1');
        assert.equal(clientId, 'client-1');
        checks++;
        return id === 'removed';
      },
    });
    for (const event of ['send_message_and_ask_ai', 'queue_code_agent_input']) {
      for (const clientMessageId of ['removed', 'other']) {
        const replies: unknown[] = [];
        const record = (ack: unknown) => replies.push(ack);
        const input = { roomId: 'room-1', clientMessageId, content: 'later' };
        await socket.invoke(event, { ...input, imageMessageIds: ['missing'] }, record);
        await socket.invoke(event, { ...input, replyToMessageId: 'missing' }, record);
        const removed = { success: false, code: 'PERSONAL_INPUT_REMOVED', error: 'This input was removed.' };
        assert.deepEqual(replies, clientMessageId === 'removed' ? [removed, removed] : [
          { success: false, error: 'Agent image attachment is unavailable' },
          { success: false, error: 'Quoted message not found' },
        ]);
      }
    }
    assert.equal(checks, 8);
    for (const nextRoom of [room({ type: 'codeAgent' }), room({ creatorId: 'other', personalAgentOwnerId: 'other', type: 'codeAgent' })]) {
      store.rooms[0] = nextRoom;
      store.members.clear();
      await socket.invoke('send_message_and_ask_ai', {
        roomId: 'room-1', clientMessageId: 'removed', content: 'later', imageMessageIds: ['missing'],
      }, (ack: any) => assert.equal(ack.code, undefined));
    }
    assert.equal(checks, 8);
    assert.deepEqual(store.appendedMessages, []);
  });

  it('requires a client message ID on both personal submission paths', async () => {
    const { socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: {
        startTurn: async () => assert.fail('unexpected choice'),
        queueTurn: async () => assert.fail('unexpected follow-up'),
      },
    });
    for (const event of ['send_message_and_ask_ai', 'queue_code_agent_input']) {
      for (const clientMessageId of [undefined, '  ']) {
        const replies: unknown[] = [];
        await socket.invoke(event, { roomId: 'room-1', content: 'later', clientMessageId },
          (ack: unknown) => replies.push(ack));
        assert.deepEqual(replies, [{ success: false, error: 'Invalid client message ID' }]);
      }
    }
    assert.deepEqual(store.appendedMessages, []);
  });

  it('does not accept a personal choice through the follow-up queue even with leading whitespace', async () => {
    const { socket } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: { queueTurn: async () => assert.fail('a choice must be confirmed directly') },
    });
    const replies: any[] = [];
    await socket.invoke('queue_code_agent_input', { roomId: 'room-1', clientMessageId: 'id', content: '  [OpenMuse choice] {} ' },
      (ack: unknown) => replies.push(ack));
    assert.equal(replies[0].success, false);
    assert.match(replies[0].error, /choice/i);
  });

  it('only acknowledges a personal choice with the confirmed row, including a replay of the same client ID', async () => {
    const content = '[OpenMuse choice] {"panelId":"p","threadId":"room-1","candidateSetVersion":1,"optionId":"a"}';
    const confirmed = message({ id: 'saved', content, clientMessageId: 'choose', turnId: 'turn' });
    const accepted = { success: true, messageId: 'answer', userMessage: confirmed };
    const outcomes = [{ success: false, error: 'Choice expired' }, { success: true }, accepted, { success: true, userMessage: confirmed }];
    const { socket, store, io } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      codeAgentSessionService: {
        queueTurn: async () => assert.fail('a choice must not be queued'),
        startTurn: async (input, ack) => {
          assert.equal(input.personalChoice, true);
          assert.equal(input.promptMessage.id, input.promptMessageId);
          assert.equal(input.promptMessage.content, content);
          assert.equal(input.promptMessage.clientMessageId, 'choose');
          ack(outcomes.shift());
        },
      },
    });
    const replies: any[] = [];
    for (let i = 0; i < 4; i++) {
      await socket.invoke('send_message_and_ask_ai', { roomId: 'room-1', clientMessageId: 'choose', content: '  ' + content },
        (ack: unknown) => replies.push(ack));
    }
    assert.deepEqual(replies[0], { success: false, error: 'Choice expired' });
    assert.equal(replies[1].success, false);
    const success = { success: true, userMessage: confirmed, aiStarted: true, aiMessageId: 'answer' };
    assert.deepEqual(replies.slice(2), [success, { ...success, aiMessageId: undefined }]);
    assert.deepEqual(store.appendedMessages, []);
    assert.deepEqual(io.roomEmits, []);
  });

  it('rejects implicit personal reruns and edits to or from a choice before changing history', async () => {
    const choice = '  [OpenMuse choice] {}';
    const { socket, store, io } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      messages: [message(), message({ id: 'choice', content: choice }), message({ id: 'answer', messageType: 'ai', clientId: 'ai_assistant' })],
      codeAgentSessionService: { startTurn: async () => assert.fail('unexpected replay') },
    });
    const replies: any[] = [];
    const record = (ack: unknown) => replies.push(ack);
    await socket.invoke('ask_ai', { roomId: 'room-1' }, record);
    await socket.invoke('ask_ai', { roomId: 'room-1', retryForMessageId: 'choice' }, record);
    await socket.invoke('edit_message_and_ask_ai', { roomId: 'room-1', messageId: 'answer', newContent: 'overwrite' }, record);
    await socket.invoke('edit_message_and_ask_ai', { roomId: 'room-1', messageId: 'message-1', newContent: choice }, record);
    await socket.invoke('edit_message_and_ask_ai', { roomId: 'room-1', messageId: 'choice', newContent: 'normal text' }, record);
    await socket.invoke('edit_message_and_ask_ai', { roomId: 'room-1', messageId: 'message-1', newContent: ' \n ' }, record);
    assert.deepEqual(replies.map(reply => reply.success), [false, false, false, false, false, false]);
    assert.deepEqual(store.truncateBeforeCalls, []);
    assert.deepEqual(store.editAndTruncateCalls, []);
    assert.deepEqual(io.roomEmits, []);
  });

  it('rejects code-agent image links that are not owned by the requesting client', async () => {
    let queueCalls = 0;
    const codeAgentSessionService = {
      async queueTurn() {
        queueCalls++;
        return { success: true };
      },
    };
    const foreignImage = message({
      id: 'foreign-image-message',
      clientId: 'client-2',
      messageType: 'media',
      content: '',
      mediaAsset: { id: 'foreign-asset', kind: 'image', mimeType: 'image/png', byteSize: 3 },
    });
    const { socket } = createHarness({
      currentRoom: room({ type: 'codeAgent', codeAgentStatus: 'running' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
      messages: [foreignImage],
    });

    let response: unknown;
    await socket.invoke('queue_code_agent_input', {
      roomId: 'room-1',
      content: 'inspect this',
      model: selectedModel.id,
      imageMessageIds: [foreignImage.id],
    }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(response, { success: false, error: 'Agent image attachment is unavailable' });
    assert.equal(queueCalls, 0);
  });

  it('passes Codex model and reasoning settings to code-agent session service for Codex-backed rooms', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        const callback = args[1] as ((response: { success: boolean; messageId?: string }) => void) | undefined;
        callback?.({ success: true, messageId: 'codex-ai-1' });
        return { success: true, messageId: 'codex-ai-1' };
      },
    };
    const { socket } = createHarness({
      currentRoom: room({ type: 'codeAgent', codeAgentBackend: 'codex' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
    });

    await socket.invoke('ask_ai', {
      roomId: 'room-1',
      model: selectedModel.id,
      codexModel: 'gpt-6.2-sol',
      codexReasoningEffort: 'high',
      codexPermissionMode: 'fullAccess',
      codexServiceTier: 'priority',
    });

    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0][0] as any).codexRunSettings, {
      model: 'gpt-6.2-sol',
      reasoningEffort: 'high',
      permissionMode: 'fullAccess',
      serviceTier: 'priority',
    });
  });

  it('reports code-agent unavailability without falling back to ordinary chat AI', async () => {
    const { socket, store } = createHarness({ currentRoom: room({ type: 'codeAgent' }) });

    let response: unknown;
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(response, { success: false, error: 'Workspace is unavailable' });
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(store.assistantRuns.length, 0);
  });

  it('executes a claimed durable assistant run and projects one terminal transaction', async () => {
    const placeholder = message({
      id: 'queued-ai-message',
      clientId: 'ai_assistant',
      content: '',
      messageType: 'ai',
      status: 'streaming',
    });
    const { io, store } = createHarness({ messages: [message(), placeholder], autoRun: false });
    const run = claimedAssistantRun();
    store.assistantRuns.push(run);

    await executeAssistantRun(
      {
        run: run as any,
        token: { workerId: 'worker-1', generation: 1 },
        phase: 'execute',
      },
      {
        io: io as any,
        store: store as any,
        socketLogger: logger as any,
        openaiLogger: logger as any,
        getAIClientForModel: () => {
          throw new Error('E2E fake worker should not request a real client');
        },
      },
      { signal: new AbortController().signal, maxAttempts: 10 },
    );

    assert.equal(store.upsertedMessages.at(-1)?.id, 'queued-ai-message');
    assert.equal(store.upsertedMessages.at(-1)?.status, 'complete');
    assert.equal(store.assistantRuns[0].status, 'complete');
    assert.equal(store.projectionAttempts, 1);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_chunk'), true);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_end'), true);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_error'), false);
  });

  it('continues terminal notifications when room update delivery fails after commit', async () => {
    const { socket, store } = createHarness({ autoRun: false });
    await socket.invoke('ask_ai', { roomId: 'room-1' });
    const run = store.assistantRuns[0];
    Object.assign(run, { status: 'running', generation: 1, leaseOwner: 'worker-1' });
    const delivered: string[] = [];
    await executeAssistantRun(
      { run, token: { workerId: 'worker-1', generation: 1 }, phase: 'execute' },
      {
        store: store as any,
        socketLogger: logger as any,
        openaiLogger: logger as any,
        eventPublisher: { async emit(_target, event) {
          if (event === 'room_updated') throw new Error('transient publish failed');
          delivered.push(event);
        } },
        getAIClientForModel: () => { throw new Error('unexpected provider'); },
      },
      { signal: new AbortController().signal, maxAttempts: 10 },
    );
    assert.equal(store.assistantRuns[0].status, 'complete');
    assert.deepEqual(delivered.slice(-2), ['ai_stream_end', 'ai_cost_total']);
  });

  it('executes and prices a queued run from its durable model snapshot', async () => {
    const durableModel: AIModelOption = {
      id: 'retired-model',
      apiModel: 'provider/retired-model',
      provider: 'openrouter',
      label: 'Retired Model',
      description: 'Model configuration captured when the run was queued',
      pricing: {
        currency: 'USD',
        inputPerMillion: 7,
        outputPerMillion: 11,
      },
    };
    const placeholder = message({
      id: 'queued-ai-message',
      clientId: 'ai_assistant',
      content: '',
      messageType: 'ai',
      status: 'streaming',
    });
    const { io, store } = createHarness({ messages: [message(), placeholder], autoRun: false });
    const run = claimedAssistantRun({
      modelId: durableModel.id,
      apiModel: durableModel.apiModel,
      provider: durableModel.provider,
      requestPayload: {
        schemaVersion: 1,
        model: durableModel,
        roleName: 'Archived Assistant',
        systemPrompt: 'Use the queued instructions.',
        contextMessages: [message()],
      },
    });
    store.assistantRuns.push(run);

    await executeAssistantRun(
      {
        run: run as any,
        token: { workerId: 'worker-1', generation: 1 },
        phase: 'execute',
      },
      {
        io: io as any,
        store: store as any,
        socketLogger: logger as any,
        openaiLogger: logger as any,
        getAIClientForModel: () => {
          throw new Error('E2E fake worker should not request a real client');
        },
      },
      { signal: new AbortController().signal, maxAttempts: 10 },
    );

    const terminal = store.upsertedMessages.at(-1);
    assert.equal(terminal?.username, 'Archived Assistant');
    assert.equal(terminal?.aiModel?.id, durableModel.id);
    assert.equal(terminal?.cost?.inputPerMillion, 7);
    assert.equal(terminal?.cost?.outputPerMillion, 11);
  });

  it('rejects a stale generation at terminal staging without overwriting the replacement run', async () => {
    const placeholder = message({
      id: 'queued-ai-message',
      clientId: 'ai_assistant',
      content: '',
      messageType: 'ai',
      status: 'streaming',
    });
    const { io, store } = createHarness({ messages: [message(), placeholder], autoRun: false });
    const replacement = claimedAssistantRun({ generation: 2, leaseOwner: 'replacement-worker' });
    store.assistantRuns.push(replacement);

    await executeAssistantRun(
      {
        run: claimedAssistantRun({ generation: 1, leaseOwner: 'stale-worker' }) as any,
        token: { workerId: 'stale-worker', generation: 1 },
        phase: 'execute',
      },
      {
        io: io as any,
        store: store as any,
        socketLogger: logger as any,
        openaiLogger: logger as any,
        getAIClientForModel: () => {
          throw new Error('E2E fake worker should not request a real client');
        },
      },
      { signal: new AbortController().signal, maxAttempts: 10 },
    );

    assert.equal(store.assistantRuns[0].status, 'running');
    assert.equal(store.assistantRuns[0].generation, 2);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_end'), false);
    assert.ok(io.roomEmits
      .filter(event => event.event === 'ai_chunk')
      .every(event => (event.args[0] as any).generation === 1));
  });

  it('uses only the current message when the room AI context limit is zero', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const createCalls: any[] = [];
    const openAIClient = {
      chat: {
        completions: {
          create: async (request: any) => {
            createCalls.push(request);
            return asyncIterable([
              { choices: [{ delta: { content: 'limited response' } }] },
              { choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } },
            ]);
          },
        },
      },
    };
    const previousMessage = message({
      id: 'old-message',
      content: 'old prompt',
      timestamp: '2026-05-03T00:00:00.000Z',
    });
    const currentMessage = message({
      id: 'current-message',
      content: 'current prompt',
      timestamp: '2026-05-03T00:01:00.000Z',
    });
    const { socket } = createHarness({
      messages: [previousMessage, currentMessage],
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id, maxContextMessages: 0 });

    const providerMessages = createCalls[0].messages as Array<{ role: string; content: string }>;
    const userMessages = providerMessages.filter(item => item.role === 'user');
    assert.equal(userMessages.length, 1);
    assert.match(String(userMessages[0].content), /current prompt/);
    assert.doesNotMatch(String(userMessages[0].content), /old prompt/);
  });

  it('keeps ordinary role prompts unchanged and does not expose UI tools', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const createCalls: any[] = [];
    const openAIClient = {
      chat: {
        completions: {
          create: (request: any) => {
            createCalls.push(request);
            return asyncIterable([
              { choices: [{ delta: { content: 'hello' } }] },
              { choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6, cost: 0.000123 } },
            ]);
          },
        },
      },
    };
    const { socket, store } = createHarness({
      messages: [message({ content: 'hi' })],
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', {
      roomId: 'room-1',
      model: selectedModel.id,
      roleName: 'Assistant',
      systemPrompt: 'You are a helpful, creative, friendly assistant. Respond concisely and clearly.',
    });

    const providerMessages = createCalls[0].messages as Array<{ role: string; content: string }>;
    assert.equal(providerMessages[0].content, 'You are a helpful, creative, friendly assistant. Respond concisely and clearly.');
    assert.equal(createCalls[0].tools, undefined);
    assert.equal(createCalls[0].tool_choice, undefined);
    const terminal = store.assistantRuns[0].terminalPayload;
    assert.equal(terminal.metadata.reportedCostUsd, 0.000123);
    assert.ok(decodeAssistantRunTerminalPayload(terminal, {
      roomId: 'room-1', messageId: terminal.message.id, model: selectedModel,
    }));
    assert.doesNotMatch(String(providerMessages[0].content), /latest user message is exactly "hi"/);
  });

  it('stages a reported charge even when cache and total counters disagree with the token breakdown', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const usage = {
      prompt_tokens: 100, completion_tokens: 25, total_tokens: 120,
      prompt_tokens_details: { cached_tokens: 400 }, cost: 0.000123,
    };
    const client = { chat: { completions: { create: () => asyncIterable([
      { choices: [{ delta: { content: 'Answer' } }] },
      { choices: [], usage },
    ]) } } };
    const { socket, store } = createHarness({ aiClientWrapper: { provider: 'deepseek', client } });
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id });

    const terminal = store.assistantRuns[0].terminalPayload;
    assert.ok(decodeAssistantRunTerminalPayload(terminal, {
      roomId: 'room-1', messageId: terminal.message.id, model: selectedModel,
    }));
    assert.equal(terminal.message.usage.totalTokens, 125);
    assert.equal(terminal.message.usage.cachedPromptTokens, 100);
    assert.equal(terminal.message.cost.totalUsd, usage.cost);
  });

  it('includes the automatic A2UI hi demo trigger for the A2UI demo role', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const createCalls: any[] = [];
    const openAIClient = {
      chat: {
        completions: {
          create: (request: any) => {
            createCalls.push(request);
            return asyncIterable([
              { choices: [{ delta: { content: 'demo' } }] },
              { choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } },
            ]);
          },
        },
      },
    };
    const { socket } = createHarness({
      messages: [message({ content: 'hi' })],
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', {
      roomId: 'room-1',
      model: selectedModel.id,
      roleName: 'A2UI Demo',
      systemPrompt: 'You are an A2UI streaming demo assistant.',
    });

    const providerMessages = createCalls[0].messages as Array<{ role: string; content: string }>;
    assert.match(String(providerMessages[0].content), /latest user message is exactly "hi"/);
  });

  it('streams A2UI updates from OpenAI-compatible tool calls before stream end', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const createCalls: any[] = [];
    const openAIClient = {
      chat: {
        completions: {
          create: async (request: any) => {
            createCalls.push(request);
            if (createCalls.length === 1) {
              return asyncIterable([
                { choices: [{ delta: { content: 'Preparing a UI. ' } }] },
                {
                  choices: [{
                    delta: {
                      tool_calls: [{
                        index: 0,
                        id: 'call_a2ui_1',
                        type: 'function',
                        function: {
                          name: 'a2ui_update',
                          arguments: a2uiToolArgs,
                        },
                      }],
                    },
                  }],
                },
                { choices: [{ finish_reason: 'tool_calls', delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
              ]);
            }

            return asyncIterable([
              { choices: [{ delta: { content: 'The UI is live.' } }] },
              { choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 } },
            ]);
          },
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id, systemPrompt: 'Use A2UI for visual answers.' });

    assert.equal(createCalls.length, 2);
    assert.equal('temperature' in createCalls[0], false);
    assert.equal(createCalls[0].tools?.[0]?.function?.name, 'a2ui_update');
    assert.equal(createCalls[1].messages.some((message: any) => message.role === 'tool'), true);
    const a2uiUpdateIndex = io.roomEmits.findIndex(event => event.event === 'a2ui_update');
    const streamEndIndex = io.roomEmits.findIndex(event => event.event === 'ai_stream_end');
    assert.ok(a2uiUpdateIndex !== -1 && streamEndIndex !== -1 && a2uiUpdateIndex < streamEndIndex);
    assert.equal(store.upsertedMessages[1].content, 'Preparing a UI. The UI is live.');
    assert.equal(store.upsertedMessages[1].uiPayload?.messages.length, 2);
    assert.equal(store.upsertedMessages[1].usage?.promptTokens, 16);
    assert.equal(store.upsertedMessages[1].usage?.completionTokens, 9);
  });

  it('streams A2UI updates from Anthropic tool_use blocks before stream end', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const streamCalls: any[] = [];
    const anthropicClient = {
      messages: {
        stream: (request: any) => {
          streamCalls.push(request);
          if (streamCalls.length === 1) {
            return {
              ...asyncIterable([
                { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1 } } },
                { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Building the surface. ' } },
                { type: 'message_delta', usage: { output_tokens: 7 } },
              ]),
              finalMessage: async () => ({
                content: [
                  { type: 'text', text: 'Building the surface. ' },
                  { type: 'tool_use', id: 'toolu_a2ui_1', name: 'a2ui_update', input: JSON.parse(a2uiToolArgs) },
                ],
                usage: { input_tokens: 12, output_tokens: 7 },
              }),
            };
          }

          return {
            ...asyncIterable([
              { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } },
            ]),
            finalMessage: async () => ({
              content: [{ type: 'text', text: 'Done.' }],
              usage: { input_tokens: 8, output_tokens: 3 },
            }),
          };
        },
      },
    };
    const { io, socket, store } = createHarness({
      model: { ...anthropicModel, apiModel: 'claude-opus-5-6' },
      aiClientWrapper: { provider: 'anthropic', client: anthropicClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: anthropicModel.id, systemPrompt: 'Use A2UI for visual answers.' });

    assert.equal(streamCalls.length, 2);
    assert.deepEqual(streamCalls[0].thinking, { type: 'adaptive' });
    assert.equal(streamCalls[0].tools?.[0]?.name, 'a2ui_update');
    assert.equal(streamCalls[1].messages.some((message: any) =>
      message.role === 'user' && Array.isArray(message.content) && message.content.some((block: any) => block.type === 'tool_result')
    ), true);
    const a2uiUpdateIndex = io.roomEmits.findIndex(event => event.event === 'a2ui_update');
    const streamEndIndex = io.roomEmits.findIndex(event => event.event === 'ai_stream_end');
    assert.ok(a2uiUpdateIndex !== -1 && streamEndIndex !== -1 && a2uiUpdateIndex < streamEndIndex);
    assert.equal(store.upsertedMessages[1].content, 'Building the surface. Done.');
    assert.equal(store.upsertedMessages[1].uiPayload?.messages.length, 2);
    assert.equal(store.upsertedMessages[1].usage?.promptTokens, 20);
    assert.equal(store.upsertedMessages[1].usage?.completionTokens, 10);
  });

  it('retains cumulative Anthropic usage if the stream ends before message_stop', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const client = {
      messages: {
        stream: () => ({
          ...asyncIterable([
            { type: 'message_start', message: { usage: {
              input_tokens: 1234, output_tokens: 1, cache_read_input_tokens: 10000, cache_creation_input_tokens: 100,
            } } },
            { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Spring is here.' } },
            { type: 'message_delta', usage: { output_tokens: 12 } },
            { type: 'message_delta', usage: { input_tokens: null, output_tokens: 26, cache_read_input_tokens: null } },
          ]),
          finalMessage: async () => { throw new Error('Stream ended without a message'); },
        }),
      },
    };
    const { socket, store } = createHarness({ model: anthropicModel, aiClientWrapper: { provider: 'anthropic', client } });
    await socket.invoke('ask_ai', { roomId: 'room-1', model: anthropicModel.id });

    const finalMessage = store.upsertedMessages[1];
    assert.equal(finalMessage.status, 'error');
    assert.equal(finalMessage.usage?.source, 'reported');
    assert.equal(finalMessage.usage?.promptTokens, 11334);
    assert.equal(finalMessage.usage?.completionTokens, 26);
    assert.equal(finalMessage.usage?.cachedPromptTokens, 10000);
    assert.equal(finalMessage.cost?.estimated, false);
  });

  it('treats premature provider close after streamed content as a completed AI response', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const openAIClient = {
      chat: {
        completions: {
          create: () => ({
            async *[Symbol.asyncIterator]() {
              yield { choices: [{ delta: { content: 'complete-looking response' } }] };
              throw new Error('Premature close');
            },
          }),
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id });

    assert.equal(store.upsertedMessages.length, 2);
    assert.equal(store.upsertedMessages[0].status, 'streaming');
    assert.equal(store.upsertedMessages[1].status, 'complete');
    assert.equal(store.upsertedMessages[1].content, 'complete-looking response');
    assert.equal(store.upsertedMessages[1].usage?.source, 'estimated');
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_error'), false);
    const streamEnd = io.roomEmits.find(event => event.event === 'ai_stream_end');
    assert.ok(streamEnd);
    assert.equal((streamEnd.args[0] as any).content, 'complete-looking response');
    assert.equal((streamEnd.args[0] as any).completedAfterPrematureClose, true);
  });

  it('preserves reported usage when a stream closes prematurely after the usage chunk', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const openAIClient = {
      chat: {
        completions: {
          create: () => ({
            async *[Symbol.asyncIterator]() {
              yield { choices: [{ delta: { content: 'complete-looking response' } }] };
              yield {
                choices: [],
                usage: {
                  prompt_tokens: 100,
                  completion_tokens: 10,
                  total_tokens: 110,
                  prompt_cache_hit_tokens: 86,
                  prompt_cache_miss_tokens: 14,
                },
              };
              throw new Error('Premature close');
            },
          }),
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id });

    const finalMessage = store.upsertedMessages[1];
    assert.equal(finalMessage.status, 'complete');
    assert.equal(finalMessage.usage?.source, 'reported');
    assert.equal(finalMessage.usage?.cacheHitRate, 0.86);
    assert.equal(finalMessage.cost?.estimated, false);
    const streamEnd = io.roomEmits.find(event => event.event === 'ai_stream_end');
    assert.ok(streamEnd);
    assert.equal((streamEnd.args[0] as any).usage.source, 'reported');
    assert.equal((streamEnd.args[0] as any).completedAfterPrematureClose, true);
  });

  it('persists partial provider-error usage and updates the room cost projection', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const openAIClient = {
      chat: {
        completions: {
          create: () => ({
            async *[Symbol.asyncIterator]() {
              yield { choices: [{ delta: { content: 'partially generated answer' } }] };
              throw new Error('provider stream reset');
            },
          }),
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id });

    const finalMessage = store.upsertedMessages[1];
    assert.equal(finalMessage.status, 'error');
    assert.match(finalMessage.content, /partially generated answer/);
    assert.equal(finalMessage.usage?.source, 'estimated');
    assert.ok((finalMessage.cost?.totalUsd || 0) > 0);
    const streamError = io.roomEmits.find(event => event.event === 'ai_stream_error');
    assert.ok(streamError);
    assert.equal((streamError.args[0] as any).persisted, true);
    assert.equal((streamError.args[0] as any).message.cost.totalUsd, finalMessage.cost?.totalUsd);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_cost_total'), true);
  });

  it('rejects AI requests from clients without room access', async () => {
    const { io, socket, store } = createHarness({ clientId: 'client-2' });
    store.members.clear();

    let response: unknown;
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(response, { success: false, error: 'You are not authorized to access this room' });
    assert.deepEqual(socket.emitted, [{ event: 'error', args: [{ message: 'You are not authorized to access this room' }] }]);
    assert.deepEqual(io.roomEmits, []);
  });

  it('emits an error and does not stream when the placeholder cannot be persisted', async () => {
    const { io, socket, store } = createHarness({ rejectSaves: true });

    let response: unknown;
    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.upsertedMessages.length, 1);
    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_chunk'), false);
    assert.deepEqual(io.roomEmits, [{
      roomId: 'room-1',
      event: 'ai_stream_error',
      args: [{
        messageId: store.upsertedMessages[0].id,
        error: 'Sorry, unable to queue the AI response.',
        roomId: 'room-1',
        persisted: false,
      }],
    }]);
    assert.deepEqual(response, { success: false, error: 'Unable to queue AI response' });
  });

  it('retries a staged terminal projection without calling the AI provider twice', async () => {
    process.env.E2E_FAKE_AI = 'false';
    let providerCalls = 0;
    const openAIClient = {
      chat: {
        completions: {
          create: () => {
            providerCalls += 1;
            return asyncIterable([
              { choices: [{ delta: { content: 'durable answer' } }] },
              { choices: [{ delta: {}, finish_reason: 'stop' }] },
            ]);
          },
        },
      },
    };
    const { io, socket, store } = createHarness({
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
      rejectSaveNumbers: [1],
    });

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id });

    assert.equal(providerCalls, 1);
    assert.equal(store.assistantRuns[0].status, 'finalizing');
    assert.equal(store.assistantRuns[0].terminalPayload.message.content, 'durable answer');
    assert.equal(store.messages[1].status, 'streaming');
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_end'), false);

    const pendingError = io.roomEmits.find(event => event.event === 'ai_stream_error');
    assert.equal((pendingError?.args[0] as any)?.persisted, false);
    assert.equal((pendingError?.args[0] as any)?.messageId, store.messages[1].id);

    const staged = store.assistantRuns[0];
    await executeAssistantRun(
      {
        run: staged,
        token: { workerId: staged.leaseOwner, generation: staged.generation },
        phase: 'project',
      },
      {
        io: io as any,
        store: store as any,
        socketLogger: logger as any,
        openaiLogger: logger as any,
        getAIClientForModel: () => {
          providerCalls += 1;
          throw new Error('projection retry must not call the provider');
        },
      },
      { signal: new AbortController().signal, maxAttempts: 10 },
    );

    assert.equal(providerCalls, 1);
    assert.equal(store.assistantRuns[0].status, 'complete');
    assert.equal(store.messages[1].status, 'complete');
    assert.equal(store.messages[1].content, 'durable answer');
    assert.equal(io.roomEmits.filter(event => event.event === 'ai_stream_end').length, 1);
  });

  it('reuses the generated result after a transient PostgreSQL staging failure', async () => {
    process.env.E2E_FAKE_AI = 'false';
    let calls = 0;
    const { socket, store, executeNextRun } = createHarness({
      autoRun: false,
      aiClientWrapper: { provider: 'deepseek', client: { chat: { completions: {
        create() {
          calls++;
          return asyncIterable([{ choices: [{ delta: { content: 'generated once' } }] }]);
        },
      } } } },
    });
    await socket.invoke('ask_ai', { roomId: 'room-1' });
    const stage = store.stageAssistantRunTerminal.bind(store);
    let stages = 0;
    store.stageAssistantRunTerminal = async (...args) => {
      if (++stages === 1) throw Object.assign(new Error('connection dropped'), { code: 'ECONNRESET' });
      return stage(...args);
    };
    await executeNextRun();
    assert.equal(calls, 1);
    assert.equal(stages, 2);
    assert.equal(store.messages.at(-1)?.content, 'generated once');
    assert.equal(store.projectionAttempts, 1);
  });

  for (const workspace of [false, true]) {
    it(`does not retry an already removed answer in a ${workspace ? 'workspace' : 'chat'} room`, async () => {
      let starts = 0;
      const { socket, store } = createHarness({
        currentRoom: workspace ? room({ type: 'codeAgent' }) : room(),
        codeAgentSessionService: { startTurn: async () => { starts++; } },
      });
      store.messages.push(message({ id: 'old-answer', messageType: 'ai', clientId: 'ai_assistant', status: 'complete' }));
      store.truncateBeforeMessage = async () => ({
        targetFound: false, messages: [message({ content: 'another prompt' })], room: room(),
      });
      let ack: unknown;
      await socket.invoke('ask_ai', { roomId: 'room-1', retryForMessageId: 'old-answer' },
        (result: unknown) => { ack = result; });
      assert.deepEqual(ack, { success: false, error: 'Message not found' });
      assert.equal(starts, 0);
      assert.equal(store.assistantRuns.length, 0);
    });
  }

  it('passes the original personal retry or edit target to the session without changing history at the socket', async () => {
    const calls: unknown[] = [];
    const original = [
      message({ turnId: 'original' }),
      message({ id: 'answer', messageType: 'ai', clientId: 'ai_assistant', status: 'complete', turnId: 'original' }),
      message({ id: 'legacy' }),
    ];
    const { socket, store, io } = createHarness({
      currentRoom: room({ type: 'codeAgent', personalAgentOwnerId: 'client-1' }),
      messages: original,
      headers: roomtalkOriginHeaders,
      codeAgentSessionService: {
        startTurn: async (input, ack) => {
          calls.push(input);
          ack(input.personalReplacement?.kind === 'retry'
            ? { success: true, messageId: 'new-answer' }
            : { success: false, error: 'Task is paused' });
        },
      },
    });
    const request = {
      roomId: 'room-1', model: selectedModel.id, maxContextMessages: 0, turnId: 'untrusted',
      codexModel: 'gpt-6.1-terra', codexReasoningEffort: 'xhigh', codexPermissionMode: 'fullAccess', codexServiceTier: 'priority',
    };
    const replies: unknown[] = [];
    const record = (ack: unknown) => replies.push(ack);
    await socket.invoke('ask_ai', { ...request, retryForMessageId: 'answer' }, record);
    await socket.invoke('edit_message_and_ask_ai', { ...request, messageId: 'message-1', expectedTurnId: 'original', newContent: 'other' }, record);
    await socket.invoke('edit_message_and_ask_ai', { ...request, messageId: 'legacy', expectedTurnId: null, newContent: 'renewed' }, record);
    for (const expectedTurnId of ['old', null, undefined]) {
      await socket.invoke('edit_message_and_ask_ai', { ...request, messageId: 'message-1', expectedTurnId, newContent: 'late edit' }, record);
      assert.deepEqual(replies.pop(), { success: false, error: 'This message has changed. Refresh before editing.' });
    }
    const turn = {
      roomId: 'room-1', clientId: 'client-1', selectedModel, maxContextMessages: 0,
      codexRunSettings: { model: 'gpt-6.1-terra', reasoningEffort: 'xhigh', permissionMode: 'fullAccess', serviceTier: 'priority' },
      clientOrigin: 'https://room.ruit.me', serverOrigin: 'https://room.ruit.me',
    };
    assert.deepEqual(calls, [
      { ...turn, personalReplacement: { kind: 'retry', messageId: 'answer', turnId: 'original' } },
      { ...turn, personalReplacement: { kind: 'edit', messageId: 'message-1', turnId: 'original', content: 'other' } },
      { ...turn, personalReplacement: { kind: 'edit', messageId: 'legacy', content: 'renewed' } },
    ]);
    assert.deepEqual(replies, [
      { success: true, messageId: 'new-answer' },
      { success: false, error: 'Task is paused' },
      { success: false, error: 'Task is paused' },
    ]);
    assert.deepEqual(store.truncateBeforeCalls, []);
    assert.deepEqual(store.editAndTruncateCalls, []);
    assert.deepEqual(store.messages, original);
    assert.deepEqual(io.roomEmits, []);
  });

  it('truncates retry history before upserting the replacement AI message', async () => {
    const { socket, store } = createHarness();
    const staleAI = message({
      id: 'ai-old',
      clientId: 'ai_assistant',
      content: 'old answer',
      messageType: 'ai',
      status: 'complete',
    });
    const newerUser = message({ id: 'message-after-ai', content: 'newer message' });
    store.messages = [message(), staleAI, newerUser];

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id, retryForMessageId: 'ai-old' });

    assert.deepEqual(store.truncateBeforeCalls, [{ roomId: 'room-1', messageId: 'ai-old' }]);
    assert.equal(store.savedHistories.length, 0);
    assert.deepEqual(store.messages.map(item => item.id), ['message-1', store.upsertedMessages[1].id]);
    assert.equal(store.messages[1].status, 'complete');
  });

  it('truncates edit history through the edited message before generating', async () => {
    const { socket, store } = createHarness();
    const editedUser = message({ id: 'message-edited', content: 'edited prompt' });
    const staleAI = message({
      id: 'ai-stale',
      clientId: 'ai_assistant',
      content: 'stale answer',
      messageType: 'ai',
      status: 'complete',
    });
    store.messages = [message(), editedUser, staleAI];

    await socket.invoke('ask_ai', { roomId: 'room-1', model: selectedModel.id, editedMessageId: 'message-edited' });

    assert.deepEqual(store.truncateAfterCalls, [{ roomId: 'room-1', messageId: 'message-edited' }]);
    assert.equal(store.savedHistories.length, 0);
    assert.equal(store.messages[2].status, 'complete');
    assert.equal(store.messages[2].content, expectedE2EFakeContent('edited prompt'));
  });

  it('checks posting permission before edit-and-ask can truncate history', async () => {
    const { socket, store } = createHarness({
      currentRoom: room({ postingSchedule: { enabled: true, timezone: 'UTC', windows: [] } }),
    });
    const replies: unknown[] = [];
    await socket.invoke('edit_message_and_ask_ai', {
      roomId: 'room-1', messageId: 'message-1', newContent: 'replacement',
    }, (reply: unknown) => replies.push(reply));

    assert.deepEqual(replies, [{ success: false, error: 'Posting closed' }]);
    assert.deepEqual(store.editAndTruncateCalls, []);
  });

  it('leaves both the prompt and answer untouched if edit-and-ask cannot spend credits', async () => {
    const { socket, store, io } = createHarness();
    const original = [message(), message({ id: 'answer', clientId: 'ai_assistant', messageType: 'ai' })];
    store.messages = original;
    const account = await store.getAccountEntitlementByClientId();
    store.getAccountEntitlementByClientId = async () => ({ ...account, creditBalanceUsd: -5 });
    const replies: any[] = [];
    await socket.invoke('edit_message_and_ask_ai', {
      roomId: 'room-1', messageId: 'message-1', newContent: 'replacement',
    }, (reply: unknown) => replies.push(reply));

    assert.match(replies[0].error, /-\$5 limit/);
    assert.deepEqual(store.editAndTruncateCalls, []);
    assert.deepEqual(store.messages, original);
    assert.deepEqual(io.roomEmits, []);
  });

  for (const edit of [true, false]) {
    it(`preserves existing history if queueing the ${edit ? 'edited' : 'retried'} answer fails`, async () => {
      const { socket, store, io } = createHarness({ rejectSaves: true });
      const original = [message(), message({ id: 'answer', clientId: 'ai_assistant', messageType: 'ai' })];
      store.messages = original;
      const replies: any[] = [];
      await socket.invoke(edit ? 'edit_message_and_ask_ai' : 'ask_ai', {
        roomId: 'room-1',
        ...(edit ? { messageId: 'message-1', newContent: 'replacement' } : { retryForMessageId: 'answer' }),
      }, (reply: unknown) => replies.push(reply));
      assert.equal(replies[0].success, false);
      assert.deepEqual(store.messages, original);
      assert.deepEqual(store.assistantRuns, []);
      assert.equal(io.roomEmits.some(item => item.event === 'message_history_invalidated'), false);
    });
  }

  it('edits, truncates, and starts AI generation in one event', async () => {
    const { io, socket, store } = createHarness();
    const editedUser = message({ id: 'message-edited', content: 'original prompt' });
    const staleAI = message({
      id: 'ai-stale',
      clientId: 'ai_assistant',
      content: 'stale answer',
      messageType: 'ai',
      status: 'complete',
    });
    store.messages = [message(), editedUser, staleAI];

    let response: unknown;
    await socket.invoke('edit_message_and_ask_ai', {
      roomId: 'room-1',
      messageId: 'message-edited',
      newContent: 'edited prompt',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(store.editAndTruncateCalls, [{ roomId: 'room-1', messageId: 'message-edited', newContent: 'edited prompt' }]);
    assert.equal(store.savedHistories.length, 0);
    assert.equal(store.messages.find(item => item.id === 'message-edited')?.content, 'edited prompt');
    const historyInvalidatedEvent = io.roomEmits.find(event => event.event === 'message_history_invalidated');
    assert.deepEqual(historyInvalidatedEvent?.args[0], {
      roomId: 'room-1',
      reason: 'edit-and-ask-truncated',
    });
    assert.deepEqual(store.messages.map(item => item.id), ['message-1', 'message-edited', store.upsertedMessages[0].id]);
    assert.equal(store.messages[2].status, 'complete');
    assert.equal(store.messages[2].content, expectedE2EFakeContent('edited prompt'));
    assert.deepEqual(response, { success: true, messageId: store.upsertedMessages[0].id });
  });

  it('edits, truncates, and routes code-agent edit-and-ask to the code-agent session service', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        const callback = args[1] as ((response: { success: boolean; messageId?: string }) => void) | undefined;
        callback?.({ success: true, messageId: 'code-agent-ai-edit-1' });
        return { success: true, messageId: 'code-agent-ai-edit-1' };
      },
    };
    const { io, socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
    });
    const editedUser = message({ id: 'message-edited', content: 'original prompt' });
    const staleTool = message({
      id: 'tool-stale',
      clientId: 'code-agent',
      content: 'stale tool result',
      messageType: 'tool_result',
    });
    store.messages = [message(), editedUser, staleTool];

    let response: unknown;
    await socket.invoke('edit_message_and_ask_ai', {
      roomId: 'room-1',
      messageId: 'message-edited',
      newContent: 'edited prompt',
      model: selectedModel.id,
      roleName: 'Assistant',
      codeAgentMode: 'acceptEdits',
    }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(store.editAndTruncateCalls, [{ roomId: 'room-1', messageId: 'message-edited', newContent: 'edited prompt' }]);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][0], {
      roomId: 'room-1',
      clientId: 'client-1',
      selectedModel,
      maxContextMessages: undefined,
      clientOrigin: 'https://room.ruit.me',
      serverOrigin: 'https://room.ruit.me',
      promptMessage: store.messages.find(message => message.id === 'message-edited'),
      promptMessageId: 'message-edited',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0][0], 'roleName'), false);
    assert.equal(store.messages.find(item => item.id === 'message-edited')?.content, 'edited prompt');
    const historyInvalidatedEvent = io.roomEmits.find(event => event.event === 'message_history_invalidated');
    assert.deepEqual(historyInvalidatedEvent?.args[0], {
      roomId: 'room-1',
      reason: 'edit-and-ask-truncated',
    });
    assert.deepEqual(store.messages.map(item => item.id), ['message-1', 'message-edited']);
    assert.deepEqual(response, { success: true, messageId: 'code-agent-ai-edit-1' });
  });

  it('does not edit code-agent messages when the code-agent session service is unavailable', async () => {
    const { socket, store } = createHarness({ currentRoom: room({ type: 'codeAgent' }) });

    let response: unknown;
    await socket.invoke('edit_message_and_ask_ai', {
      roomId: 'room-1',
      messageId: 'message-1',
      newContent: 'edited prompt',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.deepEqual(response, { success: false, error: 'Workspace is unavailable' });
    assert.deepEqual(store.editAndTruncateCalls, []);
  });

  it('saves a user message before starting AI with prepared history', async () => {
    const { io, socket, store } = createHarness();

    let response: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string } | undefined;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      username: 'Ada',
      avatar: { text: 'A', color: 'primary' },
      clientMessageId: 'client-message-1',
      model: selectedModel.id,
    }, (ack: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string }) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 1);
    const userMessage = store.appendedMessages[0];
    assert.equal(userMessage.clientId, 'client-1');
    assert.equal(userMessage.content, 'fresh prompt');
    assert.equal(userMessage.clientMessageId, 'client-message-1');
    assert.equal(response?.userMessage, userMessage);
    assert.equal(response?.aiMessageId, store.upsertedMessages[0].id);
    assert.equal(response?.aiStarted, true);

    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.equal(store.upsertedMessages[1].content, expectedE2EFakeContent('fresh prompt'));
  });

  for (const workspace of [false, true]) {
    it(`acknowledges concurrent retries with the saved message and starts one ${workspace ? 'workspace turn' : 'chat run'}`, async () => {
      let turns = 0;
      const { socket, store } = createHarness({
        autoRun: false,
        currentRoom: workspace ? room({ type: 'codeAgent' }) : room(),
        codeAgentSessionService: {
          async startTurn(_input, ack) {
            turns++;
            ack({ success: true, messageId: 'agent-answer' });
          },
        },
      });
      const acks: Array<{ userMessage: Message; aiStarted: boolean }> = [];
      const payload = { roomId: 'room-1', content: 'run once', clientMessageId: 'retry-1' };
      await Promise.all([1, 2].map(() => socket.invoke('send_message_and_ask_ai', payload,
        (ack: typeof acks[number]) => acks.push(ack))));
      assert.equal(store.appendedMessages.length, 1);
      assert.equal(workspace ? turns : store.assistantRuns.length, 1);
      assert.deepEqual(acks.map(ack => ack.userMessage.id), Array(2).fill(store.appendedMessages[0].id));
      assert.equal(acks.filter(ack => ack.aiStarted).length, 1);
    });
  }

  it('ends chat context at the saved prompt even if another member posts before the read', async () => {
    const { socket, store } = createHarness({ autoRun: false });
    const read = store.readMessagePageByRoom.bind(store);
    store.readMessagePageByRoom = async (roomId, options) => {
      store.messages.push(message({ id: 'later', clientId: 'other', content: 'unrelated' }));
      return read(roomId, options);
    };
    await socket.invoke('send_message_and_ask_ai', { roomId: 'room-1', content: 'my prompt', maxContextMessages: 2 });
    const [run] = store.assistantRuns;
    assert.deepEqual(run.requestPayload.contextMessages.map((item: Message) => item.id),
      [store.messages[0].id, store.appendedMessages[0].id]);
    assert.equal(run.maxContextMessages, 2);
  });

  it('skips history reads for a prompt with context disabled', async () => {
    const { socket, store } = createHarness({ autoRun: false });
    store.readMessagePageByRoom = async () => { throw new Error('unexpected history read'); };
    await socket.invoke('send_message_and_ask_ai', { roomId: 'room-1', content: 'just this', maxContextMessages: 0 });
    assert.deepEqual(store.assistantRuns[0].requestPayload.contextMessages, store.appendedMessages);
    assert.equal(store.assistantRuns[0].maxContextMessages, 0);
  });

  it('still acknowledges the saved prompt if its history boundary expires', async () => {
    const { socket, store } = createHarness({ autoRun: false });
    store.readMessagePageByRoom = async () => { throw new Error('expired'); };
    const replies: unknown[] = [];
    await socket.invoke('send_message_and_ask_ai', { roomId: 'room-1', content: 'prompt' },
      (ack: unknown) => replies.push(ack));
    assert.deepEqual(replies, [{
      success: true, userMessage: store.appendedMessages[0], aiStarted: false, aiError: 'Unable to load durable AI context',
    }]);
    assert.equal(store.assistantRuns.length, 0);
  });

  for (const provider of ['deepseek', 'anthropic'] as const) {
    it(`sends only explicitly attached images to ${provider} in selection order without persisting signed URLs`, async () => {
      process.env.E2E_FAKE_AI = 'false';
      const calls: any[] = [];
      const client = provider === 'anthropic' ? {
        messages: { stream(input: any) {
          calls.push(input);
          return { ...asyncIterable([]), finalMessage: async () => ({ content: [], usage: { input_tokens: 9, output_tokens: 2 } }) };
        } },
      } : {
        chat: { completions: { create(input: any) {
          calls.push(input);
          return asyncIterable([{ choices: [{ delta: { content: 'seen' } }] }]);
        } } },
      };
      const messages = ['old', 'one', 'two'].map(id => message({
        id, clientId: 'client-1', messageType: 'media', content: '',
        mediaAsset: { id: 'asset-' + id, kind: 'image', mimeType: 'image/jpeg', byteSize: 123 },
      }));
      const { socket, store } = createHarness({
        messages,
        model: { ...selectedModel, provider, apiModel: provider === 'anthropic' ? 'claude-sonnet-5-5' : 'deepseek-flash' },
        aiClientWrapper: { provider, client },
      });
      await socket.invoke('send_message_and_ask_ai', {
        roomId: 'room-1', content: 'compare them', imageMessageIds: ['two', 'one'], maxContextMessages: 0,
      });
      assert.equal(calls.length, 1);
      const content = calls[0].messages.at(-1).content;
      assert.deepEqual(content.map((part: any) => part.type), provider === 'anthropic'
        ? ['image', 'image', 'text'] : ['text', 'image_url', 'image_url']);
      assert.deepEqual(content.filter((part: any) => part.type !== 'text').map((part: any) =>
        part.source?.url || part.image_url?.url), ['two', 'one'].map(id => 'https://storage.example/private/' + id + '?token=temporary'));
      assert.match(content.find((part: any) => part.type === 'text').text, /compare them/);
      assert.doesNotMatch(JSON.stringify(store.assistantRuns), /token=temporary|private\//);
      assert.equal(store.assistantRuns[0].status, 'complete');
    });
  }

  it('keeps provider diagnostics containing temporary image URLs out of logs and stored errors', async (t) => {
    process.env.E2E_FAKE_AI = 'false';
    const logs = t.mock.method(logger, 'error');
    const image = message({ id: 'img', clientId: 'client-1', messageType: 'media', content: '',
      mediaAsset: { id: 'asset', kind: 'image', mimeType: 'image/jpeg', byteSize: 123 } });
    const client = { chat: { completions: { create(input: any) {
      throw new Error('Cannot read ' + input.messages.at(-1).content[1].image_url.url);
    } } } };
    const { socket, store } = createHarness({
      messages: [image], model: { ...selectedModel, apiModel: 'deepseek-flash' },
      aiClientWrapper: { provider: 'deepseek', client },
    });
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1', content: 'inspect', imageMessageIds: ['img'],
    });
    assert.equal(store.assistantRuns[0].terminalPayload.metadata.providerError, 'Image request failed');
    assert.ok(logs.mock.callCount());
    assert.doesNotMatch(JSON.stringify([logs.mock.calls.map(call => call.arguments), store.assistantRuns, store.messages]), /token=temporary|private\//);
  });

  it('rejects replaced or cross-room image assets in the worker before provider invocation', async () => {
    process.env.E2E_FAKE_AI = 'false';
    for (const options of [{ imageOwner: 'other' }, { imageRoom: 'other-room' }]) {
      const image = message({ id: 'img', clientId: 'client-1', messageType: 'media', content: '',
        mediaAsset: { id: 'asset', kind: 'image', mimeType: 'image/jpeg', byteSize: 123 } });
      const { socket, store } = createHarness({
        ...options, messages: [image], model: { ...selectedModel, apiModel: 'deepseek-flash' },
      });
      await socket.invoke('send_message_and_ask_ai', {
        roomId: 'room-1', content: 'inspect', imageMessageIds: ['img'],
      });
      assert.equal(store.assistantRuns[0].status, 'error');
      assert.match(store.messages.at(-1)!.content, /attached image is unavailable/);
    }
  });

  it('keeps uploaded image references on normal chat Ask AI messages', async () => {
    const imageMessage = message({
      id: 'chat-image-message-1',
      clientId: 'client-1',
      messageType: 'media',
      content: '',
      mediaAsset: { id: 'chat-image-asset-1', kind: 'image', mimeType: 'image/png', byteSize: 3 },
    });
    const { socket, store } = createHarness({ messages: [imageMessage], model: { ...selectedModel, apiModel: 'deepseek-flash' } });

    let response: { success: boolean; userMessage?: Message } | undefined;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'inspect this image',
      clientMessageId: 'chat-image-prompt-1',
      model: selectedModel.id,
      imageMessageIds: [imageMessage.id],
    }, (ack: { success: boolean; userMessage?: Message }) => {
      response = ack;
    });

    assert.equal(response?.success, true);
    assert.deepEqual(store.appendedMessages[0].codeAgentImageMessageIds, [imageMessage.id]);
    assert.deepEqual(response?.userMessage?.codeAgentImageMessageIds, [imageMessage.id]);
  });

  it('rejects send-message-and-ask-ai before saving when posting is closed', async () => {
    const { io, socket, store } = createHarness({
      currentRoom: room({
        postingSchedule: {
          enabled: true,
          timezone: 'UTC',
          windows: [],
        },
      }),
    });

    let response: unknown;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 0);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(io.roomEmits.length, 0);
    assert.deepEqual(response, { success: false, error: 'Posting closed' });
  });

  it('saves a user message before routing code-agent ask requests to the code-agent session service', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        const callback = args[1] as ((response: { success: boolean; messageId?: string }) => void) | undefined;
        callback?.({ success: true, messageId: 'code-agent-ai-2' });
        return { success: true, messageId: 'code-agent-ai-2' };
      },
    };
    const imageMessage = message({
      id: 'image-message-1',
      clientId: 'client-1',
      messageType: 'media',
      content: '',
      mediaAsset: { id: 'asset-image-1', kind: 'image', mimeType: 'image/png', byteSize: 3 },
    });
    const { io, socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent' }),
      codeAgentSessionService,
      headers: roomtalkOriginHeaders,
      messages: [imageMessage],
    });

    let response: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string } | undefined;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      clientMessageId: 'client-message-1',
      model: selectedModel.id,
      roleName: 'Assistant',
      codeAgentMode: 'acceptEdits',
      imageMessageIds: [imageMessage.id],
    }, (ack: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string }) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 1);
    assert.deepEqual(store.appendedMessages[0].codeAgentImageMessageIds, [imageMessage.id]);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][0], {
      roomId: 'room-1',
      clientId: 'client-1',
      selectedModel,
      maxContextMessages: undefined,
      clientOrigin: 'https://room.ruit.me',
      serverOrigin: 'https://room.ruit.me',
      promptMessage: store.appendedMessages[0],
      promptMessageId: store.appendedMessages[0].id,
    });
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0][0], 'roleName'), false);
    assert.equal(response?.success, true);
    assert.equal(response?.userMessage, store.appendedMessages[0]);
    assert.equal(response?.aiMessageId, 'code-agent-ai-2');
    assert.equal(response?.aiStarted, true);
    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
  });

  it('rejects code-agent send-message-and-ask-ai before saving when the member cannot use code agent', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        return { success: true, messageId: 'code-agent-ai-2' };
      },
    };
    const { io, socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent', creatorId: 'owner-1' }),
      codeAgentSessionService,
    });

    let response: unknown;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 0);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(calls.length, 0);
    assert.equal(io.roomEmits.length, 0);
    assert.deepEqual(response, { success: false, error: 'You do not have access to this Workspace room' });
  });

  it('rejects code-agent ask-ai requests before starting when the member cannot use code agent', async () => {
    const calls: unknown[][] = [];
    const codeAgentSessionService = {
      async startTurn(...args: unknown[]) {
        calls.push(args);
        return { success: true, messageId: 'code-agent-ai-2' };
      },
    };
    const { socket } = createHarness({
      currentRoom: room({ type: 'codeAgent', creatorId: 'owner-1' }),
      codeAgentSessionService,
    });

    let response: unknown;
    await socket.invoke('ask_ai', {
      roomId: 'room-1',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(calls.length, 0);
    assert.deepEqual(response, { success: false, error: 'You do not have access to this Workspace room' });
  });

  it('acknowledges the saved user message when AI startup fails afterward', async () => {
    const { io, socket, store } = createHarness({ rejectSaves: true });

    let response: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string } | undefined;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      clientMessageId: 'client-message-1',
      model: selectedModel.id,
    }, (ack: { success: boolean; userMessage?: Message; aiMessageId?: string; aiStarted?: boolean; aiError?: string }) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 1);
    assert.equal(store.upsertedMessages.length, 1);
    assert.equal(response?.success, true);
    assert.equal(response?.userMessage, store.appendedMessages[0]);
    assert.equal(response?.aiStarted, false);
    assert.equal(response?.aiMessageId, undefined);
    assert.equal(response?.aiError, 'Unable to queue AI response');
    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.equal(io.roomEmits.some(event => event.event === 'ai_stream_error'), true);
  });

  it('does not start AI when saving the user message fails', async () => {
    const { io, socket, store } = createHarness({ rejectAppend: true });

    let response: unknown;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
      model: selectedModel.id,
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 1);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(io.roomEmits.length, 0);
    assert.deepEqual(response, { success: false, error: 'Failed to save message' });
  });

  it('rejects unregistered send-message-and-ask-ai requests', async () => {
    const { socket, store } = createHarness({ clientId: null });

    let response: unknown;
    await socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'fresh prompt',
    }, (ack: unknown) => {
      response = ack;
    });

    assert.equal(store.appendedMessages.length, 0);
    assert.equal(store.upsertedMessages.length, 0);
    assert.deepEqual(response, { success: false, error: 'You are not registered' });
    assert.deepEqual(socket.emitted, [{ event: 'error', args: [{ message: 'You are not registered' }] }]);
  });

  it('saves reply references for send-message-and-ask-ai and rejects missing quote targets', async () => {
    const valid = createHarness();
    valid.store.messages = [message({ id: 'quoted', username: 'Ada', content: 'original prompt' })];
    let validResponse: { success: boolean; userMessage?: Message } | undefined;

    await valid.socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'reply prompt',
      replyToMessageId: 'quoted',
      model: selectedModel.id,
    }, (ack: { success: boolean; userMessage?: Message }) => {
      validResponse = ack;
    });

    assert.deepEqual(validResponse?.userMessage?.replyTo, {
      messageId: 'quoted',
      username: 'Ada',
      messageType: 'text',
      preview: 'original prompt',
    });
    assert.equal(valid.store.upsertedMessages[1].content, expectedE2EFakeContent('reply prompt'));

    const missing = createHarness();
    let missingResponse: unknown;
    await missing.socket.invoke('send_message_and_ask_ai', {
      roomId: 'room-1',
      content: 'reply prompt',
      replyToMessageId: 'missing',
      model: selectedModel.id,
    }, (ack: unknown) => {
      missingResponse = ack;
    });

    assert.equal(missing.store.appendedMessages.length, 0);
    assert.equal(missing.store.upsertedMessages.length, 0);
    assert.deepEqual(missingResponse, { success: false, error: 'Quoted message not found' });
  });

  const a2uiOwningMessage = (overrides: Partial<Message> = {}) => message({
    id: 'ai-msg-1',
    content: 'previous answer',
    uiPayload: {
      format: 'a2ui',
      version: 'v0.9',
      messages: [
        { version: 'v0.9', createSurface: { surfaceId: 's', catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json' } },
      ],
    },
    ...overrides,
  });

  it('starts a new AI turn when a wired A2UI action (context.followUp) is clicked', async () => {
    const { io, socket, store } = createHarness({ messages: [message(), a2uiOwningMessage()] });

    await socket.invoke('a2ui_action', {
      roomId: 'room-1',
      messageId: 'ai-msg-1',
      action: {
        name: 'submit_choice',
        surfaceId: 's',
        sourceComponentId: 'cta',
        timestamp: '2026-05-03T00:01:00.000Z',
        context: { followUp: true, roomId: 'room-1', messageId: 'ai-msg-1', dataModel: { selectedNextStep: ['export'] } },
      },
    });

    const followUp = store.appendedMessages.find(item => /interacted with the streamed A2UI surface/.test(item.content));
    assert.ok(followUp, 'expected a follow-up user message to be appended');
    assert.match(followUp!.content, /selectedNextStep/);
    assert.doesNotMatch(followUp!.content, /followUp/);
    assert.equal(io.roomEmits.some(event => event.event === 'new_message'), false);
    assert.ok(io.roomEmits.some(event => event.event === 'ai_stream_end'), 'expected a new AI turn to complete');
  });

  it('does not route code-agent room A2UI follow-up actions to ordinary chat AI', async () => {
    const { io, socket, store } = createHarness({
      currentRoom: room({ type: 'codeAgent' }),
      messages: [message(), a2uiOwningMessage()],
    });

    await socket.invoke('a2ui_action', {
      roomId: 'room-1',
      messageId: 'ai-msg-1',
      roleName: 'Assistant',
      action: {
        name: 'submit_choice',
        surfaceId: 's',
        sourceComponentId: 'cta',
        timestamp: '2026-05-03T00:01:00.000Z',
        context: { followUp: true, dataModel: { selectedNextStep: ['export'] } },
      },
    });

    assert.equal(store.appendedMessages.length, 0);
    assert.equal(store.upsertedMessages.length, 0);
    assert.equal(store.assistantRuns.length, 0);
    assert.ok(!io.roomEmits.some(event => event.event === 'ai_stream_end'));
  });

  it('uses client-provided role, model, and context settings for A2UI follow-up turns', async () => {
    process.env.E2E_FAKE_AI = 'false';
    const createCalls: any[] = [];
    const openAIClient = {
      chat: {
        completions: {
          create: (request: any) => {
            createCalls.push(request);
            return asyncIterable([
              { choices: [{ delta: { content: 'follow-up response' } }] },
              { choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } },
            ]);
          },
        },
      },
    };
    const olderMessage = message({ id: 'old-msg', content: 'old context' });
    const owningMessage = a2uiOwningMessage({ id: 'ai-msg-1', content: 'previous A2UI answer' });
    const { socket, store } = createHarness({
      messages: [olderMessage, owningMessage],
      aiClientWrapper: { provider: 'deepseek', client: openAIClient },
    });

    await socket.invoke('a2ui_action', {
      roomId: 'room-1',
      messageId: 'ai-msg-1',
      systemPrompt: 'Use the selected room role.',
      roleName: 'A2UI Demo',
      model: selectedModel.id,
      maxContextMessages: 1,
      action: {
        name: 'submit_choice',
        surfaceId: 's',
        sourceComponentId: 'cta',
        timestamp: '2026-05-03T00:01:00.000Z',
        context: { followUp: true, dataModel: { selectedNextStep: ['export'] } },
      },
    });

    assert.deepEqual(store.normalizeAIModelCalls.at(-1), selectedModel.id);
    const providerMessages = createCalls[0].messages as Array<{ role: string; content: string }>;
    assert.match(String(providerMessages[0].content), /Use the selected room role/);
    const userMessages = providerMessages.filter(item => item.role === 'user');
    assert.equal(userMessages.length, 1);
    assert.match(String(userMessages[0].content), /submit_choice/);
    assert.doesNotMatch(String(userMessages[0].content), /old context/);
    assert.doesNotMatch(String(userMessages[0].content), /previous A2UI answer/);
    assert.equal(store.upsertedMessages.at(-1)?.username, 'A2UI Demo');
  });

  it('ignores A2UI actions that are not wired for follow-up', async () => {
    const { io, socket, store } = createHarness({ messages: [message(), a2uiOwningMessage()] });

    await socket.invoke('a2ui_action', {
      roomId: 'room-1',
      messageId: 'ai-msg-1',
      action: {
        name: 'cosmetic',
        surfaceId: 's',
        sourceComponentId: 'cta',
        timestamp: '2026-05-03T00:01:00.000Z',
        context: { other: 1 },
      },
    });

    assert.equal(store.appendedMessages.length, 0);
    assert.ok(!io.roomEmits.some(event => event.event === 'ai_stream_end'));
  });

  it('ignores follow-up actions when the owning message has no A2UI payload', async () => {
    const { socket, store } = createHarness({ messages: [message({ id: 'plain-msg' })] });

    await socket.invoke('a2ui_action', {
      roomId: 'room-1',
      messageId: 'plain-msg',
      action: {
        name: 'submit_choice',
        surfaceId: 's',
        sourceComponentId: 'cta',
        timestamp: '2026-05-03T00:01:00.000Z',
        context: { followUp: true },
      },
    });

    assert.equal(store.appendedMessages.length, 0);
  });
});
