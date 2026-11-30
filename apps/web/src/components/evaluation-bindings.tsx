import { useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ChatFormatGuide, ChatQuestions } from "@/components/chat-format";
import { InputMappingGroup, type MappingGroup, type MappingRule } from "@/components/evaluation-input-mapping";
import type { ChatInput } from "../../../../src/evaluation/chat-format";
import { evaluationRunError } from "@/components/evaluation-run";
import { request } from "@/services/workspace";

type Connection = { id: string; revision: number; remoteProjectId?: string };
type DatasetChoice = { id: string; name: string };
type Binding = {
  id: string;
  datasetName: string;
  datasetId: string;
  targetProfileId: string;
  enabled: boolean;
  triggerEnabled: boolean;
};
type Preview = {
  count: number;
  unresolved: number;
  groups: MappingGroup[];
  groupCount: number;
  issues: { itemId: string; field: string }[];
  evidence: string;
  single: number;
  multi: number;
  totalTurns: number;
  references: { text: number; answer: number; empty: number };
  prefix: { skip?: string }[];
  samples: { id: string; input: ChatInput; originalInput?: unknown; expectedOutput: unknown; metadata: unknown }[];
};
type TriggerConfig = { url: string; payload: object };

function post<T>(path: string, body: object) {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-2 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function EvaluationBindings({
  projectId,
  connection,
}: {
  projectId: string;
  connection: Connection | undefined;
}) {
  const cache = useQueryClient();
  const key = ["evaluation-bindings-settings", projectId];
  const path = "/api/settings/evaluation/" + encodeURIComponent(projectId) + "/bindings";
  const query = useQuery({
    queryKey: key,
    queryFn: () => request<{ bindings: Binding[]; webhookAvailable: boolean }>(path),
    retry: false,
  });
  const apps = useQuery({
    queryKey: ["evaluation-binding-applications", projectId],
    queryFn: () =>
      request<{ applications: { id: string; name: string }[] }>(
        "/api/projects/" + encodeURIComponent(projectId) + "/evaluation/options",
      ),
    retry: false,
  });
  const [dialog, setDialog] = useState<"new" | { mode: "trigger" | "disable"; binding: Binding }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const update = () => {
    void cache.invalidateQueries({ queryKey: key });
    void cache.invalidateQueries({ queryKey: ["evaluation-external-bindings", projectId] });
  };
  const bindings = query.data?.bindings ?? [];
  const active =
    typeof dialog === "object" && (bindings.find((row) => row.id === dialog.binding.id) ?? dialog.binding);
  const webhookAvailable = Boolean(query.data?.webhookAvailable);
  return (
    <section aria-label="Langfuse 数据集绑定" className="member-card">
      <div className="member-card-head member-card-head-actions">
        <h2>Langfuse 数据集</h2>
        <Button
          disabled={!connection || !apps.data?.applications.length}
          onClick={() => {
            setNotice("");
            setDialog("new");
          }}
        >
          绑定数据集
        </Button>
      </div>
      <div className="space-y-2 border-t px-6 py-4 text-sm">
        <p className="text-muted-foreground">
          绑定 Langfuse 数据集后，可在项目评测中直接选用。源数据保持只读。
        </p>
        {!connection && <p>请先启用并检查 Langfuse 连接。</p>}
        {apps.data && !apps.data.applications.length && <p>请先配置可用的被测应用。</p>}
        {query.isError && (
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            重新读取绑定
          </Button>
        )}
        {!query.isError && !bindings.length && (
          <p className="text-muted-foreground">
            {query.isPending ? "正在读取绑定…" : "尚未绑定 Langfuse 数据集。"}
          </p>
        )}
        <ChatFormatGuide langfuseBinding />
      </div>
      {!!bindings.length && (
        <ul className="divide-y border-t">
          {bindings.map((row) => {
            const triggerEnabled = webhookAvailable && row.triggerEnabled;
            return (
              <li key={row.id} className="flex items-center justify-between gap-3 px-6 py-4 text-sm">
                <div className="min-w-0 space-y-1">
                  <div className="break-words font-medium">
                    {row.datasetName}{" "}
                    <span className="role-chip">{row.enabled ? "已绑定" : "已停用"}</span>
                  </div>
                  <div className="break-all text-xs text-muted-foreground">
                    {apps.data?.applications.find((item) => item.id === row.targetProfileId)?.name ??
                      "被测应用不可用"}
                    {row.enabled && (triggerEnabled ? " · 远程触发已启用" : " · 可在 LangSet 发起评测")}
                  </div>
                </div>
                {row.enabled && (
                  <div className="flex shrink-0 items-center gap-2">
                    {triggerEnabled && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDialog({ mode: "trigger", binding: row })}
                      >
                        触发配置<span className="sr-only"> {row.datasetName}</span>
                      </Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={"更多操作 " + row.datasetName}
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {webhookAvailable && !row.triggerEnabled && (
                          <DropdownMenuItem onSelect={() => setDialog({ mode: "trigger", binding: row })}>
                            启用远程触发
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => setDialog({ mode: "disable", binding: row })}
                        >
                          停用绑定
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {notice && (
        <p role="status" className="border-t px-6 py-3 text-sm">
          {notice}
        </p>
      )}
      <Dialog
        open={Boolean(dialog)}
        onOpenChange={(open) => {
          if (!open && !busy) setDialog(undefined);
        }}
      >
        {dialog && (
          <DialogContent
            className={
              "flex max-h-[88dvh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-lg p-0 " +
              (dialog !== "new" && dialog.mode === "disable" ? "sm:max-w-md" : "sm:max-w-4xl")
            }
          >
            <DialogHeader className="shrink-0 p-6 pb-4">
              <DialogTitle>
                {dialog === "new"
                  ? "绑定 Langfuse 数据集"
                  : dialog.mode === "disable"
                    ? "停用数据集绑定"
                    : webhookAvailable && active && active.triggerEnabled
                      ? "触发配置"
                      : "远程触发"}
              </DialogTitle>
              <DialogDescription>
                {dialog === "new" ? "从当前 Langfuse 连接选择要用于评测的数据集。" : dialog.binding.datasetName}
              </DialogDescription>
            </DialogHeader>
            {dialog === "new" && connection && (
              <NewBinding
                key={JSON.stringify([projectId, connection.id, connection.revision])}
                connection={connection}
                applications={apps.data?.applications ?? []}
                path={path}
                busy={busy}
                setBusy={setBusy}
                close={() => setDialog(undefined)}
                saved={() => {
                  update();
                  setNotice("已绑定 Langfuse 数据集。");
                  setDialog(undefined);
                }}
              />
            )}
            {active && typeof dialog === "object" && (
              <ManageBinding
                key={`${active.id}:${dialog.mode}`}
                binding={active}
                available={webhookAvailable}
                mode={dialog.mode}
                close={() => setDialog(undefined)}
                path={path + "/" + encodeURIComponent(active.id)}
                busy={busy}
                setBusy={setBusy}
                changed={(action) => {
                  update();
                  if (action === "disable") {
                    setDialog(undefined);
                    setNotice("已停用 Langfuse 数据集绑定。");
                  }
                }}
              />
            )}
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}

function bindingError(cause: unknown) {
  const { code, itemId, field } = (cause ?? {}) as {
    code?: string;
    itemId?: string;
    field?: string;
  };
  if (code === "request_too_large")
    return { message: "选中的字段过多或路径过长。请减少字段，或将结构差异大的用例分成多个 Langfuse 数据集。" };
  if (code !== "evaluation_external_format_invalid" || !itemId || !field)
    return { message: evaluationRunError(cause) };

  if (field === "input" || field.startsWith("input.")) {
    const turn = /^input\.messages\.(\d+)\.(role|content)$/u.exec(field);
    const example = '{"messages":[{"role":"user","content":"办公室在哪里？"}]}';
    const action = turn
      ? `第 ${Number(turn[1]) + 1} 轮${turn[2] === "role" ? '只填用户提问，将 role 设为 "user"。' : "请在 content 填写非空的问题。"}`
      : "在 Input 中填写 messages 列表。单轮填一个问题，多轮按顺序填写。";
    return {
      message: "这条用例的提问格式不符合要求，LangSet 无法确定要发送的问题和顺序。",
      action: `请在 Langfuse 中找到该条目并修改 Input。${action}保存后回到这里重新预览。`,
      itemId,
      field,
      example,
    };
  }

  return {
    message: "这条用例的格式不符合要求，修正后才能绑定。",
    action: field === "metadata"
      ? "请在 Langfuse 中将 Metadata 填为 JSON 对象。没有附加信息时填 {}，保存后重新预览。"
      : "请在 Langfuse 中找到该条目，核对下方字段，保存修改后重新预览。",
    itemId,
    field,
  };
}

function NewBinding({
  path,
  connection,
  applications,
  busy,
  setBusy,
  saved,
  close,
}: {
  path: string;
  connection: Connection;
  applications: { id: string; name: string }[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  saved: () => void;
  close: () => void;
}) {
  const [dataset, setDataset] = useState<DatasetChoice>();
  const [target, setTarget] = useState(
    applications.length === 1 ? (applications[0]?.id ?? "") : "",
  );
  const [preview, setPreview] = useState<Preview>();
  const [rules, setRules] = useState<MappingRule[]>([]);
  const [mappingChanged, setMappingChanged] = useState(false);
  const [error, setError] = useState<ReturnType<typeof bindingError>>();
  const binding = {
    connectionId: connection.id,
    connectionRevision: connection.revision,
    remoteProjectId: connection.remoteProjectId,
    datasetId: dataset?.id,
    datasetName: dataset?.name,
    targetProfileId: target,
    inputMapping: { version: 2, rules },
  };
  async function submit(save: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      const result = await post<{ preview: Preview }>(
        path + (save ? "" : "/preview"),
        save ? { binding, evidence: preview?.evidence } : binding,
      );
      if (save) saved();
      else {
        setPreview(result.preview);
        setMappingChanged(false);
      }
    } catch (cause) {
      setMappingChanged(true);
      setError(bindingError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-4">
        <DatasetPicker
          path={path}
          connection={connection}
          value={dataset}
          disabled={busy}
          onChange={(choice) => {
            setDataset(choice);
            setPreview(undefined);
            setRules([]);
            setMappingChanged(false);
            setError(undefined);
          }}
        />
        <div className="space-y-2 text-sm">
          <span id="binding-target">被测应用</span>
          <Select
            value={target}
            disabled={busy}
            onValueChange={(value) => {
              setTarget(value);
              setPreview(undefined);
              setRules([]);
              setMappingChanged(false);
              setError(undefined);
            }}
          >
            <SelectTrigger aria-labelledby="binding-target">
              <SelectValue placeholder="选择被测应用" />
            </SelectTrigger>
            <SelectContent>
              {applications.map((app) => (
                <SelectItem key={app.id} value={app.id}>
                  {app.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-sm text-muted-foreground">
          预览会核对每条用例的提问格式，确认评测时要发送哪些问题、按什么顺序发送。
        </p>
        {error && (
          <div role="alert" className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
            <p className="text-destructive">{error.message}</p>
            {error.itemId && (
              <p className="break-all text-muted-foreground">条目 {error.itemId} · {error.field}</p>
            )}
            {error.action && <p>{error.action}</p>}
            {error.example && (
              <pre aria-label="Input 示例" className="whitespace-pre-wrap break-all rounded border bg-background p-2 text-xs">
                {error.example}
              </pre>
            )}
          </div>
        )}
        <ChatFormatGuide langfuseBinding />
        {preview && (
          <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
            <p role="status">
              共 {preview.count} 条 · {preview.single} 条单轮 · {preview.multi} 条多轮
              {preview.unresolved ? ` · ${preview.unresolved} 条待处理` : ""}
              {" · "}预计 {preview.totalTurns} 轮提问
            </p>
            {preview.groups.length > 0 && (
              <section aria-label="匹配提问字段" className="space-y-2">
                <h3 className="font-medium">匹配提问字段</h3>
                <p className="text-muted-foreground">标准 messages 已自动识别。其他结构请点选提问文字；列表按每条用例实际长度转换，原数据保持不变。</p>
                {preview.groupCount > preview.groups.length && (
                  <p role="alert" className="text-destructive">这份数据集有 {preview.groupCount} 种待匹配结构，超过单次绑定上限。请先在 Langfuse 统一格式，或将不同结构分成多个数据集。</p>
                )}
                {preview.groups.map((group, index) => (
                  <InputMappingGroup
                    key={group.id}
                    group={group}
                    stale={mappingChanged}
                    index={index}
                    parts={rules.find((rule) => rule.group === group.id)?.parts ?? []}
                    busy={busy}
                    onChange={(parts) => {
                      setRules([...rules.filter((rule) => rule.group !== group.id), ...(parts.length ? [{ group: group.id, parts }] : [])]);
                      setMappingChanged(true);
                    }}
                  />
                ))}
              </section>
            )}
            {preview.issues.length > 0 && (
              <details className="space-y-2 rounded-md border p-3"><summary className="cursor-pointer">有条目需要调整，查看具体原因</summary><ul className="space-y-2 text-muted-foreground">
                {preview.issues.map(({ itemId, field }) => (
                  <li key={itemId} role="alert" className="break-all">
                    {field === "expectedOutput" ? "参考答案格式不受支持。" :
                      field === "metadata.requiresFixedHistory" ? "这条用例需要固定历史，当前评测无法注入指定助手回复。" :
                      field === "metadata.history_mode" ? "这条用例的历史用途需要核对，请检查 Langfuse 中的标注。" :
                      "所选字段无法用于这条用例，请调整本组映射。"}
                    {" "}条目 {itemId} · {field}
                  </li>
                ))}
              </ul></details>
            )}
            <p>
              {preview.references.text + preview.references.answer} 条有参考答案 · {preview.references.empty} 条留空
            </p>
            <details>
              <summary className="cursor-pointer text-primary">查看参考答案格式</summary>
              <p className="mt-1 text-muted-foreground">
                普通文本 {preview.references.text} 条 · answer 字段 {preview.references.answer} 条
              </p>
            </details>
            {preview.references.text > 0 && preview.references.answer > 0 && (
              <p className="text-muted-foreground">
                参考答案混用了两种格式。若 Langfuse 评分器固定读取 answer 字段，普通文本条目可能无法按参考答案评分。
              </p>
            )}
            {preview.references.empty > 0 && (
              <p className="text-muted-foreground">
                留空条目仍可作答。评分器需要参考答案时，请核对这些条目是否适用。
              </p>
            )}
            {!!preview.prefix.some((item) => item.skip) && (
              <p className="text-muted-foreground">
                有 {preview.prefix.filter((item) => item.skip).length}{" "}
                条不受当前应用支持，评测时会跳过。
              </p>
            )}
            {!preview.unresolved && !preview.totalTurns && <p role="alert">当前数据集没有可运行用例。</p>}
            {mappingChanged && <p role="status" className="text-muted-foreground">样例预览已更新。保存前请点击「试转并预览」，检查全部条目。</p>}
            {!mappingChanged && preview.samples.length > 0 && (
              <details className="space-y-2">
                <summary className="cursor-pointer text-primary">查看发送样例</summary>
                {preview.samples.map((sample) => (
                  <div key={sample.id} className="space-y-2 rounded-md border bg-background p-2">
                    <p className="break-all text-xs text-muted-foreground">条目 {sample.id}</p>
                    <ChatQuestions input={sample.input} />
                    <details>
                      <summary className="cursor-pointer text-muted-foreground">查看 Langfuse 原值</summary>
                      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border p-2 text-xs">
                        {JSON.stringify({ input: sample.originalInput ?? sample.input, expectedOutput: sample.expectedOutput, metadata: sample.metadata }, null, 2)}
                      </pre>
                    </details>
                  </div>
                ))}
              </details>
            )}
          </div>
        )}
      </div>
      <DialogFooter className="shrink-0 border-t bg-muted/30 px-6 py-4">
        <Button variant="outline" disabled={busy} onClick={close}>
          取消
        </Button>
        {preview && !preview.unresolved && !mappingChanged ? (
          <Button disabled={busy || !preview.totalTurns} onClick={() => void submit(true)}>
            保存绑定
          </Button>
        ) : (
          <Button disabled={busy || !dataset || !target} onClick={() => void submit(false)}>
            {busy ? "正在检查…" : preview?.groups.length ? "试转并预览" : "预览数据集"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function DatasetPicker({
  path,
  connection,
  value,
  disabled,
  onChange,
}: {
  path: string;
  connection: Connection;
  value: DatasetChoice | undefined;
  disabled: boolean;
  onChange: (value: DatasetChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["langfuse-dataset-choices", path, connection.id, connection.revision],
    queryFn: async ({ signal }) => {
      const result = await request<{
        connectionId: string;
        connectionRevision: number;
        datasets: DatasetChoice[];
      }>(path + "/datasets", { signal });
      if (result.connectionId !== connection.id || result.connectionRevision !== connection.revision)
        throw new Error("Langfuse connection changed");
      return result.datasets;
    },
    retry: false,
  });
  const datasets = query.isError ? [] : query.data ?? [];
  const matches = datasets.filter(({ name }) => name.toLowerCase().includes(search.trim().toLowerCase()));
  const visible = matches.slice(0, 50);
  return (
    <div className="space-y-2 text-sm">
      <span id="binding-dataset">Langfuse 数据集</span>
      <Popover open={open} onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
      }}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-labelledby="binding-dataset"
            disabled={disabled}
            title={value?.name}
            className="w-full min-w-0 justify-between font-normal"
          >
            <span className="truncate">{value?.name ?? "搜索并选择数据集"}</span>
            <span aria-hidden>⌄</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder="搜索数据集名称"
              aria-label="搜索数据集名称"
              maxLength={200}
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              <CommandEmpty>
                {query.isFetching
                  ? "正在读取数据集…"
                  : query.isError
                    ? "无法读取 Langfuse 数据集。"
                    : datasets.length
                      ? "没有匹配的数据集。"
                      : "当前 Langfuse 项目暂无数据集。"}
              </CommandEmpty>
              {visible.map((choice) => (
                <CommandItem
                  key={choice.id}
                  value={choice.id}
                  className="break-all"
                  onSelect={() => {
                    onChange(choice);
                    setOpen(false);
                  }}
                >
                  {choice.name}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
          {query.isError && (
            <div className="border-t p-2">
              <Button type="button" variant="outline" size="sm" disabled={query.isFetching}
                onClick={() => void query.refetch()}>
                重新读取数据集
              </Button>
            </div>
          )}
          {matches.length > visible.length && (
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">
              共 {matches.length} 个匹配结果，请输入更多关键字缩小范围。
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ManageBinding({
  binding,
  available,
  mode,
  close,
  path,
  busy,
  setBusy,
  changed,
}: {
  binding: Binding;
  available: boolean;
  mode: "trigger" | "disable";
  close: () => void;
  path: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  changed: (action: "rotate" | "revoke" | "disable") => void;
}) {
  const [name, setName] = useState(binding.datasetName + " · 远程评测");
  const [count, setCount] = useState("1");
  const [config, setConfig] = useState<TriggerConfig>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [enabled, setEnabled] = useState(binding.triggerEnabled);
  const [confirm, setConfirm] = useState<"revoke" | "rotate">();
  async function manage(action: "rotate" | "revoke" | "disable") {
    setBusy(true);
    setError("");
    setConfig(undefined);
    setNotice("");
    try {
      const state = await post<{ triggerEnabled: boolean }>(path + "/manage", { action });
      setEnabled(state.triggerEnabled);
      setConfirm(undefined);
      changed(action);
      setNotice(
        action === "rotate" ? "触发凭据已更新。请生成配置并更新 Langfuse。" : "远程触发已停用。",
      );
    } catch (cause) {
      setError(evaluationRunError(cause));
    } finally {
      setBusy(false);
    }
  }
  async function generate() {
    setBusy(true);
    setError("");
    setConfig(undefined);
    setNotice("");
    try {
      setConfig(
        await post<TriggerConfig>(path + "/trigger-config", {
          runName: name.trim(),
          count: Number(count),
          selection: "sequential",
        }),
      );
    } catch (cause) {
      setError(evaluationRunError(cause));
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(message);
    } catch {
      setNotice("无法自动复制，请选中文本手动复制。");
    }
  }
  if (mode === "disable") {
    return (
      <>
        <div className="space-y-2 px-6 pb-4 text-sm">
          <p>停用后无法从此绑定发起评测，历史运行仍可查看。</p>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        <DialogFooter className="shrink-0 border-t bg-muted/30 px-6 py-4">
          <Button variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void manage("disable")}>
            确认停用
          </Button>
        </DialogFooter>
      </>
    );
  }
  const payload = available && enabled && config && JSON.stringify(config.payload, null, 2);
  return (
    <>
      <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-4 text-sm">
        <p className="text-muted-foreground">
          Langfuse 数据集 → 触发通知 → 固定用例 → 逐轮评测 → 项目评测结果
        </p>
        <p>
          测试集格式用于保存题目。触发配置只用于启动评测。同一配置重复发送会返回原运行，发起新评测请重新生成配置。
        </p>
        {!available && (
          <p role="status" className="rounded-md border bg-muted/30 p-3">
            远程触发尚未启用。仍可在 LangSet 的评测页选用此数据集。
          </p>
        )}
        {available && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => (enabled ? setConfirm("rotate") : void manage("rotate"))}
            >
              {enabled ? "轮换触发凭据" : "启用远程触发"}
            </Button>
            {enabled && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm("revoke")}
              >
                停用远程触发
              </Button>
            )}
          </div>
        )}
        {available && enabled && (
          <>
            <Field label="评测名称">
              <Input
                maxLength={100}
                value={name}
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setConfig(undefined);
                }}
              />
            </Field>
            <Field label="评测数量">
              <Input
                type="number"
                min={1}
                max={1000}
                value={count}
                disabled={busy}
                onChange={(event) => {
                  setCount(event.target.value);
                  setConfig(undefined);
                }}
              />
            </Field>
            <Button
              variant="outline"
              disabled={
                busy ||
                !name.trim() ||
                !Number.isInteger(Number(count)) ||
                Number(count) < 1 ||
                Number(count) > 1000
              }
              onClick={() => void generate()}
            >
              生成触发配置
            </Button>
          </>
        )}
        {config && payload && (
          <div className="space-y-3 rounded-md border bg-muted/30 p-3">
            <p>配置含触发凭据，只粘贴到受限的 Langfuse 远程实验设置。</p>
            <Field label="Webhook 地址">
              <Input readOnly value={config.url} />
            </Field>
            <Field label="Webhook 请求配置">
              <Textarea readOnly value={payload} rows={6} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void copy(config.url, "已复制 Webhook 地址。")}
              >
                复制地址
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void copy(payload, "已复制触发配置。")}
              >
                复制配置
              </Button>
            </div>
          </div>
        )}
        {confirm && (
          <div className="space-y-2 rounded-md border p-3">
            <p>
              {confirm === "rotate"
                ? "轮换后旧配置无法再次触发。"
                : "停用后 Langfuse 无法用此凭据启动评测。"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm(undefined)}
              >
                取消
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void manage(confirm)}>
                确认{confirm === "rotate" ? "轮换" : "停用"}
              </Button>
            </div>
          </div>
        )}
        {notice && (
          <p role="status" className="text-muted-foreground">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
