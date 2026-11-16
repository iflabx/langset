import { describe, expect, it } from "vitest";
import { createWorkspaceQueryClient } from "./query-client";

describe("read cache after rejected access", () => {
  it("retains a transient failure but cannot revive rejected data across readers", async () => {
    const client = createWorkspaceQueryClient();
    const key = ["record", "one"];
    const value = { content: "private" };
    client.setQueryData(key, value);
    const fail = async (status: number) => {
      await expect(client.fetchQuery({ queryKey: key, staleTime: 0, retry: false,
        queryFn: async () => { throw Object.assign(new Error("read failed"), { status }); }
      })).rejects.toMatchObject({ status });
    };
    await fail(503);
    expect(client.getQueryData(key)).toEqual(value);
    await fail(403);
    expect(client.getQueryData(key)).toBeUndefined();
    await fail(503);
    // New observers use this same cache; no component-local denial latch can be lost.
    expect(client.getQueryData(key)).toBeUndefined();
    expect(client.getQueryState(key)?.status).toBe("error");
    await client.fetchQuery({ queryKey: key, queryFn: async () => value });
    expect(client.getQueryData(key)).toEqual(value);
    client.clear();
  });
});
