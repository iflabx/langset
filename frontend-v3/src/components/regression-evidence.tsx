import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { request } from "@/services/workspace";
import { useProjectAccess } from "@/hooks/use-project-access";
type Evidence = {
  answer: string | null;
  question: string;
  reference: string;
  turns: { turn: number; question: string; answer?: string; partialAnswer?: string }[] | null;
  scores: { id: string; name: string; value: unknown; comment?: string }[];
};
export function RegressionEvidence({
  project,
  run,
  ordinal,
  label,
}: {
  project: string;
  run: string;
  ordinal: number;
  label: string;
}) {
  const [open, O] = useState(false),
    access = useProjectAccess(project);
  const q = useQuery({
    queryKey: ["reg-evidence", project, access.actorId, run, ordinal],
    enabled: open && access.data?.capabilities.export === true,
    queryFn: ({ signal }) =>
      request<{ items: Evidence[] }>(
        "/api/projects/" +
          encodeURIComponent(project) +
          "/evaluations/" +
          encodeURIComponent(run) +
          "/export-items?ordinals=" +
          ordinal,
        { signal },
      ),
    retry: false,
    staleTime: 0,
  });
  const row = q.data?.items[0];
  if (!run || !access.data?.capabilities.export) return null;
  return (
    <>
      <Button
        variant="link"
        size="sm"
        className="h-auto whitespace-normal px-1 py-0.5 text-xs"
        onClick={() => O(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={O}>
        <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>第 {ordinal} 题 · 作答与评分</DialogTitle>
            <DialogDescription>{row?.question ?? "核对这次运行的原始记录"}</DialogDescription>
          </DialogHeader>
          {q.isError ? (
            <p role="alert" className="text-destructive">
              来源已不可读取，或当前没有查看权限。
            </p>
          ) : q.isPending ? (
            <p>读取中…</p>
          ) : row ? (
            <div className="space-y-4 text-sm">
              <section>
                <h3 className="mb-1 font-semibold">实际作答</h3>
                {row.turns?.length ? (
                  row.turns.map((t) => (
                    <div className="mb-2 rounded-md bg-muted/40 p-3" key={t.turn}>
                      <strong>
                        第 {t.turn} 轮 · {t.question}
                      </strong>
                      <p className="mt-1 whitespace-pre-wrap break-words">
                        {t.answer || t.partialAnswer || "未收到回答"}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="whitespace-pre-wrap break-words">
                    {row.answer || "未收到完整回答"}
                  </p>
                )}
              </section>
              <section>
                <h3 className="font-semibold">参考答案</h3>
                <p className="whitespace-pre-wrap break-words">{row.reference || "未填写"}</p>
              </section>
              <section>
                <h3 className="font-semibold">评分理由</h3>
                {row.scores.length
                  ? row.scores.map((s) => (
                      <p key={s.id} className="mt-1 break-words">
                        <strong>
                          {s.name} · {String(s.value ?? "待核对")}
                        </strong>
                        　{s.comment || "未返回理由"}
                      </p>
                    ))
                  : "尚未收分"}
              </section>
              <a
                className="font-medium text-primary"
                href={
                  "/projects/" +
                  encodeURIComponent(project) +
                  "/evaluations/" +
                  encodeURIComponent(run)
                }
              >
                打开完整报告
              </a>
            </div>
          ) : (
            <p>没有这条作答记录。</p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
