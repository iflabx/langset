import type { Database } from "../../../infrastructure/src/db/pool.js";
import { projectRolesByCapability } from "../security/project-access.js";
import {
  evaluationScoreStatus,
  isStoppedEvaluation,
  terminalRuns,
} from "./runs.js";

const projectAccess = `
  JOIN app_user actor ON actor.id=$1
  LEFT JOIN project_member pm ON pm.project_id=p.id AND pm.user_id=actor.id
`;

export async function evaluationProjects(db: Database, actor: string) {
  const { rows } = await db.query<{
    id: string;
    name: string;
    canWrite: boolean;
  }>(
    `SELECT p.id,p.name,(actor.role='admin' OR COALESCE(pm.role=ANY($3::text[]),false)) AS "canWrite"
      FROM project p ${projectAccess}
      WHERE actor.role='admin' OR pm.role=ANY($2::text[])
      ORDER BY p.name,p.id`,
    [actor, projectRolesByCapability.read, projectRolesByCapability.write],
  );
  return { projects: rows };
}

type RunSummary = {
  id: string;
  project_id: string;
  project_name: string;
  name: string;
  status: string;
  stop_requested_at: Date | null;
  error_code: string | null;
  version_id: string | null;
  version_name: string;
  version_label: string;
  application_name: string;
  item_count: number;
  finished: number;
  succeeded: number;
  scored: number;
  score_mode: string;
  score_error: string | null;
  author: string;
  created_at: Date;
};

export async function listEvaluationRuns(
  db: Database,
  actor: string,
  filter: {
    scope: "ordinary" | "all";
    projectId?: string;
    versionId?: string;
    search: string;
    state: string;
    offset: number;
  },
) {
  const {
    rows: [result],
  } = await db.query<{ total: number; page: RunSummary[] }>(
    `WITH matching AS MATERIALIZED (
       SELECT r.id,r.created_at
       FROM evaluation_run r JOIN project p ON p.id=r.project_id ${projectAccess}
       WHERE (actor.role='admin' OR pm.role=ANY($2::text[]))
         AND ($3::text IS NULL OR r.project_id=$3)
         AND ($8::text IS NULL OR r.version_id=$8)
         AND ($9::boolean OR NOT EXISTS (SELECT 1 FROM regression_version rv WHERE rv.version_id=r.version_id))
         AND ($4='' OR EXISTS (
           SELECT 1 FROM unnest(ARRAY[r.name,p.name,r.version_name,r.version_label,r.application_name]) term
           WHERE strpos(lower(term),lower($4))>0
         ))
         AND CASE $5
           WHEN 'active' THEN NOT r.status=ANY($6::text[])
           WHEN 'ended' THEN r.status=ANY($6::text[])
           WHEN 'attention' THEN r.status IN ('partial','failed','interrupted')
             OR r.score_error IS NOT NULL
             OR EXISTS (SELECT 1 FROM evaluation_run_item i WHERE i.run_id=r.id AND
               (i.status='unknown' OR (r.status=ANY($6::text[]) AND i.status='succeeded'
                 AND (i.link_status<>'linked' OR i.trace_status<>'verified'))))
           ELSE true
         END
     ), page AS (
       SELECT r.id,r.project_id,p.name AS project_name,r.name,r.status,r.stop_requested_at,r.error_code,r.version_id,r.version_name,r.version_label,
              r.application_name,r.item_count,r.score_mode,r.score_error,r.created_at,
              COALESCE(u.display_name,u.username) AS author,
              CASE WHEN r.version_id IS NULL AND r.status=ANY($6::text[]) AND totals.finished=0
                THEN r.item_count ELSE totals.finished END AS finished,
              totals.succeeded,totals.scored
       FROM (SELECT * FROM matching ORDER BY created_at DESC,id DESC LIMIT 10 OFFSET $7) m
       JOIN evaluation_run r ON r.id=m.id
       JOIN project p ON p.id=r.project_id JOIN app_user u ON u.id=r.actor_id
       CROSS JOIN LATERAL (
         SELECT count(*) FILTER (WHERE i.status NOT IN ('pending','sending'))::int AS finished,
                count(*) FILTER (WHERE i.status='succeeded')::int AS succeeded,
                count(*) FILTER (WHERE i.status='succeeded' AND EXISTS (
                  SELECT 1 FROM evaluation_run_score s WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal
                ))::int AS scored
         FROM evaluation_run_item i WHERE i.run_id=r.id
       ) totals
     )
     SELECT (SELECT count(*)::int FROM matching) AS total,
       COALESCE(jsonb_agg(to_jsonb(page) ORDER BY created_at DESC,id DESC),'[]') AS page FROM page`,
    [
      actor,
      projectRolesByCapability.read,
      filter.projectId ?? null,
      filter.search,
      filter.state,
      terminalRuns,
      filter.offset,
      filter.versionId ?? null,
      filter.scope === "all",
    ],
  );
  return {
    total: result.total,
    items: result.page.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      project: row.project_name,
      name: row.name,
      status: row.status,
      stopped: isStoppedEvaluation(row),
      source: { name: row.version_name, label: row.version_label,
        ...(row.version_id === null && { kind: "external" as const }) },
      target: row.application_name,
      count: row.item_count,
      finished: row.finished,
      scoring: evaluationScoreStatus(
        row.score_mode,
        row.score_error,
        row.succeeded,
        row.scored,
        row.status,
      ),
      scored: row.scored,
      eligible: row.succeeded,
      author: row.author,
      createdAt: row.created_at,
    })),
  };
}
