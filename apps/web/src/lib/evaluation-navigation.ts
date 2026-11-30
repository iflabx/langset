const states = ["all", "active", "ended", "attention"] as const;

export type EvaluationListSearch = {
  q?: string | undefined;
  project?: string | undefined;
  version?: string | undefined;
  state?: (typeof states)[number] | undefined;
  page?: number | undefined;
};

function boundedString(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 200) || undefined : undefined;
}

export function evaluationListSearch(search: Record<string, unknown>): EvaluationListSearch {
  const { q, project, version, state, page } = search;
  return {
    q: boundedString(q),
    project: boundedString(project),
    version: boundedString(version),
    state: states.find((value) => value === state),
    page:
      typeof page === "number" && Number.isInteger(page) && page > 1 && page <= 100001
        ? page
        : undefined,
  };
}

export type EvaluationRunSearch = {
  ordinal?: number | undefined;
  requirement?: string | undefined;
  from?: "all" | "project" | "version" | undefined;
  list?: EvaluationListSearch | undefined;
};

export function evaluationRunSearch(search: Record<string, unknown>): EvaluationRunSearch {
  const { from, list, ordinal, requirement } = search;
  const n = typeof ordinal === "string" && /^\d+$/.test(ordinal) ? Number(ordinal) : ordinal;
  const focus = {
    ...(typeof n === "number" && Number.isSafeInteger(n) && n > 0 && { ordinal: n }),
    ...(boundedString(requirement) && { requirement: boundedString(requirement) }),
  };
  if (from === "version") return { from, ...focus };
  if (from === "all" || from === "project")
    return {
      ...focus,
      from,
      list:
        list && typeof list === "object"
          ? evaluationListSearch(list as Record<string, unknown>)
          : undefined,
    };
  return focus;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    evaluationReturnIndex?: number | undefined;
  }
}
