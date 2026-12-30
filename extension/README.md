# Stayline (IFLP) — Cross-File Links & Drift Detection

Navigate and maintain external links across code, Markdown specs, tests, plain text, and PNG image regions without modifying source files.

Links are persisted in `.iflp/links.json` (committed in Git) while the local Tree-sitter symbol index stays in `.iflp/index.json` (gitignored). Edits made in VS Code, CLI (`stayline`), or by AI coding agents via MCP (`stayline mcp`) automatically stay in sync.

## Try the Bundled Shop Example

1. Open a trusted local workspace folder and run **IFLP: Create Shop Example** from the Command Palette.
2. Put the cursor on `amount` in `pricing.py` and expand **IFLP** in Explorer to see incoming links from `server.py`, `guide.md`, and `notes.txt`.
3. Open `guide.md`, select `"The total includes shipping."`, and follow the incoming link to `checkout.png` to view the highlighted total region.
4. Edit the sentence in `guide.md` and save. Run **IFLP: Review Changes** to confirm the relocated span first, then separately confirm or retire the relation.

## Use in Your Own Repository

- Run `stayline init` (or **IFLP: Index Workspace**) in a trusted workspace.
- Select text, right-click **Set Link Source**, then select the destination and click **Link Here** to pick a relation (`explains`, `specifies`, `verifies`, `illustrates`, etc.).
- Every link creation, deletion, or review decision automatically updates `.iflp/links.json` for clean Git PR diffs.
- Use **Capture Definition / Usages from Language Provider** to import references from any installed VS Code language server.
- Configure `iflp.navigation` (Go to Definition / References integration), `iflp.autoIndex`, and `iflp.notifyOnReview` in VS Code Settings.

## 日本語クイックスタート

信頼済みワークスペースで **IFLP: ショップのサンプルを作成** を実行し、`pricing.py` の `amount` から Explorer の **IFLP** ビューを開くと、呼び出し元・ガイド・確認メモ・PNG 画像領域を双方向にたどれます。手動リンクやレビュー結果は Git 管理用の `.iflp/links.json` と自動的に同期されます。

## License

MIT
