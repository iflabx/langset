export const evaluationSnapshotSchema = `
CREATE TABLE IF NOT EXISTS evaluation_snapshot (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES project(id),
  test_set_id text NOT NULL,
  version_id text NOT NULL,
  source_hash text NOT NULL,
  connection_id text NOT NULL REFERENCES evaluation_profile(id),
  endpoint text NOT NULL,
  remote_project_id text NOT NULL,
  mapping jsonb NOT NULL,
  mapping_version text NOT NULL,
  mapping_hash text NOT NULL,
  generation integer NOT NULL DEFAULT 1,
  item_count integer NOT NULL CHECK (item_count > 0),
  job_id text NOT NULL UNIQUE REFERENCES job(id),
  dataset_id text,
  dataset_attempted_at timestamptz,
  manifest_ready boolean NOT NULL DEFAULT false,
  completed_at timestamptz,
  failure_ordinal integer,
  failure_field text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(project_id, version_id, connection_id, endpoint, remote_project_id, mapping_hash, generation)
);
CREATE INDEX IF NOT EXISTS evaluation_snapshot_version_idx
  ON evaluation_snapshot(project_id, version_id, created_at DESC);
CREATE TABLE IF NOT EXISTS evaluation_snapshot_item (
  snapshot_id text NOT NULL REFERENCES evaluation_snapshot(id),
  ordinal integer NOT NULL,
  case_id text NOT NULL,
  case_revision_id text NOT NULL,
  remote_item_id text NOT NULL UNIQUE,
  payload_hash text NOT NULL,
  payload_bytes integer NOT NULL CHECK (payload_bytes > 0),
  attempted_at timestamptz,
  verified_at timestamptz,
  PRIMARY KEY(snapshot_id, ordinal),
  UNIQUE(snapshot_id, case_id)
);
ALTER TABLE evaluation_snapshot ALTER COLUMN test_set_id DROP NOT NULL;
ALTER TABLE evaluation_snapshot ALTER COLUMN version_id DROP NOT NULL;
ALTER TABLE evaluation_snapshot ADD COLUMN IF NOT EXISTS external_binding_id text;
ALTER TABLE evaluation_snapshot ADD COLUMN IF NOT EXISTS external_binding_revision integer;
ALTER TABLE evaluation_snapshot ADD COLUMN IF NOT EXISTS external_error jsonb;
ALTER TABLE evaluation_snapshot ADD COLUMN IF NOT EXISTS external_dataset_version text;
`;
