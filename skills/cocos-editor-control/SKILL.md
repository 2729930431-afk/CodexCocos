---
name: cocos-editor-control
description: Capture, inspect, focus, and navigate the live Cocos Creator Scene editor viewport through CodexCocos, including direct screenshots, Gizmo/view settings, node framing, camera look, and WASD/QE fly-through paths without computer control.
---

# Cocos Editor Control

Use the core `codex-cocos` skill for connection diagnostics, live tool discovery, write authorization, extension reload, and final validation. Use `cocos-scene` as well when the task changes scene nodes or serialized components; this skill owns editor viewport state and visual inspection.

## Direct viewport workflow

Use `codex_cocos_scene_view` instead of computer-control screenshots or keyboard simulation whenever the tool is available.

1. Use `action:"capture"` to read the detected Scene panel as native MCP image content.
2. Use `action:"focus"` with node UUIDs when the target is known.
3. Use `action:"look"` for relative camera rotation and `action:"walk"` for W/A/S/D/Q/E fly-camera movement.
4. Use `action:"sequence"` for an ordered path. Keep `captureAfter:true` to complete movement, redraw, and visual inspection in one call.
5. For iterative checks, prefer JPEG with `maxWidth:1600`; use PNG only for lossless pixel comparison.
6. If automatic Scene-panel detection falls back to the full Creator window, provide an explicit `crop` rectangle for the current editor layout.

`capture` is read-only. Focus, look, walk, and sequence change only editor viewport state but require `allowWrite:true`. They must not dirty or save the scene. Check scene dirty state after a new navigation workflow or after extension changes; if viewport movement dirties the scene, stop and report it.

Use existing Scene View tools for Gizmo mode, pivot, coordinate system, grid, 2D/3D mode, icon size, node framing, and view reset. Run live tool discovery before calling upstream tools directly; do not guess prefixed tool names.

## File mutation policy

When changing an existing file or asset, modify it in place unless the user explicitly requests a backup, duplicate, version copy, or alternate deliverable.

- Do not create `.bak`, `_backup`, `_copy`, timestamped copies, incremented-version safety files, or parallel materials/scenes merely as a precaution.
- Do not use an update path that automatically retains backups unless the user explicitly authorizes that behavior.
- Newly requested deliverables are allowed. Task-owned transient data must stay outside project assets when possible and be removed after validation.
- If safe in-place modification is impossible, stop and explain the blocker instead of silently producing a backup file.
