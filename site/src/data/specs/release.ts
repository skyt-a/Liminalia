import { bi, type SpecChapter } from "./types";

export const RELEASE_CHAPTERS: SpecChapter[] = [
  {
    id: "distribution",
    group: "release",
    title: bi("ビルド、署名、ストア配布", "Builds, signing, and store distribution"),
    summary: bi(
      "6 プラットフォームへの書き出し、暗号化、コード署名と公証、差分パッチと署名付きアップデート、各ストア提出と申告の仕様。",
      "Exporting to 6 platforms, asset encryption, code signing and notarization, signed differential updates, store uploads, and privacy disclosures.",
    ),
    lead: bi(
      "Liminalia は単一のプロジェクトからブラウザ、macOS、Windows、Linux、Android、iOS 向けの配布パッケージを書き出します。必要な SDK や署名鍵が揃っているかは書き出し前に `lim doctor` で一括確認できます。",
      "Liminalia exports standalone builds for the browser, macOS, Windows, Linux, Android, and iOS from a single project. Run `lim doctor` before building to check required SDKs, toolchains, and signing keys in one pass.",
    ),
    packages: ["@liminalia/cli", "@liminalia/desktop", "@liminalia/web"],
    sections: [
      {
        id: "targets-exports",
        title: bi("書き出し先と暗号化、オフライン動作", "Export targets, encryption, and offline play"),
        blocks: [
          {
            kind: "table",
            columns: [bi("ターゲット", "Target"), bi("コマンド", "Command"), bi("出力形式", "Output")],
            monoCols: [1],
            rows: [
              [bi("ブラウザ（Web / PWA）", "Browser (Web / PWA)"), bi("lim build browser [--zip]", "lim build browser [--zip]"), bi("静的ファイル一式（Service Worker により一度開けばオフラインでも動作）。itch.io や GitHub Pages へそのまま配置できる", "Static HTML/JS/assets bundle (playable offline after first load); ready for itch.io or GitHub Pages")],
              [bi("デスクトップ", "Desktop"), bi("lim build mac|windows|linux|all", "lim build mac|windows|linux|all"), bi("Electron ベースの単体アプリ（macOS は `.app` / `--dmg` / `--zip`、Windows は実行ファイルとインストーラー、Linux はパッケージ一式）", "Standalone desktop apps (`.app` / `--dmg` / `--zip` on macOS, executable and installer on Windows, bundle on Linux)")],
              [bi("モバイル", "Mobile"), bi("lim build android [--aab] / ios [--archive]", "lim build android [--aab] / ios [--archive]"), bi("Google Play 提出用の Android App Bundle（`--aab`）と APK、iOS 実機実行や App Store Connect 提出用の Xcode Archive", "Android APK or Google Play `--aab`, and iOS device builds or App Store Connect archives")],
            ],
          },
          {
            kind: "list",
            items: [
              {
                key: bi("素材とシナリオの暗号化（`build.encrypt`）", "Asset and script encryption (`build.encrypt`)"),
                text: bi("デスクトップ版、ブラウザ版、追加パック（`lim pack`）のシナリオと素材を難読化、暗号化して書き出し、フォルダからの直接閲覧を防ぐ。", "Encrypts scripts and media assets across desktop builds, browser exports, and add-on packs (`lim pack`)."),
              },
              {
                key: bi("未使用素材の除外と初期セーブ同梱", "Unused asset stripping and seed saves"),
                text: bi("`--only-used`（または `build.onlyUsed`）で参照されている素材だけを同梱でき、`--seed` で特定の進行状態のセーブデータを初期配置して書き出せる。", "Use `--only-used` (`build.onlyUsed`) to strip unreferenced files, and `--seed` to pre-populate initial save slots."),
              },
            ],
          },
        ],
      },
      {
        id: "signing-updates",
        title: bi("コード署名、公証、差分パッチとアップデート", "Code signing, notarization, patches, and updates"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("macOS の署名と公証", "macOS signing and notarization"),
                meta: bi("build.mac / LIMINALIA_MAC_SIGN_IDENTITY", "build.mac / LIMINALIA_MAC_SIGN_IDENTITY"),
                desc: bi("Developer ID 証明書が指定されていれば Hardened Runtime と Entitlements を付けて内部バイナリから順に署名し、`notarytool` の認証情報があれば Apple の公証と staple まで自動実行する。", "Signs inner binaries outward with Hardened Runtime and entitlements when a Developer ID identity is present, then submits for Apple notarization and stapling."),
              },
              {
                term: bi("Windows の署名とインストーラー", "Windows signing and installers"),
                meta: bi("build.windows", "build.windows"),
                desc: bi("Authenticode 署名と配布用インストーラーの生成に対応する。", "Supports Authenticode code signing and installer packaging."),
              },
              {
                term: bi("差分パッチと署名付きアップデート", "Differential patches and signed updates"),
                meta: bi("lim patch / lim update-key / lim update-manifest", "lim patch / lim update-key / lim update-manifest"),
                desc: bi("Steam 以外で直接配布するデスクトップ版向けに、`lim patch --base <前回ビルド>` で変更分だけのパッチを作成し、`lim update-key` の秘密鍵で署名したマニフェスト（`lim update-manifest`）を配信する。アプリ側は公開鍵（`build.update`）で署名を検証してから適用する。", "For direct desktop distribution outside Steam, `lim patch --base <prev>` builds delta packs and `lim update-manifest` signs the release metadata with `lim update-key`; the app verifies the signature before applying updates."),
              },
            ],
          },
        ],
      },
      {
        id: "stores-iap",
        title: bi("ストア提出、実績、アプリ内課金", "Store submission, achievements, and in-app purchases"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("Steam（SteamPipe）と itch.io", "Steam (SteamPipe) and itch.io"),
                text: bi("CLI からストア向けの公開と Steam 機能連携を行える。", "Publish builds to desktop stores from the CLI and integrate Steam features."),
                items: [
                  {
                    key: bi("公開コマンド", "Publishing commands"),
                    text: bi("`lim publish steam` で SteamPipe を通じたデポへのアップロード（`--dry-run` 対応）、`lim publish itch` で butler を通じたチャンネル公開を行える。", "`lim publish steam` uploads builds via SteamPipe (with `--dry-run`) and `lim publish itch` pushes to itch.io channels via butler."),
                  },
                  {
                    key: bi("Steam 版の対応機能", "Steam features"),
                    text: bi("実績、既読と解放記録を複数端末間でマージするクラウドセーブ、Rich Presence、Steam Input、DLC に対応する。", "Supports achievements, smart cloud-save merging of read history and unlocks, Rich Presence, Steam Input, and DLC."),
                  },
                ],
              },
              {
                key: bi("App Store と Google Play", "App Store and Google Play"),
                text: bi("モバイル向けのストア提出と実績送信に対応する。", "Supports mobile store submission and platform achievements."),
                items: [
                  {
                    key: bi("iOS", "iOS"),
                    text: bi("`lim build ios --archive --upload` で App Store Connect へ提出できる。", "`lim build ios --archive --upload` submits to App Store Connect."),
                  },
                  {
                    key: bi("Android", "Android"),
                    text: bi("`lim build android --aab` で署名済み Android App Bundle を出力する。", "`lim build android --aab` produces signed Android App Bundles."),
                  },
                  {
                    key: bi("実績", "Achievements"),
                    text: bi("モバイル版の実績は Game Center と Google Play Games へ送信される。", "Achievements are forwarded to Game Center and Google Play Games."),
                  },
                ],
              },
              {
                key: bi("買い切り課金（アプリ内課金）", "One-time in-app purchases"),
                text: bi("体験版からの本編アンロックや追加エピソード購入などの買い切り商品を、App Store（StoreKit）、Google Play Billing、Steam DLC で統一的に扱える（GOG Galaxy や Epic Games Store は `build.store.desktop.module` からプラグインで接続可能）。", "Unified one-time purchase commands unlock full games or extra episodes across StoreKit, Google Play Billing, and Steam DLC, with desktop store hooks for GOG Galaxy and Epic Games Store."),
              },
            ],
          },
        ],
      },
      {
        id: "telemetry-privacy",
        title: bi("テスト版フィードバック、クラッシュレポート、ストア申告", "Test feedback, crash reports, and store disclosures"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("テスト版のフィードバック収集", "Test-build feedback"),
                meta: bi("lim build --feedback / build.feedback", "lim build --feedback / build.feedback"),
                desc: bi("テスト配布用のビルドにフィードバックボタンを載せ、テスターが付けた行単位のコメント（`.liminalia-feedback.json` または送信先 URL）を Studio のコメント画面へ取り込める。", "Adds an in-game feedback button to test builds so tester notes (`.liminalia-feedback.json`) import directly onto script lines in Studio's Comments view."),
              },
              {
                term: bi("クラッシュレポートと統計", "Crash reports and opt-in analytics"),
                meta: bi("build.crashReport / build.analytics / lim crash", "build.crashReport / build.analytics / lim crash"),
                desc: bi("任意設定のクラッシュレポートとプレイ統計（選択肢の割合や離脱箇所）は初回起動時にプレイヤーの同意を得た場合のみ送信され、コンフィグからいつでも変更できる。受信したレポートは `lim crash` とソースマップで元の位置へ復元できる。", "Optional crash reports and choice/drop-off analytics run only after explicit player consent on first launch, and stack traces map back via `lim crash`."),
              },
              {
                term: bi("ストアへのデータ申告（Privacy Manifest）", "Store privacy disclosures"),
                meta: bi("PrivacyInfo.xcprivacy / Data Safety", "PrivacyInfo.xcprivacy / Data Safety"),
                desc: bi("`build.crashReport`、`build.analytics`、`build.feedback` の有効状態から、iOS の `PrivacyInfo.xcprivacy` を自動生成し、Google Play のデータセーフティ申告に必要な収集項目を書き出し時に案内する。", "Automatically generates iOS `PrivacyInfo.xcprivacy` manifests and prints Google Play Data Safety summaries matching the project's enabled telemetry options."),
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "versioning",
    group: "release",
    title: bi("バージョンと互換性", "Versioning and compatibility"),
    summary: bi(
      "エンジン版と書式版（format: 4）、セーブデータとテンプレートの互換方針、lim migrate と --keep-behavior の全項目仕様。",
      "Engine and script format versions (format: 4), save and screen template compatibility rules, and every lim migrate --keep-behavior option.",
    ),
    lead: bi(
      "Liminalia はエンジンの更新後も既存プロジェクトのシナリオ、カスタマイズ画面、およびプレイヤーのセーブデータが壊れないよう、書式バージョン（`liminalia.json` の `format`）と自動移行ツール `lim migrate` で互換性を管理します。",
      "Liminalia preserves script behavior, customized screen templates, and player save files across engine upgrades through explicit project format versions (`format` in `liminalia.json`) and the `lim migrate` tool.",
    ),
    packages: ["@liminalia/lang", "@liminalia/cli"],
    sections: [
      {
        id: "versions-saves",
        title: bi("エンジン版、書式版、セーブ互換の仕組み", "Engine version, format version, and save compatibility"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("エンジン版と書式版（`format: 4`）", "Engine version vs. format version (`format: 4`)"),
                text: bi("エンジンと CLI、Studio、VS Code 拡張機能は同一のバージョン番号で揃えてリリースされる。一方、シナリオの解釈や既定の画面動作に関わる変更はプロジェクト側の `format`（現在の最新版は `4`）で段階的に切り替えられる。", "The engine, CLI, Studio, and VS Code extension share a unified release version, while changes affecting default runtime behavior are gated behind the project's `format` number (currently `4`)."),
              },
              {
                key: bi("セーブデータの再開互換", "Resuming saves across updates"),
                text: bi("作品の更新後も既存のセーブデータから安全に再開できる。", "Existing player saves remain resumable after game updates."),
                items: [
                  {
                    key: bi("台詞修正と行の追加", "Text edits and inserted lines"),
                    text: bi("シナリオ途中の台詞修正や行の追加があっても、行アンカーとラベル位置から再開位置を追従する。", "Line anchors and label positions keep existing saves resuming at the right line across script edits."),
                  },
                  {
                    key: bi("ファイル分割や名前の変更", "Split files and renames"),
                    text: bi("ファイル分割、ラベル名変更、変数名変更を行ったリリースでは、`liminalia.json` の `saves.migrations` に対応を書くことで旧バージョンのセーブデータを新しい位置へ安全に引き継げる。", "`saves.migrations` in `liminalia.json` remaps split files, renamed labels, and renamed variables from earlier releases."),
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "migrate",
        title: bi("lim migrate と --keep-behavior 対応表", "lim migrate and --keep-behavior options"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim migrate` はプロジェクトの記法と `format` を最新版へ更新します。エンジンの更新で既定の見た目や挙動が変わった項目のうち、以前の動きを維持したいものがある場合は `lim migrate --keep-behavior <ID,…>` を指定すると、旧来の動作を再現する設定値が `liminalia.json` に自動で書き込まれます。",
              "`lim migrate` updates project syntax and advances `format` to the current version. Passing `--keep-behavior <id,…>` writes explicit settings into `liminalia.json` to preserve pre-upgrade runtime defaults where desired:",
            ),
          },
          {
            kind: "table",
            columns: [bi("ID", "ID"), bi("導入版", "Since"), bi("変更された既定動作と維持方法", "Changed default and preservation setting")],
            monoCols: [0, 1],
            rows: [
              [bi("line-break", "line-break"), bi("0.1.18", "0.1.18"), bi("日本語と中国語の折り返しが `strict` 禁則になった。維持するには `ui.text.lineBreak: \"auto\"` を書く", "CJK text defaults to `strict` line breaking; keeps `ui.text.lineBreak: \"auto\"`")],
              [bi("chara-swap", "chara-swap"), bi("0.1.18", "0.1.18"), bi("同じ立ち位置の別人物登場が退場後（`swap=after`）になった。維持するには `commandDefaults.chara.swap: \"cross\"` を書く", "Same-slot character replacement defaults to `swap=after`; keeps `commandDefaults.chara.swap: \"cross\"`")],
              [bi("chara-keep-text", "chara-keep-text"), bi("0.1.18", "0.1.18"), bi("`wait=true` の `@chara` 待機中に前の本文を消すようになった。維持するには `ui.chara.keepText: true` を書く", "`@chara wait=true` clears previous text while entering; keeps `ui.chara.keepText: true`")],
              [bi("movie-skip", "movie-skip"), bi("0.1.18", "0.1.18"), bi("スキップ中でも `skip` 未指定の初見 `@movie` は再生する。飛ばす動画には `skip=true` を書く", "Unseen `@movie` without `skip` plays during skip mode; add `skip=true` where skippable")],
              [bi("voice-overlap", "voice-overlap"), bi("0.1.18", "0.1.18"), bi("異なる話者やチャンネルの `@voice` を並べると同時再生する。後だけ鳴らすなら前の行を外す", "Consecutive `@voice` lines for different speakers play together; remove earlier lines if unintended")],
              [bi("bgm-filter", "bgm-filter"), bi("0.1.18", "0.1.18"), bi("再生中と同じ曲への `@bgm` でフィルターを再設定する。維持するなら同じ `filter=` を書く", "Re-issuing `@bgm` for the active track resets `filter=`; repeat `filter=` to keep it")],
              [bi("choice-position", "choice-position"), bi("0.1.21", "0.1.21"), bi("選択肢が立ち絵の顔を避ける `avoid-faces` が既定になった。維持するには `ui.choice.position: \"center\"` を書く", "Choices default to `avoid-faces`; keeps `ui.choice.position: \"center\"`")],
              [bi("ending-card", "ending-card"), bi("0.1.21", "0.1.21"), bi("`@title-screen ending=` でエンディング画面を出してクリックを待つ。維持するには `commandDefaults[\"title-screen\"].card: \"false\"` を書く", "`@title-screen ending=` shows an ending card before returning; keeps `commandDefaults[\"title-screen\"].card: \"false\"`")],
              [bi("ending-font", "ending-font"), bi("0.2.0", "0.2.0"), bi("エンディング画面のフォントが `ui.text.font` に追従する。旧明朝体を維持するには `ui.ending.font` を指定する", "Ending screen font follows `ui.text.font`; sets `ui.ending.font` to keep the earlier serif font")],
              [bi("system-colors", "system-colors"), bi("0.2.0", "0.2.0"), bi("`ui.system` の配色が確認ダイアログや通知にも適用される。個別に戻す場合はプロジェクト CSS で指定する", "`ui.system` colors apply to dialogs and toasts; override `.lm-notice` or `.lm-toast` in CSS if needed")],
              [bi("page-keep-text", "page-keep-text"), bi("0.4.1", "0.4.1"), bi("改ページ後の最初のコマンド実行時に前ページの本文を消す。維持するには `ui.message.keepText: true` を書く", "First command after a page turn clears previous text; keeps `ui.message.keepText: true`")],
              [bi("reduce-motion", "reduce-motion"), bi("0.5.0", "0.5.0"), bi("コンフィグの「画面効果」を廃止し「画面の揺れ」と「光の点滅」に整理した（プラグインは `ctx.reduceShake` / `ctx.reduceFlash` を参照）", "Replaced broad reduce-motion toggle with specific Screen shake and Flashing settings (`ctx.reduceShake` / `ctx.reduceFlash`)")],
            ],
          },
        ],
      },
    ],
  },
];
