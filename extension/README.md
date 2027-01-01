# Kankei — Cross-File Links & Drift Detection

Navigate and maintain external links across code, Markdown specs, tests, plain text, and image regions (PNG, JPEG, WebP) without modifying source files.

Links are persisted in `.kankei/links.json` (committed in Git) while the local Tree-sitter symbol index stays in `.kankei/cache/index.json` (gitignored via `.kankei/.gitignore`). Edits made in VS Code, CLI (`kankei`), or by AI coding agents via MCP (`kankei mcp`) automatically stay in sync.

## Try the Bundled Shop Example

1. Open a trusted local workspace folder and run **Kankei: Create Shop Example** from the Command Palette.
2. Put the cursor on `amount` in `pricing.py` and expand **Kankei** in Explorer to see incoming links from `server.py`, `guide.md`, and `checklist.txt`.
3. Open `guide.md`, select `"The total includes shipping."`, and follow the incoming link to `checkout.png` to view the highlighted total region.
4. Edit the sentence in `guide.md` and save. Run **Kankei: Review Changes** to confirm the relocated span first, then separately confirm or retire the relation.

## Use in Your Own Repository

- Run `kankei init` (or **Kankei: Index Workspace**) in a trusted workspace.
- Select text, right-click **Set Link Source**, then select the destination and click **Link Here** to pick a relation (`explains`, `specifies`, `verifies`, `illustrates`, etc.).
- Every link creation, deletion, or review decision automatically updates `.kankei/links.json` for clean Git PR diffs.
- Use **Capture Definition / Usages from Language Provider** to import references from any installed VS Code language server.
- Run **Kankei: Show Document Link Coverage** to inspect segment-level coverage; in dense mode (`.kankei/coverage.json`), Kankei highlights uncovered and `needs-human` document segments, adds a **Document Coverage** tree section, and shows workspace/file coverage in the status bar.
- Configure `kankei.navigation` (Go to Definition / References integration), `kankei.codeLens`, `kankei.decorations`, `kankei.coverageDecorations`, `kankei.autoIndex`, and `kankei.notifyOnReview` in VS Code Settings.

## 日本語クイックスタート

信頼済みワークスペースで **Kankei: ショップのサンプルを作成** を実行し、`pricing.py` の `amount` から Explorer の **Kankei** ビューを開くと、呼び出し元・ガイド・確認メモ・画像領域（PNG / JPEG / WebP）を双方向にたどれます。手動リンクやレビュー結果は Git 管理用の `.kankei/links.json` と自動的に同期され、Dense Mode（`.kankei/coverage.json`）では未リンク段落の装飾とステータスバーのカバレッジ表示も有効になります。

## License

MIT
