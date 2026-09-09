---
name: claude-code-cocos
description: Control, inspect, install, or troubleshoot Cocos Creator 3.8.6+ from Claude Code through the guarded CodexCocos MCP adapter and cocos-mcp-server editor extension.
---

# ClaudeCode Cocos

Read and follow the complete shared workflow in
[`../../../../skills/codex-cocos/SKILL.md`](../../../../skills/codex-cocos/SKILL.md). The shared MCP
implementation retains its `codex_cocos_*` tool names for compatibility; those are the correct tool
names in Claude Code as well.

When the shared workflow says `codex-cocos`, interpret it as this `claude-code-cocos` skill. The
shared `cocos-ui`, `cocos-scene`, `cocos-prefab`, and `cocos-editor-control` skills are loaded from
the repository's `skills` directory. Keep all write guards, lifecycle identity checks, in-place file
policy, live tool discovery, and post-change validation requirements unchanged.
