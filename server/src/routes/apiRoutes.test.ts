import assert from 'assert/strict';
import express from 'express';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Server as HttpServer } from 'http';
import os from 'os';
import path from 'path';
import { registerApiRoutes } from './apiRoutes';
import { MediaAsset, Message, Room } from '../types';
import { LocalMediaObjectStorage } from '../services/mediaObjectStorage';
import { Logger } from '../logger';
import { AccountCreditGrantInput, AccountMembershipChangeInput, AudioTranscriptionRecord, AudioTranscriptionUpdate, ClientAccount, ClientAuthTokenRecord, CreateGoogleAccountInput, CreatePasswordAccountInput, DisconnectGoogleAccountInput, DisconnectGoogleAccountResult, GoogleAccountProfile, GrantAccountRoleInput, PendingMediaUpload, SetPasswordAccountCredentialsInput, UpdateAccountMembershipInput } from '../repositories/store';
import { AudioTranscriptionJob } from '../services/audioTranscription';
import { AccountEntitlement, resolveAssistantRunScheduling, resolveEffectiveMembershipTier } from '../services/accountEntitlements';
import { createCodeAgentAccessControl } from '../services/codeAgentAccessControl';
import { MemoryMediaObjectStorage } from '../testUtils/memoryMediaObjectStorage';
import { hashClientAuthToken } from '../services/clientAuth';

type EmittedEvent = {
  target: string;
  event: string;
  payload: unknown;
};

type TestMediaHistoryOptions = {
  limit?: number;
  before?: { createdAt: string; assetId: string } | null;
  after?: { createdAt: string; assetId: string } | null;
  since?: string;
  kinds?: Array<MediaAsset['kind']>;
};

type TestServer = {
  baseUrl: string;
  close: () => Promise<void>;
  emitted: EmittedEvent[];
  generatedRoleIdeas: string[];
  store: {
    messages: Message[];
    rooms: Room[];
    members: Set<string>;
    savedRooms: Room[];
    appendedMessages: Message[];
    appendedMediaAssets: MediaAsset[];
    mediaAssets: Map<string, MediaAsset>;
    pendingMediaUploads: Map<string, PendingMediaUpload>;
    audioTranscriptions: Map<string, AudioTranscriptionRecord>;
    pushSubscriptions: Map<string, { clientId: string; browserInstanceId?: string; endpoint: string; p256dh: string; auth: string; userAgent?: string }>;
    roomNotificationMutes: Set<string>;
    roomNicknames: Map<string, string>;
    accounts: Map<string, ClientAccount>;
    entitlements: Map<string, AccountEntitlement>;
    membershipChangeEntitlements: Map<string, AccountEntitlement>;
    googleSubjectAccountIds: Map<string, string>;
    clientAccountLinks: Map<string, string>;
    clientPasswords: Map<string, string>;
    clientAuthTokens: Map<string, ClientAuthTokenRecord>;
    accountRoles: Map<string, Set<'admin'>>;
    nicknames: Map<string, string>;
    readMessagesByRoom: (roomId: string, messageIds?: string[]) => Promise<Message[]>;
    readMessageByClientMessageId: (roomId: string, clientId: string, clientMessageId: string) => Promise<Message | null>;
    addRoomMember: (roomId: string, clientId: string, role: 'owner' | 'member', joinedAt?: string) => Promise<{ roomId: string; clientId: string; role: 'owner' | 'member'; joinedAt: string } | null>;
    getRoomMember: (roomId: string, clientId: string) => Promise<{ roomId: string; clientId: string; role: 'owner' | 'member'; joinedAt: string } | null>;
    setRoomMemberNickname: (roomId: string, clientId: string, nickname: string | null) => Promise<{ roomId: string; clientId: string; role: 'owner' | 'member'; joinedAt: string; nickname?: string } | null>;
    isRoomMember: (roomId: string, clientId: string) => Promise<boolean>;
    readRoomMembers: (roomId: string) => Promise<Array<{ roomId: string; clientId: string; role: 'owner' | 'member'; joinedAt: string }>>;
    savePushSubscription: (subscription: { clientId: string; browserInstanceId?: string; endpoint: string; p256dh: string; auth: string; userAgent?: string }) => Promise<void>;
    deletePushSubscription: (clientId: string, endpoint: string) => Promise<boolean>;
    readPushSubscriptionsByRoom: (roomId: string) => Promise<Array<{ clientId: string; browserInstanceId?: string; endpoint: string; p256dh: string; auth: string; createdAt: string; updatedAt: string; userAgent?: string }>>;
    setRoomNotificationsMuted: (roomId: string, clientId: string, muted: boolean) => Promise<boolean>;
    isRoomNotificationsMuted: (roomId: string, clientId: string) => Promise<boolean>;
    readMutedNotificationClientIdsByRoom: (roomId: string) => Promise<string[]>;
    getAccountByClientId: (clientId: string) => Promise<ClientAccount | null>;
    getAccountByGoogleSubject: (providerSubject: string) => Promise<ClientAccount | null>;
    getAccountRoles: (accountId: string) => Promise<Array<'admin'>>;
    grantAccountRole: (input: GrantAccountRoleInput) => Promise<boolean | null>;
    createPasswordAccountForClient: (input: CreatePasswordAccountInput) => Promise<ClientAccount | null>;
    setPasswordAccountCredentials: (input: SetPasswordAccountCredentialsInput) => Promise<ClientAccount | null>;
    createGoogleAccountForClient: (input: CreateGoogleAccountInput) => Promise<ClientAccount | null>;
    updateGoogleAccountLogin: (accountId: string, profile: GoogleAccountProfile, now?: string) => Promise<ClientAccount | null>;
    disconnectGoogleAccount: (input: DisconnectGoogleAccountInput) => Promise<DisconnectGoogleAccountResult>;
    getAccountEntitlementByClientId: (clientId: string) => Promise<AccountEntitlement | null>;
    updateAccountMembership: (input: UpdateAccountMembershipInput) => Promise<AccountEntitlement | null>;
    applyAccountMembershipChange: (input: AccountMembershipChangeInput) => Promise<AccountEntitlement | null>;
    grantAccountCredits: (input: AccountCreditGrantInput) => Promise<AccountEntitlement | null>;
    setClientPasswordHash: (clientId: string, passwordHash: string) => Promise<void>;
    getClientPasswordHash: (clientId: string) => Promise<string | null>;
    saveClientAuthToken: (token: ClientAuthTokenRecord) => Promise<void>;
    isClientAuthTokenValid: (clientId: string, tokenHash: string) => Promise<boolean>;
    deleteClientAuthToken: (clientId: string, tokenHash: string) => Promise<boolean>;
    deleteClientAuthTokens: (clientId: string) => Promise<void>;
    setClientNickname: (clientId: string, nickname: string) => Promise<void>;
    getClientNicknames: (clientIds: string[]) => Promise<Record<string, string>>;
    readRoomsByUser: (clientId: string) => Promise<Room[]>;
    generateUniqueRoomId: () => Promise<string>;
    saveRoom: (room: Room) => Promise<Room | null>;
    appendMessage: (message: Message) => Promise<Room | null>;
    appendMediaMessageWithAsset: (message: Message, asset: MediaAsset, mode?: 'complete-upload') => Promise<{ room: Room; message: Message; asset: MediaAsset } | 'conflict' | null>;
    saveMediaAsset: (asset: MediaAsset) => Promise<MediaAsset | null>;
    getMediaAsset: (assetId: string) => Promise<MediaAsset | null>;
    readMediaAssetsByRoom: (roomId: string) => Promise<MediaAsset[]>;
    readMediaHistoryPageByRoom: (roomId: string, options?: TestMediaHistoryOptions) => Promise<{ assets: MediaAsset[]; hasMore: boolean }>;
    deleteMediaAsset: (assetId: string) => Promise<void>;
    savePendingMediaUpload: (upload: PendingMediaUpload) => Promise<void>;
    getPendingMediaUpload: (assetId: string) => Promise<PendingMediaUpload | null>;
    deletePendingMediaUpload: (assetId: string) => Promise<boolean>;
    claimExpiredPendingMediaUploads: (now: string, limit?: number) => Promise<PendingMediaUpload[]>;
    getAudioTranscription: (assetId: string) => Promise<AudioTranscriptionRecord | null>;
    createAudioTranscription: (record: AudioTranscriptionRecord) => Promise<AudioTranscriptionRecord>;
    updateAudioTranscription: (assetId: string, updates: AudioTranscriptionUpdate) => Promise<AudioTranscriptionRecord | null>;
    readRoomAICost: (roomId: string) => Promise<{ roomId: string; currency: 'USD'; totalUsd: number }>;
    getRoomById: (roomId: string) => Promise<Room | null>;
    countRooms: () => Promise<number>;
  };
  redisClient: {
    isOpen: boolean;
    ping: () => Promise<string>;
  };
  deletedMediaObjects: string[];
  audioTranscriptionJobs: AudioTranscriptionJob[];
};

const sampleRoom = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T00:00:00.000Z',
  creatorId: 'client-1',
  ...overrides,
});

const sampleMessage = (overrides: Partial<Message> = {}): Message => ({
  id: 'message-1',
  clientId: 'client-1',
  content: 'hello',
  roomId: 'room-1',
  timestamp: '2026-05-03T00:00:00.000Z',
  messageType: 'text',
  ...overrides,
});

const sampleClientAccount = (overrides: Partial<ClientAccount> = {}): ClientAccount => ({
  accountId: 'account-1',
  primaryClientId: 'client-1',
  provider: 'google',
  providerSubject: 'google-subject-1',
  googleLinked: true,
  email: 'ada@example.com',
  emailVerified: true,
  displayName: 'Ada Lovelace',
  avatarUrl: 'https://example.com/avatar.png',
  createdAt: '2026-05-03T00:00:00.000Z',
  updatedAt: '2026-05-03T00:00:00.000Z',
  lastLoginAt: '2026-05-03T00:00:00.000Z',
  ...overrides,
});

const pendingUpload = (overrides: Partial<PendingMediaUpload> = {}): PendingMediaUpload => {
  const assetId = overrides.assetId || 'asset-1';
  const roomId = overrides.roomId || 'room-1';
  const kind = overrides.kind || 'audio';

  return {
    assetId,
    roomId,
    objectKey: overrides.objectKey || `rooms/${roomId}/media/${kind}/${assetId}`,
    kind,
    mimeType: overrides.mimeType || `${kind}/webm`,
    byteSize: overrides.byteSize || 456,
    uploadedByClientId: overrides.uploadedByClientId || 'client-2',
    createdAt: overrides.createdAt || '2026-05-03T00:00:00.000Z',
    expiresAt: overrides.expiresAt || '2999-01-01T00:00:00.000Z',
  };
};

const largeMessage = (index: number): Message => sampleMessage({
  id: `large-message-${index.toString().padStart(3, '0')}`,
  content: `large message ${index} ${'x'.repeat(2048)}`,
  timestamp: new Date(Date.UTC(2026, 4, 3, 0, 0, index)).toISOString(),
  usage: { promptTokens: index + 1, completionTokens: 1, totalTokens: index + 2, source: 'reported' },
  cost: {
    currency: 'USD',
    inputUsd: 0.000001,
    outputUsd: 0.000001,
    totalUsd: 0.000002,
    inputPerMillion: 1,
    outputPerMillion: 1,
    estimated: false,
  },
});

const writeLargeHistoryBaseline = async (payload: {
  messageCount: number;
  responseBytes: number;
  firstMessageId: string;
  lastMessageId: string;
}) => {
  const outputDir = path.join(process.cwd(), 'test-results');
  const outputPath = path.join(outputDir, 'large-message-history-baseline.json');
  try {
    await mkdir(outputDir, { recursive: true });
    await writeFile(
      outputPath,
      `${JSON.stringify(payload, null, 2)}\n`,
      'utf8'
    );
  } catch (error) {
    assert.fail(`Failed to write large message history baseline to ${outputPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

async function createTestServer(overrides: {
  mediaObjectStorage?: unknown;
  mediaThumbnailService?: Parameters<typeof registerApiRoutes>[1]['mediaThumbnailService'];
  mediaUploadCleanup?: Parameters<typeof registerApiRoutes>[1]['mediaUploadCleanup'];
  audioTranscriptionRunner?: Parameters<typeof registerApiRoutes>[1]['audioTranscriptionRunner'];
  googleClientIds?: Parameters<typeof registerApiRoutes>[1]['googleClientIds'];
  platformAdminEmails?: Parameters<typeof registerApiRoutes>[1]['platformAdminEmails'];
  verifyGoogleCredential?: Parameters<typeof registerApiRoutes>[1]['verifyGoogleCredential'];
  codeAgentAccess?: Parameters<typeof registerApiRoutes>[1]['codeAgentAccess'];
  socketAdapterReady?: Parameters<typeof registerApiRoutes>[1]['socketAdapterReady'];
  assistantQueueHealth?: Parameters<typeof registerApiRoutes>[1]['assistantQueueHealth'];
  clientLoginRateLimiter?: Parameters<typeof registerApiRoutes>[1]['clientLoginRateLimiter'];
} = {}): Promise<TestServer> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const emitted: EmittedEvent[] = [];
  const generatedRoleIdeas: string[] = [];
  const store = {
    messages: [sampleMessage()],
    rooms: [sampleRoom()],
    members: new Set(['room-1:client-1']),
    savedRooms: [] as Room[],
    appendedMessages: [] as Message[],
    appendedMediaAssets: [] as MediaAsset[],
    mediaAssets: new Map<string, MediaAsset>(),
    pendingMediaUploads: new Map<string, PendingMediaUpload>(),
    audioTranscriptions: new Map<string, AudioTranscriptionRecord>(),
    pushSubscriptions: new Map<string, { clientId: string; browserInstanceId?: string; endpoint: string; p256dh: string; auth: string; userAgent?: string }>(),
    roomNotificationMutes: new Set<string>(),
    roomNicknames: new Map<string, string>(),
    accounts: new Map<string, ClientAccount>(),
    entitlements: new Map<string, AccountEntitlement>(),
    membershipChangeEntitlements: new Map<string, AccountEntitlement>(),
    googleSubjectAccountIds: new Map<string, string>(),
    clientAccountLinks: new Map<string, string>(),
    clientPasswords: new Map<string, string>(),
    clientAuthTokens: new Map<string, ClientAuthTokenRecord>(),
    accountRoles: new Map<string, Set<'admin'>>(),
    nicknames: new Map<string, string>(),
    async readMessageDates(roomId: string, timeZone: string) {
      assert.equal(roomId, 'room-1');
      assert.equal(timeZone, 'America/Los_Angeles');
      return ['2026-05-02'];
    },
    async readMessageContext(roomId: string, cursor: import('../repositories/store').MessageHistoryCursor) {
      assert.equal(roomId, 'room-1');
      if ('date' in cursor) assert.deepEqual(cursor, { date: '2026-05-02', timeZone: 'America/Los_Angeles' });
      const start = 'after' in cursor ? cursor.after + 1 : 0;
      const end = 'before' in cursor ? Number(cursor.before) : start + 80;
      return { roomId, messages: this.messages.slice(start, end), anchorId: 'date' in cursor ? '1' : undefined,
        hasMore: start > 0, hasNewer: end < this.messages.length, room: { private: true } };
    },
    async readMessagesByRoom(roomId: string, messageIds?: string[]) {
      return this.messages.filter(message => message.roomId === roomId && (!messageIds || messageIds.includes(message.id)));
    },
    async readMessageByClientMessageId(roomId: string, clientId: string, clientMessageId: string) {
      return this.messages.find(item => item.roomId === roomId && item.clientId === clientId && item.clientMessageId === clientMessageId) || null;
    },
    async addRoomMember(roomId: string, memberClientId: string, role: 'owner' | 'member', joinedAt = '2026-05-03T00:00:00.000Z') {
      this.members.add(`${roomId}:${memberClientId}`);
      return { roomId, clientId: memberClientId, role, joinedAt };
    },
    async getRoomMember(roomId: string, memberClientId: string) {
      if (!this.members.has(`${roomId}:${memberClientId}`)) return null;
      const nickname = this.roomNicknames.get(`${roomId}:${memberClientId}`);
      return {
        roomId,
        clientId: memberClientId,
        role: 'member' as const,
        joinedAt: '2026-05-03T00:00:00.000Z',
        ...(nickname ? { nickname } : {}),
      };
    },
    async setRoomMemberNickname(roomId: string, memberClientId: string, nickname: string | null) {
      if (!this.members.has(`${roomId}:${memberClientId}`)) return null;
      const key = `${roomId}:${memberClientId}`;
      if (nickname) this.roomNicknames.set(key, nickname);
      else this.roomNicknames.delete(key);
      return this.getRoomMember(roomId, memberClientId);
    },
    async isRoomMember(roomId: string, memberClientId: string) {
      return this.members.has(`${roomId}:${memberClientId}`);
    },
    async readRoomMembers(roomId: string) {
      return [...this.members]
        .filter(key => key.startsWith(`${roomId}:`))
        .map(key => ({ roomId, clientId: key.split(':')[1], role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }));
    },
    async savePushSubscription(subscription: { clientId: string; browserInstanceId?: string; endpoint: string; p256dh: string; auth: string; userAgent?: string }) {
      this.pushSubscriptions.set(subscription.endpoint, subscription);
    },
    async deletePushSubscription(clientId: string, endpoint: string) {
      const existing = this.pushSubscriptions.get(endpoint);
      if (!existing || existing.clientId !== clientId) {
        return false;
      }
      this.pushSubscriptions.delete(endpoint);
      return true;
    },
    async readPushSubscriptionsByRoom(roomId: string) {
      const members = await this.readRoomMembers(roomId);
      const memberIds = new Set(members.map(member => member.clientId));
      return [...this.pushSubscriptions.values()]
        .filter(subscription => memberIds.has(subscription.clientId))
        .map(subscription => ({
          ...subscription,
          createdAt: '2026-05-03T00:00:00.000Z',
          updatedAt: '2026-05-03T00:00:00.000Z',
        }));
    },
    async setRoomNotificationsMuted(roomId: string, memberClientId: string, muted: boolean) {
      if (!this.members.has(`${roomId}:${memberClientId}`)) return false;
      const key = `${roomId}:${memberClientId}`;
      if (muted) this.roomNotificationMutes.add(key);
      else this.roomNotificationMutes.delete(key);
      return true;
    },
    async isRoomNotificationsMuted(roomId: string, memberClientId: string) {
      return this.roomNotificationMutes.has(`${roomId}:${memberClientId}`);
    },
    async readMutedNotificationClientIdsByRoom(roomId: string) {
      const prefix = `${roomId}:`;
      return [...this.roomNotificationMutes]
        .filter(key => key.startsWith(prefix))
        .map(key => key.slice(prefix.length));
    },
    async getAccountByClientId(clientId: string) {
      const accountId = this.clientAccountLinks.get(clientId);
      return accountId ? this.accounts.get(accountId) || null : null;
    },
    async getAccountByGoogleSubject(providerSubject: string) {
      const accountId = this.googleSubjectAccountIds.get(providerSubject);
      return accountId ? this.accounts.get(accountId) || null : null;
    },
    async getAccountRoles(accountId: string) {
      return [...(this.accountRoles.get(accountId) || new Set<'admin'>())];
    },
    async grantAccountRole(input: GrantAccountRoleInput) {
      if (!this.accounts.has(input.accountId)) return null;
      const roles = this.accountRoles.get(input.accountId) || new Set<'admin'>();
      roles.add(input.role);
      this.accountRoles.set(input.accountId, roles);
      return true;
    },
    async createPasswordAccountForClient(input: CreatePasswordAccountInput) {
      const existingAccountId = this.clientAccountLinks.get(input.clientId);
      if (existingAccountId) return this.accounts.get(existingAccountId) || null;
      const now = input.now || '2026-05-03T00:00:00.000Z';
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
      this.accounts.set(account.accountId, account);
      this.clientAccountLinks.set(account.primaryClientId, account.accountId);
      const scheduling = resolveAssistantRunScheduling({
        accountId: account.accountId,
        tier: 'free',
        status: 'active',
        creditBalanceUsd: 0,
      });
      this.entitlements.set(account.accountId, {
        accountId: account.accountId,
        tier: 'free',
        status: 'active',
        effectiveTier: 'free',
        creditBalanceUsd: 0,
        lifetimeUsageUsd: 0,
        creditState: 'exhausted',
        queuePriority: scheduling.queuePriority,
        updatedAt: now,
      });
      return account;
    },
    async setPasswordAccountCredentials(input: SetPasswordAccountCredentialsInput) {
      const account = await this.createPasswordAccountForClient(input);
      if (!account || account.accountId !== input.accountId) {
        return null;
      }
      this.clientPasswords.set(input.clientId, input.passwordHash);
      await this.deleteClientAuthTokens(input.clientId);
      this.clientAuthTokens.set(input.authToken.tokenHash, input.authToken);
      return account;
    },
    async createGoogleAccountForClient(input: CreateGoogleAccountInput) {
      if (this.googleSubjectAccountIds.has(input.providerSubject)) {
        return null;
      }
      const now = input.now || '2026-05-03T00:00:00.000Z';
      const existingAccountId = this.clientAccountLinks.get(input.clientId);
      const account: ClientAccount = {
        accountId: existingAccountId || input.accountId,
        primaryClientId: input.clientId,
        provider: 'google',
        providerSubject: input.providerSubject,
        googleLinked: true,
        email: input.email,
        emailVerified: input.emailVerified,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      };
      this.accounts.set(account.accountId, account);
      this.googleSubjectAccountIds.set(account.providerSubject, account.accountId);
      this.clientAccountLinks.set(account.primaryClientId, account.accountId);
      if (!this.entitlements.has(account.accountId)) {
        const scheduling = resolveAssistantRunScheduling({
          accountId: account.accountId,
          tier: 'free',
          status: 'active',
          creditBalanceUsd: 0,
        });
        this.entitlements.set(account.accountId, {
          accountId: account.accountId,
          tier: 'free',
          status: 'active',
          effectiveTier: 'free',
          creditBalanceUsd: 0,
          lifetimeUsageUsd: 0,
          creditState: 'exhausted',
          queuePriority: scheduling.queuePriority,
          updatedAt: now,
        });
      }
      return account;
    },
    async updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now = '2026-05-03T00:00:00.000Z') {
      const existing = this.accounts.get(accountId);
      if (!existing) {
        return null;
      }
      if (profile.providerSubject !== existing.providerSubject) {
        this.googleSubjectAccountIds.delete(existing.providerSubject);
        this.googleSubjectAccountIds.set(profile.providerSubject, accountId);
      }
      const updated: ClientAccount = {
        ...existing,
        provider: 'google',
        googleLinked: true,
        providerSubject: profile.providerSubject,
        email: profile.email ?? existing.email,
        emailVerified: profile.emailVerified ?? existing.emailVerified,
        displayName: profile.displayName ?? existing.displayName,
        avatarUrl: profile.avatarUrl ?? existing.avatarUrl,
        updatedAt: now,
        lastLoginAt: now,
      };
      this.accounts.set(accountId, updated);
      return updated;
    },
    async disconnectGoogleAccount(input: DisconnectGoogleAccountInput): Promise<DisconnectGoogleAccountResult> {
      const accountId = this.clientAccountLinks.get(input.clientId);
      if (!accountId) return 'account_not_found';
      const account = this.accounts.get(accountId);
      if (!account?.googleLinked) return 'not_linked';
      if (!this.clientPasswords.has(input.clientId)) return 'password_required';
      const updated: ClientAccount = {
        ...account,
        provider: 'password',
        providerSubject: input.clientId,
        googleLinked: false,
        updatedAt: input.now || '2026-05-03T00:00:00.000Z',
      };
      delete updated.email;
      delete updated.emailVerified;
      delete updated.displayName;
      delete updated.avatarUrl;
      this.accounts.set(accountId, updated);
      this.googleSubjectAccountIds.delete(account.providerSubject);
      return 'disconnected';
    },
    async getAccountEntitlementByClientId(clientId: string) {
      const accountId = this.clientAccountLinks.get(clientId);
      return accountId ? this.entitlements.get(accountId) || null : null;
    },
    async updateAccountMembership(input: UpdateAccountMembershipInput) {
      if (!this.accounts.has(input.accountId)) return null;
      const existing = this.entitlements.get(input.accountId);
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
        updatedAt: input.now || '2026-05-03T00:00:00.000Z',
      };
      this.entitlements.set(input.accountId, entitlement);
      return entitlement;
    },
    async applyAccountMembershipChange(input: AccountMembershipChangeInput) {
      const existing = this.membershipChangeEntitlements.get(input.idempotencyKey);
      if (existing) return existing;
      let entitlement = await this.updateAccountMembership(input);
      if (!entitlement) return null;
      if (input.creditGrantUsd !== undefined) {
        entitlement = await this.grantAccountCredits({
          id: `membership-credit:${input.id}`,
          accountId: input.accountId,
          amountUsd: input.creditGrantUsd,
          idempotencyKey: input.idempotencyKey,
          note: input.creditNote,
          metadata: input.metadata,
          now: input.now,
        });
      }
      if (entitlement) {
        this.membershipChangeEntitlements.set(input.idempotencyKey, entitlement);
      }
      return entitlement;
    },
    async grantAccountCredits(input: AccountCreditGrantInput) {
      const existing = this.entitlements.get(input.accountId);
      if (!existing) return null;
      const creditBalanceUsd = existing.creditBalanceUsd + input.amountUsd;
      const scheduling = resolveAssistantRunScheduling({
        accountId: input.accountId,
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
      };
      this.entitlements.set(input.accountId, entitlement);
      return entitlement;
    },
    async setClientPasswordHash(clientId: string, passwordHash: string) {
      this.clientPasswords.set(clientId, passwordHash);
    },
    async getClientPasswordHash(clientId: string) {
      return this.clientPasswords.get(clientId) || null;
    },
    async saveClientAuthToken(token: ClientAuthTokenRecord) {
      this.clientAuthTokens.set(token.tokenHash, token);
    },
    async isClientAuthTokenValid(clientId: string, tokenHash: string) {
      const token = this.clientAuthTokens.get(tokenHash);
      return token?.clientId === clientId && (!token.expiresAt || Date.parse(token.expiresAt) > Date.now());
    },
    async deleteClientAuthToken(clientId: string, tokenHash: string) {
      const token = this.clientAuthTokens.get(tokenHash);
      if (!token || token.clientId !== clientId) {
        return false;
      }
      this.clientAuthTokens.delete(tokenHash);
      return true;
    },
    async deleteClientAuthTokens(clientId: string) {
      for (const [tokenHash, token] of this.clientAuthTokens.entries()) {
        if (token.clientId === clientId) {
          this.clientAuthTokens.delete(tokenHash);
        }
      }
    },
    async setClientNickname(clientId: string, nickname: string) {
      this.nicknames.set(clientId, nickname);
    },
    async getClientNicknames(clientIds: string[]) {
      return Object.fromEntries(
        clientIds
          .map(clientId => [clientId, this.nicknames.get(clientId)])
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    },
    async readRoomsByUser(clientId: string) {
      return this.rooms.filter(room => room.creatorId === clientId || this.members.has(`${room.id}:${clientId}`));
    },
    async generateUniqueRoomId() {
      return 'generated-room';
    },
    async saveRoom(room: Room) {
      this.savedRooms.push(room);
      this.rooms.push(room);
      this.members.add(`${room.id}:${room.creatorId}`);
      return room;
    },
    async appendMessage(message: Message) {
      this.appendedMessages.push(message);
      this.messages.push(message);
      return sampleRoom({ lastActivityAt: message.timestamp });
    },
    async appendMediaMessageWithAsset(message: Message, asset: MediaAsset, mode?: 'complete-upload') {
      assert.equal(mode, 'complete-upload');
      if (!this.pendingMediaUploads.delete(asset.id)) return 'conflict' as const;
      const savedAsset = {
        ...asset,
        roomId: message.roomId,
        messageId: message.id,
      };
      const mediaAsset: Message['mediaAsset'] = {
        id: savedAsset.id,
        kind: savedAsset.kind,
        mimeType: savedAsset.mimeType,
        byteSize: savedAsset.byteSize,
      };
      if (savedAsset.filename !== undefined) mediaAsset.filename = savedAsset.filename;
      if (savedAsset.width !== undefined) mediaAsset.width = savedAsset.width;
      if (savedAsset.height !== undefined) mediaAsset.height = savedAsset.height;
      if (savedAsset.durationMs !== undefined) mediaAsset.durationMs = savedAsset.durationMs;
      const savedMessage = {
        ...message,
        content: message.content || '',
        mimeType: savedAsset.mimeType as Message['mimeType'],
        mediaAsset,
      };
      this.appendedMessages.push(savedMessage);
      this.appendedMediaAssets.push(savedAsset);
      this.messages.push(savedMessage);
      this.mediaAssets.set(savedAsset.id, savedAsset);
      return { room: sampleRoom({ lastActivityAt: message.timestamp }), message: savedMessage, asset: savedAsset };
    },
    async saveMediaAsset(asset: MediaAsset) {
      this.mediaAssets.set(asset.id, asset);
      return asset;
    },
    async getMediaAsset(assetId: string) {
      return this.mediaAssets.get(assetId) || null;
    },
    async readMediaAssetsByRoom(roomId: string) {
      return [...this.mediaAssets.values()].filter(asset => asset.roomId === roomId);
    },
    async readMediaHistoryPageByRoom(roomId: string, options: TestMediaHistoryOptions = {}) {
      const limit = Math.min(200, Math.max(1, Math.floor(options.limit || 40)));
      const kinds = new Set(options.kinds?.length ? options.kinds : ['image', 'video', 'audio']);
      const sinceTime = Date.parse(options.since || '');
      const cursor = options.after ?? options.before;
      const cursorTime = Date.parse(cursor?.createdAt || '');
      const assets = [...this.mediaAssets.values()]
        .filter(asset => asset.roomId === roomId)
        .filter(asset => kinds.has(asset.kind))
        .filter(asset => {
          const createdAt = Date.parse(asset.createdAt);
          return Number.isFinite(createdAt) && (!Number.isFinite(sinceTime) || createdAt >= sinceTime);
        })
        .filter(asset => {
          if (!cursor || !Number.isFinite(cursorTime)) {
            return true;
          }
          const createdAt = Date.parse(asset.createdAt);
          return options.after
            ? createdAt > cursorTime || (createdAt === cursorTime && asset.id > cursor.assetId)
            : createdAt < cursorTime || (createdAt === cursorTime && asset.id < cursor.assetId);
        })
        .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt) || second.id.localeCompare(first.id));
      return {
        assets: options.after ? assets.slice(-limit) : assets.slice(0, limit),
        hasMore: assets.length > limit,
      };
    },
    async deleteMediaAsset(assetId: string) {
      this.mediaAssets.delete(assetId);
    },
    async savePendingMediaUpload(upload: PendingMediaUpload) {
      this.pendingMediaUploads.set(upload.assetId, upload);
    },
    async getPendingMediaUpload(assetId: string) {
      return this.pendingMediaUploads.get(assetId) || null;
    },
    async deletePendingMediaUpload(assetId: string) {
      return this.pendingMediaUploads.delete(assetId) && !this.mediaAssets.has(assetId);
    },
    async claimExpiredPendingMediaUploads(now: string, limit = 50) {
      const nowMs = Date.parse(now);
      const expired = [...this.pendingMediaUploads.values()]
        .filter(upload => Date.parse(upload.expiresAt) <= nowMs)
        .sort((first, second) => Date.parse(first.expiresAt) - Date.parse(second.expiresAt))
        .slice(0, limit);
      expired.forEach(upload => this.pendingMediaUploads.delete(upload.assetId));
      return expired;
    },
    async getAudioTranscription(assetId: string) {
      return this.audioTranscriptions.get(assetId) || null;
    },
    async createAudioTranscription(record: AudioTranscriptionRecord) {
      const existing = this.audioTranscriptions.get(record.assetId);
      if (existing) {
        return existing;
      }
      this.audioTranscriptions.set(record.assetId, record);
      return record;
    },
    async updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate) {
      const existing = this.audioTranscriptions.get(assetId);
      if (!existing) {
        return null;
      }
      const nextRecord: AudioTranscriptionRecord = {
        ...existing,
        updatedAt: updates.updatedAt || existing.updatedAt,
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
      this.audioTranscriptions.set(assetId, nextRecord);
      return nextRecord;
    },
    async readRoomAICost(roomId: string) {
      return { roomId, currency: 'USD' as const, totalUsd: 1.25 };
    },
    async getRoomById(roomId: string) {
      return this.rooms.find(room => room.id === roomId) || null;
    },
    async countRooms() {
      return this.rooms.length;
    },
  };

  const io = {
    to(target: string) {
      return {
        emit(event: string, payload: unknown) {
          emitted.push({ target, event, payload });
        },
      };
    },
    of() {
      return { adapter: {} };
    },
  };

  const redisClient = {
    isOpen: true,
    async ping() {
      return 'PONG';
    },
  };

  const defaultMediaObjectStorage = new MemoryMediaObjectStorage({
    assumeObjectsExist: true,
    uploadBaseUrl: 'https://upload.example',
    downloadBaseUrl: 'https://download.example',
    expiresAt: '2026-05-03T00:15:00.000Z',
  });
  const mediaObjectStorage = overrides.mediaObjectStorage || defaultMediaObjectStorage;
  const deletedMediaObjects = defaultMediaObjectStorage.deletedObjectKeys;

  const routeLogger = {
    debug() {},
    error() {},
    info() {},
    warn() {},
    formatMessageForLog(message: unknown) {
      return message;
    },
  };
  const audioTranscriptionJobs: AudioTranscriptionJob[] = [];
  const audioTranscriptionRunner = overrides.audioTranscriptionRunner || (async (job: AudioTranscriptionJob) => {
    audioTranscriptionJobs.push(job);
  });

  registerApiRoutes(app, {
    store: store as any,
    io: io as any,
    redisClient: redisClient as any,
    socketAdapterReady: overrides.socketAdapterReady,
    assistantQueueHealth: overrides.assistantQueueHealth,
    routeLogger: routeLogger as any,
    getAIModelResponse: () => ({
      defaultModel: 'gpt-5.5',
      models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }],
    }),
    generateAIRoleDraft: async (idea: string) => {
      generatedRoleIdeas.push(idea);
      if (idea === 'fail generation') {
        throw new Error('provider failed');
      }
      return { name: 'Review Expert', systemPrompt: 'Review implementation decisions carefully.' };
    },
    mediaObjectStorage: mediaObjectStorage as any,
    mediaThumbnailService: overrides.mediaThumbnailService,
    audioTranscriptionRunner,
    googleClientIds: overrides.googleClientIds,
    platformAdminEmails: overrides.platformAdminEmails,
    verifyGoogleCredential: overrides.verifyGoogleCredential,
    codeAgentAccess: overrides.codeAgentAccess ?? createCodeAgentAccessControl({ enabled: true }),
    codeAgentMode: 'acceptEdits',
    codeAgentAvailableModes: ['plan', 'acceptEdits'],
    codeAgentDefaultMode: 'plan',
    codeAgentAvailableBackends: ['code-agent', 'opencode', 'hermes-agent'],
    mediaUploadCleanup: overrides.mediaUploadCleanup,
    clientLoginRateLimiter: overrides.clientLoginRateLimiter || {
      async consume() {
        return { allowed: true, retryAfterSeconds: 1 };
      },
      async resetClient() {},
    },
  });

  const server = await new Promise<HttpServer>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
    emitted,
    generatedRoleIdeas,
    store,
    redisClient,
    deletedMediaObjects,
    audioTranscriptionJobs,
  };
}

describe('API routes', () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await createTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it('returns room messages, AI models, room cost, and status payloads', async () => {
    const messagesResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1`);
    assert.equal(messagesResponse.status, 200);
    assert.deepEqual(await messagesResponse.json(), [sampleMessage()]);

    const modelsResponse = await fetch(`${server.baseUrl}/api/ai-models`);
    assert.equal(modelsResponse.status, 200);
    assert.deepEqual(await modelsResponse.json(), {
      defaultModel: 'gpt-5.5',
      models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }],
    });

    const costResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/ai-cost?clientId=client-1`);
    assert.equal(costResponse.status, 200);
    assert.deepEqual(await costResponse.json(), { roomId: 'room-1', currency: 'USD', totalUsd: 1.25 });

    const statusResponse = await fetch(`${server.baseUrl}/api/status`);
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json() as {
      status: string;
      ready: boolean;
      persistenceStore: string;
      redis: string;
      mediaStorage: string;
      rooms: number;
      dependencies: Record<string, string>;
      features: {
        codeAgent: { enabled: boolean; rollout: string; mode: string; availableModes: string[]; defaultMode: string; availableBackends: string[]; defaultBackend: string };
        codex: { connections: { enabled: boolean } };
        github: { connections: { enabled: boolean } };
      };
    };
    assert.equal(status.status, 'online');
    assert.equal(status.ready, true);
    assert.equal(status.persistenceStore, 'redis');
    assert.equal(status.redis, 'connected');
    assert.equal(status.mediaStorage, 'connected');
    assert.deepEqual(status.dependencies, {
      database: 'ready',
      redis: 'ready',
      mediaStorage: 'ready',
      socketAdapter: 'ready',
    });
    assert.equal(status.rooms, 1);
    assert.deepEqual(status.features.codeAgent, {
      enabled: true,
      rollout: 'all',
      mode: 'edit',
      availableModes: ['plan', 'edit'],
      defaultMode: 'plan',
      availableBackends: ['code-agent', 'opencode', 'hermes-agent'],
      defaultBackend: 'code-agent',
    });
    assert.deepEqual(status.features.codex, { connections: { enabled: false } });
    assert.deepEqual(status.features.github, { connections: { enabled: false } });

    const featuresResponse = await fetch(`${server.baseUrl}/api/features?clientId=client-1`);
    assert.equal(featuresResponse.status, 200);
    assert.deepEqual(await featuresResponse.json(), {
      codeAgent: {
        enabled: true,
        rollout: 'all',
        mode: 'edit',
        availableModes: ['plan', 'edit'],
        defaultMode: 'plan',
        availableBackends: ['code-agent', 'opencode', 'hermes-agent'],
        defaultBackend: 'code-agent',
      },
      codex: {
        connections: {
          enabled: false,
        },
      },
      github: {
        connections: {
          enabled: false,
        },
      },
    });
  });

  it('keeps private personal room metadata and messages owner-only with authenticated requests', async () => {
    const privateRoom = sampleRoom({ type: 'codeAgent', codeAgentBackend: 'codex-app-server', codeAgentAccess: 'owner', personalAgentOwnerId: 'client-1' });
    server.store.rooms[0] = privateRoom;
    const ownerToken = 'personal-owner-test-token';
    const otherToken = 'personal-other-test-token';
    for (const [clientId, token] of [['client-1', ownerToken], ['client-2', otherToken]]) {
      const account = sampleClientAccount({ accountId: `account-${clientId}`, primaryClientId: clientId });
      server.store.accounts.set(account.accountId, account);
      server.store.clientAccountLinks.set(clientId, account.accountId);
      const tokenHash = hashClientAuthToken(token);
      await server.store.saveClientAuthToken({ clientId, tokenHash, createdAt: new Date().toISOString() });
    }
    // Even a stale membership row must not grant access to a private room.
    server.store.members.add('room-1:client-2');
    const ownerHeaders = { 'X-Client-Id': 'client-1', 'X-Client-Auth-Token': ownerToken };
    const otherHeaders = { 'X-Client-Id': 'client-2', 'X-Client-Auth-Token': otherToken };
    const ownerMetadata = await fetch(`${server.baseUrl}/api/clients/client-1/rooms/room-1`, { headers: ownerHeaders });
    assert.equal(ownerMetadata.status, 200);
    assert.deepEqual(await ownerMetadata.json(), privateRoom);
    const otherMetadata = await fetch(`${server.baseUrl}/api/clients/client-2/rooms/room-1`, { headers: otherHeaders });
    assert.equal(otherMetadata.status, 404);
    assert.deepEqual(await otherMetadata.json(), { error: 'Room not found' });
    const impersonatedOwner = await fetch(`${server.baseUrl}/api/clients/client-1/rooms/room-1`, { headers: otherHeaders });
    assert.equal(impersonatedOwner.status, 401);
    const otherMessages = await fetch(`${server.baseUrl}/api/rooms/room-1/messages`, { headers: otherHeaders });
    assert.equal(otherMessages.status, 403);
  });

  it('redirects sticker asset requests to object storage signed URLs', async () => {
    await server.close();
    const readRequests: Array<{ objectKey: string; expiresInSeconds?: number; responseCacheControl?: string }> = [];
    server = await createTestServer({
      mediaObjectStorage: {
        isConfigured: () => true,
        async putMediaObject() {},
        async createWriteUrl() {
          return { url: 'https://upload.example/unused', expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async createReadUrl(input: { objectKey: string; expiresInSeconds?: number; responseCacheControl?: string }) {
          readRequests.push(input);
          return { url: `https://download.example/${encodeURIComponent(input.objectKey)}`, expiresAt: '2026-05-10T00:00:00.000Z' };
        },
        async headObject(input: { objectKey: string }) {
          return { exists: input.objectKey === 'stickers/remote-only/001/01.jpg', mimeType: 'image/jpeg', byteSize: 123 };
        },
        async deleteMediaObject() {},
      },
    });

    const response = await fetch(`${server.baseUrl}/api/stickers/asset/remote-only/001/01.jpg`, { redirect: 'manual' });

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'https://download.example/stickers%2Fremote-only%2F001%2F01.jpg');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=518400, immutable');
    assert.deepEqual(readRequests, [
      {
        objectKey: 'stickers/remote-only/001/01.jpg',
        expiresInSeconds: 604800,
        responseCacheControl: 'public, max-age=31536000, immutable',
      },
    ]);
  });

  it('rejects invalid or missing sticker asset objects', async () => {
    const invalidResponse = await fetch(`${server.baseUrl}/api/stickers/asset/remote-only/001/01.svg`, { redirect: 'manual' });
    assert.equal(invalidResponse.status, 400);

    await server.close();
    server = await createTestServer({
      mediaObjectStorage: {
        isConfigured: () => true,
        async putMediaObject() {},
        async createWriteUrl() {
          return { url: 'https://upload.example/unused', expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async createReadUrl() {
          return { url: 'https://download.example/unused', expiresAt: '2026-05-10T00:00:00.000Z' };
        },
        async headObject() {
          return { exists: false };
        },
        async deleteMediaObject() {},
      },
    });
    const missingResponse = await fetch(`${server.baseUrl}/api/stickers/asset/missing/001/01.jpg`, { redirect: 'manual' });
    assert.equal(missingResponse.status, 404);
  });

  it('returns push notification public configuration', async () => {
    const previousPublicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
    const previousPrivateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
    delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
    delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;

    try {
      const disabledResponse = await fetch(`${server.baseUrl}/api/push/vapid-public-key`);
      assert.equal(disabledResponse.status, 200);
      assert.deepEqual(await disabledResponse.json(), { enabled: false, publicKey: '' });

      process.env.WEB_PUSH_VAPID_PUBLIC_KEY = 'public-key';
      process.env.WEB_PUSH_VAPID_PRIVATE_KEY = 'private-key';
      const enabledResponse = await fetch(`${server.baseUrl}/api/push/vapid-public-key`);
      assert.equal(enabledResponse.status, 200);
      assert.deepEqual(await enabledResponse.json(), { enabled: true, publicKey: 'public-key' });
    } finally {
      if (previousPublicKey === undefined) delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
      else process.env.WEB_PUSH_VAPID_PUBLIC_KEY = previousPublicKey;
      if (previousPrivateKey === undefined) delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
      else process.env.WEB_PUSH_VAPID_PRIVATE_KEY = previousPrivateKey;
    }
  });

  it('saves and deletes push notification subscriptions', async () => {
    const body = {
      clientId: 'client-1',
      browserInstanceId: 'browser-1',
      subscription: {
        endpoint: 'https://push.example/subscription-1',
        keys: {
          p256dh: 'p256dh-key',
          auth: 'auth-key',
        },
      },
      userAgent: 'test-agent',
    };

    const saveResponse = await fetch(`${server.baseUrl}/api/push/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(saveResponse.status, 204);
    assert.deepEqual(server.store.pushSubscriptions.get(body.subscription.endpoint), {
      clientId: 'client-1',
      browserInstanceId: 'browser-1',
      endpoint: body.subscription.endpoint,
      p256dh: 'p256dh-key',
      auth: 'auth-key',
      userAgent: 'test-agent',
    });

    const deleteResponse = await fetch(`${server.baseUrl}/api/push/subscriptions`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', endpoint: body.subscription.endpoint }),
    });
    assert.equal(deleteResponse.status, 204);
    assert.equal(server.store.pushSubscriptions.has(body.subscription.endpoint), false);
  });

  it('returns 503 for unavailable subscription writes and 204 for repeated deletion', async () => {
    const url = `${server.baseUrl}/api/push/subscriptions`;
    const endpoint = 'https://push.example/device';
    const headers = { 'Content-Type': 'application/json' };
    const removal = { method: 'DELETE', headers, body: JSON.stringify({ clientId: 'client-1', endpoint }) };
    assert.equal((await fetch(url, removal)).status, 204);
    const fail = async () => { throw new Error('write unavailable'); };
    server.store.savePushSubscription = fail;
    server.store.deletePushSubscription = fail;
    const save = await fetch(url, {
      method: 'POST', headers,
      body: JSON.stringify({
        clientId: 'client-1', browserInstanceId: 'browser-1',
        subscription: { endpoint, keys: { p256dh: 'public-key', auth: 'token' } },
      }),
    });
    assert.equal(save.status, 503);
    assert.equal((await fetch(url, removal)).status, 503);
  });

  it('reports an unavailable preference instead of claiming notifications are enabled', async () => {
    server.store.isRoomNotificationsMuted = async () => { throw new Error('preference read failed'); };
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      headers: { 'X-Client-Id': 'client-1' },
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Unable to load room notification preference' });
  });

  it('returns an error instead of clearing owned rooms when the query fails', async () => {
    server.store.readRoomsByUser = async () => { throw new Error('room query failed'); };
    const response = await fetch(`${server.baseUrl}/api/clients/client-1/rooms`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Unable to load rooms' });
  });

  it('persists room notification preferences for each room member', async () => {
    const initialResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      headers: { 'X-Client-Id': 'client-1' },
    });
    assert.equal(initialResponse.status, 200);
    assert.deepEqual(await initialResponse.json(), { roomId: 'room-1', muted: false });

    const muteResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', muted: true }),
    });
    assert.equal(muteResponse.status, 200);
    assert.deepEqual(await muteResponse.json(), { roomId: 'room-1', muted: true });

    const savedResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      headers: { 'X-Client-Id': 'client-1' },
    });
    assert.equal(savedResponse.status, 200);
    assert.deepEqual(await savedResponse.json(), { roomId: 'room-1', muted: true });

    const unmuteResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', muted: false }),
    });
    assert.equal(unmuteResponse.status, 200);
    assert.deepEqual(await unmuteResponse.json(), { roomId: 'room-1', muted: false });
  });

  it('rejects room notification preferences for non-members', async () => {
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/notification-preference`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-2', muted: true }),
    });
    assert.equal(response.status, 403);
    assert.equal(server.store.roomNotificationMutes.size, 0);
  });

  it('persists a nickname scoped to the current room member', async () => {
    const initialResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/member-profile`, {
      headers: { 'X-Client-Id': 'client-1' },
    });
    assert.equal(initialResponse.status, 200);
    assert.deepEqual(await initialResponse.json(), { roomId: 'room-1', nickname: null });

    const updateResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/member-profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', nickname: '  软软   小狐  ' }),
    });
    assert.equal(updateResponse.status, 200);
    assert.deepEqual(await updateResponse.json(), { roomId: 'room-1', nickname: '软软 小狐' });
    assert.equal(server.store.roomNicknames.get('room-1:client-1'), '软软 小狐');

    const clearResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/member-profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', nickname: '' }),
    });
    assert.equal(clearResponse.status, 200);
    assert.deepEqual(await clearResponse.json(), { roomId: 'room-1', nickname: null });
  });

  it('rejects room nickname updates for non-members', async () => {
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/member-profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-2', nickname: 'Not a member' }),
    });
    assert.equal(response.status, 403);
    assert.equal(server.store.roomNicknames.size, 0);
  });

  it('returns account auth status for the current User ID', async () => {
    const response = await fetch(`${server.baseUrl}/api/auth/account?clientId=client-1`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      clientId: 'client-1',
      hasPassword: false,
      googleConfigured: false,
      account: null,
      roles: [],
      entitlement: null,
    });
  });

  it('returns public Google authentication configuration without a client session', async () => {
    await server.close();
    server = await createTestServer({ googleClientIds: ['google-client-id'] });

    const response = await fetch(`${server.baseUrl}/api/auth/config`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { googleConfigured: true });
  });

  it('links a Google account to the current User ID and reuses it on later Google login', async () => {
    await server.close();
    server = await createTestServer({
      googleClientIds: ['google-client-id'],
      verifyGoogleCredential: async (credential, clientIds) => {
        assert.equal(credential, 'google-id-token');
        assert.deepEqual(clientIds, ['google-client-id']);
        return {
          ok: true,
          profile: {
            providerSubject: 'google-subject-1',
            email: 'ada@example.com',
            emailVerified: true,
            displayName: 'Ada Lovelace',
            avatarUrl: 'https://example.com/ada.png',
          },
        };
      },
    });

    const linkResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', credential: 'google-id-token', intent: 'sign_in' }),
    });
    assert.equal(linkResponse.status, 200);
    const linkPayload = await linkResponse.json() as {
      clientId: string;
      clientAuthToken: string;
      hasPassword: boolean;
      nickname: string | null;
      account: ClientAccount;
    };
    assert.equal(linkPayload.clientId, 'client-1');
    assert.equal(linkPayload.hasPassword, false);
    assert.equal(linkPayload.nickname, 'Ada Lovelace');
    assert.equal(linkPayload.account.primaryClientId, 'client-1');
    assert.equal(linkPayload.account.email, 'ada@example.com');
    assert.ok(linkPayload.clientAuthToken.length > 20);
    assert.equal(server.store.nicknames.get('client-1'), 'Ada Lovelace');
    const savedToken = [...server.store.clientAuthTokens.values()][0];
    assert.equal(savedToken.clientId, 'client-1');
    assert.equal(savedToken.accountId, linkPayload.account.accountId);
    assert.equal(savedToken.authMethod, 'google');

    const statusResponse = await fetch(`${server.baseUrl}/api/auth/account?clientId=client-1&clientAuthToken=${encodeURIComponent(linkPayload.clientAuthToken)}`);
    assert.equal(statusResponse.status, 200);
    const statusPayload = await statusResponse.json() as { account: ClientAccount | null; googleConfigured: boolean };
    assert.equal(statusPayload.googleConfigured, true);
    assert.equal(statusPayload.account?.email, 'ada@example.com');

    const reuseResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-new', credential: 'google-id-token' }),
    });
    assert.equal(reuseResponse.status, 200);
    const reusePayload = await reuseResponse.json() as { clientId: string; account: ClientAccount };
    assert.equal(reusePayload.clientId, 'client-1');
    assert.equal(reusePayload.account.accountId, linkPayload.account.accountId);
    assert.equal(await server.store.getAccountByClientId('client-new'), null);
  });

  it('disconnects Google only after a password exists and preserves account state', async () => {
    await server.close();
    server = await createTestServer({
      googleClientIds: ['google-client-id'],
      platformAdminEmails: ['ada@example.com'],
      verifyGoogleCredential: async () => ({
        ok: true,
        profile: {
          providerSubject: 'google-disconnect-subject',
          email: 'ada@example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        },
      }),
    });

    const googleResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', credential: 'google-id-token' }),
    });
    assert.equal(googleResponse.status, 200);
    const googleSession = await googleResponse.json() as {
      clientAuthToken: string;
      account: ClientAccount;
      roles: string[];
    };
    assert.deepEqual(googleSession.roles, ['admin']);

    const lockedOutResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'DELETE',
      headers: {
        'X-Client-Id': 'client-1',
        'X-Client-Auth-Token': googleSession.clientAuthToken,
      },
    });
    assert.equal(lockedOutResponse.status, 409);
    assert.deepEqual(await lockedOutResponse.json(), {
      error: 'Set a User ID password before disconnecting Google',
      code: 'PASSWORD_REQUIRED',
    });
    assert.equal((await server.store.getAccountByClientId('client-1'))?.googleLinked, true);

    const passwordResponse = await fetch(`${server.baseUrl}/api/client-auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-1',
        password: 'password-1',
        clientAuthToken: googleSession.clientAuthToken,
      }),
    });
    assert.equal(passwordResponse.status, 200);
    const passwordSession = await passwordResponse.json() as { clientAuthToken: string };

    const disconnectResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'DELETE',
      headers: {
        'X-Client-Id': 'client-1',
        'X-Client-Auth-Token': passwordSession.clientAuthToken,
      },
    });
    assert.equal(disconnectResponse.status, 200);
    const disconnected = await disconnectResponse.json() as {
      account: ClientAccount;
      hasPassword: boolean;
      roles: string[];
      entitlement: AccountEntitlement;
    };
    assert.equal(disconnected.hasPassword, true);
    assert.equal(disconnected.account.googleLinked, false);
    assert.equal(disconnected.account.provider, 'password');
    assert.equal(disconnected.account.email, undefined);
    assert.deepEqual(disconnected.roles, ['admin']);
    assert.equal(disconnected.entitlement.tier, 'free');
    assert.equal(await server.store.getAccountByGoogleSubject('google-disconnect-subject'), null);
  });

  it('requires an existing auth token before linking Google to a protected User ID', async () => {
    await server.close();
    server = await createTestServer({
      googleClientIds: ['google-client-id'],
      verifyGoogleCredential: async () => ({
        ok: true,
        profile: {
          providerSubject: 'google-subject-2',
          email: 'grace@example.com',
          emailVerified: true,
          displayName: 'Grace Hopper',
        },
      }),
    });

    const setPasswordResponse = await fetch(`${server.baseUrl}/api/client-auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(setPasswordResponse.status, 200);
    const { clientAuthToken } = await setPasswordResponse.json() as { clientAuthToken: string };

    const missingTokenResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', credential: 'google-id-token' }),
    });
    assert.equal(missingTokenResponse.status, 401);

    const authorizedResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', credential: 'google-id-token', clientAuthToken, intent: 'sign_in' }),
    });
    assert.equal(authorizedResponse.status, 200);
    const payload = await authorizedResponse.json() as { clientId: string; hasPassword: boolean; account: ClientAccount };
    assert.equal(payload.clientId, 'client-1');
    assert.equal(payload.hasPassword, true);
    assert.equal(payload.account.email, 'grace@example.com');
  });

  for (const sessionState of ['missing', 'invalid', 'expired'] as const) {
    it(`signs in with a new Google identity without claiming a password account (${sessionState} session)`, async () => {
      await server.close();
      server = await createTestServer({
        googleClientIds: ['google-client-id'],
        verifyGoogleCredential: async () => ({
          ok: true,
          profile: {
            providerSubject: 'independent-google-subject',
            email: 'new-google@example.com',
            emailVerified: true,
          },
        }),
      });
      const passwordResponse = await fetch(`${server.baseUrl}/api/client-auth/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
      });
      assert.equal(passwordResponse.status, 200);
      const passwordSession = await passwordResponse.json() as { clientAuthToken: string };
      const originalAccount = await server.store.getAccountByClientId('client-1');
      const originalPassword = await server.store.getClientPasswordHash('client-1');
      if (sessionState === 'expired') {
        const token = server.store.clientAuthTokens.get(hashClientAuthToken(passwordSession.clientAuthToken))!;
        token.expiresAt = '2020-01-01T00:00:00.000Z';
      }
      const clientAuthToken = sessionState === 'expired' ? passwordSession.clientAuthToken
        : sessionState === 'invalid' ? 'invalid-session-token' : undefined;
      const response = await fetch(`${server.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-1', credential: 'google-id-token', intent: 'sign_in', clientAuthToken,
        }),
      });
      assert.equal(response.status, 200);
      const signedIn = await response.json() as {
        clientId: string; clientAuthToken: string; hasPassword: boolean; account: ClientAccount;
      };
      assert.notEqual(signedIn.clientId, 'client-1');
      assert.notEqual(signedIn.account.accountId, originalAccount?.accountId);
      assert.equal(signedIn.account.googleLinked, true);
      assert.equal(signedIn.hasPassword, false);
      assert.deepEqual(await server.store.getAccountByClientId('client-1'), originalAccount);
      assert.equal(await server.store.getClientPasswordHash('client-1'), originalPassword);
      const status = await fetch(`${server.baseUrl}/api/auth/account`, {
        headers: { 'X-Client-Id': signedIn.clientId, 'X-Client-Auth-Token': signedIn.clientAuthToken },
      });
      assert.equal(status.status, 200);
      const oldAccountStatus = await fetch(`${server.baseUrl}/api/auth/account`, {
        headers: { 'X-Client-Id': 'client-1', 'X-Client-Auth-Token': signedIn.clientAuthToken },
      });
      assert.equal(oldAccountStatus.status, 401);

      const repeatResponse = await fetch(`${server.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'client-1', credential: 'google-id-token', intent: 'sign_in' }),
      });
      assert.equal(repeatResponse.status, 200);
      const repeated = await repeatResponse.json() as { clientId: string; account: ClientAccount };
      assert.equal(repeated.clientId, signedIn.clientId);
      assert.equal(repeated.account.accountId, signedIn.account.accountId);
    });
  }

  it('sets client ID passwords and issues login tokens', async () => {
    const initialStatusResponse = await fetch(`${server.baseUrl}/api/client-auth/client-1/status`);
    assert.equal(initialStatusResponse.status, 200);
    assert.deepEqual(await initialStatusResponse.json(), { clientId: 'client-1', hasPassword: false, hasAccount: false });

    const setPasswordResponse = await fetch(`${server.baseUrl}/api/client-auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(setPasswordResponse.status, 200);
    const setPasswordPayload = await setPasswordResponse.json() as { clientId: string; clientAuthToken: string; hasPassword: boolean };
    assert.equal(setPasswordPayload.clientId, 'client-1');
    assert.equal(setPasswordPayload.hasPassword, true);
    assert.equal(typeof setPasswordPayload.clientAuthToken, 'string');
    assert.ok(setPasswordPayload.clientAuthToken.length > 20);
    assert.equal(server.store.clientPasswords.has('client-1'), true);
    const issuedPasswordToken = [...server.store.clientAuthTokens.values()][0];
    assert.ok(issuedPasswordToken?.expiresAt);
    assert.ok(Date.parse(issuedPasswordToken!.expiresAt!) > Date.now());

    const updatedStatusResponse = await fetch(`${server.baseUrl}/api/client-auth/client-1/status`);
    assert.equal(updatedStatusResponse.status, 200);
    assert.deepEqual(await updatedStatusResponse.json(), { clientId: 'client-1', hasPassword: true, hasAccount: true });

    const badLoginResponse = await fetch(`${server.baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'wrong-password' }),
    });
    assert.equal(badLoginResponse.status, 401);

    const loginResponse = await fetch(`${server.baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(loginResponse.status, 200);
    const loginPayload = await loginResponse.json() as { clientId: string; clientAuthToken: string; hasPassword: boolean; nickname: string | null };
    assert.equal(loginPayload.clientId, 'client-1');
    assert.equal(loginPayload.hasPassword, true);
    assert.equal(loginPayload.nickname, null);
    assert.ok(loginPayload.clientAuthToken.length > 20);

    await server.store.setClientNickname('client-1', 'Ada');
    const loginWithNicknameResponse = await fetch(`${server.baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(loginWithNicknameResponse.status, 200);
    const loginWithNicknamePayload = await loginWithNicknameResponse.json() as { nickname: string | null };
    assert.equal(loginWithNicknamePayload.nickname, 'Ada');
  });

  it('rate limits password authentication and returns a Retry-After boundary', async () => {
    await server.close();
    server = await createTestServer({
      clientLoginRateLimiter: {
        async consume() {
          return { allowed: false, retryAfterSeconds: 42 };
        },
        async resetClient() {},
      },
    });

    const response = await fetch(`${server.baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '42');
    assert.deepEqual(await response.json(), {
      error: 'Too many authentication attempts. Try again later.',
    });
  });

  it('does not persist partial password credentials when the atomic store operation fails', async () => {
    server.store.setPasswordAccountCredentials = async () => {
      throw new Error('forced credential transaction failure');
    };

    const response = await fetch(`${server.baseUrl}/api/client-auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-atomic', password: 'password-1' }),
    });
    assert.equal(response.status, 503);
    assert.equal(server.store.clientPasswords.has('client-atomic'), false);
    assert.equal(server.store.clientAccountLinks.has('client-atomic'), false);
    assert.equal(
      [...server.store.clientAuthTokens.values()].some(token => token.clientId === 'client-atomic'),
      false,
    );
  });

  it('fails closed when account authentication storage is unavailable', async () => {
    server.store.getClientPasswordHash = async () => {
      throw new Error('forced authentication read failure');
    };

    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'Authentication service temporarily unavailable',
    });
  });

  it('updates membership and grants credits through the protected admin boundary', async () => {
    await server.close();
    server = await createTestServer({ platformAdminEmails: ['realruitao@gmail.com'] });
    const adminAccount = sampleClientAccount({
      accountId: 'admin-account',
      primaryClientId: 'admin-client',
      provider: 'google',
      providerSubject: 'realruitao-google-subject',
      googleLinked: true,
      email: 'realruitao@gmail.com',
      emailVerified: true,
    });
    const memberAccount = sampleClientAccount({
      accountId: 'member-account',
      primaryClientId: 'client-1',
      provider: 'password',
      providerSubject: 'client-1',
      googleLinked: false,
    });
    const adminSession = 'admin-session';
    const memberSession = 'member-session';
    server.store.accounts.set(adminAccount.accountId, adminAccount);
    server.store.accounts.set(memberAccount.accountId, memberAccount);
    server.store.clientAccountLinks.set(adminAccount.primaryClientId, adminAccount.accountId);
    server.store.clientAccountLinks.set(memberAccount.primaryClientId, memberAccount.accountId);
    server.store.clientAuthTokens.set(hashClientAuthToken(adminSession), {
      clientId: adminAccount.primaryClientId,
      accountId: adminAccount.accountId,
      authMethod: 'password',
      tokenHash: hashClientAuthToken(adminSession),
      createdAt: '2026-05-03T00:00:00.000Z',
    });
    server.store.clientAuthTokens.set(hashClientAuthToken(memberSession), {
      clientId: memberAccount.primaryClientId,
      accountId: memberAccount.accountId,
      authMethod: 'password',
      tokenHash: hashClientAuthToken(memberSession),
      createdAt: '2026-05-03T00:00:00.000Z',
    });
    assert.deepEqual(await server.store.getAccountRoles(adminAccount.accountId), []);
    await server.store.updateAccountMembership({
      accountId: memberAccount.accountId,
      tier: 'free',
      status: 'active',
    });

    const unauthorized = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'pro', status: 'active' }),
      },
    );
    assert.equal(unauthorized.status, 401);
    await unauthorized.json();

    const forbidden = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': memberAccount.primaryClientId,
          'X-Client-Auth-Token': memberSession,
        },
        body: JSON.stringify({ tier: 'pro', status: 'active' }),
      },
    );
    assert.equal(forbidden.status, 403);
    await forbidden.json();

    const accountResponse = await fetch(
      `${server.baseUrl}/api/auth/account?clientId=${adminAccount.primaryClientId}`,
      {
        headers: {
          'X-Client-Id': adminAccount.primaryClientId,
          'X-Client-Auth-Token': adminSession,
        },
      },
    );
    assert.equal(accountResponse.status, 200);
    assert.deepEqual((await accountResponse.json() as { roles: string[] }).roles, ['admin']);
    assert.deepEqual(await server.store.getAccountRoles(adminAccount.accountId), ['admin']);

    const invalidPeriod = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': adminAccount.primaryClientId,
          'X-Client-Auth-Token': adminSession,
        },
        body: JSON.stringify({
          tier: 'pro',
          status: 'active',
          currentPeriodStart: 'not-a-timestamp',
        }),
      },
    );
    assert.equal(invalidPeriod.status, 400);
    await invalidPeriod.json();

    const response = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': adminAccount.primaryClientId,
          'X-Client-Auth-Token': adminSession,
          'Idempotency-Key': 'invoice-1',
        },
        body: JSON.stringify({
          tier: 'pro',
          status: 'active',
          creditGrantUsd: 20,
        }),
      },
    );
    assert.equal(response.status, 200);
    const payload = await response.json() as { entitlement: AccountEntitlement };
    assert.equal(payload.entitlement.tier, 'pro');
    assert.equal(payload.entitlement.creditBalanceUsd, 20);
    assert.equal(payload.entitlement.queuePriority, 20);

    const retry = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': adminAccount.primaryClientId,
          'X-Client-Auth-Token': adminSession,
          'Idempotency-Key': 'invoice-1',
        },
        body: JSON.stringify({
          tier: 'pro',
          status: 'active',
          creditGrantUsd: 20,
        }),
      },
    );
    assert.equal(retry.status, 200);
    const retryPayload = await retry.json() as { entitlement: AccountEntitlement };
    assert.equal(retryPayload.entitlement.creditBalanceUsd, 20);

    server.store.applyAccountMembershipChange = async () => {
      throw new Error('Membership idempotency key is already bound to a different change');
    };
    const conflict = await fetch(
      `${server.baseUrl}/api/admin/accounts/${memberAccount.accountId}/membership`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': adminAccount.primaryClientId,
          'X-Client-Auth-Token': adminSession,
          'Idempotency-Key': 'invoice-1',
        },
        body: JSON.stringify({
          tier: 'priority',
          status: 'active',
          creditGrantUsd: 20,
        }),
      },
    );
    assert.equal(conflict.status, 409);
    await conflict.json();
  });

  it('requires valid client auth tokens after a User ID password is set', async () => {
    const setPasswordResponse = await fetch(`${server.baseUrl}/api/client-auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', password: 'password-1' }),
    });
    assert.equal(setPasswordResponse.status, 200);
    const { clientAuthToken } = await setPasswordResponse.json() as { clientAuthToken: string };

    const missingTokenResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1`);
    assert.equal(missingTokenResponse.status, 401);
    assert.deepEqual(await missingTokenResponse.json(), { error: 'User ID password login is required' });

    const invalidTokenResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1&clientAuthToken=bad-token`);
    assert.equal(invalidTokenResponse.status, 401);

    const authorizedResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1&clientAuthToken=${encodeURIComponent(clientAuthToken)}`);
    assert.equal(authorizedResponse.status, 200);
    assert.deepEqual(await authorizedResponse.json(), [sampleMessage()]);

    const logoutResponse = await fetch(`${server.baseUrl}/api/client-auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', clientAuthToken }),
    });
    assert.equal(logoutResponse.status, 204);

    const afterLogoutResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1&clientAuthToken=${encodeURIComponent(clientAuthToken)}`);
    assert.equal(afterLogoutResponse.status, 401);
  });

  it('rejects room message API reads without membership', async () => {
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-2`);

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Not authorized to access this room' });
  });

  it('creates one persisted audio transcription record per audio asset and reuses an in-flight job', async () => {
    await server.close();
    const audioTranscriptionJobs: AudioTranscriptionJob[] = [];
    let resolveAudioTranscriptionJob: () => void = () => {};
    server = await createTestServer({
      audioTranscriptionRunner: async (job) => {
        audioTranscriptionJobs.push(job);
        await new Promise<void>(resolve => {
          resolveAudioTranscriptionJob = resolve;
        });
      },
    });

    const audioMessage = sampleMessage({
      id: 'audio-message-1',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'audio-asset-1',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
        durationMs: 1200,
      },
    });
    const audioAsset: MediaAsset = {
      id: 'audio-asset-1',
      roomId: 'room-1',
      messageId: 'audio-message-1',
      objectKey: 'rooms/room-1/media/audio/audio-asset-1',
      kind: 'audio',
      mimeType: 'audio/webm',
      byteSize: 456,
      durationMs: 1200,
      createdAt: audioMessage.timestamp,
    };
    server.store.messages = [audioMessage];
    server.store.mediaAssets.set(audioAsset.id, audioAsset);

    const initialResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages/audio-message-1/audio-transcription?clientId=client-1`);
    assert.equal(initialResponse.status, 200);
    assert.deepEqual(await initialResponse.json(), {
      assetId: 'audio-asset-1',
      roomId: 'room-1',
      messageId: 'audio-message-1',
      status: 'not_requested',
    });

    const firstStartResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages/audio-message-1/audio-transcription`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1' }),
    });
    assert.equal(firstStartResponse.status, 202);
    const firstStartPayload = await firstStartResponse.json() as { assetId: string; status: string };
    assert.equal(firstStartPayload.assetId, 'audio-asset-1');
    assert.equal(firstStartPayload.status, 'pending');
    assert.equal(server.store.audioTranscriptions.get('audio-asset-1')?.messageId, 'audio-message-1');

    const secondStartResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages/audio-message-1/audio-transcription`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1' }),
    });
    assert.equal(secondStartResponse.status, 202);
    assert.equal(audioTranscriptionJobs.length, 1);
    assert.equal(audioTranscriptionJobs[0].record.assetId, 'audio-asset-1');
    assert.equal(audioTranscriptionJobs[0].asset.objectKey, audioAsset.objectKey);

    resolveAudioTranscriptionJob();
  });

  it('checks room membership and audio message type before exposing audio transcription state', async () => {
    const textResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages/message-1/audio-transcription?clientId=client-1`);
    assert.equal(textResponse.status, 400);
    assert.deepEqual(await textResponse.json(), { error: 'Message is not an audio message' });

    const audioMessage = sampleMessage({
      id: 'audio-message-2',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'audio-asset-2',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
      },
    });
    server.store.messages = [audioMessage];
    server.store.mediaAssets.set('audio-asset-2', {
      id: 'audio-asset-2',
      roomId: 'room-1',
      messageId: 'audio-message-2',
      objectKey: 'rooms/room-1/media/audio/audio-asset-2',
      kind: 'audio',
      mimeType: 'audio/webm',
      byteSize: 456,
      createdAt: audioMessage.timestamp,
    });

    const unauthorizedResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages/audio-message-2/audio-transcription?clientId=client-2`);
    assert.equal(unauthorizedResponse.status, 403);
    assert.deepEqual(await unauthorizedResponse.json(), { error: 'Not authorized to access this room' });
  });

  it('returns large room message histories as complete ordered JSON and writes a response-size baseline', async () => {
    const largeMessages = Array.from({ length: 120 }, (_, index) => largeMessage(index));
    server.store.messages = largeMessages;

    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/messages?clientId=client-1`);

    assert.equal(response.status, 200);
    const rawBody = await response.text();
    const parsed = JSON.parse(rawBody) as Message[];
    assert.equal(parsed.length, largeMessages.length);
    assert.deepEqual(parsed.map(item => item.id), largeMessages.map(item => item.id));
    assert.deepEqual(parsed.map(item => item.content), largeMessages.map(item => item.content));

    const responseBytes = Buffer.byteLength(rawBody, 'utf8');
    assert.ok(responseBytes > 200_000, `Expected large response baseline, got ${responseBytes} bytes`);
    await writeLargeHistoryBaseline({
      messageCount: parsed.length,
      responseBytes,
      firstMessageId: parsed[0].id,
      lastMessageId: parsed[parsed.length - 1].id,
    });
  });

  it('generates AI role drafts and rejects invalid or failed generation requests', async () => {
    await server.store.createPasswordAccountForClient({ accountId: 'role-account', clientId: 'client-1' });
    await server.store.saveClientAuthToken({ clientId: 'client-1', tokenHash: hashClientAuthToken('role-token'), createdAt: new Date().toISOString() });
    const response = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', clientAuthToken: 'role-token', idea: '  Create a strict reviewer  ' }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      name: 'Review Expert',
      systemPrompt: 'Review implementation decisions carefully.',
    });
    assert.deepEqual(server.generatedRoleIdeas, ['Create a strict reviewer']);

    const invalidResponse = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', clientAuthToken: 'role-token', idea: ' ' }),
    });
    assert.equal(invalidResponse.status, 400);

    const failedResponse = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1', clientAuthToken: 'role-token', idea: 'fail generation' }),
    });
    assert.equal(failedResponse.status, 502);
    assert.deepEqual(await failedResponse.json(), { error: 'Failed to generate AI role draft' });
  });

  it('requires a client id and rate limits AI role draft generation by IP', async () => {
    const missingClientResponse = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idea: 'Create a strict reviewer' }),
    });
    assert.equal(missingClientResponse.status, 400);

    // Funded accounts share the per-IP rate limit.
    for (let index = 0; index < 5; index += 1) {
      await server.store.createPasswordAccountForClient({ accountId: `role-rate-account-${index}`, clientId: `client-rate-limited-${index}` });
      await server.store.saveClientAuthToken({ clientId: `client-rate-limited-${index}`, tokenHash: hashClientAuthToken('role-token'), createdAt: new Date().toISOString() });
      const rateAllowedResponse = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: `client-rate-limited-${index}`, clientAuthToken: 'role-token', idea: `Create role ${index}` }),
      });
      assert.equal(rateAllowedResponse.status, 200);
    }

    const rateLimitedResponse = await fetch(`${server.baseUrl}/api/ai-role-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-rate-limited', idea: 'Create one more role' }),
    });
    assert.equal(rateLimitedResponse.status, 429);
  });

  it('creates rooms and broadcasts the new room to the creator', async () => {
    const response = await fetch(`${server.baseUrl}/api/clients/client-2/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Created Room', description: 'API room' }),
    });

    assert.equal(response.status, 201);
    const room = await response.json() as Room;
    assert.equal(room.id, 'generated-room');
    assert.equal(room.name, 'Created Room');
    assert.equal(room.description, 'API room');
    assert.equal(room.creatorId, 'client-2');
    assert.deepEqual(server.emitted, [{ target: 'client-2', event: 'new_room', payload: room }]);
  });

  it('creates code-agent rooms through the API only when rollout controls allow it', async () => {
    const response = await fetch(`${server.baseUrl}/api/clients/client-2/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'API Code Agent', description: 'Code work', type: 'codeAgent' }),
    });

    assert.equal(response.status, 201);
    const room = await response.json() as Room;
    assert.equal(room.id, 'generated-room');
    assert.equal(room.name, 'API Code Agent');
    assert.equal(room.description, 'Code work');
    assert.equal(room.type, 'codeAgent');
    assert.equal(room.sandboxStatus, 'none');
    assert.equal(room.codeAgentStatus, 'idle');
    assert.ok(room.sandboxUpdatedAt);
    assert.deepEqual(server.emitted, [{ target: 'client-2', event: 'new_room', payload: room }]);

    const deniedServer = await createTestServer({
      codeAgentAccess: createCodeAgentAccessControl({ enabled: false }),
    });
    try {
      const deniedResponse = await fetch(`${deniedServer.baseUrl}/api/clients/client-2/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'API Code Agent', type: 'codeAgent' }),
      });

      assert.equal(deniedResponse.status, 403);
      assert.deepEqual(await deniedResponse.json(), { error: 'Workspace is disabled' });
      assert.equal(deniedServer.store.savedRooms.length, 0);
      assert.deepEqual(deniedServer.emitted, []);
    } finally {
      await deniedServer.close();
    }
  });

  it('does not emit API rooms when room persistence fails', async () => {
    server.store.saveRoom = async (room: Room) => {
      server.store.savedRooms.push(room);
      return null;
    };

    const response = await fetch(`${server.baseUrl}/api/clients/client-2/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Unsaved Room' }),
    });

    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Failed to create room' });
    assert.equal(server.store.savedRooms.length, 1);
    assert.deepEqual(server.emitted, []);
  });

  it('rejects invalid room and message creation requests', async () => {
    const roomResponse = await fetch(`${server.baseUrl}/api/clients/client-1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: 'missing name' }),
    });
    assert.equal(roomResponse.status, 400);
    assert.deepEqual(await roomResponse.json(), { error: 'Room name and client ID are required' });

    const messageResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-1' }),
    });
    assert.equal(messageResponse.status, 400);
    assert.deepEqual(await messageResponse.json(), { error: 'Client ID, room ID, and message content are required' });
  });

  it('creates text messages and leaves durable room fan-out to room_events', async () => {
    server.store.members.add('room-1:client-2');
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-2', content: 'hello from API' }),
    });

    assert.equal(response.status, 201);
    const message = await response.json() as Message;
    assert.equal(message.clientId, 'client-2');
    assert.equal(message.roomId, 'room-1');
    assert.equal(message.content, 'hello from API');
    assert.equal(message.messageType, 'text');
    assert.equal(server.store.appendedMessages[0].id, message.id);
    assert.deepEqual(server.emitted, [
      { target: 'client-1', event: 'room_updated', payload: sampleRoom({ lastActivityAt: message.timestamp }) },
    ]);
  });

  it('does not emit ghost API messages when persistence fails', async () => {
    server.store.appendMessage = async () => null;
    server.store.members.add('room-1:client-2');

    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'client-2', content: 'unsaved message' }),
    });

    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Failed to create message' });
    assert.deepEqual(server.emitted, []);
  });

  it('creates media messages atomically and leaves durable room fan-out to room_events', async () => {
    server.store.members.add('room-1:client-2');

    const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
      }),
    });
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json() as { assetId: string; objectKey: string; uploadUrl: string };
    assert.ok(upload.assetId);
    assert.equal(upload.objectKey, `rooms/room-1/media/image/${upload.assetId}`);
    assert.equal(upload.uploadUrl, `https://upload.example/${encodeURIComponent(upload.objectKey)}`);
    assert.deepEqual(server.store.pendingMediaUploads.get(upload.assetId), {
      assetId: upload.assetId,
      roomId: 'room-1',
      objectKey: upload.objectKey,
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
      uploadedByClientId: 'client-2',
      createdAt: server.store.pendingMediaUploads.get(upload.assetId)?.createdAt,
      expiresAt: server.store.pendingMediaUploads.get(upload.assetId)?.expiresAt,
    });

    const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        objectKey: upload.objectKey,
        username: 'Alice',
        width: 40,
        height: 30,
        clientBatchId: 'mixed-batch',
        clientBatchIndex: 0,
      }),
    });

    assert.equal(completeResponse.status, 201);
    const message = await completeResponse.json() as Message;
    assert.equal(message.clientId, 'client-2');
    assert.equal(message.roomId, 'room-1');
    assert.equal(message.messageType, 'media');
    assert.equal(message.mimeType, 'image/webp');
    assert.equal(message.clientBatchId, 'mixed-batch');
    assert.equal(message.clientBatchIndex, 0);
    assert.deepEqual(message.mediaAsset, {
      id: upload.assetId,
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
      width: 40,
      height: 30,
    });
    assert.equal(server.store.appendedMessages[0].id, message.id);
    assert.equal(server.store.appendedMediaAssets[0].messageId, message.id);
    assert.equal(server.store.pendingMediaUploads.has(upload.assetId), false);
    assert.deepEqual(server.emitted, [
      { target: 'client-1', event: 'room_updated', payload: sampleRoom({ lastActivityAt: message.timestamp }) },
    ]);
  });

  it('rejects parameterized SVG MIME types when initializing and completing image uploads', async () => {
    server.store.members.add('room-1:client-svg');

    const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-svg',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/svg+xml;charset=utf-8',
        byteSize: 123,
      }),
    });
    assert.equal(uploadResponse.status, 400);
    assert.deepEqual(await uploadResponse.json(), { error: 'Unsupported media MIME type' });

    const assetId = 'asset-parameterized-svg';
    const objectKey = `rooms/room-1/media/image/${assetId}`;
    server.store.pendingMediaUploads.set(assetId, pendingUpload({
      assetId,
      objectKey,
      kind: 'image',
      mimeType: 'image/svg+xml;charset=utf-8',
      byteSize: 123,
      uploadedByClientId: 'client-svg',
    }));

    const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-svg',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'IMAGE/SVG+XML; charset=UTF-8',
        byteSize: 123,
        objectKey,
      }),
    });
    assert.equal(completeResponse.status, 400);
    assert.deepEqual(await completeResponse.json(), { error: 'Unsupported media MIME type' });
    assert.equal(server.store.appendedMediaAssets.length, 0);
  });

  it('creates file media messages with arbitrary MIME types and sanitized filenames', async () => {
    server.store.members.add('room-1:client-file');

    const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-file',
        roomId: 'room-1',
        kind: 'file',
        mimeType: 'text/html',
        byteSize: 321,
        filename: '../docs/report.html',
      }),
    });
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json() as { assetId: string; objectKey: string; uploadUrl: string };
    assert.equal(upload.objectKey, `rooms/room-1/media/file/${upload.assetId}`);
    assert.equal(server.store.pendingMediaUploads.get(upload.assetId)?.filename, 'report.html');

    const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-file',
        roomId: 'room-1',
        kind: 'file',
        mimeType: 'text/html',
        byteSize: 321,
        objectKey: upload.objectKey,
        filename: 'ignored.html',
      }),
    });

    assert.equal(completeResponse.status, 201);
    const message = await completeResponse.json() as Message;
    assert.deepEqual(message.mediaAsset, {
      id: upload.assetId,
      kind: 'file',
      mimeType: 'text/html',
      byteSize: 321,
      filename: 'report.html',
    });
    assert.equal(server.store.appendedMediaAssets[0].filename, 'report.html');
  });

  it('rejects media filenames containing line breaks', async () => {
    server.store.members.add('room-1:client-crlf');

    const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-crlf',
        roomId: 'room-1',
        kind: 'file',
        mimeType: 'text/plain',
        byteSize: 12,
        filename: 'safe.txt\r\nContent-Disposition: inline',
      }),
    });
    assert.equal(uploadResponse.status, 400);
    assert.deepEqual(await uploadResponse.json(), { error: 'Filename must not contain line breaks' });

    const assetId = 'asset-crlf-complete';
    const objectKey = `rooms/room-1/media/file/${assetId}`;
    server.store.pendingMediaUploads.set(assetId, pendingUpload({
      assetId,
      objectKey,
      kind: 'file',
      mimeType: 'text/plain',
      byteSize: 12,
      uploadedByClientId: 'client-crlf',
    }));

    const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-crlf',
        roomId: 'room-1',
        kind: 'file',
        mimeType: 'text/plain',
        byteSize: 12,
        objectKey,
        filename: 'safe.txt\nx',
      }),
    });
    assert.equal(completeResponse.status, 400);
    assert.deepEqual(await completeResponse.json(), { error: 'Filename must not contain line breaks' });
  });

  it('allows a 20 MiB Live Photo while retaining the ordinary image limit', async () => {
    const clientId = 'client-live-photo';
    server.store.members.add('room-1:' + clientId);
    for (const mimeType of ['image/x-livp', 'image/jpeg']) {
      const response = await fetch(server.baseUrl + '/api/media/uploads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId, roomId: 'room-1', kind: 'image', mimeType, byteSize: 20 * 1024 * 1024 }),
      });
      assert.equal(response.status, mimeType === 'image/x-livp' ? 201 : 413);
    }
  });

  it('limits generic file uploads to 50 MB', async () => {
    server.store.members.add('room-1:client-file-large');

    const response = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-file-large',
        roomId: 'room-1',
        kind: 'file',
        mimeType: 'application/zip',
        byteSize: 50 * 1024 * 1024 + 1,
        filename: 'archive.zip',
      }),
    });

    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: 'Media file is too large' });
  });

  it('requires initialized pending media uploads before completion', async () => {
    server.store.members.add('room-1:client-2');
    const assetId = 'asset-without-pending';
    const objectKey = `rooms/room-1/media/image/${assetId}`;

    const response = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        objectKey,
      }),
    });

    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'Media upload was not initialized or has expired' });
    assert.equal(server.store.appendedMediaAssets.length, 0);
  });

  it('deletes pending uploads and objects when completed media object metadata mismatches', async () => {
    await server.close();
    const deletedObjects: string[] = [];
    let objectHead: { exists: boolean; byteSize?: number; mimeType?: string } = {
      exists: true,
      byteSize: 999,
      mimeType: 'image/webp',
    };
    server = await createTestServer({
      mediaObjectStorage: {
        isConfigured: () => true,
        async createWriteUrl({ objectKey }: { objectKey: string }) {
          return { url: `https://upload.example/${encodeURIComponent(objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async createReadUrl({ objectKey }: { objectKey: string }) {
          return { url: `https://download.example/${encodeURIComponent(objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async headObject() {
          return objectHead;
        },
        async deleteMediaObject(objectKey: string) {
          deletedObjects.push(objectKey);
        },
      },
    });
    server.store.members.add('room-1:client-2');

    const sizeAssetId = 'asset-size-mismatch';
    const sizeObjectKey = `rooms/room-1/media/image/${sizeAssetId}`;
    server.store.pendingMediaUploads.set(sizeAssetId, pendingUpload({
      assetId: sizeAssetId,
      objectKey: sizeObjectKey,
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
    }));

    const sizeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${sizeAssetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        objectKey: sizeObjectKey,
      }),
    });

    assert.equal(sizeResponse.status, 409);
    assert.deepEqual(await sizeResponse.json(), { error: 'Uploaded media object size does not match' });
    assert.equal(server.store.pendingMediaUploads.has(sizeAssetId), false);

    objectHead = { exists: true, byteSize: 123, mimeType: 'image/png' };
    const mimeAssetId = 'asset-mime-mismatch';
    const mimeObjectKey = `rooms/room-1/media/image/${mimeAssetId}`;
    server.store.pendingMediaUploads.set(mimeAssetId, pendingUpload({
      assetId: mimeAssetId,
      objectKey: mimeObjectKey,
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
    }));

    const mimeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${mimeAssetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        objectKey: mimeObjectKey,
      }),
    });

    assert.equal(mimeResponse.status, 409);
    assert.deepEqual(await mimeResponse.json(), { error: 'Uploaded media object MIME type does not match' });
    assert.equal(server.store.pendingMediaUploads.has(mimeAssetId), false);
    assert.deepEqual(deletedObjects, [sizeObjectKey, mimeObjectKey]);
    assert.equal(server.store.appendedMediaAssets.length, 0);
  });

  it('rate limits media upload URL creation', async () => {
    server.store.members.add('room-1:client-upload-rate');

    for (let index = 0; index < 20; index += 1) {
      const response = await fetch(`${server.baseUrl}/api/media/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-upload-rate',
          roomId: 'room-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
        }),
      });
      assert.equal(response.status, 201);
    }

    const rateLimitedResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-upload-rate',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
      }),
    });

    assert.equal(rateLimitedResponse.status, 429);
  });

  it('sweeps expired pending media uploads and deletes their objects', async () => {
    await server.close();
    let nowMs = Date.parse('2026-05-03T00:00:00.000Z');
    server = await createTestServer({
      mediaUploadCleanup: {
        pendingUploadTtlMs: 5,
        sweepIntervalMs: 10,
        nowMs: () => nowMs,
      },
    });
    server.store.members.add('room-1:client-2');

    const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
      }),
    });
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json() as { assetId: string; objectKey: string };
    assert.equal(server.store.pendingMediaUploads.has(upload.assetId), true);

    nowMs += 6;
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.equal(server.store.pendingMediaUploads.has(upload.assetId), false);
    assert.deepEqual(server.deletedMediaObjects, [upload.objectKey]);
  });

  it('supports local development media upload and download routes', async () => {
    await server.close();
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'roomtalk-route-media-'));
    server = await createTestServer({
      mediaObjectStorage: new LocalMediaObjectStorage(rootDir, new Logger('LocalMediaRouteTest')),
    });

    try {
      server.store.members.add('room-1:client-local-file');
      const bytes = Buffer.from('image-bytes');

      const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-local-file',
          roomId: 'room-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: bytes.length,
        }),
      });

      assert.equal(uploadResponse.status, 201);
      const upload = await uploadResponse.json() as { assetId: string; objectKey: string; uploadUrl: string };
      assert.match(upload.uploadUrl, /^\/api\/media\/local-objects\//);

      const missingDownloadResponse = await fetch(`${server.baseUrl}${upload.uploadUrl}`);
      assert.equal(missingDownloadResponse.status, 404);
      assert.deepEqual(await missingDownloadResponse.json(), { error: 'Media object not found' });

      const putResponse = await fetch(`${server.baseUrl}${upload.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/webp' },
        body: bytes,
      });
      assert.equal(putResponse.status, 204);

      const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-local-file',
          roomId: 'room-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: bytes.length,
          objectKey: upload.objectKey,
        }),
      });
      assert.equal(completeResponse.status, 201);

      const downloadUrlResponse = await fetch(`${server.baseUrl}/api/media/${upload.assetId}/download-url?roomId=room-1&clientId=client-local-file`);
      assert.equal(downloadUrlResponse.status, 200);
      const download = await downloadUrlResponse.json() as { url: string };
      assert.match(download.url, /^\/api\/media\/local-objects\//);

      const downloadResponse = await fetch(`${server.baseUrl}${download.url}`);
      assert.equal(downloadResponse.status, 200);
      assert.equal(downloadResponse.headers.get('content-type'), 'image/webp');
      assert.equal(Buffer.from(await downloadResponse.arrayBuffer()).toString('utf8'), 'image-bytes');
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('requires expiring signed local media URLs in production mode', async () => {
    await server.close();
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'roomtalk-route-signed-media-'));
    const storage = new LocalMediaObjectStorage(rootDir, new Logger('SignedLocalMediaRouteTest'), 'route-signing-secret');
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      server = await createTestServer({ mediaObjectStorage: storage });
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }

    try {
      server.store.members.add('room-1:client-signed-file');
      const bytes = Buffer.from('signed-image-bytes');
      const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-signed-file',
          roomId: 'room-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: bytes.length,
        }),
      });
      assert.equal(uploadResponse.status, 201);
      const upload = await uploadResponse.json() as { assetId: string; objectKey: string; uploadUrl: string };
      assert.match(upload.uploadUrl, /[?&]expires=\d+/);
      assert.match(upload.uploadUrl, /[?&]signature=[a-f0-9]{64}/);

      const unsignedUploadUrl = upload.uploadUrl.split('?')[0];
      const unsignedPut = await fetch(`${server.baseUrl}${unsignedUploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/webp' },
        body: bytes,
      });
      assert.equal(unsignedPut.status, 403);

      const signedPut = await fetch(`${server.baseUrl}${upload.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/webp' },
        body: bytes,
      });
      assert.equal(signedPut.status, 204);

      const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-signed-file',
          roomId: 'room-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: bytes.length,
          objectKey: upload.objectKey,
        }),
      });
      assert.equal(completeResponse.status, 201);

      const downloadUrlResponse = await fetch(`${server.baseUrl}/api/media/${upload.assetId}/download-url?roomId=room-1&clientId=client-signed-file`);
      assert.equal(downloadUrlResponse.status, 200);
      const download = await downloadUrlResponse.json() as { url: string };
      assert.match(download.url, /[?&]signature=[a-f0-9]{64}/);

      const wrongMethodResponse = await fetch(`${server.baseUrl}${upload.uploadUrl}`);
      assert.equal(wrongMethodResponse.status, 403);
      const unsignedDownloadResponse = await fetch(`${server.baseUrl}${download.url.split('?')[0]}`);
      assert.equal(unsignedDownloadResponse.status, 403);
      const signedDownloadResponse = await fetch(`${server.baseUrl}${download.url}`);
      assert.equal(signedDownloadResponse.status, 200);
      assert.equal(Buffer.from(await signedDownloadResponse.arrayBuffer()).toString('utf8'), 'signed-image-bytes');
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('passes attachment content disposition when creating file download URLs', async () => {
    await server.close();
    const readInputs: Array<{ objectKey: string; expiresInSeconds?: number; responseContentDisposition?: string; responseCacheControl?: string }> = [];
    server = await createTestServer({
      mediaObjectStorage: {
        isConfigured: () => true,
        async putMediaObject() {},
        async createWriteUrl({ objectKey }: { objectKey: string }) {
          return { url: `https://upload.example/${encodeURIComponent(objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async createReadUrl(input: { objectKey: string; expiresInSeconds?: number; responseContentDisposition?: string; responseCacheControl?: string }) {
          readInputs.push(input);
          return { url: `https://download.example/${encodeURIComponent(input.objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async headObject() {
          return { exists: true };
        },
      },
    });
    server.store.members.add('room-1:client-2');
    server.store.mediaAssets.set('file-asset-1', {
      id: 'file-asset-1',
      roomId: 'room-1',
      messageId: 'file-message-1',
      objectKey: 'rooms/room-1/media/file/file-asset-1',
      kind: 'file',
      mimeType: 'text/html',
      byteSize: 12,
      filename: 'report final.html',
      uploadedByClientId: 'client-2',
      createdAt: '2026-05-03T00:00:00.000Z',
    });

    const response = await fetch(`${server.baseUrl}/api/media/file-asset-1/download-url?roomId=room-1&clientId=client-2`);

    assert.equal(response.status, 200);
    const payload = await response.json() as { url: string };
    assert.equal(payload.url, 'https://download.example/rooms%2Froom-1%2Fmedia%2Ffile%2Ffile-asset-1');
    assert.equal(readInputs[0]?.responseContentDisposition, "attachment; filename*=UTF-8''report%20final.html");
    assert.equal(readInputs[0]?.responseCacheControl, 'private, max-age=900');
  });

  it('forces attachment disposition for local file object downloads', async () => {
    await server.close();
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'roomtalk-route-file-media-'));
    server = await createTestServer({
      mediaObjectStorage: new LocalMediaObjectStorage(rootDir, new Logger('LocalFileMediaRouteTest')),
    });

    try {
      server.store.members.add('room-1:client-local-html');
      const bytes = Buffer.from('<script>alert(1)</script>');

      const uploadResponse = await fetch(`${server.baseUrl}/api/media/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-local-html',
          roomId: 'room-1',
          kind: 'file',
          mimeType: 'text/html',
          byteSize: bytes.length,
          filename: 'index.html',
        }),
      });
      assert.equal(uploadResponse.status, 201);
      const upload = await uploadResponse.json() as { assetId: string; objectKey: string; uploadUrl: string };

      const putResponse = await fetch(`${server.baseUrl}${upload.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/html' },
        body: bytes,
      });
      assert.equal(putResponse.status, 204);

      const completeResponse = await fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'client-local-html',
          roomId: 'room-1',
          kind: 'file',
          mimeType: 'text/html',
          byteSize: bytes.length,
          objectKey: upload.objectKey,
        }),
      });
      assert.equal(completeResponse.status, 201);

      const downloadUrlResponse = await fetch(`${server.baseUrl}/api/media/${upload.assetId}/download-url?roomId=room-1&clientId=client-local-html`);
      assert.equal(downloadUrlResponse.status, 200);
      const download = await downloadUrlResponse.json() as { url: string };

      const downloadResponse = await fetch(`${server.baseUrl}${download.url}`);
      assert.equal(downloadResponse.status, 200);
      assert.match(downloadResponse.headers.get('content-disposition') || '', /^attachment;/);
      assert.equal(downloadResponse.headers.get('content-disposition'), "attachment; filename*=UTF-8''index.html");
      assert.equal(Buffer.from(await downloadResponse.arrayBuffer()).toString('utf8'), '<script>alert(1)</script>');
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('does not expose local media object routes for non-local storage implementations', async () => {
    await server.close();
    let putCalled = false;
    server = await createTestServer({
      mediaObjectStorage: {
        isConfigured: () => true,
        async putMediaObject() {
          putCalled = true;
        },
        async createWriteUrl({ objectKey }: { objectKey: string }) {
          return { url: `https://upload.example/${encodeURIComponent(objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async createReadUrl({ objectKey }: { objectKey: string }) {
          return { url: `https://download.example/${encodeURIComponent(objectKey)}`, expiresAt: '2026-05-03T00:15:00.000Z' };
        },
        async headObject() {
          return { exists: true };
        },
      },
    });

    const encodedObjectKey = Buffer.from('rooms/room-1/media/image/asset-1', 'utf8').toString('base64url');
    const putResponse = await fetch(`${server.baseUrl}/api/media/local-objects/${encodedObjectKey}`, {
      method: 'PUT',
      headers: { 'content-type': 'text/html' },
      body: '<script>alert(1)</script>',
    });
    assert.equal(putResponse.status, 404);
    assert.equal(putCalled, false);

    const getResponse = await fetch(`${server.baseUrl}/api/media/local-objects/${encodedObjectKey}`);
    assert.equal(getResponse.status, 404);
  });

  it('protects the message calendar, validates cursors and returns chat context', async () => {
    const path = server.baseUrl + '/api/rooms/room-1/message-calendar?clientId=client-2&timeZone=';
    const url = path + 'America%2FLos_Angeles';
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url + '&date=2026-05-02')).status, 403);
    server.store.members.add('room-1:client-2');
    assert.equal((await fetch(path + 'invalid')).status, 400);
    assert.equal((await fetch(url + '&date=2026-02-30')).status, 400);
    assert.equal((await fetch(url + '&date=2026-05-02&after=-4')).status, 400);
    const index = await fetch(url);
    assert.equal(index.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await index.json(), { dates: ['2026-05-02'] });
    server.store.messages = Array.from({ length: 81 }, (_, position) => sampleMessage({ position, id: String(position) }));
    const first = await (await fetch(url + '&date=2026-05-02')).json();
    assert.equal(first.messages.length, 80);
    assert.equal(first.anchorId, '1');
    assert.equal(first.hasNewer, true);
    assert.equal(first.room, undefined);
    const second = await (await fetch(url + '&after=79')).json();
    assert.deepEqual(second, { messages: [server.store.messages[80]], hasMore: true, hasNewer: false });
    const earlier = await (await fetch(url + '&before=1')).json();
    assert.deepEqual(earlier.messages, [server.store.messages[0]]);
    assert.equal((await fetch(url + '&after=1&before=4')).status, 400);
    assert.equal((await fetch(url + '&after=-1')).status, 400);
  });

  it('returns paginated image and video history beyond six months for a room', async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
    server.store.members.add('room-1:client-2');
    server.store.readMediaAssetsByRoom = async () => {
      throw new Error('media history route must use readMediaHistoryPageByRoom');
    };
    server.store.mediaAssets.set('image-new', {
      id: 'image-new',
      roomId: 'room-1',
      messageId: 'message-image-new',
      objectKey: 'rooms/room-1/media/image/image-new',
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
      width: 40,
      height: 30,
      createdAt: daysAgo(1),
    });
    server.store.mediaAssets.set('video-new', {
      id: 'video-new',
      roomId: 'room-1',
      messageId: 'message-video-new',
      objectKey: 'rooms/room-1/media/video/video-new',
      kind: 'video',
      mimeType: 'video/mp4',
      byteSize: 456,
      durationMs: 1200,
      createdAt: daysAgo(30),
    });
    server.store.mediaAssets.set('audio-hidden', {
      id: 'audio-hidden',
      roomId: 'room-1',
      messageId: 'message-audio',
      objectKey: 'rooms/room-1/media/audio/audio-hidden',
      kind: 'audio',
      mimeType: 'audio/webm',
      byteSize: 456,
      createdAt: daysAgo(29),
    });
    server.store.mediaAssets.set('image-old', {
      id: 'image-old',
      roomId: 'room-1',
      messageId: 'message-old',
      objectKey: 'rooms/room-1/media/image/image-old',
      kind: 'image',
      mimeType: 'image/webp',
      byteSize: 123,
      createdAt: daysAgo(365),
    });

    const firstResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/media-history?clientId=client-2&limit=1`);
    assert.equal(firstResponse.status, 200);
    const firstPage = await firstResponse.json() as { items: Array<{ assetId: string; kind: string; url: string }>; hasMore: boolean; nextCursor: string | null };

    assert.equal('windowMonths' in firstPage, false);
    assert.equal(firstPage.hasMore, true);
    assert.equal(firstPage.items.length, 1);
    assert.equal(firstPage.items[0].assetId, 'image-new');
    assert.equal(firstPage.items[0].kind, 'image');
    assert.equal(firstPage.items[0].url, 'https://download.example/rooms%2Froom-1%2Fmedia%2Fimage%2Fimage-new');
    assert.ok(firstPage.nextCursor);

    const secondResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/media-history?clientId=client-2&limit=10&before=${encodeURIComponent(firstPage.nextCursor!)}`);
    assert.equal(secondResponse.status, 200);
    const secondPage = await secondResponse.json() as { items: Array<{ assetId: string }>; hasMore: boolean };

    assert.equal(secondPage.hasMore, false);
    assert.deepEqual(secondPage.items.map(item => item.assetId), ['video-new', 'image-old']);

    const videoOnlyResponse = await fetch(`${server.baseUrl}/api/rooms/room-1/media-history?clientId=client-2&limit=10&kind=video`);
    assert.equal(videoOnlyResponse.status, 200);
    const videoOnlyPage = await videoOnlyResponse.json() as { items: Array<{ assetId: string; kind: string }>; hasMore: boolean };

    assert.equal(videoOnlyPage.hasMore, false);
    assert.deepEqual(videoOnlyPage.items.map(item => item.assetId), ['video-new']);
    assert.deepEqual(videoOnlyPage.items.map(item => item.kind), ['video']);
  });

  it('centers media history and pages both ways without skipping or repeating same-time assets', async () => {
    server.store.members.add('room-1:client-2');
    const createdAt = '2020-01-01T00:00:00.000Z';
    for (const id of 'abcdefghi') {
      server.store.mediaAssets.set(id, {
        id, roomId: 'room-1', objectKey: 'rooms/room-1/' + id, createdAt, kind: 'image', mimeType: 'image/png', byteSize: 1,
      });
    }
    const url = server.baseUrl + '/api/rooms/room-1/media-history?clientId=client-2&kind=image&';
    const read = async (query: string, ids: string) => {
      const response = await fetch(url + query);
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.deepEqual(page.items.map((item: { assetId: string }) => item.assetId), [...ids]);
      assert.equal(page.hasMore, Boolean(page.nextCursor));
      return page;
    };
    const middle = await read('around=e&limit=3', 'fed');
    assert.ok(middle.newerCursor && middle.nextCursor);
    const older = await read('before=' + middle.nextCursor + '&limit=3', 'cba');
    assert.equal(older.hasMore, false);
    assert.equal(older.newerCursor, undefined);
    const newer = await read('after=' + middle.newerCursor + '&limit=2', 'hg');
    assert.ok(newer.newerCursor && newer.nextCursor);
    await read('before=' + newer.nextCursor + '&limit=3', 'fed');
    const newest = await read('after=' + newer.newerCursor + '&limit=2', 'i');
    assert.equal(newest.newerCursor, null);
    const single = await read('around=e&limit=1', 'e');
    await read('after=' + single.newerCursor + '&limit=1', 'f');
    await read('before=' + single.nextCursor + '&limit=1', 'd');
    assert.equal((await read('around=a&limit=3', 'cba')).hasMore, false);
    assert.equal((await read('around=i&limit=3', 'ihg')).newerCursor, null);
    await read('around=e&limit=4', 'gfed');
    await read('around=b&limit=4', 'dcba');
    const oldest = await read('around=a&limit=1', 'a');
    server.store.mediaAssets.delete('a');
    const afterDeletion = await read('after=' + oldest.newerCursor + '&limit=2', 'cb');
    assert.equal(afterDeletion.hasMore, false);
    assert.ok(afterDeletion.newerCursor);
    for (const query of ['around=e&before=x', 'after=x&around=e', 'before=x&after=y']) {
      assert.equal((await fetch(url + query)).status, 400);
    }
  });

  it('falls back to the latest allowed media history for unavailable targets', async () => {
    server.store.members.add('room-1:client-2');
    const image: MediaAsset = {
      id: 'latest', roomId: 'room-1', objectKey: 'latest', createdAt: new Date().toISOString(),
      kind: 'image', mimeType: 'image/png', byteSize: 1,
    };
    server.store.mediaAssets.set(image.id, image);
    server.store.mediaAssets.set('foreign', { ...image, id: 'foreign', roomId: 'room-2', objectKey: 'secret' });
    server.store.mediaAssets.set('video', { ...image, id: 'video', kind: 'video', mimeType: 'video/mp4' });
    const url = server.baseUrl + '/api/rooms/room-1/media-history?clientId=client-2&kind=image&around=';
    for (const id of ['missing', 'foreign', 'video']) {
      const response = await fetch(url + id);
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.deepEqual(page.items.map((item: { assetId: string }) => item.assetId), ['latest']);
      assert.equal(page.items[0].url, 'https://download.example/latest');
      assert.equal(page.hasMore, false);
    }
  });

  it('rejects media history requests without room access', async () => {
    const response = await fetch(`${server.baseUrl}/api/rooms/room-1/media-history?clientId=client-2`);

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Not authorized to access this room' });
  });

  it('creates an authorized signed thumbnail URL without exposing the original object', async () => {
    await server.close();
    const resolvedAssetIds: string[] = [];
    server = await createTestServer({
      mediaThumbnailService: {
        async ensureThumbnail(asset: MediaAsset) {
          resolvedAssetIds.push(asset.id);
          return `${asset.objectKey}.thumbnail-v1.webp`;
        },
      },
    });
    server.store.members.add('room-1:client-2');
    server.store.mediaAssets.set('thumbnail-asset', {
      id: 'thumbnail-asset',
      roomId: 'room-1',
      messageId: 'thumbnail-message',
      objectKey: 'rooms/room-1/media/image/thumbnail-asset',
      kind: 'image',
      mimeType: 'image/jpeg',
      byteSize: 9_000_000,
      createdAt: '2026-05-03T00:00:00.000Z',
    });

    const response = await fetch(`${server.baseUrl}/api/media/thumbnail-asset/thumbnail-url?roomId=room-1&clientId=client-2`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      url: 'https://download.example/rooms%2Froom-1%2Fmedia%2Fimage%2Fthumbnail-asset.thumbnail-v1.webp',
      expiresAt: '2026-05-03T00:15:00.000Z',
    });
    assert.deepEqual(resolvedAssetIds, ['thumbnail-asset']);
  });

  it('does not use separate media asset and message writes when completing media uploads', async () => {
    server.store.members.add('room-1:client-2');
    server.store.saveMediaAsset = async () => {
      throw new Error('saveMediaAsset must not be used by media complete');
    };
    server.store.appendMessage = async () => {
      throw new Error('appendMessage must not be used by media complete');
    };

    const assetId = 'asset-atomic-only';
    const objectKey = `rooms/room-1/media/audio/${assetId}`;
    server.store.pendingMediaUploads.set(assetId, pendingUpload({ assetId, objectKey }));
    const response = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
        objectKey,
      }),
    });

    assert.equal(response.status, 201);
    const message = await response.json() as Message;
    assert.equal(message.messageType, 'media');
    assert.equal(message.mediaAsset?.id, assetId);
    assert.equal(server.store.appendedMessages.length, 1);
    assert.equal(server.store.appendedMediaAssets.length, 1);
    assert.equal(server.store.pendingMediaUploads.has(assetId), false);
  });

  it('returns the existing media message when a completion response is retried', async () => {
    server.store.members.add('room-1:client-2');
    const existing = sampleMessage({
      id: 'media-existing',
      clientId: 'client-2',
      clientMessageId: 'client-media-retry',
      roomId: 'room-1',
      content: '',
      messageType: 'media',
      mediaAsset: {
        id: 'asset-original',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
      },
    });
    server.store.messages.push(existing);
    server.store.readMessagesByRoom = async () => { throw new Error('Must not read full history for a retry'); };
    const assetId = 'asset-retried';
    const objectKey = `rooms/room-1/media/image/${assetId}`;

    const response = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        clientMessageId: 'client-media-retry',
        roomId: 'room-1',
        kind: 'image',
        mimeType: 'image/webp',
        byteSize: 123,
        objectKey,
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), existing);
    assert.deepEqual(server.emitted, []);
    assert.equal(server.store.appendedMessages.length, 0);
  });

  it('returns the winning attachment on a concurrent retry and only removes an unused second upload', async () => {
    server.store.members.add('room-1:client-2');
    const first = pendingUpload({ assetId: 'won' });
    const second = pendingUpload({ assetId: 'unused' });
    const complete = (upload: PendingMediaUpload) => fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...upload, clientId: 'client-2', clientMessageId: 'same-message',
      }),
    });
    server.store.pendingMediaUploads.set(first.assetId, first);
    const winner = await complete(first);
    assert.equal(winner.status, 201);
    const message = await winner.json();
    const events = server.emitted.length;
    server.store.appendMediaMessageWithAsset = async () => 'conflict';
    server.store.pendingMediaUploads.set(second.assetId, second);
    for (const upload of [first, second]) {
      const replay = await complete(upload);
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), message);
    }
    assert.deepEqual(server.deletedMediaObjects, [second.objectKey]);
    assert.equal(server.emitted.length, events);
    assert.equal(server.store.appendedMessages.length, 1);
  });

  it('requests a fresh upload after expiry but never deletes an object already claimed elsewhere', async () => {
    server.store.members.add('room-1:client-2');
    const upload = pendingUpload({ assetId: 'expired', expiresAt: '2000-01-01T00:00:00Z' });
    server.store.pendingMediaUploads.set(upload.assetId, upload);
    const complete = () => fetch(`${server.baseUrl}/api/media/uploads/${upload.assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...upload, clientId: 'client-2', clientMessageId: 'file-retry' }),
    });
    const expired = await complete();
    assert.equal(expired.status, 410);
    assert.equal((await expired.json() as { code: string }).code, 'MEDIA_UPLOAD_RESTART_REQUIRED');
    const swept = await complete();
    assert.equal(swept.status, 409);
    assert.equal((await swept.json() as { code: string }).code, 'MEDIA_UPLOAD_RESTART_REQUIRED');
    assert.deepEqual(server.deletedMediaObjects, [upload.objectKey]);
    assert.deepEqual(server.emitted, []);
  });

  it('does not emit ghost media messages and deletes uploaded objects when atomic persistence fails', async () => {
    server.store.members.add('room-1:client-2');
    server.store.appendMediaMessageWithAsset = async () => null;
    const assetId = 'asset-fail';
    const objectKey = `rooms/room-1/media/audio/${assetId}`;
    server.store.pendingMediaUploads.set(assetId, pendingUpload({ assetId, objectKey }));

    const response = await fetch(`${server.baseUrl}/api/media/uploads/${assetId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'client-2',
        roomId: 'room-1',
        kind: 'audio',
        mimeType: 'audio/webm',
        byteSize: 456,
        objectKey,
      }),
    });

    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Failed to create media message' });
    assert.deepEqual(server.emitted, []);
    assert.deepEqual(server.deletedMediaObjects, [objectKey]);
    assert.equal(server.store.pendingMediaUploads.has(assetId), false);
  });

  it('returns client rooms and protects owner-only room detail lookup', async () => {
    const listResponse = await fetch(`${server.baseUrl}/api/clients/client-1/rooms`);
    assert.equal(listResponse.status, 200);
    assert.deepEqual(await listResponse.json(), [sampleRoom()]);

    const ownedResponse = await fetch(`${server.baseUrl}/api/clients/client-1/rooms/room-1`);
    assert.equal(ownedResponse.status, 200);
    assert.deepEqual(await ownedResponse.json(), sampleRoom());

    const unauthorizedResponse = await fetch(`${server.baseUrl}/api/clients/client-2/rooms/room-1`);
    assert.equal(unauthorizedResponse.status, 404);
    assert.deepEqual(await unauthorizedResponse.json(), { error: 'Room not found' });
  });

  it('reports degraded readiness without disguising a database failure as zero rooms', async () => {
    server.store.countRooms = async () => {
      throw new Error('store failed');
    };

    const response = await fetch(`${server.baseUrl}/api/status`);
    assert.equal(response.status, 503);
    const payload = await response.json() as any;
    assert.equal(payload.status, 'degraded');
    assert.equal(payload.ready, false);
    assert.equal(payload.rooms, null);
    assert.equal(payload.dependencies.database, 'unavailable');
    assert.equal(payload.dependencies.redis, 'ready');
    assert.equal(payload.dependencies.mediaStorage, 'ready');
  });

  it('reports degraded readiness when Redis or object storage is unavailable', async () => {
    server.redisClient.ping = () => {
      throw new Error('redis failed');
    };
    const storage = new MemoryMediaObjectStorage();
    storage.failHealthCheck = true;
    const objectFailureServer = await createTestServer({ mediaObjectStorage: storage });

    try {
      const [redisResponse, storageResponse] = await Promise.all([
        fetch(`${server.baseUrl}/api/health/ready`),
        fetch(`${objectFailureServer.baseUrl}/api/status`),
      ]);
      assert.equal(redisResponse.status, 503);
      assert.equal((await redisResponse.json() as any).dependencies.redis, 'unavailable');
      assert.equal(storageResponse.status, 503);
      assert.equal((await storageResponse.json() as any).dependencies.mediaStorage, 'unavailable');
    } finally {
      await objectFailureServer.close();
    }
  });

  it('reports degraded readiness while the Socket.IO adapter is not connected', async () => {
    const adapterFailureServer = await createTestServer({ socketAdapterReady: () => false });
    try {
      const response = await fetch(`${adapterFailureServer.baseUrl}/api/health/ready`);
      assert.equal(response.status, 503);
      const payload = await response.json() as any;
      assert.equal(payload.ready, false);
      assert.equal(payload.dependencies.socketAdapter, 'unavailable');
      assert.equal(payload.dependencies.database, 'ready');
      assert.equal(payload.dependencies.redis, 'ready');
    } finally {
      await adapterFailureServer.close();
    }
  });

  it('keeps the API ready and reports deferred dispatch while BullMQ Redis is unavailable', async () => {
    const queueFailureServer = await createTestServer({
      assistantQueueHealth: async () => { throw new Error('queue redis unavailable'); },
    });
    try {
      const response = await fetch(`${queueFailureServer.baseUrl}/api/health/ready`);
      assert.equal(response.status, 200);
      const payload = await response.json() as any;
      assert.equal(payload.ready, true);
      assert.equal(payload.status, 'degraded');
      assert.equal(payload.dependencies.assistantQueue, 'unavailable');
      assert.equal(payload.dependencies.assistantWorker, 'unavailable');
      assert.equal(payload.assistantQueue.dispatch, 'deferred');
      assert.equal(payload.assistantQueue.worker, 'unavailable');
      assert.equal(payload.rooms, 1);
    } finally {
      await queueFailureServer.close();
    }
  });

  it('reports a missing AI Worker heartbeat without taking the HTTP App out of rotation', async () => {
    const workerFailureServer = await createTestServer({
      assistantQueueHealth: async () => ({
        workerAvailable: false,
        waitingCount: 2,
        activeCount: 0,
        delayedCount: 1,
        failedCount: 0,
        oldestQueuedAt: '2026-07-22T12:00:00.000Z',
      }),
    });
    try {
      const response = await fetch(`${workerFailureServer.baseUrl}/api/status`);
      assert.equal(response.status, 200);
      const payload = await response.json() as any;
      assert.equal(payload.ready, true);
      assert.equal(payload.status, 'degraded');
      assert.equal(payload.dependencies.assistantQueue, 'ready');
      assert.equal(payload.dependencies.assistantWorker, 'unavailable');
      assert.equal(payload.assistantQueue.dispatch, 'available');
      assert.equal(payload.assistantQueue.worker, 'unavailable');
      assert.equal(payload.assistantQueue.waitingCount, 2);
      assert.equal(payload.assistantQueue.delayedCount, 1);
      assert.equal(payload.assistantQueue.oldestQueuedAt, '2026-07-22T12:00:00.000Z');
    } finally {
      await workerFailureServer.close();
    }
  });

  it('keeps liveness independent from downstream readiness', async () => {
    server.store.countRooms = async () => {
      throw new Error('store failed');
    };
    server.redisClient.ping = async () => {
      throw new Error('redis failed');
    };

    const response = await fetch(`${server.baseUrl}/api/health/live`);
    assert.equal(response.status, 200);
    assert.equal((await response.json() as any).status, 'alive');
  });
});
