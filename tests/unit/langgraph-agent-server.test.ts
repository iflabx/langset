import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { openLangGraphThread } from "../../packages/application/src/evaluation/langgraph.js";
import { evaluationAnswerBytes } from "../../packages/application/src/evaluation/dify.js";

const assistantId = "2244f99d-50c2-4cb5-8355-619ef71b1676";
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
async function agentServer(handle: (req: IncomingMessage, res: ServerResponse, body: any) => void) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    res.setHeader("content-type", "application/json");
    handle(req, res, JSON.parse(Buffer.concat(chunks).toString()));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (typeof addr !== "object" || !addr) throw new Error("Missing test port");
  return { endpoint: "http://127.0.0.1:" + addr.port + "/deployment", assistantId, secret: "test-only" };
}

const signal = () => AbortSignal.timeout(5000);
const frame = (event: string, value: unknown) => "event: " + event + "\r\ndata: " + JSON.stringify(value) + "\r\n\r\n";
function sendState(res: ServerResponse, state: unknown, events = "") {
  res.setHeader("content-type", "text/event-stream; charset=utf-8");
  res.end(events + frame("values", state) + frame("end", {status:"success"}));
}
describe("LangChain Agent Server", () => {
  it("uses one private thread per question, sends only the current user turn, and reads only final answer text", async () => {
    const paths: string[] = [];
    const threads = new Map<string, Record<string, unknown>[]>();
    const keys: (string | string[] | undefined)[] = [];
    const asks: { assistant_id: string; input: { messages: { content: string }[] } }[] = [];
    const target = await agentServer((req, res, body) => {
      paths.push(req.url!);
      keys.push(req.headers["x-api-key"]);
      if (req.url === "/deployment/threads") {
        threads.set(body.thread_id, []);
        return res.end(JSON.stringify({ thread_id: body.thread_id }));
      }
      asks.push(body);
      const threadId = req.url!.split("/")[3]!;
      const messages = threads.get(threadId)!;
      messages.push(...body.input.messages, { type: "tool", content: "internal tool output" }, {
        type: "ai", id: req.headers["x-api-key"], content: [
          { type: "reasoning", reasoning: "internal reasoning" }, { type: "text", text: "Final" }, { type: "text", text: " answer" },
        ],
      });
      sendState(res, { messages });
    });
    const thread = await openLangGraphThread(target, signal());
    const first = await thread.chat("same wording", signal());
    const next = await thread.chat("same wording", signal());
    const other = await openLangGraphThread(target, signal());
    expect(other.threadId).not.toBe(thread.threadId);
    expect(paths).toEqual(["/deployment/threads", ...Array(2).fill("/deployment/threads/" + thread.threadId + "/runs/stream"), "/deployment/threads"]);
    expect(keys).toEqual(Array(4).fill(target.secret));
    expect(asks.map((ask) => [ask.assistant_id, ask.input.messages.map((m) => m.content)]))
      .toEqual(Array(2).fill([assistantId, ["same wording"]]));
    expect(first).toMatchObject({ answer: "Final answer", conversationId: thread.threadId });
    expect(next).toEqual({ answer: "Final answer", conversationId: thread.threadId, process: {status:"not_captured",nodes:[]} });
    expect(JSON.stringify(next)).not.toContain(target.secret);
  });

  it("rejects a thread response referring to a different or unsafe thread", async () => {
    const target = await agentServer((_req, res) => res.end(JSON.stringify({ thread_id: "../other" })));
    await expect(openLangGraphThread(target, signal())).rejects.toMatchObject({ code: "evaluation_langgraph_thread_failed" });
  });

  it.each([
    ["graph error", "evaluation_langgraph_run_failed", false, { __error__: { message: "server detail" } }],
    ["approval interrupt", "evaluation_langgraph_interrupted", false, { __interrupt__: [{ value: "approve?" }] }],
    ["unrelated previous answer", "evaluation_langgraph_answer_invalid", true,
      { messages: [{ type: "human", content: "same wording", id: "previous" }, { type: "ai", content: "stale" }] }],
  ] as const)("does not grade %s", async (_label, code, unknown, response) => {
    const target = await agentServer((req, res, body) =>
      req.url?.endsWith("/threads") ? res.end(JSON.stringify({ thread_id: body.thread_id })) : sendState(res,response));
    const thread = await openLangGraphThread(target, signal());
    await expect(thread.chat("same wording", signal())).rejects.toMatchObject({ code, unknown });
  });

  it.each([
    { type: "tool", content: "result" },
    { type: "ai", content: "calling", tool_calls: [{ name: "lookup" }] },
    { type: "ai", content: "calling", additional_kwargs: { tool_calls: [{}] } },
    { type: "ai", content: [{ type: "reasoning", reasoning: "internal" }] },
    { type: "ai", content: "a".repeat(evaluationAnswerBytes + 1) },
  ])("rejects an unfinished or oversized final message", async (last) => {
    const target = await agentServer((req, res, body) => req.url?.endsWith("/threads") ? res.end(JSON.stringify({ thread_id: body.thread_id })) :
      sendState(res,{ messages: [...body.input.messages, last] }));
    const thread = await openLangGraphThread(target, signal());
    await expect(thread.chat("test", signal())).rejects.toMatchObject({ code: "evaluation_langgraph_answer_invalid", unknown: true });
  });

  it.each([[403, false], [503, true], [408, true]])("distinguishes remote rejection from indeterminate execution (%s)", async (status, unknown) => {
    let calls = 0;
    const target = await agentServer((req, res, body) => {
      if (req.url?.endsWith("/threads")) return res.end(JSON.stringify({ thread_id: body.thread_id }));
      calls++;
      res.writeHead(Number(status));
      res.end("{}");
    });
    const thread = await openLangGraphThread(target, signal());
    await expect(thread.chat("test", signal())).rejects.toMatchObject({ unknown });
    expect(calls).toBe(1);
  });

  it("assembles arbitrary subgraph tasks from fragmented events without showing private state", async () => {
    const target = await agentServer((req, res, body) => {
      if (req.url?.endsWith("/threads")) return res.end(JSON.stringify({thread_id:body.thread_id}));
      expect(body).toMatchObject({stream_mode:["debug","values"],stream_subgraphs:true});
      const answer = {type:"ai",content:[{type:"reasoning",text:"private-thought"},{type:"text",text:"新答案"}],
        usage_metadata:{total_tokens:19},response_metadata:{model_name:"assistant-model",secret:"private-metadata"}};
      const input = {messages:[{role:"system",content:"hidden-system"},...body.input.messages],apiKey:"hidden-key"};
      const start = (id:string,name:string) => ({type:"task",timestamp:"2026-01-01T00:00:00.000Z",payload:{id,name,input}});
      const finish = (id:string,name:string,result:unknown) => ({type:"task_result",timestamp:"2026-01-01T00:00:00.250Z",payload:{id,name,result,error:null,interrupts:[]}});
      const packets = frame("debug",start("p","自定义子图")) + frame("debug|自定义子图:p",start("x","生成结论"))
        +frame("debug|自定义子图:p",finish("x","生成结论",{messages:[answer]}))
        +frame("debug",finish("p","自定义子图",{})) +frame("values",{messages:[...body.input.messages,answer]})
        +frame("values|自定义子图:p",{messages:[]}) +frame("end",{status:"success"});
      res.setHeader("content-type","text/event-stream");
      const bytes=Buffer.from(packets);
      for (let i=0;i<bytes.length;i+=17) res.write(bytes.subarray(i,i+17));
      res.end();
    });
    const thread=await openLangGraphThread(target,signal());
    const result=await thread.chat("请回答",signal());
    expect(result.answer).toBe("新答案");
    const nodes=result.process!.nodes;
    expect(result.process!.status).toBe("available");
    expect(nodes.map(n=>n.name)).toEqual(["自定义子图","生成结论"]);
    expect(nodes[1]).toMatchObject({parentId:nodes[0]!.id,durationMs:250,status:"completed",model:"assistant-model",usage:{total_tokens:19}});
    expect(JSON.stringify(nodes)).not.toMatch(/private-thought|hidden-system|hidden-key|private-metadata/);
  });

  it("preserves partial node evidence when transport ends before completion without invoking the graph again", async () => {
    let runs=0;
    const target=await agentServer((req,res,body)=>{
      if(req.url?.endsWith("/threads")) return res.end(JSON.stringify({thread_id:body.thread_id}));
      runs++;
      res.setHeader("content-type","text/event-stream");
      res.end(frame("debug",{type:"task",payload:{id:"partial",name:"检索"}})
        +frame("values",{messages:[...body.input.messages,{role:"assistant",content:"暂时"}]}));
    });
    const thread=await openLangGraphThread(target,signal());
    await expect(thread.chat("查询",signal())).rejects.toMatchObject({
      unknown:true,process:{status:"partial",nodes:[{name:"检索",status:"unknown"}]},
    });
    expect(runs).toBe(1);
  });

  it("uses the wait route only when the server explicitly rejects the stream method",async ()=>{
    const routes:string[]=[];
    const target=await agentServer((req,res,body)=>{
      routes.push(req.url!);
      if(req.url?.endsWith("/threads")) return res.end(JSON.stringify({thread_id:body.thread_id}));
      if(req.url?.endsWith("/stream")) {res.writeHead(405);return res.end();}
      res.end(JSON.stringify({messages:[...body.input.messages,{role:"assistant",content:"legacy"}]}));
    });
    const thread=await openLangGraphThread(target,signal());
    expect(await thread.chat("hello",signal())).toMatchObject({answer:"legacy"});
    expect(routes.map(r=>r.split("/").at(-1))).toEqual(["threads","stream","wait"]);
  });
});
