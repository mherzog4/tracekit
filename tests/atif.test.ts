import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { validateAtifText } from "../src/atif/validator.ts"

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures/atif", name), "utf8")

describe("ATIF v2.0 validator", () => {
  test("accepts the spec paired trajectories example", () => {
    const result = validateAtifText(fixture("minimal.atif.jsonl"))
    expect(result.ok).toBe(true)
    expect(result.document_type).toBe("trajectories")
    expect(result.document?.trajectories[0]?.steps).toHaveLength(3)
  })

  test("rejects missing line-1 meta", () => {
    const result = validateAtifText('{"type":"trajectory","trajectory_id":"t","trajectory":{"agent":{"name":"x"}}}\n')
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => /meta/i.test(issue.message))).toBe(true)
  })

  test("rejects non-contiguous step ids", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":2,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"user","content":[{"type":"text","text":"hi"}]}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":3,"source":"agent","content":[{"type":"text","text":"yo"}]}}',
    ].join("\n")
    const result = validateAtifText(text)
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => /contiguous/i.test(issue.message))).toBe(true)
  })

  test("rejects inclusive token invariant violations", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"text","text":"x"}],"metrics":{"input_tokens":10,"cache_read_tokens":8,"cache_write_tokens":8}}}',
    ].join("\n")
    const result = validateAtifText(text)
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => /Inclusive token/i.test(issue.message))).toBe(true)
  })

  test("rejects canonical.type without a matching payload", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"action","action_id":"c1"}],"actions":[{"action_id":"c1","name":"Bash","canonical":{"type":"shell_command"}}]}}',
    ].join("\n")
    const result = validateAtifText(text)
    expect(result.ok).toBe(false)
  })

  test("rejects empty event records", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      '{"type":"event","event":{}}',
    ].join("\n")
    const result = validateAtifText(text)
    expect(result.ok).toBe(false)
  })

  test("rejects trajectories missing canonical.type", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"action","action_id":"c1"}],"actions":[{"action_id":"c1","name":"Bash","canonical":{"shell_command":{"command":"ls"}}}]}}',
    ].join("\n")
    const result = validateAtifText(text)
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => /CanonicalAction.type/i.test(issue.message))).toBe(true)
  })
})
