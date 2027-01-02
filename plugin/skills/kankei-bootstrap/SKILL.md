---
name: kankei-bootstrap
description: Bootstrap or incrementally expand Kankei links in a repository using discover_links (Layers 1-3) plus semantic AI review, starting with a small high-signal starter set and expanding only after value is proven.
---

# Kankei Bootstrap & Progressive Expansion Workflow

Use this skill when setting up Kankei in a repository for the first time, or when expanding link coverage after the initial starter links prove useful.

**Core principle: start small and high-signal.** Never flood a repository with dozens or hundreds of speculative links on day one—review fatigue kills adoption. Aim for **5 to 8 high-confidence starter links** first, prove value on real PRs, and expand in small batches later.

## 1. Diagnose the Repository

1. Run `kankei doctor --json` (or `kankei doctor`).
2. If `workspace.initialized` is `false`, run `kankei init` to create `.kankei/links.json` and `.kankei/.gitignore` (keeping `.kankei/cache/` ignored and `.kankei/links.json` tracked without editing the root `.gitignore`).
3. Check whether `.kankei/links.json` already has active links:
   - **0 links (`starter` mode)**: select a concise 5–8 link starter set across the repo's highest-impact contracts.
   - **Existing links (`expand` mode)**: propose the next 5–8 unlinked invariants (optionally scoped to a user-chosen subsystem via `pathPrefix`).

## 2. Run Deterministic Discovery (`discover_links`) & Semantically Review Candidates

1. Call MCP `discover_links` (default `limit: 8`) — or run `kankei discover --json` — to gather precision-ranked candidates from:
   - **Shared contract tokens**: env vars, namespaced event/config keys, CLI flags, build constraints.
   - **Format-aware cross-references**: Sphinx/RST roles, Javadoc/Rustdoc/qualified backticks, and 1-hop internal implementations.
   - **Git co-change history**: doc+code pairs that historically changed together in small commits.
2. **Critically review every candidate yourself** by inspecting the actual doc section and code definition:
   - **Drop false positives or trivial links** (e.g., coincidental token overlap, stale examples, boilerplate getters).
   - **Verify anchor granularity**: prefer focused `#heading` sections (monitored via section-body fingerprints), requirement-ID locators (`path::req=FR-001` or `path::FR-001` for `FR-###` / `REQ-###` definitions), specific claim paragraphs (`path::L10-L15`), AST definitions (`path::symbol` or `path::symbol@L<line>` for non-unique symbols, including functions, classes, `var`/`const`/`struct`/`enum`), and **whole structured manifest sections** (`package.json::scripts`, `Cargo.toml::dependencies`, `action.yml::inputs`) rather than cherry-picking a single line like `"format:check"` out of a multi-command list.
   - **Choose the right directory/file anchor**: never use existence-only `dir/` for a doc table or catalog that enumerates files (it ignores file additions, removals, and edits). Use `dir::entries` (or `dir/*`) to detect added/removed files in a directory, and link individual files (`examples/foo.ope`) when the doc specifies a file's behavior or output. Avoid whole-file links for large source files unless truly appropriate.
   - **Check rendered web pages & UI components (`report.webPages`)**: `discover_links` intentionally lists `.tsx`/`.jsx`/`.html` files without guessing semantic UI links. Inspect any high-value UI/page copy (whether product/checkout copy such as *"Total includes shipping"* or in-app documentation pages), call `find_anchors(path: "...")` to get `#section-id` locators, and propose links from specific page sections (`file.tsx::#section-id`, `file.html::#section-id`, or line ranges) to the backing implementation.
   - **Review code-comment references (`report.commentReferences`) selectively**: Plain natural-language comments explaining nearby code do not need links. Focus only on cross-file or distant comments (especially in languages/contexts without native LSP doc-link support such as Python docstrings, TS/JS backticks or unimported `{@link}`, and normal `//`/`#` comments across all languages) where the comment states an **invariant, assumption, or sync requirement** (e.g., *"must match"*, *"assumes"*, *"keep in sync"*). Drop casual mentions/examples, disambiguate `candidateTargets` from surrounding code context when multiple symbols match, and for pure editor navigation without CI drift gating recommend `"commentMentions": true` in `kankei.config.json` instead of polluting `.kankei/links.json`.
   - **Supplement with 1–3 semantic invariants** that static heuristics missed — especially behavioral assertions in docs (*"by default"*, *"does not support"*, *"minimum"*, *"always"*, *"in the following order"*). Use MCP `find_anchors` to confirm exact locators.
   - **Rewrite each `note`** into a crisp, PR-reviewable contract statement (why drifting these two spans would break users).

## 2b. Spec-Driven Development (SDD) Presets (Spec Kit / Kiro / OpenSpec)

When `kankei doctor` or `discover_links` detects an SDD layout (`workspace.sdd` / `sddPresets` is non-empty):

| Preset | Tool | Detected Spec Layout |
| --- | --- | --- |
| `spec-kit` | GitHub Spec Kit | `.specify/specs/<feature>/spec.md`, `.specify/memory/constitution.md`, `specs/<feature>/spec.md` |
| `kiro` | AWS Kiro | `.kiro/specs/<feature>/requirements.md`, `.kiro/steering/*.md` |
| `openspec` | OpenSpec | `openspec/specs/<feature>/spec.md` (primary), `openspec/changes/<change>/` (secondary) |
| `sdd` | Any SDD layout | All detected SDD specs across the above tools |

1. Scope discovery with `discover_links({ preset: "sdd" })` (or `preset: "spec-kit" | "kiro" | "openspec"`, CLI: `kankei discover --preset sdd`).
2. Prefer requirement-ID locators (`specs/001-checkout/spec.md::req=FR-001` or `specs/001-checkout/spec.md::FR-001`) with `specifies` toward implementing symbols and `verifies` from regression tests — keeping zero inline tags (`// @impl ...`) in source files.
3. For multi-feature SDD repos, group links by feature shard (`--shard <feature>` -> `.kankei/links/<feature>.json`) using each candidate's `suggestedShard`.

## 3. Present a Concise Review Table Before Writing

Present a short table (**5–8 links**, never a wall of links) to the user before creating links (unless the user explicitly asked to apply directly):

| # | Source (`from`) | Relation | Target (`to`) | Why / Contract (`note`) |
| --- | --- | --- | --- | --- |

For monorepos or multi-feature SDD repos, suggest `--shard <domain-or-feature>` so links live in `.kankei/links/<domain-or-feature>.json`.

## 4. Apply Approved Links & Verify Zero Drift

1. Call MCP `create_link` (or `kankei link ... --owner agent --note "..."`) ONLY for user-approved links.
2. Run MCP `check_drift` (`fast: true`) or `kankei check --fast --strict` and verify 0 pending anchors and 0 pending relations.
3. Remind the user to commit `.kankei/links.json` (and `.kankei/links/*.json` if sharded) plus `.kankei/.gitignore`, and optionally add the Kankei GitHub Action workflow.
4. Note how to expand later: once these starter links prove useful on PRs, run `discover_links` (or `kankei discover --path <dir>` / `--preset sdd`) again — already-linked pairs are automatically skipped so the next high-value batch (including co-linked translations such as `README.ja.md` and tests pointing at the same code symbols) surfaces cleanly. Whenever one side drifts later, `review`, PR comments, and hooks automatically surface co-linked peers sharing the same endpoint.
