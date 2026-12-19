import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CORE_COMMANDS, createRegistry } from "@liminalia/lang";
import { listScenarioFiles, loadCommandPlugins, loadProject, pluginEntry, readCast, resolvePackageDir, type Project } from "@liminalia/project";
import { assetCopyReport, copyAssetFolders, type AssetCopyResult } from "@liminalia/project/asset-copy";
import { normalizeStorage } from "./convert.ts";
import { lex } from "./lexer.ts";
import type { RawCommand } from "./types.ts";
import { combinePlugins } from "@liminalia/plugin-host";
import { backportTyrano, type BackportReport } from "./backport/index.ts";
import { importTyrano, type ImportReport, type TyranoImportProfile } from "./import.ts";
import { parseSourceMap, sha256 } from "./sourcemap.ts";
import { combineImportProfiles } from "./profile.ts";
import { STD_IMPORT } from "./std-tags/index.ts";
import { realWithin, unsafeWriteTarget } from "./safe-path.ts";

/**
 * プロジェクトで有効な各プラグインから "./import"（TyranoScript インポートプロファイル）を読み込む。
 * liminalia.json の plugins 順（先頭は @liminalia/std）に加え、import.tyrano.profile で指定されたパッケージ（plugins に未登録の場合）を末尾に追加する。
 * "./import" エクスポートを持たないパッケージはスキップする。
 */
export async function loadPluginImports(project: Project): Promise<{ dir: string; profile: TyranoImportProfile }[]> {
  const dirs = [...project.plugins];
  // 制限モードで開いたプロジェクト（@liminalia/project の trust.ts）ではプロジェクト固有の import.tyrano.profile を読み込まない。
  // AI エージェント用作業コピーの検証プロセス（Studio が LIMINALIA_AGENT_PLUGINS を設定するゲート検証や作業コピー上の lim mcp）でも同様に無視する
  // （作業コピー内の liminalia.json を AI が書き換えることで、任意のローカルコードを Node.js プロセスに読み込ませるのを防ぐため）
  const spec = project.restricted || process.env.LIMINALIA_AGENT_PLUGINS !== undefined ? undefined : project.config.import?.tyrano?.profile;
  if (spec) {
    const dir = resolvePackageDir(project.root, spec);
    if (!pluginEntry(dir, "import")) throw new Error(`${spec} に "./import" のエントリーポイントがありません`);
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  const out: { dir: string; profile: TyranoImportProfile }[] = [];
  for (const dir of dirs) {
    const entry = pluginEntry(dir, "import");
    if (!entry) continue;
    const mod = (await import(pathToFileURL(entry).href)) as { default?: TyranoImportProfile };
    if (!mod.default) throw new Error(`${entry} が取り込み設定を default export していません`);
    out.push({ dir, profile: mod.default });
  }
  return out;
}

/** プロジェクト全体のインポートプロファイルを返す。標準変換表（STD_IMPORT）に各プラグインの "./import" を順に重ねて統合したもの。 */
export async function loadImportProfile(project: Project): Promise<TyranoImportProfile> {
  return combineImportProfiles([STD_IMPORT, ...(await loadPluginImports(project)).map((p) => p.profile)]);
}

/** インポートレポート（import-report.md）の出力先パス（シナリオ出力ディレクトリの親ディレクトリ直下）。 */
export function importReportPath(project: Project): string {
  return join(project.paths.scenario, "..", "import-report.md");
}

/** インポート用ソースマップ（.lim の各行と変換元 .ks の対応表 import-sourcemap.json）の出力先パス（シナリオ出力ディレクトリの親ディレクトリ直下）。 */
export function importSourceMapPath(project: Project): string {
  return join(project.paths.scenario, "..", "import-sourcemap.json");
}

/** プロジェクトのコマンドレジストリ（コアコマンド＋導入済みプラグインのコマンド仕様）を構築する。 */
async function projectRegistry(project: Project) {
  return createRegistry(CORE_COMMANDS, combinePlugins(await loadCommandPlugins(project)).specs);
}

/**
 * liminalia.json の import.tyrano.source で指定された TyranoScript プロジェクトを paths.scenario / data / cast にインポートする
 * （lim import コマンドおよび開発サーバーの再インポート機能で使用）。コマンド仕様はコア＋プラグインのレジストリから解決する。
 * o.assets が true の場合は素材ディレクトリ（data/bgimage など）もプロジェクトのアセットディレクトリへコピーする（lim import --assets。既存ファイルは上書きしない）。
 */
export async function importProject(dir: string, o: { assets?: boolean } = {}): Promise<{ project: Project; report: ImportReport; reportPath: string; assets: AssetCopyResult | null }> {
  const project = loadProject(dir);
  const tyrano = project.config.import?.tyrano;
  if (!tyrano) throw new Error("liminalia.json に import.tyrano がありません（取り込みで作る作品ではありません）");
  const reportPath = importReportPath(project);
  const source = resolve(project.root, tyrano.source);
  const report = await importTyrano({
    source,
    scenarioOut: project.paths.scenario,
    dataOut: project.paths.data,
    castOut: project.paths.cast,
    reportOut: reportPath,
    sourceMapOut: importSourceMapPath(project),
    registry: await projectRegistry(project),
    profile: await loadImportProfile(project),
    extra: project.config.extra,
  });
  const assets = o.assets ? copyTyranoAssets(source, project.paths.assets) : null;
  if (assets) appendFileSync(reportPath, assetCopyReport(assets));
  return { project, report, reportPath, assets };
}

// ---- TyranoScript プロジェクト判定とアセットコピー ----

/** TyranoScript の素材ディレクトリ（data/*）から Liminalia のアセットサブディレクトリへの対応表（voice は TyranoScript 標準外だが存在すればコピーする）。 */
export const TYRANO_ASSET_FOLDERS: Readonly<Record<string, string>> = {
  "data/bgimage": "backgrounds",
  "data/fgimage": "characters",
  "data/image": "images",
  "data/bgm": "bgm",
  "data/sound": "se",
  "data/voice": "voice",
  "data/video": "video",
  "data/others": "others",
};

/**
 * TyranoScript プロジェクトの素材（data/bgimage, fgimage, image, bgm, sound, video, others, voice）を Liminalia 側の対応するアセットディレクトリへコピーする。
 * data/others/plugin/（TyranoScript 固有プラグインの JS や画像）は不要なため除外し、コピー先に同名ファイルが存在する場合は上書きしない。
 */
export function copyTyranoAssets(source: string, assetsDir: string): AssetCopyResult {
  return copyAssetFolders(source, assetsDir, TYRANO_ASSET_FOLDERS, (from) => from.startsWith("data/others/plugin/"));
}

/** 指定ディレクトリが TyranoScript プロジェクトかどうかを判定する（data/scenario 配下に .ks ファイルが存在するか）。 */
export function isTyranoProject(dir: string): boolean {
  const scenario = join(dir, "data/scenario");
  try {
    return statSync(scenario).isDirectory() && readdirSync(scenario).some((f) => f.endsWith(".ks"));
  } catch {
    return false;
  }
}

/**
 * TyranoScript プロジェクトの本編開始シナリオ（「はじめから」のジャンプ先 .ks）を推定し、data/scenario からの拡張子なし相対パスで返す。特定できない場合は null。
 * - title_screen.ks がある場合は *start ラベル直後の最初の [jump storage=…]（TyranoBuilder のタイトル画面構成）、*start がなければ先頭の jump を参照する。
 * - title_screen.ks がない場合は first.ks 内の最初の jump（title_screen.ks 行きを除く）を参照する。
 */
export function tyranoStartScenario(source: string): string | null {
  const scenario = join(source, "data/scenario");
  const read = (file: string): RawCommand[] => {
    const path = join(scenario, file);
    if (!existsSync(path) || !realWithin([source], path)) return [];
    return lex(readFileSync(path, "utf8"), file).commands;
  };
  const jumpTo = (c: RawCommand) => (c.name === "jump" && typeof c.pm.storage === "string" && c.pm.storage !== "" ? normalizeStorage(c.pm.storage) : null);
  const ok = (ks: string | null) => ks !== null && ks !== "first.ks" && ks !== "title_screen.ks" && existsSync(join(scenario, ks)) ? ks.replace(/\.ks$/, "") : null;
  const title = read("title_screen.ks");
  if (title.length > 0) {
    const start = title.findIndex((c) => c.name === "label" && c.pm.label_name === "start");
    if (start >= 0) {
      for (const c of title.slice(start + 1)) {
        if (c.name === "label") break;
        const to = ok(jumpTo(c));
        if (to) return to;
      }
    }
    for (const c of title) {
      const to = ok(jumpTo(c));
      if (to) return to;
    }
  }
  for (const c of read("first.ks")) {
    const to = ok(jumpTo(c));
    if (to) return to;
  }
  return null;
}

// ---- バックポート（lim backport）----

/**
 * バックポート基準ディレクトリのファイル構成。インポート後に .lim 側を編集対象（マスターデータ）へ切り替える時点で作成しておくスナップショット。
 *   ks/                    インポート元 data/scenario のコピー（system/ などを含む一式）
 *   lim/                   上記 .ks をインポートした直後の .lim 一式（切り替え時点の .lim と同一）
 *   import-sourcemap.json  .lim と .ks の行対応ソースマップ
 *   import-report.md       インポートレポート
 *   base.json              作成日時、インポート元パス、および作成時の Git 状態メタデータ
 */
export const BACKPORT_BASE = { ks: "ks", lim: "lim", map: "import-sourcemap.json", report: "import-report.md", info: "base.json" } as const;

export interface BackportBaseInfo {
  createdAt: string;
  /** インポート元 TyranoScript プロジェクトの絶対パス。 */
  tyrano: string;
  /** インポート元リポジトリの Git 状態（Git 管理外なら null）。dirty は data/scenario 配下の未コミット変更一覧。 */
  git: GitState | null;
  /** 基準スナップショット作成時の Liminalia エンジン（ks-import）リポジトリの Git 状態。dirty は packages/ks-import 配下の未コミット変更一覧。 */
  engine: GitState | null;
}

export interface GitState {
  commit: string;
  branch: string;
  dirty: string[];
}

/**
 * バックポート用の基準スナップショットを作成する（lim backport --make-base）。
 * tyrano の .ks をプロジェクトのインポートプロファイルで変換して base/lim とソースマップを出力し、data/scenario を base/ks にコピーする。
 * 戻り値の same は生成した base/lim が現在のプロジェクトの .lim（paths.scenario）と完全一致したかどうかを表す。
 */
export async function makeBackportBase(dir: string, base: string, tyrano: string): Promise<{ report: ImportReport; info: BackportBaseInfo; same: boolean; differs: string[] }> {
  const project = loadProject(dir);
  const work = mkdtempSync(join(tmpdir(), "liminalia-backport-base-"));
  try {
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    const report = await importTyrano({
      source: tyrano,
      scenarioOut: join(base, BACKPORT_BASE.lim),
      dataOut: join(work, "data"),
      castOut: join(work, "cast.json"),
      reportOut: join(base, BACKPORT_BASE.report),
      sourceMapOut: join(base, BACKPORT_BASE.map),
      registry: await projectRegistry(project),
      profile: await loadImportProfile(project),
      extra: project.config.extra,
    });
    // シンボリックリンクは実体ファイルとしてコピーし、リンク先がインポート元ディレクトリの外を指すものは除外する（インポート処理でも読み込まれないため）
    cpSync(join(tyrano, "data/scenario"), join(base, BACKPORT_BASE.ks), {
      recursive: true,
      dereference: true,
      filter: (src) => !lstatSync(src).isSymbolicLink() || realWithin([tyrano], src),
    });
    const info: BackportBaseInfo = {
      createdAt: new Date().toISOString(),
      tyrano: resolve(tyrano),
      git: gitState(tyrano, "data/scenario"),
      engine: gitState(fileURLToPath(new URL("../../..", import.meta.url)), "packages/ks-import"),
    };
    writeFileSync(join(base, BACKPORT_BASE.info), JSON.stringify(info, null, 2) + "\n");
    const differs: string[] = [];
    const names = new Set([...listLim(join(base, BACKPORT_BASE.lim)), ...listLim(project.paths.scenario)]);
    for (const name of [...names].sort()) {
      const a = join(base, BACKPORT_BASE.lim, name);
      const b = join(project.paths.scenario, name);
      if (!existsSync(a) || !existsSync(b) || readFileSync(a, "utf8") !== readFileSync(b, "utf8")) differs.push(name);
    }
    return { report, info, same: differs.length === 0, differs };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * .lim での編集内容を TyranoScript の .ks へバックポートする（lim backport）。
 * 基準スナップショット（base）と現在のプロジェクトの .lim から .ks 一式を out に生成し、再インポートによるラウンドトリップ一致を検証する。
 * o.write が true の場合は生成した .ks をインポート元（tyrano）の data/scenario に書き戻す。o.force がない場合、未対応箇所またはラウンドトリップ不一致があれば
 * 書き戻し全体を保留（held）とし、基準作成後に TyranoScript 側でも変更されていたファイルは上書きを拒否（refused）する。
 */
export async function backportProject(
  dir: string,
  o: { base: string; tyrano?: string; out?: string; write?: boolean; force?: boolean },
): Promise<{ report: BackportReport; out: string; tyrano: string; copied: string[]; refused: string[]; held: boolean }> {
  const project = loadProject(dir);
  const infoPath = join(o.base, BACKPORT_BASE.info);
  const info = existsSync(infoPath) ? (JSON.parse(readFileSync(infoPath, "utf8")) as BackportBaseInfo) : null;
  const tyrano = o.tyrano ?? info?.tyrano ?? (project.config.import?.tyrano ? resolve(project.root, project.config.import.tyrano.source) : null);
  if (!tyrano) throw new Error("取り込み元の TyranoScript のプロジェクトが分かりません（--tyrano で指定してください）");
  const out = o.out ?? join(project.root, ".liminalia/backport/scenario");
  const report = await backportTyrano({
    baseKs: join(o.base, BACKPORT_BASE.ks),
    baseLim: join(o.base, BACKPORT_BASE.lim),
    sourceMap: join(o.base, BACKPORT_BASE.map),
    currentLim: project.paths.scenario,
    source: tyrano,
    out,
    reportOut: join(dirname(out), "backport-report.md"),
    registry: await projectRegistry(project),
    profile: await loadImportProfile(project),
    speakers: readCast(project).speakers,
    extra: project.config.extra,
    commandDefaults: project.config.commandDefaults,
  });
  const copied: string[] = [];
  const refused: string[] = [];
  const held = o.write === true && !o.force && (!report.verified || report.failed > 0);
  if (o.write && !held) {
    const map = parseSourceMap(readFileSync(join(o.base, BACKPORT_BASE.map), "utf8"));
    const hashes = new Map(Object.values(map.files).flatMap((f) => (f.source ? [[f.source, f.sourceHash] as const] : [])));
    const scenario = join(tyrano, "data/scenario");
    for (const file of report.written) {
      // シンボリックリンク（中間ディレクトリのリンクを含む）を経由して data/scenario や out の外部を上書きしないよう検証する
      if (unsafeWriteTarget(scenario, file) !== null || unsafeWriteTarget(out, file) !== null) {
        refused.push(file);
        continue;
      }
      const target = join(scenario, file);
      const expected = hashes.get(file);
      const now = existsSync(target) ? sha256(readFileSync(target, "utf8")) : null;
      // インポート元のファイルが基準スナップショット作成時点から未変更か確認する（新規追加ファイルの場合はまだ存在しないことを確認）
      const untouched = expected === undefined ? now === null : now === expected;
      if (!untouched && !o.force) {
        refused.push(file);
        continue;
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(join(out, file)));
      copied.push(file);
    }
  }
  return { report, out, tyrano, copied, refused, held };
}

/** ディレクトリ配下の .lim ファイル一覧（サブディレクトリを含む "part1/chapter2.lim" 形式の相対パス）を返す。 */
function listLim(dir: string): string[] {
  return listScenarioFiles(dir).map((f) => `${f.name}.lim`);
}

/**
 * 指定ディレクトリの Git リビジョンと path 配下の未コミット変更を取得する。
 * dir は外部から入手した信頼できないインポート元プロジェクトの場合があるため、.git/config 内の任意コマンドが実行されないよう runGit 経由で呼び出す。
 */
export function gitState(dir: string, path: string): GitState | null {
  try {
    const run = (...args: string[]) => runGit(dir, args);
    const git = (...args: string[]) => run(...args).trim();
    // git status --porcelain の行頭空白はステータス列の一部なので trim() しない
    const dirty = run("status", "--porcelain", "--ignore-submodules=all", "--", path)
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => l.slice(3));
    return { commit: git("rev-parse", "HEAD"), branch: git("rev-parse", "--abbrev-ref", "HEAD"), dirty };
  } catch {
    return null;
  }
}

/**
 * dir を対象に安全なオプション付きで git コマンドを実行する。
 * リポジトリの .git/config で設定可能な任意コマンド実行（core.fsmonitor、Git フック、filter の clean / smudge / process）を -c で無効化し、
 * インデックスのロック・更新も行わない（--no-optional-locks）。hooksPath には空の一時ディレクトリを指定して全 OS でフック実行を抑止する。
 */
export function runGit(dir: string, args: readonly string[]): string {
  const hooks = mkdtempSync(join(tmpdir(), "liminalia-git-hooks-"));
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    const base = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${hooks}`, "-C", dir];
    const exec = (a: readonly string[]) => execFileSync("git", [...base, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env });
    // 定義されている filter 名を git config から列挙し（config 読み取り自体はフィルタコマンドを実行しない）、各フィルタの実行コマンドを空に上書きする
    let names: string[] = [];
    try {
      names = exec(["config", "--get-regexp", "^filter\\..*\\.(clean|smudge|process|required)$"])
        .split("\n")
        .map((l) => /^filter\.(.*)\.[a-z]+(?:\s|$)/i.exec(l)?.[1])
        .filter((n): n is string => n !== undefined);
    } catch {
      // filter 設定が 1 つもない場合、git config --get-regexp は終了コード 1 を返すため無視する
    }
    const filters = [...new Set(names)].flatMap((n) => ["-c", `filter.${n}.clean=`, "-c", `filter.${n}.smudge=`, "-c", `filter.${n}.process=`, "-c", `filter.${n}.required=false`]);
    return exec([...filters, ...args]);
  } finally {
    rmSync(hooks, { recursive: true, force: true });
  }
}
