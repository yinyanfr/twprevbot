import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../configs/index.js";

const credentials = { TGBOTKEY: "test-token", TGBOTNAME: "test_bot" };

test("Bilibili group allowlist defaults to unrestricted when unset or empty", () => {
  for (const value of [undefined, "", " \t "]) {
    assert.equal(
      loadConfig({ ...credentials, BILIBILI_ALLOWED_GROUP_IDS: value })
        .bilibiliAllowedGroupIds,
      undefined,
    );
  }
});

test("Bilibili group allowlist accepts multiple unique group IDs", () => {
  assert.deepEqual(
    loadConfig({
      ...credentials,
      BILIBILI_ALLOWED_GROUP_IDS: " -1001234567890, -42\n-1009876543210 -42 ",
    }).bilibiliAllowedGroupIds,
    [-1001234567890, -42, -1009876543210],
  );
});

test("invalid Bilibili group allowlists fail rather than silently allowing all chats", () => {
  for (const value of [
    "abc",
    "123",
    "0",
    "-1.5",
    "-9007199254740992",
    ",",
    "-42,",
  ]) {
    assert.throws(
      () => loadConfig({ ...credentials, BILIBILI_ALLOWED_GROUP_IDS: value }),
      /BILIBILI_ALLOWED_GROUP_IDS/,
    );
  }
});

test("uses configured self-hosted Telegram API and local mode", () => {
  assert.deepEqual(
    loadConfig({
      ...credentials,
      TELEGRAM_API_ROOT: " http://telegram-bot-api:8081/ ",
      TELEGRAM_LOCAL_MODE: "true",
      BILIBILI_COOKIE_FILE: "/unused/cookies.txt",
      FFMPEG_PATH: "/unused/ffmpeg",
      FFPROBE_PATH: "/unused/ffprobe",
    }),
    {
      botToken: "test-token",
      botName: "test_bot",
      telegramApiRoot: "http://telegram-bot-api:8081",
      telegramLocalMode: true,
      bilibiliCookieFile: "/unused/cookies.txt",
      ffmpegPath: "/unused/ffmpeg",
      ffprobePath: "/unused/ffprobe",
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
