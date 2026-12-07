mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/example" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/example" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { version = "1" }
  }
  mock_resource "aws_security_group" {
    defaults = { id = "sg-0123456789abcdef1" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:us-east-1:123456789012:rule/procuredesk-poll-outbox" }
  }
}

override_resource {
  target          = aws_lambda_alias.live["worker"]
  override_during = plan
  values          = { arn = "arn:aws:lambda:us-east-1:123456789012:function:procuredesk-dispatch:live" }
}

override_resource {
  target          = aws_lambda_alias.live["publisher"]
  override_during = plan
  values          = { arn = "arn:aws:lambda:us-east-1:123456789012:function:procuredesk-outbox-relay:live" }
}

override_resource {
  target          = aws_sqs_queue.dispatch
  override_during = plan
  values = {
    arn = "arn:aws:sqs:us-east-1:123456789012:procuredesk-dispatch"
    url = "https://sqs.us-east-1.amazonaws.com/123456789012/procuredesk-dispatch"
  }
}

override_resource {
  target          = aws_sqs_queue.dead_letters
  override_during = plan
  values = {
    arn = "arn:aws:sqs:us-east-1:123456789012:procuredesk-dispatch-dead"
    url = "https://sqs.us-east-1.amazonaws.com/123456789012/procuredesk-dispatch-dead"
  }
}

variables {
  vpc_id                = "vpc-0123456789abcdef0"
  private_subnet_ids    = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"]
  app_security_group_id = "sg-0123456789abcdef0"
  worker_secret_arn     = "arn:aws:secretsmanager:us-east-1:123456789012:secret:worker-123456"
  publisher_secret_arn  = "arn:aws:secretsmanager:us-east-1:123456789012:secret:publisher-123456"
  alarm_topic_arn       = "arn:aws:sns:us-east-1:123456789012:procuredesk-alarms"
  worker_zip = {
    bucket  = "procuredesk-artifacts-example"
    key     = "dispatch.zip"
    version = "fixture-immutable-version"
  }
}

run "database_and_private_network" {
  command = plan
  assert {
    condition = (
      aws_db_instance.ledger.engine == "postgres" && !aws_db_instance.ledger.publicly_accessible &&
      aws_db_instance.ledger.storage_encrypted && aws_db_instance.ledger.multi_az &&
      aws_db_instance.ledger.backup_retention_period >= 7 && aws_db_instance.ledger.deletion_protection &&
      !aws_db_instance.ledger.skip_final_snapshot && aws_db_instance.ledger.manage_master_user_password
    )
    error_message = "The ledger must remain private, encrypted, backed up and protected against deletion."
  }
  assert {
    condition = (
      alltrue([for r in aws_vpc_security_group_ingress_rule.database :
        r.from_port == 5432 && r.to_port == 5432 && r.cidr_ipv4 == null && r.cidr_ipv6 == null
      ]) && aws_vpc_security_group_ingress_rule.database["app"].referenced_security_group_id == var.app_security_group_id &&
      aws_vpc_security_group_ingress_rule.database["worker"].referenced_security_group_id == aws_security_group.worker.id &&
      alltrue([for e in aws_vpc_endpoint.services : e.private_dns_enabled && e.subnet_ids == var.private_subnet_ids])
    )
    error_message = "Database access must come through client security groups and private service endpoints."
  }
}

run "bounded_redelivery_and_alerting" {
  command = plan
  assert {
    condition = (
      aws_sqs_queue.dispatch.visibility_timeout_seconds >= 6 * aws_lambda_function.dispatch["worker"].timeout &&
      jsondecode(aws_sqs_queue.dispatch.redrive_policy).deadLetterTargetArn == aws_sqs_queue.dead_letters.arn &&
      jsondecode(aws_sqs_queue.dispatch.redrive_policy).maxReceiveCount == 5 &&
      aws_sqs_queue.dead_letters.message_retention_seconds > aws_sqs_queue.dispatch.message_retention_seconds &&
      aws_sqs_queue.dispatch.sqs_managed_sse_enabled && aws_sqs_queue.dead_letters.sqs_managed_sse_enabled &&
      contains(aws_lambda_event_source_mapping.dispatch.function_response_types, "ReportBatchItemFailures") &&
      aws_lambda_event_source_mapping.dispatch.scaling_config[0].maximum_concurrency <= aws_lambda_function.dispatch["worker"].reserved_concurrent_executions
    )
    error_message = "Queue retries must be bounded, use partial batch failures and terminate in the longer-lived encrypted DLQ."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.dead_letters.dimensions["QueueName"] == aws_sqs_queue.dead_letters.name &&
      aws_cloudwatch_metric_alarm.queue_age.dimensions["QueueName"] == aws_sqs_queue.dispatch.name &&
      aws_cloudwatch_metric_alarm.relay_errors.dimensions["FunctionName"] == aws_lambda_function.dispatch["publisher"].function_name &&
      alltrue([for alarm in [aws_cloudwatch_metric_alarm.dead_letters, aws_cloudwatch_metric_alarm.queue_age, aws_cloudwatch_metric_alarm.relay_errors] :
        contains(alarm.alarm_actions, var.alarm_topic_arn)
      ])
    )
    error_message = "Notify the provided operations topic for dead letters, old jobs and relay failures."
  }
}

run "publisher_and_consumer_permissions" {
  command = plan
  assert {
    condition = (
      toset(jsondecode(aws_iam_role_policy.queue["worker"].policy).Statement[0].Action) == toset(["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]) &&
      toset(jsondecode(aws_iam_role_policy.queue["publisher"].policy).Statement[0].Action) == toset(["sqs:SendMessage"]) &&
      alltrue([for policy in aws_iam_role_policy.queue : jsondecode(policy.policy).Statement[0].Resource == aws_sqs_queue.dispatch.arn]) &&
      alltrue([for key, policy in aws_iam_role_policy.runtime : length([
        for s in jsondecode(policy.policy).Statement : s if s.Sid == "ReadWorkerLogin" && s.Resource == local.functions[key].secret_arn
      ]) == 1])
    )
    error_message = "Each role needs access to its own login and its own actions on the dispatch queue."
  }
  assert {
    condition = (
      aws_lambda_function.dispatch["publisher"].handler == "aws/dispatch.relay" &&
      aws_lambda_function.dispatch["worker"].handler == "aws/dispatch.handler" &&
      aws_lambda_function.dispatch["publisher"].reserved_concurrent_executions == 1 &&
      aws_lambda_function.dispatch["publisher"].environment[0].variables["DISPATCH_QUEUE_URL"] == aws_sqs_queue.dispatch.url &&
      aws_cloudwatch_event_rule.relay.schedule_expression == "rate(1 minute)" &&
      aws_cloudwatch_event_target.relay.arn == aws_lambda_alias.live["publisher"].arn &&
      aws_lambda_event_source_mapping.dispatch.function_name == aws_lambda_alias.live["worker"].arn
    )
    error_message = "Route the outbox schedule and queue records to their respective published handlers."
  }
}

run "reject_shared_database_login" {
  command = plan
  variables {
    publisher_secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:worker-123456"
  }
  expect_failures = [var.publisher_secret_arn]
}
