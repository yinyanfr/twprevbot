/* eslint-disable @typescript-eslint/require-await -- Async test doubles implement dependency interfaces. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  bilibiliCdnCandidates,
  downloadBilibiliStream,
} from "../services/bilibili-cdn.js";
import { BilibiliDiskSpaceError } from "../services/bilibili-files.js";
import type { Fetcher } from "../services/bilibili-api.js";

test("CDN candidates prefer signed backups, then portable UPOS mirrors, then risky PCDN", () => {
  const candidates = bilibiliCdnCandidates([
    "https://x.mcdn.bilivideo.cn/upgcxcode/video?os=mcdn",
    "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a%2Fb.m4s?deadline=1&token=x%2Fy",
    "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a%2Fb.m4s?deadline=1&token=x%2Fy",
    "https://upos-sz-mirror14b.bilivideo.com/upgcxcode/video",
    "not a URL",
    "file:///etc/passwd",
  ]);
  assert.equal(
    new URL(candidates[0]!).hostname,
    "upos-sz-mirrorcos.bilivideo.com",
  );
  assert.equal(candidates.length, new Set(candidates).size);
  assert.ok(candidates.some((u) => u.includes("mirroraliov")));
  for (const url of candidates.filter((u) => u.includes("mirroraliov"))) {
    assert.equal(new URL(url).pathname, "/upgcxcode/a%2Fb.m4s");
    assert.equal(new URL(url).search, "?deadline=1&token=x%2Fy");
  }
  assert.match(candidates.at(-1)!, /mirror14b/);
});

test("never rewrites Akamai, special resources, course media, or arbitrary third-party hosts", () => {
  for (const url of [
    "https://upos-hz-mirrorakam.akamaized.net/upgcxcode/video?token=a",
    "https://upos-sz-mirrorcos.bilivideo.com/v1/resource/x",
    "https://upos-sz-mirrorcos.bilivideo.com/mallxcodeboss/x",
    "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/course?gen=playurlv2_itemsvideo",
    "https://example.com/upgcxcode/x",
  ])
    assert.deepEqual(bilibiliCdnCandidates([url]), [url]);
});

test("portable MCDN-only resources still gain HTTPS official mirror fallbacks without PCDN ports", () => {
  const candidates = bilibiliCdnCandidates([
    "https://x.mcdn.bilivideo.cn:4483/upgcxcode/video?token=keep",
  ]);
  assert.ok(candidates.length > 1);
  const mirror = new URL(candidates[0]!);
  assert.equal(mirror.port, "");
  assert.equal(mirror.hostname, "upos-sz-mirroraliov.bilivideo.com");
  assert.equal(mirror.search, "?token=keep");
});
test("CDN Range GET falls back on HTTP failures and truncation, without HEAD or cookies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cdn-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "video.m4s");
  const calls: string[] = [];
  const urls = [
    "https://bad.example/a",
    "https://short.example/a",
    "https://good.example/a",
  ];
  const bytes = await downloadBilibiliStream(
    urls,
    path,
    { Referer: "https://www.bilibili.com/" },
    async (input, init) => {
      calls.push(String(input));
      assert.equal(init?.method, undefined); // fetch defaults to GET
      assert.equal(new Headers(init?.headers).get("range"), "bytes=0-");
      assert.equal(new Headers(init?.headers).get("cookie"), null);
      if (String(input).includes("bad."))
        return new Response(null, { status: 403 });
      if (String(input).includes("short."))
        return new Response("short", {
          headers: { "content-length": "100", "content-type": "video/mp4" },
        });
      return new Response("complete", {
        status: 206,
        headers: {
          "content-length": "8",
          "content-range": "bytes 0-7/8",
          "content-type": "video/mp4",
        },
      });
    },
    { checkDisk: async () => {} },
  );
  assert.equal(bytes, 8);
  assert.equal(await readFile(path, "utf8"), "complete");
  assert.deepEqual(calls, urls);
});

test("invalid ranges, HTML, empty bodies and long responses are never sent as media", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cdn-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const responses = [
    () =>
      new Response("bad", {
        status: 206,
        headers: {
          "content-range": "bytes 1-3/4",
          "content-type": "video/mp4",
        },
      }),
    () =>
      new Response("bad", {
        status: 206,
        headers: {
          "content-range": "bytes 0-2/100",
          "content-type": "video/mp4",
        },
      }),
    () =>
      new Response("<html>error</html>", {
        headers: { "content-type": "text/html" },
      }),
    () =>
      new Response("toolong", {
        headers: { "content-length": "1", "content-type": "video/mp4" },
      }),
    () => new Response(new Uint8Array()),
  ];
  for (const [i, response] of responses.entries()) {
    const path = join(root, `bad-${i}`);
    await assert.rejects(
      downloadBilibiliStream(
        [`https://invalid-${i}.example/a`],
        path,
        {},
        async () => response(),
        { checkDisk: async () => {} },
      ),
      /All Bilibili CDN candidates failed/,
    );
    await assert.rejects(access(path));
  }
});

test("connect and body-idle timeouts advance to the next CDN promptly", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cdn-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const mode of ["connect", "idle"]) {
    const controllerTimers: ReturnType<typeof setTimeout>[] = [];
    t.after(() => controllerTimers.forEach(clearTimeout));
    const fetcher: Fetcher = async (url, init) => {
      if (String(url).includes("good."))
        return new Response(new TextEncoder().encode("ok"));
      if (mode === "connect") {
        return await new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            init!.signal!.addEventListener(
              "abort",
              () => controller.error(new Error("idle")),
              { once: true },
            );
          },
        }),
      );
    };
    // Keep the loop alive even when the downloader's deadline is unref'ed.
    controllerTimers.push(setTimeout(() => {}, 1000));
    assert.equal(
      await downloadBilibiliStream(
        [`https://stall-${mode}.example/a`, "https://good.example/a"],
        join(root, mode),
        {},
        fetcher,
        { connectTimeoutMs: 20, idleTimeoutMs: 20, checkDisk: async () => {} },
      ),
      2,
    );
  }
});

test("low disk space stops the task instead of retrying every CDN or lowering quality", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cdn-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let requests = 0;
  await assert.rejects(
    downloadBilibiliStream(
      ["https://one.example/a", "https://two.example/a"],
      join(root, "media"),
      {},
      async () => {
        requests++;
        return new Response("x", {
          headers: { "content-type": "video/mp4", "content-length": "1" },
        });
      },
      {
        checkDisk: async (bytes) => {
          if (bytes > 0) throw new BilibiliDiskSpaceError();
        },
      },
    ),
    BilibiliDiskSpaceError,
  );
  assert.equal(requests, 1);
});

test("a failed signed CDN can recover via an official portable mirror", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-cdn-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hosts: string[] = [];
  const bytes = await downloadBilibiliStream(
    ["https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/video?signature=keep"],
    join(root, "video"),
    {},
    async (input) => {
      const url = new URL(input);
      hosts.push(url.hostname);
      assert.equal(url.searchParams.get("signature"), "keep");
      return url.hostname.includes("aliov")
        ? new Response(new TextEncoder().encode("media"))
        : new Response(null, { status: 503 });
    },
    { checkDisk: async () => {} },
  );
  assert.equal(bytes, 5);
  assert.deepEqual(hosts, [
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
  ]);
});
