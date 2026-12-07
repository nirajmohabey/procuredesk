resource "aws_security_group" "worker" {
  name   = "procuredesk-dispatch"
  vpc_id = var.vpc_id
}

resource "aws_security_group" "database" {
  name   = "procuredesk-postgres"
  vpc_id = var.vpc_id
}

resource "aws_security_group" "services" {
  name   = "procuredesk-service-endpoints"
  vpc_id = var.vpc_id
}

locals {
  clients = {
    worker = aws_security_group.worker.id
    app    = var.app_security_group_id
  }
}

resource "aws_vpc_security_group_ingress_rule" "database" {
  for_each                     = local.clients
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "services" {
  security_group_id            = aws_security_group.services.id
  referenced_security_group_id = aws_security_group.worker.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

resource "aws_vpc_security_group_egress_rule" "worker_database" {
  security_group_id            = aws_security_group.worker.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_egress_rule" "worker_services" {
  security_group_id            = aws_security_group.worker.id
  referenced_security_group_id = aws_security_group.services.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

resource "aws_vpc_endpoint" "services" {
  for_each            = toset(["secretsmanager", "sqs"])
  vpc_id              = var.vpc_id
  subnet_ids          = var.private_subnet_ids
  security_group_ids  = [aws_security_group.services.id]
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  service_name        = "com.amazonaws.${var.region}.${each.key}"
}

resource "aws_db_subnet_group" "database" {
  name       = "procuredesk-postgres"
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "ledger" {
  identifier                  = "procuredesk-ledger"
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = "db.t4g.micro"
  allocated_storage           = 20
  storage_type                = "gp3"
  storage_encrypted           = true
  db_name                     = "procuredesk"
  username                    = "provisioner"
  manage_master_user_password = true
  db_subnet_group_name        = aws_db_subnet_group.database.name
  vpc_security_group_ids      = [aws_security_group.database.id]
  publicly_accessible         = false
  multi_az                    = true
  backup_retention_period     = 7
  deletion_protection         = true
  skip_final_snapshot         = false
  final_snapshot_identifier   = "procuredesk-ledger-final"
}
