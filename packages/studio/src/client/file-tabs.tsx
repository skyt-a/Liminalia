import { createEffect, createMemo, createSignal, flush, For, onSettled, type Accessor } from "solid-js";
import { S } from "./strings.ts";
import { middleTruncated } from "./dom.ts";
import { Icon } from "./ui/icon.tsx";

/** ファイル単位のエラー件数と警告件数。 */
export interface ProblemCount {
  errors: number;
  warnings: number;
}

/** エラーまたは警告が存在する行情報（シーン一覧でのシーン別集計に使用）。 */
export interface ProblemLine {
  line: number;
  error: boolean;
}

/** 問題件数バッジの素の DOM 要素を生成する（エラーがあれば赤、警告のみなら黄、0件なら `null`）。シーン一覧やファイルタブで使用。 */
export function problemDot(c: ProblemCount | undefined): HTMLElement | null {
  if (!c || c.errors + c.warnings === 0) return null;
  // 非リアクティブな DOM 構築箇所（Owner スコープ外）から呼ばれるため、effect が生成されないよう値を定数へ展開し、
  // 動的な class バインディングも使わず生成後に classList で付与する
  const title = S.check.problemDot(c.errors, c.warnings);
  const text = String(c.errors + c.warnings);
  const dot = (
    <span title={title} aria-label={title}>
      {text}
    </span>
  ) as HTMLElement;
  dot.className = `problem-dot mono ${c.errors > 0 ? "is-error" : "is-warning"}`;
  return dot;
}

/** `problemDot` の Solid コンポーネント版（0件時は何も描画しない）。 */
export function ProblemDot(props: { count: ProblemCount | undefined }) {
  const total = () => (props.count ? props.count.errors + props.count.warnings : 0);
  const title = () => S.check.problemDot(props.count?.errors ?? 0, props.count?.warnings ?? 0);
  return (
    <>
      {total() > 0 ? (
        <span class={["problem-dot mono", (props.count?.errors ?? 0) > 0 ? "is-error" : "is-warning"]} title={title()} aria-label={title()}>
          {String(total())}
        </span>
      ) : null}
    </>
  );
}

/**
 * シナリオファイル切替タブバー（開いたファイルを並べ、2ファイル以上開いているときのみエディタ上部に表示）。
 * タブの並び順はプロジェクト単位で `localStorage` に保持し、実際のファイル切り替えは `actions` に委譲する。
 */

/*
 * コンポーネント構成:
 * - `FileTabList`: 各タブ要素（`div.file-tab`）の並び。タブ数が2未満なら非表示。一覧やアクティブファイルの変化時に選択中タブへ自動スクロールし、
 *   キーボード操作での切り替え後は選択タブ（非表示化された場合はエディタ）へフォーカスを戻す。
 * - `FileTabBar`: 外枠 `div.file-tabs` と左右スクロール矢印ボタンを含むタブバー全体。溢れたときのみ左右矢印を表示し、
 *   縦ホイール操作を横スクロールへ変換する。Studio 本体では `app/desk.tsx` がマウントする。
 */

/** タブバーに保持する最大ファイル数（超過時は現在開いているファイル以外の古いタブから順に閉じる）。 */
export const TABS_MAX = 10;

/** 開いたファイルをタブ配列に追加する（未登録なら現在のアクティブタブの右隣へ挿入し、`max` 超過時は左端の古いタブから除外）。 */
export function addTab(tabs: readonly string[], file: string, current: string | null, max = TABS_MAX): string[] {
  if (tabs.includes(file)) return [...tabs];
  const at = current ? tabs.indexOf(current) : -1;
  const next = at >= 0 ? [...tabs.slice(0, at + 1), file, ...tabs.slice(at + 1)] : [...tabs, file];
  while (next.length > max) {
    const drop = next.findIndex((f) => f !== file && f !== current);
    if (drop < 0) break;
    next.splice(drop, 1);
  }
  return next;
}

/** 指定タブを閉じた後のタブ配列と、アクティブタブを閉じた場合の次遷移先ファイル（右隣、なければ左隣、0件なら `null`）を返す。 */
export function closeTab(tabs: readonly string[], file: string, current: string | null): { tabs: string[]; open: string | null } {
  const at = tabs.indexOf(file);
  if (at < 0) return { tabs: [...tabs], open: null };
  const next = tabs.filter((f) => f !== file);
  return { tabs: next, open: file === current ? (next[at] ?? next[at - 1] ?? null) : null };
}

export interface FileTabsActions {
  open(file: string, focus?: boolean): void | Promise<void>;
  close(file: string): void | Promise<void>;
  error(error: unknown): void;
  focus(): void;
  menu(file: string, x: number, y: number): void;
}

/**
 * 単体テスト用の独立した `FileTabBar` インスタンスを生成する（`Studio.debug.fileTabs` がルート Owner スコープ下で呼び出す）。
 * 本番画面のファイルタブは `app/desk.tsx` が store を直接購読して描画する。
 */
export function standaloneFileTabs(actions: FileTabsActions): { el: HTMLElement; render(tabs: readonly string[], current: string | null): void } {
  const [tabs, setTabs] = createSignal<readonly string[]>([], { ownedWrite: true });
  const [current, setCurrent] = createSignal<string | null>(null, { ownedWrite: true });
  const el = (<FileTabBar tabs={tabs} current={current} problems={() => NO_PROBLEMS} actions={actions} />) as HTMLElement;
  return {
    el,
    render: (list, file) => {
      setTabs([...list]);
      setCurrent(file);
      // デバッグ・テスト用エントリのため、呼び出し直後にテストが DOM を検証できるよう同期描画する
      flush();
    },
  };
}

const NO_PROBLEMS: ReadonlyMap<string, ProblemCount> = new Map();

/** `WheelEvent.deltaMode === DOM_DELTA_LINE` 時の1行あたりスクロール量（px）。 */
const WHEEL_LINE = 16;

/** ファイルタブバー外枠コンポーネント（2タブ未満なら非表示、幅溢れ時は左右スクロール矢印とホイール横スクロールを有効化）。 */
export function FileTabBar(props: { tabs: Accessor<readonly string[]>; current: Accessor<string | null>; problems: Accessor<ReadonlyMap<string, ProblemCount>>; actions: FileTabsActions }) {
  let strip!: HTMLElement;
  /** 左右それぞれにまだスクロール余地があるかの状態。 */
  const [ends, setEnds] = createSignal({ left: false, right: false });
  const measure = () => {
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    const next = { left: strip.scrollLeft > 1, right: strip.scrollLeft < max - 1 };
    const was = ends();
    if (was.left !== next.left || was.right !== next.right) setEnds(next);
  };
  const scrollBy = (dir: -1 | 1) => strip.scrollBy({ left: dir * Math.max(80, strip.clientWidth * 0.7), behavior: "smooth" });
  // タブ構成が変化したら次フレームの描画完了後にスクロール余地を再計測する
  createEffect(props.tabs, () => void requestAnimationFrame(measure));
  onSettled(() => {
    // 縦方向のマウスホイール回転をタブバーの横スクロールに変換する（ピンチズームや横スクロール操作はそのまま通す）
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE : 1);
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(strip);
    strip.addEventListener("wheel", wheel, { passive: false });
    strip.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      sizes.disconnect();
      strip.removeEventListener("wheel", wheel);
      strip.removeEventListener("scroll", measure);
    };
  });
  const over = () => ends().left || ends().right;
  return (
    <div class={["file-tabs", { "is-over": over() }]} hidden={props.tabs().length < 2}>
      <button type="button" class="ghost file-tabs-scroll is-left" tabindex={-1} title={S.tabs.scrollLeft} aria-label={S.tabs.scrollLeft} hidden={!over()} disabled={!ends().left} onClick={() => scrollBy(-1)}>
        <Icon name="chevron" />
      </button>
      <div class="file-tabs-strip" role="tablist" aria-label={S.tabs.title} ref={(el) => (strip = el)}>
        <FileTabList tabs={props.tabs} current={props.current} problems={props.problems} actions={props.actions} />
      </div>
      <button type="button" class="ghost file-tabs-scroll is-right" tabindex={-1} title={S.tabs.scrollRight} aria-label={S.tabs.scrollRight} hidden={!over()} disabled={!ends().right} onClick={() => scrollBy(1)}>
        <Icon name="chevron" />
      </button>
    </div>
  );
}

/** タブが2つ未満で非表示にする際の空配列定数。 */
const NO_TABS: readonly string[] = [];

/** ファイルタブ要素リスト（クリック切替、矢印 / Home / End キー移動、Delete キーおよび中クリックでのタブクローズに対応）。 */
export function FileTabList(props: { tabs: Accessor<readonly string[]>; current: Accessor<string | null>; problems: Accessor<ReadonlyMap<string, ProblemCount>>; actions: FileTabsActions }) {
  /** 実際に描画するタブ配列（2件未満の場合は空配列）。 */
  const shown = createMemo(() => (props.tabs().length < 2 ? NO_TABS : props.tabs()));
  /** ファイル名 → タブ DOM 要素のマップ（自動スクロールおよびフォーカス制御用）。 */
  const els = new Map<string, HTMLElement>();
  const tabOf = (file: string | null) => {
    const el = file === null ? undefined : els.get(file);
    return el?.isConnected ? el : undefined;
  };
  // タブ配列またはアクティブファイルが切り替わったら、選択中タブが表示領域に入るようスクロールする
  createEffect(
    () => {
      shown();
      return props.current();
    },
    (current) => {
      tabOf(current)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
  );
  /** 現在選択中のタブへフォーカスを戻す（タブバーが非表示になった場合はエディタ本体へフォーカスを移す）。 */
  const refocus = () => {
    const selected = tabOf(props.current());
    if (selected?.getClientRects().length) selected.focus();
    else props.actions.focus();
  };
  const onKey = async (e: KeyboardEvent, file: string) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const tabs = shown();
    const at = tabs.indexOf(file);
    let next: string | null;
    switch (e.key) {
      case "ArrowLeft":
        next = tabs[(at - 1 + tabs.length) % tabs.length]!;
        break;
      case "ArrowRight":
        next = tabs[(at + 1) % tabs.length]!;
        break;
      case "Home":
        next = tabs[0]!;
        break;
      case "End":
        next = tabs.at(-1)!;
        break;
      case "Enter":
      case " ":
        next = file;
        break;
      case "Delete":
        next = null;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      if (next === null) await props.actions.close(file);
      else await props.actions.open(next, false);
    } catch (error) {
      props.actions.error(error);
    } finally {
      refocus();
    }
  };
  const siblings = createMemo(() => shown().map((f) => f.split("/").at(-1)!));
  return (
    <For each={shown()}>
      {(file) => {
        const on = () => file === props.current();
        const name = file.split("/").at(-1)!;
        return (
          <div
            ref={(el) => els.set(file, el)}
            class={["file-tab", { on: on() }]}
            role="tab"
            aria-selected={on() ? "true" : "false"}
            aria-label={`${file}.lim`}
            tabindex={on() ? 0 : -1}
            title={`${file}.lim`}
            data-file={file}
            onClick={() => void props.actions.open(file)}
            onKeyDown={(e) => void onKey(e, file)}
            onAuxClick={(e) => {
              // マウス中クリックでブラウザタブと同様にタブを閉じる
              if (e.button !== 1) return;
              e.preventDefault();
              void props.actions.close(file);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              props.actions.menu(file, e.clientX, e.clientY);
            }}
          >
            <span class="file-tab-name mono">{middleTruncated(name, siblings())}</span>
            <ProblemDot count={props.problems().get(file)} />
            <button
              type="button"
              class="file-tab-close"
              tabindex={-1}
              title={S.tabs.close}
              aria-label={S.tabs.close}
              onClick={(e) => {
                e.stopPropagation();
                void props.actions.close(file);
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      }}
    </For>
  );
}
