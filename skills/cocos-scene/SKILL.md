---
name: cocos-scene
description: Create, inspect, or edit Cocos Creator scenes, non-UI node hierarchies, transforms, components, and scene lifecycle through CodexCocos MCP.
---

# Cocos Scene

Use the core `codex-cocos` skill for connection diagnostics, live tool discovery, write authorization, and final validation.

This skill owns scene selection, scene creation and opening, non-UI hierarchy authoring, node transforms, ordinary scene components, and scene save or dirty-state handling. Use `cocos-ui` when the requested content is Canvas UI, and use `cocos-prefab` when the work changes prefab assets or instances.

## Workflow

1. Inspect the active scene, target hierarchy, and existing nodes before making changes.
2. Use the exact live scene and node tools returned by discovery; do not edit an open `.scene` file directly.
3. Preserve existing nodes unless the user explicitly asks to replace or remove them.
4. Configure hierarchy, transforms, activation state, components, and references in serialized editor state.
5. Save the scene and confirm its dirty state is false.
6. Reinspect the changed hierarchy and run the core post-change validation.
