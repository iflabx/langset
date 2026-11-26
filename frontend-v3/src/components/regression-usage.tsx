import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { regPath, purposeLabel, resultLabel, type Purpose } from "@/services/regression";
import { request } from "@/services/workspace";
import { Button } from "./ui/button";

type Destination = {
  sourceOrdinal: number;
  sourceVersionId: string;
  sourceRunId?: string;
  testSetId: string | null;
  versionId: string | null;
  draftId: string | null;
  recordId: string;
  ordinal: number;
  requirementKey: string;
  name: string;
  purpose: Purpose;
  latestRunId: string | null;
  latestOrdinal?: number;
  latestResult?: string | null;
  versionLabel?: string | null;
  isCurrentVersion?: boolean;
};
export function RegressionUsage({
  project,
  actor,
  versionId,
  runId,
  baseId,
  ordinal,
  compact = false,
}: {
  project: string;
  actor: string;
  versionId?: string | undefined;
  runId?: string | undefined;
  baseId?: string | undefined;
  ordinal?: number | undefined;
  compact?: boolean;
}) {
  const params = new URLSearchParams();
  if (versionId) params.set("versionId", versionId);
  if (runId) params.set("runId", runId);
  if (baseId) params.set("baseId", baseId);
  const result = useQuery({
    queryKey: ["reg-usage", project, actor, params.toString()],
    queryFn: ({ signal }) =>
      request<{ items: Destination[] }>(regPath(project) + "/usage?" + params, { signal }),
    enabled: Boolean(versionId || runId) && Boolean(actor),
    retry: false,
  });
  if (result.isError)
    return compact ? null : (
      <Button variant="outline" size="sm" onClick={() => void result.refetch()}>
        使用去向读取失败，重试
      </Button>
    );
  const entries = (result.data?.items ?? []).filter(
    (x) => ordinal === undefined || x.sourceOrdinal === ordinal,
  );
  if (!entries.length) return null;
  const collections = new Map<string, Destination[]>();
  for (const entry of entries) {
    const key = entry.testSetId ?? entry.draftId ?? entry.recordId;
    const group = collections.get(key) ?? [];
    group.push(entry);
    collections.set(key, group);
  }
  return (
    <details
      className={compact ? "my-1 text-xs" : "mb-4 rounded-md border bg-card px-4 py-3 text-sm"}
    >
      <summary className="w-fit cursor-pointer font-medium text-primary">
        {compact ? "已加入回归" : "使用去向"} · {collections.size} 个回归集
      </summary>
      <div className="mt-2 grid gap-3">
        {[...collections].map(([key, group]) => (
          <div key={key}>
            <strong className="font-medium">{group[0]!.name}</strong>
            <ul className="mt-1 space-y-1">
              {group.map((e) => (
                <li
                  key={[e.sourceOrdinal, e.versionId, e.draftId, e.recordId, e.requirementKey].join(
                    ":",
                  )}
                  className="flex flex-wrap items-baseline gap-x-3 text-xs"
                >
                  <span className="text-muted-foreground">
                    原题 {e.sourceOrdinal} · {purposeLabel[e.purpose]}
                  </span>
                  {e.draftId ? (
                    <Link
                      to="/projects/$projectId/regressions/drafts/$draftId"
                      params={{ projectId: project, draftId: e.draftId }}
                      search={{
                        record: e.recordId,
                        ordinal: e.ordinal,
                        requirement: e.requirementKey,
                      }}
                      className="text-primary"
                    >
                      待发布 · 第 {e.ordinal} 题
                    </Link>
                  ) : e.testSetId && e.versionId ? (
                    <Link
                      to="/projects/$projectId/regressions/$testSetId"
                      params={{ projectId: project, testSetId: e.testSetId }}
                      search={{
                        version: e.versionId,
                        ordinal: e.ordinal,
                        requirement: e.requirementKey,
                      }}
                      className="text-primary"
                    >
                      {e.versionLabel ?? "已发布"}
                      {e.isCurrentVersion === false ? "（历史）" : ""} · 第 {e.ordinal} 题
                    </Link>
                  ) : null}
                  {e.latestRunId && (
                    <Link
                      to="/projects/$projectId/regressions/runs/$runId"
                      params={{ projectId: project, runId: e.latestRunId }}
                      search={{
                        ordinal: e.latestOrdinal ?? e.ordinal,
                        requirement: e.requirementKey,
                      }}
                      className="text-primary"
                    >
                      最近复验
                      {e.latestResult && " · " + (resultLabel[e.latestResult] ?? e.latestResult)}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
