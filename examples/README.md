# 見本

| フォルダ | 中身 |
|---|---|
| `lighthouse/` | 見本の作品「灯台の最後の夜」（日本語。5 分ほど） |
| `lighthouse-en/` | 同じ物語を英語で書いた作品「The Last Night at the Lighthouse」（`languages` が `["en"]`） |
| `stamp-plugin/` | プラグインの書き方の見本（[docs/plugins.md](../docs/plugins.md)） |
| `training-plugin/` | 途中セーブ、巻き戻し、全ルートテスト、自動録画に対応したミニゲームと育成画面プラグインの見本 |
| `scripts/assets.ts` | 見本の作品の絵と音を描く、合成するスクリプト |

## 見本の作品

灯台が人の手を離れる前の夜に、灯台守のハルと訪ねてきたユイカが話す短い物語。背景と立ち絵の切り替え、場面転換、BGM と効果音、
ルビ、選択肢と変数、`@if` による結びの出し分けを使っている。台本のテスト（`tests/start.limtest`）で、選び方ごとの結びを確かめる。

英語の作品は、台詞を `Yuika "…"` の形で書き、地の文は字下げしない。システム画面は英語で出て、本文の既定の書体は欧文の書体になる。

リポジトリの直下で動かす:

```bash
pnpm run lim dev examples/lighthouse        # 表示された URL をブラウザで開く
pnpm run lim check examples/lighthouse-en --lang en
pnpm run lim test examples/lighthouse
```

Studio では、作品のフォルダを「プロジェクトを開く」で開く。サイトの作品紹介のページ（`/showcase/`）には、ブラウザで遊べる版と、
プロジェクトの zip を置く（`site/scripts/prepare.mjs` が作る）。

絵（PNG）と音（WAV）は `scripts/assets.ts` が外部の道具も AI も使わずに描いたもので、`npx tsx examples/scripts/assets.ts` で
二つの作品の `assets/` に作り直せる（乱数は固定なので同じファイルになる）。
