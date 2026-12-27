# LSP を使った連携

IFLP には、既存の言語サーバーから参照を取り込むクライアントと、保存した索引を他のエディターに提供する読み取り専用サーバーがある。どちらも LSP の `Content-Length` フレーミングを使う。IFLP 独自の `serve` とは別に起動する。

## 実際の言語サーバーから取り込む

`iflp capture FILE LINE:COLUMN -- SERVER ARG...` は明示的に指定したローカルサーバーを 1 回起動し、カーソル位置について `textDocument/definition` と `textDocument/references` を問い合わせる。FILE はワークスペース相対、行と列は **1 始まり**、列は UTF-16 コード単位。コマンドの実行場所は対象ルート。シェルを挟まず、信頼できる実行ファイルと引数だけを指定する。

以下はリポジトリのルートで `npm ci` と `npm run build` を実行した後の例。TypeScript 言語サーバーは開発依存に含まれる。

```sh
node dist/cli.cjs index --root examples/lsp
node dist/cli.cjs capture cart.ts 3:7 --root examples/lsp -- node ../../node_modules/typescript-language-server/lib/cli.mjs --stdio
node dist/cli.cjs links --root examples/lsp
```

`cart.total()` はメンバー呼び出しなので、内蔵の構文アダプター単独では型を特定しない。取り込み後に `owner: lsp` の参照が 1 件できる。呼び出し元と定義のファイルが保存済みで、どちらも索引に含まれている必要がある。異なる候補を一つに絞れない場合は拒否する。対象ファイルが変われば再確認する。

サーバーの設定によっては索引だけで扱えないワークスペース設定、初期化オプション、プロジェクト全体の読み込みが必要になる。0.2 は UTF-16、標準入出力、1 つのローカル定義、最大 500 箇所、30 秒の問い合わせを対象とする。実際に開く通知を送るのは指定ファイルのみ。型サーバーはインポート先やプラグインを独自に読み得る。

## エディターに提供する

編集対象のルートを作業ディレクトリにし、`iflp index` で索引を作成した後、エディターの LSP 設定で次のプロセスを起動する。

```sh
node /absolute/path/to/dist/cli.cjs lsp --root /absolute/path/to/project
```

- `initialize` で UTF-16、全文同期、定義・参照の機能を通知する。
- `textDocument/definition` はその箇所から出る有効リンクのテキスト位置を返す。
- `textDocument/references` はリンク元を返す。利用箇所から呼び出したときはその参照先を使う他の箇所も調べる。
- 未保存の変更で手元のテキストがディスクと異なる場合や、索引と実ファイルの版が一致しない場合は、古い位置を表示しない。
- `shutdown`、`exit` に対応する。インデックス更新は別途 `iflp index` を実行する。新しい索引は次の問い合わせから反映する。

Neovim 0.11 以降の設定例。プロジェクトルートで開いた現在のバッファに接続する。設定例自体は未検証。プロトコルの往復は `test/lsp.test.cjs` で検証する。

```lua
local root = vim.fn.getcwd()
vim.lsp.start({
  name = "iflp",
  cmd = { "node", "/absolute/path/to/dist/cli.cjs", "lsp", "--root", root },
  root_dir = root,
})
```

通常の言語サーバーとの併用が可能。ネイティブな定義と索引の結果が重なるときの重複排除はクライアント側で行う。PNG 領域は LSP のテキスト位置に変換できないため、専用拡張または IFLP JSON-RPC を使う。
