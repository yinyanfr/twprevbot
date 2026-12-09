import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

test(
  "running bot ignores Bilibili links without replying or sending chat actions",
  { timeout: 15_000 },
  async () => {
    const calls: string[] = [];
    let polls = 0;
    let finished!: () => void;
    const processed = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const server = createServer((request, response) => {
      const method = request.url?.split("/").at(-1) ?? "";
      calls.push(method);
      response.setHeader("content-type", "application/json");
      if (method === "getMe") {
        response.end(
          JSON.stringify({
            ok: true,
            result: {
              id: 123,
              is_bot: true,
              first_name: "Test",
              username: "test_bot",
            },
          }),
        );
      } else if (method === "getUpdates") {
        if (++polls === 1) {
          response.end(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 1,
                  message: {
                    message_id: 100,
                    date: 1,
                    chat: { id: 1, type: "private", first_name: "Test" },
                    from: { id: 1, is_bot: false, first_name: "Test" },
                    text: "https://www.bilibili.com/video/BV1xx411c7mD https://b23.tv/example https://www.bilibili.com/video/av170001",
                  },
                },
              ],
            }),
          );
        } else {
          // A second poll means the previous batch has been handled. Leave this
          // long poll pending until teardown so the bot cannot spin.
          finished();
        }
      } else {
        response.end(JSON.stringify({ ok: true, result: true }));
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const child = spawn(
      process.execPath,
      [new URL("../app.js", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          TGBOTKEY: "123:test-token",
          TGBOTNAME: "test_bot",
          TELEGRAM_API_ROOT: `http://127.0.0.1:${address.port}`,
          TELEGRAM_LOCAL_MODE: "true",
        },
        stdio: "ignore",
      },
    );
    const exited = once(child, "exit");
    try {
      await Promise.race([
        processed,
        exited.then(() => {
          throw new Error("Bot exited before processing the test update");
        }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Bot did not process updates")),
            10_000,
          );
          timer.unref();
        }),
      ]);
      assert.ok(polls >= 2);
      assert.ok(!calls.some((method) => /^send/.test(method)));
    } finally {
      child.kill("SIGTERM");
      await exited;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);
