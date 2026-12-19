import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { screenScriptFile } from "@liminalia/lang";
import type { Project } from "./index.ts";

/**
 * シナリオ AST 上の明示アセット参照（`@liminalia/lang` の `assetReferences`）以外に、アセットファイル名をテキスト検索で走査する対象種別。
 * `lim unused`, `lim build --only-used`, および Studio のアセット一覧（「未使用のみ」フィルタ）はすべてこのファイル列挙（`assetTextFiles`）と検索ロジック（`assetTextUses`）を共有する。
 * 種別を追加した際は `packages/cli/test/asset-reference-forms.test.ts` の網羅表にも追加すること（未追加だと型エラーになる）。
 * - `scenario`: シナリオ本文（マクロ引数、変数へ代入する文字列、条件式内の文字列など）
 * - `data`: `data` ディレクトリ（`@flipbook` の JSON やプラグインデータなど）
 * - `cast`: `cast.json`（Live2D / Spine モデルの `src` など）
 * - `config`: `liminalia.json`（`ui`, `extra`, `items`, ビルド用アイコンなど）
 * - `voice-lock`: `voice-lock.json`（連番ボイスの番号ロック）
 * - `theme`: プロジェクト内テーマ（`themes/<id>/`）および選択中テーマの展開素材（`images/themes/<id>/`、`assetAlwaysUsed` で常時使用扱い）
 * - `css`: カスタム CSS（`ui.css`）および同階層ディレクトリ（`@import` 先の CSS）
 * - `template`: カスタム画面テンプレート（`ui.templates` および `ui/screens/`）と同階層の画面 JS
 * - `pack`: 拡張パック（`packs/<id>/`）
 * - `translation`: 翻訳ファイル（`lang/`）
 * - `plugin`: プロジェクトの導入プラグインコード（外部ディレクトリや `node_modules` 内のプラグイン本体を含む。その配下の `node_modules` は除外）
 * - `model`: 立ち絵モデル定義（Live2D の `.model3.json`、Spine の `.atlas`）
 */
export const ASSET_TEXT_SOURCES = ["scenario", "data", "cast", "config", "voice-lock", "theme", "css", "template", "pack", "translation", "plugin", "model"] as const;
export type AssetTextSource = (typeof ASSET_TEXT_SOURCES)[number];

/** アセットファイル名の記述を含み得るテキストファイルの拡張子パターン。 */
const TEXT_FILE = /\.(lim|json|csv|tsv|txt|css|html?|m?[jt]s|cjs|atlas)$/i;

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // 読み取れないディレクトリ（パスがファイルを指していた場合や権限不足など）はスキップする
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/**
 * アセット名をテキスト検索する対象ファイル（絶対パス）とその種別一覧を返す。シナリオ（`scenario`）は呼び出し側で別途渡す（Studio ではメモリ上の作業状態を参照するため）。
 * プロジェクトルート全体は無差別走査しない（バックアップやドラフト外の古いメモに残ったアセット名で誤って使用中判定になるのを防ぐため）。
 */
export function assetTextFiles(project: Pick<Project, "root" | "paths" | "config" | "plugins">): { source: AssetTextSource; file: string }[] {
  // project.plugins[0] はエンジン組み込みの @liminalia/std のため除外する
  return assetTextFilesIn({ root: project.root, paths: project.paths, ui: project.config.ui, plugins: project.plugins.slice(1) });
}

/** テキスト検索対象ファイルの解決に必要なパス・設定情報（プロジェクトルート、各種ディレクトリ、`liminalia.json` の `ui`、標準コマンドを除く導入プラグインディレクトリ一覧）。 */
export interface AssetTextPlaces {
  root: string;
  paths: Pick<Project["paths"], "assets" | "data" | "cast" | "voiceLock" | "lang">;
  ui: unknown;
  plugins: readonly string[];
}

/** `AssetTextPlaces` からテキスト検索対象ファイル一覧を列挙する（VS Code 言語サーバーのように `loadProject` を介さない環境からも利用可能）。 */
export function assetTextFilesIn(places: AssetTextPlaces): { source: AssetTextSource; file: string }[] {
  const out: { source: AssetTextSource; file: string }[] = [];
  const seen = new Set<string>();
  const add = (source: AssetTextSource, file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    out.push({ source, file });
  };
  const addDir = (source: AssetTextSource, dir: string, only = TEXT_FILE) => {
    for (const f of walk(dir)) if (only.test(f)) add(source, f);
  };
  const { root, paths } = places;
  addDir("data", paths.data);
  add("cast", paths.cast);
  add("config", join(root, "liminalia.json"));
  add("voice-lock", paths.voiceLock);
  addDir("theme", join(root, "themes"));
  const ui = (places.ui ?? {}) as { css?: unknown; templates?: unknown };
  // カスタム CSS とテンプレート: プロジェクトルート直下に置かれたファイルは単体のみ登録し、サブディレクトリ内の場合は同階層も走査する
  const nextTo = (source: AssetTextSource, rel: string) => {
    const file = join(root, rel);
    add(source, file);
    const dir = dirname(file);
    if (dir !== root) addDir(source, dir);
  };
  for (const f of Array.isArray(ui.css) ? ui.css : []) if (typeof f === "string") nextTo("css", f);
  const templates = ui.templates && typeof ui.templates === "object" && !Array.isArray(ui.templates) ? (ui.templates as Record<string, unknown>) : {};
  for (const [screen, f] of Object.entries(templates)) {
    if (typeof f !== "string") continue;
    nextTo("template", f);
    // プロジェクトルート直下に置かれたテンプレートに対応する同名の画面スクリプト（.js）も追加する
    add("template", join(root, screenScriptFile(templates, screen)));
  }
  // ui.templates に明示登録されていない規約配置のテンプレート（ui/screens/<画面>/<画面>.html）ディレクトリも追加する
  addDir("template", join(root, "ui", "screens"));
  const packs = join(root, "packs");
  if (existsSync(packs)) for (const e of readdirSync(packs, { withFileTypes: true })) if (e.isDirectory() && existsSync(join(packs, e.name, "pack.json"))) addDir("pack", join(packs, e.name));
  addDir("translation", paths.lang);
  // プロジェクトの導入プラグイン（外部ディレクトリや node_modules 配下のパッケージも含め、内部の node_modules は walk 側で除外して走査）
  for (const dir of places.plugins) addDir("plugin", dir, /\.(m?[jt]s|cjs|json|css|html?)$/i);
  addDir("model", join(paths.assets, "characters"), /\.(model3\.json|atlas)$/i);
  return out.filter((f) => existsSync(f.file));
}

/**
 * テキスト検索で名前が出現しなくても常時使用中とみなすアセットか判定する。
 * 現在選択中の UI テーマ（`ui.system.preset`）が展開した画像 `images/themes/<id>/` はテーマシステムから暗黙参照されるため常時使用扱いとし、
 * 過去に使っていた別テーマの画像は通常の参照検索に委ねる（Studio でテーマ変更時に不要画像をゴミ箱へ整理できるようにするため）。
 */
export function assetAlwaysUsed(folder: string, path: string, ui: unknown): boolean {
  if (folder !== "images" || !path.startsWith("themes/")) return false;
  type Look = { system?: { preset?: unknown }; languages?: Record<string, unknown> } | undefined;
  const look = ui as Look;
  // 言語別オーバーライド（ui.languages.<言語>.system.preset）で別テーマが指定されていればそのテーマの画像も対象に含める
  const presets = [look?.system?.preset, ...Object.values(look?.languages ?? {}).map((o) => (o as Look)?.system?.preset)];
  return presets.some((p) => typeof p === "string" && p !== "" && path.startsWith(`themes/${p}/`));
}

// ---- テキスト上の単語境界マッチとトライ木検索 ----

/** 識別子・ファイル名の一部を構成する文字か判定する（前後がこの文字なら単語途中とみなす）。BMP 全コードユニットについて初回判定結果をキャッシュする（0: 未判定、1: 構成文字、2: 区切り文字）。 */
const nameChars = new Uint8Array(0x10000);
function isNameChar(code: number): boolean {
  let known = nameChars[code]!;
  if (known === 0) {
    known = /[\p{L}\p{N}\p{M}_-]/u.test(String.fromCharCode(code)) ? 1 : 2;
    nameChars[code] = known;
  }
  return known === 1;
}

/**
 * 単語境界の開始・終了判定。
 * - 開始: 直前が名前構成文字でも `.` でもないこと（`/` や `\\` の直後はパス区切りなので一致させるが、`game.bg` の `bg` は一致させない）。
 * - 終了: 直後が名前構成文字でなく、かつ `.`＋名前構成文字（別拡張子）でもないこと（`x.png` が別アセット `x.jpg` の拡張子なし名 `x` に誤一致するのを防ぐ）。
 */
const startsWord = (text: string, at: number) => at === 0 || (text[at - 1] !== "." && !isNameChar(text.charCodeAt(at - 1)));
const endsWord = (text: string, at: number) => at >= text.length || (!isNameChar(text.charCodeAt(at)) && !(text[at] === "." && at + 1 < text.length && isNameChar(text.charCodeAt(at + 1))));

/** 大小文字および Unicode 正規化形式（NFC / NFD）の差を吸収するための比較キー変換。 */
export const assetNameKey = (text: string) => text.normalize("NFC").toLowerCase();

/** アセット名（拡張子あり・なし）を高速検索するトライ木。ノードごとの Map 生成を避け、単一 Map に `ノード番号 * 0x10000 + コードユニット` をキーとして遷移辺を格納する。 */
class NameTree<T> {
  private readonly edges = new Map<number, number>();
  private readonly ends = new Map<number, T[]>();
  private nodes = 1;

  add(name: string, value: T): void {
    let node = 0;
    for (let i = 0; i < name.length; i++) {
      const key = node * 0x10000 + name.charCodeAt(i);
      let next = this.edges.get(key);
      if (next === undefined) {
        next = this.nodes++;
        this.edges.set(key, next);
      }
      node = next;
    }
    const list = this.ends.get(node);
    if (list) list.push(value);
    else this.ends.set(node, [value]);
  }

  /** テキストを 1 パス走査し、単語境界から始まり単語境界で終わる登録名を検出するたびに `found` を呼び出す（行番号 `line` は 1 始まり）。 */
  scan(text: string, found: (value: T, line: number) => boolean): void {
    let line = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) line++;
      if (!startsWord(text, i)) continue;
      let node = 0;
      for (let j = i; j < text.length; j++) {
        const next = this.edges.get(node * 0x10000 + text.charCodeAt(j));
        if (next === undefined) break;
        node = next;
        const list = this.ends.get(node);
        if (list && endsWord(text, j + 1)) {
          // 同じ名前の素材が多数ある場合も、全てが記録上限に達したら次から位置を集めない。
          let full = true;
          for (const value of list) if (!found(value, line)) full = false;
          if (full) this.ends.delete(node);
        }
      }
    }
  }
}

/**
 * テキスト内で検出されたアセット参照箇所。`how` は検出方式:
 * - `"name"`: アセット名（拡張子ありまたは拡張子なし）がそのまま単語として出現
 * - `"pattern"`: 連番パターン（`@flipbook` の `slash_{nn}.png` など、`{n}` / `{nn}` / `{nnn}` プレースホルダ）に一致
 * - `"fragment"`: 文字列連結やテンプレートリテラルで動的に組み立てられる名前の接頭辞・接尾辞（`"radio_" + n`, `` `cg_${n}` ``, `n + "_smile.png"`）に一致
 *   （動的組み立ては対象ファイルを静的に絞れないため、`--only-used` ビルドでの欠落を防ぐよう安全側に倒して一致とみなす）
 */
export interface AssetTextUse {
  where: string;
  line: number;
  how: "name" | "pattern" | "fragment";
}

/** 1 アセットあたり記録する出現箇所の最大件数（汎用的な短い名前で結果や IPC レスポンスが肥大化するのを防ぐ）。 */
const USES_LIMIT = 20;

/** 連番パターントークンの境界となる区切り文字。 */
const PATTERN_STOP = /[\s"'`<>()[\],;:=|]/;

/**
 * テキスト中から連番プレースホルダ（`{n}`, `{nn}`, `{nnn}`）を含むパターントークンとその開始位置を抽出する。
 * `"{n"` の出現位置を起点に前後の区切り文字まで広げることで、改行のない長大なテキストに対しても線形時間で動作する。
 */
function* patternTokens(text: string): Generator<{ token: string; index: number }> {
  for (let at = text.indexOf("{n"); at >= 0; ) {
    const m = /^\{n{1,3}\}/.exec(text.slice(at, at + 5));
    if (!m) {
      at = text.indexOf("{n", at + 2);
      continue;
    }
    let start = at;
    while (start > 0 && !PATTERN_STOP.test(text[start - 1]!)) start--;
    let end = at + m[0].length;
    while (end < text.length && !PATTERN_STOP.test(text[end]!)) end++;
    yield { token: text.slice(start, end), index: start };
    at = text.indexOf("{n", end);
  }
}
/** 文字列リテラル（`"…"`, `'…'`, およびテンプレートリテラル `` `…${ `` の先頭固定部分）を抽出する正規表現。 */
const LITERAL = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`([^`\\\n$]*)(?=\$\{|`)/g;
/** 動的ファイル名組み立ての接頭辞・接尾辞とみなす区切り文字パターン。 */
const SEPARATOR_END = /[_\-/]$/;
const SEPARATOR_START = /^[_-]/;

/** ソート済み配列からキーが `prefix` で始まる要素群を二分探索で取得する。 */
function* withPrefix<T>(sorted: readonly { key: string; value: T }[], prefix: string): Generator<T> {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]!.key < prefix) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < sorted.length && sorted[i]!.key.startsWith(prefix); i++) yield sorted[i]!.value;
}

/** 文字インデックスから 1 始まりの行番号を返す関数を生成する（単調増加順の問い合わせに対し前回位置から差分カウントする）。 */
function lineCounter(text: string): (index: number) => number {
  let at = 0;
  let line = 1;
  return (index) => {
    for (; at < index; at++) if (text.charCodeAt(at) === 10) line++;
    return line;
  };
}

/** 指定インデックスから前方向（-1）または後方向（+1）へ空白・タブを飛ばした最初の文字を返す。 */
function neighbor(text: string, index: number, step: 1 | -1): string {
  let i = index;
  while (i >= 0 && i < text.length && (text[i] === " " || text[i] === "\t")) i += step;
  return text[i] ?? "";
}

/**
 * 全アセット（`folder` と `path`）について、テキスト群 `texts` 内での出現箇所マップ（`"フォルダ/パス"` → `AssetTextUse[]`）を一括検索する。
 * 全アセット名を単一のトライ木にまとめて各テキストを 1 回ずつ走査するため、アセット数が増えてもテキスト総長に比例する時間で完了する。
 */
export function assetTextUses(texts: Iterable<{ where: string; text: string }>, assets: readonly { folder: string; path: string }[]): Map<string, AssetTextUse[]> {
  const out = new Map<string, AssetTextUse[]>();
  if (assets.length === 0) return out;
  const entries = assets.map((a) => ({ id: `${a.folder}/${a.path}`, rel: assetNameKey(`${a.folder}/${a.path}`), path: assetNameKey(a.path), name: assetNameKey(basename(a.path)), uses: [] as AssetTextUse[] }));
  const tree = new NameTree<(typeof entries)[number]>();
  for (const entry of entries) {
    const stem = entry.name.slice(0, entry.name.length - extname(entry.name).length);
    tree.add(entry.name, entry);
    if (stem !== entry.name && stem !== "") tree.add(stem, entry);
  }
  type Entry = (typeof entries)[number];
  type Pair = { key: string; value: Entry };
  const compare = (a: Pair, b: Pair) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  // 動的な名前が本文に現れたときだけ、対応する索引を組み立てる。
  let names: Pair[] | undefined;
  let paths: Pair[] | undefined;
  let reversed: Pair[] | undefined;
  const byName = () => names ??= entries.map((e) => ({ key: e.name, value: e })).sort(compare);
  const byPath = () => paths ??= entries.flatMap((e) => [{ key: e.rel, value: e }, { key: e.path, value: e }]).sort(compare);
  const byReversedName = () => reversed ??= entries.map((e) => ({ key: [...e.name].reverse().join(""), value: e })).sort(compare);
  const note = (entry: Entry, where: string, line: number, how: AssetTextUse["how"]) => {
    if (entry.uses.length >= USES_LIMIT) return true;
    const last = entry.uses.at(-1);
    if (!last || last.where !== where || last.line !== line) entry.uses.push({ where, line, how });
    return entry.uses.length >= USES_LIMIT;
  };
  const fullPatterns = new Set<string>();
  const fullPrefixes = new Set<string>();
  const fullSuffixes = new Set<string>();
  for (const { where, text: raw } of texts) {
    const text = assetNameKey(raw);
    tree.scan(text, (entry, line) => note(entry, where, line, "name"));
    // 連番パターン（例: fx/slash_{nn}.png）との照合
    let lineOf = lineCounter(text);
    for (const m of patternTokens(text)) {
      if (fullPatterns.has(m.token)) continue;
      const body = m.token.split(/\{n{1,3}\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\d+");
      const re = new RegExp(`(?:^|/)${body}$`);
      const line = lineOf(m.index);
      // 末尾ファイル名の固定部分で絞り、パス・連番の一致条件は従来どおり完全に確認する。
      const parts = basename(m.token).split(/\{n{1,3}\}/);
      const prefix = parts[0]!;
      const suffix = parts.at(-1)!;
      const candidates = prefix ? withPrefix(byName(), prefix) : suffix ? withPrefix(byReversedName(), [...suffix].reverse().join("")) : entries;
      let full = true;
      for (const entry of candidates) if (re.test(entry.rel) && !note(entry, where, line, "pattern")) full = false;
      if (full) fullPatterns.add(m.token);
    }
    // 文字列連結・テンプレートリテラルによる動的ファイル名断片（"radio_" + n, `cg_${n}`, n + "_smile.png"）との照合
    lineOf = lineCounter(text);
    for (const m of text.matchAll(LITERAL)) {
      const value = m[1] ?? m[2] ?? m[3] ?? "";
      if (value.length < 3) continue;
      const end = m.index + m[0].length;
      const template = m[3] !== undefined;
      // 接頭辞マッチ: リテラルが区切り文字（_, -, /）で終わるか、直後に "+" または "${" が続く場合
      if (!fullPrefixes.has(value) && (SEPARATOR_END.test(value) || neighbor(text, end, 1) === "+" || (template && text.startsWith("${", end)))) {
        const name = value.slice(value.lastIndexOf("/") + 1);
        const line = lineOf(m.index);
        let full = true;
        const record = (entry: Entry) => {
          if (entry.name !== name && entry.path !== value && entry.rel !== value && !note(entry, where, line, "fragment")) full = false;
        };
        // パスと名前で重複しても note が同じ行の 2 件目を除く。
        for (const entry of withPrefix(byPath(), value)) record(entry);
        if (name.length >= 3) for (const entry of withPrefix(byName(), name)) record(entry);
        if (full) fullPrefixes.add(value);
      }
      // 接尾辞マッチ: リテラルが区切り文字（_, -）で始まるか直前に "+" があり、かつ拡張子を除いて 2 文字以上ある場合
      if (!fullSuffixes.has(value) && (SEPARATOR_START.test(value) || neighbor(text, m.index - 1, -1) === "+") && value.replace(/\.[^./]*$/, "").length >= 2 && !value.includes("/")) {
        const line = lineOf(m.index);
        let full = true;
        for (const entry of withPrefix(byReversedName(), [...value].reverse().join(""))) if (entry.name !== value && !note(entry, where, line, "fragment")) full = false;
        if (full) fullSuffixes.add(value);
      }
    }
  }
  for (const e of entries) if (e.uses.length > 0) out.set(e.id, e.uses);
  return out;
}

/** `assetTextFiles` の対象ファイルを読み込み、`assetTextUses` に渡せる形式（`where` はプロジェクトルート基準の相対パス）で返す。読み取り失敗ファイルはスキップする。 */
export function readAssetTextFiles(project: Pick<Project, "root" | "paths" | "config" | "plugins">): { where: string; text: string; source: AssetTextSource }[] {
  const out: { where: string; text: string; source: AssetTextSource }[] = [];
  for (const { source, file } of assetTextFiles(project)) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      // 読み取れないファイル（削除済みや権限不足など）はスキップする（lim unused は自動削除せず候補一覧を提示するのみ）
      continue;
    }
    out.push({ where: assetTextWhere(project.root, file), text, source });
  }
  return out;
}

/** 絶対パス `file` を表示用パスに変換する（プロジェクトルート配下なら `/` 区切り相対パス、外部プラグイン等なら絶対パスのまま）。 */
export function assetTextWhere(root: string, file: string): string {
  const rel = relative(root, file).split(sep).join("/");
  return rel.startsWith("..") ? file : rel;
}
