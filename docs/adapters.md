# Language & Format Adapters

Stayline separates per-file fact extraction from cross-file relation resolution. Supported extensions live in `src/document.ts`, Tree-sitter code extraction in `src/code.ts`, prose/Markdown extraction in `src/prose.ts`, and cross-file linking + incremental parse caching in `src/adapters.ts`.

## Automatic Extraction Coverage

| Format | Extracted Automatically | Limitations |
| --- | --- | --- |
| Python (`.py`, `.pyi`) | Top-level functions, class methods, `self.method()` intra-class calls, direct calls, static & relative `from ... import ...`, FastAPI `@app`/`@router` routes | No dynamic dispatch or runtime type resolution |
| JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx`) | Functions, function expressions/arrows, classes & methods, `this.method()`, relative imports (named, aliased, default), barrel re-exports (`export { ... } from`, `export * from`), CommonJS `require` / `module.exports` | No dynamic `import()` |
| TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`) | Everything in JS plus `interface` and `type` definitions, TSX calls | No `tsconfig` path aliases or type-level overload resolution |
| Go (`.go`) | Package-level functions and receiver methods (`func (r *T) Method()`) within the same package | No build tags or cross-package module resolution |
| Rust (`.rs`) | File-level functions, `impl` block methods, and `self.method()` intra-impl calls | No macro expansion or cross-crate resolution |
| Java (`.java`) | Methods within a class and unqualified intra-class calls | Ambiguous overloads are not guessed |
| Markdown (`.md`, `.markdown`, `.mdx`) | Headings, paragraphs, relative inline links, heading fragments | MDX parsed as Markdown; reference-style links and custom heading IDs excluded |
| Plain text (`.txt`, `.text`, `.rst`, `.adoc`) | Non-empty lines; opt-in backtick symbol mentions | RST/AsciiDoc-specific syntax not parsed |
| PNG (`.png`) | Pixel rectangle regions (`xywh=x,y,w,h`) via CLI/MCP, rendered with overlay in VS Code | Image replacement or resize requires review |
| Other formats | Whole-file anchors (`path`), or explicit UTF-8 spans if valid UTF-8 text | Linked manually or via local Markdown links |

Calls from test files (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`, `*_test.rs`, `*Test.java`, or files under `test/`, `tests/`, `__tests__/`) to definitions in non-test files are automatically emitted with relation `verifies` (`owner: "syntax"`).

Subdirectory `.gitignore` and `.iflpignore` files are evaluated hierarchically during workspace traversal, and unchanged file parse results are reused incrementally via `.iflp/parse-cache.json`.

Bundled Tree-sitter WASM grammars provide fast, deterministic static extraction without requiring external compilers or language servers. For full type-checked references outside static coverage, use `stayline capture` or VS Code's language-provider capture commands.

## Optional Configuration (`iflp.config.json`)

Place `iflp.config.json` at the workspace root (both features are opt-in and disabled by default):

```json
{
  "mentions": true,
  "services": [
    {"name": "shop", "clients": ["client.ts"], "servers": ["server.py"]}
  ]
}
```

- `mentions`: Creates a `mentions` link when a standalone backticked identifier in Markdown/text matches a unique definition in the workspace.
- `services`: Maps exact workspace-relative client and server file paths (not globs). Matches static root-relative `fetch("/path", { method })` calls in JS/TS against Python `@app.<method>("/path")` or `@router.<method>("/path")` handlers for `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, and `HEAD`.
- A `calls` link is emitted only when `(service, method, route)` resolves to a unique handler. Dynamic routes, router prefixes, path parameters, and proxy rewrites are not guessed.
- Markdown heading slugs lowercase the heading text, strip punctuation outside letters/numbers/combining marks/spaces/hyphens/underscores, and replace whitespace runs with `-` (duplicates receive `-1`, `-2`, ...).

## Behavior on Edits

Re-indexing tracks anchors in order: identical revision/range, unique quote match, unique surrounding context match, and unique AST `fingerprint` match (allowing pure function renames to auto-relocate with zero false positives). Unchanged file moves of the same format preserve path and IDs automatically.

When a linked definition's body changes (AST fingerprint changes) or a linked prose span/line context changes, attached durable links transition to `review`. Captured `lsp` links require reconfirmation whenever an endpoint file revision changes. Syntax errors suspend generated edges for that file while preserving durable links for review.

## Optional Local Ollama Candidate Suggestions

Default relocation runs 100% locally using exact quotes, context similarity, and bigrams. If you want additional candidate lines for a drifted Markdown/text anchor (<= 16 KiB), you can explicitly invoke a local Ollama model:

```sh
stayline review
stayline suggest <ANCHOR_ID> --model <LOCAL_MODEL>
stayline review
```

Only `suggest` contacts `127.0.0.1:11434/api/generate`. The model proposes a line number; Stayline verifies that the line exists in the current file and leaves the anchor in `review` for confirmation.

## Adding an Adapter

Populate `Facts` with anchors and symbol/call candidates, then resolve cross-file edges in `discover()`. Always compute spans with `Document.range()`. Test ambiguous matches, renames, UTF-8/CRLF/astral characters, syntax errors, and preservation of durable links. External tools can also inject verified references via JSON-RPC `adapter/references` or MCP `create_link`.
