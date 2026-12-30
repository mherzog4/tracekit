import { describe, expect, test } from "bun:test";
import { validateAtifJsonl } from "../src/atif/validator";
import { readFixture } from "./helpers";

describe("ATIF v2.0 validator", () => {
  test("accepts the official session.atif.jsonl fixture", async () => {
    const text = await readFixture("atif", "session.atif.jsonl");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.documentType).toBe("trajectories");
  });

  test("rejects a missing header", () => {
    const result = validateAtifJsonl('{"type":"session","session_id":"s","session":{}}\n');
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "header")).toBe(true);
  });

  test("rejects non-contiguous steps", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":2,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"user","content":[{"type":"text","text":"hi"}]}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":3,"source":"agent","content":[{"type":"text","text":"yo"}]}}',
    ].join("\n");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "step_order")).toBe(true);
  });

  test("rejects cache tokens that violate inclusive accounting", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"text","text":"hi"}],"metrics":{"input_tokens":10,"cache_read_tokens":20}}}',
    ].join("\n");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "token_invariant")).toBe(true);
  });
});
