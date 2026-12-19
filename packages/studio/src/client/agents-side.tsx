import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { SideTab } from "./agents-shared.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * 「AI」タブ右ペインの共通フレームコンポーネント。
 * ヘッダーに表示タブ切り替え（シナリオ / プレビュー / 詳細 / 分割実行の「まとめて確認」）、現在表示中のシナリオ箇所、および「シナリオタブで開く」導線を配置する。
 * ペイン本体は選択中タブに応じて親側から `children` として渡され、狭い画面幅ではドロワー表示用の閉じるボタンも表示する。
 */

export function SidePane(props: {
  tabs: SideTab[];
  tab: SideTab;
  setTab(tab: SideTab): void;
  /** 現在のファイルをシナリオタブのフルエディタで開くコールバック（非対応時は null）。 */
  openEditor: (() => void) | null;
  /** シナリオペインで現在表示中の位置情報（シーン名とファイル・行表記、未表示時は省略）。 */
  where?: { name: string; text: string } | undefined;
  /** 「エディタで開く」ボタンの代わりに右端へ表示する補足テキスト。 */
  note?: string;
  close(): void;
  children: JSX.Element;
}) {
  return (
    <aside class="agents-pane side" aria-label={S.agents.pane.side}>
      <div class="agents-phd">
        <div class="agents-segd" role="group" aria-label={S.agents.pane.side}>
          <For each={props.tabs}>
            {(tab) => (
              <button type="button" class={["agents-seg", { on: props.tab === tab }]} data-side={tab} aria-pressed={props.tab === tab ? "true" : "false"} onClick={() => props.setTab(tab)}>
                {S.agents.pane.tabs[tab]}
              </button>
            )}
          </For>
        </div>
        <Show when={props.tab === "scenario" && props.where}>
          {(w) => (
            <>
              <span class="mono agents-side-scene" title={w().name}>{middleTruncated(w().name)}</span>
              <span class="agents-note agents-side-where">{w().text}</span>
            </>
          )}
        </Show>
        <span class="spacer" />
        <Show
          when={props.openEditor}
          fallback={
            <Show when={props.note}>
              <span class="agents-note">{props.note}</span>
            </Show>
          }
        >
          <button type="button" class="ghost agents-open-editor" onClick={() => props.openEditor?.()}>
            {S.agents.pane.openEditor}
          </button>
        </Show>
        <button type="button" class="ghost agents-side-close" title={S.agents.pane.closeSide} aria-label={S.agents.pane.closeSide} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      <div class="agents-side-body">{props.children}</div>
    </aside>
  );
}
