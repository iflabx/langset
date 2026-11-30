import type { Criterion, Purpose, SourceRow, State } from "@/services/regression";

export type CollectSettings = {
  criterion: string;
  purpose: Purpose;
  minimum?: number | undefined;
  goal: string;
  reason: string;
  group: string;
  critical: boolean;
  manualBaseline: State;
};

export function scoreForCollection(
  row: SourceRow,
  key: string,
  minimum?: number,
): Criterion | undefined {
  const criterion = row.criteria.find((c) => c.key === key);
  if (!criterion || minimum === undefined || !criterion.canSetMinimum) return criterion;
  const judge = (v: unknown): State =>
    typeof v !== "number" || !Number.isFinite(v) ? "unknown" : v >= minimum ? "passed" : "failed";
  const state = row.status === "succeeded" ? judge(criterion.value) : "unknown";
  const before = judge(criterion.priorValue);
  const signal =
    before === "passed" && state === "failed"
      ? "regressed"
      : before === "failed" && state === "failed"
        ? "persistent"
        : typeof criterion.value === "number" &&
            typeof criterion.priorValue === "number" &&
            state !== "unknown" &&
            criterion.value < criterion.priorValue
          ? "declined"
          : state;
  return { ...criterion, threshold: minimum, state, signal };
}

export function repeatableRule(rows: SourceRow[], settings: CollectSettings) {
  if (!rows.length || settings.criterion === "manual") return undefined;
  const signatures = rows.map((r) => {
    const score = scoreForCollection(r, settings.criterion, settings.minimum);
    if (!score || score.state === "unknown" || r.status !== "succeeded") return undefined;
    return JSON.stringify([score.rule, score.signal, score.state, settings.minimum ?? null]);
  });
  const first = signatures[0];
  return first && signatures.every((s) => s === first) ? first : undefined;
}

export function collectionSettings(criterion: string, purpose: Purpose): CollectSettings {
  return {
    criterion,
    purpose,
    goal: "",
    group: "",
    reason: "",
    critical: false,
    manualBaseline: "unknown",
  };
}

export async function allSourceOrdinals(
  read: (offset: number) => Promise<{ items: { ordinal: number }[]; total: number }>,
) {
  const ordinals: number[] = [];
  for (;;) {
    const page = await read(ordinals.length);
    ordinals.push(...page.items.map((r) => r.ordinal));
    if (ordinals.length >= page.total) return ordinals;
    if (!page.items.length) throw new Error("来源题目已变化，请重新加载。");
  }
}
