import { createFileRoute, redirect } from "@tanstack/react-router";

// These sections used to share a single public article.
const movedSections = new Map([
  ["cn-add", { article: "dify", hash: "dify-connect" }],
  ["cn-langchain", { article: "langchain-tools", hash: "lc-connect" }],
  ["model-service", { article: "model-connections", hash: "model-service" }],
  ["model-maintain", { article: "model-connections", hash: "model-maintain" }],
]);

export const Route = createFileRoute("/help/$article")({
  beforeLoad: ({ params, location }) => {
    if (params.article !== "connections") return;
    const moved = movedSections.get(location.hash);
    if (moved) {
      throw redirect({
        to: "/help/$article",
        params: { article: moved.article },
        hash: moved.hash,
        replace: true,
        state: location.state.helpReturnTo ? { helpReturnTo: location.state.helpReturnTo } : {},
      });
    }
  },
});
