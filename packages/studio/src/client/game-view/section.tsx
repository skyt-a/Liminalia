import { createContext, Show, useContext, type Accessor, type ParentProps } from "solid-js";
import { S } from "../strings.ts";

/** 設定検索クエリと展開中カテゴリを共有するコンテキスト型。 */
export interface GameSearch {
  query: Accessor<string>;
  /** 現在開いているカテゴリ ID（検索クエリが空のときのみ有効、`null` はすべて閉じた状態）。 */
  selected: Accessor<string | null>;
  /** カテゴリ見出しの開閉トグル（開いているカテゴリを再クリックすると閉じ、検索クエリもクリアする）。 */
  toggle(id: string): void;
}

export const GameSearchContext = createContext<GameSearch>();

/** 検索クエリを前後空白除去＋小文字化して正規化する。 */
export const searchKey = (q: string) => q.trim().toLocaleLowerCase();

/** 指定セクションが検索クエリに一致するか判定する（フィールド `labels` がない特殊セクションは本文 `text` で照合）。 */
export function matchSection(q: string, s: { title: string; labels: readonly string[]; text?: string | undefined }): boolean {
  if (!q) return true;
  if (s.title.toLocaleLowerCase().includes(q)) return true;
  if (s.labels.length > 0) return s.labels.some((l) => l.toLocaleLowerCase().includes(q));
  return (s.text ?? "").toLocaleLowerCase().includes(q);
}

/** セクション内の個別フィールド行を検索結果に応じて非表示にするか判定する Context。 */
const RowHidden = createContext<{ hidden(label: string): boolean }>();

/** フィールド行（`.game-field`）が検索非表示判定を取得するフック（セクション見出し自体が一致していれば全行を表示）。 */
export function useRowHidden(): (label: string) => boolean {
  const rows = useContext(RowHidden);
  return (label) => rows.hidden(label);
}

/**
 * ゲーム設定の折りたたみカテゴリ（`.game-section`）。通常は見出しクリックでアコーディオン開閉し、検索入力中は一致カテゴリをすべて自動展開する。
 * `flag` には該当画面を差し替えているプラグイン名のバッジ文字列を受け取る。
 */
export function GameSection(
  props: ParentProps<{
    id: string;
    title: string;
    labels: readonly string[];
    text?: string;
    flag?: string | null;
    onFocusIn?: (e: FocusEvent) => void;
    /** セクション要素の DOM 参照を受け取るコールバック。 */
    sectionRef?: (el: HTMLElement) => void;
  }>,
) {
  const search = useContext(GameSearchContext);
  const q = () => searchKey(search.query());
  const titleHit = () => !!q() && props.title.toLocaleLowerCase().includes(q());
  const open = () => !!q() || search.selected() === props.id;
  const rowHidden = (label: string) => !!q() && !titleHit() && !label.toLocaleLowerCase().includes(q());
  return (
    <section class="game-section" data-section={props.id} hidden={!matchSection(q(), props)} onFocusIn={(e) => props.onFocusIn?.(e)} ref={(el) => props.sectionRef?.(el)}>
      <h3 class="game-heading">
        <button type="button" class="game-category-button" aria-expanded={open() ? "true" : "false"} onClick={() => search.toggle(props.id)}>
          {props.title}
        </button>
        <Show when={props.flag}>{(name) => <span class="game-flag" title={S.game.pluginScreenTitle(name())}>{S.game.pluginScreen(name())}</span>}</Show>
      </h3>
      <div class="game-category-body" hidden={!open()}>
        <RowHidden value={{ hidden: rowHidden }}>{props.children}</RowHidden>
      </div>
    </section>
  );
}
