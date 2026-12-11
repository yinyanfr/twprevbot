import { execFile } from "node:child_process";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { logger } from "../libs/logger.js";
import {
  parseBilibiliVideoUrl,
  type BilibiliUrl,
} from "../libs/bilibili-url.js";
import type { PreviewPost } from "../libs/preview.js";
import {
  BILIBILI_HEADERS,
  cancelBilibiliResponse,
  fetchBilibiliJson,
  fetchBilibiliPlayInfo,
  fetchBilibiliWithRetry,
  type Fetcher,
} from "./bilibili-api.js";
import { BilibiliCdnError, downloadBilibiliStream } from "./bilibili-cdn.js";
import {
  assertBilibiliDiskSpace,
  createBilibiliTempDir,
  releaseBilibiliTempDir,
  retainBilibiliTempDir,
} from "./bilibili-files.js";
import {
  probeBilibiliVideo,
  type BilibiliCommandRunner,
} from "./bilibili-media.js";

export {
  cleanupStaleBilibiliTempDirs,
  releaseBilibiliTempDir,
} from "./bilibili-files.js";
export type { Fetcher } from "./bilibili-api.js";
export type { BilibiliCommandRunner } from "./bilibili-media.js";

type BilibiliViewPage = {
  cid: number;
  page: number;
  part: string;
  duration?: number;
};
type BilibiliViewData = {
  bvid: string;
  title: string;
  desc: string;
  owner: { name: string };
  pages: BilibiliViewPage[];
};
export type BilibiliDashStream = {
  id?: number;
  baseUrl?: string;
  base_url?: string;
  backupUrl?: string[];
  backup_url?: string[];
  bandwidth?: number;
  mimeType?: string;
  mime_type?: string;
  codecs?: string;
  width?: number;
  height?: number;
  codecid?: number;
};
export type BilibiliPlayInfo = {
  v_voucher?: string;
  vVoucher?: string;
  timelength?: number;
  dash?: {
    duration?: number;
    video?: BilibiliDashStream[];
    audio?: BilibiliDashStream[];
  };
  durl?: Array<{ url: string; backup_url?: string[]; order?: number }>;
};
export type BilibiliStreamDownloader = (
  urls: readonly string[],
  destination: string,
  headers: Record<string, string>,
  fetcher: Fetcher,
) => Promise<number>;
export type BilibiliDependencies = {
  runCommand?: BilibiliCommandRunner;
  downloadStream?: BilibiliStreamDownloader;
  createTempDir?: () => Promise<string>;
  checkDisk?: (path: string, additionalBytes: number) => Promise<void>;
  cookieFile?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
};

const API_BASE = "https://api.bilibili.com";

export async function fetchBilibiliPreview(
  source: BilibiliUrl,
  fetcher: Fetcher = fetch,
  dependencies: BilibiliDependencies = {},
): Promise<PreviewPost | null> {
  const resolved = await resolveBilibiliUrl(source, fetcher);
  if (resolved === null) return null;
  const cookie = await readCookieHeader(dependencies.cookieFile);
  const headers = {
    ...BILIBILI_HEADERS,
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const query =
    resolved.bvid !== undefined
      ? `bvid=${resolved.bvid}`
      : `aid=${resolved.aid}`;
  const view = await fetchBilibiliJson<BilibiliViewData>(
    `${API_BASE}/x/web-interface/view?${query}`,
    fetcher,
    headers,
  );
  const page = view.pages[resolved.page - 1] ?? view.pages[0];
  if (page === undefined) return null;
  const url = `https://www.bilibili.com/video/${view.bvid}/?p=${page.page}`;
  const post: PreviewPost = {
    id: `${view.bvid}-p${page.page}`,
    url,
    authorName: view.owner.name,
    text: buildDescription(view.title, view.desc, page),
    media: [],
  };
  try {
    const prepare = () =>
      prepareBilibiliMedia(
        url,
        view.bvid,
        page,
        headers,
        fetcher,
        dependencies,
      );
    let media: Awaited<ReturnType<typeof prepare>>;
    try {
      media = await prepare();
    } catch (error) {
      // Signed URLs can expire while a track is being transferred. Re-fetch
      // playback once, after deleting the partial attempt, never retry forever.
      if (!(error instanceof BilibiliCdnError) || !error.authenticationRejected)
        throw error;
      media = await prepare();
    }
    post.media = [
      {
        kind: "video",
        url,
        width: media.width,
        height: media.height,
        ...(media.duration !== undefined ? { duration: media.duration } : {}),
        ...(media.thumbnailFilePath !== undefined
          ? { thumbnailFilePath: media.thumbnailFilePath }
          : {}),
        supportsStreaming: true,
        localFilePath: media.localFilePath,
        forceUpload: true,
        allowDocumentFallback: false,
        preserveHtmlCaption: true,
      },
    ];
    post.cleanupPaths = [media.tempDir];
  } catch (error) {
    logger.warn(
      { err: error, bilibiliUrl: url },
      "Failed to prepare Bilibili media; using text preview",
    );
  }
  return post;
}

async function prepareBilibiliMedia(
  canonicalUrl: string,
  bvid: string,
  page: BilibiliViewPage,
  headers: Record<string, string>,
  fetcher: Fetcher,
  dependencies: BilibiliDependencies,
) {
  const run = dependencies.runCommand ?? runCommand;
  const checkDisk = dependencies.checkDisk ?? assertBilibiliDiskSpace;
  const ffmpeg = dependencies.ffmpegPath ?? "ffmpeg";
  // Request all available qualities, but never fabricate access to unavailable
  // tracks. Prefer H.264 for Telegram; no duration/resolution/bitrate/size filter.
  const info = await fetchBilibiliPlayInfo<BilibiliPlayInfo>(
    {
      bvid,
      cid: String(page.cid),
      qn: "127",
      fnver: "0",
      fnval: "4048",
      fourk: "1",
      platform: "web",
      prefer_codec: "7",
    },
    fetcher,
    headers,
  );
  const tempDir = await (dependencies.createTempDir ?? createBilibiliTempDir)();
  retainBilibiliTempDir(tempDir);
  const finalPath = join(tempDir, `${bvid}-p${page.page}.mp4`);
  const downloadHeaders = {
    ...BILIBILI_HEADERS,
    Referer: canonicalUrl,
    Origin: "https://www.bilibili.com",
  };
  const inputs: string[] = [];
  const download = async (urls: string[], name: string) => {
    const path = join(tempDir, name);
    if (dependencies.downloadStream !== undefined) {
      await dependencies.downloadStream(urls, path, downloadHeaders, fetcher);
    } else {
      await downloadBilibiliStream(urls, path, downloadHeaders, fetcher, {
        checkDisk: (bytes) => checkDisk(tempDir, bytes),
      });
    }
    inputs.push(path);
    return path;
  };
  try {
    await checkDisk(tempDir, 0);
    let mergeInputs: string[];
    let requireAudio = false;
    if (info.durl !== undefined && info.durl.length > 0) {
      // A muxed MP4 needs no audio/video merge. Download once to inspect actual
      // display dimensions and avoid asking Telegram to fetch Referer-only URLs.
      const segments = [...info.durl].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0),
      );
      for (const [index, segment] of segments.entries()) {
        await download(
          [segment.url, ...(segment.backup_url ?? [])],
          `segment-${index}.mp4`,
        );
      }
      if (inputs.length === 1) {
        mergeInputs = ["-i", inputs[0]!];
      } else {
        const list = join(tempDir, "segments.txt");
        // Relative generated names, never an API-supplied path or shell string.
        await writeFile(
          list,
          inputs.map((p) => `file '${basename(p)}'`).join("\n"),
        );
        mergeInputs = ["-f", "concat", "-safe", "1", "-i", list];
      }
    } else {
      const selected = selectBilibiliFormats(info);
      const video = await download(streamUrls(selected.video), "video.m4s");
      mergeInputs = ["-i", video];
      if (selected.audio !== undefined) {
        const audio = await download(streamUrls(selected.audio), "audio.m4s");
        mergeInputs.push("-i", audio, "-map", "0:v:0", "-map", "1:a:0");
        requireAudio = true;
      }
    }
    const inputBytes = (await Promise.all(inputs.map((p) => stat(p)))).reduce(
      (sum, s) => sum + s.size,
      0,
    );
    await checkDisk(tempDir, inputBytes + 16 * 1024 * 1024);
    // Check disk throughout remux/faststart too, not just network downloads.
    await runWithDiskGuard(
      run,
      ffmpeg,
      [
        "-y",
        "-v",
        "error",
        ...mergeInputs,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        finalPath,
      ],
      () => checkDisk(tempDir, 0),
    );
    if ((await stat(finalPath)).size === 0)
      throw new Error("Empty Bilibili video");
    for (const path of inputs) await rm(path, { force: true });
    await rm(join(tempDir, "segments.txt"), { force: true });
    const probe = await probeBilibiliVideo(
      finalPath,
      run,
      dependencies.ffprobePath,
      requireAudio,
    );
    let thumbnailFilePath: string | undefined;
    const thumbnail = join(tempDir, "thumbnail.jpg");
    try {
      // FFmpeg autorotation + explicit display aspect keeps the post preview in
      // agreement with playback. Only the still image is encoded, never video.
      const scale =
        probe.width >= probe.height
          ? `scale=320:${Math.max(2, Math.round((320 * probe.height) / probe.width))}`
          : `scale=${Math.max(2, Math.round((320 * probe.width) / probe.height))}:320`;
      await run(ffmpeg, [
        "-y",
        "-v",
        "error",
        "-i",
        finalPath,
        "-frames:v",
        "1",
        "-vf",
        `${scale},setsar=1`,
        "-q:v",
        "5",
        thumbnail,
      ]);
      if (
        (await stat(thumbnail)).size > 0 &&
        (await stat(thumbnail)).size < 200_000
      ) {
        thumbnailFilePath = thumbnail;
      }
    } catch {
      // Let Telegram generate a thumbnail; never replace it with a mismatched
      // landscape page cover when the video's display aspect is different.
      await rm(thumbnail, { force: true });
    }
    return { localFilePath: finalPath, tempDir, ...probe, thumbnailFilePath };
  } catch (error) {
    await releaseBilibiliTempDir(tempDir);
    throw error;
  }
}

export function selectBilibiliFormats(info: BilibiliPlayInfo): {
  video: BilibiliDashStream;
  audio?: BilibiliDashStream;
} {
  const videos = (info.dash?.video ?? []).filter(
    (s) => streamUrls(s).length > 0,
  );
  // Codec is a preference, NOT an exclusion. If only HEVC/AV1 is available,
  // preserve it without transcoding and let Telegram handle the MP4.
  videos.sort(
    (a, b) =>
      Number(isAvc(b)) - Number(isAvc(a)) ||
      (b.id ?? 0) - (a.id ?? 0) ||
      (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
  );
  const audios = (info.dash?.audio ?? []).filter(
    (s) => streamUrls(s).length > 0,
  );
  audios.sort(
    (a, b) =>
      Number(b.codecs?.startsWith("mp4a") === true) -
        Number(a.codecs?.startsWith("mp4a") === true) ||
      (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
  );
  const video = videos[0];
  if (video === undefined) throw new Error("Bilibili returned no video stream");
  return { video, ...(audios[0] !== undefined ? { audio: audios[0] } : {}) };
}

function isAvc(stream: BilibiliDashStream): boolean {
  return stream.codecid === 7 || stream.codecs?.startsWith("avc1") === true;
}

function streamUrls(stream: BilibiliDashStream): string[] {
  return [
    ...new Set(
      [
        stream.baseUrl,
        stream.base_url,
        ...(stream.backupUrl ?? []),
        ...(stream.backup_url ?? []),
      ].filter(
        (url): url is string => typeof url === "string" && url.length > 0,
      ),
    ),
  ];
}

async function runCommand(file: string, args: string[]) {
  return await new Promise<{ stdout: string; stderr: string }>(
    (resolve, reject) => {
      execFile(
        file,
        args,
        { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error !== null) {
            reject(
              new Error(`${basename(file)} failed: ${stderr || error.message}`),
            );
          } else {
            resolve({ stdout, stderr });
          }
        },
      );
    },
  );
}

async function runWithDiskGuard(
  run: BilibiliCommandRunner,
  file: string,
  args: string[],
  check: () => Promise<void>,
): Promise<void> {
  // For the native runner use AbortSignal to stop FFmpeg before disk fills.
  if (run === runCommand) {
    const controller = new AbortController();
    let diskError: Error | undefined;
    const timer = setInterval(() => {
      void check().catch((error) => {
        diskError =
          error instanceof Error
            ? error
            : new Error("Disk space check failed", { cause: error });
        controller.abort();
      });
    }, 1000);
    timer.unref();
    try {
      await new Promise<void>((resolve, reject) => {
        execFile(
          file,
          args,
          { signal: controller.signal, maxBuffer: 4 * 1024 * 1024 },
          (error, _stdout, stderr) => {
            if (error !== null)
              reject(
                diskError ??
                  new Error(
                    `${basename(file)} failed: ${stderr || error.message}`,
                  ),
              );
            else resolve();
          },
        );
      });
    } finally {
      clearInterval(timer);
    }
  } else {
    await run(file, args);
  }
}

async function readCookieHeader(
  path: string | undefined,
): Promise<string | undefined> {
  if (!path) return undefined;
  // Optional credentials are only sent to the API, never media CDN nodes.
  const cookies = (await readFile(path, "utf8"))
    .split(/\r?\n/)
    .map((line) => (line.startsWith("#HttpOnly_") ? line.slice(10) : line))
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split("\t"))
    .filter(
      (f) =>
        f.length >= 7 &&
        /^(?:\.)?bilibili\.com$/.test(f[0] ?? "") &&
        (Number(f[4]) === 0 || Number(f[4]) > Date.now() / 1000),
    )
    .map((f) => `${f[5]}=${f[6]}`);
  return cookies.length > 0 ? cookies.join("; ") : undefined;
}

export async function resolveBilibiliUrl(
  source: BilibiliUrl,
  fetcher: Fetcher = fetch,
): Promise<Extract<BilibiliUrl, { kind: "direct" }> | null> {
  if (source.kind === "direct") return source;
  let url = source.url;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetchBilibiliWithRetry(url, fetcher, {
      headers: BILIBILI_HEADERS,
      redirect: "manual",
    });
    const location = response.headers.get("location");
    const status = response.status;
    await cancelBilibiliResponse(response);
    if (status < 300 || status >= 400 || location === null) return null;
    const target = new URL(location, url);
    if (
      !["https:", "http:"].includes(target.protocol) ||
      target.username ||
      target.password
    )
      return null;
    const direct = parseBilibiliVideoUrl(target.href);
    if (direct !== null) return direct;
    if (target.hostname !== "b23.tv") return null;
    url = target.href;
  }
  return null;
}

function buildDescription(
  title: string,
  desc: string,
  page: BilibiliViewPage,
): string {
  return [
    title,
    ...(page.part.trim() !== "" && page.part.trim() !== title.trim()
      ? [`分P ${page.page}: ${page.part}`]
      : []),
    ...(desc.trim() !== "" ? [desc.trim()] : []),
  ].join("\n\n");
}
