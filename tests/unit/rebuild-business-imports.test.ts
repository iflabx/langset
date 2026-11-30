import { expect, it, vi } from "vitest";
// Loading business operations/new runtime must not require a legacy planner or scheduler.
vi.mock("../../packages/application/src/assistant/plan.js", () => {
  throw Error("legacy_plan_loaded");
});
vi.mock("../../packages/application/src/assistant/tasks.js", () => {
  throw Error("legacy_scheduler_loaded");
});
it("loads actual business and rebuild entry points with legacy execution unavailable", async () => {
  const [draft, selection, processing, adoption, publication, host] =
    await Promise.all([
      import("../../packages/application/src/drafts/create.js"),
      import("../../packages/application/src/selection/store.js"),
      import("../../packages/application/src/processing/store.js"),
      import("../../packages/application/src/processing/accept.js"),
      import("../../packages/application/src/version/publish-sparse.js"),
      import("../../packages/application/src/assistant-rebuild/host.js"),
    ]);
  expect(
    [
      draft.createSharedDraft,
      selection.applySelectionPreview,
      processing.createProcessingRun,
      adoption.acceptProcessingResults,
      publication.publishSparseVersion,
      host.RebuildHost,
    ].every((x) => typeof x === "function"),
  ).toBe(true);
});
