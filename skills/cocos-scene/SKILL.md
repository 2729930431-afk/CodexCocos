---
name: cocos-scene
description: Create, inspect, or edit Cocos Creator scenes, non-UI node hierarchies, transforms, components, and scene lifecycle through CodexCocos MCP.
---

# Cocos Scene

Use the core `codex-cocos` skill for connection diagnostics, live tool discovery, write authorization, and final validation.

This skill owns scene selection, scene creation and opening, non-UI hierarchy authoring, node transforms, ordinary scene components, and scene save or dirty-state handling. Use `cocos-ui` when the requested content is Canvas UI, and use `cocos-prefab` when the work changes prefab assets or instances.

When changing an existing scene or asset, modify it in place. Unless the user explicitly requests one, do not create backup scenes, duplicate assets, timestamped copies, or incremented-version safety files. Keep transient validation artifacts outside project assets and remove them afterward.

## Workflow

1. Inspect the active scene, target hierarchy, and existing nodes before making changes.
2. Use the exact live scene and node tools returned by discovery; do not edit an open `.scene` file directly.
3. Preserve existing nodes unless the user explicitly asks to replace or remove them.
4. Configure hierarchy, transforms, activation state, components, and references in serialized editor state.
5. Save the scene and confirm its dirty state is false.
6. Reinspect the changed hierarchy and run the core post-change validation.

## Viewport inspection loop

For visual scene work, use the `cocos-editor-control` skill and `codex_cocos_scene_view` instead of computer control:

1. Capture the current Scene viewport.
2. Focus target nodes when UUIDs are known.
3. Use `walk`, `look`, or a multi-step `sequence` to move through the scene.
4. Keep `captureAfter:true` so navigation and visual verification complete in one tool call.
5. Treat viewport navigation as editor-state mutation only; it must not mark the scene dirty. If it does, stop and report the unexpected behavior.
