import { GrammyError, type InputFile } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { escapeHtml } from "./html.js";
import { downloadAlbum, isRemoteMediaError } from "./telegram-media-batches.js";
import type {
  TelegramMediaGroupItem,
  TelegramMediaGroupPreview,
} from "./telegram-preview.js";

export function shouldUseCarousel(
  media: readonly TelegramMediaGroupItem[],
): boolean {
  return media.filter((item) => item.type === "photo").length > 4;
}

export function buildTelegramCarousel(
  preview: TelegramMediaGroupPreview,
  uploads?: readonly InputFile[],
): InputRichMessage {
  if (!shouldUseCarousel(preview.media) || preview.media.length > 50) {
    throw new Error(
      "A carousel requires more than 4 photos and at most 50 media",
    );
  }
  const media: NonNullable<InputRichMessage["media"]> = [];
  const blocks: string[] = [];
  let slides: string[] = [];
  const flushSlides = () => {
    if (slides.length > 0) {
      blocks.push(
        slides.length === 1
          ? slides[0]!
          : `<tg-slideshow>${slides.join("")}</tg-slideshow>`,
      );
      slides = [];
    }
  };
  for (const [index, item] of preview.media.entries()) {
    const id = `slide_${index}`;
    const file = uploads?.[index] ?? item.media;
    const spoiler = item.has_spoiler === true ? " tg-spoiler" : "";
    if (item.type === "photo") {
      media.push({
        id,
        media: {
          type: "photo",
          media: file,
          ...(item.has_spoiler === undefined
            ? {}
            : { has_spoiler: item.has_spoiler }),
        },
      });
      slides.push(`<img src="tg://photo?id=${id}"${spoiler}/>`);
    } else if (item.type === "video") {
      media.push({
        id,
        media: {
          type: "video",
          media: file,
          ...(item.width === undefined ? {} : { width: item.width }),
          ...(item.height === undefined ? {} : { height: item.height }),
          ...(item.duration === undefined ? {} : { duration: item.duration }),
          ...(item.supportsStreaming === undefined
            ? {}
            : { supports_streaming: item.supportsStreaming }),
          ...(item.has_spoiler === undefined
            ? {}
            : { has_spoiler: item.has_spoiler }),
        },
      });
      slides.push(`<video src="tg://video?id=${id}"${spoiler}></video>`);
    } else {
      // Documents cannot be slides. Keep them between slide groups, in order.
      flushSlides();
      media.push({ id, media: { type: "document", media: file } });
      blocks.push(`<tg-document src="tg://document?id=${id}"></tg-document>`);
    }
  }
  flushSlides();
  return {
    html: `${preview.html.replaceAll("\n", "<br>")}${blocks.join("")}`,
    media,
  };
}

export async function sendTelegramCarousel<T>(
  preview: TelegramMediaGroupPreview,
  send: (message: InputRichMessage) => Promise<T>,
  fetchMedia: typeof fetch = fetch,
): Promise<T> {
  let uploads: InputFile[] | undefined;
  let plain = false;
  for (;;) {
    try {
      return await send(
        buildTelegramCarousel(
          plain ? { ...preview, html: escapeHtml(preview.text) } : preview,
          uploads,
        ),
      );
    } catch (error) {
      if (uploads === undefined && isRemoteMediaError(error)) {
        uploads = await downloadAlbum(preview.media, fetchMedia);
      } else if (
        !plain &&
        error instanceof GrammyError &&
        error.error_code === 400 &&
        /can't parse entities|can't parse rich message/i.test(error.description)
      ) {
        plain = true;
      } else {
        // Never retry ambiguous transport failures: the message may be sent.
        throw error;
      }
    }
  }
}
