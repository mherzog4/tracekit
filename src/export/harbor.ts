import { createHash } from "node:crypto";
import { mkdir, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { redactText } from "../redact/redact";
import { workspaceRelPath } from "./messages";
import type { EvalCase, HarborTaskFiles } from "./types";

const GRADE_PY = `#!/usr/bin/env python3
import json
import os
import subprocess
import sys

root = sys.argv[1]
checks_path = sys.argv[2]
with open(checks_path, encoding="utf-8") as handle:
    checks = json.load(handle)

def resolve(path: str) -> str:
    if os.path.isabs(path):
        return path
    return os.path.join(root, path)

failed = False
if not checks:
    sys.stderr.write("no gradable checks\\n")
    sys.exit(1)
for check in checks:
    kind = check.get("kind")
    path = check.get("path")
    if kind == "file_exists":
        ok = os.path.isfile(resolve(path))
    elif kind == "file_contains":
        target = resolve(path)
        ok = os.path.isfile(target) and check.get("text", "") in open(target, encoding="utf-8").read()
    elif kind == "file_equals":
        target = resolve(path)
        ok = os.path.isfile(target) and open(target, encoding="utf-8").read() == check.get("text", "")
    elif kind == "path_absent":
        ok = not os.path.exists(resolve(path))
    elif kind == "command_succeeds":
        result = subprocess.run(check.get("command", "false"), shell=True, cwd=root)
        ok = result.returncode == 0
    else:
        ok = False
    if not ok:
        sys.stderr.write(f"check failed: {check.get('id', kind)}\\n")
        failed = True

sys.exit(1 if failed else 0)
`;

export function evalCaseToHarborTask(evalCase: EvalCase): HarborTaskFiles {
  const taskId = harborTaskId(evalCase.id);
  const workspace = workspaceFiles(evalCase);
  const files: Record<string, string> = {
    "instruction.md": instructionMarkdown(evalCase),
    "task.toml": taskToml(taskId, evalCase),
    "environment/Dockerfile": dockerfile(Object.keys(workspace).length > 0),
    "tests/test.sh": testScript(),
    "tests/grade.py": GRADE_PY,
    "tests/checks.json": `${JSON.stringify(evalCase.expected.checks, null, 2)}\n`,
    "solution/solve.sh": solveScript(evalCase, workspace),
    "provenance.json": `${JSON.stringify(
      {
        schema_version: evalCase.schema_version,
        case_id: evalCase.id,
        session_id: evalCase.session_id,
        trajectory_id: evalCase.trajectory_id,
        harness: evalCase.harness,
        failure: evalCase.failure,
      },
      null,
      2,
    )}\n`,
  };
  for (const [path, text] of Object.entries(workspace)) {
    files[`environment/workspace/${path}`] = text;
  }
  return {
    taskId,
    files,
    executables: ["tests/test.sh", "tests/grade.py", "solution/solve.sh"],
  };
}

export async function writeHarborTasks(
  outDir: string,
  cases: EvalCase[],
  options: { redact?: boolean } = {},
): Promise<string[]> {
  const written: string[] = [];
  const redact = options.redact ?? true;
  const seen = new Map<string, string>();
  for (const evalCase of cases) {
    if (!evalCase.expected.gradable) continue;
    const task = evalCaseToHarborTask(evalCase);
    const previous = seen.get(task.taskId);
    if (previous && previous !== evalCase.id) {
      throw new Error(`Harbor task id collision for ${evalCase.id} and ${previous}`);
    }
    seen.set(task.taskId, evalCase.id);
    const taskDir = join(outDir, task.taskId);
    for (const [relative, body] of Object.entries(task.files)) {
      if (!isSafeRelativePath(relative)) {
        throw new Error(`refusing unsafe Harbor path ${relative}`);
      }
      const dest = join(taskDir, relative);
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      const text = redact ? redactText(body).text : body;
      await writeFile(dest, text, { mode: task.executables.includes(relative) ? 0o700 : 0o600 });
      if (task.executables.includes(relative)) await chmod(dest, 0o700);
    }
    written.push(taskDir);
  }
  return written;
}

export function harborTaskId(caseId: string): string {
  const digest = createHash("sha256").update(caseId).digest("hex").slice(0, 10);
  const slug = caseId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug.length > 0 ? slug : "tracekit-eval"}-${digest}`;
}

function instructionMarkdown(evalCase: EvalCase): string {
  const lines = [
    evalCase.instruction.trim() || "Complete the original coding task.",
    "",
    "## Context",
    "",
    evalCase.expected.outcome,
    "",
  ];
  if (evalCase.failure) {
    lines.push(`A previous attempt failed with \`${evalCase.failure.detector}\`: ${evalCase.failure.evidence}`, "");
  }
  if (evalCase.environment.hints.missing_paths.length > 0) {
    lines.push("Missing paths observed in the failed attempt:", "");
    for (const path of evalCase.environment.hints.missing_paths) lines.push(`- \`${path}\``);
    lines.push("");
  }
  lines.push("Work in `/app`. Satisfy the verifier checks for this task.", "");
  return lines.join("\n");
}

function taskToml(taskId: string, evalCase: EvalCase): string {
  return [
    'schema_version = "1.4"',
    "",
    "[task]",
    `name = "tracekit/${taskId}"`,
    `description = ${JSON.stringify(evalCase.expected.outcome)}`,
    'keywords = ["tracekit", "eval"]',
    "",
    "[metadata]",
    'category = "programming"',
    `difficulty = "${evalCase.kind === "failure" ? "medium" : "easy"}"`,
    "",
    "[verifier]",
    "timeout_sec = 120.0",
    "",
    "[agent]",
    "timeout_sec = 120.0",
    "",
    "[environment]",
    "build_timeout_sec = 600.0",
    "cpus = 1",
    "memory_mb = 2048",
    "storage_mb = 10240",
    "",
  ].join("\n");
}

function dockerfile(hasWorkspace: boolean): string {
  const lines = [
    "FROM ubuntu:24.04",
    "RUN apt-get update && apt-get install -y --no-install-recommends python3 bash && rm -rf /var/lib/apt/lists/*",
    "WORKDIR /app",
  ];
  if (hasWorkspace) lines.push("COPY workspace/ /app/");
  lines.push("");
  return lines.join("\n");
}

function testScript(): string {
  return `#!/bin/bash
set -euo pipefail
ROOT="\${APP_ROOT:-/app}"
LOG_DIR="\${VERIFIER_LOG_DIR:-/logs/verifier}"
TEST_DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$LOG_DIR"
if python3 "$TEST_DIR/grade.py" "$ROOT" "$TEST_DIR/checks.json"; then
  echo 1 > "$LOG_DIR/reward.txt"
else
  echo 0 > "$LOG_DIR/reward.txt"
  exit 1
fi
`;
}

function solveScript(evalCase: EvalCase, workspace: Record<string, string>): string {
  const lines = ["#!/bin/bash", "set -euo pipefail", 'ROOT="${APP_ROOT:-/app}"', 'mkdir -p "$ROOT"', 'cd "$ROOT"'];
  const expected = new Map<string, string>();
  for (const check of evalCase.expected.checks) {
    if ((check.kind === "file_equals" || check.kind === "file_contains") && check.path && check.text !== undefined) {
      expected.set(check.path, check.text);
    }
    if (check.kind === "file_exists" && check.path && !expected.has(check.path)) {
      expected.set(check.path, workspace[check.path] ?? "");
    }
  }
  for (const [path, text] of [...expected.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir) lines.push(`mkdir -p ${shellQuote(dir)}`);
    lines.push(
      `python3 -c ${shellQuote(`from pathlib import Path; Path(${JSON.stringify(path)}).write_text(${JSON.stringify(text)})`)}`,
    );
  }
  if (evalCase.expected.checks.some((check) => check.path === ".tracekit-verified")) {
    lines.push("touch .tracekit-verified");
  }
  lines.push("");
  return lines.join("\n");
}

function workspaceFiles(evalCase: EvalCase): Record<string, string> {
  const files: Record<string, string> = {};
  for (const step of evalCase.context.preceding_steps) {
    for (const call of step.tool_calls ?? []) {
      const rawPath = typeof call.arguments.path === "string" ? call.arguments.path : undefined;
      const path = rawPath ? workspaceRelPath(rawPath, evalCase.cwd) : undefined;
      const content =
        typeof call.arguments.content === "string"
          ? call.arguments.content
          : typeof call.arguments.contents === "string"
            ? call.arguments.contents
            : undefined;
      if (path && content !== undefined) files[path] = content;
    }
  }
  return files;
}

function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
