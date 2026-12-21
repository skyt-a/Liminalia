import { createEffect, flush, resolve, runWithOwner, type Owner } from "solid-js";
import type { CommandSpec } from "@liminalia/lang";
import { CONSULT_ACTIONS, CONSULT_NEEDS_INSTRUCTION } from "@liminalia/editor/agent-types";
import { directionMemoAt } from "../../direction-memos.ts";
import type { ProjectInfo } from "../../protocol.ts";
import type { StudioPlugin } from "../../plugin.ts";
import type { CharacterRef } from "../agents-shared.ts";
import { Api } from "../api.ts";
import type { PartsHandle } from "../parts-pane.tsx";
import type { BreakpointActions } from "../breakpoint-list.tsx";
import { replaceActions, setDraft } from "../editor-actions.ts";
import { bookmarkLines } from "../editor/bookmarks.ts";
import { breakpointLines } from "../editor/breakpoints.tsx";
import { analysisField } from "../editor/context.ts";
import { setProjectFixRunner, setSeverityRunner } from "../editor/lint.tsx";
import { errorText } from "../errors.ts";
import type { FileTabsActions } from "../file-tabs.tsx";
import { Look, marksIn } from "../look.tsx";
import { openFacePicker, openSpeakerPicker, variantNames } from "../face-picker.tsx";
import { setExpression } from "../model/expression.ts";
import { lineRefs } from "../model/line-refs.ts";
import { changeSpeaker, proseHeadOf } from "../model/speaker-change.ts";
import { isEnglish } from "../parts-palette.tsx";
import type { MobileHost, MobileShell } from "../mobile.tsx";
import { isText } from "../model/lines.ts";
import { StageControls } from "../model/stage-controls.ts";
import type { ImportTextHandle } from "../panes/import-text.tsx";
import { totalChars } from "../panes/stats.tsx";
import type { TocActions, TocHandle } from "../panes/toc.tsx";
import { setPartMerge } from "../part-sync.ts";
import { SplitPane } from "../split-pane.tsx";
import { StageVarControl } from "../stage-vars-control.ts";
import { openCharacterPicker } from "../character-picker.tsx";
import { openMenu } from "../menu.tsx";
import { S } from "../strings.ts";
import { tourIndex, tourSeen } from "../tour.tsx";
import { reopenStudioSettings } from "./studio-settings.ts";
import { takePluginsReturn } from "../plugins-view.tsx";
import { createDispatch, type Action } from "./actions.ts";
import { checkTools } from "./check-actions.ts";
import type { ScriptPartsProps, Shell, StudioApp } from "./context.ts";
import { deskSlots } from "./desk.tsx";
import { appAsk, desktopApi, exposeDesktop, inDesktop } from "./desktop.ts";
import { markStarted } from "./debug.ts";
import { applyProject, listenStudioEvents, loadStudioState } from "./events.ts";
import type { ImportTextParts } from "./file.tsx";
import { statusPopovers } from "./file-actions.ts";
import { CURSOR_DELAY, hereTools } from "./here-actions.ts";
import { docUrl, inspectorForm } from "./inspector-form.ts";
import { bindKeys, handleKey } from "./keys.ts";
import { bindFileDrop, initialTheme, layoutTools } from "./layout-actions.ts";
import { parseList, storage, stored, storeLocal } from "./local-store.ts";
import { marksTools } from "./marks-actions.ts";
import * as Menus from "./menus.ts";
import { buildMobile } from "./mobile.tsx";
import { herePlace } from "./nav-actions.ts";
import type { QuickItem } from "../panes/overlays.tsx";
import * as Quick from "./quick.ts";
import { reviewsTools } from "./reviews-actions.ts";
import * as Run from "./run.ts";
import * as Ops from "./script-ops.ts";
import { ScriptSession } from "./script-session.ts";
import { mountStudioRoot } from "./shell.tsx";
import type { Panel, ShellState } from "./state.ts";
import { createStudioStore } from "./store.ts";
import { StudioStateWriter } from "./studio-state.ts";
import { isPhoneAuthError, phoneStartupRead, readPhoneSession, restorePhoneSession } from "./mobile-session.ts";
import { listenTestPlay } from "./test-play.ts";
import type { CheckTools, HereTools, LayoutTools, MarksTools, NoticeButton, PluginTools, ReviewsTools, ScreenTools, StudioEnv, StudioTools } from "./tools.ts";
import { ViewUndo } from "./view-undo.ts";
import { wireViews, type WiredViews } from "./views-wiring.ts";

/** 起動後に当日の執筆文字数を集計するまでの遅延時間（ms。起動直後の初期ロードとの競合を避ける）。 */
const TEXT_COUNT_DELAY = 4000;

/** 分割表示時の各ペインの最小幅（px）。 */
const SPLIT_MIN = 240;

export interface StudioOptions {
  api?: Api;
  /** プロジェクトのプラグインが提供する Studio 拡張エントリ（"./studio"）。上部バーのタブに独自画面を追加する。 */
  plugins?: StudioPlugin[];
  /** プレビュー領域に埋め込むプレイヤーの URL。 */
  playerUrl?: string;
  /** 「キャラクター」タブの「位置」サブ画面に埋め込む立ち絵位置調整ツールの URL。 */
  casterUrl?: string;
  /** モバイル・ブラウザ単体版（@liminalia/studio-mobile）のホスト実装。タッチ向け UI と GitHub 同期機能を有効化する。 */
  mobile?: MobileHost;
  /** mobile 指定時のレイアウト種別。wide は PC と同じ 3 カラム構成（ブラウザ単体動作版向けでタッチ専用 UI を使わない）。 */
  layout?: "touch" | "wide";
}

/**
 * 初期化の途中で順次設定される遅延参照群（tools の各 getter から参照される）。
 * コンポーネントの handle は ready 描画時の paint 内（Owner 配下）で登録されるため、Signal ではなくプレーンな値で保持する。
 */
interface Late {
  wired: WiredViews | null;
  toc: TocHandle | null;
  split: SplitPane | null;
  mobile: MobileShell | null;
  stageVars: StageVarControl | null;
  parts: PartsHandle | null;
  importText: ImportTextHandle | null;
}

/** シェル状態を更新して即座に同期描画する（更新直後に DOM 計測やフォーカス移動を行う箇所向け）。変更がなければ再描画しない。 */
function ui(app: StudioApp, fn: (s: ShellState) => void): void {
  if (app.store.shell.write(fn)) app.tools.paint();
}

/**
 * Studio 画面を root 要素にマウントして起動する。
 * store、dispatch、各種ツールを生成して root を一度だけ描画し、プロジェクト情報の取得後に各ペインを配線してキーボード・外部変更イベント・デスクトップ API を接続し、前回のファイルと行を開く。
 * テストや検証ハーネスが起動完了前に参照できるよう、take コールバックは最初の await より前に呼び出す。
 */
export async function assemble(root: HTMLElement, api: Api, options: StudioOptions, take: (app: StudioApp) => void): Promise<void> {
  root.classList.add("studio");
  // モバイル版が起動中に表示していた進捗テキストをシェル描画前にクリアする
  root.textContent = "";
  const late: Late = { wired: null, toc: null, split: null, mobile: null, stageVars: null, parts: null, importText: null };
  const desktop = appAsk();
  const env: StudioEnv = {
    plugins: options.plugins ?? [],
    playerUrl: options.playerUrl,
    casterUrl: options.casterUrl,
    mobile: options.mobile ?? null,
    touch: !!options.mobile && options.layout !== "wide",
  };
  /** キャラクターのテーマ色・顔アイコン・背景サムネイルの解決ヘルパー（シーン一覧、エディタ、状態パネル、進捗、マップ、キャラクター画面で共用）。 */
  const look = new Look((folder, path) => `/assets/${encodeURIComponent(folder)}/${path.split("/").map(encodeURIComponent).join("/")}`, env.touch);
  /** プレビューの再生制御状態（一時停止、ミュート、拡大表示、カーソル追従）。 */
  const phoneLan = env.touch && new URLSearchParams(location.search).get("lan") === "1";
  const stageControls = new StageControls(storage(), !!env.mobile && !phoneLan);
  /** Studio ルートの Solid Owner（初回マウント後に確定し、各ペインのブリッジやタブ画面はこの配下で生成する）。 */
  let owner: Owner | null = null;
  /** paint による同期 flush の実行中フラグ（再帰的な flush の重複を防ぐ）。 */
  let flushing = false;
  let app!: StudioApp;

  /**
   * store への書き込みを即座に DOM へ反映する（更新直後に DOM 参照やフォーカス移動が必要な境界用）。
   * 描画中に再呼び出しされた場合は flush を重ねず、進行中のサイクルで反映させる。
   */
  const paint = (): void => {
    if (flushing) return;
    flushing = true;
    try {
      flush();
    } finally {
      flushing = false;
    }
  };
  /** 下部通知バーにメッセージを表示する（実際の描画は次の microtask で行い、レイアウト計測は Notices の effect で処理する）。 */
  const notify = (text: string, action?: NoticeButton): void => {
    void app.dispatch({ type: "notice/show", text, ...(action ? { action } : {}) });
  };

  // 外枠コンポーネント（app/*.tsx）へ渡すコンテキスト。UI 操作は各ツールと usecase へ委譲する
  const shell: Shell = {
    state: () => app.store.shell.state(),
    act: {
      setSurface: (surface) => app.tools.layout.setSurface(surface),
      navigate: (dir) => void app.dispatch({ type: "nav/go", dir }),
      setZoom: (zoom) => Quick.setZoom(app, zoom),
      cycleTheme: () => Quick.cycleTheme(app),
      openQuick: () => Quick.openQuick(app),
      exportGame: () => Run.exportGame(app),
      recordVideo: () => Run.recordVideo(app),
      testPlay: () => Run.testPlay(app),
      topMenu: (anchor) => Menus.openTopMenu(app, anchor),
      screensMenu: (anchor) => Menus.openScreensMenu(app, anchor),
      retrySave: () =>
        void app.tools.script.flush().catch(() => {
          // 保存失敗時はバナーを残し、再試行ボタンを押せる状態を維持する
        }),
      loadPlugins: () => void desktopApi()?.askLoadPlugins?.().catch((e: unknown) => notify(errorText(e))),
      togglePanel: (id) => app.tools.layout.togglePanel(id),
      setAiWide: (on) => app.tools.layout.setAiWide(on),
      setRightTab: (tab) => app.tools.layout.setRightTab(tab),
      toggleAi: () => app.tools.layout.toggleAi(),
      fileMenu: (anchor) => {
        const box = anchor.getBoundingClientRect();
        Menus.openCurrentFileMenu(app, box.left, box.bottom + 4);
      },
      toolsMenu: (anchor) => Menus.openToolsMenu(app, anchor),
      composeReview: () => void app.dispatch({ type: "reviews/compose" }),
      consultAgents: () => {
        const review = app.tools.screens.review;
        const ed = app.tools.script.editor;
        if (review?.canAsk && ed) {
          const sel = ed.state.selection.main;
          const from = ed.state.doc.lineAt(sel.from).number;
          const end = sel.empty ? sel.from : Math.max(sel.from, sel.to - 1);
          const to = ed.state.doc.lineAt(end).number;
          review.ask({ from, to });
        } else app.tools.screens.consultHere();
      },
      unlock: () => app.tools.script.unlock(),
      reimport: () => void app.dispatch({ type: "project/reimport" }),
      previewLanguage: (language) => void app.dispatch({ type: "preview/choose", language }),
      showTabs: (count) =>
        ui(app, (s) => {
          s.moreShown = count;
        }),
    },
    parts: null,
    refs: {},
  };

  // Studio 全体を単一ルート（app/shell.tsx）でマウントし、他のサブツリーもこの Owner 配下に生成する
  const mounted = mountStudioRoot(root, shell, () => {
    const dispatchLater = (action: Action) => app.dispatch(action);
    const store = createStudioStore(
      api,
      {
        search: (opts) => replaceActions(Ops.editorActions(app)).search(opts),
        inspectorForm: (target) => inspectorForm(app, target, !options.mobile),
        paint,
        historyClosed: () => {
          if (app.store.shell.peek().surface === "desk") app.tools.script.editor!.view.focus();
        },
      },
      // 保存済みの表示設定（折りたたみ、テーマ、ズーム、閉じたパネル）を復元する。3 カラム構成への初回移行時は AI・シナリオ・プレビューを既定表示にする
      (() => {
        const migrated = stored<string>("layoutV2", "0") === "1";
        if (!migrated) {
          storeLocal("layoutV2", "1");
          storeLocal("closedPanels", '["flow","parts","toc","filmstrip"]');
          storeLocal("rightTab", "ai");
        }
        return {
          fold: stored<string>("fold", "0") === "1",
          theme: initialTheme(),
          zoom: Number(stored("zoom", "1")) || 1,
          closed: parseList(stored("closedPanels", '["flow","parts","toc","filmstrip"]')) as Panel[],
          rightTab: ((t) => (t === "ai" || t === "stage" ? t : "detail"))(stored<string>("rightTab", "ai")),
        };
      })(),
      { playerUrl: options.playerUrl, controls: stageControls },
      phoneLan,
    );
    const popovers = statusPopovers();
    const script = new ScriptSession(store, {
      api,
      env,
      look,
      paint,
      notify,
      dispatch: dispatchLater,
      get layout() {
        return tools.layout;
      },
      get views() {
        return tools.views;
      },
      get plugins() {
        return tools.plugins;
      },
      get mobile() {
        return late.mobile;
      },
      get marks() {
        return tools.marks;
      },
      get check() {
        return tools.check;
      },
      get screens() {
        return tools.screens;
      },
      get here() {
        return tools.here;
      },
      popovers,
      get split() {
        return late.split;
      },
    });
    api.beforeAgentTask = async () => {
      // 保存待機中に追記された行も AI 依頼用の作業コピーへ確実に反映する
      do {
        await script.flushScript();
        await late.split?.flush();
      } while (script.sync?.unsaved || late.split?.unsaved);
    };
    const state = new StudioStateWriter(store, { api, look, notify, script }, dispatchLater);
    // ゲーム設定・プロジェクト設定・変数画面での liminalia.json や翻訳データの編集を、画面別の ⌘Z で Undo できるよう記録する
    const viewUndo = new ViewUndo(store, { api, notify, script, get split() { return late.split; }, dispatch: dispatchLater }, { flushViews: () => tools.views.flush(), reload: () => void dispatchLater({ type: "studio/reload" }) });
    let layout!: LayoutTools;
    let marks!: MarksTools;
    let here!: HereTools;
    let reviews!: ReviewsTools;
    let check!: CheckTools;
    const tools: StudioTools = {
      env,
      api,
      look,
      paint,
      owned: (make) => runWithOwner(owner, make),
      notify,
      script,
      state,
      undo: viewUndo,
      get layout() {
        return layout;
      },
      get here() {
        return here;
      },
      get reviews() {
        return reviews;
      },
      get check() {
        return check;
      },
      popovers,
      get stageVars() {
        return late.stageVars as StageVarControl;
      },
      get timeline() {
        return late.wired?.timeline ?? null;
      },
      get agents() {
        return late.wired?.agents ?? null;
      },
      get phoneAgents() {
        return late.wired?.phoneAgents ?? null;
      },
      get parts() {
        return late.parts as PartsHandle;
      },
      get marks() {
        return marks;
      },
      get split() {
        return late.split;
      },
      get views() {
        return late.wired?.views as WiredViews["views"];
      },
      get screens() {
        return late.wired?.screens as ScreenTools;
      },
      get plugins() {
        return late.wired?.plugins as PluginTools;
      },
      get toc() {
        return late.toc as TocHandle;
      },
      get importText() {
        return late.importText;
      },
      refs: shell.refs,
      get mobile() {
        return late.mobile;
      },
      askApp: (url) => desktop.askApp(url),
    };
    const dispatch = createDispatch(store, tools, api);
    marks = marksTools(store, tools, dispatch);
    here = hereTools(store, tools, dispatch);
    reviews = reviewsTools(store, tools);
    check = checkTools(store, tools, dispatch);
    layout = layoutTools(store, tools, dispatch);
    // 外枠コンポーネントは初回描画中から shell.state 経由でシェル状態を参照する
    return (app = { store, dispatch, tools });
  });
  owner = mounted.owner;
  app = mounted.app;
  shell.refs.owner = mounted.owner;
  take(app);
  const { store, tools, dispatch } = app;
  try {
    await resolve(() => store.project.data());
  } catch (err) {
    // 接続失敗やペアリング解除は起動エラー画面に反映する
    store.shell.write(s => { s.phase = phoneLan && isPhoneAuthError(err) ? "unpaired" : "failed"; });
    return;
  }
  const project = () => store.project.peek()!;
  applyProject(tools, project());
  tools.script.begin(project().id);
  await loadStudioState(store, tools);
  void dispatch({ type: "file/tabs", tabs: parseList(stored(`tabs.${project().id}`, "[]")) });
  build(app, shell, late, root);
  bindKeys(app, () => desktop.asking());
  // テストプレイからの診断通知（app/test-play.ts）と開発サーバーからの外部ファイル変更イベント（app/events.ts）を購読する
  listenTestPlay(app);
  if (import.meta.hot) listenStudioEvents(app);
  exposeDesktop(app);
  // デスクトップ版の再起動時は URL パラメータで指定されたファイル・行へ、通常起動時は前回開いていたファイル・行へ復帰する
  const params = new URLSearchParams(location.search);
  const asked = params.get("file");
  const phone = tools.env.touch && !asked ? readPhoneSession(project().id) : null;
  const lastOpen = phone ?? tools.state.lastOpen;
  const last = lastOpen?.file;
  const [entryFile = project().files[0]?.file ?? ""] = project().entry.split("#");
  const first = [asked, last, entryFile].find((f) => f && project().files.some((x) => x.file === f)) ?? project().files[0]?.file ?? "";
  let line = first === asked ? Number(params.get("line")) || undefined : first === last ? lastOpen?.line : undefined;
  if (first) {
    if (phoneLan) {
      try { await phoneStartupRead(() => tools.script.open(first, line), () => env.mobile?.setConnected?.(false)); }
      catch (err) {
        // 復帰失敗のステータスに応じてペアリング案内または再試行画面へ切り替える
        store.shell.write(s => { s.phase = isPhoneAuthError(err) ? "unpaired" : "failed"; });
        return;
      }
    } else await tools.script.open(first, line);
  }
  // 初回起動時（前回位置なし）はエントリシナリオの最初の本文ページ（先頭コメントではなくプレビューが表示される行）へ移動する
  if (first && line === undefined && first === entryFile) {
    line = firstPageLine(app, project().entry.split("#")[1] ?? null);
    // タッチ端末では初期移動時にエディタへフォーカスしない（ソフトウェアキーボードが開いて下部バーやプレビューが隠れるのを防ぐ）
    if (line !== undefined) tools.script.editor!.gotoLine(line, !tools.env.touch);
  }
  // 最初のファイルを開き終えた時点でテストや検証ハーネスからの debug.editor 参照を解禁する
  if (phone && first === phone.file) restorePhoneSession(app, phone);
  if (!import.meta.hot) listenStudioEvents(app);
  markStarted(app);
  // プラグイン画面からの再起動などで復帰した場合は、初期ファイルを開いた後にプラグインタブを再表示する
  if (!tools.env.mobile && takePluginsReturn() && tools.views.has("plugins")) tools.layout.setSurface("plugins");
  // エディタ操作が可能になってから、立ち絵差分の使用回数や extra 情報をバックグラウンドで取得する
  void tools.state.loadVariantUse();
  void dispatch({ type: "project/extra" });
  void dispatch({ type: "check/run" });
  // チェック画面側で開始済みのストーリーマップ取得結果をシーン一覧へ反映し、レビューコメントも読み込む
  void dispatch({ type: "map/load" });
  void dispatch({ type: "reviews/load" });
  void dispatch({ type: "marks/load" });
  void dispatch({ type: "marks/place-bookmarks" });
  void dispatch({ type: "preview/load" });
  void tools.state.moveOldFavorites(project().id);
  // 当日の執筆文字数の基準値を記録する（その日の進捗は初回計測値からの差分で算出する）
  setTimeout(() => void tools.api.stats().then((r) => tools.state.recordText(totalChars(r))).catch(() => undefined), TEXT_COUNT_DELAY);
  // 前回実行分の全ルートテスト結果（.liminalia/coverage.json）を読み込む
  void dispatch({ type: "coverage/load", first: true });
}

/** 開いているファイル内で指定ラベル（null ならファイル先頭）以降にある最初の本文行（@define 内を除く）を返す。該当なしは undefined。 */
function firstPageLine(app: StudioApp, label: string | null): number | undefined {
  const { table } = app.tools.script.editor!.state.field(analysisField);
  let from = 0;
  if (label) {
    from = table.findIndex((info) => info.kind === "label" && info.name === label && !info.inDefine);
    if (from < 0) return undefined;
  }
  for (let i = from; i < table.length; i++) {
    const info = table[i]!;
    if (isText(info) && !info.inDefine) return i + 1;
  }
  return undefined;
}

/**
 * プロジェクト情報取得後に各画面・ペインを一度だけ配線する。
 * 組み込み画面、外枠コンポーネント用の props（shell.parts）、分割エディタ、プレビュー変数、シナリオエディタ（CodeMirror）、モバイル UI を順に構築する。
 * 初期化順序（画面 → parts → ready 描画による ref/handle 確定 → エディタ → リスナー → コンテナ接続 → 表示設定 → ブックマーク → 再取得 effect）を維持すること。
 */
function build(app: StudioApp, shell: Shell, late: Late, root: HTMLElement): void {
  const { store, tools, dispatch } = app;
  const { env } = tools;
  const project = () => store.project.peek()!;
  const file = () => store.file.peekName();
  const editor = () => tools.script.editor!;
  /** 開いているシナリオの指定行テキストを返す（範囲外は空文字列）。 */
  const lineText = (line: number): string => {
    const doc = editor().state.doc;
    return line >= 1 && line <= doc.lines ? doc.line(line).text : "";
  };
  const shellNow = () => store.shell.peek();
  const open = (f: string, line?: number) => tools.script.open(f, line);
  // 上部バー（app/topbar.tsx）: プロジェクトボタン、主要画面タブ（編集・マップ・チェック）、追加画面タブ、検索・書き出し・テストプレイ等のメニューを配線する
  late.wired = wireViews(app);
  // 追加画面のタブ一覧。横幅が不足する場合は末尾から「その他の画面」メニューへ折りたたむ
  // タイムライン（右ペインからも起動可）とレビュー一覧は常に「その他の画面」メニュー内に配置する
  const more = Quick.moreScreens(app);
  const tips = Quick.screenTips(app, more);
  store.shell.write((s) => {
    s.moreIds = more;
    s.tabTips = tips;
    s.title = project().title;
  });
  void dispatch({ type: "shell/cover" });

  const tocActions: TocActions = {
    head: deskSlots.tocHead,
    open: (f, line) => void open(f, line),
    addMarker: () => void Ops.addSceneMarker(app),
    ...(env.mobile ? {} : { revealFile: (f: string) => Menus.revealScenarioFolder(app, f) }),
    create: (f) => Ops.createFile(app, f),
    duplicate: (from, to) => Ops.duplicateFile(app, from, to),
    rename: (from, to) => Ops.renameFile(app, from, to),
    addScene: (f, name) => tools.script.guarded(() => Ops.addSceneTo(app, f, name)),
    cachedTrack: (f) => tools.here.cachedTrack(f),
    track: (f) => tools.here.trackFor(f),
    look: tools.look,
    showPanel: () => {
      if (shellNow().closed.includes("toc")) tools.layout.togglePanel("toc");
    },
    removeBookmark: (f, line) => void dispatch({ type: "marks/bookmark-remove", file: f, line }),
    ...(env.touch ? {} : { split: (f: string) => void dispatch({ type: "split/open", file: f }) }),
    // 横断検索の結果表示中はシーン一覧ペインを拡幅し、該当行プレビューが詰まらないようにする（CSS の .desk.toc-searching）
    searching: (on) => tools.layout.searching(on),
    sceneMenu: (f, label, line, x, y) => Menus.openSceneMenu(app, f, label, line, x, y),
    draft: (f, on) => void setDraft(Ops.editorActions(app), f, on),
    trash: (f) => Ops.trashFile(app, f),
  };
  // 全ファイル置換パネル（シーン一覧ペイン内に検索結果と切り替えて表示）用のアクション
  const replace = replaceActions(Ops.editorActions(app));
  // 分割エディタ（別ファイルを右側に並べて表示。タッチ端末では無効）
  late.split = env.touch
    ? null
    : tools.owned(() => new SplitPane({
        api: tools.api,
        project: store.project.data,
        context: (f) => tools.script.makeContext(f),
        readOnly: (f) => tools.script.locked(f),
        fold: () => shellNow().fold,
        resolve: (f, result) => store.overlays.merge.resolve(`${f}.lim`, result),
        saved: (f, _diagnostics, check) => void dispatch({ type: "split/saved", file: f, ...(check ? { check } : {}) }),
        backupBeforeWrite: !!env.mobile?.draftScope,
        backup: (f, text, baseHash) => tools.script.backup(f, text, baseHash),
        failure: (e) => tools.script.saveFailed(e),
        swap: () => void dispatch({ type: "split/swap" }),
        close: () => void dispatch({ type: "split/close" }),
        bookmarks: (f, text) => tools.marks.bookmarkLinesFor(f, text),
        bookmarksChanged: (f, state, lines) => tools.marks.bookmarksChanged(f, state, lines),
        breakpoints: (f, text) => tools.marks.placeFileBreakpoints(f, text),
        breakpointsChanged: (f, state, lines) => tools.marks.breakpointsChanged(f, state.doc.toString().split("\n"), lines),
        reviewsWanted: () => tools.reviews.applySplit(),
        openReview: (_file, line) => void dispatch({ type: "reviews/open-at", line, split: true }),
        composeReview: (_file, from, to) => void dispatch({ type: "reviews/compose", split: { from, to } }),
        cursor: (f, line, focused) => void dispatch({ type: "split/cursor", file: f, line, focused }),
        playFrom: (f, line) => Run.playFrom(app, f, line),
        lineMenu: (f, line, x, y) => void dispatch({ type: "split/menu", file: f, line, x, y }),
        keys: [],
      }));
  const split = late.split;
  // 開いているファイルのタブバー操作（2 ファイル以上開いている場合のみ表示。タッチ端末では非表示）
  const fileTabs: FileTabsActions = {
    open: async (f, focus) => {
      if (focus !== false) return open(f);
      // エディタへフォーカスを移さないタブ切り替えでも、明示的なタブ移動はナビゲーション履歴に記録する
      const from = herePlace(store, tools);
      await tools.script.open(f, undefined, false);
      if (file() === f && from.file !== f) void dispatch({ type: "nav/remember", place: from });
    },
    close: (f) => dispatch({ type: "file/tab-close", file: f }),
    error: (e) => tools.notify(typeof e === "string" ? e : errorText(e)),
    focus: () => editor().view.focus(),
    menu: (f, x, y) => Menus.openTabMenu(app, f, x, y),
  };
  const stage = store.stage;
  const bpActions: BreakpointActions = {
    goto: (f, line) => void open(f, line),
    remove: (mark) => void dispatch({ type: "marks/breakpoint-remove", mark }),
    setCond: (mark, cond) => void dispatch({ type: "marks/breakpoint-cond", mark, cond }),
    clear: () => void dispatch({ type: "marks/breakpoint-clear" }),
    step: () => stage.step(),
  };
  const controls = stage.controls;
  stage.setCast(project().cast);
  stage.setMuted(controls.muted);
  stage.setLarge(controls.large);
  stage.setFollow(controls.follow);
  late.stageVars = new StageVarControl({
    send: (path, value) => stage.setVar(path, value),
    canEdit: () => stage.canSetVar(),
    system: () => stage.systemVars(),
    usedSystem: () => store.project.variables.usedSystem(),
    moveTo: (at, played) => dispatch({ type: "stage/move", at, played }),
    redraw: () => store.file.redrawFacts(),
    driven: () => stage.driven !== null,
    notify: (text) => tools.notify(text),
  });
  // ゲーム設定などの競合マージもシェルのマージダイアログで選択させる
  setPartMerge((f, result, opts) => store.overlays.merge.resolve(f, result, opts));
  const importText: ImportTextParts = {
    speakers: () => project().speakers,
    sourceLanguage: () => project().languages?.[0] ?? "ja",
    language: () => project().language ?? "",
    insert: (lines) => {
      const doc = editor().state.doc;
      const at = doc.lineAt(editor().state.selection.main.head).number;
      const all = doc.toString().split("\n");
      const base = all.length === 1 && all[0] === "" ? [] : all;
      base.splice(Math.min(at, base.length), 0, ...lines);
      editor().replaceLines(base.join("\n"), Math.min(at + 1, base.length));
    },
    createFile: async (name, text) => {
      await tools.api.createFile(name, text);
      await dispatch({ type: "project/reload" });
      await open(name);
    },
    addSpeakers: (names) => Ops.addSpeakers(app, names),
    notify: (text) => tools.notify(text),
    close: () => store.file.setImportOpen(false),
    handle: (h) => (late.importText = h),
  };
  const tour = Menus.tourSteps(app);
  const closeParts = () => {
    if (!shellNow().closed.includes("parts")) tools.layout.togglePanel("parts");
  };
  /** パーツ挿入パネル用のコマンド仕様マップ（プロジェクト情報が更新されるまでキャッシュを再利用する）。 */
  let specsOf: { info: ProjectInfo | null | undefined; specs: ReadonlyMap<string, CommandSpec> } = { info: undefined, specs: new Map() };
  const specs = (): ReadonlyMap<string, CommandSpec> => {
    const info = store.project.info();
    if (info !== specsOf.info) specsOf = { info, specs: new Map((info?.commands ?? []).map((spec) => [spec.name, spec])) };
    return specsOf.specs;
  };

  // シナリオ領域のラッパー props（ScriptParts 用。パーツパネルとコードエディタを含み、状態は store の Accessor から読み、操作は各ツールへ委譲する）
  const parts: ScriptPartsProps = {
    partsChrome: () => deskSlots.partsChrome(env.mobile && env.touch ? () => closeParts() : null),
    specs,
    previewSample: () => {
      const p = project();
      const bgs = p.assets.backgrounds ?? [];
      // パーツパネルのプレビュー用サンプル人物には、立ち絵差分を持つ最初のキャラクターを選ぶ（立ち絵のない名前のみの話者は除外）
      const who = Object.keys(p.cast).find((name) => Object.values(p.cast[name]!.appearances ?? {}).some((a) => Object.keys(a.variants ?? {}).length > 0)) ?? null;
      const first = (kind: string) => p.assets[kind]?.[0] ?? null;
      const speaker = who ? (p.cast[who]!.speaker ?? who) : null;
      return { bg: bgs[0] ?? null, bg2: bgs[1] ?? bgs[0] ?? null, who, speaker: speaker && p.speakers.includes(speaker) ? speaker : null, bgm: first("bgm"), se: first("se"), voice: first("voice") };
    },
    // プロジェクト設定値は解決済みの store.project.info から参照し、再読み込み時にパーツパネルを再描画する
    sources: () => store.project.info()?.commandSources ?? {},
    speakers: () => store.project.info()?.speakers ?? [],
    sourceLanguage: () => store.project.info()?.languages?.[0] ?? "ja",
    language: () => store.project.info()?.language ?? "",
    readOnly: () => store.file.readOnly(),
    ...(env.touch ? { touch: { closeParts: () => closeParts() } } : {}),
    favorites: () => store.project.favorites(),
    setFavorites: (list) => tools.state.setFavorites(list),
    docUrl: (name) => docUrl(project(), name),
    handle: (h) => (late.parts = h),
  };
  const order = Quick.screenOrder(app, more);
  const host = env.mobile;
  shell.parts = {
    views: tools.views,
    menuOnly: Quick.MENU_ONLY,
    moreIds: more,
    keyOf: (id) => (order.includes(id) ? Quick.screenKeyLabel(order.indexOf(id) + 1) : null),
    desktop: inDesktop(),
    // ブラウザ単体版を PC レイアウトで開いた場合は「…」メニューの手前に同期ボタンを配置する
    sync: host && !env.touch ? host.syncButton({ flush: () => tools.script.flush(), notify: (text) => tools.notify(text) }) : null,
    saveFix: desktopApi() ? S.saveTrouble.fixDesktop : S.saveTrouble.fixCli,
    canLoadPlugins: !!desktopApi()?.askLoadPlugins,
    toc: { actions: tocActions, replace, error: (text) => tools.notify(text), handle: (h) => (late.toc = h) },
    desk: {
      fileTabs: { actions: fileTabs, shown: !env.touch },
      parts,
      split: split?.section ?? null,
      stage: { controls: () => deskSlots.stageControls(bpActions), overlay: () => deskSlots.stageOverlay(), key: (e) => handleKey(app, e) },
      panes: tools.plugins.panes,
      splitters: {
        row: split
          ? {
              side: "right",
              variable: () => "--split-w",
              min: SPLIT_MIN,
              max: (w) => w - SPLIT_MIN,
              storageKey: (v) => `liminalia.studio.width${v}`,
              onChange: () => {
                tools.script.editor?.view.requestMeasure();
                split.measure();
              },
            }
          : null,
      },
    },
    status: {
      openProblem: (d) => {
        tools.popovers.problems.close();
        const f = file();
        if (f) void open(f, d.line);
      },
      problems: (h) => tools.popovers.problems.set(h),
      chars: (h) => tools.popovers.chars.set(h),
    },
    inspector: { edit: (edits) => void dispatch({ type: "inspector/apply", edits }), close: () => void dispatch({ type: "inspector/close" }) },
    reviews: {
      src: {
        act: (action) => tools.reviews.act(action),
        create: (f, line, text, body, end) => tools.reviews.act({ kind: "create", file: f, line, text, body, ...(end ? { end } : {}) }),
        author: () => store.reviews.peekList()?.author ?? "",
      },
      cancel: () => {
        store.reviews.cancel();
      },
    },
    file: {
      look: tools.look,
      goto: (line) => editor().gotoLine(line),
      varEdit: late.stageVars,
      autoLayout: () => project().autoLayout,
    },
    overlays: {
      // ⌘K パレットの入力語がシーン名や冒頭文に一致しなくても、全ファイル本文検索や AI 相談を実行できるようにする
      quickFallback: (q, opts) => {
        const items: QuickItem[] = [];
        const hasAi = !!tools.screens.ai;
        const askAt = () => {
          const f = store.file.peekName();
          const line = tools.script.editor?.cursorLine();
          return f && line && store.shell.peek().surface === "desk" ? { file: f, from: line } : null;
        };
        const makeAiItems = (prompt: string): QuickItem[] => {
          if (!hasAi) return [];
          if (!prompt) {
            return [{
              id: "action:quick-ai-open",
              label: S.agents.consult,
              detail: "",
              kind: S.palette.kinds.action!,
              actionLabel: S.palette.openAction,
              run: () => tools.screens.consultHere(askAt()),
            }];
          }
          return [
            {
              id: "action:quick-ai-edit",
              label: S.palette.editWithAiFor(prompt),
              detail: S.palette.aiEditDetail,
              kind: S.palette.kinds.action!,
              actionLabel: S.palette.sendAction,
              actions: [{ label: S.palette.openDraftAction, run: () => tools.screens.consultHere(askAt(), { prompt, kind: "task" }) }],
              run: () => tools.screens.submitHere(askAt(), { prompt, kind: "task" }),
            },
            {
              id: "action:quick-ai-consult",
              label: S.palette.askAiFor(prompt),
              detail: S.agents.consult,
              kind: S.palette.kinds.action!,
              actionLabel: S.palette.sendAction,
              actions: [{ label: S.palette.openDraftAction, run: () => tools.screens.consultHere(askAt(), { prompt, kind: "consult" }) }],
              run: () => tools.screens.submitHere(askAt(), { prompt, kind: "consult" }),
            },
          ];
        };
        if (opts?.aiOnly) return makeAiItems(q);
        items.push({
          label: S.palette.searchAllFor(q),
          detail: "",
          kind: S.palette.kinds.action!,
          actionLabel: S.palette.searchAction,
          run: () => Ops.findAll(app, q),
        });
        items.push(...makeAiItems(q));
        return items;
      },
      quickHistory: () => Quick.quickHistoryFor(store.project.peek()?.title ?? "default"),
      dropImport: {
        api: tools.api,
        assetUrl: (kind, path) => tools.script.ctx.assetUrl(kind, path),
        screen: () => project().screen,
        notify: (text) => tools.notify(text),
        changed: () => dispatch({ type: "project/reload" }),
        currentScript: () => {
          const f = store.file.peekName();
          const line = tools.script.editor?.cursorLine() ?? null;
          return f && line ? { file: f, line, scene: store.file.here.scene } : null;
        },
        aiAvailable: () => !!tools.screens.ai,
        aiImport: (input) => tools.screens.importAssetsWithAi(input),
      },
      tour,
      tourGo: (i) => store.overlays.tour.go(tourIndex(tour, i)),
    },
    importText,
  };
  // シェルを ready 状態で描画し、各外枠コンポーネントの ref と handle を確定させる
  ui(app, (s) => {
    s.stageLarge = controls.large;
    s.phase = "ready";
  });
  const refs = shell.refs;
  bindFileDrop(root, store);
  // コードエディタ上の波線ツールチップの「修正」から、キャラクター追加やシーン追加のクイックフィックスを実行する
  setProjectFixRunner((fix, d) => void Ops.runProjectFix(app, fix, d));
  // 診断ポップオーバーの「この種類の警告を非表示にする」ハンドラを登録する
  setSeverityRunner((code) => void dispatch({ type: "check/ignore-code", code }));

  // シナリオエディタ（CodeMirror）を生成する。コールバックは手続き型の境界として扱い、Solid の effect から直接 CodeMirror を操作しない
  tools.script.createEditor(refs.editorHost!, {
    onEdit: () => {
      stage.driven = null;
      void dispatch({ type: "here/film", soon: true });
      tools.script.edited();
      // コマンド編集フォームが開いていれば編集内容に合わせて再構築し、CodeMirror コールバック境界で同期描画する
      store.inspector.edited();
      if (store.inspector.peekTarget()) tools.paint();
    },
    onCursor: (line, typing) => {
      store.file.here.pane = "main";
      void dispatch({ type: "file/cursor", line, ...(typing ? { typing } : {}) });
    },
    onDiagnostics: (count, list) => void dispatch({ type: "file/diagnostics", count, list }),
    onCard: (target) => void dispatch({ type: "inspector/open", target }),
    onBreakpoints: (lines) => {
      const f = file();
      return f && tools.marks.breakpointsChanged(f, editor().text().split("\n"), lines);
    },
    onBookmarks: (lines) => {
      const f = file();
      return f && tools.marks.bookmarksChanged(f, editor().state, lines);
    },
    onJump: (from) => {
      const f = file();
      if (shellNow().surface === "desk" && f) void dispatch({ type: "nav/remember", place: { surface: "desk", file: f, line: from } });
    },
    onReview: (line) => void dispatch({ type: "reviews/open-at", line }),
    onReaction: (line) => tools.screens.playtestMarks?.reveal(line),
    onExpandMemo: (range) => {
      if (tools.screens.ai) tools.screens.review?.expandMemo(range);
    },
    memoExpandState: (range) => (tools.screens.ai ? (tools.screens.review?.memoState(range) ?? "idle") : "idle"),
    onGoto: (line, offset) => Ops.gotoTarget(app, line, offset),
    onLineMenu: (line, range, x, y, selection) => {
      const f = file();
      if (!f) return;
      const n = range.to - range.from + 1;
      const mod = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+";
      const ed = editor();
      const ro = ed.state.readOnly;
      const selected = () => {
        const s = ed.state.selection.main;
        return ed.state.sliceDoc(s.from, s.to);
      };
      // 「AI に相談」は選択行直下にインライン入力欄を開く（タッチ端末では AI ペインへ切り替え）。「キャラクターに聞く」は複数行・地の文・他キャラ行にも対応する
      const review = tools.screens.review;
      const span = { from: range.from, to: range.to };
      const characterItems = (() => {
        if (!review?.canAsk) return [];
        const all = tools.screens.characters();
        if (all.length === 0) return [];
        const selectedLines = Array.from({ length: n }, (_, i) => lineText(range.from + i));
        const asked = { file: f, from: range.from, to: range.to, text: selectedLines.join("\n") };
        const inRange: CharacterRef[] = [];
        const seen = new Set<string>();
        for (const l of selectedLines) {
          const c = tools.screens.characterAt(l);
          if (c && !seen.has(c.id)) {
            seen.add(c.id);
            inRange.push(c);
          }
        }
        const ask = (c: CharacterRef) => () => tools.screens.askCharacter(asked, c);
        const onStage = marksIn(tools.here.cachedTrack(f) ?? null, range.from, range.to).first?.sprites;
        const stageIds = Object.keys(onStage ?? {});
        const pickFrom = (list: readonly CharacterRef[], preferred: readonly string[]) => () =>
          openCharacterPicker(x, y, {
            characters: list,
            preferredIds: preferred,
            title: S.agents.character.pickWho,
            face: (who) => tools.look.face(who, "face-20"),
            pick: (c) => tools.screens.askCharacter(asked, c),
          });
        if (inRange.length === 1) {
          const mine = inRange[0]!;
          const others = all.filter((c) => c.id !== mine.id);
          return [
            { label: S.agents.character.title(mine.name), run: ask(mine) },
            ...(others.length === 1
              ? [{ label: S.agents.character.title(others[0]!.name), run: ask(others[0]!) }]
              : others.length > 1
                ? [{ label: S.agents.character.askOtherMenu, run: pickFrom(others, stageIds.filter((id) => id !== mine.id)) }]
                : []),
          ];
        }
        if (all.length === 1) return [{ label: S.agents.character.title(all[0]!.name), run: ask(all[0]!) }];
        if (inRange.length >= 2) {
          return [{ label: S.agents.character.askMenu, run: pickFrom(all, [...inRange.map((c) => c.id), ...stageIds]) }];
        }
        return [{ label: S.agents.character.askMenu, run: pickFrom(all, stageIds) }];
      })();
      const quick = review?.canAsk ? CONSULT_ACTIONS.filter((id) => !CONSULT_NEEDS_INSTRUCTION.includes(id)).map((id) => ({ label: S.agents.consulting.actions[id]!, run: () => review.operate(span, id) })) : [];
      // 選択範囲内の行が参照しているキャラクター・素材・シーン・変数を開くパレット項目（model/line-refs.ts、最大 8 件）
      const { lines: docLines, table } = ed.state.field(analysisField);
      const kinds = S.palette.kinds;
      const refs = lineRefs(docLines, table, range.from, range.to, (name) => specs().get(name), (speaker) => tools.look.castOf(speaker))
        .slice(0, 8)
        .map((ref) => ({
          label:
            ref.kind === "cast" ? S.refs.open(kinds.cast!, ref.who)
            : ref.kind === "asset" ? S.refs.open(S.assets.kinds[ref.folder] ?? kinds.asset!, ref.path)
            : ref.kind === "scene" ? S.refs.open(kinds.scene!, ref.target)
            : S.refs.open(kinds.variable!, ref.path),
          run: () => Ops.openRef(app, ref),
        }));
      // 単一行の本文なら話者の変更候補を出し（model/speaker-change.ts）、立ち絵差分を持つ人物の台詞なら表情一覧から選択できるようにする（model/expression.ts）
      const info = n === 1 ? table[range.from - 1] : undefined;
      const rewrite = (next: { lines: string[]; cursor: number } | null) => {
        if (!next) return;
        stage.driven = null;
        editor().replaceLines(next.lines.join("\n"), next.cursor);
      };
      const pickSpeaker = () =>
        openSpeakerPicker(x, y, {
          look: tools.look,
          speakers: project().speakers,
          current: info?.kind === "say" ? info.name : null,
          title: S.speakerPick.title,
          prose: S.speakerPick.prose,
          pick: (speaker) => {
            const now = editor().state.field(analysisField);
            const nowInfo = now.table[range.from - 1];
            const next = nowInfo && changeSpeaker(now.lines[range.from - 1] ?? "", nowInfo, speaker, proseHeadOf(now.lines, now.table), isEnglish(project().language ?? ""));
            if (next == null) return;
            const lines = [...now.lines];
            lines[range.from - 1] = next;
            rewrite({ lines, cursor: range.from });
          },
        });
      const faceItem = (() => {
        const name = info?.kind === "say" ? info.name : null;
        if (!name || ro) return [];
        const onStage = marksIn(tools.here.cachedTrack(f) ?? null, range.from, range.from).first?.sprites;
        const cast = tools.look.castOf(name, onStage ? Object.keys(onStage) : []);
        if (!cast) return [];
        const sprite = onStage?.[cast];
        const appearance = sprite?.appearance ?? "";
        if (variantNames(tools.look.cast, cast, appearance).length === 0) return [];
        const title = S.faces.change(name);
        const pick = () =>
          openFacePicker(x, y, {
            look: tools.look,
            cast: tools.look.cast,
            who: cast,
            appearance,
            current: sprite?.variant ?? "",
            title,
            pick: (variant) => {
              const now = editor().state.field(analysisField);
              rewrite(setExpression(now.lines, now.table, range.from, cast, variant, specs().get("chara")));
            },
          });
        return [{ label: title, run: pick }];
      })();
      const lineItems = [...(info && (info.kind === "say" || info.kind === "prose") ? [{ label: S.speakerPick.change, disabled: ro, run: pickSpeaker }] : []), ...faceItem];
      const memoHere = directionMemoAt(ed.text(), line);
      const altMod = `${mod}${mod === "⌘" ? "⌥" : "Alt+"}`;
      openMenu(x, y, [
        { label: S.nav.playFrom, keys: S.nav.playFromKeys, run: () => Run.playFrom(app, f, line) },
        ...(!!tools.screens.ai && memoHere && review
          ? [{ label: S.agents.inline.memoExpand, keys: `${altMod}↩`, disabled: review.memoState({ from: memoHere.from, to: memoHere.to }) !== "idle", run: () => review.expandMemo({ from: memoHere.from, to: memoHere.to }) }]
          : []),
        ...(!!tools.screens.ai ? [{ label: n > 1 ? S.agents.consultLines(n) : S.agents.consult, keys: S.agents.consultKeys, run: () => (review?.canAsk ? review.ask(span) : tools.screens.consultHere(span)) }] : []),
        ...characterItems,
        ...(tools.screens.rehearse && !ro ? [{ label: S.agents.rehearsal.here, run: () => tools.screens.rehearse?.(f, span.from, span.to) }] : []),
        ...(quick.length > 0 ? [{ label: S.agents.quickMenu, run: () => openMenu(x, y, quick) }] : []),
        null,
        { label: S.agents.inline.memoInsert, keys: `${altMod}D`, disabled: ro, run: () => void ed.insertDirectionMemo(range.from) },
        { label: S.blocks.menu.comment, keys: `${mod}${mod === "⌘" ? "⌥" : "Alt+"}M`, run: () => void dispatch({ type: "reviews/compose" }) },
        { label: S.blocks.menu.breakpoint, checked: breakpointLines(ed.state).includes(line), run: () => ed.toggleBreakpoint(line) },
        { label: S.bookmarks.toggle, keys: S.bookmarks.keys, checked: bookmarkLines(ed.state).includes(line), run: () => ed.toggleBookmark(line) },
        {
          label: S.blocks.menu.favorite,
          run: () => {
            const lines = Array.from({ length: n }, (_, i) => lineText(range.from + i));
            if (tools.parts.addFavorite(lines)) tools.notify(S.blocks.favorited);
          },
        },
        ...(selection
          ? [
              null,
              { label: S.blocks.menu.cut, keys: `${mod}X`, disabled: ro, run: () => void navigator.clipboard.writeText(selected()).then(() => ed.view.dispatch(ed.state.replaceSelection(""))) },
              { label: S.blocks.menu.copy, keys: `${mod}C`, run: () => void navigator.clipboard.writeText(selected()) },
              { label: S.blocks.menu.paste, keys: `${mod}V`, disabled: ro, run: () => void navigator.clipboard.readText().then((t) => ed.view.dispatch(ed.state.replaceSelection(t))) },
            ]
          : []),
        ...(lineItems.length > 0 ? [null, ...lineItems] : []),
        ...(refs.length > 0 ? [null, ...refs] : []),
      ]);
    },
    selectionMenuItems: (info) => {
      if (!file()) return [];
      const review = tools.screens.review;
      const span = { from: info.startLine, to: info.endLine };
      const items: { id: string; icon: "ruby" | "emphasis" | "search" | "comment" | "spark" | "check" | "edit"; label: string; run: () => void }[] = [];
      if (info.canMarkup) {
        if (!info.readOnly) {
          items.push(
            { id: "ruby", icon: "ruby", label: S.selectionMenu.ruby, run: () => Ops.addRuby(app) },
            { id: "emphasis", icon: "emphasis", label: S.selectionMenu.emphasis, run: () => Ops.addEmphasis(app) },
          );
        }
        if (info.text.trim() !== "") {
          items.push({ id: "search", icon: "search", label: S.selectionMenu.search, run: () => Ops.findSelection(app, info.text) });
        }
        items.push({ id: "comment", icon: "comment", label: S.selectionMenu.comment, run: () => void dispatch({ type: "reviews/compose" }) });
        if (tools.screens.ai) {
          items.push({
            id: "consult",
            icon: "spark",
            label: S.selectionMenu.consult,
            run: () => (review?.canAsk ? review.ask(span) : tools.screens.consultHere(span)),
          });
        }
        return items;
      }
      items.push({ id: "comment", icon: "comment", label: S.selectionMenu.comment, run: () => void dispatch({ type: "reviews/compose" }) });
      if (tools.screens.ai) {
        items.push({
          id: "consult",
          icon: "spark",
          label: S.selectionMenu.consult,
          run: () => (review?.canAsk ? review.ask(span) : tools.screens.consultHere(span)),
        });
        if (review?.canAsk) {
          items.push(
            { id: "proofread", icon: "check", label: S.selectionMenu.proofread, run: () => review.operate(span, "proofread") },
            { id: "expand", icon: "edit", label: S.selectionMenu.expand, run: () => review.operate(span, "expand") },
          );
        }
      }
      return items;
    },
    keys: [
      ...tools.plugins.commands
        .filter((c) => c.command.key)
        .map((c) => ({
          key: c.command.key!,
          run: () => {
            void tools.plugins.run(c);
            return true;
          },
        })),
      {
        key: "Mod-Alt-m",
        run: () => {
          void dispatch({ type: "reviews/compose" });
          return true;
        },
      },
    ],
  });
  const view = editor().view;
  // エディタのスクロールで取得済みウィンドウ外に出た場合のみ現在地スイープを再取得する
  view.scrollDOM.addEventListener("scroll", () => void dispatch({ type: "here/sweep", soon: true }), { passive: true });
  // 分割エディタ側からメインエディタへフォーカスが戻った際、プレビューとコメント欄の対象行をメイン側のカーソル行に復帰させる
  view.contentDOM.addEventListener("focus", () => {
    void dispatch({ type: "inspector/follow", line: editor().cursorLine() });
    const here = store.file.here;
    if (here.pane !== "split") return;
    here.pane = "main";
    store.file.here.placed = null;
    void dispatch({ type: "file/cursor", line: editor().cursorLine() });
  });
  tools.parts.attachCodeEditor(view);
  view.requestMeasure();
  tools.marks.showBookmarks();
  // プロジェクト再読み込み時にカーソル行のプレビュー（文脈・キャスト）を更新し、他ファイルのブックマークを再適用する
  tools.owned(() =>
    createEffect(
      () => store.project.info(),
      (_p, prev) => {
        if (prev === undefined || prev === null) return;
        store.file.here.placed = null;
        void dispatch({ type: "here/place-soon", delay: CURSOR_DELAY });
        void dispatch({ type: "marks/place-bookmarks" });
      },
    ),
  );
  store.file.setRouteAt({ view: null, loading: false, played: null, sweep: undefined });
  store.file.setDiagnostics(0, []);
  store.file.setSave(tools.script.status);
  // モバイルタッチ環境では専用シェルを構築する
  if (env.mobile && env.touch) buildMobile(app, shell, root, env.mobile, (m) => (late.mobile = m));
  // ブラウザ単体版を PC で開いた場合は 3 カラム構成を維持しつつ同期ボタンを表示し、開発サーバー必須の機能を非表示にする
  else if (env.mobile) root.classList.add("is-web");
  else {
    void tourSeen().then((seen) => {
      if (!seen) setTimeout(() => Menus.startTour(app), 600);
    });
    // Studio 設定内の切り替え（AI 利用有無や表示言語）によるリロード後は設定ダイアログを再度開く
    reopenStudioSettings(app);
  }
}
