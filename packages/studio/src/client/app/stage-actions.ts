import { PICK_DETAIL_KINDS, pickBox, unit, type PickDetailKind } from "@liminalia/editor/pick";
import { STUDIO_DESKTOP_GLOBAL, TEST_PLAY_COMMENT_MAX, type ReviewStageMark, type StagePlayed, type StageReply, type StudioDesktopApi } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import { playedView } from "../model/played.ts";
import { downloadUrl } from "./details.tsx";
import type { StageAction as StageButton } from "../model/stage-controls.ts";
import { S } from "../strings.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** 編集画面のプレビュー（ステージ）に関する状態更新アクション。 */
export type StageAction =
  /** プレビュー用プレイヤー iframe からの応答メッセージを処理し、発生したイベントを手続き型ツールへ伝播する。 */
  | { type: "stage/received"; msg: StageReply }
  /** プレビュー操作バーのボタン押下またはショートカットキーによる操作を実行する。 */
  | { type: "stage/act"; action: StageButton }
  /** エディタのカーソルをプレビュー側の現在行へ移動し、実プレイ状態で状態パネル等を描画する（変数編集後の進行などで使用）。 */
  | { type: "stage/move"; at: { file: string; line: number }; played: StagePlayed | null };

/** プレビュー進行にエディタカーソルを追従させる際のデバウンス時間（ms。高速スキップ時は最終行のみ反映する）。 */
const FOLLOW_DELAY = 80;
/** ブラウザ上で開かれているか（?desktop=1 でない場合はスクリーンショット通知にダウンロードボタンを添える）。 */
const IN_BROWSER = typeof location !== "undefined" && new URLSearchParams(location.search).get("desktop") !== "1";

/** プレビュー usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "api" | "notify" | "script" | "layout" | "here" | "marks" | "stageVars" | "reviews" | "screens">;

const DETAIL_KINDS: ReadonlySet<string> = new Set(PICK_DETAIL_KINDS);

function sanitizePopupStage(raw: unknown): ReviewStageMark | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { x?: unknown; y?: unknown; box?: unknown; arrow?: unknown; element?: unknown; sourceAt?: unknown };
  if (!unit(m.x) || !unit(m.y)) return null;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const box = m.box !== undefined ? pickBox(m.box) : null;
  const a = !box && m.arrow && typeof m.arrow === "object" ? (m.arrow as { toX?: unknown; toY?: unknown }) : null;
  const arrow = a && unit(a.toX) && unit(a.toY) && (Math.abs(a.toX - m.x) >= 0.005 || Math.abs(a.toY - m.y) >= 0.005) ? { toX: round(a.toX), toY: round(a.toY) } : null;
  const e = m.element && typeof m.element === "object" ? (m.element as { kind?: unknown; name?: unknown }) : null;
  const kind = e && typeof e.kind === "string" && DETAIL_KINDS.has(e.kind) ? (e.kind as PickDetailKind) : null;
  const name = e && typeof e.name === "string" ? e.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) : "";
  const s = m.sourceAt && typeof m.sourceAt === "object" ? (m.sourceAt as { file?: unknown; line?: unknown }) : null;
  const sFile = s && typeof s.file === "string" ? s.file.replace(/[\u0000-\u001f\u007f]+/g, "").trim() : "";
  const sourceAt = sFile && sFile.length <= 200 && !sFile.includes("..") && typeof s?.line === "number" && Number.isInteger(s.line) && s.line >= 1 && s.line < 10_000_000 ? { file: sFile, line: s.line } : null;
  return {
    x: m.x,
    y: m.y,
    ...(box ? { box } : {}),
    ...(arrow ? { arrow } : {}),
    ...(kind ? { element: { kind, ...(name ? { name } : {}) } } : {}),
    ...(sourceAt ? { sourceAt } : {}),
  };
}

/** 編集画面プレビューの usecase を生成する（拡大切り替えと行マーカー更新のみ境界ツール側で同期描画する）。 */
export function stageUsecases(store: StudioStore, tools: Tools): (action: StageAction) => Promise<void> {
  const stage = store.stage;
  const c = stage.controls;
  const file = () => store.file.peekName();
  const editor = () => tools.script.editor!;
  /** 追従待機中の最新プレビュー位置（連続進行時は最後の位置のみエディタへ反映する）。 */
  let followPending: { at: { file: string; line: number }; played: StagePlayed | null } | null = null;
  let followTimer: ReturnType<typeof setTimeout> | null = null;
  /** 直近の stage-shown で状態パネルを描画した際の編集可否と systemVars のシリアライズキー（未変化時の重複再描画を省く）。 */
  let lastShownFactsKey: string | null = null;
  /** スクリーンショット撮影リクエストの実行中フラグ（多重実行防止用）。 */
  let shotBusy = false;

  /** プレビュー自体は再構築せず、エディタのカーソルをプレビューの行へ移動して実プレイ状態で関連パネルを更新する。 */
  async function moveToStage(at: { file: string; line: number }, played: StagePlayed | null): Promise<void> {
    if (!store.project.peek()!.files.some((f) => f.file === at.file)) return;
    // 書き換え前の原稿で進んだ位置は、いまの原稿の行番号と対応しない
    if (stage.outdated()) return;
    stage.driven = { ...at, played: played && stage.base ? playedView(stage.base, played) : null };
    if (at.file === file()) editor().gotoLine(at.line, false, true);
    else await tools.script.open(at.file, at.line, false);
    // 同一行に留まっていた場合もデバウンスを待たず即座に状態パネルと到達ルートを実プレイ状態へ更新する
    if (file() === at.file && editor().cursorLine() === at.line) tools.here.placeNow();
  }

  /**
   * プレビュー側で表示が始まった行へエディタのカーソルを追従させる（プレイヤー操作を妨げないようエディタへフォーカスは移さない）。
   * エディタ入力中、編集画面以外の表示中、または変更履歴・マージダイアログ表示中は追従しない。
   */
  async function follow(at: { file: string; line: number }, played: StagePlayed | null): Promise<void> {
    if (!c.follow || c.paused || store.shell.peek().surface !== "desk") return;
    if (editor().view.hasFocus || store.overlays.history.isOpen() || store.overlays.merge.isOpen()) return;
    await moveToStage(at, played);
  }

  /** プレビューが自走進行した際のハンドラ（追従モード有効時はデバウンスして最終行へエディタカーソルを合わせる）。 */
  function progressed(at: { file: string; line: number }, played: StagePlayed | null): void {
    tools.stageVars.progressed(played);
    if (!c.follow) return;
    followPending = { at, played };
    if (followTimer) return;
    followTimer = setTimeout(() => {
      followTimer = null;
      const next = followPending;
      followPending = null;
      if (next) void follow(next.at, next.played);
    }, FOLLOW_DELAY);
  }

  /** プレビューがブレークポイントで停止した際のハンドラ（一時停止状態に切り替え、該当行へカーソルを合わせて実プレイ状態で描画する）。 */
  async function broke(at: { file: string; line: number }, played: StagePlayed | null): Promise<void> {
    if (!c.paused) c.toggle("paused");
    tools.notify(S.stageBreak(at.file, at.line));
    if (store.shell.peek().surface !== "desk") tools.layout.setSurface("desk");
    tools.stageVars.progressed(played);
    stage.stoppedAt = at;
    store.marks.breakpoints.setStopped(true);
    await moveToStage(at, played);
    // ブレークポイント停止行のハイライトマーカーを更新する
    tools.marks.lineChanged();
  }

  /** プレイヤー iframe が再接続された際（データ更新等）に、一時変更していた変数値や停止表示をリセットして現在地スイープから再描画する。 */
  function reconnected(): void {
    if (stage.stoppedAt) {
      stage.stoppedAt = null;
      tools.marks.lineChanged();
    }
    // プレイヤーのランタイムが再初期化されて一時変更した変数値が消えるため、現在地の静的スイープ状態で再描画する
    const vars = tools.stageVars;
    if (!vars.active) return;
    stage.driven = null;
    tools.here.placeNow();
    if (!vars.active) return;
    vars.rebuilt();
    store.file.redrawFacts();
  }

  /** プレビューの一時停止・再開を切り替える（再開時は停止中のカーソル移動を反映し、保留していたスイープ再取得を実行する）。 */
  function pause(): void {
    const paused = c.toggle("paused");
    stage.setPaused(paused);
    if (paused) return;
    stage.stoppedAt = null;
    store.marks.breakpoints.setStopped(false);
    tools.marks.lineChanged();
    tools.here.placeNow();
    const here = store.file.here;
    if (here.held) {
      here.held = false;
      void tools.here.run({ type: "here/sweep" });
    }
  }

  /**
   * プレビューの現在画面をゲーム本来の解像度（Studio UI なし）で撮影し、`exports/shots/<ファイル>-<行>.png` に保存する（POST /shot）。
   * 撮影中はボタンを無効化し、完了後にデスクトップ版では「フォルダを開く」、ブラウザ版では「ダウンロード」ボタン付きで通知する。
   */
  async function takeShot(): Promise<void> {
    if (shotBusy) return;
    const req = stage.shotRequest();
    const f = req?.at?.file ?? file();
    if (!req || !f) return tools.notify(S.shot.nothing);
    const line = req.at?.line ?? editor().cursorLine();
    shotBusy = true;
    stage.setShotBusy(true);
    const api = tools.api;
    try {
      const cast = stage.currentCast();
      const r = await api.shot({ file: f, line, show: req.show, ...(cast ? { cast } : {}) });
      const desktop = (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];
      if (typeof desktop?.showFile === "function") tools.notify(S.shot.saved(r.path), { label: S.shot.openFolder, run: () => void desktop.showFile(r.path).catch((e: unknown) => tools.notify(errorText(e))) });
      else if (IN_BROWSER) tools.notify(S.shot.saved(r.path), { label: S.shot.download, run: () => downloadUrl(api.shotUrl(r.path), r.path.split("/").pop() ?? "shot.png") });
      else tools.notify(S.shot.saved(r.path));
    } catch (e) {
      tools.notify(S.shot.failed(errorText(e)));
    } finally {
      shotBusy = false;
      stage.setShotBusy(false);
    }
  }

  /** 別ウィンドウのプレビュー内で投稿されたコメントを検証して保存し、必要に応じてスクリーンショット撮影と AI 相談への追加を行う。 */
  async function submitPopupComment(msg: Extract<StageReply, { type: "liminalia:stage-comment-submit" }>): Promise<void> {
    if (typeof msg.id !== "string" || msg.id === "") return;
    const body = typeof msg.body === "string" ? msg.body.trim().slice(0, TEST_PLAY_COMMENT_MAX) : "";
    const mark = sanitizePopupStage(msg.stage);
    if (!body || !mark) {
      stage.sendCommentAck(msg.id, false, S.reviews.failed("invalid"));
      return;
    }
    const shown = stage.shownAt();
    const f = shown?.file ?? file();
    const line = shown?.line ?? (f ? editor().cursorLine() : null);
    if (!f || !line) {
      stage.sendCommentAck(msg.id, false, S.reviews.stage.nothing);
      return;
    }
    const req = msg.shot ? stage.shotRequest() : null;
    const cast = stage.currentCast();
    const shot = req ? { show: req.show, ...(cast ? { cast } : {}) } : null;
    const lines = (await tools.reviews.text(f))?.split("\n") ?? [];
    const before = new Set((store.reviews.peekList()?.threads ?? []).map((x) => x.id));
    const ok = await tools.reviews.act({ kind: "create", file: f, line, text: lines[line - 1] ?? "", body, stage: mark });
    if (!ok) {
      stage.sendCommentAck(msg.id, false);
      return;
    }
    stage.sendCommentAck(msg.id, true);
    const made = (store.reviews.peekList()?.threads ?? []).find((x) => !before.has(x.id) && x.file === f);
    if (made && shot) {
      void tools.api.reviewShot({ id: made.id, comment: made.comments[0]!.id, ...shot }).then(
        (list) => {
          store.reviews.setList(list);
          void tools.reviews.run({ type: "reviews/apply", reanchor: false });
        },
        (e: unknown) => tools.notify(S.reviews.stage.shotFailed(errorText(e))),
      );
    }
    if (made && msg.ai && tools.screens.ai) tools.screens.fixReviews([made.id]);
  }

  return async (action) => {
    if (action.type === "stage/move") return moveToStage(action.at, action.played);
    if (action.type === "stage/received") {
      const ev = stage.receive(action.msg);
      if (!ev) return;
      switch (ev.kind) {
        case "reconnect":
          lastShownFactsKey = null;
          return reconnected();
        case "varSet":
          lastShownFactsKey = null;
          return void tools.stageVars.answered(ev.msg);
        case "shown": {
          // 要求した画面の描画完了後、変数編集可否または systemVars に変化があった場合のみ状態パネルを再描画する
          const key = `${stage.canSetVar() ? 1 : 0}:${JSON.stringify(stage.systemVars())}`;
          if (key !== lastShownFactsKey) {
            lastShownFactsKey = key;
            store.file.redrawFacts();
          }
          return;
        }
        case "progress":
          return progressed(ev.at, ev.played);
        case "break":
          return broke(ev.at, ev.played);
        case "commentMode":
          store.reviews.mark.setOn(ev.active);
          return;
        case "commentSubmit":
          return submitPopupComment(ev.msg);
      }
    }
    switch (action.action) {
      case "mute":
        stage.setMuted(c.toggle("muted"));
        return;
      case "follow":
        stage.setFollow(c.toggle("follow"));
        return;
      case "popout":
        stage.togglePopout();
        return;
      case "fullscreen":
        if (!(await stage.toggleFullscreen())) tools.notify(S.stageFullscreenFailed);
        return;
      case "pause":
        return pause();
      case "large":
        // 外枠の拡大状態を同期描画してからペイン幅を復元し、CodeMirror を再計測する
        return tools.layout.large();
      case "shot":
        return takeShot();
    }
  };
}
