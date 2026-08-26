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
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_editor_lifecycle"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_check_updates"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_update_extension"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_rollback_extension"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_reload_extension"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_scene_view"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "codex_cocos_validate_after_changes"));
});

test("scene view result exposes native MCP image content without duplicating base64 in text", () => {
  const { sceneViewToolResult } = require("../scripts/mcp-server");
  const result = sceneViewToolResult({
    success: true,
    data: {
      image: {
        base64: "aGVsbG8=",
        mimeType: "image/jpeg",
        width: 2,
        height: 1,
      },
    },
  });

  assert.equal(result.isError, false);
  assert.equal(result.content[1].type, "image");
  assert.equal(result.content[1].data, "aGVsbG8=");
  assert.equal(result.content[1].mimeType, "image/jpeg");
  assert.doesNotMatch(result.content[0].text, /aGVsbG8=/u);
  assert.match(result.content[0].text, /omitted 8 base64 characters/u);
});

test("write guard treats validate_after_changes as mutating", () => {
  const { isConfidentlyReadOnly } = require("../scripts/mcp-server");
  assert.equal(isConfidentlyReadOnly("workspace_validation", { action: "validate_after_changes" }), false);
  assert.equal(isConfidentlyReadOnly("workspace_validation", { action: "get_state" }), true);
});

test("editor lifecycle rejects process changes without an explicit write grant", async () => {
  const { callTool } = require("../scripts/mcp-server");
  const result = await callTool("codex_cocos_editor_lifecycle", {
    action: "restart",
    projectRoot: process.cwd(),
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /allowWrite:true/u);
});

test("reload verification requires a new server instance in the same Creator process", () => {
  const { isVerifiedReloadTransition } = require("../scripts/mcp-server");
  const before = {
    serverPid: 701,
    processStartedAtMs: 1700000000000,
    instanceId: "11111111-1111-4111-8111-111111111111",
  };
  assert.equal(isVerifiedReloadTransition(before, {
    ...before,
    instanceId: "22222222-2222-4222-8222-222222222222",
  }), true);
  assert.equal(isVerifiedReloadTransition(before, { ...before }), false);
  assert.equal(isVerifiedReloadTransition(before, {
    ...before,
    serverPid: 702,
    instanceId: "22222222-2222-4222-8222-222222222222",
  }), false);
  assert.equal(isVerifiedReloadTransition(before, {
    ...before,
    processStartedAtMs: 1700000000002,
    instanceId: "22222222-2222-4222-8222-222222222222",
  }), true);
  assert.equal(isVerifiedReloadTransition(before, {
    ...before,
    processStartedAtMs: 1700000005001,
    instanceId: "22222222-2222-4222-8222-222222222222",
  }), false);
});

test("generic live calls cannot bypass locked lifecycle operations", async () => {
  const { callTool, isGuardedLifecycleBypass } = require("../scripts/mcp-server");
  assert.equal(isGuardedLifecycleBypass("workspaceValidation_workspace_validation", { action: "prepare_quit" }), true);
  assert.equal(isGuardedLifecycleBypass("workspaceValidation_workspace_validation", { action: "reload_extension" }), true);
  assert.equal(isGuardedLifecycleBypass("workspaceValidation_workspace_validation", { action: "get_state" }), false);

  const result = await callTool("codex_cocos_call", {
    tool: "workspaceValidation_workspace_validation",
    arguments: { action: "reload_extension" },
    allowWrite: true,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /blocked.*locking.*identity/iu);
});

test("doctor fails instance inspection when an unattributed Creator process exists", () => {
  const { creatorInspectionStatus } = require("../scripts/mcp-server");
  assert.equal(creatorInspectionStatus({ instanceCount: 1, duplicateInstances: false, unknownMainProcesses: [] }), "pass");
  assert.equal(creatorInspectionStatus({ instanceCount: 1, duplicateInstances: false, unknownMainProcesses: [{ pid: 9 }] }), "fail");
  assert.equal(creatorInspectionStatus({ instanceCount: 0, duplicateInstances: false, unknownMainProcesses: [] }), "warn");
});
