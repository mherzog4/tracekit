import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

export async function resolvePathKind(path: string): Promise<"file" | "directory" | "missing"> {
  try {
    const info = await stat(path)
    if (info.isDirectory()) return "directory"
    if (info.isFile()) return "file"
    return "missing"
  } catch {
    return "missing"
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    return []
  }
}

export async function walkFiles(root: string, predicate: (path: string, name: string) => boolean): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    const names = await listDir(dir)
    for (const name of names) {
      const full = join(dir, name)
      let info
      try {
        info = await stat(full)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        await walk(full)
      } else if (predicate(full, name)) {
        out.push(full)
      }
    }
  }
  if (await pathExists(root)) await walk(root)
  return out.sort()
}

export function encodeClaudeProject(cwd: string): string {
  return cwd.replace(/[\\/]/g, "-")
}

export function encodePiProject(cwd: string): string {
  const stripped = cwd.replace(/^[\\/]/, "")
  return `--${stripped.replace(/[\\/:]/g, "-")}--`
}
