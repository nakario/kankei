# Kankei (v0.3) — 日本語ガイド

**元のファイルに手を加えず、コード・仕様書・テスト・画像の対応関係とドリフト（乖離）を Git と CI で守るツール。**

Kankei はオープンな外部リンク形式（`0.3`）に基づく CLI・MCP サーバー・GitHub Action・VS Code 拡張のスイートです。

[English README](README.md) · [Kankei v0.3 仕様書](docs/spec.md) · [JSON Schema](schema/kankei.schema.json) · [エージェント用スキル](skills/kankei/SKILL.md)

---

## 特長

- **CI に LLM API キー不要・完全決定論的**: ファイルの SHA-256、UTF-8 バイト範囲、前後文脈、Tree-sitter の構文 fingerprint でドリフトを高速・再現可能に検知します。
- **元ファイルを汚さない 2 層管理**:
  - **Git 管理する正本**: `.kankei/links.json`（大規模リポ向けに `.kankei/links/*.json` 分割も自動読み込み対応）と `.kankei/.gitignore`
  - **ローカルキャッシュ（`.kankei/.gitignore` で自動除外）**: `.kankei/cache/`（`index.json`・解析キャッシュ・ロックファイル等を集約。ルート `.gitignore` は汚しません）
- **位置の再確定と意味の承認を分離**: 関数名のリネームには自動追従しつつ、関数本体の変更や仕様文の書き換えでは関連リンクを要確認として検知します。
- **AI コーディングエージェント対応（MCP 標準準拠）**: `kankei mcp` 経由でエージェントが影響調査・リンク作成・ドリフト修復（`note` 付き）まで行い、人間は Git の PR diff でコード・文書・リンクの根拠をまとめてレビューできます。

---

## クイックスタート

Node.js 20.19 以降が必要です。ソースから試す場合は先に `npm ci && npm run build` を実行してください。

```sh
# 1. リポジトリを初期化（.kankei/links.json と .kankei/.gitignore を作成・初回索引）
kankei init

# 2. 仕様書・テスト・画像領域（PNG / JPEG / WebP）をコードへリンク（元ファイルは無改変）
kankei link 'guide.md::The total includes shipping.' explains 'pricing.py::amount' \
  --note '支払いガイドの記述が amount() の計算仕様と一致すること'
kankei link 'checkout.png::xywh=48,280,624,96' illustrates 'guide.md::The total includes shipping.'

# 3. 関数定義から影響箇所を逆引き
kankei links 'pricing.py::amount' --in

# 4. ドリフト検知（CI・ローカル共通、大規模レポは --fast でリンク対象ファイル優先）
kankei check --strict
kankei check --fast --strict
kankei check --format markdown
```

### 編集後のレビュー手順

```sh
kankei review
kankei accept <ANCHOR_ID> <ANCHOR_TOKEN> 1
kankei review
kankei confirm <LINK_ID> <NEW_LINK_TOKEN> --note "送料別の仕様へガイドを更新済み"
```

---

## GitHub Action（PR コメント自動投稿 & CI ゲート）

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
          fail-on-drift: 'false' # まずは警告モード。厳格運用なら 'true'
          comment: 'true'
```

---

## AI コーディングエージェント自動導入（ワンコマンド + 自動検査フック）

```sh
# 検出したエージェント（Claude Code / Codex / Cursor / Gemini CLI / Antigravity）へ
# MCP サーバー・SKILL.md・ターン終了時の自動ドリフト検査フックを一括設定（デフォルト global）
kankei install

# プロジェクトローカルへ配置、Git pre-commit フックも有効にする場合
kankei install --scope local --git-hook --yes

# 編集後（PostToolUse）＋ 終了時（Stop）の両方で検査する場合
kankei install --hook both --yes

# 設定スニペットの確認のみ（ファイル未変更）
kankei install --print-config claude

# 有用な初期リンク候補（少数スターター／段階拡張）を提案（AI エージェント経由のレビュー推奨）
kankei discover

# ワークスペースの健全性・各エージェント設定・未リンクの docs/tests を診断
kankei doctor

# Kankei の設定のみを安全に削除
kankei uninstall
```

`.kankei/links.json` が無いリポジトリではフックが即座に無音終了するため、他プロジェクトに影響しません。未解消ドリフトがある場合のみターン終了時に 1 回だけエージェントへ差し戻します。

手動で MCP だけ設定する場合：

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

エージェント向けの運用スキルは [skills/kankei/SKILL.md](skills/kankei/SKILL.md) および初期リンク導入用スキル [skills/kankei-bootstrap/SKILL.md](skills/kankei-bootstrap/SKILL.md) に同梱しており、`plugin/`（`.claude-plugin/`・`.agents/plugins/`・`plugin/gemini-extension.json`）からマルチエージェントプラグインとしても利用できます。

## 他ツールとの比較・棲み分け

Kankei は **「コードと仕様書・テスト・UI スクショの境界」を元ファイル無改変・LLM 不要・ゼロインフラで守る** ことに特化しています。

| カテゴリ / 代表ツール | 主な対象 | 元ファイル改変 | CI の決定性（LLM不要） | Kankei との違い・棲み分け |
| --- | --- | --- | --- | --- |
| **Kankei (v0.4.0)** | コード ↔ 仕様 ↔ テスト ↔ HTTP ↔ **画像矩形 (PNG/JPEG/WebP)** | **なし**（`.kankei/links.json`） | **はい**（`--fast` 5ms 未満） | 完全非侵襲、位置と意味の承認分離、5エージェント MCP + Hook 統合 |
| **決定論的ドリフト CLI** (`fiberplane/drift`, `artgraph`, `ContextGit`) | コード ↔ Markdown / 要求 ID | あり（frontmatter / `// @impl` 等） | はい | 最直接競合。Kankei は元ファイル無改変・画像矩形（PNG/JPEG/WebP）・二段階承認・5エージェント対応で差別化 |
| **コードグラフ MCP** (`Google SpannerCG`, `SCIP`, `Serena`, `GitNexus`) | **コード ↔ コード**（多言語・マルチリポ） | 最小 / なし | 対象外（読取コードグラフ） | **補完関係**: コード内コールグラフは SpannerCG / SCIP、仕様・テスト・UI のドリフト検知＆承認は Kankei |
| **仕様駆動開発 (SDD)** (`Spec Kit`, `Kiro`, `OpenSpec`, `Tessl`) | 仕様 → 計画 → 実装（**前半工程**） | 仕様テンプレート | 検証は多くが LLM 依存 | **補完関係**: SDD で作った仕様と実装の**後半ドリフト検証**を Kankei が決定論的に担保 |
| **LLM ドリフト SaaS** (`DeepDocs`, `Moxie Docs`, `DocDrift`, `Dosu`) / Post-Swimm | コード ↔ ドキュメント | 修正 PR を自動作成 | いいえ（トークン・月額課金） | Kankei は MIT OSS・トークン不要の CI ゲートを提供し、修正はローカルのエージェントが MCP 経由で実施 |

詳細な比較表・**Spec Kit / Kiro / OpenSpec 向け 3 分連携レシピ**・Tree-sitter と将来の SCIP 取り込み方針は [docs/comparison.md](docs/comparison.md) および [docs/plan.md](docs/plan.md) を参照してください。

## 同梱サンプル（ショップ）を試す

```sh
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.kankei --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

## ライセンス

[MIT](LICENSE.txt)
