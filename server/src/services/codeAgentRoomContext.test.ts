import assert from 'assert/strict';
import { describe, it } from 'node:test';
import { RoomMessagePageOptions, RoomStore } from '../repositories/store';
import { isDeliveredAgentMessage } from './messageDomain';
import { Message, Room } from '../types';
import { CodeAgentRoomContextService } from './codeAgentRoomContext';

const room: Room = {
  id: 'room-1', name: 'Workspace', description: '', createdAt: '2026-07-10T00:00:00.000Z',
  creatorId: 'client-1', type: 'codeAgent',
};

const messages: Message[] = [
  { id: 'm1', roomId: room.id, clientId: 'client-2', username: 'Sky', content: 'Earlier deployment discussion', timestamp: '2026-07-10T00:00:01.000Z', messageType: 'text' },
  { id: 'm2', roomId: room.id, clientId: 'ai_assistant', username: 'Codex', content: 'I will inspect it.', timestamp: '2026-07-10T00:00:02.000Z', messageType: 'ai', status: 'complete' },
  { id: 'm3', roomId: room.id, clientId: 'code_agent_runner', username: 'Codex', content: 'secret output', timestamp: '2026-07-10T00:00:03.000Z', messageType: 'tool_call', toolCallId: 'call-1', toolName: 'shell', toolArgs: { token: 'must-not-leak' } },
  { id: 'm4', roomId: room.id, clientId: 'ai_assistant', username: 'Codex', content: 'partial', timestamp: '2026-07-10T00:00:04.000Z', messageType: 'ai', status: 'streaming' },
  { id: 'm5', roomId: room.id, clientId: 'client-1', username: 'Owner', content: 'Please check deployment logs', timestamp: '2026-07-10T00:00:05.000Z', messageType: 'text', replyTo: { messageId: 'm1', messageType: 'text', preview: 'Earlier deployment discussion' } },
];

const createStore = (history = messages) => ({
  async getRoomById(roomId: string) { return roomId === room.id ? room : null; },
  async getRoomMember() { return null; },
  async readMessagesByRoom(roomId: string) { return roomId === room.id ? history : []; },
  async readMessagePageByRoom(roomId: string, input: RoomMessagePageOptions = {}) {
    const before = input.beforeMessageId ? history.findIndex(message => message.id === input.beforeMessageId) : history.length;
    const available = history.slice(0, before).filter(message => !input.agentContext || isDeliveredAgentMessage(message));
    const limit = input.limit || 20;
    const page = available.slice(-limit);
    return { roomId, messages: page, hasMore: available.length > limit, oldestMessageId: page[0]?.id };
  },
}) as unknown as RoomStore;

const createService = (nowMs = Date.parse('2026-07-10T00:10:00.000Z')) => new CodeAgentRoomContextService(createStore(), {
  tokenSecret: 'room-context-secret', nowMs: () => nowMs, createId: () => 'token-1', tokenTtlSeconds: 60,
});

const claims = (service: CodeAgentRoomContextService) => service.verifyTurnToken(service.issueTurnToken({
  roomId: room.id, clientId: 'client-1', turnId: 'turn-1', mode: 'plan',
}))!;

describe('CodeAgentRoomContextService', () => {
  it('issues a room-scoped expiring token', () => {
    const service = createService();
    const token = service.issueTurnToken({ roomId: room.id, clientId: 'client-1', turnId: 'turn-1', mode: 'plan' });
    assert.deepEqual(service.verifyTurnToken(token), {
      v: 1, jti: 'token-1', roomId: room.id, clientId: 'client-1', turnId: 'turn-1', mode: 'plan',
      exp: Math.floor(Date.parse('2026-07-10T00:10:00.000Z') / 1000) + 60,
    });
    const extended = service.issueTurnToken(
      { roomId: room.id, clientId: 'client-1', turnId: 'turn-1', mode: 'plan' },
      { ttlSeconds: 3_600 }
    );
    assert.equal(
      service.verifyTurnToken(extended)?.exp,
      Math.floor(Date.parse('2026-07-10T00:10:00.000Z') / 1000) + 3_600
    );
    assert.equal(service.verifyTurnToken(`${token}x`), null);
  });

  it('projects history without streaming messages or tool arguments', async () => {
    const service = createService();
    const result = await service.history(claims(service), { limit: 10 });
    assert.deepEqual(result.messages.map(message => message.id), ['m1', 'm2', 'm3', 'm5']);
    assert.equal(result.messages[2].tool?.name, 'shell');
    assert.equal('toolArgs' in result.messages[2], false);
    assert.equal(result.messages[3].replyTo?.messageId, 'm1');
  });

  it('supports delta, search, and exact reads', async () => {
    const service = createService();
    const tokenClaims = claims(service);
    const delta = await service.delta(tokenClaims, { sinceMessageId: 'm2', limit: 10 });
    assert.deepEqual(delta.messages.map(message => message.id), ['m3', 'm5']);
    const search = await service.search(tokenClaims, { query: 'DEPLOYMENT', limit: 10 });
    assert.deepEqual(search.messages.map(message => message.id), ['m5', 'm1']);
    assert.equal((await service.message(tokenClaims, 'm2')).message.content, 'I will inspect it.');
    await assert.rejects(() => service.message(tokenClaims, 'missing'), /Message not found/);
  });

  it('shows queued input to room tools only after delivery, even across a hidden page', async () => {
    const { timestamp } = messages[0];
    const rows = (['started', 'queued', 'steering', 'starting'] as const).map(state => ({
      ...messages[0], id: state, content: 'follow-up ' + state,
      codeAgentQueuedInput: { state, queuedAt: timestamp, updatedAt: timestamp,
        selectedModel: { id: 'test', apiModel: 'test', provider: 'openai' as const, label: 'Test', description: '' } },
    }));
    const streaming = { ...messages[3], id: 'current' };
    const service = new CodeAgentRoomContextService(createStore([...messages, ...rows, streaming]), { tokenSecret: 'room-context-secret' });
    const access = claims(service);
    const history = await service.history(access, { limit: 1 });
    assert.deepEqual(history.messages.map(message => message.id), ['started']);
    assert.equal(history.oldestMessageId, 'started');
    assert.equal(history.hasMore, true);
    const delta = await service.delta(access, { sinceMessageId: 'm5' });
    assert.deepEqual(delta.messages.map(message => message.id), ['started']);
    const search = await service.search(access, { query: 'follow-up' });
    assert.deepEqual(search.messages.map(message => message.id), ['started']);
    assert.equal((await service.message(access, 'started')).message.content, 'follow-up started');
    for (const id of ['queued', 'steering', 'starting']) {
      await assert.rejects(service.message(access, id), /Message not found/);
    }
  });

  it('rechecks room access instead of trusting an unexpired token forever', async () => {
    const service = createService();
    const memberClaims = service.verifyTurnToken(service.issueTurnToken({
      roomId: room.id, clientId: 'client-2', turnId: 'turn-2', mode: 'plan',
    }))!;
    await assert.rejects(() => service.history(memberClaims, {}), /access has been revoked/);
  });

  it("binds Codex auth refresh to the room owner while preserving the member's access identity", async () => {
    const memberStore = {
      ...createStore(),
      async getRoomById(roomId: string) {
        return roomId === room.id ? { ...room, codeAgentAccess: 'member' as const } : null;
      },
      async getRoomMember(roomId: string, clientId: string) {
        return roomId === room.id && clientId === 'client-2'
          ? { roomId, clientId, role: 'member' as const, joinedAt: room.createdAt }
          : null;
      },
    } as unknown as RoomStore;
    const service = new CodeAgentRoomContextService(memberStore, {
      tokenSecret: 'room-context-secret',
      createId: () => 'token-1',
    });
    const memberClaims = service.verifyTurnToken(service.issueTurnToken({
      roomId: room.id,
      clientId: 'client-2',
      codexAuthClientId: 'client-1',
      turnId: 'turn-2',
      mode: 'edit',
    }))!;

    assert.equal(await service.resolveCodexAuthClientId(memberClaims), 'client-1');
    await assert.rejects(
      () => service.resolveCodexAuthClientId({ ...memberClaims, codexAuthClientId: 'client-3' }),
      /owner Codex access has changed/
    );
  });
});
