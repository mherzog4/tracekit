import { describe, expect, test } from "bun:test";
import { redactJsonl, redactText } from "../src/redact/redact";
import { validateAtifJsonl } from "../src/atif/validator";

describe("redactor", () => {
  test("redacts secrets and home paths", () => {
    const input = [
      "AWS AKIAIOSFODNN7EXAMPLE",
      "token ghp_abcdefghijklmnopqrstuvwxyz1234",
      "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz",
      "path /home/alice/project/src/app",
      "win C:\\Users\\alice\\app",
      "Authorization: Bearer abcdefghijklmnop",
    ].join("\n");
    const result = redactText(input);
    expect(result.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz1234");
    expect(result.text).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(result.text).not.toContain("/home/alice/");
    expect(result.text).not.toContain("Users\\alice");
    expect(result.hits.length).toBeGreaterThan(0);
  });

  test("redacts quoted credentials", () => {
    const result = redactText('PASSWORD="hunter2 secret"');
    expect(result.text).not.toContain("hunter2 secret");
    expect(result.text).toContain("[REDACTED_SECRET]");
  });

  test("redacts JSONL fields without breaking row syntax", () => {
    const row = JSON.stringify({
      type: "step",
      trajectory_id: "t1",
      step: {
        step_id: 1,
        source: "agent",
        actions: [
          {
            action_id: "a1",
            name: "Grep",
            arguments: { pattern: "-----BEGIN RSA PRIVATE KEY-----" },
            output: [
              {
                type: "text",
                text: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
              },
            ],
          },
        ],
      },
    });
    const redacted = redactJsonl(row + "\n").text;
    expect(() => JSON.parse(redacted.trim())).not.toThrow();
    expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
    expect(redacted).not.toContain("-----END RSA PRIVATE KEY-----");
  });
});
