import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import prepareRelease, { releaseMetadata } from "./prepare-release.mjs";

const changelog = `# Changelog

## [0.1.0] - 2026-12-11

### Added

- Multi-platform images.
- Twitter/X and Bilibili previews.

### Fixed

- Recover details through WBI.

## 2026-12-09

- Historical notes must not appear.
`;

test("unchanged versions skip publication even without a matching changelog", () => {
  assert.deepEqual(
    releaseMetadata(
      { version: "0.1.0" },
      { version: "0.1.0" },
      "",
      "Owner/Bot",
    ),
    { changed: false },
  );
});

test("version bumps extract detailed notes for only that version", () => {
  const result = releaseMetadata(
    { version: "0.1.0" },
    { version: "0.0.1" },
    changelog,
    "Yinyanfr/Twprevbot",
  );
  assert.equal(result.changed, true);
  assert.equal(result.version, "0.1.0");
  assert.equal(result.tag, "v0.1.0");
  assert.equal(result.image, "ghcr.io/yinyanfr/twprevbot");
  assert.equal(result.prerelease, false);
  assert.match(result.notes, /### Added/);
  assert.match(result.notes, /### Fixed/);
  assert.match(result.notes, /Recover details through WBI/);
  assert.match(result.notes, /linux\/amd64.*linux\/arm64/);
  assert.match(result.notes, /twprevbot:latest/);
  assert.doesNotMatch(result.notes, /Historical notes/);
});

test("first main push can publish without a previous package", () => {
  assert.equal(
    releaseMetadata({ version: "0.1.0" }, null, changelog, "Owner/Bot").changed,
    true,
  );
});

test("prereleases never advertise latest and support CRLF changelogs", () => {
  const result = releaseMetadata(
    { version: "0.2.0-rc.1" },
    { version: "0.1.0" },
    changelog.replaceAll("0.1.0", "0.2.0-rc.1").replaceAll("\n", "\r\n"),
    "Owner/Bot",
  );
  assert.equal(result.prerelease, true);
  assert.equal(result.tag, "v0.2.0-rc.1");
  assert.doesNotMatch(result.notes, /:latest/);
});

for (const version of [
  "v0.1.0",
  "01.1.0",
  "0.1",
  "0.1.0+build",
  "0.1.0-01",
  "",
]) {
  test(`rejects invalid release/Docker version ${JSON.stringify(version)}`, () => {
    assert.throws(
      () => releaseMetadata({ version }, null, changelog, "Owner/Bot"),
      /SemVer/,
    );
  });
}

test("missing, duplicate, undated and empty changelog entries fail closed", () => {
  for (const invalid of [
    "",
    changelog + changelog,
    changelog.replace("2026-12-11", "someday"),
    "## [0.1.0] - 2026-12-11\n\n### Added\n\n## [0.0.1] - 2026-12-09\n\n- Old.",
  ]) {
    assert.throws(() =>
      releaseMetadata({ version: "0.1.0" }, null, invalid, "Owner/Bot"),
    );
  }
});

function withRepository(check) {
  const original = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "twprevbot-release-test-"));
  try {
    process.chdir(directory);
    const git = (...args) =>
      execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "--quiet");
    git("config", "user.name", "Release Test");
    git("config", "user.email", "release@example.invalid");
    writeFileSync("package.json", JSON.stringify({ version: "0.0.1" }));
    git("add", ".");
    git("commit", "--quiet", "-m", "Baseline");
    const before = git("rev-parse", "HEAD");
    writeFileSync("package.json", JSON.stringify({ version: "0.1.0" }));
    writeFileSync(
      "package-lock.json",
      JSON.stringify({
        version: "0.1.0",
        packages: { "": { version: "0.1.0" } },
      }),
    );
    writeFileSync("CHANGELOG.md", changelog);
    git("add", ".");
    git("commit", "--quiet", "-m", "Bump version");
    const bumped = git("rev-parse", "HEAD");
    writeFileSync("README.md", "Docs updated after the version bump.");
    git("add", ".");
    git("commit", "--quiet", "-m", "Document release");
    const sha = git("rev-parse", "HEAD");
    const outputs = {};
    const run = (previous = before) =>
      prepareRelease({
        context: {
          payload: { before: previous },
          repo: { owner: "Owner", repo: "Bot" },
          sha,
        },
        core: {
          setOutput: (key, value) => {
            outputs[key] = value;
          },
        },
      });
    check({ git, before, bumped, sha, outputs, run });
  } finally {
    process.chdir(original);
    rmSync(directory, { recursive: true, force: true });
  }
}

test("push comparison spans all commits and writes versioned release notes", () => {
  withRepository(({ run, outputs, git, sha }) => {
    // A same-commit tag is safe when rerunning a failed release.
    git("tag", "v0.1.0", sha);
    run();
    assert.deepEqual(outputs, {
      changed: "true",
      version: "0.1.0",
      tag: "v0.1.0",
      prerelease: "false",
      image: "ghcr.io/owner/bot",
    });
    assert.match(readFileSync(".release-notes.md", "utf8"), /### Fixed/);
  });
});

test("a docs-only push after the bump creates no release notes", () => {
  withRepository(({ run, outputs, bumped }) => {
    run(bumped);
    assert.deepEqual(outputs, { changed: "false" });
    assert.equal(existsSync(".release-notes.md"), false);
  });
});

test("release preparation rejects lockfile mismatches and reused tags", () => {
  withRepository(({ run, git, before }) => {
    const lock = readFileSync("package-lock.json", "utf8");
    writeFileSync("package-lock.json", lock.replaceAll("0.1.0", "0.0.1"));
    assert.throws(() => run(), /lock/);
    writeFileSync("package-lock.json", lock);
    git("tag", "v0.1.0", before);
    assert.throws(() => run(), /another commit/);
  });
});

test("new branches publish but unreadable previous commits fail closed", () => {
  withRepository(({ run, outputs }) => {
    assert.throws(() => run("a".repeat(40)));
    run("0".repeat(40));
    assert.equal(outputs.changed, "true");
  });
});
