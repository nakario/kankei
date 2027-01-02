---
name: kankei-dense
description: Run Kankei in dense (segment-level coverage) mode with an AI agent — systematically link every factual segment (sentences, list items, table rows, and UI text) across docs (Markdown, RST, AsciiDoc, text, HTML, JSX, TSX), mark non-claim glue text as exempt, escalate unresolvable claims to humans for hints, and batch-resolve drift after edits.
---

# Kankei Dense Mode (Segment-Level Coverage Workflow)

Use this skill when the user wants **high-density, segment-level traceability** (or when `.kankei/coverage.json` has `"mode": "dense"`) so subtle documentation or UI copy drift is never missed.

Unlike `kankei-bootstrap` (which starts with 5–8 coarse block links for manual human review), **dense mode assumes an AI agent handles link creation and ongoing drift maintenance** via batch MCP tools.

## 1. Inspect Current Segment Coverage

1. If Kankei is not initialized yet, run `kankei init --dense`.
2. Call MCP `inspect_coverage` (defaults to `granularity: "segment"`, `status: "uncovered"`, `limit: 50`).
   - Optionally scope to a file or directory with `path` (e.g. `docs/`, `README.md`, `site/index.html`, `src/pages/Checkout.tsx`).
   - Segments cover individual sentences, list items, table rows, and visible HTML/JSX/TSX UI copy. Code comments are intentionally excluded from coverage denominators (most explain adjacent lines); evaluate cross-file or invariant-bearing code comments selectively via `discover_links` (`commentReferences`) instead.
   - Note that in `segment` granularity, **heading links (`#heading`), whole-file links, and multi-segment block links do not count as covering individual segments** (`blockOnlyLinkIds` flags segments that only have a coarse block link so you can split them into segment-level links).
3. If `staleAnnotations` is non-empty, the underlying segment text changed or was removed. Re-evaluate the newly uncovered segment(s) and call `clear_coverage({ pruneStale: true })` once handled.

## 2. Classify and Resolve Each Uncovered Segment

Work through uncovered segments file by file (or in batches of 10–25 segments):

1. **Verifiable claim / behavior / UI copy → Link it**:
   - Search the codebase for the implementing symbol, config section, manifest key, test, or constant.
   - Use the segment's `locator` from `inspect_coverage` (`path::unique quote` or `path::bytes=start,end`) as `from`.
   - Call `batch_create_links` to persist links in batches with a concise contract `note` and `owner: "agent"`.
   - Prefer focused targets (`src/pricing.py::amount`, `package.json::scripts`, `dir::entries`, `test/pricing.test.ts::L10-L25`).
2. **Non-claim glue text / narrative framing → Mark `exempt`**:
   - Examples: greetings, section transitions (*"In this section, we cover..."*), stylistic filler, or pure rhetorical framing with no verifiable contract.
   - Call `mark_coverage` with `status: "exempt"` and a brief `reason`.
   - Safe by design: if the segment is later edited into a real claim, `.kankei/coverage.json` detects the text change and automatically returns it to `uncovered`.
3. **Cannot be resolved by AI → Escalate as `needs-human`**:
   - **Never guess or attach a weak/speculative link** just to inflate coverage.
   - If you cannot find the backing code, suspect the documented behavior is unimplemented/outdated, or it depends on external infrastructure/manual ops, call `mark_coverage` with `status: "needs-human"` and a specific `reason` explaining what you searched and what hint you need.

## 3. Escalate Unresolvable Items to the Human

After completing a pass (or when only `needs-human` items remain), report:

1. Updated coverage summary (`covered / linkable`, percentage, and any generated report/badge if requested).
2. A concise table of **`needs-human` segments** asking the user for hints:

| File & Line | Segment | What AI Checked / Question for Human |
| --- | --- | --- |

Ask the user for each item:
- **Where in the repo** (or another repo/service) does this live?
- Is it **unimplemented / outdated** (should the doc or code be updated)?
- Or should it be marked **`exempt`**?

When the user replies with hints:
1. Create the corresponding links via `batch_create_links` (or re-mark as `exempt`).
2. Remove resolved `needs-human` entries via `clear_coverage({ ids: [...] })` (or overwrite via `mark_coverage`).

## 4. Maintaining Dense Links After Code or Doc Edits

Dense links produce more drift notifications when code or docs change — handle them in bulk so the human does not have to:

1. Run `check_drift` / `list_reviews`.
2. Update any outdated documentation, UI copy, or tests to match the intentional behavior change.
3. Call `batch_resolve_reviews` to accept relocated anchors and confirm/retire affected links in a single round trip (omit `token` to auto-refresh link tokens after anchor relocation; omit `note` on normal confirms to preserve the durable contract statement).
4. Re-run `inspect_coverage` on edited docs to link any newly added or rewritten segments and prune stale annotations (`clear_coverage({ pruneStale: true })`).
5. Re-run `check_drift` until `drifted: false`.

## 5. Coverage Reports & Badges (CLI)

```sh
kankei coverage                                        # Text summary & uncovered segments
kankei coverage --audit                                # Also audit explicit ref gaps, partial-span masking, normative exempts & unlinked files
kankei coverage --audit --strict                       # Exit with code 2 if warning-level audit findings remain
kankei coverage --format markdown                      # Markdown coverage table + needs-human list
kankei coverage --badge docs-coverage.svg              # Generate SVG badge
kankei coverage --badge-json docs-coverage.json        # Generate Shields.io endpoint JSON
kankei coverage --min-coverage 90                      # Exit with code 2 if below 90% (CI gate)
kankei exempt "docs/guide.md::Welcome to the guide." --reason "Introductory greeting"
kankei escalate "docs/guide.md::Retries use exponential backoff." --reason "No retry logic found in src/client.ts; where is it implemented?"
kankei coverage-clear --prune                          # Remove stale annotations after edits
```

## 6. Semantic Quality Audit (Beyond 100% Coverage)

Reaching 100% segment coverage does not guarantee every semantic claim is backed (for example, a single short inline command link can mask a long multi-feature sentence, or a segment referencing two files may only link one). After closing uncovered segments, run a quality audit via MCP `inspect_coverage({ audit: true, includeSegments: false })` or CLI `kankei coverage --audit`:

- **`missing-explicit-ref`**: Segment explicitly names a local file or directory without a durable link to it — add links to every referenced artifact.
- **`partial-span-only`**: Long segment is covered only via short sub-span link(s) (< 50% of segment bytes) — add a segment-level link backing the full claim.
- **`multi-claim-single-target`**: Long multi-item segment links to only 1 target — verify every listed behavior is backed by its own link.
- **`normative-exempt`**: `exempt` segment contains `MUST` / `MUST NOT` or concrete numeric limits — link it to enforcing code/tests or escalate as `needs-human` unless it is purely an external-consumer convention.
- **`unlinkedFiles`**: High-signal docs, tests, configs, or source files with zero durable links (also surfaced for docs/tests/configs by `kankei doctor`) — link any undocumented or untested contracts.

