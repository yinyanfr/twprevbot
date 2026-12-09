import "dotenv/config";

export type AppConfig = {
  botToken: string;
  botName: string;
  telegramApiRoot?: string;
  telegramLocalMode: boolean;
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

  return {
    botToken,
    botName,
    ...(telegramApiRoot !== undefined && telegramApiRoot !== ""
      ? { telegramApiRoot: telegramApiRoot.replace(/\/$/, "") }
      : {}),
    telegramLocalMode,
  };
}
