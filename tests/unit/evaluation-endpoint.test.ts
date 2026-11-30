import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../packages/infrastructure/src/config.js";
import {
  allowedEvaluationEndpoint,
  probeEvaluationTarget,
  requestEvaluationResponse,
} from "../../packages/application/src/evaluation/profile-check.js";

const { lookup, httpsRequest } = vi.hoisted(() => ({
  lookup: vi.fn(),
  httpsRequest: vi.fn(),
}));
vi.mock("node:https", () => ({ request: httpsRequest }));
vi.mock("node:dns", () => ({ lookup }));

const config = { ...loadConfig(), evaluationAllowedEndpoints: [] };
const publicEndpoint = "https://agent.example.com:18011";
const credential = {
  publicKey: "fixture-public-key",
  secret: "fixture-secret-key",
};

describe("LangGraph assistant identity", () => {
  const assistantId = "37e15f0f-d746-4d2a-9851-92b01f5bcd95";
  const profile = { kind: "application", protocol: "langgraph", endpoint: publicEndpoint, assistantId } as const;
  const allowed = { ...config, evaluationAllowedEndpoints: [publicEndpoint] };

  it.each([
    { name: "Demo", id: assistantId, code: "langgraph_identity_verified" },
    { name: "Demo", id: "wrong", code: "evaluation_identity_mismatch" },
    { name: credential.secret, id: assistantId, code: "evaluation_protocol_mismatch" },
  ])("checks assistant identity and rejects reflected credentials ($code)", async ({ name, id, code }) => {
    httpsRequest.mockImplementationOnce((url, options, receive) => {
      expect(url.pathname).toBe("/assistants/" + assistantId);
      expect(options.method).toBe("GET");
      expect(options.headers["x-api-key"]).toBe(credential.secret);
      expect(options.headers.authorization).toBeUndefined();
      return Object.assign(new EventEmitter(), {
        end() {
          receive(Object.assign(Readable.from([Buffer.from(JSON.stringify({ assistant_id: id, graph_id: "agent", name }))]), {
            statusCode: 200, headers: { "content-type": "application/json" },
          }));
        },
      });
    });
    const result = await probeEvaluationTarget(profile, credential, allowed);
    expect(result.code).toBe(code);
    expect(JSON.stringify(result)).not.toContain(credential.secret);
  });

  it("keeps the application endpoint allowlist in force for a keyless server", async () => {
    await expect(probeEvaluationTarget(profile, null, config)).resolves.toEqual({ code: "evaluation_endpoint_not_allowed" });
  });
});

describe("unlisted Langfuse endpoints", () => {
  it("accepts a public HTTPS base URL for Langfuse only", () => {
    expect(
      allowedEvaluationEndpoint(publicEndpoint + "/", config, "langfuse"),
    ).toBe(publicEndpoint);
    expect(() => allowedEvaluationEndpoint(publicEndpoint, config)).toThrow(
      "evaluation_endpoint_not_allowed",
    );
  });

  it.each([
    "http://example.com",
    "https://127.0.0.1",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
    "https://10.0.0.1",
    "https://localhost",
    "https://example.com:5432",
    "https://169.254.169.254",
  ])("refuses a disallowed destination %s", (endpoint) =>
    expect(() =>
      allowedEvaluationEndpoint(endpoint, config, "langfuse"),
    ).toThrow("evaluation_endpoint_not_allowed"),
  );

  it("rejects a private socket address even when URL parsing is bypassed by a caller", async () => {
    await expect(
      requestEvaluationResponse(
        new URL("https://127.0.0.1"),
        undefined,
        AbortSignal.timeout(1000),
        { accept: "application/json", publicOnly: true },
      ),
    ).rejects.toMatchObject({ code: "evaluation_endpoint_not_allowed" });
  });

  it("uses resolved public addresses and TLS for both read checks with an empty allowlist", async () => {
    lookup.mockImplementation((_host, _options, callback) =>
      callback(null, [{ address: "1.1.1.1", family: 4 }]),
    );
    const requested: string[] = [];
    httpsRequest.mockImplementation((url, options, receive) => {
      const request = new EventEmitter();
      return Object.assign(request, {
        end() {
          expect(options.rejectUnauthorized).toBe(true);
          options.lookup(
            url.hostname,
            { all: true },
            (error: Error | null, addresses: unknown) => {
              if (error) return request.emit("error", error);
              expect(addresses).toEqual([{ address: "1.1.1.1", family: 4 }]);
              requested.push(url.pathname + url.search);
              const data =
                url.pathname === "/api/public/projects"
                  ? [{ id: "fixture", name: "Fixture" }]
                  : [];
              receive(
                Object.assign(
                  Readable.from([Buffer.from(JSON.stringify({ data }))]),
                  {
                    statusCode: 200,
                    headers: { "content-type": "application/json" },
                  },
                ),
              );
            },
          );
        },
      });
    });
    try {
      await expect(
        probeEvaluationTarget(
          { kind: "langfuse", endpoint: publicEndpoint },
          credential,
          config,
        ),
      ).resolves.toMatchObject({
        code: "langfuse_read_verified",
        target: { remoteProjectId: "fixture" },
      });
      expect(requested).toEqual([
        "/api/public/projects",
        "/api/public/datasets?limit=1",
      ]);
    } finally {
      lookup.mockReset();
      httpsRequest.mockReset();
    }
  });

  it("rejects a name with private DNS results at connection time", async () => {
    lookup.mockImplementationOnce((_host, _opts, callback) => {
      callback(null, [{ address: "10.0.0.3", family: 4 }]);
    });
    httpsRequest.mockImplementationOnce((url, options) => {
      const request = new EventEmitter();
      return Object.assign(request, {
        end() {
          options.lookup(url.hostname, { all: true }, (error: Error) =>
            request.emit("error", error),
          );
        },
      });
    });
    await expect(
      probeEvaluationTarget(
        { kind: "langfuse", endpoint: publicEndpoint },
        credential,
        config,
      ),
    ).resolves.toEqual({ code: "evaluation_endpoint_not_allowed" });
    expect(lookup).toHaveBeenCalledOnce();
  });
});
