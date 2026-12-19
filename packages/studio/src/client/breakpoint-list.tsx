import { createMemo, For, onSettled, Show, type Accessor } from "solid-js";
import { Portal } from "@solidjs/web";
import type { StoredBreakpoint } from "../protocol.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

export interface BreakpointActions {
  goto(file: string, line: number): void;
  remove(mark: StoredBreakpoint): void;
  setCond(mark: StoredBreakpoint, cond: string): void;
  clear(): void;
  step(): void;
}

/*
 * プレビュー操作バーに配置するブレークポイント管理 UI コンポーネント群:
 * - `BreakpointButton`: ブレークポイント一覧を開閉するボタン（登録件数を表示し、0件かつ閉じていれば非表示）
 * - `BreakpointStepButton`: ブレークポイント停止中に1ステップ進めるボタン
 * - `BreakpointPanel`: ポップオーバー内に表示するブレークポイント一覧（ファイル・行・本文・停止条件式の編集・ジャンプ・個別削除・全削除）
 * - `BreakpointPopup`: 開いている間だけ `document.body` 直下に `div.bp-panel` をマウントし、位置計測と外側クリック / Esc クローズを管理する
 *   閉じる際は内部の条件式入力欄から先にフォーカスを外し、未確定の `change` イベントが要素破棄前に処理されるようにする。
 * Studio 本体では `app/desk.tsx` の `deskSlots.stageControls` に配置され、`store.overlays.breakpoints` を参照する。
 */

/** ブレークポイントをファイル名順・行番号順にソートして返す。 */
export function sortBreakpoints(marks: readonly StoredBreakpoint[]): StoredBreakpoint[] {
  return [...marks].sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }) || a.line - b.line);
}

/** フローティングのブレークポイント一覧ポップオーバー（開いている間のみ `document.body` 直下に描画）。 */
export function BreakpointPopup(props: {
  open: Accessor<boolean>;
  anchor(): HTMLElement;
  marks: Accessor<readonly StoredBreakpoint[]>;
  lost: Accessor<readonly StoredBreakpoint[]>;
  goto(file: string, line: number): void;
  remove(mark: StoredBreakpoint): void;
  setCond(mark: StoredBreakpoint, cond: string): void;
  clear(): void;
  close(): void;
}) {
  return (
    <Show when={props.open()}>
      <Portal>
        <BreakpointFloat anchor={() => props.anchor()} marks={props.marks} lost={props.lost} goto={(f, l) => props.goto(f, l)} remove={(m) => props.remove(m)} setCond={(m, c) => props.setCond(m, c)} clear={() => props.clear()} close={() => props.close()} />
      </Portal>
    </Show>
  );
}

/** 表示中のポップオーバー本体。アンカー基準の表示位置を計測し、外側クリックや Esc キーで閉じる。 */
function BreakpointFloat(props: Omit<Parameters<typeof BreakpointPopup>[0], "open">) {
  let el!: HTMLElement;
  /** ポップオーバーを閉じる（内部の入力欄にフォーカスがある場合は先に blur して入力を確定させる）。 */
  const close = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) active.blur();
    props.close();
  };
  onSettled(() => {
    const r = props.anchor().getBoundingClientRect();
    const w = el.getBoundingClientRect().width;
    el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    el.style.top = `${r.bottom + 4}px`;
    const outside = (e: PointerEvent) => {
      if (el.contains(e.target as Node) || props.anchor().contains(e.target as Node)) return;
      close();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", esc);
    };
  });
  return (
    <div class="bp-panel" role="dialog" aria-label={S.breakpoints.title} ref={(e) => (el = e)}>
      <BreakpointPanel
        marks={props.marks}
        lost={props.lost}
        goto={(file, line) => {
          close();
          props.goto(file, line);
        }}
        remove={(m) => props.remove(m)}
        setCond={(m, cond) => props.setCond(m, cond)}
        clear={() => props.clear()}
      />
    </div>
  );
}

/** ブレークポイント一覧の開閉ボタン（件数を表示し、0件かつ非表示時はボタン自体を隠す）。 */
export function BreakpointButton(props: { marks: Accessor<readonly StoredBreakpoint[]>; lost: Accessor<readonly StoredBreakpoint[]>; open: Accessor<boolean>; toggle(): void }) {
  const count = () => props.marks().length + props.lost().length;
  return (
    <button
      type="button"
      class="ghost stage-btn stage-breakpoints"
      aria-haspopup="dialog"
      aria-expanded={props.open() ? "true" : "false"}
      aria-label={S.breakpoints.count(count())}
      title={S.breakpoints.title}
      hidden={count() === 0 && !props.open()}
      onClick={() => props.toggle()}
    >
      <span class="bp-dot" aria-hidden="true" />
      {String(count())}
    </button>
  );
}

/** 「1つ進める」ステップ実行ボタン（ブレークポイントで停止中の間のみ表示）。 */
export function BreakpointStepButton(props: { stopped: Accessor<boolean>; step(): void }) {
  return (
    <button type="button" class="ghost stage-btn stage-step" title={S.breakpoints.step} aria-label={S.breakpoints.step} hidden={!props.stopped()} onClick={() => props.step()}>
      <Icon name="play" />
      {S.breakpoints.stepShort}
    </button>
  );
}

/** ブレークポイント一覧パネルの内部コンテンツ。 */
export function BreakpointPanel(props: {
  marks: Accessor<readonly StoredBreakpoint[]>;
  lost: Accessor<readonly StoredBreakpoint[]>;
  goto(file: string, line: number): void;
  remove(mark: StoredBreakpoint): void;
  setCond(mark: StoredBreakpoint, cond: string): void;
  clear(): void;
}) {
  const B = S.breakpoints;
  const marks = createMemo(() => sortBreakpoints(props.marks()));
  const empty = () => props.marks().length + props.lost().length === 0;
  const Row = (p: { mark: StoredBreakpoint; lost: boolean }) => {
    // 直前に確定した条件式キー。Enter 確定でリストが再描画されると、破棄される input から再度 change が発火するため、
    // 同一内容の重複コミットをスキップする
    let last: string | null = null;
    const commit = (input: HTMLInputElement) => {
      const cond = input.value.trim();
      if (cond === (last ?? p.mark.cond ?? "")) return;
      last = cond;
      props.setCond(p.mark, cond);
    };
    return (
      <li class={["bp-row", { "is-lost": p.lost }]}>
        <button type="button" class="ghost bp-where" disabled={p.lost} onClick={() => props.goto(p.mark.file, p.mark.line)}>
          <span class="bp-line mono">{p.lost ? B.lost(p.mark.file) : `${p.mark.file}.lim ${p.mark.line}`}</span>
          <span class="bp-text">{p.mark.text || " "}</span>
        </button>
        <input
          type="text"
          class="bp-cond mono"
          value={p.mark.cond ?? ""}
          placeholder={B.condPlaceholder}
          aria-label={B.cond}
          title={B.cond}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.isComposing) commit(e.currentTarget);
            if (e.key === "Escape") e.currentTarget.value = p.mark.cond ?? "";
          }}
          onChange={(e) => commit(e.currentTarget)}
        />
        <button type="button" class="ghost icon-btn bp-remove" title={B.remove} aria-label={B.remove} onClick={() => props.remove(p.mark)}>
          <Icon name="close" />
        </button>
      </li>
    );
  };
  return (
    <>
      <header class="bp-head">
        <b>{B.title}</b>
        <button type="button" class="ghost" disabled={empty()} onClick={() => props.clear()}>
          {B.clear}
        </button>
      </header>
      <Show when={!empty()} fallback={<p class="muted bp-empty">{B.empty}</p>}>
        <ul class="bp-list">
          <For each={marks()}>{(m) => <Row mark={m} lost={false} />}</For>
          <For each={props.lost()}>{(m) => <Row mark={m} lost={true} />}</For>
        </ul>
      </Show>
    </>
  );
}
