import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  assertBilibiliDiskSpace,
  BilibiliDiskSpaceError,
} from "./bilibili-files.js";
import type { Fetcher } from "./bilibili-api.js";
import { logger } from "../libs/logger.js";

const MIRRORS = [
  "upos-sz-mirroraliov.bilivideo.com",
  "upos-sz-mirrorcosov.bilivideo.com",
  "upos-sz-mirrorhwov.bilivideo.com",
  "upos-sz-mirrorcoso1.bilivideo.com",
  "upos-sz-mirrorhwo1.bilivideo.com",
  "upos-sz-mirror08c.bilivideo.com",
];
const coolingHosts = new Map<string, number>();

function isRisky(url: URL): boolean {
  return (
    /(?:mcdn|pcdn|gotcha|mirror14b)|(?:^|\.)(?:szbdyd\.com|mountaintoys\.cn|nexusedgeio\.com)$/.test(
      url.hostname,
    ) ||
    url.searchParams.get("os") === "mcdn" ||
    (url.port !== "" && url.port !== "443")
  );
}

export function bilibiliCdnCandidates(urls: readonly string[]): string[] {
  const valid: URL[] = [];
  for (const raw of urls) {
    try {
      const url = new URL(raw);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/.test(
          url.hostname,
        )
      )
        continue;
      valid.push(url);
    } catch {
      // Invalid API candidates must not prevent trying the remaining URLs.
    }
  }
  // Only standard UPOS resource paths are portable. Preserve signed path/query
  // bytes exactly; Akamai and /v1/resource addresses must never be synthesized.
  const donor = [
    ...valid.filter((url) => !isRisky(url)),
    ...valid.filter(isRisky),
  ].find(
    (url) =>
      url.protocol === "https:" &&
      /\.bilivideo\.(?:com|cn|net)$/.test(url.hostname) &&
      url.pathname.startsWith("/upgcxcode/") &&
      url.searchParams.get("gen") !== "playurlv2_itemsvideo",
  );
  const mirrors =
    donor === undefined
      ? []
      : MIRRORS.map((host) => {
          const url = new URL(donor.href);
          url.host = host;
          url.port = "";
          return url.href;
        });
  const originals = valid.filter((url) => !isRisky(url)).map((url) => url.href);
  const risky = valid.filter(isRisky).map((url) => url.href);
  return [...new Set([...originals, ...mirrors, ...risky])];
}

export type BilibiliDownloadOptions = {
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  checkDisk?: (additionalBytes: number) => Promise<void>;
};

export class BilibiliCdnError extends Error {
  constructor(public readonly authenticationRejected: boolean) {
    super("All Bilibili CDN candidates failed");
  }
}

export async function downloadBilibiliStream(
  urls: readonly string[],
  destination: string,
  headers: Record<string, string>,
  fetcher: Fetcher,
  options: BilibiliDownloadOptions = {},
): Promise<number> {
  const checkDisk =
    options.checkDisk ??
    ((bytes: number) => assertBilibiliDiskSpace(dirname(destination), bytes));
  const candidates = bilibiliCdnCandidates(urls);
  let authenticationRejected = false;
  // Bound node memory across requests without permanently blacklisting a CDN.
  for (const [host, until] of coolingHosts) {
    if (until <= Date.now()) coolingHosts.delete(host);
  }
  const ordered = [
    ...candidates.filter((url) => !coolingHosts.has(new URL(url).host)),
    ...candidates.filter((url) => coolingHosts.has(new URL(url).host)),
  ];
  for (const url of ordered) {
    const host = new URL(url).host;
    const controller = new AbortController();
    const arm = (ms: number) => {
      const timer = setTimeout(() => controller.abort(), ms);
      timer.unref();
      return timer;
    };
    let timer = arm(options.connectTimeoutMs ?? 8_000);
    let response: Response | undefined;
    let received = 0;
    try {
      await checkDisk(0);
      // Range GET exercises the same path as a real download. Some healthy
      // Bilibili nodes reject HEAD, so it must not be used as a health test.
      response = await fetcher(url, {
        headers: { ...headers, Range: "bytes=0-" },
        signal: controller.signal,
        redirect: "error",
      });
      clearTimeout(timer);
      timer = arm(options.idleTimeoutMs ?? 15_000);
      if (![200, 206].includes(response.status) || response.body === null) {
        authenticationRejected ||= [401, 403, 410].includes(response.status);
        throw new Error(`HTTP ${response.status}`);
      }
      if (
        /text\/|application\/(?:json|xml)/i.test(
          response.headers.get("content-type") ?? "",
        )
      ) {
        throw new Error("CDN returned non-media content");
      }
      const contentLength = response.headers.get("content-length");
      const declared =
        contentLength === null ? undefined : Number(contentLength);
      let expected = declared;
      if (response.status === 206) {
        const range = /^bytes 0-(\d+)\/(\d+)$/.exec(
          response.headers.get("content-range") ?? "",
        );
        if (
          range === null ||
          Number(range[1]) + 1 !== Number(range[2]) ||
          (declared !== undefined && declared !== Number(range[2]))
        )
          throw new Error("CDN returned an incomplete or mismatched range");
        expected = Number(range[2]);
      }
      if (
        expected !== undefined &&
        (!Number.isSafeInteger(expected) || expected <= 0)
      ) {
        throw new Error("CDN returned an invalid media length");
      }
      // Reserve room for the downloaded track AND the eventual stream-copy MP4.
      await checkDisk((expected ?? 0) * 2);
      let checkedBytes = 0;
      const body = response.body as unknown as AsyncIterable<Uint8Array>;
      const source = Readable.from(
        (async function* () {
          for await (const chunk of body) {
            clearTimeout(timer);
            timer = arm(options.idleTimeoutMs ?? 15_000);
            received += chunk.byteLength;
            if (
              received - checkedBytes >= 8 * 1024 * 1024 ||
              checkedBytes === 0
            ) {
              await checkDisk(received);
              checkedBytes = received;
            }
            if (expected !== undefined && received > expected) {
              throw new Error("CDN sent more bytes than declared");
            }
            yield chunk;
          }
        })(),
      );
      await pipeline(source, createWriteStream(destination, { mode: 0o600 }), {
        signal: controller.signal,
      });
      if (received === 0 || (expected !== undefined && received !== expected)) {
        throw new Error("CDN returned truncated media");
      }
      coolingHosts.delete(host);
      return received;
    } catch (error) {
      const timedOut = controller.signal.aborted;
      controller.abort();
      await rm(destination, { force: true });
      if (
        error instanceof BilibiliDiskSpaceError ||
        ["ENOSPC", "EDQUOT", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      // A 403 can be specific to a rewritten signed URL, not a broken host.
      if (response === undefined || timedOut) {
        coolingHosts.set(host, Date.now() + 60_000);
      }
      logger.warn(
        { host, status: response?.status, receivedBytes: received },
        "Bilibili CDN candidate failed; trying next",
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
      try {
        await response?.body?.cancel();
      } catch {
        // pipeline may already have destroyed or consumed the stream.
      }
    }
  }
  throw new BilibiliCdnError(authenticationRejected);
}
