# Changelog

## Unreleased

## [0.1.1] - 2026-12-12

### Added

- Accept `m.bilibili.com/video/` links like desktop video links, including
  BV/av IDs and page selection.
- Resolve `bili2233.cn` short links, including redirects through `b23.tv`, while
  retaining the bounded redirect chain and explicit destination-host allowlist.

### Fixed

- Recognize mobile BV/av video URLs and preserve their requested page selection
  when preparing Bilibili previews.
- Cover mobile URLs, cross-domain short-link redirects and lookalike-host
  rejection with regression tests.

## [0.1.0] - 2026-12-11

### Added

- Publish `ghcr.io/yinyanfr/twprevbot` images for `linux/amd64` and `linux/arm64`.
  Versioned tags and the stable `latest` channel include Node.js, FFmpeg,
  FFprobe and yt-dlp; no host Node.js or media-tool installation is required.
- Automatically build and publish images when a push to `main` changes the
  package version. Run type checks, lint, formatting and tests before publishing;
  create the matching GitHub Release from this version's changelog after the
  multi-platform image is pushed successfully.
- Document Docker and Docker Compose installation with credentials and optional
  Bilibili group restrictions configured directly in Compose YAML.
- Support Twitter/X chat and inline previews with full thread reply chains,
  author links, HTML text, image alt text and sensitive-media spoilers.
- Preserve up to 20 media per tweet. Photo-only previews with more than 4 photos
  use native slideshows; other previews use ordered albums of at most 10 items,
  with separate GIF documents and trailing singletons.
- Allow Bilibili chat previews to be restricted to multiple group/supergroup IDs
  through `BILIBILI_ALLOWED_GROUP_IDS`. Empty/unset allows all chats; configured
  lists silently exclude other chats without affecting Twitter/X.

### Changed

- Set the package version to `0.1.0` for the first container release.
- Keep public-API GHCR examples separate from the repository's source-build
  production Compose stack, which uses an independently managed local Bot API.
- Cache anonymous Bilibili WBI signing keys, refresh once on signature rejection,
  and use a cooldown for playback risk-control responses.

### Fixed

- Fall back to signed WBI video details when Bilibili risk control blocks the
  legacy detail API, instead of failing before playback/download can begin.
- Restrict carousels to photo-only previews with more than 4 photos. Any video
  or animation keeps the existing album/single media path regardless of count;
  inline mixed-media previews keep the existing FxTwitter link fallback.
- Restore Bilibili chat previews with anonymous WBI signing, signed backup/CDN
  failover and compatible official UPOS mirrors. Do not use HEAD to judge CDN
  availability; detect connect/idle failures and incomplete media responses.
- Remove Bilibili duration, resolution, bitrate and estimated upload-size filters,
  including the portrait-video height bug. Prefer compatible codecs without
  excluding other returned video tracks; remux without video transcoding.
- Use final FFprobe display dimensions (rotation and sample aspect ratio) and
  matching video-frame thumbnails for Telegram post previews.
- Restore serial Bilibili tasks through upload/cleanup, immediate file deletion,
  active-safe scheduled stale-cache cleanup, and free-disk safeguards. Keep
  shared Telegram API data untouched and cookies optional.

## 2026-12-09

### Changed

- Move the shared Telegram Bot API into an independent server Compose stack,
  upgrade to 10.5 pinned by manifest digest, and migrate its persistent data.
  Connect twprevbot, nyarbot and keepy via the external `telegram-api` network.
  This project's Compose now runs only the bot.
- Use native rich-message slideshows for tweets with more than 4 photos,
  preserving all 20 media, order, alt text and spoilers. Retry explicit CDN-fetch
  failures with bounded uploads and preserve the existing X CDN size fallbacks.
- Disconnect Bilibili message handling, queues and startup cleanup from the bot;
  retain standalone services and tests, and remove the production cookie mount.
- Refresh npm dependencies, including grammY 1.48 and dotenv 18. Keep TypeScript
  6 because typescript-eslint currently requires TypeScript below 6.1.
- Server inspection found no `twprevbot-bilibili-*` download cache directories.
  Preserve unrelated caches and Telegram API state.

## 2026-11-19

### Fixed

- If Telegram cannot fetch an album by URL, download and upload that batch
  directly, preserving media order, spoilers, and the first-batch caption.
- Retry X CDN photo URLs that return 404 using the equivalent `format` query
  parameter, then try smaller variants if the original is still unavailable.

## 2026-11-17

### Added

- Support tweets containing up to 20 media, preserving FxTwitter order.
- Split Telegram albums at 10 items, send batches sequentially, and send trailing
  singletons through the single-media path.
- Separate GIF documents from photo/video albums for Telegram compatibility.
- Regression tests for 1/2/10/11/19/20 media, mixed media, reply chains, captions,
  spoilers, alt text, empty input, and failures in later batches.

### Fixed

- Keep the caption on the first batch only, continue thread replies from the last
  batch, and retain the first caption as the text-continuation append target.
- Preserve media options and spoilers when retrying an album with plain text.
- Refresh npm dependencies and lockfile within existing major versions.
  Full and production-only npm audits report zero known vulnerabilities at
  verification time (previous full audit: 18, including 8 high severity).

### Removed

- Unused PM2 dependency, `serve` script, ecosystem configuration, ESLint exclusion,
  and PM2-only js-yaml override. Production runs exclusively with Docker Compose.

### Documentation

- Update README, agent instructions, and Git/Compose deployment checks.
- Document the existing native Bilibili API/download pipeline and the retained
  yt-dlp dependency of the separate, currently unwired YouTube service.
