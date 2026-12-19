import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { assetNameResolver, CORE_COMMANDS, createRegistry, LFS_HEAD_BYTES, withCommandDefaults, type CommandDefaults, type DataDeclaration, type JsonSchema, type Registry } from "@liminalia/lang";
import { listPackSources, listScenarioFiles as listProjectScenarioFiles, scenarioFileEncoding } from "@liminalia/project/scenario-files";
import { pluginScreens } from "@liminalia/project/screen-templates";
import { screenTemplateRules } from "@liminalia/screens/rules";
import { combinePlugins, dataDeclarations, type CommandPlugin } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import type { CommandImpl } from "@liminalia/runtime";
import { URI } from "vscode-uri";
import type { ProjectInput, ProjectWork, ScenarioFile } from "./model.ts";

/**
 * プロジェクトディレクトリの読み込み処理（Node.js ファイルシステム操作）。
 * @liminalia/project と同じ解決規則に従うが、VS Code 拡張機能は単一ファイルにバンドルして配布するため、
 * 標準コマンド（@liminalia/std）はバンドル済みのモジュールを直接参照し、パッケージパスの解決を行わない。
 */

export const CONFIG_FILE = "liminalia.json";

export interface ProjectInfo {
  root: string;
  configFile: string;
  config: {
    entry?: unknown;
    variables?: unknown;
    languages?: string[];
    extra?: unknown;
    afterLoad?: unknown;
    ui?: unknown;
    items?: unknown;
    allowScript?: unknown;
    check?: { punctuation?: unknown; severity?: unknown; sound?: unknown };
    fmt?: { indent?: unknown; expressions?: unknown };
    commandDefaults?: unknown;
    plugins?: string[];
    paths?: Partial<Record<"scenario" | "assets" | "data" | "cast" | "lang" | "voiceLock", string>>;
    [key: string]: unknown;
  };
  paths: { scenario: string; assets: string; data: string; cast: string; lang: string; voiceLock: string };
  /** プロジェクトで使用するプラグインのディレクトリ一覧（標準コマンドは含まない）。 */
  plugins: string[];
}

/** 指定ファイルの親ディレクトリから上方向にたどり、liminalia.json のあるプロジェクトルートを探す。見つからなければ null を返す。 */
export function findProjectRoot(file: string): string | null {
  let dir = dirname(resolve(file));
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function readProjectInfo(root: string): ProjectInfo {
  const configFile = join(root, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configFile, "utf8")) as ProjectInfo["config"];
  const p = config.paths ?? {};
  const at = (v: string | undefined, d: string) => resolve(root, v ?? d);
  return {
    root,
    configFile,
    config,
    paths: { scenario: at(p.scenario, "scenario"), assets: at(p.assets, "assets"), data: at(p.data, "data"), cast: at(p.cast, "cast.json"), lang: at(p.lang, "lang"), voiceLock: at(p.voiceLock, "voice-lock.json") },
    plugins: (config.plugins ?? []).map((spec) => resolvePackageDir(root, spec)),
  };
}

/** "./plugins/x" のような相対・絶対パスはプロジェクトルート基準で解決し、それ以外はプロジェクトから見たパッケージ名として解決する。 */
function resolvePackageDir(root: string, spec: string): string {
  if (spec.startsWith(".") || isAbsolute(spec)) return resolve(root, spec);
  const require = createRequire(join(root, "package.json"));
  return dirname(require.resolve(`${spec}/package.json`));
}

/** プラグインパッケージの package.json exports から "./commands" エントリのファイルパスを解決する。未定義なら null を返す。 */
export function commandsEntry(pluginDir: string): string | null {
  const pkgFile = join(pluginDir, "package.json");
  if (!existsSync(pkgFile)) throw new Error(`プラグイン ${pluginDir} に package.json がありません`);
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { exports?: Record<string, string | { import?: string; default?: string }> };
  const target = pkg.exports?.["./commands"];
  const path = typeof target === "string" ? target : (target?.import ?? target?.default);
  return path ? resolve(pluginDir, path) : null;
}

export function readCastFile(path: string): { speakers: string[]; cast: Record<string, unknown> } {
  if (!existsSync(path)) return { speakers: [], cast: {} };
  const json = JSON.parse(readFileSync(path, "utf8")) as { speakers?: unknown; cast?: unknown };
  const speakers = Array.isArray(json.speakers) ? json.speakers.filter((s): s is string => typeof s === "string" && s !== "") : [];
  const cast = json.cast && typeof json.cast === "object" && !Array.isArray(json.cast) ? (json.cast as Record<string, unknown>) : {};
  return { speakers, cast };
}

/**
 * シナリオディレクトリ配下の .lim ファイル一覧を取得する（lim check と同様にサブディレクトリも走査し、ドット始まりのファイル・フォルダは除外）。
 * シナリオ名（"start"、"part1/chapter2" など）→ 実ファイルパスの Map を名前順で返す（@liminalia/project の listScenarioFiles を使用）。
 */
export function listScenarioFiles(dir: string): Map<string, string> {
  return new Map(listProjectScenarioFiles(dir).map((f) => [f.name, f.path]));
}

/** 指定パスがシナリオディレクトリ配下の .lim ファイルであればシナリオ名（"part1/chapter2" など）を返し、範囲外やドット始まりのパスなら null を返す。 */
export function scenarioName(dir: string, path: string): string | null {
  const rel = relative(resolve(dir), resolve(path));
  if (rel === "" || isAbsolute(rel) || !rel.endsWith(".lim")) return null;
  const parts = rel.slice(0, -".lim".length).split(/[\\/]/);
  if (parts.some((p) => p === "" || p === ".." || p.startsWith("."))) return null;
  return parts.join("/");
}

/** アセットフォルダ内のファイル一覧（フォルダからの `/` 区切り相対パス）を返す。隠しファイルは除外し、上限数に達したら走査を打ち切る。 */
export function listAssets(dir: string, limit = 5000): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    let entries: string[];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (out.length >= limit) return;
      if (name.startsWith(".")) continue;
      const full = join(d, name);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) visit(full);
      else out.push(relative(dir, full).split(sep).join("/"));
    }
  };
  visit(dir);
  return out;
}

/**
 * プロジェクト解析用の入力データ（シナリオ・翻訳ファイル・コマンド・話者・キャスト）を構築する。
 * textOf はファイルのテキスト取得関数（エディタで開いている場合は未保存テキスト、存在しなければ null）。diskText はディスク上の UTF-8 テキスト取得関数（省略時は textOf）。
 */
export function buildInput(
  info: ProjectInfo,
  loaded: { commands: LoadedCommands; speakers: readonly string[]; cast: Readonly<Record<string, unknown>> },
  textOf: (path: string) => string | null,
  assets: (folder: string) => readonly string[],
  diskText: (path: string) => string | null = textOf,
): ProjectInput {
  const files = new Map<string, ScenarioFile>();
  // UTF-8 として不正なシナリオ（Shift_JIS など）は lim check や Studio と同様に bad-encoding のみを報告する（ディスク上の内容で判定し、文字化けがなければ再読込しない）
  const encodings = new Map<string, string>();
  for (const [name, path] of listScenarioFiles(info.paths.scenario)) {
    files.set(name, { uri: URI.file(path).toString(), text: textOf(path) ?? "" });
    const encoding = scenarioFileEncoding(path, diskText(path));
    if (encoding) encodings.set(name, encoding);
  }
  const config = info.config;
  const translations = (config.languages ?? []).slice(1).map((language) => ({ language, text: textOf(join(info.paths.lang, `${language}.json`)) }));
  const dataPath = (name: string) => {
    const path = join(info.paths.data, ...(name.endsWith(".json") ? name : `${name}.json`).split("/"));
    return path.startsWith(info.paths.data + sep) ? path : null;
  };
  const dataText = (name: string) => {
    const path = dataPath(name);
    return path === null ? undefined : (textOf(path) ?? undefined);
  };
  const work: ProjectWork = {
    root: info.root,
    config,
    configText: textOf(info.configFile),
    castText: textOf(info.paths.cast),
    castFile: relative(info.root, info.paths.cast).split(sep).join("/") || "cast.json",
    plugins: loaded.commands.plugins,
    data: (name) => {
      // 開いているデータファイルは未保存テキストを優先する（パース失敗時は未定義扱いとし、スキーマエラーは診断側で報告する）
      const text = dataText(name);
      if (text === undefined) return undefined;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        // JSON パースに失敗したデータは未定義として扱う（構文・スキーマエラーはプラグイン診断側で報告される）
        return undefined;
      }
    },
    dataText,
    dataFolder: relative(info.root, info.paths.data).split(sep).join("/") || "data",
    voiceLockText: textOf(info.paths.voiceLock),
    // シナリオパックのシナリオと翻訳データ（lim check と共通。開いているファイルは未保存テキストを優先）
    packs: listPackSources(info.root, textOf),
    // カスタム CSS（ui.css）とその中の url() アセット参照（lim check と共通。開いている CSS は未保存テキストを優先）
    projectFiles: {
      text: (path) => {
        const file = join(info.root, ...path.split("/"));
        return existsSync(file) && statSync(file).isFile() ? textOf(file) : null;
      },
      exists: (path) => {
        const file = join(info.root, ...path.split("/"));
        return existsSync(file) && statSync(file).isFile();
      },
    },
    readFont: (file) => {
      const path = join(info.paths.assets, "others", file);
      try {
        return readFileSync(path);
      } catch {
        // 存在しないフォントはスキップする（縦書きグリフ検証は読み込めたフォントのみ対象とする）
        return null;
      }
    },
    langSchema: langSchema(),
    encodings,
    // カスタム画面テンプレート（ui.templates。ファイル自体は projectFiles 経由で読み込み、画面ごとの検証ルールは @liminalia/screens の標準画面定義から取得）
    screenTemplates: { rules: screenTemplateRules(), plugins: pluginScreens(info.root, config.plugins) },
  };
  return {
    // プロジェクトのコマンド既定値（commandDefaults）をレジストリに適用する（補完・ホバー表示に反映し、診断でも省略パラメータの既定値として扱う）
    registry: withCommandDefaults(loaded.commands.registry, config.commandDefaults as CommandDefaults | undefined),
    speakers: loaded.speakers,
    cast: loaded.cast,
    files,
    config: { extra: config.extra, afterLoad: config.afterLoad, ui: config.ui, items: config.items, variables: config.variables, allowScript: config.allowScript, punctuation: config.check?.punctuation, severity: config.check?.severity, indent: config.fmt?.indent, formatExpressions: config.fmt?.expressions, sourceLanguage: config.languages?.[0], commandDefaults: config.commandDefaults, baseRegistry: loaded.commands.registry, languages: config.languages, entry: config.entry, sound: config.check?.sound },
    translations,
    assets,
    assetExists: (folder, path) => existsSync(join(info.paths.assets, folder, path)),
    // ファイル名の大文字・小文字の不一致（asset-case-mismatch）を lim check と同様に検証する（1回の診断実行中はディレクトリ一覧をキャッシュする）
    assetActual: () =>
      assetNameResolver((segments) => {
        try {
          return readdirSync(join(info.paths.assets, ...segments));
        } catch {
          return null;
        }
      }),
    // Git LFS ポインタのままのアセット（lfs-pointer）を lim check と同様に検出する（ポインタは 1024 バイト未満のため大きいファイルは読み込まない）
    assetHead: (folder, path) => {
      const file = join(info.paths.assets, folder, path);
      try {
        return statSync(file).size >= 1024 ? null : readFileSync(file).subarray(0, LFS_HEAD_BYTES);
      } catch {
        // 読み込めないアセットは LFS ポインタ判定をスキップする（ファイル不在は missing-asset で報告される）
        return null;
      }
    },
    // SVG 内の外部 <image> 参照（svg-external-image）を lim check と同様に検証する
    assetSvgText: (folder, path) => {
      if (!/\.svg$/i.test(path)) return null;
      const file = join(info.paths.assets, folder, path);
      try {
        const st = statSync(file);
        return st.isFile() && st.size < 2 * 1024 * 1024 ? readFileSync(file, "utf8") : null;
      } catch {
        // 保存中の削除などで読み込めなかった場合はスキップし、次回の診断時に再試行する
        return null;
      }
    },
    pluginFailures: loaded.commands.failures,
    work,
  };
}

let langSchemaCache: JsonSchema | null | undefined;

/** 翻訳ファイル検証用の JSON Schema（拡張機能同梱の schemas/lang.schema.json）を読み込む。読み込み失敗時は null を返す。 */
function langSchema(): JsonSchema | null {
  if (langSchemaCache === undefined) {
    try {
      langSchemaCache = JSON.parse(readFileSync(new URL("../schemas/lang.schema.json", import.meta.url), "utf8")) as JsonSchema;
    } catch {
      // スキーマを読み込めない場合、翻訳ファイルは JSON 構文エラーのみを検証する
      langSchemaCache = null;
    }
  }
  return langSchemaCache;
}

/** コア組み込みコマンドと標準コマンドのみを含むレジストリを生成する（プロジェクト外の単体ファイル用）。 */
export function baseRegistry(): Registry {
  return createRegistry(CORE_COMMANDS, combinePlugins([std]).specs);
}

export interface LoadedCommands {
  registry: Registry;
  /** プラグインがスキーマを宣言したプロジェクトデータ定義一覧（リネーム時にデータ内のジャンプ先も書き換えるために使用）。 */
  data: DataDeclaration[];
  /** ヘッドレス実行可能なコマンド実装一覧（標準コマンドおよび同一プロセス内で読み込めたプラグインコマンド。「ここからテストプレイ」の到達状態計算に使用）。 */
  implementations: CommandImpl[];
  /** 読み込みに失敗したプラグイン一覧（エラー理由付き）。 */
  failures: string[];
  /** 読み込み済みプラグイン一覧（標準コマンドを含む。別プロセスで読み込んだプラグインはコマンド仕様とデータ宣言のみ保持）。プロジェクト診断に使用する。 */
  plugins: CommandPlugin[];
}

export interface LoadOptions {
  /** 未信頼ワークスペースではプラグインコードを実行しないためのフラグ。 */
  trusted: boolean;
  /**
   * VS Code で開いているワークスペースフォルダ一覧。ワークスペースの信頼状態はウィンドウ単位で共有されるため、
   * プロジェクトの root がいずれかのフォルダ配下にある場合のみプラグインを読み込む（ワークスペース外の .lim プロジェクトは未信頼扱い）。
   */
  workspaceFolders: readonly string[];
  /** 別プロセス実行時に使用する Node.js 実行ファイルのパス。 */
  node: string;
  /** false の場合は同一プロセスでの import を試みず、最初から別プロセスの Node.js で読み込む（テスト用）。 */
  inProcess?: boolean;
  log?: (message: string) => void;
}

/**
 * コア組み込み・標準・プロジェクトプラグインのコマンドを収集する。
 * プラグインはまず同一プロセスでの import を試み、失敗した場合（未ビルドの TypeScript など）は別プロセスの Node.js で読み込んでコマンド仕様とデータ宣言のみを JSON で受け取る。
 */
export async function loadCommands(info: ProjectInfo, options: LoadOptions): Promise<LoadedCommands> {
  const plugins: CommandPlugin[] = [std];
  /** 同一プロセスで読み込めた実行可能プラグイン（別プロセス経由のものはコマンド仕様のみで実行関数を持たない）。 */
  const runnable: CommandPlugin[] = [std];
  const failures: string[] = [];
  const refusal = !options.trusted
    ? "信頼されていないフォルダのため、プラグインを読み込みません"
    : !insideWorkspace(info.root, options.workspaceFolders)
      ? "ワークスペースのフォルダの外にあるため、プラグインを読み込みません"
      : null;
  const pending: { dir: string; entry: string }[] = [];
  for (const dir of info.plugins) {
    let entry: string | null;
    try {
      entry = commandsEntry(dir);
    } catch (e) {
      failures.push(message(e));
      continue;
    }
    if (!entry) continue;
    if (refusal !== null) {
      failures.push(`${relative(info.root, dir) || dir}: ${refusal}`);
      continue;
    }
    if (options.inProcess === false) {
      pending.push({ dir, entry });
      continue;
    }
    try {
      const mtime = statSync(entry).mtimeMs;
      const mod = (await import(`${pathToFileURL(entry).href}?v=${mtime}`)) as { default?: CommandPlugin };
      if (!mod.default) throw new Error(`${entry} が CommandPlugin を default export していません`);
      plugins.push(mod.default);
      runnable.push(mod.default);
    } catch (e) {
      options.log?.(`プラグイン ${entry} をこのプロセスで読み込めませんでした（${message(e)}）。別の Node.js で読み込みます`);
      pending.push({ dir, entry });
    }
  }
  if (pending.length > 0) {
    try {
      plugins.push(...(await importWithNode(options.node, info.root, pending.map((p) => p.entry))));
    } catch (e) {
      for (const p of pending) failures.push(`${relative(info.root, p.dir) || p.dir}: ${message(e)}`);
    }
  }
  return { registry: createRegistry(CORE_COMMANDS, combinePlugins(plugins).specs), data: dataDeclarations(plugins), implementations: combinePlugins(runnable).implementations, failures, plugins };
}

/** 別プロセスの Node.js でプラグインを読み込み、コマンド仕様とデータ宣言を JSON で出力するスクリプト（実行関数はシリアライズされないが仕様参照には不要）。tsx が利用可能なら使用する。 */
const CHILD_SCRIPT = `
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const entries = JSON.parse(process.argv[1]);
try {
  const api = await import(pathToFileURL(createRequire(entries[0]).resolve("tsx/esm/api")).href);
  api.register();
} catch {}
const out = [];
for (const entry of entries) {
  const mod = await import(pathToFileURL(entry).href);
  if (!mod.default) throw new Error(entry + " が CommandPlugin を default export していません");
  out.push({ name: mod.default.name, commands: mod.default.commands, data: mod.default.data, variables: mod.default.variables });
}
process.stdout.write(JSON.stringify(out));
`;

function importWithNode(node: string, cwd: string, entries: string[]): Promise<CommandPlugin[]> {
  return new Promise((done, fail) => {
    execFile(node, ["--input-type=module", "-e", CHILD_SCRIPT, JSON.stringify(entries)], { cwd, timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const last = stderr.trim().split("\n").filter((l) => l.trim() !== "").slice(-3).join(" / ");
        fail(new Error(`プラグインを読み込めません（${node}）: ${last || error.message}`));
        return;
      }
      try {
        done(JSON.parse(stdout) as CommandPlugin[]);
      } catch (e) {
        fail(e);
      }
    });
  });
}

/**
 * root が指定ワークスペースフォルダのいずれかの配下（フォルダ自身を含む）にあるかを判定する。
 * シンボリックリンクは実体パスに解決して比較する（ワークスペース内のリンク経由で外部プロジェクトを開いた場合も範囲外とみなす）。Windows では大文字・小文字を区別しない。
 */
export function insideWorkspace(root: string, folders: readonly string[]): boolean {
  const canonical = (path: string) => {
    let p: string;
    try {
      p = realpathSync.native(path);
    } catch {
      p = resolve(path);
    }
    return process.platform === "win32" ? p.toLowerCase() : p;
  };
  const target = canonical(root);
  return folders.some((folder) => {
    const r = relative(canonical(folder), target);
    return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith(`..${sep}`));
  });
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
