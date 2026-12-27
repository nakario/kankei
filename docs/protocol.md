# IFLP 0.2 JSON-RPC

`node dist/cli.cjs serve --root examples/shop` で起動する。対象ルートは起動時に固定する。ローカルの信頼できるクライアントを対象とした、JSON-RPC 2.0 の限定プロファイルである。

## フレームと初期化

標準入力と標準出力に UTF-8、1 行 1 オブジェクト。改行を含む文字列は JSON でエスケープする。`Content-Length` ヘッダーは使わない。名前付き引数のみ、バッチなし、受信順に逐次処理。通知には応答しない。ストリームを閉じると終了する。認証・ネットワーク公開・未保存バッファ同期は提供しない。

次の各行を順に渡すと、サンプルの関数名を含むアンカーを取得できる。

```json
{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","id":2,"method":"workspace/index"}
{"jsonrpc":"2.0","id":3,"method":"anchor/list","params":{"path":"pricing.py","byte":4}}
```

返ってきたアンカーの `id` を次の `ANCHOR_ID` と置き換える。手動リンクを含めて試す場合はあらかじめ `shop.iflp` を CLI でインポートする。

```json
{"jsonrpc":"2.0","id":4,"method":"link/list","params":{"id":"ANCHOR_ID","direction":"in"}}
```

## メソッド

| method | params | result |
| --- | --- | --- |
| `initialize` | 省略可能 | `iflp, methods, positionEncoding, framing` |
| `workspace/index` | 省略可能 | 更新後のファイル・アンカー・有効リンク・未解決件数 |
| `workspace/check` | 省略可能 | 検証後の統計と警告配列 |
| `anchor/list` | 任意の `path, kind, query` または `path, byte` | 条件に合う配列。byte 指定は現行版の位置を含む確定アンカーを狭い順に返す |
| `anchor/resolve` | `id` | 検証済みアンカー |
| `link/list` | `id`、任意の `direction`（in/out/both）、`rel` | `direction, link, other` からなる配列。両端が有効な関係に限定 |
| `link/create` | `source, target, rel` | 作成した手動リンク。同じ関係が有効なら既存のもの |
| `link/remove` | `id` | 削除した手動または取り込み済みリンク |
| `adapter/references` | `references` に `source, target` の組を最大 500 件 | 取り込んだ `references` リンク配列。一件でも不正なら全件中止 |
| `review/list` | 省略可能 | `anchors` と `links`。各項目に `token` が付く |
| `review/accept` | `id, token, choice` | 位置が確定したアンカー |
| `review/decide` | `id, token, decision` | `confirm` または `retire` を反映したリンク |

## エンドポイント

`source` と `target` はアンカー ID の文字列、または `path, revision, selector` からなるオブジェクト。`revision` にはクライアントが見た元バイト列の版を入れる。次は形を示す抜粋。`DIGEST` は実際のハッシュ値に置き換える。

```json
{
  "path": "pricing.py",
  "revision": "sha256:DIGEST",
  "selector": {"kind":"text","start":4,"end":10}
}
```

`selector` は `{"kind":"file"}` または `{"kind":"rect","x":48,"y":280,"width":624,"height":96}` でもよい。引用はホストがファイルから取得する。LSP 由来の位置はクライアントがエンコーディングと改行を確認してバイト位置に変換する。VS Code 拡張がその一例。

## 確認の手順

1. `review/list` からアンカーとトークンを取得し、候補、旧引用、変更内容を人に示す。
2. `review/accept` の `choice` に候補の **0 始まり** の番号、または新規エンドポイントオブジェクトを渡す。CLI の番号は 1 始まり。
3. 再度 `review/list` を実行する。位置確定前のリンクトークンはもう使えない。
4. 両端を確認し、`review/decide` の `decision` に `confirm` か `retire` を渡す。判断を保留するには操作しない。

トークンは競合検出用であり、アクセス権の証明には使えない。

## エラー

構文エラー `-32700`、要求形式 `-32600`、未知メソッド `-32601`、パラメーター形式 `-32602`。実装固有の失敗は `-32000` と `error.data.reason` で識別する。`revisionMismatch` が返った場合は再索引と再確認を行う。`busy` は別の書き手の終了を待ってから再試行する。

```json
{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"File changed. Index again: pricing.py","data":{"reason":"revisionMismatch"}}}
```

完全なプロセス往復は `test/interop.test.cjs` を参照する。
