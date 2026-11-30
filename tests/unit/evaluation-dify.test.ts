import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { callDify, readDifyStream } from "../../packages/application/src/evaluation/dify.js";

const frame = (value: object) => "data: " + JSON.stringify(value) + "\r\n\r\n";
const message = frame({
  event: "message",
  answer: "你好",
  conversation_id: "conversation-1",
});
const end = frame({
  event: "message_end",
  conversation_id: "conversation-1",
  metadata: { usage: { total_tokens: 4 } },
});
const chunks = (value: string) =>
  Readable.from([...Buffer.from(value)].map((byte) => Buffer.from([byte])));

describe("Dify stream receipts", () => {
  it("waits for the terminal frames and decodes split UTF-8", async () => {
    const flow =
      frame({ event: "workflow_started" }) +
      message +
      end +
      frame({ event: "workflow_finished", data: { status: "succeeded" } });
    expect(await readDifyStream(chunks("event: ping\r\n\r\n" + flow))).toEqual({
      answer: "你好",
      process: {status:"not_captured",nodes:[]},
      conversationId: "conversation-1",
      usage: { totalTokens: 4 },
    });
  });
  it.each([
    [message, "evaluation_dify_incomplete"],
    [message + end + end, "evaluation_dify_protocol"],
    [
      message + frame({ event: "error", message: "private detail" }),
      "evaluation_dify_error",
    ],
    [
      frame({ event: "workflow_started" }) + message + end,
      "evaluation_dify_incomplete",
    ],
    [
      message +
        end +
        frame({ event: "workflow_finished", data: { status: "failed" } }),
      "evaluation_dify_error",
    ],
    [
      frame({ event: "message", answer: "x".repeat(530_000) }) + end,
      "evaluation_dify_too_large",
    ],
  ])("rejects malformed and incomplete streams (%#)", async (stream, code) => {
    await expect(
      readDifyStream(Readable.from([Buffer.from(stream)])),
    ).rejects.toMatchObject({ code });
  });
});

describe("Dify HTTP boundary", () => {
  it("does not retry rejection, service failure, redirects or a delayed response", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      request.resume();
      const path = request.url?.split("/")[1];
      if (path === "delayed") return;
      response
        .writeHead(Number(path), { location: "/unexpected" })
        .end("unsafe upstream error");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("missing test listener");
      const base = "http://127.0.0.1:" + address.port;
      for (const [path, code, unknown] of [
        ["400", "evaluation_dify_rejected", false],
        ["503", "evaluation_dify_http", true],
        ["302", "evaluation_dify_http", true],
        ["delayed", "evaluation_dify_timeout", true],
      ] as const) {
        await expect(
          callDify(
            {
              endpoint: base + "/" + path,
              secret: "synthetic-key",
              timeoutSeconds: 1,
            },
            "合成问题",
            "synthetic-user",
            AbortSignal.timeout(path === "delayed" ? 300 : 2000),
          ),
        ).rejects.toMatchObject({ code, unknown });
      }
      expect(requests).toBe(4);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

it("retains per-turn provider receipts on completion and interruption", async () => {
  const frameWithIds = frame({event:"message",answer:"partial",message_id:"message-1",workflow_run_id:"workflow-1",task_id:"task-1",conversation_id:"conversation-1"});
  const expected={messageId:"message-1",workflowRunId:"workflow-1",taskId:"task-1",conversationId:"conversation-1"};
  expect((await readDifyStream(chunks(frameWithIds+end))).provider).toEqual(expected);
  await expect(readDifyStream(chunks(frameWithIds))).rejects.toMatchObject({code:"evaluation_dify_incomplete",provider:expected});
  await expect(readDifyStream(chunks(frameWithIds+frame({event:"error"})))).rejects.toMatchObject({code:"evaluation_dify_error",provider:expected});
});

it("ignores conflicting diagnostic IDs without losing a valid answer",async()=>{
 const result=await readDifyStream(chunks(
  frame({event:"message",answer:"answer",message_id:"first",conversation_id:"c"})+
  frame({event:"message_end",message_id:"other",conversation_id:"c"})
 ));
 expect(result.answer).toBe("answer");
 expect(result.provider).toBeUndefined();
});

it("preserves nodes and timeout classification when an HTTP event stream stalls", async () => {
 const server=createServer((request,response)=>{request.resume();response.writeHead(200,{'content-type':'text/event-stream'});response.write(frame({event:'node_started',data:{id:'timeout-node',title:'模型'}})+message);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try {const address=server.address();if(!address||typeof address==='string')throw new Error('listener');
 await expect(callDify({endpoint:'http://127.0.0.1:'+address.port,secret:'synthetic',timeoutSeconds:1},'问题','user',AbortSignal.timeout(300))).rejects.toMatchObject({code:'evaluation_dify_timeout',partialAnswer:'你好',process:{status:'partial',nodes:[{id:'timeout-node'}]}});
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
