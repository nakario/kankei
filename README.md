# Kankei

![doc link coverage](badges/doc-coverage.svg)

**Keep code, specs, tests, and screenshots from drifting — without modifying source files or calling an LLM in CI.**

When code changes, the docs, tests, and screenshots that describe it quietly go out of date. **Kankei** (from Japanese *関係*, "relationship") links exact spans across your repository — functions, spec sentences, Markdown headings, tests, and screenshot regions — and automatically detects when a linked item changes, without putting magic comments or tags into your source files.

Links live in a clean, PR-reviewable `.kankei/links.json` file that works across the CLI, GitHub Actions, VS Code, and AI coding agents (via MCP).

[日本語ガイド (Japanese)](README.ja.md) · [Quick Start](#quick-start) · [AI Coding Agents](#ai-coding-agents) · [GitHub Action](#github-action) · [Documentation](#documentation)

---

## How It Works

Instead of embedding fragile link IDs or comments inside your files, Kankei tracks relationships externally:

```text
docs/billing.md  ("Total includes shipping.") ──explains──▶ src/pricing.py (amount)
tests/checklist.txt ("Verify total...")       ──verifies──▶ src/pricing.py (amount)
docs/checkout.png (region around total UI)   ─illustrates─▶ docs/billing.md ("Total includes shipping.")
```

Whenever files are edited, Kankei reconciles those links deterministically:

- **Pure rename or unchanged file move** (`amount` → `order_amount`, body unchanged): Kankei follows the move automatically with **zero false alarms**.
- **Behavior edit or spec wording change** (editing `amount`'s body or rewriting the billing sentence): Kankei flags the affected links and shows the exact spans that may now be out of sync.
- **Separate location vs. meaning review**: Confirming where an edited span moved and confirming whether the relationship still holds are two distinct steps — rewording a paragraph never silently auto-approves its meaning.

---

## Why Kankei?

- **Zero source-file pollution**: Never embed magic comments, frontmatter markers, or link IDs in your code, docs, or images. Links live outside source files in `.kankei/links.json` and support bidirectional lookup.
- **Fast & deterministic in CI (no LLM API keys)**: Detects drift using SHA-256 file hashes, exact UTF-8 byte spans, surrounding context, and Tree-sitter syntax fingerprints — reproducible, sub-second, and zero token cost on every PR.
- **Works across code, prose, and images**: Supports Python, TypeScript/JavaScript, Go, Rust, Java, Markdown, reStructuredText, AsciiDoc, plain text, and image regions (PNG, JPEG, WebP).
- **Built for both humans and AI coding agents**: Coding agents (Claude Code, Codex CLI, Cursor, Gemini CLI, Antigravity) can check impact, update docs, and resolve drift through MCP and automatic hooks, while humans review code, docs, and link rationales together in the Git PR diff.
- **Open, vendor-neutral format**: Stored as plain, schema-validated JSON with standalone CLI, LSP, JSON-RPC, and SQLite tooling — no cloud database or vendor lock-in.

---

## Quick Start

Requires **Node.js 20.19+**. Use `npx kankei` once published, or build from a source checkout with `npm ci && npm run build` (and substitute `node dist/cli.cjs` for `kankei`).

### 1. Initialize your repository

```sh
kankei init
```

This creates `.kankei/links.json` (commit this to Git) and `.kankei/.gitignore` (commit this too — it keeps local cache files untracked without touching your root `.gitignore`).

### 2. Create your first links

You can let Kankei propose a small starter set of high-signal doc-to-code links in an existing repository:

```sh
kankei discover
```

Or link exact spans directly using `kankei link <from> <relation> <to>`:

```sh
# Link a spec sentence to a function definition
kankei link 'docs/billing.md::Total includes shipping.' explains 'src/pricing.py::amount' \
  --note 'Payment guide must match amount() calculation'

# Link a test or checklist item to the same function
kankei link 'tests/checklist.txt::Verify total matches cart items.' verifies 'src/pricing.py::amount'

# Link a screenshot region (PNG, JPEG, or WebP) to the spec sentence
kankei link 'docs/checkout.png::xywh=48,280,624,96' illustrates 'docs/billing.md::Total includes shipping.'
```

Locators work with symbols (`file::symbol`), unique text quotes (`file::exact text`), Markdown headings (`file::#heading-slug`), requirement IDs (`file::req=FR-001` or `file::FR-001`), line ranges (`file::L10-L20`), whole files (`file`), or image pixel boxes (`image.png::xywh=x,y,w,h`).

### 3. Check impact and detect drift

Before editing a function, see every spec, test, or caller that depends on it:

```sh
kankei links 'src/pricing.py::amount' --in
```

After making edits (locally or in CI), check whether any linked span drifted:

```sh
kankei check --strict

# Large repos: inspect linked files first (falls back to full scan if a file moved)
kankei check --fast --strict

# Generate a PR-ready Markdown report
kankei check --format markdown
```

### 4. Review and resolve drift

When a linked span changes, Kankei walks you through two short steps so location updates never silently approve semantic changes:

1. **Confirm the new location** (`accept`) — verify where the edited text or symbol now lives.
2. **Confirm or retire the relation** (`confirm` / `retire`) — verify that the linked code, spec, or test still agrees (omit `--note` on normal confirms to preserve the existing contract note; pass `--note` only if the contract itself changed or when retiring).

```sh
# Step 1: list pending items, then accept candidate #1 for the moved/edited anchor
kankei review
kankei accept <ANCHOR_ID> <ANCHOR_TOKEN> 1

# Step 2: reload review for the fresh link token, then confirm (or retire) the relation
kankei review
kankei confirm <LINK_ID> <NEW_LINK_TOKEN>
```

Every link or review command automatically updates both `.kankei/links.json` and the local cache.

### Try the Bundled Example (No Setup Needed)

Want to see Kankei in action before initializing your own repo? Try the bundled shop workspace:

```sh
npm ci && npm run build
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.kankei --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

This connects TypeScript `fetch("/total")` → Python `get_total` → `pricing.py::amount` ← `guide.md` ← `checkout.png` region + `checklist.txt` verification checklist.

---

## AI Coding Agents

Wire Kankei's MCP server, bundled agent workflow skills, and automatic drift-check hooks into all detected coding agents in one command:

```sh
kankei install
```

Supported targets: **Claude Code** (`claude`), **Codex CLI** (`codex`), **Cursor** (`cursor`), **Gemini CLI** (`gemini`), **Antigravity** (`antigravity`), plus an optional **Git `pre-commit` hook** (`--git-hook` / `--target git`).

- **Automatic end-of-turn drift check (default `--hook stop`)**: Runs `kankei hook` when an agent finishes a turn. In repositories without `.kankei/links.json`, it exits silently with zero overhead. If unreviewed drift remains in a Kankei-enabled repo, it feeds a concise summary back to the agent once (with built-in infinite-loop guards) so the agent updates docs and resolves drift before handing off.
- **Project-local by default (`--scope local`)**: Writes shareable project-level configs (`.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `.gemini/settings.json`, `.agents/plugins/kankei/`) so Kankei never interferes with unrelated repositories. Pass `--scope global` to install once across your machine (all global hooks, skills, and MCP tools stay dormant in repositories without `.kankei/links.json`).

Common agent setup and maintenance commands:

```sh
# Non-interactive install for specific agents + Git pre-commit hook
kankei install --target claude,cursor --git-hook --yes

# Also check drift after file edits (PostToolUse / AfterTool)
kankei install --hook both --yes

# Preview config snippet without modifying any files
kankei install --print-config claude

# Propose a starter set (or next expansion batch) of high-signal doc↔code links
kankei discover

# Diagnose workspace linkbase, agent configs, and unlinked docs/tests
kankei doctor

# Cleanly remove only Kankei's entries (preserves other MCP servers & hooks)
kankei uninstall
```

Kankei ships three agent skills — [skills/kankei/SKILL.md](skills/kankei/SKILL.md) (daily drift workflow), [skills/kankei-bootstrap/SKILL.md](skills/kankei-bootstrap/SKILL.md) (interactive starter-link onboarding), and [skills/kankei-dense/SKILL.md](skills/kankei-dense/SKILL.md) (segment-level dense coverage) — along with native multi-agent plugin manifests under `plugin/`.

### Manual MCP Configuration

If you prefer configuring MCP manually, `kankei mcp` runs a standard stdio MCP server compatible with any MCP client:

```json
{
  "mcpServers": {
    "kankei": {
      "command": "npx",
      "args": ["-y", "kankei", "mcp"]
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `index_workspace` | Re-index files and reconcile `.kankei/links.json` |
| `check_drift` | Detect drifted anchors and relations (JSON or Markdown report) |
| `discover_links` | Propose a small starter set or next expansion batch of high-signal doc↔code candidates |
| `find_anchors` | Search definitions, headings, paragraphs, or byte spans |
| `list_links` | Bidirectional impact analysis (`in` / `out` / `both`) |
| `create_link` | Author a durable link (`owner: "agent"`, `note`, optional `shard`) |
| `remove_link` | Delete a durable link |
| `list_reviews` | List pending anchors, relocation candidates, relations, and fresh tokens |
| `accept_anchor` | Accept a relocation candidate or rebind to a new span |
| `decide_link` | `confirm` or `retire` a relation (preserves existing contract `note` unless updated) |
| `sync_links` | Flush cleanly relocated durable links to `.kankei/links.json` |
| `inspect_coverage` | Measure segment-level (or block-level) doc coverage across Markdown/RST/AsciiDoc/text/HTML/JSX/TSX |
| `mark_coverage` | Persistently mark segments as `exempt` (non-claim) or `needs-human` (ask human for a hint) in `.kankei/coverage.json` |
| `clear_coverage` | Remove coverage annotations by ID or prune stale ones after edits |
| `batch_create_links` | Create multiple durable links in one call (ideal for dense segment-level linking) |
| `batch_resolve_reviews` | Resolve multiple drifted anchors and pending relations in one call (auto-refreshes tokens) |

---

## Dense Mode (Segment-Level Document Coverage)

When you have an AI coding agent available to maintain links, you can go beyond coarse block/heading links and run **dense mode**: Kankei splits documentation and UI copy (Markdown, RST, AsciiDoc, plain text, HTML, JSX, TSX) into **segments** (sentences, list items, table rows, and visible UI text) and tracks whether each linkable segment is covered.

```sh
# Initialize with dense mode enabled (.kankei/coverage.json)
npx kankei init --dense

# Inspect segment-level coverage (multi-segment block/heading links do not mask uncovered segments)
npx kankei coverage
npx kankei coverage --audit             # Audit explicit ref gaps, partial-span masking, normative exempts & unlinked files
npx kankei coverage --format markdown --badge badges/doc-coverage.svg --badge-json badges/doc-coverage.json
npx kankei coverage --min-coverage 90   # Exit with code 2 if below threshold

# Persistently mark non-claim glue text or escalate unresolvable segments for a human hint
npx kankei exempt "docs/guide.md::Welcome to the guide." --reason "Introductory greeting"
npx kankei escalate "docs/guide.md::Retries use exponential backoff." --reason "No retry logic found in src/client.ts"
npx kankei coverage-clear --prune       # Clean up stale annotations after text edits
```

With the bundled `kankei-dense` skill, your AI agent iterates through `inspect_coverage`, links every factual segment in batches via `batch_create_links`, marks glue text as `exempt`, and escalates anything it cannot resolve as `needs-human` so you only provide hints for the hard cases. Whenever an `exempt` or `needs-human` segment is later edited, Kankei automatically detects the text change and returns it to `uncovered`. When code or docs change later, the agent resolves drift in bulk via `batch_resolve_reviews`.

---

## GitHub Action

Add `.github/workflows/kankei.yml` to check links on every pull request. Kankei reconciles `.kankei/links.json` against the PR files, posts (or updates) a single PR comment listing affected specs, tests, and docs, and optionally blocks merges when unreviewed drift remains or segment coverage drops below a threshold:

```yaml
name: Kankei Drift Check
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: nakario/kankei@v0.6.0
        with:
          fail-on-drift: 'false' # Start in warn mode; set to 'true' to gate merges
          comment: 'true'
          # Optional dense-mode coverage reporting, badge output, and threshold gate:
          # coverage: 'true'
          # min-coverage: '80'
          # coverage-granularity: 'segment' # or 'block'
          # coverage-badge: 'badges/doc-coverage.svg'
          # coverage-badge-json: 'badges/doc-coverage.json'
```

Clean PRs receive no comment spam. If a previous drift comment exists and the drift is fixed, the same comment is updated to **All Links Verified**. When `coverage: 'true'` (or `min-coverage` / badge inputs) is set, Kankei also appends the coverage table and exports `coverage-percent`, `uncovered-segments`, and `needs-human-segments` step outputs.

---

## VS Code Extension & Other Integrations

- **VS Code Extension** ([extension/README.md](extension/README.md)): Explorer backlinks view, Go to Definition / References integration, interactive image region overlay (PNG, JPEG, WebP), and review UI — automatically synced with `.kankei/links.json`.
- **Additional tools & protocols**:
  - Read-only LSP server (`kankei lsp`) and external LSP / SCIP reference capture (`kankei capture`, `kankei capture --scip`) — see [docs/lsp.md](docs/lsp.md)
  - Local JSON-RPC 2.0 server (`kankei serve`) — see [docs/protocol.md](docs/protocol.md)
  - Independent Python stdlib SQLite projector — see [tools/kankei_sqlite.py](tools/kankei_sqlite.py)
  - Optional local Ollama relocation suggestions (`kankei suggest`) — see [docs/adapters.md](docs/adapters.md)

---

## What Kankei Stores in Your Repository

Kankei separates durable links and coverage annotations (committed to Git) from local index caches (automatically ignored):

| Layer | Path | Git | Contents |
| --- | --- | --- | --- |
| Canonical linkbase | `.kankei/links.json` (plus optional `.kankei/links/*.json` and `.kankei/.gitignore`) | **Committed** | Durable links (`human`, `agent`, `lsp`), pinned anchors, contract notes, sorted pretty JSON |
| Coverage annotations (optional) | `.kankei/coverage.json` | **Committed** | Dense mode setting plus `exempt` / `needs-human` segment annotations with text bindings (auto-stale on edit) |
| Local cache | `.kankei/cache/` (`index.json`, `parse-cache.json`, lockfile) | **Gitignored** (via `.kankei/.gitignore`) | Auto-extracted Tree-sitter symbols, calls, Markdown links, HTTP routes, incremental parse cache |

For large monorepos, pass `--shard <name>` (via CLI or MCP `create_link`) to store domain links in `.kankei/links/<name>.json` and avoid cross-team merge conflicts. Kankei automatically loads and reconciles `.kankei/links.json` alongside all `.kankei/links/*.json` files.

---

## How Kankei Compares & Fits Your Stack

Kankei focuses on the **boundaries between code and non-code artifacts** — keeping specs, tests, runbooks, and UI screenshots aligned with implementation without modifying source files, calling an LLM in CI, or running cloud databases.

| Category / Tool | Primary Scope | Modifies Source/Docs? | Deterministic CI (No LLM) | How It Relates to Kankei |
| --- | --- | --- | --- | --- |
| **Kankei** | Code ↔ Specs ↔ Tests ↔ HTTP ↔ **image regions (PNG/JPEG/WebP)** | **No** (`.kankei/links.json`) | **Yes** (`--fast` < 5 ms on 5k files) | Standoff spans, separated location/meaning approval, 5-agent MCP + hooks |
| **Deterministic Drift CLIs** (`fiberplane/drift`, `artgraph`, `ContextGit`) | Code ↔ Markdown / Requirement IDs | Yes (frontmatter or `// @impl` tags) | Yes | Closest peers; Kankei avoids source pollution, adds image rects (PNG/JPEG/WebP), location/meaning split, and 5-agent hooks |
| **Code-Graph MCPs** (`Google SpannerCG`, `SCIP`, `Serena`, `GitNexus`) | **Code ↔ Code** (up to 35+ langs, multi-repo) | Minimal / None | N/A (read-only code graph) | **Complementary**: use SpannerCG/SCIP for cross-repo call graphs, Kankei for zero-infra spec/test/UI drift gates |
| **Spec-Driven Dev (SDD)** (`Spec Kit`, `Kiro`, `OpenSpec`, `Tessl`) | Spec → Plan → Tasks → Code (**front half**) | Spec templates | Mostly LLM prompts for drift | **Complementary**: Kankei provides the deterministic **back-half** drift gate after implementation |
| **LLM Drift SaaS** (`DeepDocs`, `Moxie Docs`, `DocDrift`, `Dosu`) & **Post-Swimm** | Code ↔ Docs / External wikis | Opens doc PRs | No (LLM token/seat cost) | Kankei gives a free, MIT-licensed, reproducible CI gate while local agents update docs via MCP |

See **[docs/comparison.md](docs/comparison.md)** for the full comparison matrix, a **3-minute SDD integration recipe** (Spec Kit / Kiro / OpenSpec), and the roadmap for optional **SCIP** index import alongside Tree-sitter.

---

## Documentation

**Guides & Workflows**
- [Japanese Guide (日本語ガイド)](README.ja.md)
- [Comparison, SDD Recipe & Stack Fit](docs/comparison.md)
- [AI Agent Daily Workflow Skill](skills/kankei/SKILL.md)
- [AI Agent Bootstrap Skill](skills/kankei-bootstrap/SKILL.md)
- [Vision, Design Principles & Roadmap](docs/plan.md)

**Integrations**
- [VS Code Extension Guide](extension/README.md)
- [Supported Languages & Adapters](docs/adapters.md)
- [Code Comment Linking & LSP Complement](docs/comments.md)
- [LSP Integration](docs/lsp.md)
- [JSON-RPC & Locators](docs/protocol.md)

**Specifications & Reference**
- [Exchange Format Specification](docs/spec.md) & [JSON Schema](schema/kankei.schema.json)
- [Testing & Verification](docs/verification.md)
- [Full Documentation Index](KANKEI.md)

**Project**
- [Security & Data Handling](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE.txt)
