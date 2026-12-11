import { InputFile } from "grammy";
import type { TelegramMediaGroupItem } from "./telegram-preview.js";

export function withVideoDimensions(
  media: TelegramMediaGroupItem,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (media.type !== "video") return options;
  return {
    ...options,
    ...(media.width !== undefined ? { width: media.width } : {}),
    ...(media.height !== undefined ? { height: media.height } : {}),
    ...(media.duration !== undefined ? { duration: media.duration } : {}),
    ...(media.supportsStreaming === true ? { supports_streaming: true } : {}),
    ...(media.thumbnailFilePath !== undefined
      ? { thumbnail: new InputFile(media.thumbnailFilePath) }
      : media.thumbnailUrl !== undefined
        ? { cover: media.thumbnailUrl.replace(/^http:/, "https:") }
        : {}),
  };
}
