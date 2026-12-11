import assert from "node:assert/strict";
import test from "node:test";
import { Api, GrammyError, InputFile } from "grammy";
import {
  buildTelegramCarousel,
  sendTelegramCarousel,
  shouldUseCarousel,
} from "../libs/telegram-carousel.js";
import {
  buildTelegramPreview,
  type TelegramMediaGroupPreview,
} from "../libs/telegram-preview.js";
import { splitTelegramMediaBatches } from "../libs/telegram-media-batches.js";

function preview(count: number): TelegramMediaGroupPreview {
  const result = buildTelegramPreview({
    id: "20",
    url: "https://x.com/test/status/20",
    authorName: "A & B",
    text: "<hello>\nworld",
    media: Array.from({ length: count }, (_, i) => ({
      kind: "photo",
      url: `https://pbs.twimg.com/media/photo_${i}.jpg?name=orig`,
      spoiler: true,
      altText: `Photo ${i + 1}`,
    })),
  });
  assert.equal(result.kind, "mediaGroup");
  return result;
}

for (const count of [0, 1, 4, 5, 10, 11, 20]) {
  test(`carousel threshold for ${count} photos`, () => {
    assert.equal(
      shouldUseCarousel(count === 0 ? [] : preview(count).media),
      count > 4,
    );
  });
}

test("keeps 20 photos in one native slideshow, preserving order, spoilers and alt text", () => {
  const source = preview(20);
  const rich = buildTelegramCarousel(source);
  assert.equal(rich.media?.length, 20);
  assert.equal(rich.html?.match(/<tg-slideshow>/g)?.length, 1);
  assert.equal(rich.html?.match(/<img /g)?.length, 20);
  assert.match(rich.html, /&lt;hello&gt;<br>world/);
  assert.match(rich.html, /图20: Photo 20/);
  assert.deepEqual(
    rich.media?.map((entry) => entry.media.media),
    source.media.map((item) => item.media),
  );
  assert.ok(
    rich.media?.every(
      (entry) => entry.media.type === "photo" && entry.media.has_spoiler,
    ),
  );
  assert.equal(rich.html?.match(/ tg-spoiler/g)?.length, 20);
});

for (const kind of ["animation", "video"] as const) {
  for (const count of [0, 1, 4, 5, 19]) {
    test(`${count} photos with ${kind} never use a carousel`, () => {
      const source = preview(Math.max(count, 1));
      source.media = source.media.slice(0, count);
      const animated = buildTelegramPreview({
        id: "21",
        url: "https://x.com/test/status/21",
        authorName: "Test",
        text: "",
        media: [{ kind, url: "https://example.com/animated.mp4" }],
      });
      assert.equal(animated.kind, "mediaGroup");
      source.media.splice(Math.floor(count / 2), 0, ...animated.media);
      assert.equal(shouldUseCarousel(source.media), false);
      assert.throws(
        () => buildTelegramCarousel(source),
        /photos and no other media/,
      );
      const batches = splitTelegramMediaBatches(source.media);
      assert.deepEqual(batches.flat(), source.media);
      assert.ok(batches.every((batch) => batch.length <= 10));
      assert.ok(
        batches.every(
          (batch) =>
            batch.every((item) => item.type === "document") ||
            batch.every((item) => item.type !== "document"),
        ),
      );
    });
  }
}

function remoteError(): GrammyError {
  return new GrammyError(
    "Rejected",
    { ok: false, error_code: 400, description: "WEBPAGE_CURL_FAILED" },
    "sendRichMessage",
    {},
  );
}

test("uploads all 20 photos after URL rejection, including CDN size fallback", async () => {
  const source = preview(20);
  let sends = 0;
  let downloads = 0;
  const result = await sendTelegramCarousel(
    source,
    (rich) => {
      if (++sends === 1) throw remoteError();
      assert.equal(rich.media?.length, 20);
      assert.ok(
        rich.media?.every((entry) => entry.media.media instanceof InputFile),
      );
      return Promise.resolve(42);
    },
    (url) => {
      assert.ok(typeof url === "string");
      downloads++;
      return Promise.resolve(
        url.includes("name=orig")
          ? new Response(null, { status: 404 })
          : new Response("image"),
      );
    },
  );
  assert.equal(result, 42);
  assert.equal(sends, 2);
  assert.equal(downloads, 60);
});

test("does not retry ambiguous transport errors", async () => {
  let sends = 0;
  await assert.rejects(
    sendTelegramCarousel(preview(5), () => {
      sends++;
      throw new Error("connection lost");
    }),
    /connection lost/,
  );
  assert.equal(sends, 1);
});

test("reuses uploads after an HTML error without losing the slideshow or escaped text", async () => {
  const source = preview(5);
  let sends = 0;
  let downloads = 0;
  let firstUpload: string | InputFile | undefined;
  await sendTelegramCarousel(
    source,
    (rich) => {
      if (++sends === 1) throw remoteError();
      if (sends === 2) {
        firstUpload = rich.media?.[0]?.media.media;
        throw new GrammyError(
          "Rejected",
          { ok: false, error_code: 400, description: "can't parse entities" },
          "sendRichMessage",
          {},
        );
      }
      assert.ok(firstUpload instanceof InputFile);
      assert.equal(rich.media?.[0]?.media.media, firstUpload);
      assert.match(rich.html!, /&lt;hello&gt;/);
      assert.match(rich.html!, /<tg-slideshow>/);
      return Promise.resolve();
    },
    () => {
      downloads++;
      return Promise.resolve(new Response("photo"));
    },
  );
  assert.equal(sends, 3);
  assert.equal(downloads, 5);
});

test("download failure never sends a partial carousel", async () => {
  let sends = 0;
  await assert.rejects(
    sendTelegramCarousel(
      preview(5),
      () => {
        sends++;
        throw remoteError();
      },
      () => Promise.resolve(new Response(null, { status: 503 })),
    ),
    /HTTP 503/,
  );
  assert.equal(sends, 1);
});

test("grammY serializes native carousel uploads and reply parameters", async () => {
  const source = preview(20);
  const uploads = source.media.map(
    (_, i) => new InputFile(new Uint8Array([i]), `${i}.jpg`),
  );
  let requestBody = "";
  const api = new Api("test-token", {
    fetch: (_url: string | URL | Request, init?: RequestInit) => {
      const response = new Response(init?.body);
      return response.text().then((body) => {
        requestBody = body;
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 123 } }),
          {
            headers: { "content-type": "application/json" },
          },
        );
      });
    },
  });
  await api.sendRichMessage(1, buildTelegramCarousel(source, uploads), {
    reply_parameters: { message_id: 100 },
  });
  assert.equal(requestBody.match(/filename=/g)?.length, 20);
  assert.match(requestBody, /tg-slideshow/);
  assert.match(requestBody, /"message_id":100/);
});
