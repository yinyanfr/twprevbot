import { mkdtemp, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PREFIX = "twprevbot-bilibili-";
const activeDirectories = new Set<string>();
export const BILIBILI_DISK_RESERVE = 512 * 1024 * 1024;
export const BILIBILI_CACHE_MAX_AGE_MS = 6 * 60 * 60_000;

export async function assertBilibiliDiskSpace(
  path: string,
  additionalBytes = 0,
): Promise<void> {
  const fs = await statfs(path);
  if (fs.bavail * fs.bsize < BILIBILI_DISK_RESERVE + additionalBytes) {
    throw new BilibiliDiskSpaceError();
  }
}

export class BilibiliDiskSpaceError extends Error {
  constructor() {
    super("Not enough free disk space for Bilibili media");
  }
}

export async function createBilibiliTempDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), PREFIX));
}

// A lease lasts through Telegram upload, not just the download/merge.
export function retainBilibiliTempDir(path: string): void {
  activeDirectories.add(resolve(path));
}

export async function releaseBilibiliTempDir(path: string): Promise<void> {
  // Release even when deletion fails so periodic cleanup can retry later.
  try {
    await rm(path, { recursive: true, force: true });
  } finally {
    activeDirectories.delete(resolve(path));
  }
}

export async function cleanupStaleBilibiliTempDirs(
  root = tmpdir(),
  maxAgeMs = BILIBILI_CACHE_MAX_AGE_MS,
  now = Date.now(),
): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
    const path = join(root, entry.name);
    if (activeDirectories.has(resolve(path))) continue;
    try {
      const info = await stat(path);
      if (now - info.mtimeMs < maxAgeMs) continue;
      await rm(path, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
