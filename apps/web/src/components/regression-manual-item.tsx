import { useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "./ui/sheet";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import {
  editQuestions,
  editorRecord,
  readQuestions,
  metadataFields,
  metadataProblem,
  type DraftMetadataEntry,
} from "@/services/draft-editor";
import {
  addSharedDraftRecord,
  getDraftEditor,
  saveSharedDraftRecordField,
  type SharedDraftRecord,
} from "@/services/drafts";
import { mutation, regPath, type CaseRow } from "@/services/regression";
import { DraftQuestionsEditor } from "./chat-format";
import { DraftMetadataEditor } from "./metadata-form-editor";
import { StateView } from "./state-view";
import { createRequestId } from "@/lib/request-id";

type Props = {
  project: string;
  draftId: string;
  row?: CaseRow;
  onClose: () => void;
  refresh: () => Promise<unknown>;
};
export function ManualRegressionItem(props: Props) {
  const { project, draftId, row, onClose } = props;
  const result = useQuery({
    queryKey: ["reg-manual-item", project, draftId, row?.id, row?.revision],
    queryFn: () => getDraftEditor(project, draftId, { offset: row!.ordinal - 1, limit: 1 }),
    enabled: Boolean(row),
    retry: false,
  });
  const [working, setWorking] = useState(false);
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v && !working) onClose();
      }}
    >
      <SheetContent className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b px-4 py-4 pr-12 text-left sm:px-6">
          <SheetTitle>{row ? "编辑手工题目" : "手动添加验收项"}</SheetTitle>
          <SheetDescription>人工来源 · 记录测试问题和可核对的验收要求</SheetDescription>
        </SheetHeader>
        {row ? (
          <StateView
            isLoading={result.isPending}
            error={result.error}
            data={result.data}
            onRetry={() => void result.refetch()}
          >
            {(d) =>
              d.records[0]?.id === row.id ? (
                <ManualForm {...props} initial={d.records[0]} busy={working} setBusy={setWorking} />
              ) : (
                <p className="p-4 text-sm">这道题的位置已变化，请关闭后刷新清单。</p>
              )
            }
          </StateView>
        ) : (
          <ManualForm {...props} busy={working} setBusy={setWorking} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ManualForm({
  project,
  draftId,
  row,
  onClose,
  refresh,
  initial,
  busy,
  setBusy,
}: Props & { initial?: SharedDraftRecord; busy: boolean; setBusy: (v: boolean) => void }) {
  const req = row?.requirements[0],
    base = useRef(initial);
  const firstRead = useRef(initial);
  const [questions, Q] = useState(() =>
    initial ? readQuestions(initial.question) : editQuestions([{ role: "user", content: "" }]),
  );
  const [answer, A] = useState(initial?.expectedOutput ?? ""),
    [meta, M] = useState<DraftMetadataEntry[]>(initial?.metadata ?? []);
  const [goal, G] = useState(req?.goal ?? ""),
    [error, E] = useState("");
  const key = useRef(createRequestId());
  const issue = metadataProblem(meta, questions.messages.length, initial?.literalMetadata);
  async function save() {
    if (issue || busy || !goal.trim() || questions.messages.some((q) => !q.content.trim())) return;
    setBusy(true);
    E("");
    try {
      let record = base.current;
      if (!record) {
        const added = await addSharedDraftRecord(
          project,
          draftId,
          {
            chat: { input: { messages: questions.messages }, metadata: metadataFields(meta) },
            expectedOutput: answer,
          },
          key.current,
        );
        record = editorRecord(added.record);
        base.current = record;
      } else {
        for (const field of ["question", "expectedOutput", "metadata"] as const) {
          const original = firstRead.current;
          const edited =
            !original ||
            (field === "question"
              ? JSON.stringify(readQuestions(original.question).messages) !==
                JSON.stringify(questions.messages)
              : field === "expectedOutput"
                ? original.expectedOutput !== answer
                : JSON.stringify(metadataFields(original.metadata)) !==
                  JSON.stringify(metadataFields(meta)));
          if (!edited) continue;
          const changed =
            field === "question"
              ? JSON.stringify(readQuestions(record.question).messages) !==
                JSON.stringify(questions.messages)
              : field === "expectedOutput"
                ? answer !== record.expectedOutput
                : JSON.stringify(metadataFields(record.metadata)) !==
                  JSON.stringify(metadataFields(meta));
          if (!changed) continue;
          const value =
            field === "question"
              ? questions
              : field === "expectedOutput"
                ? answer
                : { fields: metadataFields(meta) };
          const persisted = await saveSharedDraftRecordField(
            project,
            draftId,
            record.id,
            field,
            value,
            record[`${field}Revision`],
            field === "metadata" ? record.questionRevision : undefined,
          );
          const accepted = editorRecord(persisted.record);
          if (accepted.rowRevision > record.rowRevision + 1) {
            throw new Error("其他成员已更新此题。当前字段已保存，请重新打开题目并核对其余修改。");
          }
          record = accepted;
          base.current = record;
        }
      }
      if (!req || goal.trim() !== req.goal)
        await mutation(regPath(project) + "/drafts/" + encodeURIComponent(draftId), "PATCH", {
          record: record.id,
          revision: record.rowRevision,
          key: req?.key ?? "first",
          purpose: req?.purpose ?? "improve",
          group: req?.group ?? "",
          critical: req?.critical ?? false,
          goal: goal.trim(),
        });
      await refresh();
      onClose();
    } catch (e) {
      E((e as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-6">
        <DraftQuestionsEditor questions={questions} disabled={busy} onChange={Q} />
        <label className="grid gap-2 text-sm">
          参考答案（可选）
          <Textarea value={answer} disabled={busy} onChange={(e) => A(e.target.value)} />
        </label>
        <label className="grid gap-2 text-sm">
          验收要求
          <Textarea
            maxLength={2000}
            value={goal}
            disabled={busy}
            onChange={(e) => G(e.target.value)}
            placeholder="例如，先问清老师姓名，再给出公开联系方式"
          />
        </label>
        <DraftMetadataEditor
          entries={meta}
          disabled={busy}
          turnCount={questions.messages.length}
          onChange={M}
          {...(initial?.literalMetadata && { literal: true })}
        />
        {(error || issue) && (
          <p role="alert" className="text-sm text-destructive">
            {error || issue}
          </p>
        )}
      </div>
      <SheetFooter className="border-t px-4 py-3 sm:px-6">
        <Button variant="outline" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button
          disabled={
            busy ||
            Boolean(issue) ||
            !goal.trim() ||
            questions.messages.some((q) => !q.content.trim())
          }
          onClick={() => void save()}
        >
          保存验收项
        </Button>
      </SheetFooter>
    </>
  );
}
