# Code Comment Linking & LSP Complement

Code comments fall into two distinct worlds: **official rich documentation comments** (which some language servers already resolve) and **plain inline/block comments or unstructured docstrings** (which language servers almost never link).

Kankei complements native LSPs rather than duplicating them, using a two-layer strategy:

1. **Mechanical cache-layer navigation (`"commentMentions": true`)**: Deterministically links backticked identifiers, qualified symbols, Sphinx roles, unimported JSDoc `{@link}` targets, and workspace file paths inside code comments into `.kankei/cache/index.json` (`owner: "mentions"`), powering Go to Definition and Find References via `kankei lsp`, VS Code, and `kankei links` without polluting `.kankei/links.json`.
2. **Mechanical candidate extraction → AI / human semantic review (`discover_links`)**: Surfaces cross-file or invariant-bearing code-comment references in `DiscoverReport.commentReferences` (including ambiguous `candidateTargets` for AI disambiguation) so only true assumptions/contracts are promoted to durable `.kankei/links.json` links for CI drift detection.

---

## Language Support Matrix (Rich Doc Formats & LSP Coverage)

### Tier 1 — Official Rich Doc Syntax + Mature LSP Support

For doc comments in these languages, native LSPs already provide Go to Definition, Rename, and broken-link diagnostics. Kankei **defers Tier 1 doc comments to the native LSP** during `"commentMentions": true`, while still handling **normal comments (`//`, `/* */`)** and surfacing **strong behavioral-invariant doc comments** in `discover_links` (since LSP only tracks symbol existence/renames, not implementation-body semantic drift).

| Language | Official Doc Syntax | Native LSP Support | Remaining Gaps Kankei Fills |
| --- | --- | --- | --- |
| **Rust** (adapter built-in) | `///`, `//!` (Rustdoc `[Foo]`, `` [`Foo::bar`] ``) | `rust-analyzer` (definition, hover, rename) + `rustdoc::broken_intra_doc_links` | Normal `//` comments, cross-language/non-code refs, semantic drift |
| **Go** (adapter built-in) | Leading `//` on declarations (Go 1.19+ `[Name]`, `[pkg.Name]`) | `gopls` (definition, hover, references, rename from doc links) | In-function `//` comments, backticked `` `sym` ``, unimported packages, semantic drift |
| **Java** (adapter built-in) | `/** */` (`{@link}`, `@see`), JDK 23+ `///` Markdown `[Class#m]` | `jdtls` / IntelliJ + DocLint | Normal `//` / `/* */` comments, non-code refs, semantic drift |
| **C#** | `///` XML Doc `<see cref="..."/>` | Roslyn / C# Dev Kit (definition, references, rename, CS1574) | Normal `//` comments, semantic drift |
| **Dart** | `///` dartdoc `[Symbol]`, `@docImport` | Dart Analysis Server + `comment_references` lint | Normal `//` comments, semantic drift |
| **Swift** | `///` DocC `` ``Symbol`` `` | `sourcekit-lsp` (DocC symbol link definition & diagnostics) | Normal `//` comments, semantic drift |

### Tier 2 — De Facto Doc Syntax with Structural LSP Gaps

| Language | Doc Syntax | Native LSP Limitations | How Kankei Complements |
| --- | --- | --- | --- |
| **TypeScript / JavaScript** (adapter built-in) | `/** */` JSDoc / TSDoc (`{@link}`, `@see`) | `tsserver` / `vtsls` / `tsgo` cannot resolve unimported cross-file `{@link}` targets; `tsc` does not warn on broken `{@link}`; backticks `` `sym` `` and `//` comments are ignored | Extracts backticked symbols in both JSDoc and normal comments, plus **unimported** `{@link}` / `@see` targets (skipping local/imported `{@link}` already handled by TS LSP) |
| **Kotlin** | `/** */` KDoc `[Symbol]` | Strong in IntelliJ; uneven across standalone LSP clients | Normal comments & LSP-editor consistency |
| **PHP** | `/** */` PHPDoc (`@see`, `{@link}`) | Type tags are strong; `@see` FQSEN navigation/rename varies across servers | Normal comments & cross-file references |
| **Lua** | `---` LuaCATS (`---@see`, Markdown links) | Supported by LuaLS; plain `--` comments ignored | Normal `--` comments |

### Tier 3 — No Official Cross-Reference Spec or Minimal LSP Comment Linking

| Language | Current Comment / Doc Ecosystem | Native LSP Coverage | How Kankei Complements |
| --- | --- | --- | --- |
| **Python** (adapter built-in) | PEP 257 docstrings (Sphinx `:func:` / Google / NumPy / Markdown) + `#` comments | `pyright` / `basedpyright` / `pylsp` / `ty` / `pyrefly` do not provide docstring symbol Go to Definition, Rename, or CI broken-link checks | **Highest value**: extracts backticks `` `sym` ``, RST `` ``sym`` ``, Sphinx roles (`:func:`, `:class:`, `:meth:`, `:attr:`, `:data:`, `:exc:`, `:obj:`, `:mod:`), qualified names, and file paths in both docstrings and `#` comments |
| **C / C++** | Doxygen (`@ref`, `\see`) + `//`, `/* */` | `clangd` has heuristic Go to Definition on some comment words, but no Find References, Rename, or broken-link checks | Cross-file navigation & contract drift detection |
| **Ruby** | YARD / RDoc (`#` comments) | `ruby-lsp` does not resolve YARD cross-references | Comment references & contract drift detection |
| **Elixir / Zig / Shell / SQL / Configs** | ExDoc / `///` / plain `#` or `--` comments | Minimal or no LSP comment-link support | Explicit links and backticked file/symbol references |

---

## Why Mechanical + AI Hybrid (and Not Plain Prose Coverage)

Plain natural-language comments usually explain the lines immediately next to them and **do not need links**. For that reason, code comments are intentionally excluded from Dense Mode coverage denominators (`kankei coverage`).

Instead, Kankei targets explicit reference signals inside comments (especially backticked identifiers like `` `normalizePath` ``, qualified names like `` `Tax.calculate` ``, Sphinx roles like `` :func:`pricing.amount` ``, and file paths like `` `docs/rules.md` ``) and separates two goals:

### 1. Navigation & Reverse Lookup (Mechanical, Non-Durable)

Enable opt-in cache-layer comment mention indexing in `kankei.config.json`:

```json
{
  "commentMentions": true
}
```

When enabled, `kankei index` parses code comments with Tree-sitter (`src/comments.ts`, `src/code.ts`) and resolves unique matches in `src/adapters.ts`:

- **Language-aware deferral**: Skips Tier 1 doc comments (Rust `///`/`//!`, Go leading declaration `//`, Java `/** */`/`///`) and skips TS/JS JSDoc `{@link}`/`@see` when the symbol is already declared or imported in the same file.
- **Noise filtering**:
  - Masks fenced code blocks (` ```...``` `) inside docstrings and block comments.
  - Excludes the enclosing or immediately following declaration's own name, parameters, and local variable bindings.
  - Excludes language keywords, primitive/stdlib names, and generic words (`config`, `result`, `value`, etc.) for unqualified bare names.
  - Resolves unique bare symbols, qualified `Class.method` / `Struct::fn` / `module.fn` / `pkg.Func` symbols, and existing workspace file paths silently (without spamming ambiguity diagnostics).
- **Zero linkbase pollution**: Edges live in `.kankei/cache/index.json` (`owner: "mentions"`, `rel: "mentions"`) and immediately work in `kankei lsp` (`textDocument/definition` and `textDocument/references`), VS Code, and `kankei links`.

### 2. Drift Protection for Implicit Contracts (Mechanical Candidates → AI Review → Durable Links)

Automatically persisting every comment mention into `.kankei/links.json` causes review fatigue because casual examples (e.g., `// e.g. \`parseCode\``) should not block CI.

Instead, `kankei discover` and MCP `discover_links` run a precision-ranked scan and return `commentReferences` in `DiscoverReport`:

- Prioritizes **cross-file targets**, **comment-only coupling** (symbols not already directly called in the enclosing function), **LSP-gap contexts** (normal comments, Python docstrings, TS backticks/unimported links), and **contract/invariant cues** (`must match`, `keep in sync`, `assumes`, `depends on`, `invariant`, `workaround for`, `前提`, `同期`, `一致`, etc.).
- Even in Tier 1 languages (Rust/Go/Java), surfaces doc comments with **strong contract cues** so semantic-drift-sensitive assumptions can be guarded against target implementation changes.
- When a contract-bearing comment references an **ambiguous** symbol (2–5 candidate definitions), returns `candidateTargets` alongside `commentExcerpt` so an AI agent (`kankei-bootstrap`) can disambiguate it from context and promote only real invariants to `.kankei/links.json` with a clear `note`.

### 3. Custom & Non-Built-In Languages

Languages outside Kankei's 6 built-in Tree-sitter adapters can opt into both layers without modifying Kankei core (see [docs/adapters.md](adapters.md)):

- **Declarative `kankei.config.json` `languages[].comments`**: Declare `line`, `block`, `docLine`, `docBlock`, and `lspDocSupport` (`"full"` / `"partial"` / `"none"`). Kankei's built-in string-aware scanner (`extractGenericCodeComments` in `src/comments.ts`) extracts comment blocks, defers Tier 1 doc comments when `lspDocSupport: "full"`, and feeds them into both `commentMentions` and `discover_links` (`commentReferences`).
- **External Fact Adapter Protocol `0.1`**: An external adapter can return AST-accurate `comments` (with `localExcluded` / `calledInScope` for scope-aware filtering) or pre-extracted `commentMentions` for language-specific doc syntax (e.g. C# XML `<see>`, Swift DocC, Doxygen `@ref`, YARD `{Symbol}`).
