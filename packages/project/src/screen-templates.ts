import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PluginScreens } from "@liminalia/lang";

/**
 * カスタム画面テンプレート（liminalia.json の ui.templates）の診断に必要なプロジェクト側情報を収集するモジュール（@liminalia/project/screen-templates）。
 * プラグインによる画面差し替え情報（pluginScreens）を抽出し、テンプレート本体はカスタム CSS と同じく projectFileReader で読み取る。
 *
 * プラグインの "./web" エントリ（@liminalia/web の WebPlugin）はブラウザ専用コードを含むため Node.js で実行せず、ソース文字列から静的解析する。
 * lim check、Studio、VS Code 拡張が、ui.templates の設定がプラグインの screens.* 等で上書きされて無効になっていないか警告するために使う（@liminalia/lang の checkScreenTemplates）。
 *
 * 抽出対象はランタイムの replacedScreens（@liminalia/web の ui-probe.ts）と同様に system、title、splash、screens.* とし、
 * テーマ配下（themes.<名前>）の差し替えはそのテーマ選択時のみ有効なため分離して返す。
 * 解析対象はオブジェクトリテラル直書き（例: `{ name: "x", screens: { confirm(api) { ... } } }`）のみで、別変数参照や動的なプロパティ追加は誤検知を避けるため対象外とする。
 */

/** オブジェクトリテラル（`{ ... }`）1 階層分の構造。 */
interface Frame {
  /** このオブジェクトが代入されているプロパティ名（関数本体ブロックなどの場合は null）。 */
  name: string | null;
  keys: Set<string>;
  children: Frame[];
  parent: Frame | null;
}

/** 波括弧の対応を正確に辿れるよう、ソース内の文字列リテラル・テンプレートリテラル・コメントを空白化する。 */
function blank(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      // 通常の文字列リテラルはプロパティ名（"confirm": など）として読めるよう中身を残し、テンプレートリテラルは中身ごと空白に置換する
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
      const body = source.slice(i + 1, j);
      out += c === "`" ? ` ${body.replace(/[^\n]/g, " ")} ` : `"${body.replace(/[{}()[\]"'`]/g, " ")}"`;
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const TOKEN = /"[^"\n]*"|[A-Za-z_$][\w$]*|\.\.\.|=>|[{}()[\],:;?=]/g;

/** ソース文字列からオブジェクトリテラルの階層ツリーを構築する。`{` または `,` の直後にあり、`:`・`(`・`,`・`}` が続くトークンをキー名とみなす。 */
function frames(source: string): Frame {
  const root: Frame = { name: null, keys: new Set(), children: [], parent: null };
  const tokens = [...blank(source).matchAll(TOKEN)].map((m) => m[0]);
  // 括弧のネスト管理スタック（`{` は Frame を積み、`(` と `[` はキー抽出を抑止する）
  const stack: ({ kind: "{"; frame: Frame } | { kind: "(" | "[" })[] = [{ kind: "{", frame: root }];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const top = stack.at(-1)!;
    if (t === "{") {
      // プロパティ値のオブジェクト（`name: { ... }`）ならキー名を保持し、関数本体（`) {` や `=> {`）は名前なしとする
      const prev = tokens[i - 1];
      const owner = prev === ":" ? tokens[i - 2] : undefined;
      const parent = [...stack].reverse().find((s): s is { kind: "{"; frame: Frame } => s.kind === "{")!.frame;
      const frame: Frame = { name: owner ? owner.replace(/^"|"$/g, "") : null, keys: new Set(), children: [], parent };
      parent.children.push(frame);
      stack.push({ kind: "{", frame });
      continue;
    }
    if (t === "(" || t === "[") {
      stack.push({ kind: t });
      continue;
    }
    if (t === "}" || t === ")" || t === "]") {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (top.kind !== "{") continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if ((prev === "{" || prev === ",") && /^("|[A-Za-z_$])/.test(t) && (next === ":" || next === "(" || next === "," || next === "}")) top.frame.keys.add(t.replace(/^"|"$/g, ""));
  }
  return root;
}

/** WebPlugin 固有のプロパティ名集合（単なるデータオブジェクト `{ name, title }` 等をプラグイン定義と誤認しないための判定用）。 */
const WEB_PLUGIN_KEYS: ReadonlySet<string> = new Set(["screens", "system", "themes", "extensions", "splash", "endSplash", "setup", "ready", "transitions", "slotMeta", "slotChapter"]);

/** オブジェクト階層から差し替え対象の画面名（system、title、splash、screens.<画面>）を列挙する。 */
function replacesOf(frame: Frame): string[] {
  const out: string[] = [];
  for (const k of ["system", "title", "splash"]) if (frame.keys.has(k)) out.push(k);
  for (const child of frame.children) if (child.name === "screens" && frame.keys.has("screens")) for (const k of child.keys) out.push(`screens.${k}`);
  return out;
}

/** プラグインの "./web" エントリのソースコードから、差し替え対象の画面一覧を抽出する。 */
export function webPluginScreens(source: string): { replaces: string[]; themes: Record<string, string[]> } {
  const replaces = new Set<string>();
  const themes: Record<string, string[]> = {};
  const walk = (frame: Frame, inTheme: boolean) => {
    // name と WebPlugin 固有キーを直接持つオブジェクトをプラグイン定義とみなす（themes 配下は別枠で収集）
    if (!inTheme && frame.keys.has("name") && [...WEB_PLUGIN_KEYS].some((k) => frame.keys.has(k))) for (const r of replacesOf(frame)) replaces.add(r);
    for (const child of frame.children) {
      if (!inTheme && child.name === "themes" && frame.keys.has("themes")) {
        for (const theme of child.children) if (theme.name !== null && child.keys.has(theme.name)) (themes[theme.name] ??= []).push(...replacesOf(theme).filter((r) => r !== "system"));
        continue;
      }
      walk(child, inTheme);
    }
  };
  walk(frames(source), false);
  return { replaces: [...replaces], themes };
}

/** プラグインディレクトリの package.json から "./web" エントリのファイルパスを解決する（未定義・読み取り失敗時は null）。 */
function webEntry(dir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")) as { exports?: Record<string, string | { import?: string; default?: string }> };
    const target = pkg.exports?.["./web"];
    const path = typeof target === "string" ? target : (target?.import ?? target?.default);
    return path ? resolve(dir, path) : null;
  } catch {
    // package.json の欠落や構文エラーは plugin-load 診断で別途報告されるため null を返す
    return null;
  }
}

/** "./plugins/x" や絶対パスならプロジェクト相対、それ以外はパッケージ名としてディレクトリを解決する（未検出時は null）。 */
function pluginDir(root: string, spec: string): string | null {
  if (spec.startsWith(".") || isAbsolute(spec)) return resolve(root, spec);
  try {
    return dirname(createRequire(join(root, "package.json")).resolve(`${spec}/package.json`));
  } catch {
    // 未検出のプラグインは plugin-load 診断で別途報告されるため null を返す
    return null;
  }
}

/**
 * プロジェクトのプラグイン群（liminalia.json の plugins）が差し替える画面一覧を返す（読み取れないプラグインはスキップ）。
 * lim check、Studio、VS Code 拡張で結果を一致させるため、ロード済みインスタンスではなく liminalia.json の記述からソースを静的解析する。
 */
export function pluginScreens(root: string, specs: readonly unknown[] | undefined): PluginScreens[] {
  const out: PluginScreens[] = [];
  for (const spec of specs ?? []) {
    if (typeof spec !== "string") continue;
    const dir = pluginDir(root, spec);
    if (dir === null) continue;
    const entry = webEntry(dir);
    if (entry === null || !existsSync(entry)) continue;
    let source: string;
    try {
      source = readFileSync(entry, "utf8");
    } catch {
      // エントリファイルが読み取れない場合は差し替え不明としてスキップする（読み込みエラー自体は plugin-load が報告する）
      continue;
    }
    const { replaces, themes } = webPluginScreens(source);
    if (replaces.length > 0 || Object.keys(themes).length > 0) out.push({ plugin: spec, replaces, ...(Object.keys(themes).length > 0 ? { themes } : {}) });
  }
  return out;
}