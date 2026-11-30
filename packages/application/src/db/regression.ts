// Review notes are kept outside business Metadata and evaluator inputs.
export const regressionSchema = `
ALTER TABLE collaborative_draft_record ADD COLUMN IF NOT EXISTS regression_creation_hash text;
ALTER TABLE collaborative_draft ADD COLUMN IF NOT EXISTS regression boolean NOT NULL DEFAULT false;
ALTER TABLE collaborative_draft_record ADD COLUMN IF NOT EXISTS regression jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS regression_draft_source ON collaborative_draft_record
  (draft_id,(regression->>'sourceKey')) WHERE NOT deleted AND regression->>'sourceKey' IS NOT NULL;
CREATE TABLE IF NOT EXISTS regression_version (
  version_id text PRIMARY KEY REFERENCES test_set_version(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS regression_version_case (
  version_id text NOT NULL REFERENCES regression_version(version_id) ON DELETE CASCADE,
  case_id text NOT NULL, review jsonb NOT NULL,
  PRIMARY KEY (version_id,case_id)
);
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS regression_checks jsonb;
CREATE TABLE IF NOT EXISTS regression_manual_verdict (
  run_id text NOT NULL REFERENCES evaluation_run(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, requirement text NOT NULL, verdict text NOT NULL CHECK(verdict IN ('passed','failed')),
  reason text NOT NULL, actor_id text NOT NULL REFERENCES app_user(id), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(run_id,ordinal,requirement)
);
CREATE TABLE IF NOT EXISTS regression_decision_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id text NOT NULL REFERENCES evaluation_run(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, requirement text NOT NULL, verdict text NOT NULL,
  reason text NOT NULL, actor_id text NOT NULL REFERENCES app_user(id), at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS regression_decision_event_run ON regression_decision_event(run_id,ordinal,requirement);
CREATE OR REPLACE FUNCTION log_regression_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.verdict,NEW.reason,NEW.actor_id) IS NOT DISTINCT FROM (OLD.verdict,OLD.reason,OLD.actor_id) THEN RETURN NEW; END IF;
    IF NOT EXISTS (SELECT FROM regression_decision_event WHERE run_id=OLD.run_id AND ordinal=OLD.ordinal AND requirement=OLD.requirement) THEN
      INSERT INTO regression_decision_event(run_id,ordinal,requirement,verdict,reason,actor_id,at)
        VALUES(OLD.run_id,OLD.ordinal,OLD.requirement,OLD.verdict,OLD.reason,OLD.actor_id,OLD.updated_at);
    END IF;
  END IF;
  INSERT INTO regression_decision_event(run_id,ordinal,requirement,verdict,reason,actor_id)
    VALUES(NEW.run_id,NEW.ordinal,NEW.requirement,NEW.verdict,NEW.reason,NEW.actor_id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS regression_decision_logged ON regression_manual_verdict;
CREATE TRIGGER regression_decision_logged AFTER INSERT OR UPDATE ON regression_manual_verdict
  FOR EACH ROW EXECUTE FUNCTION log_regression_decision();
CREATE OR REPLACE FUNCTION freeze_regression_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.regression OR NEW.status <> 'published' OR OLD.status = 'published' THEN RETURN NEW; END IF;
  INSERT INTO regression_version VALUES(NEW.published_version_id);
  INSERT INTO regression_version_case(version_id,case_id,review)
  SELECT NEW.published_version_id,at.case_id,r.regression FROM collaborative_draft_attribution at
    JOIN collaborative_draft_record r ON r.id=at.draft_row_id AND r.draft_id=NEW.id
    WHERE at.version_id=NEW.published_version_id AND NOT r.deleted AND r.regression IS NOT NULL;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS freeze_regression_version ON collaborative_draft;
CREATE TRIGGER freeze_regression_version AFTER UPDATE OF status ON collaborative_draft
  FOR EACH ROW WHEN (NEW.regression AND NEW.status='published') EXECUTE FUNCTION freeze_regression_version();
`;
