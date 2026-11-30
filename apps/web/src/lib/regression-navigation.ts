import type { Catalog } from "@/services/regression";

export type RegressionSearch = {
  version?: string;
  ordinal?: number;
  requirement?: string;
  record?: string;
  tab?: "runs";
};
export function regressionSearch(raw: Record<string, unknown>): RegressionSearch {
  const ordinal = Number(raw["ordinal"]);
  return {
    ...(typeof raw["version"] === "string" && { version: raw["version"] }),
    ...(Number.isSafeInteger(ordinal) && ordinal > 0 && { ordinal }),
    ...(typeof raw["record"] === "string" && { record: raw["record"] }),
    ...(typeof raw["requirement"] === "string" && { requirement: raw["requirement"] }),
    ...(raw["tab"] === "runs" && { tab: "runs" as const }),
  };
}

export type SuiteEntry = {
  id: string;
  name: string;
  version?: Catalog["versions"][number];
  drafts: Catalog["drafts"];
};
export function catalogEntries(catalog: Catalog): SuiteEntry[] {
  const entries = new Map<string, SuiteEntry>();
  for (const version of catalog.versions)
    entries.set(version.testSetId, {
      id: version.testSetId,
      name: version.name,
      version,
      drafts: [],
    });
  for (const draft of catalog.drafts) {
    const id =
      draft.testSetId ??
      catalog.versions.find((v) => v.versionId === draft.parent)?.testSetId ??
      draft.id;
    const entry = entries.get(id) ?? { id, name: draft.name, drafts: [] };
    entry.drafts.push(draft);
    entries.set(id, entry);
  }
  return [...entries.values()];
}
