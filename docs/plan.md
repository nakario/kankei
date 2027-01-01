# Kankei — Vision, Design Principles & Roadmap

**Keep code, specifications, tests, and screenshots from drifting — without polluting source files or running an LLM in CI.**

Kankei is a Git-native tool suite (CLI, MCP server, GitHub Action, and VS Code extension) built on an open standoff link graph. Links live outside source files in `.kankei/links.json` so authors, reviewers, editors, CI pipelines, and AI coding agents can all operate on the same verified graph.

## Primary Workflows

| Role / Moment | Question to Answer | First Action |
| --- | --- | --- |
| Developer or AI agent editing logic | Which specs, tests, callers, or screenshots depend on this function? | `kankei links <locator> --in` (or MCP `list_links`) |
| Pull request CI check | Did this PR change behavior without updating linked specs or tests? | GitHub Action (`kankei check --format markdown`) |
| Spec writer updating documentation | Does this edited rule still match the implementation? | `kankei review` → accept location → confirm/retire relation |
| AI coding agent resolving drift | How do I update docs & record rationale for human PR review? | MCP `check_drift` → edit docs → `accept_anchor` + `decide_link(note)` |
| Tool author integrating another editor | Can I query links without re-implementing parsers? | `kankei mcp`, `kankei serve` (JSON-RPC), or `kankei lsp` |

## Core Design Principles

1. **Zero source-file pollution**: Never embed magic comment tags or brittle link IDs inside code, Markdown, or images. Store durable links externally in `.kankei/links.json` (or sharded `.kankei/links/*.json`) and keep generated symbol caches in gitignored `.kankei/cache/index.json`.
2. **Deterministic, zero-API-key drift detection**: Use raw file SHA-256 revisions, UTF-8 byte spans, surrounding context, and Tree-sitter AST fingerprints so CI checks are fast, reproducible, and free of LLM token costs.
3. **Separate location from meaning**: Pure function renames and unchanged file moves auto-relocate without CI noise. Behavior changes (AST fingerprint changes) and wording changes require explicit location relocation and separate semantic confirmation.
4. **MCP-native & PR-diff auditable**: Coding agents have full MCP tooling to query impact, author links, and resolve drift with a human-readable `note` and `reviewedBy`; humans review code, docs, and `.kankei/links.json` together in the Git PR diff.
5. **Open & portable**: Backed by the [open exchange format specification](spec.md), JSON Schema, and an independent Python SQLite reader (`tools/kankei_sqlite.py`).

## Current Status (v0.6.0)

- **Shipped**:
  - Exchange format (`"kankei": "0.3"`) schema with `owner: "agent"` and unified `owner: "capture"` (LSP & SCIP), `note`, and `reviewedBy`
  - Two-layer Git linkbase (`.kankei/links.json` + `.kankei/links/*.json` + `.kankei/coverage.json` + `.kankei/.gitignore`) with transparent auto-sync, stale-cache sync safety, dot-prefixed file scanning, and fresh-clone CI checks
  - Dense Mode segment-level document link coverage (`kankei init --dense`, `kankei coverage`, `kankei exempt`, `kankei escalate`, `kankei coverage-clear`), SVG / Shields.io badge generation, GitHub Action `coverage` / `min-coverage` / badge outputs, and reusable `skills/kankei-dense/SKILL.md`
  - Local web link & coverage explorer (`kankei view`) with Browser History API navigation, keyboard shortcuts, inline drift review, Coverage tab, visual segment overlays (`uncovered` / `needs-human` / `exempt`), and inline coverage annotation editing
  - Zero-dependency MCP stdio server (`kankei mcp`, 16 tools including `discover_links`, workspace root auto-resolution & `roots/list`, and dense-mode coverage/batch tools), reusable agent skills (`skills/kankei/SKILL.md`, `skills/kankei-bootstrap/SKILL.md`, `skills/kankei-dense/SKILL.md`), multi-agent native plugin bundle (`plugin/`, `.claude-plugin/`, `.agents/plugins/`), one-command local-first installer (`kankei install` / `uninstall`), starter-set link discovery (`kankei discover` with priority-ranked primary/translation docs, file-catalog discovery, and monorepo affinity), co-linked sibling peer visibility in drift reports/reviews/hooks, workspace/agent diagnostics (`kankei doctor`), and automatic end-of-turn / post-tool drift-check hooks (`kankei hook`)
  - Composite GitHub Action (`action.yml`) with single-comment PR upsert, linked-files fast path by default, Warn/Fail mode, and optional document link coverage reports & threshold gating
  - Tree-sitter adapters for Python, JS/TS/TSX (classes, interfaces, types, methods, ambient `.d.ts` declarations, default imports, barrel re-exports, CommonJS), Go (functions & receiver methods), Rust (functions, `impl` methods, and same-file `impl` structural fingerprints), Java, Markdown (YAML/TOML frontmatter & custom heading IDs), reStructuredText, AsciiDoc, HTML/TSX/JSX web page section anchors, structured manifest sections (`package.json`, `Cargo.toml`, `pyproject.toml`, etc.), file-existence (`path`) & directory entry-list anchors, plain text, image regions (PNG, JPEG, WebP), HTTP routes, and automatic test `verifies` links
  - Nested `.gitignore` / `.kankeiignore` evaluation, incremental `.kankei/cache/parse-cache.json`, linked-files fast path (`kankei check --fast`, `kankei hook`, MCP `check_drift({ fast: true })`), and configurable workspace `limits` in `kankei.config.json`
  - Human-friendly locators (`path::symbol`, `path::L10-L20`, `path::#heading`, `path::req=FR-001` / `path::FR-001`, `path::bytes=s,e`, `image.png::xywh=x,y,w,h`)
  - Spec-Driven Development (SDD) integration: requirement-ID (`FR-###` / `REQ-###`) locator resolution, automatic Spec Kit / Kiro / OpenSpec detection in `kankei doctor` & `kankei discover --preset sdd|spec-kit|kiro|openspec` (plus MCP `discover_links`), and `kankei-bootstrap` SDD presets — with zero inline tag pollution in source files
  - VS Code extension auto-sync with CodeLens, decorations, hierarchical Explorer tree, document link coverage status bar / uncovered & `needs-human` decorations / `Kankei: Show Document Link Coverage` command, link metadata (`owner`, `note`, `reviewedBy`), agent-link review/unlink, interactive note prompts, read-only LSP bridge, LSP & SCIP index capture (`kankei capture --scip`), JSON-RPC server, SQLite projector, and bilingual (EN/JA) interactive static site

## Next Milestones

1. **Public registry & ecosystem launch**: Publish the VS Code extension to VS Code Marketplace / Open VSX alongside npm (`kankei`) and GitHub Pages.
2. **Future format review (v0.4+)**: Cross-repository / external URL namespaces, PDF page regions and audio/video time ranges, and multi-implementation round-trip conformance suites.
