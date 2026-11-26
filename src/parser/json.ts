export function parserError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

export function parseJson(source: string): unknown {
  let offset = 0;
  const skipWhitespace = () => {
    while (/\s/u.test(source[offset] ?? "")) offset += 1;
  };
  const readString = (): string => {
    const start = offset;
    offset += 1;
    while (offset < source.length) {
      if (source[offset] === "\\") {
        offset += 2;
      } else if (source[offset] === '"') {
        offset += 1;
        return JSON.parse(source.slice(start, offset)) as string;
      } else {
        offset += 1;
      }
    }
    throw new SyntaxError("Unterminated JSON string");
  };
  const readValue = (depth: number): void => {
    if (depth > 256) throw parserError("json_nesting_too_deep");
    skipWhitespace();
    if (source[offset] === "{") {
      offset += 1;
      skipWhitespace();
      const keys = new Set<string>();
      if (source[offset] === "}") {
        offset += 1;
        return;
      }
      while (offset < source.length) {
        if (source[offset] !== '"')
          throw new SyntaxError("Expected JSON object key");
        const keyOffset = offset;
        const key = readString();
        if (keys.has(key)) throw Object.assign(parserError("duplicate_field_name"), { offset: keyOffset, key });
        keys.add(key);
        skipWhitespace();
        if (source[offset] !== ":") throw new SyntaxError("Expected colon");
        offset += 1;
        readValue(depth + 1);
        skipWhitespace();
        if (source[offset] === "}") {
          offset += 1;
          return;
        }
        if (source[offset] !== ",") throw new SyntaxError("Expected comma");
        offset += 1;
        skipWhitespace();
      }
      throw new SyntaxError("Unterminated JSON object");
    }
    if (source[offset] === "[") {
      offset += 1;
      skipWhitespace();
      if (source[offset] === "]") {
        offset += 1;
        return;
      }
      while (offset < source.length) {
        readValue(depth + 1);
        skipWhitespace();
        if (source[offset] === "]") {
          offset += 1;
          return;
        }
        if (source[offset] !== ",") throw new SyntaxError("Expected comma");
        offset += 1;
      }
      throw new SyntaxError("Unterminated JSON array");
    }
    if (source[offset] === '"') {
      readString();
      return;
    }
    const token = source
      .slice(offset)
      .match(
        /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u,
      )?.[0];
    if (!token) throw new SyntaxError("Invalid JSON value");
    if (
      /^-?(?:0|[1-9]\d*)$/u.test(token) &&
      !Number.isSafeInteger(Number(token))
    ) {
      throw parserError("unsafe_json_integer");
    }
    offset += token.length;
  };

  try {
    readValue(0);
    skipWhitespace();
    if (offset !== source.length) throw new SyntaxError("Trailing JSON content");
    return JSON.parse(source);
  } catch (error) {
    if (error instanceof Error && !("offset" in error)) Object.assign(error, { offset });
    throw error;
  }
}
