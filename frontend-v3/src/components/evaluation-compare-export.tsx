import { useEffect, useRef, useState } from "react";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "./ui/dialog";
import { request } from "@/services/workspace";
import type {
  ExportContext,
  ExportFormat,
  ExportItem,
} from "@/lib/comparison-export";
type Props = Omit<ExportContext, "generatedAt"> & { project: string };
export function ComparisonExport(props: Props) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat>("html");
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const busy = done !== null;
  function close() {
    controller.current?.abort();
    controller.current = null;
    setOpen(false);
    setDone(null);
    setError("");
  }
  async function download() {
    if (controller.current || !props.rows.length) return;
    const job = new AbortController();
    controller.current = job;
    setDone(0);
    setError("");
    try {
      const { makeComparisonFile } = await import("@/lib/comparison-export");
      const generatedAt = new Date().toISOString();
      const data = await makeComparisonFile(
        { ...props, generatedAt },
        format,
        (id, ordinals, signal) =>
          request<{ items: ExportItem[] }>(
            "/api/projects/" +
              encodeURIComponent(props.project) +
              "/evaluations/" +
              encodeURIComponent(id) +
              "/export-items?ordinals=" +
              ordinals.join(","),
            { signal },
          ),
        job.signal,
        setDone,
      );
      job.signal.throwIfAborted();
      const url = URL.createObjectURL(data),
        link = document.createElement("a");
      link.href = url;
      const clean = (s: string) =>
        s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 55);
      link.download =
        "Agent对比_" +
        clean(props.a.source.name) +
        "_" +
        clean(props.a.source.label) +
        "_" +
        clean(props.filter) +
        "_" +
        generatedAt.slice(0, 19).replace(/[T:]/g, "-") +
        "." +
        format;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      close();
    } catch (e) {
      if (job.signal.aborted) return;
      const changed = e instanceof Error && e.message.includes("刷新");
      setError(
        changed
          ? e.message
          : "未能读取完整的导出数据，请确认仍有导出权限后重试。",
      );
    } finally {
      if (controller.current === job) {
        controller.current = null;
        setDone(null);
      }
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) {
          setOpen(true);
          setError("");
        } else close();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={!props.rows.length}>
          <Download aria-hidden />
          导出对比
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>导出对比数据</DialogTitle>
          <DialogDescription>
            当前筛选「{props.filter}」· {props.rows.length} 题 ·{" "}
            {props.metrics.length} 项评分，包含所有匹配页。
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy} className="space-y-2">
          <legend className="sr-only">文件格式</legend>
          {(
            [
              {
                id: "html",
                title: "阅读报告（HTML）",
                hint: "浏览器离线打开，含均分、变化图和逐题回答与理由。",
                icon: FileText,
              },
              {
                id: "csv",
                title: "数据明细（CSV）",
                hint: "用 Excel 或 WPS 筛选。每行是一道题的一项评分。",
                icon: FileSpreadsheet,
              },
            ] as const
          ).map((option) => (
            <label
              key={option.id}
              className={
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 " +
                (format === option.id
                  ? "border-primary/50 bg-primary/5"
                  : "hover:bg-accent")
              }
            >
              <option.icon
                className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {option.title}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                  {option.hint}
                </span>
              </span>
              <input
                className="mt-1 accent-primary"
                type="radio"
                name="compare-export-format"
                checked={format === option.id}
                onChange={() => setFormat(option.id)}
              />
            </label>
          ))}
        </fieldset>
        {busy && (
          <p role="status" className="text-sm text-muted-foreground">
            已整理 {done} / {props.rows.length} 题
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            取消
          </Button>
          <Button
            disabled={busy || !props.rows.length}
            onClick={() => void download()}
          >
            {busy ? "正在导出…" : "下载文件"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
