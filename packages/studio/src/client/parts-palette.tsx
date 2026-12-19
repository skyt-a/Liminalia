import { COMMAND_GROUPS, COMMAND_META, commandCategory, type CommandSpec } from "@liminalia/lang";
import { createMemo, For, Show } from "solid-js";
import type { StudioFavorite } from "../protocol.ts";
import { isMenuKey, moreButton, openMenuOf } from "./menu.tsx";
import { partIcon } from "./part-icons.tsx";
import { S, specSummaryHead } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/** パーツパレットで折りたたまれているセクション一覧の `localStorage` キー。 */
const CLOSED_KEY = "liminalia.studio.paletteClosed";
/** パーツパレットで展開されている「詳しいコマンド」セクション一覧の `localStorage` キー。 */
const ADVANCED_KEY = "liminalia.studio.paletteAdvanced";
/** 最近挿入したパーツ履歴の `localStorage` キー（新しい順、コマンド名またはパーツ ID）。 */
const RECENT_KEY = "liminalia.studio.recentParts";
/** 「よく使う」セクションに表示する最近使ったパーツの最大件数。 */
const RECENT_MAX = 6;

function loadList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    // 未保存または `localStorage` 読み取り不可の環境では空配列を返す
    return [];
  }
}

function saveList(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // `localStorage` 書き込み不可の環境では現在のセッション限りの動作とする
  }
}

/** 挿入したパーツを履歴に記録する（お気に入りはインデックスが変わるため記録対象外）。 */
export function rememberPart(id: string): void {
  if (id.startsWith("fav:")) return;
  saveList(RECENT_KEY, [id, ...loadList(RECENT_KEY).filter((x) => x !== id)].slice(0, RECENT_MAX));
}

/** パレットに並べるシナリオ挿入用パーツ 1 件の定義。 */
export interface Part {
  id: string;
  section: string;
  /** カスタムコマンド（プラグイン提供コマンド）のプレフィックス別サブグループ名。 */
  sub: string | null;
  label: string;
  /** 2 行目の補助表示文字列（`@コマンド名` または行数など）。 */
  hint: string;
  lines: string[];
  edit: "line" | "inspect";
  /** コマンド系パーツの場合のコマンド仕様（ホバー説明カードおよび検索キーワード照合に使用）。 */
  spec?: CommandSpec;
  /** セクション内のサブグループ識別子（未指定時は末尾の「そのほか」に配置）。 */
  group?: string;
  /** 上級者向けコマンドか（`true` の場合は「詳しいコマンド」折りたたみ内に格納）。 */
  advanced?: boolean;
}

/** パーツパレットのセクション表示順。 */
export const SECTIONS = ["favorite", "common", "text", "flow", "screen", "sprite", "sound", "motion", "system", "work"] as const;
/** 初回起動時にデフォルトで開いておくセクション集合。 */
const OPEN_BY_DEFAULT = new Set(["favorite", "common", "text", "flow"]);
/** 「よく使う」セクションに常設する基本パーツ ID 一覧。 */
const COMMON = ["say", "prose", "bg", "scene-change", "chara", "chara-hide", "bgm", "se", "mask", "mask-off", "wait"];

const FLOW = new Set(["if", "elif", "else", "while", "for", "with", "content", "end", "choice", "define", "function", "script", "set", "let", "jump", "call", "return", "use"]);

/** 検索照合用に文字列を正規化する（小文字化し、カタカナをひらがなへ統一）。 */
export const fold = (text: string) => text.toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * 検索クエリに対するパーツの一致スコアを算出する（`0` は不一致）。
 * 表示名・ID の前方／部分一致を最優先し、目的別キーワード、概要・パラメータ説明・使用例の順にスコアを付ける。
 */
function matchScore(part: Part, q: string): number {
  // タイル用の短縮ラベル（`blocks.short` / `blocks.tile`）も検索対象に含める
  const name = fold(`${part.label} ${S.blocks.short[part.id] ?? ""} ${S.blocks.tile[part.id] ?? ""} ${part.hint} ${part.id}`);
  if (name.startsWith(q) || fold(part.id).startsWith(q)) return 5;
  if (name.includes(q)) return 4;
  const spec = part.spec;
  // 日本語・英語双方の検索キーワードを照合する
  const keywords = [...(COMMAND_META[part.id]?.keywords ?? []), ...(spec?.keywords ?? []), ...(spec?.keywordsEn ?? [])].map(fold);
  if (keywords.some((k) => k.startsWith(q))) return 3;
  if (keywords.some((k) => k.includes(q))) return 2;
  if (!spec) return 0;
  const docs = fold([spec.summary, spec.summaryEn ?? "", spec.example, spec.exampleEn ?? "", ...Object.values(spec.params).flatMap((p) => [p.doc ?? "", p.docEn ?? ""])].join(" "));
  return docs.includes(q) ? 1 : 0;
}

/** 原文言語が英語系（`"en"`, `"en-US"` 等）か判定する（`liminalia.json` の `languages[0]`）。 */
export function isEnglish(language: string): boolean {
  return /^en(?:-|$)/i.test(language);
}

/** 挿入する空の台詞行を生成する（英語プロジェクトは `話者 ""`、その他は `話者「」`）。 */
export function emptySpeech(speaker: string, language: string): string {
  return isEnglish(language) ? `${speaker} ""` : `${speaker}「」`;
}

/** 地の文パーツの挿入行を返す（日本語プロジェクトは全角スペース 1 字下げ、他言語は空行）。 */
export const proseLine = (sourceLanguage: string): string => (sourceLanguage === "ja" ? "　" : "");

export function paletteParts(specs: ReadonlyMap<string, CommandSpec>, sources: Readonly<Record<string, string>>, speakers: readonly string[], favorites: readonly StudioFavorite[], language: string, sourceLanguage = "ja"): Part[] {
  const b = S.blocks;
  const t = b.templates;
  const parts: Part[] = [
    { id: "say", section: "text", sub: null, label: b.say, hint: isEnglish(language) ? `${t.speaker} "…"` : t.sayHint, lines: [emptySpeech(speakers[0] ?? t.speaker, language)], edit: "line", group: "text" },
    { id: "prose", section: "text", sub: null, label: b.prose, hint: "", lines: [proseLine(sourceLanguage)], edit: "line", group: "text" },
    { id: "label", section: "flow", sub: null, label: b.label, hint: t.labelHint, lines: [t.label], edit: "line", group: "scene" },
    { id: "choice", section: "flow", sub: null, label: b.choice, hint: "@choice", lines: ["@choice", t.option, "@end"], edit: "line", group: "branch" },
    { id: "if", section: "flow", sub: null, label: b.ifBlock, hint: "@if", lines: [t.ifLine, "@end"], edit: "line", group: "branch" },
    { id: "elif", section: "flow", sub: null, label: b.elif, hint: "@elif", lines: [t.elifLine], edit: "line", group: "branch", advanced: true },
    { id: "else", section: "flow", sub: null, label: b.elseBlock, hint: "@else", lines: ["@else"], edit: "line", group: "branch" },
    { id: "while", section: "flow", sub: null, label: b.whileBlock, hint: "@while", lines: [t.whileLine, "@end"], edit: "line", group: "branch", advanced: true },
    { id: "jump", section: "flow", sub: null, label: b.jump, hint: "@jump", lines: ["@jump #"], edit: "line", group: "scene" },
    { id: "call", section: "flow", sub: null, label: b.call, hint: "@call", lines: ["@call #"], edit: "line", group: "scene" },
    { id: "return", section: "flow", sub: null, label: b.ret, hint: "@return", lines: ["@return"], edit: "line", group: "scene" },
    { id: "set", section: "flow", sub: null, label: b.set, hint: "@set", lines: [t.setLine], edit: "line", group: "data" },
    { id: "define", section: "flow", sub: null, label: b.define, hint: "@define", lines: [t.defineLine, "@end"], edit: "line", group: "data" },
    { id: "use", section: "flow", sub: null, label: b.use, hint: "@use", lines: [t.useLine], edit: "line", group: "data", advanced: true },
  ];
  const work: CommandSpec[] = [];
  for (const spec of specs.values()) {
    if (FLOW.has(spec.name)) continue;
    const source = sources[spec.name] ?? "core";
    if (source !== "core" && source !== "std") {
      // プラグイン提供コマンドは `category` 指定があれば対応セクションへ、なければカスタムコマンド（`work`）セクションへ分類する
      const own = commandCategory(spec.name, spec.category);
      if (own) parts.push({ id: spec.name, section: own, sub: null, label: specSummaryHead(spec) || spec.name, hint: `@${spec.name}`, lines: [`@${spec.name}`], edit: "inspect", spec });
      else work.push(spec);
      continue;
    }
    const section = commandCategory(spec.name) ?? "system";
    const name = b.names[spec.name];
    const meta = COMMAND_META[spec.name];
    parts.push({
      id: spec.name,
      section,
      sub: null,
      label: name ?? specSummaryHead(spec),
      hint: `@${spec.name}`,
      lines: [`@${spec.name}`],
      edit: "inspect",
      spec,
      ...(meta?.group ? { group: meta.group } : {}),
      ...(meta?.advanced || !meta ? { advanced: true } : {}),
    });
  }
  // カスタムコマンド: ハイフン前のプレフィックス（`fx-`, `ui-` 等）が 2 件以上共通する場合はサブグループ化する
  const head = (n: string) => (n.includes("-") ? n.slice(0, n.indexOf("-")) : n);
  const count = new Map<string, number>();
  for (const spec of work) count.set(head(spec.name), (count.get(head(spec.name)) ?? 0) + 1);
  for (const spec of work.sort((x, y) => x.name.localeCompare(y.name))) {
    const sub = (count.get(head(spec.name)) ?? 0) >= 2 ? head(spec.name) : null;
    parts.push({ id: spec.name, section: "work", sub, label: specSummaryHead(spec) || spec.name, hint: `@${spec.name}`, lines: [`@${spec.name}`], edit: "inspect", spec });
  }
  // お気に入り登録された複数行スニペットパーツ
  favorites.forEach((f, i) => parts.push({ id: `fav:${i}`, section: "favorite", sub: null, label: f.label, hint: f.lines.length > 1 ? S.blocks.lines(f.lines.length) : "", lines: f.lines, edit: "line" }));
  // 「よく使う」セクション（最近挿入したパーツを先頭に、常設の基本パーツをその後に複製配置する）
  const recent = loadList(RECENT_KEY).filter((id) => parts.some((x) => x.id === id));
  for (const id of recent) {
    const part = parts.find((x) => x.id === id)!;
    parts.push({ ...part, section: "common", sub: null, group: "recent", advanced: false });
  }
  for (const id of COMMON) {
    const part = parts.find((x) => x.id === id);
    if (part && !recent.includes(id)) parts.push({ ...part, section: "common", sub: null, label: b.short[id] ?? part.label, group: "usual", advanced: false });
  }
  return parts;
}

/**
 * セクション内のパーツをサブグループごとにまとめる（コマンド定義順、カスタムコマンドはプレフィックス順、
 * サブグループ未指定のパーツは末尾に見出しなしで配置）。
 */
function groupsOf(section: string, parts: Part[]): [string | null, Part[]][] {
  const order = section === "common" ? ["recent", "usual"] : section === "flow" ? ["scene", "branch", "data", "end"] : ((COMMAND_GROUPS as Record<string, readonly string[]>)[section] ?? []);
  const key = (p: Part) => (section === "work" ? p.sub : (p.group ?? null));
  const out: [string | null, Part[]][] = [];
  for (const g of order) {
    const inGroup = parts.filter((p) => key(p) === g);
    if (inGroup.length > 0) out.push([g, inGroup]);
  }
  const subs = section === "work" ? [...new Set(parts.map(key).filter((k): k is string => k !== null))] : [];
  for (const g of subs) out.push([`${g}-`, parts.filter((p) => key(p) === g)]);
  const rest = parts.filter((p) => {
    const k = key(p);
    return k === null || (!order.includes(k) && !subs.includes(k));
  });
  if (rest.length > 0) out.push([out.length > 0 && section !== "text" && section !== "favorite" ? "other" : null, rest]);
  return out;
}

/** 「よく使う」や「お気に入り」に表示するパーツの種別カラー分類（元セクション名）を返す。 */
export function kindOf(part: Part): string {
  if (part.id === "say" || part.id === "prose") return "text";
  const c = commandCategory(part.id);
  return c === "sprite" || c === "sound" ? c : "screen";
}

/** 短縮表示タイルのツールチップ等に出す正式ラベル名を返す。 */
export function fullLabel(part: Part): string {
  return S.blocks.names[part.id] ?? part.label;
}

function closedSections(): Set<string> {
  try {
    const v = localStorage.getItem(CLOSED_KEY);
    if (v) return new Set(JSON.parse(v) as string[]);
  } catch {
    // `localStorage` を参照できない環境ではデフォルトの開閉状態を使用する
  }
  return new Set(SECTIONS.filter((x) => !OPEN_BY_DEFAULT.has(x)));
}

/** セクションの開閉状態をトグルして保存する。 */
export function toggleSection(id: string): void {
  const closed = closedSections();
  if (closed.has(id)) closed.delete(id);
  else closed.add(id);
  try {
    localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed]));
  } catch {
    // `localStorage` 書き込み不可の環境では無視する
  }
}

/** セクション内の「詳しいコマンド」折りたたみの開閉状態をトグルする。 */
function toggleAdvanced(id: string): void {
  const next = new Set(loadList(ADVANCED_KEY));
  if (next.has(id)) next.delete(id);
  else next.add(id);
  saveList(ADVANCED_KEY, [...next]);
}

/** パレット 1 セクション分の描画モデル（見出し、サブグループ一覧、上級コマンド一覧）。 */
interface SectionView {
  id: string;
  count: number;
  open: boolean;
  groups: [string | null, Part[]][];
  advanced: Part[];
  advancedOpen: boolean;
}

type PaletteView = { kind: "sections"; sections: SectionView[] } | { kind: "results"; hits: Part[] };

/** パレットの表示モデルを構築する。検索クエリ入力時はスコア順フラット一覧（複製セクション除外・上級コマンド含む）、未入力時はセクション別階層を返す。 */
function paletteView(all: Part[], query: string): PaletteView {
  const q = fold(query.trim());
  if (q) {
    const hits = all
      .filter((x) => x.section !== "common" && x.section !== "favorite")
      .map((part, i) => ({ part, score: matchScore(part, q), i }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map((x) => x.part);
    return { kind: "results", hits };
  }
  const closed = closedSections();
  const advancedOpen = new Set(loadList(ADVANCED_KEY));
  const sections: SectionView[] = [];
  for (const id of SECTIONS) {
    const inSection = all.filter((x) => x.section === id);
    if (inSection.length === 0) continue;
    sections.push({
      id,
      count: inSection.length,
      open: !closed.has(id),
      groups: groupsOf(
        id,
        inSection.filter((x) => !x.advanced),
      ),
      advanced: inSection.filter((x) => x.advanced),
      advancedOpen: advancedOpen.has(id),
    });
  }
  return { kind: "sections", sections };
}

/** パレット各タイルから呼び出す親ペイン（`parts-pane.tsx`）側のアクション群。 */
export interface PaletteActions {
  /** 現在のパーツ一覧を取得するリアクティブアクセサ（コマンド仕様・話者・お気に入りから生成）。 */
  parts(): Part[];
  /** 現在の検索クエリ文字列を返すリアクティブアクセサ。 */
  query(): string;
  /** セクションや「詳しいコマンド」の開閉変更を通知してパレットを再描画させる。 */
  changed(): void;
  /** タッチ操作モードか（`true` の場合はドラッグ無効・シングルタップで即時挿入）。 */
  touch: boolean;
  /** 現在のカーソル行の直後にパーツを挿入する。 */
  add(part: Part): void;
  /** タッチ操作でパーツを挿入した直後のコールバック（モバイルでパレットドロワーを閉じる）。 */
  touched(): void;
  dragStart(e: DragEvent, part: Part): void;
  dragEnd(): void;
  /** コマンドパーツへのホバー開始・終了通知（説明ポップオーバーカードの表示制御）。 */
  hover(el: HTMLElement, part: Part): void;
  leave(): void;
  /** コンテキストメニュー表示（リファレンスを開く、お気に入りから削除。対象項目がなければ何もしない）。 */
  menu(e: MouseEvent, part: Part): void;
}

/**
 * パーツパレット本体。通常時は開閉状態を記憶するアコーディオンセクション表示、検索時は一致スコア順のフラット一覧を表示する。
 * `actions.parts()` と `actions.query()` を購読する Memo からリアクティブに再構築する。
 */
export function PaletteSections(props: { actions: PaletteActions }) {
  const view = createMemo(() => paletteView(props.actions.parts(), props.actions.query()));
  const sections = () => {
    const v = view();
    return v?.kind === "sections" ? v.sections : null;
  };
  const hits = () => {
    const v = view();
    return v?.kind === "results" ? v.hits : null;
  };
  return (
    <Show when={hits()} fallback={<For each={sections() ?? []}>{(sec) => sectionView(sec, props.actions)}</For>}>
      {(list) => (
        <section class="blk-sec blk-sec-results">
          <div class="blk-sec-head is-static">
            <span class="blk-sec-title">{S.blocks.results}</span>
            <span class="blk-sec-count">{String(list().length)}</span>
          </div>
          <Show when={list().length > 0} fallback={<p class="blk-sec-empty">{S.blocks.noResults}</p>}>
            <div class="blk-sec-body">{tiles(list(), props.actions)}</div>
          </Show>
        </section>
      )}
    </Show>
  );
}

/**
 * 単一セクション要素を構築する。開閉操作時はパレット側が再構築されるためプレーンな DOM 生成関数とし、
 * 子要素を単一配列で渡して余計なマーカーノードを作らないようにしている。
 */
function sectionView(sec: SectionView, actions: PaletteActions): HTMLElement {
  const title = S.blocks.sections[sec.id] ?? sec.id;
  const count = String(sec.count);
  const head = (
    <button
      type="button"
      class="blk-sec-head"
      aria-expanded={sec.open ? "true" : "false"}
      onClick={() => {
        // 検索結果表示中はセクション開閉を行わない
        if (actions.query().trim()) return;
        toggleSection(sec.id);
        actions.changed();
      }}
    >
      <Icon name="chevron" />
      <span class="blk-sec-title">{title}</span>
      <span class="blk-sec-count">{count}</span>
    </button>
  ) as HTMLElement;
  const body: HTMLElement[] = [];
  for (const [group, parts] of sec.groups) {
    if (group) {
      const label = S.blocks.groups[group] ?? group;
      body.push((<div class="blk-group">{label}</div>) as HTMLElement);
    }
    body.push(tiles(parts, actions));
  }
  if (sec.advanced.length > 0) {
    const kids = [(<Icon name="chevron" />) as Element, S.blocks.advanced(sec.advanced.length)];
    body.push(
      (
        <button
          type="button"
          class="blk-advanced"
          aria-expanded={sec.advancedOpen ? "true" : "false"}
          onClick={() => {
            toggleAdvanced(sec.id);
            actions.changed();
          }}
        >
          {kids}
        </button>
      ) as HTMLElement,
    );
    if (sec.advancedOpen) body.push(tiles(sec.advanced, actions, true));
  }
  const kids = [head, (<div class="blk-sec-body" hidden={!sec.open}>{body}</div>) as HTMLElement];
  return (<section class={["blk-sec", `blk-sec-${sec.id}`]}>{kids}</section>) as HTMLElement;
}

/** パーツタイルのグリッド要素を生成する（上級コマンド群には `is-advanced` を付与）。 */
function tiles(parts: readonly Part[], actions: PaletteActions, advanced = false): HTMLElement {
  const list = parts.map((part) => partTile(part, actions));
  return (advanced ? <div class="blk-tiles is-advanced">{list}</div> : <div class="blk-tiles">{list}</div>) as HTMLElement;
}

/** 単一のパーツタイル要素（アイコン＋ラベル、セクション別カラー。ドラッグ＆ドロップ、ダブルクリック、または Enter / Space で挿入）。 */
function partTile(part: Part, actions: PaletteActions): HTMLElement {
  const kind = part.section === "common" || part.section === "favorite" ? kindOf(part) : part.section;
  const full = fullLabel(part);
  const favorite = part.section === "favorite";
  const add = () => actions.add(part);
  const label = part.hint && !part.spec ? `${full}${S.gap}${part.hint}` : full;
  const title = part.spec ? undefined : part.hint ? `${part.label}${S.gap}${part.hint}` : part.label;
  const name = favorite ? part.label : (S.blocks.short[part.id] ?? S.blocks.tile[part.id] ?? part.label);
  const kids = [partIcon(part.id, kind), (<span class="blk-part-label">{name}</span>) as HTMLElement, favorite ? rowMore(S.objectMenu.part, "blk-part-more") : null];
  return (
    // キーボード操作（Enter / Space）でも挿入可能なボタン要素として構成する（マウスのシングルクリックでは挿入せずダブルクリックで挿入）
    <div
      class={["blk-part", `blk-kind-${kind}`]}
      role="button"
      tabindex="0"
      aria-label={label}
      // タッチモードではドラッグを無効化しタップ挿入のみにする
      draggable={actions.touch ? "false" : "true"}
      title={title}
      // 検索欄での Enter キー押下時に最上位タイルへ発火されるカスタムイベントを受け取る
      ref={(el) => el.addEventListener("blk-add", add)}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          add();
        } else if (isMenuKey(e)) {
          e.preventDefault();
          openMenuOf(e.currentTarget);
        }
      }}
      onDragStart={(e) => actions.dragStart(e, part)}
      onDragEnd={() => actions.dragEnd()}
      onMouseEnter={(e) => part.spec && actions.hover(e.currentTarget, part)}
      onMouseLeave={() => part.spec && actions.leave()}
      // ダブルクリックでカーソル行の直後に挿入する
      onDblClick={add}
      onClick={() => {
        if (!actions.touch) return;
        add();
        actions.touched();
      }}
      onContextMenu={(e) => actions.menu(e, part)}
    >
      {kids}
    </div>
  ) as HTMLElement;
}

/** タイル右端の「…」メニューボタン（Tab フォーカス順からは外し、矢印キー移動＋Shift+F10 で操作可能にする）。 */
export function rowMore(label: string, cls: string): HTMLButtonElement {
  const b = moreButton(label, cls);
  b.tabIndex = -1;
  return b;
}
