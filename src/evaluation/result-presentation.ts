// Display only: never changes the stored input or the target request.
export function readableQuestion(raw: string | null | undefined) {
  if (!raw) return { text: "", turns: 0 };
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && "messages" in value &&
        Array.isArray(value.messages) && value.messages.length &&
        value.messages.every((m: unknown) => m && typeof m === "object" &&
          "role" in m && ["user", "assistant", "system"].includes(String(m.role)) &&
          "content" in m && typeof m.content === "string")) {
      const users = value.messages.filter((m) => m.role === "user");
      if (users.length) return { text: users[0].content as string, turns: users.length };
    }
  } catch { /* Ordinary text stays ordinary text. */ }
  return { text: raw, turns: 0 };
}
export function plainAnswer(text: string) {
  return text.replace(/!?\[([^\]]+)\]\([^\n)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6} /gm, "").replace(/\s+/g, " ").trim();
}

// Legacy case revisions wrap text and metadata entries; unwrap only these known shapes.
export function storedReferenceText(value: unknown): string {
  if (value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === 1 && "text" in value && typeof value.text === "string") value = value.text;
  return typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
}
export function storedMetadata(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === 1 && "entries" in value && Array.isArray(value.entries) &&
      value.entries.every(entry => entry && typeof entry === "object" && typeof entry.key === "string" && "value" in entry))
    return value.entries;
  return value;
}
