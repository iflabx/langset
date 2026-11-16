import { redactEvaluationText } from "./redaction.js";
import { isPlainObject } from "../server/support.js";
// Only expose display fields. Never relay provider metadata or credentials wholesale.
export function sanitizeProcessValue(
  value: unknown,
  secrets: readonly string[],
  depth = 0,
  onTruncate?: () => void,
): unknown {
  if (depth > 12) {
    onTruncate?.();
    return "内容层级过深，已截断";
  }
  if (typeof value === "string") {
    const safe = redactEvaluationText(value, secrets);
    if (safe.length > 32000) onTruncate?.();
    return safe.slice(0, 32000) + (safe.length > 32000 ? "\n…内容已截断" : "");
  }
  if (Array.isArray(value)) {
    if (value.length > 200) onTruncate?.();
    return value
      .slice(0, 200)
      .map((v) => sanitizeProcessValue(v, secrets, depth + 1, onTruncate));
  }
  if (isPlainObject(value)) {
    if (Object.keys(value).length > 200) onTruncate?.();
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 200)
        .map(([key, v]) => [
          redactEvaluationText(key, secrets),
          /(?:^|[_.-])(?:authorization|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token)(?:$|[_.-])/iu.test(
            key,
          )
            ? "[已隐藏]"
            : sanitizeProcessValue(v, secrets, depth + 1, onTruncate),
        ]),
    );
  }
  return value;
}
