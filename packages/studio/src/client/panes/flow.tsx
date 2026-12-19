import { For, type Accessor, type ParentProps, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { FlowModel } from "../model/flow.ts";
import { S } from "../strings.ts";

/*
 * FlowView コンポーネント（ページ内の演出タイムライン表示: 見出し h5 と div.flow-body）
 *   props:
 *     - model（Accessor<FlowModel | null>）: カーソル位置ページの演出フローモデル
 *     - line（Accessor<number | null>）: 対象ページの行番号（本文ページ以外は null）
 *     - now（Accessor<number | null>）: コマンド行にカーソルがある場合のその行番号（該当コマンド完了時点にマーカーを置き、後続コマンドと本文を薄く表示する）
 *     - goto(line)
 *     - head（任意）: 見出し h5 のラッパーと開閉トグル（app/file.tsx の FlowSection から渡される）
 *   外枠の <section class="pane flow"> は呼び出し元が配置する。
 */

/** 単一ページ内の演出タイムライン表示（読み取り専用）。 */

/** 演出タイムライン見出しのラッパー要素生成と折りたたみトグルのインターフェース。 */
export interface FlowHeadSlot {
  wrap(heading: HTMLElement): JSX.Element;
  toggle(): void;
}

export function FlowView(props: { model: Accessor<FlowModel | null>; line: Accessor<number | null>; now: Accessor<number | null>; goto(line: number): void; head?: FlowHeadSlot | undefined }) {
  const heading = (<h5 onClick={() => props.head?.toggle()}>{S.flow}</h5>) as HTMLElement;
  return (
    <>
      {props.head ? props.head.wrap(heading) : heading}
      <div class="flow-body">
        <Show when={props.line() !== null ? props.model() : null}>{(model) => <FlowLanes model={model()} now={props.now()} goto={props.goto} />}</Show>
      </div>
    </>
  );
}

function FlowLanes(props: { model: FlowModel; now: number | null; goto(line: number): void }) {
  const total = () => Math.max(props.model.total, 600);
  const pct = (ms: number) => `${(ms / total()) * 100}%`;
  const at = () => (props.now === null ? null : flowNow(props.model, props.now));
  const later = (line: number) => at() !== null && props.now !== null && line > props.now;
  return (
    <>
      <div class="flow-lanes">
        <Lane name={S.flowText}>
          <For each={props.model.text}>
            {(t) => (
              <span class={["flow-blk", "is-text", { "is-later": at() !== null }]} style={`left:${pct(t.start)};width:max(${pct(t.duration)}, 4px)`} title={`${t.text}${S.paren(S.seconds(t.duration))}`}>
                {t.text}
              </span>
            )}
          </For>
          <For each={props.model.clicks}>{(c) => <span class="flow-click" style={`left:${pct(c)}`} title={S.flowClick} />}</For>
        </Lane>
        <For each={props.model.lanes}>
          {(lane) => (
            <Lane name={lane.name}>
              <For each={lane.blocks}>
                {(b) => (
                  <span
                    class={["flow-blk", { "is-wait": b.wait, "is-now": b.line === props.now, "is-later": later(b.line) }]}
                    style={`left:${pct(b.start)};width:max(${pct(b.duration)}, 4px)`}
                    title={S.flowBlockTitle(b.label, b.line, S.seconds(b.duration), b.wait ? S.flowWaits : S.flowParallel)}
                    onClick={() => props.goto(b.line)}
                  >
                    {b.label}
                  </span>
                )}
              </For>
            </Lane>
          )}
        </For>
        <Show when={at()}>
          {(t) => <div class="flow-now" style={`left:calc(4.2rem + 6px + (100% - 4.2rem - 6px) * ${t() / total()})`} title={S.flowNow(props.now ?? 0)} />}
        </Show>
      </div>
      <div class="flow-axis">
        <span>0</span>
        <span>{S.seconds(total())}</span>
      </div>
    </>
  );
}

function Lane(props: ParentProps<{ name: string }>) {
  return (
    <div class="flow-lane">
      <span class="flow-name" title={props.name}>
        {props.name}
      </span>
      <div class="flow-track">{props.children}</div>
    </div>
  );
}

/** 指定行のコマンドが完了する時刻（待機ありコマンドなら終了時刻、待機なしなら開始時刻）を返す。フロー内に該当行が無ければ null。 */
export function flowNow(model: FlowModel, line: number): number | null {
  for (const lane of model.lanes) for (const b of lane.blocks) if (b.line === line) return b.wait ? b.start + b.duration : b.start;
  return null;
}
