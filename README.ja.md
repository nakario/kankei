# Stayline (IFLP v0.3) — 日本語ガイド

**元のファイルに手を加えず、コード・仕様書・テスト・画像の対応関係とドリフト（乖離）を Git と CI で守るツール。**

Stayline はオープン規格 **IFLP (Inter-File Link Protocol) v0.3** に基づく CLI・MCP サーバー・GitHub Action・VS Code 拡張のスイートです。CLI は `stayline` と互換エイリアス `iflp` の両方が使えます。

[English README](README.md) · [IFLP v0.3 仕様書](docs/spec.md) · [JSON Schema](schema/iflp.schema.json) · [エージェント用スキル](skills/stayline/SKILL.md)

---

## 特長

- **CI に LLM API キー不要・完全決定論的**: ファイルの SHA-256、UTF-8 バイト範囲、前後文脈、Tree-sitter の構文 fingerprint でドリフトを高速・再現可能に検知します。
- **元ファイルを汚さない 2 層管理**:
  - **Git 管理する正本**: `.iflp/links.json`（大規模リポ向けに `.iflp/links/*.json` 分割も自動読み込み対応）
  - **ローカル索引キャッシュ（`.gitignore` 対象）**: `.iflp/index.json`
- **位置の再確定と意味の承認を分離**: 関数名のリネームには自動追従しつつ、関数本体の変更や仕様文の書き換えでは関連リンクを要確認として検知します。
- **AI コーディングエージェント対応（MCP 標準準拠）**: `stayline mcp` 経由でエージェントが影響調査・リンク作成・ドリフト修復（`note` 付き）まで行い、人間は Git の PR diff でコード・文書・リンクの根拠をまとめてレビューできます。

---

## クイックスタート

Node.js 20.19 以降が必要です。ソースから試す場合は先に `npm ci && npm run build` を実行してください。

```sh
# 1. リポジトリを初期化（.iflp/links.json 作成・.gitignore 更新・初回索引）
stayline init

# 2. 仕様書・テスト・画像領域をコードへリンク（元ファイルは無改変）
stayline link 'guide.md::合計額には送料を含みます。' explains 'pricing.py::amount' \
  --note '支払いガイドの記述が amount() の計算仕様と一致すること'
stayline link 'checkout.png::xywh=48,280,624,96' illustrates 'guide.md::合計額には送料を含みます。'

# 3. 関数定義から影響箇所を逆引き
stayline links 'pricing.py::amount' --in

# 4. ドリフト検知（CI・ローカル共通）
stayline check --strict
stayline check --format markdown
```

### 編集後のレビュー手順

```sh
stayline review
stayline accept <ANCHOR_ID> <ANCHOR_TOKEN> 1
stayline review
stayline confirm <LINK_ID> <NEW_LINK_TOKEN> --note "送料別の仕様へガイドを更新済み"
```

---

## GitHub Action（PR コメント自動投稿 & CI ゲート）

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
          fail-on-drift: 'false' # まずは警告モード。厳格運用なら 'true'
          comment: 'true'
```

---

## MCP サーバー接続（Claude Code / Cursor / Codex / Antigravity 等）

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

エージェント向けの運用ガイドは [skills/stayline/SKILL.md](skills/stayline/SKILL.md) に同梱しています。

## 同梱サンプル（ショップ）を試す

```sh
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.iflp --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

## ライセンス

[MIT](LICENSE.txt)
