# Kankei JSON-RPC & Locators

Start the Kankei JSON-RPC 2.0 server with:

```sh
kankei serve --root examples/shop
```

The workspace root is fixed at startup. This is a constrained local JSON-RPC 2.0 profile for trusted local clients (for AI coding agents, use the standard MCP server via `kankei mcp` instead).

## Framing and Initialization

Newline-delimited UTF-8 JSON (ndjson): one JSON object per line on stdin and stdout, no `Content-Length` headers, named parameters only, no batching, sequential processing. Notifications receive no response. Closing stdin terminates the server. Authentication, network exposure, and unsaved buffer sync are out of scope.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","id":2,"method":"workspace/index"}
{"jsonrpc":"2.0","id":3,"method":"anchor/list","params":{"path":"pricing.py","byte":4}}
```

Pass the returned anchor `id` to `link/list`:

```json
{"jsonrpc":"2.0","id":4,"method":"link/list","params":{"id":"ANCHOR_ID","direction":"in"}}
```

## Methods

| Method | Params | Result |
| --- | --- | --- |
| `initialize` | optional | `kankei, adapterProtocol, methods, positionEncoding, framing` |
| `workspace/index` | optional | Summary stats after re-indexing (hydrating `.kankei/links.json`) |
| `workspace/check` | optional | Validation stats and `diagnostics` |
| `anchor/list` | optional `path, kind, query` or `path, byte` | Matching anchors (`byte` returns resolved anchors containing that offset, narrowest first) |
| `anchor/resolve` | `id` | Verified current anchor |
| `link/list` | `id`, optional `direction` (`in`/`out`/`both`), `rel` | Array of `{ direction, link, other }` for active verified links |
| `link/create` | `source, target, rel`, optional `owner`, `note`, `evidence`, `reviewedBy` | Created or existing active durable link (auto-syncs `.kankei/links.json` if present) |
| `link/remove` | `id` | Removed durable link (auto-syncs `.kankei/links.json` if present) |
| `adapter/references` | `references`: up to 500 `{ source, target }` pairs | Captured `capture` links (all-or-nothing) |
| `adapter/facts` | `files`: 1..200 `{ path, revision, format?, facts }` (or single-file shorthand), optional `adapter: { name, version }`, `reindex` | Validated counts stored in `.kankei/cache/adapter-facts.json` (all-or-nothing; optional immediate reindex stats) |
| `review/list` | optional | `{ anchors, links }`, each paired with a conflict-detection `token` |
| `review/accept` | `id, token, choice` | Relocated resolved anchor |
| `review/decide` | `id, token, decision` (`confirm`/`retire`), optional `note`, `reviewedBy` | Updated durable link |

## External Fact Adapter Protocol (`0.1`)

External language adapters communicate with Kankei over stdio using the same NDJSON JSON-RPC 2.0 framing (`utf-8` 0-based half-open byte offsets `[start, end)`). Adapters are registered outside the repository (`~/.kankei/adapters.json`, `$KANKEI_ADAPTERS_FILE`, `--adapters-file FILE`, or `kankei index -- CMD [ARGS...]`) so untrusted workspace configs never execute commands.

1. **`initialize`** (Kankei → Adapter):
   - Request params: `{ "kankei": "0.3", "adapterProtocol": "0.1", "root": "/abs/workspace", "positionEncoding": "utf-8" }`
   - Result: `{ "name": "my-adapter", "version": "1.0.0", "adapterProtocol": "0.1", "formats": ["ruby"], "extensions": [".rb"], "positionEncoding": "utf-8" }`
2. **`adapter/extract`** (Kankei → Adapter, invoked only for uncached/modified files):
   - Request params: `{ "path": "lib/tax.rb", "format": "ruby", "revision": "sha256:...", "text": "...", "options": { "commentMentions": true, "maxAnchors": 10000 } }`
   - Result (`AdapterExtractResult`, same schema accepted by `adapter/facts`):
     - `packageName?`: optional package/namespace name for same-directory package resolution
     - `definitions?`: `[{ start, end, label?, scope?, exported?, defaultExport?, fingerprint?, signature? }]` (`signature` is hashed by Kankei into a `sha256:` `fingerprint` for pure-rename tracking)
     - `uses?`: `[{ start, end, label?, scope?, fingerprint?, signature? }]`
     - `imports?` / `reexports?`: `[{ name, local?, module?, paths?, isDefault?, exportedAs?, star? }]` (`paths` supplies adapter-resolved workspace-relative target files)
     - `requests?` / `handlers?`: `[{ start, end, method, route }]`
     - `comments?`: `[{ kind: "doc"|"normal", start, end, enclosingName?, localExcluded?, calledInScope? }]` (Kankei runs its built-in comment reference extractor and LSP deferral rules automatically)
     - `commentMentions?`: optional pre-extracted `[{ start, end, symbol, qualifier?, filePath?, refKind?, needsUnimportedCheck?, line? }]` (overrides built-in comment ref extraction when provided)
     - `diagnostics?`: optional warning strings
3. **`shutdown` / `exit`** (Kankei → Adapter): Cleanly terminates the adapter process after the indexing pass finishes.

## Wire Endpoints & Human Locators

On the wire, `source` and `target` accept either an anchor ID string or `{ path, revision, selector }`:

```json
{
  "path": "pricing.py",
  "revision": "sha256:DIGEST",
  "selector": {"kind":"text","start":4,"end":10}
}
```

`selector` may also be `{"kind":"file"}`, `{"kind":"path"}`, `{"kind":"directory"}`, or `{"kind":"rect","x":48,"y":280,"width":624,"height":96}` (`revision` may be omitted for `path` and `directory` selectors).

In the CLI (`kankei`) and MCP (`kankei mcp`), human-readable locators are resolved to wire selectors automatically:
- `ANCHOR_ID` — existing anchor ID
- `path` — whole file (content-bound; drifts when file bytes change)
- `path::path` — file path/existence only (ignores content edits; drifts on rename, move, or deletion)
- `dir/` or `dir` or `dir::dir` — directory path/existence (ignores edits inside; drifts on rename, move, or deletion)
- `path::symbol` — unique quote or unique `definition` anchor in `path`
- `path::L10` or `path::L10-L20` — 1-based inclusive line or line range
- `path::#heading-slug` — Markdown heading by slug
- `path::req=FR-001` or `path::FR-001` — requirement ID span
- `path::bytes=START,END` — exact UTF-8 half-open byte range
- `image.png::xywh=X,Y,W,H` — pixel rectangle on a PNG, JPEG, or WebP image
- `path::literal=...` — literal text escape for quotes starting with `#` or `L`

## Review Flow

1. Call `review/list` to fetch pending anchors, candidates, and tokens.
2. Call `review/accept` with `choice` as a **0-based** candidate index (CLI `accept` is 1-based) or an explicit replacement endpoint.
3. Call `review/list` again — link tokens generated before location confirmation are invalidated.
4. Call `review/decide` with `decision: "confirm"` or `"retire"` (plus optional `note` and `reviewedBy`).

## Errors

Standard JSON-RPC codes `-32700` (parse), `-32600` (invalid request), `-32601` (unknown method), `-32602` (invalid params). Application errors use `-32000` with `error.data.reason` (e.g., `revisionMismatch`, `busy`, `needsReview`, `notFound`).

```json
{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"File changed. Index again: pricing.py","data":{"reason":"revisionMismatch"}}}
```

See `test/interop.test.cjs` and `test/custom-adapters.test.cjs` for full subprocess round-trip tests.
