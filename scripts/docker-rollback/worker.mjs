import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPostgresDatabase } from './src/server/postgres.ts';
import { ensureWorkspace, executeAction, handleReceipt, processDispatch, scopeFor, signReceipt } from './src/server/service.ts';
// A date in the future, whatever day this runs.
const NEEDED_BY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

// The runner creates a private database container with no ports or external network.
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/procuredesk_rollback');
const db = createPostgresDatabase(url.href);
const owner = 'container-rollback-v1';
const scope = await scopeFor(owner, 'atlas');
const query = (sql, ...args) => db.prepare(sql).bind(scope, ...args);
const log = event => writeSync(1, JSON.stringify(event) + '\n');

async function candidate() {
  await ensureWorkspace(db, owner, 'atlas');
  await db.batch([
    query('DELETE FROM requests WHERE scope=?'),
    query("UPDATE budgets SET limit_cents=10000,reserved_cents=0,spent_cents=0 WHERE scope=? AND id='eng'"),
  ]);
  const act = (action, actor, fields) => executeAction(db, owner, { action, actor, org: 'atlas', ...fields }, crypto.randomUUID());
  const { requestId } = await act('create', 'maya', { title: 'Replacement workshop tool', vendor: 'Test supplier',
    amountCents: 7000, department: 'Engineering', category: 'Equipment', neededBy: NEEDED_BY,
    description: 'Container rollback purchase fixture.' });
  await act('submit', 'maya', { requestId });
  const { orderId } = await act('approve', 'alex', { requestId });
  const jobId = await query('SELECT id FROM outbox WHERE scope=? AND order_id=?', orderId).first('id');
  const result = await processDispatch(db, scope, { jobId, crashAfterAccept: true });
  assert.equal(result.crashed, true);
  assert.equal(result.orderId, orderId);
  assert.equal(await query('SELECT COUNT(*) AS n FROM vendor_orders WHERE scope=?').first('n'), 1);
  assert.equal(await query('SELECT status FROM outbox WHERE scope=? AND id=?', jobId).first('status'), 'leased');
  log({ event: 'vendor_accepted_before_ack', orderId, jobId, reservedCents: await query(
    "SELECT reserved_cents FROM budgets WHERE scope=? AND id='eng'").first('reserved_cents') });
  // Remain at the committed failpoint until the runner kills the container from the host.
  await sleep(90000);
  throw new Error('Candidate timed out waiting for the external container kill');
}

async function previous() {
  const row = await query("SELECT id, order_id, lease_until, attempts FROM outbox WHERE scope=? AND status='leased'").first();
  assert.ok(row);
  assert.equal(row.attempts, 1);
  const waitMs = Math.max(0, row.lease_until - Date.now() + 1);
  assert.ok(waitMs <= 31000);
  log({ event: 'previous_worker_started', orderId: row.order_id, jobId: row.id, leaseWaitMs: waitMs });
  await sleep(waitMs);
  const replay = await processDispatch(db, scope);
  assert.equal(replay.processed, 1);
  assert.equal(replay.orderId, row.order_id);
  assert.equal(replay.jobId, row.id);
  const secret = await query('SELECT secret FROM workspaces WHERE scope=?').first('secret');
  const raw = JSON.stringify({ eventId: 'rollback-receipt', orderId: row.order_id, amountCents: 7000, currency: 'USD' });
  const timestamp = String(Math.floor(Date.now()/1000));
  const signature = await signReceipt(secret, raw, timestamp);
  const receive = () => handleReceipt(db, scope, raw, timestamp, signature);
  assert.equal((await receive()).duplicate, false);
  assert.equal((await receive()).duplicate, true);
  const count = table => query(`SELECT COUNT(*) AS n FROM ${table} WHERE scope=?`).first('n');
  const money = await query("SELECT limit_cents,reserved_cents,spent_cents FROM budgets WHERE scope=? AND id='eng'").first();
  const job = await query('SELECT attempts,status FROM outbox WHERE scope=? AND id=?', row.id).first();
  const settlement = { purchaseOrders: await count('purchase_orders'), vendorOrders: await count('vendor_orders'),
    receipts: await count('receipts'), reservedCents: money.reserved_cents, spentCents: money.spent_cents,
    availableCents: money.limit_cents - money.reserved_cents - money.spent_cents,
    attempts: job.attempts, dispatchStatus: job.status };
  assert.deepEqual(settlement, { purchaseOrders: 1, vendorOrders: 1, receipts: 1, reservedCents: 0, spentCents: 7000,
    availableCents: 3000, attempts: 2, dispatchStatus: 'delivered' });
  log({ event: 'purchase_reconciled', orderId: row.order_id, jobId: row.id, settlement });
}

try {
  if (process.argv[2] === 'candidate') await candidate();
  else if (process.argv[2] === 'previous') await previous();
  else throw new Error('Choose the candidate or previous worker');
} finally {
  await db.close();
}
