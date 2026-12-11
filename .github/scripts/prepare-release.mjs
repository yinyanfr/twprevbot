import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export function releaseMetadata(current, previous, changelog, repository) {
  if (current.version === previous?.version) return { changed: false };

  const version = current.version;
  // Build metadata (+...) is intentionally excluded: '+' is not a Docker tag.
  if (
    typeof version !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/.test(
      version,
    ) ||
    version.length > 128
  ) {
    throw new Error("Release version must be SemVer without build metadata");
  }

  const lines = changelog.split(/\r?\n/);
  const heading = `## [${version}] - `;
  const matches = lines
    .map((line, index) => (line.startsWith(heading) ? index : -1))
    .filter((index) => index >= 0);
  if (matches.length !== 1) {
    throw new Error(`Expected one CHANGELOG.md heading: ${heading}YYYY-MM-DD`);
  }
  const start = matches[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lines[start].slice(heading.length))) {
    throw new Error("Changelog release heading must include YYYY-MM-DD");
  }
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  const changes = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  if (!/^[-*] \S/m.test(changes)) {
    throw new Error(`CHANGELOG.md entry for ${version} has no release notes`);
  }

  const image = `ghcr.io/${repository.toLowerCase()}`;
  const prerelease = version.includes("-");
  const notes = `${changes}

### Container images

- Image: \`${image}:${version}\`
- Platforms: \`linux/amd64\`, \`linux/arm64\`
${prerelease ? "" : `- Stable channel: \`${image}:latest\`\n`}
\`\`\`bash
docker pull ${image}:${version}
\`\`\`

See the [Docker and Docker Compose instructions](https://github.com/${repository}/blob/v${version}/README.md#docker-recommended) for credentials, configuration and updates.
`;
  return {
    changed: true,
    version,
    tag: `v${version}`,
    prerelease,
    image,
    notes,
  };
}

export default function prepareRelease({ context, core }) {
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  const current = JSON.parse(readFileSync("package.json", "utf8"));
  const before = context.payload.before;
  if (typeof before !== "string" || !/^[0-9a-f]{40}$/.test(before)) {
    throw new Error("Expected a push event with a valid before commit");
  }
  // A new branch has no previous package. An unreadable nonzero commit must
  // fail rather than accidentally publish on a documentation-only push.
  const previous = /^0+$/.test(before)
    ? null
    : JSON.parse(git("show", `${before}:package.json`));
  const metadata = releaseMetadata(
    current,
    previous,
    readFileSync("CHANGELOG.md", "utf8"),
    `${context.repo.owner}/${context.repo.repo}`,
  );
  core.setOutput("changed", String(metadata.changed));
  if (!metadata.changed) return;

  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  if (
    lock.version !== metadata.version ||
    lock.packages?.[""]?.version !== metadata.version
  ) {
    throw new Error("package-lock.json version does not match package.json");
  }
  const tags = git("tag", "--list", metadata.tag);
  if (tags && git("rev-parse", `${metadata.tag}^{commit}`) !== context.sha) {
    throw new Error(`${metadata.tag} already belongs to another commit`);
  }
  for (const key of ["version", "tag", "prerelease", "image"]) {
    core.setOutput(key, String(metadata[key]));
  }
  writeFileSync(".release-notes.md", metadata.notes);
}
