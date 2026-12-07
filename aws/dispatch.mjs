import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { SendMessageBatchCommand, SQSClient } from "@aws-sdk/client-sqs";
import { createPostgresDatabase } from "../src/server/postgres.ts";
import { consumeDispatchBatch, publishDispatchBatch } from "../src/server/queue-dispatch.ts";

const secrets = new SecretsManagerClient({});
const sqs = new SQSClient({});

async function withDatabase(operation) {
  const { DB_HOST, DB_PORT, DB_NAME, DATABASE_SECRET_ARN } = process.env;
  if (!DB_HOST || !DB_PORT || !DB_NAME || !DATABASE_SECRET_ARN) {
    throw new Error("Missing worker database configuration");
  }
  const response = await secrets.send(new GetSecretValueCommand({ SecretId: DATABASE_SECRET_ARN }));
  const { username, password } = JSON.parse(response.SecretString ?? "{}");
  if (typeof username !== "string" || !username || typeof password !== "string" || !password) {
    throw new Error("Worker database credentials are incomplete");
  }
  const url = new URL("postgresql://placeholder");
  url.hostname = DB_HOST;
  url.port = DB_PORT;
  url.pathname = "/" + DB_NAME;
  url.username = encodeURIComponent(username);
  url.password = encodeURIComponent(password);
  const db = createPostgresDatabase(url.toString());
  try {
    return await operation(db);
  } finally {
    await db.close();
  }
}

export async function handler(event) {
  return withDatabase(db => consumeDispatchBatch(db, event));
}

export async function relay() {
  const QueueUrl = process.env.DISPATCH_QUEUE_URL;
  if (!QueueUrl) throw new Error("Missing DISPATCH_QUEUE_URL");
  return withDatabase(async db => {
    const result = await publishDispatchBatch(db, async Entries => {
      const response = await sqs.send(new SendMessageBatchCommand({ QueueUrl, Entries }));
      return (response.Successful ?? []).map(entry => entry.Id);
    });
    if (result.failed) throw new Error(`SQS rejected ${result.failed} of ${result.candidates} dispatch messages`);
    return result;
  });
}
