# ライブAPIモード

ライブAPIモードでは、常時稼働のサーバーが再生中の曲を秒単位で返します。返すのは再生中の情報だけです。ランキングが必要な場合は、[静的モード](static-mode.md)の `ranking.svg` や `top-tracks.json` を併用してください（理由は[設計メモ](design.md#ランキングを静的モードだけで作る理由)）。

## 手元での起動

```bash
npm run setup      # 初期設定が済んでいない場合
npm run dev        # http://127.0.0.1:3000
```

## デプロイ

### Cloudflare Workers（推奨）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Sh1n1230/SpotifyEmbedded)

Cloudflare Workers を推奨するのは、無料枠で運用でき、待機後の起動も速いためです。GitHub の画像プロキシ（camo）は応答が遅い画像の取得を打ち切るので、起動に数秒かかる環境では README のカードが表示されなくなります。

```bash
npx wrangler login
npm run deploy
npx wrangler secret put SPOTIFY_CLIENT_ID
npx wrangler secret put SPOTIFY_CLIENT_SECRET
npx wrangler secret put SPOTIFY_REFRESH_TOKEN
npx wrangler secret put LLM_API_KEY              # 任意
```

`npm run setup` を済ませていれば、`npx wrangler secret bulk .env` で一括登録できます。Workers では `data/auth.json` を使えないため、設定はすべてシークレットとして渡します。

楽曲ごとのムード文は Workers KV に保存します。Workers の実行インスタンスは頻繁に破棄されるので、メモリだけに置くと同じ曲で LLM を何度も呼ぶことになるためです。KV のネームスペース（`MOODS`）は最初の `npm run deploy` で作られます（[automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)）。KV の無料枠の書き込みは1日1,000回までです。

### Node.js（VPS など）

```bash
npm ci --ignore-scripts
npm run build
npm start
```

- **待機時の停止**: 待機時に停止する環境では、最小インスタンス数を1以上にして停止を無効にしてください。
- **リバースプロキシ**: プロキシの裏に置く場合は `TRUSTED_PROXY_HEADER`（例: `fly-client-ip`、`x-forwarded-for`）を設定してください。設定しないと、全員の接続元がプロキシの IP アドレスになり、レート制限の枠を共有してしまいます。

### 静的モードとの併用

再生中のカードをライブAPI、ランキングの画像を静的モードで配信できます。`npm run setup` で得た同じ認証情報を、GitHub Secrets と `wrangler secret` の両方に登録してください。

## 貼り方

`https://your-api.example.com` は、デプロイした URL に置き換えてください。

### JavaScript（推奨）

カードは Shadow DOM の中に描画するので、サイトの CSS と干渉しません。

```html
<div id="spotify"></div>
<script src="https://your-api.example.com/embed.js"
        data-target="#spotify"
        data-theme="dark"
        data-refresh="30"></script>
```

| 属性 | 既定値 | 説明 |
|---|---|---|
| `data-target` | スクリプトの直後 | 描画先の CSS セレクタ |
| `data-theme` | `dark` | `dark` / `light` / `auto`（`auto` は閲覧者の OS の設定に合わせる） |
| `data-max-width` | `460` | 最大幅（px、240〜1920。`full` で親要素の幅全体） |
| `data-transparent` | `false` | `true` で背景を透過する |
| `data-refresh` | `30` | 更新の間隔（秒、10〜3600） |

### iframe

```html
<iframe src="https://your-api.example.com/embed?theme=dark"
        title="Spotify で再生中の曲"
        width="500" height="180" style="border: 0" loading="lazy"></iframe>
```

### SVG 画像（GitHub の README など）

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://your-api.example.com/badge.svg">
  <img src="https://your-api.example.com/badge.svg?theme=light" alt="Now Playing">
</picture>
```

### JSON

```js
const res = await fetch('https://your-api.example.com/api/now-playing');
const data = await res.json();
if (data.is_playing) {
  console.log(data.mood?.text);          // 例: "ダークな気分に浸っているようです"
  console.log(data.track.name);          // 曲名
  console.log(data.track.album_art_url); // カバー画像の URL
}
```

応答の形は [API リファレンス](api.md)を参照してください。

## ムード文が遅れて表示される理由

曲が変わった直後は、ムード文が無いカードを返すことがあります。ライブAPIがムード文の生成を待つのは最大5秒で、間に合わなければ `mood: null` を返すためです。生成は裏で続け、成功すれば次の取得から反映します。

## 公開するときのアクセス制限

本番では `CORS_ORIGIN` を自分のサイトのオリジンに限定してください。未設定（`*`）のままだと、第三者のサイトのページからも API を呼び出せるため、Spotify の API や LLM の利用枠を消費されるおそれがあります。Workers 版では、未設定であることをログに情報（info）として出します。

レート制限は、接続元の IP アドレスごとに60秒あたり100リクエストが目安です（`/health` は対象外）。超過すると、`/api/now-playing` は 429 を、`/badge.svg` と `/embed` はエラーを知らせるカードを返します。

| 項目 | Node.js 版 | Cloudflare Workers 版 |
|---|---|---|
| 数え方 | プロセスのメモリで集計 | [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) による拠点ごとの近似 |
| レート制限のヘッダー | `RateLimit-Limit` などを付ける | 付けない |
| 429 の `Retry-After` | リセットまでの残り秒数 | 60秒固定 |

ヘッダーの形式は [API リファレンス](api.md#レート制限)にあります。
