import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { createPostgresDatabase } from '../src/server/postgres.ts';
import { executeAction, ensureWorkspace, handleReceipt, processDispatch, signReceipt } from '../src/server/service.ts';
import { consumeDispatchBatch, publishDispatchBatch } from '../src/server/queue-dispatch.ts';
// A date in the future, whatever day this runs.
const NEEDED_BY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

// This command creates two disposable databases on a local PostgreSQL instance.
// Never accept the app's DATABASE_URL or dump an existing database.
const admin = new URL(process.env.RECOVERY_ADMIN_URL ?? 'postgres://postgres@127.0.0.1:5432/postgres');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(admin.hostname) &&
  ['postgres:', 'postgresql:'].includes(admin.protocol) && !admin.search && admin.pathname === '/postgres',
  'RECOVERY_ADMIN_URL must address the local postgres maintenance database');
const adminDb = new pg.Client({ connectionString: admin.href });
const created = [];
const handles = [];
const runId = randomUUID().replaceAll('-', '');
const temp = await mkdtemp(join(tmpdir(), 'procuredesk-drill-'));
const archive = join(temp, 'interrupted.dump');

async function createDatabase(suffix) {
  const name = 'procuredesk_drill_' + runId + '_' + suffix;
  await adminDb.query('CREATE DATABASE ' + name);
  created.push(name);
  const url = new URL(admin);
  url.pathname = '/' + name;
  const db = createPostgresDatabase(url.href);
  handles.push(db);
  return { name, url, db };
}

function run(command, args, env) {
  const child = spawnSync(command, args, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(command + ' failed: ' +
    String(child.stderr).replace(/postgres(?:ql)?:\/\/\S+/gi, '[connection]'));
}

function pgTool(name, command, args) {
  run(command, args, {
    PGHOST: admin.hostname.replace(/^\[|\]$/g, ''), PGPORT: admin.port || '5432',
    PGUSER: decodeURIComponent(admin.username || 'postgres'), PGPASSWORD: decodeURIComponent(admin.password),
    PGDATABASE: name,
  });
}

async function ledger(db, scope) {
  const budget = await db.prepare("SELECT limit_cents, reserved_cents, spent_cents FROM budgets WHERE scope=? AND id='eng'").bind(scope).first();
  const job = await db.prepare('SELECT status, attempts FROM outbox WHERE scope=?').bind(scope).first();
  const counts = {};
  for (const table of ['purchase_orders', 'vendor_orders', 'receipts']) {
    counts[table] = (await db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE scope=?').bind(scope).first()).n;
  }
  return { ...budget, ...counts, dispatch: job.status, attempts: job.attempts };
}

async function publishOne(db) {
  const Records = [];
  const result = await publishDispatchBatch(db, async entries => {
    for (const entry of entries) Records.push({ messageId: randomUUID(), body: entry.MessageBody });
    return entries.map(entry => entry.Id);
  });
  assert.deepEqual(result, { candidates: 1, published: 1, failed: 0 });
  return { Records };
}

async function drill() {
  const source = await createDatabase('source');
  run(process.execPath, ['scripts/migrate-postgres.mjs'], { DATABASE_URL_UNPOOLED: source.url.href });
  const owner = 'recovery-' + runId;
  const scope = await ensureWorkspace(source.db, owner, 'atlas');
  await source.db.batch([
    source.db.prepare('DELETE FROM requests WHERE scope=?').bind(scope),
    source.db.prepare("UPDATE budgets SET limit_cents=10000, reserved_cents=0, spent_cents=0 WHERE scope=? AND id='eng'").bind(scope),
  ]);
  const act = (action, actor, fields) => executeAction(source.db, owner, { action, actor, org: 'atlas', ...fields }, randomUUID());
  const requests = [];
  for (const title of ['Workshop supplies', 'Tool replacement']) {
    const { requestId } = await act('create', 'maya', { title, amountCents: 7000, vendor: 'Test supplier',
      department: 'Engineering', category: 'Equipment', neededBy: NEEDED_BY, description: 'Recovery drill purchase.' });
    await act('submit', 'maya', { requestId });
    requests.push(requestId);
  }
  const race = await Promise.allSettled(requests.map(requestId => act('approve', 'alex', { requestId })));
  const winners = race.filter(result => result.status === 'fulfilled');
  const losers = race.filter(result => result.status === 'rejected');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].reason.code, 'BUDGET_EXCEEDED');
  const { orderId } = winners[0].value;
  const event = await publishOne(source.db);
  const notification = JSON.parse(event.Records[0].body);
  const interruptedAt = Date.now();
  const interrupted = await processDispatch(source.db, scope, { jobId: notification.jobId, nowMs: interruptedAt, crashAfterAccept: true });
  assert.equal(interrupted.crashed, true);
  assert.equal(interrupted.orderId, orderId);
  assert.deepEqual(notification, { scope, jobId: interrupted.jobId });
  const checkpoint = await ledger(source.db, scope);
  assert.deepEqual(checkpoint, { limit_cents: 10000, reserved_cents: 7000, spent_cents: 0,
    purchase_orders: 1, vendor_orders: 1, receipts: 0, dispatch: 'leased', attempts: 1 });

  pgTool(source.name, 'pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', archive]);
  const restoreStart = performance.now();
  const restored = await createDatabase('restored');
  pgTool(restored.name, 'pg_restore', ['--single-transaction', '--no-owner', '--no-acl', '--dbname', restored.name, archive]);
  assert.deepEqual(await ledger(restored.db, scope), checkpoint);
  const restoreMs = Math.round(performance.now() - restoreStart);

  // The old queue is unavailable on the isolated target. Reconstruct its notification from the backup.
  const rearmed = await restored.db.prepare(
    "UPDATE outbox SET queue_published_at=NULL,queue_generation=queue_generation+1 WHERE scope=? AND status IN ('pending','leased') AND queue_published_at IS NOT NULL RETURNING id"
  ).bind(scope).all();
  assert.deepEqual(rearmed.results, [{ id: interrupted.jobId }]);
  const restoredEvent = await publishOne(restored.db);
  assert.deepEqual(JSON.parse(restoredEvent.Records[0].body), notification);
  assert.notEqual(restoredEvent.Records[0].messageId, event.Records[0].messageId);

  const replayAt = interrupted.leaseUntil + 1;
  const raw = JSON.stringify({ eventId: 'receipt-demo', orderId, amountCents: 7000, currency: 'USD' });
  const timestamp = String(Math.floor(replayAt / 1000));
  const workspace = await source.db.prepare('SELECT secret FROM workspaces WHERE scope=?').bind(scope).first();
  const signature = await signReceipt(workspace.secret, raw, timestamp);
  let settlement;
  for (const [target, replayEvent] of [[source, event], [restored, restoredEvent]]) {
    for (let delivery = 0; delivery < 2; delivery++) {
      assert.deepEqual(await consumeDispatchBatch(target.db, replayEvent, replayAt), { batchItemFailures: [] });
    }
    const receive = () => handleReceipt(target.db, scope, raw, timestamp, signature, replayAt);
    assert.equal((await receive()).duplicate, false);
    assert.equal((await receive()).duplicate, true);
    settlement = await ledger(target.db, scope);
    assert.deepEqual(settlement, { limit_cents: 10000, reserved_cents: 0, spent_cents: 7000,
      purchase_orders: 1, vendor_orders: 1, receipts: 1, dispatch: 'delivered', attempts: 2 });
  }
  return { checkedAt: new Date().toISOString(), postgresVersion: (await adminDb.query('SHOW server_version')).rows[0].server_version,
    fixture: { competingRequests: 2, approved: winners.length, declined: losers.length, declineReason: losers[0].reason.code },
    checkpoint, restore: { verified: true, milliseconds: restoreMs, regeneratedNotifications: restoredEvent.Records.length, matchesSourceAfterReplay: true }, settlement };
}

try {
  await adminDb.connect();
  const evidence = JSON.stringify(await drill(), null, 2) + '\n';
  if (process.argv[2]) await writeFile(process.argv[2], evidence);
  process.stdout.write(evidence);
} finally {
  try {
    await Promise.all(handles.map(db => db.close()));
    for (const name of created) await adminDb.query('DROP DATABASE ' + name);
  } finally {
    await adminDb.end();
    await rm(temp, { recursive: true, force: true });
  }
}
