# Testing & Verification

## Test Suites

| Command | What It Verifies |
| --- | --- |
| `npm test` | TypeScript typecheck (`tsc --noEmit`), `esbuild` bundles + WASM grammars, 6 language adapters, nested ignore files, incremental parse cache, UTF-8/UTF-16 round-trips, review conflict tokens, two-layer `.kankei/links.json` & shard sync, CLI, JSON-RPC, MCP stdio server, GitHub Action helpers, and live TypeScript LSP capture |
| `npm run test:python` | Independent Python stdlib SQLite projection (`tools/kankei_sqlite.py`): backlinks, foreign-key integrity, and UTF-8 byte-range validation |
| `npm run test:vscode` | Isolated VS Code host running the extension: indexing, manual links, definitions/references, HTTP links, and review flow |
| `npm run release` | Runs `npm test` + `npm run test:python`, packages VSIX, CLI `.tgz`, full source ZIP, and `SHA256SUMS`, and smoke-tests CLI execution from an extracted archive |
| `npm run test:site` | Builds the interactive static demo site (`artifacts/site/`) and validates all HTML pages, internal links, SHA-256 download checksums, setup tabs, and interactive JSDOM playback |

## Key Invariant Test Files

- `test/kankei.test.cjs`: `kankei init`, fresh-clone CI check (pure rename vs. body/spec drift without dirtying `.kankei/links.json`), sharded `.kankei/links/*.json`, full MCP stdio workflow, multi-agent `kankei install` / `uninstall` & `kankei hook` (Claude Code, Codex, Cursor, Gemini CLI, Antigravity, Git pre-commit), GitHub Action PR comment upsert & release tarball download, nested `.gitignore`, incremental parse cache, `L10-L20` / `#heading` locators, and TS/JS/Python/Go/Rust adapter coverage.
- `test/invariants.test.cjs`: Replays the original `0.1` `scenario.json` vectors against `0.3` (rename preservation, sequential prose edits, stale token rejection, surrounding-line sensitivity).
- `test/graph.test.cjs`: Shop round-trip, ambiguous quotes, unchanged file moves, PNG bounds & modification review, and local Ollama suggestion validation.
- `test/adapters.test.cjs`: Comments, string literals, import aliases, shadowed parameters, HTTP method separation, syntax error suspension, and ignore-rule enforcement.
- `test/interop.test.cjs`: JSON-RPC framing & error codes, batch `adapter/references`, CLI `--no-sync` vs. auto-reconcile, path traversal & symlink rejection, and lockfile contention.
- `test/lsp.test.cjs`: Read-only LSP server UTF-16 navigation and live `typescript-language-server` reference capture.
- `test/coverage.test.cjs`: Dense-mode segment extraction (Markdown/HTML/JSX/TSX), `.kankei/coverage.json` `exempt` / `needs-human` / stale handling, CLI badges & `--min-coverage` gate, MCP `batch_resolve_reviews`, and GitHub Action coverage outputs.
- `test/mcp.test.cjs`: MCP stdio workspace-root auto-resolution, `.git` boundary fallback, `roots/list` & `notifications/roots/list_changed` switching, and `--root` precedence.
- `test/scip.test.cjs`: SCIP Protobuf decoding (`parseScipIndex`), cross-file `captureScip` import (`owner: "capture"`), shard/filter options, and UTF-8/UTF-16/UTF-32 position conversion.
- `test/sdd.test.cjs`: Spec Kit / Kiro / OpenSpec preset detection, requirement-ID (`FR-###` / `REQ-###`) locator resolution, and `discover --preset sdd` / `doctor` / MCP integration.
- `test/web.test.cjs`: Local web explorer (`kankei view`) API & security headers, owner filtering, History API navigation, drift review, and Coverage tab / segment overlays / inline annotation editing.

## Exit Codes

- `0`: Clean / no drift
- `1`: Usage, I/O, schema, or stale-snapshot error (e.g., `check --no-sync` when files changed)
- `2`: Drift or diagnostics detected with `--strict` (pending anchors, pending relations, or diagnostics > 0)

## Dogfooding Verification

This repository verifies its own specs, adapters, MCP skill, and tests on every pull request using `.kankei/links.json` and `.github/workflows/kankei.yml`:

```sh
node dist/cli.cjs check --strict --format markdown
```
