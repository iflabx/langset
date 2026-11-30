import { describe, expect, it } from "vitest";
import {
  externalItem,
  triggerInput,
  webhookDeployment,
} from "../../packages/application/src/evaluation/external-source.js";

const input = {
  messages: [
    { role: "user", content: "First" },
    { role: "user", content: "Follow up" },
  ],
};
const item = {
  input,
  expectedOutput: "-1",
  metadata: { nested: { number: 7 } },
};
const config = {
  schemaVersion: 1,
  bindingId: "binding-1",
  bindingRevision: 1,
  sourceHash: "b".repeat(64),
  targetProfileId: "application-1",
  targetRevision: 2,
  requestKey: "synthetic-key-1",
  runName: "Test",
  count: 1,
  integrationToken: "a".repeat(43),
};
const envelope = {
  projectId: "project-1",
  datasetId: "dataset-1",
  datasetName: "dataset",
  payload: config,
};

describe("external evaluation contracts", () => {
  it("accepts the pinned official string payload and its object representation", () => {
    expect(triggerInput(envelope)).toEqual(
      triggerInput({ ...envelope, payload: JSON.stringify(config) }),
    );
    for (const payload of [
      "not JSON",
      { ...config, input },
      { ...config, url: "https://example.invalid" },
      { ...config, count: "1" },
      { ...config, requestKey: undefined },
    ])
      expect(() => triggerInput({ ...envelope, payload })).toThrow(
        "evaluation_trigger_invalid",
      );
    expect(() =>
      triggerInput({
        ...envelope,
        payload: { ...config, runName: config.integrationToken },
      }),
    ).toThrow("evaluation_trigger_invalid");
    expect(() =>
      triggerInput({
        ...envelope,
        payload: { ...config, requestKey: config.integrationToken },
      }),
    ).toThrow("evaluation_trigger_invalid");
    expect(() => triggerInput({ ...envelope, unknown: 1 })).toThrow(
      "evaluation_trigger_invalid",
    );
  });

  it("shares the chat contract and interprets references by explicit mapping", () => {
    expect(externalItem(item, "native")).toEqual({ ...item, reference: "-1" });
    expect(
      externalItem({ ...item, expectedOutput: { answer: "-1" } }, "answer-v1")
        .reference,
    ).toBe("-1");
    expect(() => externalItem(item, "answer-v1")).toThrow("expectedOutput");
    expect(() =>
      externalItem({ ...item, input: { question: "Old" } }, "native"),
    ).toThrow("input.");
    expect(() =>
      externalItem(
        {
          ...item,
          input: { messages: [{ role: "assistant", content: "Old" }] },
        },
        "native",
      ),
    ).toThrow("input.messages.0.role");
  });

  it("requires a protected endpoint and an exact socket peer allowlist", () => {
    expect(webhookDeployment(undefined, "127.0.0.1")).toBeUndefined();
    expect(
      webhookDeployment("https://example.invalid:4251", "127.0.0.1"),
    ).toBeUndefined();
    expect(
      webhookDeployment("https://example.invalid", "127.0.0.1,not-an-ip"),
    ).toBeUndefined();
    expect(
      webhookDeployment("https://example.invalid", "::ffff:127.0.0.1"),
    ).toEqual({
      url: "https://example.invalid/api/evaluation/remote-trigger",
      peers: ["127.0.0.1"],
    });
  });
});
