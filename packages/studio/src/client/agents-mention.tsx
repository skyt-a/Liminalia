import { createMemo, createSignal, For, Show } from "solid-js";
import { placeKey, type Draft } from "./agents-draft.ts";
import { closeOnOutside } from "./agents-popup.ts";
import { rangeText, type AgentsSource, type MentionItem } from "./agents-shared.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * AI 入力欄の `@` メンション対象追加機能。キャラクター、アセット、シーン、変数を名前検索して指定できる。
 * 通常の入力欄（agents-composer.tsx）とインライン AI 入力ウィジェット（agents-inline-ask.tsx）で同一コンポーネントを共用する。
 * - タグ行の「@ 対象を追加」チップから開いた場合: シーン・キャラクター・アセットは固定ターゲット（実線タグ）に追加し、変数はプロンプト本文へ変数名を挿入する
 *   （現在のエディタ／画面選択を固定ターゲットに追加する項目も先頭に表示）。
 * - プロンプト本文中で `@` を入力して開いた場合: 選択した項目の識別名を `@` の入力位置に挿入する。
 */

export interface Mentions {
  open(): boolean;
  /** タグ行の「@ 対象を追加」ボタンから候補ポップアップを開閉する。 */
  toggle(): void;
  close(): void;
  /** テキストエリア入力時のフック（行頭または空白直後の `@` を検出してポップアップを開き、後続文字列で絞り込む）。 */
  typed(el: HTMLTextAreaElement): void;
  query(): string;
  setQuery(q: string): void;
  /** プロンプト本文中の `@` 入力で開いたモードか（タグ行のボタンから開いた場合は false）。 */
  inline(): boolean;
  /** メンション候補リストの取得が完了しているか。 */
  loaded(): boolean;
  /** 対象スコープを変更しない固定モードか（true の場合は「現在の選択」行を出さず常にテキスト挿入として扱う）。 */
  fixed: boolean;
  groups(): { group: MentionItem["group"]; items: MentionItem[] }[];
  pick(item: MentionItem): void;
}

const GROUPS = ["character", "asset", "scene", "variable"] as const;

/** `@` メンション制御状態を生成する。root は外側クリック判定用のコンテナ要素、prompt は入力テキストエリア要素。 */
export function createMentions(opts: { draft(): Draft; src(): AgentsSource; root(): HTMLElement | undefined; prompt(): HTMLTextAreaElement | undefined; /** 対象スコープを変更しない固定モード（インライン入力用。シーン等もピン追加ではなく本文への名前挿入にする）。 */ fixed?: boolean }): Mentions {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** 本文中で入力された `@` の文字インデックス（タグ行のボタンから開いた場合は -1）。 */
  const [at, setAt] = createSignal(-1);
  const [items, setItems] = createSignal<MentionItem[] | null>(null);
  closeOnOutside(opts.root, open, () => setOpen(false));
  const load = () => {
    if (items() === null) void opts.src().mentions().then(setItems, () => setItems([]));
  };
  const openAt = (pos: number, q: string) => {
    load();
    setAt(pos);
    setQuery(q);
    setOpen(true);
  };
  const groups = createMemo(() => {
    const q = query().trim().toLowerCase();
    const all = (items() ?? []).filter((i) => !q || i.label.toLowerCase().includes(q) || i.insert.toLowerCase().includes(q));
    return GROUPS.map((group) => ({ group, items: all.filter((i) => i.group === group).slice(0, q ? 30 : 6) })).filter((g) => g.items.length > 0);
  });
  /** 選択された項目のテキストをプロンプト本文の `@` 位置（または現在のカーソル位置）に挿入する。 */
  const insert = (item: MentionItem) => {
    const d = opts.draft();
    const el = opts.prompt();
    const text = el?.value ?? d.prompt();
    const caret = el?.selectionStart ?? text.length;
    const start = at() >= 0 ? at() : caret;
    const spaceBefore = start > 0 && !/[\s　（(「]/.test(text[start - 1] ?? "");
    const token = `${spaceBefore ? " " : ""}${item.insert} `;
    const next = text.slice(0, start) + token + text.slice(caret);
    // テキスト置換とカーソル位置更新を同一フレーム内で同期実行する（次フレームまで遅延させると後続のキー入力や選択操作と競合するため）
    if (el) {
      el.setRangeText(token, start, caret, "end");
      el.focus();
    }
    d.setPrompt(next);
  };
  return {
    open,
    toggle: () => (open() ? setOpen(false) : openAt(-1, "")),
    close: () => setOpen(false),
    typed: (el) => {
      const caret = el.selectionStart ?? el.value.length;
      const m = /(^|[\s　])@([^\s　@]*)$/.exec(el.value.slice(0, caret));
      if (m) openAt(caret - m[2]!.length - 1, m[2]!);
      else if (at() >= 0) setOpen(false);
    },
    query,
    setQuery,
    inline: () => at() >= 0,
    loaded: () => items() !== null,
    fixed: !!opts.fixed,
    groups,
    pick: (item) => {
      // タグ行ボタンから開いた場合のシーン・キャラクター・アセット選択は固定ピンに追加し、変数やインラインモード時は本文に名前を挿入する
      if (at() < 0 && item.scene && !opts.fixed) opts.draft().pin(item.scene);
      else if (at() < 0 && item.thing && !opts.fixed) opts.draft().pinThing(item.thing);
      else insert(item);
      setOpen(false);
    },
  };
}

/** タグ行に配置する「@ 対象を追加」トリガーチップ。 */
export function MentionChip(props: { m: Mentions }) {
  return (
    <button type="button" class="agents-chip dash agents-mention-chip" title={S.agents.pane.mention.title} aria-label={S.agents.pane.mention.title} aria-haspopup="listbox" aria-expanded={props.m.open() && !props.m.inline() ? "true" : "false"} onClick={() => props.m.toggle()}>
      <span aria-hidden="true">@</span>
      <span class="agents-mention-chip-text">{S.agents.pane.mention.chip}</span>
    </button>
  );
}

/** 入力欄の上下にフローティング表示する `@` メンション候補リストポップアップ。 */
export function MentionPop(props: { m: Mentions; draft: Draft; src: AgentsSource }) {
  const m = () => props.m;
  /**
   * 「現在の選択」候補項目（動的追従の破線タグが非表示の間のみ表示。既に他の固定ピンがある場合はクリックでピン追加し、
   * 固定ピンがなく動的追従をオフにしていた場合は動的追従を再有効化する）。
   */
  const here = createMemo(() => {
    if (!m().open() || m().inline() || m().fixed) return null;
    const d = props.draft;
    if (d.live() || d.liveThing()) return null;
    const now = d.here();
    const pinned = new Set(d.pins().map((p) => p.key));
    if (now.thing) return pinned.has(now.thing.key) ? null : { thing: now.thing };
    return now.place && !pinned.has(placeKey(now.place)) ? { place: now.place } : null;
  });
  const addHere = () => {
    const h = here();
    const d = props.draft;
    if (!h) return;
    // 固定ピンがまだ 0 件の場合は動的ターゲット追従を再有効化する（アセット等の場合はピンに追加）
    if (d.pins().length === 0) {
      if (h.place) d.setLiveOff(false);
      else d.pinThing(h.thing!);
    } else if (h.place) d.pin(h.place);
    else d.pinThing(h.thing!);
  };
  return (
    <Show when={m().open()}>
      <div class="agents-pop agents-mention-pop" role="listbox" aria-label={S.agents.pane.mention.list}>
        <Show when={!m().inline()}>
          <div class="agents-search-box">
            <Icon name="search" />
            <input type="search" class="agents-list-search" placeholder={S.agents.pane.mention.search} aria-label={S.agents.pane.mention.search} value={m().query()} onInput={(e) => m().setQuery(e.currentTarget.value)} />
          </div>
          <Show when={here()}>
            {(h) => (
              <>
                <p class="agents-pop-group">{S.agents.pane.mention.here}</p>
                <button
                  type="button"
                  class="agents-pop-item"
                  role="option"
                  aria-selected="false"
                  data-mention="here"
                  onClick={() => {
                    addHere();
                    m().close();
                  }}
                >
                  <span class="agents-mention-mark">
                    <Icon name={h().place ? "lines" : "pick"} />
                  </span>
                  <span title={h().place ? rangeText(h().place!) : h().thing!.label}>{h().place ? rangeText(h().place!) : h().thing!.kind === "asset" ? middleTruncated(h().thing!.label) : h().thing!.label}</span>
                </button>
              </>
            )}
          </Show>
        </Show>
        <For each={m().groups()} keyed={(g) => g.group} fallback={<p class="agents-note agents-pop-note">{m().loaded() ? S.agents.pane.mention.none : "…"}</p>}>
          {(g) => (
            <>
              <p class="agents-pop-group">{S.agents.pane.mention.groups[g().group]}</p>
              <For each={g().items}>
                {(item) => (
                  <button type="button" class="agents-pop-item" role="option" aria-selected="false" data-mention={item.insert} onClick={() => m().pick(item)}>
                    <Show when={item.thumb} fallback={<span class={["agents-mention-mark", `is-${item.group}`]}>{item.group === "character" ? item.label.slice(0, 1) : item.group === "scene" ? "#" : item.group === "variable" ? "$" : <Icon name="note" />}</span>}>
                      <img class="agents-thumb" src={item.thumb} alt="" loading="lazy" />
                    </Show>
                    <span class={item.group === "asset" || item.group === "variable" || item.group === "scene" ? "mono" : ""} title={item.group === "asset" ? item.label : undefined}>{item.group === "asset" ? middleTruncated(item.label, g().items.map((x) => x.label)) : item.label}</span>
                    <span class="agents-pop-count">{item.note}</span>
                  </button>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </Show>
  );
}
