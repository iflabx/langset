import { isPlainObject } from "../server/support.js";
import { sanitizeProcessValue } from "./process-value.js";

const publicFields = new Set([
  "messages",
  "question",
  "answer",
  "input",
  "output",
  "result",
  "text",
  "query",
]);

export function graphMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block: unknown) => {
      if (typeof block === "string") return [block];
      return isPlainObject(block) &&
        block.type === "text" &&
        typeof block.text === "string"
        ? [block.text]
        : [];
    })
    .join("");
}

export function graphDisplayValue(
  value: unknown,
  secrets: readonly string[],
  onTruncate?: () => void,
): unknown {
  const string = (text: string) =>
    sanitizeProcessValue(
      text.replace(
        /<(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu,
        "",
      ),
      secrets,
      0,
      onTruncate,
    );
  function project(input: unknown, depth: number): unknown {
    if (depth > 8) {
      onTruncate?.();
      return null;
    }
    if (typeof input === "string") return string(input);
    if (typeof input === "number" || typeof input === "boolean") return input;
    if (Array.isArray(input)) {
      if (input.length > 100) onTruncate?.();
      return input.slice(0, 100).flatMap((item: unknown) => {
        // Older task streams encode state writes as [channel, value] tuples.
        if (
          Array.isArray(item) &&
          item.length === 2 &&
          typeof item[0] === "string"
        ) {
          return publicFields.has(item[0])
            ? [{ [item[0]]: project(item[1], depth + 1) }]
            : [];
        }
        const safe = project(item, depth + 1);
        return safe === null ? [] : [safe];
      });
    }
    if (!isPlainObject(input)) return null;
    const role = input.role ?? input.type;
    if (typeof role === "string") {
      if (["user", "human", "assistant", "ai"].includes(role)) {
        const visible: Record<string, unknown> = {
          role,
          content: string(graphMessageText(input.content)),
        };
        if (Array.isArray(input.tool_calls)) {
          visible.tools = input.tool_calls
            .slice(0, 50)
            .flatMap((t: unknown) =>
              isPlainObject(t) && typeof t.name === "string"
                ? [string(t.name)]
                : [],
            );
        }
        return visible;
      }
      if (role === "tool")
        return {
          role,
          ...(typeof input.name === "string" && { name: string(input.name) }),
        };
      return null;
    }
    const visible: Record<string, unknown> = {};
    for (const key of publicFields) {
      if (Object.hasOwn(input, key))
        visible[key] = project(input[key], depth + 1);
    }
    return Object.keys(visible).length ? visible : null;
  }
  return project(value, 0);
}

export function graphModelInfo(result: unknown): {
  model: unknown;
  usage: unknown;
} {
  let messages: unknown = isPlainObject(result) ? result.messages : undefined;
  if (Array.isArray(result)) {
    const write = result.find((v) => Array.isArray(v) && v[0] === "messages");
    messages = write?.[1];
  }
  const answers = Array.isArray(messages) ? messages : [messages];
  const ai: unknown = answers.findLast((m) => {
    if (!isPlainObject(m)) return false;
    const role = m.type ?? m.role;
    return role === "ai" || role === "assistant";
  });
  if (!isPlainObject(ai)) return { model: null, usage: null };
  const meta = isPlainObject(ai.response_metadata) ? ai.response_metadata : {};
  const model = meta.model_name ?? meta.model;
  const counts = isPlainObject(ai.usage_metadata)
    ? ai.usage_metadata
    : meta.token_usage;
  const usage: Record<string, number> = {};
  if (isPlainObject(counts)) {
    for (const k of [
      "input_tokens",
      "output_tokens",
      "total_tokens",
      "prompt_tokens",
      "completion_tokens",
    ]) {
      if (
        typeof counts[k] === "number" &&
        Number.isSafeInteger(counts[k]) &&
        counts[k] >= 0
      )
        usage[k] = counts[k];
    }
  }
  return {
    model: typeof model === "string" && model.length <= 256 ? model : null,
    usage: Object.keys(usage).length ? usage : null,
  };
}
