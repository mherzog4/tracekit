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

export async function fingerprintFile(path: string, options: { hash?: boolean } = {}): Promise<FileFingerprint | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (!info || !info.isFile()) return undefined;
  const hash =
    options.hash === false ? "" : createHash("sha256").update(await readFile(path)).digest("hex");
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

export function statFingerprintMatch(
  current: { size: number; mtimeMs: number },
  stored: { size: number; mtimeMs: number },
): boolean {
  return current.size === stored.size && current.mtimeMs === stored.mtimeMs;
}

export function fingerprintsMatch(
  current: SourceFingerprint,
  stored: { size: number; mtimeMs: number; hash: string },
): boolean {
  if (statFingerprintMatch(current, stored)) return true;
  return current.hash.length > 0 && current.hash === stored.hash;
}
