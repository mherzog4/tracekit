#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { join } from "node:path";

interface TaskCatalog {
  task_count: number;
  harnesses: string[];
  optional_harnesses: string[];
  tasks: Array<{ id: string; title: string; prompt: string }>;
}

const catalog = JSON.parse(
  await readFile(join(import.meta.dir, "../benchmarks/atlas/corpora/tasks.json"), "utf8"),
) as TaskCatalog;

if (catalog.tasks.length !== 50 || catalog.task_count !== 50) {
  throw new Error(`expected 50 comparable tasks, found ${catalog.tasks.length}`);
}

const runs = [];
for (const harness of catalog.harnesses) {
  for (const task of catalog.tasks) {
    runs.push({
      harness,
      task_id: task.id,
      title: task.title,
      prompt: task.prompt,
      suggested_session_path: `atlas-runs/${harness}/${task.id}.jsonl`,
    });
  }
}

console.log(
  JSON.stringify(
    {
      schema_version: "tracekit.atlas.run-plan.v1",
      task_count: catalog.tasks.length,
      harnesses: catalog.harnesses,
      optional_harnesses: catalog.optional_harnesses,
      run_count: runs.length,
      runs,
    },
    null,
    2,
  ),
);
