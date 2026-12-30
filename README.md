# Kankei

**Keep code, specs, tests, and screenshots from drifting — without modifying source files or calling an LLM in CI.**

Kankei is a Git-native CLI, MCP server, GitHub Action, and VS Code extension built around an open, schema-validated standoff link graph (`0.3`). Link exact spans across polyglot code, Markdown specs, tests, plain text, and image regions (PNG, JPEG, WebP) in a clean, PR-reviewable `.kankei/links.json` file.

[日本語ガイド (Japanese)](README.ja.md) · [Kankei v0.3 Spec](docs/spec.md) · [Agent Skill](skills/kankei/SKILL.md) · [JSON Schema](schema/kankei.schema.json)

---

## Why Kankei?

- **Deterministic & zero LLM API keys in CI**: Detects spec, test, and doc drift using SHA-256 file revisions, UTF-8 byte spans, surrounding context, and Tree-sitter AST fingerprints. Fast, reproducible, zero token cost on every PR.
- **Zero source-file pollution**: Never embed fragile magic comments or link IDs in your code or docs. Links live outside source files in `.kankei/links.json`, survive function renames and unchanged file moves, and support bidirectional lookup (`--in` / `--out`).
- **Location vs. meaning separation**: Moving or rewording a paragraph never silently auto-approves its meaning. Kankei separates relocating a span from confirming whether the relation still holds.
- **MCP-native for AI coding agents**: Coding agents (Claude Code, Cursor, Codex, Antigravity) query impact, author links, update docs, and resolve drift via `kankei mcp`. Humans review code, docs, and the `.kankei/links.json` rationale (`note`, `owner`, `reviewedBy`) together in the Git PR diff.
- **Open format underneath**: Built on [Kankei v0.3](docs/spec.md) — an editor- and vendor-neutral JSON format backed by JSON Schema.

---

## 5-Minute Quick Start

Requires Node.js 20.19+. From a source checkout, run `npm ci && npm run build` first (or use `npx kankei` once published).

### 1. Initialize a repository

```sh
kankei init
```

This creates:
- `.kankei/links.json` — **commit this to Git** (sorted, pretty-printed canonical linkbase; large teams can also split files into `.kankei/links/*.json`)
- `.kankei/.gitignore` — **commit this to Git** (ignores `.kankei/cache/` so all local ephemeral files stay untracked without editing your repository root `.gitignore`)

### 2. Link specs, tests, and screenshots to code

```sh
# Link a spec sentence to a function definition
kankei link 'docs/billing.md::Total includes shipping.' explains 'src/pricing.py::amount' \
  --note 'Payment guide must match amount() calculation'

# Link a test or checklist item to the same function
kankei link 'tests/checklist.txt::Verify total matches cart items.' verifies 'src/pricing.py::amount'

# Link a screenshot region (PNG, JPEG, or WebP) to the spec sentence
kankei link 'docs/checkout.png::xywh=48,280,624,96' illustrates 'docs/billing.md::Total includes shipping.'

# Reverse lookup: what specs, tests, and callers depend on pricing.py::amount?
kankei links 'src/pricing.py::amount' --in
```

### 3. Detect drift on every edit and PR

```sh
kankei check --strict
# Large repos: inspect linked files first (falls back to full scan on file moves)
kankei check --fast --strict
```

- **Pure function rename** (`amount` -> `order_amount` with unchanged body): auto-relocates with **zero false positives**.
- **Behavior change** (editing the body of `amount`) or **spec wording change**: flags affected links for review and prints the exact impacted spans.
- **PR-ready Markdown summary**:

```sh
kankei check --format markdown
```

### 4. Resolve drift (human CLI or AI agent via MCP)

```sh
kankei review
kankei accept <ANCHOR_ID> <ANCHOR_TOKEN> 1
kankei review
kankei confirm <LINK_ID> <NEW_LINK_TOKEN> --note "Updated billing.md for separate shipping fee"
```

Every curation command updates both `.kankei/links.json` (Git canonical linkbase) and `.kankei/cache/index.json` (local cache) automatically.

---

## GitHub Action (PR Drift Comments & CI Gate)

Add `.github/workflows/kankei.yml` to your repository. On every pull request, Kankei reconciles `.kankei/links.json` against the PR files, posts (or updates) a single PR comment listing affected specs/tests/docs, and optionally blocks merge on unreviewed drift:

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
      - uses: nakario/kankei@v0.4.0
        with:
          fail-on-drift: 'false' # Start in warn mode; set to 'true' to gate merges
          comment: 'true'
```

Clean PRs receive no comment spam; if a previous drift comment existed and the drift is fixed, the existing comment is updated to **All Links Verified**.

---

## AI Coding Agents (One-Command Setup & Auto-Check Hooks)

Wire Kankei's MCP server, agent skill (`SKILL.md`), and automatic drift-check hooks into all detected coding agents in one command:

```sh
kankei install
```

Supported targets: **Claude Code** (`claude`), **Codex CLI** (`codex`), **Cursor** (`cursor`), **Gemini CLI** (`gemini`), **Antigravity** (`antigravity`), and optional **Git `pre-commit` hook** (`--git-hook` / `--target git`).

- **Automatic end-of-turn drift check (default `--hook stop`)**: Runs `kankei hook` when an agent finishes a turn. In repositories without `.kankei/links.json`, the hook exits silently with zero overhead. If unreviewed drift remains in a Kankei-enabled repo, the hook feeds a concise summary back to the agent once (with infinite-loop guards via `stop_hook_active` / `continuationActive` / `loop_limit`) so it resolves drift before handing off.
- **Global by default (`--scope global`)**: Install once and every repository containing `.kankei/links.json` is automatically protected. Use `--scope local` to write shareable project configs (`.mcp.json`, `.claude/`, `.cursor/`, `.gemini/`, `.codex/`, `.agents/`).
- **Flexible flags**:
  ```sh
  # Non-interactive install for specific targets + Git pre-commit hook
  kankei install --target claude,cursor --git-hook --yes

  # Also inject drift notices after file edits (PostToolUse / AfterTool)
  kankei install --hook both --yes

  # Print config snippet without touching files
  kankei install --print-config claude

  # Propose a small starter set (or next expansion batch) of high-signal doc↔code links
  kankei discover

  # Diagnose workspace linkbase, agent configs, and unlinked docs/tests
  kankei doctor

  # Cleanly remove only Kankei's entries (preserves other MCP servers & hooks)
  kankei uninstall
  ```

- **Native plugin bundle**: The repository also ships multi-agent plugin manifests under `plugin/` (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `plugin/gemini-extension.json`, `plugin/mcp.json`, `plugin/mcp_config.json`, `plugin/hooks/hooks.json`) along with two agent skills: [skills/kankei/SKILL.md](skills/kankei/SKILL.md) (daily drift workflow) and [skills/kankei-bootstrap/SKILL.md](skills/kankei-bootstrap/SKILL.md) (interactive initial-link onboarding).

### Manual MCP Configuration

If you prefer manual configuration, Kankei's stdio MCP server (`kankei mcp`) works with any MCP client:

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
| `check_drift` | Detect drifted anchors/relations (JSON or Markdown report) |
| `discover_links` | Propose a small starter set or next expansion batch of high-signal doc↔code candidates |
| `find_anchors` | Search definitions, headings, paragraphs, or byte spans |
| `list_links` | Bidirectional impact analysis (`in` / `out` / `both`) |
| `create_link` | Author a durable link (`owner: "agent"`, `note`, optional `shard`) |
| `remove_link` | Delete a durable link |
| `list_reviews` | List pending anchors, candidates, relations, and fresh tokens |
| `accept_anchor` | Accept a relocation candidate or rebind to a new span |
| `decide_link` | `confirm` or `retire` a relation with a PR-reviewable `note` |
| `sync_links` | Flush cleanly relocated durable links to `.kankei/links.json` |

Bundled agent workflow instructions live in [skills/kankei/SKILL.md](skills/kankei/SKILL.md) and are installed automatically by `kankei install`.

---

## Try the Bundled Shop Example

```sh
npm ci && npm run build
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.kankei --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

This connects TypeScript `fetch("/total")` -> Python `get_total` -> `pricing.py::amount` <- `guide.md` <- `checkout.png` region + `notes.txt` verification checklist.

---

## Two-Layer Storage & Large Repo Sharding

| Layer | Path | Git | Contents |
| --- | --- | --- | --- |
| Canonical linkbase | `.kankei/links.json` (plus optional `.kankei/links/*.json` and `.kankei/.gitignore`) | **Committed** | Durable links (`human`, `agent`, `lsp`), pinned anchors, review notes, sorted pretty JSON |
| Local cache | `.kankei/cache/` (`index.json`, `parse-cache.json`, lockfile) | **Gitignored** (via `.kankei/.gitignore`) | Auto-extracted Tree-sitter symbols, calls, Markdown links, HTTP routes, incremental parse cache |

For large monorepos, pass `--shard <name>` (CLI or MCP `create_link`) to store domain links in `.kankei/links/<name>.json` and avoid cross-team merge conflicts. Kankei automatically loads and reconciles `.kankei/links.json` plus all `.kankei/links/*.json` files.

---

## VS Code Extension & Ecosystem Tools

- **VS Code Extension** ([extension/README.md](extension/README.md)): Explorer backlinks view, Go to Definition / References integration, interactive image region overlay (PNG/JPEG/WebP), and review UI. Automatically stays in sync with `.kankei/links.json`.
- **Additional integrations**:
  - Read-only LSP server (`kankei lsp`) & external LSP reference capture (`kankei capture`)
  - Kankei JSON-RPC 2.0 server (`kankei serve`, see [docs/protocol.md](docs/protocol.md))
  - Python stdlib SQLite projector ([tools/kankei_sqlite.py](tools/kankei_sqlite.py))
  - Optional local Ollama relocation candidates (`kankei suggest`)

---

## How Kankei Compares & Fits Your Stack

Kankei focuses on the **boundaries between code and non-code artifacts** — keeping specs, tests, runbooks, and UI screenshots aligned with implementation without modifying source files, calling an LLM in CI, or running cloud databases.

| Category / Tool | Primary Scope | Modifies Source/Docs? | Deterministic CI (No LLM) | How It Relates to Kankei |
| --- | --- | --- | --- | --- |
| **Kankei (v0.4.0)** | Code ↔ Specs ↔ Tests ↔ HTTP ↔ **image regions (PNG/JPEG/WebP)** | **No** (`.kankei/links.json`) | **Yes** (`--fast` < 5 ms on 5k files) | Standoff spans, separated location/meaning approval, 5-agent MCP + hooks |
| **Deterministic Drift CLIs** (`fiberplane/drift`, `artgraph`, `ContextGit`) | Code ↔ Markdown / Requirement IDs | Yes (frontmatter or `// @impl` tags) | Yes | Closest peers; Kankei avoids source pollution, adds image rects (PNG/JPEG/WebP), location/meaning split, and 5-agent hooks |
| **Code-Graph MCPs** (`Google SpannerCG`, `SCIP`, `Serena`, `GitNexus`) | **Code ↔ Code** (up to 35+ langs, multi-repo) | Minimal / None | N/A (read-only code graph) | **Complementary**: use SpannerCG/SCIP for cross-repo call graphs, Kankei for zero-infra spec/test/UI drift gates |
| **Spec-Driven Dev (SDD)** (`Spec Kit`, `Kiro`, `OpenSpec`, `Tessl`) | Spec → Plan → Tasks → Code (**front half**) | Spec templates | Mostly LLM prompts for drift | **Complementary**: Kankei provides the deterministic **back-half** drift gate after implementation |
| **LLM Drift SaaS** (`DeepDocs`, `Moxie Docs`, `DocDrift`, `Dosu`) & **Post-Swimm** | Code ↔ Docs / External wikis | Opens doc PRs | No (LLM token/seat cost) | Kankei gives a free, MIT-licensed, reproducible CI gate while local agents update docs via MCP |

See **[docs/comparison.md](docs/comparison.md)** for the full matrix, a **3-minute SDD integration recipe** (Spec Kit / Kiro / OpenSpec), and our roadmap for optional **SCIP** index import alongside Tree-sitter.

---

## Documentation

- [Kankei v0.3 Specification](docs/spec.md) & [JSON Schema](schema/kankei.schema.json)
- [Comparison, SDD Recipe & Stack Fit](docs/comparison.md)
- [Roadmap & Design Plan](docs/plan.md)
- [AI Agent Skill Template](skills/kankei/SKILL.md)
- [Supported Languages & Adapters](docs/adapters.md)
- [JSON-RPC & Locators](docs/protocol.md)
- [LSP Integration](docs/lsp.md)
- [Security & Data Handling](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Japanese Guide (日本語)](README.ja.md)

## License

[MIT](LICENSE.txt)
