# IFLP — Inter-File Links

IFLP はコード、Markdown、メモ、PNG の領域を結びます。リンクはワークスペースの `.iflp/index.json` に保存され、元ファイルにコメントや記号を書き込む必要はありません。

## 同梱のショップを試す

1. 信頼できるローカルフォルダーを開き、コマンドパレットで **IFLP: ショップのサンプルを作成**（Create Shop Example）を実行します。選んだフォルダーの中に新規サンプルを作成し、別ウィンドウで開きます。
2. `pricing.py` の関数名 `amount` にカーソルを置き、Explorer の **IFLP** を開きます。実装を参照する `server.py`、注文ガイド、確認メモが並びます。
3. `guide.md` の「合計額には送料を含みます。」を選び、リンク元の PNG を開きます。合計欄に枠が付きます。
4. 説明を「配送料は別途ご請求します。」に変えて保存します。**IFLP: 変更を確認** で、位置を決めてから関係の妥当性を判断します。保留するには Esc を押します。

## 自分のプロジェクトで使う

- **索引を更新**（Index Workspace）で開始します。ルートの `.gitignore` と `.iflpignore` を先に確認してください。以後は保存済みファイルの変更を監視します。
- 記述を選択して右クリックし、**リンク元を選択**（Set Link Source）。同じワークスペースフォルダー内で別の箇所を選び、**ここへリンク**（Link Here）から関係を選びます。
- **リンクと被リンクを表示**（Show Links and Backlinks）、**アンカーを検索**（Find Anchor）、**リンクを削除**（Remove Link）が使えます。
- **言語プロバイダーから定義を取り込む**（Capture Definition from Language Provider）は、現在の識別子から他の定義プロバイダーを呼び出して、同一フォルダー内の参照を保存します。定義を選んで **言語プロバイダーから参照一覧を取り込む**（Capture Usages from Language Provider）を実行すると、利用側から定義への参照リンクを一括保存します。
- **リンクをインポート**（Import Links）と **新規ファイルにリンクをエクスポート**（Export Links to New File）で手動リンクを受け渡せます。エクスポート先には未作成の `.iflp` ファイルを指定します。
- `iflp.navigation` は標準の「定義へ移動」と「参照へ移動」への統合、`iflp.autoIndex` は更新監視、`iflp.notifyOnReview` は要確認件数が増えた際の通知を切り替えます。

## 対応と制約

Python・JavaScript・TypeScript・Go・Rust・Java の直接呼び出し等を Tree-sitter で抽出します。構文からの推定には限界があり、型解決や動的呼び出しを網羅しません。Markdown とプレーンテキストは UTF-8、PNG 領域の新規作成は CLI を使います。未保存のファイルは移動前に保存してください。

このレビュー版はローカルの信頼済みワークスペース用です。索引やエクスポートには引用・周辺のコード・パスが含まれます。`.iflp/` は Git の除外対象にしてください。自動索引時にはファイルを外部に送信しません。16 KiB 以下の Markdown やテキストでは、変更確認の候補一覧からローカル Ollama を利用できます。明示的な許可後に旧引用と現在の全文をループバック宛てに送るため、モデルの実行先とログ設定を確認してください。言語プロバイダーを呼び出す場合はその拡張の設定が適用されます。

## English quick start

Run **IFLP: Create Shop Example**. In the new window, put the cursor on `amount` in `pricing.py` and expand **IFLP** in Explorer. Open the prose and follow the image backlink. For your own trusted folder, run **Index Workspace**, select text, then run **Set Link Source** and **Link Here** on the other selection. Use **Review Changes** after editing. Verify exported excerpts before sharing.
