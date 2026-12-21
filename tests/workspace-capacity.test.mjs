import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createPostgresDatabase } from '../src/server/postgres.ts';
import { ensureWorkspace, executeAction, snapshot } from '../src/server/service.ts';

const url = process.env.POSTGRES_TEST_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
const db = createPostgresDatabase(url);
const schema = 'pd_capacity_' + randomUUID().replaceAll('-', '');
const target = new URL(url);
target.searchParams.set('options', '-csearch_path=' + schema);
const isolated = createPostgresDatabase(target.toString());

after(async () => {
  await isolated.close();
  await db.pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await db.close();
});

test('reads and ordinary actions never allocate private demo fixtures', async () => {
  await db.pool.query('CREATE SCHEMA ' + schema);
  for (const name of ['0001_initial.sql', '0002_outbox_publication.sql', '0003_demo_capacity.sql']) {
    await isolated.pool.query(await readFile(new URL('../postgres/' + name, import.meta.url), 'utf8'));
  }
  const owner = randomUUID();
  const source = 'a'.repeat(64);
  const reset = () => executeAction(isolated, owner, {action: 'reset', actor: 'admin'}, randomUUID(), source);
  await assert.rejects(snapshot(isolated, owner), {code: 'WORKSPACE_REQUIRED'});
  await assert.rejects(reset(), {code: 'WORKSPACE_REQUIRED'});
  assert.equal((await isolated.pool.query('SELECT * FROM workspaces')).rowCount, 0);
  const scope = await ensureWorkspace(isolated, owner, 'atlas', source);
  assert.equal((await snapshot(isolated, owner)).workspace.name, 'Atlas Studio');
  assert.equal(await ensureWorkspace(isolated, owner, 'atlas', source), scope);
  assert.equal((await isolated.pool.query('SELECT * FROM demo_admissions')).rowCount, 1);
  for (let i = 0; i < 3; i++) await reset();
  const before = await snapshot(isolated, owner);
  await assert.rejects(reset(), {code: 'DEMO_CAPACITY'});
  assert.deepEqual(await snapshot(isolated, owner), before);
  assert.equal((await isolated.pool.query('SELECT * FROM workspaces WHERE demo_expires_at > now()')).rowCount, 1);
  for (let i = 0; i < 4; i++) await ensureWorkspace(isolated, randomUUID(), 'atlas', source);
  await assert.rejects(ensureWorkspace(isolated, randomUUID(), 'atlas', source), {code: 'DEMO_CAPACITY'});
});
