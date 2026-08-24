"use strict";

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const DEFAULT_REPOSITORIES = {
  plugin: "2729930431-afk/CodexCocos",
  extension: "2729930431-afk/CocosMCP",
};
const DEFAULT_ASSETS = {
  plugin: "codex-cocos-plugin.tgz",
  extension: "cocos-mcp-server.tgz",
};
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 128 * 1024 * 1024;

let updateCache = null;

function versionParts(value) {
  const normalized = String(value || "0.0.0").trim().replace(/^v/i, "").split("+")[0];
  const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) throw new Error(`Cannot compare versions '${left}' and '${right}'.`);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const av = a.prerelease[index];
    const bv = b.prerelease[index];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    const an = /^\d+$/.test(av) ? Number(av) : null;
    const bn = /^\d+$/.test(bv) ? Number(bv) : null;
    if (an !== null && bn !== null) return an > bn ? 1 : -1;
    if (an !== null) return -1;
    if (bn !== null) return 1;
    return av > bv ? 1 : -1;
  }
  return 0;
}

function requestBuffer(urlValue, options = {}, redirects = 0) {
  const url = new URL(urlValue);
  const transport = url.protocol === "https:" ? https : http;
  const timeoutMs = Math.max(1000, Number(options.timeoutSeconds || 10) * 1000);
  return new Promise((resolve, reject) => {
    const headers = {
      accept: options.accept || "application/vnd.github+json",
      "user-agent": "CodexCocos-Updater",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    };
    const request = transport.get(url, { headers }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        if (redirects >= 5) return reject(new Error("Too many update download redirects."));
        return requestBuffer(new URL(response.headers.location, url).toString(), options, redirects + 1).then(resolve, reject);
      }
      if ((response.statusCode || 500) >= 400) {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => reject(new Error(`GitHub request failed (${response.statusCode}): ${body.slice(0, 500)}`)));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) request.destroy(new Error("Update response exceeded 128 MiB."));
        else chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`GitHub request timed out after ${timeoutMs}ms.`)));
    request.on("error", reject);
  });
}

async function requestJson(url, options = {}) {
  const buffer = await requestBuffer(url, options);
  return JSON.parse(buffer.toString("utf8"));
}

async function fetchLatestRelease(repository, options = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error(`Invalid GitHub repository: ${repository}`);
  const loader = options.requestJson || requestJson;
  const release = await loader(`https://api.github.com/repos/${repository}/releases/latest`, {
    timeoutSeconds: options.timeoutSeconds,
    token: options.token || process.env.GITHUB_TOKEN,
  });
  if (!release || !release.tag_name) throw new Error(`GitHub repository ${repository} has no usable latest release.`);
  return release;
}

function summarizeRelease(component, localVersion, repository, release, assetName) {
  const latestVersion = String(release.tag_name).replace(/^v/i, "");
  const asset = Array.isArray(release.assets) ? release.assets.find((item) => item.name === assetName) : null;
  return {
    component,
    repository,
    localVersion: localVersion || null,
    latestVersion,
    updateAvailable: localVersion ? compareVersions(latestVersion, localVersion) > 0 : true,
    releaseUrl: release.html_url || `https://github.com/${repository}/releases/tag/${release.tag_name}`,
    publishedAt: release.published_at || null,
    asset: asset ? { name: asset.name, size: asset.size, digest: asset.digest || null, url: asset.browser_download_url } : null,
    reloadRequired: component === "plugin" ? "Start a new Codex task after reinstalling the plugin." : "Reload the Cocos extension or restart Cocos Creator after applying the update.",
  };
}

async function checkForUpdates(options = {}) {
  const repositories = { ...DEFAULT_REPOSITORIES, ...(options.repositories || {}) };
  const assets = { ...DEFAULT_ASSETS, ...(options.assets || {}) };
  const components = [
    ["plugin", options.pluginVersion, repositories.plugin, assets.plugin],
    ["extension", options.extensionVersion, repositories.extension, assets.extension],
  ];
  const results = await Promise.all(components.map(async ([component, localVersion, repository, assetName]) => {
    try {
      const release = await fetchLatestRelease(repository, options);
      return { ...summarizeRelease(component, localVersion, repository, release, assetName), release };
    } catch (error) {
      return { component, repository, localVersion: localVersion || null, error: error.message, updateAvailable: false };
    }
  }));
  return {
    checkedAt: new Date().toISOString(),
    ok: results.every((result) => !result.error),
    components: results.map(({ release, ...result }) => result),
    releases: Object.fromEntries(results.filter((result) => result.release).map((result) => [result.component, result.release])),
  };
}

async function checkForUpdatesCached(options = {}) {
  const now = Date.now();
  const intervalMs = Math.max(60_000, Number(options.intervalMs || DEFAULT_CHECK_INTERVAL_MS));
  const cacheKey = JSON.stringify({ pluginVersion: options.pluginVersion || null, extensionVersion: options.extensionVersion || null, repositories: options.repositories || null });
  if (!options.force && updateCache && updateCache.key === cacheKey && now - updateCache.time < intervalMs) return { ...updateCache.value, cached: true };
  const value = await checkForUpdates(options);
  updateCache = { key: cacheKey, time: now, value };
  return { ...value, cached: false };
}

async function downloadFile(url, destination, options = {}) {
  const buffer = await (options.requestBuffer || requestBuffer)(url, { ...options, accept: "application/octet-stream" });
  fs.writeFileSync(destination, buffer);
  return { path: destination, size: buffer.length, sha256: crypto.createHash("sha256").update(buffer).digest("hex") };
}

async function verifiedReleaseAsset(release, assetName, destination, options = {}) {
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  const asset = assets.find((item) => item.name === assetName);
  if (!asset || !asset.browser_download_url) throw new Error(`Release asset '${assetName}' was not found.`);
  const downloaded = await downloadFile(asset.browser_download_url, destination, options);
  let expected = typeof asset.digest === "string" && asset.digest.startsWith("sha256:") ? asset.digest.slice(7).trim().toLowerCase() : "";
  if (!expected) {
    const checksum = assets.find((item) => item.name === `${assetName}.sha256`);
    if (!checksum || !checksum.browser_download_url) throw new Error(`Release asset '${assetName}' has no SHA-256 digest or checksum asset.`);
    const checksumBuffer = await (options.requestBuffer || requestBuffer)(checksum.browser_download_url, { ...options, accept: "application/octet-stream" });
    expected = checksumBuffer.toString("utf8").trim().split(/\s+/)[0].toLowerCase();
  }
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error(`Invalid SHA-256 checksum for '${assetName}'.`);
  if (downloaded.sha256 !== expected) {
    fs.rmSync(destination, { force: true });
    throw new Error(`SHA-256 mismatch for '${assetName}'. Expected ${expected}, received ${downloaded.sha256}.`);
  }
  return { ...downloaded, expectedSha256: expected, releaseTag: release.tag_name };
}

function extractTgz(archivePath, destination) {
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync("tar", ["-xzf", archivePath, "-C", destination], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`Failed to extract update archive: ${result.stderr || result.stdout}`);
  return destination;
}

async function stageReleaseAsset(release, assetName, expectedFolder, options = {}) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-update-"));
  try {
    const archivePath = path.join(temporaryRoot, assetName);
    const download = await verifiedReleaseAsset(release, assetName, archivePath, options);
    const extractedRoot = path.join(temporaryRoot, "extracted");
    extractTgz(archivePath, extractedRoot);
    const sourcePath = path.join(extractedRoot, expectedFolder);
    if (!fs.existsSync(sourcePath)) throw new Error(`Update archive must contain top-level '${expectedFolder}'.`);
    return { temporaryRoot, sourcePath, download };
  } catch (error) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

module.exports = {
  DEFAULT_ASSETS,
  DEFAULT_REPOSITORIES,
  checkForUpdates,
  checkForUpdatesCached,
  compareVersions,
  fetchLatestRelease,
  requestBuffer,
  requestJson,
  stageReleaseAsset,
  summarizeRelease,
  verifiedReleaseAsset,
  versionParts,
};
