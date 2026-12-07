import { z } from "zod";
import { processDispatch, type Database } from "./service.ts";

const envelope = z.object({
  scope: z.string().min(1).max(200),
  jobId: z.string().regex(/^JOB-\d+$/).max(80),
}).strict();

type QueueEvent = { Records: { messageId: string; body: string }[] };

type Publication = { scope: string; id: string; queue_generation: number };
type SendBatch = (entries: { Id: string; MessageBody: string }[]) => Promise<string[]>;

/** Publish after the purchase commits. A crash after send can repeat only its wake-up message. */
export async function publishDispatchBatch(db: Database, sendBatch: SendBatch) {
  const { results: jobs } = await db.prepare(
    "SELECT scope,id,queue_generation FROM outbox WHERE queue_published_at IS NULL AND status IN ('pending','leased') ORDER BY created_at,scope,id LIMIT 10"
  ).all<Publication>();
  if (!jobs.length) return { candidates: 0, published: 0, failed: 0 };
  const entries = jobs.map((job, index) => ({
    Id: String(index),
    MessageBody: JSON.stringify({ scope: job.scope, jobId: job.id }),
  }));
  const accepted = new Set(await sendBatch(entries));
  const acknowledged = jobs.filter((_, index) => accepted.has(String(index)));
  if (acknowledged.length) {
    // A concurrent manual requeue starts a new generation, which needs its own wake-up.
    await db.batch(acknowledged.map(job => db.prepare(
      "UPDATE outbox SET queue_published_at=CURRENT_TIMESTAMP WHERE scope=? AND id=? AND queue_generation=? AND queue_published_at IS NULL"
    ).bind(job.scope, job.id, job.queue_generation)));
  }
  return { candidates: jobs.length, published: acknowledged.length, failed: jobs.length - acknowledged.length };
}

/** A standard SQS queue can redeliver any record independently of its peers. */
export async function consumeDispatchBatch(db: Database, event: QueueEvent, nowMs?: number) {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const { messageId, body } of event.Records) {
    try {
      const { scope, jobId } = envelope.parse(JSON.parse(body));
      const result = await processDispatch(db, scope, { jobId, nowMs });
      if (result.acknowledged) continue;

      // Another worker may own the lease. Only a committed delivery can be dropped.
      const status = await db.prepare("SELECT status FROM outbox WHERE scope=? AND id=?")
        .bind(scope, jobId).first<string>("status");
      if (status === "delivered") continue;
    } catch {
      // AWS retries just this record, including transient database failures.
    }
    batchItemFailures.push({ itemIdentifier: messageId });
  }
  return { batchItemFailures };
}
