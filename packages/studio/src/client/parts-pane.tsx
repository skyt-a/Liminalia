import { COMMAND_META, type CommandSpec } from "@liminalia/lang";
import type { EditorView } from "@codemirror/view";
import { createSignal } from "solid-js";
import type { StudioFavorite } from "../protocol.ts";
import { openMenu, openSite } from "./menu.tsx";
import { PartCard, type PartCardHandle, type PreviewSample } from "./part-card.tsx";
import { partIcon } from "./part-icons.tsx";
import type { QuickItem } from "./panes/overlays.tsx";
import { fullLabel, kindOf, paletteParts, PaletteSections, rememberPart, SECTIONS, type Part, type PaletteActions } from "./parts-palette.tsx";
import { PanelSplitter } from "./splitter.tsx";
import { S } from "./strings.ts";

export { emptySpeech, proseLine } from "./parts-palette.tsx";

/*
 * シナリオエディタ領域のコンテナ（`.blk`）。左側にパーツパレット（`parts-palette.tsx`）、右側に CodeMirror エディタ（`attachCodeEditor` でマウント）を配置する。
 * パーツは選択操作でカーソル行の直後へ、エディタへのドラッグ＆ドロップでドロップ先の行境界へ挿入される（いずれも単一の Undo トランザクション）。
 * Studio 本体では `app/desk.tsx` がストアのスライスを読むアクセサ群を渡してマウントする。
 */

/** パーツペインが参照するリアクティブ値のアクセサ群。 */
export interface PartsValues {
  specs(): ReadonlyMap<string, CommandSpec>;
  /** パーツ説明カードのライブプレビューに使用するサンプル背景・キャラクター情報。 */
  previewSample(): PreviewSample;
  /** コマンドの提供元マップ（コマンド名 → `"core"` / `"std"` / プラグイン名）。 */
  sources(): Readonly<Record<string, string>>;
  speakers(): readonly string[];
  /** プロジェクトの原文言語（`liminalia.json` の `languages[0]`、未指定時は `"ja"`）。地の文パーツ先頭の全角スペース字下げ有無に使用。 */
  sourceLanguage?(): string;
  /** プロジェクトの原文言語（未指定時は `""`＝日本語扱い）。英語系の場合は台詞パーツをダブルクォート形式で挿入する。 */
  language(): string;
  readOnly(): boolean;
  /** 指定コマンドの公式リファレンス URL を返す（存在しない場合は `null`。説明カードの「詳しく」リンク用）。 */
  docUrl?(name: string): string | null;
  /** パレットに登録されたお気に入りスニペット一覧（`.liminalia/studio.json`）。 */
  favorites(): readonly StudioFavorite[];
}

/** パーツペインから親へ通知する更新・UI 操作コールバック。 */
export interface PartsActions {
  /** タッチ端末向けのパレットクローズ制御（モバイル表示用）。 */
  touch?: { closeParts(): void };
  /** お気に入りスニペット一覧を更新・保存する。 */
  setFavorites(list: StudioFavorite[]): void;
}

/** マウント時に 1 度だけ評価されるスロット定義。 */
export interface PartsSlots {
  /** パレットヘッダー、折りたたみ時の左端レール（`.blk` 末尾）、モバイル用閉じるボタンを生成する（`app/desk.tsx` の `deskSlots` から渡される）。 */
  partsChrome?: () => { head: HTMLElement; rail: HTMLElement; close?: HTMLElement };
}

/** パーツペインが Studio ホスト側に要求するインターフェース一式。 */
export interface PartsHost extends PartsValues, PartsActions, PartsSlots {}

/** 親コンポーネントからパーツペインを直接操作するハンドル（初期化時に `handle` コールバックで渡される）。 */
export interface PartsHandle {
  /** ルートコンテナ要素（`.blk`）。 */
  el: HTMLElement;
  /** CodeMirror の `EditorView` をコンテナへ組み込み、パーツの行境界ドロップ挿入を有効化する。 */
  attachCodeEditor(view: EditorView): void;
  /** クイックパレット（`⌘K` の「パーツを挿入」）用の候補アイテム一覧を生成する。 */
  insertItems(): QuickItem[];
  /** カーソル行の直後にテキスト行を挿入する（プラグインガイドの「シナリオに追加」等で使用）。`cursorOffset` 指定時は挿入先頭からのオフセット位置へカーソルを移動し、挿入行番号（不可時は `null`）を返す。 */
  insertAfterSelection(lines: readonly string[], cursorOffset?: number): number | null;
  /** 指定した行配列をパレットのお気に入りに追加する（ラベルは空行・コメント行を除いた先頭行から生成）。追加できたら `true`。 */
  addFavorite(lines: readonly string[]): boolean;
}

/** `ScriptParts` コンポーネントの props。 */
export interface PartsProps extends PartsHost {
  /** パーツパレットが折りたたみ状態か（`.blk` の `parts-closed` クラス制御用）。 */
  partsClosed?(): boolean;
  /** 初期化時に 1 度だけ操作ハンドルを受け取るコールバック。 */
  handle?(handle: PartsHandle): void;
}

/** パレットからのドラッグ＆ドロップ時に `DataTransfer` へ格納するペイロード。 */
type Payload = { lines: string[]; part: string };

const MIME = "application/x-liminalia-part";

/** パーツパレット幅リサイズ用のスプリッタ設定（`.blk` の `--blk-palette` CSS 変数を更新）。 */
const PALETTE_SPLITTER = { side: "left", variable: () => "--blk-palette", min: 140, max: (w: number) => w - 360, storageKey: (v: string) => `liminalia.studio.width${v}` } as const;

/** シナリオエディタ領域コンテナ（パーツパレット＋CodeMirror エディタ）。 */
export function ScriptParts(props: PartsProps): HTMLElement {
  const host: PartsHost = props;
  const my = {
    drag: null as Payload | null,
    codeEditor: null as EditorView | null,
    codeDropMark: null as HTMLElement | null,
  };
  /** パレット検索欄の入力クエリ文字列。 */
  const [query, setQuery] = createSignal("");
  /** パレットのローカル永続状態（セクション開閉、最近使ったパーツ、お気に入り）の更新を通知するカウンタ Signal。 */
  const [paletteTick, setPaletteTick] = createSignal(0);
  /** コマンド説明ポップオーバーカード（`PartCard`）の操作ハンドル。 */
  let card!: PartCardHandle;
  const searchLabel = S.blocks.paletteSearch;
  const searchEl = (
    <input
      type="search"
      class="blk-search"
      placeholder={searchLabel}
      aria-label={searchLabel}
      onInput={(e) => {
        card.hide();
        setQuery(e.currentTarget.value);
      }}
      // 検索欄で Enter を押すと最上位の一致パーツを挿入し、↓ キーでタイル一覧へフォーカスを移す
      onKeyDown={(e) => {
        if (e.isComposing) return;
        const first = paletteListEl.querySelector<HTMLElement>(".blk-part");
        if (e.key === "Enter" && searchEl.value.trim() !== "" && first) {
          e.preventDefault();
          first.dispatchEvent(new CustomEvent("blk-add"));
        } else if (e.key === "ArrowDown" && first) {
          e.preventDefault();
          first.focus();
        }
      }}
    />
  ) as HTMLInputElement;
  const actions: PaletteActions = {
    parts: () => {
      paletteTick();
      return paletteParts(host.specs(), host.sources(), host.speakers(), host.favorites(), host.language(), host.sourceLanguage?.() ?? "ja");
    },
    query,
    changed: () => paletteChanged(),
    touch: !!host.touch,
    add: (part) => addPart(part),
    touched: () => host.touch?.closeParts(),
    dragStart: (e, part) => {
      card.hide();
      startDrag(e, { lines: part.lines, part: part.id });
    },
    dragEnd: () => endDrag(),
    hover: (el, part) => part.spec && card.hover(el, fullLabel(part), part.spec),
    leave: () => card.leave(),
    menu: (e, part) => partMenu(e, part),
  };
  const paletteListEl = (
    <div class="blk-palette-list" role="group" aria-label={S.blocks.partsLabel} onPointerDown={() => card.hide()} onScroll={() => card.hide()} onKeyDown={(e) => partsKey(e)}>
      <PaletteSections actions={actions} />
    </div>
  ) as HTMLElement;
  const chrome = host.partsChrome?.();
  /** パレット折りたたみ時に表示するレール要素（`.blk` 末尾に配置）。 */
  const partsRail = chrome?.rail ?? null;
  const paletteEl = (<aside class="blk-palette">{chrome ? [chrome.head, searchEl, paletteListEl, ...(chrome.close ? [chrome.close] : [])] : [searchEl, paletteListEl]}</aside>) as HTMLElement;
  /** `.blk` ルート要素の参照（幅調整スプリッタの基準コンテナ）。 */
  let blkHost!: HTMLElement;
  // パレット本体と幅調整スプリッタを配置する（後続で CodeMirror エディタと折りたたみレールが追加される）
  const blkEl = (
    <div class={["blk", { "parts-closed": props.partsClosed?.() === true }]} ref={(el) => (blkHost = el)}>
      {[paletteEl, (<PanelSplitter options={PALETTE_SPLITTER} host={() => blkHost} />) as HTMLElement]}
    </div>
  ) as HTMLElement;
  // コマンド説明ポップオーバー（`PartCard`）は `document.body` 直下にマウントし、同じリアクティブオーナー配下で管理する
  document.body.append((<PartCard sample={() => host.previewSample()} showExample={() => true} docUrl={(name) => host.docUrl?.(name) ?? null} handle={(h) => (card = h)} />) as HTMLElement);
  // 折りたたみレールを `.blk` の末尾に置く（CodeMirror エディタは `attachCodeEditor` でこの直前に挿入される）
  if (partsRail) blkEl.append(partsRail);

  /** CodeMirror エディタをコンテナにマウントし、ドラッグ＆ドロップで行境界に単一トランザクション挿入できるようイベントを登録する。 */
  function attachCodeEditor(view: EditorView): void {
    my.codeEditor = view;
    blkEl.insertBefore(view.dom, partsRail);
    const mark = (<div class="code-drop-mark" hidden />) as HTMLElement;
    my.codeDropMark = mark;
    view.dom.append(mark);
    const target = (e: DragEvent) => {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const first = pos === null ? view.coordsAtPos(0) : null;
      if (first && e.clientY < first.top) return { before: 1, y: first.top };
      const line = pos === null ? view.state.doc.lines : view.state.doc.lineAt(pos).number;
      const rect = view.coordsAtPos(view.state.doc.line(line).from);
      const after = pos === null || (!!rect && e.clientY > (rect.top + rect.bottom) / 2);
      return { before: line + (after ? 1 : 0), y: rect ? (after ? rect.bottom : rect.top) : e.clientY };
    };
    view.dom.addEventListener("dragover", (e) => {
      if (!my.drag || host.readOnly()) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      const at = target(e);
      mark.style.top = `${at.y - view.dom.getBoundingClientRect().top}px`;
      mark.hidden = false;
    }, true);
    view.dom.addEventListener("dragleave", (e) => {
      if (!view.dom.contains(e.relatedTarget as Node | null)) mark.hidden = true;
    });
    view.dom.addEventListener("drop", (e) => {
      if (!my.drag || host.readOnly()) return;
      e.preventDefault();
      e.stopPropagation();
      const before = target(e).before;
      const part = my.drag;
      endDrag();
      remember(part.part);
      insertCode(part.lines, before);
    }, true);
  }

  function insertCode(lines: readonly string[], before: number, cursorOffset?: number): void {
    const view = my.codeEditor;
    if (!view || host.readOnly() || lines.length === 0) return;
    const doc = view.state.doc;
    const text = lines.join("\n");
    const empty = doc.length === 0;
    const end = before > doc.lines;
    const from = end ? doc.length : doc.line(Math.max(1, before)).from;
    const insert = empty ? text : end ? `\n${text}` : `${text}\n`;
    const base = from + (end && !empty ? 1 : 0);
    const offset = cursorOffset !== undefined ? Math.max(0, Math.min(text.length, cursorOffset)) : 0;
    view.dispatch({ changes: { from, insert }, selection: { anchor: base + offset }, userEvent: "input.drop", scrollIntoView: true });
    view.focus();
  }

  /** 現在のカーソル行の次行番号（1 始まり）を返す（エディタ未接続時は `null`）。 */
  function afterCursor(): number | null {
    const view = my.codeEditor;
    return view ? view.state.doc.lineAt(view.state.selection.main.head).number + 1 : null;
  }

  /** パレットの開閉・履歴・お気に入り更新時に説明カードを閉じ、パレット表示を再構築する。 */
  function paletteChanged(): void {
    card.hide();
    setPaletteTick((n) => n + 1);
  }

  /** 挿入したパーツを「最近使った」履歴に記録してパレットを更新する。 */
  function remember(id: string): void {
    rememberPart(id);
    paletteChanged();
  }

  /** 指定パーツをカーソル行の直後に挿入する。 */
  function addPart(part: Part): void {
    if (host.readOnly()) return;
    remember(part.id);
    const at = afterCursor();
    if (at !== null) insertCode(part.lines, at);
  }

  /**
   * クイックパレット（`⌘K` の「パーツを挿入」）の候補一覧を返す（最近使ったパーツ → よく使うパーツ → 各セクションの順）。
   * 選択するとカーソル行の直後に挿入する。
   */
  function insertItems(): QuickItem[] {
    const all = paletteParts(host.specs(), host.sources(), host.speakers(), host.favorites(), host.language(), host.sourceLanguage?.() ?? "ja");
    const order = new Map(SECTIONS.map((x, i) => [x as string, i]));
    const common = all.filter((p) => p.section === "common");
    const rest = all.filter((p) => p.section !== "common").sort((a, b) => (order.get(a.section) ?? 99) - (order.get(b.section) ?? 99));
    const seen = new Set<string>();
    const out: QuickItem[] = [];
    for (const part of [...common, ...rest]) {
      if (seen.has(part.id)) continue;
      seen.add(part.id);
      const kind = part.section === "common" || part.section === "favorite" ? kindOf(part) : part.section;
      const section = S.blocks.sections[part.section === "common" ? kind : part.section] ?? part.section;
      const keywords = [...(COMMAND_META[part.id]?.keywords ?? []), ...(part.spec?.keywords ?? []), ...(part.spec?.keywordsEn ?? []), S.blocks.short[part.id] ?? "", S.blocks.tile[part.id] ?? "", part.id];
      // アイコン要素は `⌘K` パレットの描画時に遅延生成する（リアクティブ購読を作らないためオーナー外で呼ばれても警告にならない）
      const icon = () => {
        const glyph = partIcon(part.id, kind);
        return (<span class="blk-quick-icon">{glyph}</span>) as HTMLElement;
      };
      out.push({ id: `part:${part.id}`, label: fullLabel(part), detail: part.hint, kind: section, words: keywords.join(" "), icon, actionLabel: S.palette.insertAction, preview: { type: "text", title: fullLabel(part), code: part.lines.join("\n") }, run: () => addPart(part) });
    }
    return out;
  }

  /** パレット内のタイル間を矢印キーでフォーカス移動する。 */
  function partsKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (!t.classList.contains("blk-part")) return;
    const parts = [...paletteListEl.querySelectorAll<HTMLElement>(".blk-part")];
    const i = parts.indexOf(t);
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      if (i === 0 && step < 0) searchEl.focus();
      else parts[Math.max(0, Math.min(parts.length - 1, i + step))]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      (e.key === "Home" ? parts[0] : parts.at(-1))?.focus();
    }
  }

  /** パーツタイルのコンテキストメニューを表示する（公式リファレンスリンクおよびお気に入り削除）。 */
  function partMenu(e: MouseEvent, part: Part): void {
    const doc = part.spec ? (host.docUrl?.(part.spec.name) ?? null) : null;
    const favorite = part.section === "favorite";
    if (!favorite && !doc) return;
    e.preventDefault();
    card.hide();
    const index = Number(part.id.slice(4));
    openMenu(e.clientX, e.clientY, [
      ...(doc ? [{ label: S.blocks.card.more, run: () => openSite(doc) }] : []),
      ...(favorite && doc ? [null] : []),
      ...(favorite
        ? [
            {
              label: S.blocks.menu.unfavorite,
              danger: true,
              run: () => {
                host.setFavorites(host.favorites().filter((_, i) => i !== index));
                paletteChanged();
              },
            },
          ]
        : []),
    ]);
  }

  function startDrag(e: DragEvent, payload: Payload): void {
    if (host.readOnly()) {
      e.preventDefault();
      return;
    }
    my.drag = payload;
    e.dataTransfer?.setData(MIME, JSON.stringify(payload));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
    blkEl.classList.add("dragging");
  }

  function endDrag(): void {
    my.drag = null;
    if (my.codeDropMark) my.codeDropMark.hidden = true;
    blkEl.classList.remove("dragging");
  }

  /** 指定行配列をカーソル行の直後に挿入し、挿入先の行番号を返す（読み取り専用やエディタ未接続時は `null`）。 */
  function insertAfterSelection(lines: readonly string[], cursorOffset?: number): number | null {
    if (host.readOnly() || lines.length === 0) return null;
    const at = afterCursor();
    if (at === null || !my.codeEditor) return null;
    insertCode(lines, at, cursorOffset);
    return Math.min(at, my.codeEditor.state.doc.lines);
  }

  function addFavorite(lines: readonly string[]): boolean {
    if (lines.length === 0) return false;
    const label = (lines.find((l) => l.trim() !== "" && !l.trim().startsWith("//")) ?? lines[0]!).trim().slice(0, 24);
    host.setFavorites([...host.favorites(), { label, lines: [...lines] }]);
    paletteChanged();
    return true;
  }

  props.handle?.({ el: blkEl, attachCodeEditor, insertItems, insertAfterSelection, addFavorite });
  return blkEl;
}
