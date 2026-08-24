"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const EXTENSION_NAME = "cocos-mcp-server";

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function findCocosEditors() {
  const profilePath = path.join(os.homedir(), ".Cocos", "profiles", "editor.json");
  if (!fs.existsSync(profilePath)) return [];
  const profile = readJson(profilePath);
  const groups = profile.editor && typeof profile.editor === "object" ? Object.values(profile.editor) : [];
  return groups.flat().filter(Boolean).map((entry) => ({
    version: entry.version,
    executable: entry.file,
    exists: Boolean(entry.file && fs.existsSync(entry.file)),
  }));
}

function extensionRoot(projectRoot) {
  if (!projectRoot) {
    throw new Error("projectRoot is required. Cocos Creator 3.8 extensions are installed per project.");
  }
  return path.join(path.resolve(projectRoot), "extensions");
}

function extensionPath(projectRoot) {
  return path.join(extensionRoot(projectRoot), EXTENSION_NAME);
}

function validateSource(sourcePath) {
  if (!sourcePath) throw new Error("sourcePath is required.");
  const resolved = path.resolve(sourcePath);
  const packagePath = path.join(resolved, "package.json");
  if (!fs.existsSync(packagePath)) throw new Error(`Cocos MCP package.json not found: ${packagePath}`);
  const pkg = readJson(packagePath);
  if (pkg.name !== EXTENSION_NAME) {
    throw new Error(`Expected package name '${EXTENSION_NAME}', found '${pkg.name || "<missing>"}'.`);
  }
  if (path.basename(resolved) !== EXTENSION_NAME) {
    throw new Error(`Cocos extension source directory must be named '${EXTENSION_NAME}', found '${path.basename(resolved)}'.`);
  }
  return { sourcePath: resolved, packagePath, packageVersion: pkg.version, editorRequirement: pkg.editor };
}

function inspectExtension(projectRoot) {
  const target = extensionPath(projectRoot);
  if (!fs.existsSync(target)) return { extensionPath: target, exists: false };
  let realPath = target;
  try { realPath = fs.realpathSync(target); } catch {}
  let packageVersion;
  try { packageVersion = readJson(path.join(target, "package.json")).version; } catch {}
  return {
    extensionPath: target,
    exists: true,
    realPath,
    linked: path.resolve(realPath).toLowerCase() !== path.resolve(target).toLowerCase(),
    packageVersion,
    dependenciesInstalled: fs.existsSync(path.join(target, "node_modules")),
  };
}

function findSource(options = {}) {
  const candidates = [options.sourcePath, process.env.CODEX_COCOS_MCP_REPO];
  if (options.projectRoot) {
    const installed = inspectExtension(options.projectRoot);
    if (installed.exists) candidates.push(installed.realPath);
  }
  candidates.push(path.join(os.homedir(), EXTENSION_NAME));
  for (const candidate of candidates.filter(Boolean)) {
    try { return validateSource(candidate); } catch {}
  }
  return null;
}

function installDependencies(sourcePath) {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmCommand, ["install"], { cwd: sourcePath, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`npm install failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return { command: `${npmCommand} install`, stdout: result.stdout.trim() };
}

function installExtension(options = {}) {
  const source = validateSource(options.sourcePath);
  const target = extensionPath(options.projectRoot);
  const existing = inspectExtension(options.projectRoot);
  if (existing.exists) {
    if (path.resolve(existing.realPath).toLowerCase() === source.sourcePath.toLowerCase()) {
      return { changed: false, message: "Extension already points to this source.", ...existing, source };
    }
    throw new Error(`Extension target already exists and points elsewhere: ${target}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Creator 3.8.8 can fail to stat Windows junctions while scanning project
  // extensions. Prefer a physical copy on Windows; callers may still opt in to
  // junction/symlink mode explicitly.
  const mode = options.mode || (process.platform === "win32" ? "copy" : "symlink");
  if (mode === "copy") {
    fs.cpSync(source.sourcePath, target, { recursive: true, filter: (entry) => path.basename(entry) !== ".git" });
  } else if (mode === "junction" || mode === "symlink") {
    fs.symlinkSync(source.sourcePath, target, mode === "junction" ? "junction" : "dir");
  } else {
    throw new Error(`Unsupported installation mode: ${mode}`);
  }
  const dependencies = options.installDependencies ? installDependencies(source.sourcePath) : null;
  return { changed: true, mode, source, dependencies, ...inspectExtension(options.projectRoot) };
}

function backupRoot(projectRoot) {
  return path.join(path.resolve(projectRoot), ".codex-cocos", "backups");
}

function listExtensionBackups(projectRoot) {
  const root = backupRoot(projectRoot);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${EXTENSION_NAME}-`))
    .map((entry) => {
      const backupPath = path.join(root, entry.name);
      let packageVersion;
      try { packageVersion = readJson(path.join(backupPath, "package.json")).version; } catch {}
      return { backupPath, name: entry.name, packageVersion, modifiedAt: fs.statSync(backupPath).mtime.toISOString() };
    })
    .sort((left, right) => right.name.localeCompare(left.name));
}

function replaceExtension(options = {}) {
  const source = validateSource(options.sourcePath);
  const target = extensionPath(options.projectRoot);
  const existing = inspectExtension(options.projectRoot);
  if (existing.exists && existing.linked) throw new Error("Cannot replace a linked extension. Update its source checkout or reinstall it in copy mode first.");
  const staging = path.join(extensionRoot(options.projectRoot), `.${EXTENSION_NAME}-update-${process.pid}-${Date.now()}`);
  const backup = path.join(backupRoot(options.projectRoot), `${EXTENSION_NAME}-${new Date().toISOString().replace(/[:.]/g, "-")}-v${existing.packageVersion || "unknown"}`);
  fs.mkdirSync(path.dirname(staging), { recursive: true });
  fs.cpSync(source.sourcePath, staging, { recursive: true, filter: (entry) => path.basename(entry) !== ".git" });
  const stagedPackage = readJson(path.join(staging, "package.json"));
  if (stagedPackage.name !== EXTENSION_NAME) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`Staged update package must be '${EXTENSION_NAME}'.`);
  }
  let backedUp = false;
  try {
    if (existing.exists) {
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.renameSync(target, backup);
      backedUp = true;
    }
    fs.renameSync(staging, target);
    return { changed: true, previousVersion: existing.packageVersion || null, backupPath: backedUp ? backup : null, ...inspectExtension(options.projectRoot) };
  } catch (error) {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
    if (backedUp && !fs.existsSync(target) && fs.existsSync(backup)) fs.renameSync(backup, target);
    throw error;
  }
}

function rollbackExtension(options = {}) {
  const backups = listExtensionBackups(options.projectRoot);
  const selected = options.backupPath
    ? backups.find((item) => path.resolve(item.backupPath).toLowerCase() === path.resolve(options.backupPath).toLowerCase())
    : backups[0];
  if (!selected) throw new Error("No Cocos MCP extension backup is available for rollback.");
  const target = extensionPath(options.projectRoot);
  const existing = inspectExtension(options.projectRoot);
  if (existing.exists && existing.linked) throw new Error("Cannot roll back over a linked extension.");
  const displaced = existing.exists
    ? path.join(backupRoot(options.projectRoot), `${EXTENSION_NAME}-${new Date().toISOString().replace(/[:.]/g, "-")}-rollback-v${existing.packageVersion || "unknown"}`)
    : null;
  try {
    if (existing.exists) fs.renameSync(target, displaced);
    fs.renameSync(selected.backupPath, target);
    return { changed: true, rolledBackFrom: existing.packageVersion || null, displacedBackupPath: displaced, ...inspectExtension(options.projectRoot) };
  } catch (error) {
    if (!fs.existsSync(target) && displaced && fs.existsSync(displaced)) fs.renameSync(displaced, target);
    throw error;
  }
}

module.exports = {
  EXTENSION_NAME,
  extensionPath,
  extensionRoot,
  findCocosEditors,
  findSource,
  inspectExtension,
  installExtension,
  listExtensionBackups,
  replaceExtension,
  rollbackExtension,
  validateSource,
};
