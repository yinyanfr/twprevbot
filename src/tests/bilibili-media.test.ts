/* eslint-disable @typescript-eslint/require-await -- Async test doubles implement dependency interfaces. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import {
  bilibiliDisplayDimensions,
  probeBilibiliVideo,
} from "../services/bilibili-media.js";
import {
  fetchBilibiliPreview,
  releaseBilibiliTempDir,
} from "../services/bilibili.js";

test("display dimensions account for portrait, SAR and signed display-matrix rotations", () => {
  assert.deepEqual(bilibiliDisplayDimensions({ width: 480, height: 854 }), {
    width: 480,
    height: 854,
  });
  for (const rotation of [-90, 90, 270]) {
    assert.deepEqual(
      bilibiliDisplayDimensions({
        width: 1920,
        height: 1080,
        side_data_list: [{ rotation }],
      }),
      { width: 1080, height: 1920 },
    );
  }
  assert.deepEqual(
    bilibiliDisplayDimensions({
      width: 720,
      height: 576,
      sample_aspect_ratio: "16:15",
    }),
    { width: 768, height: 576 },
  );
  assert.deepEqual(
    bilibiliDisplayDimensions({
      width: 720,
      height: 576,
      sample_aspect_ratio: "16:15",
      tags: { rotate: "90" },
    }),
    { width: 576, height: 768 },
  );
  assert.deepEqual(
    bilibiliDisplayDimensions({
      width: 720,
      height: 576,
      sample_aspect_ratio: "0:1",
    }),
    { width: 720, height: 576 },
  );
  assert.throws(
    () => bilibiliDisplayDimensions({ width: 0, height: 720 }),
    /invalid dimensions/,
  );
});

test("probe rejects missing expected tracks instead of using unverified API dimensions", async () => {
  const run = async () => ({
    stdout: '{"streams":[{"codec_type":"video","width":480,"height":854}]}',
    stderr: "",
  });
  await assert.rejects(
    probeBilibiliVideo("video.mp4", run, "ffprobe", true),
    /missing expected tracks/,
  );
  assert.deepEqual(await probeBilibiliVideo("video.mp4", run), {
    width: 480,
    height: 854,
  });
  assert.deepEqual(
    await probeBilibiliVideo("video.mp4", async () => ({
      stdout: JSON.stringify({
        streams: [
          {
            codec_type: "video",
            width: 1920,
            height: 1080,
            disposition: { attached_pic: 1 },
          },
          { codec_type: "video", width: 480, height: 854 },
        ],
      }),
      stderr: "",
    })),
    { width: 480, height: 854 },
  );
});

test("real FFprobe reads stream-copy rotation and non-square-pixel display geometry", async (t) => {
  const exec = promisify(execFile);
  try {
    await exec("ffmpeg", ["-version"]);
    await exec("ffprobe", ["-version"]);
  } catch {
    t.skip("FFmpeg/FFprobe unavailable");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "twprevbot-probe-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const encoded = join(root, "encoded.mp4");
  const rotated = join(root, "rotated.mp4");
  await exec("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=size=720x576:rate=1",
    "-t",
    "1",
    "-vf",
    "setsar=16/15",
    "-c:v",
    "mpeg4",
    encoded,
  ]);
  const help = await exec("ffmpeg", ["-h", "full"], {
    maxBuffer: 4 * 1024 * 1024,
  });
  await exec(
    "ffmpeg",
    help.stdout.includes("-display_rotation")
      ? [
          "-v",
          "error",
          "-display_rotation:v:0",
          "90",
          "-i",
          encoded,
          "-c",
          "copy",
          rotated,
        ]
      : [
          "-v",
          "error",
          "-i",
          encoded,
          "-c",
          "copy",
          "-metadata:s:v:0",
          "rotate=90",
          rotated,
        ],
  );
  const run = async (file: string, args: string[]) => await exec(file, args);
  const display = await probeBilibiliVideo(rotated, run);
  assert.equal(display.width, 576);
  assert.equal(display.height, 768);
  const bytes = await readFile(rotated);
  const post = await fetchBilibiliPreview(
    {
      kind: "direct",
      url: "https://www.bilibili.com/video/BV1test",
      bvid: "BV1test",
      page: 1,
    },
    (input) => {
      const url = String(input);
      if (url.includes("/nav"))
        return Promise.resolve(
          Response.json({
            code: 0,
            data: {
              wbi_img: {
                img_url: `https://i0.hdslb.com/${"a".repeat(32)}.png`,
                sub_url: `https://i0.hdslb.com/${"b".repeat(32)}.png`,
              },
            },
          }),
        );
      if (url.includes("/view"))
        return Promise.resolve(
          Response.json({
            code: 0,
            data: {
              bvid: "BV1test",
              title: "Rotated",
              desc: "",
              owner: { name: "Test" },
              pages: [{ cid: 1, page: 1, part: "Rotated", duration: 1 }],
            },
          }),
        );
      if (url.includes("playurl"))
        return Promise.resolve(
          Response.json({
            code: 0,
            data: {
              durl: [{ url: "https://cdn.example/rotated.mp4" }],
            },
          }),
        );
      return Promise.resolve(new Response(bytes));
    },
    {
      createTempDir: () => mkdtemp(join(root, "task-")),
      checkDisk: () => Promise.resolve(),
    },
  );
  try {
    const video = post?.media[0];
    assert.ok(video && video.kind === "video");
    assert.equal(video.width, 576);
    assert.equal(video.height, 768);
    assert.ok(video.thumbnailFilePath);
    const thumbnail = await probeBilibiliVideo(video.thumbnailFilePath, run);
    assert.equal(thumbnail.width, 240);
    assert.equal(thumbnail.height, 320);
  } finally {
    for (const path of post?.cleanupPaths ?? [])
      await releaseBilibiliTempDir(path);
  }
});
