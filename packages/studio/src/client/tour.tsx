import { createEffect, For, onSettled, Show, type Accessor } from "solid-js";
import { Portal } from "@solidjs/web";
import { STUDIO_DESKTOP_GLOBAL, type StudioDesktopApi } from "../protocol.ts";
import { S } from "./strings.ts";

/** 初回ガイドツアーの1ステップ定義（注目要素 `target` が画面上に存在しないステップは画面中央に説明バブルのみ表示）。 */
export interface TourStep {
  title: string;
  body: string;
  target?: () => HTMLElement | null;
  /** 複数の注目要素（連続する行など）をまとめて囲むハイライト対象取得関数（指定時は単一の `target` より優先）。 */
  targets?: () => readonly (HTMLElement | null)[];
  /** そのステップを表示する直前に実行する準備処理（パーツパネルを事前に開くなど）。 */
  before?: () => void;
}

const DONE_KEY = "liminalia.studio.tourDone";
/** ハイライト切り抜き枠の角丸半径と枠線の太さ（px）。 */
const HOLE_RADIUS = 10;
const RING = 2;

/** 角丸矩形の SVG `path` 文字列を生成する（CSS `clip-path: path(...)` でステップ間アニメーション補間できるようコマンド頂点数を常に固定する）。 */
function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const n = (v: number) => Math.round(v * 10) / 10;
  return `M${n(x + r)} ${n(y)}H${n(x + w - r)}A${r} ${r} 0 0 1 ${n(x + w)} ${n(y + r)}V${n(y + h - r)}A${r} ${r} 0 0 1 ${n(x + w - r)} ${n(y + h)}H${n(x + r)}A${r} ${r} 0 0 1 ${n(x)} ${n(y + h - r)}V${n(y + r)}A${r} ${r} 0 0 1 ${n(x + r)} ${n(y)}Z`;
}

/** デスクトップ版ホスト API を取得する（Web ブラウザ版では `undefined`）。 */
function desktopApi(): StudioDesktopApi | undefined {
  return (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];
}

/** 初回ガイドツアーを表示済みか判定する（デスクトップ版はアプリ設定、Web 版は `localStorage` を参照）。 */
export async function tourSeen(): Promise<boolean> {
  try {
    const desktop = desktopApi();
    return desktop ? await desktop.tourSeen() : localStorage.getItem(DONE_KEY) === "1";
  } catch {
    // ストレージアクセス不可の制限環境では毎回起動時にツアーが出続けないよう表示済み扱いとする
    return true;
  }
}

/** ガイドツアーを表示済みとして記録する（開始時点で記録し、途中終了しても次回自動起動させない。「…」メニューからはいつでも再実行可能）。 */
export async function markTourSeen(): Promise<void> {
  try {
    const desktop = desktopApi();
    if (desktop) await desktop.markTourSeen();
    else localStorage.setItem(DONE_KEY, "1");
  } catch {
    // 保存失敗時も tourSeen 側が true を返すため次回起動時にループ表示されることはない
  }
}

/** 注目枠の横に並べる説明バブルの Y 座標を算出する（注目枠がバブルより縦長なら中央揃え、短ければ上端揃え）。 */
function side(r: { top: number; height: number }, bubble: number): number {
  return r.height > bubble ? r.top + (r.height - bubble) / 2 : r.top;
}

/** ステップの注目要素（複数指定時は表示中の全要素を包含する外接矩形）を計測する（表示要素がなければ `null`）。 */
function targetRect(step: TourStep | undefined): { left: number; top: number; right: number; bottom: number; width: number; height: number } | null {
  const list = step?.targets ? step.targets() : [step?.target?.() ?? null];
  const rects = list.filter((el): el is HTMLElement => !!el && el.getClientRects().length > 0).map((el) => el.getBoundingClientRect());
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/*
 * コンポーネント `TourOverlay`: 初回ガイドツアーの全画面オーバーレイ（`index` が `null` の間は非表示）。
 * - 暗幕の切り抜き座標と説明バブルの配置はステップ切り替え描画後およびウィンドウリサイズ時に計測して反映する。
 * - ステップ遷移前の準備処理（`before`）は内部で `flush` を伴うパネル開閉を行うため、effect 内ではなくイベントハンドラ側で `tourIndex` を通じて実行する。
 * - Studio 本体では `app/shell.tsx` がマウントし、`store.overlays.tour` でステップを制御する。
 */

/** 指定インデックス `i` のステップ準備処理（`before`）を実行して遷移先ステップ番号を返す（末尾超過時はクローズ用の `null`、イベントハンドラ内で呼ぶ）。 */
export function tourIndex(steps: readonly TourStep[], i: number): number | null {
  if (i >= steps.length) return null;
  const index = Math.max(0, i);
  steps[index]!.before?.();
  return index;
}

/** ガイドツアーオーバーレイ（アクティブなステップがある間のみ `document.body` 直下にマウント）。 */
export function TourOverlay(props: { steps: readonly TourStep[]; index: Accessor<number | null>; go(index: number): void; close(): void; doneLabel?: string }) {
  return (
    <Show when={props.index() !== null}>
      <Portal>
        <TourShade steps={props.steps} index={props.index} go={(i) => props.go(i)} close={() => props.close()} doneLabel={props.doneLabel} />
      </Portal>
    </Show>
  );
}

/** 表示中のツアー暗幕・枠・バブル制御（キーボード操作とウィンドウリサイズを監視して位置を追従）。 */
function TourShade(props: { steps: readonly TourStep[]; index: Accessor<number | null>; go(index: number): void; close(): void; doneLabel?: string | undefined }) {
  let shade!: HTMLElement;
  let dim!: HTMLElement;
  let ring!: HTMLElement;
  let bubble!: HTMLElement;
  const at = () => props.index() ?? 0;
  /** 現在のステップの注目要素に合わせて切り抜き穴と説明バブルの位置を更新する。 */
  const place = () => {
    if (!shade.isConnected) return;
    const r = targetRect(props.steps[at()]);
    const pad = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 注目要素がないステップでは画面中央のサイズ 0 の角丸矩形にし、頂点数を揃えて前後ステップとの clip-path 補間を成立させる
    const x = r ? r.left - pad : vw / 2;
    const y = r ? r.top - pad : vh / 2;
    const w = r ? r.width + pad * 2 : 0;
    const ht = r ? r.height + pad * 2 : 0;
    const radius = r ? HOLE_RADIUS : 0;
    dim.style.clipPath = `path(evenodd, "M0 0H${vw}V${vh}H0Z ${roundRect(x, y, w, ht, radius)}")`;
    ring.style.clipPath = `path(evenodd, "${roundRect(x - RING, y - RING, w + RING * 2, ht + RING * 2, radius + RING)} ${roundRect(x, y, w, ht, radius)}")`;
    const b = bubble.getBoundingClientRect();
    let left: number;
    let top: number;
    if (!r) {
      left = (vw - b.width) / 2;
      top = (vh - b.height) / 2;
    } else if (r.right + 16 + b.width < vw) {
      // 右側 → 下側 → 左側の優先順で画面内に収まる位置を選び、横配置で注目対象が縦長の場合は垂直中央に揃える
      left = r.right + 16;
      top = side(r, b.height);
    } else if (r.bottom + 16 + b.height < vh) {
      left = r.left;
      top = r.bottom + 16;
    } else {
      left = r.left - 16 - b.width;
      top = side(r, b.height);
    }
    bubble.style.left = `${Math.round(Math.max(12, Math.min(left, vw - b.width - 12)))}px`;
    bubble.style.top = `${Math.round(Math.max(12, Math.min(top, vh - b.height - 12)))}px`;
    shade.classList.toggle("no-target", !r);
  };
  // ステップ切り替えに伴う画面描画が落ち着いてから注目要素の位置を計測する
  createEffect(
    () => props.index(),
    () => {
      const frame = requestAnimationFrame(place);
      return () => cancelAnimationFrame(frame);
    },
  );
  onSettled(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.close();
      else if (e.key === "ArrowRight" || e.key === "Enter") props.go(at() + 1);
      else if (e.key === "ArrowLeft") props.go(at() - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", place);
    };
  });
  return (
    <div class="tour" ref={(el) => (shade = el)}>
      <TourView
        steps={props.steps}
        index={props.index()}
        skip={() => props.close()}
        go={(i) => props.go(i)}
        doneLabel={props.doneLabel}
        refs={{ dim: (el) => (dim = el), ring: (el) => (ring = el), bubble: (el) => (bubble = el) }}
      />
    </div>
  );
}

/** ガイドツアーの暗幕シェード・注目枠・説明バブルの描画コンポーネント（座標と `clip-path` は `TourShade` が設定）。 */
export function TourView(props: {
  steps: readonly TourStep[];
  index: number | null;
  skip(): void;
  go(index: number): void;
  refs: { dim(el: HTMLElement): void; ring(el: HTMLElement): void; bubble(el: HTMLElement): void };
  /** 最終ステップの完了ボタンラベル（省略時は既定の「はじめる」）。 */
  doneLabel?: string | undefined;
}) {
  const t = S.tour;
  const step = () => (props.index === null ? undefined : props.steps[props.index]);
  return (
    <>
      <div class="tour-shade" ref={(el) => props.refs.dim(el)} />
      <div class="tour-ring" ref={(el) => props.refs.ring(el)} />
      <div class="tour-bubble" role="dialog" aria-modal="true" aria-label={t.menu} ref={(el) => props.refs.bubble(el)}>
        <Show when={step()}>
          {(s) => (
            <>
              <div class="tour-head">
                <span class="tour-count">{`${(props.index ?? 0) + 1} / ${props.steps.length}`}</span>
                <span class="spacer" />
                <span class="tour-dots" aria-hidden="true">
                  <For each={props.steps}>{(_, i) => <i class={{ on: i() === props.index }} />}</For>
                </span>
              </div>
              <h3>{s().title}</h3>
              <p>{s().body}</p>
              <div class="tour-actions">
                <button type="button" class="ghost tour-skip" onClick={() => props.skip()}>
                  {t.skip}
                </button>
                <span class="spacer" />
                <Show when={(props.index ?? 0) > 0}>
                  <button type="button" class="tour-back" onClick={() => props.go((props.index ?? 0) - 1)}>
                    {t.back}
                  </button>
                </Show>
                <button type="button" class="primary tour-next" onClick={() => props.go((props.index ?? 0) + 1)}>
                  {props.index === props.steps.length - 1 ? (props.doneLabel ?? t.done) : t.next}
                </button>
              </div>
            </>
          )}
        </Show>
      </div>
    </>
  );
}
