import { resolve } from "solid-js";
import { pluginsReturnMarked, PLUGINS_RETURN_QUERY } from "../plugins-view.tsx";
import { STUDIO_API, STUDIO_EVENT, STUDIO_RESTART, type ProjectInfo, type StudioEvent } from "../../protocol.ts";
import { WINDOW_ID } from "../api.ts";
import { isImage } from "../model/assets.ts";
import { errorText } from "../errors.ts";
import { S } from "../strings.ts";
import { applyWorkScreen } from "../work-screen.ts";
import type { Dispatch } from "./actions.ts";
import type { StudioApp } from "./context.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** 外部ファイル変更に関する状態更新アクション（actions.ts の Action の一部）。 */
export type EventsAction =
  /**
   * 外部変更（別アプリでの保存、cast.json、liminalia.json、各種データファイル更新）に伴い派生データを一括更新する。
   * 行状態キャッシュと現在地スイープを破棄して再取得し、構文チェックとストーリーマップを遅延再取得する（問題数・バッジ・波線も check/run で更新される）。
   */
  | { type: "project/changed" }
  /**
   * 外部（別エディタ、AI CLI、Git 等）で変更されたプロジェクト全体を再読み込みする（「更新」操作）。
   * 未保存の変更を先にフラッシュしてから、ファイル一覧・キャスト・素材・現在ファイル・現在地・プレビュー・構文チェックを再取得する。
   * プロジェクト設定やコマンドプラグインが変化していた場合、デスクトップ版では開発サーバーを再起動して同じファイルの同じ行を開き直し、ブラウザ版では再起動を案内する。
   */
  | { type: "studio/reload"; stay?: boolean }
  /**
   * インポート元（TyranoScript の .ks ファイル群）から再インポートを実行する。
   * 更新された .lim ファイルはファイル監視イベント経由で通知され、未編集のファイルはそのまま再読み込みされる。
   */
  | { type: "project/reimport" };

/** 外部変更 usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "api" | "look" | "notify" | "script" | "state" | "views" | "plugins" | "askApp">;

/** 保存または外部変更からストーリーマップの遅延再取得を行うまでの待機時間（ms）。 */
export const MAP_DELAY = 1200;

/** プロジェクト設定の画面解像度とキャラクターのテーマ色・顔アイコン設定を反映する（起動時および再読み込み時）。 */
export function applyProject(tools: Pick<StudioTools, "look">, project: ProjectInfo): void {
  applyWorkScreen(project.screen);
  tools.look.cast = project.cast;
}

/** Studio 用ローカルメタデータを読み込み（app/studio-state.ts）、ブックマーク状態を初期化する。 */
export async function loadStudioState(store: StudioStore, tools: Pick<StudioTools, "state">): Promise<void> {
  const st = await tools.state.load();
  if (st) store.marks.bookmarks = new Map(Object.entries(st.bookmarks ?? {}));
}

/**
 * プロジェクト情報再取得後の反映処理（project/reload の後半で、内容が変化したときに 1 回だけ実行）。
 * flush を伴うブリッジや CodeMirror を更新するため Solid の effect にはしない。エディタ文脈・キャラクター表示・ファイルタブ・各機能画面へ変更を伝播する。
 */
export function projectLoaded(store: StudioStore, tools: Pick<StudioTools, "look" | "state" | "script" | "views" | "plugins">, dispatch: Dispatch): void {
  applyProject(tools, store.project.peek()!);
  void tools.state.loadVariantUse();
  tools.script.contextChanged();
  void dispatch({ type: "file/tabs", tabs: store.file.peekTabs() });
  tools.views.projectChanged();
  tools.plugins.views.projectChanged();
}

/** 外部で書き換わったシナリオをプレビューに読み直させる（表示し直す行は、続く project/changed の再計算後に決まる）。 */
function scenarioRewritten(store: StudioStore): void {
  store.stage.driven = null;
  store.stage.sourceChanged();
}

/** 外部変更アクションの usecase を生成する。 */
export function eventsUsecases(store: StudioStore, tools: Tools, dispatch: Dispatch): (action: EventsAction) => Promise<void> {
  function changed(): void {
    void dispatch({ type: "here/reset" });
    void dispatch({ type: "here/sweep" });
    void dispatch({ type: "here/track" });
    void dispatch({ type: "check/run", later: true });
    // シーン一覧の冒頭文と、表示中であればフローチャート画面を遅延更新する
    void dispatch({ type: "map/reload", later: true });
  }

  async function reload(stay: boolean): Promise<void> {
    const project = store.project;
    if (project.peekReloading()) return;
    project.setReloading(true);
    tools.notify(S.reloading);
    try {
      try {
        await tools.script.flush();
      } catch (e) {
        tools.notify(typeof e === "string" ? e : S.save.error);
        return;
      }
      let r;
      try {
        r = await tools.api.reload();
      } catch (e) {
        tools.notify(S.reloadFailed(errorText(e)));
        return;
      }
      const script = tools.script;
      const file = script.file;
      const line = script.editor!.cursorLine();
      if (!r.ok) {
        if (new URLSearchParams(location.search).get("desktop") === "1") {
          // プラグイン画面（導入後の「再起動」など）からのリロード要求であれば、再起動後もプラグインタブへ復帰させる
          const back = pluginsReturnMarked() ? { surface: PLUGINS_RETURN_QUERY } : {};
          const params = new URLSearchParams({ ...(file ? { file, line: String(line) } : {}), ...back });
          const q = params.size > 0 ? `?${params}` : "";
          tools.askApp(`${STUDIO_RESTART}${q}`);
        } else tools.notify(S.reloadRestart);
        return;
      }
      // 進行中の再取得があれば完了を待ってから格納する（途中で上書きすると後から解決した古いレスポンスに巻き戻されるのを防ぐ）
      try {
        await resolve(() => project.data());
      } catch {
        // 初回取得が失敗していた場合（直前の値なし）はそのまま新しい値を格納する
      }
      project.set(r.project);
      applyProject(tools, r.project);
      await loadStudioState(store, tools);
      void dispatch({ type: "here/reset" });
      store.stage.driven = null;
      // 開いているファイルは Undo 履歴を保ったままディスク上の最新内容に同期する（他ファイルは次回オープン時に読み込まれる）
      script.release();
      store.stage.setCast(r.project.cast);
      store.stage.reload();
      const files = r.project.files;
      const next = file && files.some((f) => f.file === file) ? file : (files[0]?.file ?? null);
      if (next) await script.open(next, next === file ? line : undefined, false, stay);
      void dispatch({ type: "check/run" });
      tools.views.projectChanged();
      tools.plugins.views.projectChanged();
      await tools.views.refresh();
      await tools.plugins.views.refresh();
      await tools.plugins.panes.refresh();
      await dispatch({ type: "reviews/load" });
      tools.notify(S.reloaded);
    } finally {
      project.setReloading(false);
    }
  }

  async function reimport(): Promise<void> {
    const shell = store.shell;
    if (!store.project.peek()!.importManaged) {
      tools.notify(S.reimportNotManaged);
      return;
    }
    // 再インポート開始時は結果バナーを一旦非表示にする（内容は次回結果到着まで保持）
    shell.write((s) => {
      s.reimport = { ...s.reimport, running: true, hidden: true };
    });
    try {
      // テストハーネス（dev/snap-shell.ts）による api.reimport の差し替えに対応するため呼び出し時に参照する
      const r = await tools.api.reimport();
      tools.notify(S.reimportDone(r.matched, r.files));
      if (r.problems.length > 0) {
        const problems = { count: r.problems.length, shown: r.problems.slice(0, 10), report: r.reportPath };
        shell.write((s) => {
          s.reimport = { ...s.reimport, hidden: false, problems, failed: null };
        });
      }
      void dispatch({ type: "check/run" });
    } catch (e) {
      const failed = errorText(e);
      shell.write((s) => {
        s.reimport = { ...s.reimport, hidden: false, problems: null, failed };
      });
    } finally {
      shell.write((s) => {
        s.reimport = { ...s.reimport, running: false };
      });
    }
  }

  return async (action) => {
    switch (action.type) {
      case "project/changed":
        changed();
        return;
      case "studio/reload":
        return reload(action.stay === true);
      case "project/reimport":
        return reimport();
    }
  };
}

/**
 * 開発サーバーのファイル監視から届いた外部変更イベントを対応する Action へ変換して実行する。
 * この画面自身が保存した変更は保存時に反映済みのためスキップし、同一プロジェクトを別ウィンドウ等で開いている場合のみ再読み込みする。
 */
export async function onStudioEvent(app: StudioApp, ev: StudioEvent): Promise<void> {
  const { store, tools, dispatch } = app;
  if ("by" in ev && ev.by === WINDOW_ID) return;
  switch (ev.type) {
    case "file-changed": {
      const script = tools.script;
      if (ev.file === script.file && script.sync && ev.hash !== script.sync.base.hash) {
        await script.sync.externalChange(ev.hash);
      }
      await tools.split?.externalChange(ev.file, ev.hash);
      scenarioRewritten(store);
      await dispatch({ type: "project/reload" });
      // 他シナリオファイルの変更時は現在行までの到達ルートやプロジェクト全体のチェック結果も影響を受けるため再計算する
      void dispatch({ type: "project/changed" });
      break;
    }
    case "file-added":
    case "file-removed":
      scenarioRewritten(store);
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "project/changed" });
      break;
    case "cast-changed":
      // キャスト定義が変わると台詞話者の解釈も変わるため、プロジェクト情報・行状態・ルート・構文チェックを再取得する
      await dispatch({ type: "project/reload" });
      store.stage.setCast(store.project.peek()!.cast);
      void dispatch({ type: "project/changed" });
      break;
    case "variables-changed":
      // commandDefaults の変更をエディタ補完やコマンド編集フォームへ反映するため、プロジェクト情報と extra を再取得する
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "project/extra" });
      // 変数初期値の変更時は現在地の状態スイープを初期値から再計算する
      void dispatch({ type: "project/changed" });
      break;
    case "config-changed":
      // チェック設定・翻訳ファイル・ボイス固定番号の変更時はプロジェクト情報を更新し、設定関連画面の再描画と再チェックを行う
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "check/run", later: true });
      break;
    case "assets-changed": {
      const images = ev.paths?.filter(isImage);
      if (!images || images.length) {
        tools.look.imagesChanged(images);
        store.stage.imagesChanged(images);
      }
      // 素材ファイル増減時は補完候補と欠落素材チェックを最新の一覧で更新する
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "check/run" });
      break;
    }
    case "screens-changed":
      // カスタム CSS・画面テンプレート・画面スクリプトの変更時は関連画面をリフレッシュし、遅延構文チェックを走らせる
      tools.views.projectChanged();
      void dispatch({ type: "check/run", later: true });
      break;
    case "data-changed":
      tools.views.dataChanged(ev.name);
      tools.plugins.views.dataChanged(ev.name);
      // データファイル内のジャンプ先変更などは構文チェックと到達ルートに影響するため再計算する
      void dispatch({ type: "project/changed" });
      break;
    case "reviews-changed":
      await dispatch({ type: "reviews/load" });
      break;
    case "studio-state-changed":
      await dispatch({ type: "studio/shared" });
      break;
    case "agent-task":
      tools.agents?.taskChanged(ev.task);
      tools.phoneAgents?.taskChanged(ev.task);
      break;
  }
  // キャスト・変数・設定・データが変更された場合、全ルートテスト結果は旧設定扱いに更新する（シナリオ変更は画面側でハッシュ比較する）
  if (ev.type === "cast-changed" || ev.type === "variables-changed" || ev.type === "config-changed" || ev.type === "data-changed") void dispatch({ type: "coverage/load" });
}

/** Vite HMR 経由で開発サーバーからの外部変更イベントを購読する（開発サーバー非接続環境では何もしない）。 */
export function listenStudioEvents(app: StudioApp): void {
  const hot = import.meta.hot;
  if (hot) hot.on(STUDIO_EVENT, (ev: StudioEvent) => void onStudioEvent(app, ev));
  if (new URLSearchParams(location.search).get("lan") === "1") listenPhoneEvents(app);
  else if (hot && !("__LIMINALIA_HOT__" in globalThis)) listenPhoneEvents(app, true);
}

/** モバイル LAN 接続時はページやエディタを再構築せず、変更イベントストリームの差分のみを継続購読する。 */
function listenPhoneEvents(app: StudioApp, agentsOnly = false): void {
  const { tools, store, dispatch } = app;
  let since = tools.api.eventsCursor;
  let stream: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 1000;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let lastResponse = 0;
  const status = (connected: boolean) => tools.env.mobile?.setConnected?.(connected);
  let pending: Promise<void> = Promise.resolve();
  const close = () => {
    clearTimeout(timer);
    clearTimeout(watchdog);
    stream?.close();
    stream = null;
  };
  const retryLater = () => {
    close();
    status(false);
    if (!document.hidden) timer = setTimeout(connect, retry);
    retry = Math.min(10000, retry * 2);
  };
  const connect = () => {
    if (stream || document.hidden) return;
    clearTimeout(timer);
    const current = new EventSource(`${STUDIO_API}/events?since=${encodeURIComponent(since)}`);
    stream = current;
    lastResponse = Date.now();
    // Wi-Fi 復帰直後など接続成否自体が返らないケースに備えてウォッチドッグタイマーで再試行する
    watchdog = setTimeout(retryLater, 10_000);
    const alive = () => {
      if (current !== stream) return;
      lastResponse = Date.now();
      clearTimeout(watchdog);
      watchdog = setTimeout(retryLater, 40_000);
      retry = 1000;
      status(true);
    };
    current.addEventListener("heartbeat", alive);
    const receive = (e: MessageEvent, run?: () => Promise<void>) => {
      if (current !== stream) return;
      alive();
      pending = pending.then(async () => {
        if (current !== stream) return;
        await run?.();
        since = e.lastEventId;
      }).catch(err => {
        if (current !== stream) return;
        tools.notify(S.reloadFailed(errorText(err)));
        retryLater();
      });
    };
    current.onmessage = e => receive(e, async () => {
      const event = JSON.parse(e.data) as StudioEvent;
      if (!agentsOnly || event.type === "agent-task") await onStudioEvent(app, event);
    });
    current.addEventListener("cursor", e => receive(e));
    current.addEventListener("resync", e => receive(e, async () => {
      tools.look.imagesChanged();
      store.stage.imagesChanged();
      // イベント履歴の上限超過または Mac 側サーバーの再起動を検知した場合はプロジェクトを再取得し、編集中ファイルは通常の競合解決フローへ回す
      await dispatch({ type: "project/reload" });
      const sync = tools.script.sync;
      const project = store.project.peek();
      const disk = project?.files.find(f => f.file === sync?.file);
      if (sync && disk && disk.hash !== sync.base.hash) {
        await sync.externalChange(disk.hash);
      }
      scenarioRewritten(store);
      if (project) store.stage.setCast(project.cast);
      await Promise.all([dispatch({ type: "project/changed" }), dispatch({ type: "project/extra" }), dispatch({ type: "reviews/load" }), dispatch({ type: "studio/shared" })]);
      await tools.views.refresh();
      await tools.plugins.views.refresh();
      // AI エージェントの承認待ち件数や完了通知を下部バーのバッジへ反映するため、接続断中の差分を再取得して同期する
      await tools.phoneAgents?.reload();
      if (tools.agents?.session.state()) await tools.agents.session.load();
    }));
    current.onerror = () => {
      if (current !== stream) return;
      retryLater();
    };
  };
  const resume = () => {
    if (document.hidden) return;
    if (stream && Date.now() - lastResponse > 15_000) close();
    if (!stream) { status(false); connect(); }
  };
  document.addEventListener("visibilitychange", () => document.hidden ? close() : resume());
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  window.addEventListener("offline", () => { close(); status(false); });
  window.addEventListener("online", () => { close(); resume(); });
  resume();
}
