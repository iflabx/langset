import { HelpLink } from "@/components/help-link";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EvaluationBindings } from "@/components/evaluation-bindings";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { request } from "@/services/workspace";

export type EvaluationKind = "application" | "langfuse";
type ApplicationProtocol = "dify" | "session-http" | "langgraph";
const protocolNames: Record<ApplicationProtocol, string> = {
  dify: "Dify Chat / Chatflow",
  langgraph: "LangChain / LangGraph（Agent Server）",
  "session-http": "学院会话式 HTTP",
};
const connectionHelp = {
  dify: { article: "dify", section: "dify-connect", label: "怎样取得 Dify 服务地址和密钥" },
  langgraph: { article: "langchain-tools", section: "lc-connect", label: "怎样取得服务地址和 Assistant ID" },
  "session-http": { article: "connections", section: "cn-app-options", label: "了解会话式 HTTP 应用的运行设置" },
  langfuse: { article: "langfuse-connection", section: "lf-connect", label: "怎样取得 Langfuse 项目地址和密钥" },
} as const;
type Profile = {
  id: string;
  kind: EvaluationKind;
  revision: number;
  name: string;
  endpoint: string;
  enabled: boolean;
  hasCredential: boolean;
  check: { at: string; code: string } | null;
  remoteProjectId?: string;
  protocol?: ApplicationProtocol;
  assistantId?: string;
  multiTurn?: boolean;
  identityConfirmed?: boolean;
  timeoutSeconds?: number;
  concurrency?: number;
};
type Settings = { profiles: Profile[]; encryptionReady: boolean };
type Target = { name: string; remoteProjectId?: string; assistantId?: string };
const successfulChecks = new Set(["dify_identity_verified", "langgraph_identity_verified", "langfuse_read_verified", "manual_identity_confirmed"]);
const feedback: Record<string, string> = {
  evaluation_profile_invalid: "请检查表单中的地址和运行限制。",
  evaluation_reload_failed: "重新载入失败，当前输入仍保留。请重试。",
  evaluation_profile_conflict: "配置已被更新。当前输入仍保留，请核对后重新载入。",
  evaluation_encryption_unavailable: "服务器加密密钥不可用，请联系部署管理员。",
  evaluation_endpoint_invalid: "请输入不含账号、密码、查询参数或片段的 HTTP 或 HTTPS 地址。",
  evaluation_endpoint_not_allowed: "该服务地址不符合评测连接的出站访问规则。",
  evaluation_credentials_required: "请填写所需密钥。",
  evaluation_credentials_invalid: "请检查密钥是否完整。",
  evaluation_credentials_destination_changed: "目标已变更，请更换密钥后检查连接。",
  evaluation_identity_mismatch: "服务返回的目标与预期不符，请重新检查并核对目标。",
  evaluation_project_ambiguous: "此密钥返回了多个项目。请使用目标项目专属的密钥。",
  evaluation_protocol_mismatch: "服务返回的内容与所选协议不匹配。",
  evaluation_check_unauthorized: "密钥无效或读取权限不足。",
  evaluation_check_redirect: "服务返回了重定向，请使用批准的直接地址。",
  evaluation_check_tls: "TLS 证书校验失败。",
  evaluation_check_timeout: "检查超时，请确认服务可达后重试。",
  evaluation_check_unavailable: "暂时无法读取服务，请检查地址和服务状态。",
  dify_identity_verified: "已核实 Dify 应用名称和协议。",
  langgraph_identity_verified: "已核实 Agent Server 上的 Assistant。",
  langfuse_read_verified: "已核实 Langfuse 项目身份和数据集读取权限。",
  manual_identity_required: "请由管理员核对应用身份。",
  manual_identity_confirmed: "身份已由管理员核对。",
};
function errorCode(cause: unknown) {
  return cause instanceof Error ? cause.message : "unknown";
}

export function EvaluationSettings({
  projectId,
  kind,
  delegated = false,
}: {
  projectId: string;
  kind: EvaluationKind;
  delegated?: boolean;
}) {
  const cache = useQueryClient();
  const key = ["evaluation-settings", projectId, delegated ? "langfuse" : "all"];
  const path = "/api/settings/evaluation/" + encodeURIComponent(projectId) +
    (delegated ? "/langfuse/profiles" : "/profiles");
  const query = useQuery({
    queryKey: key,
    queryFn: () => request<Settings>(path),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [selected, setSelected] = useState<string | null>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  if (query.isPending) return <p role="status">正在读取评测配置…</p>;
  if (!query.data)
    return (
      <section className="member-card p-6">
        <p role="alert">暂时无法读取评测配置。</p>
        <Button className="mt-3" variant="outline" onClick={() => void query.refetch()}>
          重试
        </Button>
      </section>
    );

  const profiles = query.data.profiles.filter((profile) => profile.kind === kind);
  const profile = profiles.find((item) => item.id === selected);
  const active =
    kind === "langfuse" ? profiles.find((item) => item.enabled && item.id !== selected) : undefined;
  const title = kind === "application" ? "被测应用" : "Langfuse 连接";
  const actionTitle = (kind === "langfuse" ? " " : "") + title;
  function open(id: string | null, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setSelected(id);
    setNotice("");
  }
  function completed(value: Profile, saved: boolean) {
    cache.setQueryData<Settings>(key, (previous) => {
      if (!previous) return previous;
      const current = previous.profiles.find((item) => item.id === value.id);
      if (
        current &&
        (current.revision > value.revision ||
          (current.revision === value.revision &&
            (current.check?.at ?? "") > (value.check?.at ?? "")))
      )
        return previous;
      return {
        ...previous,
        profiles: current
          ? previous.profiles.map((item) => (item.id === value.id ? value : item))
          : [...previous.profiles, value],
      };
    });
    if (saved) {
      setNotice("配置已保存。");
      setSelected(undefined);
      void cache.invalidateQueries({ queryKey: key });
    }
  }
  return (
    <>
      <section aria-label={title + "列表"} className="member-card">
        <div className="member-card-head member-card-head-actions">
          <h2>{kind === "application" ? "应用列表" : "连接列表"}</h2>
          <Button ref={newButton} onClick={(e) => open(null, e.currentTarget)}>
            新建{actionTitle}
          </Button>
        </div>
        {profiles.length === 0 && (
          <p className="border-t px-6 py-6 text-sm text-muted-foreground">
            当前项目还没有{title}。
          </p>
        )}
        <ul className="divide-y border-t">
          {profiles.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-3 px-6 py-4 sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <b className="break-words text-sm">{item.name}</b>
                  <span className="role-chip">{item.enabled ? "已启用" : "已停用"}</span>
                </div>
                <p className="break-all text-sm text-muted-foreground">{item.endpoint}</p>
                {item.protocol && (
                  <p className="break-all text-xs text-muted-foreground">
                    {protocolNames[item.protocol]}{item.assistantId && ` · ${item.assistantId}`}
                  </p>
                )}
                <p
                  className="text-xs text-muted-foreground"
                  title={item.check ? feedback[item.check.code] : undefined}
                >
                  {item.check
                    ? successfulChecks.has(item.check.code)
                      ? "连接检查通过"
                      : (feedback[item.check.code] ?? "连接检查未通过")
                    : "尚未检查"}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-label={"编辑 " + item.name}
                onClick={(e) => open(item.id, e.currentTarget)}
              >
                编辑
              </Button>
            </li>
          ))}
        </ul>
      </section>
      {kind === "langfuse" && !delegated && <EvaluationBindings projectId={projectId}
        connection={profiles.find((item) => item.enabled && item.check?.code === "langfuse_read_verified")} />}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      <Dialog
        open={selected !== undefined}
        onOpenChange={(next) => {
          if (!next && !busy) setSelected(undefined);
        }}
      >
        {selected !== undefined && (
          <DialogContent
            className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-lg"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (opener.current?.isConnected ? opener.current : newButton.current)?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>{(selected === null ? "新建" : "编辑") + actionTitle}</DialogTitle>
              <DialogDescription>
                {profile ? profile.name : kind === "application" ? "选择应用协议，填写连接信息并核对应用身份。" : "填写地址和密钥，检查并核对目标。"}
              </DialogDescription>
            </DialogHeader>
            <ProfileForm
              key={(selected ?? "new") + "-" + reload}
              kind={kind}
              profile={profile}
              path={path}
              encryptionReady={query.data.encryptionReady}
              activeName={active?.name}
              onBusy={setBusy}
              onCancel={() => setSelected(undefined)}
              onResult={completed}
              onReload={async () => {
                const result = await query.refetch();
                if (result.isError) throw result.error;
                if (selected && !result.data?.profiles.some((item) => item.id === selected))
                  setSelected(undefined);
                else setReload((n) => n + 1);
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function initialForm(profile?: Profile) {
  return {
    name: profile?.name ?? "",
    endpoint: profile?.endpoint ?? "",
    enabled: profile?.enabled ?? true,
    identityConfirmed: profile?.identityConfirmed ?? false,
    protocol: profile?.protocol ?? "dify" as const,
    assistantId: profile?.assistantId ?? "",
    multiTurn: profile?.multiTurn ?? false,
    timeoutSeconds: String(profile?.timeoutSeconds ?? 120),
    concurrency: String(profile?.concurrency ?? 1),
  };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

function comparableEndpoint(value: string) {
  try {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
    return url.href.replace(/\/$/u, "");
  } catch {
    return value.trim();
  }
}

function ProfileForm({
  kind,
  profile,
  path,
  encryptionReady,
  activeName,
  onBusy,
  onCancel,
  onResult,
  onReload,
}: {
  kind: EvaluationKind;
  profile: Profile | undefined;
  path: string;
  encryptionReady: boolean;
  activeName: string | undefined;
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  onResult: (value: Profile, saved: boolean) => void;
  onReload: () => Promise<void>;
}) {
  // Freeze the edit base until an explicit reload.
  const [base] = useState(profile);
  const [form, setForm] = useState(() => initialForm(profile));
  const [credentialAction, setCredentialAction] = useState<"preserve" | "replace" | "clear">(
    profile ? "preserve" : "replace",
  );
  const [secret, setSecret] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [target, setTarget] = useState<Target>();
  const [pending, setPending] = useState<"inspect" | "save" | "check" | "reload" | null>(null);
  const [error, setError] = useState("");
  const langfuse = kind === "langfuse";
  const manual = !langfuse && form.protocol === "session-http";
  const agentServer = !langfuse && form.protocol === "langgraph";
  const help = connectionHelp[langfuse ? "langfuse" : form.protocol];
  const endpointChanged = Boolean(
    base && comparableEndpoint(form.endpoint) !== comparableEndpoint(base.endpoint),
  );
  const dirty =
    !base ||
    credentialAction !== "preserve" ||
    JSON.stringify(form) !== JSON.stringify(initialForm(base));
  const checkDetails = !dirty && profile?.revision === base?.revision ? profile?.check : null;
  const changedApplication = !!base && !langfuse && (
    base.protocol !== form.protocol ||
    (agentServer && base.assistantId !== form.assistantId.trim().toLowerCase())
  );
  const needsTarget =
    !manual &&
    credentialAction !== "clear" &&
    (!base || endpointChanged || changedApplication || credentialAction === "replace" || (form.enabled && !base.enabled));
  const targetChanged = Boolean(
    target &&
    base &&
    (langfuse ? target.remoteProjectId !== base.remoteProjectId : target.name !== base.name),
  );
  const needsReplacement =
    credentialAction === "preserve" &&
    (((endpointChanged || changedApplication) && base?.hasCredential) || (langfuse && targetChanged));
  const profilePath = base ? path + "/" + encodeURIComponent(base.id) : path;

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((previous) => ({
      ...previous,
      [key]: value,
      ...((key === "endpoint" || key === "protocol") && { identityConfirmed: false }),
    }));
    if (key === "endpoint" || key === "protocol" || key === "assistantId") setTarget(undefined);
    if (key === "protocol") setSecret("");
    setError("");
  }
  function credentials(action: typeof credentialAction) {
    setCredentialAction(action);
    setTarget(undefined);
    setError("");
    setSecret("");
    setPublicKey("");
    if (action === "clear") update("enabled", false);
  }
  const credential =
    (manual || (agentServer && !base?.hasCredential)) && credentialAction === "replace" && !secret ? { action: "preserve" as const } :
    credentialAction === "replace"
      ? { action: credentialAction, secret, ...(langfuse && { publicKey }) }
      : { action: credentialAction };
  const expectedRevision = base?.revision ?? 0;
  function payload() {
    const name = langfuse
      ? targetChanged && form.name === base?.name
        ? target?.name
        : form.name.trim() || target?.name
      : (target?.name ?? form.name);
    const common = {
      name,
      endpoint: form.endpoint,
      enabled: form.enabled,
      expectedRevision,
      credential,
    };
    const verify = !manual && credentialAction !== "clear" && (Boolean(target) || form.enabled);
    return langfuse
      ? {
          ...common,
          kind,
          remoteProjectId: target?.remoteProjectId ?? base?.remoteProjectId,
          ...(verify && { confirmTarget: true }),
        }
      : {
          ...common,
          kind,
          protocol: form.protocol,
          ...(agentServer && { assistantId: form.assistantId.trim().toLowerCase() }),
          multiTurn: form.multiTurn,
          identityConfirmed: manual && form.identityConfirmed,
          timeoutSeconds: Number(form.timeoutSeconds),
          concurrency: Number(form.concurrency),
          ...(verify && { confirmTarget: true }),
        };
  }

  async function run(action: NonNullable<typeof pending>) {
    if (pending) return;
    setPending(action);
    onBusy(true);
    setError("");
    try {
      if (action === "reload") {
        await onReload();
      } else if (action === "inspect") {
        setTarget(undefined);
        const result = await request<{ target: Target }>(path + "/inspect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind,
            endpoint: form.endpoint,
            credential,
            expectedRevision,
            ...(!langfuse && { protocol: form.protocol }),
            ...(agentServer && { assistantId: form.assistantId.trim().toLowerCase() }),
            ...(base && { profileId: base.id }),
          }),
        });
        setTarget(result.target);
      } else {
        const result = await request<{ profile: Profile }>(
          action === "check" ? profilePath + "/check" : profilePath,
          {
            method: action === "check" || !base ? "POST" : "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(action === "check" ? { expectedRevision } : payload()),
          },
        );
        if (action === "check") {
          setTarget(undefined);
        }
        onResult(result.profile, action === "save");
      }
    } catch (cause) {
      const code = action === "reload" ? "evaluation_reload_failed" : errorCode(cause);
      setError(code);
      if (code === "evaluation_identity_mismatch") setTarget(undefined);
    } finally {
      setPending(null);
      onBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (needsReplacement || pending) return;
    if (needsTarget && !target) void run("inspect");
    else if (dirty || targetChanged) void run("save");
    else if (target || manual) void run("check");
  }
  const primary =
    needsTarget && !target
      ? "检查连接"
      : target && (dirty || targetChanged)
        ? form.enabled
          ? "确认并启用"
          : "确认并保存"
        : target || (manual && !dirty)
          ? "确认检查"
          : "保存更改";

  return (
    <form
      className="space-y-4"
      onSubmit={submit}
      onInvalid={(e) => {
        if (e.target instanceof HTMLElement) e.target.closest("details")?.setAttribute("open", "");
      }}
    >
      <HelpLink article={help.article} section={help.section}>{help.label}</HelpLink>
      {!encryptionReady && (!agentServer || !!secret || base?.hasCredential) && (
        <p role="alert" className="text-sm text-destructive">
          {feedback["evaluation_encryption_unavailable"]}
        </p>
      )}
      {error && (
        <div role="alert" className="space-y-2 text-sm text-destructive">
          <p>{feedback[error] ?? "操作失败，当前输入已保留。"}</p>
          {(error === "evaluation_profile_conflict" || error === "evaluation_reload_failed") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!pending}
              onClick={() => void run("reload")}
            >
              重新载入配置
            </Button>
          )}
        </div>
      )}
      <fieldset className="space-y-4" disabled={!!pending}>
        {!langfuse && (
          <Field label="应用协议">
            <Select value={form.protocol} onValueChange={(value: ApplicationProtocol) => update("protocol", value)}>
              <SelectTrigger aria-label="应用协议"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="dify">{protocolNames.dify}</SelectItem>
                <SelectItem value="langgraph">{protocolNames.langgraph}</SelectItem>
                {base && <SelectItem value="session-http">{protocolNames["session-http"]}</SelectItem>}
              </SelectContent>
            </Select>
          </Field>
        )}
        {manual && (
          <Field label="应用名称">
            <Input
              value={form.name}
              required
              maxLength={80}
              onChange={(e) => update("name", e.target.value)}
            />
          </Field>
        )}
        <Field label="服务地址">
          <Input
            autoFocus
            type="url"
            value={form.endpoint}
            required
            maxLength={2048}
            placeholder={langfuse ? "https://langfuse.example.com" : agentServer ? "https://agent.example.org" : "https://dify.example.com/v1"}
            onChange={(e) => update("endpoint", e.target.value)}
          />
        </Field>
        {agentServer && (
          <Field label="Assistant ID">
            <Input
              required
              aria-label="Assistant ID"
              aria-describedby="evaluation-assistant-id-hint"
              pattern="[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}"
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              value={form.assistantId}
              onChange={(event) => update("assistantId", event.target.value.trim())}
            />
            <span className="text-xs font-normal text-muted-foreground" id="evaluation-assistant-id-hint">
              填写目标部署中 Assistant 的 UUID。
            </span>
          </Field>
        )}
        {base && credentialAction !== "replace" && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="mr-auto text-muted-foreground">
              {credentialAction === "clear"
                ? "保存后清除密钥并停用"
                : base.hasCredential
                  ? "已保存密钥"
                  : "尚未填写密钥"}
            </span>
            {credentialAction === "clear" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  credentials("preserve");
                  update("enabled", base.enabled);
                }}
              >
                撤销清除
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => credentials("replace")}
              >
                {base.hasCredential ? "更换密钥" : "填写密钥"}
              </Button>
            )}
          </div>
        )}
        {credentialAction === "replace" && (
          <div className="space-y-3">
            {langfuse && (
              <Field label="Public Key">
                <Input
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={8192}
                  value={publicKey}
                  onChange={(e) => {
                    setPublicKey(e.target.value);
                    setTarget(undefined);
                  }}
                />
              </Field>
            )}
            <Field label={langfuse ? "Secret Key" : agentServer && !base?.hasCredential ? "API Key（可选）" : "应用 API Key"}>
              <Input
                type="password"
                autoComplete="new-password"
                required={!(manual || (agentServer && !base?.hasCredential))}
                maxLength={8192}
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value);
                  setTarget(undefined);
                }}
              />
            </Field>
            {base && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => credentials("preserve")}
              >
                取消更换
              </Button>
            )}
          </div>
        )}
        {manual && (
          <label className="flex items-center justify-between gap-3 text-sm">
            已人工核对应用身份
            <Switch
              checked={form.identityConfirmed}
              onCheckedChange={(value) => update("identityConfirmed", value)}
            />
          </label>
        )}
        {(target || checkDetails || (langfuse && base?.remoteProjectId)) && (
          <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm" role="status">
            {target ? (
              <>
                <p className="font-medium">{langfuse ? "识别到的项目" : "识别到的应用"}</p>
                <p className="break-all">{target.name}</p>
                {agentServer && target.assistantId && (
                  <p className="break-all text-xs text-muted-foreground">Assistant ID {target.assistantId}</p>
                )}
                {target.remoteProjectId && (
                  <p className="break-all text-xs text-muted-foreground">
                    项目 ID {target.remoteProjectId}
                  </p>
                )}
                {targetChanged && (
                  <p className="text-xs text-muted-foreground">
                    原目标为 {langfuse ? base?.remoteProjectId : base?.name}，请核对本次变更。
                  </p>
                )}
              </>
            ) : (
              <>
                {langfuse && base?.remoteProjectId && (
                  <p className="break-all text-muted-foreground">
                    已绑定项目 {base.remoteProjectId}
                  </p>
                )}
                {checkDetails && (
                  <>
                    <p>{feedback[checkDetails.code] ?? "连接检查未通过"}</p>
                    <time className="text-xs text-muted-foreground" dateTime={checkDetails.at}>
                      {new Date(checkDetails.at).toLocaleString()}
                    </time>
                  </>
                )}
              </>
            )}
          </div>
        )}
        {needsReplacement && (
          <p className="text-sm text-destructive">请为变更后的目标填写密钥，再检查连接。</p>
        )}
        {form.enabled && activeName && (
          <p className="text-sm text-muted-foreground">启用后会停用「{activeName}」。</p>
        )}
        {base && (
          <label className="flex items-center justify-between gap-3 text-sm">
            启用配置
            <Switch
              checked={form.enabled}
              disabled={credentialAction === "clear"}
              onCheckedChange={(value) => update("enabled", value)}
            />
          </label>
        )}
        <details className="border-t pt-3 text-sm">
          <summary className="cursor-pointer text-muted-foreground">高级设置</summary>
          <div className="mt-3 space-y-3">
            {langfuse ? (
              <Field label="连接名称（选填）">
                <Input
                  value={form.name}
                  maxLength={80}
                  onChange={(e) => update("name", e.target.value)}
                />
              </Field>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <Field label="超时（秒）">
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    required
                    value={form.timeoutSeconds}
                    onChange={(e) => update("timeoutSeconds", e.target.value)}
                  />
                </Field>
                <Field label="最大并发">
                  <Input
                    type="number"
                    min={1}
                    max={2}
                    required
                    value={form.concurrency}
                    onChange={(e) => update("concurrency", e.target.value)}
                  />
                </Field>
              </div>
            )}
            {base?.hasCredential && credentialAction === "preserve" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => credentials("clear")}
              >
                清除密钥并停用
              </Button>
            )}
          </div>
        </details>
        {!langfuse && (
          <Field label="支持多轮">
            <Switch aria-label="支持多轮" checked={form.multiTurn} onCheckedChange={(value) => update("multiTurn", value)} />
          </Field>
        )}
      </fieldset>
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" disabled={!!pending} onClick={onCancel}>
          取消
        </Button>
        {base && !needsTarget && !target && !dirty && !manual && (base.hasCredential || agentServer) && (
          <Button
            type="button"
            variant="outline"
            disabled={!!pending}
            onClick={() => void run("check")}
          >
            检查连接
          </Button>
        )}
        <Button
          type="submit"
          disabled={!!pending || !!needsReplacement || (!dirty && !target && !manual)}
        >
          {pending === "inspect" || pending === "check"
            ? "正在检查…"
            : pending === "save"
              ? "正在保存…"
              : primary}
        </Button>
      </DialogFooter>
    </form>
  );
}
