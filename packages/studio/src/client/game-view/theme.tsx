import { createMemo, createSignal, flush, For, Show } from "solid-js";
import { themesForScreen, uiThemeLook, type UiThemeLook, type UiThemePreset } from "@liminalia/lang";
import { closeOnOutside } from "../confirm-dialog.tsx";
import { ThemeSaveForm, ThemeTrashWrap, trashTheme, type ThemeTools } from "../theme-save.tsx";
import { workScreen } from "../work-screen.ts";
import { S, studioLanguage } from "../strings.ts";

export type ThemeTab = "preset" | "original";

/** 現在の `ui.system` に対応するテーマ ID を返す（テーマ適用後に手動変更されていれば `""`、未設定なら `"default"`）。 */
export function currentTheme(system: Record<string, unknown> | undefined): string {
  const preset = system?.preset;
  if (typeof preset === "string") return preset;
  return system && Object.keys(system).some((k) => k !== "font" && k !== "images") ? "" : "default";
}

/** テーマプリセットの表示名を現在の Studio 表示言語に合わせて返す。 */
export const themeName = (theme: UiThemePreset) => (studioLanguage() === "en" ? theme.nameEn : theme.name);

/**
 * UI テーマ選択ダイアログ本体（`<dialog>` 要素を返し、`confirm-dialog.tsx` の `openDialog` 経由で表示）。
 * テーマカードを選択して「適用」ボタンで確定する。設定リロード時はダイアログを開いたまま一覧が最新状態へ更新される。
 */
export function ThemeDialog(props: {
  themes: readonly UiThemePreset[];
  /** 現在適用中のテーマ ID（`currentTheme` の戻り値）。 */
  current: string;
  /** 初期表示するタブ（プリセット / プロジェクト独自テーマ）。 */
  tab: ThemeTab;
  tools: ThemeTools;
  /** 選択したテーマをプロジェクトへ適用する（成功時は `true`）。 */
  apply(theme: UiThemePreset): Promise<boolean>;
  close(): void;
}) {
  const [tab, setTab] = createSignal<ThemeTab>(() => props.tab);
  // 設定の再読み込みでテーマ配列が更新されても、同一 ID のテーマが存在すれば選択状態を維持する
  const [chosen, setChosen] = createSignal<string | null>(null);
  const candidate = createMemo(() => props.themes.find((theme) => theme.id === chosen()));
  const [busy, setBusy] = createSignal(false);
  let tablist!: HTMLDivElement;
  let content!: HTMLDivElement;
  // 画面の縦横向きに合わない専用テーマは除外し、縦長プロジェクトでは縦長向けテーマを先頭グループに並べる
  const groups = () => themesForScreen(props.themes.filter((theme) => (tab() === "original" ? theme.local : !theme.local)), workScreen());
  const pickTab = (value: ThemeTab) => setTab(value);
  const choose = (id: string) => {
    setChosen(id);
    // 選択状態の更新を同期描画してから該当テーマカードへフォーカスを移す
    flush();
    [...content.querySelectorAll<HTMLButtonElement>(".game-theme")].find((button) => button.dataset.themeId === id)?.focus();
  };
  const card = (theme: UiThemePreset) => <ThemeCard theme={theme} current={props.current} pressed={theme.id === candidate()?.id} tools={props.tools} choose={choose} />;
  return (
    <dialog class="dialog game-theme-dialog" aria-label={S.game.themeChoose} onMouseDown={closeOnOutside}>
      <h3>{S.game.themeChoose}</h3>
      <p class="game-note">{S.game.themesNote}</p>
      <div class="tabs-main game-theme-tabs" role="tablist" aria-label={S.game.themes} ref={tablist}>
        <For each={["preset", "original"] as const}>
          {(value) => (
            <button
              type="button"
              class={["tab", { on: tab() === value }]}
              role="tab"
              aria-selected={tab() === value ? "true" : "false"}
              tabindex={tab() === value ? "0" : "-1"}
              onClick={() => pickTab(value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                pickTab(tab() === "preset" ? "original" : "preset");
                // タブ切替を同期描画してから選択中タブボタンへフォーカスを移す
                flush();
                tablist.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
              }}
            >
              {value === "preset" ? S.game.themePresets : S.game.themeOriginals}
            </button>
          )}
        </For>
      </div>
      <div class="game-theme-dialog-content" ref={content}>
        <Show when={groups().portrait.length > 0}>
          <h4 class="game-themes-group">{S.game.themesPortrait}</h4>
          <div class="game-themes">
            <For each={groups().portrait}>{card}</For>
          </div>
        </Show>
        <Show when={groups().portrait.length > 0 && groups().other.length > 0}>
          <h4 class="game-themes-group">{S.game.themesAny}</h4>
        </Show>
        <Show when={groups().other.length > 0}>
          <div class="game-themes">
            <For each={groups().other}>{card}</For>
          </div>
        </Show>
        <Show when={groups().portrait.length + groups().other.length === 0}>
          <p class="game-note">{S.game.themeEmpty}</p>
        </Show>
        <Show when={tab() === "original"}>
          <Show when={props.themes} keyed>
            {(themes) => <ThemeSaveForm themes={themes} tools={props.tools} />}
          </Show>
        </Show>
      </div>
      <footer>
        <button type="button" class="ghost" onClick={() => props.close()}>
          {S.game.themeClose}
        </button>
        <button
          type="button"
          class="primary"
          disabled={!candidate() || busy()}
          onClick={async () => {
            const theme = candidate();
            if (!theme) return;
            setBusy(true);
            if (!(await props.apply(theme))) setBusy(false);
          }}
        >
          {S.game.themeApply}
        </button>
      </footer>
    </dialog>
  );
}

/** テーマ選択カード。テーマ配色でタイトル背景・枠・ボタンのミニチュアサムネイルを描画し、プロジェクト独自テーマのみ削除ボタンを表示する。 */
function ThemeCard(props: { theme: UiThemePreset; current: string; pressed: boolean; tools: ThemeTools; choose(id: string): void }) {
  const name = () => themeName(props.theme);
  const button = (
    <button type="button" class="game-theme" data-theme-id={props.theme.id} aria-pressed={props.pressed ? "true" : "false"} onClick={() => props.choose(props.theme.id)}>
      <ThemeSwatch look={uiThemeLook(props.theme.ui.system, props.theme.ui, props.theme.id)} />
      <span class="game-theme-name">
        {name()}
        <Show when={props.theme.id === props.current}>
          <span class="game-theme-badge">{S.game.themeInUse}</span>
        </Show>
      </span>
    </button>
  ) as HTMLElement;
  // 組み込みプリセットテーマは削除不可とする
  return (
    <Show when={props.theme.local} fallback={button}>
      <ThemeTrashWrap card={button} title={S.game.themeTrash(name())} trash={() => void trashTheme(props.theme.id, name(), props.tools)} />
    </Show>
  );
}

/** テーマ外観のミニチュアプレビュー（チャット型テーマは吹き出しレイアウト、通常テーマはタイトル画面・メニュー枠・メッセージ枠を描画）。 */
function ThemeSwatch(props: { look: UiThemeLook }) {
  return (
    <Show
      when={props.look.chat}
      fallback={
        <span class="game-theme-swatch" data-theme-preset={props.look.preset ?? ""} style={`background: ${props.look.titleBg}`}>
          <span class="game-theme-choices" data-align={props.look.choiceAlign}>
            <span
              class="game-theme-choice is-active"
              style={`background: ${props.look.choiceBg}; border-color: ${props.look.accent}; border-radius: ${Math.min(props.look.choiceRadius, 10)}px`}
            />
            <span
              class="game-theme-choice"
              style={`background: ${props.look.choiceBg}; border-color: ${props.look.choiceBorder}; border-radius: ${Math.min(props.look.choiceRadius, 10)}px`}
            />
          </span>
          <Show when={props.look.backdrop}>
            {(bd) => <span class="game-theme-veil" style={`background: ${bd()}`} />}
          </Show>
          {/* メッセージウィンドウと名前欄のミニチュア（枠なし映画調・二重枠・面取り HUD・付箋タグなど各テーマの構造差をそのまま表現する） */}
          <span
            class={["game-theme-window", { "is-borderless": !!props.look.borderless }]}
            style={`background: ${props.look.messageBg}; border-color: ${props.look.messageBorder}; border-radius: ${Math.min(props.look.messageRadius, 8)}px; color: ${props.look.messageFg}; font-family: ${props.look.font}`}
          >
            <span
              class={["game-theme-name-tag", { "is-borderless": !!props.look.borderless }]}
              style={`background: ${props.look.name}; color: ${props.look.nameFg}`}
            />
            {S.game.themeText[0]!}
          </span>
        </span>
      }
    >
      {(chat) => <ChatSwatch look={props.look} chat={chat()} />}
    </Show>
  );
}

/** チャット形式テーマ用の吹き出しミニチュアプレビュー。 */
function ChatSwatch(props: { look: UiThemeLook; chat: NonNullable<UiThemeLook["chat"]> }) {
  const radius = () => Math.min(props.chat.radius, 7);
  const other = () => `background: ${props.chat.other}; color: ${props.chat.otherFg}; border-radius: ${radius()}px`;
  return (
    <span class="game-theme-swatch game-theme-chat" style={`background: ${props.chat.bg}; font-family: ${props.look.font}`}>
      <span class="game-theme-chat-head" style={`background: ${props.chat.head}`} />
      <span class="game-theme-bubble" style={other()}>
        {S.game.themeText[0]!}
      </span>
      <span class="game-theme-bubble is-me" style={`background: ${props.chat.me}; color: ${props.chat.meFg}; border-radius: ${radius()}px`}>
        {S.game.themeText[1]!}
      </span>
      <span class="game-theme-bubble" style={other()}>
        {S.game.themeText[2]!}
      </span>
    </span>
  );
}
