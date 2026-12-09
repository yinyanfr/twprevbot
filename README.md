# twprevbot

A Telegram bot that provides rich previews for Twitter/X links sent in chats.

Built with [grammy](https://grammy.dev), `@grammyjs/auto-retry`, and [FxTwitter API v2](https://docs.fxembed.com/api/twitter/).

## Features

- Detects `twitter.com`, `x.com`, `mobile.twitter.com`, and `fxtwitter.com` status links
- Fetches tweet data and full thread chains via FxTwitter API
- Sends previews with tweet text, author (linked), media, and image alt text
- Tweets with more than 4 photos use a native Telegram slideshow (carousel), including all 20 photos in one message
- Smaller previews use Telegram albums of at most 10 items, preserving order
- Only the first batch includes the caption; subsequent batches reply to the preceding batch
- Handles trailing single items and keeps GIF documents separate from photo/video albums
- Thread tweets are sent as a Telegram reply chain from root to end
- Sensitive/NSFW media marked with Telegram spoiler animation
- Uses Telegram HTML formatting with plain-text fallback
- Inline mode: type `@twprevbot <link>` in any chat to send a preview on your behalf
- Bilibili links are ignored; the standalone implementation and its tests are retained but not loaded by the bot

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

The bot listens in chats for Twitter/X status links and replies with formatted
previews. Bilibili links do not trigger replies, typing indicators or downloads.

More than 4 photos use Telegram's native Rich Message slideshow, not a
button-based pagination workaround. All 20 photos fit in one message. Videos
can be included in the slideshow; GIF documents remain outside slide groups
in their original positions. This uses Bot API 10.2+ and requires a compatible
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

### Inline Mode

In any chat, type `@twprevbot <link>` to send a preview as if from you:

- Single tweet with photo or video → inline media result with caption
- Single tweet without media → inline text result with HTML preview
- Single tweet with more than 4 photos → native carousel, preserving spoilers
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
│   └── bilibili.ts     # standalone, disabled in the running bot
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
