import assert from 'assert/strict';
import { describe, it } from 'node:test';
import { AICost, MediaAsset, Message, Room, RoomMemberRole } from '../types';
import { AccountAIUsageInput, AccountCreditGrantInput, AccountMembershipChangeInput, AudioTranscriptionRecord, AudioTranscriptionUpdate, ClientAccount, CompositeRoomStore, CreateGoogleAccountInput, CreatePasswordAccountInput, DurableRoomStore, GoogleAccountProfile, GrantAccountRoleInput, PendingMediaUpload, RealtimeRoomStore, RoomMessageCacheStore, SetPasswordAccountCredentialsInput, UpdateAccountMembershipInput } from './store';

const room = (overrides: Partial<Room> = {}): Room => ({
  id: 'room-1',
  name: 'Room 1',
  description: '',
  createdAt: '2026-05-03T00:00:00.000Z',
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

const cost = (): AICost => ({
  currency: 'USD',
  inputUsd: 0.1,
  outputUsd: 0.2,
  totalUsd: 0.3,
  inputPerMillion: 1,
  outputPerMillion: 1,
  estimated: false,
});

const clientAccount = (overrides: Partial<ClientAccount> = {}): ClientAccount => ({
  accountId: 'account-1',
  primaryClientId: 'client-1',
  provider: 'google',
  providerSubject: 'google-subject-1',
  email: 'ada@example.com',
  emailVerified: true,
  displayName: 'Ada',
  avatarUrl: 'https://example.com/avatar.png',
  createdAt: '2026-05-03T00:00:00.000Z',
  updatedAt: '2026-05-03T00:00:00.000Z',
  lastLoginAt: '2026-05-03T00:00:00.000Z',
  ...overrides,
});

const durableClientAccountStubs = () => ({
  async getAccountByClientId() {
    return null;
  },
  async getAccountByGoogleSubject() {
    return null;
  },
  async getAccountRoles() {
    return [];
  },
  async grantAccountRole() {
    return null;
  },
  async createPasswordAccountForClient(input: CreatePasswordAccountInput) {
    return clientAccount({
      accountId: input.accountId,
      primaryClientId: input.clientId,
      provider: 'password',
      providerSubject: input.clientId,
      googleLinked: false,
      createdAt: input.now || '2026-05-03T00:00:00.000Z',
      updatedAt: input.now || '2026-05-03T00:00:00.000Z',
      lastLoginAt: input.now || '2026-05-03T00:00:00.000Z',
    });
  },
  async setPasswordAccountCredentials(input: SetPasswordAccountCredentialsInput) {
    return clientAccount({
      accountId: input.accountId,
      primaryClientId: input.clientId,
      provider: 'password',
      providerSubject: input.clientId,
      googleLinked: false,
      createdAt: input.now || input.authToken.createdAt,
      updatedAt: input.now || input.authToken.createdAt,
      lastLoginAt: input.now || input.authToken.createdAt,
    });
  },
  async createGoogleAccountForClient(input: CreateGoogleAccountInput) {
    return clientAccount({
      accountId: input.accountId,
      primaryClientId: input.clientId,
      providerSubject: input.providerSubject,
      email: input.email,
      emailVerified: input.emailVerified,
      displayName: input.displayName,
      avatarUrl: input.avatarUrl,
      createdAt: input.now || '2026-05-03T00:00:00.000Z',
      updatedAt: input.now || '2026-05-03T00:00:00.000Z',
      lastLoginAt: input.now || '2026-05-03T00:00:00.000Z',
    });
  },
  async updateGoogleAccountLogin(accountId: string, profile: GoogleAccountProfile, now = '2026-05-03T00:00:00.000Z') {
    return clientAccount({
      accountId,
      providerSubject: profile.providerSubject,
      email: profile.email,
      emailVerified: profile.emailVerified,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      updatedAt: now,
      lastLoginAt: now,
    });
  },
  async disconnectGoogleAccount() {
    return 'not_linked' as const;
  },
  async getAccountEntitlementByClientId() {
    return null;
  },
  async updateAccountMembership(_input: UpdateAccountMembershipInput) {
    return null;
  },
  async applyAccountMembershipChange(_input: AccountMembershipChangeInput) {
    return null;
  },
  async grantAccountCredits(_input: AccountCreditGrantInput) {
    return null;
  },
  async settleAccountAIUsage(_input: AccountAIUsageInput) {
    return null;
  },
});

const durableMutationStubs = () => ({
  async appendMessageWithAtomicPosition() { return room(); },
  async claimAIMessageStream() { return { outcome: 'claimed' as const, room: room() }; },
  async finalizeAIMessage(newMessage: Message) { return { outcome: 'applied' as const, room: room(), message: newMessage }; },
  async updateMessageContent() { return { room: room(), found: true, updatedMessage: message() }; },
  async deleteMessageById() { return { room: room(), deleted: true }; },
  async truncateBeforeMessage() { return { room: room(), messages: [message()], targetFound: true }; },
  async truncateAfterMessage() { return { room: room(), messages: [message()], targetFound: true }; },
  async updateMessageAndTruncateAfter() { return { room: room(), messages: [message()], targetFound: true, updatedMessage: message() }; },
  async compareAndSetRoomSandboxStatus() { return room({ type: 'codeAgent', sandboxStatus: 'creating' }); },
  async replaceRoomSandbox() { return room({ type: 'codeAgent', sandboxStatus: 'ready', sandboxId: 'new-sandbox' }); },
  async findInterruptedCodeAgentRooms() { return []; },
  async findDanglingToolCalls() { return []; },
});

const durableRoomAccessStubs = () => ({
  async addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = '2026-05-03T00:00:00.000Z') {
    return { roomId, clientId, role, joinedAt };
  },
  async removeRoomMember() {
    return true;
  },
  async getRoomMember(roomId: string, clientId: string) {
    return { roomId, clientId, role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' };
  },
  async setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null) {
    return { roomId, clientId, role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z', ...(nickname ? { nickname } : {}) };
  },
  async isRoomMember() {
    return true;
  },
  async readRoomMembers(roomId: string) {
    return [{ roomId, clientId: 'client-1', role: 'owner' as const, joinedAt: '2026-05-03T00:00:00.000Z' }];
  },
  async savePushSubscription() {},
  async deletePushSubscription() {
    return true;
  },
  async readPushSubscriptionsByRoom() {
    return [];
  },
  async setRoomNotificationsMuted() {
    return true;
  },
  async isRoomNotificationsMuted() {
    return false;
  },
  async readMutedNotificationClientIdsByRoom() {
    return [];
  },
  ...durableClientAccountStubs(),
  async setClientPasswordHash() {},
  async getClientPasswordHash() {
    return null;
  },
  async saveClientAuthToken() {},
  async isClientAuthTokenValid() {
    return true;
  },
  async deleteClientAuthToken() {
    return true;
  },
  async deleteClientAuthTokens() {},
  async readRoomPasswordHash() {
    return null;
  },
  async updateRoomSettings() {
    return room();
  },
  async updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = '2026-05-03T00:00:00.000Z') {
    return { roomId, clientId, role, joinedAt };
  },
  async transferRoomOwnership(_roomId: string, newOwnerClientId: string) {
    return room({ creatorId: newOwnerClientId });
  },
  async saveRoomForUser() {
    return room();
  },
  async removeSavedRoomForUser() {
    return true;
  },
  async readRoomSaverClientIds() {
    return [];
  },
  async readSavedRoomsByUser() {
    return [room()];
  },
  async setClientNickname() {},
  async getClientNicknames() {
    return {};
  },
});

const mediaAsset = (overrides: Partial<MediaAsset> = {}): MediaAsset => ({
  id: 'asset-1',
  roomId: 'room-1',
  messageId: 'message-1',
  objectKey: 'rooms/room-1/media/image/asset-1',
  kind: 'image',
  mimeType: 'image/webp',
  byteSize: 123,
  createdAt: '2026-05-03T00:00:00.000Z',
  ...overrides,
});

const pendingUpload = (overrides: Partial<PendingMediaUpload> = {}): PendingMediaUpload => ({
  assetId: overrides.assetId || 'pending-1',
  roomId: overrides.roomId || 'room-1',
  objectKey: overrides.objectKey || 'rooms/room-1/media/image/pending-1',
  kind: overrides.kind || 'image',
  mimeType: overrides.mimeType || 'image/webp',
  byteSize: overrides.byteSize || 123,
  uploadedByClientId: overrides.uploadedByClientId || 'client-1',
  createdAt: overrides.createdAt || '2026-05-03T00:00:00.000Z',
  expiresAt: overrides.expiresAt || '2026-05-03T00:30:00.000Z',
});

const audioTranscription = (overrides: Partial<AudioTranscriptionRecord> = {}): AudioTranscriptionRecord => ({
  assetId: overrides.assetId || 'asset-1',
  roomId: overrides.roomId || 'room-1',
  messageId: overrides.messageId || 'message-1',
  requestedByClientId: overrides.requestedByClientId || 'client-1',
  status: overrides.status || 'completed',
  transcript: overrides.transcript || 'hello',
  languageCode: overrides.languageCode || 'en',
  provider: 'assemblyai',
  providerTranscriptId: overrides.providerTranscriptId || 'provider-1',
  createdAt: overrides.createdAt || '2026-05-03T00:00:00.000Z',
  updatedAt: overrides.updatedAt || '2026-05-03T00:01:00.000Z',
  completedAt: overrides.completedAt || '2026-05-03T00:01:00.000Z',
});

const durableMediaAssetStubs = () => ({
  async readMessageDates() { return []; },
  async readMessageContext(roomId: string) { return { roomId, messages: [], hasMore: false, hasNewer: false }; },
  async appendMediaMessageWithAsset(newMessage: Message, asset: MediaAsset) {
    return {
      room: room(),
      message: {
        ...newMessage,
        content: newMessage.content || '',
        messageType: 'media' as const,
        mimeType: asset.mimeType as Message['mimeType'],
        mediaAsset: {
          id: asset.id,
          kind: asset.kind,
          mimeType: asset.mimeType,
          byteSize: asset.byteSize,
        },
      },
      asset,
    };
  },
  async saveMediaAsset(asset: MediaAsset) {
    return asset;
  },
  async replaceMessageMediaAsset(roomId: string, messageId: string, asset: MediaAsset) {
    return {
      room: room(),
      found: true,
      updatedMessage: message({
        id: messageId,
        roomId,
        content: '',
        messageType: 'media',
        mimeType: asset.mimeType as Message['mimeType'],
        mediaAsset: {
          id: asset.id,
          kind: asset.kind,
          mimeType: asset.mimeType,
          byteSize: asset.byteSize,
        },
      }),
    };
  },
  async getMediaAsset(assetId: string) {
    return mediaAsset({ id: assetId });
  },
  async getMediaAssetByMessageId(messageId: string) {
    return mediaAsset({ messageId });
  },
  async readMediaAssetsByRoom(roomId: string) {
    return [mediaAsset({ roomId })];
  },
  async readMediaHistoryPageByRoom(roomId: string) {
    return { assets: [mediaAsset({ roomId })], hasMore: false };
  },
  async deleteMediaAsset() {},
  async savePendingMediaUpload() {},
  async getPendingMediaUpload(assetId: string) {
    return pendingUpload({ assetId });
  },
  async readMessageByClientMessageId() { return null; },
  async deletePendingMediaUpload() { return true; },
  async claimExpiredPendingMediaUploads() {
    return [pendingUpload()];
  },
  async getAudioTranscription(assetId: string) {
    return audioTranscription({ assetId });
  },
  async createAudioTranscription(record: AudioTranscriptionRecord) {
    return record;
  },
  async updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate) {
    return audioTranscription({
      assetId,
      status: updates.status,
      transcript: updates.transcript ?? undefined,
      languageCode: updates.languageCode ?? undefined,
      providerTranscriptId: updates.providerTranscriptId ?? undefined,
      error: updates.error ?? undefined,
      updatedAt: updates.updatedAt,
      completedAt: updates.completedAt ?? undefined,
    });
  },
});

describe('CompositeRoomStore', () => {
  it('routes durable operations to the durable store and realtime operations to the realtime store', async () => {
    const calls: string[] = [];
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { calls.push('durable.generateUniqueRoomId'); return 'room-1'; },
      async appendMessage(_message: Message) { calls.push('durable.appendMessage'); return room(); },
      async appendMessageIdempotent(newMessage: Message) { calls.push('durable.appendMessageIdempotent'); return { room: room(), message: newMessage, inserted: true }; },
      async appendMessageWithAtomicPosition(_message: Message) { calls.push('durable.appendMessageWithAtomicPosition'); return room(); },
      async appendMediaMessageWithAsset(newMessage: Message, asset: MediaAsset) {
        calls.push('durable.appendMediaMessageWithAsset');
        return {
          room: room(),
          message: {
            ...newMessage,
            content: newMessage.content || '',
            messageType: 'media',
            mimeType: asset.mimeType as Message['mimeType'],
            mediaAsset: {
              id: asset.id,
              kind: asset.kind,
              mimeType: asset.mimeType,
              byteSize: asset.byteSize,
            },
          },
          asset,
        };
      },
      async upsertMessage(_message: Message) { calls.push('durable.upsertMessage'); return room(); },
      async claimAIMessageStream() { calls.push('durable.claimAIMessageStream'); return { outcome: 'claimed', room: room() }; },
      async finalizeAIMessage(newMessage: Message) { calls.push('durable.finalizeAIMessage'); return { outcome: 'applied', room: room(), message: newMessage }; },
      async updateMessageContent() { calls.push('durable.updateMessageContent'); return { room: room(), found: true, updatedMessage: message() }; },
      async deleteMessageById() { calls.push('durable.deleteMessageById'); return { room: room(), deleted: true }; },
      async truncateBeforeMessage() { calls.push('durable.truncateBeforeMessage'); return { room: room(), messages: [message()], targetFound: true }; },
      async truncateAfterMessage() { calls.push('durable.truncateAfterMessage'); return { room: room(), messages: [message()], targetFound: true }; },
      async updateMessageAndTruncateAfter() { calls.push('durable.updateMessageAndTruncateAfter'); return { room: room(), messages: [message()], targetFound: true, updatedMessage: message() }; },
      async saveMessageHistory(_roomId: string, _messages: Message[]) { calls.push('durable.saveMessageHistory'); return room(); },
      async clearRoomMessages(_roomId: string) { calls.push('durable.clearRoomMessages'); return 1; },
      async readMessagesByRoom(_roomId: string) { calls.push('durable.readMessagesByRoom'); return [message()]; },
      async readMessageDates() { calls.push('durable.readMessageDates'); return ['2026-05-03']; },
      async readMessageContext(roomId: string) { calls.push('durable.readMessageContext'); return { roomId, messages: [message()], hasMore: false, hasNewer: false }; },
      async readMessagePageByRoom(_roomId: string) { calls.push('durable.readMessagePageByRoom'); return { roomId: 'room-1', messages: [message()], hasMore: false }; },
      async saveMediaAsset(asset: MediaAsset) { calls.push('durable.saveMediaAsset'); return asset; },
      async replaceMessageMediaAsset(roomId: string, messageId: string, asset: MediaAsset) {
        calls.push('durable.replaceMessageMediaAsset');
        return {
          room: room(),
          found: true,
          updatedMessage: message({
            id: messageId,
            roomId,
            content: '',
            messageType: 'media',
            mimeType: asset.mimeType as Message['mimeType'],
            mediaAsset: {
              id: asset.id,
              kind: asset.kind,
              mimeType: asset.mimeType,
              byteSize: asset.byteSize,
            },
          }),
        };
      },
      async getMediaAsset(assetId: string) { calls.push('durable.getMediaAsset'); return mediaAsset({ id: assetId }); },
      async getMediaAssetByMessageId(messageId: string) { calls.push('durable.getMediaAssetByMessageId'); return mediaAsset({ messageId }); },
      async readMediaAssetsByRoom(roomId: string) { calls.push('durable.readMediaAssetsByRoom'); return [mediaAsset({ roomId })]; },
      async readMediaHistoryPageByRoom(roomId: string) { calls.push('durable.readMediaHistoryPageByRoom'); return { assets: [mediaAsset({ roomId })], hasMore: false }; },
      async deleteMediaAsset(_assetId: string) { calls.push('durable.deleteMediaAsset'); },
      async savePendingMediaUpload(_upload: PendingMediaUpload) { calls.push('durable.savePendingMediaUpload'); },
      async getPendingMediaUpload(assetId: string) { calls.push('durable.getPendingMediaUpload'); return pendingUpload({ assetId }); },
      async readMessageByClientMessageId() { return null; },
      async deletePendingMediaUpload(_assetId: string) { calls.push('durable.deletePendingMediaUpload'); return true; },
      async claimExpiredPendingMediaUploads(_now: string) { calls.push('durable.claimExpiredPendingMediaUploads'); return [pendingUpload()]; },
      async getAudioTranscription(assetId: string) { calls.push('durable.getAudioTranscription'); return audioTranscription({ assetId }); },
      async createAudioTranscription(record: AudioTranscriptionRecord) { calls.push('durable.createAudioTranscription'); return record; },
      async updateAudioTranscription(assetId: string, updates: AudioTranscriptionUpdate) { calls.push('durable.updateAudioTranscription'); return audioTranscription({ assetId, status: updates.status || 'completed' }); },
      async readRoomAICost(roomId: string) { calls.push('durable.readRoomAICost'); return { roomId, currency: 'USD', totalUsd: 1 }; },
      async incrementRoomAICost(roomId: string, _cost: AICost | null) { calls.push('durable.incrementRoomAICost'); return { roomId, currency: 'USD', totalUsd: 2 }; },
      async saveRoom(newRoom: Room) { calls.push('durable.saveRoom'); return newRoom; },
      async addRoomMember(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = '2026-05-03T00:00:00.000Z') { calls.push('durable.addRoomMember'); return { roomId, clientId, role, joinedAt }; },
      async removeRoomMember(_roomId: string, _clientId: string) { calls.push('durable.removeRoomMember'); return true; },
      async getRoomMember(roomId: string, clientId: string) { calls.push('durable.getRoomMember'); return { roomId, clientId, role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z' }; },
      async setRoomMemberNickname(roomId: string, clientId: string, nickname: string | null) { calls.push('durable.setRoomMemberNickname'); return { roomId, clientId, role: 'member' as const, joinedAt: '2026-05-03T00:00:00.000Z', ...(nickname ? { nickname } : {}) }; },
      async isRoomMember(_roomId: string, _clientId: string) { calls.push('durable.isRoomMember'); return true; },
      async readRoomMembers(roomId: string) { calls.push('durable.readRoomMembers'); return [{ roomId, clientId: 'client-1', role: 'owner' as const, joinedAt: '2026-05-03T00:00:00.000Z' }]; },
      async savePushSubscription() { calls.push('durable.savePushSubscription'); },
      async deletePushSubscription() { calls.push('durable.deletePushSubscription'); return true; },
      async readPushSubscriptionsByRoom() { calls.push('durable.readPushSubscriptionsByRoom'); return []; },
      async setRoomNotificationsMuted() { calls.push('durable.setRoomNotificationsMuted'); return true; },
      async isRoomNotificationsMuted() { calls.push('durable.isRoomNotificationsMuted'); return true; },
      async readMutedNotificationClientIdsByRoom() { calls.push('durable.readMutedNotificationClientIdsByRoom'); return ['client-2']; },
      async getAccountByClientId(_clientId: string) { calls.push('durable.getAccountByClientId'); return clientAccount(); },
      async getAccountByGoogleSubject(_providerSubject: string) { calls.push('durable.getAccountByGoogleSubject'); return clientAccount(); },
      async getAccountRoles(_accountId: string) { calls.push('durable.getAccountRoles'); return ['admin' as const]; },
      async grantAccountRole(_input: GrantAccountRoleInput) { calls.push('durable.grantAccountRole'); return true; },
      async createPasswordAccountForClient(input: CreatePasswordAccountInput) {
        calls.push('durable.createPasswordAccountForClient');
        return clientAccount({
          accountId: input.accountId,
          primaryClientId: input.clientId,
          provider: 'password',
          providerSubject: input.clientId,
          googleLinked: false,
        });
      },
      async setPasswordAccountCredentials(input: SetPasswordAccountCredentialsInput) {
        calls.push('durable.setPasswordAccountCredentials');
        return clientAccount({
          accountId: input.accountId,
          primaryClientId: input.clientId,
          provider: 'password',
          providerSubject: input.clientId,
          googleLinked: false,
        });
      },
      async createGoogleAccountForClient(input: CreateGoogleAccountInput) {
        calls.push('durable.createGoogleAccountForClient');
        return clientAccount({ accountId: input.accountId, primaryClientId: input.clientId, providerSubject: input.providerSubject });
      },
      async updateGoogleAccountLogin(accountId: string) { calls.push('durable.updateGoogleAccountLogin'); return clientAccount({ accountId }); },
      async disconnectGoogleAccount() { calls.push('durable.disconnectGoogleAccount'); return 'disconnected' as const; },
      async getAccountEntitlementByClientId() { calls.push('durable.getAccountEntitlementByClientId'); return null; },
      async updateAccountMembership() { calls.push('durable.updateAccountMembership'); return null; },
      async applyAccountMembershipChange() { calls.push('durable.applyAccountMembershipChange'); return null; },
      async grantAccountCredits() { calls.push('durable.grantAccountCredits'); return null; },
      async settleAccountAIUsage() { calls.push('durable.settleAccountAIUsage'); return null; },
      async setClientPasswordHash() { calls.push('durable.setClientPasswordHash'); },
      async getClientPasswordHash() { calls.push('durable.getClientPasswordHash'); return 'password-hash'; },
      async saveClientAuthToken() { calls.push('durable.saveClientAuthToken'); },
      async isClientAuthTokenValid() { calls.push('durable.isClientAuthTokenValid'); return true; },
      async deleteClientAuthToken() { calls.push('durable.deleteClientAuthToken'); return true; },
      async deleteClientAuthTokens() { calls.push('durable.deleteClientAuthTokens'); },
      async readRoomPasswordHash(_roomId: string) { calls.push('durable.readRoomPasswordHash'); return 'hash'; },
      async updateRoomSettings(_roomId: string) { calls.push('durable.updateRoomSettings'); return room({ hasPassword: true }); },
      async updateRoomMemberRole(roomId: string, clientId: string, role: RoomMemberRole, joinedAt = '2026-05-03T00:00:00.000Z') { calls.push('durable.updateRoomMemberRole'); return { roomId, clientId, role, joinedAt }; },
      async transferRoomOwnership(_roomId: string, newOwnerClientId: string) { calls.push('durable.transferRoomOwnership'); return room({ creatorId: newOwnerClientId }); },
      async readRoomsByUser(_clientId: string) { calls.push('durable.readRoomsByUser'); return [room()]; },
      async saveRoomForUser(_roomId: string, _clientId: string) { calls.push('durable.saveRoomForUser'); return room(); },
      async removeSavedRoomForUser(_roomId: string, _clientId: string) { calls.push('durable.removeSavedRoomForUser'); return true; },
      async readRoomSaverClientIds(_roomId: string) { calls.push('durable.readRoomSaverClientIds'); return ['client-2']; },
      async readSavedRoomsByUser(_clientId: string) { calls.push('durable.readSavedRoomsByUser'); return [room()]; },
      async getRoomById(_roomId: string) { calls.push('durable.getRoomById'); return room(); },
      async updateRoomName(_roomId: string, _creatorId: string, _name: string) { calls.push('durable.updateRoomName'); return room({ name: 'Renamed' }); },
      async deleteRoom(_roomId: string, _creatorId: string) { calls.push('durable.deleteRoom'); return true; },
      async countRooms() { calls.push('durable.countRooms'); return 1; },
      async compareAndSetRoomSandboxStatus() { calls.push('durable.compareAndSetRoomSandboxStatus'); return room({ type: 'codeAgent', sandboxStatus: 'creating' }); },
      async replaceRoomSandbox() { calls.push('durable.replaceRoomSandbox'); return room({ type: 'codeAgent', sandboxStatus: 'ready', sandboxId: 'new-sandbox' }); },
      async findInterruptedCodeAgentRooms() { calls.push('durable.findInterruptedCodeAgentRooms'); return [room({ type: 'codeAgent', sandboxStatus: 'creating' })]; },
      async findDanglingToolCalls() { calls.push('durable.findDanglingToolCalls'); return [message({ messageType: 'tool_call', toolCallId: 'tool-1' })]; },
      async setClientNickname(_clientId: string, _nickname: string) { calls.push('durable.setClientNickname'); },
      async getClientNicknames(_clientIds: string[]) { calls.push('durable.getClientNicknames'); return { 'client-1': 'Ada' }; },
      async resetAllDataForTests() { calls.push('durable.resetAllDataForTests'); },
      async failInterruptedStreamingMessages(_content: string) { calls.push('durable.failInterruptedStreamingMessages'); return 2; },
    };
    const realtime: RealtimeRoomStore = {
      async withRoomAccessMutationLock(_roomId, operation) {
        calls.push('realtime.withRoomAccessMutationLock');
        return operation();
      },
      async updateRoomMemberCount(_roomId: string, _clientId: string, _socketId: string, _isJoining: boolean) { calls.push('realtime.updateRoomMemberCount'); return 1; },
      async updateRoomBrowserPresence(_roomId: string, _browserInstanceId: string, _socketId: string, _isJoining: boolean) { calls.push('realtime.updateRoomBrowserPresence'); },
      async getRoomMemberCount(_roomId: string) { calls.push('realtime.getRoomMemberCount'); return 1; },
      async clearRealtimeRoomMembers() { calls.push('realtime.clearRealtimeRoomMembers'); },
      async storeClientSession(_socketId: string, _userId: string, _browserInstanceId?: string) { calls.push('realtime.storeClientSession'); },
      async getClientId(_socketId: string) { calls.push('realtime.getClientId'); return 'client-1'; },
      async getBrowserInstanceId(_socketId: string) { calls.push('realtime.getBrowserInstanceId'); return 'browser-1'; },
      async removeClientSession(_socketId: string) { calls.push('realtime.removeClientSession'); },
      async storeUserRooms(_socketId: string, _roomIds: string[]) { calls.push('realtime.storeUserRooms'); },
      async getUserRooms(_socketId: string) { calls.push('realtime.getUserRooms'); return ['room-1']; },
      async getRoomOnlineMemberIds(_roomId: string) { calls.push('realtime.getRoomOnlineMemberIds'); return ['client-1']; },
      async getRoomActiveBrowserInstanceIds(_roomId: string) { calls.push('realtime.getRoomActiveBrowserInstanceIds'); return ['browser-1']; },
      async resetAllDataForTests() { calls.push('realtime.resetAllDataForTests'); },
    };
    const store = new CompositeRoomStore(durable, realtime);

    assert.equal(await store.generateUniqueRoomId(), 'room-1');
    assert.deepEqual(await store.appendMessage(message()), room());
    assert.deepEqual(await store.appendMessageIdempotent(message()), { room: room(), message: message(), inserted: true });
    assert.deepEqual(await store.appendMessageWithAtomicPosition(message()), room());
    assert.deepEqual(await store.appendMediaMessageWithAsset(message({ content: '', messageType: 'media' }), mediaAsset()), {
      room: room(),
      message: message({
        content: '',
        messageType: 'media',
        mimeType: 'image/webp',
        mediaAsset: {
          id: 'asset-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
        },
      }),
      asset: mediaAsset(),
    });
    assert.deepEqual(await store.upsertMessage(message()), room());
    assert.deepEqual(
      await store.claimAIMessageStream('room-1', 'ai-1', { ownerId: 'worker-1', fence: 1 }),
      { outcome: 'claimed', room: room() },
    );
    const completedAIMessage = message({ id: 'ai-1', messageType: 'ai', status: 'complete' });
    assert.deepEqual(
      await store.finalizeAIMessage(completedAIMessage, { ownerId: 'worker-1', fence: 1 }),
      { outcome: 'applied', room: room(), message: completedAIMessage },
    );
    assert.deepEqual(await store.updateMessageContent('room-1', 'message-1', 'edited'), { room: room(), found: true, updatedMessage: message() });
    assert.deepEqual(await store.deleteMessageById('room-1', 'message-1'), { room: room(), deleted: true });
    assert.deepEqual(await store.truncateBeforeMessage('room-1', 'message-1'), { room: room(), messages: [message()], targetFound: true });
    assert.deepEqual(await store.truncateAfterMessage('room-1', 'message-1'), { room: room(), messages: [message()], targetFound: true });
    assert.deepEqual(await store.updateMessageAndTruncateAfter('room-1', 'message-1', 'edited'), { room: room(), messages: [message()], targetFound: true, updatedMessage: message() });
    assert.deepEqual(await store.saveMessageHistory('room-1', [message()]), room());
    assert.equal(await store.clearRoomMessages('room-1'), 1);
    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message()]);
    assert.deepEqual(await store.readMessageDates('room-1', 'UTC'), ['2026-05-03']);
    assert.deepEqual((await store.readMessageContext('room-1', { timeZone: 'UTC', date: '2026-05-03' })).messages, [message()]);
    assert.deepEqual(await store.readMessagePageByRoom('room-1'), { roomId: 'room-1', messages: [message()], hasMore: false });
    assert.deepEqual(await store.saveMediaAsset(mediaAsset()), mediaAsset());
    assert.deepEqual(await store.replaceMessageMediaAsset('room-1', 'message-1', mediaAsset()), {
      room: room(),
      found: true,
      updatedMessage: message({
        content: '',
        messageType: 'media',
        mimeType: 'image/webp',
        mediaAsset: {
          id: 'asset-1',
          kind: 'image',
          mimeType: 'image/webp',
          byteSize: 123,
        },
      }),
    });
    assert.deepEqual(await store.getMediaAsset('asset-1'), mediaAsset());
    assert.deepEqual(await store.getMediaAssetByMessageId('message-1'), mediaAsset());
    assert.deepEqual(await store.readMediaAssetsByRoom('room-1'), [mediaAsset()]);
    assert.deepEqual(await store.readMediaHistoryPageByRoom('room-1'), { assets: [mediaAsset()], hasMore: false });
    await store.deleteMediaAsset('asset-1');
    await store.savePendingMediaUpload(pendingUpload());
    assert.deepEqual(await store.getPendingMediaUpload('pending-1'), pendingUpload());
    await store.deletePendingMediaUpload('pending-1');
    assert.deepEqual(await store.claimExpiredPendingMediaUploads('2026-05-03T00:30:00.000Z'), [pendingUpload()]);
    assert.deepEqual(await store.getAudioTranscription('asset-1'), audioTranscription({ assetId: 'asset-1' }));
    assert.deepEqual(await store.createAudioTranscription(audioTranscription({ status: 'pending' })), audioTranscription({ status: 'pending' }));
    assert.deepEqual(await store.updateAudioTranscription('asset-1', { status: 'processing' }), audioTranscription({ assetId: 'asset-1', status: 'processing' }));
    assert.deepEqual(await store.readRoomAICost('room-1'), { roomId: 'room-1', currency: 'USD', totalUsd: 1 });
    assert.deepEqual(await store.incrementRoomAICost('room-1', cost()), { roomId: 'room-1', currency: 'USD', totalUsd: 2 });
    assert.deepEqual(await store.saveRoom(room()), room());
    assert.deepEqual(await store.addRoomMember('room-1', 'client-2', 'member'), { roomId: 'room-1', clientId: 'client-2', role: 'member', joinedAt: '2026-05-03T00:00:00.000Z' });
    assert.equal(await store.removeRoomMember('room-1', 'client-2'), true);
    assert.deepEqual(await store.getRoomMember('room-1', 'client-2'), { roomId: 'room-1', clientId: 'client-2', role: 'member', joinedAt: '2026-05-03T00:00:00.000Z' });
    assert.equal((await store.setRoomMemberNickname('room-1', 'client-2', '小狐'))?.nickname, '小狐');
    assert.equal(await store.isRoomMember('room-1', 'client-2'), true);
    assert.deepEqual(await store.readRoomMembers('room-1'), [{ roomId: 'room-1', clientId: 'client-1', role: 'owner', joinedAt: '2026-05-03T00:00:00.000Z' }]);
    await store.savePushSubscription({ clientId: 'client-2', endpoint: 'https://push.example/1', p256dh: 'p256dh', auth: 'auth' });
    assert.equal(await store.deletePushSubscription('client-2', 'https://push.example/1'), true);
    assert.deepEqual(await store.readPushSubscriptionsByRoom('room-1'), []);
    assert.equal(await store.setRoomNotificationsMuted('room-1', 'client-2', true), true);
    assert.equal(await store.isRoomNotificationsMuted('room-1', 'client-2'), true);
    assert.deepEqual(await store.readMutedNotificationClientIdsByRoom('room-1'), ['client-2']);
    assert.deepEqual(await store.getAccountByClientId('client-1'), clientAccount());
    assert.deepEqual(await store.getAccountByGoogleSubject('google-subject-1'), clientAccount());
    assert.deepEqual(await store.getAccountRoles('account-1'), ['admin']);
    assert.equal(await store.grantAccountRole({
      id: 'role-event-1',
      accountId: 'account-1',
      role: 'admin',
    }), true);
    assert.deepEqual(
      await store.createPasswordAccountForClient({
        accountId: 'account-2',
        clientId: 'client-2',
      }),
      clientAccount({
        accountId: 'account-2',
        primaryClientId: 'client-2',
        provider: 'password',
        providerSubject: 'client-2',
        googleLinked: false,
      }),
    );
    assert.deepEqual(
      await store.setPasswordAccountCredentials({
        accountId: 'account-2',
        clientId: 'client-2',
        passwordHash: 'password-hash',
        authToken: {
          clientId: 'client-2',
          accountId: 'account-2',
          authMethod: 'password',
          tokenHash: 'token-hash',
          createdAt: '2026-05-03T00:00:00.000Z',
        },
      }),
      clientAccount({
        accountId: 'account-2',
        primaryClientId: 'client-2',
        provider: 'password',
        providerSubject: 'client-2',
        googleLinked: false,
      }),
    );
    assert.deepEqual(
      await store.createGoogleAccountForClient({
        accountId: 'account-2',
        clientId: 'client-2',
        providerSubject: 'google-subject-2',
      }),
      clientAccount({ accountId: 'account-2', primaryClientId: 'client-2', providerSubject: 'google-subject-2' }),
    );
    assert.deepEqual(await store.updateGoogleAccountLogin('account-1', { providerSubject: 'google-subject-1' }), clientAccount());
    assert.equal(await store.disconnectGoogleAccount({
      id: 'identity-event-1',
      clientId: 'client-1',
    }), 'disconnected');
    assert.equal(await store.getAccountEntitlementByClientId('client-1'), null);
    assert.equal(await store.updateAccountMembership({
      accountId: 'account-1',
      tier: 'pro',
      status: 'active',
    }), null);
    assert.equal(await store.applyAccountMembershipChange({
      id: 'membership-change-1',
      idempotencyKey: 'membership-change-1',
      accountId: 'account-1',
      tier: 'pro',
      status: 'active',
    }), null);
    assert.equal(await store.grantAccountCredits({
      id: 'grant-1',
      accountId: 'account-1',
      amountUsd: 1,
      idempotencyKey: 'grant-1',
    }), null);
    assert.equal(await store.settleAccountAIUsage({
      id: 'usage-1',
      clientId: 'client-1',
      source: 'code_agent_gateway',
      costUsd: 0.1,
      provider: 'openai',
      modelId: 'gpt-5',
    }), null);
    await store.setClientPasswordHash('client-2', 'password-hash');
    assert.equal(await store.getClientPasswordHash('client-2'), 'password-hash');
    await store.saveClientAuthToken({ clientId: 'client-2', tokenHash: 'token-hash', createdAt: '2026-05-03T00:00:00.000Z' });
    assert.equal(await store.isClientAuthTokenValid('client-2', 'token-hash'), true);
    assert.equal(await store.deleteClientAuthToken('client-2', 'token-hash'), true);
    await store.deleteClientAuthTokens('client-2');
    assert.equal(await store.readRoomPasswordHash('room-1'), 'hash');
    assert.deepEqual(await store.updateRoomSettings('room-1', { passwordHash: 'hash' }), room({ hasPassword: true }));
    assert.deepEqual(await store.updateRoomMemberRole('room-1', 'client-2', 'admin'), { roomId: 'room-1', clientId: 'client-2', role: 'admin', joinedAt: '2026-05-03T00:00:00.000Z' });
    assert.deepEqual(await store.transferRoomOwnership('room-1', 'client-2'), room({ creatorId: 'client-2' }));
    assert.deepEqual(await store.readRoomsByUser('client-1'), [room()]);
    assert.deepEqual(await store.saveRoomForUser('room-1', 'client-2'), room());
    assert.equal(await store.removeSavedRoomForUser('room-1', 'client-2'), true);
    assert.deepEqual(await store.readRoomSaverClientIds('room-1'), ['client-2']);
    assert.deepEqual(await store.readSavedRoomsByUser('client-2'), [room()]);
    assert.deepEqual(await store.getRoomById('room-1'), room());
    assert.deepEqual(await store.updateRoomName('room-1', 'client-1', 'Renamed'), room({ name: 'Renamed' }));
    await store.deleteRoom('room-1', 'client-1');
    assert.equal(await store.countRooms(), 1);
    assert.deepEqual(await store.compareAndSetRoomSandboxStatus('room-1', ['none'], 'creating'), room({ type: 'codeAgent', sandboxStatus: 'creating' }));
    assert.deepEqual(await store.replaceRoomSandbox('room-1', 'old-sandbox', {
      sandboxId: 'new-sandbox',
      sandboxStatus: 'ready',
      sandboxUpdatedAt: '2026-05-03T00:00:00.000Z',
    }), room({ type: 'codeAgent', sandboxStatus: 'ready', sandboxId: 'new-sandbox' }));
    assert.deepEqual(await store.findInterruptedCodeAgentRooms(), [room({ type: 'codeAgent', sandboxStatus: 'creating' })]);
    assert.deepEqual(await store.findDanglingToolCalls(), [message({ messageType: 'tool_call', toolCallId: 'tool-1' })]);
    assert.equal(await store.withRoomAccessMutationLock('room-1', async () => 'locked'), 'locked');
    assert.equal(await store.updateRoomMemberCount('room-1', 'client-1', 'socket-1', true), 1);
    await store.updateRoomBrowserPresence('room-1', 'browser-1', 'socket-1', true);
    assert.equal(await store.getRoomMemberCount('room-1'), 1);
    assert.deepEqual(await store.getRoomActiveBrowserInstanceIds('room-1'), ['browser-1']);
    await store.clearRealtimeRoomMembers();
    await store.storeClientSession('socket-1', 'client-1', 'browser-1');
    assert.equal(await store.getClientId('socket-1'), 'client-1');
    assert.equal(await store.getBrowserInstanceId('socket-1'), 'browser-1');
    await store.removeClientSession('socket-1');
    await store.storeUserRooms('socket-1', ['room-1']);
    assert.deepEqual(await store.getUserRooms('socket-1'), ['room-1']);
    await store.resetAllDataForTests();
    assert.equal(await store.failInterruptedStreamingMessages('interrupted'), 2);
    await store.setClientNickname('client-1', 'Ada');
    assert.deepEqual(await store.getClientNicknames(['client-1']), { 'client-1': 'Ada' });
    // Online members join realtime presence ids with durable nicknames.
    assert.deepEqual(await store.getRoomOnlineMembers('room-1'), [{ clientId: 'client-1', nickname: 'Ada' }]);

    assert.deepEqual(calls, [
      'durable.generateUniqueRoomId',
      'durable.appendMessage',
      'durable.appendMessageIdempotent',
      'durable.appendMessageWithAtomicPosition',
      'durable.appendMediaMessageWithAsset',
      'durable.upsertMessage',
      'durable.claimAIMessageStream',
      'durable.finalizeAIMessage',
      'durable.updateMessageContent',
      'durable.deleteMessageById',
      'durable.truncateBeforeMessage',
      'durable.truncateAfterMessage',
      'durable.updateMessageAndTruncateAfter',
      'durable.saveMessageHistory',
      'durable.clearRoomMessages',
      'durable.readMessagesByRoom',
      'durable.readMessageDates',
      'durable.readMessageContext',
      'durable.readMessagePageByRoom',
      'durable.saveMediaAsset',
      'durable.replaceMessageMediaAsset',
      'durable.getMediaAsset',
      'durable.getMediaAssetByMessageId',
      'durable.readMediaAssetsByRoom',
      'durable.readMediaHistoryPageByRoom',
      'durable.deleteMediaAsset',
      'durable.savePendingMediaUpload',
      'durable.getPendingMediaUpload',
      'durable.deletePendingMediaUpload',
      'durable.claimExpiredPendingMediaUploads',
      'durable.getAudioTranscription',
      'durable.createAudioTranscription',
      'durable.updateAudioTranscription',
      'durable.readRoomAICost',
      'durable.incrementRoomAICost',
      'durable.saveRoom',
      'durable.addRoomMember',
      'durable.removeRoomMember',
      'durable.getRoomMember',
      'durable.setRoomMemberNickname',
      'durable.isRoomMember',
      'durable.readRoomMembers',
      'durable.savePushSubscription',
      'durable.deletePushSubscription',
      'durable.readPushSubscriptionsByRoom',
      'durable.setRoomNotificationsMuted',
      'durable.isRoomNotificationsMuted',
      'durable.readMutedNotificationClientIdsByRoom',
      'durable.getAccountByClientId',
      'durable.getAccountByGoogleSubject',
      'durable.getAccountRoles',
      'durable.grantAccountRole',
      'durable.createPasswordAccountForClient',
      'durable.setPasswordAccountCredentials',
      'durable.createGoogleAccountForClient',
      'durable.updateGoogleAccountLogin',
      'durable.disconnectGoogleAccount',
      'durable.getAccountEntitlementByClientId',
      'durable.updateAccountMembership',
      'durable.applyAccountMembershipChange',
      'durable.grantAccountCredits',
      'durable.settleAccountAIUsage',
      'durable.setClientPasswordHash',
      'durable.getClientPasswordHash',
      'durable.saveClientAuthToken',
      'durable.isClientAuthTokenValid',
      'durable.deleteClientAuthToken',
      'durable.deleteClientAuthTokens',
      'durable.readRoomPasswordHash',
      'durable.updateRoomSettings',
      'durable.updateRoomMemberRole',
      'durable.transferRoomOwnership',
      'durable.readRoomsByUser',
      'durable.saveRoomForUser',
      'durable.removeSavedRoomForUser',
      'durable.readRoomSaverClientIds',
      'durable.readSavedRoomsByUser',
      'durable.getRoomById',
      'durable.updateRoomName',
      'durable.deleteRoom',
      'durable.countRooms',
      'durable.compareAndSetRoomSandboxStatus',
      'durable.replaceRoomSandbox',
      'durable.findInterruptedCodeAgentRooms',
      'durable.findDanglingToolCalls',
      'realtime.withRoomAccessMutationLock',
      'realtime.updateRoomMemberCount',
      'realtime.updateRoomBrowserPresence',
      'realtime.getRoomMemberCount',
      'realtime.getRoomActiveBrowserInstanceIds',
      'realtime.clearRealtimeRoomMembers',
      'realtime.storeClientSession',
      'realtime.getClientId',
      'realtime.getBrowserInstanceId',
      'realtime.removeClientSession',
      'realtime.storeUserRooms',
      'realtime.getUserRooms',
      'durable.resetAllDataForTests',
      'realtime.resetAllDataForTests',
      'durable.failInterruptedStreamingMessages',
      'durable.setClientNickname',
      'durable.getClientNicknames',
      'realtime.getRoomOnlineMemberIds',
      'durable.readRoomMembers',
      'durable.getClientNicknames',
    ]);
  });

  it('uses cached room messages on hit and populates cache on miss', async () => {
    const calls: string[] = [];
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { return 'room-1'; },
      async appendMessage() { return room(); },
      async appendMessageIdempotent(newMessage: Message) { return { room: room(), message: newMessage, inserted: true }; },
      async upsertMessage() { return room(); },
      ...durableMutationStubs(),
      async saveMessageHistory() { return room(); },
      async clearRoomMessages() { return 0; },
      async readMessagesByRoom() { calls.push('durable.readMessagesByRoom'); return [message({ id: 'durable-message' })]; },
      async readMessagePageByRoom() { return { roomId: 'room-1', messages: [message({ id: 'durable-message' })], hasMore: false }; },
      async readRoomEventHead() { return 1; },
      ...durableMediaAssetStubs(),
      async readRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async incrementRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async saveRoom(newRoom: Room) { return newRoom; },
      ...durableRoomAccessStubs(),
      async readRoomsByUser() { return []; },
      async getRoomById() { return room(); },
      async updateRoomName() { return null; },
      async deleteRoom() { return true; },
      async countRooms() { return 0; },
    };
    const realtime: RealtimeRoomStore = {
      async updateRoomMemberCount() { return 0; },
      async updateRoomBrowserPresence() {},
      async getRoomMemberCount() { return 0; },
      async getRoomActiveBrowserInstanceIds() { return []; },
      async clearRealtimeRoomMembers() {},
      async storeClientSession() {},
      async getClientId() { return null; },
      async getBrowserInstanceId() { return null; },
      async removeClientSession() {},
      async storeUserRooms() {},
      async getUserRooms() { return []; },
      async getRoomOnlineMemberIds() { return []; },
    };
    const cache: RoomMessageCacheStore = {
      cached: [message({ id: 'cached-message' })] as Message[] | null,
      async readCachedRoomMessages(_roomId: string, eventSeq: number) { calls.push(`cache.read:${eventSeq}`); return this.cached; },
      async writeRoomMessagesCache(_roomId: string, messages: Message[], eventSeq: number) { calls.push(`cache.write:${eventSeq}:${messages[0]?.id || 'empty'}`); this.cached = messages; },
      async invalidateRoomMessagesCache() { calls.push('cache.invalidate'); this.cached = null; },
      async invalidateAllRoomMessagesCaches() { calls.push('cache.invalidateAll'); this.cached = null; },
    } as RoomMessageCacheStore & { cached: Message[] | null };
    const store = new CompositeRoomStore(durable, realtime, cache);

    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message({ id: 'cached-message' })]);
    assert.deepEqual(calls, ['cache.read:1']);

    calls.length = 0;
    assert.deepEqual(await store.readMessagesByRoom('room-1', ['durable-message']), [message({ id: 'durable-message' })]);
    assert.deepEqual(calls, ['durable.readMessagesByRoom']);
    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message({ id: 'cached-message' })]);

    await cache.invalidateRoomMessagesCache('room-1');
    calls.length = 0;

    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message({ id: 'durable-message' })]);
    assert.deepEqual(calls, ['cache.read:1', 'durable.readMessagesByRoom', 'cache.write:1:durable-message']);
  });

  it('skips writing room message caches when the event sequence changes during a read', async () => {
    const calls: string[] = [];
    const versions = [1, 2];
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { return 'room-1'; },
      async appendMessage() { return room(); },
      async appendMessageIdempotent(newMessage: Message) { return { room: room(), message: newMessage, inserted: true }; },
      async upsertMessage() { return room(); },
      ...durableMutationStubs(),
      async saveMessageHistory() { return room(); },
      async clearRoomMessages() { return 0; },
      async readMessagesByRoom() { calls.push('durable.readMessagesByRoom'); return [message({ id: 'durable-message' })]; },
      async readMessagePageByRoom() { return { roomId: 'room-1', messages: [message({ id: 'durable-message' })], hasMore: false }; },
      async readRoomEventHead() { return versions.shift() ?? 2; },
      ...durableMediaAssetStubs(),
      async readRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async incrementRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async saveRoom(newRoom: Room) { return newRoom; },
      ...durableRoomAccessStubs(),
      async readRoomsByUser() { return []; },
      async getRoomById() { return room(); },
      async updateRoomName() { return null; },
      async deleteRoom() { return true; },
      async countRooms() { return 0; },
    };
    const realtime: RealtimeRoomStore = {
      async updateRoomMemberCount() { return 0; },
      async updateRoomBrowserPresence() {},
      async getRoomMemberCount() { return 0; },
      async getRoomActiveBrowserInstanceIds() { return []; },
      async clearRealtimeRoomMembers() {},
      async storeClientSession() {},
      async getClientId() { return null; },
      async getBrowserInstanceId() { return null; },
      async removeClientSession() {},
      async storeUserRooms() {},
      async getUserRooms() { return []; },
      async getRoomOnlineMemberIds() { return []; },
    };
    const cache: RoomMessageCacheStore = {
      async readCachedRoomMessages(_roomId: string, eventSeq: number) { calls.push(`cache.read:${eventSeq}`); return null; },
      async writeRoomMessagesCache(_roomId: string, _messages: Message[], eventSeq: number) { calls.push(`cache.write:${eventSeq}`); },
      async invalidateRoomMessagesCache() {},
      async invalidateAllRoomMessagesCaches() {},
    };
    const store = new CompositeRoomStore(durable, realtime, cache);

    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message({ id: 'durable-message' })]);
    assert.deepEqual(calls, ['cache.read:1', 'durable.readMessagesByRoom']);
  });

  it('invalidates message cache after durable message mutations only when writes succeed', async () => {
    const calls: string[] = [];
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { return 'room-1'; },
      async appendMessage(newMessage: Message) { calls.push(`durable.append:${newMessage.id}`); return newMessage.id === 'fail' ? null : room(); },
      async appendMessageIdempotent(newMessage: Message) {
        calls.push(`durable.idempotentAppend:${newMessage.id}`);
        return newMessage.id === 'fail-idempotent'
          ? null
          : { room: room(), message: newMessage, inserted: newMessage.id !== 'duplicate-idempotent' };
      },
      async appendMessageWithAtomicPosition(newMessage: Message) { calls.push(`durable.atomicAppend:${newMessage.id}`); return newMessage.id === 'fail-atomic' ? null : room(); },
      async upsertMessage(newMessage: Message) { calls.push(`durable.upsert:${newMessage.id}`); return room(); },
      async claimAIMessageStream(_roomId: string, messageId: string) {
        calls.push(`durable.claimAI:${messageId}`);
        return { outcome: 'claimed', room: room() };
      },
      async finalizeAIMessage(newMessage: Message) {
        calls.push(`durable.finalizeAI:${newMessage.id}`);
        return { outcome: 'applied', room: room(), message: newMessage };
      },
      async updateMessageContent() { calls.push('durable.updateMessageContent'); return { room: room(), found: true, updatedMessage: message() }; },
      async deleteMessageById() { calls.push('durable.deleteMessageById'); return { room: room(), deleted: true }; },
      async truncateBeforeMessage() { calls.push('durable.truncateBeforeMessage'); return { room: room(), messages: [message()], targetFound: true }; },
      async truncateAfterMessage() { calls.push('durable.truncateAfterMessage'); return { room: room(), messages: [message()], targetFound: true }; },
      async updateMessageAndTruncateAfter() { calls.push('durable.updateMessageAndTruncateAfter'); return { room: room(), messages: [message()], targetFound: true, updatedMessage: message() }; },
      async saveMessageHistory(_roomId: string) { calls.push('durable.saveHistory'); return room(); },
      async clearRoomMessages(_roomId: string) { calls.push('durable.clear'); return 1; },
      async readMessagesByRoom() { return []; },
      async readMessagePageByRoom() { return { roomId: 'room-1', messages: [], hasMore: false }; },
      ...durableMediaAssetStubs(),
      async appendMediaMessageWithAsset(newMessage: Message, asset: MediaAsset) {
        calls.push(`durable.appendMedia:${newMessage.id}`);
        return newMessage.id === 'fail-media' ? null : { room: room(), message: newMessage, asset };
      },
      async readRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async incrementRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async saveRoom(newRoom: Room) { return newRoom; },
      ...durableRoomAccessStubs(),
      async readRoomsByUser() { return []; },
      async getRoomById() { return null; },
      async updateRoomName() { return null; },
      async deleteRoom() { calls.push('durable.delete'); return true; },
      async countRooms() { return 0; },
      async compareAndSetRoomSandboxStatus() { return null; },
      async replaceRoomSandbox() { return null; },
      async findInterruptedCodeAgentRooms() { return []; },
      async findDanglingToolCalls() { return []; },
      async failInterruptedStreamingMessages() { calls.push('durable.failInterrupted'); return 2; },
    };
    const realtime: RealtimeRoomStore = {
      async updateRoomMemberCount() { return 0; },
      async updateRoomBrowserPresence() {},
      async getRoomMemberCount() { return 0; },
      async getRoomActiveBrowserInstanceIds() { return []; },
      async clearRealtimeRoomMembers() {},
      async storeClientSession() {},
      async getClientId() { return null; },
      async getBrowserInstanceId() { return null; },
      async removeClientSession() {},
      async storeUserRooms() {},
      async getUserRooms() { return []; },
      async getRoomOnlineMemberIds() { return []; },
    };
    const cache: RoomMessageCacheStore = {
      async readCachedRoomMessages() { return null; },
      async writeRoomMessagesCache() {},
      async invalidateRoomMessagesCache(roomId: string) { calls.push(`cache.invalidate:${roomId}`); },
      async invalidateAllRoomMessagesCaches() { calls.push('cache.invalidateAll'); },
    };
    const store = new CompositeRoomStore(durable, realtime, cache);

    assert.deepEqual(await store.appendMessage(message({ id: 'ok' })), room());
    assert.equal(await store.appendMessage(message({ id: 'fail' })), null);
    assert.deepEqual(await store.appendMessageIdempotent(message({ id: 'ok-idempotent' })), {
      room: room(),
      message: message({ id: 'ok-idempotent' }),
      inserted: true,
    });
    assert.deepEqual(await store.appendMessageIdempotent(message({ id: 'duplicate-idempotent' })), {
      room: room(),
      message: message({ id: 'duplicate-idempotent' }),
      inserted: false,
    });
    assert.equal(await store.appendMessageIdempotent(message({ id: 'fail-idempotent' })), null);
    assert.deepEqual(await store.appendMessageWithAtomicPosition(message({ id: 'ok-atomic' })), room());
    assert.equal(await store.appendMessageWithAtomicPosition(message({ id: 'fail-atomic' })), null);
    assert.deepEqual(await store.appendMediaMessageWithAsset(message({ id: 'media-ok', messageType: 'media' }), mediaAsset()), { room: room(), message: message({ id: 'media-ok', messageType: 'media' }), asset: mediaAsset() });
    assert.equal(await store.appendMediaMessageWithAsset(message({ id: 'fail-media', messageType: 'media' }), mediaAsset()), null);
    assert.deepEqual(await store.upsertMessage(message({ id: 'upsert' })), room());
    assert.deepEqual(await store.claimAIMessageStream('room-1', 'ai-claim', { ownerId: 'worker-1', fence: 1 }), { outcome: 'claimed', room: room() });
    const terminalAIMessage = message({ id: 'ai-final', messageType: 'ai', status: 'complete' });
    assert.deepEqual(await store.finalizeAIMessage(terminalAIMessage, { ownerId: 'worker-1', fence: 1 }), {
      outcome: 'applied',
      room: room(),
      message: terminalAIMessage,
    });
    assert.deepEqual(await store.updateMessageContent('room-1', 'message-1', 'edited'), { room: room(), found: true, updatedMessage: message() });
    assert.deepEqual(await store.deleteMessageById('room-1', 'message-1'), { room: room(), deleted: true });
    assert.deepEqual(await store.truncateBeforeMessage('room-1', 'message-1'), { room: room(), messages: [message()], targetFound: true });
    assert.deepEqual(await store.truncateAfterMessage('room-1', 'message-1'), { room: room(), messages: [message()], targetFound: true });
    assert.deepEqual(await store.updateMessageAndTruncateAfter('room-1', 'message-1', 'edited'), { room: room(), messages: [message()], targetFound: true, updatedMessage: message() });
    assert.deepEqual(await store.saveMessageHistory('room-1', [message()]), room());
    assert.equal(await store.clearRoomMessages('room-1'), 1);
    await store.deleteRoom('room-1', 'client-1');
    assert.equal(await store.failInterruptedStreamingMessages('interrupted'), 2);

    assert.deepEqual(calls, [
      'durable.append:ok',
      'cache.invalidate:room-1',
      'durable.append:fail',
      'durable.idempotentAppend:ok-idempotent',
      'cache.invalidate:room-1',
      'durable.idempotentAppend:duplicate-idempotent',
      'durable.idempotentAppend:fail-idempotent',
      'durable.atomicAppend:ok-atomic',
      'cache.invalidate:room-1',
      'durable.atomicAppend:fail-atomic',
      'durable.appendMedia:media-ok',
      'cache.invalidate:room-1',
      'durable.appendMedia:fail-media',
      'durable.upsert:upsert',
      'cache.invalidate:room-1',
      'durable.claimAI:ai-claim',
      'cache.invalidate:room-1',
      'durable.finalizeAI:ai-final',
      'cache.invalidate:room-1',
      'durable.updateMessageContent',
      'cache.invalidate:room-1',
      'durable.deleteMessageById',
      'cache.invalidate:room-1',
      'durable.truncateBeforeMessage',
      'cache.invalidate:room-1',
      'durable.truncateAfterMessage',
      'cache.invalidate:room-1',
      'durable.updateMessageAndTruncateAfter',
      'cache.invalidate:room-1',
      'durable.saveHistory',
      'cache.invalidate:room-1',
      'durable.clear',
      'cache.invalidate:room-1',
      'durable.delete',
      'cache.invalidate:room-1',
      'durable.failInterrupted',
      'cache.invalidateAll',
    ]);
  });

  it('ignores Redis message-cache failures and keeps PostgreSQL durable reads and writes usable', async () => {
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { return 'room-1'; },
      async appendMessage() { return room(); },
      async appendMessageIdempotent(newMessage: Message) { return { room: room(), message: newMessage, inserted: true }; },
      async upsertMessage() { return room(); },
      ...durableMutationStubs(),
      async saveMessageHistory() { return room(); },
      async clearRoomMessages() { return 0; },
      async readMessagesByRoom() { return [message({ id: 'durable-message' })]; },
      async readMessagePageByRoom() { return { roomId: 'room-1', messages: [message({ id: 'durable-message' })], hasMore: false }; },
      async readRoomEventHead() { return 1; },
      ...durableMediaAssetStubs(),
      async readRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async incrementRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async saveRoom(newRoom: Room) { return newRoom; },
      ...durableRoomAccessStubs(),
      async readRoomsByUser() { return []; },
      async getRoomById() { return null; },
      async updateRoomName() { return null; },
      async deleteRoom() { return true; },
      async countRooms() { return 0; },
    };
    const realtime: RealtimeRoomStore = {
      async updateRoomMemberCount() { return 0; },
      async updateRoomBrowserPresence() {},
      async getRoomMemberCount() { return 0; },
      async getRoomActiveBrowserInstanceIds() { return []; },
      async clearRealtimeRoomMembers() {},
      async storeClientSession() {},
      async getClientId() { return null; },
      async getBrowserInstanceId() { return null; },
      async removeClientSession() {},
      async storeUserRooms() {},
      async getUserRooms() { return []; },
      async getRoomOnlineMemberIds() { return []; },
    };
    const failingCache: RoomMessageCacheStore = {
      async readCachedRoomMessages() { throw new Error('cache read failed'); },
      async writeRoomMessagesCache() { throw new Error('cache write failed'); },
      async invalidateRoomMessagesCache() { throw new Error('cache invalidate failed'); },
      async invalidateAllRoomMessagesCaches() { throw new Error('cache invalidate all failed'); },
    };
    const store = new CompositeRoomStore(durable, realtime, failingCache);

    assert.deepEqual(await store.readMessagesByRoom('room-1'), [message({ id: 'durable-message' })]);
    assert.deepEqual(await store.appendMessage(message()), room());
    assert.deepEqual(await store.upsertMessage(message({ id: 'upsert' })), room());
    assert.deepEqual(await store.saveMessageHistory('room-1', [message({ id: 'history' })]), room());
    assert.equal(await store.clearRoomMessages('room-1'), 0);
  });

  it('runs realtime reset even when durable reset fails', async () => {
    const calls: string[] = [];
    const durable: DurableRoomStore = {
      async generateUniqueRoomId() { return 'room-1'; },
      async appendMessage() { return room(); },
      async appendMessageIdempotent(newMessage: Message) { return { room: room(), message: newMessage, inserted: true }; },
      async upsertMessage() { return room(); },
      ...durableMutationStubs(),
      async saveMessageHistory() { return room(); },
      async clearRoomMessages() { return 0; },
      async readMessagesByRoom() { return []; },
      async readMessagePageByRoom() { return { roomId: 'room-1', messages: [], hasMore: false }; },
      ...durableMediaAssetStubs(),
      async readRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async incrementRoomAICost(roomId: string) { return { roomId, currency: 'USD', totalUsd: 0 }; },
      async saveRoom(newRoom: Room) { return newRoom; },
      ...durableRoomAccessStubs(),
      async readRoomsByUser() { return []; },
      async getRoomById() { return null; },
      async updateRoomName() { return null; },
      async deleteRoom() { return true; },
      async countRooms() { return 0; },
      async resetAllDataForTests() {
        calls.push('durable.reset');
        throw new Error('durable failed');
      },
    };
    const realtime: RealtimeRoomStore = {
      async updateRoomMemberCount() { return 0; },
      async updateRoomBrowserPresence() {},
      async getRoomMemberCount() { return 0; },
      async getRoomActiveBrowserInstanceIds() { return []; },
      async clearRealtimeRoomMembers() {},
      async storeClientSession() {},
      async getClientId() { return null; },
      async getBrowserInstanceId() { return null; },
      async removeClientSession() {},
      async storeUserRooms() {},
      async getUserRooms() { return []; },
      async getRoomOnlineMemberIds() { return []; },
      async resetAllDataForTests() {
        calls.push('realtime.reset');
      },
    };
    const store = new CompositeRoomStore(durable, realtime);

    await assert.rejects(() => store.resetAllDataForTests(), /durable failed/);

    assert.deepEqual(calls, ['durable.reset', 'realtime.reset']);
  });
});
