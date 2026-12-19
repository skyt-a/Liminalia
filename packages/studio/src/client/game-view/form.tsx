import { createSignal, For, Show, useContext } from "solid-js";
import { DEFAULT_MENU_BAR_ITEMS, MENU_BAR_ITEMS, MENU_BAR_POSITIONS, resolveKeys, UI_KEY_ACTIONS, type MenuBarItem, type UiKeyAction } from "@liminalia/lang";
import { CommandDefaultsSection } from "../command-defaults-view.tsx";
import { FieldControl, type Field, type Path } from "../game-fields.tsx";
import { S, studioLanguage } from "../strings.ts";
import { Icon } from "../ui/icon.tsx";
import { GameContext, type GameController, type Preview, type Shown } from "./context.ts";
import { GameSearchContext, GameSection, matchSection, searchKey, useRowHidden } from "./section.tsx";
import { currentTheme, themeName } from "./theme.tsx";

/** ゲーム設定の1セクション定義（`game-view.tsx` の `SECTIONS` 要素）。 */
export interface SectionDef {
  id: string;
  preview: string;
  fields: Field[];
}

/** `Shown` スナップショットの `ui` から指定パスの設定値を読み取る。 */
const valueAt = (shown: Shown | null, path: Path): unknown => {
  let o: unknown = shown?.ui;
  for (const k of path) o = o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
  return o;
};

/** キー名を画面表示用ラベルに整形する（半角スペースは「Space」等に変換）。 */
const keyLabel = (k: string) => (k === " " ? S.game.space : k);

/** 設定フィールドの表示ラベル文字列を返す（無効項目バッジを含め、設定検索の照合対象にも使用）。 */
const fieldLabelText = (game: GameController, f: Field) => f.label + (game.marks().ignored.get(f.path.join(".")) === true ? S.game.ignored : "");

const MENU_BAR_X: Field = { path: ["menuBar", "x"], label: S.game.menuX, type: "number", unit: "px" };
const MENU_BAR_Y: Field = { path: ["menuBar", "y"], label: S.game.menuY, type: "number", unit: "px" };

/** 現在適用されている UI テーマの表示名を返す。 */
function selectedThemeName(shown: Shown | null): string {
  const current = currentTheme(shown?.ui.system as Record<string, unknown> | undefined);
  const selected = shown?.themes.find((theme) => theme.id === current);
  return selected ? themeName(selected) : S.game.themeCustom;
}

/** 左ペインの大分類グループ定義（グループ見出しと配下セクション ID の並び順）。 */
const GAME_GROUPS: readonly { id: string; sections: readonly string[] }[] = [
  { id: "appearance", sections: ["theme", "message", "text", "name", "glyph", "choice", "title"] },
  { id: "stage", sections: ["atmosphere", "chara", "face", "tones", "chat", "nvl", "ending", "chapter"] },
  { id: "menus", sections: ["system", "menuBar", "save", "help", "splash", "content"] },
  { id: "controls", sections: ["defaults", "input", "rollback", "nextChoice", "keys", "cursor", "tap", "settings"] },
  { id: "advanced", sections: ["uiSounds", "systemVoice", "captions", "languages", "commandDefaults"] },
];

/** 検索照合用に単一セクションのタイトルと配下フィールド名リストを抽出する。 */
function sectionEntry(game: GameController, byId: ReadonlyMap<string, SectionDef>, id: string): { title: string; labels: readonly string[]; text?: string } {
  if (id === "theme") return { title: S.game.themes, labels: [], text: selectedThemeName(game.shown()) + S.game.themeChoose };
  if (id === "menuBar") return { title: S.game.sections.menuBar!, labels: menuBarLabels(game) };
  if (id === "keys") return { title: S.game.sections.keys!, labels: UI_KEY_ACTIONS.map((a) => S.game.keyActions[a]!) };
  if (id === "commandDefaults") return { title: S.game.sections.commandDefaults!, labels: [...game.commandDefaults.state().rows.map((r) => `@${r.command} ${r.param}`), S.game.cdNew] };
  const sec = byId.get(id);
  return { title: S.game.sections[id] ?? id, labels: sec ? sec.fields.map((f) => fieldLabelText(game, f)) : [] };
}

/** 検索照合用に全セクションのタイトルとフィールド名リストを構築する。 */
function sectionTexts(game: GameController, sections: readonly SectionDef[]): { title: string; labels: readonly string[]; text?: string }[] {
  const byId = new Map(sections.map((s) => [s.id, s] as const));
  const listed = new Set(GAME_GROUPS.flatMap((g) => g.sections));
  const extra = sections.filter((s) => !listed.has(s.id)).map((s) => s.id);
  return [...GAME_GROUPS.flatMap((g) => g.sections), ...extra].map((id) => sectionEntry(game, byId, id));
}

const menuBarLabels = (game: GameController) => [S.game.menuPosition, fieldLabelText(game, MENU_BAR_X), fieldLabelText(game, MENU_BAR_Y), S.game.menuTouchButton, S.game.menuButtons];

/** 左ペイン全体（設定検索バーと大分類・セクション別フォーム一覧）。 */
export function GameLeft(props: { sections: readonly SectionDef[]; query: string; setQuery(q: string): void }) {
  const game = useContext(GameContext);
  const searchLabel = studioLanguage() === "en" ? "Search settings" : "設定を検索";
  const q = () => searchKey(props.query);
  const found = () => game.shown() !== null && sectionTexts(game, props.sections).some((s) => matchSection(q(), s));
  return (
    <div class="game-left">
      <div class="game-search-bar">
        <input type="search" class="game-settings-search" placeholder={searchLabel} aria-label={searchLabel} value={props.query} onInput={(e) => props.setQuery(e.currentTarget.value)} />
        <p class="game-search-status" role="status" hidden={!q() || found()}>
          {studioLanguage() === "en" ? "No settings found" : "該当する設定はありません"}
        </p>
      </div>
      <GameForm sections={props.sections} />
    </div>
  );
}

function GameForm(props: { sections: readonly SectionDef[] }) {
  const game = useContext(GameContext);
  const search = useContext(GameSearchContext);
  const q = () => searchKey(search.query());
  const byId = () => new Map(props.sections.map((s) => [s.id, s] as const));
  const listed = new Set(GAME_GROUPS.flatMap((g) => g.sections));
  const extraSections = () => props.sections.filter((s) => !listed.has(s.id));
  const itemView = (id: string) => {
    if (id === "theme") return <ThemeSection />;
    if (id === "menuBar") return <MenuBarSection />;
    if (id === "keys") return <KeysSection />;
    if (id === "commandDefaults") return <CommandDefaultsSection model={game.commandDefaults} />;
    const sec = byId().get(id);
    return sec ? <FieldsSection sec={sec} /> : null;
  };
  return (
    <div class="game-form" ref={(el) => game.form(el)}>
      <Show when={game.shown() !== null} fallback={game.loading() ? <p class="game-empty">{S.game.loading}</p> : null}>
        <For each={GAME_GROUPS}>
          {(group) => (
            <div class="game-group" hidden={!!q() && !group.sections.some((id) => matchSection(q(), sectionEntry(game, byId(), id)))}>
              <div class="game-group-title">{S.game.groups[group.id]!}</div>
              <For each={group.sections}>{(id) => itemView(id)}</For>
            </div>
          )}
        </For>
        <For each={extraSections()}>{(sec) => <FieldsSection sec={sec} />}</For>
        <Show when={game.openScreens}>
          {(open) => (
            <div class="game-screens-link" hidden={!!q()}>
              <button type="button" class="game-screens-btn" onClick={() => open()()}>
                <span class="game-screens-btn-title">{S.game.openScreens}</span>
                <span class="game-screens-btn-note">{S.game.openScreensNote}</span>
              </button>
            </div>
          )}
        </Show>
        <div class="game-reset" hidden={!!q()}>
          <button type="button" class="ghost danger" onClick={() => game.resetAll()}>
            {S.game.reset}
          </button>
        </div>
      </Show>
    </div>
  );
}

/**
 * UI テーマ設定セクション。テーマ選択ダイアログ（`theme.tsx`）でプリセットまたはカスタムテーマを `ui.system` に適用する。
 */
function ThemeSection() {
  const game = useContext(GameContext);
  const name = () => selectedThemeName(game.shown());
  return (
    <GameSection id="theme" title={S.game.themes} labels={[]} text={name() + S.game.themeChoose} flag={game.flagOf("theme")}>
      <div class="game-theme-current">
        <span>{name()}</span>
        <button type="button" onClick={() => game.openThemes()}>
          {S.game.themeChoose}
        </button>
      </div>
    </GameSection>
  );
}

function FieldsSection(props: { sec: SectionDef }) {
  const game = useContext(GameContext);
  const search = useContext(GameSearchContext);
  const q = () => searchKey(search.query());
  const basic = () => props.sec.fields.filter((f) => !f.advanced);
  const advanced = () => props.sec.fields.filter((f) => f.advanced);
  const advOpen = () => !!q() || advanced().some((f) => game.linked().has(f.path.join(".")) || valueAt(game.shown(), f.path) !== undefined);
  return (
    <GameSection
      id={props.sec.id}
      title={S.game.sections[props.sec.id]!}
      labels={props.sec.fields.map((f) => fieldLabelText(game, f))}
      flag={game.flagOf(props.sec.id)}
      onFocusIn={(e) => game.sectionFocused(props.sec.preview as Preview, e.target)}
    >
      <For each={basic()}>{(f) => fieldRow(f)}</For>
      <Show when={advanced().length > 0}>
        <details class="game-advanced" open={advOpen()} hidden={!!q() && !props.sec.fields.some((f) => f.advanced && fieldLabelText(game, f).toLocaleLowerCase().includes(q())) && !S.game.sections[props.sec.id]!.toLocaleLowerCase().includes(q())}>
          <summary>{S.game.advancedFields}</summary>
          <For each={advanced()}>{(f) => fieldRow(f)}</For>
        </details>
      </Show>
    </GameSection>
  );
}

/**
 * 単一設定フィールド行（`.game-field`、`data-field` は `ui` 内のドット連結パス）。`shown` 更新ごとに非制御入力を再構築する。
 * 複数入力を持つ複合フィールドはクリック時に先頭入力へフォーカスが奪われないよう `<label>` ではなく `<div>` で包む。
 */
function fieldRow(f: Field) {
  const game = useContext(GameContext);
  const hidden = useRowHidden();
  const path = f.path.join(".");
  const nested = ["slice", "object", "list", "record", "voices", "shadow", "stroke", "em"].includes(f.type);
  const top = nested && !["slice", "shadow", "stroke", "em"].includes(f.type);
  const off = () => game.marks().ignored.get(path) === true;
  const cls = () => ["game-field", { "is-top": top, "is-linked": game.linked().has(path), "is-ignored": off() }];
  const io = () => ({ value: valueAt(game.shown(), f.path), set: (v: unknown) => game.put(f.path, v), assets: game.shown()?.assets ?? {} });
  const label = (
    <span class="game-label">
      {f.label}
      <Show when={off()}>
        <span class="game-flag" title={S.game.ignoredTitle}>
          {S.game.ignored}
        </span>
      </Show>
    </span>
  );
  return nested ? (
    <div class={cls()} data-field={path} hidden={hidden(fieldLabelText(game, f))}>
      {label}
      <FieldControl f={f} io={io()} />
    </div>
  ) : (
    <label class={cls()} data-field={path} hidden={hidden(fieldLabelText(game, f))}>
      {label}
      <FieldControl f={f} io={io()} />
    </label>
  );
}

/** ゲーム中メニューバー設定セクション（表示位置と配置ボタンの有効化・無効化・並べ替え）。 */
function MenuBarSection() {
  const game = useContext(GameContext);
  return (
    <GameSection
      id="menuBar"
      title={S.game.sections.menuBar!}
      labels={menuBarLabels(game)}
      flag={game.flagOf("menuBar")}
      onFocusIn={(e) => game.sectionFocused("page", e.target)}
    >
      <Show when={game.shown()} keyed>
        {(shown) => menuBarRows(game, shown)}
      </Show>
    </GameSection>
  );
}

function menuBarRows(game: GameController, shown: Shown) {
  const hidden = useRowHidden();
  const ui = shown.ui;
  const items: MenuBarItem[] = [...(ui.menuBar?.items ?? DEFAULT_MENU_BAR_ITEMS)];
  const setItems = (next: MenuBarItem[]) => {
    const same = next.length === DEFAULT_MENU_BAR_ITEMS.length && next.every((x, i) => x === DEFAULT_MENU_BAR_ITEMS[i]);
    game.put(["menuBar", "items"], same ? undefined : next);
    game.render();
  };
  // 現在有効なボタンを設定順に並べ、無効化されているボタンをその後ろに並べる
  const all = [...items, ...MENU_BAR_ITEMS.filter((x) => !items.includes(x))];
  return (
    <>
      <label class="game-field" hidden={hidden(S.game.menuPosition)}>
        <span class="game-label">{S.game.menuPosition}</span>
        <select onChange={(e) => game.put(["menuBar", "position"], e.currentTarget.value === "" ? undefined : e.currentTarget.value)}>
          <option value="">{S.game.unset}</option>
          <For each={MENU_BAR_POSITIONS}>
            {(p) => (
              <option value={p} selected={ui.menuBar?.position === p}>
                {S.game.menuPositions[p]!}
              </option>
            )}
          </For>
        </select>
      </label>
      {fieldRow(MENU_BAR_X)}
      {fieldRow(MENU_BAR_Y)}
      <label class="game-field" hidden={hidden(S.game.menuTouchButton)}>
        <span class="game-label">{S.game.menuTouchButton}</span>
        <input type="checkbox" checked={ui.menuBar?.touchButton !== false} onChange={(e) => game.put(["menuBar", "touchButton"], e.currentTarget.checked ? undefined : false)} />
      </label>
      <div class="game-field is-top" hidden={hidden(S.game.menuButtons)}>
        <span class="game-label">{S.game.menuButtons}</span>
        <div class="game-menu-items">
          <For each={all}>
            {(item) => {
              const on = items.includes(item);
              const i = items.indexOf(item);
              const move = (d: number) => {
                const next = [...items];
                [next[i], next[i + d]] = [next[i + d]!, next[i]!];
                setItems(next);
              };
              return (
                <div class={["game-menu-item", { "is-off": !on }]}>
                  <label class="game-inline">
                    <input type="checkbox" checked={on} aria-label={S.game.menuItems[item] ?? item} onChange={() => setItems(on ? items.filter((x) => x !== item) : [...items, item])} />
                    <span>{S.game.menuItems[item] ?? item}</span>
                  </label>
                  <span class="spacer" />
                  {on ? (
                    <button type="button" class="ghost" title={S.game.moveUp} aria-label={S.game.moveUp} disabled={i === 0} onClick={() => move(-1)}>
                      ↑
                    </button>
                  ) : null}
                  {on ? (
                    <button type="button" class="ghost" title={S.game.moveDown} aria-label={S.game.moveDown} disabled={i === items.length - 1} onClick={() => move(1)}>
                      ↓
                    </button>
                  ) : null}
                </div>
              );
            }}
          </For>
        </div>
      </div>
    </>
  );
}

/** キーボードショートカット割当セクション。 */
function KeysSection() {
  const game = useContext(GameContext);
  return (
    <GameSection id="keys" title={S.game.sections.keys!} labels={UI_KEY_ACTIONS.map((a) => S.game.keyActions[a]!)}>
      <Show when={game.shown()} keyed>
        {(shown) => <For each={UI_KEY_ACTIONS}>{(action) => keyRow(game, shown, action)}</For>}
      </Show>
    </GameSection>
  );
}

function keyRow(game: GameController, shown: Shown, action: UiKeyAction) {
  const hidden = useRowHidden();
  const ui = shown.ui;
  // 既定キーは他アクションへ明示割当されたキーを除外して解決する（ランタイムと同じ解決規則）
  const keys = resolveKeys(ui)[action];
  const custom = ui.keys?.[action] !== undefined;
  const [waiting, setWaiting] = createSignal(false);
  const setKeys = (next: string[] | undefined) => {
    const all = { ...(game.liveUi()?.keys ?? {}) } as Partial<Record<UiKeyAction, string[]>>;
    if (next === undefined) delete all[action];
    else all[action] = next;
    game.put(["keys"], Object.keys(all).length ? all : undefined);
    game.render();
  };
  const listen = () => {
    setWaiting(true);
    const take = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      window.removeEventListener("keydown", take, true);
      setWaiting(false);
      // Esc キーはキー入力待ちのキャンセルとして扱う（「メニュー」の既定割当以外には Esc を登録しない）
      if (e.key === "Escape") return;
      if (!keys.includes(e.key)) setKeys([...keys, e.key]);
    };
    window.addEventListener("keydown", take, true);
  };
  return (
    <div class="game-field" hidden={hidden(S.game.keyActions[action]!)}>
      <span class="game-label">{S.game.keyActions[action]!}</span>
      <span class={["game-keys", { "is-default": !custom }]}>
        <For each={keys}>
          {(k) => (
            <span class="game-key">
              <kbd>{keyLabel(k)}</kbd>
              <button type="button" class="ghost" aria-label={S.game.removeKey(keyLabel(k))} onClick={() => setKeys(keys.filter((x) => x !== k))}>
                <Icon name="close" />
              </button>
            </span>
          )}
        </For>
        <button type="button" class="ghost game-key-add" title={S.game.addKey} aria-label={S.game.addKey} onClick={listen}>
          {waiting() ? S.game.pressKey : "＋"}
        </button>
        {custom ? (
          <button type="button" class="ghost game-key-reset" onClick={() => setKeys(undefined)}>
            {S.game.defaultValue}
          </button>
        ) : null}
      </span>
    </div>
  );
}
