# IFLP · Inter-File Link Protocol

**コード、文章、画像の一部分を、元ファイルに印を付けずにつなぐ。**

0.2.0 は仕様を評価するためのローカル実装です。関数の定義から呼び出し元と仕様書を逆引きでき、文章を変更したら人がリンクを修復できます。VS Code 拡張、CLI、JSON-RPC サーバーが同じ `.iflp/index.json` を使います。実験的なドラフトで、規格団体による標準化やマーケットプレイス公開は行っていません。

## まず試す

### VS Code

1. 拡張機能ビューの「…」から **VSIX からのインストール** を選び、`artifacts/iflp-0.2.0.vsix` を指定します。署名のないローカル用レビュー版です。配布元と内容を確認してから使ってください。
2. 信頼できるローカルフォルダーでコマンドパレットを開き、**IFLP: ショップのサンプルを作成**（Create Shop Example）を実行します。選択した場所の下に新しいフォルダーを作り、初期リンクを読み込んで別ウィンドウで開きます。
3. `pricing.py` の `amount` にカーソルを置き、Explorer の **IFLP** を展開します。被リンクは 3 件です。`guide.md` に移り、合計欄を示す PNG を開いてください。
4. `guide.md` の「合計額には送料を含みます。」を「送料は別途ご請求します。」に変えて保存します。**IFLP: 変更を確認** を開き、位置と関係の判断が分かれていることを確かめます。

詳しい操作は [拡張ガイド](extension/README.md) にあります。VSIX に実行環境と文法を同梱しており、別途 CLI や Python を起動する必要はありません。

### CLI

配布 ZIP を展開し、ルートで実行します。必要なのは Node.js 20.19 以降です。ソースのみのチェックアウトでは先に `npm ci` と `npm run build` を実行します。開発時は Node.js 22.22 以降または 24 を推奨します。

```sh
node dist/cli.cjs index --root examples/shop
node dist/cli.cjs import examples/shop/shop.iflp --root examples/shop
node dist/cli.cjs links 'pricing.py::amount' --in --root examples/shop
node dist/cli.cjs check --strict --root examples/shop
```

初回の索引作成で 5 本の自動リンク、インポートで 3 本の手動リンクが得られます。最後に 7 ファイル、22 アンカー、8 有効リンク、要確認・警告ともに 0 件なら成功です。サンプルは解析用の断片で、ショッピングサービスや FastAPI の起動は不要です。

| 出発点 | 関係 | 相手 |
| --- | --- | --- |
| `client.ts` の `fetch("/total")` | calls | `server.py` の `get_total` |
| `server.py` の `amount` | references | `pricing.py` の定義 |
| `guide.md` の支払い条件 | explains | 同じ定義 |
| `notes.txt` の照合手順 | verifies | 同じ定義 |
| `checkout.png` の合計欄 | illustrates | 支払い条件 |

別の例を試すには `node dist/cli.cjs index --root examples/polyglot` と `node dist/cli.cjs links --root examples/polyglot` を実行します。JavaScript の別名インポート、Go のパッケージ内参照、Rust と Java の関数、メモの記述を解決します。

## 自分のファイルにリンクする

最初に `.iflp/` をルートの `.gitignore` に追加し、機密ファイルを `.iflpignore` で除外してください。CLI 名は以下で `iflp` と略記します。配布物内の `node /path/to/dist/cli.cjs` に読み替えるか、付属のローカル npm パッケージを使えます。

```sh
iflp index
iflp anchors amount --kind definition
iflp link 'guide.md::合計額には送料を含みます。' explains 'pricing.py::amount'
iflp link 'checkout.png::xywh=48,280,624,96' illustrates 'guide.md::合計額には送料を含みます。'
iflp links 'pricing.py::amount' --in
iflp export > curated.iflp
```

同じ関係の作成は冪等です。引用が複数回出現する場合は `iflp anchors` で得た ID または `path::bytes=4,10` を指定します。ファイル全体はパスだけで指定できます。`--root` は対象ワークスペースを指定し、`import` に渡すファイルはコマンドの実行場所を基準に解決します。

編集やリネーム後に `iflp index` を再実行します。位置が曖昧なら `iflp review` を開きます。以下の大文字の引数はその出力で置き換えてください。候補番号は CLI では 1 始まりです。

```sh
iflp accept ANCHOR_ID ANCHOR_TOKEN 1
iflp review
iflp confirm LINK_ID NEW_LINK_TOKEN
```

候補が外れていたら `iflp rebind ANCHOR_ID ANCHOR_TOKEN 'notes.txt::新しい箇所'` で指定します。関係が失われた場合は `iflp retire LINK_ID TOKEN`、手動リンクを消す場合は `iflp unlink LINK_ID` を使います。実装と説明の矛盾を自動判定する機能はありません。

## 開発・他のツールとの接続

- [企画・成功条件・次のマイルストーン](docs/plan.md)
- [IFLP 0.2 交換形式](docs/spec.md) ／ [JSON Schema](schema/iflp.schema.json)
- [アダプターの対応範囲](docs/adapters.md) ／ [JSON-RPC と位置指定](docs/protocol.md)
- [LSP サーバーと参照の取り込み](docs/lsp.md) ／ [検証手順](docs/verification.md) ／ [開発ガイド](CONTRIBUTING.md)
- [データの取り扱い](SECURITY.md) ／ [変更履歴](CHANGELOG.md)

```sh
node dist/cli.cjs serve --root examples/shop
```

標準入力に `{"jsonrpc":"2.0","id":1,"method":"initialize"}` を 1 行で渡すと利用可能なメソッドを返します。サーバーはポートを開きません。

Python 3.10 以降の標準ライブラリで、索引から SQLite の読み取り用データベースも作れます。

```sh
python3 tools/iflp_sqlite.py examples/shop/.iflp/index.json --at pricing.py --label amount --direction in --db shop.sqlite
```

`--db` を省くとメモリ内で実行します。既存の DB を上書きしません。SQLite は出力時点のスナップショットです。

## English quick start

Install the bundled VSIX in a trusted local VS Code workspace and run **IFLP: Create Shop Example**. Put the cursor on `amount` in `pricing.py` and expand **IFLP** in Explorer. Alternatively, run the four CLI commands above using Node.js. File selectors use UTF-8 byte ranges, end exclusive. Review a changed location before separately approving its meaning. The index contains source excerpts and must be treated as sensitive. No registry publication or public license is implied.
