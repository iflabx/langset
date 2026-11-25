import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { FolderPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { CollectSheet } from "./regression-collect-form";
import { request } from "@/services/workspace";
import {
  regPath,
  mutation,
  targetDraft,
  purposeLabel,
  type Catalog,
  type SourceRow,
} from "@/services/regression";
import { repeatableRule, type CollectSettings } from "@/lib/regression-collection";

export const selectStyle =
  "h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-ring";
type Selection = {
  ordinal?: number;
  ordinals?: number[];
  loadFilter?: () => Promise<number[]>;
  filterKey?: string;
};
type Source = {
  project: string;
  actor: string;
  runId: string;
  base?: string | undefined;
  metrics?: string[] | undefined;
  published?: boolean;
};
type Destination = { id: string; name: string };
type Receipt = { added: number; linked: number; unchanged: number; firstRecordId?: string };
type Session = {
  destination: Destination;
  settings: CollectSettings;
  label: string;
  signature: string;
};
type Context = {
  begin: (selection: Selection, trigger: HTMLElement) => void;
  session: Session | undefined;
  clear: () => void;
  rows: SourceRow[];
  busy: boolean;
  quick: (rows: SourceRow[]) => Promise<boolean>;
};
const Collection = createContext<Context | null>(null);

type ScopeProps = Source & {
  children?: ReactNode;
  enabled?: boolean;
  draftId?: string;
  onClose?: () => void;
};
export function RegressionCollectionScope(props: ScopeProps) {
  const { project, actor, runId, base, published, metrics } = props;
  const scope = JSON.stringify([project, actor, runId, base, Boolean(published), metrics ?? []]);
  return <ScopedCollection key={scope} {...props} />;
}
function ScopedCollection({
  project,
  actor,
  runId,
  base,
  metrics,
  published = false,
  enabled = true,
  draftId,
  onClose,
  children,
}: ScopeProps) {
  const router = useRouter();
  const client = useQueryClient();
  const [selection, setSelection] = useState<Selection | null>(draftId ? {} : null);
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retryTarget, setRetryTarget] = useState<Destination>();
  const [retrySettings, setRetrySettings] = useState<CollectSettings>();
  const lock = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const creation = useRef({ name: "", key: "", draft: "" });
  const root = regPath(project);
  const source = useQuery({
    queryKey: ["reg-source", project, actor, runId, base, published],
    enabled: enabled && (!!selection || !!session),
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      request<{ name: string; items: SourceRow[] }>(
        root +
          "/sources/" +
          encodeURIComponent(runId) +
          (published ? "?published=1" : base ? "?base=" + encodeURIComponent(base) : ""),
        { signal },
      ),
  });
  const catalog = useQuery({
    queryKey: ["reg-catalog", project, actor],
    enabled: enabled && (!!selection || !!session),
    queryFn: ({ signal }) => request<Catalog>(root, { signal }),
  });
  function close() {
    setSelection(null);
    setError("");
    onClose?.();
  }
  function begin(pick: Selection, el: HTMLElement) {
    trigger.current = el;
    setError("");
    setRetryTarget(undefined);
    setRetrySettings(undefined);
    setSelection(pick);
  }
  async function save(
    destination: Destination,
    settings: CollectSettings,
    picks: SourceRow[],
    label: string,
  ) {
    if (lock.current || !picks.length || !catalog.data) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      let draft = destination.id;
      if (destination.id === "new") {
        if (!creation.current.key || creation.current.name !== destination.name)
          creation.current = {
            name: destination.name,
            key: globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + Math.random(),
            draft: "",
          };
        draft =
          creation.current.draft ||
          (await targetDraft(project, "new", destination.name, catalog.data, creation.current.key));
        creation.current.draft = draft;
      } else {
        draft = await targetDraft(project, destination.id, destination.name, catalog.data, "");
      }
      const receipt = await mutation<Receipt>(
        root + "/drafts/" + encodeURIComponent(draft) + "/collect",
        "POST",
        {
          ...(published ? { versionId: runId } : { runId }),
          baseId: base,
          ...settings,
          items: picks.map(({ ordinal, stamp, priorStamp }) => ({ ordinal, stamp, priorStamp })),
        },
      );
      creation.current = { name: "", key: "", draft: "" };
      const signature = repeatableRule(picks, settings);
      setSession(
        signature
          ? { destination: { id: draft, name: destination.name }, settings, label, signature }
          : undefined,
      );
      close();
      toast.success("已保存到「" + destination.name + "」草稿", {
        description:
          "新增 " +
          receipt.added +
          " 题 · 追加证据 " +
          receipt.linked +
          " 题 · 已收录 " +
          receipt.unchanged +
          " 题",
        action: {
          label: "查看收录项",
          onClick: () => {
            void router.navigate({
              href:
                "/projects/" +
                encodeURIComponent(project) +
                "/regressions/drafts/" +
                encodeURIComponent(draft) +
                (receipt.firstRecordId
                  ? "?record=" + encodeURIComponent(receipt.firstRecordId)
                  : ""),
            });
          },
        },
      });
      void client.invalidateQueries({ queryKey: ["reg-catalog", project] });
      void client.invalidateQueries({ queryKey: ["reg-usage", project] });
      void client.invalidateQueries({ queryKey: ["reg-cases", project] });
      void client.invalidateQueries({ queryKey: ["reg-collect-destination", project] });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重新核对所选题目。");
      if (!selection) {
        setRetryTarget(destination);
        setRetrySettings(settings);
        setSelection({
          ordinals: picks.map((r) => r.ordinal),
          ...(picks.length === 1 ? { ordinal: picks[0]!.ordinal } : {}),
        });
      }
      setSession(undefined);
      void source.refetch();
      void catalog.refetch();
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function quick(rows: SourceRow[]) {
    if (!session || repeatableRule(rows, session.settings) !== session.signature) return false;
    return save(session.destination, session.settings, rows, session.label);
  }
  const permitted = useQuery({
    queryKey: ["reg-allowed", actor, project, runId, base, selection?.filterKey],
    enabled: !!selection?.loadFilter && enabled,
    queryFn: () => selection?.loadFilter?.() ?? Promise.resolve([]),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const allowed = selection?.ordinals ?? (selection?.loadFilter ? permitted.data : undefined);
  const allowedSet = allowed ? new Set(allowed) : undefined;
  const rows = source.data?.items ?? [];
  return (
    <Collection.Provider
      value={
        enabled
          ? {
              begin,
              session,
              clear: () => setSession(undefined),
              rows,
              busy,
              quick,
            }
          : null
      }
    >
      {children}
      {enabled && selection && (
        <CollectSheet
          key={JSON.stringify([selection.ordinal, selection.ordinals, selection.filterKey])}
          root={root}
          actor={actor}
          project={project}
          sourceName={source.data?.name ?? ""}
          runId={runId}
          base={base}
          published={published}
          comparison={!!base}
          metrics={metrics}
          one={selection.ordinal}
          prefiltered={!!selection.ordinals || !!selection.loadFilter}
          initialTarget={
            draftId
              ? {
                  id: draftId,
                  name: catalog.data?.drafts.find((d) => d.id === draftId)?.name ?? "当前回归集",
                }
              : (retryTarget ?? session?.destination)
          }
          fixedTarget={!!draftId}
          initialSettings={retrySettings ?? session?.settings}
          rows={allowedSet ? rows.filter((r) => allowedSet.has(r.ordinal)) : rows}
          catalog={catalog.data}
          loading={
            source.isPending || catalog.isPending || (!!selection.loadFilter && permitted.isPending)
          }
          readError={
            source.isError || catalog.isError || (!!selection.loadFilter && permitted.isError)
          }
          error={error}
          busy={busy}
          close={close}
          restoreFocus={() => trigger.current?.focus()}
          retry={() => {
            void source.refetch();
            void catalog.refetch();
            if (selection.loadFilter) void permitted.refetch();
          }}
          save={save}
        />
      )}
    </Collection.Provider>
  );
}
export function RegressionCollectInto({
  project,
  actor,
  sourceId,
  published,
  draftId,
  onClose,
}: {
  project: string;
  actor: string;
  sourceId: string;
  published: boolean;
  draftId: string;
  onClose: () => void;
}) {
  return (
    <RegressionCollectionScope
      project={project}
      actor={actor}
      runId={sourceId}
      published={published}
      draftId={draftId}
      onClose={onClose}
    />
  );
}

export function RegressionCollect({ ordinal, ordinals, filterKey, loadFilter }: Selection) {
  const ctx = useContext(Collection);
  const [batch, setBatch] = useState<{
    rows: SourceRow[];
    session: Session;
    filterKey?: string;
    scope?: string;
  }>();
  const [reading, setReading] = useState(false);
  const readLock = useRef(false);
  if (!ctx) return null;
  const { session, busy } = ctx;
  const single = ordinal !== undefined;
  const row = single ? ctx.rows.find((r) => r.ordinal === ordinal) : undefined;
  const matches = session && row && repeatableRule([row], session.settings) === session.signature;
  const scope = ordinals?.join(",");
  const picked =
    batch && batch.session === session && batch.filterKey === filterKey && batch.scope === scope
      ? batch.rows
      : undefined;
  if (!single && session) {
    async function choose() {
      if (!ctx || !session || readLock.current) return;
      readLock.current = true;
      setReading(true);
      try {
        const filter = ordinals ?? (await loadFilter?.());
        const ids = filter ? new Set(filter) : undefined;
        const same = ctx.rows.filter(
          (r) =>
            (!ids || ids.has(r.ordinal)) &&
            repeatableRule([r], session.settings) === session.signature,
        );
        if (!same.length || same.length > 1000) {
          toast.info(
            same.length
              ? "每批最多 1000 题，请缩小筛选范围。"
              : "当前筛选中没有符合本次验收条件的题目。",
          );
          return;
        }
        setBatch({
          rows: same,
          session,
          ...(filterKey ? { filterKey } : {}),
          ...(scope !== undefined ? { scope } : {}),
        });
      } catch {
        toast.error("读取筛选结果失败，请重试。");
      } finally {
        readLock.current = false;
        setReading(false);
      }
    }
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="break-words text-muted-foreground">
          收录到「{session.destination.name}」 · {purposeLabel[session.settings.purpose]} ·{" "}
          {session.label}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || reading}
          onClick={(e) => {
            if (picked) {
              void ctx.quick(picked).then((saved) => {
                if (saved) setBatch(undefined);
              });
            } else {
              void choose();
            }
          }}
        >
          {picked ? "加入 " + picked.length + " 题" : reading ? "读取中…" : "选择全部符合条件的题"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || reading}
          onClick={(e) =>
            ctx.begin(
              {
                ...(ordinals ? { ordinals } : {}),
                ...(loadFilter ? { loadFilter } : {}),
                ...(filterKey ? { filterKey } : {}),
              },
              e.currentTarget,
            )
          }
        >
          更改
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || reading} onClick={ctx.clear}>
          结束
        </Button>
      </div>
    );
  }
  return (
    <Button
      size={single ? "sm" : "default"}
      variant={single ? "ghost" : "outline"}
      disabled={busy}
      aria-label={
        single
          ? matches
            ? "加入第 " + ordinal + " 题到" + session!.destination.name
            : "第 " + ordinal + " 题加入回归"
          : "加入回归"
      }
      onClick={(event) => {
        if (matches && row) {
          void ctx.quick([row]);
          return;
        }
        ctx.begin(
          {
            ...(single ? { ordinal } : {}),
            ...(ordinals ? { ordinals } : {}),
            ...(loadFilter ? { loadFilter } : {}),
            ...(filterKey ? { filterKey } : {}),
          },
          event.currentTarget,
        );
      }}
    >
      {!single && <FolderPlus aria-hidden="true" />}
      {matches ? "加入" : "加入回归"}
    </Button>
  );
}
