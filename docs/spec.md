# Kankei 0.3 Exchange Format

Open format draft specifying the `"kankei": "0.3"` JSON exchange format (versioned independently from Kankei CLI and editor release versions). The keywords **MUST** and **MUST NOT** describe interoperability requirements for this format version. Kankei has no dependency on any specific editor, database, or language model. See the machine-readable schema in [`schema/kankei.schema.json`](../schema/kankei.schema.json) (JSON Schema draft-07).

## 1. What Is Exchanged

Kankei exchanges a UTF-8 JSON object scoped to a single workspace. The minimal valid document is:

```json
{"kankei":"0.3","resources":[],"anchors":[],"links":[],"diagnostics":[]}
```

| Key | Purpose |
| --- | --- |
| `kankei` | Format version (`"0.3"`). Unknown versions **MUST NOT** be silently overwritten |
| `resources` | Workspace-relative path, revision digest, format, and byte size (one entry per path) |
| `anchors` | Persistent span identity and last confirmed binding per revision |
| `links` | Directed typed relations between two anchors |
| `diagnostics` | Warnings such as parse limits, syntax failures, or unresolved local URLs |
| `policy` | Optional digest of ignore rules and configuration used to build the workspace index |

Kankei uses two-layer storage:
- **Canonical Git-tracked linkbase**: `.kankei/links.json` (plus optional sharded `.kankei/links/*.json` files and `.kankei/.gitignore`) stored as deterministically sorted, pretty-printed Kankei JSON containing only durable links (`human`, `agent`, `capture`) and their referenced anchors and resources.
- **Local cache directory (gitignored via `.kankei/.gitignore`)**: `.kankei/cache/` containing `.kankei/cache/index.json` (both durable and auto-generated anchors/links for fast local navigation), incremental parse cache, lockfile, and atomic temp files.

`kankei export` emits a portable subset of durable links and their endpoints in the same JSON format (recommended extension `.kankei` or `.json`).

## 2. Resources and Revisions

`path` **MUST** be relative to the workspace root using `/` separators. Absolute paths, empty segments, `.`, `..`, backslashes, control characters, and colons are **MUST NOT** be used. The reference implementation also rejects symlinks, `.git`/`.kankei` directories, and Windows reserved filenames. Consumers **MUST NOT** pass received paths directly to shell commands or execute them as URIs.

`revision` is `"sha256:"` followed by the 64-character lowercase hexadecimal SHA-256 digest of the raw file bytes without newline, Unicode, or BOM normalization. `size` is the exact byte length. `format` identifies the parser category: built-in categories (`python`, `typescript`, `tsx`, `javascript`, `go`, `rust`, `java`, `markdown`, `text`, `png`, `jpeg`, `webp`, `asset`, `directory`) or custom lowercase language identifiers (`^[a-z][a-z0-9._-]{0,31}$`) declared via `kankei.config.json` `languages` or external adapters. Directory resources use `format: "directory"`, `size: 0`, and the fixed revision digest of `"directory"`. Revisions verify span location validity; they do not establish authorship or provenance trust.

## 3. Anchors

`id` is a persistent identifier within a workspace graph that is preserved across renames and moves when identity is confirmed (the reference implementation uses `a_` + UUID). `kind` is one of `definition`, `use`, `heading`, `paragraph`, `mention`, `url`, `request`, `selection`, `file`, `path`, `directory`, or `region`. `label` is display text. A definition and each of its call sites have distinct anchor IDs.

`binding` records the last confirmed location. Content-bound kinds (`text`, `rect`, `file`, and extension bindings) require `kind` and `revision`; existence-bound kinds (`path`, `directory`) require only `kind`. The containing file or directory path is stored on the anchor's `path`.

| `binding.kind` | Required fields | Semantics |
| --- | --- | --- |
| `text` | `revision, start, end, exact, prefix, suffix` | 0-based half-open UTF-8 byte span `[start, end)` on character boundaries, 1–16,384 bytes |
| `rect` | `revision, x, y, width, height` | Integer pixel rectangle from top-left origin of an orientation-corrected PNG, JPEG, or WebP image (`width >= 1`, `height >= 1`, within bounds) |
| `file` | `revision` | Entire file contents, format-agnostic (drifts when file bytes change) |
| `path` | *(none)* | File path/existence only (does not drift when file bytes change; transitions to `review`/`unresolved` on rename, move, or deletion) |
| `directory` | *(none; optional `revision`)* | Without `revision`: directory path/existence only (ignores files inside; reviews rename, move, or deletion). With `revision`: directory entry-list digest (drifts when direct child entries are added, removed, or renamed) |

The UTF-8 bytes of `exact` **MUST** equal the source file's bytes in `[start, end)`. `prefix` and `suffix` hold up to 96 UTF-8 bytes immediately before/after `exact`, truncated on UTF-8 character boundaries (empty string allowed at file boundaries). For example, in `😀x`, `x` is byte span `[4, 5)` (whereas UTF-16 LSP coordinates are `[2, 3)`).

`fingerprint` is optional. The reference implementation hashes the AST node type and declaration/call body with the declared identifier omitted. A fingerprint **MUST NOT** be treated as a globally unique permanent ID.

| `status` | Reader behavior |
| --- | --- |
| `resolved` | Navigable if current file/directory and binding still match |
| `review` | Awaiting location confirmation; `candidates` contains proposed bindings (with optional `path` for cross-path moves) and `reason` strings |
| `unresolved` | Target not found; retains last binding so users or agents can rebind explicitly |

`issue` optionally describes why an anchor is pending. Readers **MUST NOT** display a stale binding as a current file location. When a file disappears, its path may be absent from `resources`.

### Extension Bindings and Forward Compatibility

The core binding kinds defined by this specification are `text`, `rect`, `file`, `path`, and `directory`. Future formats (such as PDF page regions or audio/video time ranges) may introduce additional `binding.kind` values matching `^[a-z][a-z0-9._-]{0,63}$` (excluding `text`, `rect`, `file`, `path`, and `directory`). Extension bindings **MUST** include `kind` and `revision`, may carry arbitrary format-specific JSON fields, and **MUST** be attached to anchors with `anchor.kind` set to `region` or `selection`.

Tools encountering an unrecognized extension `binding.kind` within a supported `kankei` format version **MUST** follow these rules:

1. **Lossless preservation**: Consumers and updaters **MUST** accept and preserve the unknown binding object (including all extension fields) intact across loads, saves, linkbase syncs, and exports, rather than rejecting or stripping it.
2. **Revision verification**: Readers and validators **MUST** still verify that the target file exists and that `binding.revision` matches the current file bytes; sub-file coordinates are not interpreted.
3. **No silent carry-over on edits**: Unchanged file moves (identical `revision`) preserve the anchor as `resolved`. When file bytes change (`revision` mismatch), an updater that does not support that `binding.kind` **MUST NOT** guess or carry over old coordinates; it **MUST** retain the previous `binding`, set the anchor to `unresolved`, and transition attached active durable links to `review`.
4. **Reader fallback**: Interactive readers that cannot render an unknown sub-file `binding.kind` **MUST** explicitly indicate that sub-file display is unsupported and fall back to opening the whole file (provided the file revision still matches).
5. **Version boundary**: Adding an extension `binding.kind` is forward-compatible within a `kankei` format version. Breaking changes to core binding semantics (such as changing `start`/`end` byte units or required core fields) require incrementing the top-level `kankei` version, and unknown `kankei` versions **MUST NOT** be silently overwritten.

## 4. Links

```json
{
  "id": "l_1",
  "source": "a_rule",
  "target": "a_amount",
  "rel": "explains",
  "owner": "agent",
  "status": "active",
  "note": "Billing guide paragraph must stay aligned with amount()",
  "reviewedBy": "agent"
}
```

`source` and `target` **MUST** be distinct existing anchor IDs. Reverse traversal uses the same record without duplicating edges. `id` is unique within `links`, and duplicate `(source, target, rel, owner)` tuples are **MUST NOT** be stored.

| `rel` | Direction |
| --- | --- |
| `references` | Use site to definition, or document link to target |
| `calls` | API request to server handler |
| `mentions` | Backtick identifier or comment reference in prose/code comments to definition or file |
| `explains` / `specifies` | Explanation or specification to implementation |
| `illustrates` / `verifies` | Diagram/screenshot or test/checklist to target |

Custom relations matching `^[a-z][a-z0-9._-]{0,63}$` are allowed. `owner` distinguishes durable links (`human`, `agent`, `capture`) from regenerable adapter links (`syntax`, `markdown`, `mentions`, `http`). Optional metadata fields:
- `evidence` (up to 2,000 chars): technical generation rationale
- `note` (up to 2,000 chars): durable human- and agent-readable contract statement describing what must stay aligned (shown in reviews, hooks, UIs, and Git PR diffs; preserved across confirmations unless updated)
- `reviewedBy` (up to 120 chars): reviewer identifier (`human`, `agent`, username, etc.)

`owner` and `reviewedBy` are informational labels, not cryptographic identity proofs.

## 5. State Transitions and Consistency

1. Readers **MUST** limit normal navigation to `active` links whose endpoints are both `resolved` and match the current file bytes on disk.
2. Updaters compute candidates from unchanged file moves, unique quotes, surrounding context, and unique AST fingerprints. Ambiguous matches **MUST** be handed to explicit review. Matching heuristics are outside interoperability requirements.
3. Active durable links attached to a modified, relocated-with-change, or unconfirmed anchor transition to `review`. Confirming a relocated anchor position and confirming whether the relation still holds **MUST** be separate steps. Returning a link to `active` re-verifies both current endpoints.
4. `retired` marks an ended relation excluded from navigation and pending review queues (deletion is a separate `unlink` operation). Re-indexing **MUST NOT** silently delete durable links.
5. The reference implementation uses a single-writer lockfile and atomic temp-file rename in `.kankei/cache/`. Stale review tokens **MUST** be rejected with `revisionMismatch`.

## 6. Interoperability

`examples/shop/shop.kankei` is a valid portable linkbase example. Importing it into an existing index maps matching bindings to existing anchor IDs and links endpoints consistently. Conflicting IDs abort the import atomically. Global cross-repository ID uniqueness is not guaranteed.

The historical `0.1` test vector file (`scenario.json`) stores step-by-step fixtures rather than a workspace graph; `test/invariants.test.cjs` verifies `0.3` behavior against those vectors.

## 7. Design Rationale: Why Not W3C Web Annotation Data Model Directly?

To avoid reinventing standards unnecessarily, Kankei examined adopting the [W3C Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) (WADM) directly for anchor selectors (`SpecificResource`, `TextQuoteSelector`, `TextPositionSelector`, `FragmentSelector`, `State`). Kankei borrows WADM's conceptual separation of quotes (`exact`/`prefix`/`suffix`), coordinates, and revision state, but deliberately defines its own minimal JSON schema rather than serializing anchors as WADM:

1. **Coordinate unit conflict**: WADM's `TextPositionSelector` measures Unicode character offsets (often over normalized text), whereas Kankei binds unnormalized UTF-8 byte spans `[start, end)` so anchors align directly with SHA-256 raw-byte revisions, Tree-sitter byte offsets, and zero-conversion validation across languages. Reusing `TextPositionSelector` with UTF-8 byte offsets would violate WADM semantics; switching to character offsets would introduce conversion overhead and mismatch risks.
2. **No standard content-hash state**: WADM defines `TimeState` and `HttpRequestState`, not cryptographic file-digest states (`sha256:...`), so deterministic Git/CI drift checks would require custom extensions regardless.
3. **Git PR diff and AI agent ergonomics**: Representing both byte span and quote context plus revision state using WADM's nested JSON-LD `SpecificResource` / multi-selector arrays significantly inflates line count and nesting, degrading human PR diff review of `.kankei/links.json` and increasing token overhead for MCP agents.
4. **Bidirectional graph & drift-review model**: Kankei stores a workspace graph of persistent shared anchor IDs with AST `fingerprint`, `candidates`, and separate location/meaning `review` workflows rather than standalone Body→Target annotations. Adopting WADM syntax for selectors alone would not make `.kankei/links.json` directly interoperable with existing WADM clients.
5. **Interoperability boundary**: If WADM interoperability is needed in the future, it belongs in a dedicated export/conversion adapter (which can explicitly convert UTF-8 byte spans to WADM character offsets and emit JSON-LD) rather than complicating the canonical Git-tracked linkbase format.

## Related Standards

- [XLink 1.1](https://www.w3.org/TR/xlink11/) — third-party links and external linkbases.
- [Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) — conceptual inspiration for separating selectors, quotes, and state/revisions (not adopted directly; see Section 7).
- [LSIF](https://microsoft.github.io/language-server-protocol/overviews/lsif/overview/) & [SCIP](https://github.com/sourcegraph/scip/blob/main/scip.proto) — precomputed code reference graphs.
- [Language Server Protocol 3.17](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) — rename edits vs. saved content confirmation.
