# Changelog / 変更履歴

## 0.3.0 · Stayline (IFLP 0.3)

- Rebranded the tool suite as **Stayline** (`stayline` CLI + `iflp` compatibility alias) backed by the open **IFLP 0.3** protocol, under the **MIT License**.
- Added two-layer Git-native storage: canonical sorted `.iflp/links.json` (plus optional sharded `.iflp/links/*.json`) committed in Git and gitignored `.iflp/index.json` cache, with transparent auto-sync on curation and non-mutating fresh-clone CI drift checks.
- Extended IFLP schema to `0.3` (backwards-compatible reading of `0.2`) with `owner: "agent"` and PR-reviewable `note` and `reviewedBy` metadata.
- Added zero-dependency standard MCP stdio server (`stayline mcp`) with 10 tools and bundled AI agent skill (`skills/stayline/SKILL.md`).
- Added composite GitHub Action (`action.yml`, `scripts/action.mjs`) with automatic PR drift comment upserts and configurable Warn/Fail mode (`fail-on-drift`).
- Added `stayline init`, `stayline sync`, and `stayline check --format markdown`, and refreshed `README.md` as English-first OSS documentation (with `README.ja.md`).

## 0.2.0 · レビュー版

- UTF-8 交換形式と JSON Schema、版検証、双方向の参照、位置と関係を分けた確認キューを実装。
- 6 言語の構文解析、Markdown とテキストの解析、PNG 矩形、ファイル全体、サービス設定を使った HTTP の照合。
- CLI、標準入出力の JSON-RPC、読み取り専用 LSP サーバーと言語サーバーからの取り込み、VS Code 拡張、SQLite への投影、ローカル Ollama への任意の候補依頼。
- ショップ、多言語、LSP の 3 例を収録。初期草案のシナリオを自動試験へ移植。

## 0.1 · 構想

初期の設計メモと試験データ。`docs/history` に保存。形式の互換性はなく、0.2 のインポート入力としては扱わない。
