# Language & Format Adapters

Kankei separates per-file fact extraction from cross-file relation resolution. Supported extensions live in `src/document.ts`, Tree-sitter code extraction in `src/code.ts`, prose/Markdown extraction in `src/prose.ts`, and cross-file linking + incremental parse caching in `src/adapters.ts`.

## Automatic Extraction Coverage

| Format | Extracted Automatically | Limitations |
| --- | --- | --- |
| Python (`.py`, `.pyi`) | Top-level functions, classes, module-level assignments, class methods, `self.method()` intra-class calls, direct calls, static & relative `from ... import ...`, FastAPI `@app`/`@router` routes | No dynamic dispatch or runtime type resolution |
| JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx`) | Functions, function expressions/arrows, top-level `const`/`let`/`var` declarations, classes & methods, `this.method()`, relative imports (named, aliased, default), barrel re-exports (`export { ... } from`, `export * from`), CommonJS `require` / `module.exports` | No dynamic `import()` |
| TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`, `.d.ts`) | Everything in JS plus `interface`, `type`, `enum`, ambient `declare` / `namespace` declarations, TSX calls, and TS 4.7+ variance modifiers | No `tsconfig` path aliases or type-level overload resolution |
| Go (`.go`) | Package-level functions, receiver methods (`func (r *T) Method()`), and top-level `var`, `const`, and `type` declarations within the same package (including Go 1.26 `new(expr)`) | No build tags or cross-package module resolution |
| Rust (`.rs`) | File-level functions, `impl` block methods, `self.method()` intra-impl calls, and top-level `struct`, `enum`, `trait`, `type`, `const`, and `static` items (same-file `impl` blocks included in `struct`/`enum` fingerprints) | No macro expansion or cross-crate resolution |
| Java (`.java`) | Classes, interfaces, enums, `static final` constant fields, methods within a class, and unqualified intra-class calls | Ambiguous overloads are not guessed |
| Markdown (`.md`, `.markdown`, `.mdx`) | Headings (with section-body fingerprints, MkDocs/VitePress `{#id}` explicit IDs, and inline HTML tag cleanup), YAML/TOML frontmatter masking, paragraphs, relative inline links, heading fragments | MDX parsed as Markdown; reference-style links excluded |
| reStructuredText / AsciiDoc (`.rst`, `.adoc`, `.asciidoc`) | Section headings (with `#heading` locators & section-body fingerprints) and blank-line-delimited paragraphs; opt-in backtick symbol mentions | Directive/role syntax not expanded into code calls |
| Plain text (`.txt`, `.text`) | Non-empty lines (capped gracefully at `limits.maxAnchorsPerFile`); opt-in backtick symbol mentions | Line-oriented |
| Images (`.png`, `.jpg`, `.jpeg`, `.webp`) | Pixel rectangle regions (`xywh=x,y,w,h`, EXIF-orientation aware) via CLI/MCP, rendered with overlay in VS Code | Image replacement or resize requires review |
| Other formats | Whole-file anchors (`path`), or explicit UTF-8 spans if valid UTF-8 text | Linked manually or via local Markdown links |

Calls from test files (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`, `*_test.rs`, `*Test.java`, or files under `test/`, `tests/`, `__tests__/`) to definitions in non-test files are automatically emitted with relation `verifies` (`owner: "syntax"`).

Subdirectory `.gitignore` and `.kankeiignore` files are evaluated hierarchically during workspace traversal, and unchanged file parse results are reused incrementally via `.kankei/cache/parse-cache.json`.

Bundled Tree-sitter WASM grammars provide fast, deterministic static extraction without requiring external compilers or language servers. For full type-checked references outside static coverage, use `kankei capture` or VS Code's language-provider capture commands.

## Optional Configuration (`kankei.config.json`)

Place `kankei.config.json` at the workspace root (features are opt-in and disabled by default; `kankei.config.json` is strictly declarative and never executes shell commands):

```json
{
  "mentions": true,
  "commentMentions": true,
  "services": [
    {"name": "shop", "clients": ["client.ts"], "servers": ["server.py"]}
  ],
  "limits": {
    "maxFiles": 10000,
    "maxTotalBytes": 134217728,
    "maxEntries": 100000,
    "maxAnchors": 200000,
    "maxAnchorsPerFile": 20000
  },
  "languages": [
    {
      "id": "ruby",
      "extensions": [".rb", ".rake"],
      "lspLanguageId": "ruby",
      "testPatterns": ["_spec.rb", "spec/**"],
      "manifestFiles": ["Gemfile", "Rakefile"],
      "comments": {
        "line": ["#"],
        "block": [["=begin", "=end"]],
        "lspDocSupport": "none"
      }
    }
  ]
}
```

- `mentions`: Creates a `mentions` link when a standalone backticked identifier in Markdown/text matches a unique definition in the workspace.
- `commentMentions`: Creates cache-layer `mentions` links from code comments (backticked identifiers, qualified `Class.method` / `module.fn` names, Python Sphinx roles, unimported JS/TS JSDoc `{@link}` targets, and workspace file paths), deferring Tier 1 native-LSP doc comments (Rust `///`, Go declaration doc comments, Java `/** */`, or custom languages with `lspDocSupport: "full"`) and filtering out local variables, parameters, and adjacent declarations — see [docs/comments.md](comments.md).
- `services`: Maps exact workspace-relative client and server file paths (not globs). Matches static root-relative `fetch("/path", { method })` calls in JS/TS against Python `@app.<method>("/path")` or `@router.<method>("/path")` handlers for `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, and `HEAD`.
- `limits`: Optional workspace scale limits for larger monorepos (defaults: `maxFiles: 5000`, `maxTotalBytes: 67108864` [64 MiB], `maxEntries: 50000`, `maxAnchors: 80000`, `maxAnchorsPerFile: 10000`; upper bounds: `maxFiles <= 50000`, `maxTotalBytes <= 536870912` [512 MiB], `maxEntries <= 500000`, `maxAnchors <= 500000`, `maxAnchorsPerFile <= 100000`).
- `languages`: Declarative registry for languages not bundled with Kankei's built-in Tree-sitter adapters (`src/languages.ts`). Each entry defines `id` (`^[a-z][a-z0-9._-]{0,31}$`), `extensions`, and optional `lspLanguageId`, `testPatterns` (safe suffix/glob patterns such as `_spec.rb` or `spec/**`), `manifestFiles`, and `comments` (`line`, `block`, `docLine`, `docBlock`, `lspDocSupport`, `skipDocCommentsForMentions`). Declaring a language here immediately integrates it into workspace indexing, `commentMentions`, `discover` (including `commentReferences`), Dense Mode `--audit` (`unlinkedFiles.sources`, `tests`, `configs`), `doctor`, `capture` (LSP), and `capture --scip`.
- A `calls` link is emitted only when `(service, method, route)` resolves to a unique handler. Dynamic routes, router prefixes, path parameters, and proxy rewrites are not guessed.
- Markdown heading slugs lowercase the heading text, strip punctuation outside letters/numbers/combining marks/spaces/hyphens/underscores, and replace whitespace runs with `-` (duplicates receive `-1`, `-2`, ...). Explicit `{#id}` / `{ #id }` attributes and inline HTML `<a id="...">` tags are also registered as heading targets.

## Behavior on Edits

Re-indexing tracks anchors in order: identical revision/range, unique quote match, unique surrounding context match, and unique AST `fingerprint` match (allowing pure function renames to auto-relocate with zero false positives). Unchanged file moves of the same format preserve path and IDs automatically.

For large repositories and agent hooks, `kankei check --fast` (also used by `kankei hook`, the GitHub Action by default, and MCP `check_drift({ fast: true })`) inspects only files referenced by durable links first—taking a zero-parse fast exit when linked file revisions are unchanged, parsing only modified linked files, and automatically falling back to a full workspace scan whenever a linked file is missing so unchanged file moves are still tracked.

When a linked definition's body changes (AST fingerprint changes), a linked heading's section body changes (section fingerprint changes), or a linked prose span/adjacent block context changes, attached durable links transition to `review`. Captured (`owner: "capture"`, from LSP or SCIP) links require reconfirmation whenever an endpoint file revision changes. Syntax errors suspend generated edges for that file while preserving durable links for review. Advisory workspace diagnostics on unlinked files are still reported without failing `kankei check --strict`.

## Optional Local Ollama Candidate Suggestions

Default relocation runs 100% locally using exact quotes, context similarity, and bigrams. If you want additional candidate lines for a drifted Markdown/text anchor (<= 16 KiB), you can explicitly invoke a local Ollama model:

```sh
kankei review
kankei suggest <ANCHOR_ID> --model <LOCAL_MODEL>
kankei review
```

Only `suggest` contacts `127.0.0.1:11434/api/generate`. The model proposes a line number; Kankei verifies that the line exists in the current file and leaves the anchor in `review` for confirmation.

## Adding a Custom Language Adapter (Without Modifying Kankei Core)

Users can add support for any language in their own environment using three composable layers (`src/languages.ts`, `src/external-adapter.ts`):

1. **Declarative workspace metadata (`kankei.config.json` `languages`)**: Shared in Git with teammates and CI; contains zero executable commands. Enables first-class indexing, generic string-aware comment extraction (`commentMentions` and `discover` `commentReferences`), Dense Mode `--audit` / `doctor` coverage of custom sources, tests, and manifests, and LSP `languageId` mapping.
2. **External Fact Adapter Protocol `0.1` (pull over stdio NDJSON)**: For full AST definitions, body `signature`/`fingerprint` rename tracking, cross-file `uses`/`imports` (`paths`), and scope-aware `comments`, register a trusted local adapter executable outside the repository in `~/.kankei/adapters.json` (or `$KANKEI_ADAPTERS_FILE`, or pass `--adapters-file FILE` / `kankei index -- CMD [ARGS...]`; pass `--no-adapters` to disable):

```json
{
  "kankeiAdapters": "0.1",
  "adapters": [
    {
      "name": "ruby",
      "formats": ["ruby"],
      "extensions": [".rb", ".rake"],
      "command": ["ruby", "/usr/local/bin/kankei-adapter-ruby"]
    }
  ]
}
```

   Kankei spawns each adapter once per indexing pass (`shell: false`, `cwd: workspaceRoot`) and exchanges newline-delimited JSON-RPC 2.0 messages (`initialize` → `adapter/extract` per uncached file → `shutdown` / `exit`), caching extracted facts in `.kankei/cache/parse-cache.json` keyed by file revision and adapter `name@version`. All offsets are 0-based half-open UTF-8 byte spans `[start, end)`. See [docs/protocol.md](protocol.md) for the full wire schema.
3. **Push & capture integrations**: External tools can push verified per-file facts via JSON-RPC `adapter/facts` (stored in `.kankei/cache/adapter-facts.json` and automatically invalidated on file revision changes) or inject durable `owner: "capture"` references via JSON-RPC `adapter/references`, `kankei capture` (LSP), `kankei capture --scip`, or MCP `create_link`.

For contributing a built-in Tree-sitter adapter directly to Kankei core, register the language in `src/languages.ts` and `scripts/build.mjs`, populate `Facts` in `src/code.ts` (and comment profiles in `src/comments.ts`), and test ambiguous matches, renames, UTF-8/CRLF/astral characters, syntax errors, and preservation of durable links.
