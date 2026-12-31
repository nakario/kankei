# How Kankei Compares & Fits Your Stack

Kankei occupies a specific, high-signal layer in modern engineering workflows: **standoff cross-file links, deterministic drift detection without LLMs in CI, separated location vs. meaning approval, multimodal spans (code, prose, tests, and PNG/JPEG/WebP image regions), and native multi-agent MCP + hook integration**.

Rather than replacing code-intelligence graphs or spec-authoring workflows, Kankei protects the boundaries between them — with **zero edits to source files** and **zero cloud infrastructure**.

---

## At-a-Glance Comparison

| Tool / Category | Primary Layer | Modifies Source / Docs? | Deterministic CI (No LLM)? | Location vs. Meaning Split | Multimodal (Span + Image `xywh`) | AI Agent Integration | Infra Required |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Kankei** | Code (6 langs) ↔ Specs ↔ Tests ↔ HTTP ↔ **image regions (PNG/JPEG/WebP)** | **No** (`.kankei/links.json`) | **Yes** (`--fast` < 5 ms on 5k files) | **Yes** (`accept` vs `confirm` + `note`) | **Yes** (UTF-8 spans, lines, headings, PNG/JPEG/WebP rects) | **MCP (11 tools) + 5-agent `install` + `discover` + Stop/PostToolUse hooks + Plugin** | **None** (Git only) |
| **fiberplane/drift** | Markdown ↔ Code (6 langs) | Yes (Markdown frontmatter / `@path#Symbol`) | **Yes** (Tree-sitter AST `drift.lock`) | No (re-link stamps provenance) | No (file / symbol only) | Agent Skill (Claude Code, Codex) | None (Zig binary) |
| **artgraph** | Reqs ↔ Docs ↔ Code ↔ Tests (TS-focused) | Yes (`// @impl FR-001`, test name tags) | **Yes** (TS AST `.trace.lock`) | No (reconcile re-hashes) | No (ID / symbol / file) | Skills + Claude Stop Hook + Spec Kit/Kiro hooks | None (Node.js) |
| **ContextGit** | Requirements ↔ Design ↔ Code ↔ Tests | Requirement IDs / metadata | **Yes** (hash staleness) | No | No | MCP Server + Watch Mode | None (Python) |
| **Google SpannerCG** | **Code ↔ Code** (35+ langs, multi-repo) | Minimal (`spannercg.json`) | N/A (read-only code graph, no drift gate) | N/A | No (source code only) | MCP (`spannercg_explore`) + Plugins + `install` | **Cloud Spanner Enterprise** (or local 16 GB Docker Omni) |
| **LLM Drift SaaS** (DeepDocs, Moxie Docs, DocDrift, Dosu) | Code ↔ Docs / READMEs | Auto-opens doc PRs | **No** (LLM / hybrid, token & seat cost) | Varies (PR review) | Rare | GitHub App / PR bot | Cloud SaaS |
| **Traditional Traceability** (StrictDoc, Doorstop, OpenFastTrace, AWS Duvet) | Safety requirements ↔ Code / Tests | Yes (`.sdoc`/`.rst` or inline `@sdoc` / `//=` comments) | **Yes** | Limited (fingerprint / coverage) | Limited | Minimal | Local / CI |

---

## Detailed Positioning by Category

### 1. Deterministic Doc/Spec Drift CLIs (`fiberplane/drift`, `artgraph`, `ContextGit`)

These tools share Kankei's core conviction that CI drift checks should be **deterministic, fast, and free of LLM API keys**. Kankei differs in four architectural choices:

- **Strictly standoff (zero source-file pollution)**: Unlike `fiberplane/drift` (which writes anchor syntax into Markdown) or `artgraph` (which adds `// @impl` comments or test-name markers), Kankei never modifies code, specs, tests, or images. You can link third-party specs, read-only contracts, or existing codebases immediately.
- **Location relocation separated from meaning approval**: Pure function renames and unchanged file moves auto-relocate without CI noise. When behavior or wording changes, Kankei refuses to silently re-stamp the link — relocating an anchor (`accept`) is distinct from confirming that the relation still holds (`confirm` with a PR-reviewable `note`).
- **Exact spans & image screenshot regions**: Link a single billing sentence (`docs/billing.md::The total includes shipping.`), a line range (`::L10-L20`), a heading (`::#shipping`), or a UI screenshot box (`checkout.png::xywh=48,280,624,96` — supports PNG, JPEG, and WebP). Screenshot rot detection for help docs and UI flows is something text-only drift tools cannot cover.
- **Turnkey 5-agent automation**: `kankei install` wires MCP, skills (`kankei` + `kankei-bootstrap`), and loop-guarded Stop / PostToolUse hooks into Claude Code, Codex CLI, Cursor, Gemini CLI, and Antigravity in one command, while `kankei doctor` surfaces unlinked high-signal docs and tests.

### 2. Shared Code-Graph MCP Servers (`Google SpannerCG`, `SCIP`, `Serena`, `GitNexus`)

Tools like **[SpannerCG](https://github.com/cloudspannerecosystem/spannercg)** (35+ languages, optional SCIP compiler-exact indexing, shared across teams on Cloud Spanner or local Spanner Omni) and code-graph MCP servers solve a **complementary problem**:

- **Use SpannerCG / SCIP / LSP** when an engineer or agent asks *"Across 20 microservices, how does a payment request flow through every caller and callee?"*
- **Use Kankei** when a team or CI pipeline asks *"Did this PR change `amount()` without updating `docs/billing.md`, `tests/checklist.txt`, and `docs/checkout.png` — and who confirmed the spec still matches?"*

SpannerCG's graph stops at source code boundaries and has no concept of spec spans, screenshots, drift gates, or semantic sign-off. Kankei does not require cloud databases or heavy local containers; it lives in Git (`.kankei/links.json`) and complements code-graph tools directly.

### 3. AI Documentation SaaS & the Post-Swimm Landscape

- **Post-Swimm gap**: Swimm pioneered Git-based code-coupled documentation, then pivoted in 2026 toward enterprise legacy/mainframe modernization services. Teams looking for open, Git-native code-coupled documentation now need a vendor-neutral alternative — Kankei fills that gap under the MIT license with an open, JSON Schema–validated format ([specification](spec.md)).
- **LLM drift bots (`DeepDocs`, `Moxie Docs`, `DocDrift`, `Dosu`, `DeepWiki`)**: Auto-generated wikis (`DeepWiki`) explain *what the code currently does*, not *whether the code still obeys the intended specification*. LLM PR bots incur recurring token/seat costs and probabilistic false positives. Kankei gives CI a **deterministic gate**, while letting your local coding agent (via `kankei mcp` + `kankei hook`) do the actual prose/doc updates before you even push.

### 4. Safety-Critical Requirements Traceability (`StrictDoc`, `Doorstop`, `OpenFastTrace`, `AWS Duvet`)

Mature compliance tools excel at ISO 26262 / DO-178C workflows and ReqIF exports, but require custom markup formats (`.sdoc`, `.rst`, YAML trees) or inline source-code comment tags (`@sdoc[...]`, `//=`). Kankei targets fast-moving product engineering and AI-assisted repos that use standard Markdown, polyglot code, screenshots, GitHub PR reviews, and MCP agents.

---

## Using Kankei with Spec-Driven Development (Spec Kit, Kiro, OpenSpec)

Spec-Driven Development (SDD) tools such as **GitHub Spec Kit**, **AWS Kiro**, **OpenSpec**, and **Tessl** shine in the **front half** of development (*Spec → Plan → Tasks → Implementation*). Their widely noted weak spot is the **back half**: keeping merged specifications aligned with evolving code without running expensive, non-deterministic LLM prompts on every PR.

Kankei acts as a **deterministic back-half verification layer** for any SDD workflow — without rewriting your SDD templates or adding inline `@impl` comments to code.

### 3-Minute SDD Integration Recipe

1. **Initialize Kankei and wire your coding agent once:**

   ```sh
   kankei init
   kankei install   # wires MCP + SKILL.md + Stop hook for Claude Code / Codex / Cursor / Gemini / Antigravity
   ```

2. **Anchor SDD spec requirements and tests to implementation (zero file edits):**

   Works automatically with `.specify/specs/.../spec.md` (or `specs/.../spec.md`), `.kiro/specs/.../requirements.md`, and `openspec/specs/.../spec.md`:

   ```sh
   # Discover requirement-ID links across detected SDD specs (or scope to spec-kit / kiro / openspec)
   kankei discover --preset sdd

   # Or link a requirement ID directly (resolves heading or full bullet/table/paragraph requirement span)
   kankei link 'specs/001-checkout/spec.md::req=FR-001' \
     specifies 'src/pricing.py::amount' \
     --note 'FR-001: checkout total calculation matches spec'

   # Bare shorthand also works for standard prefixes (FR-###, REQ-###, NFR-###, US-###, AC-###, SPEC-###)
   kankei link 'specs/001-checkout/spec.md::FR-001' \
     specifies 'src/pricing.py::amount' \
     --note 'FR-001: checkout total calculation matches spec'

   # Link the verifying test case
   kankei link 'tests/pricing.test.py::test_total_includes_shipping' \
     verifies 'src/pricing.py::amount' \
     --note 'Regression test for FR-001'
   ```

   Or ask your coding agent to run the bundled `kankei-bootstrap` skill (`skills/kankei-bootstrap/SKILL.md`), which detects SDD layouts automatically and uses `discover_links({ preset: "sdd" })` with per-feature sharding (`--shard <feature>`).

3. **Enforce drift checks automatically on agent turns and PRs:**

   - **During coding**: The Stop hook (`kankei hook`) runs `kankei check --fast` in milliseconds. If the agent edits `amount()` without updating `spec.md` (or updates `spec.md` without updating code), Kankei blocks handoff once and points the agent at the exact drifted span.
   - **In CI**: Enable the composite GitHub Action (`action.yml`) with `fail-on-drift: 'true'` so unreviewed spec drift cannot merge silently.

---

## Why Tree-sitter by Default — and Future SCIP Import

Kankei uses bundled **Tree-sitter WASM** grammars (`src/code.ts`) by default because drift detection in CI and agent hooks must run **with zero build steps, zero package installs, and tolerance for in-progress syntax edits** — delivering sub-5 ms fast-path checks (`kankei check --fast`).

When teams already generate compiler-exact **SCIP** (`.scip`) indexes in CI (for example, alongside Sourcegraph or SpannerCG), Kankei's roadmap ([plan.md](plan.md)) includes an optional **SCIP import adapter** (`kankei capture --scip`) alongside existing LSP capture (`kankei capture`, see [lsp.md](lsp.md)) so teams can opt into compiler-verified code references without sacrificing Kankei's zero-setup default.
