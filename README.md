# Stayline

**Keep code, specs, tests, and screenshots from drifting — without modifying source files or calling an LLM in CI.**

Stayline is a Git-native CLI, MCP server, GitHub Action, and VS Code extension powered by the open **Inter-File Link Protocol (IFLP v0.3)**. Link exact spans across polyglot code, Markdown specs, tests, plain text, and PNG image regions in a clean, PR-reviewable `.iflp/links.json` file.

[日本語ガイド (Japanese)](README.ja.md) · [IFLP v0.3 Spec](docs/spec.md) · [Agent Skill](skills/stayline/SKILL.md) · [JSON Schema](schema/iflp.schema.json)

---

## Why Stayline?

- **Deterministic & zero LLM API keys in CI**: Detects spec, test, and doc drift using SHA-256 file revisions, UTF-8 byte spans, surrounding context, and Tree-sitter AST fingerprints. Fast, reproducible, zero token cost on every PR.
- **Zero source-file pollution**: Never embed fragile magic comments or link IDs in your code or docs. Links live outside source files in `.iflp/links.json`, survive function renames and unchanged file moves, and support bidirectional lookup (`--in` / `--out`).
- **Location vs. meaning separation**: Moving or rewording a paragraph never silently auto-approves its meaning. Stayline separates relocating a span from confirming whether the relation still holds.
- **MCP-native for AI coding agents**: Coding agents (Claude Code, Cursor, Codex, Antigravity) query impact, author links, update docs, and resolve drift via `stayline mcp`. Humans review code, docs, and the `.iflp/links.json` rationale (`note`, `owner`, `reviewedBy`) together in the Git PR diff.
- **Open protocol underneath**: Built on [IFLP v0.3](docs/spec.md) — an editor- and vendor-neutral JSON format backed by JSON Schema.

---

## 5-Minute Quick Start

Requires Node.js 20.19+. From a source checkout, run `npm ci && npm run build` first (or use `npx stayline` once published).

### 1. Initialize a repository

```sh
stayline init
```

This creates:
- `.iflp/links.json` — **commit this to Git** (sorted, pretty-printed canonical linkbase; large teams can also split files into `.iflp/links/*.json`)
- `.gitignore` entries for local ephemeral cache (`.iflp/index.json`, `.iflp/write.lock`, `.iflp/.linkbase-sync`)

### 2. Link specs, tests, and screenshots to code

```sh
# Link a spec sentence to a function definition
stayline link 'docs/billing.md::Total includes shipping.' explains 'src/pricing.py::amount' \
  --note 'Payment guide must match amount() calculation'

# Link a test or checklist item to the same function
stayline link 'tests/checklist.txt::Verify total matches cart items.' verifies 'src/pricing.py::amount'

# Link a PNG screenshot region to the spec sentence
stayline link 'docs/checkout.png::xywh=48,280,624,96' illustrates 'docs/billing.md::Total includes shipping.'

# Reverse lookup: what specs, tests, and callers depend on pricing.py::amount?
stayline links 'src/pricing.py::amount' --in
```

### 3. Detect drift on every edit and PR

```sh
stayline check --strict
```

- **Pure function rename** (`amount` -> `order_amount` with unchanged body): auto-relocates with **zero false positives**.
- **Behavior change** (editing the body of `amount`) or **spec wording change**: flags affected links for review and prints the exact impacted spans.
- **PR-ready Markdown summary**:

```sh
stayline check --format markdown
```

### 4. Resolve drift (human CLI or AI agent via MCP)

```sh
stayline review
stayline accept <ANCHOR_ID> <ANCHOR_TOKEN> 1
stayline review
stayline confirm <LINK_ID> <NEW_LINK_TOKEN> --note "Updated billing.md for separate shipping fee"
```

Every curation command updates both `.iflp/links.json` (Git canonical linkbase) and `.iflp/index.json` (local cache) automatically.

---

## GitHub Action (PR Drift Comments & CI Gate)

Add `.github/workflows/stayline.yml` to your repository. On every pull request, Stayline reconciles `.iflp/links.json` against the PR files, posts (or updates) a single PR comment listing affected specs/tests/docs, and optionally blocks merge on unreviewed drift:

```yaml
name: Stayline Drift Check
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
      - uses: nakario/iflp@v0.3.0
        with:
          fail-on-drift: 'false' # Start in warn mode; set to 'true' to gate merges
          comment: 'true'
```

Clean PRs receive no comment spam; if a previous drift comment existed and the drift is fixed, the existing comment is updated to **All Links Verified**.

---

## AI Coding Agents (MCP Server)

Stayline ships a zero-dependency standard MCP stdio server (`stayline mcp`). Add it to your agent's MCP configuration (`.mcp.json`, Claude Code, Cursor, Codex, Antigravity, etc.):

```json
{
  "mcpServers": {
    "stayline": {
      "command": "npx",
      "args": ["-y", "stayline", "mcp"]
    }
  }
}
```

Or from a local checkout:

```json
{
  "mcpServers": {
    "stayline": {
      "command": "node",
      "args": ["/path/to/iflp/dist/cli.cjs", "mcp", "--root", "."]
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `index_workspace` | Re-index files and reconcile `.iflp/links.json` |
| `check_drift` | Detect drifted anchors/relations (JSON or Markdown report) |
| `find_anchors` | Search definitions, headings, paragraphs, or byte spans |
| `list_links` | Bidirectional impact analysis (`in` / `out` / `both`) |
| `create_link` | Author a durable link (`owner: "agent"`, `note`, optional `shard`) |
| `remove_link` | Delete a durable link |
| `list_reviews` | List pending anchors, candidates, relations, and fresh tokens |
| `accept_anchor` | Accept a relocation candidate or rebind to a new span |
| `decide_link` | `confirm` or `retire` a relation with a PR-reviewable `note` |
| `sync_links` | Flush cleanly relocated durable links to `.iflp/links.json` |

Drop [skills/stayline/SKILL.md](skills/stayline/SKILL.md) into your agent skills directory (or link it from `AGENTS.md` / `CLAUDE.md`) so agents automatically check impact before editing and keep specs, tests, and `.iflp/links.json` in sync.

---

## Try the Bundled Shop Example

```sh
npm ci && npm run build
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.iflp --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

This connects TypeScript `fetch("/total")` -> Python `get_total` -> `pricing.py::amount` <- `guide.md` <- `checkout.png` region + `notes.txt` verification checklist.

---

## Two-Layer Storage & Large Repo Sharding

| Layer | Path | Git | Contents |
| --- | --- | --- | --- |
| Canonical linkbase | `.iflp/links.json` (and optional `.iflp/links/*.json`) | **Committed** | Durable links (`human`, `agent`, `lsp`), pinned anchors, review notes, sorted pretty JSON |
| Local index cache | `.iflp/index.json` | **Gitignored** | Auto-extracted Tree-sitter symbols, calls, Markdown links, HTTP routes |

For large monorepos, pass `--shard <name>` (CLI or MCP `create_link`) to store domain links in `.iflp/links/<name>.json` and avoid cross-team merge conflicts. Stayline automatically loads and reconciles `.iflp/links.json` plus all `.iflp/links/*.json` files.

---

## VS Code Extension & Ecosystem Tools

- **VS Code Extension** ([extension/README.md](extension/README.md)): Explorer backlinks view, Go to Definition / References integration, interactive PNG region overlay, and review UI. Automatically stays in sync with `.iflp/links.json`.
- **CLI compatibility**: Both `stayline` and `iflp` commands are installed.
- **Additional integrations**:
  - Read-only LSP server (`stayline lsp`) & external LSP reference capture (`stayline capture`)
  - IFLP JSON-RPC 2.0 server (`stayline serve`, see [docs/protocol.md](docs/protocol.md))
  - Python stdlib SQLite projector ([tools/iflp_sqlite.py](tools/iflp_sqlite.py))
  - Optional local Ollama relocation candidates (`stayline suggest`)

---

## Documentation

- [IFLP v0.3 Specification](docs/spec.md) & [JSON Schema](schema/iflp.schema.json)
- [AI Agent Skill Template](skills/stayline/SKILL.md)
- [Supported Languages & Adapters](docs/adapters.md)
- [JSON-RPC & Locators](docs/protocol.md)
- [LSP Integration](docs/lsp.md)
- [Security & Data Handling](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Japanese Guide (日本語)](README.ja.md)

## License

[MIT](LICENSE.txt)
