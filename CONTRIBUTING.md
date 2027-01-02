# Contributing to Kankei

## Development Setup

Node.js 22+ (or 20.19+), npm, and Python 3.10+ are recommended. From a clean checkout:

```sh
npm ci
npm test
npm run test:python
npm run release
npm run test:site
```

To run the VS Code extension integration tests:

```sh
npm run test:vscode
# On headless Linux:
xvfb-run -a npm run test:vscode
```

You can point `VSCODE_EXECUTABLE_PATH` at an existing VS Code binary to skip downloading one. Press `F5` in VS Code at the repository root to debug the extension.

## Codebase Layout

- `src/model.ts` & `schema/kankei.schema.json`: Core data model and JSON Schema (keep them updated together).
- `src/document.ts`: UTF-8 byte-range / UTF-16 position conversion and PNG bounds validation.
- `src/storage.ts`: Workspace traversal, nested `.gitignore` / `.kankeiignore`, atomic index locking, and graph validation.
- `src/linkbase.ts`: Git-tracked `.kankei/links.json` (and sharded `.kankei/links/*.json`) canonical serialization and hydration.
- `src/facts.ts`, `src/code.ts`, `src/comments.ts`, `src/prose.ts`, `src/adapters.ts`: Tree-sitter & Markdown fact extraction, code-comment reference extraction, cross-file resolution, and `.kankei/cache/parse-cache.json`.
- `src/relocate.ts`: Anchor relocation, AST fingerprint drift detection, and non-mutating reconciliation.
- `src/actions.ts`, `src/report.ts`, `src/cli.ts`, `src/mcp.ts`, `src/rpc.ts`, `src/lsp.ts`: User/agent workflows, Markdown PR reports, CLI, MCP stdio server, JSON-RPC, and LSP bridge.
- `src/hook.ts` & `src/install.ts`: Unified agent lifecycle hook runner (`kankei hook`) and multi-agent installer/uninstaller (`kankei install` / `kankei uninstall`).
- `scripts/action.mjs` & `action.yml`: Composite GitHub Action for PR drift comments and CI gating.
- `extension/`: VS Code extension (uses `extension/worker.ts` for background indexing; run `npm run build` after editing `src/`).
- `tools/kankei_sqlite.py`: Independent Python stdlib SQLite reader — verify compatibility whenever changing the exchange format.

## Dogfooding Check

Before opening a pull request, run Kankei's own drift check against `.kankei/links.json`:

```sh
node dist/cli.cjs check --strict
```

If your PR updates linked specs or core functions, resolve any flagged drift and commit the updated `.kankei/links.json` with a clear `--note`.

## Reporting Issues

Please include OS, Node.js version, minimal synthetic reproduction files, commands run, and expected vs. actual output. Never attach sensitive real-world `.kankei/cache/index.json` or `.kankei/links.json` excerpts containing private code.
