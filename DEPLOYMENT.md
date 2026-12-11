# Docker Deployment

## Published GHCR images

For a new installation, use `ghcr.io/yinyanfr/twprevbot:0.1.0` (AMD64/ARM64)
instead of building from source. The complete `docker run` command and Compose
YAML, with environment variables configured directly in YAML, are in
[README.md](README.md#docker-recommended). `compose.ghcr.yaml` is the ready-to-edit
public-API example:

```bash
# Edit compose.ghcr.yaml first: replace the bot token and username placeholders.
chmod 600 compose.ghcr.yaml
docker compose -f compose.ghcr.yaml pull
docker compose -f compose.ghcr.yaml up -d
docker compose -f compose.ghcr.yaml logs --tail=100 bot
```

Do not start this example alongside an existing instance using the same bot
token. Its default API is public; a bot already migrated to a local API must
retain its local API settings/network instead of switching back implicitly.
Version tags are recommended for reproducible updates and rollbacks; `latest`
follows stable releases. When updating a versioned deployment, edit the tag,
then repeat `pull` and `up -d`. No image build is necessary.

The release workflow publishes on **`main` only when the package version changes**.
Its notes come from the matching version section in `CHANGELOG.md`; see
[release instructions](README.md#releases-and-ghcr-publishing).
Publication does not deploy or migrate the production server described below.

## Existing source-build production deployment

The following sections document the existing deployment, not prerequisites for
the GHCR public-API example. Keep this topology unchanged unless explicitly
planning a migration to published images.

The production checkout lives at `/etc/docker/containers/twprevbot`.
Its Compose project runs only the bot. The shared local Telegram Bot API runs
independently in `/etc/docker/containers/telegram-bot-api`.

## First deployment

1. Start the independent API stack described below. The external Docker network
   `telegram-api` must exist before starting the bot.
2. Clone the `yt` branch into `/etc/docker/containers/twprevbot`.
3. Create `.env` with `TGBOTKEY` and `TGBOTNAME`, then prepare the bot directory:

   ```bash
   chmod 600 .env
   mkdir -p data/tmp
   chown 1000:1000 data/tmp
   ```

4. Only when migrating a bot from the public API for the first time, stop it and
   call `logOut` against the public API before using the local server.
5. Start the bot with `docker compose up -d --build`.

## Shared Telegram Bot API

The independent server uses Bot API 10.5, local mode, internal port 8081 and
the network alias `telegram-bot-api`. No host/public port is published.
All three clients use `http://telegram-bot-api:8081` on the external
`telegram-api` network: twprevbot, nyarbot and keepy.

The API directory contains its own `compose.yaml`, credential-only `.env`
(`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`), and persistent directories:

- `data/telegram-bot-api` mounted at `/var/lib/telegram-bot-api`
- `data/telegram-bot-api-tmp` mounted at `/tmp/telegram-bot-api`

The image is pinned to
`aiogram/telegram-bot-api:10.5@sha256:c3949b65d3fd3fe1f410fb51b0f8c7e416583af8cb6becfa956168778c87904b`.
Manage it independently:

```bash
cd /etc/docker/containers/telegram-bot-api
docker compose pull
docker compose up -d
docker compose exec -T telegram-bot-api telegram-bot-api --version
docker compose logs --tail=100
```

Do not call public-API `logOut` again for an in-place local-server upgrade.
Never run two API instances against the same data directory. Keep both API
data directories: they contain persistent sessions and files, not Bilibili cache.
API downtime affects all three bots; coordinate upgrades accordingly.

### Migration completed on 2026-12-09

The old bot and API were stopped before moving their API data from
`twprevbot/data/` to the independent directory. A root-only migration backup
was saved under `/root/telegram-api-migration-*`.

nyarbot's `.env` now selects `TELEGRAM_API_NETWORK=telegram-api` and
`TELEGRAM_API_DATA_PATH=/etc/docker/containers/telegram-bot-api/data/telegram-bot-api`.
Its existing `compose.local-api.yaml` keeps the read-only API file mount.

keepy previously used the public API. It was stopped and logged out there,
then rebuilt with configurable `TELEGRAM_API_ROOT` support. Its server-side
`compose.local-api.yaml`, selected through `.env`'s `COMPOSE_FILE`, attaches it
to the shared network. These keepy source changes are local to its server
checkout and must be retained/reconciled when updating that separate project.
Its original Mini App port and webhook URL are unchanged.

## Bot updates

Production updates are performed from Git only. Commit and push tested changes
to `origin/yt` first; never overwrite server source files using SCP. PM2 is not
used. Before pushing, run `npm ci`, `npm audit`, `npm test`,
`npm run typecheck`, `npm run lint`, and `npm run format:check`.

```bash
cd /etc/docker/containers/twprevbot
git pull --ff-only origin yt
docker compose build bot
docker compose up -d bot
docker compose ps
docker compose logs --tail=200 bot
git status --short
git rev-parse --short HEAD
docker inspect -f '{{.RestartCount}}' twprevbot-bot-1
```

Confirm the deployed commit matches `origin/yt`, the worktree is clean, the bot
logs `Bot started`, and the configured Bot API answers `getMe` successfully.
Do not print tokens, webhook secrets or cookie contents during checks.
Stopping or updating this project no longer stops the shared API.

Photo-only Twitter/X previews with more than 4 photos use native rich-message
slideshows. Previews containing any video or animation use the existing
album/single media path regardless of count. Do not send real-chat tests without choosing
a test target. Bilibili chat handling is enabled with anonymous WBI playback;
no cookie mount is required. The image includes FFmpeg/FFprobe and retains
yt-dlp for the unwired YouTube service.

For Bilibili cleanup, inspect only immediate child directories matching
`data/tmp/twprevbot-bilibili-*`. Do not delete the directory itself, Node compile
cache, cookies or Telegram API state. The bot removes abandoned directories older
than 6 hours at startup, before queued tasks, and every 15 minutes. Active
download/merge/upload directories are protected until upload finishes. Successful
and failed tasks remove their own files immediately.

Bilibili has no application-level duration, resolution, bitrate or size cap.
Disk safety is separate: keep at least 512 MiB free and allow space for both
downloaded tracks and the remuxed MP4. Downloads and merging monitor free space.
The shared Bot API may retain its own copies; its persistent sessions/files are
not this bot's cache and must not be deleted by this cleanup.

Before deployment, check free space on the filesystem backing `data/tmp` and
the shared API data. Verify portrait/landscape previews, rotation and thumbnails
in a chosen test chat, not only playback. The reported regression URLs are:

- `https://b23.tv/YZgi4J2`
- `https://www.bilibili.com/video/BV1JPCVzFEYP`
- `https://www.bilibili.com/video/BV1tMsb6oEMd`
- `https://b23.tv/K3OSIW0`
- `https://b23.tv/UIAo01m` (legacy-detail HTTP 412 / signed WBI fallback)

## Returning to the public API

Stop the affected bot, call `logOut` for it against the local API, remove its
local API root configuration, then restart it against `https://api.telegram.org`.
Do not stop the shared API or log out other bots.
