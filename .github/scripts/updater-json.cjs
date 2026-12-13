// Builds latest.json (the auto-updater manifest) once, after every platform
// build has uploaded its bundles and .sig files to the draft release.
// Each build job used to rewrite latest.json itself, and two jobs finishing at
// the same moment could fail or drop each other's platforms.

const fs = require("fs");
const path = require("path");

// Asset name pattern -> the latest.json platform keys it serves.
const PLATFORMS = [
  [/_x64\.app\.tar\.gz$/, ["darwin-x86_64", "darwin-x86_64-app"]],
  [/_aarch64\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-aarch64-app"]],
  [/\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
  [/\.deb$/, ["linux-x86_64-deb"]],
  [/\.rpm$/, ["linux-x86_64-rpm"]],
  [/\.msi$/, ["windows-x86_64", "windows-x86_64-msi"]],
  [/-setup\.exe$/, ["windows-x86_64-nsis"]],
];

// Pure part, testable locally: asset names + a signature reader -> manifest.
async function buildManifest({ version, assetNames, readSignature, baseUrl, pubDate }) {
  const names = new Set(assetNames);
  const platforms = {};
  const missing = [];

  for (const [pattern, keys] of PLATFORMS) {
    const bundle = assetNames.find((n) => pattern.test(n));
    if (!bundle || !names.has(`${bundle}.sig`)) {
      missing.push(...keys);
      continue;
    }
    const entry = { signature: await readSignature(`${bundle}.sig`), url: baseUrl + bundle };
    for (const key of keys) platforms[key] = entry;
  }

  if (missing.length) {
    throw new Error(`Release is missing bundles or signatures for: ${missing.join(", ")}`);
  }
  return { version, notes: "", pub_date: pubDate, platforms };
}

// Entry point for actions/github-script.
module.exports = async function run({ github, context, core, releaseId }) {
  const { owner, repo } = context.repo;
  const conf = JSON.parse(fs.readFileSync(path.join("src-tauri", "tauri.conf.json"), "utf8"));

  const assets = await github.paginate(github.rest.repos.listReleaseAssets, {
    owner, repo, release_id: releaseId, per_page: 100,
  });
  const byName = new Map(assets.map((a) => [a.name, a]));

  const manifest = await buildManifest({
    version: conf.version,
    assetNames: assets.map((a) => a.name),
    baseUrl: `https://github.com/${owner}/${repo}/releases/latest/download/`,
    pubDate: new Date().toISOString(),
    readSignature: async (name) => {
      const res = await github.request("GET /repos/{owner}/{repo}/releases/assets/{asset_id}", {
        owner, repo, asset_id: byName.get(name).id,
        headers: { accept: "application/octet-stream" },
      });
      return Buffer.from(res.data).toString("utf8").trim();
    },
  });

  const existing = byName.get("latest.json");
  if (existing) {
    await github.rest.repos.deleteReleaseAsset({ owner, repo, asset_id: existing.id });
  }
  await github.rest.repos.uploadReleaseAsset({
    owner, repo, release_id: releaseId, name: "latest.json",
    data: JSON.stringify(manifest, null, 2),
    headers: { "content-type": "application/json" },
  });
  core.info(`Uploaded latest.json for ${manifest.version}: ${Object.keys(manifest.platforms).join(", ")}`);
};

module.exports.buildManifest = buildManifest;
