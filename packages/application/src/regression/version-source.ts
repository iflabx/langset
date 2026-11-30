import { availableVersion } from "../evaluation/snapshot-source.js";
import { storedRecord } from "../../../domain/src/version/snapshot-record.js";
import {
  hash,
  invalid,
  manualScore,
  type Db,
  type SourceItem,
} from "./sources.js";
export async function publishedSource(
  db: Db,
  p: string,
  id: string,
  ordinals?: number[],
) {
  const v = (
    await db.query(
      `SELECT ts.id,ts.name,v.version_label FROM test_set ts JOIN test_set_version v ON v.test_set_id=ts.id
  WHERE ts.project_id=$1 AND v.id=$2 AND ${availableVersion}`,
      [p, id],
    )
  ).rows[0];
  if (!v) invalid("来源版本已不可读取。", 404);
  const records = await db.query(
    `SELECT vm.ordinal,vm.case_id,vm.case_revision_id,cr.input,cr.expected_output,cr.metadata,cr.origin_ref,cr.origin_kind,rc.review,rv.version_id AS regression_id
 FROM resolve_version_members($1) vm JOIN case_revision cr ON cr.id=vm.case_revision_id LEFT JOIN regression_version rv ON rv.version_id=$1 LEFT JOIN regression_version_case rc ON rc.version_id=$1 AND rc.case_id=vm.case_id WHERE ($2::int[] IS NULL OR vm.ordinal=ANY($2)) ORDER BY vm.ordinal`,
    [id, ordinals ?? null],
  );
  const items: SourceItem[] = records.rows.map((row) => {
    const record = storedRecord(row),
      task = hash([
        record.chat?.input.messages ?? [
          { role: "user", content: record.question },
        ],
        record.expectedOutput,
        record.chat?.metadata ?? record.metadata,
      ]);
    return {
      ordinal: Number(row.ordinal),
      caseId: String(row.case_id),
      origin: {
        testSetId: String(v.id),
        versionId: id,
        caseId: String(row.case_id),
        revisionId: String(row.case_revision_id),
        ordinal: Number(row.ordinal),
      },
      inheritedOrigin: row.review?.origin,
      sourceKey: String(
        row.review?.sourceKey ??
          (row.regression_id ? "regcase:" + row.case_id : row.case_revision_id),
      ),
      status: "published",
      record,
      task,
      scores: [manualScore],
      stamp: hash([id, row.case_revision_id, row.ordinal]),
    };
  });
  return {
    name: v.name + " · " + v.version_label,
    testSetId: String(v.id),
    versionId: id,
    items,
  };
}
