import { describe, expect, test } from "bun:test"
import { redactText } from "../src/redact/redactor.ts"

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
})
