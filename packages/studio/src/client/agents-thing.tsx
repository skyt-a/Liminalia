import { For, Show } from "solid-js";
import type { AiThingAsk } from "../protocol.ts";
import { rangeText, type AgentsSource } from "./agents-shared.ts";
import type { TargetChip } from "./model/agent-targets.ts";
import { problemFile } from "./model/problem-ask.ts";
import { S } from "./strings.ts";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * アセット・キャラクター・画面パーツを対象にした依頼の対象名チップ（会話ヘッダーおよびプロンプト下部のタグ表示用）。
 * 画像アセットはサムネイル、キャラクターは顔アイコンを名前の先頭に添えて表示する。
 */
export function ThingAskChip(props: { ask: AiThingAsk; src: AgentsSource; class: string }) {
  /** `"種別/パス"` 形式の画像参照文字列を種別とパスに分割してアセット URL を解決する。 */
  const image = () => {
    const at = props.ask.image?.indexOf("/") ?? -1;
    return at > 0 ? props.src.assetUrl(props.ask.image!.slice(0, at), props.ask.image!.slice(at + 1)) : null;
  };
  return (
    <span class={[props.class, "agents-chip-thing"]} data-thing={props.ask.kind} title={props.ask.label}>
      <Show when={image()}>
        {(url) => (
          <span class="agents-tgt-thumb">
            <img src={url()} alt="" draggable="false" />
          </span>
        )}
      </Show>
      <Show when={props.ask.kind === "character" && props.ask.face && props.src.face}>{props.src.face?.(props.ask.face ?? "")}</Show>
      <span class="agents-chip-thing-name">{props.ask.kind === "asset" ? middleTruncated(props.ask.label) : props.ask.label}</span>
    </span>
  );
}

/** ターゲットチップのプレーンテキスト表記を返す（スレッド一覧の 2 行目用。例: 「start.lim 91〜107 行」「start.lim #night」）。 */
export function targetChipText(c: TargetChip): string {
  if (c.kind === "place") return c.target.label && !c.target.line ? `${c.target.file}.lim #${c.target.label}` : rangeText(c.target);
  if (c.kind === "thing") return c.thing.label;
  if (c.kind === "comments") return S.reviews.ask.tag(c.count);
  if (c.kind === "problem") return c.file ? (c.line ? S.check.ask.where(problemFile(c.file), c.line) : problemFile(c.file)) : c.message;
  const kind = S.agents.pointAt.kinds[c.element] ?? c.element;
  return c.name ? S.agents.pointAt.named(kind, c.name) : kind;
}

/** 複数ターゲットチップを 1 行の要約文字列（例: 「start.lim 91〜107 行 ほか 2 件」）にまとめる（空配列時は `""`）。 */
export function targetsSummary(chips: readonly TargetChip[]): string {
  const first = chips[0];
  if (!first) return "";
  return chips.length > 1 ? `${targetChipText(first)} ${S.agents.pane.suggest.more(chips.length - 1)}` : targetChipText(first);
}

/**
 * 依頼に付与された全ターゲットチップのリスト表示（会話ヘッダーおよびプロンプト下部のタグ群）。
 * 行範囲・シーン、アセット・キャラクター（サムネイル／顔アイコン付き）、コメント件数、チェック問題、プレビュー選択要素を描画する。
 */
export function TargetChips(props: { chips: readonly TargetChip[]; src: AgentsSource; class: string }) {
  return (
    <For each={props.chips} keyed={false}>
      {(c) => {
        const asThing = () => {
          const v = c();
          return v.kind === "thing" ? v : null;
        };
        const asProblem = () => {
          const v = c();
          return v.kind === "problem" ? v : null;
        };
        return (
          <Show
            when={asThing()}
            fallback={
              <span class={[props.class, { "agents-chip-problem": !!asProblem() }]} data-target-kind={c().kind} title={asProblem()?.message}>
                <Show when={asProblem()?.type ? asProblem() : null}>{(p) => <span class={["agents-pill", p().look === "error" ? "err" : p().look === "warning" ? "warn" : ""]}>{p().type}</span>}</Show>
                {targetChipText(c())}
              </span>
            }
          >
            {(t) => <ThingAskChip ask={t().thing} src={props.src} class={props.class} />}
          </Show>
        );
      }}
    </For>
  );
}
