export interface TextDiff {
  path: string;
  kind: "edit" | "command";
  before: string;
  after: string;
  unified: string;
  sessionId: string;
  trajectoryId: string;
  stepId: number;
  actionId: string;
}

export function unifiedDiff(before: string, after: string, path: string): string {
  const left = splitLines(before);
  const right = splitLines(after);
  const ops = diffLines(left, right);
  const lines = [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${left.length} +1,${right.length} @@`];
  for (const op of ops) {
    if (op.kind === "equal") lines.push(` ${op.line}`);
    else if (op.kind === "delete") lines.push(`-${op.line}`);
    else lines.push(`+${op.line}`);
  }
  return lines.join("\n");
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\n$/, "").split("\n");
}

type DiffOp = { kind: "equal" | "delete" | "insert"; line: string };

function diffLines(left: string[], right: string[]): DiffOp[] {
  const rows = left.length;
  const cols = right.length;
  const table: number[][] = Array.from({ length: rows + 1 }, () => Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] =
        left[i] === right[j] ? (table[i + 1]![j + 1] ?? 0) + 1 : Math.max(table[i + 1]![j] ?? 0, table[i]![j + 1] ?? 0);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      ops.push({ kind: "equal", line: left[i]! });
      i += 1;
      j += 1;
    } else if ((table[i + 1]![j] ?? 0) >= (table[i]![j + 1] ?? 0)) {
      ops.push({ kind: "delete", line: left[i]! });
      i += 1;
    } else {
      ops.push({ kind: "insert", line: right[j]! });
      j += 1;
    }
  }
  while (i < rows) {
    ops.push({ kind: "delete", line: left[i]! });
    i += 1;
  }
  while (j < cols) {
    ops.push({ kind: "insert", line: right[j]! });
    j += 1;
  }
  return ops;
}
