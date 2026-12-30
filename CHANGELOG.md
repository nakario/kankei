# Changelog

## 0.4.0 · Multi-Agent Automation, Fast-Path Scale & VS Code v0.3 UX

- Added `kankei install` / `kankei uninstall` one-command setup for Claude Code, Codex CLI, Cursor, Gemini CLI, Antigravity, and optional Git `pre-commit` hooks (global default, `--scope local`, `--hook stop|post-tool|both|none`, `--print-config`, idempotent & sibling-preserving).
- Added `kankei hook` lifecycle drift checker supporting Stop/AfterAgent and PostToolUse/AfterTool/afterFileEdit JSON contracts across all 5 coding agents with infinite-loop guards and silent exit outside Kankei repos.
- Added linked-files fast-path reconciliation (`kankei check --fast`, `kankei hook`, MCP `check_drift({ fast: true })`) delivering sub-5 ms in-process checks on 5,000-file repos, warm-index `mtime+size` verification (`unchangedSince`), and configurable monorepo `limits` in `kankei.config.json`.
- Added `kankei doctor` diagnostics for workspace health, `.gitignore` safety, all 5 agent setups, and unlinked high-signal docs/tests.
- Added multi-agent native plugin bundle (`plugin/`, `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `plugin/gemini-extension.json`) and interactive `kankei-bootstrap` onboarding skill.
- Polished VS Code extension for Kankei v0.3: fixed `owner: "agent"` link unlink/review support, surfaced `owner`, `reviewedBy`, and `note` in Explorer tooltips and QuickPicks, and added optional note prompts when creating or reviewing links.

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
