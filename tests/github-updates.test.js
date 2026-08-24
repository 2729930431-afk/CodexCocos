"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkForUpdates, compareVersions, verifiedReleaseAsset } = require("../scripts/lib/github-updates");
const { publicUpdateResult } = require("../scripts/mcp-server");

test("compares stable, prerelease, and cachebuster versions", () => {
  assert.equal(compareVersions("0.2.0", "0.1.9"), 1);
  assert.equal(compareVersions("v1.6.0", "1.6.0+codex.local"), 0);
  assert.equal(compareVersions("1.6.0", "1.6.0-beta.1"), 1);
  assert.equal(compareVersions("1.6.0-beta.2", "1.6.0-beta.10"), -1);
});

test("checks both release repositories and reports available updates", async () => {
  const result = await checkForUpdates({
    pluginVersion: "0.1.0+codex.old",
    extensionVersion: "1.5.4",
    requestJson: async (url) => url.includes("CodexCocos")
      ? { tag_name: "v0.2.0", html_url: "https://example/plugin", assets: [{ name: "codex-cocos-plugin.tgz", size: 1, digest: `sha256:${"a".repeat(64)}`, browser_download_url: "https://example/plugin.tgz" }] }
      : { tag_name: "v1.6.0", html_url: "https://example/extension", assets: [{ name: "cocos-mcp-server.tgz", size: 1, digest: `sha256:${"b".repeat(64)}`, browser_download_url: "https://example/extension.tgz" }] },
  });
  assert.equal(result.ok, true);
  assert.equal(result.components.length, 2);
  assert.ok(result.components.every((component) => component.updateAvailable));
});

test("verifies a release asset checksum before accepting it", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-update-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const body = Buffer.from("verified update");
  const digest = crypto.createHash("sha256").update(body).digest("hex");
  const destination = path.join(root, "asset.tgz");
  const result = await verifiedReleaseAsset({
    tag_name: "v1.0.0",
    assets: [{ name: "asset.tgz", digest: `sha256:${digest}`, browser_download_url: "https://example/asset.tgz" }],
  }, "asset.tgz", destination, { requestBuffer: async () => body });
  assert.equal(result.sha256, digest);
  assert.deepEqual(fs.readFileSync(destination), body);
});

test("public update results do not expose raw GitHub release payloads", async () => {
  const result = publicUpdateResult({ ok: true, checkedAt: "now", components: [], releases: { plugin: { large: true } } });
  assert.equal(Object.hasOwn(result, "releases"), false);
  assert.equal(result.ok, true);
});
