import { refresh, resolve, type Accessor, type SourceAccessor } from "solid-js";
import type { CoverageResult, ProjectInfo, SearchOptions, StoryMap } from "../../protocol.ts";
import type { StudioStore } from "./store.ts";
import type { Api } from "../api.ts";
import type { StudioTools } from "./tools.ts";
import type { CheckAction } from "./check-actions.ts";
import { previewUsecases, type PreviewAction } from "./preview-actions.ts";
import { fileUsecases, type FileAction } from "./file-actions.ts";
import { stageUsecases, type StageAction } from "./stage-actions.ts";
import { noticeUsecases, type NoticeAction } from "./notice-actions.ts";
import type { UndoAction } from "./view-undo.ts";
import { navUsecases, type NavAction } from "./nav-actions.ts";
import type { LayoutAction } from "./layout-actions.ts";
import type { MarksAction } from "./marks-actions.ts";
import type { HereAction } from "./here-actions.ts";
import { inspectorUsecases, type InspectorAction } from "./inspector-actions.ts";
import type { ReviewsAction } from "./reviews-actions.ts";
import { splitUsecases, type SplitAction } from "./split-actions.ts";
import { eventsUsecases, MAP_DELAY, projectLoaded, type EventsAction } from "./events.ts";

/**
 * Studio 画面の状態更新アクション定義（判別可能なユニオン型）。
 * コンポーネント、ブリッジ、初期化処理（app/assemble.ts）、公開 API から dispatch に渡し、usecase がサーバー API 呼び出しと store 更新を担う。
 * - dispatch の Promise は再取得が完了し、手続き型レイヤー（ブリッジ、CodeMirror、各タブ画面）への反映が終わった時点で解決する。file/open 以外は reject せず、取得失敗時は直前の値を維持する。呼び出し元は await 直後に peek や DOM を参照できる。
 * - usecase 内部では flush() を呼ばない。flush は手続き型コードとの境界（テスト用 API、CodeMirror コールバック、ブリッジの公開メソッド）でのみ行う。
 * - Undo 履歴（edit-undo.ts）は usecase 側で record する（状態変更 Action を追加する際は hooks にも登録する）。
 */
export type Action =
  /** プロジェクト情報（GET /project）を再取得する。シナリオ、キャスト、設定、素材の保存後や外部変更時に呼ぶ。 */
  | { type: "project/reload" }
  /** 変数一覧を再取得する（初回は取得を開始する）。シナリオが参照するシステム変数が変化した場合はプレビュー状態パネルの値も更新する。 */
  | { type: "project/variables" }
  /** liminalia.json の extra（用語集の読みやフローチャートのタイトル）を再取得する（初回は取得を開始する）。 */
  | { type: "project/extra" }
  /** インポート管理下にあるプロジェクトファイルの読み取り専用を解除し、Studio 上で編集可能にする。 */
  | { type: "project/unlock"; file: string }
  /** ストーリーマップが未取得であれば取得し、シーン一覧が参照する store.map.shown に格納する（取得済みなら再取得しない）。 */
  | { type: "map/load" }
  /**
   * ストーリーマップを再取得する。by が "map" の場合はマップ画面自身が描画するため再描画通知を省く。
   * later 指定時はデバウンスして最後の 1 回だけ実行する（Promise 自体は即座に解決する）。
   */
  | { type: "map/reload"; by?: "map"; later?: boolean }
  /** シーン一覧の横断検索条件を設定する（null で検索解除）。結果は store.toc.found に格納され、古い検索条件の結果は破棄される。 */
  | { type: "toc/search"; opts: SearchOptions | null }
  /**
   * 共有メタデータ（.liminalia/shared.json: 共同制作者のシーンマーカーや顔切り抜き範囲など）を再読み込みする（app/studio-state.ts）。
   * 顔切り抜き範囲が変わった場合はシーン一覧のサムネイルを更新し、表示中のフローチャートやキャラクター画面も再読み込みする。
   */
  | { type: "studio/shared" }
  /** Studio 用メタデータからシーンマーカーを再読み込みする（シーン名やファイル名の変更に伴い開発サーバーがキーを更新した際など）。変化があればシーン一覧とフローチャートを再描画する。 */
  | { type: "toc/marks" }
  /**
   * 指定 ID のタブ画面を再読み込みする（一度開いた画面のみ対象とし、完了まで待機する）。
   * シーンマーカー、共有メタデータ、ストーリーマップの変更時や、その画面での編集を Undo した際に StudioViewInstance.refresh を呼ぶ。
   */
  | { type: "view/reload"; id: string }
  /** 全ルートテストの結果を格納する（初回読み込み、実行完了、または実行中の途中経過）。 */
  | { type: "coverage/set"; result: CoverageResult | null }
  /** チェック画面のアクション（app/check-actions.ts）。 */
  | CheckAction
  /** プレビュー言語の切り替えアクション（app/preview-actions.ts）。 */
  | PreviewAction
  /** 開いているファイルとカーソル位置のアクション（app/file-actions.ts）。 */
  | FileAction
  /** デスクトップ編集画面のプレビュー操作アクション（app/stage-actions.ts）。 */
  | StageAction
  /** 通知バーのアクション（app/notice-actions.ts）。 */
  | NoticeAction
  /** 画面単位の Undo アクション（app/view-undo.ts）。 */
  | UndoAction
  /** 履歴の戻る・進むアクション（app/nav-actions.ts）。 */
  | NavAction
  /** レイアウト枠と表示設定の保存アクション（app/layout-actions.ts）。 */
  | LayoutAction
  /** 行マーカーおよびシーンマーカーのアクション（app/marks-actions.ts）。 */
  | MarksAction
  /** 現在行のスイープ・状態追跡アクション（app/here-actions.ts）。 */
  | HereAction
  /** コマンド編集フォームのアクション（app/inspector-actions.ts）。 */
  | InspectorAction
  /** レビューコメントのアクション（app/reviews-actions.ts）。 */
  | ReviewsAction
  /** 分割エディタ表示のアクション（app/split-actions.ts）。 */
  | SplitAction
  /** 外部ファイル変更イベントのアクション（app/events.ts）。 */
  | EventsAction;

export type Dispatch = (action: Action) => Promise<void>;

/**
 * 非同期 memo の解決を待機する（再取得は行わず、例外時は null を返す）。テスト用 API や dev/verify の待機（Studio.debug.settled）でも使用する。
 * 再取得を伴う待機には reload を使う（連続した refresh 要求が合流した場合は最後の値で解決する）。
 */
export async function settled<T>(read: Accessor<T>): Promise<T | null> {
  try {
    return await resolve(read);
  } catch {
    // 初回取得に失敗し直前の値も存在しない場合は null を返し、呼び出し元に委ねる
    return null;
  }
}

/** データを再取得し、解決した値を待機して返す（例外時は null）。 */
export async function reload<T>(read: SourceAccessor<T>): Promise<T | null> {
  try {
    return (await refresh(read)) as T;
  } catch {
    // 再取得に失敗し直前の値も存在しない場合は null を返し、呼び出し元に委ねる
    return null;
  }
}

/** dispatch 関数を生成する。tools の各プロパティは初期化途中で順次設定されるため、実行時に参照する。 */
export function createDispatch(store: StudioStore, tools: StudioTools, api: Api): Dispatch {
  /** 直近で後続処理へ反映した値（連続した再取得が 1 回に合流した場合、後続処理を重複実行しないための記録）。 */
  let lastProject: ProjectInfo | null = null;
  let lastMap: StoryMap | null = null;

  async function reloadProject(): Promise<void> {
    const before = store.project.peek();
    const p = await reload(store.project.data);
    // 再取得に失敗した（直前の値のまま）か、別の呼び出しで既に反映済みの場合はスキップ
    if (!p || p === before || p === lastProject) return;
    lastProject = p;
    projectLoaded(store, tools, dispatch);
    // シーン名やファイル名の変更時に開発サーバー側で更新されたシーンマーカーのキーを再同期する
    void dispatch({ type: "toc/marks" });
  }

  async function reloadVariables(): Promise<void> {
    const vars = store.project.variables;
    // ゲートを開いた同一 tick で resolve すると初期値（null）が返るため、初回も reload で待機する（実際のフェッチは 1 回のみ）
    vars.start();
    await reload(vars.data);
    vars.settle();
  }

  async function reloadExtra(): Promise<void> {
    const extra = store.project.extra;
    extra.start();
    await reload(extra.data);
  }

  async function loadMap(again: boolean, by: "map" | undefined): Promise<void> {
    const before = store.map.peek();
    const m = again ? await reload(store.map.data) : await settled(store.map.data);
    if (!m || m === lastMap || (again && m === before)) return;
    lastMap = m;
    store.map.show(m);
    // シーン一覧は store 上のマップを直接購読する。フローチャート画面以外からの更新でマップ表示中なら画面側もリフレッシュする
    if (store.shell.peek().surface === "map" && by !== "map") void dispatch({ type: "view/reload", id: "map" });
  }
  /** ストーリーマップの遅延再取得タイマー（保存時と外部変更時でタイマーを共有し、重複取得を防ぐ）。 */
  let mapTimer: ReturnType<typeof setTimeout> | null = null;

  const preview = previewUsecases(store, tools);
  const events = eventsUsecases(store, tools, (action) => dispatch(action));
  const file = fileUsecases(store, tools, (action) => dispatch(action));
  const stage = stageUsecases(store, tools);
  const notice = noticeUsecases(store);
  const nav = navUsecases(store, tools);
  const inspector = inspectorUsecases(store, tools);
  const split = splitUsecases(store, tools, (action) => dispatch(action));

  const dispatch: Dispatch = async (action) => {
    switch (action.type) {
      case "project/reload":
        return reloadProject();
      case "project/variables":
        return reloadVariables();
      case "project/extra":
        return reloadExtra();
      case "project/unlock":
        store.project.unlock(action.file);
        return;
      case "map/load":
        return loadMap(false, undefined);
      case "map/reload":
        if (action.later) {
          if (mapTimer) clearTimeout(mapTimer);
          mapTimer = setTimeout(() => void loadMap(true, undefined), MAP_DELAY);
          return;
        }
        return loadMap(true, action.by);
      case "toc/search":
        store.toc.search(action.opts);
        return;
      case "studio/shared": {
        const faces = await tools.state.reloadShared();
        if (faces === null) return;
        // 顔切り抜き設定が変わった場合、シーン一覧のサムネイルと状態パネルの顔アイコンを即座に再構築する
        if (faces) {
          store.toc.tracksChanged();
          tools.paint();
        }
        const surface = store.shell.peek().surface;
        if (surface === "map" || surface === "cast") void dispatch({ type: "view/reload", id: surface });
        return;
      }
      case "toc/marks":
        try {
          if (store.toc.takeMarks((await api.studioState()).sceneMarks ?? {})) await tools.marks.run({ type: "marks/scenes-changed" });
        } catch {
          // 読み込み失敗時は直前の状態を維持する
        }
        return;
      case "view/reload":
        // 各タブ画面の再読み込みは ViewHost.refresh に委譲する（例外を投げない）
        return tools.views.refresh(action.id);
      case "coverage/set":
        store.coverage.set(action.result);
        return;
      case "file/open":
      case "file/cursor":
      case "file/diagnostics":
      case "file/tabs":
      case "file/tab-close":
      case "file/tab-others":
      case "file/chars":
      case "file/saved":
        return file(action);
      case "here/sweep":
      case "here/track":
      case "here/place":
      case "here/place-soon":
      case "here/film":
      case "here/reset":
        return tools.here.run(action);
      case "stage/received":
      case "stage/act":
      case "stage/move":
        return stage(action);
      case "notice/show":
      case "notice/run":
      case "notice/kept":
      case "notice/clear-undo":
        notice(action);
        return;
      case "undo/view":
        return tools.undo.undoView(action.dir);
      case "shell/fold":
      case "shell/zoom":
      case "shell/theme":
      case "shell/panel":
      case "shell/cover":
        tools.layout.run(action);
        return;
      case "marks/load":
      case "marks/place-bookmarks":
      case "marks/bookmark-toggle":
      case "marks/bookmark-jump":
      case "marks/bookmark-remove":
      case "marks/breakpoint-remove":
      case "marks/breakpoint-cond":
      case "marks/breakpoint-clear":
      case "marks/scene-edit":
      case "marks/scenes-changed":
        return tools.marks.run(action);
      case "nav/go":
      case "nav/remember":
        return nav(action);
      case "inspector/follow":
      case "inspector/open":
      case "inspector/close":
      case "inspector/apply":
        inspector(action);
        return;
      case "reviews/load":
      case "reviews/act":
      case "reviews/apply":
      case "reviews/here":
      case "reviews/compose":
      case "reviews/open-at":
      case "reviews/author":
        return tools.reviews.run(action);
      case "split/open":
      case "split/close":
      case "split/swap":
      case "split/saved":
      case "split/cursor":
      case "split/preview":
      case "split/pick":
      case "split/menu":
        return split(action);
      case "undo/entry":
        await tools.undo.undoEntry(action.surface, action.op);
        return;
      case "preview/load":
      case "preview/choose":
        return preview(action);
      case "project/changed":
      case "studio/reload":
      case "project/reimport":
        return events(action);
      default:
        return tools.check.run(action);
    }
  };
  return dispatch;
}
