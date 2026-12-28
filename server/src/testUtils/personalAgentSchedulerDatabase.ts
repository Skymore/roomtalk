import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Logger } from '../logger';
import { createPostgresPool } from '../repositories/postgresPool';

// A scheduler tick claims ready work across all accounts. Give each test file
// its own schema so another file's scheduler cannot win a race under test.
export function personalAgentSchedulerTestUrl() {
  const url = process.env.ROOM_EVENT_TEST_DATABASE_URL;
  if (!url) return undefined;
  const scoped = new URL(url);
  if (!/(^|[_-])(test|e2e)([_-]|$)/i.test(scoped.pathname.slice(1))) {
    throw new Error('Personal agent scheduler tests require a test database');
  }

  const schema = 'pa_scheduler_' + randomUUID().replace(/-/g, '');
  const pool = createPostgresPool(url, new Logger('PersonalAgentSchedulerTest'));
  before(async () => { await pool.query(`CREATE SCHEMA ${schema}`); });
  after(async () => {
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await pool.end?.();
    }
  });
  scoped.searchParams.set('options', `-csearch_path=${schema}`);
  return scoped.toString();
}
