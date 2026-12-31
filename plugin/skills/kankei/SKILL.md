---
name: kankei
description: Maintain and verify cross-file links between code, specs, docs, tests, and screenshots using Kankei. Use ONLY in repositories that have `.kankei/links.json` (or `.kankei/links/`), or when the user explicitly asks to initialize, bootstrap, or troubleshoot Kankei.
---

# Kankei Agent Workflow

> **Prerequisite:** Before invoking any Kankei MCP tool or CLI command, verify that `.kankei/links.json` or `.kankei/links/` exists in the current repository. If neither exists and the user did not explicitly ask to initialize or bootstrap Kankei, **do not activate this workflow and do not call Kankei MCP tools**.

Kankei stores standoff links in `.kankei/links.json` (committed in Git) without modifying your source files. When code, docs, tests, or images change, Kankei deterministically detects drift using file hashes, UTF-8 byte spans, and AST fingerprints.

## 1. Before Editing Code or Docs (Impact Analysis)

Check what specs, tests, or screenshots depend on the code or document you are about to modify:

1. Call MCP `find_anchors` (with `path` or `query`) or `list_links` (with `locator`, `direction: "in"`).
2. Read the linked specs, tests, and docs before making behavioral changes.

## 2. After Editing (Detect & Resolve Drift)

1. Call MCP `check_drift` (or run `kankei check --strict`).
2. If any anchors or relations are pending:
   - Inspect each pending anchor and affected relation via `list_reviews`.
   - Update the corresponding spec, documentation, or test so it accurately reflects the new behavior.
   - If a span moved or was reworded, resolve the anchor position first via `accept_anchor` (`candidateIndex` or explicit `locator`).
   - Reload `list_reviews` to get the fresh link token, then call `decide_link` with `decision: "confirm"` (or `"retire"` if the relation is obsolete). Omit `note` on normal confirms to keep the existing durable contract note; pass `note` only if the contract itself changed or when retiring.
3. Re-run `check_drift` until `drifted: false`.

> **Durable notes:** When calling `create_link`, write a concise contract statement in `note` (what invariant must stay aligned between the two spans). On `decide_link`, omit `note` unless the contract itself changed or you are retiring the link—avoid overwriting the contract with one-off PR change logs.

## 3. Bootstrapping Links in a New Repository

When asked to connect existing specs/docs/tests to code:

1. Run `kankei init` (or `index_workspace`) to build the initial symbol & document index.
2. Identify high-value invariants (business rules, pricing/auth/billing logic, public API contracts, runbooks, critical tests).
3. Create concise, high-signal links using `create_link`:
   - `explains`: doc/spec paragraph -> code definition
   - `specifies`: requirement/ADR -> implementation
   - `verifies`: test/checklist -> code definition or requirement
   - `illustrates`: screenshot region (`image.png::xywh=x,y,w,h`) -> doc paragraph or UI code
4. Use human-readable locators: `path::symbol` (unique definition), `path::#heading-slug` (Markdown heading), `path::L10-L20` (line range), `path::unique quote`, `path::path` (file existence without content drift), `dir/` (directory existence), or `image.png::xywh=x,y,w,h`.
5. Keep link counts focused on invariants that must not silently drift. Avoid linking trivial boilerplate.

## CLI Fallback (when MCP is unavailable)

```sh
kankei init
kankei check --strict
kankei review
kankei accept <ANCHOR_ID> <TOKEN> 1
kankei confirm <LINK_ID> <TOKEN> --by agent
kankei link "docs/spec.md::unique quote" explains "src/pricing.py::amount" --owner agent --note "Payment rule wording must match amount() calculation"
```
