import { Command, Options } from "@effect/cli";
import { Console, Effect, Option } from "effect";
import {
  DEFAULT_HOOK_MAX_RETRIES,
  DEFAULT_HOOK_TIMEOUT_MS,
  failOpenStderr,
  failOpenStdout,
  installHooks,
  parseHookTargets,
  printHookTemplates,
  runHook,
  uninstallHooks,
} from "../hooks/index";
import { HARNESS_NAMES } from "../adapters/registry";
import type { HarnessName } from "../model/types";
import { EXIT, formatError, toTracekitError, usageError } from "./errors";

const harnessChoice = HARNESS_NAMES;
const targetChoice = ["claude-code", "codex", "codex-cli", "pi", "herdr", "all"] as const;
const scopeChoice = ["user", "project"] as const;

const hookRunOptions = {
  path: Options.text("path").pipe(Options.optional),
  harness: Options.choice("harness", harnessChoice).pipe(Options.optional),
  sessionId: Options.text("session-id").pipe(Options.optional),
  out: Options.text("out").pipe(Options.withDefault(".tracekit")),
  timeoutMs: Options.integer("timeout-ms").pipe(Options.withDefault(DEFAULT_HOOK_TIMEOUT_MS)),
  feedback: Options.boolean("feedback").pipe(Options.withDefault(false)),
  continueOnFailure: Options.boolean("continue-on-failure").pipe(Options.withDefault(false)),
  maxRetries: Options.integer("max-retries").pipe(Options.withDefault(DEFAULT_HOOK_MAX_RETRIES)),
  noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
};

const hookInstallOptions = {
  target: Options.choice("target", targetChoice).pipe(Options.repeated),
  scope: Options.choice("scope", scopeChoice).pipe(Options.withDefault("user" as const)),
  timeoutMs: Options.integer("timeout-ms").pipe(Options.withDefault(DEFAULT_HOOK_TIMEOUT_MS)),
  json: Options.boolean("json").pipe(Options.withDefault(false)),
};

export const hookRunCommand = Command.make("run", hookRunOptions, (opts) => runHookCli(opts));

export const hookInstallCommand = Command.make("install", hookInstallOptions, (opts) =>
  runInstallCli("install", opts),
);

export const hookUninstallCommand = Command.make("uninstall", hookInstallOptions, (opts) =>
  runInstallCli("uninstall", opts),
);

export const hookPrintCommand = Command.make("print", hookInstallOptions, (opts) => runInstallCli("print", opts));

export const hookCommand = Command.make("hook", hookRunOptions, (opts) => runHookCli(opts)).pipe(
  Command.withSubcommands([hookRunCommand, hookInstallCommand, hookUninstallCommand, hookPrintCommand]),
);

function runHookCli(opts: {
  path: Option.Option<string>;
  harness: Option.Option<(typeof harnessChoice)[number]>;
  sessionId: Option.Option<string>;
  out: string;
  timeoutMs: number;
  feedback: boolean;
  continueOnFailure: boolean;
  maxRetries: number;
  noRedact: boolean;
}) {
  return Effect.tryPromise({
    try: async () => {
      if (opts.maxRetries < 0) {
        await writeFailOpen("usage", "--max-retries must be >= 0");
        return;
      }
      const started = Date.now();
      const stdinText = await readStdin(opts.timeoutMs);
      const remaining = Math.max(0, opts.timeoutMs - (Date.now() - started));
      const summary = await runHook({
        path: Option.isSome(opts.path) ? opts.path.value : undefined,
        harness: Option.isSome(opts.harness) ? (opts.harness.value as HarnessName) : undefined,
        sessionId: Option.isSome(opts.sessionId) ? opts.sessionId.value : undefined,
        out: opts.out,
        timeoutMs: remaining,
        feedback: opts.feedback || opts.continueOnFailure,
        maxRetries: opts.maxRetries,
        noRedact: opts.noRedact,
        stdinText,
        env: process.env,
        home: process.env["HOME"],
        cwd: process.cwd(),
      });
      const stderr = failOpenStderr(summary);
      if (stderr) process.stderr.write(stderr);
      await ConsoleLog(failOpenStdout(summary).trimEnd());
      process.exitCode = 0;
      if (summary.warning?.code === "timeout") process.exit(0);
    },
    catch: (error) => error,
  }).pipe(
    Effect.catchAll((error) =>
      Effect.sync(() => {
        const timedOut = error instanceof Error && (error.name === "AbortError" || /timed out/.test(error.message));
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `${JSON.stringify({
            ok: false,
            command: "hook",
            warning: { code: timedOut ? "timeout" : "hook_failed", message },
          })}\n`,
        );
        process.stdout.write("{}\n");
        process.exitCode = 0;
        if (timedOut) process.exit(0);
      }),
    ),
  );
}

function runInstallCli(
  action: "install" | "uninstall" | "print",
  opts: {
    target: ReadonlyArray<(typeof targetChoice)[number]>;
    scope: (typeof scopeChoice)[number];
    timeoutMs: number;
    json: boolean;
  },
) {
  return Effect.tryPromise({
    try: async () => {
      const targets = parseHookTargets(opts.target.length > 0 ? [...opts.target] : undefined);
      const options = {
        targets,
        scope: opts.scope,
        timeoutMs: opts.timeoutMs,
        home: process.env["HOME"],
        cwd: process.cwd(),
      };
      const result =
        action === "install"
          ? await installHooks(options)
          : action === "uninstall"
            ? await uninstallHooks(options)
            : await printHookTemplates(options);
      await ConsoleLog(JSON.stringify(result, null, 2));
    },
    catch: (error) => error,
  }).pipe(
    Effect.catchAll((error) =>
      Effect.sync(() => {
        const traced = toTracekitError(error instanceof Error && /unknown hook target/.test(error.message) ? usageError(error.message) : error);
        process.stderr.write(`${formatError(traced, opts.json || process.argv.includes("--json"))}\n`);
        process.exitCode = traced.exitCode ?? EXIT.failure;
      }),
    ),
  );
}

async function writeFailOpen(code: string, message: string): Promise<void> {
  process.stderr.write(`${JSON.stringify({ ok: false, command: "hook", warning: { code, message } })}\n`);
  await ConsoleLog("{}");
  process.exitCode = 0;
}

async function readStdin(timeoutMs: number): Promise<string> {
  if (process.stdin.isTTY) return "";
  if (timeoutMs <= 0) {
    const error = new Error(`hook timed out after ${timeoutMs}ms`);
    error.name = "AbortError";
    throw error;
  }
  const chunks: Buffer[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        for await (const chunk of process.stdin) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`hook timed out after ${timeoutMs}ms`);
          error.name = "AbortError";
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function ConsoleLog(text: string): Promise<void> {
  await Effect.runPromise(Console.log(text));
}