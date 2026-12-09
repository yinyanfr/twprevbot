import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../configs/index.js";

const credentials = { TGBOTKEY: "test-token", TGBOTNAME: "test_bot" };

test("uses configured self-hosted Telegram API and local mode", () => {
  assert.deepEqual(
    loadConfig({
      ...credentials,
      TELEGRAM_API_ROOT: " http://telegram-bot-api:8081/ ",
      TELEGRAM_LOCAL_MODE: "true",
      BILIBILI_COOKIE_FILE: "/unused/cookies.txt",
      FFMPEG_PATH: "/unused/ffmpeg",
    }),
    {
      botToken: "test-token",
      botName: "test_bot",
      telegramApiRoot: "http://telegram-bot-api:8081",
      telegramLocalMode: true,
    },
  );
});

test("does not silently use the public API when local mode has no endpoint", () => {
  assert.throws(
    () => loadConfig({ ...credentials, TELEGRAM_LOCAL_MODE: "true" }),
    /requires TELEGRAM_API_ROOT/,
  );
  assert.throws(
    () =>
      loadConfig({
        ...credentials,
        TELEGRAM_LOCAL_MODE: "true",
        TELEGRAM_API_ROOT: " ",
      }),
    /requires TELEGRAM_API_ROOT/,
  );
});
