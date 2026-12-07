locals {
  functions = {
    worker = {
      name       = "procuredesk-dispatch"
      handler    = "aws/dispatch.handler"
      secret_arn = var.worker_secret_arn
    }
    publisher = {
      name       = "procuredesk-outbox-relay"
      handler    = "aws/dispatch.relay"
      secret_arn = var.publisher_secret_arn
    }
  }
}

resource "aws_sqs_queue" "dead_letters" {
  name                      = "procuredesk-dispatch-dead"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "dispatch" {
  name                       = "procuredesk-dispatch"
  visibility_timeout_seconds = 180
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead_letters.arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "dead_letters" {
  queue_url = aws_sqs_queue.dead_letters.url
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.dispatch.arn]
  })
}

resource "aws_cloudwatch_log_group" "functions" {
  for_each          = local.functions
  name              = "/aws/lambda/${each.value.name}"
  retention_in_days = 14
}

resource "aws_lambda_function" "dispatch" {
  for_each                       = local.functions
  function_name                  = each.value.name
  role                           = aws_iam_role.functions[each.key].arn
  handler                        = each.value.handler
  runtime                        = "nodejs24.x"
  s3_bucket                      = var.worker_zip.bucket
  s3_key                         = var.worker_zip.key
  s3_object_version              = var.worker_zip.version
  publish                        = true
  timeout                        = 30
  memory_size                    = 256
  reserved_concurrent_executions = each.key == "publisher" ? 1 : 4

  vpc_config {
    subnet_ids         = var.private_subnet_ids
    security_group_ids = [aws_security_group.worker.id]
  }
  environment {
    variables = merge({
      DATABASE_SECRET_ARN = each.value.secret_arn
      DB_HOST             = aws_db_instance.ledger.address
      DB_PORT             = "5432"
      DB_NAME             = aws_db_instance.ledger.db_name
      NODE_EXTRA_CA_CERTS = "/var/runtime/ca-cert.pem"
    }, each.key == "publisher" ? { DISPATCH_QUEUE_URL = aws_sqs_queue.dispatch.url } : {})
  }
  depends_on = [aws_iam_role_policy.runtime, aws_iam_role_policy.queue, aws_cloudwatch_log_group.functions]
}

resource "aws_lambda_alias" "live" {
  for_each         = local.functions
  name             = "live"
  function_name    = aws_lambda_function.dispatch[each.key].function_name
  function_version = aws_lambda_function.dispatch[each.key].version
}

resource "aws_lambda_event_source_mapping" "dispatch" {
  event_source_arn        = aws_sqs_queue.dispatch.arn
  function_name           = aws_lambda_alias.live["worker"].arn
  batch_size              = 5
  function_response_types = ["ReportBatchItemFailures"]
  scaling_config {
    maximum_concurrency = 2
  }
}

resource "aws_cloudwatch_event_rule" "relay" {
  name                = "procuredesk-poll-outbox"
  schedule_expression = "rate(1 minute)"
}

resource "aws_lambda_permission" "relay" {
  statement_id   = "AllowOutboxSchedule"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.dispatch["publisher"].function_name
  qualifier      = aws_lambda_alias.live["publisher"].name
  principal      = "events.amazonaws.com"
  source_arn     = aws_cloudwatch_event_rule.relay.arn
  source_account = data.aws_caller_identity.current.account_id
}

resource "aws_cloudwatch_event_target" "relay" {
  rule       = aws_cloudwatch_event_rule.relay.name
  arn        = aws_lambda_alias.live["publisher"].arn
  depends_on = [aws_lambda_permission.relay]
}

resource "aws_cloudwatch_metric_alarm" "relay_errors" {
  alarm_name          = "procuredesk-outbox-relay-errors"
  alarm_description   = "The relay failed before it could finish handing committed outbox keys to SQS."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.dispatch["publisher"].function_name }
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Sum"
  threshold           = 1
  period              = 60
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "dead_letters" {
  alarm_name          = "procuredesk-dispatch-dead-letters"
  alarm_description   = "Inspect failed outbox keys before redriving the queue."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dead_letters.name }
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Maximum"
  threshold           = 1
  period              = 60
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "queue_age" {
  alarm_name          = "procuredesk-dispatch-queue-age"
  alarm_description   = "Check consumer availability and database connectivity."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = aws_sqs_queue.dispatch.name }
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Maximum"
  threshold           = 300
  period              = 60
  evaluation_periods  = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
}

output "dispatch_queue_url" {
  description = "Destination for committed outbox identifiers."
  value       = aws_sqs_queue.dispatch.url
}
