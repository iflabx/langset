export const evaluationRunSchema = `
CREATE TABLE IF NOT EXISTS evaluation_checklist_settings (
  version_id text PRIMARY KEY REFERENCES test_set_version(id) ON DELETE CASCADE,
  connection_id text NOT NULL REFERENCES evaluation_profile(id) ON DELETE CASCADE,
  connection_revision int NOT NULL CHECK (connection_revision > 0),
  revision int NOT NULL CHECK (revision > 0),
  checks jsonb NOT NULL CHECK (jsonb_typeof(checks) = 'array')
);
CREATE TABLE IF NOT EXISTS evaluation_run (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES project(id),
  test_set_id text NOT NULL,
  version_id text NOT NULL,
  source_hash text NOT NULL,
  version_name text NOT NULL,
  version_label text NOT NULL,
  application_id text NOT NULL REFERENCES evaluation_profile(id),
  application_revision int NOT NULL,
  application_name text NOT NULL,
  connection_id text NOT NULL REFERENCES evaluation_profile(id),
  connection_revision int NOT NULL,
  snapshot_id text NOT NULL REFERENCES evaluation_snapshot(id),
  job_id text NOT NULL UNIQUE REFERENCES job(id),
  parent_run_id text REFERENCES evaluation_run(id),
  request_key text NOT NULL,
  intent_hash text NOT NULL,
  actor_id text NOT NULL REFERENCES app_user(id),
  name text NOT NULL,
  run_name text NOT NULL UNIQUE,
  item_count int NOT NULL CHECK (item_count BETWEEN 1 AND 1000),
  timeout_seconds int NOT NULL CHECK (timeout_seconds BETWEEN 1 AND 120),
  concurrency int NOT NULL CHECK (concurrency BETWEEN 1 AND 2),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','stopping','completed','partial','failed','cancelled','interrupted')),
  report_job_id text REFERENCES job(id),
  error_code text,
  stop_requested_at timestamptz,
  started_at timestamptz,
  deadline timestamptz NOT NULL DEFAULT now() + interval '120 minutes',
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(project_id, request_key)
);
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_mode text NOT NULL DEFAULT 'none'
  CHECK (score_mode IN ('none','langfuse'));
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_error text;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_checklist jsonb;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_checked_at timestamptz;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_read_offset integer NOT NULL DEFAULT 0;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_read_page integer NOT NULL DEFAULT 1;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_refresh_key text;
ALTER TABLE evaluation_run ADD COLUMN IF NOT EXISTS score_refresh_until timestamptz;
CREATE INDEX IF NOT EXISTS evaluation_run_project_created ON evaluation_run(project_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS evaluation_run_target ON evaluation_run(application_id, id);
CREATE TABLE IF NOT EXISTS evaluation_run_item (
  run_id text NOT NULL REFERENCES evaluation_run(id),
  ordinal int NOT NULL,
  case_id text NOT NULL,
  case_revision_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','succeeded','failed','skipped','not_sent','unknown')),
  error_code text,
  send_started_at timestamptz,
  send_deadline timestamptz,
  conversation_id text,
  usage jsonb,
  answer_ref text,
  question text,
  trace_id text,
  observation_id text,
  link_status text NOT NULL DEFAULT 'pending'
    CHECK (link_status IN ('pending','missing','unknown','unverified','linked')),
  link_id text,
  remote_run_id text,
  trace_status text NOT NULL DEFAULT 'pending'
    CHECK (trace_status IN ('pending','unknown','verified')),
  PRIMARY KEY(run_id, ordinal)
);
CREATE INDEX IF NOT EXISTS evaluation_run_inflight ON evaluation_run_item(run_id, send_deadline) WHERE status IN ('sending','unknown');
CREATE TABLE IF NOT EXISTS evaluation_run_score (
  run_id text NOT NULL,
  id text NOT NULL,
  ordinal int NOT NULL,
  payload jsonb NOT NULL,
  remote_updated_at timestamptz NOT NULL,
  PRIMARY KEY(run_id,id),
  FOREIGN KEY(run_id,ordinal) REFERENCES evaluation_run_item(run_id,ordinal)
);
CREATE INDEX IF NOT EXISTS evaluation_run_score_item ON evaluation_run_score(run_id,ordinal);
CREATE TABLE IF NOT EXISTS evaluation_trace_report (
  run_id text NOT NULL REFERENCES evaluation_run(id),
  id text NOT NULL,
  status text NOT NULL CHECK (status IN ('unknown','missing','accepted')),
  content_type text NOT NULL,
  content_encoding text,
  body_ref text,
  PRIMARY KEY(run_id,id)
);
ALTER TABLE evaluation_run ALTER COLUMN test_set_id DROP NOT NULL;
ALTER TABLE evaluation_run ALTER COLUMN version_id DROP NOT NULL;
ALTER TABLE evaluation_run_item ADD COLUMN IF NOT EXISTS external_item jsonb;
ALTER TABLE evaluation_run_item ADD COLUMN IF NOT EXISTS checklist_applicable boolean;
`;

// Created after the assistant and selection schemas exist.
export const evaluationDraftEvidenceSchema = `
CREATE TABLE IF NOT EXISTS evaluation_draft_trial (
  run_id text NOT NULL,
  ordinal integer NOT NULL,
  session_id text NOT NULL UNIQUE REFERENCES assistant_runtime_session(id) ON DELETE CASCADE,
  PRIMARY KEY(run_id,ordinal),
  FOREIGN KEY(run_id,ordinal) REFERENCES evaluation_run_item(run_id,ordinal) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS evaluation_draft_evidence (
  run_id text NOT NULL,
  ordinal integer NOT NULL,
  confirmation_id text NOT NULL UNIQUE REFERENCES assistant_runtime_confirmation(id) ON DELETE CASCADE,
  operation_id text NOT NULL UNIQUE REFERENCES assistant_runtime_operation(id) ON DELETE CASCADE,
  preview_id text NOT NULL UNIQUE REFERENCES selection_preview(id) ON DELETE CASCADE,
  draft_id text NOT NULL REFERENCES collaborative_draft(id) ON DELETE CASCADE,
  control_draft_id text NOT NULL REFERENCES collaborative_draft(id) ON DELETE CASCADE,
  expected_ids jsonb NOT NULL,
  before jsonb NOT NULL,
  control_before jsonb NOT NULL,
  PRIMARY KEY(run_id,ordinal),
  FOREIGN KEY(run_id,ordinal) REFERENCES evaluation_draft_trial(run_id,ordinal) ON DELETE CASCADE
);
`;
