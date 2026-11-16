/**
 * Keep the answer inside an object so Langfuse v3 cannot interpret a
 * JSON-looking top-level string as a number, boolean, object or null.
 * Pass a JSON-compatible value. Apply this only to LangSet's versioned mapping, not external datasets.
 */
export function encodeLangfuseAnswer<T>(answer: T): { answer: T } | undefined {
  return answer === undefined ? undefined : { answer };
}

export function readLangfuseAnswer(value: unknown): unknown {
  // An omitted Langfuse column can be absent or null. A present null answer
  // remains inside its object and is distinct from both absence and text.
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || !Object.hasOwn(value, "answer")) {
    throw new Error("evaluation_langfuse_answer_invalid");
  }
  return (value as { answer: unknown }).answer;
}
