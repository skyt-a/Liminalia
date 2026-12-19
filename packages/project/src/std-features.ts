import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Inline, Statement } from "@liminalia/lang";
import { STD_WEB_FEATURE_NAMES, STD_WEB_FEATURE_OF, type StdWebFeature } from "@liminalia/std/features";

/** 図鑑データファイル名（@liminalia/std の ARCHIVE_FILE と同一。std 全体の読み込みを避けるため定数のみ保持）。 */
const ARCHIVE_FILE = "archive.json";

/** 静的走査の上限ファイルサイズ（プラグインに同梱された大規模なサードパーティ製バンドル等を除外するため）。 */
const MAX_SOURCE = 2 * 1024 * 1024;
/** 拡張子省略 import や TypeScript の ".js" → ".ts" 指定を解決するための候補拡張子一覧。 */
const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs"];

/** 行コマンドおよび本文・選択肢内のインラインコマンド（{@...}）を再帰的に列挙する（@if、@while、@for、@with、@define 内も含む）。 */
function* commandNames(body: readonly Statement[]): Generator<string> {
  for (const s of body) {
    if (s.kind === "command") yield s.name;
    else if (s.kind === "say" || s.kind === "prose") yield* inlineNames(s.content);
    else if (s.kind === "choice") for (const o of s.options) yield* inlineNames(o.content);
    else if (s.kind === "if") for (const b of s.branches) yield* commandNames(b.body);
    else if (s.kind === "define") yield* commandNames(s.body);
  }
}

function* inlineNames(nodes: readonly Inline[]): Generator<string> {
  for (const n of nodes) {
    if (n.kind === "command") yield n.name;
    else if ("children" in n) yield* inlineNames(n.children);
  }
}

/** 相対 import 指定から実ファイルパスを解決する（拡張子省略やディレクトリ index に対応、未存在なら null）。 */
function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...(/\.[cm]?js$/.test(base) ? EXTENSIONS.map((e) => base.replace(/\.[cm]?js$/, e)) : []), ...EXTENSIONS.map((e) => join(base, `index${e}`))];
  return candidates.find((f) => existsSync(f) && statSync(f).isFile()) ?? null;
}

/**
 * プラグインのエントリ（"./web" / "./commands"）から相対 import（動的 import() や export ... from を含む）で到達可能なディレクトリ内ソースを収集する。
 * ビルド成果物に含まれるコードのみを対象とし、テストやツール、エントリから参照されないファイルは除外する。
 */
function pluginSources(dir: string, entries: readonly string[]): string[] {
  const root = resolve(dir) + sep;
  const seen = new Set<string>();
  const queue = entries.filter((f) => existsSync(f)).map((f) => resolve(f));
  const out: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (statSync(file).size > MAX_SOURCE) continue;
    const text = readFileSync(file, "utf8");
    out.push(text);
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
      const next = resolveImport(file, m[1]!);
      if (next && next.startsWith(root) && !next.includes(`${sep}node_modules${sep}`)) queue.push(next);
    }
  }
  return out;
}

/** stdWebFeaturesOf の解析入力（シナリオ、UI 設定、データディレクトリ、カスタムプラグイン）。 */
export interface StdWebUsage {
  /** パース済みシナリオ一覧（下書きを除く）。 */
  scripts: Iterable<{ body: readonly Statement[] }>;
  ui?: { chat?: { dialogue?: unknown }; languages?: Record<string, { chat?: { dialogue?: unknown } } | undefined> } | undefined;
  /** プロジェクトのデータディレクトリパス（paths.data）。 */
  dataDir: string;
  /** 標準コマンド以外のプラグイン一覧（ディレクトリとビルド対象エントリ "./web" / "./commands" のファイルパス）。 */
  plugins: readonly { dir: string; entries: readonly string[] }[];
}

/**
 * プロジェクトで使用されている標準コマンドの Web 描画機能名一覧を返す（@liminalia/std の STD_WEB_FEATURES 定義順）。
 * ビルド時はこれらを初期バンドルに含め、残りは初回描画時の動的読み込みとする。
 * - 下書きを除くシナリオ内の全コマンド（本文・選択肢内の {@...} や @if / @define ブロック内を含む）
 * - カスタムプラグインのビルド対象コード内に文字列リテラルで記述された機能コマンド名（host.present 経由の呼び出し等）
 * - ui.chat.dialogue（言語別 ui.languages を含む）有効時の "chat"
 * - data/archive.json 存在時の "archive"（メニュー、おまけ、@open-screen archive 等から開く図鑑機能）
 * 静的検出から漏れた場合でも描画不能にはならず、初回描画時に遅延読み込みされる。
 */
export function stdWebFeaturesOf(u: StdWebUsage): StdWebFeature[] {
  const used = new Set<StdWebFeature>();
  const add = (name: string) => {
    const f = STD_WEB_FEATURE_OF.get(name);
    if (f) used.add(f);
  };
  for (const script of u.scripts) for (const name of commandNames(script.body)) add(name);
  const dialogue = (ui: { chat?: { dialogue?: unknown } } | undefined) => ui?.chat?.dialogue === true;
  if (dialogue(u.ui) || Object.values(u.ui?.languages ?? {}).some(dialogue)) used.add("chat");
  if (existsSync(join(u.dataDir, ARCHIVE_FILE))) used.add("archive");
  for (const plugin of u.plugins) {
    for (const text of pluginSources(plugin.dir, plugin.entries)) {
      // 文字列リテラル（"..." / '...' / `...`）として記述されたコマンド名を抽出する
      for (const m of text.matchAll(/["'`]([a-z][a-z-]*)["'`]/g)) add(m[1]!);
    }
  }
  return STD_WEB_FEATURE_NAMES.filter((f) => used.has(f));
}
