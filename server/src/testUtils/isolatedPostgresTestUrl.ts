import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Logger } from '../logger';
import { createPostgresPool } from '../repositories/postgresPool';

// Tests run in parallel. Database-wide schedulers and resetAllDataForTests
// must see only the tables created by their own test file.
export function isolatedPostgresTestUrl() {
  const value = process.env.ROOM_EVENT_TEST_DATABASE_URL;
  if (!value) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('ROOM_EVENT_TEST_DATABASE_URL must be a valid PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('ROOM_EVENT_TEST_DATABASE_URL must use postgres:// or postgresql://.');
  }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!/(^|[_-])(test|e2e)([_-]|$)/i.test(databaseName)) {
    throw new Error(
      `Refusing PostgreSQL integration tests against database "${databaseName || '(missing)'}"; its name must contain a separated test/e2e token.`,
    );
  }

  const schema = 'roomtalk_test_' + randomUUID().replace(/-/g, '');
  const pool = createPostgresPool(value, new Logger('IsolatedPostgresTest'));
  before(async () => { await pool.query(`CREATE SCHEMA ${schema}`); });
  after(async () => {
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await pool.end?.();
    }
  });
  parsed.searchParams.set('options', `-csearch_path=${schema}`);
  return parsed.toString();
}
