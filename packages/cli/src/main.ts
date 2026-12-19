/**
 * lim — Liminalia プロジェクト用 CLI ツール。先頭にプロジェクトディレクトリ（liminalia.json の配置先）を指定でき、
 * 省略時はカレントディレクトリを対象とする。
 *
 *   lim new      <フォルダ> [--title "…"] [--id …] [--size 1920x1080] [--novel] [--no-title-screen] [--blank] [--ci] [--ai] [--lang en] [--template テンプレートのフォルダ]
 *                                                     テンプレートから新規プロジェクトを作成する
 *   lim new      <フォルダ> --from <テンプレート URL> [--title "…"] [--id …] [--size 1920x1080] [--novel] [--no-title-screen] [--ci] [--ai] [--lang en]
 *                                                     外部テンプレートを URL（github:owner/repo#tag、https リポジトリ、または zip）から取得して作成する（取得時は同梱コードを実行しない）
 *   lim new      <フォルダ> --from-tyrano <TyranoScript プロジェクト> [--title "…"] [--id …] [--size 1920x1080] [--no-title-screen] [--ci] [--lang en]
 *   lim new      <フォルダ> --from-renpy <Ren'Py プロジェクト> [--title "…"] [--id …] [--size 1920x1080] [--no-title-screen] [--ci] [--lang en]
 *   lim new      <フォルダ> --from-ink|--from-yarn|--from-twine <ファイルかフォルダ> [--title "…"] [--id …] [--size 1920x1080] [--no-title-screen] [--ci] [--lang en]
 *                                                     外部エンジン・ツールのシナリオや素材をインポートして新規プロジェクトを作成する
 *   lim import   [プロジェクト] [--assets] [--lang en] TyranoScript プロジェクトをインポートする（import.tyrano。--assets で素材もコピー、--lang en で英語出力）
 *   lim import-ink  [プロジェクト] <ファイル.ink> [--name 名前] [--end title|stop|return] [--force]
 *   lim import-yarn [プロジェクト] <ファイル.yarn かフォルダ…> [--name 名前] [--end title|stop|return] [--force]
 *   lim import-renpy [プロジェクト] <ファイル.rpy かフォルダ…> [--name 名前] [--end title|stop|return] [--force]
 *   lim import-twine [プロジェクト] <ファイル.twee かフォルダ…> [--name 名前] [--end title|stop|return] [--force]
 *                                                     Ink, Yarn Spinner, Ren'Py, Twine のシナリオを .lim に変換してインポートする
 *                                                     （Ren'Py は game/images と audio の使用素材をコピーし、tl/ の翻訳を lang/<言語>.json に変換。--no-assets で素材コピーを省略）
 *   lim check    [プロジェクト] [--json] [--lang en] [--github] [--strict] [--fix code,…]
 *                                                     全シナリオを構文・参照チェックする（--github で GitHub Actions アノテーション出力、--strict で警告もエラー扱い、
 *                                                     --fix で指定コードの自動修正を全ファイルに適用してから検証）
 *   lim trace    [プロジェクト] <ファイル[#ラベル]> [--choose 1,0] [--set game.x=1 …] [--from-state セーブ.json] [--max-pages N] [--json] [--lang en]
 *   lim test     [プロジェクト] [テストのファイルかフォルダ…] [--json] [--github] [--lang en]
 *                                                     シナリオの自動テスト（tests/*.limtest）を実行する（失敗時は終了コード 1）
 *   lim reach    [プロジェクト] <ファイル#ラベル|ファイル:行|--ending 種類か名前|--endings> [--timeout 秒] [--json] [--lang en]
 *                                                     指定行やエンディングに到達する選択肢ルートと必要な変数条件を探索する
 *   lim coverage [プロジェクト] [--runs 8] [--seeds 1] [--route-runs 8]
 *                                                     全シナリオをヘッドレス実行して行カバレッジと実行時診断を出力し、通し実行で到達したエンディングを集計する
 *   lim fmt      [プロジェクト] [--check] [--indent 2|tab|keep]   コマンド行と式をフォーマットする（本文は変更しない。--indent でブロックのインデント指定）
 *   lim migrate  [プロジェクト] [--check] [--keep-behavior [名前,…]] [--json] [--lang en]
 *                                                     シナリオを最新フォーマットへマイグレーションする（旧コマンド名の更新と liminalia.json の format 更新。
 *                                                     --keep-behavior で既定挙動が変わった項目に旧挙動を維持する設定を追記）
 *   lim script-export [プロジェクト] [--format text|html] [--out フォルダ] [--lines] [--lang en]
 *                                                     校正用テキスト（本文、シーン見出し、話者名、《》形式のルビ）をファイルごとに出力する
 *   lim prose extract [プロジェクト] [ファイル…] [--out ファイル] [--ruby aozora|lim]   本文のみを行キー付きで抽出する
 *   lim prose apply [プロジェクト] <ファイル> [--check]   編集後の本文を、非本文箇所が未変更であることを検証したうえで書き戻す
 *   lim voice-lock [プロジェクト] [--runs 8]           自動連番ボイスの割り当て番号を台詞ごとに固定する（voice-lock.json）
 *   lim screens  [プロジェクト] copy <画面> [--part パーツ,…] [--js] [--force] [--json]
 *                                                     標準画面のテンプレートを ui/screens/<画面>/ にコピーして ui.templates に登録する（差分比較用の元データは .liminalia/screens/ に保存）
 *   lim screens  [プロジェクト] diff <画面> [--json]   プロジェクト側のテンプレートと現在の標準テンプレートとの差分、およびコピー元バージョンからの標準側の変更点を表示する
 *   lim screens  [プロジェクト] reset <画面>           登録を解除して標準画面に戻す（既存ファイルはリネームして保持）
 *   lim screens  [プロジェクト] js <画面> [--force]    画面カスタマイズ用 JS のテンプレートファイルを同じディレクトリに配置する
 *   lim rename   [プロジェクト] <種類> <古い名前> <新しい名前> [--lang en]
 *                                                     識別子をリネームし、参照箇所も一括更新する（label, file, variable, character, speaker, asset, macro。Studio のリネームと同等）
 *   lim dev      [プロジェクト] [--port 5180]          Web プレイヤーの開発サーバーを起動する
 *   lim studio   [プロジェクト] [--port 5180]          Studio 画面を起動する（lim dev と同一の開発サーバー上で提供）
 *   lim shot     [プロジェクト] <ファイル[#ラベル]> [--skip N] [--out shot.png] [--settle] [--wait ms] [--eval JS] [--lang en]
 *                                                     N ページ目のクリック待ち状態をスクリーンショット撮影する。--skip が 1 以下なら最初のページより前の選択肢や入力待ち画面でも停止して撮影
 *   lim shot     [プロジェクト] --title [--intro] [--out title.png] [--lang en]
 *   lim shot     [プロジェクト] --screen <画面> [--state filled|empty|long] [--portrait | --landscape] [--theme テーマ] [--out screen.png] [--eval JS] [--json]
 *   lim shot     [プロジェクト] --screens [--json]
 *   lim shot     [プロジェクト] <ファイル[#ラベル]> --video [video.mp4] [--skip N] [--pages 20] [--read 1800] [--choose 0,1] [--line]
 *                                                     指定位置から実時間で送りながら動画を録画する（--line で画面隅に実行中行を表示。要 ffmpeg）
 *   lim reference [プロジェクト] [--json] [--lang en] [--out ファイル]   コマンドリファレンスを出力する（プロジェクト省略時は組み込み・標準コマンドのみ。--lang en で英語出力）
 *   lim i18n     [プロジェクト] <言語> [--export csv|xliff --out ファイル [--untranslated] [--changed]] [--import ファイル] [--count] [--stamp-ids] [--lang en]
 *                                                     指定言語の翻訳ファイル（lang/<言語>.json）を現在のシナリオと同期する。
 *                                                     翻訳者との CSV / XLIFF 入出力や見積もり用文字数集計にも対応
 *   lim voice-script [プロジェクト] [--out フォルダ] [--lang en]   収録用の台本を CSV で出力する（全体・話者別・集計。--lang en で英語名・英語見出し）
 *   lim patch    [プロジェクト] --base <前回ビルド（フォルダか zip）> [--id 名前] [--out フォルダ] [--variant 版] [--force] [--allow-test]
 *                                                     前回のビルド成果物との差分から、変更分のみを含むパッチ（パック）を生成する
 *   lim psd      [プロジェクト] <ファイル.psd> <キャラクター> [--appearance 立ち絵セット] [--folder フォルダ]
 *                                                     PSD / PSB のレイヤーをパーツ合成立ち絵としてインポートする
 *   lim stats    [プロジェクト] [--out フォルダ] [--json] [--lang en]   台詞と地の文の文字数（ファイル別・シーン別・話者別）および表記ゆれ候補を集計する
 *   lim profile  [プロジェクト] [ファイル[#ラベル]] [--pages 30] [--wait 500] [--choose 0,1] [--out フォルダ] [--json] [--lang en]
 *                                                     プレイヤーを起動してページを進めながらパフォーマンス（フレームレート、メモリ、読み込み素材）を計測する
 *   lim pack     [プロジェクト] <パックのフォルダ> [--out フォルダ] [--encrypt desktop|browser|off]
 *                                                     追加コンテンツ・修正パックをビルドする（build.encrypt 有効時はデフォルトで暗号化）
 *   lim update-manifest [プロジェクト] --base-url <URL> [--pack パック,…] [--app windows=ファイル,mac=ファイル] [--page URL]
 *                [--notes 文 | --notes-file ファイル] [--version 版] [--out フォルダ] [--fresh] [--sign-key 秘密鍵.pem] [--allow-test]
 *                                                     デスクトップ版のアップデート確認用マニフェストと配布ファイルを生成する
 *   lim update-key [プロジェクト] [--out 秘密鍵.pem] [--force]   アップデートマニフェスト署名用の Ed25519 鍵ペアを生成する
 *   lim doctor   [プロジェクト] [--target mac,windows,android,ios,steam,update] [--json]
 *                                                     ビルドに必要な外部ツール・環境（Node.js, Chromium, Xcode, Android SDK, JDK, ffmpeg, NSIS, 署名鍵, steamcmd 等）を確認する
 *   lim clean    [プロジェクト] [--keep 1] [--target mac,windows,sourcemaps] [--dry-run]
 *                                                     日時付きで蓄積されるビルド成果物とソースマップのバックアップを、ターゲットごとに最新 --keep 件（既定は build.keep または 1）残して削除する
 *   lim playtest [プロジェクト] [ビルド済みブラウザ版] [--rebuild] [--runs 1] [--choose 0,1] [--max-pages 5000] [--timeout 600] [--stuck 20] [--json] [--lang en]
 *                [--fast] [--log] [--shots] [--avoid-choice 文,…] [--avoid-ending [種類,…]]
 *                                                     ビルド済みブラウザ版を起動して「はじめから」通しプレイを実行し、エラーや進行停止箇所を検出する
 *                                                     （待機時間短縮、コンソールログ記録、画面変化ごとのスクリーンショット保存、bad 系エンディング回避などに対応）
 *   lim crash    [プロジェクト] <記録.json> [--maps フォルダ] [--json] [--lang en]
 *                                                     クラッシュレポート内のスタックトレースを保存済みソースマップで元のファイル・行に復元し、シナリオ上の位置と並べて表示する
 *   lim size     [プロジェクト] [ビルド成果物] [--top 20] [--json]
 *                                                     ビルド成果物のサイズ内訳（種類別・ディレクトリ別・大容量ファイル順）を表示する。省略時は最新ビルドを対象とする
 *   lim unused   [プロジェクト] [--all] [--json]       未参照の素材候補を検出する（--all でボイス素材も対象に含める）
 *   lim publish  [プロジェクト] steam [--build os=フォルダ,…] [--app-id N] [--depot os=N,…] [--desc 文] [--branch 名前] [--preview] [--login 名前] [--allow-test] [--dry-run]
 *                                                     ビルド済みデスクトップ版を steamcmd で Steam へアップロードする（VDF を生成。認証は steamcmd 側で対話入力）
 *   lim publish  [プロジェクト] itch [browser,windows,mac,linux] [--target 人/ゲーム] [--build 先=フォルダ,…] [--channel 先=名前,…] [--userversion 版] [--allow-test] [--dry-run]
 *                                                     ビルド済みゲームを butler で itch.io へアップロードする（認証は butler login または BUTLER_API_KEY）
 *   lim regress  [プロジェクト] [--update] [--threshold 0.05] [--pages 1] [--only 文字] [--dir フォルダ]
 *                                                     全分岐のビジュアルリグレッションテストを実行する（フローチャートの各場面を撮影してベースライン画像と比較）
 *   lim backport [プロジェクト] --make-base <基準> --tyrano <TyranoScript プロジェクト>   書き戻しの基準データを作成する
 *   lim backport [プロジェクト] --base <基準> [--tyrano …] [--out …] [--write [--force]]    .lim の変更を .ks に書き戻す
 *   lim mcp      [--root プロジェクトルート …]          AI アシスタント向け MCP サーバーを起動する（stdio 通信。既定ルートは ~/Liminalia）
 *   lim ai-guide [プロジェクト] [--claude] [--check] [--lang en]   AI エージェント向けガイド（AGENTS.md / CLAUDE.md）を生成・同期する
 *   lim build    [プロジェクト] <browser|mac|windows|linux|android|ios|all> [--no-import] [--no-verify]
 *                [--seed ファイル[#ラベル]] [--seed-slot 0] [--seed-mode successful_route|fresh] [--seed-title 文] [--seed-id ID] [--seed-overwrite]
 *                [--device [端末名または ID]]（ios 指定時: 実機向けに署名・ビルドし、接続端末へインストールして起動）
 *                [--aab]（android 指定時: Google Play 提出用の App Bundle も出力）
 *                [--archive [--export app-store|ad-hoc|development] [--upload]]（ios 指定時: Archive から .ipa をエクスポート。--upload で App Store Connect へ送信）
 *                [--zip]（macOS 版・ブラウザ版の zip も出力。ブラウザ版は直下に index.html を配置） [--dmg]（macOS 版の dmg も出力）
 *                [--feedback]（テストプレイ用フィードバック送信 UI を同梱。送信先は liminalia.json の build.feedback）
 *                [--only-used]（使用中の素材のみ同梱し、lim unused の未使用候補を除外。liminalia.json の build.onlyUsed と同等）
 *
 * 全サブコマンド共通で --restricted を指定可能: プロジェクトのプラグインを読み込まずビルドも禁止する（外部プロジェクトの安全な調査用。LIMINALIA_RESTRICTED=1 と同等）。
 * 全サブコマンド共通で --lang en を指定可能: ヘルプ・エラー・進捗を英語で出力する（output-language.ts。未指定時は LIMINALIA_LANG → 端末ロケールの順に決定）。
 */
import type { BuildTarget } from "./commands/build.ts";
import type { IosExportMethod } from "./mobile/ios.ts";
import type { StoryKind } from "@liminalia/story-import/node";
import type { ScreenSampleState } from "@liminalia/studio/protocol";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { engineVersion } from "./version.ts";
import { commandFlags, maxPositional, USAGE, usageCommands, usageOf } from "./usage.ts";
import { installedFromPackage } from "./engine-paths.ts";
import { langFlag, outputLanguage, type OutputLanguage } from "./output-language.ts";

/** 編集距離が最も近い候補名を返す（サブコマンドやオプション名のタイポサジェスト用。該当なしなら null）。 */
async function nearest(word: string, candidates: Iterable<string>): Promise<string | null> {
  const { typoDistance } = await import("@liminalia/lang");
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const d = typoDistance(word, c);
    if (d < bestDistance) [best, bestDistance] = [c, d];
  }
  return best !== null && bestDistance <= Math.max(1, Math.floor(word.length / 3)) ? best : null;
}

/** CLI のバージョン文字列（エンジンバージョンと git の短縮コミットハッシュ）を返す。デスクトップ版 Studio の「このアプリについて」と同一表記。 */
function versionText(): string {
  let commit = "";
  // npm 経由でインストールされた場合は node_modules 配下にあり、プロジェクト側の git コミットを拾ってしまうため取得しない
  if (!installedFromPackage()) {
    try {
      commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      // git リポジトリ外での実行や git 未インストール時はコミットハッシュを省略する
      commit = "";
    }
  }
  return `lim ${engineVersion()}${commit ? ` (${commit})` : ""} Node ${process.version}`;
}



/**
 * 出力言語を決定する（output-language.ts: --lang → LIMINALIA_LANG → 端末ロケールの順）。
 * 英語の場合は以降の console 出力を英語カタログで変換する（english-output.ts）。lim mcp は標準出力を JSON-RPC 通信に使うためフックしない。
 */
async function chooseLanguage(argv: string[]): Promise<OutputLanguage> {
  // lim --lang en check … のようにサブコマンドより前に指定された --lang も受け付ける
  if (argv[0] === "--lang" && argv[1] !== undefined) {
    const [, value] = argv.splice(0, 2);
    argv.push("--lang", value!);
  }
  const lang = outputLanguage(langFlag(argv));
  if (lang === "en" && argv[0] !== "mcp") (await import("./english-output.ts")).installEnglishOutput();
  return lang;
}

async function main(argv: string[]): Promise<number> {
  const lang = await chooseLanguage(argv);
  const [command, ...rest] = argv;
  // 全サブコマンド共通の --restricted: プロジェクト内プラグイン等のコード実行を無効化する（loadProject が LIMINALIA_RESTRICTED を参照）
  const restricted = rest.includes("--restricted");
  if (restricted) {
    process.env.LIMINALIA_RESTRICTED = "1";
    for (let i = rest.length - 1; i >= 0; i--) if (rest[i] === "--restricted") rest.splice(i, 1);
  }
  // バージョン表示とヘルプはプロジェクトディレクトリ外でも実行可能
  if (command === "version" || command === "--version" || command === "-v") {
    console.log(versionText());
    return 0;
  }
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  // 未知のサブコマンドやオプションは類似候補を提示してエラー終了する
  const commands = usageCommands();
  if (!commands.includes(command)) {
    const near = await nearest(command, commands);
    console.error(near ? `lim: ${command} というコマンドはありません（${near} のことですか？）` : `lim: ${command} というコマンドはありません`);
    console.log(USAGE);
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(usageOf(command));
    return 0;
  }
  // ヘルプとバージョン表示には作品の読み込みや再生エンジンを必要としない。
  const { markRestrictedFlag, parseFlags, str, takeProjectDir } = await import("./context.ts");
  if (restricted) markRestrictedFlag();
  const flags = commandFlags(command);
  for (const token of rest) {
    if (!token.startsWith("--")) continue;
    // --key=value 形式は = の手前をオプション名として扱う（parseFlags と同じ規則）
    const name = token.slice(2).split("=", 1)[0]!;
    if (flags.has(name)) continue;
    const near = await nearest(name, flags);
    console.error(near ? `lim ${command}: --${name} というオプションはありません（--${near} のことですか？）` : `lim ${command}: --${name} というオプションはありません`);
    console.log(usageOf(command));
    return 2;
  }
  // 未対応の短縮オプション（-j 等）や余分な位置引数も無視せずエラー終了する
  const given = parseFlags(rest, command === "new" ? new Set(["novel", "no-title-screen", "blank", "ci", "ai"]) : undefined).positional;
  const short = given.find((a) => /^-[A-Za-z]/.test(a));
  if (short) {
    const near = await nearest(short.replace(/^-+/, ""), flags);
    console.error(near ? `lim ${command}: ${short} というオプションはありません（--${near} のことですか？）` : `lim ${command}: ${short} というオプションはありません`);
    console.log(usageOf(command));
    return 2;
  }
  const most = maxPositional(command);
  if (given.length > most) {
    console.error(`lim ${command}: 余分な引数があります: ${given.slice(most).join(" ")}`);
    console.log(usageOf(command));
    return 2;
  }
  if (command === "explain") {
    const { runExplain } = await import("./commands/explain.ts");
    const f = parseFlags(rest);
    return runExplain(f.positional[0], lang) ? 0 : 2;
  }
  if (command === "plugin") {
    const { runPluginCommand } = await import("./commands/plugin.ts");
    const f = parseFlags(rest);
    const [sub = "list", ...tail] = f.positional;
    let projectDir: string | null = null;
    const args = [...tail];
    if (sub === "install" || sub === "list" || sub === "new") {
      if (args[0] && existsSync(join(args[0], "liminalia.json"))) projectDir = args.shift()!;
      else if (existsSync("liminalia.json")) projectDir = ".";
    }
    const category = str(f, "category");
    const scope = str(f, "scope");
    const template = str(f, "template");
    return runPluginCommand({
      subcommand: sub,
      args,
      projectDir,
      ...(category ? { category } : {}),
      ...(scope ? { scope } : {}),
      ...(template ? { template } : {}),
      noStudio: f.flags.has("no-studio"),
      json: f.flags.has("json"),
      lang,
    });
  }
  if (command === "reference") {
    const { runReference } = await import("./commands/reference.ts");
    const dir = takeProjectDir(rest, { optional: true });
    const f = parseFlags(rest);
    const out = str(f, "out");
    await runReference(dir, { json: f.flags.has("json"), lang, ...(out ? { out } : {}) });
    return 0;
  }
  if (command === "doctor") {
    const { runDoctor } = await import("./commands/doctor.ts");
    const dir = takeProjectDir(rest, { optional: true });
    const f = parseFlags(rest);
    const targets = str(f, "target")?.split(",").map((x) => x.trim()).filter(Boolean);
    return runDoctor(dir, { ...(targets ? { targets } : {}), json: f.flags.has("json"), lang }) ? 0 : 1;
  }
  if (command === "new") {
    const { runNew } = await import("./commands/new.ts");
    const { runNewFrom } = await import("./commands/new-from.ts");
    const f = parseFlags(rest, new Set(["novel", "no-title-screen", "blank", "ci", "ai"]));
    const tyrano = str(f, "from-tyrano");
    // 外部エンジン・ツールのプロジェクトからの新規作成（--from-renpy, --from-ink, --from-yarn, --from-twine のいずれか 1 つのみ指定可）
    const stories = (["renpy", "ink", "yarn", "twine"] as const).flatMap((kind) => {
      const v = str(f, `from-${kind}`);
      return v === undefined ? [] : [{ kind, source: v }];
    });
    if (stories.length > 1 || (stories.length === 1 && tyrano !== undefined)) throw new Error("--from-tyrano、--from-renpy、--from-ink、--from-yarn、--from-twine は一つだけ指定します");
    const story = stories[0];
    const target = f.positional[0];
    if (!target) throw new Error("作成するフォルダを指定してください（lim new my-game）");
    const title = str(f, "title");
    const id = str(f, "id");
    const size = str(f, "size");
    // プロジェクトの基準言語。--lang 未指定時は CLI の出力言語に従う（英語環境での通常作成は "en"）。
    // ただし TyranoScript インポート時は Studio と同じく日本語を既定とし、Ren'Py 等からのインポート時はシナリオに仮名がなければ英語と判定する
    const language = str(f, "lang") ?? (lang === "en" && tyrano === undefined && story === undefined ? "en" : undefined);
    const template = str(f, "template");
    const from = str(f, "from");
    if (from !== undefined && (template !== undefined || tyrano !== undefined || story !== undefined || f.flags.has("blank"))) throw new Error("--from には --template、--from-tyrano、--from-renpy などや --blank を付けません（URL のひな形から作ります）");
    const m = size === undefined ? null : /^(\d+)[x×](\d+)$/.exec(size);
    if (size !== undefined && !m) throw new Error(`--size は 幅x高さ で指定してください（例: 1920x1080）: ${size}`);
    if (tyrano !== undefined) {
      const { runNewFromTyrano } = await import("./commands/import.ts");
      if (f.flags.has("blank") || f.flags.has("novel") || template !== undefined) throw new Error("--from-tyrano には --blank、--novel、--template を付けません（TyranoScript のプロジェクトのシナリオから作ります）");
      return (await runNewFromTyrano(target, {
        source: tyrano,
        ...(title !== undefined ? { title } : {}),
        ...(id !== undefined ? { id } : {}),
        ...(m ? { screen: { width: Number(m[1]), height: Number(m[2]) } } : {}),
        ...(f.flags.has("no-title-screen") ? { titleScreen: false } : {}),
        // CI ワークフローのテンプレートと通し実行テストを生成する（entry にはインポートしたシナリオを指定）
        ...(f.flags.has("ci") ? { ci: true } : {}),
        ...(language !== undefined ? { language } : {}),
      }))
        ? 0
        : 1;
    }
    if (story !== undefined) {
      const { runNewFromStory } = await import("./commands/import-story.ts");
      if (f.flags.has("blank") || f.flags.has("novel") || template !== undefined) throw new Error(`--from-${story.kind} には --blank、--novel、--template を付けません（インポートするシナリオから作ります）`);
      return (await runNewFromStory(story.kind, target, {
        source: story.source,
        ...(title !== undefined ? { title } : {}),
        ...(id !== undefined ? { id } : {}),
        ...(m ? { screen: { width: Number(m[1]), height: Number(m[2]) } } : {}),
        ...(f.flags.has("no-title-screen") ? { titleScreen: false } : {}),
        ...(f.flags.has("ci") ? { ci: true } : {}),
        ...(language !== undefined ? { language } : {}),
      }))
        ? 0
        : 1;
    }
    const options = {
      ...(title !== undefined ? { title } : {}),
      ...(id !== undefined ? { id } : {}),
      ...(m ? { screen: { width: Number(m[1]), height: Number(m[2]) } } : {}),
      ...(f.flags.has("novel") ? { novel: true } : {}),
      ...(f.flags.has("no-title-screen") ? { titleScreen: false } : {}),
      ...(f.flags.has("blank") ? { blank: true } : {}),
      ...(f.flags.has("ci") ? { ci: true } : {}),
      ...(f.flags.has("ai") ? { ai: true } : {}),
      ...(language !== undefined ? { language } : {}),
      // --lang で端末の既定言語と異なる言語が指定された場合は、完了メッセージ内の案内コマンドにも --lang を付与する
      ...(lang !== outputLanguage(undefined) ? { suggestLang: lang } : {}),
    };
    // URL 指定のテンプレート（リポジトリまたは zip）はダウンロードしてから展開する（取得時は同梱コードを実行しない）
    if (from !== undefined) await runNewFrom(target, from, options, lang);
    else runNew(target, { ...options, ...(template !== undefined ? { template } : {}) });
    return 0;
  }
  if (command === "mcp") {
    const { runMcp } = await import("./commands/mcp.ts");
    const roots: string[] = [];
    for (let i = 0; i < rest.length; i++) if (rest[i] === "--root" && rest[i + 1]) roots.push(rest[++i]!); else if (rest[i]!.startsWith("--root=")) roots.push(rest[i]!.slice("--root=".length));
    await runMcp(roots);
    return 0;
  }
  // lim prose extract <プロジェクト> の語順でも実行できるよう、takeProjectDir の前にサブコマンド直後のプロジェクトパスを先頭へ入れ替える
  if (command === "prose" && (rest[0] === "extract" || rest[0] === "apply") && rest[1] !== undefined && !rest[1].startsWith("--") && existsSync(join(rest[1], "liminalia.json"))) {
    rest.splice(0, 2, rest[1], rest[0]);
  }
  const dir = takeProjectDir(rest);
  const f = parseFlags(rest);
  switch (command) {
    case "ai-guide": {
      const { runAiGuide } = await import("./commands/ai-guide.ts");
      const explicitLang = str(f, "lang");
      const guideLang = explicitLang === "en" ? "en" : explicitLang === "ja" ? "ja" : undefined;
      return runAiGuide(dir, {
        claude: f.flags.has("claude"),
        check: f.flags.has("check"),
        ...(guideLang ? { language: guideLang } : {}),
      })
        ? 0
        : 1;
    }
    case "import": {
      const { runImport } = await import("./commands/import.ts");
      return (await runImport(dir, lang, { assets: f.flags.has("assets") })) ? 0 : 1;
    }
    case "import-ink":
    case "import-yarn":
    case "import-renpy":
    case "import-twine": {
      const { runImportStory } = await import("./commands/import-story.ts");
      const name = str(f, "name");
      const end = str(f, "end");
      return (await runImportStory(dir, command.slice("import-".length) as StoryKind, f.positional, { force: f.flags.has("force"), assets: !f.flags.has("no-assets"), ...(name ? { name } : {}), ...(end ? { end } : {}) })) ? 0 : 1;
    }
    case "check": {
      const { runCheck } = await import("./commands/check.ts");
      // --github は GitHub Actions アノテーション（::error 形式）を併せて出力し、--strict は警告もエラー終了扱いにする
      // --fix は指定した診断コードの自動修正（Quick Fix）を全ファイルに適用してから再チェックする
      const fix = str(f, "fix")?.split(",").map((x) => x.trim()).filter(Boolean);
      if (f.flags.get("fix") === true || (fix && fix.length === 0)) throw new Error("--fix には当てる診断の code を指定してください（--fix chara-solo）");
      return (await runCheck(dir, f.flags.has("json"), lang, { github: f.flags.has("github"), strict: f.flags.has("strict"), ...(fix ? { fix } : {}) })) ? 0 : 1;
    }
    case "query": {
      const { queryKind, runQuery } = await import("./commands/query.ts");
      return (await runQuery(dir, queryKind(f.positional[0] ?? ""), f.positional[1], f.flags.has("json"), lang)) ? 0 : 1;
    }
    case "i18n": {
      const { runI18n } = await import("./commands/i18n.ts");
      const language = f.positional[0] ?? null;
      const stampIds = f.flags.has("stamp-ids");
      if (!language && !stampIds) throw new Error("言語を指定してください（lim i18n en）");
      const format = str(f, "export");
      if (format !== undefined && format !== "csv" && format !== "xliff") throw new Error("--export には csv か xliff を指定してください");
      const out = str(f, "out");
      if (format && !out) throw new Error("--export には --out（出力先のファイル）が必要です");
      if ((f.flags.has("untranslated") || f.flags.has("changed")) && !format) throw new Error("--untranslated と --changed は --export と一緒に使います");
      const back = str(f, "import");
      return (await runI18n(dir, language, {
        ...(format && out ? { export: { format, out } } : {}),
        ...(back ? { import: back } : {}),
        count: f.flags.has("count"),
        untranslated: f.flags.has("untranslated"),
        changed: f.flags.has("changed"),
        stampIds,
        lang,
      }))
        ? 0
        : 1;
    }
    case "backport": {
      const { runBackport, runMakeBackportBase } = await import("./commands/backport.ts");
      const makeBase = str(f, "make-base");
      const tyrano = str(f, "tyrano");
      if (makeBase) {
        if (!tyrano) throw new Error("--make-base には --tyrano（インポート元の TyranoScript のプロジェクト）が必要です");
        return (await runMakeBackportBase(dir, makeBase, tyrano)) ? 0 : 1;
      }
      const base = str(f, "base");
      if (!base) throw new Error("--base（書き戻しの基準のフォルダ）を指定してください");
      const out = str(f, "out");
      return (await runBackport(dir, { base, ...(tyrano ? { tyrano } : {}), ...(out ? { out } : {}), write: f.flags.has("write"), force: f.flags.has("force") })) ? 0 : 1;
    }
    case "trace": {
      const { parseChoose, parseSets, runTrace } = await import("./commands/trace.ts");
      const target = f.positional[0];
      const fromState = str(f, "from-state");
      if (!target && !fromState) throw new Error("開始位置（ファイル または ファイル#ラベル）か --from-state を指定してください");
      const maxPages = str(f, "max-pages");
      // --set は複数回指定可能（game.x=式）
      const sets: string[] = [];
      for (let i = 0; i < rest.length; i++) if (rest[i] === "--set" && rest[i + 1] !== undefined) sets.push(rest[++i]!); else if (rest[i]!.startsWith("--set=")) sets.push(rest[i]!.slice("--set=".length));
      // 実行時エラーがあれば終了コード 1。--choose には 0 始まりのインデックスまたは選択肢テキストを指定する
      return (await runTrace(dir, target ?? "", {
        choose: parseChoose(str(f, "choose")),
        ...(maxPages ? { maxPages: Number(maxPages) } : {}),
        json: f.flags.has("json"),
        language: lang,
        sets: parseSets(sets),
        ...(fromState ? { fromState } : {}),
      }))
        ? 0
        : 1;
    }
    case "reach": {
      const { runReach } = await import("./commands/reach.ts");
      const target = f.positional[0];
      const ending = str(f, "ending");
      const endings = f.flags.has("endings");
      if (!target && ending === undefined && !endings) throw new Error("届かせたい場所（ファイル#ラベル か ファイル:行）か、--ending 種類か名前、--endings を指定してください");
      const timeout = str(f, "timeout");
      if (timeout !== undefined && !(Number(timeout) > 0)) throw new Error("--timeout には秒（正の数）を指定してください");
      // 到達ルートが見つからなければ 1、行番号の範囲外や該当エンディングなし等の指定エラーは 2 を返す
      return await runReach(dir, target ?? "", {
        json: f.flags.has("json"),
        language: lang,
        ...(timeout !== undefined ? { timeoutSeconds: Number(timeout) } : {}),
        ...(ending !== undefined ? { ending } : {}),
        ...(endings ? { endings } : {}),
      });
    }
    case "test": {
      const { runTest } = await import("./commands/test.ts");
      const recordSaves = f.flags.get("record-saves");
      const checkSaves = f.flags.get("check-saves");
      if (recordSaves !== undefined && checkSaves !== undefined) {
        throw new Error(lang === "en" ? "Don't use --record-saves and --check-saves together" : "--record-saves と --check-saves は同時に指定できません");
      }
      const runsRaw = str(f, "runs");
      if (runsRaw !== undefined && (!Number.isInteger(Number(runsRaw)) || Number(runsRaw) < 1)) {
        throw new Error(lang === "en" ? "--runs must be an integer of 1 or more" : "--runs には 1 以上の整数を指定してください");
      }
      const maxPagesRaw = str(f, "max-pages");
      if (maxPagesRaw !== undefined && (!Number.isInteger(Number(maxPagesRaw)) || Number(maxPagesRaw) < 1)) {
        throw new Error(lang === "en" ? "--max-pages must be an integer of 1 or more" : "--max-pages には 1 以上の整数を指定してください");
      }
      // テスト失敗またはテストファイルの構文エラーがあれば 1 を返す
      return (await runTest(dir, {
        paths: f.positional,
        json: f.flags.has("json"),
        github: f.flags.has("github"),
        language: lang,
        ...(recordSaves !== undefined ? { recordSaves } : {}),
        ...(checkSaves !== undefined ? { checkSaves } : {}),
        ...(runsRaw !== undefined ? { runs: Number(runsRaw) } : {}),
        ...(maxPagesRaw !== undefined ? { maxPages: Number(maxPagesRaw) } : {}),
      }))
        ? 0
        : 1;
    }
    case "rename": {
      const { runRename } = await import("./commands/rename.ts");
      const [kind, from, to] = f.positional;
      if (!kind || from === undefined || to === undefined) {
        console.error(usageOf("rename"));
        return 2;
      }
      return (await runRename(dir, kind, from, to, { lang })) ? 0 : 1;
    }
    case "voice-lock": {
      const { runVoiceLock } = await import("./commands/voice-lock.ts");
      return (await runVoiceLock(dir, Number(str(f, "runs") ?? 8), { clearRerecord: f.flags.has("clear-rerecord") })) ? 0 : 1;
    }
    case "voice-script": {
      const { runVoiceScript } = await import("./commands/voice-script.ts");
      return (await runVoiceScript(dir, str(f, "out"), lang)) ? 0 : 1;
    }
    case "psd": {
      const { runPsd } = await import("./commands/psd.ts");
      const [file, who] = f.positional;
      if (!file || !who) throw new Error("PSD のファイルとキャラクターを指定してください（lim psd yui.psd ユイ）");
      const appearance = str(f, "appearance");
      const folder = str(f, "folder");
      return (await runPsd(dir, file, who, { ...(appearance ? { appearance } : {}), ...(folder ? { folder } : {}) })) ? 0 : 1;
    }
    case "profile": {
      const { runProfile } = await import("./commands/profile.ts");
      const pages = Number(str(f, "pages") ?? 30);
      const wait = Number(str(f, "wait") ?? 500);
      if (!Number.isInteger(pages) || pages < 1) throw new Error("--pages には 1 以上の整数を指定してください");
      if (!Number.isFinite(wait) || wait < 0) throw new Error("--wait には 0 以上のミリ秒を指定してください");
      const target = f.positional[0];
      const out = str(f, "out");
      return (await runProfile(dir, { pages, wait, choose: str(f, "choose")?.split(",").map(Number) ?? [], json: f.flags.has("json"), language: lang, ...(target ? { target } : {}), ...(out ? { out } : {}) })) ? 0 : 1;
    }
    case "stats": {
      const { runStats } = await import("./commands/stats.ts");
      const out = str(f, "out");
      return (await runStats(dir, { json: f.flags.has("json"), language: lang, ...(out ? { out } : {}) })) ? 0 : 1;
    }
    case "update-manifest": {
      const { parseApps, readNotesFile, runUpdateManifest } = await import("./commands/update-manifest.ts");
      const baseUrl = str(f, "base-url");
      if (!baseUrl) throw new Error("--base-url（配るファイルを置く場所の URL）を指定してください");
      const packs = str(f, "pack")?.split(",").map((x) => x.trim()).filter(Boolean);
      const apps = str(f, "app");
      const page = str(f, "page");
      const notes = str(f, "notes");
      const notesFile = str(f, "notes-file");
      const version = str(f, "version");
      const out = str(f, "out");
      return (await runUpdateManifest(dir, {
        baseUrl,
        ...(packs ? { packs } : {}),
        ...(apps ? { apps: parseApps(apps) } : {}),
        ...(page ? { page } : {}),
        ...(notesFile ? { notes: readNotesFile(notesFile) } : notes ? { notes } : {}),
        ...(version ? { version } : {}),
        ...(out ? { out } : {}),
        fresh: f.flags.has("fresh"),
        ...(str(f, "sign-key") ? { signKey: str(f, "sign-key")! } : {}),
        allowTest: f.flags.has("allow-test"),
      }))
        ? 0
        : 1;
    }
    case "update-key": {
      const { runUpdateKey } = await import("./commands/update-key.ts");
      const out = str(f, "out");
      return runUpdateKey(dir, { ...(out ? { out } : {}), force: f.flags.has("force") }) ? 0 : 1;
    }
    case "publish": {
      const { parseOsMap, runPublishSteam } = await import("./commands/publish-steam.ts");
      const { parseItchTargets, parseTargetMap, runPublishItch } = await import("./commands/publish-itch.ts");
      const where = f.positional[0];
      if (where === "itch") {
        const targets = f.positional[1];
        const builds = str(f, "build");
        const channels = str(f, "channel");
        return runPublishItch(dir, {
          ...(targets ? { targets: parseItchTargets(targets) } : {}),
          ...(str(f, "target") ? { target: str(f, "target")! } : {}),
          ...(builds ? { builds: parseTargetMap(builds, "--build") } : {}),
          ...(channels ? { channels: parseTargetMap(channels, "--channel") } : {}),
          ...(str(f, "userversion") ? { userversion: str(f, "userversion")! } : {}),
          allowTest: f.flags.has("allow-test"),
          dryRun: f.flags.has("dry-run"),
        })
          ? 0
          : 1;
      }
      if (where !== "steam") throw new Error("上げる先を指定してください（lim publish steam か lim publish itch。App Store と Google Play は lim build ios --archive、lim build android --aab）");
      const builds = str(f, "build");
      const depots = str(f, "depot");
      const appId = str(f, "app-id");
      if (appId !== undefined && !/^\d+$/.test(appId)) throw new Error("--app-id には数を指定してください");
      const depotIds = depots ? Object.fromEntries(Object.entries(parseOsMap(depots, "--depot")).map(([k, v]) => [k, Number(v)])) : undefined;
      if (depotIds && Object.values(depotIds).some((v) => !Number.isInteger(v) || v <= 0)) throw new Error("--depot のデポ ID は数で書きます");
      return runPublishSteam(dir, {
        ...(builds ? { builds: parseOsMap(builds, "--build") } : {}),
        ...(depotIds ? { depots: depotIds } : {}),
        ...(appId ? { appId: Number(appId) } : {}),
        ...(str(f, "desc") ? { desc: str(f, "desc")! } : {}),
        ...(str(f, "branch") ? { branch: str(f, "branch")! } : {}),
        ...(str(f, "login") ? { login: str(f, "login")! } : {}),
        preview: f.flags.has("preview"),
        allowTest: f.flags.has("allow-test"),
        dryRun: f.flags.has("dry-run"),
      })
        ? 0
        : 1;
    }
    case "patch": {
      const { runPatch } = await import("./commands/patch.ts");
      const base = str(f, "base");
      if (!base) throw new Error("--base（前に書き出したフォルダか zip）を指定してください");
      const id = str(f, "id");
      const out = str(f, "out");
      const variant = str(f, "variant");
      return (await runPatch(dir, { base, force: f.flags.has("force"), allowTest: f.flags.has("allow-test"), ...(id ? { id } : {}), ...(out ? { out } : {}), ...(variant ? { variant } : {}) })) ? 0 : 1;
    }
    case "pack": {
      const { runPack } = await import("./commands/pack.ts");
      const pack = f.positional[0];
      if (!pack) throw new Error("パックのフォルダを指定してください（lim pack packs/dlc1）");
      const encrypt = str(f, "encrypt");
      if (encrypt !== undefined && !["desktop", "browser", "off"].includes(encrypt)) throw new Error("--encrypt には desktop、browser、off のどれかを指定してください");
      return (await runPack(dir, pack, str(f, "out"), encrypt ? { encrypt: encrypt as "desktop" | "browser" | "off" } : {})) ? 0 : 1;
    }
    case "crash": {
      const { runCrash } = await import("./commands/crash.ts");
      const record = f.positional[0];
      if (!record) throw new Error("クラッシュレポートのファイル（JSON）を指定してください");
      const maps = str(f, "maps");
      // スタックフレームを 1 箇所も復元できなかった場合は 1 を返す（対応するソースマップが見つからない場合など）
      return (await runCrash(dir, record, { json: f.flags.has("json"), language: lang, ...(maps !== undefined ? { maps } : {}) })) ? 0 : 1;
    }
    case "clean": {
      const { runClean } = await import("./commands/clean.ts");
      const keep = str(f, "keep");
      if (keep !== undefined && !/^\d+$/.test(keep)) throw new Error("--keep には 0 以上の整数を指定してください");
      const targets = str(f, "target")?.split(",").map((x) => x.trim()).filter(Boolean);
      return runClean(dir, { ...(keep !== undefined ? { keep: Number(keep) } : {}), ...(targets ? { targets } : {}), dryRun: f.flags.has("dry-run") }) ? 0 : 1;
    }
    case "playtest": {
      const { runPlaytest } = await import("./commands/playtest.ts");
      const { playtestWatchFlags } = await import("./playtest-watch.ts");
      const num = (name: string, fallback: number, min: number) => {
        const v = Number(str(f, name) ?? fallback);
        if (!Number.isFinite(v) || v < min) throw new Error(`--${name} には ${min} 以上の数を指定してください`);
        return v;
      };
      const frames = str(f, "frames");
      const fps = num("fps", 30, 1);
      if (fps > 60 || !Number.isInteger(fps)) throw new Error("--fps には 1 から 60 の整数を指定してください");
      return (await runPlaytest(dir, {
        ...(frames ? { frames: { path: frames, fps } } : {}),
        ...(f.positional[0] ? { target: f.positional[0] } : {}),
        ...(str(f, "recording") ? { recording: str(f, "recording")! } : {}),
        build: f.flags.has("rebuild"),
        runs: Math.floor(num("runs", 1, 1)),
        choose: str(f, "choose")?.split(",").map(Number) ?? [],
        maxPages: Math.floor(num("max-pages", 5000, 1)),
        timeoutSeconds: num("timeout", 600, 1),
        stuckSeconds: num("stuck", 20, 1),
        json: f.flags.has("json"),
        language: lang,
        watch: playtestWatchFlags(f),
      }))
        ? 0
        : 1;
    }
    case "size": {
      const { runSize } = await import("./commands/size.ts");
      const top = Number(str(f, "top") ?? 20);
      if (!Number.isInteger(top) || top < 1) throw new Error("--top には 1 以上の整数を指定してください");
      return runSize(dir, { top, json: f.flags.has("json"), ...(f.positional[0] ? { target: f.positional[0] } : {}) }) ? 0 : 1;
    }
    case "unused": {
      const { runUnused } = await import("./commands/unused.ts");
      return (await runUnused(dir, { all: f.flags.has("all"), json: f.flags.has("json") })) ? 0 : 1;
    }
    case "regress": {
      const { runRegress } = await import("./commands/regress.ts");
      const only = str(f, "only");
      const out = str(f, "dir");
      return (await runRegress(dir, { update: f.flags.has("update"), threshold: Number(str(f, "threshold") ?? 0.05), pages: Number(str(f, "pages") ?? 1), ...(only ? { only } : {}), ...(out ? { dir: out } : {}) })) ? 0 : 1;
    }
    case "overflow": {
      const { parseOverflowLanguages, runOverflow } = await import("./commands/overflow.ts");
      const pagesText = str(f, "pages");
      const pages = pagesText === undefined ? undefined : Number(pagesText);
      if (pages !== undefined && (!Number.isInteger(pages) || pages < 1)) throw new Error("--pages には 1 以上の整数を指定してください");
      const only = str(f, "only");
      const languages = parseOverflowLanguages(str(f, "language"));
      return (await runOverflow(dir, {
        ...(languages ? { languages } : {}),
        ...(pages !== undefined ? { pages } : {}),
        ...(only ? { only } : {}),
        json: f.flags.has("json"),
        github: f.flags.has("github"),
        lang,
      }))
        ? 0
        : 1;
    }
    case "script-export": {
      const { runScriptExport } = await import("./commands/proofread.ts");
      const format = str(f, "format");
      const out = str(f, "out");
      return (await runScriptExport(dir, { ...(format ? { format } : {}), ...(out ? { out } : {}), lines: f.flags.has("lines"), ...(lang === "en" ? { language: "en" as const } : {}) })) ? 0 : 1;
    }
    case "prose": {
      const { runProseApply, runProseExtract } = await import("./commands/proofread.ts");
      const [action, ...files] = f.positional;
      if (action === "extract") {
        const out = str(f, "out");
        const ruby = str(f, "ruby");
        return (await runProseExtract(dir, files, { ...(out ? { out } : {}), ...(ruby ? { ruby } : {}), ...(lang === "en" ? { language: "en" as const } : {}) })) ? 0 : 1;
      }
      if (action === "apply") return (await runProseApply(dir, files[0] ?? "", { check: f.flags.has("check") })) ? 0 : 1;
      throw new Error("lim prose extract か lim prose apply と書きます");
    }
    case "screens": {
      const { runScreens } = await import("./commands/screens.ts");
      const [action, screen] = f.positional;
      const parts = str(f, "part")?.split(",").map((x) => x.trim()).filter(Boolean);
      return runScreens(dir, action, screen, { ...(parts ? { parts } : {}), force: f.flags.has("force"), js: f.flags.has("js"), json: f.flags.has("json") }) ? 0 : 1;
    }
    case "fmt": {
      const { runFmt } = await import("./commands/fmt.ts");
      return (await runFmt(dir, f.flags.has("check"), str(f, "indent"))) ? 0 : 1;
    }
    case "migrate": {
      const { runMigrate } = await import("./commands/migrate.ts");
      // --check はファイルを書き換えずマイグレーション対象があれば 1 を返す。--keep-behavior は値省略時に全互換項目を有効化する
      const keep = f.flags.get("keep-behavior");
      const keepBehavior = keep === undefined ? undefined : keep === true ? true : keep.split(",").map((x) => x.trim()).filter(Boolean);
      return (await runMigrate(dir, { check: f.flags.has("check"), json: f.flags.has("json"), language: lang, ...(keepBehavior !== undefined ? { keepBehavior } : {}) })) ? 0 : 1;
    }
    case "context": {
      // AI がシナリオの特定箇所を編集するための周辺コンテキスト（現在のシーン、到達ルートと変数状態、登場話者）を出力する
      const { runContext } = await import("./commands/context.ts");
      const before = str(f, "before");
      const after = str(f, "after");
      return (await runContext(dir, f.positional[0], { json: f.flags.has("json"), ...(before ? { before: Number(before) } : {}), ...(after ? { after: Number(after) } : {}) })) ? 0 : 1;
    }
    case "gate": {
      // AI の作業コピーを反映する前の品質ゲート（Studio が作業コピー上で実行し JSON で結果を受け取る）。--added は「ファイル:行,行」を `;` 区切りで渡す
      const { runGate } = await import("./gate.ts");
      const changed = new Map<string, number[]>();
      for (const part of (str(f, "added") ?? "").split(";").filter(Boolean)) {
        const at = part.lastIndexOf(":");
        if (at > 0) changed.set(part.slice(0, at), part.slice(at + 1).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0));
      }
      const before = str(f, "before");
      const r = await runGate(dir, { changed, ...(before ? { before } : {}) });
      console.log(JSON.stringify(r));
      return r.ok ? 0 : 1;
    }
    case "coverage": {
      const { runCoverage } = await import("./commands/coverage.ts");
      const { DEFAULT_COVERAGE_RUNS } = await import("@liminalia/runtime");
      const minLines = str(f, "min-lines");
      if (minLines !== undefined && !(Number(minLines) >= 0 && Number(minLines) <= 100)) throw new Error("--min-lines には 0 から 100 の割合（%）を指定してください");
      return (await runCoverage(dir, Number(str(f, "runs") ?? DEFAULT_COVERAGE_RUNS), Number(str(f, "seeds") ?? 1), Number(str(f, "route-runs") ?? 8), {
        json: f.flags.has("json"),
        github: f.flags.has("github"),
        requireEndings: f.flags.has("require-endings"),
        ...(minLines !== undefined ? { minLines: Number(minLines) } : {}),
      }))
        ? 0
        : 1;
    }
    case "dev": {
      const { runDev } = await import("./commands/dev.ts");
      await runDev(dir, Number(str(f, "port") ?? process.env.PORT ?? 5180));
      return -1; // 開発サーバーは停止シグナルを受けるまで待機し続ける
    }
    case "studio": {
      const { runStudio } = await import("./commands/studio.ts");
      await runStudio(dir, Number(str(f, "port") ?? process.env.PORT ?? 5180));
      return -1;
    }
    case "shot": {
      const { playtestWatchFlags } = await import("./playtest-watch.ts");
      const { runShot } = await import("./commands/shot.ts");
      const { runListScreens, runShotScreen } = await import("./commands/shot-screen.ts");
      const { VIDEO_DEFAULTS } = await import("./commands/shot-video.ts");
      const { parseChoose } = await import("./commands/trace.ts");
      // 標準 UI 画面をサンプルデータで撮影するモード（--screen）および画面一覧出力（--screens）: shot-screen.ts
      const screen = str(f, "screen");
      const portrait = f.flags.has("portrait");
      const landscape = f.flags.has("landscape");
      if (f.flags.has("screens")) return runListScreens(dir, { json: f.flags.has("json"), lang }) ? 0 : 1;
      if (screen !== undefined) {
        if (f.positional.length > 0 || f.flags.has("title") || f.flags.has("video") || f.flags.has("skip")) throw new Error("--screen には開始位置、--title、--video、--skip を付けません（標準の画面を作り物の中身で撮ります）");
        if (portrait && landscape) throw new Error("--portrait と --landscape は一緒に使えません");
        const state = str(f, "state") ?? "filled";
        const theme = str(f, "theme");
        const language = str(f, "lang");
        const evalJs = str(f, "eval");
        return (await runShotScreen(dir, {
          ...(evalJs ? { evalJs } : {}),
          screen,
          state: state as ScreenSampleState,
          ...(portrait ? { orientation: "portrait" as const } : landscape ? { orientation: "landscape" as const } : {}),
          ...(language !== undefined ? { language } : {}),
          ...(theme !== undefined ? { theme } : {}),
          out: str(f, "out") ?? `screen-${screen}.png`,
          json: f.flags.has("json"),
          lang,
        }))
          ? 0
          : 1;
      }
      if (f.flags.has("state") || portrait || landscape || f.flags.has("theme")) throw new Error("--state、--portrait、--landscape、--theme は --screen と一緒に使います");
      const title = f.flags.has("title");
      const target = f.positional[0];
      if (!title && !target) throw new Error("開始位置か --title を指定してください");
      const evalJs = str(f, "eval");
      const language = str(f, "lang");
      const video = f.flags.get("video");
      if (video !== undefined && title) throw new Error("--video はタイトル画面では使えません（開始位置を指定します）");
      const split = str(f, "split");
      const until = str(f, "until");
      const redoText = str(f, "redo");
      if (video === undefined && (split !== undefined || until !== undefined || f.flags.has("resume") || f.flags.has("auto") || redoText !== undefined)) throw new Error("--split、--until、--resume、--redo、--auto は --video と一緒に使います");
      const redo = redoText === undefined ? undefined : Number(redoText);
      if (redo !== undefined && !(Number.isInteger(redo) && redo >= 1)) throw new Error("--redo には録り直す区切りの番号（001 や 2）を指定してください");
      if (split !== undefined && split !== "file" && split !== "chapter") throw new Error("--split には file（ファイルごと）か chapter（章ごと）を指定してください");
      // --split または --until 指定時はデフォルトで末尾（all）まで録画する
      const pagesText = str(f, "pages") ?? (split !== undefined || until !== undefined ? "all" : String(VIDEO_DEFAULTS.pages));
      const pages = pagesText === "all" ? Infinity : Number(pagesText);
      const read = Number(str(f, "read") ?? VIDEO_DEFAULTS.readMs);
      const stuck = Number(str(f, "stuck") ?? VIDEO_DEFAULTS.stuckSeconds);
      if (video !== undefined && pages !== Infinity && (!Number.isInteger(pages) || pages < 1)) throw new Error("--pages には 1 以上の整数か all を指定してください");
      if (video !== undefined && (!Number.isFinite(read) || read < 0)) throw new Error("--read には 0 以上のミリ秒を指定してください");
      if (video !== undefined && (!Number.isFinite(stuck) || stuck <= 0)) throw new Error("--stuck には 0 より大きい秒数を指定してください");
      const avoid = playtestWatchFlags(f);
      return (await runShot(dir, {
        target: target ?? "",
        skip: Number(str(f, "skip") ?? 1),
        out: str(f, "out") ?? (title ? "title.png" : "shot.png"),
        waitMs: Number(str(f, "wait") ?? 0),
        settle: f.flags.has("settle"),
        ...(evalJs ? { evalJs } : {}),
        title,
        intro: f.flags.has("intro"),
        ...(language !== undefined ? { language } : {}),
        // --video の値省略時は video.mp4（--split 指定時は video ディレクトリ）に出力する
        ...(video !== undefined
          ? {
              video: {
                out: video === true ? (split !== undefined ? "video" : "video.mp4") : video,
                pages,
                readMs: read,
                auto: f.flags.has("auto"),
                choose: parseChoose(str(f, "choose")),
                split: split ?? "none",
                ...(until !== undefined ? { until } : {}),
                resume: f.flags.has("resume"),
                ...(redo !== undefined ? { redo } : {}),
                stuckSeconds: stuck,
                audio: !f.flags.has("no-audio"),
                showLine: f.flags.has("line"),
                avoidChoices: avoid.avoidChoices ?? [],
                avoidEndings: avoid.avoidEndings ?? [],
              },
            }
          : {}),
      }))
        ? 0
        : 1;
    }
    case "build": {
      const { runBuild } = await import("./commands/build.ts");
      const what = (f.positional[0] ?? "browser").toLowerCase();
      const aliases: Record<string, BuildTarget> = { browser: "browser", web: "browser", mac: "mac", macos: "mac", darwin: "mac", windows: "windows", win: "windows", linux: "linux", android: "android", ios: "ios", iphone: "ios" };
      // all は browser / mac / windows / linux の一括ビルド。「mac,windows」のようなカンマ区切り指定も可
      const targets: BuildTarget[] | null = what === "all" ? ["browser", "mac", "windows", "linux"] : what.split(",").every((w) => aliases[w]) ? [...new Set(what.split(",").map((w) => aliases[w]!))] : null;
      if (!targets) throw new Error(`書き出し先 ${what} はありません（browser / mac / windows / linux / android / ios / all。「,」で区切って複数指定できます）`);
      const seed = str(f, "seed");
      const seedTitle = str(f, "seed-title");
      const seedId = str(f, "seed-id");
      const ok = await runBuild(dir, {
        targets: [...targets],
        import: !f.flags.has("no-import"),
        verify: !f.flags.has("no-verify"),
        ...(str(f, "steam") ? { steam: str(f, "steam")! } : {}),
        ...(str(f, "variant") ? { variant: str(f, "variant")! } : {}),
        // テストプレイ中に現在の場面へフィードバックを送信する UI を有効化する（liminalia.json の build.feedback）
        ...(f.flags.has("feedback") ? { feedback: true } : {}),
        // 参照されている素材のみ同梱する（liminalia.json の build.onlyUsed と同等）
        ...(f.flags.has("only-used") ? { onlyUsed: true } : {}),
        ...(f.flags.has("device") ? { device: str(f, "device") ?? (true as const) } : {}),
        ...(f.flags.has("aab") ? { aab: true } : {}),
        ...(f.flags.has("archive") || f.flags.has("upload") ? { iosArchive: { method: iosExportMethod(str(f, "export")), upload: f.flags.has("upload") } } : {}),
        // パッケージ形式: --zip は macOS 版とブラウザ版の zip、--dmg は macOS 版の dmg を生成する（未指定時は liminalia.json の build.mac / build.browser に従う）
        ...(f.flags.has("zip") || f.flags.has("dmg") ? { packaging: { ...(f.flags.has("zip") ? { macZip: true, browserZip: true } : {}), ...(f.flags.has("dmg") ? { macDmg: true } : {}) } } : {}),
        ...(seed
          ? {
              seed: {
                target: seed,
                slot: Number(str(f, "seed-slot") ?? 0),
                mode: str(f, "seed-mode") === "fresh" ? ("fresh" as const) : ("successful_route" as const),
                overwrite: f.flags.has("seed-overwrite"),
                ...(seedTitle ? { title: seedTitle } : {}),
                ...(seedId ? { id: seedId } : {}),
              },
            }
          : {}),
      });
      return ok ? 0 : 1;
    }
    default:
      console.error(`lim: ${command} というコマンドはありません`);
      console.log(USAGE);
      return 2;
  }
}

/** --export オプションの値を検証して返す（app-store / ad-hoc / development、省略時は app-store）。 */
function iosExportMethod(v: string | undefined): IosExportMethod {
  if (v === undefined) return "app-store";
  if (v === "app-store" || v === "ad-hoc" || v === "development") return v;
  throw new Error(`--export には app-store、ad-hoc、development のどれかを指定してください: ${v}`);
}

try {
  const code = await main(process.argv.slice(2));
  // 大量の標準出力（--json 等）をパイプへ書き出した直後に process.exit すると末尾が欠落するため、フラッシュ完了を待ってから終了する
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  if (code >= 0) process.exit(code);
} catch (e) {
  console.error(`lim: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
