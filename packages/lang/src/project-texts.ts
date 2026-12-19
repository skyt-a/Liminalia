import type { ChapterInfo } from "./chapters.ts";
import type { ExtraConfig } from "./extra.ts";
import type { ItemsConfig } from "./items.ts";
import type { UiConfig } from "./ui.ts";

/**
 * プロジェクト設定（liminalia.json）に含まれるプレイヤー向け表示テキストの抽出・差し替えユーティリティ。
 * 多言語対応プロジェクトでは翻訳ファイルの `lines` に設定由来テキストとして出力され（翻訳キーは `liminalia.json` と原文から生成）、
 * 実行時に現在のプレイ言語の訳文へ差し替えて表示される。
 *
 * 対象項目: 作品タイトル（title）、章定義（chapters の title, number, subtitle）、おまけ設定（extra 配下の CG, 回想, 音楽, 実績, 用語集, 章選択, ムービー, 立ち絵鑑賞のタイトル・説明文、
 * cgAuto の見出し、フローチャートのノード名）、アイテム定義（items の name, description）、UI 設定（chapterNames, contentWarning, contentFilter.label, help.pages, captions.sounds）、
 * およびエンディング種別の表示ラベル（endingKinds）。
 */
export interface ProjectTextSource {
  title?: string | undefined;
  /** エンディング種別ごとの画面表示ラベル定義（種別名 → 表示文言。endings.ts 参照）。 */
  endingKinds?: Readonly<Record<string, string>> | undefined;
  chapters?: readonly ChapterInfo[] | undefined;
  extra?: ExtraConfig | undefined;
  items?: ItemsConfig | undefined;
  ui?: UiConfig | undefined;
}

/** テキスト変換コールバック。note には設定内の出現箇所（`"extra.cg"` など、翻訳者向けのコンテキストメモ）が渡される。 */
export type ProjectTextVisitor = (source: string, note: string) => string;

/**
 * 設定オブジェクト内の翻訳対象テキストを順に fn へ渡し、戻り値で置換した新しい設定オブジェクトを返す（元のオブジェクトは変更せず、未指定プロパティも維持する）。
 * 非文字列や空白のみの文字列は fn に渡さない。
 */
export function mapProjectTexts<T extends ProjectTextSource>(config: T, fn: ProjectTextVisitor): T {
  const str = (v: unknown, note: string): unknown => (typeof v === "string" && v.trim() !== "" ? fn(v, note) : v);
  /** オブジェクト配列の各要素について、keys に指定された文字列フィールドのみを置換した新しい配列を返す。 */
  const list = <E>(v: readonly E[], note: string, keys: readonly string[], more?: (e: Record<string, unknown>, out: Record<string, unknown>) => void): E[] => {
    if (!Array.isArray(v)) return v as E[];
    return v.map((e) => {
      if (!e || typeof e !== "object") return e;
      const out: Record<string, unknown> = { ...(e as Record<string, unknown>) };
      for (const k of keys) if (k in out) out[k] = str(out[k], note);
      more?.(e as Record<string, unknown>, out);
      return out as E;
    });
  };
  const record = (v: Record<string, string>, note: string): Record<string, string> =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, s]) => [k, str(s, note) as string])) : v;

  const out: T = { ...config };
  if (typeof config.title === "string") out.title = str(config.title, "title") as string;
  if (config.endingKinds && typeof config.endingKinds === "object" && !Array.isArray(config.endingKinds)) out.endingKinds = record({ ...config.endingKinds }, "endingKinds");
  if (Array.isArray(config.chapters)) out.chapters = list(config.chapters, "chapters", ["title", "number", "subtitle"]);
  const extra = config.extra;
  if (extra && typeof extra === "object" && !Array.isArray(extra)) {
    const e: ExtraConfig = { ...extra };
    if (extra.cg) e.cg = list(extra.cg, "extra.cg", ["title", "group", "description"]);
    if (extra.cgAuto && typeof extra.cgAuto === "object" && extra.cgAuto.groups) e.cgAuto = { ...extra.cgAuto, groups: record(extra.cgAuto.groups, "extra.cgAuto") };
    if (extra.replay) e.replay = list(extra.replay, "extra.replay", ["title"]);
    if (extra.music) e.music = list(extra.music, "extra.music", ["title", "artist", "description"]);
    if (extra.achievements) e.achievements = list(extra.achievements, "extra.achievements", ["title", "description"]);
    if (extra.glossary)
      e.glossary = list(extra.glossary, "extra.glossary", ["term", "reading", "description", "group"], (g, o) => {
        if (Array.isArray(g.aliases)) o.aliases = g.aliases.map((a) => str(a, "extra.glossary"));
      });
    if (extra.chapters) e.chapters = list(extra.chapters, "extra.chapters", ["title", "synopsis"]);
    if (extra.movies) e.movies = list(extra.movies, "extra.movies", ["title"]);
    if (extra.characters) e.characters = list(extra.characters, "extra.characters", ["name"]);
    if (extra.flowchart && typeof extra.flowchart === "object" && extra.flowchart.titles) e.flowchart = { ...extra.flowchart, titles: record(extra.flowchart.titles, "extra.flowchart") };
    out.extra = e;
  }
  const items = config.items;
  if (items && typeof items === "object" && !Array.isArray(items)) {
    out.items = Object.fromEntries(
      Object.entries(items).map(([id, item]) => [id, item && typeof item === "object" ? { ...item, name: str(item.name, "items") as string, ...(item.description !== undefined ? { description: str(item.description, "items") as string } : {}) } : item]),
    );
  }
  const ui = config.ui;
  if (ui && typeof ui === "object" && !Array.isArray(ui)) {
    const u: UiConfig = { ...ui };
    if (ui.chapterNames) u.chapterNames = record(ui.chapterNames, "ui.chapterNames");
    if (ui.contentWarning && typeof ui.contentWarning === "object") {
      const w = ui.contentWarning;
      u.contentWarning = { ...w, text: str(w.text, "ui.contentWarning") as string, ...(w.title !== undefined ? { title: str(w.title, "ui.contentWarning") as string } : {}), ...(w.button !== undefined ? { button: str(w.button, "ui.contentWarning") as string } : {}) };
    }
    if (ui.contentFilter && typeof ui.contentFilter === "object" && typeof ui.contentFilter.label === "string") u.contentFilter = { ...ui.contentFilter, label: str(ui.contentFilter.label, "ui.contentFilter") as string };
    if (ui.help && typeof ui.help === "object" && Array.isArray(ui.help.pages)) u.help = { ...ui.help, pages: list(ui.help.pages, "ui.help", ["title", "text"]) };
    if (ui.captions && typeof ui.captions === "object" && ui.captions.sounds) u.captions = { ...ui.captions, sounds: record(ui.captions.sounds, "ui.captions") };
    out.ui = u;
  }
  return out;
}

/** 設定オブジェクト内の翻訳対象テキストを定義順に重複なしで抽出する（同一原文が複数箇所にある場合、note は最初の出現箇所を記録する）。 */
export function projectTexts(config: ProjectTextSource): { source: string; note: string }[] {
  const seen = new Map<string, string>();
  mapProjectTexts(config, (source, note) => {
    if (!seen.has(source)) seen.set(source, note);
    return source;
  });
  return [...seen].map(([source, note]) => ({ source, note }));
}
