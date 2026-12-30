# Stayline & IFLP — Vision, Design Principles & Roadmap

**Keep code, specifications, tests, and screenshots from drifting — without polluting source files or running an LLM in CI.**

Stayline is a Git-native tool suite (CLI, MCP server, GitHub Action, and VS Code extension) backed by the open **Inter-File Link Protocol (IFLP v0.3)**. Links live outside source files in `.iflp/links.json` so authors, reviewers, editors, CI pipelines, and AI coding agents can all operate on the same verified graph.

## Primary Workflows

| Role / Moment | Question to Answer | First Action |
| --- | --- | --- |
| Developer or AI agent editing logic | Which specs, tests, callers, or screenshots depend on this function? | `stayline links <locator> --in` (or MCP `list_links`) |
| Pull request CI check | Did this PR change behavior without updating linked specs or tests? | GitHub Action (`stayline check --format markdown`) |
| Spec writer updating documentation | Does this edited rule still match the implementation? | `stayline review` → accept location → confirm/retire relation |
| AI coding agent resolving drift | How do I update docs & record rationale for human PR review? | MCP `check_drift` → edit docs → `accept_anchor` + `decide_link(note)` |
| Tool author integrating another editor | Can I query links without re-implementing parsers? | `stayline mcp`, `stayline serve` (JSON-RPC), or `stayline lsp` |

## Core Design Principles

1. **Zero source-file pollution**: Never embed magic comment tags or brittle link IDs inside code, Markdown, or images. Store durable links externally in `.iflp/links.json` (or sharded `.iflp/links/*.json`) and keep generated symbol caches in gitignored `.iflp/index.json`.
2. **Deterministic, zero-API-key drift detection**: Use raw file SHA-256 revisions, UTF-8 byte spans, surrounding context, and Tree-sitter AST fingerprints so CI checks are fast, reproducible, and free of LLM token costs.
3. **Separate location from meaning**: Pure function renames and unchanged file moves auto-relocate without CI noise. Behavior changes (AST fingerprint changes) and wording changes require explicit location relocation and separate semantic confirmation.
4. **MCP-native & PR-diff auditable**: Coding agents have full MCP tooling to query impact, author links, and resolve drift with a human-readable `note` and `reviewedBy`; humans review code, docs, and `.iflp/links.json` together in the Git PR diff.
5. **Open & portable**: Backed by [IFLP v0.3](spec.md) JSON Schema and an independent Python SQLite reader (`tools/iflp_sqlite.py`).

## Current Status (v0.3.0)

- **Shipped**:
  - IFLP v0.3 schema (with `0.2` read compatibility), `owner: "agent"`, `note`, and `reviewedBy`
  - Two-layer Git linkbase (`.iflp/links.json` + `.iflp/links/*.json`) with transparent auto-sync and fresh-clone CI checks
  - Zero-dependency MCP stdio server (`stayline mcp`, 10 tools) & reusable agent skill (`skills/stayline/SKILL.md`)
  - Composite GitHub Action (`action.yml`) with single-comment PR upsert and Warn/Fail mode
  - Tree-sitter adapters for Python, JS/TS/TSX (classes, interfaces, types, methods, default imports, barrel re-exports, CommonJS), Go (functions & receiver methods), Rust (functions & `impl` methods), Java, Markdown, plain text, PNG regions, HTTP routes, and automatic test `verifies` links
  - Nested `.gitignore` / `.iflpignore` evaluation and incremental `.iflp/parse-cache.json`
  - Human-friendly locators (`path::symbol`, `path::L10-L20`, `path::#heading`, `path::bytes=s,e`, `image.png::xywh=x,y,w,h`)
  - VS Code extension auto-sync, read-only LSP bridge, JSON-RPC server, SQLite projector, and interactive static site

## Next Milestones

1. **Monorepo scale optimization**: Avoid double file hashing during warm `index`, add a fast CI mode that inspects linked files first (falling back to full scan only on missing files), and raise/configure workspace limits for 5,000–10,000+ file repos.
2. **VS Code v0.3 UX polish**: Surface link `note` / `reviewedBy` / `owner` directly in Explorer tooltips and add quick note input when creating or confirming links in VS Code.
3. **Public registry & ecosystem launch**: Publish `stayline` to npm, publish the VS Code extension to VS Code Marketplace / Open VSX, and enable GitHub Pages for the interactive documentation site.
4. **Future protocol review (IFLP v0.4+)**: Cross-repository / external URL namespaces, PDF page regions and audio/video time ranges, and multi-implementation round-trip conformance suites.
