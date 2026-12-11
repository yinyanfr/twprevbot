import { createHash } from "node:crypto";

export type Fetcher = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export const BILIBILI_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
export const BILIBILI_HEADERS = {
  "User-Agent": BILIBILI_USER_AGENT,
  Referer: "https://www.bilibili.com/",
};
const BASE = "https://api.bilibili.com";
const MIXIN_INDICES = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];
type KeyCache = { keys: Promise<[string, string]>; expires: number };
const keyCaches = new WeakMap<Fetcher, KeyCache>();
const cooldowns = new WeakMap<Fetcher, number>();

export class BilibiliApiError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(`Bilibili API error: ${code} ${message}`);
  }
}

export async function cancelBilibiliResponse(
  response: Response,
): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body may already be closed.
  }
}

export async function fetchBilibiliWithRetry(
  url: string,
  fetcher: Fetcher,
  init: RequestInit,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetcher(url, {
        ...init,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (
        attempt > 0 ||
        !(
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === "TimeoutError")
        )
      )
        throw error;
    }
  }
}

export async function fetchBilibiliJson<T>(
  url: string,
  fetcher: Fetcher,
  headers: Record<string, string>,
  allowedCodes: readonly number[] = [0],
): Promise<T> {
  const response = await fetchBilibiliWithRetry(url, fetcher, { headers });
  if (!response.ok) {
    await cancelBilibiliResponse(response);
    throw new BilibiliApiError(response.status, "HTTP request failed");
  }
  const payload = (await response.json()) as {
    code: number;
    message?: string;
    data?: T;
  };
  if (!allowedCodes.includes(payload.code) || payload.data == null) {
    throw new BilibiliApiError(
      payload.code,
      payload.message ?? "Empty response",
    );
  }
  return payload.data;
}

export function signBilibiliWbi(
  params: Record<string, string>,
  imgKey: string,
  subKey: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const source = imgKey + subKey;
  const mixin = MIXIN_INDICES.map((index) => source[index])
    .join("")
    .slice(0, 32);
  const values = { ...params, wts: String(nowSeconds) };
  const encode = (value: string) =>
    encodeURIComponent(value).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const query = Object.entries(values)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(
      ([key, value]) =>
        `${encode(key)}=${encode(value.replace(/[!'()*]/g, ""))}`,
    )
    .join("&");
  return `${query}&w_rid=${createHash("md5")
    .update(query + mixin)
    .digest("hex")}`;
}

export async function fetchBilibiliViewInfo<T>(
  params: Record<string, string>,
  fetcher: Fetcher,
  headers: Record<string, string>,
): Promise<T> {
  try {
    return await fetchBilibiliJson<T>(
      `${BASE}/x/web-interface/view?${new URLSearchParams(params)}`,
      fetcher,
      headers,
    );
  } catch (error) {
    // The legacy detail route can be blocked while the official WBI route
    // remains available. Do not retry missing/private videos or network errors.
    if (
      !(error instanceof BilibiliApiError) ||
      ![412, -412, -352].includes(error.code)
    )
      throw error;
  }
  const [img, sub] = await getKeys(fetcher, headers);
  return await fetchBilibiliJson<T>(
    `${BASE}/x/web-interface/wbi/view?${signBilibiliWbi(params, img, sub)}`,
    fetcher,
    headers,
  );
}

async function getKeys(
  fetcher: Fetcher,
  headers: Record<string, string>,
): Promise<[string, string]> {
  let cache = keyCaches.get(fetcher);
  if (cache === undefined || cache.expires < Date.now()) {
    const keys = (async (): Promise<[string, string]> => {
      const nav = await fetchBilibiliJson<{
        wbi_img?: { img_url: string; sub_url: string };
      }>(`${BASE}/x/web-interface/nav`, fetcher, headers, [0, -101]);
      const extract = (url: string) =>
        new URL(url).pathname.split("/").at(-1)?.split(".")[0] ?? "";
      const img = nav.wbi_img === undefined ? "" : extract(nav.wbi_img.img_url);
      const sub = nav.wbi_img === undefined ? "" : extract(nav.wbi_img.sub_url);
      if (img.length !== 32 || sub.length !== 32) {
        throw new Error("Bilibili returned invalid WBI keys");
      }
      return [img, sub];
    })();
    cache = { keys, expires: Date.now() + 60 * 60_000 };
    keyCaches.set(fetcher, cache);
    void keys.catch(() => {
      if (keyCaches.get(fetcher) === cache) keyCaches.delete(fetcher);
    });
  }
  return await cache.keys;
}

export async function fetchBilibiliPlayInfo<
  T extends {
    v_voucher?: string;
    vVoucher?: string;
  },
>(
  params: Record<string, string>,
  fetcher: Fetcher,
  headers: Record<string, string>,
): Promise<T> {
  if ((cooldowns.get(fetcher) ?? 0) > Date.now()) {
    throw new BilibiliApiError(-352, "Playback API is cooling down");
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const [img, sub] = await getKeys(fetcher, headers);
      const result = await fetchBilibiliJson<T>(
        `${BASE}/x/player/wbi/playurl?${signBilibiliWbi(params, img, sub)}`,
        fetcher,
        headers,
      );
      if (result.v_voucher || result.vVoucher) {
        throw new BilibiliApiError(
          -352,
          "Playback requires security verification",
        );
      }
      return result;
    } catch (error) {
      if (error instanceof BilibiliApiError) {
        if ([-352, -412, 412, 429].includes(error.code)) {
          cooldowns.set(fetcher, Date.now() + 2 * 60_000);
        } else if (attempt === 0 && error.code === -403) {
          keyCaches.delete(fetcher);
          continue;
        }
      }
      throw error;
    }
  }
}
