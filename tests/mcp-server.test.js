"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { spawn } = require("node:child_process");

test("stdio MCP server initializes and lists tools", async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, "..", "scripts", "mcp-server.js")], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  const responses = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    for (const line of chunk.trim().split(/\r?\n/)) if (line) responses.push(JSON.parse(line));
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  const deadline = Date.now() + 3000;
  while (responses.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(responses[0].result.serverInfo.name, "codex-cocos");
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_call"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_check_updates"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_update_extension"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_rollback_extension"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_validate_after_changes"));
});

test("write guard treats validate_after_changes as mutating", () => {
  const { isConfidentlyReadOnly } = require("../scripts/mcp-server");
  assert.equal(isConfidentlyReadOnly("workspace_validation", { action: "validate_after_changes" }), false);
  assert.equal(isConfidentlyReadOnly("workspace_validation", { action: "get_state" }), true);
});
