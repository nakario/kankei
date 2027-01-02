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
   - When many anchors/relations drift at once (especially in **dense mode**), use `batch_resolve_reviews` to resolve anchors and confirm/retire links in a single call.
3. If `.kankei/coverage.json` exists with `"mode": "dense"`, also run `inspect_coverage` on edited docs (Markdown, RST, AsciiDoc, text, HTML, JSX, TSX) to link newly added or rewritten segments via `batch_create_links`, mark non-claim glue text as `exempt`, or escalate unresolvable claims as `needs-human` via `mark_coverage` (see the `kankei-dense` skill).
4. Re-run `check_drift` until `drifted: false`.

> **Durable notes:** When calling `create_link` (or `batch_create_links`), write a concise contract statement in `note` (what invariant must stay aligned between the two spans). On `decide_link` / `batch_resolve_reviews`, omit `note` unless the contract itself changed or you are retiring the link—avoid overwriting the contract with one-off PR change logs.

## 3. Bootstrapping Links in a New Repository

When asked to connect existing specs/docs/tests to code:

1. Run `kankei init` (or `index_workspace`) and `discover_links` (see the `kankei-bootstrap` skill for the full discovery workflow).
2. **Start small and high-signal (5–8 links first)**: never flood a repository with dozens of links on day one. Prove value on real PRs, then expand in small batches.
3. Create concise, high-signal links using `create_link`:
   - `explains`: doc/spec section -> code definition, manifest section, or example file
   - `specifies`: requirement/ADR -> implementation or manifest section
   - `verifies`: test/checklist -> code definition or requirement
   - `illustrates`: screenshot region (`image.png::xywh=x,y,w,h`) -> doc paragraph or UI code
4. Use human-readable locators:
   - Code / docs: `path::symbol` (unique definition), `path::#heading-slug` (Markdown/RST/AsciiDoc heading), `path::req=FR-001` or `path::FR-001` (requirement ID definition), `path::L10-L20` (line range), `path::unique quote`
   - Web pages & UI components (`.tsx` / `.jsx` / `.html` / `.htm`): `file.tsx::#section-id` (or `#section-id@L<line>` when duplicated) for `<section id="...">`, `data-section="..."`, `case "...":`, `{ id: "..." }`, or HTML headings — treat rendered UI copy (e.g. checkout/shipping text, pricing banners, in-app docs) as first-class link sources alongside Markdown docs
   - Structured manifests (JSON / YAML / TOML): `package.json::scripts`, `Cargo.toml::dependencies`, `action.yml::inputs` (or `file::#section`)
   - Files & directories: `path` (whole-file content hash), `path::path` (file existence only), `dir/` (directory existence only), `dir::entries` or `dir/*` (directory entry list — drifts when files are added/removed/renamed)
   - Images: `image.png::xywh=x,y,w,h`
5. **Avoid common anti-patterns**:
   - **Never cherry-pick a single line from a manifest or command list**: if a doc lists multiple scripts or config keys (e.g. `npm test`, `npm run lint`, `npm run format:check`, `npm run build`), link to the enclosing section (`package.json::scripts` or a line range), not a single unique-looking line like `"format:check"`.
   - **Never use `dir/` (existence-only) for file catalogs or example tables**: `dir/` ignores added, removed, and edited files. Use `dir::entries` (or `dir/*`) to guard directory membership, and link individual files (`examples/foo.ope`) whenever the doc describes specific file behavior or expected output.
   - **Avoid linking an entire multi-section page component function**: when a `.tsx`/`.jsx`/`.html` file renders multiple sections or pages, use `find_anchors(path: "...")` to pick a specific `#section-id` (or `L10-L25` / quote) so edits to unrelated sections do not cause false drift.
   - **Do not link routine nearby-code comments**: plain natural-language comments explaining adjacent lines do not belong in `.kankei/links.json`. Link code comments durably only when they reference another file or distant symbol with an assumption/invariant that would silently rot if the target changes (and use `"commentMentions": true` in `kankei.config.json` for cache-layer LSP navigation on backticked comment identifiers).

## CLI Fallback (when MCP is unavailable)

```sh
kankei init
kankei check --strict
kankei review
kankei accept <ANCHOR_ID> <TOKEN> 1
kankei confirm <LINK_ID> <TOKEN> --by agent
kankei link "docs/spec.md::unique quote" explains "src/pricing.py::amount" --owner agent --note "Payment rule wording must match amount() calculation"
```
