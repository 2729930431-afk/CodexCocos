"use strict";

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { execFileSync } = require("child_process");
const { callTool: callCocosTool, getHealth, listTools } = require("./lib/cocos-http-client");
const { findCocosEditors, findSource, inspectExtension, installExtension, replaceExtension, rollbackExtension } = require("./lib/cocos-install");
const { DEFAULT_ASSETS, checkForUpdatesCached, compareVersions, stageReleaseAsset } = require("./lib/github-updates");

const pluginRoot = path.resolve(__dirname, "..");
const pluginManifestPath = path.join(pluginRoot, ".codex-plugin", "plugin.json");

function pluginVersion() {
  try { return JSON.parse(fs.readFileSync(pluginManifestPath, "utf8")).version || "0.0.0"; }
  catch { return "0.0.0"; }
}

const serverVersion = pluginVersion();

const connectionProperties = {
  baseUrl: { type: "string", description: "Cocos MCP base URL. Default http://127.0.0.1:3000." },
  port: { type: "number", description: "Loopback port used when baseUrl is omitted. Default 3000." },
  timeoutSeconds: { type: "number", description: "HTTP timeout. Default 5 seconds." },
  allowRemote: { type: "boolean", description: "Permit a non-loopback baseUrl. Default false." },
};

const tools = [
  {
    name: "codex_cocos_doctor",
    description: "Check CodexCocos, Cocos Creator, extension installation, source checkout, and live MCP connectivity.",
    inputSchema: {
      type: "object",
      properties: {
        projectRoot: { type: "string", description: "Cocos Creator project root. Required to verify the project extension." },
        sourcePath: { type: "string", description: "Optional CocosMCP source checkout." },
        checkUpdates: { type: "boolean", description: "Check GitHub Releases for plugin and extension updates. Default true." },
        forceUpdateCheck: { type: "boolean", description: "Ignore the in-process six-hour update-check cache." },
        ...connectionProperties,
      },
    },
  },
  {
    name: "codex_cocos_check_updates",
    description: "Check the official CodexCocos and CocosMCP GitHub Releases for newer verified packages.",
    inputSchema: {
      type: "object",
      properties: {
        projectRoot: { type: "string", description: "Optional Cocos project root used to detect the installed extension version." },
        sourcePath: { type: "string", description: "Optional CocosMCP source checkout used when no installed extension is available." },
        force: { type: "boolean", description: "Ignore the in-process six-hour update-check cache." },
        updateTimeoutSeconds: { type: "number", description: "GitHub request timeout. Default 10 seconds." },
      },
    },
  },
  {
    name: "codex_cocos_install_extension",
    description: "Install the Cocos MCP extension into one Cocos Creator project. Windows defaults to a Creator-safe physical copy.",
    inputSchema: {
      type: "object",
      properties: {
        sourcePath: { type: "string", description: "CocosMCP source checkout containing package.json." },
        projectRoot: { type: "string", description: "Cocos Creator project root receiving extensions/cocos-mcp-server." },
        mode: { type: "string", enum: ["junction", "symlink", "copy"], description: "Install mode. Windows defaults to copy; other platforms default to symlink." },
        installDependencies: { type: "boolean", description: "Run npm install in sourcePath after installation." },
        allowWrite: { type: "boolean", description: "Required because this changes the Cocos extension installation." },
      },
      required: ["sourcePath", "projectRoot", "allowWrite"],
    },
  },
  {
    name: "codex_cocos_tools",
    description: "Return the live Cocos Creator MCP tool names, descriptions, and input schemas.",
    inputSchema: { type: "object", properties: { ...connectionProperties } },
  },
  {
    name: "codex_cocos_update_extension",
    description: "Download the latest verified CocosMCP release, back up the project extension, and replace it. Creator reload is still required.",
    inputSchema: {
      type: "object",
      properties: {
        projectRoot: { type: "string", description: "Cocos Creator project root receiving the extension update." },
        force: { type: "boolean", description: "Reinstall the latest release even when it is not newer." },
        updateTimeoutSeconds: { type: "number", description: "GitHub download timeout. Default 30 seconds." },
        allowWrite: { type: "boolean", description: "Required because this replaces project extension files." },
      },
      required: ["projectRoot", "allowWrite"],
    },
  },
  {
    name: "codex_cocos_rollback_extension",
    description: "Restore the newest retained CocosMCP extension backup for a project.",
    inputSchema: {
      type: "object",
      properties: {
        projectRoot: { type: "string", description: "Cocos Creator project root whose extension should be rolled back." },
        backupPath: { type: "string", description: "Optional exact backup path returned by an earlier update." },
        allowWrite: { type: "boolean", description: "Required because this replaces project extension files." },
      },
      required: ["projectRoot", "allowWrite"],
    },
  },
  {
    name: "codex_cocos_call",
    description: "Invoke one live Cocos Creator MCP tool through a guarded dynamic interface.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Exact live tool name returned by codex_cocos_tools." },
        arguments: { type: "object", description: "Tool arguments matching its live schema." },
        argumentsJson: { type: "string", description: "Alternative JSON object string for tool arguments." },
        allowWrite: { type: "boolean", description: "Required unless the call is confidently read-only." },
        ...connectionProperties,
      },
      required: ["tool"],
    },
  },
  {
    name: "codex_cocos_validate",
    description: "Check endpoint health, live tool discovery, editor status, and recent Cocos console errors.",
    inputSchema: {
      type: "object",
      properties: {
        consoleLimit: { type: "number", description: "Recent console entries to request. Default 50." },
        ...connectionProperties,
      },
    },
  },
  {
    name: "codex_cocos_validate_after_changes",
    description: "Refresh Creator assets, wait for scene/builder/asset-db readiness, and fail when new project errors are logged.",
    inputSchema: {
      type: "object",
      properties: {
        refreshAssets: { type: "boolean", description: "Refresh db://assets before validation. Default true." },
        clearConsoleFirst: { type: "boolean", description: "Clear the Creator Console before validation. Default true." },
        initialWaitMs: { type: "number", description: "Initial wait after refresh. Default 1500ms." },
        retryDelayMs: { type: "number", description: "Delay between readiness polls. Default 1000ms." },
        maxAttempts: { type: "number", description: "Maximum readiness polls. Default 15." },
        consoleLimit: { type: "number", description: "Maximum returned errors/warnings. Default 50." },
        allowWrite: { type: "boolean", description: "Required because validation clears Console and refreshes assets." },
        ...connectionProperties,
      },
      required: ["allowWrite"],
    },
  },
];

function toolResult(value, isError = false) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], isError };
}

function connectionOptions(args = {}) {
  return {
    baseUrl: args.baseUrl,
    port: args.port,
    timeoutSeconds: args.timeoutSeconds,
    allowRemote: args.allowRemote === true,
  };
}

function readCallArguments(args) {
  if (args.argumentsJson !== undefined) {
    const parsed = JSON.parse(String(args.argumentsJson));
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("argumentsJson must contain a JSON object.");
    return parsed;
  }
  return args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments) ? args.arguments : {};
}

function isConfidentlyReadOnly(tool, args = {}) {
  const value = String(args.action || "").toLowerCase();
  const mutating = /^(add|apply|assign|attach|batch|build|clear|close|copy|create|cut|delete|detach|enter|execute|exit|export|import|instantiate|invoke|move|open|paste|refresh|remove|rename|reset|revert|run|save|set|start|stop|sync|update)/;
  const reading = /^(analyze|browse|check|detect|editor_info|find|get|info|inspect|list|performance|query|read|search|test|validate)/;
  if (value) {
    if (value === "validate_after_changes") return false;
    if (mutating.test(value)) return false;
    return reading.test(value);
  }
  return /(query|browse|analyze|information|connectivity|hierarchy|system|logs)$/.test(String(tool || "").toLowerCase());
}

function unwrapCocosToolResult(result) {
  const text = result && result.content && result.content[0] && result.content[0].text;
  if (typeof text !== "string") return result;
  try { return JSON.parse(text); }
  catch { return { success: true, message: text }; }
}

async function callStructuredCocosTool(options, tool, argumentsObject) {
  return unwrapCocosToolResult(await callCocosTool(options, tool, argumentsObject));
}

function gitSummary(repoPath) {
  if (!repoPath || !fs.existsSync(path.join(repoPath, ".git"))) return null;
  const run = (args) => {
    try {
      return execFileSync("git", args, {
        cwd: repoPath,
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  };
  return { branch: run(["branch", "--show-current"]), head: run(["rev-parse", "HEAD"]), remotes: run(["remote", "-v"]).split(/\r?\n/).filter(Boolean), dirty: Boolean(run(["status", "--short"])) };
}

function detectedExtensionVersion(args = {}) {
  if (args.projectRoot) {
    const installed = inspectExtension(args.projectRoot);
    if (installed.exists && installed.packageVersion) return installed.packageVersion;
  }
  const source = findSource(args);
  return source && source.packageVersion || null;
}

function publicUpdateResult(result) {
  const { releases, ...publicResult } = result;
  return publicResult;
}

async function runUpdateCheck(args = {}) {
  return publicUpdateResult(await checkForUpdatesCached({
    pluginVersion: pluginVersion(),
    extensionVersion: detectedExtensionVersion(args),
    force: args.force === true || args.forceUpdateCheck === true,
    timeoutSeconds: Number(args.updateTimeoutSeconds || 10),
  }));
}

async function updateExtensionFromLatestRelease(args = {}) {
  const installed = inspectExtension(args.projectRoot);
  if (!installed.exists) throw new Error("The project Cocos MCP extension is not installed. Use codex_cocos_install_extension first.");
  const updates = await checkForUpdatesCached({
    pluginVersion: pluginVersion(),
    extensionVersion: installed.packageVersion,
    force: true,
    timeoutSeconds: Number(args.updateTimeoutSeconds || 30),
  });
  const component = updates.components.find((item) => item.component === "extension");
  const release = updates.releases.extension;
  if (!component || component.error || !release) throw new Error(component && component.error || "No CocosMCP release is available.");
  if (!component.asset) throw new Error(`Latest CocosMCP release is missing '${DEFAULT_ASSETS.extension}'.`);
  if (!args.force && installed.packageVersion && compareVersions(component.latestVersion, installed.packageVersion) <= 0) {
    return { changed: false, message: "The installed CocosMCP extension is already current.", installed, update: component };
  }
  const staged = await stageReleaseAsset(release, DEFAULT_ASSETS.extension, "cocos-mcp-server", {
    timeoutSeconds: Number(args.updateTimeoutSeconds || 30),
  });
  try {
    const result = replaceExtension({ sourcePath: staged.sourcePath, projectRoot: args.projectRoot });
    return {
      ...result,
      update: component,
      verifiedSha256: staged.download.sha256,
      reloadRequired: true,
      instruction: "Reload the cocos-mcp-server extension or restart Cocos Creator, then run codex_cocos_validate.",
    };
  } finally {
    fs.rmSync(staged.temporaryRoot, { recursive: true, force: true });
  }
}

async function runDoctor(args = {}) {
  const checks = [
    { name: "pluginRoot", status: "pass", message: pluginRoot },
    { name: "node", status: "pass", message: process.version },
    { name: "mcpConfig", status: fs.existsSync(path.join(pluginRoot, ".mcp.json")) ? "pass" : "fail", message: path.join(pluginRoot, ".mcp.json") },
  ];
  const editors = findCocosEditors();
  checks.push({ name: "cocosCreator", status: editors.some((editor) => editor.exists) ? "pass" : "fail", message: editors });
  let installed = null;
  if (args.projectRoot) {
    const root = path.resolve(args.projectRoot);
    checks.push({ name: "projectRoot", status: fs.existsSync(root) ? "pass" : "fail", message: root });
    installed = inspectExtension(args.projectRoot);
    checks.push({ name: "projectExtension", status: installed.exists ? "pass" : "fail", message: installed });
  } else {
    checks.push({ name: "projectRoot", status: "warn", message: "Provide projectRoot to inspect the required project-level extension." });
  }
  const source = findSource(args);
  checks.push({ name: "cocosMcpSource", status: source ? "pass" : "fail", message: source || "Source checkout not found." });
  try {
    const health = await getHealth({ ...connectionOptions(args), timeoutSeconds: args.timeoutSeconds || 2 });
    checks.push({ name: "cocosMcpEndpoint", status: "pass", message: health });
  } catch (error) {
    checks.push({ name: "cocosMcpEndpoint", status: "warn", message: `${error.message} Open a Cocos project and ensure the extension is enabled.` });
  }
  let updates = null;
  if (args.checkUpdates !== false) {
    updates = await runUpdateCheck(args);
    checks.push({ name: "updates", status: updates.ok ? "pass" : "warn", message: updates.components });
  }
  return { ok: checks.every((check) => check.status !== "fail"), checks, editors, installed, source, git: gitSummary(source && source.sourcePath), updates };
}

async function validate(args = {}) {
  const options = connectionOptions(args);
  const result = { ok: true, checks: [] };
  try { result.checks.push({ name: "health", status: "pass", value: await getHealth(options) }); }
  catch (error) { return { ok: false, checks: [{ name: "health", status: "fail", message: error.message }] }; }
  try {
    const live = await listTools(options);
    const liveTools = live && Array.isArray(live.tools) ? live.tools : [];
    result.checks.push({ name: "tools", status: liveTools.length ? "pass" : "fail", count: liveTools.length });
    if (!liveTools.length) result.ok = false;
  } catch (error) {
    result.ok = false;
    result.checks.push({ name: "tools", status: "fail", message: error.message });
  }
  const probes = [
    { tool: "workspace_validation", arguments: { action: "get_state" }, name: "editorState" },
    { tool: "workspace_validation", arguments: { action: "read_recent_errors", logLimit: Number(args.consoleLimit || 50) }, name: "projectErrors" },
  ];
  for (const probe of probes) {
    try {
      const value = await callStructuredCocosTool(options, probe.tool, probe.arguments);
      const success = value && value.success !== false;
      result.checks.push({ name: probe.name, status: success ? "pass" : "fail", value });
      if (!success) result.ok = false;
    } catch (error) {
      result.ok = false;
      result.checks.push({ name: probe.name, status: "fail", message: error.message });
    }
  }
  return result;
}

async function validateAfterChanges(args = {}) {
  const options = { ...connectionOptions(args), timeoutSeconds: args.timeoutSeconds || 120 };
  const value = await callStructuredCocosTool(options, "workspace_validation", {
    action: "validate_after_changes",
    refreshAssets: args.refreshAssets,
    clearConsoleFirst: args.clearConsoleFirst,
    initialWaitMs: args.initialWaitMs,
    retryDelayMs: args.retryDelayMs,
    maxAttempts: args.maxAttempts,
    logLimit: args.consoleLimit,
  });
  return value;
}

async function callTool(name, args = {}) {
  if (name === "codex_cocos_doctor") return toolResult(await runDoctor(args));
  if (name === "codex_cocos_check_updates") return toolResult(await runUpdateCheck(args));
  if (name === "codex_cocos_install_extension") {
    if (args.allowWrite !== true) return toolResult("Installation changes the Cocos extension path and requires allowWrite:true.", true);
    if (!args.projectRoot) return toolResult("Project-level installation requires projectRoot.", true);
    return toolResult(installExtension({ sourcePath: args.sourcePath, projectRoot: args.projectRoot, mode: args.mode, installDependencies: args.installDependencies === true }));
  }
  if (name === "codex_cocos_update_extension") {
    if (args.allowWrite !== true) return toolResult("Updating the project extension requires allowWrite:true.", true);
    if (!args.projectRoot) return toolResult("Extension update requires projectRoot.", true);
    return toolResult(await updateExtensionFromLatestRelease(args));
  }
  if (name === "codex_cocos_rollback_extension") {
    if (args.allowWrite !== true) return toolResult("Rolling back the project extension requires allowWrite:true.", true);
    if (!args.projectRoot) return toolResult("Extension rollback requires projectRoot.", true);
    return toolResult({
      ...rollbackExtension({ projectRoot: args.projectRoot, backupPath: args.backupPath }),
      reloadRequired: true,
      instruction: "Reload the cocos-mcp-server extension or restart Cocos Creator, then run codex_cocos_validate.",
    });
  }
  if (name === "codex_cocos_tools") return toolResult(await listTools(connectionOptions(args)));
  if (name === "codex_cocos_call") {
    const tool = String(args.tool || "");
    if (!tool) return toolResult("codex_cocos_call requires tool.", true);
    const callArgs = readCallArguments(args);
    if (!isConfidentlyReadOnly(tool, callArgs) && args.allowWrite !== true) {
      return toolResult(`Cocos tool '${tool}' is mutating or not confidently read-only. Retry with allowWrite:true when this write is intended.`, true);
    }
    return toolResult(await callStructuredCocosTool(connectionOptions(args), tool, callArgs));
  }
  if (name === "codex_cocos_validate") {
    const result = await validate(args);
    return toolResult(result, !result.ok);
  }
  if (name === "codex_cocos_validate_after_changes") {
    if (args.allowWrite !== true) {
      return toolResult("codex_cocos_validate_after_changes clears Console and refreshes assets; retry with allowWrite:true.", true);
    }
    const result = await validateAfterChanges(args);
    return toolResult(result, !result || result.success === false);
  }
  return toolResult(`Unknown tool: ${name}`, true);
}

function send(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }

function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let request;
    try { request = JSON.parse(line); }
    catch { send({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" } }); return; }
    const { id, method } = request;
    try {
      if (method === "initialize") {
        send({ jsonrpc: "2.0", id, result: { protocolVersion: request.params && request.params.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "codex-cocos", version: serverVersion } } });
      } else if (method === "notifications/initialized") {
        return;
      } else if (method === "tools/list") {
        send({ jsonrpc: "2.0", id, result: { tools } });
      } else if (method === "tools/call") {
        const params = request.params || {};
        send({ jsonrpc: "2.0", id, result: await callTool(params.name, params.arguments || {}) });
      } else {
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (error) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: error && error.message ? error.message : String(error) } });
    }
  });
}

if (require.main === module) startStdioServer();

module.exports = { callTool, detectedExtensionVersion, isConfidentlyReadOnly, publicUpdateResult, runDoctor, runUpdateCheck, startStdioServer, tools, unwrapCocosToolResult, updateExtensionFromLatestRelease, validate, validateAfterChanges };
