export function redactEvaluationText(text: string, secrets: readonly string[]) {
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[已隐藏]");
  return text.replace(
    /\bBearer\s+[A-Za-z0-9._~+/-]{8,}={0,2}/giu,
    "Bearer [已隐藏]",
  );
}
