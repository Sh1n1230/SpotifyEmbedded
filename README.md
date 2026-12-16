# :headphones: SpotifyEmbedded

> [!IMPORTANT]
> SpotifyEmbedded の開発は終了しました。後継は [now-playing-embed](https://github.com/Sh1n1230/now-playing-embed) です。再生中の曲と最後に聴いた曲のカードだけに絞り、Spotify の規約に合わせて作り直しました。AI の一言とランキングは引き継いでいません。
>
> SpotifyEmbedded is no longer developed. Its successor is [now-playing-embed](https://github.com/Sh1n1230/now-playing-embed), a rewrite that follows Spotify's terms and only shows the track that is playing or was played last. AI comments and rankings were not carried over.

Spotify で聴いている曲に、AI が一言を添えるカードを作り、GitHub の README や Web サイトに埋め込むツールです。自分のアカウントで動かします。

<table align="center">
  <tr>
    <td align="center" valign="middle">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://sh1n1230.github.io/SpotifyEmbedded/now-playing.svg">
        <img src="https://sh1n1230.github.io/SpotifyEmbedded/now-playing-light.svg" alt="Now Playing" width="400">
      </picture>
      <br><sub>再生中の曲（止めているときは最後に聴いた曲）</sub>
    </td>
    <td align="center" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://sh1n1230.github.io/SpotifyEmbedded/ranking.svg">
        <img src="https://sh1n1230.github.io/SpotifyEmbedded/ranking-light.svg" alt="Top Tracks" width="400">
      </picture>
      <br><sub>よく聴いている曲のランキング</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>作者の Spotify のデータから、静的モードで生成した実物です。</sub></p>

<p align="center"><a href="https://spotify-embedded.sh1n1230.workers.dev/">:zap: 今聴いている曲をライブAPIモードで見る</a><br><sub>Cloudflare Workers で動かしている作者の環境です。開いている間、曲が変わると表示も自動で切り替わります。</sub></p>

[![CI](https://github.com/Sh1n1230/SpotifyEmbedded/actions/workflows/ci.yml/badge.svg)](https://github.com/Sh1n1230/SpotifyEmbedded/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Sh1n1230/SpotifyEmbedded)](LICENSE)
[![Update Spotify snapshot](https://github.com/Sh1n1230/SpotifyEmbedded/actions/workflows/update-spotify.yml/badge.svg)](https://github.com/Sh1n1230/SpotifyEmbedded/actions/workflows/update-spotify.yml)

## :sparkles: 特長

- **:speech_balloon: AI の一言**: 再生中の曲とランキングに、LLM が日本語のムード文を付けます。LLM を設定しなければ、曲の情報だけを表示します。
- **:twisted_rightwards_arrows: 2つの配信方式**: サーバー不要の静的モードと、秒単位で更新するライブAPIモードがあります。
- **:package: データとしての再利用**: 画像のほかに JSON も公開するので、自分のサイトの部品として使えます（[JSON Schema](schema/)）。

| | :file_folder: 静的モード | :zap: ライブAPIモード |
|---|---|---|
| 仕組み | GitHub Actions でファイルを生成 | 常時稼働のサーバーが応答 |
| 更新 | 数十分〜数時間ごと | 秒単位 |
| 内容 | 再生中の曲・最後に聴いた曲・ランキング | 再生中の曲 |
| 必要なアカウント | GitHub・Spotify | Spotify・Cloudflare（または Node.js の実行環境） |
| 費用の目安 | 公開リポジトリなら無料 | Cloudflare Workers の無料枠で動作 |

LLM の利用料は別ですが、Google Gemini などの無料枠でも運用できます。

<a id="クイックスタート"></a>

## :rocket: クイックスタート

静的モードの始め方を説明します。ライブAPIモードは [docs/live-api.md](docs/live-api.md) を参照してください。

### 1. :wrench: 準備

次のものが必要です。

- Node.js 22 以上
- GitHub のアカウント
- **Premium 契約のある Spotify アカウント**（アプリの所有者）。契約が切れるとアプリは停止します（[移行ガイド](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)。2026-12-03 確認）
- LLM の API キー（任意。[選び方](docs/configuration.md#llm-の選び方)）

このリポジトリをフォークし、手元にクローンします。

```bash
git clone https://github.com/<username>/SpotifyEmbedded.git
cd SpotifyEmbedded
npm ci --ignore-scripts
```

[Spotify Developer Dashboard](https://developer.spotify.com/dashboard) でアプリを作り、API に **Web API** を選びます。**Settings → Redirect URIs** には次の URI を登録します（`localhost` は使えません）。

```
http://127.0.0.1:3000/auth/callback
```

### 2. :key: セットアップ

```bash
npm run setup
```

ブラウザで Spotify の認可を済ませると、認証情報を手元に保存し、LLM を設定した場合は接続も確かめます。`gh` CLI があれば GitHub Secrets にも登録でき、無ければ手動での設定方法を表示します。

> [!WARNING]
> Spotify の `refresh_token` は、使い続けていても承認から6か月で失効します（[Refreshing tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens)）。`npm run setup` の完了時に表示される日までに、もう一度実行してください。

### 3. :gear: GitHub Actions の有効化

フォークでは GitHub Actions が無効になっているので、次の順に有効にします。

1. **Actions** タブで **I understand my workflows, go ahead and enable them** を選びます。
2. **Settings → Pages → Build and deployment → Source** で **GitHub Actions** を選びます。
3. **Actions → Update Spotify snapshot → Run workflow** を実行します。

実行が終わると、ファイルが `https://<username>.github.io/SpotifyEmbedded/` に公開されます。以後は自動で更新されます。聴いた曲が公開されるので、[公開される情報](docs/privacy.md)も確かめてください。

<a id="貼り方"></a>

## :pushpin: 貼り方

### :art: GitHub の README

閲覧者のテーマ（ダーク / ライト）に合わせて画像が切り替わります。

```markdown
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://<username>.github.io/SpotifyEmbedded/now-playing.svg">
  <img src="https://<username>.github.io/SpotifyEmbedded/now-playing-light.svg" alt="Now Playing">
</picture>
```

ランキングを貼るには、`now-playing` を `ranking` に変えます。

### :globe_with_meridians: Web サイト

```html
<iframe src="https://<username>.github.io/SpotifyEmbedded/"
        title="Spotify で最後に聴いた曲"
        width="500" height="180" style="border: 0" loading="lazy"></iframe>
```

JSON での利用、ランキングの件数の変更などは [docs/static-mode.md](docs/static-mode.md) にあります。

## :question: 困ったとき

| 症状 | 確かめること |
|---|---|
| `invalid_grant` で失敗する | `refresh_token` の失効。`npm run setup` をやり直す（[詳細](docs/troubleshooting.md#invalid_grant-で認証に失敗する)） |
| ムード文が出ない | LLM の設定と実行ログ（[詳細](docs/troubleshooting.md#ムード文が出ない)） |
| カードが更新されない | 定期実行の遅れと画像のキャッシュ（[詳細](docs/troubleshooting.md#カードが更新されない)） |

解決しないときは [Issue](https://github.com/Sh1n1230/SpotifyEmbedded/issues) で知らせてください。脆弱性は Issue に書かず、[SECURITY.md](SECURITY.md) の手順で報告してください。

## :books: ドキュメント

| 文書 | 内容 |
|---|---|
| [静的モード](docs/static-mode.md) | 公開されるファイル、更新の間隔、オプション |
| [ライブAPIモード](docs/live-api.md) | デプロイ、埋め込み、アクセス制限 |
| [API リファレンス](docs/api.md) | 応答の形、エラー、ヘッダー |
| [設定](docs/configuration.md) | 環境変数、LLM の選び方 |
| [トラブルシューティング](docs/troubleshooting.md) | 症状ごとの対処 |
| [公開される情報](docs/privacy.md) | 公開の範囲、検索エンジン、プライベートセッション |
| [設計メモ](docs/design.md) | 設計上の判断の理由 |
| [変更履歴](CHANGELOG.md) | 版ごとの変更 |

## :busts_in_silhouette: コントリビューション

[@Sh1n1230](https://github.com/Sh1n1230) が管理しています。開発の手順は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## :scroll: ライセンス

[MIT License](LICENSE)
