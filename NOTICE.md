# ライセンスの範囲 / License scope

## MIT

このリポジトリで skyta が作成したコード、技術文書、シナリオ例、テストデータ、画像、動画、音声は、下記の例外を除き [MIT ライセンス](LICENSE) で提供します。MIT 版のソースを基にした改変や商用利用、競合製品を含めた再配布ができます。コピーや重要な部分には著作権表示と許諾文を残してください。

The [MIT License](LICENSE) covers the original code, documentation, sample scripts, test fixtures and media by skyta, subject to the exceptions below. Keep the copyright and permission notices in all copies or substantial portions. Earlier releases retain the terms distributed with them.

## サンプル素材

以下の場所の背景、立ち絵、BGM、効果音と、ひな形やダウンロード用の見本に含まれる同一の素材は、従来どおり [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) です。クレジット表記は不要です。画像は AI で生成しています。販売先の申告ルールを確認してください。

The designated backgrounds, character sprites, music and sound effects in these directories and identical copies in starter projects and downloads are released under CC0 1.0. Artwork was generated with AI. Check the disclosure rules of your distribution platform.

- `templates/default/assets/`
- `site/guide/assets/`
- `site/tutorial/assets/`
- `site/tutorial-kit/`

## 公式ロゴと名称 / Branding

公式のロゴ、ワードマーク、製品アイコンは別扱いです。ソースの複製、開発、検証に必要な範囲でリポジトリと一緒に保持できます。名称や図案を自分の製品ブランドに使用する権利や、公式の承認を示す権利は MIT ライセンスに含まれません。改変版を配布するときは、公式の配布物と混同されない名称とアイコンを用意してください。「Made with Liminalia」をゲームのクレジットに使う際は[ロゴのガイド](site/src/pages/license/logo.astro)を参照してください。

Official logos, wordmarks and product icons are separate from the MIT grant. They may be retained in copies of the source tree for development and testing. No right to use the marks as your own brand or to imply endorsement is granted. Use distinct branding for forks. The [Made with Liminalia guidelines](site/src/pages/en/license/logo.astro) cover optional game credits.

- `site/public/brand/`, `site/public/favicon.svg`
- `packages/studio-desktop/resources/icon*`
- `packages/studio-mobile/public/icon*`, `packages/studio-mobile/public/apple-touch-icon.png`
- `packages/vscode/resources/icon.png`, `packages/vscode/resources/file-icon.svg`

## ゲームの配布 / Exported games

ゲームの権利は作者や各権利者に残ります。ゲームのソースを公開する義務はありません。書き出し時に生成される `THIRD_PARTY_LICENSES.txt` には Liminalia の実行部分と Vite の著作権表示と許諾文が入っています。デスクトップ版では Electron の `LICENSE` と `LICENSES.chromium.html` も保ってください。スタッフロールやストアでの製品名の表示は任意です。

You retain the rights to your original work and can choose its license. Keep the generated `THIRD_PARTY_LICENSES.txt` and, on desktop, Electron’s `LICENSE` and `LICENSES.chromium.html`. A promotional credit is optional.

## 外部の部品 / Third-party components

外部のコード、SDK、プラグイン、フォント、作品や商標には提供元の条件が適用されます。個別の権利表示を保ってください。公式の署名、アカウント、外部サービスの契約や利用枠は含まれません。再配布時には実際に同梱するファイルと配布先ごとに条件を確認してください。

Third-party code, SDKs, plugins, fonts, content and marks remain subject to their own terms. Preserve their notices. Check redistribution rights for the files included in each build. Official signing identities, provider accounts and service entitlements are separate.

- [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md) / [Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance)
- [Steamworks](https://partner.steamgames.com/doc/sdk/api) — optional, installed by the game developer
- [Third-party notices for the tools and exported games](site/src/pages/en/license/third-party.astro)

Studio のデスクトップ版とブラウザ版および VSIX には `THIRD-PARTY-NOTICES.txt` を添付します。依存に含まれる外部の部品を MIT で再許諾するものではありません。
