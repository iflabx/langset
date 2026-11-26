import type { CaseRow, Requirement } from "@/services/regression";
import type { ScoringCheck } from "@/components/evaluation-checklist-settings";
type Member = { row: CaseRow; req: Requirement };
type Batch = {
  label: string;
  checks: ScoringCheck[];
  ordinals: Set<number>;
  requirements: { ordinal: number; key: string }[];
};
export function planBatches(rows: Member[]) {
  const byQuestion = new Map<number, Batch[]>();
  const compatible = (b: Batch, checks: ScoringCheck[]) =>
    checks.every(
      (c) =>
        !b.checks.some(
          (d) =>
            d.configId === c.configId &&
            (d.rule !== c.rule ||
              d.minimum !== c.minimum ||
              d.evaluatorVersion !== c.evaluatorVersion),
        ),
    ) && new Set([...checks, ...b.checks].map((c) => c.configId)).size <= 12;
  for (const { row, req } of [...rows].sort(
    (a, b) => Number(!!a.req.manual) - Number(!!b.req.manual),
  )) {
    const plans = byQuestion.get(row.ordinal) ?? [],
      checks = req.defaults ?? [];
    let q = plans.find((b) => compatible(b, checks));
    if (!q) {
      q = { label: "", checks: [], ordinals: new Set([row.ordinal]), requirements: [] };
      plans.push(q);
      byQuestion.set(row.ordinal, plans);
    }
    q.checks.push(...checks.filter((c) => !q!.checks.some((d) => d.configId === c.configId)));
    q.requirements.push({ ordinal: row.ordinal, key: req.key });
  }
  const batches: Batch[] = [];
  const last = new Map<string, Batch>();
  for (const plans of byQuestion.values())
    for (const q of plans) {
      const key = JSON.stringify(
        q.checks
          .map((c) => [c.configId, c.rule, c.minimum ?? null, c.evaluatorVersion ?? null])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );
      const prior = last.get(key);
      if (!prior || prior.ordinals.size >= 1000) {
        batches.push(q);
        last.set(key, q);
      } else {
        q.ordinals.forEach((n) => prior.ordinals.add(n));
        prior.requirements.push(...q.requirements);
      }
    }
  return new Map(
    batches.map((b, index) => {
      b.label =
        b.checks.map((c) => c.label + (c.rule === "minimum" ? " ≥ " + c.minimum : "")).join("、") ||
        "人工验收 / 仅作答";
      return [String(index), b] as const;
    }),
  );
}
export function issueGroups(rows: Member[]) {
  const grouped = new Map<string, Member[]>();
  for (const x of rows) {
    const members = grouped.get(x.req.group) ?? [];
    members.push(x);
    grouped.set(x.req.group, members);
  }
  return [...grouped]
    .map(([name, members]) => ({
      name,
      members,
      critical: members.some((x) => x.req.critical),
      questions: new Set(members.map((x) => x.row.ordinal)).size,
      occurrences: new Set(members.flatMap((x) => x.req.refs.filter(r=>r.run).map((r) => r.run + ":" + r.ordinal)))
        .size,
      goals: [...new Set(members.map((x) => x.req.goal || x.req.label))],
      protect: members.filter((x) => x.req.purpose === "protect").map((x) => x.row.ordinal),
      example: members.find((x) => x.req.purpose === "improve")?.row ?? members[0]!.row,
    }))
    .sort(
      (a, b) =>
        Number(b.critical) - Number(a.critical) ||
        b.questions - a.questions ||
        a.name.localeCompare(b.name),
    );
}
