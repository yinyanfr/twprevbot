import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

for (const scenario of [
  {
    name: "unset allowlist preserves private chats",
    allowlist: "",
    chatId: 1,
    chatType: "private",
    allowed: true,
  },
  {
    name: "unset allowlist allows groups",
    allowlist: "",
    chatId: -42,
    chatType: "group",
    allowed: true,
  },
  {
    name: "allowlisted group",
    allowlist: "-42,-100123",
    chatId: -42,
    chatType: "group",
    allowed: true,
  },
  {
    name: "allowlisted supergroup",
    allowlist: "-42,-100123",
    chatId: -100123,
    chatType: "supergroup",
    allowed: true,
  },
  {
    name: "unlisted group is silently ignored",
    allowlist: "-42,-100123",
    chatId: -99,
    chatType: "group",
    allowed: false,
  },
  {
    name: "private chat is ignored when restricted",
    allowlist: "-42",
    chatId: 1,
    chatType: "private",
    allowed: false,
  },
]) {
  test(
    `running bot Bilibili access: ${scenario.name}`,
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
                      chat: {
                        id: scenario.chatId,
                        type: scenario.chatType,
                        first_name: "Test",
                        title: "Test",
                      },
                      from: { id: 1, is_bot: false, first_name: "Test" },
                      text: "https://www.bilibili.com/video/BV1xx411c7mD",
                    },
                  },
                ],
              }),
            );
          } else {
            if (!scenario.allowed) finished();
            // Leave the next long poll pending until teardown.
          }
        } else {
          response.end(JSON.stringify({ ok: true, result: true }));
          if (method === "sendMessage") finished();
        }
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address !== null && typeof address !== "string");
      const child = spawn(
        process.execPath,
        [
          "--import",
          new URL("./fixtures/bilibili-fetch.js", import.meta.url).href,
          new URL("../app.js", import.meta.url).pathname,
        ],
        {
          env: {
            ...process.env,
            TGBOTKEY: "123:test-token",
            TGBOTNAME: "test_bot",
            TELEGRAM_API_ROOT: `http://127.0.0.1:${address.port}`,
            TELEGRAM_LOCAL_MODE: "true",
            BILIBILI_ALLOWED_GROUP_IDS: scenario.allowlist,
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
        assert.ok(polls >= 1);
        assert.equal(calls.includes("sendMessage"), scenario.allowed);
        assert.equal(calls.includes("sendChatAction"), scenario.allowed);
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
}
