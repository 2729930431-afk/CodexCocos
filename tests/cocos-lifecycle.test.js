"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  clearStaleLifecycleLock,
  creatorExecutable,
  evaluateEndpointIdentity,
  inspectEditorInstances,
  pathIdentity,
  projectPathFromCommandLine,
  restartEditor,
  samePathIdentity,
  splitCommandLine,
  validateProjectRoot,
  withProjectLock,
} = require("../scripts/lib/cocos-lifecycle");

function makeProject(t, name = "Cocos Project") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-lifecycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name,
    creator: { version: "3.8.8" },
  }));
  return root;
}

test("parses quoted Creator project paths and ignores Electron child processes", () => {
  const command = '"C:\\Program Files\\CocosCreator.exe" --project "D:\\Projects\\Project With Spaces" --can-show-upgrade-dialog false';
  assert.deepEqual(splitCommandLine(command).slice(0, 3), [
    "C:\\Program Files\\CocosCreator.exe",
    "--project",
    "D:\\Projects\\Project With Spaces",
  ]);
  assert.equal(projectPathFromCommandLine(command), "D:\\Projects\\Project With Spaces");
  assert.equal(projectPathFromCommandLine('C:\\CocosCreator.exe --project=D:\\Game --type=renderer'), null);
  assert.equal(projectPathFromCommandLine('C:\\CocosCreator.exe --project-path="D:\\Game"'), "D:\\Game");
});

test("matches one physical project despite normalized path spelling", (t) => {
  const root = makeProject(t);
  const alias = path.join(root, "folder", "..");
  fs.mkdirSync(path.join(root, "folder"));
  const target = pathIdentity(root);
  assert.equal(samePathIdentity(target, pathIdentity(alias)), true);

  const inspected = inspectEditorInstances(alias, {
    processes: [
      { pid: 101, parentPid: 1, executable: "CocosCreator.exe", commandLine: `CocosCreator.exe --project "${root}"`, startedAt: "now" },
      { pid: 102, parentPid: 101, executable: "CocosCreator.exe", commandLine: `CocosCreator.exe --type=renderer --project "${root}"`, startedAt: "now" },
    ],
  });
  assert.equal(inspected.instanceCount, 1);
  assert.equal(inspected.duplicateInstances, false);
  assert.equal(inspected.instances[0].pid, 101);
  assert.equal(inspected.instances[0].matchesTarget, true);
});

test("requires a declared Creator version and validates the selected editor archive", (t) => {
  const root = makeProject(t, "Lifecycle Test");
  const project = validateProjectRoot(root);
  assert.equal(project.creatorVersion, "3.8.8");
  assert.equal(project.projectName, "Lifecycle Test");

  const editorRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cocos-editor-"));
  t.after(() => fs.rmSync(editorRoot, { recursive: true, force: true }));
  const executable = path.join(editorRoot, process.platform === "win32" ? "CocosCreator.exe" : "CocosCreator");
  const archive = path.join(editorRoot, "resources", "app.asar");
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(executable, "test");
  fs.writeFileSync(archive, "test");

  const selected = creatorExecutable(project, undefined, [{ version: "3.8.8", executable, exists: true }]);
  assert.equal(selected.executable, path.resolve(executable));
  assert.equal(selected.appArchive, archive);
  assert.throws(
    () => creatorExecutable(project, undefined, [{ version: "3.7.4", executable, exists: true }]),
    /requires Cocos Creator 3\.8\.8/u,
  );
  assert.throws(
    () => creatorExecutable(project, executable, []),
    /not registered in the Cocos Dashboard editor profile/u,
  );
});

test("fails closed for unattributed Creator main processes", (t) => {
  const root = makeProject(t);
  const inspected = inspectEditorInstances(root, {
    processes: [
      { pid: 201, parentPid: 1, executable: "CocosCreator.exe", commandLine: "", startedAt: "/Date(1000)/" },
      { pid: 202, parentPid: 201, executable: "CocosCreator.exe", commandLine: "CocosCreator.exe --type=renderer", startedAt: "/Date(1001)/" },
    ],
  });
  assert.equal(inspected.instanceCount, 0);
  assert.equal(inspected.unknownMainProcesses.length, 1);
  assert.equal(inspected.unknownMainProcesses[0].pid, 201);
});

test("endpoint identity requires project, PID, process time, instance ID, capability, and listener", (t) => {
  const root = makeProject(t);
  const project = validateProjectRoot(root);
  const inspection = inspectEditorInstances(root, {
    processes: [{
      pid: 301,
      parentPid: 1,
      executable: path.join(root, "CocosCreator.exe"),
      commandLine: `CocosCreator.exe --project "${root}"`,
      startedAt: "/Date(1700000000000)/",
    }],
  });

  assert.equal(evaluateEndpointIdentity(project, inspection, { status: "ok" }, [301]).matchesTarget, false);
  const health = {
    status: "ok",
    projectRoot: root,
    serverPid: 301,
    processStartedAtMs: 1700000001000,
    instanceId: "12345678-1234-1234-1234-123456789abc",
    capabilities: { lifecycleIdentity: 1 },
  };
  assert.equal(evaluateEndpointIdentity(project, inspection, health, [301]).matchesTarget, true);
  assert.equal(evaluateEndpointIdentity(project, inspection, health, [999]).matchesTarget, false);
  assert.equal(evaluateEndpointIdentity(project, inspection, { ...health, processStartedAtMs: 1700000020000 }, [301]).matchesTarget, false);
});

test("stale lifecycle lock recovery is explicit and scoped to one physical project", (t) => {
  const root = makeProject(t);
  const inspected = inspectEditorInstances(root, { processes: [] });
  const lockPath = inspected.lifecycleLock.filePath;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(lockPath, JSON.stringify({ token: "stale", pid: 2147483647, projectRoot: root }));
  t.after(() => fs.rmSync(lockPath, { force: true }));

  const cleared = clearStaleLifecycleLock(root);
  assert.equal(cleared.success, true);
  assert.equal(cleared.changed, true);
  assert.equal(fs.existsSync(lockPath), false);
});

test("serializes lifecycle and extension mutations across adapter requests", async (t) => {
  const root = makeProject(t);
  let releaseFirst;
  let entered = false;
  const first = withProjectLock(root, async () => {
    entered = true;
    await new Promise((resolve) => { releaseFirst = resolve; });
    return "first";
  });
  while (!entered) await new Promise((resolve) => setTimeout(resolve, 5));

  await assert.rejects(
    withProjectLock(root, async () => "second"),
    /lifecycle operation is active/u,
  );
  releaseFirst();
  assert.equal(await first, "first");
  assert.equal(await withProjectLock(root, async () => "third"), "third");
});

test("restart validates its Creator executable before stopping the current editor", async (t) => {
  const root = makeProject(t);
  const project = validateProjectRoot(root);
  let stopCalls = 0;
  await assert.rejects(
    restartEditor({ projectRoot: root, creatorPath: "missing" }, {}, project, {
      creatorExecutable() { throw new Error("invalid Creator executable"); },
      async stopEditor() { stopCalls += 1; return { success: true }; },
      async startEditor() { throw new Error("must not start"); },
    }),
    /invalid Creator executable/u,
  );
  assert.equal(stopCalls, 0);

  const calls = [];
  const result = await restartEditor({ projectRoot: root }, {}, project, {
    creatorExecutable() { calls.push("preflight"); return { executable: "verified" }; },
    async stopEditor() { calls.push("stop"); return { success: true }; },
    async startEditor(_args, _connection, creator) {
      calls.push(`start:${creator.executable}`);
      return { success: true };
    },
  });
  assert.equal(result.success, true);
  assert.deepEqual(calls, ["preflight", "stop", "start:verified"]);
});
