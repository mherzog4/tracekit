import { Command } from "@effect/cli";
import { NodeContext, NodeRuntime } from "@effect/platform-node";
import { Cause, Effect } from "effect";
import { rootCommand } from "./cli/commands";
import { EXIT, formatError, usageError } from "./cli/errors";
import { VERSION } from "./version";

process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) return;
  console.warn(warning);
});

const cli = Command.run(rootCommand, {
  name: "TraceKit",
  version: VERSION,
});

cli(process.argv).pipe(
  Effect.provide(NodeContext.layer),
  Effect.catchAllCause((cause) =>
    Effect.sync(() => {
      const json = process.argv.includes("--json");
      const message = Cause.pretty(cause);
      process.stderr.write(`${formatError(usageError(message), json)}\n`);
      process.exitCode = EXIT.usage;
    }),
  ),
  NodeRuntime.runMain,
);
