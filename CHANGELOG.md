# Changelog

## 0.6.0 · Dense Mode Document Coverage, Local Web Explorer, SDD Presets & SCIP Capture

- **Dense Mode & Segment-Level Document Link Coverage**:
  - Added segment-level document link coverage (`kankei init --dense`, `kankei coverage`, `kankei exempt`, `kankei escalate`, `kankei coverage-clear`) measuring sentences, list items, table rows, and HTML/TSX/JSX web page text blocks in `.kankei/coverage.json`, with SVG and Shields.io endpoint JSON badge generation (`--badge`, `--badge-json`) and threshold gating (`--min-coverage`).
  - Added 5 new MCP tools (16 total) for dense coverage inspection, batch link creation, and coverage annotation management, plus the bundled `skills/kankei-dense/SKILL.md` workflow skill.
  - Extended the composite GitHub Action (`action.yml`) with `coverage`, `min-coverage`, `coverage-granularity`, `coverage-badge`, and `coverage-badge-json` inputs and `coverage-percent`, `uncovered-segments`, and `needs-human-segments` outputs.
  - Enabled Dense Mode on Kankei itself, reaching 100% doc link coverage with a live README coverage badge.
- **Local Web Link & Coverage Explorer (`kankei view`)**:
  - Added a built-in localhost web explorer (`kankei view`) with full link browsing, owner/relation/status filtering (excluding noisy LSP/tree-sitter code-to-code links by default), image region boxes, inline drift approval (`accept`/`confirm`/`retire`), browser History API deep-linking & keyboard shortcuts (`⌘[`/`⌘]`, `Alt+←`/`Alt+→`).
  - Added a **Coverage** tab, topbar coverage pill, visual document segment overlays (`uncovered`, `needs-human`, `exempt`), stale-annotation pruning, and inline `exempt` / `needs-human` annotation editing in the web viewer inspector.
- **VS Code Extension UX & Coverage Integration**:
  - Added clickable CodeLens above linked spans, editor range decorations, and a hierarchical Explorer tree (`Pending Review`, `At Cursor`, `Current File`, `Workspace Links`) excluding LSP/syntax code-to-code links by default (`kankei.includeCodeLinks`).
  - Added Dense Mode coverage integration: status bar workspace/file coverage indicator, editor decorations for uncovered and `needs-human` document segments (`kankei.coverageDecorations`), **Document Coverage** Explorer section, and `Kankei: Show Document Link Coverage` QuickPick navigation.
- **SDD, SCIP, Web Page & Structural Anchors**:
  - Added Spec-Driven Development (SDD) requirement-ID locators (`path::req=FR-001` / `path::FR-001`) and Spec Kit / Kiro / OpenSpec presets in `kankei doctor`, `kankei discover --preset`, and MCP `discover_links`.
  - Added SCIP index capture (`kankei capture --scip`) and unified external semantic capture ownership under `owner: "capture"`.
  - Added HTML/TSX/JSX web page section anchors & discover hints, structured manifest section anchors (`package.json`, `Cargo.toml`, `pyproject.toml`, etc.), file-existence (`path`) & directory entry-list anchors, file-catalog discovery, and dot-prefixed file/directory scanning via `.gitignore`/`.kankeiignore`.
- **MCP, Installer & Documentation Site**:
  - Added MCP workspace root auto-resolution and `roots/list` support, defaulted `kankei install` to local scope (keeping global MCP/skill dormant outside Kankei repos), fixed Antigravity local plugin MCP server key, and treated link `note` as a durable contract preserved on `confirm`.
  - Added Japanese landing page and guide on the static site, redesigned the interactive demo around Drift & Fix (with screenshot drag-and-drop and explicit confirm button), Safe Refactor, and Retire Link scenarios, updated install CTAs to `npm install -g kankei`, and showcased Dense Mode & v0.6.0 highlights.

## 0.5.0 · Precision-First Discovery, Sibling Ripple Visibility & 30-OSS Hardening

- Added precision-first automatic link discovery (`kankei discover` CLI & MCP `discover_links`, 11 MCP tools total): combines Layer 1 shared contract tokens (env vars, namespaced identifiers, CLI flags, build constraints), Layer 2 format-aware cross-references (Sphinx/RST roles & double-backticks, Javadoc, AsciiDoc `{Symbol}`, qualified backticks, fenced code blocks, 1-hop helpers), and Layer 3 Git co-change history. Defaults to a concise high-signal starter set (`--limit 8`) with progressive expansion (`starter` → `expand`), priority-based ranking for translations/templates/versioned docs, monorepo package affinity, readable `path::Symbol@L<line>` locators, and detected AI coding agent review guidance.
- Added co-linked / sibling ripple-impact visibility across `kankei review`, `kankei check --format markdown` (PR comments), `kankei hook`, and MCP `check_drift` / `list_reviews`: when one side drifts (e.g. English `README.md`), active sibling links sharing an endpoint (e.g. `README.ja.md` or tests linked to the same code anchor) are automatically surfaced.
- Improved drift accuracy & CI ergonomics across 30 real-world OSS repositories:
  - Markdown/RST/AsciiDoc section-body `fingerprint` hashes on `#heading` anchors, adjacent block-context tracking, `.asciidoc` format support, YAML/TOML frontmatter masking, MkDocs/VitePress `{#id}` explicit heading IDs, inline HTML heading tag cleanup, and extensionless relative doc link resolution.
  - Expanded AST-fingerprinted definitions for Go (`var`/`const`/`type`, Go 1.26 `new(expr)`), TypeScript/JS (top-level `const`/`let`/`var`, `enum`, `.d.ts` ambient `declare`/`namespace` declarations, TS 4.7+ variance modifiers, error-tolerant definition extraction), Rust (`struct`/`enum`/`trait`/`type`/`const`/`static`, same-file `impl` folded into `struct`/`enum` fingerprints), Python (`class`, module assignments), and Java (`class`/`interface`/`enum`/`static final` fields).
  - Made `kankei check --fast` the GitHub Action default (`fast: 'true'`), gated `--strict` (`exit 2`) on actual link/anchor drift while keeping advisory diagnostics visible, added configurable `limits.maxAnchorsPerFile` with graceful prose capping and `Top dirs:` hints on `tooLarge`, and fixed stale-cache link resurrection after manual edits to `.kankei/links.json`.
- Added JPEG and WebP image region support (`xywh=x,y,w,h` with EXIF orientation awareness) alongside PNG, consolidated ephemeral cache into `.kankei/cache/` with self-contained `.kankei/.gitignore`, defined extension binding forward-compatibility rules, and restructured README and docs for first-time readers.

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
