# 依存の固定（package.json の overrides）

`overrides` は推移的な依存の版を上書きする。Dependabot は overrides を更新しないので、
ここに理由と外す条件を残し、見直しのたびに確かめる（見直しの手順は CONTRIBUTING の「依存の更新」）。

いずれも devDependencies 経由で、Workers のバンドルには入らない。

最終確認: 2026-12-05（`npm ls minimatch source-map-js ws` で、下の表の経由と版を確かめた）

| 対象 | 固定する版 | 理由 | 経由する依存 | 外せる条件 |
|---|---|---|---|---|
| `minimatch` | 11.0.10 | GHSA-3924-r96c-gp9w（11.0.10 で修正）、GHSA-cf2h-pxjq-68xw（11.0.7 で修正）、GHSA-c859-jr93-m5j4・GHSA-hqmv-qgp3-jx75（11.0.8 で修正）。Dependabot alert #10・#12・#14。以前は globparts の増幅による DoS（alert #6） | `eslint`・`@eslint/config-array` が `^11.0.5`、`@typescript-eslint/typescript-estree` が `^11.0.1` を要求 | 経由するすべての依存の要求範囲が `^11.0.10` 以上になったとき |
| `source-map-js` | 1.2.2 | GHSA-68fv-2mgg-jv7q（1.2.1 以前）。#24 / #26 で導入 | `css-tree`（jsdom）・`magicast`（@vitest/coverage-v8）が `^1.2.1` を要求。`postcss`（vite）は `^1.2.2` | 経由するすべての依存の要求範囲が `^1.2.2` 以上になったとき |
| `ws` | 8.23.0 | GHSA-37g9-w4hg-h9qr（Pong の自動応答によるメモリ枯渇、8.23.0 で修正） | `miniflare`（wrangler）が `8.21.0` に固定 | `miniflare` が 8.23.0 以上を要求するようになったとき |

## 外したもの

- `sharp`（0.35.5 に固定していた。GHSA-wq5f-xc86-pv6w、#24 / #26）: `miniflare` 自身が 0.35.5 を要求するようになったため 2026-10-28 に外した
- `undici`（7.30.1 に固定していた。#92）: `miniflare` 自身が 7.30.1 を要求するようになったため 2026-11-09 に外した。全体での固定が無くなり、jsdom には要求どおりの undici 8 が入る

入れ子の overrides（`"miniflare": { "undici": "7.30.1" }`）は、npm 10（Node 22 に同梱）の `npm ci` がロックファイルと一致しないと判定して失敗するので使わない。

## 見直し方

```bash
npm ls minimatch source-map-js ws   # どこから入り、overridden かを確かめる
npm audit                           # 外したあとに脆弱性が戻らないことを確かめる
```
