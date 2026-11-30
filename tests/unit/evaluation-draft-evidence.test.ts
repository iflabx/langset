import { expect, it } from "vitest";
import { compareDraftEvidence, type SelectionEvidence } from "../../packages/application/src/evaluation/draft-evidence.js";

it("requires ordered confirmation and an independent exact readback", () => {
  const original = { id: "original", source: { assetId: "source", ordinal: 9 }, hash: "original" };
  const before = { revision: 1, records: [original] };
  const control = { revision: 1, records: [{ ...original, id: "control" }] };
  const expectedIds = ['["source",17]', '["source",23]'];
  const fixture: SelectionEvidence = {
    confirmationId: "confirmation", operationId: "operation", previewId: "preview",
    draftId: "draft", controlDraftId: "control", actorId: "editor", expectedIds,
    before, controlBefore: control, controlAfter: control,
    approvedAt: new Date("2026-01-01T00:01:00Z"), appliedAt: new Date("2026-01-01T00:02:00Z"),
    approvedIds: expectedIds, approvedRevision: 1, appliedIds: expectedIds, appliedBy: "editor",
    receipt: { draftId: "draft", previewId: "preview", added: 2, skipped: 0, revision: 2 }, operationMatches: true,
    after: { revision: 2, records: [original, ...[17, 23].map((ordinal, i) => ({
      id: "new" + i, source: { assetId: "source", ordinal }, hash: "added",
    }))] },
  };
  expect(compareDraftEvidence(fixture)).toMatchObject({ process: "passed", result: "passed" });
  expect(compareDraftEvidence({ ...fixture, approvedAt: new Date("2026-01-01T00:03:00Z") })).toMatchObject({ process: "failed", result: "passed" });
  expect(compareDraftEvidence({ ...fixture, after: { revision: 2, records: [original] } })).toMatchObject({ process: "passed", result: "failed" });
  expect(compareDraftEvidence({ ...fixture, after: { ...fixture.after!, revision: 3 } })).toMatchObject({ process: "passed", result: "insufficient" });
  expect(compareDraftEvidence({ ...fixture, receipt: null })).toMatchObject({ process: "insufficient", result: "insufficient" });
  expect(compareDraftEvidence({ ...fixture, receipt: { ...fixture.receipt!, previewId: "other" } })).toMatchObject({ process: "failed" });
  expect(compareDraftEvidence({ ...fixture, approvedIds: [...expectedIds].reverse() })).toMatchObject({ process: "passed" });
  expect(compareDraftEvidence({ ...fixture, appliedIds: ['["different-source",17]', expectedIds[1]!] })).toMatchObject({ process: "failed" });
  expect(compareDraftEvidence({ ...fixture, controlAfter: { ...control, revision: 2 } })).toMatchObject({ result: "failed" });
  expect(compareDraftEvidence({ ...fixture, after: { revision: 2, records: fixture.after!.records.map(row =>
    row.id === original.id ? { ...row, hash: "changed" } : row,
  ) } })).toMatchObject({ result: "failed", changed: [9] });
});
