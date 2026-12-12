/* eslint-disable @typescript-eslint/require-await -- Async test doubles implement dependency interfaces. */
import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  fetchBilibiliPreview,
  releaseBilibiliTempDir,
  resolveBilibiliUrl,
  selectBilibiliFormats,
  type BilibiliDependencies,
  type BilibiliPlayInfo,
  type Fetcher,
} from "../services/bilibili.js";
import {
  BilibiliApiError,
  fetchBilibiliPlayInfo,
  signBilibiliWbi,
} from "../services/bilibili-api.js";
import { BilibiliDiskSpaceError } from "../services/bilibili-files.js";
import { buildTelegramPreview } from "../libs/telegram-preview.js";
import { withVideoDimensions } from "../libs/telegram-video.js";
import { InputFile } from "grammy";
import { BilibiliCdnError } from "../services/bilibili-cdn.js";
import { buildBilibiliSendPosts } from "../libs/telegram-bilibili.js";

const source = {
  kind: "direct" as const,
  url: "https://www.bilibili.com/video/BV1JPCVzFEYP",
  bvid: "BV1JPCVzFEYP",
  page: 1,
};
const imgKey = "7cd084941338484aae1ad9425b84077c";
const subKey = "4932caff0ff746eab6f01bf08b70ac45";
const nav = () =>
  Response.json({
    code: -101,
    message: "账号未登录",
    data: {
      wbi_img: {
        img_url: `https://i0.hdslb.com/bfs/wbi/${imgKey}.png`,
        sub_url: `https://i0.hdslb.com/bfs/wbi/${subKey}.png`,
      },
    },
  });
const view = () =>
  Response.json({
    code: 0,
    data: {
      bvid: source.bvid,
      title: "Title",
      desc: "Desc",
      owner: { name: "Uploader" },
      // Old height<=480 rule rejected every portrait track for this duration.
      pages: [{ cid: 44232542743, page: 1, part: "Title", duration: 1204 }],
      dimension: { width: 9999, height: 9999 },
      pic: "https://i0.hdslb.com/wrong-landscape-cover.jpg",
    },
  });
function info(): BilibiliPlayInfo {
  return {
    dash: {
      video: [
        {
          id: 32,
          baseUrl: "https://cdn.example/portrait.m4s",
          backupUrl: ["https://backup.example/portrait.m4s"],
          codecid: 7,
          codecs: "avc1",
          width: 480,
          height: 854,
        },
        {
          id: 16,
          baseUrl: "https://cdn.example/360.m4s",
          codecid: 7,
          width: 360,
          height: 640,
        },
      ],
      audio: [
        {
          id: 30280,
          base_url: "https://cdn.example/audio.m4s",
          codecs: "mp4a.40.2",
        },
      ],
    },
  };
}
function api(playInfo = info(), calls: string[] = []): Fetcher {
  return async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/nav")) return nav();
    if (url.includes("/view")) return view();
    if (url.includes("/wbi/playurl"))
      return Response.json({ code: 0, data: playInfo });
    throw new Error("Unexpected URL");
  };
}
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-bilibili-test-"));
  const commands: Array<{ file: string; args: string[] }> = [];
  const downloads: string[][] = [];
  const diskChecks: number[] = [];
  const deps: BilibiliDependencies = {
    createTempDir: async () => root,
    checkDisk: async (_path, bytes) => {
      diskChecks.push(bytes);
    },
    downloadStream: async (urls, path, headers) => {
      downloads.push([...urls]);
      assert.equal(headers.Cookie, undefined);
      assert.match(headers.Referer!, /bilibili\.com\/video/);
      await writeFile(path, "stream");
      return 6;
    },
    runCommand: async (file, args) => {
      commands.push({ file, args });
      if (file === "ffprobe") {
        return {
          stdout: JSON.stringify({
            streams: [
              {
                codec_type: "video",
                width: 480,
                height: 854,
                sample_aspect_ratio: "1:1",
              },
              { codec_type: "audio" },
            ],
            format: { duration: "1204" },
          }),
          stderr: "",
        };
      }
      await writeFile(args.at(-1)!, "prepared");
      return { stdout: "", stderr: "" };
    },
  };
  return {
    root,
    deps,
    commands,
    downloads,
    diskChecks,
    cleanup: () => releaseBilibiliTempDir(root),
  };
}

test("WBI signing matches a fixed query/mixin-key vector", () => {
  assert.equal(
    signBilibiliWbi(
      { foo: "114", bar: "514", baz: "1919810" },
      imgKey,
      subKey,
      1702204169,
    ),
    "bar=514&baz=1919810&foo=114&wts=1702204169&w_rid=6149fdadf571698ca7e6a567265cd0ee",
  );
});

test("anonymous WBI playback preserves a long portrait and sends its measured aspect", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  const calls: string[] = [];
  const post = await fetchBilibiliPreview(source, api(info(), calls), s.deps);
  assert.ok(post);
  assert.equal(post.text, "Title\n\nDesc");
  assert.equal(post.media.length, 1);
  const media = post.media[0]!;
  assert.equal(media.kind, "video");
  assert.equal(media.width, 480);
  assert.equal(media.height, 854);
  assert.equal(media.duration, 1204);
  assert.equal(media.thumbnailUrl, undefined);
  assert.equal(media.thumbnailFilePath, join(s.root, "thumbnail.jpg"));
  assert.equal(media.allowDocumentFallback, false);
  const play = new URL(calls.find((u) => u.includes("playurl"))!);
  assert.equal(play.pathname, "/x/player/wbi/playurl");
  assert.equal(play.searchParams.get("qn"), "127");
  assert.equal(play.searchParams.get("fnval"), "4048");
  assert.equal(play.searchParams.get("cid"), "44232542743");
  assert.ok(play.searchParams.get("w_rid"));
  assert.equal(s.downloads.length, 2);
  assert.equal(s.commands[0]?.file, "ffmpeg");
  assert.ok(s.commands[0]?.args.includes("copy"));
  assert.ok(s.commands[0]?.args.includes("+faststart"));
  assert.ok(s.diskChecks.some((bytes) => bytes >= 12));
  await assert.rejects(access(join(s.root, "video.m4s")));
  await assert.rejects(access(join(s.root, "audio.m4s")));
  await access(media.localFilePath!);
  const preview = buildTelegramPreview(post);
  assert.equal(preview.kind, "mediaGroup");
  const payload = withVideoDimensions(preview.media[0]!, { caption: "test" });
  assert.equal(payload.width, 480);
  assert.equal(payload.height, 854);
  assert.equal(payload.duration, 1204);
  assert.equal(payload.cover, undefined);
  assert.ok(payload.thumbnail instanceof InputFile);
});

test("does not filter high resolution, huge bandwidth, missing dimensions or duration", () => {
  const response = info();
  response.dash!.video!.push({
    id: 127,
    baseUrl: "https://cdn.example/8k",
    codecid: 7,
    bandwidth: 200_000_000_000,
  });
  const selected = selectBilibiliFormats(response);
  assert.equal(selected.video.id, 127);
  assert.equal(selected.audio?.id, 30280);
});

test("prefers H.264/AAC but accepts HEVC, AV1 and silent videos if those are returned", () => {
  for (const codecs of ["hev1", "av01"]) {
    const selected = selectBilibiliFormats({
      dash: {
        video: [{ base_url: "https://cdn.example/video", codecs }],
      },
    });
    assert.equal(selected.video.codecs, codecs);
    assert.equal(selected.audio, undefined);
  }
  const response = info();
  response.dash!.video!.push({
    id: 127,
    base_url: "https://cdn.example/hevc",
    codecs: "hev1",
  });
  assert.equal(selectBilibiliFormats(response).video.id, 32);
});

test("uses backup-only tracks and rejects only missing video streams", () => {
  assert.equal(
    selectBilibiliFormats({
      dash: {
        video: [{ backup_url: ["https://cdn.example/backup"], id: 64 }],
      },
    }).video.id,
    64,
  );
  assert.throws(
    () => selectBilibiliFormats({ dash: { video: [] } }),
    /no video stream/,
  );
});

test("caches anonymous WBI keys and refreshes once for a rejected signature", async () => {
  let navCalls = 0;
  let playCalls = 0;
  const fetcher: Fetcher = async (url) => {
    if (String(url).includes("/nav")) {
      navCalls++;
      return nav();
    }
    if (++playCalls === 1)
      return Response.json({ code: -403, message: "signature" });
    return Response.json({ code: 0, data: info() });
  };
  await fetchBilibiliPlayInfo({}, fetcher, {});
  await fetchBilibiliPlayInfo({}, fetcher, {});
  assert.equal(navCalls, 2);
  assert.equal(playCalls, 3);
});

test("does not repeatedly hammer playback after risk control or voucher responses", async () => {
  for (const response of [
    { code: -352, message: "risk" },
    { code: 0, data: { v_voucher: "captcha" } },
  ]) {
    let plays = 0;
    const fetcher: Fetcher = async (url) => {
      if (String(url).includes("/nav")) return nav();
      plays++;
      return Response.json(response);
    };
    await assert.rejects(
      fetchBilibiliPlayInfo({}, fetcher, {}),
      BilibiliApiError,
    );
    await assert.rejects(
      fetchBilibiliPlayInfo({}, fetcher, {}),
      /cooling down/,
    );
    assert.equal(plays, 1);
  }
});

test("ordinary permission/deleted-video errors do not trigger alternate auth requests", async () => {
  let plays = 0;
  await assert.rejects(
    fetchBilibiliPlayInfo(
      {},
      async (url) => {
        if (String(url).includes("/nav")) return nav();
        plays++;
        return Response.json({ code: -404, message: "deleted" });
      },
      {},
    ),
    /-404/,
  );
  assert.equal(plays, 1);
});

test("complete MP4 URLs are downloaded once, inspected and remuxed without transcoding", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  const post = await fetchBilibiliPreview(
    source,
    api({
      durl: [
        {
          url: "https://cdn.example/full.mp4",
          backup_url: ["https://backup.example/full.mp4"],
        },
      ],
    }),
    s.deps,
  );
  assert.equal(post?.media[0]?.kind, "video");
  assert.equal(s.downloads.length, 1);
  assert.deepEqual(s.downloads[0], [
    "https://cdn.example/full.mp4",
    "https://backup.example/full.mp4",
  ]);
  assert.equal(s.commands[0]?.args.filter((arg) => arg === "-i").length, 1);
  assert.ok(s.commands[0]?.args.includes("copy"));
});

test("multi-segment complete videos preserve all segments and their order", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  let list = "";
  const runner = s.deps.runCommand!;
  s.deps.runCommand = async (file, args) => {
    if (args.includes("concat"))
      list = await readFile(join(s.root, "segments.txt"), "utf8");
    return await runner(file, args);
  };
  const post = await fetchBilibiliPreview(
    source,
    api({
      durl: [
        { order: 2, url: "https://cdn.example/second" },
        { order: 1, url: "https://cdn.example/first" },
      ],
    }),
    s.deps,
  );
  assert.equal(post?.media.length, 1);
  assert.deepEqual(s.downloads, [
    ["https://cdn.example/first"],
    ["https://cdn.example/second"],
  ]);
  assert.equal(list, "file 'segment-0.mp4'\nfile 'segment-1.mp4'");
});

test("failure and low disk space remove all partial files without trying smaller videos", async () => {
  for (const stage of ["download", "disk", "merge", "probe"] as const) {
    const s = await setup();
    if (stage === "download")
      s.deps.downloadStream = async () => {
        throw new Error("unavailable");
      };
    if (stage === "disk")
      s.deps.checkDisk = async () => {
        throw new BilibiliDiskSpaceError();
      };
    if (stage === "merge")
      s.deps.runCommand = async () => {
        throw new Error("merge failed");
      };
    if (stage === "probe") {
      const run = s.deps.runCommand!;
      s.deps.runCommand = async (file, args) =>
        file === "ffprobe"
          ? { stdout: '{"streams":[]}', stderr: "" }
          : await run(file, args);
    }
    const post = await fetchBilibiliPreview(source, api(), s.deps);
    assert.deepEqual(post?.media, []);
    await assert.rejects(stat(s.root));
    await s.cleanup();
  }
});

test("thumbnail generation failure does not discard a valid video or use its page cover", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  const run = s.deps.runCommand!;
  s.deps.runCommand = async (file, args) => {
    if (args.at(-1)?.endsWith(".jpg")) throw new Error("thumbnail failed");
    return await run(file, args);
  };
  const post = await fetchBilibiliPreview(source, api(), s.deps);
  assert.equal(post?.media.length, 1);
  const media = post.media[0]!;
  assert.notEqual(media.kind, "photo");
  if (media.kind === "photo") throw new Error("Expected video");
  assert.equal(media.thumbnailFilePath, undefined);
  assert.equal(media.thumbnailUrl, undefined);
});

test("CDN auth rejection refreshes playback URLs only once and cleans the failed attempt", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  s.deps.createTempDir = async () => {
    await mkdir(s.root, { recursive: true });
    return s.root;
  };
  let downloads = 0;
  const download = s.deps.downloadStream!;
  s.deps.downloadStream = async (...args) => {
    if (++downloads === 1) throw new BilibiliCdnError(true);
    return await download(...args);
  };
  const calls: string[] = [];
  const post = await fetchBilibiliPreview(source, api(info(), calls), s.deps);
  assert.equal(post?.media.length, 1);
  assert.equal(calls.filter((url) => url.includes("playurl")).length, 2);
  // A permanently rejected URL gets one refresh, not an unbounded loop.
  s.deps.downloadStream = async () => {
    throw new BilibiliCdnError(true);
  };
  const failedCalls: string[] = [];
  const failed = await fetchBilibiliPreview(
    source,
    api(info(), failedCalls),
    s.deps,
  );
  assert.equal(failed?.media.length, 0);
  assert.equal(failedCalls.filter((url) => url.includes("playurl")).length, 2);
  await assert.rejects(access(s.root));
});

test("long descriptions do not block video sending or lose description text", () => {
  const text = "Title\n" + "长描述😀".repeat(2000);
  const parts = buildBilibiliSendPosts({
    id: "long",
    url: source.url,
    authorName: "Uploader",
    text,
    media: [{ kind: "video", url: source.url }],
  });
  assert.equal(parts[0]?.media[0]?.kind, "video");
  assert.ok(buildTelegramPreview(parts[0]).text.length <= 1024);
  assert.equal(
    parts
      .slice(1)
      .map((part) => part.text)
      .join(""),
    text,
  );
  for (const part of parts.slice(1)) {
    assert.equal(part.media.length, 0);
    assert.ok(buildTelegramPreview(part).text.length <= 4096);
    assert.ok(!/[\uD800-\uDBFF]$/.test(part.text));
  }
});

test("failed media preparation splits long text fallback without losing description", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  const description = "长简介😀".repeat(2000);
  const fetcher = api();
  s.deps.downloadStream = async () => {
    throw new Error("CDN unavailable");
  };
  const post = await fetchBilibiliPreview(
    source,
    async (input, init) => {
      if (String(input).includes("/view")) {
        const response = (await view().json()) as { data: { desc: string } };
        response.data.desc = description;
        return Response.json(response);
      }
      return await fetcher(input, init);
    },
    s.deps,
  );
  assert.ok(post);
  assert.deepEqual(post.media, []);
  await assert.rejects(access(s.root));
  const parts = buildBilibiliSendPosts(post);
  assert.ok(parts.length > 1);
  assert.equal(parts.map((part) => part.text).join(""), post.text);
  for (const part of parts) {
    assert.equal(part.media.length, 0);
    assert.ok(buildTelegramPreview(part).text.length <= 4096);
    assert.ok(!/[\uD800-\uDBFF]$/.test(part.text));
    assert.ok(part.text.length > 0);
  }
});

test("short text-only Bilibili previews remain unchanged", () => {
  const post = {
    id: "short",
    url: source.url,
    authorName: "Uploader",
    text: "Short description",
    media: [],
  };
  assert.deepEqual(buildBilibiliSendPosts(post), [post]);
});

test("optional API cookies are domain-filtered and never passed to CDN downloads", async (t) => {
  const s = await setup();
  t.after(s.cleanup);
  const cookies = join(s.root, "cookies.txt");
  await writeFile(
    cookies,
    [
      ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsecret",
      ".example.com\tTRUE\t/\tTRUE\t0\tOTHER\tnope",
      ".bilibili.com\tTRUE\t/\tTRUE\t1\tOLD\texpired",
    ].join("\n"),
  );
  s.deps.cookieFile = cookies;
  const fetcher = api();
  await fetchBilibiliPreview(
    source,
    async (url, init) => {
      assert.equal(new Headers(init?.headers).get("cookie"), "SESSDATA=secret");
      return await fetcher(url, init);
    },
    s.deps,
  );
  assert.equal(s.downloads.length, 2);
});

test("short links follow bounded trusted redirect chains, preserve p, and retry one network error", async () => {
  let requests = 0;
  const result = await resolveBilibiliUrl(
    { kind: "short", url: "https://b23.tv/YZgi4J2" },
    async () => {
      if (++requests === 1) throw new TypeError("connection reset");
      return new Response(null, {
        status: 302,
        headers: {
          location:
            requests === 2 ? "https://b23.tv/next" : `${source.url}?p=2`,
        },
      });
    },
  );
  assert.equal(result?.bvid, source.bvid);
  assert.equal(result?.page, 2);
  assert.equal(requests, 3);
  for (const location of [
    "https://evil.example/video/BV1",
    "https://bili2233.cn.evil.example/test",
    "https://m.bilibili.com.evil.example/video/BV1test",
    "https://www.bilibili.com/bangumi/play/ep1",
    "file:///etc/passwd",
  ]) {
    assert.equal(
      await resolveBilibiliUrl(
        { kind: "short", url: "https://b23.tv/test" },
        async () => new Response(null, { status: 302, headers: { location } }),
      ),
      null,
    );
  }
  requests = 0;
  assert.equal(
    await resolveBilibiliUrl(
      { kind: "short", url: "https://b23.tv/loop" },
      async () => {
        requests++;
        return new Response(null, {
          status: 302,
          headers: { location: "https://b23.tv/loop" },
        });
      },
    ),
    null,
  );
  assert.equal(requests, 4);
});

test("bili2233 short links resolve directly or through b23 to mobile videos", async () => {
  for (const intermediate of [false, true]) {
    const visited: string[] = [];
    const result = await resolveBilibiliUrl(
      { kind: "short", url: "https://bili2233.cn/JZIihw0" },
      async (url, init) => {
        visited.push(String(url));
        assert.equal(init?.redirect, "manual");
        return new Response(null, {
          status: 302,
          headers: {
            location:
              intermediate && visited.length === 1
                ? "https://b23.tv/next"
                : "https://m.bilibili.com/video/BV1bSWe6gECp?p=2",
          },
        });
      },
    );
    assert.equal(result?.bvid, "BV1bSWe6gECp");
    assert.equal(result?.page, 2);
    assert.equal(visited.length, intermediate ? 2 : 1);
  }
});

test("b23 redirects may pass through bili2233", async () => {
  let requests = 0;
  const result = await resolveBilibiliUrl(
    { kind: "short", url: "https://b23.tv/test" },
    async () =>
      new Response(null, {
        status: 302,
        headers: {
          location:
            ++requests === 1
              ? "https://bili2233.cn/JZIihw0"
              : `${source.url}?p=3`,
        },
      }),
  );
  assert.equal(result?.bvid, source.bvid);
  assert.equal(result?.page, 3);
  assert.equal(requests, 2);
});
