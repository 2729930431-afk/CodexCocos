---
name: codex-cocos
description: Control, inspect, install, or troubleshoot Cocos Creator 3.8.6+ through the CodexCocos MCP adapter and the cocos-mcp-server editor extension.
---

# Codex Cocos

CodexCocos keeps a Codex-side MCP adapter available even when Cocos Creator is closed. The adapter discovers and calls tools exposed by the Cocos-side extension over loopback HTTP.

## First steps

1. Run `codex_cocos_doctor` with the active Cocos Creator `projectRoot`. It checks GitHub Releases automatically unless `checkUpdates:false` is passed.
2. If the extension is absent and the user intends to install it, call `codex_cocos_install_extension` with the `cocos-mcp-server` checkout, `projectRoot`, and `allowWrite:true`.
3. Ask the user to open a Cocos Creator project and enable the extension if the endpoint remains unavailable.
4. Run `codex_cocos_tools` before using `codex_cocos_call`; use the exact live tool name and schema.

## Updates

Use `codex_cocos_check_updates` for an explicit refresh of the CodexCocos and CocosMCP release status. Update checks are read-only and cached in the adapter process for six hours unless `force:true` is used.

`codex_cocos_update_extension` downloads the latest `cocos-mcp-server.tgz` GitHub Release asset, requires a valid SHA-256 digest, keeps the existing copied extension as a project-local backup, and requires `allowWrite:true`. Do not use it on a linked extension; update the linked source checkout instead.

After an extension update, reload the extension or restart Cocos Creator before validation. If the new extension fails, call `codex_cocos_rollback_extension` with `allowWrite:true`, reload Creator again, and validate. A CodexCocos plugin update cannot replace the adapter that is already running; reinstall the plugin and start a new Codex task.

Creator 3.8 projects should use a project extension at `<projectRoot>/extensions/cocos-mcp-server`. Keep one shared source checkout and create a project-level directory link for each project. The source directory itself must be named exactly `cocos-mcp-server`; do not rely on the legacy global extension directory.

## Calls and write boundary

Pass Cocos tool arguments as an object under `arguments`. The upstream server currently prefixes tool names with their category, so names can look like `node_node_query` or `scene_scene_management`; never guess them when live discovery is available.

Clearly read-only actions such as `get_*`, `list`, `find`, `query`, `read`, `search`, `inspect`, and `validate` may run directly. Mutating or ambiguous actions require `allowWrite:true`. Treat that flag as consent for the current call only.

Prefer the editor MCP over direct edits to scene, prefab, and serialized asset files, especially when they are open in Cocos Creator.

## Domain skills

Use the focused skill that owns the requested content while keeping this skill's connection, discovery, write-boundary, and validation rules:

- Use `cocos-ui` for Canvas UI, layout, controls, HUDs, menus, and UI visual authoring.
- Use `cocos-scene` for scenes, non-UI node hierarchies, scene components, and scene lifecycle.
- Use `cocos-prefab` for prefab creation, editing, instantiation, and prefab integrity checks.

When a task crosses boundaries, use each relevant skill. For example, a reusable UI prefab requires both `cocos-ui` and `cocos-prefab`.

## Validation

After scene, asset, script, prefab, component, or project-setting changes, run `codex_cocos_validate`. It checks endpoint health, live discovery, editor status, and recent error logs. A failed or skipped live check is not a clean editor validation; report it explicitly.

After changes that can trigger asset import or script compilation, prefer `codex_cocos_validate_after_changes` with `allowWrite:true`. It clears the Console by default, refreshes `db://assets`, waits for scene/builder/asset-db readiness and log stability, then fails on new errors from the real project log.

If a connection drops after extension changes, ensure dependencies are installed in the `cocos-mcp-server` checkout, rebuild with `npm run build`, reload the extension in Cocos, and retry once after the editor finishes loading.
