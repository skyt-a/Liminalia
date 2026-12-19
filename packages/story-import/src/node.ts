// Node.js 専用エントリポイント（ファイル I/O を伴うプロジェクトインポート処理）。ブラウザ環境で動作する純粋変換 API は @liminalia/story-import から公開する。
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { collectTranslatable, mediaKindOf, parse, parseInline, plainText, translationKeyKind, updateTranslation, type Registry, type TranslationFile } from "@liminalia/lang";
import { CONFIG_FILE, listScenarioFiles, loadProject, notUtf8Scenarios, readCast, readScenarioFile, type ProjectConfig } from "@liminalia/project";
import { assetCopyReport, copyAssets, type AssetCopyResult } from "@liminalia/project/asset-copy";
import type { CommandMap } from "./commands.ts";
import type { EndMode } from "./ir.ts";
import { importInk } from "./ink.ts";
import { importRenpy, renpyLanguageCode, type RenpyResult, type RenpyTranslation } from "./renpy.ts";
import { importTwine } from "./twine.ts";
import { englishStory } from "./ir.ts";
import { recheck, storyReport, type StoryCheck } from "./report.ts";
import { limFileName, type StoryImportResult } from "./session.ts";
import { importYarn } from "./yarn.ts";

export * from "./index.ts";

export type StoryKind = "ink" | "yarn" | "renpy" | "twine";

export interface StoryProjectOptions {
  /** 出力する `.lim` ファイルのベース名（Ink、Twine、または単一ファイルの Yarn インポート時に使用）。 */
  name?: string;
  end?: EndMode;
  /** インポート生成物以外の既存 `.lim` ファイルも強制的に上書きする。 */
  force?: boolean;
  /** 変換後 `.lim` の再パース検証に使用するコマンドレジストリ（組み込み＋プラグイン）。 */
  registry: Registry;
  /** Ren'Py シナリオが参照するアセット（`game/images` や `game/audio` 等）をプロジェクトのアセットディレクトリへコピーするか。デフォルトは `true`（`lim import-renpy --no-assets` で無効化）。 */
  assets?: boolean;
}

export interface StoryProjectResult {
  result: StoryImportResult;
  report: string;
  reportPath: string;
  written: string[];
  /** 上書きを拒否した `.lim` ファイル名一覧（インポート生成ヘッダを持たない既存ファイル）。 */
  refused: string[];
  /** アセットのコピー結果（Ren'Py インポート時のみ。未実行時は `null`）。 */
  assets: AssetCopyResult | null;
  /** Ren'Py の `translate` ブロックから生成した翻訳ファイル情報（言語コード、出力パス、翻訳済み項目数、全項目数）。 */
  translations: { language: string; file: string; filled: number; total: number }[];
  /** 生成した `.lim` の再パース時の構文エラーおよびコマンド検証エラー。 */
  check: StoryCheck;
  /** 未対応構文、手作業対応項目、構文エラー、コマンド検証エラーがすべて 0 件であれば `true`。 */
  ok: boolean;
}

/** レポートに表示するインポート元フォーマット名。 */
export const STORY_LABELS: Record<StoryKind, string> = { ink: "Ink", yarn: "Yarn Spinner", renpy: "Ren'Py", twine: "Twine" };

/** ディレクトリ走査時に対象とするソースファイルの拡張子。 */
const SOURCE_EXTENSIONS: Record<Exclude<StoryKind, "ink">, readonly string[]> = { yarn: [".yarn"], renpy: [".rpy"], twine: [".twee", ".tw"] };

/** インポート時に付与する `.lim` 先頭行ヘッダ（`convertedHeader` の日英両形式）の正規表現。安全な上書き可否の判定に使用する。 */
const MARK = /^\/\/ (?:.* から lim import-(ink|yarn|renpy|twine) で変換|Converted from .* with lim import-(ink|yarn|renpy|twine))$/;

/** `liminalia.json` からフォーマット別のカスタムコマンドマッピング（`import.ink.commands` / `import.yarn.commands`）を取得する。 */
function commandsOf(config: ProjectConfig, kind: StoryKind): CommandMap {
  return kind === "ink" || kind === "yarn" ? (config.import?.[kind]?.commands ?? {}) : {};
}

/** 入力パス群から対象ファイルを収集する（ディレクトリ指定時は `ext` に一致するファイルを再帰列挙）。`name` はレポート表示用の相対パスまたはファイル名。 */
function sourceFiles(inputs: readonly string[], ext: readonly string[]): { path: string; name: string }[] {
  const out: { path: string; name: string }[] = [];
  const walk = (p: string, root: string) => {
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p).sort()) walk(join(p, f), root);
    } else if (ext.some((e) => p.endsWith(e))) out.push({ path: p, name: relative(root, p).split(sep).join("/") });
  };
  for (const i of inputs) {
    if (!existsSync(i)) throw new Error(`${i} がありません`);
    if (statSync(i).isDirectory()) walk(i, i);
    else out.push({ path: i, name: basename(i) });
  }
  return out;
}

/**
 * 外部ツール（Ink / Yarn Spinner / Ren'Py / Twine）のシナリオを読み込み、プロジェクトのシナリオディレクトリへ `.lim` を書き出す。
 * 検出した話者を `cast.json` の `speakers` に、変数の初期値を `liminalia.json` の `variables` に追記し（既存エントリは維持）、
 * `<シナリオ親ディレクトリ>/<kind>-import-report.md` にインポートレポートを出力する。
 */
export function importStoryProject(dir: string, kind: StoryKind, inputs: readonly string[], o: StoryProjectOptions): StoryProjectResult {
  const project = loadProject(dir);
  const cast = readCast(project);
  const base = { speakers: cast.speakers, commands: commandsOf(project.config, kind), ...(o.end ? { end: o.end } : {}), ...(o.name ? { name: o.name } : {}) };
  let result: StoryImportResult;
  /** Ren'Py プロジェクトの `game/` ディレクトリパス（アセットコピーと翻訳取り込みの起点）。 */
  let game: string | null = null;
  if (kind === "ink") {
    if (inputs.length !== 1) throw new Error("Ink は始まりのファイルを一つ指定します（INCLUDE のファイルは自動で読み込みます）");
    const main = resolve(inputs[0]!);
    if (!existsSync(main)) throw new Error(`${inputs[0]} がありません`);
    const root = realpathSync(dirname(main));
    result = importInk(readFileSync(main, "utf8"), {
      ...base,
      file: basename(main),
      include: (path) => {
        // セキュリティ上、INCLUDE 先はエントリファイルのディレクトリ配下のみ許可する
        const full = resolve(dirname(main), path);
        if (!existsSync(full)) return null;
        const real = realpathSync(full);
        if (real !== root && !real.startsWith(root + sep)) return null;
        return readFileSync(real, "utf8");
      },
    });
  } else {
    const ext = SOURCE_EXTENSIONS[kind];
    const files = sourceFiles(inputs, ext);
    if (files.length === 0) throw new Error(`${ext.join("・")} のファイルがありません`);
    const sources = files.map((f) => ({ file: f.name, text: readFileSync(f.path, "utf8") }));
    if (kind === "twine") {
      // 複数の Twee ファイルに分割されていても、全パッセージを単一のストーリーとして連結し1つの .lim に出力する
      if (sources.length > 1) base.name ??= limFileName(sources[0]!.file);
      result = importTwine(sources.map((x) => x.text).join("\n"), { ...base, file: sources[0]!.file });
    } else if (kind === "yarn") result = importYarn(sources, base);
    else {
      // Ren'Py が自動登録する画像（game/images）と音声（game/audio）の実ファイルパス対応表を渡す
      game = renpyGameDir(inputs);
      result = importRenpy(sources, { ...base, ...(game ? { imageFiles: renpyFiles(join(game, "images"), (f) => f.toLowerCase()), audioFiles: renpyFiles(join(game, "audio"), audioName) } : {}) });
    }
  }
  /** インポートで抽出されたキャスト定義（Ren'Py の立ち絵）。 */
  const newCast = "cast" in result ? (result.cast as Record<string, unknown>) : {};

  const written: string[] = [];
  const refused: string[] = [];
  for (const f of result.files) {
    const path = join(project.paths.scenario, `${f.name}.lim`);
    if (existsSync(path) && !o.force && !MARK.test(readFileSync(path, "utf8").split("\n")[0] ?? "")) {
      refused.push(`${f.name}.lim`);
      continue;
    }
    writeFileSync(path, f.text);
    written.push(`${f.name}.lim`);
  }
  // cast.json と liminalia.json に新規の話者・キャスト・変数をマージする（既存定義は上書きしない）
  const castNames = Object.keys(newCast).filter((n) => !(n in cast.cast));
  if (result.newSpeakers.length > 0 || castNames.length > 0) {
    const raw = existsSync(project.paths.cast) ? (JSON.parse(readFileSync(project.paths.cast, "utf8")) as Record<string, unknown>) : { cast: {} };
    raw.speakers = [...cast.speakers, ...result.newSpeakers];
    raw.cast = { ...((raw.cast as Record<string, unknown> | undefined) ?? {}), ...Object.fromEntries(castNames.map((n) => [n, newCast[n]])) };
    writeFileSync(project.paths.cast, `${JSON.stringify(raw, null, 2)}\n`);
  }
  const configPath = join(project.root, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configPath, "utf8")) as ProjectConfig;
  const vars = { ...(config.variables ?? {}) };
  let added = 0;
  for (const [k, v] of Object.entries(result.variables)) {
    if (k in vars) continue;
    vars[k] = v;
    added++;
  }
  if (added > 0) writeFileSync(configPath, `${JSON.stringify({ ...config, variables: vars }, null, 2)}\n`);

  const speakers = [...cast.speakers, ...result.newSpeakers];
  const check = recheck(result, o.registry, speakers);
  const label = STORY_LABELS[kind];
  let report = storyReport(label, result, check);
  if (refused.length > 0) report += `\n## 上書きしなかったファイル\n\n${refused.map((f) => `- ${f}（lim import-${kind} で作ったものではありません。--force で上書きします）`).join("\n")}\n`;

  // Ren'Py のアセットコピーと翻訳ファイルの生成
  let assets: AssetCopyResult | null = null;
  const translations: StoryProjectResult["translations"] = [];
  if (kind === "renpy") {
    const r = result as RenpyResult;
    const names = r.assets.map((a) => ({ name: a.name, to: `${a.folder}/${a.path}` }));
    if (o.assets !== false && game) {
      const root = game;
      assets = copyAssets(
        root,
        project.paths.assets,
        r.assets.map((a) => ({ from: renpySourcePath(root, a.from ?? a.path, a.folder), to: `${a.folder}/${a.path}` })),
      );
      report += assetCopyReport(assets, names);
    } else if (r.assets.length > 0) report += `\n## 素材\n\n- 素材はコピーしていません（${o.assets === false ? "--no-assets" : "game/ のフォルダが分からないため"}）。台本は次の名前で素材を使います\n\n${names.map((n) => `- ${n.name} → ${n.to}`).join("\n")}\n`;
    if (r.translations.length > 0) {
      const lines: string[] = ["", "## 訳（translate）", ""];
      for (const t of r.translations) {
        const made = writeRenpyTranslation(project.root, t, o.registry, speakers);
        if (typeof made === "string") lines.push(`- ${t.language}: ${made}`);
        else {
          translations.push(made);
          lines.push(`- ${t.language} → ${made.file}: ${made.total} 項目のうち ${made.filled} 項目に訳を入れました`);
        }
      }
      report += `${lines.join("\n")}\n`;
    }
  }

  const reportPath = join(project.paths.scenario, "..", `${kind}-import-report.md`);
  writeFileSync(reportPath, report);
  const ok = result.totals.generic === 0 && result.totals.manual === 0 && check.syntaxErrors.length === 0 && check.checkErrors.length === 0 && refused.length === 0;
  return { result, report, reportPath, written, refused, assets, translations, check, ok };
}

// ---- Ren'Py プロジェクトの検出 ----

/** Ren'Py プロジェクトのメタ情報（`lim new --from-renpy` および Studio のプロジェクト新規作成で使用）。 */
export interface RenpyGameInfo {
  /** プロジェクトのルートディレクトリ（`game/` の親ディレクトリ）。 */
  root: string;
  /** `game/` ディレクトリのパス。 */
  game: string;
  /** `config.name` から抽出したタイトル（未定義時はプロジェクトディレクトリ名）。 */
  title: string;
  /** `gui.init(幅, 高さ)` 等から取得した画面解像度（未検出時は `null`）。 */
  screen: { width: number; height: number } | null;
  /** シナリオにひらがな・カタカナが含まれない英語プロジェクトか。 */
  english: boolean;
}

/** `game/` 配下の `.rpy` ファイル一覧を相対パスで返す（`tl/` 翻訳ディレクトリと隠しディレクトリは除外）。 */
function renpyScripts(game: string): string[] {
  let all: string[];
  try {
    all = readdirSync(game, { recursive: true, encoding: "utf8" }) as string[];
  } catch {
    // 読み取り不能なディレクトリは .rpy なしとして扱う
    return [];
  }
  return all
    .map((p) => p.split(sep).join("/"))
    .filter((p) => p.endsWith(".rpy") && !p.split("/").some((part) => part.startsWith(".")) && !/^tl\//.test(p))
    .sort();
}

/**
 * 指定パスが Ren'Py プロジェクト（`game/` 配下に `.rpy` を持つ構成）かを判定し、メタ情報を返す。プロジェクトルートまたは `game/` ディレクトリ自体の指定を受け付ける。
 * タイトルは `config.name`（`_("...")` / `"..."` 両対応）、画面解像度は `gui.init(w, h)` または `config.screen_width` / `config.screen_height` から抽出する。
 */
export function renpyGame(picked: string): RenpyGameInfo | null {
  const dir = resolve(picked);
  const candidates = [dir, ...(basename(dir) === "game" ? [dirname(dir)] : [])];
  for (const root of candidates) {
    const game = join(root, "game");
    if (!existsSync(game) || !statSync(game).isDirectory()) continue;
    const scripts = renpyScripts(game);
    if (scripts.length === 0) continue;
    const texts = scripts.map((f) => readFileSync(join(game, f), "utf8"));
    let title: string | null = null;
    let screen: RenpyGameInfo["screen"] = null;
    for (const t of texts) {
      // `define config.name = _("...")` に加え、`init python:` ブロック内の `config.name = "..."` にも対応する
      title ??= /^\s*(?:define\s+)?config\.name\s*=\s*(?:_\(\s*)?(["'])(.*?)\1/m.exec(t)?.[2]?.trim() || null;
      const m = /\bgui\.init\(\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(t) ?? /config\.screen_width\s*=\s*(\d+)[\s\S]*?config\.screen_height\s*=\s*(\d+)/.exec(t);
      if (!screen && m) {
        const [width, height] = [Number(m[1]), Number(m[2])];
        if (width >= 320 && height >= 320 && width <= 7680 && height <= 7680) screen = { width, height };
      }
    }
    return { root, game, title: title ?? basename(root), screen, english: englishStory(...texts) };
  }
  return null;
}

// ---- Ink / Yarn Spinner / Twine プロジェクトの検出 ----

/** Ink / Yarn Spinner / Twine ソースのメタ情報（`lim new --from-ink` 等および Studio のプロジェクト新規作成で使用）。 */
export interface StorySourceInfo {
  /** 指定されたファイルまたはディレクトリの絶対パス。 */
  root: string;
  /** `importStoryProject` に渡す入力ファイル配列（Ink はエントリファイル1件、Yarn Spinner と Twine は検出した全ファイル）。 */
  inputs: string[];
  /** 抽出したタイトル（Twine は `StoryTitle` パッセージ、Ink は先頭の `# title:` タグ、未定義時はファイル名またはディレクトリ名）。 */
  title: string;
  /** シナリオにひらがな・カタカナが含まれない英語プロジェクトか。 */
  english: boolean;
}

/** 走査対象外とするディレクトリ名（Unity プロジェクト等を選択した際にビルド成果物やキャッシュを除外するため）。 */
const SKIP_DIRS = new Set(["node_modules", "Library", "Temp", "Logs", "obj", "Build", "Builds"]);

/** ディレクトリ配下から拡張子 `ext` のファイルを再帰検索し絶対パス配列で返す（隠しファイル・ディレクトリと `SKIP_DIRS` は除外）。 */
function findFiles(dir: string, ext: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      // 権限不足等で読み取れないディレクトリはスキップする
      return;
    }
    for (const name of names) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const p = join(d, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        // 走査中に削除されたファイルやリンク切れのシンボリックリンクはスキップする
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (ext.some((e) => name.toLowerCase().endsWith(e))) out.push(p);
    }
  };
  walk(dir);
  return out;
}

const STEM = (p: string) => basename(p).replace(/\.[^.]+$/, "");

/**
 * 指定パスから Ink / Yarn Spinner / Twine のインポート元情報を検出する。
 * ファイル指定時はそのファイルを、ディレクトリ指定時は配下の対象ファイル（Ink は他から `INCLUDE` されていないエントリファイル）を使用する。対象ファイルが無ければ `null`。
 */
export function storySource(kind: Exclude<StoryKind, "renpy">, picked: string): StorySourceInfo | null {
  const root = resolve(picked);
  if (!existsSync(root)) return null;
  const ext = kind === "ink" ? [".ink"] : SOURCE_EXTENSIONS[kind];
  const isDir = statSync(root).isDirectory();
  const files = isDir ? findFiles(root, ext) : ext.some((e) => root.toLowerCase().endsWith(e)) ? [root] : [];
  if (files.length === 0) return null;
  const texts = new Map(files.map((f) => [f, readFileSync(f, "utf8")] as const));
  // Yarn Spinner と Twine は SKIP_DIRS 除外済みのファイル一覧をそのまま渡す（ディレクトリごと渡すとビルド成果物まで走査されるのを防ぐため）
  let inputs: string[] = files;
  let title: string | null = null;
  if (kind === "ink") {
    // エントリファイルの特定: 他ファイルから INCLUDE されていないファイルを選ぶ（複数ある場合は main / story を優先し、無ければ辞書順先頭）
    const included = new Set<string>();
    for (const [f, t] of texts) for (const m of t.matchAll(/^\s*INCLUDE\s+(.+?)\s*$/gm)) included.add(resolve(dirname(f), m[1]!));
    const tops = files.filter((f) => !included.has(f));
    const main = isDir ? (tops.find((f) => /^(main|story)$/i.test(STEM(f))) ?? tops[0] ?? files[0]!) : root;
    inputs = [main];
    title = /^\s*#\s*title\s*:\s*(.+?)\s*$/im.exec(texts.get(main) ?? "")?.[1] ?? null;
  } else if (kind === "twine") {
    for (const t of texts.values()) {
      title ??= /^::\s*StoryTitle\s*(?:\[[^\]]*\]\s*)?(?:\{[^}]*\}\s*)?\r?\n\s*(.+?)\s*$/m.exec(t)?.[1] ?? null;
    }
  }
  return { root, inputs, title: title ?? (isDir ? basename(root) : STEM(root)), english: englishStory(...texts.values()) };
}

// ---- Ren'Py のアセット解決と翻訳取り込み ----

/**
 * 入力パスから Ren'Py の `game/` ディレクトリを探索する。
 * 指定ディレクトリ（ファイル指定時はその親）から最大3階層上まで辿り、`game/` サブディレクトリ、ディレクトリ名 `game`、
 * または `images` / `audio` を持つディレクトリを検出する。見つからなければ `null`。
 */
function renpyGameDir(inputs: readonly string[]): string | null {
  for (const input of inputs) {
    let dir = resolve(input);
    if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
    if (existsSync(join(dir, "game")) && statSync(join(dir, "game")).isDirectory()) return join(dir, "game");
    for (let up = 0; up < 4; up++) {
      if (basename(dir) === "game" || existsSync(join(dir, "images")) || existsSync(join(dir, "audio"))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

/** ファイルベース名を Ren'Py の `audio.*` 自動登録識別子（小文字化し、英数字と `_` 以外を `_` に置換）に変換する。 */
const audioName = (stem: string) => stem.toLowerCase().replace(/[^a-z0-9_]/g, "_");

/** アセットディレクトリ内のファイルを走査し、正規化名（ベース名を `name` で変換したキー）から相対パスへのマップを返す。同名衝突時は先出優先。 */
function renpyFiles(dir: string, name: (stem: string) => string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const rel of (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[]).sort()) {
    const path = rel.split(sep).join("/");
    if (!mediaKindOf(path) || path.split("/").some((p) => p.startsWith("."))) continue;
    const key = name(basename(path).replace(/\.[^.]+$/, ""));
    if (!out.has(key)) out.set(key, path);
  }
  return out;
}

/** シナリオ上で参照されたアセットの `game/` からの実在相対パスを解決する（直下に無ければ `images/` や `audio/` 等を探索）。 */
function renpySourcePath(game: string, from: string, folder: string): string {
  const candidates = [from, ...(folder === "backgrounds" || folder === "characters" ? [`images/${from}`] : [`audio/${from}`, `${folder === "bgm" ? "music" : folder}/${from}`])];
  return candidates.find((c) => existsSync(join(game, c))) ?? from;
}

/**
 * Ren'Py の `translate` ブロックから `lang/<言語コード>.json` を生成・更新する。
 * 変換後の `.lim` から翻訳対象エントリを抽出し（`lim i18n` と共通の `updateTranslation`）、未翻訳の項目に対して原文一致で台詞・地の文・選択肢・話者名の訳文を埋める。
 * 併せて `liminalia.json` の `languages` に対象言語を追加する。言語コードを解決できない場合やエラー時は理由文字列を返す。
 */
function writeRenpyTranslation(root: string, t: RenpyTranslation, registry: Registry, speakers: readonly string[]): { language: string; file: string; filled: number; total: number } | string {
  const project = loadProject(root);
  const code = renpyLanguageCode(t.language);
  if (!code) return `言語のコードにできないので取り込みませんでした（${t.language}。lang/<言語>.json の名前にする言語のコードが分かりません）`;
  const sourceLanguage = project.config.languages?.[0] ?? "ja";
  if (code === sourceLanguage) return `原文の言語（${code}）と同じなので取り込みませんでした`;
  const one = (text: string) => collectTranslatable(parse(text, "renpy-tl", { speakers }))[0];
  const lineMap = new Map<string, string>();
  for (const l of t.lines) {
    const a = one(l.source);
    const b = one(l.text);
    if (a && b) lineMap.set(`${a.speaker ?? ""}\u0000${a.source}`, b.source);
  }
  const option = (text: string) => one(`@choice\n  - ${text} -> #renpy_tl\n@end\n# renpy_tl\n`)?.source;
  const optionMap = new Map<string, string>();
  const speakerNames = new Map<string, string>();
  for (const st of t.strings) {
    const a = option(st.source);
    const b = option(st.text);
    if (a && b) optionMap.set(a, b);
    const plain = plainText(parseInline(st.source).content);
    if (speakers.includes(plain)) speakerNames.set(plain, plainText(parseInline(st.text).content));
  }
  // UTF-8 として不正なシナリオファイルがある場合は文字化けした原文キーでの出力を防ぐため中断する（lim i18n と同仕様）
  const bad = notUtf8Scenarios(project.paths.scenario);
  if (bad.length > 0) return `UTF-8 で読めないシナリオファイルがあるので、訳を取り込みませんでした（${bad.map((f) => `${f.name}.lim`).join("、")}）。エディタで UTF-8 で保存し直してから、もう一度取り込みます`;
  const scripts = new Map(listScenarioFiles(project.paths.scenario).map((f) => [f.name, parse(readScenarioFile(f.path).text, f.name, { speakers })] as const));
  const path = join(project.paths.lang, `${code}.json`);
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as TranslationFile) : null;
  const { file } = updateTranslation(existing, code, scripts, speakers, { registry, project: project.config });
  let filled = 0;
  let total = 0;
  for (const [key, e] of Object.entries(file.lines ?? {})) {
    const kind = translationKeyKind(key);
    if (kind !== "line" && kind !== "option") continue;
    total++;
    if (e.text !== "") continue;
    // 選択肢直前の問いかけ行には末尾に {noclick} が付与されているため、原文照合時に除去し訳文末尾へ再付与する
    const tail = kind === "line" && e.source.endsWith("{noclick}") ? "{noclick}" : "";
    const source = tail ? e.source.slice(0, -tail.length) : e.source;
    const text = kind === "line" ? lineMap.get(`${e.speaker ?? ""}\u0000${source}`) : optionMap.get(e.source);
    if (text === undefined) continue;
    e.text = text + tail;
    filled++;
  }
  if (speakerNames.size > 0) file.speakers = { ...(file.speakers ?? {}), ...Object.fromEntries([...speakerNames].filter(([k]) => !file.speakers?.[k])) };
  mkdirSync(project.paths.lang, { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  // liminalia.json の対応言語リスト（languages）に追加する（先頭は原文言語）
  const configPath = join(project.root, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configPath, "utf8")) as ProjectConfig;
  const languages = config.languages ?? [sourceLanguage];
  if (!languages.includes(code)) writeFileSync(configPath, `${JSON.stringify({ ...config, languages: [...languages, code] }, null, 2)}\n`);
  return { language: code, file: relative(project.root, path).split(sep).join("/"), filled, total };
}
