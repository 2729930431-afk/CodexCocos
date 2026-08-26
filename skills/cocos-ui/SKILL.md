---
name: cocos-ui
description: Create or edit Cocos Creator Canvas UI, layouts, controls, menus, HUDs, and UI visuals through the CodexCocos MCP workflow.
---

# Cocos UI

When changing an existing UI scene, prefab, material, texture, or script, modify it in place. Unless the user explicitly requests one, do not create backup assets, duplicate safety copies, timestamped files, or incremented-version alternatives. Keep transient validation artifacts outside project assets and remove them afterward.

Use the core `codex-cocos` skill for connection diagnostics, live tool discovery, write authorization, and final validation.

## Authoring policy

Create UI as static, serialized editor content by default. Unless the user explicitly requests dynamic, runtime-generated, or procedural UI, create the fixed UI hierarchy through the editor MCP so it is visible in the Cocos Scene editor without entering Preview.

- Create and configure nodes plus `UITransform`, `Sprite`, `Label`, `Button`, layout, widget, mask, and related UI components in the active scene or a prefab.
- Serialize visual assets, dimensions, anchors, positions, sibling order, and fixed content in the hierarchy.
- Use scripts for interaction and changing state, not for constructing fixed UI in `onLoad` or `start` with `new Node`, `addComponent`, runtime `resources.load`, or procedural `Graphics` drawing.

Dynamic UI is appropriate only when the user explicitly asks for it or the content inherently depends on runtime data, an unbounded or changing item count, pooling, or procedural generation. Even then, keep the stable container and reusable visual structure serialized in the scene or a prefab, and instantiate only the changing content.

## Workflow

1. Inspect the current Canvas, hierarchy, UI components, and existing assets before creating or replacing anything.
2. Author fixed UI through the live editor tools. Preserve existing content and use the intended hierarchy and sibling order.
3. If the UI is reusable as a prefab, also apply the `cocos-prefab` skill.
4. Save the owning scene or prefab.
5. Verify the UI hierarchy, component properties, editor visibility, and scene dirty state, then run the core post-change validation.
