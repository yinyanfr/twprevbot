# twprevbot

A Telegram bot that provides rich previews for Twitter/X and Bilibili video links sent in chats.

Built with [grammy](https://grammy.dev), `@grammyjs/auto-retry`, and [FxTwitter API v2](https://docs.fxembed.com/api/twitter/).

## Features

- Detects `twitter.com`, `x.com`, `mobile.twitter.com`, and `fxtwitter.com` status links
- Fetches tweet data and full thread chains via FxTwitter API
- Sends previews with tweet text, author (linked), media, and image alt text
- Photo-only tweets with more than 4 photos use a native Telegram slideshow (carousel), including all 20 photos in one message
- Smaller previews use Telegram albums of at most 10 items, preserving order
- Only the first batch includes the caption; subsequent batches reply to the preceding batch
- Handles trailing single items and keeps GIF documents separate from photo/video albums
- Thread tweets are sent as a Telegram reply chain from root to end
- Sensitive/NSFW media marked with Telegram spoiler animation
- Uses Telegram HTML formatting with plain-text fallback
- Inline mode: type `@twprevbot <link>` in any chat to send a preview on your behalf
- Bilibili BV/av/b23 video previews with anonymous WBI playback, automatic CDN fallback and stream-copy MP4 preparation (no video transcoding)

## Setup

```bash
git clone https://github.com/yinyanfr/twprevbot.git
cd twprevbot
npm ci
```

Copy `.env.example` to `.env` and fill in your bot credentials:

```env
TGBOTKEY=<your-bot-token>
TGBOTNAME=<your-bot-username>
```

## Usage

### Chat Mode

```bash
npm run build     # compile TypeScript (src/ → dist/)
node dist/app.js  # run manually
```

The bot listens in chats for Twitter/X status links and Bilibili video links
and replies with formatted previews.

Photo-only previews with more than 4 photos use Telegram's native Rich Message
slideshow, not a button-based pagination workaround. All 20 photos fit in one
message. Previews containing any video or animation use the existing album/single
media path regardless of count, preserving order and separating GIF documents.
This uses Bot API 10.2+ and requires a compatible
Telegram client. The independent shared API stack runs Bot API 10.5;
this project's Compose runs only the bot and joins the `telegram-api` network.

Other previews use ordinary albums (2–10 media), with trailing single items
sent separately. Media order, spoilers, and alt-text numbering are preserved. Further
thread posts reply to the last batch, while text-only continuations can append
to the first caption as before. If Telegram cannot fetch an album's URLs, the
bot downloads and uploads that batch directly before falling back to text.
Already sent albums are not resent. Carousels also retry explicit URL-fetch
failures using bounded downloads and uploads; failures fall back to text.
Thread continuations after a carousel are sent as replies, not caption edits.

Example: <https://twitter.com/pupii_55/status/2121925710239629421>.
All 20 items must be present in the upstream FxTwitter response.

Production uses Docker Compose and the local Telegram Bot API; see
[DEPLOYMENT.md](DEPLOYMENT.md). PM2 is no longer used or installed.

### Bilibili videos

- Optional `BILIBILI_ALLOWED_GROUP_IDS` restricts Bilibili parsing to the listed
  groups (including supergroups), e.g. `-1001234567890,-1009876543210`.
  Separate IDs with commas or whitespace. Unset/empty allows all chats as before;
  when configured, other chats (including private chats) are silently skipped.
  Twitter/X is unaffected. Docker Compose forwards this variable from `.env`;
  restart/recreate the bot after changing it.
- Anonymous native Web/WBI playback is the default. WBI keys are cached and
  refreshed once on signature rejection; risk-control responses trigger a cooldown.
- Request the available qualities without duration, resolution, bitrate or
  estimated-size filters. H.264/AAC is preferred for Telegram compatibility,
  but other returned video codecs and silent videos are not excluded.
- Try ordinary signed base/backup CDN URLs before official UPOS mirror fallbacks.
  PCDN/MCDN candidates have lower priority. Only portable `/upgcxcode/` paths
  are mirrored; Akamai and special resource URLs retain their original hosts.
- Use Range GET (not HEAD), 8-second response and 15-second idle deadlines,
  response-length/range validation, and transient node cooldowns.
- Download to disk, never buffer whole videos in memory. DASH audio/video and
  multi-segment videos are remuxed with `ffmpeg -c copy`, not re-encoded.
  Complete MP4 responses are also inspected/remuxed to ensure a streamable file.
- FFprobe reads the final file's real display dimensions, including rotation
  and pixel aspect ratio. Telegram receives these dimensions and a matching
  video-frame thumbnail, not the potentially mismatched page cover.
  Long descriptions are sent as text replies so caption limits cannot block video.
- One global FIFO task runs through download, preparation, upload and cleanup;
  each chat can have two active/queued requests. Twitter requests run independently.
- Delete temporary files immediately after upload or failure. On startup, before
  each task, and every 15 minutes, remove abandoned `twprevbot-bilibili-*`
  directories older than 6 hours, skipping active downloads/uploads and symlinks.
  Reserve 512 MiB of free disk space and check room for both source tracks and
  the remuxed file; stop safely rather than filling the disk.
- Requires `ffmpeg` and `ffprobe` (included in Docker). Optional `FFMPEG_PATH`,
  `FFPROBE_PATH` and `BILIBILI_COOKIE_FILE` are supported for manual runs.
  Cookies are not required or mounted by default and never go to CDN hosts.

Telegram's own upload limits and Bilibili's access/region restrictions still apply.
Bilibili is supported in chat mode, not inline mode.

### Inline Mode

In any chat, type `@twprevbot <link>` to send a preview as if from you:

- Single tweet with photo or video → inline media result with caption
- Single tweet without media → inline text result with HTML preview
- Single photo-only tweet with more than 4 photos → native carousel, preserving spoilers
- Thread tweets or other multiple-media results → fxtwitter.com link (let FxTwitter generate the preview)

Inline results use remote media URLs: Telegram sends the result on selection,
so the bot cannot retry that send with uploads as it does in chat mode.

Inline mode must be enabled in [@BotFather](https://t.me/BotFather) with `/setinline`.

## Scripts

| Command                | Description                 |
| ---------------------- | --------------------------- |
| `npm run build`        | Compile TypeScript          |
| `npm run typecheck`    | Type-check without emitting |
| `npm run lint`         | Lint with ESLint            |
| `npm run format`       | Format with Prettier        |
| `npm run format:check` | Check formatting            |
| `npm test`             | Build then run node:test    |

Before deployment, run `npm ci`, `npm audit`, and `npm audit --omit=dev`, then
the checks above. Commit both `package.json` and `package-lock.json` for
reproducible production installs. See [CHANGELOG.md](CHANGELOG.md) for changes.

## Architecture

```
src/
├── app.ts              # bot entrypoint and handlers
├── configs/
│   └── index.ts        # env loading
├── services/
│   ├── fx-twitter.ts   # FxTwitter API v2 client
│   ├── bilibili.ts     # native Bilibili preview/download/remux pipeline
│   ├── bilibili-api.ts # anonymous WBI signing and API error handling
│   ├── bilibili-cdn.ts # signed URLs, official mirrors, streaming failover
│   ├── bilibili-files.ts # disk reserve and active-safe cache cleanup
│   └── bilibili-media.ts # FFprobe display dimensions and track validation
├── libs/
│   ├── logger.ts       # pino logger
│   ├── html.ts         # Telegram HTML formatters
│   ├── twitter-url.ts  # tweet URL extraction
│   ├── preview.ts      # normalize API responses to preview posts
│   ├── telegram-preview.ts  # build regular chat preview payloads
│   ├── telegram-media-batches.ts # ordered albums, max 10, document separation
│   ├── telegram-carousel.ts # native rich-message slideshows for >4 photos
│   └── telegram-inline.ts   # build inline query results
├── tests/
│   ├── fx-twitter.test.ts
│   ├── html.test.ts
│   ├── preview.test.ts
│   ├── telegram-preview.test.ts
│   ├── telegram-inline.test.ts
│   └── twitter-url.test.ts
├── eslint.config.mjs
├── .prettierrc
└── tsconfig.json
```

- ESM (`"type": "module"`) + TypeScript `module: nodenext`
- `verbatimModuleSyntax` is on — use `import type` for type-only imports
- Source in `src/`, compiled output in `dist/`
