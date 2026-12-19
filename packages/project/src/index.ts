import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { assetNameResolver, LFS_HEAD_BYTES, configValueProblems, VARIABLE_KEY, encodingDiagnostic, jsonSyntaxError, readConfigJson, lineColumn, jsonLines, type Diagnostic, buildFlow, buildStoryMap, CORE_COMMANDS, scriptExportHtml, scriptExportLines, scriptExportText, createRegistry, expandExtra, extraWithChapters, parse, shownImages, toCsv, voiceScriptRows, type ChapterInfo, type CommandDefaults, type ExtraConfig, type Flow, type ItemsConfig, type PackManifest, type Script, type TargetHook, type UiConfig, type VariantDictionary, type VoiceLock, type VoiceScriptRow, type PunctuationConfig, type SoundCheckConfig } from "@liminalia/lang";
import { UI_THEMES, type UiThemePreset, type UiThemeValues } from "@liminalia/lang";
import { checkPluginManifest, combinePlugins, engineMismatches, PLUGIN_API_VERSION, type CommandPlugin } from "@liminalia/plugin-host";
import { listPackSources, listScenarioFiles, packScenarioPlace, readScenarioFile } from "./scenario-files.ts";
import { containedPath, within } from "./contained-path.ts";
import { outerLimit, realFilesUnder } from "./store-dir.ts";
import { RESTRICTED_PLUGIN_MESSAGE, restrictedFromEnv } from "./trust.ts";
import { stdWebFeaturesOf } from "./std-features.ts";
export {
  enabledFeaturesFromPlugins,
  isStdCommandEnabled,
  OPTIONAL_CLI_COMMANDS,
  OPTIONAL_STD_COMMANDS,
  OPTIONAL_STUDIO_VIEWS,
  RETIRED_BUILTIN_PLUGINS,
} from "./optional-features.ts";

export { ASSET_TEXT_SOURCES, assetAlwaysUsed, assetNameKey, assetTextFiles, assetTextFilesIn, assetTextUses, assetTextWhere, readAssetTextFiles, type AssetTextPlaces, type AssetTextSource, type AssetTextUse } from "./asset-uses.ts";
export { exportFileNames, fileNameProblems, hostPlatform, MAX_FILE_NAME, suggestFileName, type FilePlatform, type NamedFile, type NameProblem, type NameTarget } from "./file-names.ts";
export { LOCAL_VARIANTS_FILE, projectTextReport, variantDictionary, type ProjectTextReport } from "./text-stats.ts";
export { PROJECT_FILE_KINDS, type ProjectFileKind } from "./project-files.ts";
export { chooseProjectId, PROJECT_ID_MAX, PROJECT_ID_PATTERN, projectIdFromName, unsafeProjectId, type ProjectIdGuess } from "./project-id.ts";
import { unsafeProjectId } from "./project-id.ts";
export { assertProjectScenariosUtf8, assertScenariosUtf8, listPackScenarioFiles, listPackSources, listScenarioFiles, listScenarioTestFiles, loadScenarioSource, notUtf8Scenarios, PACKS_FOLDER, projectTestFiles, packScenarioPlace, readScenarioFile, SCENARIO_TESTS_FOLDER, ScenarioEncodingError, scenarioFileEncoding, type PackScenarioFile, type PackSource, type ScenarioFile, type ScenarioSource } from "./scenario-files.ts";
export { projectCode, projectCodeLine, RESTRICTED_PLUGIN_MESSAGE, restrictedFromEnv, type ProjectCode } from "./trust.ts";
export { stdWebFeaturesOf, type StdWebUsage } from "./std-features.ts";

/**
 * プロジェクト設定ファイル（liminalia.json）。プロジェクトルートの直下に配置する。
 *
 * {
 *   "id": "my_game", "title": "My Game", "version": "1.0.0", "author": "Me",
 *   "screen": { "width": 1280, "height": 720 },
 *   "entry": "start",                 // 「はじめから」の開始位置（ファイル[#ラベル]）
 *   "titleScreen": true,              // タイトル画面を表示するか
 *   "paths": { "scenario": "scenario", "assets": "assets", "data": "data", "cast": "cast.json", "lang": "lang", "voiceLock": "voice-lock.json" },
 *   "languages": ["ja", "en"],        // 対応言語。先頭が原文言語、他は lang/<言語>.json の翻訳を使用
 *   "variables": { "game.trust": 0 }, // 変数の初期値（game. / system.）
 *   "ui": { "text": { "size": 28 }, "message": { "height": 180 } },  // UI と操作の設定（@liminalia/lang の UiConfig）
 *   "plugins": ["./plugins/my-plugin"],
 *   "import": { "tyrano": { "source": "../my_tyrano_project", "profile": "./plugins/my-plugin" } },
 *   "build": { "bundleId": "com.example.mygame", "icon": "icon.png", "winIcon": "icon.ico",
 *              "asar": true, "resizable": true, "exclude": ["drafts/"], "forbid": ["unreleased/"] }
 * }
 */
/** 変数の初期値に指定できる JSON 値。 */
export type VariableInitial = string | number | boolean | null | VariableInitial[] | { [key: string]: VariableInitial };

export interface ProjectConfig {
  id: string;
  title: string;
  version?: string;
  /**
   * シナリオ（.lim）のフォーマットバージョン（@liminalia/lang の SCRIPT_FORMAT）。lim new と lim migrate が記録する。省略時はバージョン未指定のシナリオとして扱う。
   * エンジンの対応バージョンより新しい場合は lim check が診断を返す。
   */
  format?: number;
  /**
   * 対応エンジンバージョンの宣言。liminalia にはエンジン API バージョン（@liminalia/sdk の PLUGIN_API_VERSION）の範囲を指定する（">=2"、"^2"、"2 - 3" など、
   * プラグインの package.json やテーマの theme.json と同じ形式）。不一致の場合は lim check や lim new --template が診断を返す。
   */
  engines?: { liminalia?: string };
  author?: string;
  /** プロジェクトの短い説明（ブラウザ版の <meta name="description"> と Linux 版 .desktop の Comment に使用）。 */
  description?: string;
  screen?: { width: number; height: number };
  entry: string;
  titleScreen?: boolean;
  paths?: Partial<Record<"scenario" | "assets" | "data" | "cast" | "lang" | "voiceLock" | "out", string>>;
  /**
   * プレイ可能な言語一覧。先頭が原文言語で、他言語の翻訳は paths.lang の <言語>.json に配置する。原文言語のみでも指定可能（["en"] ならシステム UI を英語表示）。
   * 省略時は日本語の原文のみ。
   */
  languages?: string[];
  plugins?: string[];
  /**
   * 旧バージョンの機能構成指定（後方互換のため受理のみ。現在はすべての標準コマンドと制作ツールが本体で有効）。
   */
  featureProfile?: "minimal" | "full";
  /**
   * 変数の初期値（"game.名前" または "system.名前" → 値）。game 変数は「はじめから」のたびにこの値で初期化され、
   * system 変数は未設定時にこの値になる（ロードしたセーブデータに存在しない game 変数もこの値で補完する）。
   */
  variables?: Record<string, VariableInitial>;
  /** ゲームの UI と操作の設定（@liminalia/lang の UiConfig）。 */
  ui?: UiConfig;
  /** おまけ画面（CG、回想、音楽、実績）の設定（@liminalia/lang の ExtraConfig）。 */
  extra?: ExtraConfig;
  /** 章の定義（番号、タイトル、英語タイトル、対象シナリオファイル。@liminalia/lang の ChapterInfo）。 */
  chapters?: ChapterInfo[];
  /**
   * プロジェクト単位のコマンド既定値（コマンド名 → パラメータ名 → .lim 形式の値。@liminalia/lang の CommandDefaults）。
   * シナリオで省略されたパラメータに適用する（例: "chara": { "time": "400ms" } なら time 未指定の @chara は 400ms）。
   */
  commandDefaults?: CommandDefaults;
  /**
   * インポート設定。tyrano は TyranoScript 用（lim import）。ink と yarn の commands は Ink のタグや Yarn Spinner のコマンド名から
   * .lim 行テンプレートへの対応表（lim import-ink / lim import-yarn 用。組み込みの対応表を上書きし、null は出力をスキップする）。
   */
  import?: {
    tyrano?: { source: string; profile?: string };
    ink?: { commands?: Record<string, string | null> };
    yarn?: { commands?: Record<string, string | null> };
  };
  /**
   * セーブデータの設定。location はデスクトップ版の保存先（"user": OS 標準ディレクトリ / "portable": 実行ファイル横の savedata フォルダで、
   * 書き込み不可なら標準ディレクトリへフォールバック。省略時は Windows / Linux が "portable"、macOS が "user"）。protect はセーブ・設定を難読化して保存し、改ざんデータを拒否する。
   * carryFrom はセーブ引き継ぎ元プロジェクト（体験版など）の ID → 表示タイトル。初回起動時に該当セーブが見つかれば確認ダイアログを出し、設定画面の「セーブを読み込む」からもエクスポートファイルを取り込める。
   */
  saves?: {
    location?: "user" | "portable";
    protect?: boolean;
    carryFrom?: Record<string, string>;
    /** 旧バージョンから新バージョンへゲーム変数や分割・改名されたシーンを移行する設定。from が空文字列ならバージョン未記録のセーブを対象とする。 */
    migrations?: { from: string; to: string; rename?: Record<string, string>; defaults?: Record<string, unknown>; scenes?: Record<string, string> }[];
  };
  /**
   * 廃止済み。旧プロジェクトの移行診断用に残している。
   */
  afterLoad?: string;
  /** アイテム定義（ID → 表示名、画像、説明）。@item-add で付与し、式の item("名前") で所持数を参照する。 */
  items?: ItemsConfig;
  /**
   * ボイス収録用の台本設定（lim voice-script と Studio のボイス画面）。notes は演技メモとして扱う行（既定は台詞直前の //! 行のみ、
   * "comments" は従来どおり直前の全 // 行）。
   */
  voiceScript?: { notes?: "marked" | "comments" };
  /** 廃止済み。旧プロジェクトの設定読み込み互換のために残している。 */
  allowScript?: boolean;
  /**
   * 文字数・表記ゆれ集計の設定（lim stats と Studio のチェック画面）。variants は表記ゆれ辞書（@liminalia/lang の VariantDictionary。
   * add で候補を追加、ignore で候補を除外、off でカテゴリを無効化）。ローカル専用の辞書は .liminalia/variants.json に同形式で記述できる。
   */
  stats?: { variants?: VariantDictionary };
  /**
   * 構文チェック設定。punctuation は約物チェック（@liminalia/lang の punctuation.ts。括弧の閉じ忘れ、句読点の重複、！？直後の空白、
   * 三点リーダーやダッシュの個数）。false で全無効化、{ "off": ["single-ellipsis"] } で指定項目のみ無効化する。
   * rules はプロジェクト固有の演出ルール（@liminalia/lang の ProjectRule。docs/design/format.md の「演出の決まり」参照）。
   */
  check?: {
    punctuation?: PunctuationConfig;
    rules?: unknown[];
    /**
     * 診断コードごとの重要度（"error"、"warning"、"info"、"off"。off は非表示）。変更できるのは warning と info のみ（@liminalia/lang の suppress.ts）。
     * 特定の 1 行だけ抑制する場合は直前に // lim-ignore <診断コード> を記述する。
     */
    severity?: Record<string, "error" | "warning" | "info" | "off">;
    /**
     * 変数チェック設定。"declared" の場合は variables で宣言された変数のみを許可し、未宣言の game. / system. 変数の読み書きを警告する
     * （undeclared-variable）。省略時は、代入箇所がなく参照のみの変数のうち既存の変数名と綴りが近いものを警告する（unset-variable）。
     */
    variables?: "declared";
    /**
     * 音声抜けチェック設定（@liminalia/lang の SoundCheckConfig。docs/design/format.md の「音の抜け」参照）。silence は無音区間として警告する本文行数
     * （既定 30）、quiet は意図的に無音とするシーン、carry はファイルをまたいで継続再生を許可するループ SE、off は無効化する診断コード。false で全無効化。
     */
    sound?: false | SoundCheckConfig;
    /**
     * 未使用でも通知しない話者一覧（cast.json の speakers 名。今後の章で登場予定のキャラクターなど）。指定した話者に対する
     * unused-speaker 診断を抑制する。
     */
    unusedSpeakers?: string[];
  };
  /** シーン（`ファイル` または `ファイル#ラベル`）ごとのメタデータ（視点人物 pov、作中日付 date、場所 place、独自項目など）。演出ルールの検証で参照する。 */
  scenes?: Record<string, Record<string, unknown>>;
  /**
   * 自動テストプレイ（lim playtest）・録画時の選択肢フィルタ、および AI テストプレイ設定。avoidChoices は指定文字列を含む選択肢、avoidEndings は指定種別
   * （終了コマンドの ending= の値、または種別名でなければエンディング title= の部分一致）にしか到達しない選択肢を、他の選択肢がある限り回避する。
   * lim playtest の --avoid-choice / --avoid-ending に追加して適用される。screenExclude は AI テストプレイの画面共有でスクリーンショットを送信しない箇所（ファイル、ファイル#ラベル、#ラベル）。
   */
  playtest?: { avoidChoices?: string[]; avoidEndings?: string[]; screenExclude?: string[] };
  /**
   * プロジェクト独自のエンディング種別（種別 ID → 表示ラベル。例: `{ "secret": "SECRET END" }`）。組み込み種別（bad、normal、good、true、other）を指定すると
   * 表示ラベルを上書きできる。ラベル文字列は設定テキストとして翻訳対象になる（@liminalia/lang の endings.ts）。
   */
  endingKinds?: Record<string, string>;
  /**
   * 立ち絵の自動配置（commandDefaults.chara の auto-layout）のレイアウト設定。positions は人数ごとの立ち位置リスト（人数 → 左からの位置名、または
   * 画面幅に対する割合 "30%"。未指定の人数は既定配置）。enter は新規登場キャラの挿入位置（end: 右端、start: 左端、middle: 中央。既定 end）。
   * exit は退場時の挙動（reflow: 残ったキャラを再配置、keep: 位置を空けたまま維持し次の登場キャラをそこへ配置。既定 reflow）。
   * remember は全員が退場するまで並び順を記憶し、再登場時に元の位置へ戻すか（既定 true）。キャラごとの定位置は cast.json の side で指定する。
   * byCount は名前で明示された立ち位置の人数別読み替え（人数 → 指定位置名 → 実際の配置名。表示人数が一致するときのみ適用し、x= 指定や自動配置キャラは対象外）。
   */
  autoLayout?: { positions?: Record<string, string[]>; enter?: "end" | "start" | "middle"; exit?: "reflow" | "keep"; remember?: boolean; byCount?: Record<string, Record<string, string>> };
  /**
   * コード整形（lim fmt と Studio の「整える」）の設定（フォーマットバージョンの format とは別）。indent はブロック 1 段あたりのインデント（空白数または "tab"、省略時は変更しない）。
   * expressions が false の場合は式内の演算子前後の空白を整形しない（旧 lim fmt 互換）。
   */
  fmt?: { indent?: number | "tab"; expressions?: boolean };
  build?: {
    bundleId?: string;
    icon?: string;
    /**
     * モバイル版アプリアイコンの背景色（"#rrggbb"）。iOS では正方形化時の余白と透過部分の塗りつぶし、Android ではアダプティブアイコンの背景レイヤーに使用する。
     * 省略時はアイコン端の色（透過なら白）を使用する。
     */
    iconBackground?: string;
    winIcon?: string;
    /**
     * ビルド出力のベースファイル名（拡張子なし。Windows の実行ファイル、macOS の .app、出力ディレクトリや ZIP 名などに使用）。
     * 省略時はタイトル（Linux の実行ファイルのみプロジェクト ID）。対象 OS で使用できない文字が含まれる場合はビルドを中断する（file-names.ts）。
     */
    executableName?: string;
    /**
     * ビルド後の起動検証で、タイトル画面表示からスクリーンショット撮影まで待機するミリ秒数（既定 2500）。ゲーム側が host.holdShot() で
     * 撮影を保留している場合は、解除されてから待機時間を計測する（白フェード明けのタイトル演出など）。
     */
    verifyWait?: number;
    asar?: boolean;
    /**
     * ビルドバリアント定義（lim build --variant <名前>。全年齢版など）。forbid は混入時にビルドを中断するアセット、exclude は除外するアセットを追加指定する。
     * contentFilter が true の場合は表現フィルタを有効に固定する（ui.contentFilter）。シナリオからは system.variant でバリアント名を参照できる。
     */
    variants?: Record<string, { forbid?: string[]; exclude?: string[]; contentFilter?: boolean; feedback?: boolean }>;
    /** クラッシュレポートをプレイヤーの確認後に送信するエンドポイント（JSON を受け取る POST URL）。未指定時は送信しない（デスクトップ版は logs/ に保存）。 */
    crashReport?: { url: string };
    /**
     * エンジンおよびプラグインバンドルのソースマップ出力設定。未指定時は生成しない。"separate" は配布物に含めず
     * <out>/sourcemaps/<ID>-<日時>/ に別保存する（クラッシュレポートのスタックトレース復元用）。"include" はビルド成果物に同梱する
     * （プレイヤーが開発者ツールで元ソースを参照可能になる）。
     */
    sourcemap?: "separate" | "include";
    /**
     * プレイ統計（任意。選択された選択肢と離脱箇所）の送信先エンドポイント（JSON を受け取る POST URL）。未指定時は送信しない。
     * 指定時も初回起動時にプレイヤーへ確認ダイアログを出し、同意された場合のみ送信する（設定画面から変更可能。docs/distribution.md 参照）。
     */
    analytics?: { url: string };
    /**
     * テストビルド用フィードバック機能（テスターや発注者がプレイ中に該当箇所へコメントを残す機能）。テストビルド（lim build --feedback、
     * デスクトップ版 Studio のテスト版ビルド、build.variants で feedback: true のバリアント）にのみ同梱され、通常ビルドには含まれない。
     * url 指定時は JSON を POST 送信し、未指定時はプレイヤーがファイルに保存して共有する。Studio のコメント画面でインポートできる。
     */
    feedback?: { url?: string };
    /**
     * ブラウザ版・デスクトップ版の index.html に設定する Content Security Policy（@liminalia/cli の csp.ts）。既定は同一オリジンのみ許可。
     * ディレクティブごとに許可先を追加する（例: { "connect-src": ["https://api.example.com"], "frame-src": ["https://www.youtube.com"] }）か、false で該当ディレクティブを除外する。
     * 全体に false を指定すると CSP を出力しない。
     */
    csp?: false | Record<string, string[] | false>;
    /**
     * デスクトップ版のアセットとシナリオを暗号化して格納する（実行時に復号し、直接のファイル抽出を抑止する）。
     * lim pack および lim update-manifest のパックも同一の暗号キーで暗号化する。ブラウザ版は build.browser.encrypt で設定する。
     */
    encrypt?: boolean;
    /**
     * フォントを使用文字だけにサブセット化してビルドサイズを削減する設定。files はアセットディレクトリからの相対パス（例: "others/fonts/a.otf"）、
     * text は追加で残す文字（プラグインから動的に描画する文字など）。
     */
    subsetFonts?: { files: string[]; text?: string };
    resizable?: boolean;
    /** ビルド成果物から除外するアセット（アセットディレクトリからの相対パスに対する部分一致文字列）。 */
    exclude?: string[];
    /**
     * 使用中のアセットのみをビルド成果物に含めるか（lim build --only-used と同等。既定 false）。lim unused で検出される未使用アセット
     * （シナリオ、データ、設定、プラグイン、カスタム CSS、画面テンプレート、パック、翻訳のいずれからも参照されないファイル）を除外する。voice/ とテーマアセットは除外しない。
     * アセット指定に式（"bg_" + n など）が使われているフォルダも除外しない。プラグインコード内で動的に文字列結合されるパスは追跡できない。
     */
    onlyUsed?: boolean;
    /** ビルド成果物への混入を禁止するアセット。検出された場合はビルドを中断し、未公開アセットの混入を防ぐ。 */
    forbid?: string[];
    /**
     * 日時付きビルド出力（<out>/mac/<名前>_<日時>/ など）を、ビルドごとに名前単位で新しい方から残す件数
     * （0 以上の整数。環境変数 LIMINALIA_KEEP が優先）。省略時は 3 件保持し、0 なら自動削除しない。lim clean の既定保持数にも使われる。
     */
    keep?: number;
    /**
     * 分離出力したソースマップ（sourcemap: "separate" 時の <out>/sourcemaps/<名前>-<日時>/）を、ビルドごとに名前単位で新しい方から
     * 残す件数（0 以上の整数）。省略時は keep（および LIMINALIA_KEEP）と同数、0 なら削除しない。配布済みバージョンのクラッシュ解析用に多く保持したい場合に指定する。
     */
    keepSourcemaps?: number;
    /**
     * モバイル版のビルド番号（1 以上の整数。ストア提出ごとに加算する。環境変数 LIMINALIA_BUILD_NUMBER が優先）。省略時は version から算出する
     * （例: 1.2.3 → 10203。マイナーまたはパッチが 100 以上の場合は他バージョンと衝突するためビルドを中断する）。
     */
    buildNumber?: number;
    /**
     * Android ビルド時に Google Play 向けの Android App Bundle（.aab）も APK と並べて出力するか（bundletool が必要）。
     * lim build android --aab でも指定可能（環境変数 LIMINALIA_AAB が優先）。
     */
    androidAab?: boolean;
    /**
     * Android ビルド設定。keystore、alias、storePasswordEnv、keyPasswordEnv は署名設定（省略時はデバッグ用キーを使用。パスワードは環境変数名で指定し、AAB も同じアップロードキーで署名）。
     * targetSdk は targetSdkVersion（既定は Google Play の現行要件下限。該当バージョンの SDK Platform が必要で、下限未満だと --aab ビルドを中断する）。
     */
    android?: { keystore?: string; alias?: string; storePasswordEnv?: string; keyPasswordEnv?: string; targetSdk?: number };
    /**
     * iOS ビルド設定。team は署名用の Apple Developer Team ID。audioSession は音声セッション種別（"ambient"（既定）: 消音スイッチに従い他アプリの音声とミックス、
     * "playback": 消音スイッチ有効時も再生し他アプリの音声を停止）。
     */
    ios?: {
      team?: string;
      audioSession?: "ambient" | "playback";
      /**
       * iOS のプライバシーマニフェスト（PrivacyInfo.xcprivacy）のプロジェクト相対パス。省略時はビルド時に自動生成する（収集データの宣言は
       * build.crashReport、build.analytics、テストビルド時の build.feedback から決定し、トラッキングなしとする）。プラグインが独自通信を行う場合は自前のファイルを指定する（docs/distribution.md 参照）。
       */
      privacyManifest?: string;
    };
    /**
     * モバイル版（android / ios）向けのアセット圧縮設定（非可逆圧縮のため未指定時は無圧縮）。音声は ffmpeg で AAC（format: "m4a"、既定）または
     * Opus（"opus"、.ogg）へ変換し（既定 bitrate は AAC "64k"、Opus "48k"）、画像は cwebp で WebP へ変換する（既定 quality は 80）。
     * folders で対象フォルダを指定できる（既定は音声が bgm / sound / voice、画像が backgrounds / characters / image）。
     * OGG に埋め込まれたループ位置は変換前ファイルから読み取り、出力の project/audio-loops.json に記録して維持する。
     */
    mobile?: AssetCompression;
    /**
     * Steam 配信向けデスクトップビルド設定。appId は配信先チェックにも使用する。
     * achievements は @achieve の実績 ID → Steam 実績 API 名の対応表（同名のものは省略可）。
     */
    steam?: {
      appId: number;
      /** 実績などの Steam ゲーム内連携を有効にするか（既存プロジェクト互換のため省略時は true）。false ならネイティブプラグインなしで Steam 配信用にビルドできる。 */
      integration?: boolean;
      achievements?: Record<string, string>;
      /**
       * カウント型実績（extra.achievements の goal 指定）で @achieve-progress の進捗値を書き込む Steam 統計（実績 ID → Steam 統計 API 名）。
       * Steamworks 側で整数統計を作成し、実績の進行状況統計に紐付ける。未指定時は目標到達時の解除のみを送信する。
       */
      stats?: Record<string, string>;
      /**
       * lim publish steam のアップロード先デポ ID（OS → デポ ID。Steamworks の「SteamPipe → デポ」で作成）。バリアント別の App ID へアップロードする際は
       * lim publish steam --app-id および --depot で指定する。
       */
      depots?: Partial<Record<"windows" | "mac" | "linux", number>>;
      /** バリアント別の Steam App ID（"demo" → 体験版 App ID など）。`lim build --steam <名前>` で切り替える。 */
      variants?: Record<string, number>;
      /** Steam ワークショップのサブスクライブ済みアイテム（pack.json を含むもの）をパックとして読み込むか。 */
      workshop?: boolean;
      /**
       * Steam Input 設定。actionSet（既定 "InGameControls"）内の actions（Steam デジタルアクション名 → ゲーム操作名）をマッピングする。
       * ゲーム操作名にはゲームパッドボタン（a、b、x、y、lb、rb、lt、rt、select、start、up、down、left、right。advance は a、back は b）または
       * システム操作（auto、skip、quick-save、backlog など）を指定できる。
       */
      input?: { actionSet?: string; actions: Record<string, string> };
    };
    /**
     * iOS 版の実績連携（Game Center）。設定すると @achieve と @achieve-progress を Game Center 実績へ送信する（App Store Connect での実績登録が必要）。
     * achievements はゲーム内実績 ID → Game Center 実績 ID の対応表（省略時は同名）。
     */
    gameCenter?: { achievements?: Record<string, string> };
    /**
     * Android 版の実績連携（Google Play Games Services v2）。appId は Play Console の Play Games サービスプロジェクト ID、
     * achievements はゲーム内実績 ID → Play Console 実績 ID の対応表（記載した実績のみ送信）、libraries は play-services-games-v2 および
     * 依存ライブラリの AAR / JAR パス（プロジェクト相対パス。build.store.android.libraries と同様にプロジェクト側で配置する）。
     */
    playGames?: { appId: string; achievements: Record<string, string>; libraries: string[] };
    /** デスクトップ版で使用する GPU 設定（"high-performance": 高性能 GPU を優先（既定） / "default": OS の既定に従う）。 */
    gpu?: "high-performance" | "default";
    /**
     * macOS 版の配布用コード署名・公証設定。署名 ID（環境変数 LIMINALIA_MAC_SIGN_IDENTITY が優先）があれば Hardened Runtime と
     * entitlements を付与して署名し、公証情報（notaryProfile または環境変数。docs/distribution.md 参照）があれば公証と staple まで行う。
     * 未指定時はアドホック署名のみ行う。
     */
    mac?: {
      /** コード署名 ID（例: "Developer ID Application: 名前 (TEAMID)"）。 */
      signIdentity?: string;
      /** entitlements plist のプロジェクト相対パス。省略時は Electron 実行に必要な既定ファイルをビルド時に生成する。 */
      entitlements?: string;
      /** notarytool のキーチェーンプロファイル名（xcrun notarytool store-credentials で登録したもの）。 */
      notaryProfile?: string;
      /** false の場合は公証情報があっても公証をスキップし、署名のみ行う。 */
      notarize?: boolean;
      /** .app を ZIP アーカイブとしても出力するか（ditto で作成し、シンボリックリンク・実行権限・署名を保持）。環境変数 LIMINALIA_ZIP が優先。 */
      zip?: boolean;
      /** .app を DMG ディスクイメージとしても出力するか（hdiutil で作成し、アプリ本体と Applications リンクを格納）。環境変数 LIMINALIA_DMG が優先。 */
      dmg?: boolean;
      /**
       * macOS ビルドの対象 CPU アーキテクチャ（"universal": Apple Silicon / Intel 両対応（既定） / "arm64": Apple Silicon のみ / "x64": Intel のみ）。
       * 単一アーキテクチャに絞ると Electron バイナリが片方のみになり、配布サイズを約半分に抑えられる。環境変数 LIMINALIA_MAC_ARCH、LIMINALIA_ARCH の順に優先。
       */
      arch?: "universal" | "arm64" | "x64";
    };
    /**
     * ブラウザ版ビルド設定。zip が true なら出力ディレクトリ直下の内容を ZIP 化する（index.html がルートになり、itch.io 等へそのままアップロード可能）。
     * compress はアセット圧縮設定（形式は build.mobile と同じ。環境変数 LIMINALIA_COMPRESS=0 で無効化）。
     * encrypt はアセットとシナリオを暗号化し Service Worker で復号する（HTTPS 環境でのみ動作。復号キーはクライアント側で参照されるため直接抽出の抑止用途）。
     * offline はオフライン再生用に Service Worker でエンジン・シナリオ・データを事前キャッシュし、アセットを使用時にキャッシュする（既定 true、
     * "all" は初回時に全アセットをキャッシュ、false は Service Worker を出力しない。暗号化と同じ lm-sw.js を使用）。
     */
    browser?: {
      zip?: boolean;
      compress?: AssetCompression;
      encrypt?: boolean;
      offline?: boolean | "all";
      /**
       * ブラウザ版 Studio からのゲーム書き出し時に除外する、プロジェクトフォルダ外の Studio 専用プラグイン一覧。
       * plugins と同じ指定文字列を列挙する。ランタイムで必要な ./commands や ./web を持つプラグインは指定しないこと。
       */
      studioOnlyPlugins?: string[];
    };
    /**
     * デスクトップ版（macOS / Windows / Linux）共通ビルド設定。compress はアセット圧縮設定（形式は build.mobile と同じ）。
     * fuses は Electron Fuses 設定（既定で RunAsNode、EnableNodeOptionsEnvironmentVariable、EnableNodeCliInspectArguments を無効化し、
     * app.asar 使用時は OnlyLoadAppFromAsar と macOS / Windows の EnableEmbeddedAsarIntegrityValidation を有効化する。
     * フラグ名 → boolean で個別指定でき、false 指定時は Fuses を変更しない）。
     * locales は Electron 同梱ロケールのうちプロジェクトの languages と英語以外に残すロケール一覧（"fr" など。"all" は全ロケールを保持）。
     */
    desktop?: { compress?: AssetCompression; locales?: "all" | string[]; fuses?: false | Partial<Record<"RunAsNode" | "EnableNodeOptionsEnvironmentVariable" | "EnableNodeCliInspectArguments" | "EnableEmbeddedAsarIntegrityValidation" | "OnlyLoadAppFromAsar", boolean>> };
    /**
     * デスクトップ版の自動アップデート設定（Steam 以外の直販・配布向け）。起動時やメニューの「アップデートを確認」から url のマニフェスト
     * （lim update-manifest で生成）を取得し、新規パックがあればダウンロードして適用、本体更新があればインストーラーまたは配布ページへ誘導する。
     * 環境変数 LIMINALIA_UPDATE_URL が優先（"off" で無効化）。
     */
    update?: {
      /** アップデートマニフェストの URL（HTTPS）。 */
      url: string;
      /** 起動時にアップデートを確認するか（既定 true。false ならメニューから手動確認したときのみ）。 */
      checkOnStartup?: boolean;
      /** Steam 連携ビルドでもアップデート確認を行うか（既定 false。通常は Steam 側で更新配信するため）。 */
      steam?: boolean;
      /**
       * マニフェスト署名検証用の Ed25519 公開鍵（32 バイトの Base64。lim update-key で生成）。指定時は署名検証を通過したマニフェストのみ適用する。
       * 公開鍵をローテーションする際は、旧公開鍵と新公開鍵を配列で併記したバージョンを先に配布する。
       */
      publicKey?: string | string[];
    };
    /**
     * ストア連携・アプリ内課金（IAP）設定。products は購入可能な商品（ゲーム内商品 ID → 各ストアの商品 ID）で、購入済み商品は system.purchases.<ID> が true になる
     * （シナリオからは @purchase と @restore-purchases を使用）。desktop はデスクトップ版ストアアダプタ（GOG Galaxy、Epic Games Store 等向けの
     * CommonJS モジュールパス。Steam 連携ビルドでは未使用）。android は Google Play Billing の AAR / JAR パス（docs/distribution.md 参照）。
     */
    store?: StoreConfig;
    /**
     * itch.io 公開設定（lim publish itch 用）。target は "ユーザー名/ゲーム名"（itch.io ページ URL に対応）、channels は
     * ビルドターゲット → チャンネル名の対応表（既定は browser: html5、windows: windows、mac: mac、linux: linux）。
     */
    itch?: { target?: string; channels?: Partial<Record<"browser" | "windows" | "mac" | "linux", string>> };
    /** Windows 版の Authenticode 署名設定（sign）およびインストーラー設定（installer: true または詳細設定）。 */
    windows?: {
      sign?: WindowsSignConfig;
      /**
       * 実行ファイルをラップする外部コマンド（ストア配布用の DRM ツールなど）。"{file}" を実行ファイルパスに置換し、コード署名の前に実行する。
       * 環境変数 LIMINALIA_WIN_WRAP_COMMAND（JSON 配列または空白区切り）が優先され、"off" で無効化する。
       */
      wrap?: string[];
      installer?: boolean | WindowsInstallerConfig;
      /** Windows ビルドの対象 CPU アーキテクチャ（"x64": 既定 / "arm64": ARM 版 Windows / "ia32": 32 ビット Windows）。環境変数 LIMINALIA_WINDOWS_ARCH、LIMINALIA_ARCH の順に優先。 */
      arch?: "x64" | "arm64" | "ia32";
    };
    /** Linux ビルド設定。arch は対象 CPU アーキテクチャ（"x64": 既定 / "arm64"）。環境変数 LIMINALIA_LINUX_ARCH、LIMINALIA_ARCH の順に優先。 */
    linux?: { arch?: "x64" | "arm64" };
  };
}

/** アセット圧縮設定（build.mobile、build.browser.compress、build.desktop.compress で共通）。 */
export interface AssetCompression {
  audio?: { format?: "m4a" | "opus"; bitrate?: string; folders?: string[] };
  /**
   * scale は画像解像度の縮小倍率（0 より大きく 1 未満。0.5 なら縦横 1/2）。scaleFolders（既定は backgrounds と characters）の画像を縮小し、
   * プレイヤー側では元の論理サイズで描画する（表示サイズ・配置は変わらない）。UI 画像（image）は 9-slice 等のピクセル指定に影響するため既定では縮小しない。
   */
  images?: { format?: "webp"; quality?: number; folders?: string[]; scale?: number; scaleFolders?: string[] };
}

/** 購入可能な商品のストア別商品 ID（ios: App Store Product ID、android: Google Play 商品 ID、steam: DLC App ID、その他はカスタムストア名）。 */
export interface StoreProduct {
  ios?: string;
  android?: string;
  steam?: number;
  [store: string]: string | number | undefined;
}

export interface StoreConfig {
  products?: Record<string, StoreProduct>;
  desktop?: { module: string; options?: Record<string, unknown> };
  /** Google Play Billing Library および依存ライブラリの AAR / JAR パス（プロジェクト相対）。未指定時はアプリ内課金なしで Android 版をビルドする。 */
  android?: { libraries: string[] };
}

/**
 * Windows インストーラー設定（NSIS の makensis で生成。日英 UI、スタートメニュー・デスクトップショートカット、アンインストーラーに対応）。
 */
export interface WindowsInstallerConfig {
  /** 全ユーザー向けにインストールするか（Program Files 配下、管理者権限が必要）。既定は現在のユーザーのみ（%LOCALAPPDATA%\\Programs）。 */
  perMachine?: boolean;
  /** デスクトップショートカット作成チェックボックスの初期状態（既定 true）。 */
  desktopShortcut?: boolean;
  /** インストーラーの表示言語（既定 ["ja", "en"]。Windows の表示言語に応じて選択）。 */
  languages?: ("ja" | "en")[];
}

/**
 * Windows 版の Authenticode コード署名設定。pfx（環境変数 LIMINALIA_WIN_PFX が優先）とパスワード環境変数、または外部署名コマンド
 * （Azure Trusted Signing 用の jsign など。環境変数 LIMINALIA_WIN_SIGN_COMMAND が優先）のいずれかを指定する。
 * Windows では signtool、macOS / Linux では osslsigncode を使用する。
 */
export interface WindowsSignConfig {
  /** PFX 証明書ファイルのパス（プロジェクトルートからの相対パス）。 */
  pfx?: string;
  /** PFX パスワードを格納した環境変数名（既定 LIMINALIA_WIN_PFX_PASSWORD）。 */
  passwordEnv?: string;
  /** 外部署名コマンド。"{file}" を署名対象ファイルのパスに置換して実行する。 */
  command?: string[];
  /** RFC 3161 タイムスタンプサーバーの URL（既定 http://timestamp.digicert.com）。 */
  timestampUrl?: string;
  /** 署名ツール（osslsigncode / signtool）が見つからない場合の挙動（"fail": ビルドを中断（既定） / "skip": 警告を出して署名せずに続行）。 */
  ifMissing?: "fail" | "skip";
}

/** 話者一覧とキャスト（立ち絵定義）。paths.cast（既定 cast.json）のスキーマ。 */
export interface CastFile {
  speakers: string[];
  cast: Record<string, unknown>;
}

export interface Project {
  root: string;
  config: ProjectConfig;
  /**
   * liminalia.json の設定エラーのうち、読み込み自体は中断せず該当項目のみ無視したもの（variables の不正キーや saves.location の不正値など）。
   * lim check で診断として報告する。
   */
  problems?: Diagnostic[];
  /** voiceLock は連番ボイス番号のロックファイルパス（lim voice-lock が更新。@liminalia/lang の VoiceLock）。 */
  paths: { scenario: string; assets: string; data: string; cast: string; lang: string; voiceLock: string; out: string };
  screen: { width: number; height: number };
  /** プラグインディレクトリのパス一覧（package.json があるディレクトリ）。先頭は組み込み標準コマンド（@liminalia/std）。 */
  plugins: string[];
  /**
   * 読み込みに失敗してスキップされたプラグイン一覧（loadProject の skipBrokenPlugins または loadCommandPlugins の skipBroken 指定時）。
   * Studio では上部バーおよびチェック画面の「プラグイン」カテゴリに表示する。
   */
  pluginErrors?: PluginLoadError[];
  /**
   * 制限モードで読み込まれたか（--restricted、LIMINALIA_RESTRICTED=1、VS Code の未信頼ワークスペースなど。trust.ts 参照）。
   * プロジェクトのプラグインを読み込まず（標準コマンドのみ有効）、ビルド出力を拒否する。skipBrokenPlugins 指定時は各プラグインを restricted フラグ付きで pluginErrors に記録する。
   */
  restricted?: boolean;
}

/** プラグインの読み込みエラー情報。 */
export interface PluginLoadError {
  /** liminalia.json の plugins に記述された指定文字列。 */
  spec: string;
  /** 失敗理由（「パッケージが見つかりません」や読み込み時の例外メッセージなど）。 */
  message: string;
  /** プロジェクト外のディレクトリが存在しないケースか（ローカル環境専用プラグインを別マシンで開いた場合など。ビルドやコマンド実行を中断しない）。 */
  outside?: boolean;
  /** 制限モードのため読み込みをスキップしたケースか（trust.ts 参照）。 */
  restricted?: boolean;
}

/** プラグイン読み込み失敗時のエラーメッセージを生成する（CLI エラー、Studio 上部バー、診断で共通フォーマット）。 */
export function pluginLoadMessage(e: Pick<PluginLoadError, "spec" | "message">): string {
  return `プラグイン ${e.spec} を読み込めません（${e.message}）`;
}

export const CONFIG_FILE = "liminalia.json";

/**
 * 設定 JSON（liminalia.json / cast.json）のパースまたは必須項目エラー。file、line、column にエラー位置（1 始まり）を保持する。
 * lim check では診断として報告し、他のコマンドでは位置付きエラーメッセージを出して終了する。
 */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
  constructor(
    readonly file: string,
    readonly line: number,
    readonly column: number | undefined,
    readonly reason: string,
  ) {
    super(`${file}:${line}${column !== undefined ? `:${column}` : ""} ${reason}`);
  }
}

/** 設定 JSON 文字列をパースし、構文エラー時は行・列番号付きの ConfigError を投げる。 */
export function parseConfigJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const at = jsonSyntaxError(text) ?? { offset: 0, reason: "JSON として読めません" };
    const { line, column } = lineColumn(text, at.offset);
    throw new ConfigError(file, line, column, `JSON として読めません: ${at.reason}`);
  }
}

export { configSchema } from "./config-schema.ts";

/** 全プロジェクトに組み込みで含まれる標準コマンドプラグイン（@liminalia/std）のディレクトリパス。 */
export const STD_PLUGIN = dirname(createRequire(import.meta.url).resolve("@liminalia/std/package.json"));

/** テーマアセットのコピー先ディレクトリ（assets/images からの相対パス）。 */
const themeAssetDir = (id: string) => `themes/${id}`;

/** 組み込みテーマプリセットとプロジェクト内カスタムテーマ（themes/<id>/theme.json）の一覧を返す。 */
export function listUiThemes(dir: string): UiThemePreset[] {
  const root = join(dir, "themes");
  const local: UiThemePreset[] = [];
  if (existsSync(root)) {
    for (const id of readdirSync(root).sort()) {
      const file = join(root, id, "theme.json");
      // themes ディレクトリ、各テーマフォルダ、theme.json のいずれかがシンボリックリンクでプロジェクト外を指す場合は除外する
      if (!existsSync(file) || !containedPath(dir, file)) continue;
      const t = JSON.parse(readFileSync(file, "utf8")) as { name?: string; nameEn?: string; orientation?: unknown; ui?: UiThemeValues };
      local.push({ id, name: t.name ?? id, nameEn: t.nameEn ?? t.name ?? id, ui: t.ui ?? {}, local: true, ...(t.orientation === "portrait" ? { orientation: "portrait" as const } : {}) });
    }
  }
  // 同 ID のテーマがある場合はプロジェクト内のカスタムテーマを優先する
  return [...UI_THEMES.filter((t) => !local.some((l) => l.id === t.id)), ...local];
}

/**
 * テーマのアセット（プリセットの assets およびプロジェクト内 themes/<id>/assets/）をプロジェクトの assets/images/ へコピーする（既存ファイルは上書き）。
 * カスタムテーマのアセットはプロジェクト内の実ファイルのみをコピーし、シンボリックリンクは辿らない。
 * コピー元またはコピー先がシンボリックリンク経由で範囲外を指す場合は、何も書き込まずエラーにする。
 */
export function copyUiThemeAssets(dir: string, theme: UiThemePreset, assetsDir = join(dir, "assets")): void {
  const to = join(assetsDir, "images", themeAssetDir(theme.id));
  const puts: { name: string; dest: string; data: () => string | Uint8Array }[] = Object.entries(theme.assets ?? {}).map(([name, content]) => ({ name, dest: join(to, name), data: () => content }));
  const from = join(dir, "themes", theme.id, "assets");
  if (theme.local && existsSync(from)) {
    if (!containedPath(dir, from)) throw new Error(`テーマの素材がフォルダの外を指すリンクを通るので写せません: themes/${theme.id}/assets`);
    for (const f of realFilesUnder(from)) puts.push({ name: f, dest: join(to, ...f.split("/")), data: () => readFileSync(join(from, ...f.split("/"))) });
  }
  // コピー先がシンボリックリンク経由でアセットディレクトリ外へ出ないか、書き込み前に一括検証する
  const limit = outerLimit(dir, assetsDir);
  const outside = puts.filter((p) => !containedPath(limit, p.dest));
  if (outside.length > 0) throw new Error(`テーマの素材がフォルダの外を指すリンクを通るので写せません: ${outside.map((p) => `images/${themeAssetDir(theme.id)}/${p.name}`).join("、")}`);
  for (const p of puts) {
    mkdirSync(dirname(p.dest), { recursive: true });
    writeFileSync(p.dest, p.data());
  }
}

/**
 * プロジェクトを読み込む。skipBrokenPlugins が true の場合、見つからないプラグイン（パッケージ、プロジェクト内フォルダ、package.json）で
 * 中断せずスキップして pluginErrors に記録する（lim studio の起動用）。省略時は未解決パッケージがあると例外を投げる。
 * restricted が true の場合はプロジェクトのプラグインを読み込まない（省略時は環境変数から判定。trust.ts の restrictedFromEnv）。
 */
export function loadProject(dir: string, o: { skipBrokenPlugins?: boolean; restricted?: boolean } = {}): Project {
  const root = resolve(dir);
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) throw new Error(`${file} がありません`);
  const text = readFileSync(file, "utf8");
  const config = parseConfigJson(text, CONFIG_FILE) as ProjectConfig;
  const lines = jsonLines(text);
  if (config === null || typeof config !== "object" || Array.isArray(config)) throw new ConfigError(CONFIG_FILE, 1, undefined, "liminalia.json は { … } の形で書きます");
  for (const key of ["id", "title", "entry"] as const) {
    if (typeof config[key] !== "string" || config[key] === "") throw new ConfigError(CONFIG_FILE, lines.get(`/${key}`) ?? 1, undefined, `${CONFIG_FILE} に ${key} がありません`);
  }
  // id はビルド出力先フォルダ名に使われ、ビルド時に既存フォルダを削除して再作成するため、パスとして危険な id は読み込み時点で拒否する
  if (unsafeProjectId(config.id)) throw new ConfigError(CONFIG_FILE, lines.get("/id") ?? 1, undefined, `${CONFIG_FILE} の id ${JSON.stringify(config.id)} は書き出したフォルダの名前に使えません（英数字、_、- で書きます）`);
  // 個別項目の設定ミスでプロジェクト全体の読み込みを止めず、該当項目を無効化して problems に診断を記録する（configValueProblems と共通）
  const problems = configValueProblems(config, text, CONFIG_FILE);
  if (config.variables !== undefined) {
    if (typeof config.variables !== "object" || config.variables === null || Array.isArray(config.variables)) delete config.variables;
    else for (const key of Object.keys(config.variables)) if (!VARIABLE_KEY.test(key)) delete config.variables[key];
  }
  if (config.saves?.location !== undefined && config.saves.location !== "user" && config.saves.location !== "portable") delete config.saves.location;
  const p = config.paths ?? {};
  const workcopy = process.env.LIMINALIA_AGENT_WORKCOPY;
  const restricted = o.restricted ?? restrictedFromEnv();
  const at = (key: keyof NonNullable<ProjectConfig["paths"]>, d: string) => {
    const v = p[key];
    let path = resolve(root, v ?? d);
    // 制限モードでは、プロジェクトルート外（絶対パス、..、外部へのシンボリックリンク）を指す paths.* を無視して既定パスに戻し、
    // 開発サーバーの配信エンドポイント経由で外部ファイルが読まれるのを防ぐ。通常モードではプロジェクト外の共有アセットや出力先を指定できる
    if (restricted && v !== undefined && !containedPath(root, path)) {
      path = resolve(root, d);
      problems.push({ severity: "warning", code: "bad-config", message: `${CONFIG_FILE} の paths.${key} ${JSON.stringify(v)} は作品のフォルダの外を指すので、制限付きでは既定の場所 ${d} を使います`, file: CONFIG_FILE, line: lines.get(`/paths/${key}`) ?? lines.get("/paths") ?? 1 });
      if (!warnedOutsidePaths.has(`${root}\0${key}`)) console.warn(`[設定] paths.${key} ${JSON.stringify(v)} は作品のフォルダの外を指すので、制限付きでは既定の場所 ${d} を使います`);
      warnedOutsidePaths.add(`${root}\0${key}`);
    }
    if (restricted && !containedPath(root, path)) throw new Error(`制限付きでは作品の外のパスを使えません: ${key}`);
    if (workcopy && within(workcopy, root) && !containedPath(workcopy, path)) throw new Error(`作業コピーの外のファイルは扱えません: ${v ?? d}`);
    return path;
  };
  const pluginErrors: PluginLoadError[] = [];
  if (restricted) {
    for (const spec of config.plugins ?? []) pluginErrors.push({ spec, message: RESTRICTED_PLUGIN_MESSAGE, restricted: true });
    if ((config.plugins ?? []).length > 0 && !warnedRestricted.has(root)) console.warn(`[プラグイン] ${RESTRICTED_PLUGIN_MESSAGE}（${(config.plugins ?? []).join("、")}）。--restricted か LIMINALIA_RESTRICTED=1 を外すと読みます`);
    warnedRestricted.add(root);
  }
  // AI 提案を自動検証するサブプロセスでは、Studio がプロジェクトを開いた時点で解決済みのプラグインパスを固定使用する。
  // 提案内の package.json やプラグイン変更によって、ユーザー承認前にホスト側で未承認コードが実行されるのを防ぐため。
  const plugins = restricted ? [] : process.env.LIMINALIA_AGENT_PLUGINS === undefined
    ? pluginDirs(root, config.plugins ?? [], pluginErrors, o.skipBrokenPlugins === true)
    : fixedAgentPlugins(process.env.LIMINALIA_AGENT_PLUGINS);
  const paths = {
    scenario: at("scenario", "scenario"),
    assets: at("assets", "assets"),
    data: at("data", "data"),
    cast: at("cast", "cast.json"),
    lang: at("lang", "lang"),
    voiceLock: at("voiceLock", "voice-lock.json"),
    out: at("out", "dist"),
  };
  return {
    root,
    config,
    ...(problems.length > 0 ? { problems } : {}),
    paths,
    screen: config.screen ?? { width: 1280, height: 720 },
    plugins: [STD_PLUGIN, ...plugins],
    ...(o.skipBrokenPlugins ? { pluginErrors } : {}),
    ...(restricted ? { restricted: true } : {}),
  };
}

function fixedAgentPlugins(json: string): string[] {
  const dirs: unknown = JSON.parse(json);
  if (!Array.isArray(dirs) || !dirs.every((dir) => typeof dir === "string" && isAbsolute(dir))) throw new Error("プラグインの一覧が正しくありません");
  return dirs;
}

/** 制限モードでの読み込み警告を出力済みのプロジェクトルート集合（重複警告防止用）。 */
const warnedRestricted = new Set<string>();

/** 制限モードでプロジェクト外の paths.* を既定パスへ戻した旨を警告済みのキー集合（重複警告防止用）。 */
const warnedOutsidePaths = new Set<string>();

/** プロジェクト外の未検出プラグインを通知済みのキー集合（重複通知防止用）。 */
const missingOutside = new Set<string>();

/**
 * liminalia.json の plugins 指定をディレクトリパスへ解決する。プロジェクト外のパス（`../x` や絶対パス）がこのマシンに存在しない場合はスキップし、
 * 初回のみ通知する（ローカル専用プラグインを別端末やモバイル版 Studio で開いた場合を想定）。
 * プロジェクト内のフォルダ欠落やパッケージ未解決は通常エラーにするが、skip が true なら中断せず errors に記録する。
 */
function pluginDirs(root: string, specs: string[], errors: PluginLoadError[], skip: boolean): string[] {
  const dirs: string[] = [];
  const broken = (spec: string, message: string): void => {
    const e = { spec, message };
    if (!skip) throw new Error(pluginLoadMessage(e));
    errors.push(e);
    if (!missingOutside.has(`${root}\0${spec}`)) console.warn(`[プラグイン] ${pluginLoadMessage(e)}。このプラグインを抜いて続けます`);
    missingOutside.add(`${root}\0${spec}`);
  };
  for (const spec of specs) {
    let dir: string;
    try {
      dir = resolvePackageDir(root, spec);
    } catch {
      // 未検出を pluginErrors に記録し、残りのプラグイン解決を続行する
      broken(spec, "パッケージが見つかりません");
      continue;
    }
    const rel = relative(root, dir);
    const outside = rel.startsWith("..") || isAbsolute(rel);
    if (outside && (spec.startsWith(".") || isAbsolute(spec)) && !existsSync(dir)) {
      if (!missingOutside.has(`${root}\0${spec}`)) console.warn(`[プラグイン] ${spec} が見つからないので読み込みません（作品の外のフォルダ）`);
      missingOutside.add(`${root}\0${spec}`);
      errors.push({ spec, message: "フォルダがありません", outside: true });
      continue;
    }
    if (skip && !existsSync(dir)) {
      broken(spec, "フォルダがありません");
      continue;
    }
    if (skip && !existsSync(join(dir, "package.json"))) {
      broken(spec, "package.json がありません");
      continue;
    }
    dirs.push(dir);
  }
  return dirs;
}

export function readCast(project: Project): CastFile {
  if (!existsSync(project.paths.cast)) return { speakers: [], cast: {} };
  const json = parseConfigJson(readFileSync(project.paths.cast, "utf8"), relative(project.root, project.paths.cast).split("\\").join("/") || "cast.json") as Partial<CastFile>;
  return { speakers: json.speakers ?? [], cast: json.cast ?? {} };
}

/** 連番ボイスのロック情報（voice-lock.json）を読み込む（ファイルが無ければ null）。 */
export function readVoiceLock(project: Project): VoiceLock | null {
  if (!existsSync(project.paths.voiceLock)) return null;
  return JSON.parse(readFileSync(project.paths.voiceLock, "utf8")) as VoiceLock;
}

/**
 * voice-lock.json の読み込み失敗時に返す診断（bad-voice-lock）を生成する。JSON 構文エラーなら該当行・列番号を付与する。
 * e には readVoiceLock が投げた例外を渡す。
 */
export function voiceLockProblem(project: Project, e: unknown): Diagnostic {
  let text: string | null = null;
  try {
    text = readFileSync(project.paths.voiceLock, "utf8");
  } catch {
    // voice-lock.json が存在しないか読み取れない場合はテキスト位置の特定をスキップする
    text = null;
  }
  const placed = text === null ? [] : readConfigJson(text, "voice-lock.json", null, "bad-voice-lock").diagnostics;
  return placed[0] ?? { severity: "error", code: "bad-voice-lock", message: `voice-lock.json を JSON として読み込めません: ${e instanceof Error ? e.message : String(e)}`, file: "voice-lock.json", line: 1 };
}

/** "./plugins/x" や絶対パスならプロジェクトルート基準で解決し、それ以外はパッケージ名として解決する。 */
export function resolvePackageDir(root: string, spec: string): string {
  if (spec.startsWith(".") || isAbsolute(spec)) return resolve(root, spec);
  const require = createRequire(join(root, "package.json"));
  return dirname(require.resolve(`${spec}/package.json`));
}

/** プラグインの package.json の exports から "./commands" などのエントリポイント実パスを解決する（未定義なら null）。 */
export function pluginEntry(pluginDir: string, entry: "commands" | "web" | "import" | "studio" | "studio-server"): string | null {
  const pkgFile = join(pluginDir, "package.json");
  if (!existsSync(pkgFile)) throw new Error(`プラグイン ${pluginDir} に package.json がありません`);
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { exports?: Record<string, string | { import?: string; default?: string }> };
  const target = pkg.exports?.[`./${entry}`];
  const path = typeof target === "string" ? target : (target?.import ?? target?.default);
  return path ? resolve(pluginDir, path) : null;
}

/** コマンドプラグインの動的インポート関数。ブラウザ内で動作するモバイル版 Studio（@liminalia/studio-mobile）が差し替える。 */
let importCommands = async (entry: string): Promise<{ default?: CommandPlugin }> => (await import(pathToFileURL(entry).href)) as { default?: CommandPlugin };

export function setCommandImporter(fn: typeof importCommands): void {
  importCommands = fn;
}

/**
 * プラグイン読み込みエラーを Node.js の生メッセージから分かりやすい日本語理由へ整形する（エントリ欠落、依存モジュール未解決、構文エラーなど）。
 * 該当しない場合は例外メッセージの 1 行目を返す。entry は解決対象のエントリパス（dir からの相対パスで表示）。
 */
export function pluginErrorReason(e: unknown, dir: string, entry: string | null): string {
  const text = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown } | null)?.code;
  // skipBroken なしで読み込んだ場合も pluginDirs と同じメッセージ形式に揃える
  if (!existsSync(dir)) return "フォルダがありません";
  if (!existsSync(join(dir, "package.json"))) return "package.json がありません";
  const rel = entry ? relative(dir, entry).split(sep).join("/") : null;
  if (rel && entry && !existsSync(entry)) return `入口のファイル ${rel} がありません`;
  const missing = /Cannot find (?:module|package) '([^']+)'/.exec(text);
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND" || missing) {
    const name = missing?.[1] ?? "";
    const shown = isAbsolute(name) ? relative(dir, name).split(sep).join("/") : name;
    return shown ? `読み込むモジュール ${shown} が見つかりません（npm install で入れるか、import の書き方を確かめます）` : "読み込むモジュールが見つかりません（npm install で入れるか、import の書き方を確かめます）";
  }
  if (e instanceof SyntaxError) return `${rel ?? "入口"} の書き方の誤り（${text.split("\n")[0]}）`;
  return text.split("\n")[0]!;
}

/**
 * プロジェクトの全プラグインから "./commands" エントリを読み込む。skipBroken が true の場合、読み込めないプラグイン（エントリ欠落、例外発生、
 * default export 欠落）で中断せずスキップして project.pluginErrors に追加する（Studio 用）。省略時は読み込み失敗時点で例外を投げる。
 */
export async function loadCommandPlugins(project: Project, o: { skipBroken?: boolean } = {}): Promise<CommandPlugin[]> {
  const out: CommandPlugin[] = [];
  for (const dir of project.plugins) {
    let entry: string | null = null;
    try {
      entry = pluginEntry(dir, "commands");
      if (!entry) continue;
      const mod = await importCommands(entry);
      if (!mod.default) throw new Error(`${entry} が CommandPlugin を default export していません`);
      out.push(mod.default);
    } catch (e) {
      const error = { spec: pluginSpec(project, dir), message: pluginErrorReason(e, dir, entry) };
      if (!o.skipBroken) throw new Error(pluginLoadMessage(error), { cause: e });
      (project.pluginErrors ??= []).push(error);
      console.warn(`[プラグイン] ${pluginLoadMessage(error)}。このプラグインを抜いて続けます`);
    }
  }
  return out;
}

/**
 * 各プラグインの package.json に宣言された対応エンジン範囲（liminalia.api / engines.liminalia）を現在の PLUGIN_API_VERSION と照合する
 * （lim check および Studio のチェック用）。範囲外の場合は plugin-engine-version 警告を返す。読み取れない package.json はスキップする。
 */
export function pluginManifestDiagnostics(project: Project): Diagnostic[] {
  return project.plugins.flatMap((dir) => {
    let manifest: unknown;
    try {
      manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      // package.json が読み取れないプラグインは plugin-load 診断で別途報告されるためスキップする
      return [];
    }
    return checkPluginManifest(pluginSpec(project, dir), manifest);
  });
}

/**
 * プロジェクト内カスタムテーマ（themes/<id>/theme.json）の対応エンジン宣言（engines.liminalia / liminalia.api）を現在の PLUGIN_API_VERSION と照合する。
 * 範囲外の場合は theme-engine-version 警告を返す。読み取れない theme.json はスキップする。
 */
export function themeManifestDiagnostics(root: string): Diagnostic[] {
  const dir = join(root, "themes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((id) => {
      let manifest: unknown;
      try {
        manifest = JSON.parse(readFileSync(join(dir, id, "theme.json"), "utf8"));
      } catch {
        // theme.json が無いか読み取れないフォルダは listUiThemes でも無視されるためスキップする
        return [];
      }
      return engineMismatches(manifest).map(
        (need): Diagnostic => ({
          severity: "warning",
          code: "theme-engine-version",
          message: `テーマ ${id} はエンジン API バージョン ${need} 向けのため、このエンジン（バージョン ${PLUGIN_API_VERSION}）では一部の見た目が表示されないことがあります`,
          messageEn: `The theme ${id} needs engine API version ${need}, but this engine provides version ${PLUGIN_API_VERSION}; some of its look may not show`,
          file: `themes/${id}/theme.json`,
          line: 1,
          hint: "Liminalia を新しいバージョンに更新するか、このエンジンに対応するバージョンのテーマを使います",
          hintEn: "Update Liminalia, or use a version of the theme made for this engine",
        }),
      );
    });
}

/**
 * プロジェクト（またはテンプレート）の liminalia.json の対応エンジン宣言（engines.liminalia / liminalia.api）を現在の PLUGIN_API_VERSION と照合する。
 * 範囲外の場合は engine-version 警告を返す。
 */
export function projectEngineDiagnostics(config: unknown): Diagnostic[] {
  return engineMismatches(config).map((need) => ({
    severity: "warning",
    code: "engine-version",
    message: `このプロジェクトはエンジン API バージョン ${need} 向けのため、このエンジン（バージョン ${PLUGIN_API_VERSION}）では動かないことがあります`,
    messageEn: `This project needs engine API version ${need}, but this engine provides version ${PLUGIN_API_VERSION}; it may not work`,
    file: CONFIG_FILE,
    line: 1,
    hint: "Liminalia を新しいバージョンに更新します",
    hintEn: "Update Liminalia",
  }));
}

/** プロジェクト本体、プラグイン、カスタムテーマの対応エンジンバージョン診断をまとめて返す（lim check および Studio 用）。 */
export function engineVersionDiagnostics(project: Project): Diagnostic[] {
  return [...projectEngineDiagnostics(project.config), ...pluginManifestDiagnostics(project), ...themeManifestDiagnostics(project.root)];
}

/** プラグインディレクトリに対応する liminalia.json の plugins 指定文字列を返す（一致しなければプロジェクトルートからの相対パス）。 */
export function pluginSpec(project: Project, dir: string): string {
  for (const spec of project.config.plugins ?? []) {
    try {
      if (resolvePackageDir(project.root, spec) === dir) return spec;
    } catch {
      // 解決できない指定は対象ディレクトリと一致しないため無視する
    }
  }
  const rel = relative(project.root, dir).split(sep).join("/");
  return rel.startsWith("..") || isAbsolute(rel) ? dir : `./${rel}`;
}

/**
 * プロジェクトデータ（paths.data 配下の .json）を読み込むリーダー関数を生成する（コマンドの targets やプラグインの check 用。未存在・読み取り失敗時は undefined、結果はキャッシュ）。
 * name の .json 拡張子は省略可能（例: code.en → code.en.json）。packDirs（packs/<フォルダ>、ランタイム適用順）を渡すと
 * パック側データ（packs/<フォルダ>/data）を上書き順で重ねて解決する（後ろのパックが優先。lim coverage / lim reach のパック込み解析用）。
 */
export function projectDataReader(project: Project, packDirs: readonly string[] = []): (name: string) => unknown {
  const cache = new Map<string, unknown>();
  // パック（packs/<フォルダ>/data）を重ねる際はランタイムと同じく後ろのパックの同名ファイルを優先する
  const folders = [...packDirs.map((dir) => join(project.root, dir, "data")).reverse(), project.paths.data];
  return (raw) => {
    const name = raw.endsWith(".json") ? raw : `${raw}.json`;
    if (!cache.has(name)) {
      let value: unknown;
      try {
        for (const folder of folders) {
          const path = resolve(folder, ...name.split("/"));
          if (!within(folder, path) || !existsSync(path)) continue;
          value = JSON.parse(readFileSync(path, "utf8"));
          break;
        }
      } catch {
        // 読み取れない JSON は未存在扱いで undefined を返す（構文エラー自体は lim check が別途診断する）
        value = undefined;
      }
      cache.set(name, value);
    }
    return cache.get(name);
  };
}

/**
 * アセットファイルの先頭バイト列を読み取る関数を返す（@liminalia/lang の missingAssets.head 用。Git LFS ポインタのままのアセットを検出する）。
 * LFS ポインタは仕様上 1024 バイト未満のため、それ以上のサイズのファイルや読み取れないファイルは null を返す。
 * モバイル版 Studio の仮想 fs でも利用できるよう statSync と readFileSync のみを使用する。
 */
export function assetHeads(assetsDir: string): (folder: string, path: string) => Uint8Array | null {
  return (folder, path) => {
    const file = join(assetsDir, folder, path);
    try {
      if (statSync(file).size >= 1024) return null;
      return readFileSync(file).subarray(0, LFS_HEAD_BYTES);
    } catch {
      // ディレクトリや権限エラー等で読み取れない場合は LFS ポインタ判定をスキップする（ファイル欠落は missing-asset が報告する）
      return null;
    }
  };
}

/**
 * SVG アセットのテキストを読み取る関数を返す（@liminalia/lang の missingAssets.svgText 用。外部 <image> 参照の検出に使う）。
 * .svg 以外のファイル、2MB 以上のファイル、読み取れないファイルは null を返す。
 */
export function assetSvgTexts(assetsDir: string): (folder: string, path: string) => string | null {
  return (folder, path) => {
    if (!/\.svg$/i.test(path)) return null;
    const file = join(assetsDir, folder, path);
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size >= 2 * 1024 * 1024) return null;
      return readFileSync(file, "utf8");
    } catch {
      // 保存中の削除などで読み取れなければ null を返し、次回のチェックに委ねる
      return null;
    }
  };
}

/**
 * プロジェクトルート配下のファイルを読み取るリーダーを返す（@liminalia/sdk の projectDiagnostics.projectFiles 用。カスタム CSS 等の検証に使用）。
 * パスはプロジェクトルートからの / 区切り相対パス。通常ファイル以外や読み取り失敗時は未存在として扱う。
 */
export function projectFileReader(root: string): { text(path: string): string | null; exists(path: string): boolean } {
  const at = (path: string) => join(root, ...path.split("/"));
  const isFile = (path: string) => {
    try {
      return statSync(at(path)).isFile();
    } catch {
      // ファイルが存在しない場合は false を返す（CSS からの参照切れ等は lim check が診断する）
      return false;
    }
  };
  return {
    text: (path) => (isFile(path) ? readFileSync(at(path), "utf8") : null),
    exists: isFile,
  };
}

/**
 * アセットの実ファイル名を大文字・小文字を区別せず検索し、ディスク上の正確なパスを返す関数を生成する（@liminalia/lang の missingAssets.actual 用、未存在なら null）。
 * macOS / Windows の大文字・小文字を区別しないファイルシステムでも表記不一致を検出できるよう、existsSync ではなくディレクトリエントリ一覧と照合する。
 * ディレクトリ一覧をキャッシュするため、1 回のチェック実行中のみ使い回す。
 */
export function assetNames(assetsDir: string): (folder: string, path: string) => string | null | undefined {
  return assetNameResolver((segments) => {
    try {
      return readdirSync(join(assetsDir, ...segments));
    } catch {
      // ディレクトリが存在しない場合は null を返す（アセット欠落自体は呼び出し側が診断する）
      return null;
    }
  });
}

/** パース済み Script → 表示画像一覧のキャッシュ（projectShownImages の再走査を省き、シナリオ再パース時に自動破棄する）。 */
const shownCache = new WeakMap<Script, string[]>();

/**
 * 全シナリオで表示される画像パス一覧を返す（@liminalia/lang の shownImages）。シナリオは projectScripts のキャッシュ経由で読み込み、
 * 下書き（// lim: draft）ファイルは除外する。
 */
export function projectShownImages(project: Project): string[] {
  const out = new Set<string>();
  for (const [name, { script }] of projectScripts(project)) {
    let images = shownCache.get(script);
    if (!images) shownCache.set(script, (images = script.draft ? [] : shownImages([[name, script]])));
    for (const image of images) out.add(image);
  }
  return [...out];
}

/**
 * おまけ設定（liminalia.json の extra）に対し、CG 自動登録（extra.cgAuto）を展開し、章定義（chapters）から CG 見出しと章選択タイトルを補完して返す。
 * プレイヤーおよびビルド処理はこの展開済み設定を使用する。
 */
export function projectExtra(project: Project, extra: ExtraConfig | undefined = project.config.extra, chapters: ChapterInfo[] | undefined = project.config.chapters): ExtraConfig | undefined {
  return extraWithChapters(extra?.cgAuto ? expandExtra(extra, projectShownImages(project)) : extra, chapters);
}

/** シナリオファイルパス → 更新時刻・話者キー・パース済み Script のキャッシュ（projectScripts の再パース防止用）。 */
const scriptCache = new Map<string, { mtime: number; speakers: string; script: Script; text: string }>();

/**
 * シナリオディレクトリ配下の全シナリオをパースして返す（キーは拡張子なしパス、自然順ソート。未変更ファイルはキャッシュを再利用）。
 * overlays（パックの scenario ディレクトリ群）が指定された場合は同名シナリオを上書き・新規シナリオを追加する。
 */
export function projectScripts(project: Project, overlays: readonly string[] = []): Map<string, { script: Script; text: string }> {
  const out = new Map<string, { script: Script; text: string }>();
  for (const dir of [project.paths.scenario, ...overlays]) readScenarioDir(project, dir, out);
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })));
}

/**
 * 各パック（packs/<フォルダ>/scenario）のシナリオ一覧をランタイム適用順で返す（listPackSources 使用）。
 * 本体の話者一覧にパック側 cast.json の話者を追加してパースする（ランタイムではパックの cast.json が本体を上書きする）。
 * ボイス収録用の台本出力（lim voice-script / MCP voice_script）やフォントサブセット化で使用する。
 */
export function projectPackScripts(project: Project): { dir: string; scripts: Map<string, { script: Script; text: string }> }[] {
  let speakers: string[] = [];
  try {
    speakers = readCast(project).speakers;
  } catch {
    // cast.json が読み取れない場合は話者リストを空としてパースする（設定エラー自体は lim check が報告する）
    speakers = [];
  }
  return listPackSources(project.root).map((p) => {
    const said = [...new Set([...speakers, ...p.speakers])];
    return { dir: p.dir, scripts: new Map([...p.scripts].map(([name, text]) => [name, { script: parse(text, name, { speakers: said }), text }])) };
  });
}

function readScenarioDir(project: Project, dir: string, out: Map<string, { script: Script; text: string }>): void {
  if (!existsSync(dir)) return;
  let speakers: string[] = [];
  try {
    speakers = readCast(project).speakers;
  } catch {
    // cast.json が読み取れない場合は話者リストを空としてパースする（設定エラー自体は lim check が報告する）
    speakers = [];
  }
  const key = speakers.join("\u0000");
  for (const { name, path: file } of listScenarioFiles(dir)) {
    const mtime = statSync(file).mtimeMs;
    let hit = scriptCache.get(file);
    if (!hit || hit.mtime !== mtime || hit.speakers !== key) {
      const { text, encoding } = readScenarioFile(file);
      const script = parse(text, name, { speakers });
      // UTF-8 で読み取れないシナリオ（Shift_JIS など）は文字化け防止のためエンコーディング診断を先頭に追加する
      if (encoding) script.diagnostics.unshift(encodingDiagnostic(name, encoding));
      hit = { mtime, speakers: key, script, text };
      scriptCache.set(file, hit);
    }
    out.set(name, { script: hit.script, text: hit.text });
  }
}

/**
 * プロジェクトで使用されている標準コマンドの Web 描画機能一覧を返す（std-features.ts の stdWebFeaturesOf）。
 * ビルド時のエンジン初期バンドルには使用中の機能のみを含め、未使用機能は描画時の遅延読み込みとする（packages/web/vite.config.ts）。
 * 下書き（// lim: draft）シナリオは除外し、カスタムプラグインはビルド対象エントリ（"./web" / "./commands"）を走査する。
 */
export function stdWebFeatures(project: Project): string[] {
  return stdWebFeaturesOf({
    scripts: [...projectScripts(project).values()].filter((s) => !s.script.draft).map((s) => s.script),
    ui: project.config.ui as Parameters<typeof stdWebFeaturesOf>[0]["ui"],
    dataDir: project.paths.data,
    plugins: project.plugins
      .filter((dir) => resolve(dir) !== resolve(STD_PLUGIN))
      .map((dir) => ({ dir, entries: (["web", "commands"] as const).flatMap((entry) => pluginEntry(dir, entry) ?? []) })),
  });
}

/**
 * プレイヤー向けフローチャートデータ（@liminalia/lang の buildFlow）を構築する。カスタムコマンドプラグインの targets フックが返すジャンプ先も反映する。
 * 開発サーバーでは /project/flow.json、ビルド出力では project/flow.json として配信する。下書き（// lim: draft）ファイルは含めない。
 */
export async function projectFlow(project: Project, overlays: readonly string[] = [], commandPlugins?: readonly CommandPlugin[]): Promise<Flow> {
  const plugins = combinePlugins(commandPlugins ?? await loadCommandPlugins(project));
  const hooks = new Map<string, TargetHook>();
  for (const c of plugins.commands) if (c.targets) hooks.set(c.name, c.targets.bind(c));
  const scripts = new Map([...projectScripts(project, overlays)].filter(([, s]) => !s.script.draft));
  const data = projectDataReader(project);
  const map = buildStoryMap({
    scripts,
    registry: createRegistry(CORE_COMMANDS, plugins.specs),
    entry: project.config.entry,
    hooks,
    data,
    ...(project.config.variables ? { variables: project.config.variables } : {}),
    ...(project.config.endingKinds ? { endingKinds: project.config.endingKinds } : {}),
  });
  return buildFlow(map, new Map([...scripts].map(([name, s]) => [name, s.script])));
}

/** ボイス収録用の台本 CSV の全体ファイル名・集計ファイル名（拡張子なし。話者別ファイルは話者名を使用）。 */
export const VOICE_SCRIPT_FILES: Record<"ja" | "en", { all: string; summary: string }> = {
  ja: { all: "全体", summary: "集計" },
  en: { all: "all", summary: "summary" },
};

/**
 * ボイス収録用の台本を CSV 形式で出力する（@liminalia/lang の voiceScript）。全体.csv（全話者の台詞をシナリオ順）、話者別の <話者>.csv、
 * 集計.csv（話者別の台詞数・文字数・ボイス未割当数）を Excel 対応の UTF-8 BOM 付きで書き出す。出力先の既定値は exports/voice-script。
 */
export function exportVoiceScript(project: Project, folder = resolve(project.root, "exports/voice-script"), language: "ja" | "en" = "ja"): { folder: string; lines: number; speakers: number; missing: number } {
  const en = language === "en";
  const scripts = projectScripts(project);
  let lock: VoiceLock | null = null;
  try {
    lock = readVoiceLock(project);
  } catch {
    // voice-lock.json が読み取れない場合はロック未設定として出力する（読み込みエラー自体は lim check が報告する）
    lock = null;
  }
  // 演技メモは既定で //! 行のみ抽出し、voiceScript.notes が "comments" なら直前の全 // 行を含める
  // パック内の台詞も出力対象に含める（ランタイムでもパックの台詞に本体の voice-lock.json を適用するため）
  const rows = voiceScriptRows(scripts, lock, { notes: project.config.voiceScript?.notes, entry: project.config.entry, packs: projectPackScripts(project) });
  mkdirSync(folder, { recursive: true });
  // ボイスが再生されない理由、音声ファイルの存在確認（大文字・小文字一致を含む）、台詞変更による要再収録フラグを付与する
  const assetName = assetNames(project.paths.assets);
  const fileState = (r: VoiceScriptRow) => {
    if (r.voice === "") return "";
    const real = assetName(r.folder, r.voice);
    const found = real === undefined ? existsSync(join(project.paths.assets, r.folder, r.voice)) : real === r.voice;
    return found ? (en ? "yes" : "ある") : en ? "missing" : "無い";
  };
  const silentText = (r: VoiceScriptRow) => (r.silent === "no-auto" ? (en ? "No @voice and @voice-auto isn't on" : "@voice も @voice-auto も効いていない") : r.silent === "unlocked" ? (en ? "No number in voice-lock.json" : "番号の固定に番号が無い") : "");
  const header = en
    ? ["Voice", "Speaker", "Line", "Direction", "Previous line", "Scene", "Location", "Why it doesn't play", "File", "Re-record"]
    : ["ボイス", "話者", "台詞", "演技のメモ", "前の行", "シーン", "位置", "鳴らない理由", "ファイル", "要再収録"];
  // 他話者の同時再生ボイス（@voice who=）は、台詞の話者と同時発声である旨を演技メモの先頭に追記する
  const note = (r: VoiceScriptRow) => (r.speakerOfLine ? [en ? `Together with ${r.speakerOfLine}` : `${r.speakerOfLine}と同時`, r.note].filter((x) => x !== "").join(en ? "; " : "、") : r.note);
  // 位置列には本体シナリオ名（パック内は <pack>/scenario/<name>）と行番号を記録する
  const line = (r: VoiceScriptRow) => [r.voice, r.speaker, r.text, note(r), r.previous, r.scene, `${r.pack ? `${r.pack}/scenario/` : ""}${r.file}:${r.line}`, silentText(r), fileState(r), r.rerecord ? (en ? "re-record" : "要再収録") : ""];
  const write = (name: string, table: (string | number)[][]) => writeFileSync(join(folder, `${name}.csv`), `\uFEFF${toCsv(table)}`);
  // 全体・集計ファイル名は既存ワークフローとの互換性のため日本語では「全体.csv」「集計.csv」、英語では「all.csv」「summary.csv」とする
  const names = VOICE_SCRIPT_FILES[language];
  write(names.all, [header, ...rows.map(line)]);
  const bySpeaker = new Map<string, VoiceScriptRow[]>();
  for (const r of rows) (bySpeaker.get(r.speaker) ?? bySpeaker.set(r.speaker, []).get(r.speaker)!).push(r);
  for (const [speaker, list] of bySpeaker) write(speaker.replace(/[\\/:*?"<>|]/g, "_"), [header, ...list.map(line)]);
  const chars = (list: VoiceScriptRow[]) => list.reduce((n, r) => n + [...r.text.replace(/《[^》]*》/g, "")].length, 0);
  write(names.summary, [en ? ["Speaker", "Lines", "Characters", "Lines without a voice file"] : ["話者", "台詞の数", "文字数", "ボイスが決まっていない台詞"], ...[...bySpeaker].map(([speaker, list]) => [speaker, list.length, chars(list), list.filter((r) => r.voice === "").length])]);
  return { folder, lines: rows.length, speakers: bySpeaker.size, missing: rows.filter((r) => r.voice === "").length };
}

/**
 * 校正用テキストを書き出す（@liminalia/lang の scriptExportText / scriptExportHtml）。ファイルごとに本文とシーン見出しを話者名付きで抽出し、
 * プレーンテキスト（ルビは ｜親文字《よみ》）または HTML（<ruby> タグ、index.html の目次付き）で出力する。出力先の既定値は exports/script。
 * lines が true ならテキスト各行の先頭に .lim の行番号を付与する（HTML は常に行番号付き）。校正対象のため下書き（// lim: draft）も含め、
 * パック（packs/<フォルダ>/scenario）のシナリオも本体に続けて出力する。
 */
export function exportScriptText(project: Project, o: { format?: "text" | "html"; folder?: string; lines?: boolean; language?: "ja" | "en" } = {}): { folder: string; files: number; lines: number } {
  const format = o.format ?? "text";
  const folder = o.folder ?? resolve(project.root, "exports/script");
  const en = o.language === "en";
  const choiceLabel = en ? "Choice" : "選択肢";
  const scripts = projectScripts(project);
  for (const pack of projectPackScripts(project)) for (const [name, s] of pack.scripts) scripts.set(packScenarioPlace(pack.dir, name), s);
  mkdirSync(folder, { recursive: true });
  let lines = 0;
  const index: string[] = [];
  for (const [name, { script }] of scripts) {
    const path = join(folder, `${name}.${format === "html" ? "html" : "txt"}`);
    mkdirSync(dirname(path), { recursive: true });
    lines += scriptExportLines(script).filter((l) => l.kind !== "label").length;
    if (format === "html") {
      writeFileSync(path, scriptExportHtml(name, script, { lang: project.config.languages?.[0] ?? "ja", choiceLabel, title: project.config.title }));
      index.push(`<li><a href="${encodeURI(`${name}.html`)}">${name.replace(/&/g, "&amp;").replace(/</g, "&lt;")}.lim</a>${script.draft ? (en ? " (draft)" : "（下書き）") : ""}</li>`);
    } else writeFileSync(path, scriptExportText(name, script, { lines: o.lines === true, choiceLabel }));
  }
  if (format === "html") {
    const title = project.config.title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    writeFileSync(join(folder, "index.html"), `<!doctype html>\n<html lang="${project.config.languages?.[0] ?? "ja"}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n<style>body { font-family: serif; max-width: 44em; margin: 2em auto; padding: 0 1em; line-height: 1.9; color: #222; background: #fff; }</style>\n</head>\n<body>\n<h1>${title}</h1>\n<ul>\n${index.join("\n")}\n</ul>\n</body>\n</html>\n`);
  }
  return { folder, files: scripts.size, lines };
}

/** プロジェクトルートの packs/ 配下にあるパックディレクトリ一覧（pack.json を含むフォルダ）。 */
export function projectPacks(project: Project): string[] {
  const dir = join(project.root, "packs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, "pack.json")))
    .map((d) => join(dir, d));
}

/**
 * パックをビルド出力する（lim pack および lim build で使用）。packDir の pack.json、scenario、data、assets を out へコピーし、
 * pack.json に収録ファイル一覧（files）を追記して、本体シナリオに重ねたフローチャート（flow.json）を生成する。シナリオの構文エラーは problems に返す。
 */
export async function buildPack(project: Project, packDir: string, out: string): Promise<{ manifest: PackManifest; problems: string[] }> {
  const inputFile = (path: string) => {
    if (!containedPath(packDir, path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`パックに通常のファイルではない項目があります: ${path}`);
    }
    return path;
  };
  const manifest = JSON.parse(readFileSync(inputFile(join(packDir, "pack.json")), "utf8")) as PackManifest;
  if (typeof manifest.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(manifest.id)) throw new Error(`${join(packDir, "pack.json")} の id は英数字、_、- で書きます`);
  const files: NonNullable<PackManifest["files"]> = { scenario: [], data: [], assets: [] };
  const problems: string[] = [];
  const walk = (dir: string, base = ""): string[] => {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info) return [];
    if (!info.isDirectory() || !containedPath(packDir, dir)) throw new Error(`パックに通常のフォルダではない項目があります: ${dir}`);
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.name.startsWith(".")) return [];
      if (e.isDirectory()) return walk(join(dir, e.name), `${base}${e.name}/`);
      inputFile(join(dir, e.name));
      return [`${base}${e.name}`];
    });
  };
  if (lstatSync(out, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`パックの書き出し先にリンクは使えません: ${out}`);
  mkdirSync(out, { recursive: true });
  const write = (to: string, data: string | Buffer) => {
    if (!containedPath(out, to) || lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`パックの書き出し先にリンクは使えません: ${to}`);
    }
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data);
  };
  const copy = (from: string, to: string) => write(to, readFileSync(inputFile(from)));
  let speakers: string[] = [];
  try {
    speakers = readCast(project).speakers;
  } catch {
    // cast.json が読み取れない場合は話者リストを空としてパースする（設定エラー自体は lim check が報告する）
    speakers = [];
  }
  for (const f of walk(join(packDir, "scenario")).filter((f) => f.endsWith(".lim"))) {
    const name = f.slice(0, -".lim".length);
    const text = readFileSync(inputFile(join(packDir, "scenario", f)), "utf8");
    for (const d of parse(text, name, { speakers }).diagnostics) if (d.severity === "error") problems.push(`${name}.lim:${d.line} ${d.message}`);
    files.scenario.push(name);
    copy(join(packDir, "scenario", f), join(out, "scenario", f));
  }
  for (const f of walk(join(packDir, "data"))) {
    files.data.push(f);
    copy(join(packDir, "data", f), join(out, "data", f));
  }
  for (const f of walk(join(packDir, "assets"))) {
    files.assets.push(f);
    copy(join(packDir, "assets", f), join(out, "assets", f));
  }
  // キャスト定義（cast.json 全体）および翻訳ファイル（lang/<言語>.json）の上書きコピー
  if (existsSync(join(packDir, "cast.json"))) {
    files.cast = true;
    copy(join(packDir, "cast.json"), join(out, "cast.json"));
  }
  const lang = walk(join(packDir, "lang")).filter((f) => f.endsWith(".json") && !f.includes("/"));
  if (lang.length > 0) {
    files.lang = lang.map((f) => f.slice(0, -".json".length));
    for (const f of lang) copy(join(packDir, "lang", f), join(out, "lang", f));
  }
  const written: PackManifest = { ...manifest, files };
  write(join(out, "pack.json"), `${JSON.stringify(written, null, 2)}\n`);
  // 本体シナリオにパックを重ねたフローチャートを生成する（パックで分岐が追加・変更された場合にプレイヤーが参照する）
  write(join(out, "flow.json"), JSON.stringify(await projectFlow(project, [join(packDir, "scenario")])));
  return { manifest: written, problems };
}
