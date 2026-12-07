-- A queue message only wakes the durable outbox job. Preserve its publication
-- marker across worker retries, and allow a fresh send after an operator retry.
ALTER TABLE outbox
  ADD COLUMN queue_published_at timestamptz,
  ADD COLUMN queue_generation bigint NOT NULL DEFAULT 0;

CREATE INDEX outbox_waiting_for_publication ON outbox(created_at, scope, id)
WHERE queue_published_at IS NULL AND status IN ('pending', 'leased');

CREATE FUNCTION pd_outbox_requeue_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.queue_published_at := NULL;
  NEW.queue_generation := OLD.queue_generation + 1;
  RETURN NEW;
END $$;

CREATE TRIGGER outbox_requeue_publication BEFORE UPDATE OF status ON outbox
FOR EACH ROW WHEN (OLD.status IN ('failed', 'leased') AND NEW.status = 'pending' AND NEW.attempts = 0)
EXECUTE FUNCTION pd_outbox_requeue_publication();
