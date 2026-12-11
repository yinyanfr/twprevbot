# AGENTS.md

## Commands

```bash
npm run typecheck     # typecheck only
npm run build         # build: src/ → dist/
npm run lint          # eslint
npm run format:check  # prettier check
npm test              # build then run node:test on dist/
node dist/app.js      # run
docker compose up -d --build # production runtime (no PM2)
npm run test:release  # release metadata/changelog tests (also in npm test)
```

## Architecture

- Telegram bot using [grammy](https://grammy.dev) with `@grammyjs/auto-retry`.
- ESM (`"type": "module"`) + TypeScript `module: nodenext`. Imports must use `.js` extensions.
- `verbatimModuleSyntax` is on — use `import type` for type-only imports.
- `isolatedModules` is on — no cross-module type reliance (e.g. no `const enum` re-exports).
- FxTwitter API v2 at `https://api.fxtwitter.com/2/thread/{id}`. One silent retry on network `TypeError`; HTTP/API errors are not retried.
- Source modules:
  - `configs/index.ts` — env loading
  - `libs/twitter-url.ts` — extract tweet IDs from message text
  - `services/fx-twitter.ts` — FxTwitter API client + types
  - `libs/preview.ts` — normalize API responses into `PreviewPost[]`
  - `libs/html.ts` — Telegram HTML formatting helpers
  - `libs/telegram-preview.ts` — build send payloads (text / mediaGroup)
  - `libs/telegram-media-batches.ts` — ordered batches of at most 10, document separation, sequential sends and reply chaining
  - `libs/telegram-carousel.ts` — native rich-message slideshows for tweets with more than 4 photos
  - `libs/telegram-inline.ts` — build inline query results (article/photo/video)
  - `app.ts` — bot wiring and runtime
- Tweets can contain up to 20 media; preserve API order and never truncate.
  Only photo-only previews with more than 4 photos use a native rich-message
  slideshow. Any video or animation uses the existing album/single media path
  regardless of count. Do not edit carousel captions; follow-up posts
  reply to the rich message. Other previews use the album rules below.
  Telegram albums allow 2–10 items. Send trailing singletons separately, keep
  documents out of photo/video albums, and caption only the first batch.
  Reply chains continue from the last batch; caption append targets stay on the first.
- Bilibili chat previews use anonymous WBI playback (`services/bilibili-api.ts`),
  signed CDN/backup URLs and compatible official UPOS mirrors
  (`services/bilibili-cdn.ts`). Do not arbitrarily rewrite Akamai/special resources.
  No video duration/resolution/bitrate/estimated-size filters. Prefer H.264/AAC
  without excluding other returned codecs. Stream downloads to disk and remux
  with `-c copy`; never transcode video. Use final FFprobe display dimensions
  (rotation + SAR), and video-frame thumbnails rather than page-cover geometry.
  FIFO tasks include upload and cleanup; Twitter stays independent.
  Delete files on success/failure and clean abandoned directories older than
  6 hours at startup/before tasks/every 15 minutes. Protect active uploads.
  Reserve 512 MiB and space for source tracks plus output; only clean this bot's
  `twprevbot-bilibili-*` temp directories, never shared Telegram API state.
  Cookies are optional and not mounted by default; never send them to CDN hosts.
- Production uses Git (`yt`) and Docker Compose in
  `/etc/docker/containers/twprevbot`; see `DEPLOYMENT.md`. No PM2 or SCP source updates.
  Compose runs only the bot, using external network `telegram-api`. The shared
  API stack and persistent data live in `/etc/docker/containers/telegram-bot-api`;
  API restarts affect nyarbot and keepy too.
- Tests in `src/tests/` (`*.test.ts`) use `node:test` + `node:assert/strict`. Run via `npm test`.
- `.github/workflows/release.yml` publishes AMD64/ARM64 GHCR images and GitHub
  Releases on `main` pushes that change `package.json`'s version. Keep both
  package versions in `package-lock.json` synchronized and add detailed notes
  under `## [VERSION] - YYYY-MM-DD` in `CHANGELOG.md`. Release helper tests live
  in `.github/scripts/`. `compose.ghcr.yaml` is the public-API published-image
  example; do not confuse it with the existing production `compose.yaml`.

## Environment

Required env vars (loaded via `dotenv`):

| Variable    | Purpose       |
| ----------- | ------------- |
| `TGBOTKEY`  | Bot API token |
| `TGBOTNAME` | Bot username  |

`.env` is gitignored. Use `.env.example` for the template.

## References

- Parent project: https://github.com/yinyanfr/twitter-declowning-bot
- Bilibili protocol/strategy references (independent implementation, no copied
  GPL source): https://github.com/jay3-yy/BiliPai,
  https://github.com/ScottSloan/Bili23-Downloader,
  https://github.com/simonsmh/telegram-bili-feed-helper,
  https://github.com/mmyo456/BiliAnalysis
