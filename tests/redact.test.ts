import { describe, expect, test } from "bun:test"
import { redactDocument, redactText, redactUnknownValue } from "../src/redact/redactor.ts"
import type { AtifDocument } from "../src/atif/types.ts"

describe("secret and path redactor", () => {
  test("masks API keys, tokens, private keys, env secrets, and home paths", () => {
    const home = "/home/alice"
    const input = [
      "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz1234",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
      "ghp_abcdefghijklmnopqrstuvwxyz1234",
      "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      `${home}/project/src/index.ts`,
    ].join("\n")
    const output = redactText(input, { home, username: "alice" })
    expect(output).not.toContain("sk-abcdefghijklmnopqrstuvwxyz1234")
    expect(output).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz1234")
    expect(output).not.toContain("BEGIN PRIVATE KEY")
    expect(output.includes("[REDACTED_API_KEY]") || output.includes("[REDACTED_SECRET]")).toBe(true)
    expect(output).toContain("[REDACTED_GITHUB_TOKEN]")
    expect(output).toContain("[REDACTED_PRIVATE_KEY]")
    expect(output).toContain("~/project/src/index.ts")
  })

  test("redacts secret-named structured fields and compaction summaries", () => {
    const structured = redactUnknownValue({ password: "hunter2", nested: { api_key: "plain-secret" } }) as {
      password: string
      nested: { api_key: string }
    }
    expect(structured.password).toBe("[REDACTED_SECRET]")
    expect(structured.nested.api_key).toBe("[REDACTED_SECRET]")

    const doc: AtifDocument = {
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
      sessions: [],
      trajectories: [
        {
          record: {
            type: "trajectory",
            trajectory_id: "t1",
            trajectory: {
              agent: { name: "demo" },
              extensions: { "io.github.mherzog4.tracekit.source": { path: "/home/alice/secret.jsonl" } },
            },
          },
          steps: [
            {
              type: "step",
              trajectory_id: "t1",
              step: {
                step_id: 1,
                source: "system",
                content: [{ type: "text", text: "summary" }],
                compaction: { summary: "token sk-abcdefghijklmnopqrstuvwxyz1234 at /home/alice/app" },
              },
            },
          ],
        },
      ],
      extensions: [],
    }
    const redacted = redactDocument(doc, { home: "/home/alice", username: "alice" }).document
    const summary = redacted.trajectories[0]?.steps[0]?.step.compaction?.summary ?? ""
    expect(summary).not.toContain("sk-abcdefghijklmnopqrstuvwxyz1234")
    expect(JSON.stringify(redacted)).not.toContain("/home/alice")
  })
})
