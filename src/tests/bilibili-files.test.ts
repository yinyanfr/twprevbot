import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assertBilibiliDiskSpace,
  BILIBILI_CACHE_MAX_AGE_MS,
  BilibiliDiskSpaceError,
  cleanupStaleBilibiliTempDirs,
  releaseBilibiliTempDir,
  retainBilibiliTempDir,
} from "../services/bilibili-files.js";

test("periodic cache cleanup skips fresh files, active uploads, unrelated directories and symlinks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cleanup-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = [
    "twprevbot-bilibili-stale",
    "twprevbot-bilibili-fresh",
    "twprevbot-bilibili-active",
    "telegram-bot-api",
  ];
  const now = Date.now();
  for (const name of names) {
    const path = join(root, name);
    await mkdir(path);
    if (!name.endsWith("fresh")) {
      const old = new Date(now - BILIBILI_CACHE_MAX_AGE_MS - 1000);
      await utimes(path, old, old);
    }
  }
  const active = join(root, names[2]!);
  retainBilibiliTempDir(active);
  t.after(() => releaseBilibiliTempDir(active));
  await symlink(
    join(root, "telegram-bot-api"),
    join(root, "twprevbot-bilibili-link"),
  );
  await cleanupStaleBilibiliTempDirs(root, BILIBILI_CACHE_MAX_AGE_MS, now);
  await assert.rejects(access(join(root, names[0]!)));
  for (const name of names.slice(1)) await access(join(root, name));
  await access(join(root, "twprevbot-bilibili-link"));
  await releaseBilibiliTempDir(active);
  await assert.rejects(access(active));
});

test("disk reservation checks available filesystem space, not a fixed video-size budget", async () => {
  await assert.rejects(
    assertBilibiliDiskSpace(tmpdir(), Number.MAX_SAFE_INTEGER),
    BilibiliDiskSpaceError,
  );
});
