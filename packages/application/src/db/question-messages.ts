// A nullable publication contract keeps existing versions and their snapshots readable as written.
export const questionMessagesSchema = `
ALTER TABLE test_set_version ADD COLUMN IF NOT EXISTS question_format text
  CHECK (question_format IS NULL OR question_format='messages-v1');
ALTER TABLE collaborative_draft_record ADD COLUMN IF NOT EXISTS input jsonb;

CREATE OR REPLACE FUNCTION refresh_draft_message_input() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.input := COALESCE(NEW.chat_case->'input',
    jsonb_build_object('messages', jsonb_build_array(jsonb_build_object('role','user','content',NEW.question))));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS draft_message_input ON collaborative_draft_record;
CREATE TRIGGER draft_message_input BEFORE INSERT OR UPDATE OF question,chat_case,input
  ON collaborative_draft_record FOR EACH ROW EXECUTE FUNCTION refresh_draft_message_input();
`;
