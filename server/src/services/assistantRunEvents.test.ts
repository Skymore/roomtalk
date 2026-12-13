import assert from 'assert/strict';
import { describe, it } from 'node:test';
import {
  ASSISTANT_RUN_TRANSIENT_CHANNEL,
  RedisAssistantRunEventPublisher,
  decodeAssistantRunEventEnvelope,
  subscribeToAssistantRunEvents,
} from './assistantRunEvents';

describe('assistant run transient event bridge', () => {
  it('publishes a versioned, target-scoped envelope without copying queue state', async () => {
    const published: unknown[][] = [];
    const publisher = new RedisAssistantRunEventPublisher({
      publish: async (...args: unknown[]) => {
        published.push(args);
        return 1;
      },
    } as any);

    await publisher.emit({ kind: 'room', id: 'room-1' }, 'ai_chunk', {
      roomId: 'room-1',
      messageId: 'message-1',
      runId: 'run-1',
      generation: 2,
      chunkSeq: 3,
      chunk: 'hello',
    });

    assert.equal(published[0][0], ASSISTANT_RUN_TRANSIENT_CHANNEL);
    assert.deepEqual(decodeAssistantRunEventEnvelope(published[0][1] as string), {
      schemaVersion: 1,
      target: { kind: 'room', id: 'room-1' },
      event: 'ai_chunk',
      payload: {
        roomId: 'room-1',
        messageId: 'message-1',
        runId: 'run-1',
        generation: 2,
        chunkSeq: 3,
        chunk: 'hello',
      },
    });
  });

  it('orders same-room chunks across slow checks and isolates other rooms and failed batches', async () => {
    let receive!: (value: string) => void;
    let resume!: () => void;
    const slowCheck = new Promise<void>(resolve => { resume = resolve; });
    const delivered: string[] = [];
    const failed: unknown[] = [];
    const stop = await subscribeToAssistantRunEvents({
      subscribe: async (_channel: string, handler: typeof receive) => { receive = handler; },
      unsubscribe: async () => {},
    } as any, async (target, batch) => {
      const seq = batch[0].payload.chunkSeq;
      if (seq === 1) await slowCheck;
      if (seq === 5) throw new Error('permission check unavailable');
      delivered.push(target.id + '/' + batch.map(item => item.payload.chunkSeq).join(','));
    }, undefined, (_error, event) => failed.push(event.payload.chunkSeq));

    const publish = (id: string, chunkSeq: number) => receive(JSON.stringify({
      schemaVersion: 1, target: { kind: 'room', id }, event: 'ai_chunk', payload: { chunkSeq },
    }));
    publish('a', 1);
    publish('a', 2);
    publish('a', 3);
    publish('b', 4);
    assert.deepEqual(delivered, ['b/4']);
    resume();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(delivered, ['b/4', 'a/1', 'a/2,3']);
    publish('a', 5);
    publish('a', 6);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(failed, [5]);
    assert.deepEqual(delivered, ['b/4', 'a/1', 'a/2,3', 'a/6']);
    await stop();
  });

  it('rejects unknown events, extra envelope fields, and oversized payloads', () => {
    assert.equal(decodeAssistantRunEventEnvelope(JSON.stringify({
      schemaVersion: 1,
      target: { kind: 'room', id: 'room-1' },
      event: 'internal_secret',
      payload: {},
    })), null);
    assert.equal(decodeAssistantRunEventEnvelope(JSON.stringify({
      schemaVersion: 1,
      target: { kind: 'room', id: 'room-1' },
      event: 'ai_chunk',
      payload: {},
      secret: 'not allowed',
    })), null);
    assert.equal(decodeAssistantRunEventEnvelope('x'.repeat(513 * 1024)), null);
  });
});
