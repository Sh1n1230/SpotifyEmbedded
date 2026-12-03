# トラブルシューティング

## `invalid_grant` で認証に失敗する

`Update Spotify snapshot` が失敗する、またはライブAPIが 502（`spotify_auth_failed`）を返すときは、`refresh_token` が失効しているか、取り消されている可能性があります。主な原因は、6か月の有効期限、Spotify のアカウント連携の解除、Client Secret の再発行です。

`npm run setup` を実行してトークンを取り直し、使っている環境に反映してください。

| 環境 | 反映の方法 |
|---|---|
| 静的モード（GitHub Actions） | `gh` CLI があれば `npm run setup` から更新できる。無ければ **Settings → Secrets and variables → Actions** で `SPOTIFY_REFRESH_TOKEN` を更新する |
| Cloudflare Workers | `npx wrangler secret put SPOTIFY_REFRESH_TOKEN` を実行する |
| Node.js | `.env` または `data/auth.json` を更新して再起動する |

## 認可の後に 403 になる

Spotify Developer Dashboard の **User Management** に、音楽を再生するアカウントが登録されているかを確かめてください。新しい Spotify アプリは Development Mode で動き、登録された最大5人のアカウントだけが使えます（[Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)）。

登録済みでも使えないときは、アプリの所有者の Premium 契約が有効かを確かめてください。契約が無いとアプリは動作しません。このときに返るステータスコードは、公式文書に記載がありません。

## ムード文が出ない

曲は出るのにムード文だけが出ないときは、実行ログ（GitHub Actions のログ、`wrangler tail`、Node.js の標準エラー出力など）で `[mood] ムード文を省略しました:` を探してください。LLM を設定していない場合は、ムード文は出ません。

| ログのメッセージ | 原因と対処 |
|---|---|
| `LLMのAPIキーが拒否されました` | `LLM_API_KEY` の誤りか期限切れ。キーを確かめるか、再発行する |
| `モデル "…" が見つかりません` | `LLM_MODEL` と `LLM_BASE_URL` が合っていない。使えるモデル名を指定する |
| `LLM がリクエストを受け付けませんでした` | 指定したモデルが、そのエンドポイントで提供されているかを確かめる |
| `LLM_MODEL が設定されていません` | Gemini 以外では `LLM_MODEL` が必須 |
| `API キーが平文で送られるため…` | `LLM_BASE_URL` がリモートの `http://` になっている。`https://` を指定する |
| `LLMへのリクエストがタイムアウトしました` | 一時的な遅延。続くときはプロバイダの稼働状況を確かめる |
| `ムード文として採れない出力でした` | 出力が長すぎるか、使えない文字が入っている。別のモデルを試す |

ライブAPIで、曲が変わった直後だけムード文が出ないのは正常な動作です（[理由](live-api.md#ムード文が遅れて表示される理由)）。

## カードが更新されない

静的モードでは、GitHub Actions の起動の遅れや画像のキャッシュによって、更新が数時間遅れることがあります。[更新の間隔](static-mode.md#更新の間隔)を参照してください。
