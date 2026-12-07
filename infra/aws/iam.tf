data "aws_caller_identity" "current" {}

resource "aws_iam_role" "functions" {
  for_each = local.functions
  name     = each.value.name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

locals {
  # Lambda's service needs these permissions for VPC networking. The function's code does not.
  eni_actions = [
    "ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets",
    "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"
  ]
}

resource "aws_iam_role_policy" "runtime" {
  for_each = local.functions
  name     = "runtime"
  role     = aws_iam_role.functions[each.key].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadWorkerLogin"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = each.value.secret_arn
      },
      {
        Sid      = "WriteWorkerLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.functions[each.key].arn}:*"
      },
      {
        Sid      = "LambdaServiceNetworking"
        Effect   = "Allow"
        Action   = local.eni_actions
        Resource = "*"
      },
      {
        Sid      = "DenyNetworkingFromFunctionCode"
        Effect   = "Deny"
        Action   = local.eni_actions
        Resource = "*"
        Condition = {
          ArnEquals = { "lambda:SourceFunctionArn" = "arn:aws:lambda:${var.region}:${data.aws_caller_identity.current.account_id}:function:${each.value.name}" }
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "queue" {
  for_each = local.functions
  name     = "dispatch-queue"
  role     = aws_iam_role.functions[each.key].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = each.key == "publisher" ? ["sqs:SendMessage"] : ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
      Resource = aws_sqs_queue.dispatch.arn
    }]
  })
}
