# 静的モード

静的モードでは、GitHub Actions が Spotify からデータを取得し、SVG・JSON・HTML を GitHub Pages に公開します。始め方は [README のクイックスタート](../README.md#クイックスタート)にあります。

## 公開されるファイル

生成物は `https://<username>.github.io/SpotifyEmbedded/` 以下に公開されます。リポジトリ名を変えた場合は、その名前に置き換えてください。

| ファイル | 内容 |
|---|---|
| `now-playing.svg` / `now-playing-light.svg` | 再生中、または最後に聴いた曲のカード（ダーク / ライト） |
| `ranking.svg` / `ranking-light.svg` | トップトラックの画像（既定は直近約4週間の上位5件）。LLM を設定すると、ランキング全体のムード文が入る |
| `ranking-top<n>.svg` / `ranking-top<n>-light.svg` | 上位 n 件の画像。`--extra-counts` を指定したときだけ出力し、ムード文も上位 n 件から作る |
| `now-playing.json` | ライブAPIと同じスキーマのデータ（停止中は `track: null`） |
| `last-played.json` | カードと同じ曲（`track` / `mood` / `played_at`）。静的モードだけにある |
| `top-tracks.json` | ランキングのデータ。静的モードだけにある |
| `index.html` / `index-light.html` | iframe 用のページ（ダーク / ライト） |
| `robots.txt` | 検索エンジンに収集を断るファイル（`--index` を付けると出力しない） |

JSON の形は [JSON Schema](../schema/) で定義しています。

カードの時刻（`NOW PLAYING · 10/16 21:04` など）は日本時間です。

## サイトへの貼り方

GitHub の README に貼る例は [README の「貼り方」](../README.md#貼り方)にあります。ここでは、ほかの貼り方を説明します。

### iframe

```html
<!-- ダークテーマ（既定） -->
<iframe src="https://<username>.github.io/SpotifyEmbedded/"
        title="Spotify で最後に聴いた曲"
        width="500" height="180" style="border: 0" loading="lazy"></iframe>

<!-- ライトテーマ -->
<iframe src="https://<username>.github.io/SpotifyEmbedded/index-light.html"
        title="Spotify で最後に聴いた曲"
        width="500" height="180" style="border: 0" loading="lazy"></iframe>
```

iframe 用のページでは、カードの下にランキングも表示します。`height="180"` で見えるのはカードだけです。ランキングまで見せる場合の高さは `260 + 57 × 件数` が目安で、ムード文があるときは約30を足します。

### JSON

JavaScript から読む例です。

```js
const res = await fetch('https://<username>.github.io/SpotifyEmbedded/now-playing.json');
const data = await res.json();
```

Hugo や Jekyll では、データファイルとして保存するとテンプレートから参照できます。

```bash
# Hugo
curl -fsS -o data/spotify.json https://<username>.github.io/SpotifyEmbedded/last-played.json

# Jekyll
curl -fsS -o _data/spotify.json https://<username>.github.io/SpotifyEmbedded/last-played.json
```

## 再生が止まっているときの表示

再生が止まっているときは、Spotify の再生履歴から、直近に聴き終えた曲を表示します。実行の間隔が数時間空いても、その間に聴いた曲がカードに出ます。再生履歴を取得できないときは、前回の曲を引き継ぎます。

| 状態 | 表示する曲 | `played_at` |
|---|---|---|
| 再生中 | 再生中の曲 | 取得した時刻 |
| 停止中 | 最後に聴いた曲 | 聴き終えた時刻、または前回取得した時刻 |
| 履歴も前回のデータも無い | なし（`track`・`mood`・`played_at` がすべて `null`） | `null` |

再生履歴の取得には `user-read-recently-played` スコープが必要です。v1.2.0 以前に取得した `refresh_token` には含まれていないので、`npm run setup` をやり直してください。

## 更新の間隔

ワークフローの定期実行は30分おきに設定していますが、**実際の間隔は数時間空くことがあります**。GitHub Actions は定刻の起動を保証していないためです。README の画像は、GitHub の画像プロキシ（camo）のキャッシュによってさらに遅れます。

すぐに更新するには、**Actions → Update Spotify snapshot → Run workflow** を実行します。秒単位の反映が必要な場合は、[ライブAPIモード](live-api.md)を使ってください。

README に残った古い画像を消すには、ページの HTML から `camo.githubusercontent.com/...` の URL を探し、`curl -X PURGE <その URL>` を実行します（[About anonymized URLs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-anonymized-urls)）。

## ランキングの期間と件数

定期実行のランキングの設定は、ワークフローのファイルを書き換えずに変えられます。リポジトリの **Settings → Secrets and variables → Actions → Variables** に次の変数を設定します。

| 変数 | 値 |
|---|---|
| `RANKING_RANGE` | `short_term`（約4週間） / `medium_term`（約6か月） / `long_term`（約1年） |
| `RANKING_COUNT` | 表示件数（1〜50） |
| `RANKING_EXTRA_COUNTS` | 追加で出力する件数（例: `3`） |

優先順位は「手動実行の入力 > Variables > 既定値」です。手動実行で `range` を `default`、`count` と `extra_counts` を空のままにすると、Variables の値を使います。

件数の違う画像を貼り分けるには、`RANKING_EXTRA_COUNTS` を使います。たとえば `3` を設定すると、`ranking.svg` に加えて `ranking-top3.svg` と `ranking-top3-light.svg` が出力されます。

## 手元での生成

GitHub Actions を使わずに生成することもできます。先に `npm run setup` を済ませてください。

```bash
npm run generate                      # ./out に出力
npm run generate -- --out ./public --count 10 --theme dark
npm run generate -- --range medium_term --limit 30 --count 10
npm run generate -- --count 5 --extra-counts 3   # ranking.svg（5件）と ranking-top3.svg（3件）
npm run generate -- --no-mood         # LLM を呼ばない
```

| オプション | 既定値 | 説明 |
|---|---|---|
| `--out <dir>` | `./out` | 出力先のディレクトリ |
| `--range <name>` | `short_term` | ランキングの集計期間（`short_term` / `medium_term` / `long_term`） |
| `--limit <n>` | `50` | Spotify から取得する件数（`10` / `30` / `50`） |
| `--count <n>` | `5` | ランキングの表示件数（1〜50、`--limit` 以下） |
| `--extra-counts <n,...>` | — | 別の件数の画像も出力する。カンマ区切りで複数指定できる。各値は1〜50、`--count` と重複不可、`--limit` 以下 |
| `--page-count <n>` | `--count` と同じ | iframe 用ページの表示件数（1〜50）。ムード文もこの件数の上位曲から作る |
| `--theme <name>` | `both` | `dark` / `light` / `both` |
| `--no-mood` | — | ムード文を作らない（保存済みのランキングのムード文は残す） |
| `--refresh-ranking-mood` | — | 曲の入れ替わりに関係なく、ランキングのムード文を作り直す |
| `--index` | — | 検索エンジンへの登録を許可する（`noindex` と `robots.txt` を付けない） |
