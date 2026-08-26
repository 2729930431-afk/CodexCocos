"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const { callTool: callCocosTool, getHealth, listTools, normalizeEndpoint } = require("./cocos-http-client");
const { findCocosEditors } = require("./cocos-install");

const SESSION_DIRECTORY = ".codex-cocos";
const SESSION_FILE = "editor-session.json";
const LOCK_FILE = "editor-lifecycle.lock";
const MINIMUM_LIFECYCLE_EXTENSION_VERSION = "1.7.0";

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function pathIdentity(inputPath) {
  if (!inputPath) throw new Error("A path is required.");
  const requestedPath = path.resolve(String(inputPath));
  if (!fs.existsSync(requestedPath)) throw new Error(`Path does not exist: ${requestedPath}`);
  const realPath = fs.realpathSync.native ? fs.realpathSync.native(requestedPath) : fs.realpathSync(requestedPath);
  const stats = fs.statSync(realPath, { bigint: true });
  return {
    requestedPath,
    realPath,
    device: String(stats.dev),
    inode: String(stats.ino),
  };
}

function samePathIdentity(left, right) {
  if (!left || !right) return false;
  const normalize = (value) => process.platform === "win32" ? String(value).toLowerCase() : String(value);
  if (normalize(left.realPath) === normalize(right.realPath)) return true;
  return left.device === right.device && left.inode !== "0" && left.inode === right.inode;
}

function processStartedAtMs(value) {
  const source = String(value || "");
  const wmi = source.match(/^\/Date\((\d+)(?:[+-]\d+)?\)\/$/u);
  if (wmi) return Number(wmi[1]);
  const parsed = Date.parse(source);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeExecutable(value) {
  if (!value) return null;
  const resolved = path.resolve(String(value));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sameProcessInstance(expected, actual) {
  if (!expected || !actual || Number(expected.pid) !== Number(actual.pid)) return false;
  if (!expected.startedAt || !actual.startedAt || expected.startedAt !== actual.startedAt) return false;
  const expectedExecutable = normalizeExecutable(expected.executable);
  const actualExecutable = normalizeExecutable(actual.executable);
  if (!expectedExecutable || !actualExecutable || expectedExecutable !== actualExecutable) return false;
  if (expected.commandLine && actual.commandLine && expected.commandLine !== actual.commandLine) return false;
  return true;
}

function validateProjectRoot(projectRoot) {
  const identity = pathIdentity(projectRoot);
  if (!fs.statSync(identity.realPath).isDirectory()) {
    throw new Error(`Cocos project root must be a directory: ${identity.realPath}`);
  }
  const packagePath = path.join(identity.realPath, "package.json");
  if (!fs.existsSync(packagePath)) throw new Error(`Cocos project package.json not found: ${packagePath}`);
  const packageJson = readJson(packagePath);
  const creatorVersion = packageJson && packageJson.creator && packageJson.creator.version;
  if (!creatorVersion) throw new Error(`Cocos project package.json does not declare creator.version: ${packagePath}`);
  return {
    ...identity,
    packagePath,
    projectName: packageJson.name || path.basename(identity.realPath),
    creatorVersion: String(creatorVersion),
  };
}

// Implements the Windows command-line quoting rules closely enough to preserve
// quoted project paths and escaped quotes without invoking a shell.
function splitCommandLine(commandLine) {
  const source = String(commandLine || "");
  const result = [];
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /\s/u.test(source[index])) index += 1;
    if (index >= source.length) break;
    let value = "";
    let quoted = false;
    while (index < source.length) {
      let backslashes = 0;
      while (source[index] === "\\") {
        backslashes += 1;
        index += 1;
      }
      if (source[index] === '"') {
        value += "\\".repeat(Math.floor(backslashes / 2));
        if (backslashes % 2 === 1) value += '"';
        else quoted = !quoted;
        index += 1;
        continue;
      }
      value += "\\".repeat(backslashes);
      if (index >= source.length || (!quoted && /\s/u.test(source[index]))) break;
      value += source[index];
      index += 1;
    }
    result.push(value);
    while (index < source.length && /\s/u.test(source[index])) index += 1;
  }
  return result;
}

function projectPathFromCommandLine(commandLine) {
  const args = splitCommandLine(commandLine);
  if (args.some((value) => /^--type(?:=|$)/u.test(value))) return null;
  const flags = new Set(["--project", "--project-path", "--path", "-p"]);
  for (let index = 1; index < args.length; index += 1) {
    const value = args[index];
    if (flags.has(value) && args[index + 1]) return args[index + 1];
    const matched = value.match(/^(--project|--project-path|--path|-p)=(.+)$/u);
    if (matched) return matched[2];
  }
  return null;
}

function isElectronChildCommandLine(commandLine) {
  return splitCommandLine(commandLine).some((value) => /^--type(?:=|$)/u.test(value));
}

function listWindowsProcesses() {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$items = @(Get-CimInstance Win32_Process -Filter \"Name = 'CocosCreator.exe'\" | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,CreationDate)",
    "$json = ConvertTo-Json -InputObject $items -Compress -Depth 3",
    "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))",
  ].join("; ");
  const shell = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
  const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Unable to inspect Cocos Creator processes: ${result.stderr || result.stdout}`);
  const encoded = String(result.stdout || "").trim();
  const decoded = encoded ? Buffer.from(encoded, "base64").toString("utf8") : "[]";
  const parsed = JSON.parse(decoded);
  return (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean).map((item) => ({
    pid: Number(item.ProcessId),
    parentPid: Number(item.ParentProcessId),
    executable: item.ExecutablePath || null,
    commandLine: item.CommandLine || "",
    startedAt: item.CreationDate || null,
  }));
}

function listPosixProcesses() {
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,lstart=,command="], {
    encoding: "utf8",
    timeout: 10000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Unable to inspect Cocos Creator processes: ${result.stderr || result.stdout}`);
  const records = [];
  for (const line of String(result.stdout || "").split(/\r?\n/u)) {
    const matched = line.match(/^\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+)$/u);
    if (!matched || !/CocosCreator|Cocos Creator/u.test(matched[4])) continue;
    records.push({
      pid: Number(matched[1]),
      parentPid: Number(matched[2]),
      executable: splitCommandLine(matched[4])[0] || null,
      commandLine: matched[4],
      startedAt: matched[3].trim(),
    });
  }
  return records;
}

function listCocosProcesses() {
  return process.platform === "win32" ? listWindowsProcesses() : listPosixProcesses();
}

function projectStateKey(project) {
  return crypto.createHash("sha256")
    .update(`${project.device}:${project.inode}:${process.platform === "win32" ? project.realPath.toLowerCase() : project.realPath}`)
    .digest("hex")
    .slice(0, 24);
}

function sessionPath(project) {
  return path.join(os.homedir(), ".codex", SESSION_DIRECTORY, `${projectStateKey(project)}-${SESSION_FILE}`);
}

function lifecycleLockPath(project) {
  return path.join(os.homedir(), ".codex", SESSION_DIRECTORY, `${projectStateKey(project)}-${LOCK_FILE}`);
}

function inspectLifecycleLock(project) {
  const filePath = lifecycleLockPath(project);
  if (!fs.existsSync(filePath)) return { exists: false, filePath };
  let owner = null;
  let error = null;
  try { owner = readJson(filePath); } catch (caught) { error = caught.message; }
  return {
    exists: true,
    filePath,
    owner,
    ownerAlive: Boolean(owner && processIsAlive(owner.pid)),
    error,
  };
}

function clearStaleLifecycleLock(projectRoot) {
  const project = validateProjectRoot(projectRoot);
  const lock = inspectLifecycleLock(project);
  if (!lock.exists) return { success: true, changed: false, message: "No lifecycle lock exists.", lock };
  if (lock.ownerAlive) {
    return { success: false, changed: false, error: `Lifecycle lock owner PID ${lock.owner.pid} is still alive.`, lock };
  }
  fs.rmSync(lock.filePath, { force: true });
  return { success: true, changed: true, message: "Stale lifecycle lock removed.", lock };
}

function processIsAlive(pid) {
  if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
}

async function withProjectLock(projectRoot, operation) {
  const project = validateProjectRoot(projectRoot);
  const filePath = lifecycleLockPath(project);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const token = crypto.randomUUID();
  let descriptor = null;
  try {
    descriptor = fs.openSync(filePath, "wx");
    fs.writeFileSync(descriptor, `${JSON.stringify({ token, pid: process.pid, createdAt: new Date().toISOString(), projectRoot: project.realPath })}\n`, "utf8");
  } catch (error) {
    if (!error || error.code !== "EEXIST") throw error;
    let owner = null;
    try { owner = readJson(filePath); } catch {}
    if (owner && processIsAlive(owner.pid)) {
      throw new Error(`Another CodexCocos lifecycle operation is active for this physical project (adapter PID ${owner.pid}).`);
    }
    // Never auto-delete a stale lock here: two adapters racing to reclaim it
    // could delete each other's newly created lock. Recovery is explicit.
    throw new Error(`A stale or unreadable lifecycle lock blocks this physical project: ${filePath}`);
  }
  if (descriptor === null) throw new Error(`Unable to acquire lifecycle lock: ${filePath}`);
  try {
    return await operation(project);
  } finally {
    try { fs.closeSync(descriptor); } catch {}
    try {
      const current = readJson(filePath);
      if (current.token === token) fs.rmSync(filePath, { force: true });
    } catch {}
  }
}

function readSession(project) {
  const filePath = sessionPath(project);
  if (!fs.existsSync(filePath)) return null;
  try { return readJson(filePath); }
  catch (error) { return { invalid: true, error: error.message, filePath }; }
}

function writeSession(project, value) {
  const filePath = sessionPath(project);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, filePath);
  return filePath;
}

function removeSession(project) {
  const filePath = sessionPath(project);
  if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
}

function inspectEditorInstances(projectRoot, options = {}) {
  const project = validateProjectRoot(projectRoot);
  const processes = options.processes || listCocosProcesses();
  const session = readSession(project);
  const mainProcesses = [];
  const unknownMainProcesses = [];
  for (const processInfo of processes) {
    if (isElectronChildCommandLine(processInfo.commandLine)) continue;
    const openedPath = projectPathFromCommandLine(processInfo.commandLine);
    if (!openedPath) {
      unknownMainProcesses.push({
        pid: processInfo.pid,
        parentPid: processInfo.parentPid,
        executable: processInfo.executable,
        commandLine: processInfo.commandLine || null,
        startedAt: processInfo.startedAt,
        reason: processInfo.commandLine ? "No supported project argument was found." : "CommandLine could not be read.",
      });
      continue;
    }
    let openedIdentity = null;
    let identityError = null;
    try { openedIdentity = pathIdentity(openedPath); }
    catch (error) { identityError = error.message; }
    mainProcesses.push({
      pid: processInfo.pid,
      parentPid: processInfo.parentPid,
      executable: processInfo.executable,
      commandLine: processInfo.commandLine,
      startedAt: processInfo.startedAt,
      projectPath: path.resolve(openedPath),
      realProjectPath: openedIdentity && openedIdentity.realPath,
      identityError,
      matchesTarget: samePathIdentity(project, openedIdentity),
      ownedByCodexCocos: Boolean(
        session &&
        Number(session.pid) === Number(processInfo.pid) &&
        session.processStartedAt &&
        processInfo.startedAt &&
        session.processStartedAt === processInfo.startedAt &&
        normalizeExecutable(session.creatorExecutable) === normalizeExecutable(processInfo.executable)
      ),
    });
  }
  const instances = mainProcesses.filter((item) => item.matchesTarget);
  return {
    success: true,
    project,
    instances,
    instanceCount: instances.length,
    duplicateInstances: instances.length > 1,
    otherProjectInstances: mainProcesses.filter((item) => !item.matchesTarget),
    unknownMainProcesses,
    lifecycleLock: inspectLifecycleLock(project),
    session,
  };
}

function creatorExecutable(project, creatorPath, editors = findCocosEditors()) {
  const requested = creatorPath && path.resolve(String(creatorPath));
  const registeredRequested = requested && editors.find((item) =>
    item.exists && normalizeExecutable(item.executable) === normalizeExecutable(requested)
  );
  if (requested && !registeredRequested) {
    throw new Error(`Explicit creatorPath is not registered in the Cocos Dashboard editor profile, so its Creator version cannot be verified: ${requested}`);
  }
  const matching = requested
    ? registeredRequested
    : editors.find((item) => item.exists && String(item.version) === project.creatorVersion)
      || editors.find((item) => item.exists);
  if (!matching || !matching.executable || !fs.existsSync(matching.executable)) {
    throw new Error(`Cocos Creator ${project.creatorVersion} executable was not found. Pass creatorPath explicitly.`);
  }
  const executable = path.resolve(matching.executable);
  const appArchive = path.join(path.dirname(executable), "resources", "app.asar");
  if (!fs.existsSync(appArchive)) throw new Error(`Cocos Creator resources/app.asar not found beside: ${executable}`);
  if (String(matching.version) !== project.creatorVersion) {
    throw new Error(`Project requires Cocos Creator ${project.creatorVersion}, but only ${matching.version || "an unknown version"} was found.`);
  }
  return { executable, appArchive, version: String(matching.version || project.creatorVersion) };
}

function unwrapToolResult(result) {
  const first = result && result.content && result.content[0];
  if (!first || typeof first.text !== "string") return result;
  try { return JSON.parse(first.text); }
  catch { return { success: true, message: first.text }; }
}

async function liveToolName(connection, preferredName) {
  const listed = await listTools(connection);
  const tools = listed && Array.isArray(listed.tools) ? listed.tools : [];
  const exact = tools.find((tool) => tool.name === preferredName);
  if (exact) return exact.name;
  const suffix = tools.find((tool) => String(tool.name).endsWith(preferredName));
  return suffix && suffix.name || null;
}

function endpointPort(connection = {}) {
  if (connection.allowRemote === true) {
    throw new Error("Cocos Creator lifecycle management cannot use a remote MCP endpoint.");
  }
  const endpoint = normalizeEndpoint({ ...connection, allowRemote: false });
  const port = Number(endpoint.port || (endpoint.protocol === "https:" ? 443 : 80));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid local Cocos MCP port: ${endpoint.port}`);
  return port;
}

function listListeningPids(port) {
  if (process.platform === "win32") {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$items = @(Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue | Select-Object OwningProcess,LocalAddress,LocalPort)`,
      "$json = ConvertTo-Json -InputObject $items -Compress -Depth 3",
      "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))",
    ].join("; ");
    const shell = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : "powershell.exe";
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Unable to inspect TCP listener ${port}: ${result.stderr || result.stdout}`);
    const encoded = String(result.stdout || "").trim();
    const decoded = encoded ? Buffer.from(encoded, "base64").toString("utf8") : "[]";
    const parsed = JSON.parse(decoded);
    return [...new Set((Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean).map((item) => Number(item.OwningProcess)).filter(Number.isInteger))];
  }

  const result = spawnSync("lsof", ["-nP", `-iTCP:${Number(port)}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf8",
    timeout: 10000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(`Unable to inspect TCP listener ${port}: ${result.stderr || result.stdout}`);
  return [...new Set(String(result.stdout || "").split(/\s+/u).map(Number).filter(Number.isInteger))];
}

function evaluateEndpointIdentity(project, inspection, health, listenerPids, listenerError = null) {
  let projectMatches = false;
  try { projectMatches = Boolean(health && health.projectRoot && samePathIdentity(project, pathIdentity(health.projectRoot))); }
  catch { projectMatches = false; }
  const serverPid = Number(health && health.serverPid);
  const targetProcess = inspection.instances.find((instance) => Number(instance.pid) === serverPid) || null;
  const expectedStartedAtMs = targetProcess && processStartedAtMs(targetProcess.startedAt);
  const reportedStartedAtMs = Number(health && health.processStartedAtMs);
  const processTimeMatches = Boolean(
    Number.isFinite(expectedStartedAtMs) &&
    Number.isFinite(reportedStartedAtMs) &&
    Math.abs(expectedStartedAtMs - reportedStartedAtMs) <= 5000
  );
  const instanceIdPresent = Boolean(health && typeof health.instanceId === "string" && health.instanceId.length >= 16);
  const capabilityPresent = Number(health && health.capabilities && health.capabilities.lifecycleIdentity) >= 1;
  const listenerMatches = Number.isInteger(serverPid) && listenerPids.includes(serverPid);
  const matchesTarget = projectMatches && Boolean(targetProcess) && processTimeMatches && instanceIdPresent && capabilityPresent && listenerMatches && !listenerError;
  return {
    matchesTarget,
    identity: {
      projectMatches,
      serverPid,
      targetProcess,
      processTimeMatches,
      expectedStartedAtMs,
      reportedStartedAtMs,
      instanceIdPresent,
      capabilityPresent,
      minimumExtensionVersion: MINIMUM_LIFECYCLE_EXTENSION_VERSION,
      listenerPids,
      listenerMatches,
      listenerError,
    },
  };
}

async function endpointStatus(project, inspection, connection) {
  try {
    const health = await getHealth({ ...connection, timeoutSeconds: Math.min(3, Number(connection.timeoutSeconds || 3)) });
    let listenerPids = [];
    let listenerError = null;
    try { listenerPids = listListeningPids(endpointPort(connection)); }
    catch (error) { listenerError = error.message; }
    const evaluated = evaluateEndpointIdentity(project, inspection, health, listenerPids, listenerError);
    return {
      reachable: true,
      matchesTarget: evaluated.matchesTarget,
      health,
      identity: evaluated.identity,
    };
  } catch (error) {
    return { reachable: false, matchesTarget: null, error: error.message };
  }
}

async function queryDirty(connection) {
  const tool = await liveToolName(connection, "scene_scene_query_system");
  if (!tool) throw new Error("The live Cocos MCP does not expose scene_scene_query_system.");
  const value = unwrapToolResult(await callCocosTool(connection, tool, { action: "check_dirty" }));
  if (!value || value.success === false || typeof value.data?.isDirty !== "boolean") {
    throw new Error(value && value.error || "The live Cocos MCP did not return a scene dirty state.");
  }
  return value.data.isDirty;
}

async function saveScene(connection) {
  const tool = await liveToolName(connection, "scene_scene_management");
  if (!tool) throw new Error("The live Cocos MCP does not expose scene_scene_management.");
  const value = unwrapToolResult(await callCocosTool(connection, tool, { action: "save" }));
  if (!value || value.success === false) throw new Error(value && value.error || "Cocos Creator did not confirm the scene save.");
  return value;
}

async function scheduleEditorQuit(connection, saveBeforeStop, quitDelayMs) {
  const tool = await liveToolName(connection, "workspace_validation");
  if (!tool) throw new Error("The live Cocos MCP does not expose workspace_validation.");
  const value = unwrapToolResult(await callCocosTool(connection, tool, {
    action: "prepare_quit",
    saveBeforeQuit: saveBeforeStop === true,
    quitDelayMs,
  }));
  if (!value || value.success === false || value.data?.accepted !== true || !value.data?.operationToken) {
    throw new Error(value && value.error || "Cocos Creator rejected prepare_quit.");
  }
  return value;
}

function collectProcessTree(rootTargets, processes = listCocosProcesses()) {
  const tracked = new Map();
  for (const target of rootTargets) {
    const current = processes.find((item) => sameProcessInstance(target, item));
    if (current) tracked.set(current.pid, { ...current, root: true });
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const current of processes) {
      if (!tracked.has(current.pid) && tracked.has(current.parentPid)) {
        if (!current.startedAt || !current.executable) continue;
        tracked.set(current.pid, { ...current, root: false });
        changed = true;
      }
    }
  }
  return [...tracked.values()];
}

function refreshTrackedProcessTree(tracked) {
  const current = listCocosProcesses();
  const merged = new Map(tracked.map((item) => [item.pid, item]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const processInfo of current) {
      if (!merged.has(processInfo.pid) && merged.has(processInfo.parentPid) && processInfo.startedAt && processInfo.executable) {
        merged.set(processInfo.pid, { ...processInfo, root: false });
        changed = true;
      }
    }
  }
  const allTracked = [...merged.values()];
  const remaining = allTracked.filter((expected) => current.some((actual) => sameProcessInstance(expected, actual)));
  return { tracked: allTracked, remaining, current };
}

function terminateProcessTree(target, force, project) {
  const current = listCocosProcesses().find((item) => sameProcessInstance(target, item));
  if (!current) return { status: 0, changed: false, message: "The exact PID/CreationDate/executable instance already exited." };
  if (target.root) {
    const openedPath = projectPathFromCommandLine(current.commandLine);
    let openedIdentity = null;
    try { openedIdentity = openedPath && pathIdentity(openedPath); } catch {}
    if (!samePathIdentity(project, openedIdentity)) {
      return { status: 1, changed: false, error: "Refused to terminate a PID whose current command line no longer identifies the target physical project." };
    }
  }
  if (process.platform === "win32") {
    const args = ["/PID", String(target.pid), "/T"];
    if (force) args.push("/F");
    const result = spawnSync("taskkill.exe", args, { encoding: "utf8", windowsHide: true, timeout: 15000 });
    return { status: result.status, changed: result.status === 0, validated: current, stdout: String(result.stdout || "").trim(), stderr: String(result.stderr || "").trim() };
  }
  try {
    process.kill(Number(target.pid), force ? "SIGKILL" : "SIGTERM");
    return { status: 0, changed: true, validated: current, signal: force ? "SIGKILL" : "SIGTERM" };
  } catch (error) {
    return { status: 1, error: error.message };
  }
}

async function waitForProcessesToExit(tracked, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let state = refreshTrackedProcessTree(tracked);
  while (state.remaining.length && Date.now() < deadline) {
    await delay(250);
    state = refreshTrackedProcessTree(state.tracked);
  }
  return state;
}

async function waitForEndpointRelease(connection, previousEndpoint, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const port = endpointPort(connection);
  const previousInstanceId = previousEndpoint && previousEndpoint.health && previousEndpoint.health.instanceId;
  let absentChecks = 0;
  let lastState = null;
  while (Date.now() < deadline) {
    let health = null;
    let healthError = null;
    try { health = await getHealth({ ...connection, timeoutSeconds: 1, allowRemote: false }); }
    catch (error) { healthError = error.message; }
    let listenerPids = [];
    let listenerError = null;
    try { listenerPids = listListeningPids(port); }
    catch (error) { listenerError = error.message; }
    const sameEndpoint = Boolean(health && previousInstanceId && health.instanceId === previousInstanceId);
    const occupiedByReplacement = Boolean(health && previousInstanceId && health.instanceId !== previousInstanceId);
    const released = !health && !listenerError && listenerPids.length === 0;
    absentChecks = released ? absentChecks + 1 : 0;
    lastState = { port, health, healthError, listenerPids, listenerError, sameEndpoint, occupiedByReplacement, absentChecks };
    if (occupiedByReplacement) {
      return { success: false, error: `TCP port ${port} was claimed by a different Cocos MCP instance before release could be verified.`, ...lastState };
    }
    if (absentChecks >= 2) return { success: true, ...lastState };
    await delay(250);
  }
  return { success: false, error: `Cocos MCP endpoint and TCP listener on port ${port} did not both disappear within ${timeoutMs}ms.`, ...lastState };
}

async function startEditor(args, connection, preparedCreator = null) {
  const before = inspectEditorInstances(args.projectRoot);
  if (before.unknownMainProcesses.length > 0) {
    return {
      success: false,
      error: "One or more Cocos Creator main processes could not be attributed to a project. Start is fail-closed to avoid opening a duplicate.",
      code: "UNATTRIBUTED_INSTANCES",
      inspection: before,
    };
  }
  if (before.duplicateInstances) {
    return { success: false, error: "Multiple Cocos Creator instances already reference the same physical project.", code: "DUPLICATE_INSTANCES", inspection: before };
  }
  if (before.instanceCount === 1) {
    const endpoint = await endpointStatus(before.project, before, connection);
    if (!endpoint.reachable || endpoint.matchesTarget !== true) {
      return {
        success: false,
        changed: false,
        error: "The target project is already open, but its MCP endpoint identity could not be verified.",
        code: "UNVERIFIED_ENDPOINT",
        inspection: before,
        endpoint,
      };
    }
    return { success: true, changed: false, reusedExisting: true, message: "The target project is already open in one verified Cocos Creator instance.", inspection: before, endpoint };
  }
  let listenerPids;
  try { listenerPids = listListeningPids(endpointPort(connection)); }
  catch (error) {
    return { success: false, changed: false, error: `Unable to prove that the local Cocos MCP port is free: ${error.message}`, code: "LISTENER_INSPECTION_FAILED", inspection: before };
  }
  if (listenerPids.length > 0) {
    return {
      success: false,
      changed: false,
      error: `The configured Cocos MCP port is already listening in PID(s) ${listenerPids.join(", ")}; Creator start is refused until the listener is released.`,
      code: "MCP_PORT_IN_USE",
      inspection: before,
      listenerPids,
    };
  }
  const creator = preparedCreator || creatorExecutable(before.project, args.creatorPath);
  const child = spawn(creator.executable, ["--project", before.project.realPath, "--can-show-upgrade-dialog", "false"], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  const launch = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ success: false, error: new Error("Timed out waiting for the Creator process to spawn.") }), 5000);
    child.once("spawn", () => { clearTimeout(timer); resolve({ success: true }); });
    child.once("error", (error) => { clearTimeout(timer); resolve({ success: false, error }); });
  });
  if (!launch.success || !Number.isInteger(child.pid)) {
    return { success: false, changed: false, error: `Cocos Creator failed to launch: ${launch.error && launch.error.message || "no process ID"}`, creator };
  }
  child.unref();
  const timeoutMs = Math.min(180000, Math.max(5000, Number(args.waitSeconds || 60) * 1000));
  const deadline = Date.now() + timeoutMs;
  let inspection = before;
  let endpoint = null;
  while (Date.now() < deadline) {
    await delay(500);
    inspection = inspectEditorInstances(args.projectRoot);
    if (inspection.unknownMainProcesses.length > 0 || inspection.instanceCount > 1) {
      const launched = inspection.instances.find((instance) => Number(instance.pid) === Number(child.pid));
      const cleanup = launched && launched.startedAt && launched.executable
        ? terminateProcessTree({ ...launched, root: true }, true, inspection.project)
        : null;
      removeSession(before.project);
      return {
        success: false,
        changed: true,
        error: "Concurrent Creator startup produced an ambiguous or duplicate instance set; the verified task-owned launcher was cleaned up when possible.",
        code: inspection.instanceCount > 1 ? "DUPLICATE_INSTANCES" : "UNATTRIBUTED_INSTANCES",
        creator,
        launchedPid: child.pid,
        cleanup,
        inspection,
      };
    }
    if (inspection.instanceCount === 1) {
      const launched = inspection.instances[0];
      if (Number(launched.pid) !== Number(child.pid)) {
        removeSession(before.project);
        return {
          success: false,
          changed: true,
          error: `The observed Creator PID ${launched.pid} does not match the task-owned launcher PID ${child.pid}.`,
          code: "LAUNCH_IDENTITY_MISMATCH",
          creator,
          inspection,
        };
      }
      endpoint = await endpointStatus(inspection.project, inspection, connection);
      if (endpoint.reachable && endpoint.matchesTarget === true) {
        const session = {
          schemaVersion: 2,
          pid: launched.pid,
          processStartedAt: launched.startedAt,
          adapterPid: process.pid,
          launchRequestedAt: new Date().toISOString(),
          projectRoot: before.project.realPath,
          projectDevice: before.project.device,
          projectInode: before.project.inode,
          creatorExecutable: creator.executable,
          creatorVersion: creator.version,
          serverInstanceId: endpoint.health.instanceId,
          retentionReason: args.retentionReason || null,
        };
        const stateFile = writeSession(before.project, session);
        return { success: true, changed: true, message: "Cocos Creator started and its MCP endpoint is healthy.", creator, stateFile, inspection, endpoint };
      }
    }
  }
  const launched = inspection.instances.find((instance) => Number(instance.pid) === Number(child.pid));
  const cleanup = launched && launched.startedAt && launched.executable
    ? terminateProcessTree({ ...launched, root: true }, true, inspection.project)
    : null;
  removeSession(before.project);
  return {
    success: false,
    changed: true,
    error: `Cocos Creator was launched, but a healthy matching MCP endpoint did not appear within ${timeoutMs}ms.`,
    creator,
    launchedPid: child.pid,
    cleanup,
    inspection,
    endpoint,
  };
}

async function stopEditor(args, connection) {
  let inspection = inspectEditorInstances(args.projectRoot);
  if (inspection.unknownMainProcesses.length > 0) {
    return {
      success: false,
      error: "One or more Cocos Creator main processes could not be attributed to a project. Stop is fail-closed because the complete instance set cannot be proven.",
      code: "UNATTRIBUTED_INSTANCES",
      inspection,
    };
  }
  if (inspection.instanceCount === 0) {
    let health = null;
    let healthError = null;
    try { health = await getHealth({ ...connection, timeoutSeconds: 1, allowRemote: false }); }
    catch (error) { healthError = error.message; }
    let listenerPids = [];
    let listenerError = null;
    const port = endpointPort(connection);
    try { listenerPids = listListeningPids(port); }
    catch (error) { listenerError = error.message; }
    if (health || listenerError || listenerPids.length > 0) {
      return {
        success: false,
        changed: false,
        error: listenerError
          ? `No target Creator instance was found, but TCP listener state could not be proven: ${listenerError}`
          : `No target Creator instance was found, but the configured MCP endpoint/port ${port} is still active.`,
        code: "ORPHANED_ENDPOINT",
        inspection,
        endpointOccupancy: { port, health, healthError, listenerPids, listenerError },
      };
    }
    removeSession(inspection.project);
    return {
      success: true,
      changed: false,
      message: "No Cocos Creator instance references the target project and the local MCP endpoint is released.",
      inspection,
      endpointOccupancy: { port, health: null, healthError, listenerPids, listenerError: null },
    };
  }
  if (inspection.duplicateInstances && args.force !== true) {
    return {
      success: false,
      error: "Multiple Cocos Creator instances reference the same physical project. Retry with force:true only after confirming unsaved work is not present in the ambiguous instances.",
      code: "DUPLICATE_INSTANCES",
      inspection,
    };
  }
  if (args.force === true) {
    const expected = Array.isArray(args.expectedInstances) ? args.expectedInstances : [];
    const expectedKeys = expected.map((item) => `${Number(item.pid)}:${String(item.startedAt || "")}`).sort();
    const currentKeys = inspection.instances.map((item) => `${Number(item.pid)}:${String(item.startedAt || "")}`).sort();
    if (
      expected.length === 0 ||
      expected.some((item) => !Number.isInteger(Number(item.pid)) || !item.startedAt) ||
      JSON.stringify(expectedKeys) !== JSON.stringify(currentKeys)
    ) {
      return {
        success: false,
        error: "force:true requires expectedInstances from a fresh inspect result, and the exact PID/CreationDate set must still match.",
        code: "FORCE_CONFIRMATION_REQUIRED",
        inspection,
      };
    }
  }
  if (inspection.instances.some((instance) => !instance.startedAt || !instance.executable || !instance.commandLine)) {
    return {
      success: false,
      error: "At least one target instance lacks CreationDate, executable, or command-line identity; termination is refused even with force:true.",
      code: "INCOMPLETE_PROCESS_IDENTITY",
      inspection,
    };
  }
  const endpoint = await endpointStatus(inspection.project, inspection, connection);
  if ((!endpoint.reachable || endpoint.matchesTarget !== true) && args.force !== true) {
    return {
      success: false,
      error: endpoint.reachable
        ? "The reachable MCP endpoint lacks the required project/PID/CreationDate/instance/listener identity contract."
        : "The target editor has no reachable MCP endpoint, so unsaved work cannot be verified.",
      code: "UNVERIFIED_EDITOR_STATE",
      inspection,
      endpoint,
    };
  }

  const targets = inspection.instances.map((item) => ({ ...item, root: true }));
  const tracked = collectProcessTree(targets);
  const trackedRoots = tracked.filter((item) => item.root);
  if (trackedRoots.length !== targets.length) {
    return {
      success: false,
      error: "The exact target process identities changed before the process-tree snapshot could be captured.",
      code: "INSTANCE_SET_CHANGED",
      inspection,
      tracked,
    };
  }
  const targetPids = targets.map((item) => item.pid);
  let scheduledQuit = null;
  let gracefulQuitError = null;
  if (endpoint.reachable && endpoint.matchesTarget === true && !inspection.duplicateInstances) {
    if (Number(endpoint.health?.capabilities?.prepareQuit) < 1) {
      gracefulQuitError = "The live extension does not declare the prepareQuit lifecycle capability.";
    } else {
      try { scheduledQuit = await scheduleEditorQuit(connection, args.saveBeforeStop, args.quitDelayMs); }
      catch (error) { gracefulQuitError = error.message; }
    }
  } else {
    gracefulQuitError = inspection.duplicateInstances
      ? "Graceful quit is ambiguous when duplicate target instances exist."
      : "The endpoint identity was not verified.";
  }
  if (!scheduledQuit && args.force !== true) {
    return {
      success: false,
      error: `Safe prepare_quit failed: ${gracefulQuitError}`,
      code: "PREPARE_QUIT_FAILED",
      inspection,
      endpoint,
    };
  }
  const timeoutMs = Math.min(120000, Math.max(3000, Number(args.waitSeconds || 30) * 1000));
  let processState = scheduledQuit
    ? await waitForProcessesToExit(tracked, timeoutMs)
    : refreshTrackedProcessTree(tracked);
  const terminations = [];
  if (processState.remaining.length && args.force !== true) {
    return {
      success: false,
      changed: false,
      error: "Creator did not exit after its clean-state prepare_quit; no OS-level termination was attempted.",
      code: "GRACEFUL_QUIT_TIMEOUT",
      remaining: processState.remaining,
      inspection,
      endpoint,
      scheduledQuit,
    };
  }
  if (processState.remaining.length && args.force === true) {
    const rootsFirst = [...processState.remaining].sort((left, right) => Number(right.root) - Number(left.root));
    for (const instance of rootsFirst) {
      const termination = terminateProcessTree(instance, true, inspection.project);
      terminations.push({ pid: instance.pid, forced: termination });
    }
    processState = await waitForProcessesToExit(processState.tracked, 10000);
  }
  inspection = inspectEditorInstances(args.projectRoot);
  if (processState.remaining.length || inspection.instanceCount > 0) {
    return { success: false, error: "One or more exact target process-tree members did not exit.", remaining: processState.remaining, inspection, endpoint, scheduledQuit, gracefulQuitError, terminations };
  }
  const endpointRelease = await waitForEndpointRelease(connection, endpoint, Math.min(10000, timeoutMs));
  if (!endpointRelease.success) {
    return {
      success: false,
      changed: true,
      error: endpointRelease.error,
      code: "ENDPOINT_NOT_RELEASED",
      stoppedPids: targetPids,
      inspection,
      endpoint,
      endpointRelease,
      scheduledQuit,
      gracefulQuitError,
      terminations,
    };
  }
  removeSession(inspection.project);
  return {
    success: true,
    changed: true,
    message: "All Cocos Creator processes for the target physical project exited.",
    stoppedPids: targetPids,
    scheduledQuit,
    gracefulQuitError,
    terminations,
    trackedProcesses: processState.tracked,
    endpointRelease,
    inspection,
  };
}

async function restartEditor(args, connection, project, dependencies = {}) {
  const resolveCreator = dependencies.creatorExecutable || creatorExecutable;
  const stop = dependencies.stopEditor || stopEditor;
  const start = dependencies.startEditor || startEditor;
  // Resolve and validate the executable before stopping the existing editor so
  // a bad path/profile/version can never turn restart into stop-only.
  const preparedCreator = resolveCreator(project, args.creatorPath);
  const stopped = await stop(args, connection);
  if (!stopped.success) return { success: false, action: "restart", stopped };
  const started = await start(args, connection, preparedCreator);
  return { success: started.success, action: "restart", stopped, started };
}

async function manageEditorLifecycle(args = {}) {
  const action = String(args.action || "inspect");
  if (!args.projectRoot) throw new Error("projectRoot is required for Cocos Creator lifecycle management.");
  if (args.allowRemote === true) {
    throw new Error("Cocos Creator lifecycle management is local-only and refuses allowRemote:true.");
  }
  const connection = {
    baseUrl: args.baseUrl,
    port: args.port,
    timeoutSeconds: args.timeoutSeconds,
    allowRemote: false,
  };
  if (action === "inspect") {
    const inspection = inspectEditorInstances(args.projectRoot);
    return { ...inspection, endpoint: await endpointStatus(inspection.project, inspection, connection) };
  }
  if (action === "clear_stale_lock") return clearStaleLifecycleLock(args.projectRoot);
  if (!["start", "stop", "restart"].includes(action)) {
    throw new Error(`Unknown Cocos Creator lifecycle action '${action}'.`);
  }
  return withProjectLock(args.projectRoot, async (lockedProject) => {
    if (action === "start") return startEditor(args, connection);
    if (action === "stop") return stopEditor(args, connection);
    return restartEditor(args, connection, lockedProject);
  });
}

module.exports = {
  MINIMUM_LIFECYCLE_EXTENSION_VERSION,
  clearStaleLifecycleLock,
  creatorExecutable,
  evaluateEndpointIdentity,
  inspectEditorInstances,
  isElectronChildCommandLine,
  listCocosProcesses,
  manageEditorLifecycle,
  pathIdentity,
  processStartedAtMs,
  projectPathFromCommandLine,
  restartEditor,
  sameProcessInstance,
  samePathIdentity,
  splitCommandLine,
  validateProjectRoot,
  withProjectLock,
  endpointStatus,
};
