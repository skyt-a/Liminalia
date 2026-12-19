import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Inline, Script, Statement, Target } from "./ast.ts";
import { parseTargetText } from "./args.ts";
import type { ExtraConfig } from "./extra.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * 章定義（`liminalia.json` の `chapters`）。章番号・タイトル・サブタイトルと対応するシナリオファイル群を一元管理する。
 * 章タイトル画面や章終了コマンド（プラグインからは `runtime.chapter` で参照）、式の `chapter()`、セーブスロットの章見出し（`chapterOf`）、
 * おまけの CG グループ見出し（`extra.cg` の `chapter`）および章選択画面（`extra.chapters` のタイトル）で共通利用される。
 *
 * ```json
 * "chapters": [
 *   { "id": "ch1", "number": "第一章", "title": "星を待つ丘", "subtitle": "THE HILL OF STARS", "files": ["chapter1_*"] }
 * ]
 * ```
 */
export interface ChapterInfo {
  /** 章 ID（式の `chapter()` の戻り値。`extra.cg` の `chapter` や `extra.chapters` の `id` から参照される）。 */
  id: string;
  /** 章タイトル。 */
  title: string;
  /** 章番号の表示ラベル（`"第一章"`、`"EPISODE 01"` など）。 */
  number?: string;
  /** サブタイトルまたは英題。 */
  subtitle?: string;
  /** この章に属するシナリオファイル名のパターン配列（拡張子なし。`*` をワイルドカードとして使用可能。例: `"chapter1_*"`）。 */
  files?: string[];
  /** プロジェクト独自の拡張フィールド（章タイトル画面の背景画像など、プラグインコマンドから参照）。 */
  [key: string]: unknown;
}

const FILE = "liminalia.json";

/** ワイルドカード（`*`）を含むファイル名パターンを正規表現に変換する。 */
function matcher(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
}

/** 指定されたシナリオファイル（拡張子なし。`ファイル::マクロ` 形式の実行単位も可）が属する章を返す（先頭一致優先、該当なしは `null`）。 */
export function chapterOf(chapters: readonly ChapterInfo[] | undefined, file: string): ChapterInfo | null {
  const name = file.includes("::") ? file.slice(0, file.indexOf("::")) : file;
  for (const c of chapters ?? []) if (Array.isArray(c.files) && c.files.some((p) => typeof p === "string" && matcher(p).test(name))) return c;
  return null;
}

/** 章の見出し文字列を返す（`number` があれば `number`、無ければ `title`。おまけの CG ギャラリーの見出し等に使用）。 */
export function chapterHeading(c: ChapterInfo): string {
  return typeof c.number === "string" && c.number !== "" ? c.number : c.title;
}

/**
 * `chapters` 設定を検証する。スキーマ不正、`id` の重複、`title` 欠落はエラーとし、
 * どのシナリオにも一致しない `files` パターンや複数の章に重複一致するシナリオは警告とする（`scenarioFiles` は拡張子なしのファイル名集合）。
 */
export function checkChapters(raw: unknown, scenarioFiles: Iterable<string>): Diagnostic[] {
  if (raw === undefined) return [];
  const out: Diagnostic[] = [];
  const error = (message: string, hint?: string) => out.push({ severity: "error", code: "bad-chapters", message, file: FILE, line: 1, ...(hint ? { hint } : {}) });
  const warn = (message: string, hint?: string) => out.push({ severity: "warning", code: "chapter-files", message, file: FILE, line: 1, ...(hint ? { hint } : {}) });
  if (!Array.isArray(raw)) {
    error("chapters は章の配列で書きます", '"chapters": [{ "id": "ch1", "number": "第一章", "title": "雨の駅", "files": ["chapter1*"] }]');
    return out;
  }
  const files = [...scenarioFiles];
  const ids = new Set<string>();
  const owner = new Map<string, string>();
  for (const c of raw as Partial<ChapterInfo>[]) {
    if (!c || typeof c !== "object" || Array.isArray(c)) {
      error("chapters の一つ一つは { id, title, files } の形で書きます");
      continue;
    }
    if (typeof c.id !== "string" || c.id === "") {
      error("chapters に id のないものがあります");
      continue;
    }
    if (ids.has(c.id)) error(`chapters の id ${c.id} が重複しています`);
    ids.add(c.id);
    if (typeof c.title !== "string" || c.title === "") error(`chapters ${c.id} に title（題）がありません`);
    for (const key of ["number", "subtitle"] as const) if (c[key] !== undefined && typeof c[key] !== "string") error(`chapters ${c.id} の ${key} は文字列で書きます`);
    if (c.files === undefined) continue;
    if (!Array.isArray(c.files) || c.files.some((f) => typeof f !== "string" || f === "")) {
      error(`chapters ${c.id} の files はシナリオファイルの名前の配列で書きます（* は任意の文字の並び）`, '"files": ["chapter1", "chapter1_*"]');
      continue;
    }
    for (const pattern of c.files) {
      const re = matcher(pattern);
      const hit = files.filter((f) => re.test(f));
      if (hit.length === 0) warn(`chapters ${c.id} の files の ${pattern} に当たるシナリオファイルがありません`);
      for (const f of hit) {
        const first = owner.get(f);
        if (first !== undefined && first !== c.id) warn(`シナリオファイル ${f} が章 ${first} と ${c.id} の両方に入っています（前の ${first} とみなします）`);
        else owner.set(f, c.id);
      }
    }
  }
  return out;
}

export interface ChapterUseInput {
  scripts: ReadonlyMap<string, Script>;
  /** `liminalia.json` の `chapters` 生データ（一部に不正な要素があっても解釈可能な要素だけ使用する）。 */
  chapters: unknown;
  /** 組み込みおよびプラグインのコマンドレジストリ（`target` 型パラメータの抽出や `@chapter-card` / `@chapter-end` の有無判定に使用）。 */
  registry: Registry;
  /** プロジェクト内で定義されたマクロのマップ（マクロ名 → 仕様）。 */
  macros: ReadonlyMap<string, CommandSpec>;
  /** 到達判定の起点となる開始位置一覧（`liminalia.json` の `entry`、`afterLoad`、おまけの回想・章選択、プラグインデータの遷移先）。 */
  starts: Iterable<string>;
  /** 動的ジャンプ先の遷移先候補を推論する関数（`project.ts` の `targetCandidates`）。 */
  candidates?: (target: Target, file: string) => string[] | null;
}

/** 章タイトル画面および章終了画面のコマンド名（番号・タイトル省略時に現在の章情報から補完する。`@liminalia/std` の `chapter.ts` 参照）。 */
const CHAPTER_CARDS = ["chapter-card", "chapter-end"];

/**
 * 章設定とシナリオの整合性を検証する（`checkProject` から呼ばれる）。
 * - `chapter-card-empty`（警告）: `number`、`title`、`subtitle` をすべて省略した `@chapter-card` / `@chapter-end` が、どの章にも属さないシナリオ内にある（空の章タイトル画面が表示される）。
 *   マクロ内の呼び出しはランタイムと同じくマクロ定義元ファイルの所属章で判定する。
 * - `not-in-chapter`（情報）: 章設定を使用しているプロジェクトで、起点から到達可能かつ本文を含むシナリオがどの章にも属していない（その間、セーブスロットの章見出しや式の `chapter()` が空になる）。
 *   到達範囲は `@jump`、`@call`、選択肢、`target` 型パラメータ、動的ジャンプ先候補、呼び出し先マクロ内のジャンプ先から探索する。下書きファイルと本文を持たないシナリオ（マクロ定義専用ファイルなど）は除外する。
 */
export function checkChapterUse(input: ChapterUseInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const { scripts, registry, macros } = input;
  const chapters = Array.isArray(input.chapters) ? (input.chapters as unknown[]).filter((c): c is ChapterInfo => !!c && typeof c === "object" && !Array.isArray(c)) : [];
  const inChapter = (file: string) => chapterOf(chapters, file) !== null;

  // ---- 章タイトル画面と章終了コマンドの検証 ----
  for (const name of CHAPTER_CARDS) {
    if (!registry.has(name) || macros.has(name)) continue;
    for (const [file, script] of scripts) {
      if (script.draft || inChapter(file)) continue;
      const visit = (body: readonly Statement[]) => {
        for (const s of body) {
          if (s.kind === "if") for (const b of s.branches) visit(b.body);
          else if (s.kind === "define") visit(s.body);
          else if (s.kind === "command" && s.name === name && !s.args.some((a) => a.key === "number" || a.key === "title" || a.key === "subtitle")) {
            out.push({
              severity: "warning",
              code: "chapter-card-empty",
              message: `@${name} に番号も題も無く、${file} はどの章（liminalia.json の chapters）にも入っていないため、何も書かれていない章タイトル画面が出ます`,
              file,
              line: s.line,
              hint: `number= か title= を書くか、liminalia.json の chapters のどれかの files に ${file} を追加します`,
            });
          }
        }
      };
      visit(script.body);
    }
  }

  // ---- どの章にも属さない到達可能シナリオの検出 ----
  if (!chapters.some((c) => Array.isArray(c.files) && c.files.length > 0)) return out;
  /** 実行単位（シナリオファイルまたはマクロ）から遷移先シナリオおよび呼び出し先マクロへの有向辺マップ。 */
  const edges = new Map<string, { files: Set<string>; macros: Set<string> }>();
  const node = (key: string) => {
    let e = edges.get(key);
    if (!e) edges.set(key, (e = { files: new Set(), macros: new Set() }));
    return e;
  };
  for (const [file, script] of scripts) {
    const add = (sink: { files: Set<string> }, text: string) => {
      const t = parseTargetText(text.trim());
      if (t) sink.files.add(t.file ?? file);
    };
    const target = (sink: { files: Set<string> }, t: Target) => {
      if (!t.expr) sink.files.add(t.file ?? file);
      else for (const c of t.candidates ?? input.candidates?.(t, file) ?? []) add(sink, c);
    };
    const command = (sink: { files: Set<string>; macros: Set<string> }, name: string, args: readonly Argument[]) => {
      if (macros.has(name)) sink.macros.add(name);
      const spec = macros.get(name) ?? registry.get(name);
      if (!spec) return;
      let position = 0;
      for (const a of normalizeBooleanArgs(spec, args)) {
        const key = a.key ?? spec.positional[position++];
        if (key !== undefined && spec.params[key]?.type.kind === "target" && a.value.kind === "string") add(sink, a.value.value);
      }
    };
    const inline = (sink: { files: Set<string>; macros: Set<string> }, content: readonly Inline[]) => {
      for (const n of content) {
        if (n.kind === "command") command(sink, n.name, n.args);
        else if ("children" in n) inline(sink, n.children);
      }
    };
    const visit = (sink: { files: Set<string>; macros: Set<string> }, body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "jump" || s.kind === "call") target(sink, s.target);
        else if (s.kind === "choice") for (const o of s.options) target(sink, o.target);
        else if (s.kind === "command") command(sink, s.name, s.args);
        else if (s.kind === "say" || s.kind === "prose") inline(sink, s.content);
        else if (s.kind === "if") {
          if (s.with) command(sink, s.with.name, s.with.args);
          for (const b of s.branches) visit(sink, b.body);
        } else if (s.kind === "define") visit(node(`@${s.name}`), s.body);
      }
    };
    visit(node(file), script.body);
  }
  const reached = new Set<string>();
  const queue: string[] = [];
  const reach = (key: string) => {
    if (reached.has(key)) return;
    reached.add(key);
    queue.push(key);
  };
  for (const s of input.starts) {
    const t = parseTargetText(s.trim());
    if (t?.file) reach(t.file);
  }
  while (queue.length > 0) {
    const e = edges.get(queue.shift()!);
    if (!e) continue;
    for (const f of e.files) reach(f);
    for (const m of e.macros) reach(`@${m}`);
  }
  for (const [file, script] of scripts) {
    if (script.draft || !reached.has(file) || inChapter(file) || !script.body.some(showsText)) continue;
    out.push({
      severity: "info",
      code: "not-in-chapter",
      message: `シナリオ ${file} はどの章（liminalia.json の chapters）にも入っていません（このシナリオのあいだ、セーブスロットの章の見出しと式の chapter() が空になります）`,
      file,
      // ファイル先頭コメントより後の最初の Statement 行に出す（直前の // lim-ignore ディレクティブで抑制できるようにするため）
      line: script.body[0]?.line ?? 1,
      hint: `liminalia.json の chapters のどれかの files に ${file} を追加します。章に入れないなら、このファイルの先頭に // lim-ignore-file not-in-chapter を書きます`,
    });
  }
  return out;
}

/** プレイヤーに表示される本文（台詞、地の文、選択肢）を含むか判定する（`@define` 内部は対象外）。 */
function showsText(s: Statement): boolean {
  return s.kind === "say" || s.kind === "prose" || s.kind === "choice" || (s.kind === "if" && s.branches.some((b) => b.body.some(showsText)));
}

/**
 * おまけ設定（`ExtraConfig`）に章情報を反映する。`extra.cg` の `chapter` 指定をその章の見出し（`group`）へ変換し、
 * `extra.chapters` で `title` が省略されている項目を章の `title` で補完する。章定義がない場合は `extra` をそのまま返す。
 */
export function extraWithChapters(extra: ExtraConfig | undefined, chapters: readonly ChapterInfo[] | undefined): ExtraConfig | undefined {
  if (!extra || !Array.isArray(chapters) || chapters.length === 0) return extra;
  const byId = new Map(chapters.filter((c) => c && typeof c.id === "string").map((c) => [c.id, c]));
  const out: ExtraConfig = { ...extra };
  if (Array.isArray(extra.cg)) {
    out.cg = extra.cg.map((c) => {
      const ch = typeof c?.chapter === "string" ? byId.get(c.chapter) : undefined;
      return ch && c.group === undefined ? { ...c, group: chapterHeading(ch) } : c;
    });
  }
  if (Array.isArray(extra.chapters)) {
    out.chapters = extra.chapters.map((c) => {
      const ch = typeof c?.id === "string" ? byId.get(c.id) : undefined;
      return ch && (typeof c.title !== "string" || c.title === "") ? { ...c, title: ch.title } : c;
    });
  }
  return out;
}
