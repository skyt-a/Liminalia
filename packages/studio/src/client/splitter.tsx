import { createSignal, onSettled, runWithOwner } from "solid-js";
import type { StudioContext } from "../plugin.ts";
import { pluginOwner } from "./plugin-owner.ts";
import type { SplitterHandle, SplitterOptions } from "../plugin/api.ts";

export type { SplitterHandle, SplitterOptions } from "../plugin/api.ts";
import { S } from "./strings.ts";


/** ペイン幅の計算・永続化・ドラッグ更新ロジック（コンテナの CSS 変数と保存幅を管理し、PanelSplitter から利用される）。 */
interface SplitterWidth {
  dragging: () => boolean;
  /** 保存されている幅を再適用する（ズーム等で対象 CSS 変数が切り替わった際にも呼ぶ）。 */
  restore(): void;
  /** 保存幅をコンテナの現在サイズに収まるようクランプして適用する（コンテナ未マウント時はそのまま適用）。 */
  fit(): void;
  /** スプリッタハンドルのドラッグ開始処理（bar は pointerCapture 対象のハンドル要素）。 */
  drag(e: PointerEvent, bar: HTMLElement): void;
  /** ダブルクリック時にデフォルト幅へリセットする。 */
  reset(): void;
}

type PanelOptions = Omit<SplitterOptions, "host"> & { gridPane?: string };

function splitterWidth(o: PanelOptions, host: () => HTMLElement): SplitterWidth {
  /** ユーザー指定の希望幅（px。0 の場合は CSS 側のデフォルト幅を使用）。 */
  let wanted = 0;
  /** ドラッグ操作中フラグ（ハンドルの .dragging クラス制御用）。 */
  const [dragging, setDragging] = createSignal(false, { ownedWrite: true });
  const clamp = (px: number, hostWidth: number) => Math.round(Math.max(o.min, Math.min(o.max(hostWidth), px)));
  const fit = () => {
    const v = o.variable();
    const el = host();
    if (wanted <= 0) {
      el.style.removeProperty(v);
      return;
    }
    const width = o.gridPane ? 0 : el.getBoundingClientRect().width;
    const px = `${width > 0 ? clamp(wanted, width) : wanted}px`;
    if (el.style.getPropertyValue(v) === px) return;
    el.style.setProperty(v, px);
    o.onChange?.();
  };
  return {
    dragging,
    restore: () => {
      const v = o.variable();
      let px = 0;
      try {
        px = Number(localStorage.getItem(o.storageKey(v)));
      } catch {
        // ストレージ読み取り不可の環境ではデフォルト幅を使用する
      }
      wanted = px > 0 ? px : 0;
      fit();
    },
    fit,
    drag: (e, bar) => {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      setDragging(true);
      document.documentElement.classList.add("resizing");
      const el = host();
      const rect = el.getBoundingClientRect();
      const start = o.gridPane ? el.querySelector(":scope > " + o.gridPane)?.getBoundingClientRect().width : undefined;
      let last = 0;
      const move = (ev: PointerEvent) => {
        const px = start === undefined
          ? (o.side === "left" ? ev.clientX - rect.left : rect.right - ev.clientX)
          : start + (ev.clientX - e.clientX) * (o.side === "left" ? 1 : -1);
        const next = clamp(px, rect.width);
        if (next === last) return;
        last = next;
        el.style.setProperty(o.variable(), `${next}px`);
        o.onChange?.();
      };
      const up = () => {
        setDragging(false);
        document.documentElement.classList.remove("resizing");
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
        bar.removeEventListener("pointercancel", up);
        bar.removeEventListener("lostpointercapture", up);
        if (last > 0) {
          wanted = last;
          try {
            localStorage.setItem(o.storageKey(o.variable()), String(last));
          } catch {
            // ストレージ書き込み不可の環境では現在のセッション中のみ保持する
          }
        }
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up, { once: true });
      bar.addEventListener("pointercancel", up, { once: true });
      bar.addEventListener("lostpointercapture", up, { once: true });
    },
    reset: () => {
      const v = o.variable();
      wanted = 0;
      host().style.removeProperty(v);
      try {
        localStorage.removeItem(o.storageKey(v));
      } catch {
        // ストレージ削除不可の環境は無視する
      }
      o.onChange?.();
    },
  };
}


/**
 * ペイン境界をドラッグして幅を変更するスプリッタを生成する（プラグイン SDK `@liminalia/studio/plugin` の splitter API v5 以降）。
 * 幅はコンテナの CSS 変数（px）へ反映して localStorage に保存し、ダブルクリックで既定幅へ戻す。iframe 上でもドラッグが途切れないよう pointerCapture を使う。
 * ウィンドウ縮小時はコンテナに収まる幅へクランプし、再拡大時に元の保存幅へ復元する。
 * PanelSplitter コンポーネントをプラグイン側のリアクティブオーナー配下で生成して host 末尾へ追加する（mount 後の非同期呼び出し時は ctx を渡す）。
 */
export function splitter(options: SplitterOptions, ctx?: StudioContext): SplitterHandle {
  const owner = pluginOwner(ctx, "splitter");
  let handle: { restore(): void } | null = null;
  const el = runWithOwner(owner, () => <PanelSplitter options={{ ...options, handle: (h) => (handle = h) }} host={() => options.host} />) as HTMLElement;
  options.host.append(el);
  return { el, restore: () => handle?.restore() };
}

/**
 * ペイン境界のリサイズハンドルコンポーネント（コンテナ末尾に配置する）。
 * マウント前の初期化では保存幅をクランプせず設定し、DOM 配置後にコンテナ幅に合わせてクランプする。
 * handle コールバックでズーム切替時などの再適用ハンドルを受け取れる。
 */
export function PanelSplitter(props: { options: PanelOptions & { handle?(h: { restore(): void }): void; class?: string | undefined }; host(): HTMLElement }) {
  // マウント時点のオプションで初期化する（スプリッタ設定は動的に変化しない）
  const o = props.options;
  const width = splitterWidth(o, () => props.host());
  o.handle?.({ restore: () => width.restore() });
  let bar!: HTMLElement;
  onSettled(() => {
    if (o.gridPane) return;
    const host = props.host();
    const resize = new ResizeObserver(() => width.fit());
    resize.observe(host);
    return () => resize.disconnect();
  });
  return (
    <SplitterBar
      side={o.side}
      class={o.class}
      dragging={width.dragging()}
      drag={(e) => width.drag(e, bar)}
      reset={() => width.reset()}
      ref={(el) => {
        bar = el;
        width.restore();
      }}
    />
  );
}

/** ペイン境界のリサイズバー要素を描画する。 */
export function SplitterBar(props: { side: "left" | "right"; class?: string | undefined; dragging: boolean; drag(e: PointerEvent): void; reset(): void; ref?(el: HTMLElement): void }) {
  return (
    <div
      ref={(el) => props.ref?.(el)}
      class={["splitter", `splitter-${props.side}`, props.class, { dragging: props.dragging }]}
      role="separator"
      aria-orientation="vertical"
      title={S.splitterTitle}
      onPointerDown={(e) => props.drag(e)}
      onDblClick={() => props.reset()}
    />
  );
}

const STAGE_HEIGHT_KEY = "liminalia.studio.stageHeight";
const STAGE_MIN_H = 80;
const STAGE_FOLD_THRESHOLD = 44;
const LOWER_MIN_H = 180;

/**
 * 右ペイン上部のプレビュー（.stage）と下部ペイン（詳細・AI）の境界を上下ドラッグして高さを変更するスプリッタ。
 * 高さは host（.right）の --stage-h に反映して .has-stage-h を付与する。上端までドラッグするとプレビューを折りたたみ、
 * 折りたたみ状態から下へドラッグすると再展開する。ダブルクリックで既定の高さに戻す。
 */
export function StageHeightSplitter(props: { host(): HTMLElement | undefined; folded(): boolean; setFolded(folded: boolean): void }) {
  const [dragging, setDragging] = createSignal(false, { ownedWrite: true });
  let wanted = 0;
  let bar!: HTMLElement;

  const maxHeight = (host: HTMLElement): number => {
    const h = host.getBoundingClientRect().height;
    const fitEl = host.querySelector<HTMLElement>(".stage-fit");
    const boxEl = host.querySelector<HTMLElement>(".stage-box");
    const fitW = fitEl?.getBoundingClientRect().width ?? 0;
    const rawRatio = boxEl ? Number.parseFloat(getComputedStyle(boxEl).getPropertyValue("--device-ratio")) : Number.NaN;
    const ratio = Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : 16 / 9;
    const naturalMax = fitW > 0 ? Math.round(fitW / ratio) : 640;
    const byPane = h > 0 ? Math.max(STAGE_MIN_H, Math.floor(Math.min(h * 0.72, h - LOWER_MIN_H))) : naturalMax;
    return Math.max(STAGE_MIN_H, Math.min(naturalMax, byPane));
  };

  const apply = (px: number) => {
    const host = props.host();
    if (!host) return;
    if (px <= 0) {
      host.classList.remove("has-stage-h");
      host.style.removeProperty("--stage-h");
      return;
    }
    const clamped = Math.round(Math.max(STAGE_MIN_H, Math.min(maxHeight(host), px)));
    const val = `${clamped}px`;
    if (host.classList.contains("has-stage-h") && host.style.getPropertyValue("--stage-h") === val) return;
    host.classList.add("has-stage-h");
    host.style.setProperty("--stage-h", val);
  };

  const restore = () => {
    let px = 0;
    try {
      px = Number(localStorage.getItem(STAGE_HEIGHT_KEY));
    } catch {
      // ストレージ読み取り不可の環境では既定の高さを使用する
    }
    wanted = px > 0 ? px : 0;
    apply(wanted);
  };

  const reset = () => {
    wanted = 0;
    if (props.folded()) props.setFolded(false);
    apply(0);
    try {
      localStorage.removeItem(STAGE_HEIGHT_KEY);
    } catch {
      // ストレージ削除不可の環境では現在のセッション中のみリセットする
    }
  };

  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const host = props.host();
    if (!host) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    setDragging(true);
    document.documentElement.classList.add("resizing-row");
    const box = host.querySelector<HTMLElement>(".stage-box");
    const startFolded = props.folded();
    const startH = startFolded ? 0 : (box?.getBoundingClientRect().height ?? 0);
    const startY = e.clientY;
    let last = 0;
    let foldedNow = startFolded;

    const move = (ev: PointerEvent) => {
      const next = startH + (ev.clientY - startY);
      if (next < STAGE_FOLD_THRESHOLD) {
        if (!foldedNow) {
          foldedNow = true;
          props.setFolded(true);
        }
        return;
      }
      if (foldedNow) {
        foldedNow = false;
        props.setFolded(false);
      }
      const clamped = Math.round(Math.max(STAGE_MIN_H, Math.min(maxHeight(host), next)));
      last = clamped;
      apply(clamped);
    };

    const up = () => {
      setDragging(false);
      document.documentElement.classList.remove("resizing-row");
      bar.removeEventListener("pointermove", move);
      if (!foldedNow && last > 0) {
        wanted = last;
        try {
          localStorage.setItem(STAGE_HEIGHT_KEY, String(last));
        } catch {
          // ストレージ書き込み不可の環境では現在のセッション中のみ保持する
        }
      }
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up, { once: true });
    bar.addEventListener("pointercancel", up, { once: true });
  };

  onSettled(() => {
    restore();
    const host = props.host();
    if (!host) return;
    const resize = new ResizeObserver(() => {
      if (wanted > 0) apply(wanted);
    });
    resize.observe(host);
    return () => resize.disconnect();
  });

  return (
    <div
      ref={(el) => (bar = el)}
      class={["right-split", { dragging: dragging() }]}
      role="separator"
      aria-orientation="horizontal"
      title={S.stageSplitterTitle}
      onPointerDown={(e) => drag(e)}
      onDblClick={() => reset()}
    />
  );
}
