import { rm } from "node:fs/promises";
import { Bot, type Context, InputFile } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import { loadConfig } from "./configs/index.js";
import { fetchTwitterThread } from "./services/fx-twitter.js";
import {
  cleanupStaleBilibiliTempDirs,
  fetchBilibiliPreview,
  releaseBilibiliTempDir,
} from "./services/bilibili.js";
import { extractBilibiliUrls, type BilibiliUrl } from "./libs/bilibili-url.js";
import { ActiveBilibiliRequests } from "./libs/active-bilibili-requests.js";
import { SerialTaskQueue } from "./libs/serial-task-queue.js";
import { withVideoDimensions } from "./libs/telegram-video.js";
import { buildBilibiliSendPosts } from "./libs/telegram-bilibili.js";
import {
  buildInlineResult,
  buildAppendedMessage,
  buildTelegramPreview,
  extractTweetUrls,
  getUploadedMediaFallbackTypes,
  logger,
  normalizeThreadResponse,
  sendTelegramMediaBatches,
  startRepeatingChatAction,
} from "./libs/index.js";
import { sendTelegramAlbum } from "./libs/telegram-media-batches.js";
import {
  shouldUseCarousel,
  sendTelegramCarousel,
} from "./libs/telegram-carousel.js";
import type { PreviewPost, TelegramMediaGroupItem } from "./libs/index.js";

type SentMessage = {
  replyMessageId: number;
  appendTarget?: {
    messageId: number;
    content: {
      kind: "text" | "caption";
      html: string;
      text: string;
    };
  };
};

const config = loadConfig();
const bot = new Bot(config.botToken, {
  client: {
    ...(config.telegramApiRoot !== undefined
      ? { apiRoot: config.telegramApiRoot }
      : {}),
    ...(config.telegramLocalMode ? { timeoutSeconds: 60 * 60 } : {}),
  },
});

const TELEGRAM_RETRY_OPTIONS = {
  maxRetryAttempts: 2,
  maxDelaySeconds: 30,
  rethrowHttpErrors: true,
};
const MEDIA_DOWNLOAD_TIMEOUT_MS = 30_000;
const MEMORY_LOG_INTERVAL_MS = 60 * 60 * 1000;
const activeBilibiliRequests = new ActiveBilibiliRequests(2);
const bilibiliTaskQueue = new SerialTaskQueue();

bot.api.config.use(autoRetry(TELEGRAM_RETRY_OPTIONS));

startMemoryMetricsLogging();
await cleanupBilibiliCache();
const bilibiliCleanupTimer = setInterval(() => {
  void cleanupBilibiliCache();
}, 15 * 60_000);
bilibiliCleanupTimer.unref();

async function cleanupBilibiliCache(): Promise<void> {
  try {
    await cleanupStaleBilibiliTempDirs();
  } catch (error) {
    logger.warn({ err: error }, "Failed to clean stale Bilibili cache");
  }
}

bot.on("message:text", (ctx) => {
  const text = ctx.message.text;
  const tweetUrls = extractTweetUrls(text);
  for (const url of extractBilibiliUrls(text)) {
    if (
      config.bilibiliAllowedGroupIds !== undefined &&
      ((ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") ||
        !config.bilibiliAllowedGroupIds.includes(ctx.chat.id))
    ) {
      continue;
    }
    const request = activeBilibiliRequests.acquire(ctx.chat.id, url);
    if (request.kind === "duplicate") {
      if (request.shouldNotify) {
        void replyToSourceMessage(ctx, "该链接正在处理中，请稍候。", url.url);
      }
    } else if (request.kind === "full") {
      void replyToSourceMessage(ctx, "当前任务较多，请稍后再试。", url.url);
    } else {
      // Queue the entire lifetime, including Telegram upload and cleanup, so
      // queued videos never accumulate on disk. Twitter stays independent.
      void bilibiliTaskQueue
        .run(() => processBilibiliRequest(ctx, url))
        .catch((error) => {
          logger.error({ err: error }, "Bilibili task failed");
        })
        .finally(request.release);
    }
  }
  if (tweetUrls.length === 0) {
    return;
  }

  void processMessageText(ctx, tweetUrls).catch((error) => {
    logger.error(
      { err: error, messageId: ctx.message.message_id },
      "Failed to process message text",
    );
  });
});

async function processBilibiliRequest(
  ctx: Context & { message: { message_id: number } },
  url: BilibiliUrl,
): Promise<void> {
  const stopChatAction = startRepeatingChatAction(
    () => ctx.replyWithChatAction("upload_video"),
    {
      onError: (error) =>
        logger.warn({ err: error }, "Bilibili chat action failed"),
    },
  );
  try {
    // Clear abandoned files before a queued download, in addition to the timer.
    await cleanupBilibiliCache();
    const post = await fetchBilibiliPreview(url, fetch, {
      ...(config.bilibiliCookieFile
        ? { cookieFile: config.bilibiliCookieFile }
        : {}),
      ...(config.ffmpegPath ? { ffmpegPath: config.ffmpegPath } : {}),
      ...(config.ffprobePath ? { ffprobePath: config.ffprobePath } : {}),
    });
    if (post === null) {
      await replyToSourceMessage(ctx, `无法解析：${url.url}`, url.url);
      return;
    }
    try {
      let replyTo = ctx.message.message_id;
      for (const part of buildBilibiliSendPosts(post)) {
        replyTo = (await sendPreview(ctx, part, replyTo)).replyMessageId;
      }
    } finally {
      await cleanupPreviewFiles(post);
    }
  } catch (error) {
    logger.warn(
      { err: error, sourceUrl: url.url },
      "Failed to process Bilibili video",
    );
    await replyToSourceMessage(ctx, `读取失败：${url.url}`, url.url);
  } finally {
    stopChatAction();
  }
}

async function processMessageText(
  ctx: Context & { message: { message_id: number } },
  tweetUrls: ReturnType<typeof extractTweetUrls>,
): Promise<void> {
  const stopChatAction = startRepeatingChatAction(
    () => ctx.replyWithChatAction("typing"),
    {
      onError: (error) => {
        logger.warn(
          { err: error, chatId: ctx.chat?.id },
          "Failed to send repeating chat action",
        );
      },
    },
  );

  try {
    for (const tweetUrl of tweetUrls) {
      try {
        const response = await fetchTwitterThread(tweetUrl.id);
        const posts = normalizeThreadResponse(response);

        let replyToMessageId = ctx.message.message_id;
        let previousMessage: SentMessage | undefined;

        for (const post of posts) {
          if (
            post.media.length === 0 &&
            previousMessage?.appendTarget !== undefined
          ) {
            const appendedMessage = await appendTextToPreviousMessage(
              ctx,
              previousMessage.appendTarget,
              post,
            );

            if (appendedMessage !== undefined) {
              previousMessage = {
                ...previousMessage,
                appendTarget: appendedMessage,
              };
              continue;
            }
          }

          try {
            const sentMessage = await sendPreview(ctx, post, replyToMessageId);
            replyToMessageId = sentMessage.replyMessageId;
            previousMessage = sentMessage;
          } finally {
            await cleanupPreviewFiles(post);
          }
        }
      } catch (error) {
        logger.error(
          { err: error, tweetId: tweetUrl.id },
          "Failed to process tweet",
        );
        await replyToSourceMessage(
          ctx,
          `读取失败：${tweetUrl.url}`,
          tweetUrl.url,
        );
      }
    }
  } finally {
    stopChatAction();
  }
}

async function replyToSourceMessage(
  ctx: Context & { message: { message_id: number } },
  message: string,
  sourceUrl: string,
): Promise<void> {
  try {
    await ctx.reply(message, {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  } catch (error) {
    logger.warn({ err: error, sourceUrl }, "Failed to send request status");
  }
}

bot.on("inline_query", async (ctx) => {
  const query = ctx.inlineQuery.query;
  const tweetUrls = extractTweetUrls(query);

  if (tweetUrls.length === 0) {
    await ctx.answerInlineQuery([], {
      button: {
        text: "发送 Twitter/X 链接以生成预览",
        start_parameter: "inline",
      },
    });
    return;
  }

  const tweetUrl = tweetUrls[0]!;
  const response = await fetchTwitterThread(tweetUrl.id);
  const posts = normalizeThreadResponse(response);
  const result = buildInlineResult(posts);

  if (result === null) {
    await ctx.answerInlineQuery([]);
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ctx.answerInlineQuery([result as any]);
});

async function sendPreview(
  ctx: Context,
  post: PreviewPost,
  replyToMessageId: number,
): Promise<SentMessage> {
  const preview = buildTelegramPreview(post);

  if (preview.kind === "text") {
    try {
      const message = await ctx.reply(preview.html, {
        parse_mode: "HTML",
        reply_parameters: { message_id: replyToMessageId },
      });
      return {
        replyMessageId: message.message_id,
        appendTarget: {
          messageId: message.message_id,
          content: { kind: "text", html: preview.html, text: preview.text },
        },
      };
    } catch {
      const message = await ctx.reply(preview.text, {
        reply_parameters: { message_id: replyToMessageId },
      });
      return {
        replyMessageId: message.message_id,
        appendTarget: {
          messageId: message.message_id,
          content: { kind: "text", html: preview.html, text: preview.text },
        },
      };
    }
  }

  if (shouldUseCarousel(preview.media)) {
    try {
      const message = await sendTelegramCarousel(preview, (richMessage) =>
        ctx.api.sendRichMessage(ctx.chatId!, richMessage, {
          reply_parameters: { message_id: replyToMessageId },
        }),
      );
      // Rich messages are not captions. Further thread posts get their own reply
      // rather than editing the carousel and risking removal of its attachments.
      return { replyMessageId: message.message_id };
    } catch (error) {
      logger.warn(
        { err: error, tweetUrl: post.url },
        "Failed to send carousel",
      );
      const message = await ctx.reply(preview.text || post.url, {
        reply_parameters: { message_id: replyToMessageId },
      });
      return { replyMessageId: message.message_id };
    }
  }

  return await sendTelegramMediaBatches(
    preview,
    replyToMessageId,
    (batch, batchReplyToMessageId) =>
      batch.media.length === 1
        ? sendSingleMedia(ctx, batch, batchReplyToMessageId, post.url)
        : sendMediaGroup(ctx, batch, batchReplyToMessageId, post.url),
  );
}

async function sendSingleMedia(
  ctx: Context,
  preview: { html: string; text: string; media: TelegramMediaGroupItem[] },
  replyToMessageId: number,
  tweetUrl: string,
): Promise<SentMessage> {
  const media = preview.media[0]!;
  let uploadedMedia: InputFile | undefined;
  const spoiler = media.has_spoiler === true ? { has_spoiler: true } : {};
  const captionHtml = {
    caption: preview.html,
    parse_mode: "HTML" as const,
    reply_parameters: { message_id: replyToMessageId },
    ...spoiler,
  };
  const captionText = {
    caption: preview.text,
    reply_parameters: { message_id: replyToMessageId },
    ...spoiler,
  };
  const mediaCaptionHtml = withVideoDimensions(media, captionHtml);
  const mediaCaptionText = withVideoDimensions(media, captionText);

  if (media.forceUpload === true) {
    return await sendSingleUploadedMedia(
      ctx,
      preview,
      replyToMessageId,
      tweetUrl,
      media,
      mediaCaptionHtml,
      mediaCaptionText,
    );
  }

  try {
    const message = await sendOne(
      ctx,
      media.type,
      media.media,
      mediaCaptionHtml,
    );
    return {
      replyMessageId: message.message_id,
      appendTarget: {
        messageId: message.message_id,
        content: { kind: "caption", html: preview.html, text: preview.text },
      },
    };
  } catch (error) {
    logger.warn(
      { err: error, tweetUrl, mediaUrl: media.media, mediaType: media.type },
      "Failed to send media with HTML caption",
    );

    try {
      const message = await sendOne(
        ctx,
        media.type,
        media.media,
        mediaCaptionText,
      );
      return {
        replyMessageId: message.message_id,
        appendTarget: {
          messageId: message.message_id,
          content: { kind: "caption", html: preview.html, text: preview.text },
        },
      };
    } catch (retryError) {
      logger.warn(
        {
          err: retryError,
          tweetUrl,
          mediaUrl: media.media,
          mediaType: media.type,
        },
        "Failed to send media with plain caption",
      );

      try {
        uploadedMedia ??= await downloadMedia(media.media, media.type);
        const message = await sendOne(
          ctx,
          media.type,
          uploadedMedia,
          mediaCaptionHtml,
        );
        return {
          replyMessageId: message.message_id,
          appendTarget: {
            messageId: message.message_id,
            content: {
              kind: "caption",
              html: preview.html,
              text: preview.text,
            },
          },
        };
      } catch (uploadError) {
        logger.warn(
          {
            err: uploadError,
            tweetUrl,
            mediaUrl: media.media,
            mediaType: media.type,
          },
          "Failed to upload downloaded media with HTML caption",
        );

        try {
          uploadedMedia ??= await downloadMedia(media.media, media.type);
          const message = await sendOne(
            ctx,
            media.type,
            uploadedMedia,
            mediaCaptionText,
          );
          return {
            replyMessageId: message.message_id,
            appendTarget: {
              messageId: message.message_id,
              content: {
                kind: "caption",
                html: preview.html,
                text: preview.text,
              },
            },
          };
        } catch (plainUploadError) {
          logger.warn(
            {
              err: plainUploadError,
              tweetUrl,
              mediaUrl: media.media,
              mediaType: media.type,
            },
            "Failed to upload downloaded media with plain caption",
          );

          const message = await ctx.reply(`${preview.text}\n\n${tweetUrl}`, {
            reply_parameters: { message_id: replyToMessageId },
          });
          return {
            replyMessageId: message.message_id,
            appendTarget: {
              messageId: message.message_id,
              content: {
                kind: "text",
                html: `${preview.html}\n\n${tweetUrl}`,
                text: `${preview.text}\n\n${tweetUrl}`,
              },
            },
          };
        }
      }
    }
  }
}

async function sendSingleUploadedMedia(
  ctx: Context,
  preview: { html: string; text: string; media: TelegramMediaGroupItem[] },
  replyToMessageId: number,
  sourceUrl: string,
  media: TelegramMediaGroupItem,
  captionHtml: Record<string, unknown>,
  captionText: Record<string, unknown>,
): Promise<SentMessage> {
  let uploadedMedia: InputFile | undefined;
  const uploadMediaTypes =
    media.type !== "photo" && media.allowDocumentFallback === false
      ? [media.type]
      : getUploadedMediaFallbackTypes(media.type);

  try {
    uploadedMedia ??= await getUploadedMedia(media);
    for (const uploadMediaType of uploadMediaTypes) {
      try {
        const message = await sendOne(
          ctx,
          uploadMediaType,
          uploadedMedia,
          captionHtml,
        );
        return {
          replyMessageId: message.message_id,
          appendTarget: {
            messageId: message.message_id,
            content: {
              kind: "caption",
              html: preview.html,
              text: preview.text,
            },
          },
        };
      } catch (error) {
        logger.warn(
          {
            err: error,
            sourceUrl,
            mediaUrl: media.media,
            mediaType: uploadMediaType,
          },
          "Failed to upload downloaded media with HTML caption",
        );
      }
    }
  } catch (error) {
    logger.warn(
      { err: error, sourceUrl, mediaUrl: media.media, mediaType: media.type },
      "Failed to download media for upload",
    );
  }

  if (media.type !== "photo" && media.preserveHtmlCaption === true) {
    return await sendHtmlTextFallback(
      ctx,
      preview,
      replyToMessageId,
      sourceUrl,
    );
  }

  try {
    uploadedMedia ??= await getUploadedMedia(media);
    for (const uploadMediaType of uploadMediaTypes) {
      try {
        const message = await sendOne(
          ctx,
          uploadMediaType,
          uploadedMedia,
          captionText,
        );
        return {
          replyMessageId: message.message_id,
          appendTarget: {
            messageId: message.message_id,
            content: {
              kind: "caption",
              html: preview.html,
              text: preview.text,
            },
          },
        };
      } catch (plainUploadError) {
        logger.warn(
          {
            err: plainUploadError,
            sourceUrl,
            mediaUrl: media.media,
            mediaType: uploadMediaType,
          },
          "Failed to upload downloaded media with plain caption",
        );
      }
    }
  } catch (downloadError) {
    logger.warn(
      {
        err: downloadError,
        sourceUrl,
        mediaUrl: media.media,
        mediaType: media.type,
      },
      "Failed to download media for plain upload fallback",
    );
  }

  const message = await ctx.reply(preview.text, {
    reply_parameters: { message_id: replyToMessageId },
  });
  return {
    replyMessageId: message.message_id,
    appendTarget: {
      messageId: message.message_id,
      content: {
        kind: "text",
        html: preview.html,
        text: preview.text,
      },
    },
  };
}

async function sendHtmlTextFallback(
  ctx: Context,
  preview: { html: string; text: string },
  replyToMessageId: number,
  sourceUrl: string,
): Promise<SentMessage> {
  try {
    const message = await ctx.reply(preview.html, {
      parse_mode: "HTML",
      reply_parameters: { message_id: replyToMessageId },
    });
    return {
      replyMessageId: message.message_id,
      appendTarget: {
        messageId: message.message_id,
        content: { kind: "text", html: preview.html, text: preview.text },
      },
    };
  } catch (error) {
    logger.warn(
      { err: error, sourceUrl },
      "Failed to send HTML media fallback",
    );
    const message = await ctx.reply(preview.text, {
      reply_parameters: { message_id: replyToMessageId },
    });
    return {
      replyMessageId: message.message_id,
      appendTarget: {
        messageId: message.message_id,
        content: { kind: "text", html: preview.html, text: preview.text },
      },
    };
  }
}

async function getUploadedMedia(
  media: TelegramMediaGroupItem,
): Promise<InputFile> {
  if (media.localFilePath !== undefined) {
    return new InputFile(media.localFilePath);
  }

  return await downloadMedia(media.media, media.type, media.downloadHeaders);
}

async function sendOne(
  ctx: Context,
  mediaType: TelegramMediaGroupItem["type"],
  media: string | InputFile,
  other: Record<string, unknown>,
): Promise<{ message_id: number }> {
  switch (mediaType) {
    case "photo":
      return await ctx.replyWithPhoto(media, other);
    case "video":
      return await ctx.replyWithVideo(media, other);
    case "document":
      return await ctx.replyWithDocument(media, other);
  }
}

async function downloadMedia(
  url: string,
  mediaType: TelegramMediaGroupItem["type"],
  headers?: Record<string, string>,
): Promise<InputFile> {
  const response = await fetch(url, {
    ...(headers !== undefined ? { headers } : {}),
    signal: AbortSignal.timeout(MEDIA_DOWNLOAD_TIMEOUT_MS),
  });

  if (!response.ok) {
    await cancelResponseBody(response);
    throw new Error(
      `Failed to download media: ${response.status} ${response.statusText}`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  return new InputFile(bytes, buildMediaFilename(url, mediaType));
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore cancellation failures on already-closed bodies.
  }
}

function buildMediaFilename(
  url: string,
  mediaType: TelegramMediaGroupItem["type"],
): string {
  const pathname = new URL(url).pathname;
  const filename = pathname.split("/").at(-1);

  if (filename !== undefined && filename.length > 0) {
    return filename;
  }

  switch (mediaType) {
    case "photo":
      return "media.jpg";
    case "video":
      return "media.mp4";
    case "document":
      return "media.bin";
  }
}

async function sendMediaGroup(
  ctx: Context,
  preview: { html: string; text: string; media: TelegramMediaGroupItem[] },
  replyToMessageId: number,
  tweetUrl: string,
): Promise<SentMessage> {
  try {
    const messages = await sendTelegramAlbum(preview, (album) =>
      ctx.replyWithMediaGroup(album, {
        reply_parameters: { message_id: replyToMessageId },
      }),
    );
    const firstMessageId = messages[0]?.message_id ?? replyToMessageId;
    return {
      replyMessageId: messages.at(-1)?.message_id ?? replyToMessageId,
      appendTarget: {
        messageId: firstMessageId,
        content: { kind: "caption", html: preview.html, text: preview.text },
      },
    };
  } catch (error) {
    logger.warn(
      {
        err: error,
        tweetUrl,
        mediaUrls: preview.media.map((item) => item.media),
        mediaTypes: preview.media.map((item) => item.type),
      },
      "Failed to send media group; falling back to text",
    );

    const message = await ctx.reply(preview.text || tweetUrl, {
      reply_parameters: { message_id: replyToMessageId },
    });
    return {
      replyMessageId: message.message_id,
      appendTarget: {
        messageId: message.message_id,
        content: {
          kind: "text",
          html: preview.html || tweetUrl,
          text: preview.text || tweetUrl,
        },
      },
    };
  }
}

async function appendTextToPreviousMessage(
  ctx: Context,
  appendTarget: SentMessage["appendTarget"],
  post: PreviewPost,
): Promise<SentMessage["appendTarget"] | undefined> {
  if (appendTarget === undefined || ctx.chatId === undefined) {
    return undefined;
  }

  const preview = buildTelegramPreview(post);

  if (preview.kind !== "text") {
    return undefined;
  }

  const appended = buildAppendedMessage(appendTarget.content, preview);

  if (!appended.canUseHtml && !appended.canUseText) {
    return undefined;
  }

  if (appended.canUseHtml) {
    try {
      await editSentMessage(
        ctx,
        appendTarget.messageId,
        appendTarget.content.kind,
        appended.html,
        "html",
      );
      return {
        messageId: appendTarget.messageId,
        content: {
          kind: appended.kind,
          html: appended.html,
          text: appended.text,
        },
      };
    } catch (error) {
      logger.warn(
        { err: error, postUrl: post.url, messageId: appendTarget.messageId },
        "Failed to append thread text with HTML formatting",
      );
    }
  }

  if (appended.canUseText) {
    try {
      await editSentMessage(
        ctx,
        appendTarget.messageId,
        appendTarget.content.kind,
        appended.text,
        "text",
      );
      return {
        messageId: appendTarget.messageId,
        content: {
          kind: appended.kind,
          html: appended.html,
          text: appended.text,
        },
      };
    } catch (error) {
      logger.warn(
        { err: error, postUrl: post.url, messageId: appendTarget.messageId },
        "Failed to append thread text with plain formatting",
      );
    }
  }

  return undefined;
}

async function editSentMessage(
  ctx: Context,
  messageId: number,
  kind: "text" | "caption",
  content: string,
  mode: "html" | "text",
): Promise<void> {
  if (kind === "text") {
    await ctx.api.editMessageText(ctx.chatId!, messageId, content, {
      ...(mode === "html" ? { parse_mode: "HTML" as const } : {}),
    });
    return;
  }

  await ctx.api.editMessageCaption(ctx.chatId!, messageId, {
    caption: content,
    ...(mode === "html" ? { parse_mode: "HTML" as const } : {}),
  });
}

async function cleanupPreviewFiles(post: PreviewPost): Promise<void> {
  for (const cleanupPath of post.cleanupPaths ?? []) {
    try {
      if (post.url.startsWith("https://www.bilibili.com/video/")) {
        await releaseBilibiliTempDir(cleanupPath);
      } else {
        await rm(cleanupPath, { recursive: true, force: true });
      }
    } catch (error) {
      logger.warn(
        { err: error, cleanupPath, postUrl: post.url },
        "Failed to clean up preview files",
      );
    }
  }
}

bot.catch((error) => {
  logger.error(error, "Bot error");
});

function startMemoryMetricsLogging(): void {
  const timer = setInterval(() => {
    const memory = process.memoryUsage();
    logger.info(
      {
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
      },
      "Process memory snapshot",
    );
  }, MEMORY_LOG_INTERVAL_MS);

  timer.unref();
}

await bot.start({
  onStart(botInfo) {
    logger.info({ username: botInfo.username }, "Bot started");
  },
});
