import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { parseCodexSession } from "../src/adapters/codex-cli";
import { parsePiSession } from "../src/adapters/pi";
import { sessionToAtifJsonl, sessionsToAtifJsonl } from "../src/atif/document";
import { validateAtifJsonl } from "../src/atif/validator";
import { runDetectors } from "../src/detectors/index";
import { sessionsToEvalJsonl } from "../src/export/evals";
import { redactJsonl, redactText, redactValue, scanJsonl, scanText, scanValue } from "../src/redact/redact";
import { buildReport } from "../src/report/report";
import { FIXTURES, readFixture } from "./helpers";

const SYNTHETIC = {
  aws: ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
  awsTemp: ["ASIA", "IOSFODNN7EXAMPLE"].join(""),
  github: ["ghp", "abcdefghijklmnopqrstuvwxyz1234"].join("_"),
  jwt: ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "signature"].join("."),
  google: ["AIza", "SyA-1234567890abcdefghijklmnopqrstu"].join(""),
  huggingFace: ["hf", "abcdefghijklmnopqrstuvwxyz1234"].join("_"),
  npm: ["npm", "abcdefghijklmnopqrstuvwxyz1234567890abcd"].join("_"),
  stripe: ["sk", "live", "abcdefghijklmnopqrstuvwxyz"].join("_"),
  openai: ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"),
  slack: ["xoxb", "1234567890", "abcdef"].join("-"),
};

const SECRET_CASES: Array<{ name: string; input: string; leaked: string }> = [
  { name: "aws permanent key", input: `AWS ${SYNTHETIC.aws}`, leaked: SYNTHETIC.aws },
  { name: "aws temporary key", input: `temp ${SYNTHETIC.awsTemp}`, leaked: SYNTHETIC.awsTemp },
  { name: "github token", input: `token ${SYNTHETIC.github}`, leaked: SYNTHETIC.github },
  { name: "jwt", input: `jwt ${SYNTHETIC.jwt}`, leaked: SYNTHETIC.jwt.slice(0, 36) },
  { name: "google api key", input: `google ${SYNTHETIC.google}`, leaked: SYNTHETIC.google },
  { name: "hugging face", input: SYNTHETIC.huggingFace, leaked: SYNTHETIC.huggingFace },
  { name: "npm token", input: SYNTHETIC.npm, leaked: SYNTHETIC.npm },
  { name: "stripe live", input: `stripe ${SYNTHETIC.stripe}`, leaked: SYNTHETIC.stripe },
  { name: "openai key", input: `OPENAI_API_KEY=${SYNTHETIC.openai}`, leaked: SYNTHETIC.openai },
  { name: "slack token", input: `slack ${SYNTHETIC.slack}`, leaked: SYNTHETIC.slack },
  { name: "bearer", input: "Authorization: Bearer abcdefghijklmnop", leaked: "abcdefghijklmnop" },
  { name: "basic auth", input: "Authorization: Basic dXNlcjpwYXNzd29yZA==", leaked: "dXNlcjpwYXNzd29yZA==" },
  { name: "cookie", input: "Cookie: session=supersecretcookie", leaked: "supersecretcookie" },
  { name: "url credentials", input: "postgres://alice:hunter2@db.internal:5432/app", leaked: "hunter2" },
  { name: "quoted password", input: 'PASSWORD="hunter2 secret"', leaked: "hunter2 secret" },
];

const PATH_CASES: Array<{ name: string; input: string; leaked: string; kept?: string }> = [
  { name: "linux home", input: "/home/alice/project/src/app.ts", leaked: "/home/alice/", kept: "src/app.ts" },
  { name: "macos home", input: "/Users/alice/project/src/app.ts", leaked: "/Users/alice/", kept: "src/app.ts" },
  { name: "root home", input: "/root/.ssh/id_rsa", leaked: "/root/", kept: ".ssh/id_rsa" },
  { name: "windows backslash", input: "C:\\Users\\alice\\app\\main.ts", leaked: "Users\\alice", kept: "main.ts" },
  { name: "windows forward slash", input: "C:/Users/Alice/app/main.ts", leaked: "Users/Alice", kept: "main.ts" },
  { name: "wsl", input: "/mnt/c/Users/alice/app/main.ts", leaked: "/Users/alice/", kept: "main.ts" },
  { name: "file url", input: "file:///home/alice/project/src/app.ts", leaked: "/home/alice/", kept: "src/app.ts" },
  { name: "url encoded", input: "%2Fhome%2Falice%2Fproject%2Fsrc%2Fapp.ts", leaked: "alice", kept: "app.ts" },
  { name: "username with spaces", input: "/home/alice smith/project/src/app.ts", leaked: "alice smith", kept: "src/app.ts" },
  { name: "claude encoded dir", input: ".claude/projects/-Users-alice-demo-app/sess.jsonl", leaked: "-Users-alice-", kept: "demo-app" },
  { name: "pi encoded dir", input: ".pi/agent/sessions/--home-alice-demo-app--/sess.jsonl", leaked: "--home-alice-", kept: "demo-app" },
];

describe("redactor", () => {
  test("redacts secrets and home paths", () => {
    const input = [
      `AWS ${SYNTHETIC.aws}`,
      `token ${SYNTHETIC.github}`,
      `OPENAI_API_KEY=${SYNTHETIC.openai}`,
      "path /home/alice/project/src/app",
      "win C:\\Users\\alice\\app",
      "Authorization: Bearer abcdefghijklmnop",
    ].join("\n");
    const result = redactText(input);
    expect(result.text).not.toContain(SYNTHETIC.aws);
    expect(result.text).not.toContain(SYNTHETIC.github);
    expect(result.text).not.toContain(SYNTHETIC.openai);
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

  test.each(SECRET_CASES)("redacts $name", ({ input, leaked }) => {
    const result = redactText(input);
    expect(result.text).not.toContain(leaked);
    expect(scanText(result.text)).toEqual([]);
  });

  test.each(PATH_CASES)("anonymizes $name", ({ input, leaked, kept }) => {
    const result = redactText(input);
    expect(result.text).not.toContain(leaked);
    expect(result.text).toContain("[REDACTED_USER]");
    if (kept) expect(result.text).toContain(kept);
  });

  test("redacts complete and truncated private keys", () => {
    const complete = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----";
    const truncated = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA";
    expect(redactText(complete).text).toBe("[REDACTED_PRIVATE_KEY]");
    expect(redactText(truncated).text).toBe("[REDACTED_PRIVATE_KEY]");
  });

  test("redacts emails and other PII but keeps allowlisted placeholders", () => {
    const result = redactText(
      "contact alice@company.com or call 415-555-2671; ssn 123-45-6789; card 4111 1111 1111 1111; placeholder user@example.com",
    );
    expect(result.text).not.toContain("alice@company.com");
    expect(result.text).not.toContain("415-555-2671");
    expect(result.text).not.toContain("123-45-6789");
    expect(result.text).not.toContain("4111 1111 1111 1111");
    expect(result.text).toContain("user@example.com");
    expect(result.text).toContain("[REDACTED_EMAIL]");
  });

  test("redacts structured secret keys and secrets inside keys", () => {
    const redacted = redactValue({
      password: "hunter2",
      api_key: "plain-value",
      "/home/alice/token": "visible",
      nested: { Authorization: "secret-header" },
      input_tokens: 12,
    });
    expect(redacted.password).toBe("[REDACTED_SECRET]");
    expect(redacted.api_key).toBe("[REDACTED_SECRET]");
    expect(Object.keys(redacted).some((key) => key.includes("/home/alice/"))).toBe(false);
    expect(redacted.nested.Authorization).toBe("[REDACTED_SECRET]");
    expect(redacted.input_tokens).toBe(12);
  });

  test("redacts every value from .env reads and writes", () => {
    const redacted = redactValue({
      name: "Read",
      arguments: { path: ".env" },
      output: [{ type: "text", text: "HOST=localhost\nFEATURE_FLAG=true\n" }],
    });
    expect(JSON.stringify(redacted)).not.toContain("localhost");
    expect(JSON.stringify(redacted)).not.toContain("FEATURE_FLAG=true");
    expect(redacted.arguments.path).toBe(".env");
  });

  test("preserves relative paths needed for diagnosis", () => {
    const result = redactText("edited src/auth.ts and ../shared/util.ts");
    expect(result.text).toContain("src/auth.ts");
    expect(result.text).toContain("../shared/util.ts");
  });

  test("is idempotent and keeps NDJSON valid", () => {
    const input = `${JSON.stringify({ text: "email alice@company.com path /home/alice/app", password: "hunter2" })}\n`;
    const once = redactJsonl(input);
    const twice = redactJsonl(once.text);
    expect(twice.text).toBe(once.text);
    expect(() => JSON.parse(once.text.trim())).not.toThrow();
    expect(scanJsonl(once.text)).toEqual([]);
  });

  test("keeps ATIF identifier references consistent", () => {
    const jsonl = [
      JSON.stringify({
        type: "meta",
        meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
      }),
      JSON.stringify({ type: "session", session_id: "/home/alice/sess", session: {} }),
      JSON.stringify({
        type: "trajectory",
        session_id: "/home/alice/sess",
        trajectory_id: "/home/alice/sess",
        trajectory: { agent: { name: "demo" }, child_trajectory_ids: ["/home/alice/child"] },
      }),
      JSON.stringify({
        type: "trajectory",
        session_id: "/home/alice/sess",
        trajectory_id: "/home/alice/child",
        trajectory: { parent_trajectory_id: "/home/alice/sess", agent: { name: "demo" } },
      }),
    ].join("\n");
    const redacted = redactJsonl(jsonl + "\n").text;
    const records = redacted
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const session = records[1] as { session_id: string };
    const parent = records[2] as { session_id: string; trajectory_id: string; trajectory: { child_trajectory_ids: string[] } };
    const child = records[3] as { session_id: string; trajectory: { parent_trajectory_id: string } };
    expect(session.session_id).toBe(parent.session_id);
    expect(parent.session_id).toBe(child.session_id);
    expect(parent.trajectory.child_trajectory_ids[0]).toBe((records[3] as { trajectory_id: string }).trajectory_id);
    expect(child.trajectory.parent_trajectory_id).toBe(parent.trajectory_id);
    expect(redacted).not.toContain("/home/alice/");
  });

  test("records ATIF modified_fields for redacted step content", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    const redacted = redactJsonl(sessionToAtifJsonl(session, runDetectors(session))).text;
    expect(redacted).toContain("modified_fields");
    expect(redacted).toContain("[REDACTED_API_KEY]");
    expect(validateAtifJsonl(redacted, { strict: true }).ok).toBe(true);
  });

  test("redacts ATIF and eval exports for every harness", async () => {
    const sessions = [
      parseClaudeCodeSession({
        sessionPath: join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
        sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
      }),
      parseCodexSession({
        path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
        text: await readFixture("codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
      }),
      parsePiSession({
        path: join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
        text: await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
      }),
    ];
    sessions[0]!.cwd = "/home/alice/demo-app";
    sessions[0]!.trajectories[0]!.steps[0]!.text +=
      ` contact alice@company.com jwt ${SYNTHETIC.jwt}`;
    const atif = redactJsonl(
      sessionsToAtifJsonl(sessions.map((session) => ({ session, findings: runDetectors(session) }))),
    ).text;
    const evals = redactJsonl(sessionsToEvalJsonl(sessions)).text;
    for (const body of [atif, evals]) {
      expect(body).not.toContain(SYNTHETIC.openai);
      expect(body).not.toContain("/home/alice/");
      expect(body).not.toContain("alice@company.com");
      expect(scanJsonl(body)).toEqual([]);
    }
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
  });

  test("redacts report evidence by default", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    const report = redactValue(buildReport([session], "2026-10-30T10:00:00Z"));
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(SYNTHETIC.openai);
    expect(serialized).not.toContain("/home/alice/");
  });

  test("scan findings never include matched values", () => {
    const findings = scanJsonl(`${JSON.stringify({ text: "alice@company.com", password: "hunter2" })}\n`);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding).toEqual({
        rule: finding.rule,
        line: finding.line,
        path: finding.path,
      });
      expect(JSON.stringify(finding)).not.toContain("alice@company.com");
      expect(JSON.stringify(finding)).not.toContain("hunter2");
    }
  });

  test("negative cases stay intact", () => {
    const input = [
      "src/app.ts",
      "user@example.com",
      "input_tokens=42",
      "sk-short",
      "[REDACTED_API_KEY]",
      "/home/[REDACTED_USER]/project",
    ].join("\n");
    const result = redactText(input);
    expect(result.text).toContain("src/app.ts");
    expect(result.text).toContain("user@example.com");
    expect(result.text).toContain("input_tokens=42");
    expect(result.text).toContain("sk-short");
    expect(scanText(result.text)).toEqual([]);
  });

  test("check-redaction accepts masked dotenv output", () => {
    const redacted = redactValue({
      name: "Read",
      arguments: { path: ".env" },
      output: [{ type: "text", text: "HOST=localhost\nFEATURE_FLAG=true\n" }],
    });
    expect(scanValue(redacted)).toEqual([]);
  });

  test("does not treat ordinary source assignments as dotenv data", () => {
    const source = "x = 1\ny = 2\nprint(x + y)\n";
    expect(redactText(source).text).toBe(source);
  });

  test("preserves unrelated URL encoding when anonymizing home paths", () => {
    const input = "curl https://example.test/search?q=home%20office; ls /home/alice/project";
    const result = redactText(input);
    expect(result.text).toContain("home%20office");
    expect(result.text).toContain("/home/[REDACTED_USER]/project");
    expect(result.text).not.toContain("/home/alice/");
  });

  test("does not swallow search commands that mention a PEM header", () => {
    const command = "rg -- '-----BEGIN RSA PRIVATE KEY-----' src/";
    expect(redactText(command).text).toBe(command);
  });

  test("keeps inherited argument names such as constructor", () => {
    const redacted = redactValue({ constructor: "Widget", toString: "label" });
    expect(redacted).toEqual({ constructor: "Widget", toString: "label" });
  });

  test("redacts dotenv values inside dashboard diff fields", () => {
    const redacted = redactValue({
      path: ".env",
      before: "HOST=db.internal\nPORT=5432\n",
      after: "HOST=db.internal\nPORT=5433\n",
      unified: "--- a/.env\n+++ b/.env\n@@ -1,2 +1,2 @@\n HOST=db.internal\n-PORT=5432\n+PORT=5433\n",
    });
    expect(JSON.stringify(redacted)).not.toContain("db.internal");
    expect(JSON.stringify(redacted)).not.toContain("5432");
    expect(JSON.stringify(redacted)).not.toContain("5433");
  });

  test("redacts dotenv values read through shell commands", () => {
    const redacted = redactValue({
      name: "Bash",
      arguments: { command: "cat .env" },
      output: [{ type: "text", text: "HOST=db.internal\n" }],
    });
    expect(JSON.stringify(redacted)).not.toContain("db.internal");
  });

  test("redacts multiline quoted dotenv values", () => {
    const redacted = redactValue({
      arguments: { path: ".env" },
      outputText: 'TOKEN="line1\nsuper-secret-continuation"\nHOST=localhost\n',
    });
    expect(JSON.stringify(redacted)).not.toContain("super-secret-continuation");
  });

  test("anonymizes a bare home path before a later slash-containing line", () => {
    const result = redactText("/home/alice\nsrc/app.ts");
    expect(result.text).toContain("/home/[REDACTED_USER]");
    expect(result.text).not.toContain("/home/alice");
    expect(result.text).toContain("src/app.ts");
  });

  test("pathological regex inputs stay linear", () => {
    const payload = `${"a".repeat(200_000)}\n${"-----BEGIN RSA PRIVATE KEY-----\n"}${"A".repeat(50_000)}\n${"1".repeat(50_000)}\n${"/home/"}${"a".repeat(20_000)}`;
    const started = Date.now();
    const result = redactText(payload);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1500);
    expect(result.text.length).toBeGreaterThan(0);
  });
});

describe("redaction check files", () => {
  test("scanJsonl flags residual secrets in an unredacted export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-redact-"));
    const file = join(dir, "raw.atif.jsonl");
    await writeFile(file, await readFile(join(FIXTURES, "atif", "session.atif.jsonl"), "utf8"));
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    await writeFile(file, sessionToAtifJsonl(session, runDetectors(session)));
    const findings = scanJsonl(await readFile(file, "utf8"));
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((finding) => finding.rule && finding.line > 0 && finding.path)).toBe(true);
  });
});
