# CodexCocos / ClaudeCode Cocos

CodexCocos connects Codex and Claude Code to Cocos Creator 3.8.6+ through a
small, always-available MCP adapter and the Cocos-side MCP extension. Codex keeps
the **Codex Cocos** identity; Claude Code loads the same core as
**ClaudeCode Cocos**.

## Architecture

```text
Codex or Claude Code -> codex-cocos stdio adapter -> http://127.0.0.1:3000/mcp -> Cocos Creator
```

The adapter remains available when Cocos is closed, so it can diagnose the
installation, detect duplicate instances of the same physical project, and
start or recover the editor. Live Cocos operations
are discovered from the running editor and invoked through a guarded dynamic
tool.

## Main tools

- `codex_cocos_doctor`: inspect Creator, the extension, source checkout, and endpoint.
- `codex_cocos_editor_lifecycle`: inspect, start, safely stop, or restart one physical project; resolves drive aliases and protects dirty scenes.
- `codex_cocos_check_updates`: check GitHub Releases for newer CodexCocos and CocosMCP packages.
- `codex_cocos_install_extension`: install the Cocos extension into one project.
- `codex_cocos_update_extension`: download a SHA-256-verified CocosMCP release, back up the current copied extension, and replace it.
- `codex_cocos_rollback_extension`: restore the newest retained extension backup.
- `codex_cocos_tools`: return the live Cocos tool schemas.
- `codex_cocos_call`: invoke one live tool; mutations require `allowWrite: true`.
- `codex_cocos_validate`: check health, tool discovery, editor status, and recent errors.
- `codex_cocos_validate_after_changes`: refresh assets, wait for Creator to become idle, and fail on newly logged errors.

## Skills

- `codex-cocos`: connection diagnostics, live tool discovery, guarded calls, and shared validation.
- `cocos-editor-control`: direct Scene-panel capture, focus, look, and WASD/QE viewport navigation.
- `cocos-ui`: serialized UI authoring; fixed UI stays editor-visible unless dynamic UI is explicitly requested or inherently required.
- `cocos-scene`: scene lifecycle, non-UI hierarchy authoring, components, saving, and dirty-state checks.
- `cocos-prefab`: prefab creation, editing, instantiation, and custom component validation.

Claude Code exposes `claude-code-cocos` as its core skill and keeps the four focused skill names.
The backend `codex_cocos_*` MCP names remain stable so both clients share one tested implementation.

## Claude Code

The repository includes `.claude-plugin/plugin.json` and Claude-specific skill entry points under
`platforms/claude/skills`. During development, load it with:

```powershell
claude --plugin-dir C:\Users\XT194\plugins\codex-cocos
```

For a persistent local install, link or copy the repository to
`%USERPROFILE%\.claude\skills\claude-code-cocos`, then start a new Claude Code session.

## Updates and releases

`codex_cocos_doctor` performs an update check automatically and caches the result for six hours in the running adapter. Explicit checks can bypass that cache. Extension updates use versioned GitHub Release assets and require a SHA-256 digest before extraction. Existing copied extensions are retained under `<project>/.codex-cocos/backups/` for explicit rollback.

Updating the running Codex plugin itself is intentionally check-only: reinstall the newer plugin package and start a new Codex task. Updating the Cocos extension requires an extension reload or Creator restart before the new code is active.

Extension install, update, rollback, reload, and Creator process lifecycle changes share one cross-process lock per physical project. Reload succeeds only when the endpoint is still bound to the same Creator PID and process creation time but reports a new server `instanceId`; a disconnect or build timestamp change alone is not accepted as proof.

## Editor lifecycle safety

`codex_cocos_editor_lifecycle` compares the real project directory and its file
identity, so a SUBST drive, junction, or symlink cannot disguise a duplicate
instance. It requires the identity and `prepare_quit` contract in CocosMCP
1.7.0 or newer; older endpoints fail closed. `inspect` is read-only. `stop` and
`restart` require `allowWrite:true`, refuse an unverified endpoint or dirty
scene by default, and wait for the exact PID/CreationDate process tree and TCP
listener to exit. Use `saveBeforeStop:true` to preserve scene changes.
`force:true` is reserved for an intentionally confirmed stuck or duplicate
instance, and requires copying the exact `pid` + `startedAt` pairs from a fresh
inspect result into `expectedInstances`.

Starts write a small ownership record under the user's Codex state directory,
outside the Cocos project. An optional `retentionReason` documents why an
automation-owned editor is intentionally left running. A crashed adapter never
silently reclaims its lock during another operation; inspect it first, then use
`clear_stale_lock` with `allowWrite:true` only when the reported owner PID is no
longer alive.

## Local development

The recommended setup keeps one Cocos-side checkout in a directory named
`cocos-mcp-server` and installs it at `<project>/extensions/cocos-mcp-server`.
Windows defaults to a physical copy because Creator 3.8.8 may fail to scan
directory junctions. Other platforms default to a directory symlink.

The Cocos-side code currently comes from
<https://github.com/DaxianLee/cocos-mcp-server>. Its README contains
non-commercial and no-resale terms; those terms are separate from this
Codex-side plugin's MIT license.

Run `npm test` and validate the plugin manifest before reinstalling it into
Codex. Start a new Codex task after installation so the new skill and MCP tools
are loaded.
