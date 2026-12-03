# 設定

設定は環境変数から読み、無ければ `data/auth.json` から読みます。`data/auth.json` に保存できるのは Spotify の認証情報と、LLM の API キー・送り先・モデル名です。Cloudflare Workers では環境変数（シークレット）だけを使います。

## 環境変数

| 変数名 | 必須 | 既定値 | 説明 |
|---|---|---|---|
| `SPOTIFY_CLIENT_ID` | ✓ | — | Spotify アプリの Client ID |
| `SPOTIFY_CLIENT_SECRET` | ✓ | — | Spotify アプリの Client Secret |
| `SPOTIFY_REFRESH_TOKEN` | ✓ | — | `npm run setup` で取得したリフレッシュトークン |
| `LLM_API_KEY` | | — | LLM の API キー（無ければムード文を省く） |
| `LLM_BASE_URL` | | Gemini のエンドポイント | OpenAI 互換のエンドポイント（末尾の `/chat/completions` は不要、リモートは `https://` 必須） |
| `LLM_MODEL` | | Gemini は `gemini-3.1-flash-lite` | モデル名（Gemini 以外では必須） |
| `LLM_MAX_TOKENS` | | `80` | ムード文の最大トークン数（16〜4096） |
| `LLM_TEMPERATURE` | | `0.7` | ムード文の temperature（0〜2） |
| `SPOTIFY_REDIRECT_URI` | | `http://127.0.0.1:<PORT>/auth/callback` | 認可のコールバック先 |
| `PORT` | | `3000` | 待ち受けるポート（Node.js 版） |
| `HOST` | | 全インターフェース | 待ち受けるホスト（Node.js 版） |
| `CORS_ORIGIN` | | `*` | 許可するオリジン（カンマ区切り。本番では限定を推奨） |
| `TRUSTED_PROXY_HEADER` | | — | リバースプロキシの裏で、クライアントの IP アドレスを読むヘッダー |
| `AUTH_STORE_PATH` | | `data/auth.json` | 認証情報の保存先 |
| `NODE_ENV` | | — | `production` のとき、`CORS_ORIGIN` が `*` のままなら Node.js 版が起動時に警告する |

静的モードのランキングの期間と件数は、[GitHub の Variables で設定します](static-mode.md#ランキングの期間と件数)。

## LLM の選び方

ムード文には、OpenAI の Chat Completions API と同じ形式（`POST {baseUrl}/chat/completions`）のエンドポイントを使えます。プロバイダは `npm run setup` で選びます。

| プロバイダ | エンドポイント | 既定のモデル | 備考 |
|---|---|---|---|
| **Google Gemini（推奨）** | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.1-flash-lite` | 無料枠あり |
| OpenAI | `https://api.openai.com/v1` | —（`LLM_MODEL` が必須） | 従量課金 |
| その他（Groq・OpenRouter・ローカルなど） | OpenAI 互換の URL | — | `LLM_MODEL` を指定する |

Gemini のエンドポイントは `/v1beta/openai` です。`/v1beta` や `/v1beta/interactions` を指定すると 401 か 404 になります。Gemini には `reasoning_effort: "none"` を付けて送り、思考の出力でトークンを使い切らないようにしています。
