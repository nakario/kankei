# IFLP 0.3 Exchange Format

Open protocol draft. The keywords **MUST** and **MUST NOT** describe interoperability requirements for this version. IFLP has no dependency on any specific editor, database, or language model. See the machine-readable schema in [`schema/iflp.schema.json`](../schema/iflp.schema.json) (JSON Schema draft-07). Conformant 0.3 readers **MUST** also accept valid `0.2` snapshots.

## 1. What Is Exchanged

IFLP exchanges a UTF-8 JSON object scoped to a single workspace. The minimal valid document is:

```json
{"iflp":"0.3","resources":[],"anchors":[],"links":[],"diagnostics":[]}
```

| Key | Purpose |
| --- | --- |
| `iflp` | Format version (`"0.3"`; readers also accept `"0.2"`). Unknown versions **MUST NOT** be silently overwritten |
| `resources` | Workspace-relative path, revision digest, format, and byte size (one entry per path) |
| `anchors` | Persistent span identity and last confirmed binding per revision |
| `links` | Directed typed relations between two anchors |
| `diagnostics` | Warnings such as parse limits, syntax failures, or unresolved local URLs |
| `policy` | Optional digest of ignore rules and configuration used to build the workspace index |

The reference implementation (**Stayline**) uses two-layer storage:
- **Canonical Git-tracked linkbase**: `.iflp/links.json` (plus optional sharded `.iflp/links/*.json` files) stored as deterministically sorted, pretty-printed IFLP JSON containing only durable links (`human`, `agent`, `lsp`) and their referenced anchors and resources.
- **Local index cache (gitignored)**: `.iflp/index.json` containing both durable and auto-generated anchors/links for fast local navigation.

`stayline export` emits a portable subset of durable links and their endpoints in the same JSON format (recommended extension `.iflp` or `.json`).

## 2. Resources and Revisions

`path` **MUST** be relative to the workspace root using `/` separators. Absolute paths, empty segments, `.`, `..`, backslashes, control characters, and colons are **MUST NOT** be used. The reference implementation also rejects symlinks, `.git`/`.iflp` directories, and Windows reserved filenames. Consumers **MUST NOT** pass received paths directly to shell commands or execute them as URIs.

`revision` is `"sha256:"` followed by the 64-character lowercase hexadecimal SHA-256 digest of the raw file bytes without newline, Unicode, or BOM normalization. `size` is the exact byte length. `format` identifies the parser category (`python`, `typescript`, `tsx`, `javascript`, `go`, `rust`, `java`, `markdown`, `text`, `png`, `asset`). Revisions verify span location validity; they do not establish authorship or provenance trust.

## 3. Anchors

`id` is a persistent identifier within a workspace graph that is preserved across renames and moves when identity is confirmed (the reference implementation uses `a_` + UUID). `kind` is one of `definition`, `use`, `heading`, `paragraph`, `mention`, `url`, `request`, `selection`, `file`, or `region`. `label` is display text. A definition and each of its call sites have distinct anchor IDs.

`binding` records the last confirmed location. All binding kinds require `kind` and `revision`. The containing file path is stored on the anchor's `path`.

| `binding.kind` | Required fields | Semantics |
| --- | --- | --- |
| `text` | `start, end, exact, prefix, suffix` | 0-based half-open UTF-8 byte span `[start, end)` on character boundaries, 1–16,384 bytes |
| `rect` | `x, y, width, height` | Integer pixel rectangle from top-left origin of a PNG image (`width >= 1`, `height >= 1`, within bounds) |
| `file` | *(none)* | Entire file, format-agnostic |

The UTF-8 bytes of `exact` **MUST** equal the source file's bytes in `[start, end)`. `prefix` and `suffix` hold up to 96 UTF-8 bytes immediately before/after `exact`, truncated on UTF-8 character boundaries (empty string allowed at file boundaries). For example, in `😀x`, `x` is byte span `[4, 5)` (whereas UTF-16 LSP coordinates are `[2, 3)`).

`fingerprint` is optional. The reference implementation hashes the AST node type and declaration/call body with the declared identifier omitted. A fingerprint **MUST NOT** be treated as a globally unique permanent ID.

| `status` | Reader behavior |
| --- | --- |
| `resolved` | Navigable if current file revision and binding still match |
| `review` | Awaiting location confirmation; `candidates` contains proposed bindings and `reason` strings |
| `unresolved` | Target not found; retains last binding so users or agents can rebind explicitly |

`issue` optionally describes why an anchor is pending. Readers **MUST NOT** display a stale binding as a current file location. When a file disappears, its path may be absent from `resources`.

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
| `mentions` | Backtick identifier in prose to definition |
| `explains` / `specifies` | Explanation or specification to implementation |
| `illustrates` / `verifies` | Diagram/screenshot or test/checklist to target |

Custom relations matching `^[a-z][a-z0-9._-]{0,63}$` are allowed. `owner` distinguishes durable links (`human`, `agent`, `lsp`) from regenerable adapter links (`syntax`, `markdown`, `mentions`, `http`). Optional metadata fields:
- `evidence` (up to 2,000 chars): technical generation rationale
- `note` (up to 2,000 chars): human-readable rationale shown in Git PR diffs
- `reviewedBy` (up to 120 chars): reviewer identifier (`human`, `agent`, username, etc.)

`owner` and `reviewedBy` are informational labels, not cryptographic identity proofs.

## 5. State Transitions and Consistency

1. Readers **MUST** limit normal navigation to `active` links whose endpoints are both `resolved` and match the current file bytes on disk.
2. Updaters compute candidates from unchanged file moves, unique quotes, surrounding context, and unique AST fingerprints. Ambiguous matches **MUST** be handed to explicit review. Matching heuristics are outside interoperability requirements.
3. Active durable links attached to a modified, relocated-with-change, or unconfirmed anchor transition to `review`. Confirming a relocated anchor position and confirming whether the relation still holds **MUST** be separate steps. Returning a link to `active` re-verifies both current endpoints.
4. `retired` marks an ended relation excluded from navigation and pending review queues (deletion is a separate `unlink` operation). Re-indexing **MUST NOT** silently delete durable links.
5. The reference implementation uses a single-writer lockfile and atomic temp-file rename in `.iflp/`. Stale review tokens **MUST** be rejected with `revisionMismatch`.

## 6. Interoperability

`examples/shop/shop.iflp` is a valid portable linkbase example. Importing it into an existing index maps matching bindings to existing anchor IDs and links endpoints consistently. Conflicting IDs abort the import atomically. Global cross-repository ID uniqueness is not guaranteed.

The historical `0.1` test vector file (`scenario.json`) stores step-by-step fixtures rather than a workspace graph; `test/invariants.test.cjs` verifies `0.3` behavior against those vectors.

## Related Standards

- [XLink 1.1](https://www.w3.org/TR/xlink11/) — third-party links and external linkbases.
- [Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) — separating selectors, quotes, and state/revisions.
- [LSIF](https://microsoft.github.io/language-server-protocol/overviews/lsif/overview/) & [SCIP](https://github.com/sourcegraph/scip/blob/main/scip.proto) — precomputed code reference graphs.
- [Language Server Protocol 3.17](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) — rename edits vs. saved content confirmation.
