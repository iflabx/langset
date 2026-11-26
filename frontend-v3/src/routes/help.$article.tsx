import { createFileRoute, redirect } from "@tanstack/react-router";

// Keep shared chapter URLs pointing to the current walkthrough.
const movedSections = new Map<string, [article: string, hash: string]>([
  ["connections#cn-add", ["dify", "dify-connect"]],
  ["connections#cn-langchain", ["langchain-tools", "lc-connect"]],
  ["connections#model-service", ["model-connections", "model-service"]],
  ["connections#model-maintain", ["model-connections", "model-maintain"]],
  ["report-guide#compare-runs", ["agent-compare", "compare-runs"]],
  ["report-guide#compare-export", ["agent-compare", "compare-export"]],
  ["permissions#project-create", ["team-members", "project-create"]],
  ["permissions#perm-manage", ["team-members", "perm-manage"]],
  ["import-data#files", ["material-library", "library-collections"]],
  ["import-data#chat-import", ["chat-csv", "chat-import"]],
  ["versions#version-csv", ["chat-csv", "version-csv"]],
  ["versions#version-conflict", ["draft-selection", "version-conflict"]],
  ["rules#r-connect", ["scoring-setup", "r-connect"]],
  ["rules#judge-create", ["scoring-setup", "judge-create"]],
  ["rules#rule-values", ["scoring-setup", "rule-values"]],
  ["rules#r-prepare", ["scoring-setup", "r-prepare"]],
  ["rules#r-mapping", ["scoring-setup", "r-mapping"]],
  ["rules#r-isolate", ["scoring-setup", "r-isolate"]],
  ["rules#r-verify", ["scoring-setup", "r-verify"]],
  ["rules#old-interface", ["scoring-setup", "old-interface"]],
]);

export const Route = createFileRoute("/help/$article")({
  beforeLoad: ({ params, location }) => {
    const moved = movedSections.get(`${params.article}#${location.hash}`);
    if (moved) {
      const [article, hash] = moved;
      throw redirect({
        to: "/help/$article",
        params: { article },
        hash,
        replace: true,
        state: location.state.helpReturnTo ? { helpReturnTo: location.state.helpReturnTo } : {},
      });
    }
  },
});
