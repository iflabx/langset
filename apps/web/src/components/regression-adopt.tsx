import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "./ui/sheet";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { Button } from "./ui/button";
import { StateView } from "./state-view";
import { regPath, mutation, type CaseRow, type EvidenceRef } from "@/services/regression";
import { listSoloVersionRecords, request } from "@/services/workspace";
type Candidate = {
  versionId: string;
  label: string;
  ordinal: number;
  question: string;
  expectedOutput: string;
  metadata: unknown;
  messages?: { content: string }[];
};
export function AdoptOriginal({
  project,
  draftId,
  row,
  close,
  refresh,
}: {
  project: string;
  draftId: string;
  row: CaseRow;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const path = regPath(project) + "/drafts/" + encodeURIComponent(draftId) + "/adopt";
  const options = useQuery({
    queryKey: ["reg-adopt", project, draftId, row.id, row.revision],
    queryFn: ({ signal }) =>
      request<{ current: EvidenceRef["origin"] | null; candidates: Candidate[] }>(
        path + "?record=" + encodeURIComponent(row.id),
        { signal },
      ),
    retry: false,
  });
  const origin = options.data?.current;
  const old = useQuery({
    queryKey: ["reg-adopt-original", project, origin?.versionId, origin?.ordinal],
    enabled: Boolean(origin),
    queryFn: () =>
      listSoloVersionRecords(project, origin!.testSetId, origin!.versionId, {
        limit: 1,
        offset: origin!.ordinal - 1,
      }),
    retry: false,
  });
  const [selected, choose] = useState(""),
    [busy, B] = useState(false),
    [error, E] = useState("");
  const candidate = (options.data?.candidates ?? []).find((c) => c.versionId === selected);
  async function save() {
    if (!candidate || busy) return;
    B(true);
    E("");
    try {
      await mutation(path, "POST", {
        record: row.id,
        revision: row.revision,
        versionId: candidate.versionId,
      });
      await refresh();
      close();
    } catch (e) {
      E((e as Error).message);
      await refresh();
    } finally {
      B(false);
    }
  }
  const previous = old.data?.items.find((i) => i.ordinal === origin?.ordinal);
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <SheetContent className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="border-b px-4 py-4 pr-12 text-left sm:px-6">
          <SheetTitle>采用新版原题</SheetTitle>
          <SheetDescription>第 {row.ordinal} 题 · 当前回归草稿</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <StateView
            isLoading={options.isPending}
            error={options.error}
            data={options.data}
            onRetry={() => void options.refetch()}
          >
            {(data) =>
              data.candidates.length ? (
                <div className="space-y-4">
                  <label className="grid gap-2 text-sm">
                    新版原题
                    <Select value={selected} onValueChange={choose}>
                      <SelectTrigger>
                        <SelectValue placeholder="选择要采用的原题版本" />
                      </SelectTrigger>
                      <SelectContent>
                        {data.candidates.map((c) => (
                          <SelectItem key={c.versionId} value={c.versionId}>
                            {c.label} · 原题 {c.ordinal}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  {candidate && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        核对问题、参考答案和补充信息。采用后，本草稿中的这道题将按新内容重新建立验收基线。
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {[
                          {
                            label: "当前原题",
                            question:
                              previous?.chat?.input.messages.map((m) => m.content).join("\n") ??
                              previous?.question,
                            answer: previous?.expectedOutput,
                            metadata: previous?.chat?.metadata ?? previous?.metadata,
                          },
                          {
                            label: candidate.label,
                            question:
                              candidate.messages?.map((m) => m.content).join("\n") ??
                              candidate.question,
                            answer: candidate.expectedOutput,
                            metadata: candidate.metadata,
                          },
                        ].map((c) => (
                          <section key={c.label} className="min-w-0 rounded-md border p-3 text-sm">
                            <h3 className="font-semibold">{c.label}</h3>
                            <p className="my-2 whitespace-pre-wrap break-words">{c.question}</p>
                            <h4 className="font-medium">参考答案</h4>
                            <p className="whitespace-pre-wrap break-words">
                              {c.answer || "未填写"}
                            </p>
                            <details className="mt-2">
                              <summary>补充信息</summary>
                              <pre className="whitespace-pre-wrap break-all text-xs">
                                {JSON.stringify(c.metadata, null, 2)}
                              </pre>
                            </details>
                          </section>
                        ))}
                      </div>
                    </>
                  )}
                  {old.isError && (
                    <p role="alert">
                      原题暂时不可读取。
                      <Button size="sm" variant="outline" onClick={() => void old.refetch()}>
                        重试
                      </Button>
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {data.current
                    ? "当前没有包含这道题新修订的可用版本。"
                    : "历史来源未能唯一定位到原题修订。"}
                </p>
              )
            }
          </StateView>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <SheetFooter className="border-t px-4 py-3">
          <Button variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button disabled={busy || !candidate || !previous} onClick={() => void save()}>
            采用到草稿
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
