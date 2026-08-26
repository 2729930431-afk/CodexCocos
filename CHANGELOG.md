# Changelog

## 0.3.0 - 2026-08-26

- Added fail-closed Cocos Creator lifecycle inspection, start, stop, and restart for one physical project.
- Bound lifecycle endpoints to project identity, Creator PID/creation time, extension instance ID, and TCP listener ownership.
- Added per-project operation locks, exact process-tree tracking, dirty-state `prepare_quit`, force confirmation snapshots, and verified port release.
- Added direct Scene editor capture/navigation and extension reload verification that requires a new server instance in the same Creator process.
- Serialized install, update, rollback, reload, and process lifecycle mutations with one physical-project lock; orphaned MCP listeners now make stop fail closed.
- Added Windows and Ubuntu CI coverage.
