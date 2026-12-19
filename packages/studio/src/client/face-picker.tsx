import { appearanceKey, type Cast } from "@liminalia/lang";
import { createMemo, For, Show } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { LookFace, type Look } from "./look.tsx";
import { S } from "./strings.ts";
import { pushLayer } from "./ui/layers.tsx";

/**
 * キャラクターの表情差分を顔アイコン一覧から選択するピッカーコンポーネント。顔画像は `look.tsx` の切り出し設定（キャラクター画面の「顔の位置」）で描画する。
 * インスペクタの差分選択欄および話者選択ポップオーバーで使用する。
 */

export interface FaceChoice {
  look: Look;
  cast: Cast;
  /** 対象キャラクター ID。 */
  who: string;
  /** 立ち絵セット名（空文字の場合は既定の立ち絵セット）。 */
  appearance: string;
  /** 現在選択されている差分名（未指定時は空文字）。 */
  current: string;
  /** 「指定なし」（差分省略＝現在の表情維持または標準差分）選択肢を表示する際のラベル。 */
  none?: string;
  pick(variant: string): void;
}

/** 指定キャラクター・立ち絵セットに定義されている差分名一覧を返す（未定義時は空配列）。 */
export function variantNames(cast: Cast, who: string, appearance: string): string[] {
  const entry = cast[who];
  if (!entry) return [];
  return Object.keys(entry.appearances[appearanceKey(entry, appearance)]?.variants ?? {});
}

/**
 * 差分名一覧をシナリオ内での使用頻度順にソートして返す（同数および未使用の差分は `cast.json` の定義順を維持）。
 * よく使う表情を先頭数件に集めて素早く選べるようにする。
 */
export function variantsByUse(names: readonly string[], use: Readonly<Record<string, number>> | undefined): string[] {
  if (!use) return [...names];
  return names.map((name, i) => ({ name, i, n: use[name] ?? 0 })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.name);
}

/** 矢印キー操作（`step` 方向）でコンテナ内の次・前のフォーカス対象要素（`sel`）へフォーカスを移動する。 */
function moveFocus(e: KeyboardEvent & { currentTarget: HTMLElement }, sel: string, step: number): void {
  const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(sel)];
  const i = list.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0 || step === 0) return;
  e.preventDefault();
  e.stopPropagation();
  list[(i + step + list.length) % list.length]?.focus();
}

/** 使用頻度順に並べた顔アイコングリッド（矢印キーでのフォーカス移動に対応）。 */
export function FaceGrid(props: FaceChoice) {
  const appearance = createMemo(() => {
    const entry = props.cast[props.who];
    return entry ? appearanceKey(entry, props.appearance) : "";
  });
  const names = createMemo(() => variantsByUse(variantNames(props.cast, props.who, props.appearance), props.look.variantUse[props.who]?.[appearance()]));
  /** 差分選択ボタン（`face: false` の場合は顔画像の代わりに空の丸枠を表示）。 */
  const Choice = (p: { variant: string; label: string; face: boolean }) => (
    <button
      type="button"
      class={["face-choice", { on: p.variant === props.current }]}
      aria-pressed={p.variant === props.current ? "true" : "false"}
      title={p.label}
      data-variant={p.variant}
      onClick={() => props.pick(p.variant)}
    >
      {p.face ? <LookFace look={props.look} who={props.who} class="face-40" appearance={appearance()} variant={p.variant} /> : <span class="face face-40 face-none" />}
      <span class="face-choice-name">{p.label}</span>
    </button>
  );
  return (
    <div
      class="face-grid"
      role="group"
      aria-label={S.faces.title}
      onKeyDown={(e) => moveFocus(e, ".face-choice", e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0)}
    >
      <Show when={props.none !== undefined}>
        <Choice variant="" label={props.none ?? ""} face={false} />
      </Show>
      <For each={names()}>{(v) => <Choice variant={v} label={v} face />}</For>
      {/* 定義一覧に存在しない差分名が記述されている場合も、再選択できるよう末尾に表示する */}
      <Show when={props.current && !names().includes(props.current)}>
        <Choice variant={props.current} label={props.current} face={false} />
      </Show>
    </div>
  );
}

let shown: { el: HTMLElement; close: () => void } | null = null;

/** 顔アイコン選択ポップオーバーを座標 `(x, y)` に表示する（選択確定・Esc・外側クリックで閉じ、元の要素へフォーカスを戻す）。 */
export function openFacePicker(x: number, y: number, c: FaceChoice & { title: string }): void {
  popup(x, y, c.title, (done) => (
    <FaceGrid
      {...c}
      pick={(v) => {
        done();
        c.pick(v);
      }}
    />
  ));
}

/**
 * 顔アイコン付きの話者選択ポップオーバーを表示する（末尾に「地の文（`null`）」を配置し、上下矢印キーと Enter で選択可能）。
 */
export function openSpeakerPicker(x: number, y: number, c: { look: Look; speakers: readonly string[]; current: string | null; title: string; prose: string; pick(speaker: string | null): void }): void {
  popup(x, y, c.title, (done) => (
    <SpeakerList
      {...c}
      pick={(speaker) => {
        done();
        c.pick(speaker);
      }}
    />
  ));
}

/** 話者一覧リスト（末尾項目は「地の文（`null`）」）。 */
export function SpeakerList(props: { look: Look; speakers: readonly string[]; current: string | null; title: string; prose: string; pick(speaker: string | null): void }) {
  const Item = (p: { speaker: string | null }) => (
    <button
      type="button"
      class={["speaker-choice", { on: p.speaker === props.current }]}
      aria-pressed={p.speaker === props.current ? "true" : "false"}
      data-speaker={p.speaker ?? ""}
      onClick={() => props.pick(p.speaker)}
    >
      {p.speaker === null ? <span class="face face-20 face-none" /> : <LookFace look={props.look} who={p.speaker} class="face-20" />}
      <span>{p.speaker ?? props.prose}</span>
    </button>
  );
  return (
    <div class="speaker-list" role="group" aria-label={props.title} onKeyDown={(e) => moveFocus(e, ".speaker-choice", e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0)}>
      <For each={props.speakers}>{(s) => <Item speaker={s} />}</For>
      <Item speaker={null} />
    </div>
  );
}

/** フローティングピッカー共通の配置・クローズ・フォーカス復元ラッパー。 */
function popup(x: number, y: number, title: string, body: (done: () => void) => JSX.Element): void {
  shown?.close();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let el!: HTMLElement;
  // Studio ルートのレイヤーホスト（ui/layers.tsx）にマウントして document.body 末尾へ描画する
  const remove = pushLayer(() => (
    <Portal>
      <div class="face-pop" role="dialog" aria-label={title} ref={(e) => (el = e)}>
        <div class="face-pop-title">{title}</div>
        {body(() => close(true))}
      </div>
    </Portal>
  ));
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  };
  const onDown = (e: Event) => {
    if (!el.contains(e.target as Node)) close(false);
  };
  function close(restore: boolean): void {
    if (shown?.el !== el) return;
    shown = null;
    remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onDown, true);
    if (restore) back?.focus({ preventScroll: true });
  }
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onDown, true);
  shown = { el, close: () => close(false) };
  (el.querySelector<HTMLButtonElement>("button.on") ?? el.querySelector<HTMLButtonElement>("button"))?.focus();
}
