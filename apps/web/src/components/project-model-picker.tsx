import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "@/services/workspace";
import { Button } from "./ui/button";

type ModelChoice = { revision: number; connectionId: string; name: string; model: string };
type Purpose = "assistant" | "processing";
type Catalog = { choices: ModelChoice[]; defaults: Record<Purpose, number | null> };

export function useProjectModelChoice(projectId: string, purpose: Purpose) {
  const catalog = useQuery({
    queryKey: ["project-model-catalog", projectId],
    queryFn: () =>
      request<Catalog>(`/api/projects/${encodeURIComponent(projectId)}/model-connection`),
    retry: false,
  });
  const [selection, setSelection] = useState<{ projectId: string; revision: number }>();
  const revision = selection?.projectId === projectId ? selection.revision : undefined;
  const choices = catalog.data?.choices ?? [];
  const defaultChoice = choices.find(
    (choice) => choice.revision === catalog.data?.defaults?.[purpose],
  );
  return {
    revision,
    choices,
    defaultChoice,
    unavailable:
      revision !== undefined &&
      catalog.isSuccess &&
      !choices.some((choice) => choice.revision === revision),
    failed: catalog.isError,
    refresh: () => {
      void catalog.refetch();
    },
    choose: (value: string) =>
      setSelection(value ? { projectId, revision: Number(value) } : undefined),
  };
}

type Selection = ReturnType<typeof useProjectModelChoice>;

export function ProjectModelPicker({
  label,
  selection,
  disabled = false,
  onChange,
}: {
  label: string;
  selection: Selection;
  disabled?: boolean;
  onChange?: () => void;
}) {
  const { choices, defaultChoice, revision, unavailable } = selection;
  const groups = new Map<string, ModelChoice[]>();
  for (const choice of choices) {
    if (!groups.has(choice.connectionId)) groups.set(choice.connectionId, []);
    groups.get(choice.connectionId)!.push(choice);
  }
  return (
    <div className="min-w-0 space-y-1">
      <label className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <select
          aria-label={label}
          className="max-w-full min-w-0 rounded-md border bg-background px-2 py-1 text-sm"
          disabled={disabled}
          value={revision ?? ""}
          onFocus={selection.refresh}
          onChange={(event) => {
            selection.choose(event.target.value);
            onChange?.();
          }}
        >
          <option value="">
            {defaultChoice
              ? `默认 · ${defaultChoice.name} · ${defaultChoice.model}`
              : "使用团队默认模型"}
          </option>
          {unavailable && (
            <option value={revision} disabled>
              原选模型已失效，请重新选择
            </option>
          )}
          {Array.from(groups.values(), (group) => (
            <optgroup key={group[0]!.connectionId} label={group[0]!.name}>
              {group.map((choice) => (
                <option key={choice.revision} value={choice.revision}>
                  {choice.name} · {choice.model}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {selection.failed && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={selection.refresh}
        >
          重新读取模型列表
        </Button>
      )}
    </div>
  );
}
