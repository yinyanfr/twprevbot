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
- Bilibili BV/av video previews (including `m.bilibili.com`, `b23.tv` and `bili2233.cn` links) with anonymous WBI playback, automatic CDN fallback and stream-copy MP4 preparation (no video transcoding)

## Docker (recommended)

Published images are available at
[`ghcr.io/yinyanfr/twprevbot`](https://github.com/yinyanfr/twprevbot/pkgs/container/twprevbot)
for **AMD64 and ARM64**. Docker selects the host architecture automatically.
Use `:0.1.0` for a specific release or `:latest` to follow stable releases.
The image includes Node.js, FFmpeg, FFprobe and yt-dlp; no source checkout or
host media tools are needed.

Create a bot through [@BotFather](https://t.me/BotFather), obtain its token and
username (without `@`), and disable privacy mode with `/setprivacy` if it should
read ordinary links in groups. Enable `/setinline` for inline previews.
Run only one polling instance per bot token.

```bash
docker run -d \
  --name twprevbot \
  --restart unless-stopped \
  --init \
  -e TGBOTKEY="REPLACE_WITH_BOT_TOKEN" \
  -e TGBOTNAME="REPLACE_WITH_BOT_USERNAME" \
  -e TELEGRAM_API_ROOT="https://api.telegram.org" \
  -e TELEGRAM_LOCAL_MODE="false" \
  -e BILIBILI_ALLOWED_GROUP_IDS="" \
  --mount type=volume,source=twprevbot-tmp,target=/tmp \
  ghcr.io/yinyanfr/twprevbot:0.1.0

docker logs --tail=100 -f twprevbot
```

Replace the credential placeholders before running. Empty
`BILIBILI_ALLOWED_GROUP_IDS` enables Bilibili in all chats; for example,
`"-1001234567890,-1009876543210"` limits it to those groups.
Keep credentials private; shell commands can remain in your shell history.

### Docker Compose

Save the following as `compose.yaml` in a new directory and replace the two
credential placeholders. All configuration is in YAML; no shell `export` or
`.env` file is required. The same example is provided as
[`compose.ghcr.yaml`](compose.ghcr.yaml).

```yaml
name: twprevbot

services:
  bot:
    image: ghcr.io/yinyanfr/twprevbot:0.1.0
    restart: unless-stopped
    init: true
    environment:
      TGBOTKEY: "REPLACE_WITH_BOT_TOKEN"
      TGBOTNAME: "REPLACE_WITH_BOT_USERNAME"
      TELEGRAM_API_ROOT: "https://api.telegram.org"
      TELEGRAM_LOCAL_MODE: "false"
      # Empty allows Bilibili in all chats; otherwise only these groups.
      BILIBILI_ALLOWED_GROUP_IDS: ""
    volumes:
      - bot-tmp:/tmp

volumes:
  bot-tmp:
```

```bash
chmod 600 compose.yaml
docker compose pull
docker compose up -d
docker compose logs --tail=100 -f bot
```

When using the example directly from a source checkout, use
`docker compose -f compose.ghcr.yaml ...` for each command. The repository's
default `compose.yaml` is a **different, production-specific source-build**
configuration; it requires an existing local Bot API and external network.

To update, change the image tag in YAML to the desired version, then run
`docker compose pull && docker compose up -d`. With `:latest`, the same commands
pick up a new stable image. To roll back, set the previous version tag and run
them again. Stop with `docker compose down`; avoid `down -v` unless you intend
to delete the bot's temporary-file volume. Never run both the `docker run`
and Compose examples with the same token.

### Telegram API and storage

The examples use the public Telegram Bot API. Native slideshows require Bot API
10.2+ and a compatible Telegram client. Public-API uploads are subject to
Telegram's file-size limits (normally 50 MB for video); larger Bilibili uploads
require a self-hosted Bot API in local mode. The bot itself does not impose a
duration, quality or estimated-file-size selection limit.

For an **already running** self-hosted API reachable on Docker network
`telegram-api`, change the bot's Compose configuration as follows (retain the
other environment entries and volume from above):

```yaml
services:
  bot:
    environment:
      TGBOTKEY: "REPLACE_WITH_BOT_TOKEN"
      TGBOTNAME: "REPLACE_WITH_BOT_USERNAME"
      TELEGRAM_API_ROOT: "http://telegram-bot-api:8081"
      TELEGRAM_LOCAL_MODE: "true"
      BILIBILI_ALLOWED_GROUP_IDS: "-1001234567890,-1009876543210"
    networks:
      - telegram-api

networks:
  telegram-api:
    external: true
```

This is a modification of the complete example, not a standalone Compose file.
The API must have the network alias `telegram-bot-api`; do not publish its
unauthenticated HTTP port publicly. For `docker run`, use
`--network telegram-api` and the same API environment values.
When first switching from the public API, stop the bot and call public-API
`logOut` before starting it against the local server; see
[DEPLOYMENT.md](DEPLOYMENT.md) for migration and shared-server precautions.
The bot does not need Telegram's API data volume mounted.

Keep sufficient disk space for downloaded tracks plus the final MP4, with at
least 512 MiB reserved. The `/tmp` volume holds this bot's temporary media,
not shared Bot API sessions. Bilibili task files are deleted after success or
failure; stale inactive directories older than 6 hours are cleaned periodically.

## Configuration

| Variable                     | Default / requirement                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `TGBOTKEY`                   | Required BotFather token                                                            |
| `TGBOTNAME`                  | Required bot username, without `@`                                                  |
| `TELEGRAM_API_ROOT`          | `https://api.telegram.org` when unset                                               |
| `TELEGRAM_LOCAL_MODE`        | `false`; set `"true"` only with a configured self-hosted API root                   |
| `BILIBILI_ALLOWED_GROUP_IDS` | Empty: all chats; comma/whitespace-separated negative group IDs: only listed groups |
| `BILIBILI_COOKIE_FILE`       | Optional in-container path to a Netscape cookie file; anonymous playback by default |
| `FFMPEG_PATH`                | `ffmpeg`                                                                            |
| `FFPROBE_PATH`               | `ffprobe`                                                                           |

Quote environment values in Compose, particularly booleans and IDs.
Invalid allowlist IDs fail startup rather than silently permitting all chats.
If optional cookies are needed, mount a private cookie file read-only and set
`BILIBILI_COOKIE_FILE` to its container path. Cookies are never sent to CDN hosts.
`TELEGRAM_API_ID` / `TELEGRAM_API_HASH` belong to a separately managed local
Bot API server, not this bot.

## Setup from source

```bash
git clone https://github.com/yinyanfr/twprevbot.git
cd twprevbot
npm ci
```

Requires Node.js 22 and, for Bilibili media, `ffmpeg` / `ffprobe` on `PATH`.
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
Telegram client. The production-specific shared API stack runs Bot API 10.5;
the repository's default Compose runs only the bot and joins `telegram-api`.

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
  Twitter/X is unaffected. Set it in the Compose `environment` section above,
  or in `.env` for source runs and the production-specific default Compose;
  recreate the bot after changing it.
- Anonymous native Web/WBI playback is the default. WBI keys are cached and
  refreshed once on signature rejection; risk-control responses trigger a cooldown.
- If risk control blocks the legacy video-detail API, try signed WBI details
  once before failing. Deleted/private videos do not trigger this fallback.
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

| Command                | Description                                    |
| ---------------------- | ---------------------------------------------- |
| `npm run build`        | Compile TypeScript                             |
| `npm run typecheck`    | Type-check without emitting                    |
| `npm run lint`         | Lint with ESLint                               |
| `npm run format`       | Format with Prettier                           |
| `npm run format:check` | Check formatting                               |
| `npm test`             | Build then run node:test                       |
| `npm run test:release` | Test release metadata and changelog extraction |

Before deployment, run `npm ci`, `npm audit`, and `npm audit --omit=dev`, then
the checks above. Commit both `package.json` and `package-lock.json` for
reproducible production installs. See [CHANGELOG.md](CHANGELOG.md) for changes.

## Releases and GHCR publishing

[`.github/workflows/release.yml`](.github/workflows/release.yml) runs on pushes
to **`main`**. It compares the package version at the push's previous commit
with the new commit, including multi-commit pushes. If unchanged, it skips
the image build and Release. A first push creating `main` has no previous
version and is treated as a new release.

To publish:

1. Update `package.json` and `package-lock.json` to the same version, e.g.
   `npm version 0.1.1 --no-git-tag-version`.
2. Add a detailed `## [0.1.1] - YYYY-MM-DD` section to `CHANGELOG.md`, with
   `### Added`, `### Changed`, `### Fixed`, or other relevant subsections.
   Include compatibility changes, configuration changes and migration steps.
3. Push/merge the version bump and changelog together to `main`.

Versions must be SemVer without `+build` metadata, which Docker tags do not
support. Missing/empty/duplicate changelog entries or mismatched lockfile
versions fail the workflow. Type checks, lint, formatting and all tests must
pass before publishing.

The workflow uses the repository's `GITHUB_TOKEN` with `packages: write` and
`contents: write`; no registry password or personal token is required for
publishing to this repository's GHCR package. Repository/organization policies
must allow these permissions. After the first publication, set the GHCR
package's visibility to **Public** to allow the unauthenticated pulls shown
above; private packages require `docker login ghcr.io` with read-package access.

It publishes a single multi-platform image tagged `:0.1.0` and, for stable
releases, `:latest`. It then creates the `v0.1.0` Git tag and GitHub Release at
the exact pushed commit. Release notes contain the corresponding changelog
section, image/platform information and manifest digest. Prereleases such as
`0.2.0-rc.1` get their own image tag and a GitHub prerelease, but do not move
`:latest`. Historical date-only changelog sections are retained but not included
in a new version's Release.

If publishing fails, rerun the failed workflow after addressing the cause:
the same-commit release can be updated on rerun, but an existing version tag
pointing to another commit is rejected. Never reuse a released version for
different code. Image publication and GitHub Release creation are sequential,
not transactional; a Release API failure can leave the image already published.
This workflow does **not** update any running deployment or change the existing
`yt`-branch production server.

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
