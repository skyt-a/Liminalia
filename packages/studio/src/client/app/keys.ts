import type { EditorState } from "@codemirror/state";
import { keepPhoneSession } from "./mobile-session.ts";
import { stageKey } from "../model/stage-controls.ts";
import { toggleShortcuts } from "../shortcuts.tsx";
import { isMac, S } from "../strings.ts";
import type { StudioApp } from "./context.ts";
import { IN_BROWSER } from "./desktop.ts";
import { openQuick, screenOrder, setZoom, stepZoom } from "./quick.ts";
import { playFrom } from "./run.ts";
import * as Ops from "./script-ops.ts";
import { typingInField, VIEW_UNDO } from "./view-undo.ts";

/**
 * グローバルキーボードショートカット、マウスの戻る・進むボタン、F6 ペイン移動、およびページ非表示・離脱時の保存・バックアップ処理を window に登録する。
 */

/**
 * 画面全体のキーボードイベントを処理する。デスクトップ版のネイティブメニューと競合しないようブラウザ既定動作を抑止する。
 * 主な割り当て: ⌘K（デスクトップ版は ⌘P も）クイックオープン、⌘S 即時保存、⌘⇧F 全文検索、⌘＋／⌘−／⌘0 ズーム、⌘1〜9 画面切り替え、
 * プレビュー操作（⌘⇧P 一時停止、⌘⇧M ミュート、⌘⇧B 拡大、⌘⇧Enter 全画面）。asking はデスクトップシェルへの遷移要求中フラグ。
 */
export function bindKeys(app: StudioApp, asking: () => boolean): void {
  const { tools } = app;
  window.addEventListener(
    "keydown",
    (e) => {
      if (!handleKey(app, e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  // マウスの戻る・進むボタンでブラウザ履歴遷移を抑止し、Studio 内のナビゲーション履歴を移動する
  window.addEventListener("mouseup", (e) => mouseNav(app, e), true);
  window.addEventListener("mousedown", (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  }, true);
  // タブがバックグラウンドへ隠れたタイミングで未保存の変更とメタデータをフラッシュする
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    keepPhoneSession(app);
    void tools.script.flush().catch(() => {
      // 非表示後のエラー通知は見えないため省略する（保存失敗はエラーステータスとして残り、復帰時に再試行できる）
    });
    tools.state.remember();
  });
  // ウィンドウ終了・リロード・プロジェクト切り替え時に、未保存・保存失敗・競合中の変更がある場合のみ離脱をブロックする
  // （保存可能な変更は即座に書き込みを開始し、デスクトップ版では Electron 側の will-prevent-unload で確認ダイアログを出す）。
  // 判定対象は現在開いているシナリオと分割エディタのみ（他ファイルは切り替え前に保存完了を保証している）。
  // イベントハンドラ自体は同期実行のまま、離脱フラグ設定とローカルバックアップを script.beforeUnload で行う
  window.addEventListener("beforeunload", (e) => {
    if (!tools.script.beforeUnload(asking(), !!tools.split?.unsaved)) return;
    void tools.script.flush().catch(() => {
      // 保存未完了のまま離脱しようとした場合はブラウザの確認ダイアログと次回起動時のバックアップ復元で保護する
    });
    e.preventDefault();
    e.returnValue = "";
  });
  // 離脱確認ダイアログでキャンセルして編集を続行した場合は、以後のバックアップから離脱フラグを外す
  for (const type of ["keydown", "pointerdown"] as const) window.addEventListener(type, () => (tools.script.leaving = false), true);
  // ブロック後に実際にページを離れた（確認ダイアログで「保存せず閉じる／離れる」を選んだ）場合はバックアップも破棄する。
  // 別プロセスでの再起動時に新ページ側が先に読み込むケースに備え、left フラグでも判別できるようにする（restoreUnsaved）
  window.addEventListener("pagehide", (e) => {
    if (!tools.script.leaving) keepPhoneSession(app);
    tools.script.pageHidden(e.persisted, tools.split?.file);
  });
}

/** マウスの戻る（button 3）・進む（button 4）ボタンを処理する（フォーカスを持つプレビュー iframe の window からも呼ばれる）。 */
export function mouseNav(app: StudioApp, e: MouseEvent): void {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  e.stopPropagation();
  void app.dispatch({ type: "nav/go", dir: e.button === 3 ? -1 : 1 });
}

/**
 * F6 / ⇧F6 でフォーカスを次のペインへ巡回移動する（編集画面ではシーン一覧・エディタ・プレビュー・フィルムストリップ・上部バーを巡回し、閉じたペインはスキップ。
 * 他画面では上部バーとアクティブ画面の間を往復する）。
 */
export function cyclePane(app: StudioApp, dir: 1 | -1): void {
  const { store, tools } = app;
  const refs = tools.refs;
  const shell = store.shell.peek();
  const closed = (id: "toc" | "right" | "filmstrip") => shell.closed.includes(id);
  const visible = (el: Element | null | undefined): el is HTMLElement => el instanceof HTMLElement && el.offsetParent !== null;
  const first = (el: HTMLElement) => () => {
    const target = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].find((x) => x.tabIndex >= 0 && visible(x));
    (target ?? el).focus({ preventScroll: true });
  };
  const desk = refs.desk!;
  const surface = shell.surface === "desk" ? null : document.querySelector<HTMLElement>(shell.surface === "check" ? ".check-surface" : `.view-surface[data-view="${CSS.escape(shell.surface)}"]`);
  const script = desk.querySelector<HTMLElement>(".script");
  const right = desk.querySelector<HTMLElement>(".right");
  const panes: { el: HTMLElement | null; focus: () => void }[] = surface
    ? [{ el: surface, focus: first(surface) }]
    : [
        { el: closed("toc") ? null : (refs.toc ?? null), focus: () => tools.toc.focusList() },
        { el: script, focus: () => tools.script.editor!.view.focus() },
        { el: closed("right") ? null : right, focus: () => right && first(right)() },
        { el: closed("filmstrip") ? null : (refs.film ?? null), focus: () => first(refs.film!)() },
      ];
  const topbar = refs.topbar!;
  panes.push({ el: topbar, focus: first(topbar) });
  const open = panes.filter((p): p is { el: HTMLElement; focus: () => void } => visible(p.el));
  if (open.length === 0) return;
  const active = document.activeElement;
  const at = open.findIndex((p) => active instanceof Node && p.el.contains(active));
  const next = at < 0 ? (dir > 0 ? 0 : open.length - 1) : (at + dir + open.length) % open.length;
  open[next]!.focus();
}

/** Studio のショートカットキーであれば実行して true を返す（メイン window・プレビュー iframe・各タブ画面から共通で呼ばれる）。 */
export function handleKey(app: StudioApp, e: KeyboardEvent): boolean {
  const { store, tools, dispatch } = app;
  const surface = store.shell.peek().surface;
  const file = store.file.peekName();
  const editor = () => tools.script.editor!;
  const mod = e.metaKey || e.ctrlKey;
  // ? または ⌘/ でショートカット一覧を開く（テキスト入力中の ? と、コードエディタ内の ⌘/ 行コメント操作は優先させる）
  const inCode = !!(document.activeElement as HTMLElement | null)?.closest?.(".cm-editor");
  if ((e.key === "?" && !mod && !e.altKey && !typingInField()) || (e.key === "/" && mod && !e.altKey && !e.shiftKey && !inCode)) {
    toggleShortcuts();
    return true;
  }
  // F6 / ⇧F6: 主要ペイン間でフォーカスを順送り・逆送りする
  if (e.key === "F6" && !mod && !e.altKey) {
    if (document.querySelector("dialog[open], .overlay:not([hidden])")) return false;
    cyclePane(app, e.shiftKey ? -1 : 1);
    return true;
  }
  // F12: カーソル位置（または行内の最初）のジャンプ先へ移動する
  if (e.key === "F12" && !mod && !e.altKey && !e.shiftKey) {
    if (surface !== "desk" || !file) return false;
    const head = editor().state.selection.main.head;
    const line = editor().state.doc.lineAt(head);
    if (!Ops.gotoTarget(app, line.number, head - line.from)) tools.notify(S.nav.gotoNone);
    return true;
  }
  // ⇧F12: カーソル行のマクロ（呼び出しまたは @define）の参照箇所一覧を開く
  if (e.key === "F12" && !mod && !e.altKey && e.shiftKey) {
    if (surface !== "desk" || !file) return false;
    const line = editor().cursorLine();
    const name = Ops.macroOfLine(app, line);
    if (name === null) tools.notify(S.nav.gotoNone);
    else {
      const at = Ops.cursorPoint(app, line);
      void Ops.showMacroUses(app, name, at.x, at.y);
    }
    return true;
  }
  // M: プレビューへのコメントピン追加モードを切り替える（編集画面でテキスト入力フォーカスがないときのみ有効）
  if (e.code === "KeyM" && !mod && !e.altKey && !e.shiftKey && !e.repeat && !e.isComposing) {
    if (surface !== "desk" || !file || typingInField() || document.activeElement instanceof HTMLSelectElement) return false;
    const mark = store.reviews.mark;
    // 開始できるのはプレビューが表示中または別ウィンドウ表示中のときのみ（右ペイン閉鎖・プレビュー折りたたみ・全画面中は不可。終了は常時可）
    if (!mark.on() && !store.stage.popped()) {
      const box = tools.refs.desk?.querySelector<HTMLElement>(".stage-box");
      if (!box?.offsetParent || document.fullscreenElement || document.documentElement.classList.contains("stage-pseudo-fs-on")) return false;
    }
    const next = !mark.on();
    mark.setOn(next);
    if (store.stage.popped() && next) store.stage.focusPopup();
    return true;
  }
  // ⌘⌥K: カーソル行のブックマーク切り替え（F2 / ⇧F2 は次・前のブックマークへ移動）
  if (mod && e.altKey && !e.shiftKey && e.code === "KeyK") {
    if (surface !== "desk") return false;
    void dispatch({ type: "marks/bookmark-toggle" });
    return true;
  }
  if (e.key === "F2" && !mod && !e.altKey) {
    if (surface !== "desk") return false;
    void dispatch({ type: "marks/bookmark-jump", dir: e.shiftKey ? -1 : 1 });
    return true;
  }
  // ⌘⌥R: 選択テキストにルビを振る
  if (mod && e.altKey && !e.shiftKey && e.code === "KeyR") {
    if (surface !== "desk") return false;
    Ops.addRuby(app);
    return true;
  }
  // ⇧⌘⌥A: AI ワイド表示モードと通常のシナリオ編集レイアウトを切り替える
  if (mod && e.altKey && e.shiftKey && e.code === "KeyA") {
    if (!tools.screens.ai) return false;
    tools.layout.setAiWide(!(surface === "desk" && store.shell.peek().aiWide));
    return true;
  }
  // ⌘⌥A: カーソル行または選択範囲について AI に相談する
  if (mod && e.altKey && !e.shiftKey && e.code === "KeyA") {
    if (surface !== "desk" || !file || !!!tools.screens.ai) return false;
    // 選択行（未選択時はカーソル行）の直下にインライン相談欄を開く（タッチ端末では AI ペインへ切り替える）
    const review = tools.screens.review;
    if (review?.canAsk) review.ask(selectedLines(editor().state));
    else tools.screens.consultHere();
    return true;
  }
  // ⌘⌥D: カーソル行に演出メモ（// @memo ）を挿入して入力を開始する
  if (mod && e.altKey && !e.shiftKey && e.code === "KeyD") {
    if (surface !== "desk" || !file) return false;
    return editor().insertDirectionMemo();
  }
  // ⌘⌥Enter: カーソル行の演出メモ（// @memo）からコマンド候補をインライン展開する
  if (mod && e.altKey && !e.shiftKey && e.key === "Enter") {
    if (surface !== "desk" || !file || !tools.screens.ai) return false;
    return editor().expandDirectionMemo();
  }
  // ⌘⌥P: カーソル行からテストプレイを開始する（⌥ 押下で e.key が変化するため e.code で判定）
  if (mod && e.altKey && !e.shiftKey && e.code === "KeyP") {
    const split = tools.split;
    if (surface === "desk" && split?.focused && split.file) playFrom(app, split.file, split.cursorLine());
    else if (surface === "desk" && file) playFrom(app, file, editor().cursorLine());
    return true;
  }
  if (!mod || e.altKey) return false;
  const key = e.key.toLowerCase();
  // 上部バー順の画面切り替え（1〜9）。Windows / Linux ブラウザでは Ctrl+1〜9 がタブ切り替えと競合するため Ctrl+Shift+1〜9 も受け付ける
  // （macOS の ⌘⇧3〜5 は OS のスクリーンショット機能と競合するため除外）
  const digit = e.shiftKey ? (isMac ? null : /^Digit([1-9])$/.exec(e.code)?.[1]) : /^[1-9]$/.test(key) ? key : null;
  const screen = digit ? Number(digit) : null;
  const order = screenOrder(app);
  const action = stageKey(e);
  if (action) {
    if (surface === "desk") void dispatch({ type: "stage/act", action });
  } else if ((key === "k" || (key === "p" && !IN_BROWSER)) && !e.shiftKey) openQuick(app);
  else if (e.key === "[" && !e.shiftKey) void dispatch({ type: "nav/go", dir: -1 });
  else if (e.key === "]" && !e.shiftKey) void dispatch({ type: "nav/go", dir: 1 });
  else if (key === "s") void tools.script.flushOrTell();
  else if (key === "f" && e.shiftKey) Ops.findAll(app);
  else if (key === "f" && !e.shiftKey && Ops.find(app)) {
    // ⌘F: 開いているファイル内の検索パネルを開く
  } else if (key === "=" || key === "+" || (key === ";" && e.shiftKey)) stepZoom(app, 1);
  else if (key === "-") stepZoom(app, -1);
  else if (key === "0") setZoom(app, 1);
  // タイムライン・ボイス・素材（BGM ループ設定）画面では、その画面内の編集履歴を ⌘Z / ⇧⌘Z（非 Mac は Ctrl+Y も可）で Undo / Redo する
  else if ((key === "z" || (key === "y" && !isMac && !e.shiftKey)) && VIEW_UNDO.has(surface) && !typingInField()) void dispatch({ type: "undo/view", dir: key === "z" && !e.shiftKey ? "undo" : "redo" });
  else if (screen !== null && order[screen - 1]) tools.layout.setSurface(order[screen - 1]!);
  else return false;
  return true;
}

/** エディタで選択中の行範囲（1 始まり）を返す。未選択時はカーソル行とし、選択終端が行頭にある場合はその行を含めない。 */
function selectedLines(state: EditorState): { from: number; to: number } {
  const sel = state.selection.main;
  const from = state.doc.lineAt(sel.from).number;
  const end = state.doc.lineAt(sel.to);
  return { from, to: !sel.empty && sel.to === end.from && end.number > from ? end.number - 1 : end.number };
}
