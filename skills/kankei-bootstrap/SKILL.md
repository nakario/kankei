---
name: kankei-bootstrap
description: Bootstrap initial Kankei links in an existing repository by running kankei doctor, identifying high-value specs/docs/tests, proposing concise invariant links for approval, and committing .kankei/links.json.
---

# Kankei Bootstrap Workflow

Use this skill when setting up Kankei in a repository for the first time or expanding link coverage to undocumented subsystems.

## 1. Diagnose the Repository

1. Run `kankei doctor --json` (or `kankei doctor`).
2. If `workspace.initialized` is `false`, run `kankei init` to create `.kankei/links.json` and `.kankei/.gitignore` (keeping `.kankei/cache/` ignored and `.kankei/links.json` tracked without editing the root `.gitignore`).
3. Review `suggestions.unlinkedDocs` and `suggestions.unlinkedTests` from the doctor report.

## 2. Discover High-Value Invariants

Focus on **5 to 12 high-signal links** that prevent silent drift—never spam boilerplate or trivial getters:

- **Business rules & pricing/auth/billing logic**: Spec paragraph or heading (`docs/...`) -> core implementation (`src/...::fnName`) with relation `explains` or `specifies`.
- **Public API & CLI contracts**: README/protocol section -> entrypoint or handler function with relation `explains`.
- **Critical verification suites**: Key test file or test function (`test/...`) -> target implementation with relation `verifies`.
- **Visual/UI invariants**: Screenshot region (`docs/screen.png::xywh=x,y,w,h`) -> UI spec or component with relation `illustrates`.

Use MCP `find_anchors` (`path` or `query`) to verify exact anchor locators (`path::symbol`, `path::#heading`, `path::L10-L20`, or `path::unique quote`).

## 3. Propose Links Before Writing

Present a concise table to the user before creating links (unless the user asked to proceed directly):

| # | Source (`from`) | Relation | Target (`to`) | Note (why this invariant matters) |
| --- | --- | --- | --- | --- |

For monorepos with multiple teams/domains, suggest `--shard <domain>` so links live in `.kankei/links/<domain>.json`.

## 4. Create Links & Verify Zero Drift

1. Call MCP `create_link` (or `kankei link ... --owner agent --note "..."`) for each approved link.
2. Always include a concise, PR-reviewable `note` explaining what contract must stay aligned.
3. Run MCP `check_drift` (`fast: true`) or `kankei check --strict` and verify 0 pending anchors and 0 pending relations.
4. Remind the user to commit `.kankei/links.json` (and `.kankei/links/*.json` if sharded) plus `.kankei/.gitignore`, and optionally add the Kankei GitHub Action workflow.
