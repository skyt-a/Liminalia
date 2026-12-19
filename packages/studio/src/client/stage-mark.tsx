import { createEffect, createMemo, createSignal, For, onSettled, Show, useContext, type Accessor } from "solid-js";
import type { PickDetail } from "@liminalia/editor/pick";
import type { ReviewStageArrow, ReviewStageBox, ReviewStageMark, ReviewThread } from "../protocol.ts";
import { formatDirectionMemo } from "../direction-memos.ts";
import { Check } from "./agent-settings-parts.tsx";
import { AppContext, ShellContext, type StudioApp } from "./app/context.ts";
import type { StageMarkDraft } from "./app/reviews-store.ts";
import { reviewMarks } from "./editor/reviews.tsx";
import { errorText } from "./errors.ts";
import { gameOrigin } from "./game-origin.ts";
import { marksIn, type Look } from "./look.tsx";
import { spriteImage } from "./model/peek.ts";
import { createPickController, type Picked } from "./model/pick.ts";
import { elementName } from "./model/pick-info.ts";
import { resolveStageMarkLine, reviewNumbers, reviewSummary } from "./model/review-marks.ts";
import { namedStageElement } from "./stage-element.ts";
import { pickDetailLabels, pickLabels } from "./pick-layer.tsx";
import { keyLabel } from "./shortcuts.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * プレビュー画面上でのビジュアルコメント・演出メモ付与機能。
 * - StageMarkButton: プレビュー操作バーの「コメント」（M）トグルボタン。
 * - StageMarkOverlay: プレビュー領域上に重ねるインタラクティブ層。クリック位置（正規化座標）やドラッグによる矩形範囲・移動矢印と、
 *   その位置にあるステージ要素（model/pick.ts および stage-element.ts で定義元行を解決）を取得して下書きを作成する。Alt+クリックで定義元行へ直接ジャンプする。
 * - StageMarkCard: プレビュー下部の入力カード（対象行、要素名、定義元リンク、スクリーンショット添付、コメント保存、演出メモ挿入、AI 修正依頼）。
 * - OpenReviews: 現在開いているシナリオの未解決コメント一覧バー（プレビュー下部）。
 */

const SHOT_KEY = "liminalia.studio.markShot";

/** 「スクリーンショットを添付」の前回設定を読み取る（未保存時はデフォルトで有効）。 */
function shotWanted(): boolean {
  try {
    return localStorage.getItem(SHOT_KEY) !== "0";
  } catch {
    // ストレージ読み取り不可時はデフォルトで添付を有効にする
    return true;
  }
}

function rememberShot(on: boolean): void {
  try {
    localStorage.setItem(SHOT_KEY, on ? "1" : "0");
  } catch {
    // ストレージ書き込み失敗時も現在のセッションでは設定を反映する
  }
}

/** 開いているシナリオ内の未解決コメント（行番号順・通し番号付き）。 */
export interface OpenReview {
  thread: ReviewThread;
  /** 現在のファイルテキスト上で解決された行番号。 */
  line: number;
  n: number;
}

/**
 * 現在開いているシナリオの未解決コメントを行番号順・通し番号付きで返すリアクティブ Memo を生成する。
 * 行番号はエディタ上のコメントマーカー（編集に追従した現在位置）から取得する。コンポーネント初期化時に呼び出すこと。
 */
export function openReviews(app: StudioApp): Accessor<OpenReview[]> {
  return createMemo(() => {
    const list = app.store.reviews.list();
    const file = app.store.file.name();
    // 行の追加・削除に追従して再評価されるよう script Signal を購読する
    app.store.file.script();
    const ed = app.tools.script.editor;
    if (!list || !file || !ed) return [];
    const lineOf = new Map<string, number>();
    for (const m of reviewMarks(ed.state)) for (const id of m.ids) lineOf.set(id, m.line);
    const threads = list.threads.filter((t) => t.file === file && !t.resolved && lineOf.has(t.id));
    const numbers = reviewNumbers(threads, (t) => lineOf.get(t.id) ?? null);
    return threads.map((thread) => ({ thread, line: lineOf.get(thread.id)!, n: numbers.get(thread.id)! })).sort((a, b) => a.n - b.n);
  });
}

/** ステージ要素の表示テキスト（例: 「立ち絵 アカリ」「メッセージウィンドウ」）を返す。要素情報がない場合は空文字。 */
export function stageElementText(stage: ReviewStageMark | undefined): string {
  const e = stage?.element;
  if (!e) return "";
  const kind = S.agents.pointAt.kinds[e.kind] ?? e.kind;
  return e.name ? S.agents.pointAt.named(kind, e.name) : kind;
}

/** プレビュー操作バーの「コメント」トグルボタン。別ウィンドウ表示中もそのウィンドウ内のコメントモードを切り替える。 */
export function StageMarkButton() {
  const { store } = useContext(AppContext);
  const mark = store.reviews.mark;
  const t = S.reviews.stage;
  return (
    <button
      type="button"
      class="stage-btn stage-mark"
      aria-pressed={mark.on() ? "true" : "false"}
      aria-label={t.button}
      aria-keyshortcuts={t.keys}
      title={`${t.title} (${t.keys})`}
      onClick={() => {
        const next = !mark.on();
        mark.setOn(next);
        if (store.stage.popped() && next) store.stage.focusPopup();
      }}
    >
      <Icon name="comment" />
      <span class="stage-mark-text">{t.button}</span>
      <kbd class="stage-mark-kbd">{t.keys}</kbd>
    </button>
  );
}

/** 座標値を 0〜1 にクランプし、小数第 4 位に丸める。 */
const unit = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;

/** ドラッグを矩形または矢印として扱う最小サイズ（px）。 */
const DRAG_MIN_PX = 8;

type DragPreviewArrow = { x: number; y: number; toX: number; toY: number };

/** プレビュー領域上に重ねる入力受付オーバーレイ（クリックでピン、ドラッグで矩形範囲または矢印）および既存コメントのピン・枠・矢印表示。 */
export function StageMarkOverlay() {
  const app = useContext(AppContext);
  const { store, tools } = app;
  const mark = store.reviews.mark;
  const t = S.reviews.stage;
  let layer: HTMLDivElement | undefined;
  /** コメントモードが有効か（effect 経由で同期）。 */
  let want = false;
  /** プレイヤー側からのヒットテスト応答待ち座標情報。jumpOnly は Alt+クリック時の定義元行ジャンプ専用フラグ。 */
  let asked: { x: number; y: number; box?: ReviewStageBox; arrow?: ReviewStageArrow; jumpOnly?: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
  /** ドラッグ中の始点とポインタ ID。 */
  let drag: { id: number; startX: number; startY: number; clientX: number; clientY: number; arrowMode: boolean; altJump: boolean } | null = null;
  const [dragMode, setDragMode] = createSignal<"box" | "arrow">("box");
  const [dragBox, setDragBox] = createSignal<ReviewStageBox | null>(null);
  const [dragArrow, setDragArrow] = createSignal<DragPreviewArrow | null>(null);

  const openOriginLine = async (file: string, line: number) => {
    if (store.file.peekName() === file) {
      tools.script.editor?.gotoLine(line, true);
    } else {
      await tools.script.open(file, line, true);
    }
  };

  /** 指定位置（ピン・矩形・矢印）とヒットしたステージ要素からコメント下書きを開く（対象行はプレビュー表示行、要素の定義元行は sourceAt に保持）。 */
  const openDraft = async (
    at: { x: number; y: number; box?: ReviewStageBox; arrow?: ReviewStageArrow; jumpOnly?: boolean },
    picked: Picked | null,
    detail: PickDetail | null,
  ) => {
    if (at.jumpOnly) {
      if (picked) await openOriginLine(picked.file, picked.line);
      return;
    }
    const shown = store.stage.shownAt();
    const file = shown?.file ?? store.file.peekName();
    const line = shown?.line ?? (file ? (tools.script.editor?.cursorLine() ?? null) : null);
    if (!file || !line) return tools.notify(t.nothing);
    // スクリーンショット撮影条件はクリック時点のプレビュー状態で確定させる（後でプレビューが進行してもクリック時点の画面を撮影する）
    const request = store.stage.shotRequest();
    const cast = store.stage.currentCast();
    const shot = request ? { show: request.show, ...(cast ? { cast } : {}) } : null;
    const lines = (await tools.reviews.text(file))?.split("\n") ?? [];
    const source = picked ? (picked.file === file ? lines : ((await tools.reviews.text(picked.file))?.split("\n") ?? [])) : [];
    if (!want) return;
    // 詳細 DOM 要素（detail）があれば優先し、背景・立ち絵は Studio 側の状態から解決した表示名を優先する
    const pickedName = picked ? (picked.name ?? elementName(picked.kind, source[picked.line - 1] ?? "")) : null;
    let element: ReviewStageMark["element"];
    if (detail) {
      const name = (detail.kind === "background" || detail.kind === "sprite") && pickedName ? pickedName : detail.name;
      element = { kind: detail.kind, ...(name ? { name } : {}) };
    } else if (picked) {
      element = { kind: picked.kind, ...(pickedName ? { name: pickedName } : {}) };
    }
    picker.mark(picked);
    const sourceAt = picked && picked.line >= 1 ? { file: picked.file, line: picked.line } : undefined;
    const stage: ReviewStageMark = {
      x: unit(at.x),
      y: unit(at.y),
      ...(at.box ? { box: at.box } : {}),
      ...(!at.box && at.arrow ? { arrow: at.arrow } : {}),
      ...(element ? { element } : {}),
      ...(sourceAt ? { sourceAt } : {}),
    };
    const draft: StageMarkDraft = { file, line, text: lines[line - 1] ?? "", shot, stage };
    mark.setDraft(draft);
  };
  const answer = (picked: Picked | null, detail: PickDetail | null) => {
    const at = asked;
    if (!at) return;
    clearTimeout(at.timer);
    asked = null;
    void openDraft(at, picked, detail);
  };
  const picker = createPickController({
    frame: () => document.querySelector<HTMLIFrameElement>("iframe.stage-frame")?.contentWindow ?? null,
    origin: gameOrigin(),
    labels: pickLabels(),
    detail: true,
    detailLabels: pickDetailLabels(),
    lines: (file) => store.project.peek()?.files.find((f) => f.file === file)?.lines ?? null,
    named: (e) => namedStageElement(app, e),
    keep: true,
    picked: (p) => answer(p, null),
    detailPicked: (p, detail) => answer(p, detail),
    missed: () => answer(null, null),
    // プレイヤー iframe 内で Esc 等によりキャンセルされた場合はボタンのトグル状態も解除する
    changed: () => {
      if (!picker.active() && want) {
        want = false;
        mark.setOn(false);
      }
    },
  });
  let wasPopped = false;
  createEffect(
    () => [mark.on(), store.stage.popped()] as const,
    ([on, popped]) => {
      const closedPopup = wasPopped && !popped;
      wasPopped = popped;
      if (closedPopup && on) {
        want = false;
        mark.setOn(false);
        return;
      }
      want = on && !popped;
      if (popped) {
        if (asked) clearTimeout(asked.timer);
        asked = null;
        drag = null;
        setDragBox(null);
        setDragArrow(null);
        picker.stop();
        store.stage.sendCommentMode(on);
        return;
      }
      if (on) {
        requestAnimationFrame(() => {
          if (!want) return;
          picker.start();
          layer?.focus({ preventScroll: true });
        });
      } else {
        if (asked) clearTimeout(asked.timer);
        asked = null;
        drag = null;
        setDragBox(null);
        setDragArrow(null);
        picker.stop();
      }
    },
  );
  onSettled(() => {
    const received = (e: MessageEvent) => void picker.receive(e);
    window.addEventListener("message", received);
    return () => {
      window.removeEventListener("message", received);
      picker.stop();
    };
  });
  const at = (e: MouseEvent) => {
    const r = layer!.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    return { x: clamp((e.clientX - r.left) / (r.width || 1)), y: clamp((e.clientY - r.top) / (r.height || 1)) };
  };
  const rectBetween = (x1: number, y1: number, x2: number, y2: number): ReviewStageBox => ({
    x: unit(Math.min(x1, x2)),
    y: unit(Math.min(y1, y2)),
    width: unit(Math.abs(x2 - x1)),
    height: unit(Math.abs(y2 - y1)),
  });
  const open = openReviews(app);
  /** 現在プレビューに表示されている行に紐づく座標付きコメントピン一覧（表示行タグの変化に追従して再計算する）。 */
  const pins = createMemo(() => {
    store.stage.tag();
    const shown = store.stage.shownAt();
    const file = store.file.name();
    const line = shown ? shown.line : store.file.cursor();
    if (!file || (shown && shown.file !== file) || line === null) return [];
    return open().flatMap((r) =>
      r.thread.stage && r.line === line
        ? [{ id: r.thread.id, n: r.n, x: r.thread.stage.x, y: r.thread.stage.y, box: r.thread.stage.box, arrow: r.thread.stage.arrow }]
        : [],
    );
  });
  // プレビューを別ウィンドウに分離表示している間は、現在行・ピン一覧・未解決件数・AI 利用可否を同期する
  createEffect(
    () => {
      if (!store.stage.popped()) return null;
      store.stage.tag();
      const shown = store.stage.shownAt();
      const file = shown?.file ?? store.file.name();
      const line = shown?.line ?? store.file.cursor();
      const openCount = (store.reviews.list()?.threads ?? []).filter((x) => !x.resolved).length;
      return {
        open: openCount,
        ai: !!tools.screens.ai,
        line: file && line !== null ? { file, line } : null,
        pins: pins().map((p) => ({ id: p.id, n: p.n, x: p.x, y: p.y, ...(p.box ? { box: p.box } : {}), ...(p.arrow ? { arrow: p.arrow } : {}) })),
        labels: pickDetailLabels(),
      };
    },
    (state) => {
      if (state) store.stage.sendCommentState(state);
    },
  );
  const place = (p: { x: number; y: number }) => ({ left: `${p.x * 100}%`, top: `${p.y * 100}%` });
  const boxStyle = (b: ReviewStageBox) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` });
  const cancelDrag = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    setDragBox(null);
    setDragArrow(null);
  };
  return (
    <>
      <div
        ref={(el) => (layer = el)}
        class="pick-layer stage-mark-layer"
        hidden={!mark.on()}
        tabindex="0"
        role="application"
        aria-label={t.layer}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag) return;
          e.preventDefault();
          layer?.focus({ preventScroll: true });
          const p = at(e);
          const arrowMode = dragMode() === "arrow" || e.shiftKey;
          drag = { id: e.pointerId, startX: p.x, startY: p.y, clientX: e.clientX, clientY: e.clientY, arrowMode, altJump: e.altKey };
          setDragBox(null);
          setDragArrow(null);
          try {
            layer?.setPointerCapture(e.pointerId);
          } catch {
            // 合成イベントなど pointerCapture できない環境ではそのまま続行
          }
        }}
        onPointerMove={(e) => {
          const p = at(e);
          if (drag && drag.id === e.pointerId) {
            const dx = Math.abs(e.clientX - drag.clientX);
            const dy = Math.abs(e.clientY - drag.clientY);
            if (dx >= DRAG_MIN_PX || dy >= DRAG_MIN_PX) {
              picker.hover(null);
              const useArrow = drag.arrowMode || e.shiftKey;
              if (useArrow) {
                setDragBox(null);
                setDragArrow({ x: unit(drag.startX), y: unit(drag.startY), toX: unit(p.x), toY: unit(p.y) });
              } else {
                setDragArrow(null);
                const b = rectBetween(drag.startX, drag.startY, p.x, p.y);
                if (b.width > 0 && b.height > 0) setDragBox(b);
              }
            }
            return;
          }
          picker.hover(p);
        }}
        onPointerUp={(e) => {
          if (!drag || drag.id !== e.pointerId) return;
          e.preventDefault();
          const p = at(e);
          const dx = Math.abs(e.clientX - drag.clientX);
          const dy = Math.abs(e.clientY - drag.clientY);
          const start = { x: drag.startX, y: drag.startY };
          const useArrow = drag.arrowMode || e.shiftKey;
          const altJump = drag.altJump || e.altKey;
          drag = null;
          setDragBox(null);
          setDragArrow(null);
          if (asked) clearTimeout(asked.timer);
          const dragged = dx >= DRAG_MIN_PX || dy >= DRAG_MIN_PX;
          if (dragged && useArrow && (Math.abs(p.x - start.x) >= 0.01 || Math.abs(p.y - start.y) >= 0.01)) {
            const arrow: ReviewStageArrow = { toX: unit(p.x), toY: unit(p.y) };
            asked = { x: unit(start.x), y: unit(start.y), arrow, timer: setTimeout(() => answer(null, null), 600) };
            // 矢印は始点にある要素（動かしたい立ち絵など）を対象として解決する
            picker.click(start);
            return;
          }
          const box = dx >= DRAG_MIN_PX && dy >= DRAG_MIN_PX ? rectBetween(start.x, start.y, p.x, p.y) : null;
          if (box && box.width >= 0.01 && box.height >= 0.01) {
            const center = { x: unit(box.x + box.width / 2), y: unit(box.y + box.height / 2) };
            asked = { ...center, box, timer: setTimeout(() => answer(null, null), 600) };
            picker.box(box);
          } else {
            asked = { ...p, ...(altJump ? { jumpOnly: true } : {}), timer: setTimeout(() => answer(null, null), 600) };
            picker.click(p);
          }
        }}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onMouseLeave={() => {
          if (!drag) picker.hover(null);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          mark.setOn(false);
        }}
      />
      <Show when={mark.on()}>
        <div class="stage-mark-tools" role="group" aria-label={t.modeGroup} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            class={["stage-mark-tool", { on: dragMode() === "box" }]}
            aria-pressed={dragMode() === "box" ? "true" : "false"}
            onClick={() => setDragMode("box")}
          >
            {t.modeBox}
          </button>
          <button
            type="button"
            class={["stage-mark-tool", { on: dragMode() === "arrow" }]}
            aria-pressed={dragMode() === "arrow" ? "true" : "false"}
            onClick={() => setDragMode("arrow")}
          >
            {t.modeArrow}
          </button>
        </div>
      </Show>
      <svg class="stage-mark-svg" aria-hidden="true">
        <defs>
          <marker id="stage-arrow-head" viewBox="0 0 12 12" refX="9.5" refY="6" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" orient="auto">
            <path d="M 2 2 L 10 6 L 2 10" fill="none" stroke="rgba(16, 16, 20, 0.9)" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M 2 2 L 10 6 L 2 10" fill="none" stroke="#ffda60" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        <For each={pins()} keyed={(p) => p.id}>
          {(p) => (
            <Show when={p().arrow}>
              {(a) => (
                <g class="stage-arrow-group">
                  <line x1={`${p().x * 100}%`} y1={`${p().y * 100}%`} x2={`${a().toX * 100}%`} y2={`${a().toY * 100}%`} class="stage-arrow-halo" />
                  <line x1={`${p().x * 100}%`} y1={`${p().y * 100}%`} x2={`${a().toX * 100}%`} y2={`${a().toY * 100}%`} class="stage-arrow-line" marker-end="url(#stage-arrow-head)" />
                </g>
              )}
            </Show>
          )}
        </For>
        <Show when={mark.draft()?.stage.arrow ? mark.draft()!.stage : null}>
          {(s) => (
            <g class="stage-arrow-group is-new">
              <line x1={`${s().x * 100}%`} y1={`${s().y * 100}%`} x2={`${s().arrow!.toX * 100}%`} y2={`${s().arrow!.toY * 100}%`} class="stage-arrow-halo" />
              <line x1={`${s().x * 100}%`} y1={`${s().y * 100}%`} x2={`${s().arrow!.toX * 100}%`} y2={`${s().arrow!.toY * 100}%`} class="stage-arrow-line is-new" marker-end="url(#stage-arrow-head)" />
            </g>
          )}
        </Show>
        <Show when={dragArrow()}>
          {(a) => (
            <g class="stage-arrow-group is-drag">
              <line x1={`${a().x * 100}%`} y1={`${a().y * 100}%`} x2={`${a().toX * 100}%`} y2={`${a().toY * 100}%`} class="stage-arrow-halo" />
              <line x1={`${a().x * 100}%`} y1={`${a().y * 100}%`} x2={`${a().toX * 100}%`} y2={`${a().toY * 100}%`} class="stage-arrow-line is-new" marker-end="url(#stage-arrow-head)" />
            </g>
          )}
        </Show>
      </svg>
      <Show when={dragBox()}>{(b) => <span class="stage-mark-rect" style={boxStyle(b())} aria-hidden="true" />}</Show>
      <For each={pins()} keyed={(p) => p.id}>
        {(p) => (
          <Show
            when={p().box}
            fallback={
              <span class="stage-pin" style={place(p())} title={t.pin(p().n)} aria-label={t.pin(p().n)}>
                {String(p().n)}
              </span>
            }
          >
            {(b) => (
              <span class="stage-pin-box" style={boxStyle(b())} title={t.pin(p().n)} aria-label={t.pin(p().n)}>
                <span class="stage-pin is-in-box">{String(p().n)}</span>
              </span>
            )}
          </Show>
        )}
      </For>
      <Show when={mark.draft()}>
        {(d) => (
          <Show
            when={d().stage.box}
            fallback={
              <span class="stage-pin is-new" style={place(d().stage)} title={t.pinNew} aria-label={t.pinNew}>
                {String(open().length + 1)}
              </span>
            }
          >
            {(b) => (
              <span class="stage-pin-box is-new" style={boxStyle(b())} title={t.pinNew} aria-label={t.pinNew}>
                <span class="stage-pin is-new is-in-box">{String(open().length + 1)}</span>
              </span>
            )}
          </Show>
        )}
      </Show>
    </>
  );
}

/** 指定行時点の背景と立ち絵を縮小描画するステージサムネイル（現在開いているシナリオ行のみ対応。image 指定時はその画像を表示）。 */
export function LineThumb(props: { line: number; look: Look; image?: string | null | undefined; large?: boolean }) {
  const app = useContext(AppContext);
  const marks = createMemo(() => marksIn(app.store.file.filmTrack(), props.line, props.line).first);
  const sprites = () =>
    Object.entries(marks()?.sprites ?? {}).flatMap(([who, s]) => {
      const image = spriteImage(props.look.cast, who, s.appearance, s.variant);
      return image ? [{ src: props.look.assetUrl("characters", image.path, image.cacheKey), left: `${{ left: 24, center: 50, right: 76 }[s.at] ?? 50}%`, flip: s.flip }] : [];
    });
  const background = () => {
    const bg = marks()?.background;
    return bg ? { "background-image": props.look.background(bg) } : undefined;
  };
  return (
    <span class={["line-thumb", { lg: props.large }]} aria-hidden="true">
      <Show
        when={props.image}
        fallback={
          <span class="line-thumb-stage" style={background()}>
            <For each={sprites()}>{(s) => <img class="film-sprite" alt="" loading="lazy" decoding="async" src={s.src} style={s.flip ? { left: s.left, transform: "translateX(-50%) scaleX(-1)" } : { left: s.left }} />}</For>
          </span>
        }
      >
        {(image) => <img class="line-thumb-shot" alt="" loading="lazy" decoding="async" src={app.tools.api.reviewShotUrl(image())} />}
      </Show>
    </span>
  );
}

/** プレビュー下部に表示するコメント作成カード。 */
export function StageMarkCard() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const { store, tools } = app;
  const mark = store.reviews.mark;
  const t = S.reviews.stage;
  const look = shell.parts!.file.look;
  /** スクリーンショット添付が可能か（撮影は開発サーバー側で行うためモバイル版では無効）。 */
  const canShot = !tools.mobile;
  const [attach, setAttach] = createSignal(canShot && shotWanted());
  const [busy, setBusy] = createSignal(false);
  const [empty, setEmpty] = createSignal(true);
  let input: HTMLTextAreaElement | undefined;
  // 下書きカードが開いたらテキストエリアへフォーカスを移す
  createEffect(
    () => mark.draft() !== null,
    (shown) => {
      if (shown) requestAnimationFrame(() => input?.focus({ preventScroll: true }));
    },
    { defer: true },
  );
  /** カード 2 行目の補足情報（対象要素名、矩形範囲または矢印、到達ルート）を組み立てる。 */
  const sub = (d: StageMarkDraft) => {
    const route = store.file.route();
    const here = store.file.cursor();
    const steps = route.kind === "route" && d.file === store.file.name() && here === d.line ? route.parts.flatMap((p) => (p.kind === "link" ? [p.text] : [])) : [];
    const box = d.stage.box;
    const arr = d.stage.arrow;
    const pct = (n: number) => Math.round(n * 100);
    const area = box ? t.area(pct(box.x), pct(box.y), pct(box.width), pct(box.height)) : "";
    const arrow = !box && arr ? t.arrow(pct(d.stage.x), pct(d.stage.y), pct(arr.toX), pct(arr.toY)) : "";
    return [stageElementText(d.stage), area, arrow, steps.length > 0 ? t.route(steps.join(S.listSep)) : ""].filter(Boolean).join(S.listSep);
  };
  /** 選択要素を出した定義元の行（表示中の行と異なるときだけ返す）。 */
  const distinctOrigin = (d: StageMarkDraft) => {
    const src = d.stage.sourceAt;
    if (!src) return null;
    return src.file !== d.file || src.line !== d.line ? src : null;
  };
  const jumpToOrigin = async (d: StageMarkDraft) => {
    const src = distinctOrigin(d);
    if (!src) return;
    if (store.file.peekName() === src.file) tools.script.editor?.gotoLine(src.line, true);
    else await tools.script.open(src.file, src.line, true);
  };
  /** プレビューで指定した要素・矢印・コメント本文を、対象行の直前に `// @dir …` の演出メモとして直接挿入する。 */
  const insertDirMemo = async () => {
    const d = mark.draft();
    const body = input?.value.trim() ?? "";
    if (!d || body === "" || busy()) return;
    setBusy(true);
    try {
      if (store.file.peekName() !== d.file) {
        await tools.script.open(d.file, d.line, false);
      }
      const ed = tools.script.editor;
      if (!ed || store.file.peekName() !== d.file) {
        tools.notify(t.insertDirMissing);
        return;
      }
      if (ed.state.readOnly) {
        tools.notify(t.insertDirReadOnly(d.file));
        return;
      }
      const lines = ed.text().split("\n");
      const targetLine = resolveStageMarkLine({ line: d.line, text: d.text }, lines);
      if (targetLine === null) {
        tools.notify(t.insertDirMissing);
        return;
      }
      const pct = (n: number) => Math.round(n * 100);
      const elem = stageElementText(d.stage);
      const orig = distinctOrigin(d);
      const origTag = orig ? (orig.file === d.file ? `${orig.line} 行` : `${orig.file}.lim:${orig.line}`) : "";
      const box = d.stage.box;
      const arr = d.stage.arrow;
      const shape = box
        ? t.area(pct(box.x), pct(box.y), pct(box.width), pct(box.height))
        : arr
          ? t.arrow(pct(d.stage.x), pct(d.stage.y), pct(arr.toX), pct(arr.toY))
          : "";
      const contextTag = [elem, origTag ? `(${origTag})` : "", shape].filter(Boolean).join(" ");
      const rawMemo = contextTag ? `[${contextTag}] ${body}` : body;
      const idx = targetLine - 1;
      const indent = /^[ \t]*/.exec(lines[idx] ?? "")?.[0] ?? "";
      const formatted = formatDirectionMemo(rawMemo, indent).replace(/^([ \t]*\/\/[ \t]*)@memo\b/gm, "$1@dir").split("\n");
      const next = [...lines.slice(0, idx), ...formatted, ...lines.slice(idx)];
      ed.replaceLines(next.join("\n"), idx + 1);
      if (input) input.value = "";
      setEmpty(true);
      mark.setOn(false);
      tools.notify(t.insertedDir(idx + 1));
    } finally {
      setBusy(false);
    }
  };
  /** コメントを保存する（toAi=true の場合は保存したコメントを選択状態で AI 入力欄へセットする）。 */
  const post = async (toAi: boolean) => {
    const d = mark.draft();
    const body = input?.value.trim() ?? "";
    if (!d || body === "" || busy()) return;
    setBusy(true);
    const before = new Set((store.reviews.peekList()?.threads ?? []).map((x) => x.id));
    const shot = attach() ? d.shot : null;
    const ok = await tools.reviews.act({ kind: "create", file: d.file, line: d.line, text: d.text, body, stage: d.stage });
    setBusy(false);
    if (!ok) return;
    const made = (store.reviews.peekList()?.threads ?? []).find((x) => !before.has(x.id) && x.file === d.file);
    if (input) input.value = "";
    setEmpty(true);
    mark.setOn(false);
    if (made && shot) {
      // スクリーンショット撮影には数秒かかるため非同期で実行し、完了次第スレッド一覧の画像を更新する
      void tools.api.reviewShot({ id: made.id, comment: made.comments[0]!.id, ...shot }).then(
        (list) => {
          store.reviews.setList(list);
          void app.dispatch({ type: "reviews/apply", reanchor: false });
        },
        (e: unknown) => tools.notify(t.shotFailed(errorText(e))),
      );
    }
    if (made && toAi) tools.screens.fixReviews([made.id]);
  };
  const cancel = () => {
    if (input) input.value = "";
    setEmpty(true);
    mark.setOn(false);
  };
  return (
    <Show when={mark.draft()}>
      {(d) => (
        <div class="stage-mark-card" role="group" aria-label={t.card} data-line={d().line}>
          <div class="stage-mark-head">
            <Show when={d().file === store.file.name()}>
              <LineThumb line={d().line} look={look} large />
            </Show>
            <div class="stage-mark-where">
              <div class="stage-mark-title-row">
                <b>{t.at(d().line)}</b>
                <Show when={distinctOrigin(d())}>
                  {(orig) => (
                    <button
                      type="button"
                      class="ghost stage-mark-origin"
                      onClick={() => void jumpToOrigin(d())}
                    >
                      {t.openOrigin(orig().file, orig().line, orig().file === d().file)}
                    </button>
                  )}
                </Show>
              </div>
              <span class="stage-mark-sub">{sub(d())}</span>
            </div>
            <span class="spacer" />
            <Show when={canShot}>
              <span class="stage-mark-shot">
                <Check
                  on={attach()}
                  label={S.agents.pointAt.situation.attachShot}
                  change={(on) => {
                    setAttach(on);
                    rememberShot(on);
                  }}
                />
                <span>{S.agents.pointAt.situation.attachShot}</span>
              </span>
            </Show>
          </div>
          <textarea
            ref={(el) => (input = el)}
            class="stage-mark-input"
            rows={2}
            placeholder={S.reviews.placeholder}
            aria-label={S.reviews.placeholder}
            onInput={(e) => setEmpty(e.currentTarget.value.trim() === "")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
                e.preventDefault();
                void post(false);
              } else if (e.key === "Escape" && !e.isComposing) {
                e.preventDefault();
                cancel();
              }
            }}
          />
          <div class="stage-mark-acts">
            <button type="button" class="primary stage-mark-post" title={S.reviews.postTitle} disabled={empty() || busy()} onClick={() => void post(false)}>
              {S.reviews.post}
              <kbd class="agents-kbd">{keyLabel("⌘↩")}</kbd>
            </button>
            <button type="button" class="stage-mark-dir" title={t.insertDirTitle} disabled={empty() || busy()} onClick={() => void insertDirMemo()}>
              {t.insertDir}
            </button>
            <Show when={!!tools.screens.ai}>
              <button type="button" class="stage-mark-fix" disabled={empty() || busy()} onClick={() => void post(true)}>
                <Icon name="spark" />
                {S.reviews.fix}
              </button>
            </Show>
            <span class="spacer" />
            <button type="button" class="ghost stage-mark-cancel" onClick={cancel}>
              {S.reviews.cancel}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

/** 開いているシナリオの未解決コメント一覧チップ（プレビュー下部）。クリックで該当行のコメントを開き、AI 有効時は一括 AI 修正ボタンも表示する。 */
export function OpenReviews() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const look = shell.parts!.file.look;
  const list = openReviews(app);
  return (
    <Show when={list().length > 0}>
      <div class="open-reviews" role="group" aria-label={S.reviews.openTitle}>
        <b class="open-reviews-title">{S.reviews.openTitle}</b>
        <span class="open-reviews-count">{String(list().length)}</span>
        <span class="open-reviews-chips">
          <For each={list()} keyed={(r) => r.thread.id}>
            {(r) => (
              <button type="button" class="open-review" data-review={r().thread.id} title={r().thread.comments[0]?.body} onClick={() => void app.dispatch({ type: "reviews/open-at", line: r().line })}>
                <LineThumb line={r().line} look={look} image={r().thread.comments.find((c) => c.image)?.image} />
                <span class="open-review-text">{S.reviews.openChip(r().line, reviewSummary(r().thread))}</span>
              </button>
            )}
          </For>
        </span>
        <Show when={!!app.tools.screens.ai}>
          <button type="button" class="ghost open-reviews-fix" onClick={() => app.tools.screens.fixReviews(list().map((r) => r.thread.id))}>
            {S.reviews.fixAll}
          </button>
        </Show>
      </div>
    </Show>
  );
}
