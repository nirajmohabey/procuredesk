-- Only newly opened browser demos expire. Existing data and recovery drill
-- fixtures stay outside automated cleanup until reviewed by the operator.
ALTER TABLE workspaces ADD COLUMN demo_expires_at timestamptz;
CREATE INDEX workspace_demo_expiry ON workspaces(demo_expires_at) WHERE demo_expires_at IS NOT NULL;
CREATE TABLE demo_admissions (
  source_digest text NOT NULL CHECK(length(source_digest)=64),
  session_id text NOT NULL,
  admitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX demo_admission_time ON demo_admissions(admitted_at);

CREATE FUNCTION pd_admit_workspace(source_key text, session_key text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  -- One transaction owns the permit and the fixture inserts together.
  IF NOT pg_try_advisory_xact_lock(742315982) THEN RAISE EXCEPTION 'DEMO_CAPACITY'; END IF;
  DELETE FROM demo_admissions WHERE admitted_at <= clock_timestamp() - interval '24 hours';
  IF (SELECT count(*) FROM demo_admissions) >= 60
     OR (SELECT count(*) FROM demo_admissions WHERE source_digest=source_key) >= 8
     OR (SELECT count(*) FROM demo_admissions WHERE session_id=session_key) >= 4
     OR (SELECT count(*) FROM workspaces WHERE demo_expires_at IS NOT NULL) >= 500 THEN
    RAISE EXCEPTION 'DEMO_CAPACITY';
  END IF;
  INSERT INTO demo_admissions(source_digest,session_id) VALUES(source_key,session_key);
END $$;

CREATE FUNCTION pd_limit_demo_growth() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.scope, 1));
  IF (SELECT count(*) FROM idempotency WHERE scope=NEW.scope) >= 500 THEN
    RAISE EXCEPTION 'WORKSPACE_FULL';
  END IF;
  RETURN NEW;
END $$;
-- Every successful action records one receipt in this same transaction.
CREATE TRIGGER demo_action_cap BEFORE INSERT ON idempotency
FOR EACH ROW EXECUTE FUNCTION pd_limit_demo_growth();
