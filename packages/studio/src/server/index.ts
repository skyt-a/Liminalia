import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Project } from "@liminalia/project";
import type { Plugin, ViteDevServer } from "vite";
import { LAN_PROXY_HEADER, STUDIO_API, STUDIO_EVENT, STUDIO_PAGE, STUDIO_PLUGIN_API, STUDIO_WINDOW_HEADER, type StudioEvent, type Sweep } from "../protocol.ts";
import { agentsApi } from "./agents.ts";
import { DataStore } from "./data-store.ts";
import { DraftCache } from "./draft-cache.ts";
import { rememberLanguage } from "./errors-en.ts";
import { installPlugin } from "./manage-catalog.ts";
import { servePlaceholder } from "./missing-placeholder.ts";
import { phoneEvents } from "./phone-events.ts";
import { PlayFromStore } from "./play-from.ts";
import { PluginHost } from "./plugin-host.ts";
import { REVIEWS_DIR } from "./reviews.ts";
import { handleAgentRoutes } from "./routes/agents.ts";
import { handleAssetRoutes } from "./routes/assets.ts";
import { handlePhonePreRoute, handlePhoneRoutes } from "./routes/phone.ts";
import { handlePreviewPreRoute, handlePreviewRoutes } from "./routes/preview.ts";
import { handleProjectRoutes } from "./routes/project.ts";
import { json, pluginStamp, sameOrigin, send, UNHANDLED, type RouteContext } from "./routes/shared.ts";
import { statusOf } from "./stream.ts";
import { isOwnSharedWrite, readStudioState, STUDIO_SHARED_FILE } from "./studio-state.ts";
import { StudioError, StudioWorkspace } from "./workspace.ts";

export { installPlugin };
export { HISTORY_DIR, HISTORY_KEEP, setSweepPause, StudioWorkspace, StudioError, categoryOf, hashText, writeAtomic } from "./workspace.ts";
// MCP の fmt ツールが StudioWorkspace の書き込み経路を通らないパック内シナリオの変更前バージョンを同じ履歴ディレクトリに残すために再エクスポート
export { keepVersion } from "./versions.ts";
// CLI の MCP サーバー（packages/cli/src/mcp-studio.ts）が Studio と同一のバリデーション規則・変更履歴でプロジェクトを読み書きするための再エクスポート
export { setScreenTable, setScreenTemplateRules } from "./screens.ts";
export { assetUsage, configPartHash, listVariables, readSettings, readTranslation, renameAsset, replaceAsset, renameCast, renameMacro, renameScenario, renameVariable, setSettings, setUiStringTable, setVariable, translationContext, writeTranslation } from "./manage.ts";
export { renameLabel } from "./labels.ts";
export { englishServerText } from "./errors-en.ts";
export { searchProject } from "./search.ts";
export { textReport } from "./stats.ts";

/**
 * Liminalia Studio 開発サーバー（`lim studio`・`lim dev` 専用、ビルド成果物には含まれない）。API 型定義は `../protocol.ts` を参照。
 *
 *   GET  STUDIO_PAGE                      Studio クライアント画面（packages/web/studio.html）
 *   GET  STUDIO_API/project               ProjectInfo
 *   GET  STUDIO_API/file?file=            FileText
 *   PUT  STUDIO_API/file                  WriteRequest → WriteResult（200、保存後の全体チェック結果付き）・WriteConflict（409）
 *   POST STUDIO_API/search                SearchRequest → SearchResult（全文検索: 本文限定・正規表現・かな同一視・大小文字区別。./search.ts）
 *   GET  STUDIO_API/history?file=         HistoryEntry[]（新しい順）
 *   GET  STUDIO_API/history/item?file=&id=  FileText（指定バージョンの内容）
 *   POST STUDIO_API/check                 CheckResult
 *   POST STUDIO_API/coverage              CoverageResult（body `{ runs }` でエントリおよび各ファイルの試行上限を指定可、既定 8）
 *   GET  STUDIO_API/sweep?file=[&from=&to=]  Sweep（from・to で行範囲絞り込み可、対応時は gzip 圧縮）
 *   GET  STUDIO_API/sweep/stage?file=     StageTrack（ステージ状態トラック、ファイル全体、対応時は gzip 圧縮）
 *   GET  STUDIO_API/sweep/reach?file=&line=[&from=&to=]  SweepReach（指定行へ到達した時点の状態。現在ルートで未到達なら到達ルートを探索して再計算。
 *                                         別行のリクエスト・.lim 更新・切断時は探索を中断して cancelled を返す）
 *   POST STUDIO_API/reload                ReloadResult（外部変更の再読み込み。設定やコマンドプラグイン変更時はサーバー再起動を要求）
 *   GET  STUDIO_API/import-report         ImportReportSummary | null（インポートレポートの未対応件数と先頭項目。./import-report.ts）
 *   GET  STUDIO_API/data?name=            DataText（プロジェクトの data/*.json。プラグイン画面用）
 *   PUT  STUDIO_API/data                  DataWriteRequest → `{ ok: true, … }`（200）・`{ ok: false, current }`（409）
 *   POST STUDIO_API/asset?kind=&path=[&overwrite=1]  body はバイナリ本体 → AssetUploadResult（同名既存時は 409）
 *   GET  STUDIO_API/assets/list           AssetFolderListing[]（素材カテゴリ別のファイルサイズ・サブフォルダ一覧）
 *   GET  STUDIO_API/assets/usage          AssetUsage（各素材の使用箇所マップ）
 *   POST STUDIO_API/assets/rename         AssetRenameRequest → AssetRenameResult（参照元のシナリオ行・キャスト定義も一括更新）
 *   POST STUDIO_API/assets/trash          AssetTrashRequest → AssetTrashResult（.liminalia/trash へ移動）
 *   POST STUDIO_API/assets/trash-many     AssetTrashManyRequest → AssetTrashResult（複数素材を単一 ID でまとめてゴミ箱へ移動）
 *   POST STUDIO_API/assets/restore        `{ id }` → `{ restored }`（ゴミ箱から復元）
 *   GET  STUDIO_API/trash                 TrashEntry[]（ゴミ箱一覧、新しい順）
 *   GET  STUDIO_API/voices                VoiceList（台詞行ごとのボイスファイル対応と収録状態、`lim voice-script` と同基準）
 *   POST STUDIO_API/assets/folder         `{ kind, path }` → `{ ok: true }`（素材カテゴリ内にサブフォルダを作成）
 *   POST STUDIO_API/files/create          `{ file, text? }`（新規シナリオ作成、既存時は 409）
 *   POST STUDIO_API/assets/requests       → AssetRequestsResult（未揃い素材の依頼表を exports/asset-requests.csv に出力。./asset-requests.ts）
 *   GET  STUDIO_API/assets/requests.csv   素材依頼表の CSV ダウンロード（`?lang=en` で英語ヘッダ）
 *   POST STUDIO_API/assets/samples        → SampleAssetsResult（テンプレート同梱の CC0 サンプル素材をコピー、同名既存はスキップ。./samples.ts）
 *   POST STUDIO_API/files/duplicate       `{ from, to }`（シナリオ複製）
 *   POST STUDIO_API/files/rename          `{ from, to }` → ScenarioRenameResult（ジャンプ先参照も一括更新）
 *   POST STUDIO_API/labels/rename         `{ file, from, to }` → LabelRenameResult（シーン名と全参照箇所を一括更新）
 *   GET  STUDIO_API/map/cast              SceneCast（シーン別の話者一覧、フローチャートのキャラクター絞り込み用）
 *   GET  STUDIO_API/macro/uses?name=      MacroUse[]（指定マクロの呼び出し行一覧。./macros.ts）
 *   GET  STUDIO_API/coverage              CoverageResult | null（前回実行した全ルートテスト結果、.liminalia/coverage.json）
 *   POST STUDIO_API/coverage/stream       `{ runs? }` → CoverageEvent の NDJSON ストリーム（進捗と結果）
 *   POST STUDIO_API/scenes/move           `{ file, labels, to }` → SceneMoveResult（シーンを別ファイルへ移動しジャンプ先も更新）
 *   POST STUDIO_API/files/trash           `{ file }` → AssetTrashResult（シナリオをゴミ箱へ移動、復元は /assets/restore）
 *   GET  STUDIO_API/settings / POST /settings  `{ settings, hash }` / `{ settings, baseHash }` → `{ ok, hash, restart }`（liminalia.json の基本・ビルド設定）
 *   GET  STUDIO_API/extra / POST /extra     `{ extra, hash }` / `{ extra, baseHash }` → PartWrite（おまけ設定 extra、GET はシナリオ登場画像 shown も返却）
 *   GET  STUDIO_API/i18n                  TranslationStatus（対応言語と翻訳進捗）
 *   GET  STUDIO_API/i18n/file?lang=       TranslationView（現在のシナリオに同期した翻訳データと hash）／PUT `{ lang, file, baseHash }` → PartWrite
 *   POST STUDIO_API/i18n/languages        `{ languages, baseHash }` → PartWrite（liminalia.json の languages 更新）
 *   POST STUDIO_API/i18n/export           `{ lang, format: csv|xliff }` → `{ path }`（exports/translation に書き出して開く）
 *   POST STUDIO_API/i18n/import           `{ lang, text }` → `{ applied, changedSource, unknown }`（CSV/XLIFF の翻訳をインポート）
 *   POST STUDIO_API/voice-script          → `{ folder, lines, speakers, missing }`（収録用の台本を exports/voice-script に書き出して開く）
 *   GET  STUDIO_API/plugins / POST /plugins  PluginList／`{ plugins, baseHash }` → PartWrite（liminalia.json の plugins、再起動後に反映）
 *   POST STUDIO_API/plugins/create        `{ name, parts }` → `{ spec }`（plugins/<name> にプラグイン雛形を生成して登録）
 *   POST STUDIO_API/plugins/update        `{ spec, name?, description? }`（ローカルプラグインの package.json 更新）
 *   POST STUDIO_API/plugins/reveal        `{ spec }`（ローカルプラグインのフォルダを OS ファイラで開く）
 *   GET  STUDIO_API/plugins/catalog       CatalogPluginInfo[]（公式プラグインカタログと導入状態。./catalog.ts）
 *   POST STUDIO_API/plugins/install       `{ id }` → CatalogInstallResult（plugins/<id> に導入・更新）
 *   GET  STUDIO_API/plugins/guides        PluginGuideSummary[]（導入ガイド付きプラグインの進捗一覧。./plugin-guide.ts）
 *   GET  STUDIO_API/plugins/guide?spec=   PluginGuideResult | null（導入ガイド本文・画像・ステップ達成状態）
 *   POST STUDIO_API/plugins/guide/step    `{ spec, step, done }` → PluginGuideResult（手動ステップの完了記録、.liminalia/plugin-guides.json）
 *   POST STUDIO_API/plugins/guide/reveal  `{ spec, step }`（ファイル配置ステップのディレクトリを作成して開く）
 *   GET  STUDIO_API/plugins/catalog/guide?id=  ShownGuide | null（公式プラグイン詳細ページのガイド情報）
 *   GET  STUDIO_API/ui                    `{ ui, hash }`（liminalia.json の ui 設定）
 *   POST STUDIO_API/ui                    `{ ui, baseHash }` → PartWrite（スキーマ不正は 400、空なら削除）
 *   （settings・extra・ui・i18n/file・i18n/languages・plugins の更新は、読み取り後に該当セクションが外部変更されていれば書き込まず 409 で現在値を返す）
 *   GET  STUDIO_API/command-defaults      `{ defaults }`（liminalia.json の commandDefaults、コマンド既定値）
 *   POST STUDIO_API/command-defaults      `{ defaults }`（未知コマンド・引数・型不一致は 400、空なら削除）
 *   GET  STUDIO_API/ui/themes             UiThemePreset[]（組み込みテーマおよびプロジェクト内カスタムテーマ一覧）
 *   GET  STUDIO_API/screens               ScreenInfo[]（標準画面一覧とプレビュー可否、setScreenTable で注入）
 *   GET  STUDIO_API/screens/rules         ScreenTemplateRules | null（テンプレートカスタマイズ可能な画面規則、setScreenTemplateRules で注入）
 *   GET  STUDIO_API/screens/files?screen= ScreenFiles（カスタムテンプレート・画面 JS・登録状態・競合プラグイン情報。./screen-files.ts）
 *   GET  STUDIO_API/screens/diff?screen=  ScreenDiffInfo（標準テンプレートとの差分、`lim screens diff` 相当）
 *   POST STUDIO_API/screens/copy          `{ screen, parts? }` → ScreenCopyResult（標準テンプレートをコピーして登録、`lim screens copy` 相当）
 *   POST STUDIO_API/screens/script        `{ screen }` → `{ file, text }`（画面 JS の雛形を生成、`lim screens js` 相当）
 *   PUT  STUDIO_API/screens/file          `{ screen, kind, text, before }`（テンプレートまたは画面 JS を保存、競合時は 409）
 *   POST STUDIO_API/screens/reset         `{ screen }` → ScreenResetResult（標準画面に戻し既存ファイルはリネーム退避、`lim screens reset` 相当）
 *   POST STUDIO_API/ui/theme              `{ id }` のテーマを適用（素材コピー＋ui 更新）し `{ ui }` を返す
 *   POST STUDIO_API/ui/theme/save         `{ name, overwrite? }` 現在の外観を `themes/<id>/theme.json` に保存 → ThemeSaveResult（同名既存時は 409）
 *   POST STUDIO_API/ui/theme/trash        `{ id }` カスタムテーマを `.liminalia/trash/` へ移動 → AssetTrashResult
 *   GET  STUDIO_API/ui/css                `{ file, text, assets? }`（画面エディタ・CSS エディタが編集するプロジェクト CSS ファイル）
 *   PUT  STUDIO_API/ui/css                `{ text, before, file? }`（CSS ファイルを保存、未登録時は作成して `ui.css` に追加、競合時は 409）
 *   POST STUDIO_API/ui/css-rule           `{ edits }` セレクタ・プロパティ単位で CSS ルールを更新 → `{ file, text }`
 *   GET  STUDIO_API/variables             VariableInfo[]（シナリオ内の使用変数と初期値一覧）
 *   POST STUDIO_API/variables/set         `{ path, value, create?: true }` または `{ path, remove: true }`（liminalia.json の variables 更新）
 *   POST STUDIO_API/variables/rename      `{ from, to }` → `{ files }`（シナリオ内の変数参照と初期値キーを一括改名）
 *   POST STUDIO_API/macros/rename         `{ from, to, file? }` → MacroRenameResult（`@define`・呼び出し・`{@マクロ}`・commandDefaults を一括改名）
 *   GET  STUDIO_API/cast/usage            CastUsage（キャスト ID・話者名の使用箇所集計）
 *   GET  STUDIO_API/cast/lines            `?speaker=&speaker=` → SpeakerLine[]（指定話者の全台詞一覧、ファイル順）
 *   POST STUDIO_API/cast/rename           CastRenameRequest → CastRenameResult（シナリオ参照と cast.json を一括改名）
 *   GET  STUDIO_API/part-file?part=       FileText（設定ファイル生テキスト、`"@config"` は liminalia.json、`"@lang/<言語>"` は翻訳ファイル）
 *   PUT  STUDIO_API/part-file             PartFileWriteRequest → PartFileWrite（Undo・履歴復元用、競合時は 409）
 *   GET  STUDIO_API/part-file/history?part=  HistoryEntry[]（設定ファイルの変更履歴、新しい順）
 *   GET  STUDIO_API/part-file/history/item?part=&id=  FileText（履歴 1 件の内容、`id=current` なら現在値）
 *   GET  STUDIO_API/cast/backups          HistoryEntry[]（cast.json のバックアップ履歴、新しい順）
 *   GET  STUDIO_API/cast/backups/item     `?id=` → FileText（cast.json 履歴 1 件の内容、`id=current` なら現在値）
 *   GET  STUDIO_API/studio-state          StudioState（共有設定は `.liminalia/shared.json`、個人設定は `.liminalia/studio.json`）／PUT `{ state }`
 *   GET  STUDIO_API/reviews               ReviewList（`reviews/` 配下のレビュースレッド一覧と投稿者名）
 *   POST STUDIO_API/reviews               ReviewAction → ReviewList（コメント追加・返信・解決・削除・行再紐付け）
 *   POST STUDIO_API/reviews/import        `{ files: { name, data }[] }` → FeedbackImportResult（テストプレイ版のフィードバックを取り込む。./reviews.ts）
 *   GET  STUDIO_API/reviews/shot          `?path=shots/…` レビューコメント添付スクリーンショットの取得
 *   POST STUDIO_API/reviews/shot          `{ id, comment, show, cast? }` → ReviewList（プレビュー画面を撮影してレビューコメントに添付）
 *   *    STUDIO_API/plugin/<name>/<path>  プラグインの `"./studio-server"` ルート（../server-plugin.ts、`STUDIO_PLUGIN_HEADER` 必須）
 *   GET  STUDIO_API/stats                 TextReport（文字数統計と表記ゆれ候補）
 *   POST STUDIO_API/stats/ignore          `{ id }`（表記ゆれペアを `liminalia.json` の `stats.variants.ignore` に追加）
 *   POST STUDIO_API/stats/unignore        `{ id }`（表記ゆれ除外を解除）
 *   POST STUDIO_API/shot                  ShotRequest → ShotResult（ステージ画面を作品解像度で撮影し `exports/shots` に保存。./shot.ts）
 *   GET  STUDIO_API/shots/file?name=      `exports/shots` 内の PNG ダウンロード
 *   POST STUDIO_API/shot/play             `{ start?, skip?, title?, lang? }` → PNG（`lim shot` 相当のメモリ上撮影、MCP の screenshot 用）
 *   GET  STUDIO_API/server                `{ root, pid }`（ワークスペース初期化を待たず即答、MCP からの起動中 Studio 検出用。./running.ts）
 *   POST STUDIO_API/play-from             PlayFromOffer → `{ id }`（VS Code 拡張機能等が構築した「ここから遊ぶ」一時セーブを登録。./play-from.ts）
 *   GET  STUDIO_API/play-from?id=&start=[&skip=]  一時セーブを localStorage に書き込んでプレイヤーへリダイレクトする中継ページ
 *   POST STUDIO_API/voice-lock            → VoiceLockResult（連番ボイス番号を固定、`lim voice-lock` 相当。./voice-lock.ts）
 *   POST STUDIO_API/regress               `{ update?, threshold? }` → RegressEvent の NDJSON ストリーム（`lim regress` 相当のビジュアルリグレッション。./regress.ts）
 *   GET  STUDIO_API/regress/file?kind=&name=  `.liminalia/regress` の baseline・current・diff PNG 取得
 *   POST STUDIO_API/profile               ProfileRequest → ProfileEvent の NDJSON ストリーム（`lim profile` 相当のパフォーマンス計測。./profile.ts）
 *
 * スクリーンショット撮影とパフォーマンス計測では、ヘッドレスブラウザ（./browser.ts、`lim studio` は Playwright + Chromium、デスクトップ版は内蔵 Electron）で
 * この開発サーバーのプレイヤーを開く。Chromium 未検出時は `CHROMIUM_MISSING_STATUS` を返す。
 *
 * シナリオディレクトリ・`cast.json`・データディレクトリを監視し、外部変更を Vite WebSocket のカスタムイベント `STUDIO_EVENT` でクライアントへ配信する。
 * 素材ディレクトリも監視し、ファイルの増減時に `assets-changed` を通知する。
 * 変更系リクエストは立ち絵調整サーバー（`packages/web/src/caster/server.ts`）と同様に同一オリジンからのリクエストのみを受け付ける。
 */
/**
 * Studio の HTML のパスを返す。npm 版の lim など、src/client を同梱していない環境では null を返す。
 * スマホ版は Service Worker 内でこのモジュールを実行する（`import.meta.url` が `file:` ではない）ため、モジュール読み込み時ではなく呼び出し時に解決し、
 * `file:` 以外は null を返す。また公開パッケージ収集スクリプト（`scripts/npm-pack-public.mjs` の `packageItems`）が静的追跡する
 * `new URL("…", import.meta.url)` 形式を避けて動的に解決する。
 */
export function studioHtmlPath(): string | null {
  if (!import.meta.url.startsWith("file:")) return null;
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "studio.html");
  return existsSync(path) ? path : null;
}

/** Studio クライアントが同梱されていない環境で返す案内 HTML ページ（日本語以外のブラウザでは英語表示）。 */
export function studioMissingPage(lang: "ja" | "en"): string {
  const [title, body] =
    lang === "en"
      ? ["Liminalia Studio isn't included", "This lim doesn't include the authoring screen (Liminalia Studio). Use the Liminalia Studio app, or write <code>.lim</code> files in your editor and play them on the game page that <code>lim dev</code> shows."]
      : ["制作画面は入っていません", "この lim には制作画面（Liminalia Studio）が入っていません。制作アプリ（Liminalia Studio）を使うか、エディタで <code>.lim</code> を書いて、<code>lim dev</code> が出すゲームのページで遊んでください。"];
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p><p><a href="https://liminalia.skyta.dev/${lang === "en" ? "en/" : ""}download/">Liminalia Studio</a></p></body></html>`;
}

const languageOf = (req: IncomingMessage): "ja" | "en" => (/^ja\b/i.test(String(req.headers["accept-language"] ?? "ja")) ? "ja" : "en");

// 第 2 引数 _webRoot は旧実装で studio.html の解決に使っていた互換引数（packages/web/vite.config.ts とのシグネチャ維持用）
export function studioServer(project: Project, _webRoot: string, { officialPlugins = true }: { officialPlugins?: boolean } = {}): Plugin {
  let workspace: Promise<StudioWorkspace> | null = null;
  /** 起動時に読み込んだカスタムコマンドプラグインのタイムスタンプ署名（リロード時にサーバー再起動が必要か判定する用）。 */
  let plugins: string | null = null;
  const data = new DataStore(project);
  const playFrom = new PlayFromStore();
  const drafts = new DraftCache();
  const packedRanges = new WeakMap<Sweep, { range: string; json: string; gzip: () => Promise<Buffer> }>();
  const checkReplies = new WeakMap<ReturnType<StudioWorkspace["check"]>, { json: string; gzip: () => Promise<Buffer> }>();
  /** クライアントへ StudioEvent をブロードキャストする関数（configureServer で Vite WebSocket に接続）。 */
  const phones = phoneEvents();
  let announce: (e: StudioEvent) => void = () => undefined;
  /**
   * ワークスペース初期化 Promise をキャッシュする。読み込みに失敗した場合はキャッシュを破棄し、ユーザーが `cast.json` やマージコンフリクトを修正した次のリクエストで再試行できるようにする
   * （以前は失敗した Promise も保持し続けていたため、サーバー再起動まで `POST /reload` を含む全リクエストが失敗していた）。
   */
  const remember = (p: Promise<StudioWorkspace>): Promise<StudioWorkspace> => {
    const kept: Promise<StudioWorkspace> = p.catch((e: unknown) => {
      if (workspace === kept) workspace = null;
      throw e;
    });
    workspace = kept;
    return kept;
  };
  /** AI 連携サービス（server/agents.ts）。タスク状態が変化するたびにクライアントへ WebSocket 通知を送る。 */
  const agents = agentsApi(project, () => open(), (task) => announce({ type: "agent-task", task }));
  const routinesState = () => {
    const state = readStudioState(project, { migrate: false });
    const approvedReviews = (state.aiRoutines ?? []).filter((r) => agents.access.allowed(r, state.aiInstructions ?? "")).map((r) => r.id);
    return { ...agents.routines().state(), approvedReviews };
  };
  const REQUEST_ID_TTL_MS = 120_000;
  const REQUEST_ID_MAX = 128;
  const recentRequests = new Map<string, { expiresAt: number; promise: Promise<import("@liminalia/editor/agent-types").TaskRecord[]> }>();
  const runIdempotent = (
    scope: string,
    rawId: unknown,
    work: () => Promise<import("@liminalia/editor/agent-types").TaskRecord[]>,
  ): Promise<import("@liminalia/editor/agent-types").TaskRecord[]> => {
    const id = typeof rawId === "string" && /^[\w:-]{4,128}$/.test(rawId) ? rawId : null;
    if (!id) return work();
    const now = Date.now();
    for (const [k, v] of recentRequests) {
      if (v.expiresAt <= now) recentRequests.delete(k);
    }
    const key = `${scope}:${id}`;
    const hit = recentRequests.get(key);
    if (hit) return hit.promise;
    while (recentRequests.size >= REQUEST_ID_MAX) {
      const firstKey = recentRequests.keys().next().value;
      if (firstKey === undefined) break;
      recentRequests.delete(firstKey);
    }
    const promise = work().catch((e: unknown) => {
      recentRequests.delete(key);
      throw e;
    });
    recentRequests.set(key, { expiresAt: now + REQUEST_ID_TTL_MS, promise });
    return promise;
  };
  /** サーバーログ出力関数（configureServer で Vite ロガーへ接続）。 */
  let note: (text: string) => void = (text) => console.warn(text);
  const open = () => {
    if (workspace) return workspace;
    const started = Date.now();
    return remember(
      StudioWorkspace.open(project, { preload: true }).then((ws) => {
        plugins ??= pluginStamp(project);
        ws.announce = (e) => announce(e);
        // 初回ワークスペース読み込みが閾値を超えた場合はフェーズ別の所要時間をログ出力する（デスクトップ版は応答完了まで起動画面で待機するため）
        const total = Date.now() - started;
        if (total >= SLOW_OPEN_MS) {
          const own = ws.openTimes.plugins + ws.openTimes.files;
          note(`Studio: プロジェクトを開くのに ${seconds(total)} 秒かかりました（プラグインの読み込み ${seconds(ws.openTimes.plugins)} 秒、ファイルの読み込み ${seconds(ws.openTimes.files)} 秒、ほかの処理を待った時間 ${seconds(Math.max(0, total - own))} 秒）`);
        }
        return ws;
      }),
    );
  };
  let host: PluginHost | null = null;
  /** パフォーマンス計測の実行中フラグ（同時実行は 1 件に制限）。 */
  const profiling = { active: false };
  return {
    name: "liminalia-studio",
    apply: "serve",
    async closeBundle() {
      drafts.close();
      await agents.close();
      phones.close();
      await host?.dispose();
    },
    configureServer(server) {
      announce = (e) => {
        // AI 依頼の内容はゲーム用ポートと共有する HMR へ流さない。
        if (e.type !== "agent-task") server.ws.send({ type: "custom", event: STUDIO_EVENT, data: e });
        phones.publish(e);
      };
      note = (text) => {
        try {
          server.config.logger.warn(text, { timestamp: true });
        } catch {
          // Vite ロガーを持たないテスト用モックサーバーでは標準エラーへ出力する
          console.warn(text);
        }
      };
      // プレイヤーからリクエストされた未作成画像に対してプレースホルダー SVG を返すミドルウェア（プレビュー・テストプレイ専用。./missing-placeholder.ts）
      server.middlewares.use((req, res, next) => {
        if (!servePlaceholder(project, req, res)) next();
      });
      watch(server, project, open, data, announce);
      host = new PluginHost({
        project,
        workspace: open,
        data,
        load: (entry) => server.ssrLoadModule(entry),
        send: announce,
        log: (text) => server.config.logger.info(text),
        error: (text) => server.config.logger.error(text),
        ...(agents.enabled ? { agents: agents.forPlugins() } : {}),
      });
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.replace(/\/$/, "");
        rememberLanguage(req, res);
        const handle = async () => {
          if (req.method === "GET" && path === STUDIO_PAGE) {
            // Studio クライアント（src/client）が非同梱の公開 npm 環境ではデスクトップ版アプリの案内ページを返す
            const studioHtml = studioHtmlPath();
            if (!studioHtml) return send(res, 404, studioMissingPage(languageOf(req)), "text/html; charset=utf-8");
            const html = readFileSync(studioHtml, "utf8");
            return send(res, 200, await server.transformIndexHtml(url.pathname, html, req.url), "text/html; charset=utf-8");
          }
          if (!path.startsWith(`${STUDIO_API}/`)) return next();
          if (!sameOrigin(req)) return json(res, 403, { error: "別のオリジンからは使えません" });
          if (await handlePreviewPreRoute(req, res, url, path, project, playFrom)) return;
          if (handlePhonePreRoute(req, res, url, path, phones)) return;
          if (path.startsWith(`${STUDIO_PLUGIN_API}/`)) return host!.handle(req, res, path.slice(STUDIO_PLUGIN_API.length), url.searchParams);
          if (req.method === "GET" && path === `${STUDIO_API}/server`) return json(res, 200, { root: project.root, pid: typeof process === "undefined" ? null : process.pid });
          const remote = req.headers[LAN_PROXY_HEADER] === "1";
          const route = `${req.method ?? "GET"} ${path.slice(STUDIO_API.length)}`;
          const ws = await open();
          const windowId = req.headers[STUDIO_WINDOW_HEADER];
          const as = <T>(fn: () => T): T => ws.as(typeof windowId === "string" && windowId !== "" ? windowId : undefined, fn);
          const file = () => {
            const f = url.searchParams.get("file");
            if (!f) throw new StudioError(400, "file を指定してください");
            return f;
          };
          const ctx: RouteContext = {
            req, res, url, route, remote, windowId, project, officialPlugins, server, ws, as, file,
            data, playFrom, drafts, packedRanges, checkReplies, phones, agents, routinesState, runIdempotent,
            announce, note, remember,
            plugins, profiling,
          };
          for (const router of [handlePreviewRoutes, handleAssetRoutes, handleAgentRoutes, handlePhoneRoutes, handleProjectRoutes]) {
            if ((await router(ctx)) !== UNHANDLED) return;
          }
          return json(res, 404, { error: `${route} はありません` });
        };
        handle().catch((e: Error) => json(res, e instanceof StudioError ? e.status : statusOf(e), { error: e.message }));
      });
    },
  };
}

/**
 * サーバー起動時点で未作成だったディレクトリやファイル（`reviews/`・`lang/`・`voice-lock.json`・`data/`・`assets/` など）が後から作成された際にウォッチャーへ追加し、
 * `created` コールバックで既存内容を通知する。Vite の chokidar は監視開始時点で存在しない親ディレクトリ配下の新規ファイル作成を通知しないため、
 * 作成されるまで `LATER_POLL_MS` 間隔でポーリングして監視対象へ登録する。
 */
function watchLater(server: ViteDevServer, paths: readonly string[], created: (path: string) => void): void {
  const missing = new Set<string>();
  for (const path of paths) {
    if (existsSync(path)) server.watcher.add(path);
    else missing.add(path);
  }
  if (missing.size === 0) return;
  const timer = setInterval(() => {
    for (const path of missing) {
      if (!existsSync(path)) continue;
      missing.delete(path);
      server.watcher.add(path);
      created(path);
    }
    if (missing.size === 0) clearInterval(timer);
  }, LATER_POLL_MS);
  // このポーリングタイマーが開発サーバープロセスの終了を妨げないよう unref する
  (timer as { unref?: () => void }).unref?.();
}

/** 未作成ディレクトリの出現を確認するポーリング間隔（ミリ秒）。 */
const LATER_POLL_MS = 1000;

/** 変更通知のあと、続きの書き込みがないか読み直すまでの時間（ミリ秒）。監視側が連続した変更を捨てる 50 ms より長くする。 */
const SETTLE_MS = 200;

/** シナリオディレクトリ・`cast.json`・素材ディレクトリ等を監視し、外部変更をクライアントへ WebSocket 通知する。 */
function watch(server: ViteDevServer, project: Project, open: () => Promise<StudioWorkspace>, data: DataStore, send: (e: StudioEvent) => void): void {
  server.watcher.add([project.paths.scenario, project.paths.cast]);
  // データディレクトリが後から作成されたら配下の初期データファイル群の変更通知を送る
  watchLater(server, [project.paths.data], (dir) => {
    for (const name of readdirSync(dir, { recursive: true }) as string[]) {
      const e = data.changed(join(dir, name));
      if (e) send(e);
    }
  });
  void open().then((ws) => {
    ws.enableAssetListCache();
    watchLater(server, [project.paths.assets, ...ws.assetFolders().map((f) => join(project.paths.assets, f))], () => {
      ws.forgetAssets();
      send({ type: "assets-changed" });
    });
  });
  // 診断処理が参照したカスタム画面関連ファイル（プロジェクト CSS・`@import` 先・`url()` 参照先・画面テンプレート・画面 JS）をウォッチャーへ登録し、
  // 変更時に再チェックと画面プレビュー更新をデバウンス通知する。
  // 未存在のパスも watchLater を介さず直接登録する（標準画面リセット後の ⌘Z 復元時にカスタムテンプレートが即座にプレビューへ反映されるようにするため）
  let screensTimer: ReturnType<typeof setTimeout> | null = null;
  const screensChanged = () => {
    if (screensTimer) clearTimeout(screensTimer);
    screensTimer = setTimeout(() => send({ type: "screens-changed" }), 200);
  };
  void open().then((ws) => {
    ws.onCheckedFiles = (files) => server.watcher.add([...files]);
    if (ws.checkedProjectFiles().length > 0) ws.onCheckedFiles(ws.checkedProjectFiles());
  });
  const inScope = (path: string) => path === project.paths.cast || (path.startsWith(project.paths.scenario) && path.endsWith(".lim"));
  /** フォルダ単位のコピー等で素材が連続追加された際に通知を 1 回にまとめるデバウンスタイマー。 */
  let assetsTimer: ReturnType<typeof setTimeout> | null = null;
  let changedAssets: Set<string> | null = new Set();
  const configFile = join(project.root, "liminalia.json");
  server.watcher.add(configFile);
  // 翻訳ファイルや `voice-lock.json` の変更時は再チェックを通知する。`voice-lock.json` が変更（または新規作成）された場合は
  // 現在位置で再生されるボイス番号も変わるため variables-changed でステージ状態の再計算も促す
  const voiceLockChanged = () => void open().then((ws) => send(ws.variablesChanged() ? { type: "variables-changed" } : { type: "config-changed" }));
  watchLater(server, [project.paths.lang, project.paths.voiceLock], (path) => (path === project.paths.voiceLock ? voiceLockChanged() : send({ type: "config-changed" })));
  const checkInput = (path: string) => path === project.paths.voiceLock || (path.startsWith(`${project.paths.lang}${sep}`) && path.endsWith(".json"));
  // レビューコメントの変更監視（Studio 自身の書き込みと Git 経由の外部取り込みの双方をデバウンス通知）
  const reviews = join(project.root, REVIEWS_DIR);
  watchLater(server, [reviews], () => send({ type: "reviews-changed" }));
  let reviewsTimer: ReturnType<typeof setTimeout> | null = null;
  // Studio 共有メタデータの変更監視（Git で取り込まれた共同制作者のシーンマークや顔切り抜き設定など）
  const sharedState = join(project.root, STUDIO_SHARED_FILE);
  watchLater(server, [sharedState], () => send({ type: "studio-state-changed" }));
  /** ファイルが存在しなければ null。権限などで確認できないときは削除と区別して undefined を返す。 */
  const fileStamp = (path: string): string | null | undefined => {
    try {
      const s = statSync(path, { throwIfNoEntry: false });
      return s ? `${s.ino}:${s.size}:${s.mtimeMs}` : null;
    } catch (error) {
      server.config.logger.error(`Studio: ${path} のファイル情報を取得できません: ${error}`);
      return undefined;
    }
  };
  const readScenario = (path: string) =>
    void open()
      .then((ws) => {
        const e = ws.changed(path);
        if (e) send(e);
      })
      .catch((e: Error) => server.config.logger.error(`Studio: ${path} の変更を読み込めません: ${e.message}`));
  /** 変更直後のシナリオを読み直すタイマー（ファイルパスごと）。 */
  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  server.watcher.on("all", (event, path) => {
    if (["add", "change", "unlink"].includes(event) && path.startsWith(`${reviews}${sep}`) && path.endsWith(".json")) {
      if (reviewsTimer) clearTimeout(reviewsTimer);
      reviewsTimer = setTimeout(() => send({ type: "reviews-changed" }), 200);
      return;
    }
    if (["add", "change", "unlink"].includes(event) && path === sharedState) {
      if (!isOwnSharedWrite(path)) send({ type: "studio-state-changed" });
      return;
    }
    if (event === "change" && path === configFile) {
      void open().then((ws) => {
        // 変数初期値などが変わった場合は現在位置の再計算を促し、その他の設定変更（check.severity・languages・extra など）は構文チェックのみ再実行させる
        send(ws.variablesChanged() ? { type: "variables-changed" } : { type: "config-changed" });
      });
      return;
    }
    // カスタム画面関連ファイルの変更通知（素材ディレクトリ内のファイルであれば後続の素材一覧更新処理もそのまま通す）
    if (["add", "change", "unlink"].includes(event) && !inScope(path)) void open().then((ws) => ws.screenFileChanged(path) && screensChanged());
    if (["add", "change", "unlink"].includes(event) && checkInput(path)) {
      if (path === project.paths.voiceLock) voiceLockChanged();
      else send({ type: "config-changed" });
      return;
    }
    if (["add", "change", "unlink"].includes(event) && path.startsWith(project.paths.data)) {
      const e = data.changed(path);
      if (e) {
        void open().then((ws) => ws.forgetData());
        send(e);
      }
      return;
    }
    if ((event === "add" || event === "unlink" || event === "change" || event === "addDir" || event === "unlinkDir") && (path === project.paths.assets || path.startsWith(project.paths.assets + sep)) && !inScope(path)) {
      void open().then((ws) => {
        if (event === "addDir" || event === "unlinkDir") {
          ws.forgetAssets();
          changedAssets = null;
        } else {
          if (!ws.assetsChanged(path)) return;
          changedAssets?.add(relative(project.paths.assets, path).split(sep).join("/"));
          if (changedAssets && changedAssets.size > 256) changedAssets = null;
        }
        if (assetsTimer) clearTimeout(assetsTimer);
        assetsTimer = setTimeout(() => {
          send({ type: "assets-changed", ...(changedAssets ? { paths: [...changedAssets] } : {}) });
          changedAssets = new Set();
        }, 300);
      });
      return;
    }
    if (!["add", "change", "unlink"].includes(event) || !inScope(path)) return;
    const seen = fileStamp(path);
    if (seen !== undefined) readScenario(path);
    // 監視側は短時間に続いた変更をまとめて捨てるため、Studio の保存や AI の連続した書き込みの最後の内容が通知されないことがある。
    // 落ち着いてから確かめ、読んだあとに書き換わっていれば読み直す
    clearTimeout(settling.get(path));
    settling.set(
      path,
      setTimeout(() => {
        settling.delete(path);
        const current = fileStamp(path);
        if (current !== undefined && current !== seen) readScenario(path);
      }, SETTLE_MS),
    );
  });
}

/** 初回ワークスペース読み込みの所要時間を警告ログに出す閾値（ミリ秒）。 */
const SLOW_OPEN_MS = 3000;
const seconds = (ms: number) => (ms / 1000).toFixed(1);
