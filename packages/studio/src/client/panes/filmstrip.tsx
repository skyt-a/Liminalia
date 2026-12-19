import { createEffect, createMemo, createProjection, createSignal, For, onSettled, Show, type Accessor } from "solid-js";
import type { StageTrack } from "../../protocol.ts";
import type { Look } from "../look.tsx";
import { marksIn } from "../look.tsx";
import type { LineInfo } from "../model/lines.ts";
import { spriteImage } from "../model/peek.ts";
import { S } from "../strings.ts";
import { cancelThumb, setThumb, thumbUrl } from "../thumbs.ts";

/*
 * FilmList コンポーネント（エディタ下部のサムネイル一覧 div.film-list）
 *   props:
 *     - table（Accessor<readonly LineInfo[]>）: 開いているファイルの行情報テーブル
 *     - track（Accessor<StageTrack | null>）: ファイル全体のステージ持続トラック（GET /sweep/stage）
 *     - cursor（Accessor<number | null>）: 現在のカーソル行
 *     - reveal（任意）: 評価されるたびに現在ページを可視範囲へスクロールするトリガー（パネル再表示時など）
 *     - look / goto(line)
 *   ページ配列は table と track から createMemo で構築し（cursor には依存させない）、可視横幅の前後のみを DOM に描画する（仮想スクロール）。
 *   現在ページ（カーソル行または直後のページ）は二分探索で特定し、アクティブ表示は createProjection で新旧 2 箇所のみ更新する。
 *   画像は 256px 縮小サムネイル（thumbs.ts）を使用して原寸画像の大量デコードを防ぐ。
 */

/** フィルムストリップ上の 1 項目（ページサムネイルまたはラベル区切り）。 */
// 各ページ項目は生成時点の StageTrack を保持する（数千ページが単一の track Signal を個別購読しないようにするため）
type Item = { kind: "label"; name: string; line: number } | { kind: "page"; line: number; speaker: string | null; choice: boolean; track: StageTrack | null };
type Page = Extract<Item, { kind: "page" }>;

/** 立ち絵の横位置（ステージ幅に対する中心の %）。未知の位置名は中央（50%）にフォールバックする。 */
const AT: Record<string, number> = { left: 24, center: 50, right: 76 };
/** 1 コマの幅（style.css の .film-stage: 112px）と項目間隔（.film-list の gap: 8px）。 */
const FRAME_W = 112;
const FILM_GAP = 8;
/** 可視領域の前後に余分に描画しておくオーバースキャン幅（px）。 */
const OVERSCAN = 600;
/** コマ内の背景・立ち絵に要求する縮小サムネイル幅（px）。 */
const FILM_THUMB = 256;

function itemWidth(item: Item): number {
  return item.kind === "page" ? FRAME_W : Math.min(256, Math.max(48, item.name.length * 8 + 18));
}

/** 行情報テーブルからフィルムストリップに並べるページ項目とラベル区切りの配列を構築する。 */
export function filmItems(table: readonly LineInfo[], track: StageTrack | null): Item[] {
  const items: Item[] = [];
  table.forEach((info, i) => {
    const line = i + 1;
    if (info.inDefine) return;
    if (info.kind === "label" && info.name) items.push({ kind: "label", name: info.name, line });
    else if (info.kind === "say" || info.kind === "prose") items.push({ kind: "page", line, speaker: info.kind === "say" ? info.name : null, choice: false, track });
    else if (info.kind === "flow" && info.name === "choice") items.push({ kind: "page", line, speaker: null, choice: true, track });
  });
  return items;
}

/** 二分探索で line 以上の最初のページ項目のインデックスを返す（該当なしなら -1）。 */
function findPageIndex(items: readonly Item[], line: number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid]!.line < line) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < items.length; i++) {
    if (items[i]!.kind === "page") return i;
  }
  return -1;
}

/** 二分探索で横スクロール座標 x に重なる最初の項目インデックスを返す。 */
function findOffsetIndex(offsets: readonly number[], x: number): number {
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/**
 * エディタ下部のサムネイル一覧（フィルムストリップ）。開いているファイルの本文ページと選択肢ページを、その時点の背景・立ち絵のミニステージで並べる。
 * コマ下部に話者カラーのドットと行番号を表示し、シーン（ラベル）の境界にラベル名を挟む。現在ページ（カーソル行または直後のページ）を強調表示し、
 * クリックで該当行へジャンプする。ステージ状態の算出にはファイル全体のステージトラック（GET /sweep/stage）を使用する。
 */
export function FilmList(props: {
  table: Accessor<readonly LineInfo[]>;
  track: Accessor<StageTrack | null>;
  cursor: Accessor<number | null>;
  reveal?: Accessor<unknown> | undefined;
  look: Look;
  goto(line: number): void;
}) {
  const layout = createMemo(() => {
    const items = filmItems(props.table(), props.track());
    const offsets = new Array<number>(items.length);
    const widths = new Array<number>(items.length);
    let x = 0;
    for (let i = 0; i < items.length; i++) {
      offsets[i] = x;
      const w = itemWidth(items[i]!);
      widths[i] = w;
      x += w + FILM_GAP;
    }
    const total = x > 0 ? x - FILM_GAP : 0;
    return { items, offsets, widths, total };
  });
  /** 現在ページの項目インデックス（カーソル行または直後のページ。該当なしなら -1）。 */
  const currentIndex = createMemo(() => {
    const cursor = props.cursor();
    if (cursor === null) return -1;
    return findPageIndex(layout().items, cursor);
  });
  const current = createMemo(() => {
    const idx = currentIndex();
    return idx >= 0 ? layout().items[idx]!.line : null;
  });
  // 行番号 → 現在ページかどうかの投影。数千ページすべてに current() を購読させず、変化した新旧 2 ページのみを更新する
  let prev: number | null = null;
  const on = createProjection<Record<number, boolean>>((draft) => {
    const now = current();
    if (prev !== null && prev !== now) draft[prev] = false;
    if (now !== null) draft[now] = true;
    prev = now;
  }, {});
  const [viewBox, setViewBox] = createSignal({ left: 0, width: 1200 }, { equals: (a, b) => Math.abs(a.left - b.left) < 48 && Math.abs(a.width - b.width) < 48 });
  let list: HTMLElement | undefined;
  onSettled(() => {
    const scroller = list?.parentElement;
    if (!scroller) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const w = scroller.clientWidth || 1200;
      setViewBox({ left: scroller.scrollLeft, width: w });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener("scroll", schedule, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    ro?.observe(scroller);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener("scroll", schedule);
      ro?.disconnect();
    };
  });
  const visible = createMemo(() => {
    const { items, offsets, widths, total } = layout();
    if (items.length === 0) return { slice: [] as Item[], left: 0, right: 0 };
    const { left, width } = viewBox();
    const minX = Math.max(0, left - OVERSCAN);
    const maxX = left + width + OVERSCAN;
    const start = findOffsetIndex(offsets, minX);
    let end = start;
    while (end < items.length && offsets[end]! <= maxX) end++;
    const leftPad = start > 0 ? Math.max(0, offsets[start]! - FILM_GAP) : 0;
    const lastEnd = end > 0 ? offsets[end - 1]! + widths[end - 1]! : 0;
    const rightPad = end < items.length ? Math.max(0, total - lastEnd - FILM_GAP) : 0;
    return { slice: items.slice(start, end), left: leftPad, right: rightPad };
  });
  // 現在ページが可視範囲に入るようスクロールする（ページ移動時、レイアウト再計算時、reveal トリガー発火時）
  createEffect(
    () => {
      props.reveal?.();
      return { idx: currentIndex(), offsets: layout().offsets, widths: layout().widths };
    },
    ({ idx, offsets, widths }) => {
      const view = list?.parentElement;
      if (idx < 0 || !view) return;
      const x = offsets[idx]!;
      const w = widths[idx]!;
      const curLeft = view.scrollLeft;
      const curWidth = view.clientWidth;
      if (curWidth <= 0) return;
      if (x < curLeft || x + w > curLeft + curWidth) {
        const next = Math.max(0, Math.round(x - (curWidth - w) / 2));
        view.scrollLeft = next;
        setViewBox({ left: next, width: curWidth });
      }
    },
  );
  return (
    <div class="film-list" ref={(el) => (list = el)}>
      <Show when={layout().items.length > 0} fallback={<p class="muted film-empty">{S.film.empty}</p>}>
        <Show when={visible().left > 0}>
          <div class="film-spacer" aria-hidden="true" style={{ width: `${visible().left}px`, flex: "none" }} />
        </Show>
        <For each={visible().slice}>
          {(item) =>
            item.kind === "label" ? (
              <div class="film-label mono" title={`#${item.name}`}>
                {`#${item.name}`}
              </div>
            ) : (
              <FilmFrame item={item} on={on[item.line] === true} look={props.look} goto={props.goto} />
            )
          }
        </For>
        <Show when={visible().right > 0}>
          <div class="film-spacer" aria-hidden="true" style={{ width: `${visible().right}px`, flex: "none" }} />
        </Show>
      </Show>
    </div>
  );
}

function FilmSprite(props: { src: string; left: string; flip: boolean }) {
  let img: HTMLImageElement | undefined;
  createEffect(
    () => props.src,
    (url) => {
      const el = img;
      if (!el) return;
      setThumb(el, url, FILM_THUMB);
      return () => cancelThumb(el);
    },
  );
  return (
    <img
      class="film-sprite"
      alt=""
      decoding="async"
      ref={(el) => (img = el)}
      style={props.flip ? { left: props.left, transform: "translateX(-50%) scaleX(-1)" } : { left: props.left }}
    />
  );
}

function FilmFrame(props: { item: Page; on: boolean; look: Look; goto(line: number): void }) {
  const marks = () => marksIn(props.item.track, props.item.line, props.item.line).first;
  const sprites = () =>
    Object.entries(marks()?.sprites ?? {}).flatMap(([who, s]) => {
      const image = spriteImage(props.look.cast, who, s.appearance, s.variant);
      return image ? [{ src: props.look.assetUrl("characters", image.path, image.cacheKey), left: `${AT[s.at] ?? 50}%`, flip: s.flip }] : [];
    });
  const bgUrl = () => {
    const bg = marks()?.background;
    return bg ? props.look.assetUrl("backgrounds", bg) : null;
  };
  const [bgThumb, setBgThumb] = createSignal<string | null>(null);
  createEffect(bgUrl, (url) => {
    if (!url) {
      setBgThumb(null);
      return;
    }
    let cancelled = false;
    void thumbUrl(url, FILM_THUMB).then((src) => {
      if (!cancelled) setBgThumb(src);
    });
    return () => {
      cancelled = true;
    };
  });
  const background = () => {
    const src = bgThumb();
    return src ? { "background-image": `url("${src}")` } : undefined;
  };
  const title = () => (props.item.choice ? S.film.choice(props.item.line) : props.item.speaker ? S.film.say(props.item.speaker, props.item.line) : S.film.prose(props.item.line));
  return (
    <button type="button" class={["film-frame", { on: props.on }]} title={title()} onClick={() => props.goto(props.item.line)}>
      <span class="film-stage" style={background()}>
        <For each={sprites()}>{(s) => <FilmSprite src={s.src} left={s.left} flip={s.flip} />}</For>
      </span>
      <span class="film-meta">
        <span class={["film-dot", { "is-choice": props.item.choice, "is-prose": !props.item.choice && !props.item.speaker }]} ref={(el) => props.item.speaker && props.look.paint(el, props.item.speaker)} />
        <span class="film-line mono">{String(props.item.line)}</span>
      </span>
    </button>
  );
}
