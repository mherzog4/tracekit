import { chmod, mkdir, readdir, readFile, rmdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { writeFileAtomic } from "../io/atomic";
import {
  claudeSettingsSnippet,
  codexHooksSnippet,
  defaultHookArgv,
  herdrHookScript,
  herdrPluginManifest,
  hookRunArgv,
  isTracekitHookCommand,
  piExtensionSource,
  shellCommand,
  targetPaths,
} from "./templates";
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  HOOK_TARGETS,
  type HookInstallResult,
  type HookScope,
  type HookTarget,
} from "./types";

export interface HookInstallOptions {
  targets?: HookTarget[];
  scope?: HookScope;
  home?: string;
  cwd?: string;
  timeoutMs?: number;
  argv?: string[];
}

export async function printHookTemplates(options: HookInstallOptions = {}): Promise<HookInstallResult> {
  const resolved = resolveInstall(options);
  const templates: Record<string, unknown> = {};
  const files: HookInstallResult["files"] = [];
  for (const target of resolved.targets) {
    const paths = targetPaths(target, resolved.scope, resolved.home, resolved.cwd);
    files.push(...paths.map((path) => ({ target, path, changed: false })));
    templates[target] = templateFor(target, resolved);
  }
  return {
    ok: true,
    command: "hook",
    action: "print",
    scope: resolved.scope,
    targets: resolved.targets,
    files,
    templates,
  };
}

export async function installHooks(options: HookInstallOptions = {}): Promise<HookInstallResult> {
  const resolved = resolveInstall(options);
  const files: HookInstallResult["files"] = [];
  for (const target of resolved.targets) {
    files.push(...(await installTarget(target, resolved)));
  }
  return {
    ok: true,
    command: "hook",
    action: "install",
    scope: resolved.scope,
    targets: resolved.targets,
    files,
  };
}

export async function uninstallHooks(options: HookInstallOptions = {}): Promise<HookInstallResult> {
  const resolved = resolveInstall(options);
  const files: HookInstallResult["files"] = [];
  for (const target of resolved.targets) {
    files.push(...(await uninstallTarget(target, resolved)));
  }
  return {
    ok: true,
    command: "hook",
    action: "uninstall",
    scope: resolved.scope,
    targets: resolved.targets,
    files,
  };
}

function resolveInstall(options: HookInstallOptions) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const argv = hookRunArgv(options.argv ?? defaultHookArgv(), timeoutMs);
  return {
    targets: options.targets && options.targets.length > 0 ? options.targets : [...HOOK_TARGETS],
    scope: options.scope ?? "user",
    home: options.home ?? homedir(),
    cwd: options.cwd ?? process.cwd(),
    timeoutMs,
    argv,
    command: shellCommand(argv),
  };
}

function templateFor(target: HookTarget, resolved: ReturnType<typeof resolveInstall>): unknown {
  if (target === "claude-code") return claudeSettingsSnippet(resolved.command, resolved.timeoutMs);
  if (target === "codex") return codexHooksSnippet(resolved.command, resolved.timeoutMs);
  if (target === "pi") return { path: targetPaths("pi", resolved.scope, resolved.home, resolved.cwd)[0], source: piExtensionSource(resolved.argv) };
  return {
    manifest: herdrPluginManifest(),
    script: herdrHookScript(resolved.command),
    link: `herdr plugin link ${dirname(targetPaths("herdr", resolved.scope, resolved.home, resolved.cwd)[0]!)}`,
  };
}

async function installTarget(
  target: HookTarget,
  resolved: ReturnType<typeof resolveInstall>,
): Promise<HookInstallResult["files"]> {
  if (target === "claude-code" || target === "codex") {
    const path = targetPaths(target, resolved.scope, resolved.home, resolved.cwd)[0]!;
    const existing = await readJson(path);
    const next =
      target === "claude-code"
        ? mergeStopHook(existing, resolved.command, resolved.timeoutMs, false)
        : mergeStopHook(existing, resolved.command, resolved.timeoutMs, true);
    await writeJson(path, next);
    return [{ target, path, changed: true }];
  }
  if (target === "pi") {
    const path = targetPaths(target, resolved.scope, resolved.home, resolved.cwd)[0]!;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFileAtomic(path, piExtensionSource(resolved.argv), 0o600);
    return [{ target, path, changed: true }];
  }
  const paths = targetPaths(target, resolved.scope, resolved.home, resolved.cwd);
  const manifest = paths[0]!;
  const script = paths[1]!;
  await mkdir(dirname(manifest), { recursive: true, mode: 0o700 });
  await writeFileAtomic(manifest, herdrPluginManifest(), 0o600);
  await writeFileAtomic(script, herdrHookScript(resolved.command), 0o700);
  await chmod(script, 0o700).catch(() => undefined);
  return [
    { target, path: manifest, changed: true },
    { target, path: script, changed: true },
  ];
}

async function uninstallTarget(
  target: HookTarget,
  resolved: ReturnType<typeof resolveInstall>,
): Promise<HookInstallResult["files"]> {
  if (target === "claude-code" || target === "codex") {
    const path = targetPaths(target, resolved.scope, resolved.home, resolved.cwd)[0]!;
    const info = await stat(path).catch(() => undefined);
    if (!info) return [{ target, path, changed: false }];
    const existing = await readJson(path);
    const next = removeStopHook(existing);
    await writeJson(path, next);
    return [{ target, path, changed: true }];
  }
  const paths = targetPaths(target, resolved.scope, resolved.home, resolved.cwd);
  const files: HookInstallResult["files"] = [];
  for (const path of paths) {
    const info = await stat(path).catch(() => undefined);
    if (!info) {
      files.push({ target, path, changed: false });
      continue;
    }
    await unlink(path);
    files.push({ target, path, changed: true });
  }
  if (target === "herdr") {
    const dir = dirname(paths[0]!);
    const remaining = await readdir(dir).catch(() => undefined);
    if (remaining && remaining.length === 0) {
      await rmdir(dir).catch(() => undefined);
    }
  }
  return files;
}

function mergeStopHook(
  existing: Record<string, unknown>,
  command: string,
  timeoutMs: number,
  codex: boolean,
): Record<string, unknown> {
  const next = { ...existing };
  if (codex && typeof next["description"] !== "string") {
    next["description"] = "TraceKit post-run analysis";
  }
  const hooks = asRecord(next["hooks"]);
  const stop = Array.isArray(hooks["Stop"]) ? [...(hooks["Stop"] as unknown[])] : [];
  const cleaned: unknown[] = stop
    .map((group) => stripTracekitHandlers(group))
    .filter((group) => group !== undefined);
  const snippet = (codex ? codexHooksSnippet(command, timeoutMs) : claudeSettingsSnippet(command, timeoutMs)) as {
    hooks: { Stop: unknown[] };
  };
  cleaned.push(...snippet.hooks.Stop);
  hooks["Stop"] = cleaned;
  next["hooks"] = hooks;
  return next;
}

function removeStopHook(existing: Record<string, unknown>): Record<string, unknown> {
  const next = { ...existing };
  const hooks = asRecord(next["hooks"]);
  if (!Array.isArray(hooks["Stop"])) return next;
  const cleaned: unknown[] = (hooks["Stop"] as unknown[])
    .map((group) => stripTracekitHandlers(group))
    .filter((group) => group !== undefined);
  if (cleaned.length > 0) hooks["Stop"] = cleaned;
  else delete hooks["Stop"];
  if (Object.keys(hooks).length > 0) next["hooks"] = hooks;
  else delete next["hooks"];
  return next;
}

function stripTracekitHandlers(group: unknown): unknown | undefined {
  if (!group || typeof group !== "object") return group;
  const record = { ...(group as Record<string, unknown>) };
  if (!Array.isArray(record["hooks"])) return record;
  const hooks = (record["hooks"] as unknown[]).filter((handler) => {
    if (!handler || typeof handler !== "object") return true;
    const recordHandler = handler as Record<string, unknown>;
    return !isTracekitHookCommand(recordHandler["command"], recordHandler["statusMessage"]);
  });
  if (hooks.length === 0) return undefined;
  record["hooks"] = hooks;
  return record;
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${path}`);
  }
  return parsed as Record<string, unknown>;
}

async function writeJson(path: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

export function parseHookTargets(values: readonly string[] | undefined): HookTarget[] | undefined {
  if (!values || values.length === 0) return undefined;
  const targets: HookTarget[] = [];
  for (const value of values) {
    if (value === "all") return [...HOOK_TARGETS];
    if (value === "codex-cli") {
      targets.push("codex");
      continue;
    }
    if ((HOOK_TARGETS as readonly string[]).includes(value)) {
      targets.push(value as HookTarget);
      continue;
    }
    throw new Error(`unknown hook target: ${value}`);
  }
  return targets;
}