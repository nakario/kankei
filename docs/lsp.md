# LSP Integration

Stayline provides both an LSP capture client (importing type-checked references from any existing language server) and a read-only LSP server (exposing the saved IFLP graph to editors such as Neovim or Helix). Both use standard LSP `Content-Length` framing over stdio, independent of `stayline serve` and `stayline mcp`.

## Capturing References from an External Language Server

`stayline capture FILE LINE:COLUMN -- SERVER ARG...` launches a trusted local language server once and queries `textDocument/definition` and `textDocument/references` at the specified cursor location:
- `FILE` is workspace-relative
- `LINE` and `COLUMN` are **1-based** (column in UTF-16 code units)
- The server runs with the workspace root as `cwd` without invoking a shell

Example using the bundled `typescript-language-server` devDependency after `npm ci && npm run build`:

```sh
node dist/cli.cjs index --root examples/lsp
node dist/cli.cjs capture cart.ts 3:7 --root examples/lsp -- node ../../node_modules/typescript-language-server/lib/cli.mjs --stdio
node dist/cli.cjs links --root examples/lsp
```

Because `cart.total()` is a member call on an arbitrary variable, static syntax extraction alone does not guess its receiver type. Capturing from TypeScript's language server records a durable `owner: "lsp"` reference (and syncs `.iflp/links.json` if present). Both endpoints must be saved and indexed, ambiguous definitions are rejected, and changing either file flags the captured link for reconfirmation.

Limits: UTF-16 positions, stdio transport, 1 local definition, up to 500 references, 30-second timeout.

## Serving IFLP Links to Any LSP-Capable Editor

After indexing a workspace (`stayline index`), configure your editor to start Stayline's read-only LSP server:

```sh
stayline lsp --root /absolute/path/to/project
```

- Advertises UTF-16 encoding, full text sync, `definitionProvider`, and `referencesProvider`.
- `textDocument/definition` returns outgoing active text link targets from the cursor span.
- `textDocument/references` returns incoming links (and when invoked on a use site, also sibling references to its target).
- Never jumps to stale positions when the open buffer differs from disk or when the index revision is outdated.
- Supports `shutdown` and `exit`. Re-run `stayline index` (or let an editor/watcher refresh it) to pick up edits.

Example Neovim 0.11+ configuration:

```lua
local root = vim.fn.getcwd()
vim.lsp.start({
  name = "stayline",
  cmd = { "node", "/absolute/path/to/dist/cli.cjs", "lsp", "--root", root },
  root_dir = root,
})
```

Stayline's read-only LSP server runs cleanly alongside native language servers. PNG pixel regions cannot be represented as LSP text locations; use the VS Code extension, CLI, MCP, or JSON-RPC for image regions.
