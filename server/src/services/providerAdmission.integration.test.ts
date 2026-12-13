import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import IORedis from 'ioredis';
import { RedisProviderAdmissionController } from './providerAdmission';

const redisUrl = process.env.BULLMQ_TEST_REDIS_URL;
const delay = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

describe('provider admission priority queue integration', { skip: !redisUrl }, () => {
  const keyPrefix = `roomtalk:provider-admission-test:${process.pid}:${Date.now()}`;
  let redis: IORedis;

  before(async () => {
    redis = new IORedis(redisUrl!, { maxRetriesPerRequest: 3 });
    await redis.ping();
  });

  after(async () => {
    const keys = await redis.keys(`${keyPrefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('lets a later higher-priority waiter overtake an earlier lower-priority waiter', async () => {
    const controller = new RedisProviderAdmissionController(
      redis,
      { openai: { maxConcurrent: 1 } },
      undefined,
      10_000,
      keyPrefix,
    );
    const active = await controller.acquire('openai', { priority: 100 });
    const acquired: string[] = [];
    const lowPromise = controller.acquire('openai', { priority: 80 }).then(lease => {
      acquired.push('low');
      return lease;
    });
    await delay(50);
    const highPromise = controller.acquire('openai', { priority: 1 }).then(lease => {
      acquired.push('high');
      return lease;
    });
    await delay(50);

    await active.release();
    const highLease = await highPromise;
    assert.deepEqual(acquired, ['high']);
    await highLease.release();

    const lowLease = await lowPromise;
    assert.deepEqual(acquired, ['high', 'low']);
    await lowLease.release();
  });

  it('does not let a late release free the replacement lease for the same run', async () => {
    const controller = new RedisProviderAdmissionController(
      redis, { deepseek: { maxConcurrent: 1 } }, undefined, 10_000, keyPrefix,
    );
    const requestId = 'assistant-run:reclaimed';
    const first = await controller.tryAcquire('deepseek', { requestId });
    assert.ok(first.lease);
    // Expire this slot without waiting for the worker's renewal timer.
    const key = `${keyPrefix}:deepseek:concurrency`;
    const [member] = await redis.zrange(key, 0, 0);
    await redis.zadd(key, 0, member);
    const replacement = await controller.tryAcquire('deepseek', { requestId });
    assert.ok(replacement.lease);
    await first.lease.release();
    const other = await controller.tryAcquire('deepseek', { requestId: 'other' });
    await replacement.lease.release();
    await other.lease?.release();
    assert.equal(other.lease, undefined);
  });

  it('counts admitted retries of the same run against the request rate', async () => {
    const controller = new RedisProviderAdmissionController(
      redis, { openrouter: { requestsPerSecond: 2 } }, undefined, 10_000, keyPrefix,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const { lease } = await controller.tryAcquire('openrouter', { requestId: 'assistant-run:retry' });
      assert.ok(lease);
      await lease.release();
    }
    const other = await controller.tryAcquire('openrouter', { requestId: 'other' });
    await other.lease?.release();
    assert.equal(other.lease, undefined);
  });

  it('keeps yielded waiters registered while workers retry without holding a processor slot', async () => {
    const controller = new RedisProviderAdmissionController(
      redis,
      { anthropic: { maxConcurrent: 1 } },
      undefined,
      10_000,
      keyPrefix,
    );
    const active = await controller.acquire('anthropic', { priority: 100 });

    const low = await controller.tryAcquire('anthropic', {
      requestId: 'ordinary-low',
      priority: 80,
    });
    const high = await controller.tryAcquire('anthropic', {
      requestId: 'ordinary-high',
      priority: 1,
    });
    assert.equal(low.lease, undefined);
    assert.equal(high.lease, undefined);

    await active.release();
    const lowRetry = await controller.tryAcquire('anthropic', {
      requestId: 'ordinary-low',
      priority: 80,
    });
    assert.equal(lowRetry.lease, undefined);

    const highRetry = await controller.tryAcquire('anthropic', {
      requestId: 'ordinary-high',
      priority: 1,
    });
    assert.ok(highRetry.lease);
    await highRetry.lease.release();

    const lowFinal = await controller.tryAcquire('anthropic', {
      requestId: 'ordinary-low',
      priority: 80,
    });
    assert.ok(lowFinal.lease);
    await lowFinal.lease.release();
  });
});
