---
name: cocos-prefab
description: Create, edit, instantiate, or validate Cocos Creator prefabs and their custom components through the CodexCocos MCP workflow.
---

# Cocos Prefab

When changing an existing prefab or related asset, modify it in place. Unless the user explicitly requests one, do not create backup prefabs, duplicate safety copies, timestamped files, or incremented-version alternatives. Keep transient validation artifacts outside project assets and remove them afterward.

Use the core `codex-cocos` skill for connection diagnostics, live tool discovery, write authorization, and final validation. Use `cocos-ui` as well when the prefab contains authored UI.

## Workflow

1. Inspect the target prefab asset, existing scene instances, scripts, and component registrations before creating or replacing anything.
2. Create or edit the prefab through live editor tools rather than hand-editing serialized prefab JSON.
3. Preserve node hierarchy, component properties, asset references, overrides, and custom script bindings.
4. Refresh `db://assets` after changes that can trigger asset import or script compilation, then wait for Creator readiness and log stability.
5. Instantiate the prefab at least once in a controlled scene location and inspect the resulting hierarchy and components.
6. Confirm every custom script component resolves to a valid registered CID. JSON syntax alone is not sufficient prefab validation.
7. Save the owning prefab or scene, confirm the scene is not dirty, and run the core post-change validation.
