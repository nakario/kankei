# 開発環境

Node.js 22.22 以降または 24、npm、Python 3.10 以降を推奨します。クリーンなチェックアウトで次を実行します。

```sh
npm ci
npm test
npm run test:python
npm run test:vscode
npm run vsix
```

`npm test` は型検査、CLI と拡張のビルド、Node テストを順に行います。開発版の拡張をデバッグするには VS Code でこのルートを開き、F5 を押します。`npm run test:vscode` は VS Code のダウンロードを伴う場合があります。手元の実行ファイルは `VSCODE_EXECUTABLE_PATH` で指定できます。Linux の画面なし環境では `xvfb-run -a npm run test:vscode` を使えます。

- `src/model.ts` と `schema/iflp.schema.json` は同時に更新します。型・構造・実ファイルの三段階で検証します。
- `src/facts.ts` の抽出結果から `src/adapters.ts` がファイル間の関係を生成し、`src/relocate.ts` が既存の ID と照合します。
- `src/actions.ts` はリンクとレビューの操作、`src/storage.ts` はローカルファイルと書き込み競合の処理です。
- `extension/worker.ts` は拡張ホストから分離して索引を再構築します。解析コードを編集したら `npm run build` で両方を更新します。
- `tools/iflp_sqlite.py` は Node.js の実装を使わない読み取り例です。交換形式の変更時には両方で試してください。
- `npm run release` はテストを実行し、VSIX、依存関係を内蔵した CLI の npm アーカイブ、ソース入り ZIP、チェックサムを `artifacts/` に作ります。公開処理は含みません。`npm run site` はこれらから `artifacts/site/` に静的サイトを生成します。
- 配布時にはサンプル、ライセンス文、設定、スクリプトと `site/` の内容を事前に点検します。実案件の索引や機密情報をサンプルに混ぜないでください。

不具合報告は、OS とバージョン、最小の架空ファイル、操作、期待結果と実際の結果をセットにしてください。実データの索引をそのまま添付しないでください。
