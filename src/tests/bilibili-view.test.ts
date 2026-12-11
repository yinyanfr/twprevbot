/* eslint-disable @typescript-eslint/require-await -- Async fetch doubles. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  BilibiliApiError,
  fetchBilibiliViewInfo,
  signBilibiliWbi,
  type Fetcher,
} from "../services/bilibili-api.js";

const img = "7cd084941338484aae1ad9425b84077c";
const sub = "4932caff0ff746eab6f01bf08b70ac45";

for (const code of [412, -412, -352]) {
  test(`video details fall back to signed WBI after ${code}`, async () => {
    const calls: URL[] = [];
    const params = { bvid: "BV1doec6QE9J" };
    const fetcher: Fetcher = async (input) => {
      const url = new URL(input);
      calls.push(url);
      if (url.pathname === "/x/web-interface/view") {
        return code === 412
          ? new Response("blocked", { status: 412 })
          : Response.json({ code, message: "blocked" });
      }
      if (url.pathname === "/x/web-interface/nav") {
        return Response.json({
          code: -101,
          data: {
            wbi_img: {
              img_url: `https://i0.hdslb.com/bfs/wbi/${img}.png`,
              sub_url: `https://i0.hdslb.com/bfs/wbi/${sub}.png`,
            },
          },
        });
      }
      assert.equal(url.pathname, "/x/web-interface/wbi/view");
      assert.equal(
        url.search.slice(1),
        signBilibiliWbi(params, img, sub, Number(url.searchParams.get("wts"))),
      );
      return Response.json({ code: 0, data: { title: "难绷tv" } });
    };
    assert.deepEqual(await fetchBilibiliViewInfo(params, fetcher, {}), {
      title: "难绷tv",
    });
    assert.equal(calls.length, 3);
  });
}

test("detail fallback is bounded when WBI is also blocked", async () => {
  let calls = 0;
  const fetcher: Fetcher = async (input) => {
    calls++;
    if (String(input).includes("/nav")) {
      return Response.json({
        code: 0,
        data: {
          wbi_img: {
            img_url: `https://i0.hdslb.com/${img}.png`,
            sub_url: `https://i0.hdslb.com/${sub}.png`,
          },
        },
      });
    }
    return new Response("blocked", { status: 412 });
  };
  await assert.rejects(
    fetchBilibiliViewInfo({ aid: "123" }, fetcher, {}),
    (error: unknown) => error instanceof BilibiliApiError && error.code === 412,
  );
  assert.equal(calls, 3);
});

test("missing videos do not trigger WBI fallback", async () => {
  let calls = 0;
  await assert.rejects(
    fetchBilibiliViewInfo(
      { bvid: "BV1doec6QE9J" },
      async () => {
        calls++;
        return Response.json({ code: -404, message: "not found" });
      },
      {},
    ),
    (error: unknown) =>
      error instanceof BilibiliApiError && error.code === -404,
  );
  assert.equal(calls, 1);
});
