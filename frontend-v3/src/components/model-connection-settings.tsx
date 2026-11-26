import { useState, type FormEvent } from "react";
import { HelpLink } from "@/components/help-link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "./ui/sheet";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { request } from "@/services/workspace";

type Purpose = "assistant" | "processing";
type Defaults = Record<Purpose, number | null>;
const purposes = ["assistant", "processing"] as const;
const purposeNames = { assistant: "项目助手", processing: "数据处理" };
type Choice = {
  revision: number;
  connectionId: string;
  name: string;
  endpoint: string;
  model: string;
  enabled: boolean;
  hasKey: boolean;
  testedAt: string | null;
  testOk: boolean | null;
};
type Settings = {
  choices: Choice[];
  defaults: Defaults;
  encryptionReady: boolean;
  connection: Choice | null;
};
export type PreparedModelConfiguration = {
  name?: string;
  endpoint?: string;
  model?: string;
  enabled?: boolean;
};
const path = "/api/settings/model-connection";
const settingsKey = ["model-connection-settings"];
const errors: Record<string, string> = {
  model_connection_invalid: "请检查模型名称、服务地址和密钥。",
  model_key_required: "新连接需要填写 API Key。",
  model_connection_name_taken: "已有同名连接，请换一个能区分用途的名称。",
  model_key_required_for_endpoint: "更换服务地址后，请填写对应服务的 API Key。",
  model_default_replacement_required: "请为受影响的用途指定其他默认模型。",
  model_connection_conflict: "配置已被更新。请核对输入，关闭后重新打开最新配置。",
  model_connection_unavailable: "所选模型已不可用，请刷新后重新选择。",
  model_encryption_unavailable: "服务器需要配置模型加密密钥。",
};
const message = (error: unknown) =>
  errors[error instanceof Error ? error.message : ""] ?? "操作失败，请稍后重试。";
function send<T>(url: string, method: string, data: unknown) {
  return request<T>(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}
const selectStyle = "min-h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm";
function options(rows: Choice[]) {
  return rows.map((row) => (
    <option key={row.revision} value={row.revision}>
      {row.name} · {row.model}
    </option>
  ));
}
function status(row: Choice) {
  if (!row.testedAt) return "未测试";
  return (row.testOk ? "测试通过" : "测试失败") + " · " + new Date(row.testedAt).toLocaleString();
}

export function ModelConnectionSettings({
  prepared,
}: { prepared?: PreparedModelConfiguration | undefined } = {}) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: () => request<Settings>(path),
    retry: false,
  });
  const [edit, setEdit] = useState<Choice[] | null>(null);
  const [suggestion, setSuggestion] = useState(prepared);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const settings = query.data;
  if (!settings)
    return <p role="status">{query.isError ? "模型连接加载失败。" : "正在读取模型连接…"}</p>;
  const choices = settings.choices;
  const groups = new Map<string, Choice[]>();
  for (const row of choices)
    groups.set(row.connectionId, [...(groups.get(row.connectionId) ?? []), row]);
  const enabled = choices.filter((c) => c.enabled);
  const update = (data: Settings) => {
    client.setQueryData(settingsKey, data);
    void client.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] !== "model-connection-settings" &&
        q.queryKey.some((k) => typeof k === "string" && k.includes("model")),
    });
  };
  async function changeDefault(purpose: Purpose, revision: number) {
    if (!settings) return;
    setBusy(true);
    try {
      update(
        await send<Settings>(path + "/defaults", "PUT", {
          expected: settings.defaults,
          defaults: { ...settings.defaults, [purpose]: revision },
        }),
      );
      setNotice(purposeNames[purpose] + "的默认模型已更新。");
    } catch (error) {
      setNotice(message(error));
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }
  async function test(row: Choice) {
    setBusy(true);
    try {
      const data = await send<Settings & { test: { ok: boolean } }>(path + "/test", "POST", {
        revision: row.revision,
      });
      update(data);
      setNotice(
        row.name +
          " · " +
          row.model +
          (data.test.ok ? " 测试通过。" : " 测试失败，请检查此模型的权限与地址。"),
      );
    } catch (error) {
      setNotice(message(error));
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }
  const initial = edit ?? (suggestion && groups.size <= 1 ? choices : null);
  return (
    <div className="grid min-w-0 gap-5">
      {suggestion && !initial && (
        <p className="text-sm">选择要应用助手建议的连接，或点「添加连接」创建一条。</p>
      )}
      <section className="member-card overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b p-5">
          <div>
            <h2 className="font-semibold">模型服务</h2>
            <p className="text-sm text-muted-foreground">每条连接使用一把密钥，可添加多个模型。</p>
          </div>
          <Button disabled={busy || !settings.encryptionReady} onClick={() => setEdit([])}>
            <Plus />
            添加连接
          </Button>
        </header>
        {!choices.length && (
          <p className="p-5 text-sm">添加第一条兼容模型服务连接后，项目即可选择模型。</p>
        )}
        {[...groups].map(([id, rows]) => {
          const first = rows[0]!;
          return (
            <article key={id} className="grid gap-3 border-b p-5 last:border-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <button
                    className="text-left font-semibold hover:underline"
                    onClick={() => setEdit(rows)}
                  >
                    {first.name}
                  </button>
                  <p className="break-all text-xs text-muted-foreground">{first.endpoint}</p>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  {first.enabled ? "已启用" : "已停用"}
                  <Button variant="outline" size="sm" onClick={() => setEdit(rows)}>
                    编辑连接
                  </Button>
                </div>
              </div>
              {rows.map((row) => (
                <div
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
                  key={row.revision}
                >
                  <span className="break-all font-mono">{row.model}</span>
                  <span className="text-muted-foreground">{status(row)}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !settings.encryptionReady}
                    onClick={() => void test(row)}
                  >
                    测试连接
                  </Button>
                </div>
              ))}
            </article>
          );
        })}
      </section>
      {enabled.length > 0 && (
        <section className="member-card grid gap-3 p-5">
          <h2 className="font-semibold">默认模型</h2>
          {purposes.map((purpose) => (
            <label className="grid gap-1 text-sm" key={purpose}>
              {purposeNames[purpose]}
              <select
                className={selectStyle}
                value={settings.defaults[purpose] ?? ""}
                disabled={busy}
                onChange={(e) => void changeDefault(purpose, Number(e.target.value))}
              >
                {options(enabled)}
              </select>
            </label>
          ))}
        </section>
      )}
      {!settings.encryptionReady && <p role="alert">{errors["model_encryption_unavailable"]}</p>}
      {notice && <p role="status">{notice}</p>}
      {initial && (
        <ConnectionEditor
          rows={initial}
          settings={settings}
          prepared={suggestion}
          close={() => {
            setEdit(null);
            setSuggestion(undefined);
          }}
          saved={(data, text) => {
            update(data);
            setEdit(null);
            setSuggestion(undefined);
            setNotice(text);
          }}
        />
      )}
    </div>
  );
}

function ConnectionEditor({
  rows,
  settings,
  prepared,
  close,
  saved,
}: {
  rows: Choice[];
  settings: Settings;
  prepared: PreparedModelConfiguration | undefined;
  close: () => void;
  saved: (settings: Settings, notice: string) => void;
}) {
  const [initialRows] = useState(rows);
  const first = initialRows[0];
  const [name, setName] = useState(prepared?.name ?? first?.name ?? "");
  const [endpoint, setEndpoint] = useState(prepared?.endpoint ?? first?.endpoint ?? "");
  const [models, setModels] = useState(() => [
    ...new Set([prepared?.model ?? first?.model ?? "", ...rows.map((r) => r.model)]),
  ]);
  const [primary, setPrimary] = useState(0);
  const [key, setKey] = useState("");
  const [replace, setReplace] = useState(!first);
  const [enabled, setEnabled] = useState(prepared?.enabled ?? first?.enabled ?? true);
  const [replacements, setReplacements] = useState<Partial<Record<Purpose, number>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const other = settings.choices.filter((c) => c.enabled && c.connectionId !== first?.connectionId);
  const affected = purposes.filter(
    (p) => !enabled && first && initialRows.some((r) => r.revision === settings.defaults[p]),
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const testAfter =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "test";
    const trimmed = models.map((m) => m.trim());
    if (trimmed.some((m) => !m) || new Set(trimmed).size !== trimmed.length) {
      setError("请为每行填写不同的模型 ID。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await send<Settings>(path, first ? "PUT" : "POST", {
        revision: first?.revision ?? 0,
        connectionId: first?.connectionId,
        enabled,
        name,
        endpoint,
        apiKey: key,
        model: trimmed[primary],
        models: trimmed,
        replacements,
      });
      setKey("");
      if (testAfter && data.connection) {
        try {
          const tested = await send<Settings & { test: { ok: boolean } }>(path + "/test", "POST", {
            revision: data.connection.revision,
          });
          saved(
            tested,
            tested.test.ok ? "连接已保存，首选模型测试通过。" : "连接已保存，首选模型测试失败。",
          );
        } catch (cause) {
          saved(data, "连接已保存。" + message(cause));
        }
      } else saved(data, "模型连接已保存。");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <SheetContent className="overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{first ? "编辑模型连接" : "添加模型连接"}</SheetTitle>
          <SheetDescription>
            {prepared
              ? "请核对助手预填的连接。保存后，团队项目可以使用启用的模型。"
              : "使用兼容模型服务的地址和 API Key。"}
          </SheetDescription>
          <HelpLink article="model-connections" section="model-service">怎样配置团队模型</HelpLink>
        </SheetHeader>
        <form className="mt-5 grid gap-4" onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <label className="grid gap-1 text-sm">
              连接名称
              <Input
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm">
              服务地址
              <Input
                required
                type="url"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
              />
            </label>
            {replace ? (
              <label className="grid gap-1 text-sm">
                API Key
                <Input
                  type="password"
                  autoComplete="new-password"
                  required={!first}
                  value={key}
                  placeholder={first ? "留空沿用本连接的密钥" : "填写此服务的密钥"}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            ) : (
              <div className="flex items-center justify-between text-sm">
                API Key 已设置
                <Button type="button" size="sm" variant="outline" onClick={() => setReplace(true)}>
                  更换密钥
                </Button>
              </div>
            )}
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm">可用模型</legend>
              {models.map((model, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-32 flex-1"
                    required
                    maxLength={200}
                    placeholder="服务商提供的模型 ID"
                    aria-label={"模型 ID " + (i + 1)}
                    value={model}
                    onChange={(e) =>
                      setModels(models.map((v, j) => (i === j ? e.target.value : v)))
                    }
                  />
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="radio"
                      name="primary"
                      checked={i === primary}
                      onChange={() => setPrimary(i)}
                    />
                    首选
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={models.length === 1}
                    aria-label={"移除模型 " + (i + 1)}
                    onClick={() => {
                      setModels(models.filter((_, j) => i !== j));
                      setPrimary(primary === i ? 0 : primary > i ? primary - 1 : primary);
                    }}
                  >
                    <X />
                  </Button>
                </div>
              ))}
              <Button
                className="justify-self-start"
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setModels([...models, ""])}
              >
                添加模型
              </Button>
            </fieldset>
            <label className="flex items-center justify-between text-sm">
              启用连接
              <Switch checked={enabled} onCheckedChange={setEnabled} />
            </label>
            {affected.map((p) => (
              <label key={p} className="grid gap-1 text-sm">
                {purposeNames[p]}的替代模型
                {other.length ? (
                  <select
                    required
                    className={selectStyle}
                    value={replacements[p] ?? ""}
                    onChange={(e) =>
                      setReplacements({ ...replacements, [p]: Number(e.target.value) })
                    }
                  >
                    <option value="">选择替代模型</option>
                    {options(other)}
                  </select>
                ) : (
                  <span className="text-muted-foreground">停用后，此用途将没有可用模型。</span>
                )}
              </label>
            ))}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <footer className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>
                取消
              </Button>
              <Button type="submit" variant="outline">
                保存连接
              </Button>
              <Button type="submit" value="test">
                保存并测试首选模型
              </Button>
            </footer>
          </fieldset>
        </form>
      </SheetContent>
    </Sheet>
  );
}
