/** Old revisions are the history of the original instance-wide connection. */
export const modelCatalogSchema = `
ALTER TABLE model_connection ADD COLUMN IF NOT EXISTS connection_id text NOT NULL DEFAULT 'legacy';
ALTER TABLE model_connection ADD COLUMN IF NOT EXISTS catalog_generation integer;
CREATE INDEX IF NOT EXISTS model_connection_generation_idx
  ON model_connection(connection_id, (COALESCE(catalog_generation,revision)) DESC);
CREATE OR REPLACE VIEW current_model_choice AS
  SELECT c.* FROM model_connection c JOIN
    (SELECT connection_id, MAX(COALESCE(catalog_generation,revision)) AS generation
       FROM model_connection GROUP BY connection_id) head
    ON c.connection_id=head.connection_id AND COALESCE(c.catalog_generation,c.revision)=head.generation;
CREATE TABLE IF NOT EXISTS model_usage_default (
  purpose text PRIMARY KEY CHECK(purpose IN ('assistant','processing')),
  revision integer NOT NULL REFERENCES model_connection(revision) ON DELETE CASCADE
);
`;
