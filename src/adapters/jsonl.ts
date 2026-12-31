export interface JsonlParseResult {
  records: unknown[];
  tornFinalLine: boolean;
  skipped: number;
  skippedBlank: number;
  skippedMalformed: number;
}

export function parseJsonl(
  text: string,
  options: { tolerateTornFinalLine?: boolean } = {},
): JsonlParseResult {
  const tolerateTornFinalLine = options.tolerateTornFinalLine ?? true;
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines[rawLines.length - 1] === "" ? rawLines.slice(0, -1) : rawLines;
  const records: unknown[] = [];
  let tornFinalLine = false;
  let skippedBlank = 0;
  let skippedMalformed = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      skippedBlank += 1;
      continue;
    }
    try {
      records.push(JSON.parse(line));
    } catch {
      const isLast = i === lines.length - 1;
      if (tolerateTornFinalLine && isLast) {
        tornFinalLine = true;
        continue;
      }
      skippedMalformed += 1;
    }
  }

  return {
    records,
    tornFinalLine,
    skipped: skippedBlank + skippedMalformed,
    skippedBlank,
    skippedMalformed,
  };
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}
