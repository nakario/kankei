# LSP Integration

Kankei provides both an LSP capture client (importing type-checked references from any existing language server) and a read-only LSP server (exposing the saved Kankei graph to editors such as Neovim or Helix). Both use standard LSP `Content-Length` framing over stdio, independent of `kankei serve` and `kankei mcp`.

## Capturing References from an External Language Server

`kankei capture FILE LINE:COLUMN [--language-id ID] [--shard NAME] -- SERVER ARG...` launches a trusted local language server once and queries `textDocument/definition` and `textDocument/references` at the specified cursor location:
- `FILE` is workspace-relative (works for both built-in languages and any tracked non-built-in UTF-8 text file in the workspace)
- `LINE` and `COLUMN` are **1-based** (column in UTF-16 code units)
- `languageId` for `textDocument/didOpen` is resolved from `--language-id`, `kankei.config.json` `languages[].lspLanguageId`, built-in formats, or common extension defaults (`ruby`, `csharp`, `cpp`, `kotlin`, `swift`, `php`, `dart`, etc.)
- The server runs with the workspace root as `cwd` without invoking a shell

Example using the bundled `typescript-language-server` devDependency after `npm ci && npm run build`:

```sh
node dist/cli.cjs index --root examples/lsp
node dist/cli.cjs capture cart.ts 3:7 --root examples/lsp -- node ../../node_modules/typescript-language-server/lib/cli.mjs --stdio
node dist/cli.cjs links --all --root examples/lsp
```

Because `cart.total()` is a member call on an arbitrary variable, static syntax extraction alone does not guess its receiver type. Capturing from TypeScript's language server records a durable `owner: "capture"` reference (`evidence: "lsp"`) and syncs `.kankei/links.json` if present. Ambiguous definitions are rejected, and changing either file flags the captured link for reconfirmation.

Limits: UTF-16 positions, stdio transport, 1 local definition, up to 500 references, 30-second timeout.

## Capturing References from a SCIP Index (`.scip`)

When you already generate compiler-verified [SCIP](https://github.com/sourcegraph/scip) indexes (for example via `scip-typescript`, `scip-go`, `scip-python`, `rust-analyzer scip`, `scip-java`, `scip-ruby`, or `scip-clang`), you can import references without starting a language server:

```sh
kankei index
kankei capture --scip index.scip [--file PATH] [--symbol TEXT] [--include-same-file] [--max-links N] [--shard NAME]
```

- Records durable `owner: "capture"` (`rel: "references"`) links with `evidence: "scip:<symbol>"`.
- Supports SCIP UTF-8, UTF-16, and UTF-32 `position_encoding` and both 3-element and 4-element ranges.
- Works for both built-in languages and tracked non-built-in UTF-8 workspace files (skipping missing, ignored, binary, external, `local`, and ambiguous multi-definition symbols).
- Defaults to cross-file references only (pass `--include-same-file` to include intra-file references) and a 1,000-link cap (`--max-links` up to 50,000; `.scip` file size up to 64 MiB). Changing either endpoint file flags the captured link for reconfirmation.

## Serving Kankei Links to Any LSP-Capable Editor

After indexing a workspace (`kankei index`), configure your editor to start Kankei's read-only LSP server:

```sh
kankei lsp --root /absolute/path/to/project
```

- Advertises UTF-16 encoding, full text sync, `definitionProvider`, and `referencesProvider`.
- `textDocument/definition` returns outgoing active text link targets from the cursor span.
- `textDocument/references` returns incoming links (and when invoked on a use site, also sibling references to its target).
- Never jumps to stale positions when the open buffer differs from disk or when the index revision is outdated.
- Supports `shutdown` and `exit`. Re-run `kankei index` (or let an editor/watcher refresh it) to pick up edits.

Example Neovim 0.11+ configuration:

```lua
local root = vim.fn.getcwd()
vim.lsp.start({
  name = "kankei",
  cmd = { "node", "/absolute/path/to/dist/cli.cjs", "lsp", "--root", root },
  root_dir = root,
})
```

Kankei's read-only LSP server runs cleanly alongside native language servers. Enabling `"commentMentions": true` in `kankei.config.json` lets `kankei lsp` provide Go to Definition and Find References for backticked identifiers, Sphinx roles, and unimported JSDoc links inside code comments where native LSPs do not resolve them (see [docs/comments.md](comments.md)). Image pixel regions (PNG, JPEG, WebP) cannot be represented as LSP text locations; use the VS Code extension, CLI, MCP, or JSON-RPC for image regions.
