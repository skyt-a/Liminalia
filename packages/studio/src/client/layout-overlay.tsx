import { createMemo, createSignal, flush, For, onSettled, type Accessor } from "solid-js";
import type { LayoutItem, LayoutMessage, LayoutRect, LayoutReport } from "../protocol.ts";
import { dragValues, keepOnStage, keyStep, outsideStage, resizeHandles, sameValues, shownRect, unitScale, type Grab, type Handle, type Values } from "./model/layout.ts";
import { S } from "./strings.ts";
import { fromGame, gameOrigin } from "./game-origin.ts";

/**
 * ゲーム設定のライブプレビュー（`?ui-preview=page` / `choice` かつ `layout=1`）上に重ねる GUI レイアウト編集オーバーレイ。
 * プレビューから報告される要素配置（`liminalia:layout-report`）に合わせて操作枠を描画し、選択・ドラッグ移動・辺や角のドラッグリサイズ、
 * およびキーボード操作（矢印で 1px、Shift+矢印で 10px 移動、Alt/Option+矢印でリサイズ）を提供する。
 * ドラッグやキー操作ではステージ領域外へ出せないようクランプし（立ち絵を除く）、数値直接入力ではみ出した要素は赤枠で警告する。
 * 実際の設定値保存先はホスト（ゲーム設定画面）に委ね、このモジュールは枠描画と操作量から座標値への変換のみを担う。
 */

/*
 * コンポーネント・クラス構成:
 * - `LayoutOverlayLayer`: オーバーレイ描画コンポーネント（外枠 `div.layout-overlay` を `iframe` 上に重ね、リサイズに追従）。
 *   ドラッグ中の暫定座標は内部 Signal で管理し、操作中の枠とリサイズハンドル群の座標属性のみを更新して他要素の再生成を避ける。
 * - `LayoutLayer`（`layoutLayer` で生成）および `LayoutLayerView`: プレビュー `iframe` からの `postMessage` 受信、ドラッグ中のレポート保留、
 *   選択・フォーカス制御、数値入力後の再描画を管理するコントローラとマウントラッパー。
 */

export interface LayoutOverlayHost {
  /** 要素の現在の座標・サイズ値を返す（`ui` または `cast.json` の設定値、未設定時はプレビュー側の実測値）。 */
  values(item: LayoutItem): Values;
  /** 要素の表示ラベル（アクセシビリティ名および上部座標欄の見出し用）。 */
  label(item: LayoutItem): string;
  /**
   * 座標・サイズ変更コールバック。`draft` はドラッグ中のライブプレビュー反映のみ、`commit` は操作確定（ドロップ・キー操作・数値入力）、
   * `cancel` は Esc キャンセル（`start` への復元）を表す。
   */
  change(item: LayoutItem, start: Values, next: Values, phase: "draft" | "commit" | "cancel", via: "pointer" | "key"): void;
  /** 選択中の要素が切り替わった際の通知（`null` は選択解除）。 */
  selected(item: LayoutItem | null): void;
  /** 選択中要素の配置レポートが更新された際の通知（プレビュー側の再計測完了時）。 */
  refreshed(item: LayoutItem): void;
}

/** ポインタ押下からドラッグ開始とみなす移動閾値（px。これ未満はクリック選択のみとする）。 */
const DRAG_START = 3;

/** 枠の重なり優先度（立ち絵が最背面、選択中要素のリサイズハンドルは全枠より前面に描画）。 */
const ORDER: Record<LayoutItem["kind"], number> = { sprite: 0, message: 1, face: 2, name: 3, choices: 4, menuBar: 5, hudText: 6, hudButton: 7 };

/** `iframe` に重ねるオーバーレイ層の配置座標（px）と、ページ座標からオーバーレイ内部座標への縮小スケール係数。 */
interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
}

/** ページ表示上の `iframe` 縮小率から座標変換スケール係数を算出する。 */
function pageScale(frame: HTMLIFrameElement): number {
  return frame.clientWidth > 0 ? frame.offsetWidth / frame.clientWidth : 1;
}

function placeOf(frame: HTMLIFrameElement): Place {
  return { left: frame.offsetLeft, top: frame.offsetTop, width: frame.offsetWidth, height: frame.offsetHeight, scale: pageScale(frame) };
}

/** ゲームステージ領域の矩形をオーバーレイ座標（px）で返す。 */
function stageOf(report: LayoutReport, scale: number): LayoutRect | null {
  const st = report.stage;
  if (!st) return null;
  return { x: st.x * scale, y: st.y * scale, width: st.width * scale, height: st.height * scale };
}

/** 指定要素を `values` で配置した際の矩形をオーバーレイ座標（px）で返す。 */
function rectOf(item: LayoutItem, values: Values, report: LayoutReport, scale: number): LayoutRect {
  const r = shownRect(item.kind, item.rect, item.values, values, unitScale(report, item.kind));
  return { x: r.x * scale, y: r.y * scale, width: Math.max(1, r.width * scale), height: Math.max(1, r.height * scale) };
}

/** 指定要素が `values` の位置でステージ領域外へはみ出しているか判定する（立ち絵は対象外）。 */
function outsideIn(report: LayoutReport, item: LayoutItem, values: Values, scale: number): boolean {
  const stage = stageOf(report, scale);
  return !!stage && outsideStage(item.kind, rectOf(item, values, report, scale), stage);
}

/** ドラッグ・キー移動が可能か判定する（自動配置や `@chara` で個別座標指定された立ち絵は立ち位置定義を動かしても追従しないため不可）。 */
function movable(item: LayoutItem): boolean {
  return item.sprite ? item.sprite.movable : true;
}

/**
 * オーバーレイ上のドラッグ量（`dx, dy` px）から新しい座標・サイズ値を計算する。
 * ステージ外への移動・拡大はクランプして抑止する（すでにはみ出している要素を内側へ戻す方向のみ許可、立ち絵は制限なし）。
 */
function dragged(report: LayoutReport, scale: number, item: LayoutItem, start: Values, grab: Grab, dx: number, dy: number, k: number): Values {
  const stage = stageOf(report, scale);
  const d = stage ? keepOnStage(item.kind, grab, rectOf(item, start, report, scale), stage, dx, dy) : { dx, dy };
  return dragValues(item.kind, start, grab, d.dx * k, d.dy * k);
}

/** `LayoutOverlayLayer` のプロパティ定義。 */
export interface LayoutOverlayProps {
  frame: HTMLIFrameElement;
  report: Accessor<LayoutReport | null>;
  selectedId: Accessor<string | null>;
  values(item: LayoutItem): Values;
  label(item: LayoutItem): string;
  select(id: string | null): void;
  change(item: LayoutItem, start: Values, next: Values, phase: "draft" | "commit" | "cancel", via: "pointer" | "key"): void;
  held?(on: boolean): void;
  resized?(): void;
}

/** 進行中のドラッグ操作コンテキスト（ポインタキャプチャ要素・開始値・開始座標。イベントハンドラ内で参照するプリミティブ状態）。 */
interface Drag {
  item: LayoutItem;
  grab: Grab;
  start: Values;
  next: Values;
  x0: number;
  y0: number;
  moved: boolean;
  pointerId: number;
  /** ポインタキャプチャを取得した DOM 要素（枠本体またはリサイズハンドル）。 */
  el: HTMLElement;
  /** ドラッグ開始時点の配置レポート（ドラッグ中にホスト側でリセットされた場合の破棄判定に使用）。 */
  report: LayoutReport;
}

/** レイアウト編集オーバーレイ描画コンポーネント（`iframe` と同じ位置・サイズに揃え、各要素の枠と選択ハンドルを描画）。 */
export function LayoutOverlayLayer(props: LayoutOverlayProps) {
  const [place, setPlace] = createSignal<Place | null>(null);
  /** ドラッグ中の要素の状態スナップショット（描画更新用、`moved` は閾値を超えて実際に移動開始したか）。 */
  const [drag, setDrag] = createSignal<{ id: string; next: Values; moved: boolean } | null>(null);
  let active: Drag | null = null;
  let layer: HTMLElement | undefined;
  const scale = () => place()?.scale ?? 1;

  onSettled(() => {
    const frame = props.frame;
    const observer = new ResizeObserver(() => {
      setPlace(placeOf(frame));
      props.resized?.();
    });
    observer.observe(frame);
    setPlace(placeOf(frame));
    return () => observer.disconnect();
  });

  const itemOf = (id: string) => props.report()?.items.find((i) => i.id === id) ?? null;
  /** 指定 `id` に対応する枠 DOM 要素を検索する（未描画時は `null`）。 */
  const box = (id: string): HTMLElement | null => {
    for (const el of layer?.children ?? []) if (el instanceof HTMLElement && el.classList.contains("layout-box") && el.dataset.id === id) return el;
    return null;
  };
  /** 進行中のドラッグ状態を描画用 Signal `drag` に同期する。 */
  const show = () => setDrag(active ? { id: active.item.id, next: active.next, moved: active.moved } : null);

  /** ドラッグ操作を開始し、`el` でポインタキャプチャを取得する。 */
  const begin = (item: LayoutItem, grab: Grab, e: PointerEvent, el: HTMLElement) => {
    const report = props.report();
    if (!report) return;
    const start = props.values(item);
    active = { item, grab, start, next: start, x0: e.clientX, y0: e.clientY, moved: false, pointerId: e.pointerId, el, report };
    el.setPointerCapture(e.pointerId);
    show();
    props.held?.(true);
  };

  /** ポインタ移動イベントからドラッグ先の座標・サイズを更新する。 */
  const move = (e: PointerEvent) => {
    const d = active;
    if (!d || d.pointerId !== e.pointerId || d.report !== props.report()) return;
    const px = e.clientX - d.x0;
    const py = e.clientY - d.y0;
    if (!d.moved && Math.hypot(px, py) < DRAG_START) return;
    const first = !d.moved;
    d.moved = true;
    const k = unitScale(d.report, d.item.kind) / scale();
    const next = dragged(d.report, scale(), d.item, d.start, d.grab, px, py, k);
    if (sameValues(next, d.next)) {
      if (first) show();
      return;
    }
    d.next = next;
    show();
    props.change(d.item, d.start, next, "draft", "pointer");
  };

  /** ドラッグ操作を終了する（`cancel: true` なら開始値へ戻し、レポートがリセット済みなら確定せず破棄する）。 */
  const finish = (pointerId: number, cancel: boolean) => {
    const d = active;
    if (!d || d.pointerId !== pointerId) return;
    active = null;
    setDrag(null);
    if (d.el.hasPointerCapture(pointerId)) d.el.releasePointerCapture(pointerId);
    if (d.moved && d.report === props.report()) {
      if (cancel || sameValues(d.next, d.start)) props.change(d.item, d.start, d.start, "cancel", "pointer");
      else props.change(d.item, d.start, d.next, "commit", "pointer");
    }
    props.held?.(false);
  };

  const boxDown = (id: string, e: PointerEvent, el: HTMLElement) => {
    if (e.button !== 0) return;
    const item = itemOf(id);
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    el.focus({ preventScroll: true });
    props.select(id);
    if (movable(item)) begin(item, { kind: "move" }, e, el);
  };

  const boxKey = (id: string, e: KeyboardEvent, el: HTMLElement) => {
    const item = itemOf(id);
    const report = props.report();
    if (!item || !report) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      // ドラッグ中ならキャンセルして開始位置へ戻し、非ドラッグ中なら要素の選択を解除する
      if (active) finish(active.pointerId, true);
      else {
        props.select(null);
        el.blur();
      }
      return;
    }
    // ⌘Z などの修飾ショートカットキーは横取りせず Studio 本体へ通す
    if (e.metaKey || e.ctrlKey || active || !movable(item)) return;
    const step = keyStep(item.kind, e.key, e.shiftKey, e.altKey);
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const start = props.values(item);
    // キー操作の移動量は設定値の単位であるため、オーバーレイ px に換算してステージ端クランプを適用する
    const k = unitScale(report, item.kind) / scale();
    const next = dragged(report, scale(), item, start, step.grab, step.dx / k, step.dy / k, k);
    if (sameValues(next, start)) return;
    props.change(item, start, next, "commit", "key");
  };

  const handleDown = (handle: Handle, e: PointerEvent, el: HTMLElement) => {
    const id = props.selectedId();
    const target = id ? itemOf(id) : null;
    if (e.button !== 0 || !target) return;
    e.preventDefault();
    e.stopPropagation();
    box(target.id)?.focus({ preventScroll: true });
    begin(target, { kind: "resize", handle }, e, el);
  };

  const selected = createMemo(() => props.report()?.items.find((i) => i.id === props.selectedId()) ?? null);
  /** 選択中要素の現在の描画座標を返す（その要素自身をドラッグ中であればドラッグ暫定値を返す）。 */
  const selectedValues = (item: LayoutItem) => {
    const d = drag();
    return d && d.id === item.id ? d.next : props.values(item);
  };
  // 選択中要素のリサイズハンドル群（他の重なった枠に隠れないよう別レイヤーで最前面に配置。リサイズ不可の要素では非表示）
  const handles = createMemo(() => {
    const item = selected();
    return item && props.report() && movable(item) ? resizeHandles(item.kind) : [];
  });
  const handlesStyle = () => {
    const item = selected();
    const report = props.report();
    if (!item || !report || handles().length === 0) return undefined;
    const r = rectOf(item, selectedValues(item), report, scale());
    return `left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px;`;
  };
  const placeStyle = () => {
    const p = place();
    return p ? { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px` } : undefined;
  };
  return (
    <div
      class="layout-overlay"
      role="group"
      aria-label={S.game.layout.overlay}
      style={placeStyle()}
      ref={(el) => (layer = el)}
      // 枠のない背景領域がクリックされたら選択を解除する
      onPointerDown={(e) => e.target === e.currentTarget && props.select(null)}
    >
      <div class="layout-handles" hidden={handles().length === 0} aria-hidden="true" style={handlesStyle()}>
        <For each={handles()}>
          {(handle) => (
            <span
              class={["layout-handle", `is-${handle}`]}
              data-handle={handle}
              onPointerDown={(e) => handleDown(handle, e, e.currentTarget)}
              onPointerMove={(e) => move(e)}
              onPointerUp={(e) => finish(e.pointerId, false)}
              onPointerCancel={(e) => finish(e.pointerId, true)}
            />
          )}
        </For>
      </div>
      {/* DOM 順はプレビュー報告順（メッセージ枠・名前欄・顔枠・選択肢・メニューバー・立ち絵・常駐 HUD）とし、重なり順は ORDER の z-index で制御する */}
      <For each={props.report()?.items ?? []} keyed={(i) => i.id}>
        {(item) => (
          <LayoutBox
            item={item()}
            report={props.report()}
            scale={scale()}
            selected={item().id === props.selectedId()}
            drag={drag}
            values={props.values}
            label={props.label}
            focus={(id) => props.select(id)}
            down={boxDown}
            key={boxKey}
            move={move}
            finish={finish}
          />
        )}
      </For>
    </div>
  );
}

/** 単一要素の操作枠コンポーネント（位置・サイズ・ラベル・選択状態・はみ出し警告を描画）。 */
function LayoutBox(props: {
  item: LayoutItem;
  report: LayoutReport | null;
  scale: number;
  selected: boolean;
  /** ドラッグ状態アクセサ（自分自身がドラッグ対象のときのみ値を購読する）。 */
  drag: Accessor<{ id: string; next: Values; moved: boolean } | null>;
  values(item: LayoutItem): Values;
  label(item: LayoutItem): string;
  focus(id: string): void;
  down(id: string, e: PointerEvent, el: HTMLElement): void;
  key(id: string, e: KeyboardEvent, el: HTMLElement): void;
  move(e: PointerEvent): void;
  finish(pointerId: number, cancel: boolean): void;
}) {
  /** この枠自身がドラッグ中の場合のみ暫定座標を返すメモ（他要素のドラッグ中に不要な再計算を走らせない）。 */
  const mine = createMemo(() => {
    const d = props.drag();
    return d && d.id === props.item.id ? d : null;
  });
  const values = () => mine()?.next ?? props.values(props.item);
  const rect = () => (props.report ? rectOf(props.item, values(), props.report, props.scale) : { x: 0, y: 0, width: 1, height: 1 });
  const label = () => props.label(props.item);
  const style = () => {
    const r = rect();
    return `left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px; z-index: ${ORDER[props.item.kind] + 1};`;
  };
  return (
    <div
      class={[
        "layout-box",
        {
          "is-fixed": !movable(props.item),
          "is-outside": props.report !== null && outsideIn(props.report, props.item, values(), props.scale),
          "is-dragging": !!mine()?.moved,
        },
      ]}
      tabindex="0"
      role="button"
      data-id={props.item.id}
      aria-description={S.game.layout.keys}
      data-kind={props.item.kind}
      aria-label={`${label()}${S.listSep}${valuesText(values())}`}
      title={label()}
      aria-pressed={props.selected ? "true" : "false"}
      style={style()}
      onFocus={() => props.focus(props.item.id)}
      onPointerDown={(e) => props.down(props.item.id, e, e.currentTarget)}
      onPointerMove={(e) => props.move(e)}
      onPointerUp={(e) => props.finish(e.pointerId, false)}
      onPointerCancel={(e) => props.finish(e.pointerId, true)}
      onKeyDown={(e) => props.key(props.item.id, e, e.currentTarget)}
    />
  );
}

/** スクリーンリーダー向けの現在座標・サイズ読み上げ文字列（例: 「X 60、Y 542、幅 1160、高さ 150」）。 */
function valuesText(values: Values): string {
  const L = S.game.layout.fields;
  return Object.entries(values)
    .map(([k, v]) => `${L[k] ?? k} ${Math.round(v)}`)
    .join(S.listSep);
}

/**
 * レイアウト編集オーバーレイのコントローラ（レイアウト編集開始時に生成し、`LayoutLayerView` でプレビュー領域へマウントする）。
 * プレビューからの `postMessage` を受けて枠配置を更新し、ドラッグ中に到着したレポートはドロップ完了後に反映する。
 */
export interface LayoutLayer {
  readonly frame: HTMLIFrameElement;
  readonly host: LayoutOverlayHost;
  /** UI コンポーネントが購読する配置レポート・選択中要素 ID・強制再評価リビジョン。 */
  readonly report: Accessor<LayoutReport | null>;
  readonly selectedId: Accessor<string | null>;
  readonly rev: Accessor<number>;
  /** プレビュー側に現在のレイアウト計測レポートの送信を要求する。 */
  probe(): void;
  /** 同一オリジンのプレビュー `iframe` へレイアウト制御メッセージを送信する。 */
  post(msg: LayoutMessage): void;
  /** 現在の配置レポートに含まれる要素一覧（未到着時は空配列）。 */
  readonly items: readonly LayoutItem[];
  readonly selectedItem: LayoutItem | null;
  /** 指定 ID の要素を選択する（`null` で選択解除、`focus: true` で該当枠へキーボードフォーカスを移す）。 */
  select(id: string | null, focus?: boolean): void;
  /** フォームや数値欄からの値変更後に枠の描画位置を更新する。 */
  refresh(): void;
  /** プレビュー再読み込み時に現在の配置レポートと進行中ドラッグをクリアし、次のレポート到着まで枠を非表示にする。 */
  reset(): void;
  /** メッセージリスナーを解除してコントローラを破棄する（DOM のアンマウントは呼び出し側が行う）。 */
  destroy(): void;
  /** 指定要素が現在値（または引数 `values`）でステージ領域外へはみ出しているか判定する（立ち絵は対象外）。 */
  outside(item: LayoutItem, values?: Values): boolean;
  /** 内部コンポーネントからの通知フック（キー移動による再描画・ドラッグ保持状態・リサイズ完了）。 */
  keyed(): void;
  hold(on: boolean): void;
  settle(): void;
}

export function layoutLayer(frame: HTMLIFrameElement, host: LayoutOverlayHost): LayoutLayer {
  let report: LayoutReport | null = null;
  /** ドラッグ中に到着して保留している最新配置レポート（ドロップ後に適用）。 */
  let later: LayoutReport | null = null;
  let selectedId: string | null = null;
  /** 現在ポインタドラッグ中かのフラグ。 */
  let holding = false;
  const [reportOf, setReportOf] = createSignal<LayoutReport | null>(null, { ownedWrite: true });
  const [selectedOf, setSelectedOf] = createSignal<string | null>(null, { ownedWrite: true });
  /** ホスト側の設定値を再読み取りさせるためのリビジョン番号。 */
  const [rev, setRev] = createSignal(0, { ownedWrite: true });

  const items = () => report?.items ?? [];
  const selectedItem = () => items().find((i) => i.id === selectedId) ?? null;
  const setReport = (r: LayoutReport | null) => {
    report = r;
    setReportOf(r);
  };
  const redraw = () => {
    setRev((n) => n + 1);
  };
  /** オーバーレイ内の指定 ID の枠 DOM 要素を取得する。 */
  const box = (id: string): HTMLElement | null => {
    const layer = frame.parentElement?.querySelector<HTMLElement>(":scope > .layout-overlay");
    for (const el of layer?.children ?? []) if (el instanceof HTMLElement && el.classList.contains("layout-box") && el.dataset.id === id) return el;
    return null;
  };
  const select = (id: string | null, focus = false) => {
    const changed = id !== selectedId;
    selectedId = id;
    setSelectedOf(id);
    // 選択状態の更新を同期描画してから対象の枠要素へフォーカスを移動する
    flush();
    if (focus && id) box(id)?.focus({ preventScroll: true });
    if (changed) host.selected(selectedItem());
  };
  /**
   * 枠を再描画し、選択中だった要素が消えていれば選択解除、残っていればホストへ最新配置を通知する
   * （レポート到着・リサイズ追従・ドラッグ終了・数値入力後に実行）。
   */
  const settle = () => {
    redraw();
    const selected = selectedItem();
    if (selectedId && !selected && report) select(null);
    else if (selected) host.refreshed(selected);
  };
  const onMessage = (e: MessageEvent<LayoutReport>): void => {
    if (!fromGame(e, frame.contentWindow) || e.data?.type !== "liminalia:layout-report") return;
    if (holding) {
      later = e.data;
      return;
    }
    setReport(e.data);
    settle();
  };
  window.addEventListener("message", onMessage);
  const post = (msg: LayoutMessage) => frame.contentWindow?.postMessage(msg, gameOrigin());

  return {
    frame,
    host,
    report: reportOf,
    selectedId: selectedOf,
    rev,
    probe: () => post({ type: "liminalia:layout-probe" }),
    post,
    get items() {
      return items();
    },
    get selectedItem() {
      return selectedItem();
    },
    select,
    refresh: () => {
      if (!holding) settle();
    },
    reset: () => {
      later = null;
      holding = false;
      setReport(null);
      settle();
    },
    destroy: () => window.removeEventListener("message", onMessage),
    outside: (item, values) => report !== null && outsideIn(report, item, values ?? host.values(item), pageScale(frame)),
    keyed: redraw,
    hold: (on) => {
      holding = on;
      if (on) return;
      if (later) setReport(later);
      later = null;
      settle();
    },
    settle,
  };
}

/** プレビューコンテナ内の `iframe` 直後にレイアウト編集オーバーレイを描画するラッパーコンポーネント。 */
export function LayoutLayerView(props: { layer: LayoutLayer }) {
  const l = props.layer;
  return (
    <LayoutOverlayLayer
      frame={l.frame}
      report={l.report}
      selectedId={l.selectedId}
      values={(item) => {
        l.rev();
        return l.host.values(item);
      }}
      label={(item) => l.host.label(item)}
      select={(id) => l.select(id)}
      change={(item, start, next, phase, via) => {
        l.host.change(item, start, next, phase, via);
        // キーボード移動時は即座に新しい座標値で枠を再描画する（ポインタドラッグ中は内部の drag Signal が描画を担う）
        if (via === "key") l.keyed();
      }}
      held={(on) => l.hold(on)}
      resized={() => l.settle()}
    />
  );
}
