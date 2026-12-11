import assert from "node:assert/strict";
import { Api, InputFile } from "grammy";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { withVideoDimensions } from "../libs/telegram-video.js";

test("grammY uploads video/thumbnail with portrait display dimensions and no page-cover override", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "twprevbot-thumbnail-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const thumbnail = join(root, "thumbnail.jpg");
  await writeFile(thumbnail, "thumbnail");
  let request = "";
  const api = new Api("test-token", {
    fetch: async (_url: string | URL | Request, init?: RequestInit) => {
      request = await new Response(init?.body).text();
      return Response.json({ ok: true, result: { message_id: 1 } });
    },
  });
  await api.sendVideo(
    1,
    new InputFile(new Uint8Array([1]), "video.mp4"),
    withVideoDimensions(
      {
        type: "video",
        media: "source",
        width: 386,
        height: 854,
        duration: 1204,
        thumbnailFilePath: thumbnail,
        thumbnailUrl: "https://example.com/wrong-cover.jpg",
        supportsStreaming: true,
      },
      { reply_parameters: { message_id: 100 } },
    ),
  );
  assert.match(request, /name="width"\r\n\r\n386/);
  assert.match(request, /name="height"\r\n\r\n854/);
  assert.match(request, /name="duration"\r\n\r\n1204/);
  assert.match(request, /name="supports_streaming"\r\n\r\ntrue/);
  assert.equal(request.match(/filename=/g)?.length, 2);
  assert.ok(!request.includes("wrong-cover"));
});
