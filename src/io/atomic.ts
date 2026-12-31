import { chmod, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export async function writeFileAtomic(
  dest: string,
  body: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(tmp, "w", mode);
  try {
    await handle.writeFile(body);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(tmp, mode).catch(() => undefined);
  await rename(tmp, dest);
  await chmod(dest, mode).catch(() => undefined);
}

export async function writeStreamAtomic(
  dest: string,
  write: (handle: Awaited<ReturnType<typeof open>>) => Promise<void>,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(tmp, "w", mode);
  try {
    await write(handle);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await chmod(tmp, mode).catch(() => undefined);
  await rename(tmp, dest);
  await chmod(dest, mode).catch(() => undefined);
}
