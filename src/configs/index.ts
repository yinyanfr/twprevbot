import "dotenv/config";

export type AppConfig = {
  botToken: string;
  botName: string;
  telegramApiRoot?: string;
  telegramLocalMode: boolean;
  bilibiliCookieFile?: string;
  bilibiliAllowedGroupIds?: number[];
  ffmpegPath?: string;
  ffprobePath?: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const botToken = env.TGBOTKEY;
  const botName = env.TGBOTNAME;
  const telegramApiRoot = env.TELEGRAM_API_ROOT?.trim();
  const telegramLocalMode =
    env.TELEGRAM_LOCAL_MODE?.trim().toLowerCase() === "true";

  if (botToken === undefined || botToken.length === 0) {
    throw new Error("Missing required environment variable TGBOTKEY");
  }

  if (botName === undefined || botName.length === 0) {
    throw new Error("Missing required environment variable TGBOTNAME");
  }

  if (telegramLocalMode && !telegramApiRoot) {
    throw new Error("TELEGRAM_LOCAL_MODE requires TELEGRAM_API_ROOT");
  }

  const groupIds = env.BILIBILI_ALLOWED_GROUP_IDS?.trim();
  const bilibiliAllowedGroupIds = groupIds
    ? [
        ...new Set(
          groupIds.split(/[,\s]+/).map((id) => {
            const value = Number(id);
            if (
              !/^-\d+$/.test(id) ||
              !Number.isSafeInteger(value) ||
              value >= 0
            ) {
              throw new Error(
                "BILIBILI_ALLOWED_GROUP_IDS must contain negative integer group IDs separated by commas or whitespace",
              );
            }
            return value;
          }),
        ),
      ]
    : undefined;

  return {
    botToken,
    botName,
    ...(telegramApiRoot !== undefined && telegramApiRoot !== ""
      ? { telegramApiRoot: telegramApiRoot.replace(/\/$/, "") }
      : {}),
    telegramLocalMode,
    ...(bilibiliAllowedGroupIds ? { bilibiliAllowedGroupIds } : {}),
    ...(env.BILIBILI_COOKIE_FILE?.trim()
      ? { bilibiliCookieFile: env.BILIBILI_COOKIE_FILE.trim() }
      : {}),
    ...(env.FFMPEG_PATH?.trim() ? { ffmpegPath: env.FFMPEG_PATH.trim() } : {}),
    ...(env.FFPROBE_PATH?.trim()
      ? { ffprobePath: env.FFPROBE_PATH.trim() }
      : {}),
  };
}
