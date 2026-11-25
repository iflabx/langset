import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { RegressionEvidence } from "./regression-evidence";
import { type EvaluationRunScope } from "./evaluation-run";
import { createSharedDraft } from "@/services/drafts";
import {
  mutation,
  regPath,
  purposeLabel,
  resultLabel,
  type ResultRow,
  type EvidenceRef,
} from "@/services/regression";

function SourceLink({
  project,
  entry,
}: {
  project: string;
  entry: Pick<EvidenceRef, "origin" | "publication">;
}) {
  const version = entry.origin ?? entry.publication;
  if (!version) return null;
  const ordinal = entry.origin?.ordinal;
  return (
    <Button asChild variant="ghost" size="sm" className="h-auto px-1.5 py-1 text-xs">
      <Link
        to="/projects/$projectId/test-sets/$testSetId"
        params={{ projectId: project, testSetId: version.testSetId }}
        search={{ version: version.versionId, ...(ordinal && { ordinal }) }}
      >
        {ordinal ? "原题" : "来源版本 · 历史原题未定位"}
      </Link>
    </Button>
  );
}
export function RegressionResultItem({
  project,
  scope,
  row,
  write,
  decide,
  selected,
}: {
  project: string;
  scope: EvaluationRunScope;
  row: ResultRow;
  write: boolean;
  decide: () => void;
  selected: boolean;
}) {
  const item = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) item.current?.scrollIntoView({ block: "center" });
  }, [selected]);
  const [saving, setSaving] = useState(false),
    [saved, setSaved] = useState<{draftId:string; record:string}>(),
    [error, setError] = useState("");
  const observed = row.refs.filter((x) => x.side !== "baseline" && x.run).at(-1);
  const anchor = row.origin || row.publication ? row : undefined;
  const baseline = observed?.pairId
    ? row.refs.find((r) => r.pairId === observed.pairId && r.side === "baseline")
    : undefined;
  async function protect() {
    setSaving(true);
    setError("");
    try {
      const { draft } = await createSharedDraft(project, {
        testSetId: scope.testSetId,
        parentVersionId: scope.versionId,
      });
      const result = await mutation<{recordId:string}>(
        regPath(project) + "/drafts/" + encodeURIComponent(draft.id) + "/protect",
        "POST",
        { runId: row.runId, ordinal: row.ordinal, key: row.key },
      );
      setSaved({draftId:draft.id,record:result.recordId});
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法保存到草稿。");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div
      ref={item}
      className={"border-t py-3 text-sm" + (selected ? " rounded-md bg-accent px-2" : "")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {row.label} {row.critical && "· 关键项"}
        </span>
        <Badge variant="outline" className={
          row.state === "passed" ? "border-chart-2/30 bg-chart-2/10 text-chart-2" :
          row.state === "failed" ? "border-destructive/30 bg-destructive/10 text-destructive" :
          "border-chart-5/30 bg-chart-5/10 text-chart-5"
        }>{resultLabel[row.result]}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {[
          purposeLabel[row.purpose],
          row.group,
          row.goal,
          row.value != null ? "本次得分 " + String(row.value) : "",
          row.threshold !== undefined ? "通过线 ≥ " + row.threshold : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {row.reason && <p className="mt-1 text-muted-foreground">{row.reason}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-x-1">
        {anchor && <SourceLink project={project} entry={anchor} />}
        {baseline && (
          <RegressionEvidence
            project={project}
            run={baseline.run}
            ordinal={baseline.ordinal}
            label="基准作答"
          />
        )}
        {observed && (
          <RegressionEvidence
            project={project}
            run={observed.run}
            ordinal={observed.ordinal}
            label={baseline ? "候选作答" : "入库作答"}
          />
        )}
        <RegressionEvidence
          project={project}
          run={row.runId}
          ordinal={row.ordinal}
          threshold={row.threshold}
          value={row.value}
          label={observed ? "对照本次作答" : "本次作答"}
          compare={observed ? { ...observed, title: "入库作答" } : undefined}
        />
        {write && row.manual && (
          <Button size="sm" variant="ghost" onClick={decide}>
            人工复核
          </Button>
        )}
        {write &&
          row.result === "fixed" &&
          (saved ? (
            <Button asChild size="sm" variant="ghost">
              <Link
                to="/projects/$projectId/regressions/drafts/$draftId"
                params={{ projectId: project, draftId: saved.draftId }}
                search={{record:saved.record}}
              >
                查看保护草稿
              </Link>
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => void protect()}>
              加入下版保护
            </Button>
          ))}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {(row.refs.length > 1 || !!row.decisionHistory?.length) && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">查看收录与复核记录</summary>
          {row.refs.map((r, i) => (
            <div className="mt-2" key={i}>
              {r.at && new Date(r.at).toLocaleString("zh-CN")} ·{" "}
              {r.side === "baseline" ? "基准" : "收录"}{" "}
              {r.value != null && "· 得分 " + String(r.value)}
              <SourceLink project={project} entry={r} />
              {r.run && (
                <RegressionEvidence
                  project={project}
                  run={r.run}
                  ordinal={r.ordinal}
                  label="查看作答"
                />
              )}
            </div>
          ))}
          {row.decisionHistory?.map((h, i) => (
            <p className="mt-2" key={i}>
              {new Date(h.at).toLocaleString("zh-CN")} · {h.actor} ·{" "}
              {h.verdict === "passed" ? "通过" : "未通过"} · {h.reason}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
