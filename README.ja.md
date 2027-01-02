# Kankei — 日本語ガイド

![doc link coverage](badges/doc-coverage.svg)

**元のファイルに手を加えず、コード・仕様書・テスト・画像の対応関係とドリフト（乖離）を Git と CI で守るツール。**

コードを変更したとき、それを説明している仕様書やテスト、UI のスクリーンショットはいつの間にか古くなりがちです。**Kankei**（日本語の「関係」に由来）は、関数定義・仕様書の 1 文・Markdown の見出し・テスト・画像上の矩形領域など、リポジトリ内の正確な範囲どうしを外部ファイル（`.kankei/links.json`）で結びつけ、片方が変更されたときに乖離を自動検知します。

元のソースコードやドキュメントに特殊なコメントやタグを埋め込む必要はありません。CLI・GitHub Action・VS Code 拡張・AI コーディングエージェント（MCP）のすべてが同じ `.kankei/links.json` を共有します。

[English README](README.md) · [クイックスタート](#クイックスタート) · [AI コーディングエージェント連携](#ai-コーディングエージェント連携) · [GitHub Action](#github-action) · [ドキュメント一覧](#ドキュメント一覧)

---

## どんな仕組みか

ソースコードやドキュメントに直接リンク ID を書き込む代わりに、対応関係だけを外部ファイルに記録します。

```text
docs/billing.md  ("Total includes shipping.") ──explains──▶ src/pricing.py (amount)
tests/checklist.txt ("Verify total...")       ──verifies──▶ src/pricing.py (amount)
docs/checkout.png (合計欄の矩形領域)          ─illustrates─▶ docs/billing.md ("Total includes shipping.")
```

ファイルが編集されると、Kankei は決定論的にリンクを照合します。

- **純粋な関数リネームや無変更のファイル移動**（`amount` → `order_amount` など本体不変）: 自動で追従し、**誤検知を出しません**。
- **処理内容の変更や仕様文の書き換え**（関数本体の変更や文章の修正）: 影響を受けるリンクを検知し、確認が必要な箇所を正確に提示します。
- **「位置の再確定」と「意味の承認」を分離**: 編集された箇所の新しい位置を確定する手順と、「この対応関係は今も正しいか」を承認する手順を分けているため、文章を書き換えただけで意味まで自動的に承認されることはありません。

---

## 特長

- **元ファイルを一切汚さない**: ソースコードや仕様書にコメントタグや frontmatter 用の識別子を埋め込みません。リンクは `.kankei/links.json` に集約され、コード側から関連ドキュメントを逆引きできます。
- **CI に LLM API キー不要・高速で決定論的**: ファイルの SHA-256 ハッシュ、UTF-8 バイト範囲、前後文脈、Tree-sitter の構文フィンガープリントでドリフトを検知します。トークン課金なし・再現性 100% で毎回の PR を検査できます。
- **コード・文書・画像を横断してリンク可能**: Python、TypeScript / JavaScript、Go、Rust、Java、Markdown、reStructuredText、AsciiDoc、プレーンテキスト、および画像領域（PNG / JPEG / WebP）に対応しています。
- **人間と AI コーディングエージェントの協働設計**: Claude Code・Codex CLI・Cursor・Gemini CLI・Antigravity などのエージェントが MCP と自動フック経由で影響調査・文書更新・ドリフト解消まで行い、人間は Git の PR diff でコード・文書・リンクの理由（`note`）をまとめてレビューできます。
- **オープンでベンダー非依存な形式**: JSON Schema で検証されるプレーンな JSON を採用しており、クラウド DB や特定エディタへのロックインがありません。

---

## クイックスタート

**Node.js 20.19 以降**が必要です。公開後は `npx kankei` で実行でき、ソースから試す場合は先に `npm ci && npm run build` を実行して `kankei` の代わりに `node dist/cli.cjs` を使ってください。

### 1. リポジトリを初期化する

```sh
kankei init
```

Git 管理する `.kankei/links.json` と `.kankei/.gitignore` が作成されます（`.kankei/.gitignore` がローカルキャッシュを自動で除外するため、リポジトリルートの `.gitignore` は変更されません）。

### 2. 最初のリンクを作る

既存リポジトリで「どこからリンクを張ればよいか」を見つけたい場合は、まず候補を提案させられます。

```sh
kankei discover
```

直接リンクを作成する場合は `kankei link <元> <関係> <先>` を実行します。

```sh
# 仕様書の 1 文を関数定義へリンク
kankei link 'docs/billing.md::Total includes shipping.' explains 'src/pricing.py::amount' \
  --note '支払いガイドの記述が amount() の計算仕様と一致すること'

# テストや確認項目を同じ関数へリンク
kankei link 'tests/checklist.txt::Verify total matches cart items.' verifies 'src/pricing.py::amount'

# スクリーンショットの矩形領域（PNG / JPEG / WebP）を仕様書の 1 文へリンク
kankei link 'docs/checkout.png::xywh=48,280,624,96' illustrates 'docs/billing.md::Total includes shipping.'
```

範囲指定（ロケータ）には、シンボル名（`file::symbol`）、一意な引用文（`file::文章`）、Markdown 見出し（`file::#heading-slug`）、要件 ID（`file::req=FR-001` / `file::FR-001`）、行範囲（`file::L10-L20`）、ファイル全体（`file`）、画像の矩形（`image.png::xywh=x,y,w,h`）が使えます。

### 3. 影響範囲の逆引きとドリフト検知

関数を修正する前に、その関数に依存している仕様書やテストを逆引きできます。

```sh
kankei links 'src/pricing.py::amount' --in
```

編集後や CI で、リンク先に乖離が起きていないか検査します。

```sh
kankei check --strict

# 大規模リポジトリ向け: リンク対象ファイルを優先検査（ファイル移動時は自動で全体スキャンへフォールバック）
kankei check --fast --strict

# PR コメント向けの Markdown レポートを出力
kankei check --format markdown
```

### 4. ドリフトのレビューと解消

リンク先が編集された場合、Kankei は次の 2 ステップで安全に解消します。

1. **新しい位置を確定する（`accept`）**: 編集された文章やシンボルが現在のファイルのどこにあるかを確認・確定します。
2. **関係の継続または終了を判断する（`confirm` / `retire`）**: コードと仕様書の内容が今も一致しているか確認して承認します（通常の `confirm` では `--note` を省略して既存の契約メモを維持し、契約自体が変わった場合や `retire` 時のみ更新します）。

```sh
# ステップ 1: 要確認一覧を表示し、移動・編集されたアンカーの候補 1 を承認
kankei review
kankei accept <ANCHOR_ID> <ANCHOR_TOKEN> 1

# ステップ 2: 位置確定後の最新トークンを再取得し、リンクを承認（または retire で終了）
kankei review
kankei confirm <LINK_ID> <NEW_LINK_TOKEN>
```

リンク作成やレビュー操作の結果は、`.kankei/links.json` とローカルキャッシュの両方へ自動で反映されます。

### 同梱サンプル（ショップ）で試す

自分のリポジトリを初期化する前に動作を体験したい場合は、同梱のサンプルワークスペースを試せます。

```sh
npm ci && npm run build
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.kankei --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

TypeScript の `fetch("/total")` → Python の `get_total` → `pricing.py::amount` ← `guide.md` ← `checkout.png` の画像領域 + `checklist.txt` の確認リストが双方向に繋がっている様子を確認できます。

---

## AI コーディングエージェント連携

次の 1 コマンドで、環境内にあるコーディングエージェントへ MCP サーバー・エージェント用スキル・自動ドリフト検査フックを一括設定できます。

```sh
kankei install
```

対応対象: **Claude Code**（`claude`）、**Codex CLI**（`codex`）、**Cursor**（`cursor`）、**Gemini CLI**（`gemini`）、**Antigravity**（`antigravity`）、および任意の **Git `pre-commit` フック**（`--git-hook` / `--target git`）。

- **ターン終了時の自動ドリフト検査（デフォルト `--hook stop`）**: エージェントのターン終了時に `kankei hook` が自動実行されます。`.kankei/links.json` が無いリポジトリでは即座に無音終了するため他プロジェクトに影響しません。未解消のドリフトが残っている場合のみ、無限ループ防止ガード付きで 1 回だけエージェントへ差し戻し、ドキュメント更新やドリフト解消を促します。
- **デフォルトはプロジェクトローカル設定（`--scope local`）**: リポジトリ内に共有可能な設定（`.mcp.json`、`.codex/config.toml`、`.cursor/mcp.json`、`.gemini/settings.json`、`.agents/plugins/kankei/`）を書き出すため、Kankei 未導入の他プロジェクトに影響しません。マシン全体で一括利用したい場合は `--scope global` を指定できます（グローバル導入時も、`.kankei/links.json` が無いリポジトリではフック・スキル・MCP すべてが休眠し、副作用を起こしません）。

よく使う設定・運用コマンド：

```sh
# 特定のエージェント指定 + Git pre-commit フックを非対話で導入
kankei install --target claude,cursor --git-hook --yes

# ファイル編集後（PostToolUse / AfterTool）＋ ターン終了時（Stop）の両方で検査
kankei install --hook both --yes

# ファイルを変更せず設定スニペットだけ確認
kankei install --print-config claude

# 有用な初期リンク候補（少数スターター／段階拡張）を提案
kankei discover

# ワークスペースの健全性・エージェント設定・未リンクの docs/tests を診断
kankei doctor

# Kankei の設定のみを安全に削除（他の MCP サーバーやフックは保持）
kankei uninstall
```

エージェント向けの運用スキルとして [skills/kankei/SKILL.md](skills/kankei/SKILL.md)（日々のドリフト運用）、[skills/kankei-bootstrap/SKILL.md](skills/kankei-bootstrap/SKILL.md)（初期リンクの対話的導入）、[skills/kankei-dense/SKILL.md](skills/kankei-dense/SKILL.md)（セグメント単位の dense カバレッジ運用）の 3 つを同梱しており、`plugin/` 配下にマルチエージェント向けプラグイン定義も用意しています。

### 手動で MCP サーバーを設定する場合

任意の MCP クライアントから標準入出力サーバー `kankei mcp` を利用できます。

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

### 提供される MCP ツール

| ツール | 用途 |
| --- | --- |
| `index_workspace` | ファイルを再索引し、`.kankei/links.json` と照合 |
| `check_drift` | ドリフトしたアンカーやリンクを検知（JSON / Markdown） |
| `discover_links` | 初期スターターまたは段階拡張用の doc↔code 候補を提案 |
| `find_anchors` | 定義・見出し・段落・バイト範囲を検索 |
| `list_links` | 双方向の影響調査（`in` / `out` / `both`） |
| `create_link` | 永続リンクを作成（`owner: "agent"`、`note`、任意の `shard`） |
| `remove_link` | 永続リンクを削除 |
| `list_reviews` | 要確認アンカー・移動候補・リンク・最新トークンを一覧取得 |
| `accept_anchor` | 移動候補の承認または新しい範囲への再紐付け |
| `decide_link` | リンクを `confirm` または `retire`（`note` 省略時は既存の契約メモを維持） |
| `sync_links` | 自動追従した永続リンクを `.kankei/links.json` へ反映 |
| `inspect_coverage` | Markdown / RST / AsciiDoc / テキスト / HTML / JSX / TSX のセグメント単位（またはブロック単位）カバレッジを計測 |
| `mark_coverage` | セグメントを `exempt`（対象外）または `needs-human`（人間へヒント依頼）として `.kankei/coverage.json` に永続化 |
| `clear_coverage` | カバレッジ注釈を ID 指定で削除、または編集で古くなった注釈を一括削除 |
| `batch_create_links` | 複数の永続リンクを1回の呼び出しでまとめて作成（dense モード向け） |
| `batch_resolve_reviews` | 複数のドリフトアンカーとリンクを1回の呼び出しで一括解決（トークン自動更新） |

---

## Dense モード（セグメント単位のドキュメントカバレッジ）

AI コーディングエージェントにリンク作成・追従を任せられる環境では、見出しやブロック単位より細かい **dense モード** を使えます。Kankei はドキュメントや UI コピー（Markdown / RST / AsciiDoc / テキスト / HTML / JSX / TSX）を **セグメント**（文・箇条書き項目・テーブル行・可視 UI テキスト）に分解し、どこにリンク漏れがあるかを計測します。

```sh
# dense モードを有効にして初期化（.kankei/coverage.json を作成）
npx kankei init --dense

# セグメント単位のカバレッジを確認（見出しリンクや複数セグメントのブロックリンクだけではカバー済みにしない）
npx kankei coverage
npx kankei coverage --audit             # 明示参照漏れ・短スパンマスク・規範 exempt・未リンクファイルを監査
npx kankei coverage --format markdown --badge badges/doc-coverage.svg --badge-json badges/doc-coverage.json
npx kankei coverage --min-coverage 90   # 下回ると終了コード 2 で失敗

# つなぎ文を理由付きで対象外にしたり、AI で解決できない箇所を人間にエスカレーション
npx kankei exempt "docs/guide.md::Welcome to the guide." --reason "Introductory greeting"
npx kankei escalate "docs/guide.md::Retries use exponential backoff." --reason "src/client.ts にリトライ実装が見当たりません"
npx kankei coverage-clear --prune       # 文面変更で古くなった注釈を掃除
```

同梱の `kankei-dense` スキルを使うと、AI エージェントが `inspect_coverage` で未カバーのセグメントを順に潰し、`batch_create_links` で一括リンク、つなぎ文は `exempt`、どうしてもコードベースから解決できない箇所だけ `needs-human` として人間にヒントを依頼する運用が回せます。`exempt` / `needs-human` にしたセグメントでも、あとで文面が書き換われば自動で `uncovered` に復帰します。また、修正に伴う大量のドリフトも `batch_resolve_reviews` で AI が一気に解消できます。

---

## GitHub Action

`.github/workflows/kankei.yml` を追加すると、Pull Request ごとに `.kankei/links.json` を照合し、影響を受ける仕様書・テスト・ドキュメントを 1 件の PR コメントとして自動投稿・更新します。必要に応じてカバレッジレポート・バッジ出力や最小カバレッジによるマージゲートも有効にできます。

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
          fail-on-drift: 'false' # まずは警告モード。マージを止める場合は 'true'
          comment: 'true'
          # dense モードのカバレッジ出力・バッジ生成・しきい値ゲート（任意）:
          # coverage: 'true'
          # min-coverage: '80'
          # coverage-granularity: 'segment' # または 'block'
          # coverage-badge: 'badges/doc-coverage.svg'
          # coverage-badge-json: 'badges/doc-coverage.json'
```

ドリフトが無い PR には不要なコメントを出しません。以前ドリフト警告が出ていた PR で問題が解消された場合は、同じコメントが **All Links Verified** へ自動更新されます。`coverage: 'true'`（または `min-coverage` / バッジ出力）を指定すると、カバレッジ表も追記され、`coverage-percent` / `uncovered-segments` / `needs-human-segments` が出力されます。

---

## VS Code 拡張・その他の連携

- **VS Code 拡張**（[extension/README.md](extension/README.md)）: Explorer のバックリンク一覧、定義へ移動 / 参照検索との統合、画像矩形（PNG / JPEG / WebP）のオーバーレイ表示、レビュー UI を提供し、`.kankei/links.json` と自動同期します。
- **その他のツール・プロトコル**:
  - 読み取り専用 LSP サーバー（`kankei lsp`）と外部 LSP / SCIP からの参照取り込み（`kankei capture`, `kankei capture --scip`）— [docs/lsp.md](docs/lsp.md)
  - ローカル JSON-RPC 2.0 サーバー（`kankei serve`）— [docs/protocol.md](docs/protocol.md)
  - Python 標準ライブラリのみの SQLite 出力ツール — [tools/kankei_sqlite.py](tools/kankei_sqlite.py)
  - 任意のローカル Ollama による移動候補提案（`kankei suggest`）— [docs/adapters.md](docs/adapters.md)

---

## リポジトリに作成されるファイル

Kankei は「Git 管理する永続リンク・カバレッジ注釈」と「ローカル専用キャッシュ」を明確に分けて管理します。

| 層 | パス | Git 管理 | 内容 |
| --- | --- | --- | --- |
| リンク正本 | `.kankei/links.json`（必要に応じて `.kankei/links/*.json` と `.kankei/.gitignore`） | **コミットする** | 永続リンク（`human` / `agent` / `lsp`）、アンカー情報、契約メモ（`note`）、整形済みソート JSON |
| カバレッジ注釈（任意） | `.kankei/coverage.json` | **コミットする** | dense モード設定と `exempt` / `needs-human` セグメント注釈（テキストバインディング付き、編集時に自動失効） |
| ローカルキャッシュ | `.kankei/cache/`（`index.json`、`parse-cache.json`、ロックファイル） | **自動除外**（`.kankei/.gitignore`） | Tree-sitter で自動抽出したシンボル・呼び出し・Markdown リンク・HTTP ルート・差分解析キャッシュ |

大規模なモノレポでは、CLI や MCP の `create_link` に `--shard <name>` を指定することでドメインごとに `.kankei/links/<name>.json` へ分割でき、チーム間のマージ競合を防げます。Kankei は `.kankei/links.json` と `.kankei/links/*.json` をすべて自動で読み込みます。

---

## 他ツールとの比較・棲み分け

Kankei は **「コードと仕様書・テスト・UI スクショの境界」を元ファイル無改変・LLM 不要・ゼロインフラで守る** ことに特化しています。

| カテゴリ / 代表ツール | 主な対象 | 元ファイル改変 | CI の決定性（LLM不要） | Kankei との違い・棲み分け |
| --- | --- | --- | --- | --- |
| **Kankei** | コード ↔ 仕様 ↔ テスト ↔ HTTP ↔ **画像矩形 (PNG/JPEG/WebP)** | **なし**（`.kankei/links.json`） | **はい**（`--fast` 5ms 未満） | 完全非侵襲、位置と意味の承認分離、5 エージェント MCP + Hook 統合 |
| **決定論的ドリフト CLI** (`fiberplane/drift`, `artgraph`, `ContextGit`) | コード ↔ Markdown / 要求 ID | あり（frontmatter / `// @impl` 等） | はい | 最直接競合。Kankei は元ファイル無改変・画像矩形（PNG/JPEG/WebP）・二段階承認・5 エージェント対応で差別化 |
| **コードグラフ MCP** (`Google SpannerCG`, `SCIP`, `Serena`, `GitNexus`) | **コード ↔ コード**（多言語・マルチリポ） | 最小 / なし | 対象外（読取コードグラフ） | **補完関係**: コード内コールグラフは SpannerCG / SCIP、仕様・テスト・UI のドリフト検知＆承認は Kankei |
| **仕様駆動開発 (SDD)** (`Spec Kit`, `Kiro`, `OpenSpec`, `Tessl`) | 仕様 → 計画 → 実装（**前半工程**） | 仕様テンプレート | 検証は多くが LLM 依存 | **補完関係**: SDD で作った仕様と実装の**後半ドリフト検証**を Kankei が決定論的に担保 |
| **LLM ドリフト SaaS** (`DeepDocs`, `Moxie Docs`, `DocDrift`, `Dosu`) / Post-Swimm | コード ↔ ドキュメント | 修正 PR を自動作成 | いいえ（トークン・月額課金） | Kankei は MIT OSS・トークン不要の CI ゲートを提供し、修正はローカルのエージェントが MCP 経由で実施 |

詳細な比較表・**Spec Kit / Kiro / OpenSpec 向け 3 分連携レシピ**・Tree-sitter と将来の SCIP 取り込み方針は [docs/comparison.md](docs/comparison.md) を参照してください。

---

## ドキュメント一覧

**ガイド・ワークフロー**
- [English README](README.md)
- [他ツールとの比較・SDD 連携レシピ](docs/comparison.md)
- [AI エージェント運用スキル（日常運用）](skills/kankei/SKILL.md)
- [AI エージェント導入スキル（初期リンク構築）](skills/kankei-bootstrap/SKILL.md)
- [ビジョン・設計方針・ロードマップ](docs/plan.md)

**エディタ・外部連携**
- [VS Code 拡張ガイド](extension/README.md)
- [対応言語・アダプタ仕様](docs/adapters.md)
- [コード内コメントのリンクと LSP 補完](docs/comments.md)
- [LSP 連携](docs/lsp.md)
- [JSON-RPC 2.0・ロケータ仕様](docs/protocol.md)

**仕様・リファレンス**
- [交換フォーマット仕様書](docs/spec.md) / [JSON Schema](schema/kankei.schema.json)
- [テスト・検証ガイド](docs/verification.md)
- [ドキュメント索引（KANKEI.md）](KANKEI.md)

**プロジェクト情報**
- [セキュリティとデータ取り扱い](SECURITY.md)
- [コントリビューションガイド](CONTRIBUTING.md)
- [変更履歴（Changelog）](CHANGELOG.md)

## ライセンス

[MIT](LICENSE.txt)
