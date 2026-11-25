import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "./ui/button";
import { RecordDetailSheet } from "./record-reader";
import { request } from "@/services/workspace";
import { useProjectAccess } from "@/hooks/use-project-access";

type Evidence = {
  answer: string | null;
  question: string;
  reference: string;
  turns: { turn: number; question: string; answer?: string; partialAnswer?: string }[] | null;
  scores: { id: string; name: string; value: unknown; comment?: string }[];
};
type Ref = {
  run: string;
  ordinal: number;
  title: string;
  threshold?: number | undefined;
  value?: unknown;
};
function Column({ project, actor, entry }: { project: string; actor: string; entry: Ref }) {
  const q = useQuery({
    queryKey: ["reg-evidence", project, actor, entry.run, entry.ordinal],
    retry: false,
    staleTime: 0,
    queryFn: ({ signal }) =>
      request<{ items: Evidence[] }>(
        "/api/projects/" +
          encodeURIComponent(project) +
          "/evaluations/" +
          encodeURIComponent(entry.run) +
          "/export-items?ordinals=" +
          entry.ordinal,
        { signal },
      ),
  });
  const row = !q.isError && q.data?.items[0];
  return (
    <section className="min-w-0 space-y-4 rounded-lg border p-4 text-sm">
      <h3 className="font-semibold">
        {entry.title} · 第 {entry.ordinal} 题
      </h3>
      {q.isError ? (
        <p role="alert">暂时无法读取该记录。</p>
      ) : q.isPending ? (
        <p>读取中…</p>
      ) : !row ? (
        <p>没有这条作答记录。</p>
      ) : (
        <>
          {(entry.value != null || entry.threshold !== undefined) && (
            <p>
              {entry.value != null && "得分 " + String(entry.value)}{" "}
              {entry.threshold !== undefined && "通过线 ≥ " + entry.threshold}
            </p>
          )}
          <h4 className="font-medium">问题与实际作答</h4>
          {row.turns?.length ? (
            row.turns.map((t) => (
              <div key={t.turn}>
                <strong>
                  第 {t.turn} 轮 · {t.question}
                </strong>
                <p className="mt-1 whitespace-pre-wrap break-words">
                  {t.answer || t.partialAnswer || "尚未收到回答"}
                </p>
              </div>
            ))
          ) : (
            <>
              <p className="text-muted-foreground">{row.question}</p>
              <p className="whitespace-pre-wrap break-words">{row.answer || "尚未收到完整回答"}</p>
            </>
          )}
          <h4 className="font-medium">参考答案</h4>
          <p className="whitespace-pre-wrap break-words">{row.reference || "未填写"}</p>
          <h4 className="font-medium">评分理由</h4>
          {row.scores.length ? (
            row.scores.map((s) => (
              <p key={s.id}>
                <strong>
                  {s.name} · {String(s.value ?? "待核对")}
                </strong>{" "}
                {s.comment || "未返回理由"}
              </p>
            ))
          ) : (
            <p>尚未收分</p>
          )}
        </>
      )}
    </section>
  );
}
export function RegressionEvidence({
  project,
  run,
  ordinal,
  label,
  compare,
  threshold,
  value,
}: {
  project: string;
  run: string;
  ordinal: number;
  label: string;
  compare?: Ref | undefined;
  threshold?: number | undefined;
  value?: unknown;
}) {
  const [open, setOpen] = useState(false),
    access = useProjectAccess(project);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!run || !access.data?.capabilities.export) return null;
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        className="h-auto px-1.5 py-1 text-xs"
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      {open && (
        <RecordDetailSheet
          open
          onClose={() => setOpen(false)}
          title={label}
          description={"第 " + ordinal + " 题 · 作答与评分"}
          widthPreferenceKey={compare ? "regression-compare" : "regression-evidence"}
          initialWidth={compare ? 960 : 640}
          onRestoreFocus={() => trigger.current?.focus()}
        >
          <div className={compare ? "grid gap-3 md:grid-cols-2" : "space-y-3"}>
            {compare && <Column project={project} actor={access.actorId} entry={compare} />}
            <Column
              project={project}
              actor={access.actorId}
              entry={{ run, ordinal, title: compare ? "本次作答" : label, value, threshold }}
            />
          </div>
        </RecordDetailSheet>
      )}
    </>
  );
}
