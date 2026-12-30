# IFLP 0.3 交換形式

オープン規格ドラフト。キーワード「必須」「禁止」はこの版の相互運用要件を示す。特定のエディター、データベース、言語モデルへの依存はない。機械可読な構造定義は同梱の `schema/iflp.schema.json`（JSON Schema draft-07）を参照する。0.3 準拠の読み手は 0.2 のスナップショットも読み込み可能とする。

## 1. 何を交換するか

一つのワークスペースを基準とする UTF-8 JSON オブジェクトを交換する。最小の有効例は次のとおり。

```json
{"iflp":"0.3","resources":[],"anchors":[],"links":[],"diagnostics":[]}
```

| キー | 役割 |
| --- | --- |
| `iflp` | 形式の版（`0.3`。読み手は `0.2` も受理する）。未知の版を無断で上書きしない |
| `resources` | パス、版、形式とバイト数。パスごとに一つ |
| `anchors` | 同一性と各版での所在 |
| `links` | 二つのアンカー間の有向関係 |
| `diagnostics` | 解析範囲の制限や未解決 URL などの警告 |
| `policy` | 任意。参照実装では索引構築に使った除外規則と設定の識別子 |

参照実装（Stayline）は 2 層保存を採用する。Git 管理する正本リンクベースは `.iflp/links.json`（大規模リポ向けの分割ファイル `.iflp/links/*.json` を含む）に整形・決定論ソート済みの同形式 JSON として保存し、自動解析を含む完全なローカル索引キャッシュは `.iflp/index.json`（`.gitignore` 対象）に保存する。`export` は永続リンク（`human`・`agent`・`lsp`）と参照先アンカー・リソースだけを抽出した同形式の JSON を出力する。推奨拡張子は `.iflp` または `.json`。

## 2. リソースと版

`path` はワークスペースルートからの相対パスで区切りは `/`。絶対パス、空の要素、`.`、`..`、バックスラッシュ、制御文字、コロンは使用禁止。参照実装ではシンボリックリンク、管理フォルダー、Windows 予約名も許可しない。受信した文字列をそのまま OS コマンドや URI として実行しない。

`revision` は元バイト列の SHA-256 の小文字 64 桁の十六進表記に `sha256:` を付けた値。改行、Unicode、BOM を変換しない。`size` は元のバイト数。`format` には `python`、`typescript`、`markdown`、`text`、`png`、`asset` などの解析上の区分を使う。版は場所の検証に使う。ファイルの出所や信頼性を証明するものではない。

## 3. アンカー

`id` は同一索引内の永続識別子で、ラベルが変更されても同じ対象と確認できれば維持する。実装は `a_` と UUID を使う。`kind` は `definition`、`use`、`heading`、`paragraph`、`mention`、`url`、`request`、`selection`、`file`、`region` のいずれか。`label` は表示用。定義と各使用箇所は別々の ID を持つ。

`binding` は最後に確認できた対象を示す。全種類に `kind` と `revision` が必要。対象を含むファイルはアンカーの `path` に置く。

| binding.kind | 必須の追加フィールド | 解釈 |
| --- | --- | --- |
| `text` | `start, end, exact, prefix, suffix` | UTF-8 の 0 起点半開バイト区間。両端は文字境界。1〜16,384 バイト |
| `rect` | `x, y, width, height` | PNG の画素配列の左上が原点、右・下が正。正の幅と高さ、画像内に収まる整数 |
| `file` | なし | ファイル全体。内容の解釈は不要 |

`exact` の UTF-8 バイト列は元ファイルの `[start,end)` に一致することが必須。`prefix` と `suffix` は直前・直後の最大 96 バイトを文字境界内に切り詰めたもの。文頭・文末では空文字を許可する。`😀x` の `x` はバイト範囲 `[4,5)`。LSP の UTF-16 座標では `[2,3)` になる。

`fingerprint` は任意。参照実装では構文ノードの種別と、名前を除いた宣言または呼び出しの内容から計算する。単独で恒久 ID として扱うことは禁止。

| 状態 | 読み手の扱い |
| --- | --- |
| `resolved` | 現行リソースと版が一致し、位置が妥当なら移動可能 |
| `review` | 候補の確認待ち。`candidates` の各項目は新版の `binding` と `reason` を含む |
| `unresolved` | 対象が見つからない。最後の位置は保管し、新たな場所を指定できるようにする |

位置が未確認の場合は `issue` に経緯を残せる。過去のバインディングを現行版の位置として表示しない。ファイル消失時にはそのパスが `resources` に存在しなくてもよい。

## 4. リンク

```json
{
  "id": "l_1",
  "source": "a_rule",
  "target": "a_amount",
  "rel": "explains",
  "owner": "human",
  "status": "active"
}
```

上はリンク一件の抜粋。`source` と `target` は異なる既存アンカーの ID。逆向き探索には同じレコードを使う。`id` はリンク集合内で一意。`(source,target,rel,owner)` の重複を禁止する。

| rel | 方向 |
| --- | --- |
| `references` | 参照箇所から定義、または文書内リンクから参照先 |
| `calls` | API リクエストから処理関数 |
| `mentions` | 文中の識別子から言及対象 |
| `explains` / `specifies` | 説明・仕様から対象 |
| `illustrates` / `verifies` | 図・検証方法から対象 |

独自の関係は `^[a-z][a-z0-9._-]{0,63}$` を満たす名前で追加できる。`owner` は手動の `human`、AI コーディングエージェント由来の `agent`、言語プロバイダーから明示的に取り込んだ `lsp`（以上 3 種が永続リンク）、および再生成可能な `syntax`、`markdown`、`mentions`、`http` を区別する。任意フィールドとして `evidence`（技術的根拠）、`note`（PR レビュー等で人間が読む作成・承認理由）、`reviewedBy`（確認者識別子）を持てる。所有者は認証済みの本人情報を意味しない。

## 5. 状態遷移と整合性

1. 読み手は通常のジャンプを `active` かつ両端 `resolved` に限定する。実ファイルの版と選択範囲を検証し、不一致時は更新を促す。
2. 更新側は移動、同じ引用と文脈、構文の特徴などから候補を作る。複数の有力な候補を区別できない場合は人へ引き継ぐ。探索アルゴリズムは互換性要件の外にある。
3. 未確定のアンカーに接続する有効な手動リンクは `review` にする。位置の承認と関係の承認は別操作とする。関係を `active` に戻す際は両端の現在位置を再検証する。
4. `retired` は終了した関係で、ジャンプ・要確認一覧から除く。手動の削除は別途行う。再索引では手動・取り込み済みのリンクを勝手に消さない。
5. 参照実装は変更時に単一書き手のロックを取得し、検証後に同じディレクトリ内でファイルを置き換える。古い確認トークンの使用は拒否する。共有ファイルシステムでの分散トランザクションは保証しない。

## 6. 相互運用性

`examples/shop/shop.iflp` は有効な交換例。新しい索引に取り込むと既存の同一バインディングにはその索引での ID を使い、リンクの両端を対応付ける。同じ ID で内容が食い違う場合は変更を中止する。プロジェクトをまたぐ大域的な ID の同一性は保証しない。

旧 `0.1` の `scenario.json` は試験用の出来事と元ファイルをまとめた資料で、交換用の索引そのものとは形式が異なる。`test/invariants.test.cjs` はこの資料を使って新版の位置と更新結果を検証する。

## 関連規格

- [XLink 1.1](https://www.w3.org/TR/xlink11/) の third-party link と linkbase は外部リンク集合の先例。
- [Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) の Selector と State は引用・位置・版を分ける設計の参考。位置の単位が異なるため無変換では交換できない。
- [LSIF](https://microsoft.github.io/language-server-protocol/overviews/lsif/overview/) と [SCIP](https://github.com/sourcegraph/scip/blob/main/scip.proto) は事前計算した参照グラフと出現箇所の先例。
- [Language Server Protocol](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) の rename は変更の提案を返す。IFLP での確定には実際に保存された内容を使う。
