"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { installExtension, validateSource } = require("../scripts/lib/cocos-install");

test("validates and copies an extension into a project", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "cocos-mcp-server");
  const project = path.join(root, "project");
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "cocos-mcp-server", version: "1.5.4", editor: ">=3.8.6" }));
  assert.equal(validateSource(source).packageVersion, "1.5.4");
  const result = installExtension({ sourcePath: source, projectRoot: project, mode: "copy" });
  assert.equal(result.changed, true);
  assert.equal(result.packageVersion, "1.5.4");
  assert.equal(installExtension({ sourcePath: result.extensionPath, projectRoot: project, mode: "copy" }).changed, false);
});

test("requires a project root and a Creator-safe source directory name", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const invalidSource = path.join(root, "CocosMCP");
  fs.mkdirSync(invalidSource, { recursive: true });
  fs.writeFileSync(path.join(invalidSource, "package.json"), JSON.stringify({ name: "cocos-mcp-server", version: "1.5.4", editor: ">=3.8.6" }));
  assert.throws(() => validateSource(invalidSource), /must be named 'cocos-mcp-server'/);

  const source = path.join(root, "cocos-mcp-server");
  fs.renameSync(invalidSource, source);
  assert.throws(() => installExtension({ sourcePath: source, mode: "copy" }), /projectRoot is required/);
});

test("default install mode avoids Creator-incompatible Windows junctions", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-default-install-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "cocos-mcp-server");
  const project = path.join(root, "project");
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "cocos-mcp-server", version: "1.5.4", editor: ">=3.8.6" }));
  const result = installExtension({ sourcePath: source, projectRoot: project });
  assert.equal(result.mode, process.platform === "win32" ? "copy" : "symlink");
});
