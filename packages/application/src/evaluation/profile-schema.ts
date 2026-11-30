export const evaluationProfileSchema = `
CREATE TABLE IF NOT EXISTS evaluation_profile (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES project(id),
  kind text NOT NULL CHECK (kind IN ('application', 'langfuse')),
  current_revision integer NOT NULL CHECK (current_revision > 0),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evaluation_profile_project_idx
  ON evaluation_profile(project_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS evaluation_profile_one_langfuse
  ON evaluation_profile(project_id) WHERE kind='langfuse' AND enabled;
CREATE TABLE IF NOT EXISTS evaluation_profile_revision (
  profile_id text NOT NULL REFERENCES evaluation_profile(id),
  revision integer NOT NULL CHECK (revision > 0),
  settings jsonb NOT NULL,
  credential jsonb,
  updated_by text NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  check_code text,
  PRIMARY KEY(profile_id, revision)
);
CREATE TABLE IF NOT EXISTS evaluation_external_binding (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES project(id),
  connection_id text NOT NULL REFERENCES evaluation_profile(id),
  connection_revision integer NOT NULL,
  remote_project_id text NOT NULL,
  dataset_id text NOT NULL,
  dataset_name text NOT NULL,
  target_id text NOT NULL REFERENCES evaluation_profile(id),
  answer_mapping text NOT NULL CHECK(answer_mapping IN ('native','answer-v1')),
  revision integer NOT NULL DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  trigger_secret jsonb,
  trigger_actor_id text REFERENCES app_user(id),
  trigger_epoch integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evaluation_external_binding_project
  ON evaluation_external_binding(project_id, created_at DESC);
`;

export const evaluationExternalInputMappingSchema = `
ALTER TABLE evaluation_external_binding ADD COLUMN IF NOT EXISTS input_mapping jsonb;
`;

export const evaluationExternalAnswerMappingSchema = `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'evaluation_external_binding'::regclass
      AND conname = 'evaluation_external_binding_answer_mapping_v2_check'
  ) THEN
    ALTER TABLE evaluation_external_binding
      DROP CONSTRAINT IF EXISTS evaluation_external_binding_answer_mapping_check,
      ADD CONSTRAINT evaluation_external_binding_answer_mapping_v2_check
        CHECK (answer_mapping IN ('native', 'answer-v1', 'auto-v1'));
  END IF;
END $$;
`;
