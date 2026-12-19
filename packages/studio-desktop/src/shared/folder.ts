import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import { tr } from "./i18n.ts";

/** プロジェクト設定ファイル名（@liminalia/project の CONFIG_FILE と同一。メインプロセスはエンジン本体を読み込まないため独立定義）。 */
export const CONFIG_FILE = "liminalia.json";

/** liminalia.json の必須フィールドとエラー表示用ラベル（@liminalia/project の loadProject の検証項目に対応）。 */
const REQUIRED: { key: "id" | "title" | "entry"; label: [ja: string, en: string] }[] = [
  { key: "id", label: ["プロジェクト ID", "project id"] },
  { key: "title", label: ["タイトル", "title"] },
  { key: "entry", label: ["開始シナリオ", "first script"] },
];

/**
 * 選択されたパス（フォルダまたは liminalia.json）のプロジェクト判定結果。
 * - project: 有効な Liminalia プロジェクトフォルダ
 * - broken: liminalia.json は存在するが JSON 構文エラーまたは必須項目欠落がある
 * - inside: プロジェクト内部のサブフォルダ（scenario/ 等）が選択された（root に本来のプロジェクトルートが入る）
 * - contains: 直下に複数のプロジェクトフォルダを含む親フォルダが選択された
 * - tyrano: TyranoScript / TyranoBuilder プロジェクト（data/scenario に .ks あり。インポート新規作成が可能）
 * - renpy: Ren'Py プロジェクト（game/ に .rpy あり。インポート新規作成が可能）
 * - other: Liminalia プロジェクトと無関係なフォルダ
 * - missing: パスが存在しない（移動・削除・外部ドライブ取り外しなど）
 */
export type FolderCheck =
  | { kind: "project"; root: string; title: string; id: string; screen: { width: number; height: number } }
  | { kind: "broken"; root: string; problem: ConfigProblem }
  | { kind: "inside"; picked: string; root: string; title: string }
  | { kind: "contains"; picked: string; projects: { root: string; title: string }[] }
  | { kind: "tyrano"; picked: string; root: string; title: string; screen: { width: number; height: number } }
  | { kind: "renpy"; picked: string; root: string; title: string; screen: { width: number; height: number }; language: "ja" | "en" }
  | { kind: "other"; picked: string }
  | { kind: "missing"; picked: string };

export type ConfigProblem = { type: "json"; line: number | null; message: string } | { type: "field"; key: string; label: string };

/** liminalia.json を読み取って検証し、構文エラーや必須フィールド欠落があれば問題詳細を返す。 */
export function readConfig(root: string): { ok: true; config: Record<string, unknown> } | { ok: false; problem: ConfigProblem } {
  const text = readFileSync(join(root, CONFIG_FILE), "utf8");
  let config: unknown;
  try {
    config = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { ok: false, problem: { type: "json", line: jsonErrorLine(text, e), message: e instanceof Error ? e.message : String(e) } };
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return { ok: false, problem: { type: "json", line: 1, message: tr("設定ファイル全体が { と } で囲まれた形式になっていません", "The settings file must be wrapped in { and }") } };
  const record = config as Record<string, unknown>;
  for (const { key, label } of REQUIRED) {
    if (typeof record[key] !== "string" || record[key] === "") return { ok: false, problem: { type: "field", key, label: tr(...label) } };
  }
  return { ok: true, config: record };
}

/** JSON.parse の例外メッセージ（`position 123` や `line 4`）からエラー発生行番号（1 始まり）を算出する（特定不能時は null）。 */
export function jsonErrorLine(text: string, e: unknown): number | null {
  const message = e instanceof Error ? e.message : String(e);
  const line = /line (\d+)/.exec(message);
  if (line) return Number(line[1]);
  const position = /position (\d+)/.exec(message);
  if (position) return text.slice(0, Number(position[1])).split("\n").length;
  return null;
}

function titleOf(root: string): string {
  const r = readConfig(root);
  return r.ok ? String(r.config.title) : basename(root);
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const hasConfig = (dir: string) => existsSync(join(dir, CONFIG_FILE)) && statSync(join(dir, CONFIG_FILE)).isFile();

export function inspectFolder(input: string): FolderCheck {
  const picked = resolve(input);
  if (!existsSync(picked)) return { kind: "missing", picked };
  // liminalia.json ファイル自体が直接指定された場合（ダブルクリックやドロップ）はその親フォルダを対象とする
  const dir = isDir(picked) ? picked : basename(picked) === CONFIG_FILE ? dirname(picked) : null;
  if (!dir) return { kind: "other", picked };

  if (hasConfig(dir)) {
    const r = readConfig(dir);
    if (!r.ok) return { kind: "broken", root: dir, problem: r.problem };
    const screen = r.config.screen as { width?: unknown; height?: unknown } | undefined;
    const size = typeof screen?.width === "number" && typeof screen.height === "number" ? { width: screen.width, height: screen.height } : { width: 1280, height: 720 };
    return { kind: "project", root: dir, title: String(r.config.title), id: String(r.config.id), screen: size };
  }

  // プロジェクト内部のサブフォルダ（scenario/ や assets/backgrounds/ 等）が選択されたか親階層をたどって確認する
  const top = parse(dir).root;
  for (let up = dirname(dir); up !== dir && up.length >= top.length; up = dirname(up)) {
    if (hasConfig(up)) return { kind: "inside", picked: dir, root: up, title: titleOf(up) };
    if (up === top) break;
  }

  // 直下にプロジェクトフォルダを含む親フォルダが選択されたか確認する
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    // 読み取れないディレクトリはプロジェクト無関係として扱う
  }
  const projects = entries
    .filter((name) => !name.startsWith("."))
    .map((name) => join(dir, name))
    .filter((p) => isDir(p) && hasConfig(p))
    .map((root) => ({ root, title: titleOf(root) }))
    .sort((a, b) => a.title.localeCompare(b.title, "ja"));
  if (projects.length > 0) return { kind: "contains", picked: dir, projects };
  const tyrano = tyranoProject(dir);
  if (tyrano) return { kind: "tyrano", picked: dir, ...tyrano };
  const renpy = renpyProject(dir);
  if (renpy) return { kind: "renpy", picked: dir, ...renpy };
  return { kind: "other", picked: dir };
}

/** 指定ディレクトリ直下に `.ks` ファイルが存在するか判定する。 */
const hasKs = (dir: string) => {
  try {
    return statSync(dir).isDirectory() && readdirSync(dir).some((f) => f.endsWith(".ks"));
  } catch {
    // 読み取れないディレクトリは該当ファイルなしとして扱う
    return false;
  }
};

/**
 * 指定パスが TyranoScript / TyranoBuilder プロジェクト（`data/scenario` に `.ks` を含む）か判定する（`data` や `data/scenario` 直指定も許容）。
 * タイトルと画面解像度は `data/system/Config.tjs` から抽出する（@liminalia/ks-import の readTyranoConfig と同等の軽量実装）。
 */
export function tyranoProject(picked: string): { root: string; title: string; screen: { width: number; height: number } } | null {
  const dir = resolve(picked);
  const candidates = [dir, ...(basename(dir) === "data" ? [dirname(dir)] : []), ...(basename(dir) === "scenario" && basename(dirname(dir)) === "data" ? [dirname(dirname(dir))] : [])];
  const root = candidates.find((c) => hasKs(join(c, "data", "scenario")));
  if (!root) return null;
  const config = new Map<string, string>();
  try {
    for (const line of readFileSync(join(root, "data", "system", "Config.tjs"), "utf8").split("\n")) {
      const m = /^;\s*([\w.]+)\s*=\s*(.*?)\s*(?:\/\/.*)?$/.exec(line.trim());
      if (m) config.set(m[1]!, m[2]!.replace(/"/g, ""));
    }
  } catch {
    // Config.tjs を読み取れない場合はフォルダ名とデフォルト解像度を使用する
  }
  const size = (key: string, fallback: number) => {
    const n = Number(config.get(key));
    return Number.isInteger(n) && n >= 320 && n <= 7680 ? n : fallback;
  };
  return { root, title: config.get("System.title") || basename(root), screen: { width: size("scWidth", 1280), height: size("scHeight", 720) } };
}

/**
 * 指定パスが Ren'Py プロジェクト（`game/` 配下に翻訳 `tl/` 以外の `.rpy` を含む）か判定する（`game/` 直指定も許容）。
 * タイトルは `config.name`、解像度は `gui.init` または `config.screen_width/height` から抽出し、シナリオに日本語仮名がなければ英語と判定する
 * （@liminalia/story-import の renpyGame と同等の軽量実装）。
 */
export function renpyProject(picked: string): { root: string; title: string; screen: { width: number; height: number }; language: "ja" | "en" } | null {
  const dir = resolve(picked);
  for (const root of [dir, ...(basename(dir) === "game" ? [dirname(dir)] : [])]) {
    const game = join(root, "game");
    if (!isDir(game)) continue;
    let files: string[];
    try {
      files = (readdirSync(game, { recursive: true, encoding: "utf8" }) as string[])
        .map((p) => p.split(/[\\/]/).join("/"))
        .filter((p) => p.endsWith(".rpy") && !p.split("/").some((part) => part.startsWith(".")) && !p.startsWith("tl/"));
    } catch {
      // 読み取れないディレクトリはスキップする
      continue;
    }
    if (files.length === 0) continue;
    let title: string | null = null;
    let screen: { width: number; height: number } | null = null;
    let kana = false;
    for (const f of files) {
      let t: string;
      try {
        t = readFileSync(join(game, f), "utf8");
      } catch {
        // 読み取れないファイルはスキップする
        continue;
      }
      title ??= /^\s*(?:define\s+)?config\.name\s*=\s*(?:_\(\s*)?(["'])(.*?)\1/m.exec(t)?.[2]?.trim() || null;
      const m = /\bgui\.init\(\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(t) ?? /config\.screen_width\s*=\s*(\d+)[\s\S]*?config\.screen_height\s*=\s*(\d+)/.exec(t);
      if (!screen && m) {
        const [width, height] = [Number(m[1]), Number(m[2])];
        if (width >= 320 && height >= 320 && width <= 7680 && height <= 7680) screen = { width, height };
      }
      kana ||= /[\u3040-\u30ff]/.test(t);
    }
    return { root, title: title ?? basename(root), screen: screen ?? { width: 1280, height: 720 }, language: kana ? "ja" : "en" };
  }
  return null;
}

/** 再帰探索から除外する大規模ビルド成果物・依存ディレクトリ（Unity プロジェクト等を選択した際の不要走査を防ぐ。@liminalia/story-import と共通）。 */
const SKIP_DIRS = new Set(["node_modules", "Library", "Temp", "Logs", "obj", "Build", "Builds"]);

const STORY_EXTENSIONS = { ink: [".ink"], yarn: [".yarn"], twine: [".twee", ".tw"] } as const;

/**
 * 指定パスが Ink / Yarn Spinner / Twine のシナリオファイル（またはそれを含むフォルダ）か判定する。
 * タイトルは Twine の `StoryTitle` または Ink 冒頭の `# title:`（なければファイル／フォルダ名）から抽出し、日本語仮名がなければ英語と判定する
 * （@liminalia/story-import の storySource と同等の軽量実装）。
 */
export function storyProject(kind: "ink" | "yarn" | "twine", picked: string): { root: string; title: string; screen: { width: number; height: number }; language: "ja" | "en" } | null {
  const root = resolve(picked);
  if (!existsSync(root)) return null;
  const ext: readonly string[] = STORY_EXTENSIONS[kind];
  const matches = (name: string) => ext.some((e) => name.toLowerCase().endsWith(e));
  const files: string[] = [];
  const walk = (d: string) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      // 読み取れないディレクトリはスキップする
      return;
    }
    for (const name of names) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const p = join(d, name);
      if (isDir(p)) walk(p);
      else if (matches(name)) files.push(p);
    }
  };
  const dir = isDir(root);
  if (dir) walk(root);
  else if (matches(root)) files.push(root);
  if (files.length === 0) return null;
  let title: string | null = null;
  let kana = false;
  for (const f of files) {
    let t: string;
    try {
      t = readFileSync(f, "utf8");
    } catch {
      // 読み取れないファイルはスキップする
      continue;
    }
    if (kind === "twine") title ??= /^::\s*StoryTitle\s*(?:\[[^\]]*\]\s*)?(?:\{[^}]*\}\s*)?\r?\n\s*(.+?)\s*$/m.exec(t)?.[1] ?? null;
    if (kind === "ink" && !dir) title ??= /^\s*#\s*title\s*:\s*(.+?)\s*$/im.exec(t)?.[1] ?? null;
    kana ||= /[぀-ヿ]/.test(t);
  }
  const name = dir ? basename(root) : basename(root).replace(/\.[^.]+$/, "");
  return { root, title: title ?? name, screen: { width: 1280, height: 720 }, language: kana ? "ja" : "en" };
}
