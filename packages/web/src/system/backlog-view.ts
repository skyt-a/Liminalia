import type { CastEntry } from "@liminalia/lang";
import { applySpeakerText } from "../ui-style.ts";
import { entryName, type LogEntry, type LogPart } from "./backlog.ts";
import { TEXT } from "./strings.ts";
import type { ScreenTemplates, TemplateItem } from "./template.ts";
import { el } from "./ui.ts";

/**
 * バックログ（履歴）画面を HTML テンプレート（標準または `ui.templates.backlog`、`screens/backlog.ts`）から構築する。
 * 話者名と本文（ルビ、装飾、改行を含む）を古い順に並べ、オープン時は末尾（最新ページ）へスクロールする。最下部でさらに下方向へホイール操作すると画面を閉じる。
 * ボイス付きページには再生ボタンを表示し、上部の検索欄で話者・本文の絞り込み検索（ヒット行のみ再描画＋ハイライト状態付与）を行える。
 * 画面スクリプト（`ui/screens/backlog/backlog.js`）があれば実行し、クローズ時に `dispose` する。
 */
export interface BacklogViewOptions {
  /** 話者名の表示色を返すコールバック（`cast.json` の `color`）。 */
  color?(speaker: string): string;
  /** 話者別の台詞テキストスタイルを返すコールバック（`cast.json` の `text`）。 */
  textStyle?(speaker: string): CastEntry["text"];
  /** 指定した履歴位置へジャンプして再開するハンドラを返す（ジャンプ不可の場合は `null`）。 */
  jump?(entry: LogEntry, index: number): (() => void) | null;
  /** インライン画像（`{img ...}`）のアセット URL を解決するコールバック（未指定時は画像を非表示）。 */
  image?(path: string): string;
}

export function createBacklogView(templates: ScreenTemplates, entries: readonly LogEntry[], close: () => void, play?: (entry: LogEntry) => void, o: BacklogViewOptions = {}): { el: HTMLElement; dispose(): void } {
  const T = TEXT.backlog;
  const plain = (e: LogEntry) => e.parts.map((p) => ("br" in p ? "\n" : p.text)).join("");
  /** 絞り込み検索用の正規化テキスト配列（話者名とプレーン本文を小文字化して結合）。 */
  const haystack = entries.map((e) => `${e.choice ? "" : (entryName(e) ?? "")}\u0000${plain(e)}`.toLowerCase());
  /** 現在一覧に表示している履歴エントリの元インデックス配列。 */
  let shown = entries.map((_, i) => i);
  let query = "";

  const row = (index: number): TemplateItem => {
    const e = entries[index]!;
    const jump = o.jump?.(e, index) ?? null;
    return {
      // 選択済み選択肢のエントリは話者欄に「選択肢」ラベルを表示する
      fields: { name: e.choice ? T.choice : (entryName(e) ?? T.narration), text: plain(e), "voice-label": T.playVoice, "jump-title": T.jumpTitle },
      roles: { voice: e.voice && play ? () => play(e) : null, jump },
      state: { choice: !!e.choice, narration: !e.choice && !e.speaker, hit: query !== "" },
    };
  };
  const rows = (): TemplateItem[] => (entries.length === 0 ? [{ part: "empty" }] : shown.map(row));

  const view = templates.screen("backlog", {
    fields: { "search-label": T.search, count: "" },
    roles: { close },
    lists: { entries: rows() },
  });
  const root = view.el;
  const list = root.querySelector<HTMLElement>("[data-list=entries]") ?? view.items("entries")[0]?.parentElement ?? root;

  /** 各行の本文リッチテキスト（ルビ・装飾・画像）、話者色、キャラクター別文字スタイル、互換用 CSS クラスを適用する。 */
  function decorate(): void {
    if (entries.length === 0) return;
    view.items("entries").forEach((r, i) => {
      const e = entries[shown[i]!]!;
      const text = r.querySelector<HTMLElement>("[data-field=text]");
      if (text) {
        // キャラクター別の台詞スタイルを適用する（本文内のインライン装飾がある場合はそちらが優先される）
        if (e.speaker && o.textStyle && !e.choice) applySpeakerText(text, o.textStyle(e.speaker));
        text.replaceChildren(...e.parts.map((p) => renderPart(p, o.image)));
      }
      // 話者名にはキャラクター色を適用し、選択肢エントリにはアクセント表示用クラスを付与する
      const name = r.querySelector<HTMLElement>("[data-field=name]");
      if (name && e.speaker && o.color && !e.choice) name.style.color = o.color(e.speaker);
      if (e.choice) r.classList.add("lm-log-choice");
      else if (!e.speaker) r.classList.add("lm-narration");
      if (query !== "") r.classList.add("is-hit");
    });
  }
  decorate();

  // 話者名・本文の部分一致で履歴を絞り込む
  const search = root.querySelector<HTMLInputElement>("input[data-input=search]");
  search?.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    shown = entries.map((_, i) => i).filter((i) => query === "" || haystack[i]!.includes(query));
    view.list("entries", rows());
    decorate();
    view.update({ count: query === "" ? "" : T.hits(shown.length) });
    list.scrollTop = list.scrollHeight;
  });
  search?.addEventListener("keydown", (e) => {
    // 検索語入力中の Esc キーはまず検索欄のクリアのみ行い、画面自体は閉じない（2 回目の Esc で閉じる）
    if (e.key === "Escape" && search.value !== "") {
      e.stopPropagation();
      search.value = "";
      search.dispatchEvent(new Event("input"));
    }
  });

  const openedAt = performance.now();
  list.addEventListener("wheel", (e) => {
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
    // オープン操作時のホイール慣性で即座に閉じてしまわないよう、開いてから 400ms 以内は無視する
    if (e.deltaY > 0 && atBottom && performance.now() - openedAt > 400) close();
  });
  const first = view.autofocus;
  requestAnimationFrame(() => {
    list.scrollTop = list.scrollHeight;
    first?.focus({ preventScroll: true });
  });
  return { el: root, dispose: view.dispose };
}

function renderPart(p: LogPart, image?: (path: string) => string): Node {
  if ("br" in p) return el("br");
  let node: HTMLElement;
  if (p.image !== undefined) {
    if (!image) return document.createTextNode("");
    const img = el("img", "lm-inline-image") as HTMLImageElement;
    img.src = image(p.image);
    img.alt = "";
    if (p.imageHeight) img.style.height = `${p.imageHeight}px`;
    return img;
  }
  if (p.ruby !== undefined) {
    node = el("ruby", "", p.text, el("rt", "", p.ruby));
  } else {
    node = el("span", "", p.text);
  }
  if (p.bold) node.style.fontWeight = "bold";
  if (p.italic) node.style.fontStyle = "italic";
  if (p.color) node.style.color = p.color;
  if (p.emphasis) node.classList.add("lm-emphasis");
  return node;
}
