# CodexCocos

CodexCocos connects Codex to Cocos Creator 3.8.6+ through a small, always
available Codex-side MCP adapter and the Cocos-side MCP extension.

## Architecture

```text
Codex -> codex-cocos stdio adapter -> http://127.0.0.1:3000/mcp -> Cocos Creator
```

The adapter remains available when Cocos is closed, so it can diagnose the
installation and explain how to restore the connection. Live Cocos operations
are discovered from the running editor and invoked through a guarded dynamic
tool.

## Main tools

- `codex_cocos_doctor`: inspect Creator, the extension, source checkout, and endpoint.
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
- `cocos-ui`: serialized UI authoring; fixed UI stays editor-visible unless dynamic UI is explicitly requested or inherently required.
- `cocos-scene`: scene lifecycle, non-UI hierarchy authoring, components, saving, and dirty-state checks.
- `cocos-prefab`: prefab creation, editing, instantiation, and custom component validation.

## Updates and releases

`codex_cocos_doctor` performs an update check automatically and caches the result for six hours in the running adapter. Explicit checks can bypass that cache. Extension updates use versioned GitHub Release assets and require a SHA-256 digest before extraction. Existing copied extensions are retained under `<project>/.codex-cocos/backups/` for explicit rollback.

Updating the running Codex plugin itself is intentionally check-only: reinstall the newer plugin package and start a new Codex task. Updating the Cocos extension requires an extension reload or Creator restart before the new code is active.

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
