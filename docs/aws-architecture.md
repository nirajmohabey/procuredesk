# ProcureDesk on AWS

**Proposed deployment.** The [Terraform configuration](../infra/aws/) models the purchasing app's dispatch infrastructure. The public app runs on Vercel with PostgreSQL. The release checks exercise the relay and consumer logic against local PostgreSQL, build the Lambda ZIP and test the infrastructure with a mocked Terraform provider. Running the checks requires no AWS credentials, card or trial.

```mermaid
flowchart LR
  A["Purchasing app · approve"] -->|"reserve + create PO + enqueue in one transaction"| DB[("Private RDS PostgreSQL")]
  T["EventBridge · every minute"] --> P["Lambda · outbox relay"]
  DB -->|"committed outbox rows"| P
  P -->|"scope + jobId"| Q["SQS standard queue"]
  Q --> W["Lambda · dispatch"]
  W -->|"lease, vendor acceptance, acknowledgement"| DB
  R["Signed receipt · app webhook"] -->|"settle once"| DB
  Q -->|"5 unsuccessful deliveries"| D["Dead-letter queue"]
  D --> C["CloudWatch alarms → SNS"]
  Q --> C
  P --> C
```

## From approval to settlement

1. Approval locks the department budget. The PostgreSQL transaction reserves the amount and inserts one purchase order and one outbox row. A rejected competing approval creates neither.
2. The scheduled relay reads up to ten committed outbox rows per minute. It sends their workspace and job identifiers to SQS and records successful sends. If the relay stops between send and record, the next poll may send the same identifier again. A publication generation prevents an older relay result from suppressing an operator's new retry.
3. The dispatch handler claims that exact outbox job with a 30-second lease. The vendor simulator stores one acceptance per workspace and purchase order. A replacement worker can acknowledge an earlier acceptance after its lease expires. The SQL fence rejects a stale worker's acknowledgement.
4. The standard queue allows repeated and out-of-order deliveries. Lambda reports failed records individually. The queue allows 180 seconds before retrying a 30-second function, then routes repeatedly failing messages to the dead-letter queue. The signed receipt handler moves reserved cents to spent once, even if the same receipt arrives twice. [Lambda and SQS](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html) · [Transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)

## Network, identity and operations

The proposed application and two Lambda functions share access to a private Multi-AZ PostgreSQL database. The database security group admits TCP 5432 from the two application-specific security groups. The Lambda security group allows outbound traffic to PostgreSQL and the HTTPS service endpoints. Private DNS routes Secrets Manager and SQS traffic inside the VPC. The current Vercel app continues to use its existing database.

The publisher role can send messages to the dispatch queue. The consumer role can receive and delete messages and read that queue's attributes. Each function can read its own login from Secrets Manager and write its own logs. Lambda requires broad EC2 interface permissions to attach to a VPC. A source-function condition explicitly denies those operations to application code. The application uses verified TLS with the RDS CA certificates supplied by Lambda. [Lambda VPC permissions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html) · [Lambda and RDS certificates](https://docs.aws.amazon.com/lambda/latest/dg/services-rds.html)

CloudWatch sends alarms to an operator-supplied SNS topic when the relay fails, the oldest queued job exceeds five minutes for two consecutive periods, or the dead-letter queue has a visible message. Inspect the scoped outbox status, attempts, lease and simulated vendor record before redriving. A job that exhausted its database attempt limit requires ProcureDesk's explicit requeue operation. RDS keeps seven days of automated backups and requires a final snapshot on retirement. The executable recovery drill uses a PostgreSQL dump and a new local database.

## Restore an interrupted purchase

Restore the backup into an isolated database with the relay and consumer paused. Reconcile the purchase, reservation, supplier acceptance and outbox status at the checkpoint. If the original queue is unavailable, rearm its outstanding notifications in the restored database. Bind `$1` to the verified workspace scope and review the returned job IDs.

```sql
UPDATE outbox
SET queue_published_at = NULL, queue_generation = queue_generation + 1
WHERE scope = $1 AND status IN ('pending', 'leased') AND queue_published_at IS NOT NULL
RETURNING id;
```

Point the relay and consumer at the restored database and its isolated queue. Resume the relay to regenerate notifications from the committed rows. The consumer can reclaim an interrupted job when its original lease expires. Reconcile the final receipt, purchase order and budget against the checkpoint. The Docker drill performs this procedure with a fresh queue notification and verifies that replaying the signed receipt leaves one settled purchase.

## Run the configuration checks

From the repository root with Terraform 1.12.2 installed, run the following commands. Initialization downloads the locked, signed AWS provider. All four tests use a mocked provider and plan only. [Terraform provider mocking](https://developer.hashicorp.com/terraform/language/tests/mocking)

```sh
terraform -chdir=infra/aws fmt -check -recursive
terraform -chdir=infra/aws init -backend=false -input=false -lockfile=readonly
terraform -chdir=infra/aws validate
terraform -chdir=infra/aws test
```

The tests check private database access and backups, bounded queue retries and alarm routing, the different publisher and consumer permissions, and rejection of a shared database secret. To build the worker ZIP after the root dependencies are installed, run `npm ci --prefix aws` and `npm --prefix aws run package`. The package contains both handlers.

## Deployment boundary

A hosted AWS rollout would require a VPC with DNS enabled and private subnets in at least two availability zones, an application running in that network, a confirmed SNS subscription, a versioned S3 copy of the ZIP, and two dedicated PostgreSQL logins in separate Secrets Manager secrets. Each secret contains a username and password and uses the AWS-managed key. The application must allow outbound PostgreSQL access to the ledger. The database owner must run the repository migrations and grant the relay permission to read eligible outbox rows and mark successful publication. The dispatch login needs the domain tables and locks used by the shared dispatch function. The RDS-managed master password belongs to provisioning.

AWS runtime behavior, failover, delivery latency and snapshot restoration require verification in a funded AWS environment. The portfolio release performs its recovery drill locally and uses the existing hosted app for public access.
