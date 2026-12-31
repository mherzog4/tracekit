import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

export interface FileFingerprint {
  path: string;
  size: number;
  mtimeMs: number;
  hash: string;
}

export interface SourceFingerprint {
  path: string;
  relatedPaths: string[];
  size: number;
  mtimeMs: number;
  hash: string;
  files: FileFingerprint[];
}

/** SQLite-backed sessions use `dbPath#sessionId` so each session has a unique store key. */
export function resolveFingerprintPath(path: string): string {
  const hash = path.indexOf("#");
  if (hash <= 0) return path;
  return path.slice(0, hash);
}

export async function fingerprintFile(path: string, options: { hash?: boolean } = {}): Promise<FileFingerprint | undefined> {
  const direct = await stat(path).catch(() => undefined);
  const resolved = direct?.isFile() ? path : resolveFingerprintPath(path);
  const info = resolved === path ? direct : await stat(resolved).catch(() => undefined);
  if (!info || !info.isFile()) return undefined;
  const hash =
    options.hash === false ? "" : createHash("sha256").update(await readFile(resolved)).digest("hex");
  return {
    path,
    size: info.size,
    mtimeMs: Math.trunc(info.mtimeMs),
    hash,
  };
}

export async function fingerprintSource(
  path: string,
  relatedPaths: string[] = [],
  options: { hash?: boolean } = {},
): Promise<SourceFingerprint | undefined> {
  const primary = await fingerprintFile(path, options);
  if (!primary) return undefined;
  const files = [primary];
  for (const related of [...relatedPaths].sort()) {
    const fingerprint = await fingerprintFile(related, options);
    if (fingerprint) files.push(fingerprint);
  }
  const hash =
    options.hash === false
      ? ""
      : createHash("sha256")
          .update(files.map((file) => `${file.path}\0${file.size}\0${file.hash}`).join("\n"))
          .digest("hex");
  return {
    path,
    relatedPaths: files.slice(1).map((file) => file.path),
    size: files.reduce((sum, file) => sum + file.size, 0),
    mtimeMs: Math.max(...files.map((file) => file.mtimeMs)),
    hash,
    files,
  };
}

export function filesFingerprintMatch(
  current: Array<{ path: string; size: number; mtimeMs: number }>,
  stored: Array<{ path: string; size: number; mtimeMs: number }>,
): boolean {
  if (current.length !== stored.length) return false;
  const storedByPath = new Map(stored.map((file) => [file.path, file]));
  for (const file of current) {
    const previous = storedByPath.get(file.path);
    if (!previous || previous.size !== file.size || previous.mtimeMs !== file.mtimeMs) return false;
  }
  return true;
}

export function parseStoredFiles(relatedJson: string): Array<{ path: string; size: number; mtimeMs: number }> {
  try {
    const parsed = JSON.parse(relatedJson) as unknown;
    if (Array.isArray(parsed)) return [];
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { files?: unknown }).files)) {
      return ((parsed as { files: Array<{ path: string; size: number; mtimeMs: number }> }).files ?? []).filter(
        (file) => typeof file.path === "string" && typeof file.size === "number" && typeof file.mtimeMs === "number",
      );
    }
  } catch {
    return [];
  }
  return [];
}

export function fingerprintsMatch(
  current: SourceFingerprint,
  stored: { hash: string },
): boolean {
  return current.hash.length > 0 && current.hash === stored.hash;
}
