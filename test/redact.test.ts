import { describe, expect, test } from "bun:test";
import { redactText } from "../src/redact/redact";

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
});
