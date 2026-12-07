variable "region" {
  type    = string
  default = "us-east-1"
}

variable "vpc_id" {
  description = "VPC with DNS support and DNS hostnames enabled."
  type        = string
}

variable "private_subnet_ids" {
  description = "Private subnets in separate availability zones, one subnet per zone."
  type        = set(string)
  validation {
    condition     = length(var.private_subnet_ids) >= 2
    error_message = "Supply private subnets spanning at least two availability zones."
  }
}

variable "app_security_group_id" {
  description = "Security group of the proposed private purchasing application."
  type        = string
}

variable "worker_secret_arn" {
  description = "Secrets Manager ARN of a dedicated dispatch database login, encrypted with the AWS-managed key."
  type        = string
}

variable "publisher_secret_arn" {
  description = "Secrets Manager ARN of the outbox relay's dedicated database login, encrypted with the AWS-managed key."
  type        = string
  validation {
    condition     = var.publisher_secret_arn != var.worker_secret_arn
    error_message = "Use a separate database login for the relay and the dispatch worker."
  }
}

variable "worker_zip" {
  description = "Versioned S3 object containing the tested Node.js worker ZIP in the Lambda region."
  type = object({
    bucket  = string
    key     = string
    version = string
  })
  validation {
    condition     = !contains(["", "null"], trimspace(var.worker_zip.version))
    error_message = "Supply the immutable S3 version ID of the ZIP."
  }
}

variable "alarm_topic_arn" {
  description = "SNS topic with a confirmed operator subscription in this region."
  type        = string
}
