export const chatFormat = "chat-messages-v1";
export const chatCsvFields = ["input", "expected_output", "metadata"] as const;
export const chatTurnLimit = 10;

export type ChatInput = {
  messages: { role: "user"; content: string }[];
};

export type ChatCase = {
  input: ChatInput;
  metadata: Record<string, unknown>;
  /** Reserved names can be ordinary data on a question selected from a text file. */
  metadataMode?: "literal";
};

export const messagesVersionFormat = "messages-v1";

export function singleTurnInput(question: string): ChatInput {
  return { messages: [{ role: "user", content: question }] };
}

export function chatCsv(records: (ChatCase & { expectedOutput: string })[]) {
  const row = (values: string[]) =>
    values.map((value) => '"' + value.replaceAll('"', '""') + '"').join(",");
  return chatCsvFields.join(",") + "\r\n" + records.map((record) =>
    row([JSON.stringify(record.input), record.expectedOutput, JSON.stringify(record.metadata)]),
  ).join("\r\n") + "\r\n";
}

export function chatTemplate(multiturn: boolean) {
  const input: ChatInput = {
    messages: [{ role: "user", content: "演示办公室什么时候开放？" }],
  };
  if (multiturn)
    input.messages.push({ role: "user", content: "如果当面办理，应该去哪里？" });
  return chatCsv([{
    input,
    expectedOutput: multiturn ? "给出演示地点。" : "说明演示开放时间。",
    metadata: { case_id: "demo-001" },
  }]);
}

// Detect an explicit chat envelope, never guess from keywords in prose.
export function isSerializedChatInput(value:unknown):boolean {
 if(typeof value!=='string')return false;
 try {const parsed:unknown=JSON.parse(value);return !!parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&Object.hasOwn(parsed,'messages');}catch{return false;}
}
