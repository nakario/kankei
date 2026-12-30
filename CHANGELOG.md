# Changelog

## 0.3.0 · Kankei

- Named the tool suite **Kankei** (`kankei` CLI, `.kankei/` linkbase, `kankei.config.json`, `schema/kankei.schema.json`) under the **MIT License**.
- Added two-layer Git-native storage: canonical sorted `.kankei/links.json` (plus optional sharded `.kankei/links/*.json`) committed in Git and gitignored `.kankei/index.json` & `.kankei/parse-cache.json` cache, with transparent auto-sync on curation and non-mutating fresh-clone CI drift checks.
- Extended the `0.3` graph schema with `owner: "agent"` and PR-reviewable `note` and `reviewedBy` metadata.
- Added zero-dependency standard MCP stdio server (`kankei mcp`) with 10 tools and bundled AI agent skill (`skills/kankei/SKILL.md`).
- Added composite GitHub Action (`action.yml`, `scripts/action.mjs`) with automatic PR drift comment upserts, standalone release tarball download, and configurable Warn/Fail mode (`fail-on-drift`).
- Added `kankei init`, `kankei sync`, `kankei check --format markdown`, line-range (`::L10-L20`) & heading (`::#slug`) locators, expanded JS/TS/Python/Go/Rust adapters, and test `verifies` auto-links.

## 0.2.0 · Initial Review Build

- Implemented UTF-8 standoff exchange format and JSON Schema, revision verification, bidirectional lookup, and separated location vs. meaning review queue.
- Added 6-language syntax parsing, Markdown and text extraction, PNG rect regions, whole-file anchors, and service-configured HTTP matching.
- Built CLI, stdio JSON-RPC, read-only LSP bridge & external LSP capture, VS Code extension, Python stdlib SQLite projector, and optional local Ollama relocation candidates.

## 0.1 · Early Concept

- Initial design notes and test vectors archived under `docs/history/`.
