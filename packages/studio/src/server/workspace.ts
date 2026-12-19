import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import {
  shownImages,
  CORE_COMMANDS,
  createRegistry,
  parse,
  type Cast,
  type CommandSpec,
  type Diagnostic,
  type Registry,
  type ProjectFileCheckCache,
  type Script,
  type UiConfig,
  notUtf8StopMessage,
  projectMacros,
  uiParamNames,
  withCommandDefaults,
  type DataDeclaration,
  type DataText,
  autoLayoutRules,
  type AutoLayoutRules,
  type VoiceLock,
  castSides,
} from "@liminalia/lang";
import { containedPath, within } from "@liminalia/project/contained-path";
import { assetHeads, assetNames, assetSvgTexts, projectFileReader, engineVersionDiagnostics, listPackSources, listScenarioFiles, loadCommandPlugins, pluginLoadMessage, readCast, readVoiceLock, scenarioFileEncoding, STD_PLUGIN, type CastFile, type PluginLoadError, type Project, type ProjectConfig, configSchema } from "@liminalia/project";
import { pluginScreens } from "@liminalia/project/screen-templates";
import { screenTemplateRules } from "./screens.ts";
import { buildProgram, coverage, DEFAULT_COVERAGE_RUNS, projectRuntimeOptions, routeCoverage, type CommandImpl, type ProgramCache, type ProjectRuntimeOptions, type Reached, type Value } from "@liminalia/runtime";
import { combinePlugins, dataDeclarations, dataKeys, projectDataTexts, projectDiagnostics, type CommandDefinition, type CommandPlugin } from "@liminalia/plugin-host";
import { buildStoryMap, promisedTargets, type StoryMapInput, type TargetHook } from "./story-map.ts";
import { sceneSpeakers } from "../model/map-filter.ts";
import { sceneMarkers } from "../scene-markers.ts";
import { scriptSpeakerCounts } from "../scene-speakers.ts";
import {
  ASSET_FOLDERS,
  type AssetIndex,
  type CheckCategory,
  type CheckedDiagnostic,
  type CheckResult,
  type CoverageProgress,
  type CoverageResult,
  type StoryMap,
  type FileInfo,
  type FileText,
  type HistoryEntry,
  type ProjectInfo,
  type StageTrack,
  type StudioEvent,
  type Sweep,
  type SweepReach,
  type WriteConflict,
  type WriteResult,
} from "../protocol.ts";
import { playStart, type PlayStart } from "@liminalia/editor/play-from";
import { routeGuide, stageRecorder, stageTrack, Sweeper, type RouteGuide, type SweepSignal, type SweepSource } from "../sweep.ts";
import { Journals } from "./file-undo.ts";
import { listVersions, pruneAfterSave, replaceFile, stageVersion, writeAtomic } from "./versions.ts";
import studioPackage from "../../package.json" with { type: "json" };

export { HISTORY_KEEP, writeAtomic } from "./versions.ts";

/**
 * Studio 開発サーバーのコアワークスペース管理（Node.js 側）。HTTP ルート（`index.ts`）から呼び出され、Vite 非依存のため単体テストからも直接利用できる。
 *
 * - マスターデータはディスク上の `.lim` ファイル群。読み取り時はディスクから読んでコンテンツハッシュによりパース済み AST を使い回し、書き込みは `write` に一本化する
 * - `write` はディスク内容がクライアントの `baseHash` と異なれば 409 で拒否し、変更前バージョンを `.liminalia/history/<ファイル>/` に保存したうえで（`./versions.ts`）一時ファイル経由でアトミックに書き込む
 * - 外部変更（別エディタ・AI・Git 等）は `changed` で検知して `StudioEvent` に変換する。自身の書き込みはウォッチャーでは通知せず、`announce` で書き込み元ウィンドウ ID（`as`）を添えて配信し、他ウィンドウのみ再読み込みさせる
 * - 行ごとの現在地スイープ（`sweep`）とステージ持続トラック（`stageTrack`）はいずれかの `.lim` が変更されるまでキャッシュする
 * - 素材インデックスは素材ディレクトリに変更が入るまでキャッシュする（`assetsChanged`）
 */

/** スイープ計算・到達ルート探索を連続実行するタイムスライス長（ミリ秒）。超過するごとにイベントループへ制御を譲り、保存等の他リクエストをブロックしない。 */
const SWEEP_SLICE_MS = 30;
let sliceStart = Date.now();
/** 待機中の他 I/O・タイマーへイベントループの制御を一度譲る（Node 環境では `setImmediate`、その他では `setTimeout`）。 */
const yieldNow = (): Promise<void> => new Promise((r) => (typeof setImmediate === "function" ? setImmediate(r) : setTimeout(r, 0)));

/**
 * スイープ探索中に適宜イベントループへ制御を譲るフック。スイーパーがステップ進行時（`walk` の `pause`）およびファイル読み込み時に呼び出す。
 * デフォルトは `SWEEP_SLICE_MS` 経過ごとに yield し、`@liminalia/studio-mobile`（Service Worker）からは環境固有の実装へ差し替え可能。
 */
let pauseSweep: () => void | Promise<void> = () => {
  if (Date.now() - sliceStart < SWEEP_SLICE_MS) return;
  return yieldNow().then(() => {
    sliceStart = Date.now();
  });
};

export function setSweepPause(fn: () => void | Promise<void>): void {
  pauseSweep = fn;
}
export const HISTORY_DIR = join(".liminalia", "history");
const gzipAsync = promisify(gzip);

/** 同じ JSON への並行要求は圧縮処理も共有する。失敗時には次の要求で再試行する。 */
export function gzipOnce(json: string, level = 6): () => Promise<Buffer> {
  let pending: Promise<Buffer> | undefined;
  return () => pending ??= gzipAsync(json, { level }).catch((error) => {
    pending = undefined;
    throw error;
  });
}

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * 現在のエンジンバージョン（全パッケージ共通、`docs/versioning.md` 参照）。全ルートテスト結果に記録し、エンジン更新後に旧バージョンの結果を最新結果として誤表示しないために使用する。
 */
export const ENGINE_VERSION: string = studioPackage.version;

/** データディレクトリ配下の `.json` ファイル一覧（`/` 区切り相対パス、名前順、ドット始まり除外）を列挙する。 */
function dataFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // データディレクトリが存在しない場合は空配列とする
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else if (e.name.endsWith(".json")) out.push(`${prefix}${e.name}`);
    }
  };
  walk(root, "");
  return out.sort();
}

/** クライアントが指定したシナリオ名（`paths.scenario` からの拡張子なし相対パス）が安全な有効名か判定する。 */
export function isFileName(file: string): boolean {
  if (file === "" || file.includes("\\") || file.includes("\0") || isAbsolute(file)) return false;
  return file.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
}

export class StudioError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface ScenarioSource {
  stamp?: string;
  hash: string;
  text: string;
  script?: Script;
}
type Parsed = ScenarioSource & { script: Script };

interface CheckInputs {
  files: string[];
  config: string | null;
  cast: string | null;
  voiceLock: string | null;
}

/**
 * メモリキャッシュするファイル別スイープ結果の最大件数（長大なシナリオでは 1 ファイルの JSON が十数 MB になるため、
 * フローチャート俯瞰等で多数のファイルが参照されてもメモリを圧迫しないよう LRU で古いものから破棄する）。
 */
const SWEEP_CACHE_FILES = 8;

type LineRange = { from: number; to: number };
interface ActiveReach {
  generation: number;
  token: number;
  range: string;
  clients: number;
  result: Promise<SweepReach>;
}
interface CachedSweep {
  hash: string;
  sweep: Sweep;
  json: string | null;
  gz: (() => Promise<Buffer>) | null;
  track: StageTrack | null;
  window?: LineRange;
  entry?: Reached;
}

function covers(cached: CachedSweep, range?: LineRange | "track"): boolean {
  return !cached.window || range === "track" || (!!range && range.from >= cached.window.from && range.to <= cached.window.to);
}

// 通常の作品は全体を再利用し、離れた行への移動でも再試行しない。
// ラベルや代入が多い場合だけでも、各行が持つ履歴と変数表が二次的に増えるため別に判定する。
function captureWindow(source: Parsed, range?: LineRange | "track"): LineRange | undefined {
  if (!range) return;
  let changes = 0;
  for (const s of source.script.body) {
    if (s.kind === "label" || s.kind === "set" || s.kind === "let") changes++;
    if (changes >= 1024) break;
  }
  const dense = changes >= 1024;
  if (!dense && source.script.body.length < 10_000) return;
  if (range === "track") return { from: 1, to: 480 };
  const margin = dense ? 32 : 600;
  return { from: Math.max(1, range.from - margin), to: range.to + margin };
}

/** Map を LRU キャッシュとして更新する（登録エントリを最新位置へ移し、上限超過時は最古エントリを削除）。 */
function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > SWEEP_CACHE_FILES) cache.delete(cache.keys().next().value!);
}

export class StudioWorkspace {
  private cast: CastFile;
  /** 組み込みおよびプラグインの元のコマンド仕様レジストリ（プロジェクト既定値適用前）。 */
  private readonly baseRegistry: Registry;
  /** `baseRegistry` にプロジェクトのコマンド既定値（`liminalia.json` の `commandDefaults`）をオーバーレイしたレジストリ（補完・フォーム・構文チェックで使用）。 */
  private registry: Registry;
  /** 現在 `registry` に適用されている `commandDefaults` のシリアライズ文字列（変更検知用）。 */
  private defaultsKey: string;
  private readonly implementations: CommandImpl[];
  /** シナリオファイル名 → 直近に認識しているコンテンツハッシュ（外部変更の判定に使用）。 */
  private readonly known = new Map<string, string>();
  /**
   * シナリオの書き込み・削除イベントをクライアントへ配信するコールバック（開発サーバーが Vite WebSocket へ接続）。
   * 自身の書き込みはファイルウォッチャー側で無視されるため、同一プロジェクトを開いている別ウィンドウへはここから通知する。
   */
  announce: ((e: StudioEvent) => void) | null = null;
  /** 現在書き込みを実行中のクライアントウィンドウ ID（`as()` 呼び出し中のみセット）。 */
  private writer: string | undefined;
  private readonly parsed = new Map<string, ScenarioSource>();
  private readonly fileSummaries = new WeakMap<Script, FileInfo>();
  private readonly fileChecks: ProjectFileCheckCache = new WeakMap();
  /** 現在地スイープおよび全ルートテストで共有するコンパイル済みプログラムキャッシュ。 */
  private readonly programCache: ProgramCache = new Map();
  private readonly sweeper: Sweeper;
  private readonly sweepSource: SweepSource;
  /** スイープ実行ランタイムが `data/*.json` を参照するためのリーダー関数（ファイル更新時は自動で再読み込み）。 */
  private readonly sweepData: (name: string) => unknown;
  /** ファイル名 → 通常スイープ結果（JSON・gzip バッファ・ステージ持続トラックを含む。全文 JSON は範囲指定なしリクエスト時に遅延生成）。 */
  private readonly sweeps = new Map<string, CachedSweep>();
  /** 未到達行向けに探索した到達ルートによるスイープ結果キャッシュ（`reach` 用、該当ファイルでは通常の `sweeps` より優先して返す）。 */
  private readonly pinned = new Map<string, CachedSweep>();
  /** `check()` の診断結果キャッシュ（シナリオリビジョン・素材リビジョン・設定・キャストのフィンガープリントが一致する間再利用）。 */
  private checkCache: { key: string; result: CheckResult } | null = null;
  /** プロジェクトデータの更新カウンタ（フローチャートキャッシュの無効化に使用）。 */
  private dataRev = 0;
  /** フローチャート（StoryMap）およびシーン別話者一覧のキャッシュ（シナリオ世代・データ世代・設定が不変の間再利用）。 */
  private mapCache: {
    key: string;
    map: StoryMap;
    scripts: Map<string, Script>;
    mapJson: string | null;
    mapGz: (() => Promise<Buffer>) | null;
    castJson: string | null;
    castGz: (() => Promise<Buffer>) | null;
  } | null = null;
  /** `diagnose()` 内で素材フォルダ未変更の間再利用する実ファイル名・LFS ヘッダ・SVG テキスト検査キャッシュ。 */
  private assetCheckCache: { rev: number; actual: ReturnType<typeof assetNames>; head: ReturnType<typeof assetHeads>; svgText: ReturnType<typeof assetSvgTexts> } | null = null;
  /** プラグイン画面テンプレートおよびエンジンバージョン互換性検査のキャッシュ（`liminalia.json` 未変更の間再利用）。 */
  private pluginCheckCache: { configKey: string; screens: ReturnType<typeof pluginScreens>; versions: ReturnType<typeof engineVersionDiagnostics> } | null = null;
  /** 素材ファイルインデックスキャッシュ（素材フォルダ変更時に破棄）。 */
  private assetIndex: AssetIndex | null = null;
  /** 素材フォルダの変更リビジョン番号（`forgetAssets` / `assetsChanged` ごとにインクリメント）。 */
  private assetRev = 0;
  /** ファイルウォッチャーが素材フォルダを監視中かどうか（監視中のみ素材一覧キャッシュを有効化）。 */
  private watchingAssets = false;
  /** スイープ計算を直列実行する Promise キュー（同一ファイルへの同時リクエストが重複計算しないようにする）。 */
  private queue: Promise<void> = Promise.resolve();
  /** `.lim` または話者定義が変更されるたびに増加する世代番号（計算途中に古くなったスイープ結果のキャッシュ汚染を防止）。 */
  private generation = 0;
  private routeRevision = 0;
  get scenarioRevision(): number { return this.generation; }
  get previewRevision(): string {
    return `${this.generation}/${this.dataRev}/${this.routeRevision}`;
  }
  /** 到達ルート探索（`reach`）のリクエスト世代トークンと直近のターゲットキー（別行へのリクエストが来たら進行中の旧探索を中断する）。 */
  private reachToken = 0;
  private reachKey = "";
  private activeReach: ActiveReach | undefined;
  /** プラグインコマンドが提供するカスタム遷移先解決フック（フローチャート構築用）。 */
  private readonly targetHooks = new Map<string, TargetHook>();
  /** 直近に読み込んだ `liminalia.json` の生テキストとパース結果キャッシュ（`readConfig` 用）。 */
  private config: { text: string; value: ProjectConfig } | null = null;

  private constructor(
    readonly project: Project,
    plugins: { specs: CommandSpec[]; implementations: CommandImpl[]; commands?: CommandDefinition[] },
    /** コマンド名 → 提供元（`"core"`・`"std"` またはプラグイン名、同名再定義時は後勝ち）のマップ。 */
    private readonly sources: Record<string, string> = {},
    /** カスタム `check` フック等を提供するロード済みコマンドプラグイン一覧（`lim check` と共通）。 */
    private readonly commandPlugins: readonly CommandPlugin[] = [],
  ) {
    this.cast = readCast(project);
    this.baseRegistry = createRegistry(CORE_COMMANDS, plugins.specs);
    const defaults = this.readConfig().commandDefaults;
    this.registry = withCommandDefaults(this.baseRegistry, defaults);
    this.defaultsKey = JSON.stringify(defaults ?? {});
    this.implementations = plugins.implementations;
    this.sweepData = this.liveDataReader();
    for (const c of plugins.commands ?? []) if (c.targets) this.targetHooks.set(c.name, c.targets.bind(c));
    this.sweepSource = {
      standardCommands: project.plugins.length === 1 && project.plugins[0] === STD_PLUGIN,
      loadSource: async (file) => {
        await pauseSweep();
        return this.programSource(file, this.read(file));
      },
      // ランタイムが `ctx.data` でプロジェクトデータを参照できるようにする（データ駆動で遷移先を決めるコマンドの先へ到達ルートを繋げるため、
      // Studio 上でのデータ編集も即時反映されるよう mtime 監視付きのリーダーを渡す）
      runtime: this.runtimeOptions(this.sweepData),
      entry: project.config.entry,
      pause: () => pauseSweep(),
    };
    this.sweeper = new Sweeper(this.sweepSource);
  }

  static async open(project: Project, options: { preload?: boolean } = {}): Promise<StudioWorkspace> {
    const started = Date.now();
    // ロード失敗したプラグインはスキップして起動を継続し、トップバー警告およびチェック画面の「プラグイン」カテゴリで報告する
    const plugins = await loadCommandPlugins(project, { skipBroken: true });
    const loaded = Date.now();
    const sources: Record<string, string> = Object.fromEntries(CORE_COMMANDS.map((c) => [c.name, "core"]));
    for (const p of plugins) for (const c of p.commands) sources[c.name] = p.name;
    const ws = new StudioWorkspace(project, combinePlugins(plugins), sources, plugins);
    // 画面の初回取得は全ファイルを解析する。変更検知用の読み取りと同じ本文を使い、
    // 一覧を開かない CLI 等ではキャッシュを作らない。保存前は必ずディスクから読み直す。
    for (const file of ws.files()) {
      const hash = options.preload ? ws.source(file).hash : hashText(readFileSync(ws.path(file), "utf8"));
      ws.known.set(file, hash);
    }
    ws.openTimes = { plugins: loaded - started, files: Date.now() - loaded };
    return ws;
  }

  private journalStore: Journals | null = null;
  /** ファイル移動・更新操作の ⌘Z 用ジャーナルストア（`./file-undo.ts`、初回アクセス時に遅延初期化して旧セッションの退避領域を掃除）。 */
  get journals(): Journals {
    return (this.journalStore ??= new Journals(this.project.root));
  }

  /** ワークスペース初回オープン時のフェーズ別所要時間（ミリ秒、起動遅延時の診断ログ出力用）。 */
  openTimes: { plugins: number; files: number } = { plugins: 0, files: 0 };

  // ---- 読み取り API ----

  /** シナリオディレクトリ配下の `.lim` ファイル名一覧（名前順、サブフォルダは `"part1/chapter2"`、ドット始まり除外、`lim check`・`lim build` と共通）。 */
  files(): string[] {
    return listScenarioFiles(this.project.paths.scenario).map((f) => f.name);
  }

  path(file: string): string {
    if (!isFileName(file)) throw new StudioError(400, `ファイル名として使えません: ${file}`);
    const path = join(this.project.paths.scenario, `${file}.lim`);
    // シナリオディレクトリ内部にプロジェクト外を指すシンボリックリンクが仕込まれていた場合は書き込み・参照を拒否する
    // （`paths.scenario` 自体にプロジェクト外のパスが明示設定されている構成はユーザーの意図した設定として許可する）
    const scenario = this.project.paths.scenario;
    const inRoot = within(this.project.root, scenario);
    if (inRoot ? !containedPath(this.project.root, path) : !containedPath(scenario, path)) throw new StudioError(400, `シナリオフォルダの外を指すリンクの先には保存できません: ${file}.lim`);
    return path;
  }

  /** シナリオ内で表示される全画像パスを登場順に列挙する（おまけの CG 自動登録 `extra.cgAuto` の展開表示用）。 */
  /** シナリオ内で表示される全画像パスを登場順に列挙する（おまけの CG 自動登録 `extra.cgAuto` の展開表示用）。 */
  shownImages(): string[] {
    return shownImages(this.files().map((f) => [f, this.read(f).script] as const), this.registry);
  }

  private source(file: string): ScenarioSource {
    const path = this.path(file);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) throw new StudioError(404, `${file}.lim がありません`);
    const stable = Number.isFinite(st.ctimeMs) && Date.now() - Math.max(st.ctimeMs, st.mtimeMs) > 1000;
    const stamp = stable ? `${st.dev}/${st.ino}/${st.size}/${st.mtimeMs}/${st.ctimeMs}` : undefined;
    const cached = this.parsed.get(file);
    if (stamp && cached?.stamp === stamp) return cached;
    const text = readFileSync(path, "utf8");
    if (cached?.text === text) {
      if (stamp) cached.stamp = stamp;
      else delete cached.stamp;
      return cached;
    }
    const hash = hashText(text);
    const parsed = { hash, text, ...(stamp ? { stamp } : {}) };
    this.parsed.set(file, parsed);
    return parsed;
  }

  private read(file: string): Parsed {
    const source = this.source(file);
    const script = source.script ??= parse(source.text, file, { speakers: this.cast.speakers });
    return { hash: source.hash, text: source.text, script };
  }

  /** エディタ用の解析結果をプレビュー・全ルートテストでも共有する。Runtime 側でも本文と話者を照合する。 */
  private programSource(file: string, { text, script }: Parsed): string {
    const cached = this.programCache.get(file);
    if (cached?.script !== script) {
      this.programCache.set(file, { source: text, speakers: this.cast.speakers.join("\n"), script, program: buildProgram(script) });
    }
    return text;
  }

  /** 未保存のシナリオテキストをディスク上のファイルと同一のパーサー設定（登録話者一覧）でパースする。 */
  parseText(file: string, text: string): Script {
    const cached = this.parsed.get(file);
    if (cached?.text === text && cached.script) return cached.script;
    return parse(text, file, { speakers: this.cast.speakers });
  }

  /** 指定シナリオをディスクから読み取ってパース結果を返す（ハッシュ不変時はキャッシュを再利用）。 */
  script(file: string): { text: string; hash: string; script: Script } {
    return this.read(file);
  }

  /** コマンド名 → 提供元（`"core"`・`"std"`・プラグイン名）のマップを返す。 */
  get commandSources(): Readonly<Record<string, string>> {
    return this.sources;
  }

  /** プロジェクトのコマンド既定値適用済みのコマンド仕様レジストリを返す。 */
  get commands(): Registry {
    return this.registry;
  }

  /** プロジェクト既定値適用前のベースコマンド仕様レジストリを返す（既定値自体のバリデーション用）。 */
  get baseCommands(): Registry {
    return this.baseRegistry;
  }

  /** 直近に読み込んだ `cast.json` の内容を返す。 */
  get castFile(): CastFile {
    return this.cast;
  }

  /**
   * 最新の `liminalia.json` を読み取る（外部・UI 編集に追従するため毎回ファイルを確認し、文字列が前回と同一ならパース済みオブジェクトを再利用する）。
   * 読み取りや JSON パースに失敗した場合はサーバー起動時の設定へフォールバックする。
   */
  readConfig(): ProjectConfig {
    let text: string;
    try {
      text = readFileSync(join(this.project.root, "liminalia.json"), "utf8");
    } catch {
      // ファイル読み取り失敗時は起動時の設定で継続する（構文エラー自体は check() が位置付きで報告する）
      return this.project.config;
    }
    return this.configFromText(text);
  }

  private configFromText(text: string | null): ProjectConfig {
    if (text === null) return this.project.config;
    if (this.config?.text === text) return this.config.value;
    try {
      const value = JSON.parse(text) as ProjectConfig;
      this.config = { text, value };
      return value;
    } catch {
      // JSON パースエラー時も起動時の設定で継続する（check() が位置付きで報告する）
      return this.project.config;
    }
  }

  /** 変数の初期値マップ（`liminalia.json` の `variables`）を最新設定から返す。 */
  readVariables(): Record<string, Value> {
    return (this.readConfig().variables as Record<string, Value> | undefined) ?? {};
  }

  /** ゲーム UI 設定（`liminalia.json` の `ui`）を最新設定から返す。 */
  readUi(): UiConfig | undefined {
    return this.readConfig().ui;
  }

  /** 立ち絵の登場順自動配置ルール（`liminalia.json` の `autoLayout`）を解決する（持続トラックやシーン情報の立ち位置表示をプレイヤーと一致させるため）。 */
  private autoLayoutOption(config = this.readConfig()): { autoLayout?: AutoLayoutRules } {
    const rules = autoLayoutRules(config.autoLayout);
    return rules ? { autoLayout: rules } : {};
  }

  /**
   * `liminalia.json` または `voice-lock.json` の変更後にランタイム設定を再構築し、スイープ結果に影響する項目
   * （変数初期値・言語・章・バージョン・チャット台詞表示・括弧設定・コマンド既定値・自動配置・実績・エンディング定義・`afterLoad`・ボイス固定）が
   * 変化していればスイープキャッシュを無効化して `true` を返す（コマンド既定値変更時はレジストリも再構築）。
   */
  variablesChanged(): boolean {
    const next = this.runtimeOptions(this.sweepData);
    const defaultsKey = JSON.stringify(next.commandDefaults ?? {});
    const defaultsChanged = defaultsKey !== this.defaultsKey;
    if (defaultsChanged) {
      this.defaultsKey = defaultsKey;
      this.registry = withCommandDefaults(this.baseRegistry, next.commandDefaults);
    }
    const changed = defaultsChanged || sweepKey(next) !== sweepKey(this.sweepSource.runtime);
    this.sweepSource.runtime = next;
    if (!changed) return false;
    this.project.config.variables = next.variables ?? {};
    this.invalidate();
    return true;
  }

  /** シーン改名等で `liminalia.json` の `entry`・`afterLoad` が書き換わった際、サーバー再起動なしでスイーパーとマップの開始点を更新する。 */
  targetsChanged(): void {
    const { entry, afterLoad } = this.readConfig();
    this.project.config.entry = entry;
    if (afterLoad) this.project.config.afterLoad = afterLoad;
    this.sweepSource.entry = entry;
    this.sweepSource.runtime = this.runtimeOptions(this.sweepData);
    this.invalidate();
  }

  /** プラグインコマンドのフックが解決した動的遷移先マップ（`"ファイル:行"` → 遷移先配列）を返す。 */
  promised(): Map<string, string[]> {
    return promisedTargets(this.mapInput());
  }

  /** 素材インデックスキャッシュを即時破棄する（素材移動・削除直後にウォッチャー通知を待たず更新するため）。 */
  forgetAssets(): void {
    this.assetIndex = null;
    this.assetRev++;
  }

  /** 素材ディレクトリの変更リビジョン番号を返す。 */
  get assetRevision(): number {
    return this.assetRev;
  }

  /** 素材ディレクトリのファイル監視が有効かどうかを返す。 */
  get assetListCacheEnabled(): boolean {
    return this.watchingAssets;
  }

  /** 素材ディレクトリのウォッチャー監視開始を通知し、素材一覧キャッシュを有効化する。 */
  enableAssetListCache(): void {
    this.watchingAssets = true;
  }

  /** プロジェクトデータの変更を通知し、フローチャートキャッシュを無効化する。 */
  forgetData(): void {
    this.dataRev++;
    this.mapCache = null;
  }

  fileText(file: string): FileText {
    const path = this.path(file);
    if (!existsSync(path)) throw new StudioError(404, `${file}.lim がありません`);
    const text = readFileSync(path, "utf8");
    const hash = hashText(text);
    return { file, text, hash };
  }

  projectInfo(): ProjectInfo {
    const sources = this.files().map(file => [file, this.read(file)] as const);
    const files: FileInfo[] = sources.map(([file, { text, hash, script }]) => {
      const cached = this.fileSummaries.get(script);
      if (cached) return cached;
      const labels: FileInfo["labels"] = [];
      const defines: NonNullable<FileInfo["defines"]> = [];
      for (const s of script.body) {
        if (s.kind === "label") labels.push({ name: s.name, line: s.line });
        else if (s.kind === "define" && s.name !== "") defines.push({ name: s.name, line: s.line });
      }
      const markers = sceneMarkers(text);
      const speakerCounts = scriptSpeakerCounts(script);
      const summary: FileInfo = { file, lines: text.split("\n").length, hash, labels, speakerCounts, ...(markers.length > 0 ? { markers } : {}), ...(defines.length > 0 ? { defines } : {}), ...(script.draft ? { draft: true as const } : {}) };
      this.fileSummaries.set(script, summary);
      return summary;
    });
    const { config, screen } = this.project;
    // チェック・フォーマット設定はサーバー再起動なしで効くよう最新の `liminalia.json` から取得する
    const current = this.readConfig();
    const { check, fmt } = current;
    return {
      id: config.id,
      title: config.title,
      entry: config.entry,
      screen,
      files,
      speakers: this.cast.speakers,
      ...(config.languages?.[0] ? { language: config.languages[0] } : {}),
      cast: this.cast.cast as Cast,
      commands: this.commandsWithDataKeys(current.ui),
      commandSources: this.sources,
      // マクロのキャスト型引数が表示中キャラ優先（`shown`）かどうかもマクロ本体から推論して補完候補の並び順に反映させる
      macros: [...projectMacros(sources.map(([file, parsed]) => [file, parsed.script] as const), (name) => this.commands.get(name)).values()],
      assets: this.assets(),
      importManaged: config.import?.tyrano !== undefined,
      ...(config.allowScript ? { allowScript: true } : {}),
      ...this.autoLayoutOption(current),
      ...(check?.punctuation !== undefined ? { punctuation: check.punctuation } : {}),
      ...(check?.severity !== undefined ? { severity: check.severity } : {}),
      ...(fmt?.indent !== undefined ? { formatIndent: fmt.indent } : {}),
      ...(fmt?.expressions === false ? { formatExpressions: false as const } : {}),
      ...(config.languages?.length ? { languages: config.languages } : {}),
      data: this.dataOwners(),
      ...(this.brokenPlugins().length > 0 ? { pluginErrors: this.brokenPlugins().map((e) => ({ spec: e.spec, message: e.message })) } : {}),
      ...(this.project.restricted ? { restricted: true as const } : {}),
    };
  }

  /**
   * クライアントへ渡すコマンド仕様一覧を構築する。データキー参照引数（`t.dataKey`）には現在のデータ項目名を `suggest` 候補として注入し、
   * 色調引数（`@tone` や `@bg` の `tone=`）には `ui.tones`、NVL スタイル引数（`@nvl` の `style=`）には `ui.nvlStyles` の定義名も補完候補に追加する。
   */
  private commandsWithDataKeys(ui: ProjectConfig["ui"]): CommandSpec[] {
    const read = this.dataReader();
    return [...this.registry.values()].map((spec) => {
      let params: Record<string, CommandSpec["params"][string]> | null = null;
      for (const [name, p] of Object.entries(spec.params)) {
        if (p.type.kind !== "string") continue;
        const keys = p.type.data ? (dataKeys(read(p.type.data.file), p.type.data.path) ?? []) : uiParamNames(p.type, ui);
        if (keys.length === 0 && !p.type.data) continue;
        params ??= { ...spec.params };
        params[name] = { ...p, type: { ...p.type, suggest: [...new Set([...(p.type.suggest ?? []), ...keys])] } };
      }
      return params ? { ...spec, params } : spec;
    });
  }

  /** ロード失敗したプラグイン一覧を返す（プロジェクト外パスが存在しないだけの環境依存エラーは除外）。 */
  brokenPlugins(): PluginLoadError[] {
    return (this.project.pluginErrors ?? []).filter((e) => !e.outside);
  }

  /** プラグインがスキーマ宣言したデータファイルとその担当プラグイン一覧を返す（同一ファイルは後勝ち）。 */
  private dataOwners(): { plugin: string; decl: DataDeclaration }[] {
    const byFile = new Map<string, { plugin: string; decl: DataDeclaration }>();
    for (const p of this.commandPlugins) for (const decl of p.data ?? []) byFile.set(decl.file, { plugin: p.name, decl });
    return [...byFile.values()];
  }

  /** 全ロード済みプラグイン（標準コマンド含む）のデータスキーマ宣言一覧を返す（自動フォーム生成および一括リネーム追従用）。 */
  dataDeclarations(): DataDeclaration[] {
    return dataDeclarations(this.commandPlugins);
  }

  /** プロジェクトデータ（`data/*.json`）内の翻訳対象テキスト一覧を抽出する（`lim i18n` と共通、翻訳画面表示用）。 */
  dataTexts(): DataText[] {
    return projectDataTexts(this.commandPlugins, this.dataReader());
  }

  /** 素材カテゴリフォルダ一覧（標準カテゴリおよびコマンド仕様が参照先に指定しているフォルダ）を返す。 */
  assetFolders(): string[] {
    const folders = new Set<string>(ASSET_FOLDERS);
    for (const spec of this.registry.values()) for (const p of Object.values(spec.params)) if (p.type.kind === "asset") folders.add(p.type.folder);
    return [...folders];
  }

  /** 全カテゴリの素材ファイル一覧を返す（ドット始まりのファイル・フォルダは除外）。 */
  assets(): AssetIndex {
    if (this.assetIndex) return this.assetIndex;
    const index: AssetIndex = {};
    for (const folder of this.assetFolders()) {
      const root = join(this.project.paths.assets, folder);
      const out: string[] = [];
      const walk = (dir: string) => {
        if (!existsSync(dir)) return;
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (e.name.startsWith(".")) continue;
          const p = join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.isFile()) out.push(relative(root, p).split(sep).join("/"));
        }
      };
      walk(root);
      index[folder] = out.sort();
    }
    return (this.assetIndex = index);
  }

  /**
   * 前回の構文チェックで `projectFiles` 経由で参照・存在確認されたカスタム画面関連ファイル（プロジェクト CSS・`@import` 先・`url()` 素材・画面テンプレート・画面 JS）の絶対パス集合。
   * 開発サーバーはこれらをウォッチャーに登録し、外部変更時に再チェックと画面タブ更新（`screens-changed`）を発火させる。
   */
  private checkedFiles = new Set<string>();
  /** `checkedFiles` に新規監視対象パスが追加された際に呼ばれるウォッチャー登録フック。 */
  onCheckedFiles: ((files: readonly string[]) => void) | null = null;

  /** 直近の構文チェックで参照されたプロジェクトファイル（絶対パス）の一覧を返す。 */
  checkedProjectFiles(): string[] {
    return [...this.checkedFiles];
  }

  /** 外部変更されたファイルパスが構文チェック参照対象に含まれていれば `screens-changed` イベントを返す。 */
  screenFileChanged(path: string): StudioEvent | null {
    return this.checkedFiles.has(path) ? { type: "screens-changed" } : null;
  }

  /** 参照されたファイルパスを記録し、新規パスがあれば完了時に `onCheckedFiles` へ通知する `projectFileReader` ラッパーを生成する。 */
  private recordedProjectFiles(): ReturnType<typeof projectFileReader> {
    const reader = projectFileReader(this.project.root);
    const read = new Set<string>();
    const note = (path: string) => {
      const abs = join(this.project.root, ...path.split("/"));
      if (abs.startsWith(this.project.root + sep)) read.add(abs);
    };
    queueMicrotask(() => {
      const added = [...read].filter((f) => !this.checkedFiles.has(f));
      this.checkedFiles = read;
      if (added.length > 0) this.onCheckedFiles?.(added);
    });
    return {
      text: (path) => (note(path), reader.text(path)),
      exists: (path) => (note(path), reader.exists(path)),
    };
  }

  /** 素材ディレクトリのウォッチャーイベントを処理し、素材一覧に影響する変更であれば `assets-changed` イベントを返す。 */
  assetsChanged(path: string): StudioEvent | null {
    const rel = relative(this.project.paths.assets, path);
    if (rel.startsWith("..") || isAbsolute(rel)) return null;
    const [folder, ...rest] = rel.split(sep);
    if (!folder || folder.startsWith(".") || rest.length === 0 || rest.some((p) => p.startsWith("."))) return null;
    this.assetRev++;
    if (!this.assetFolders().includes(folder)) return { type: "assets-changed" };
    this.assetIndex = null;
    return { type: "assets-changed" };
  }

  // ---- シナリオ書き込み API ----

  /**
   * シナリオ `file` を `text` で保存する。ディスク上の現在ハッシュが `baseHash` と異なる場合は書き込まず `WriteConflict` を返す（新規作成時は `baseHash: null`）。
   * 内容が変化する場合は変更前を履歴に保存してから一時ファイル経由でアトミックに書き換える。
   * `check: true`（既定）の場合は保存後にプロジェクト全体を 1 度検査し、全体結果と当該ファイルの診断を返す（一括リネーム等の連続書き込み時は `check: false` で省略可能）。
   */
  write(file: string, text: string, baseHash: string | null, check = true): { ok: true; result: WriteResult } | { ok: false; conflict: WriteConflict } {
    const path = this.path(file);
    let current: string | null = null;
    try {
      current = readFileSync(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const currentHash = current === null ? null : hashText(current);
    if (currentHash !== baseHash) {
      if (current === null) throw new StudioError(404, `${file}.lim がありません（ほかで削除されたか、名前が変更されました）`);
      return { ok: false, conflict: { file, current: { file, text: current, hash: currentHash! } } };
    }
    const hash = hashText(text);
    let history: string | null = null;
    if (current !== text) {
      // 非 UTF-8（Shift_JIS 等）の既存ファイルを文字化けしたテキストで上書き破壊しないよう書き込み前に拒否する
      if (scenarioFileEncoding(path, current)) throw new StudioError(400, notUtf8StopMessage([file]));
      // 上書き前に旧版を保存して履歴ディレクトリの書き込み可否を確認しつつ、競合時に古い履歴を間引かないよう prune は置換成功後に行う
      if (current !== null) history = this.keepHistory(file, current);
      const dropDraftHistory = () => {
        if (history !== null) rmSync(join(this.historyDir(file), `${history}.lim`), { force: true });
      };
      let changed: string | null | undefined;
      try {
        changed = replaceFile(path, text, current);
      } catch (e) {
        dropDraftHistory();
        throw e;
      }
      if (changed !== undefined) {
        dropDraftHistory();
        if (changed === null) throw new StudioError(404, `${file}.lim がありません（ほかで削除されたか、名前が変更されました）`);
        return { ok: false, conflict: { file, current: { file, text: changed, hash: hashText(changed) } } };
      }
      if (history !== null) pruneAfterSave(this.historyDir(file), ".lim");
      this.known.set(file, hash);
      // 直後の `diagnose()` でディスク再読み込み・再パースが発生しないよう、メモリ上のパース済みキャッシュを先行更新する
      this.parsed.set(file, { hash, text, script: parse(text, file, { speakers: this.cast.speakers }) });
      this.invalidate(file);
      const by = this.writer === undefined ? {} : { by: this.writer };
      this.announce?.(current === null ? { type: "file-added", file, ...by } : { type: "file-changed", file, hash, ...by });
    }
    if (!check) return { ok: true, result: { file, hash, diagnostics: [], history } };
    const all = this.check();
    return { ok: true, result: { file, hash, diagnostics: all.diagnostics.filter((d) => d.file === file), history, check: all } };
  }

  private historyDir(file: string): string {
    this.path(file); // ファイル名を検証したうえで履歴保存先ディレクトリパスを返す
    return join(this.project.root, HISTORY_DIR, ...file.split("/"));
  }

  private keepHistory(file: string, text: string): string {
    return stageVersion(this.historyDir(file), ".lim", text);
  }

  history(file: string): HistoryEntry[] {
    return listVersions(this.historyDir(file), ".lim").map((v) => ({ id: v.id, time: new Date(v.time).toISOString(), bytes: v.bytes }));
  }

  historyItem(file: string, id: string): FileText {
    if (!/^[0-9]{8}-[0-9]{6}-[0-9]{3}(-[0-9]+)?$/.test(id)) throw new StudioError(400, `変更履歴の ID として使えません: ${id}`);
    const path = join(this.historyDir(file), `${id}.lim`);
    if (!containedPath(this.project.root, path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new StudioError(404, `${file} の変更履歴 ${id} はありません`);
    const text = readFileSync(path, "utf8");
    return { file, text, hash: hashText(text) };
  }

  /**
   * クライアントウィンドウ `by`（`STUDIO_WINDOW_HEADER`）名義で同期処理 `fn` を実行する。`fn` 内のシナリオ書き込み・削除通知には `by` が付与され、書き込み元ウィンドウ自身の再読み込みを抑止する。
   */
  as<T>(by: string | undefined, fn: () => T): T {
    const before = this.writer;
    this.writer = by;
    try {
      return fn();
    } finally {
      this.writer = before;
    }
  }

  /** サーバー側操作（リネーム・ゴミ箱移動・復元）で削除または復元されたシナリオファイルを内部ハッシュ表へ反映し、クライアントへ通知する。 */
  touched(path: string): void {
    const e = this.changed(path);
    if (e?.type === "file-added" || e?.type === "file-changed" || e?.type === "file-removed") this.announce?.(this.writer === undefined ? e : { ...e, by: this.writer });
  }

  // ---- 外部変更の検知 ----

  /**
   * ファイルウォッチャーから変更ファイルの絶対パスを受け取り、クライアントへ通知すべき `StudioEvent` があれば返す（自身の直近書き込みと同一ハッシュなら無視）。
   */
  changed(path: string): StudioEvent | null {
    if (path === this.project.paths.cast) {
      this.cast = readCast(this.project);
      // `cast.json` の話者一覧が変わると台詞行のパース結果自体が変わるため AST・プログラムキャッシュを全クリアする
      this.parsed.clear();
      this.programCache.clear();
      this.sweepSource.runtime = this.runtimeOptions(this.sweepData);
      this.invalidate();
      return { type: "cast-changed" };
    }
    const rel = relative(this.project.paths.scenario, path);
    if (rel.startsWith("..") || isAbsolute(rel) || !rel.endsWith(".lim")) return null;
    const file = rel.slice(0, -4).split(sep).join("/");
    if (!isFileName(file)) return null;
    const known = this.known.get(file);
    if (!existsSync(path)) {
      if (known === undefined) return null;
      this.known.delete(file);
      this.parsed.delete(file);
      this.programCache.delete(file);
      this.invalidate(file);
      return { type: "file-removed", file };
    }
    const text = readFileSync(path, "utf8");
    const hash = hashText(text);
    if (hash === known) return null;
    this.known.set(file, hash);
    this.parsed.set(file, { hash, text, script: parse(text, file, { speakers: this.cast.speakers }) });
    this.invalidate(file);
    return known === undefined ? { type: "file-added", file } : { type: "file-changed", file, hash };
  }

  /** シナリオまたは話者変更時にスイープ・マップキャッシュを無効化する（単一ファイル編集時はそれより上流のエントリキャッシュを温存）。 */
  private invalidate(changedFile?: string): void {
    this.generation++;
    this.checkCache = null;
    this.mapCache = null;
    if (changedFile) this.sweeper.invalidateFile(changedFile);
    else this.sweeper.reset();
    this.sweeps.clear();
    this.pinned.clear();
  }

  // ---- 構文・整合性チェック ----

  /**
   * 未保存のシナリオテキスト `text` をプロジェクト全体の他ファイルと合わせて検証し、診断結果を返す（プラグインの `ctx.check` や AI 提案の事前検証用）。
   * `lim check` と同一基準で対象ファイルのみ `text` に差し替えて検査し、`scope: "project"` の場合は他ファイルへの波及エラーも含めて全件返す（MCP 用）。
   */
  checkText(file: string, text: string, scope: "file" | "project" = "file"): Diagnostic[] {
    // Studio 固有の `category` フィールドを除いた標準の `Diagnostic` 形式で返す
    const all = this.diagnose({ file, text }).map(({ category: _category, ...d }): Diagnostic => d);
    return scope === "project" ? all : all.filter((d) => d.file === file);
  }

  /**
   * 現在のプロジェクト全体の構文・整合性チェックを実行し、カテゴリ別に集計して返す（保存ごとに呼ばれるため設定読み込み等を最小化）。
   */
  private checkInputs(): CheckInputs {
    const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : null;
    return { files: this.files(), config: read(join(this.project.root, "liminalia.json")), cast: read(this.project.paths.cast), voiceLock: read(this.project.paths.voiceLock) };
  }

  check(): CheckResult {
    const inputs = this.checkInputs();
    const digest = (text: string | null) => text === null ? "" : hashText(text);
    const key = [this.generation, this.assetRev, inputs.files.join("\0"), digest(inputs.config), digest(inputs.cast), digest(inputs.voiceLock)].join("|");
    // ウォッチャー有効時かつ全入力フィンガープリントが前回と一致する場合はキャッシュ済み診断結果を返す
    if (this.checkCache && this.checkCache.key === key && this.watchingAssets) {
      return this.checkCache.result;
    }
    const checked = this.diagnose(undefined, inputs);
    const counts: Record<CheckCategory, number> = { syntax: 0, command: 0, cast: 0, target: 0, asset: 0, plugin: 0 };
    for (const d of checked) counts[d.category]++;
    const result: CheckResult = { at: new Date().toISOString(), diagnostics: checked, counts };
    this.checkCache = { key, result };
    return result;
  }

  /**
   * プロジェクト全体の診断を実行する（`lim check`・VS Code・MCP と共通の `@liminalia/sdk` `projectDiagnostics` を使用）。
   * `override` 指定時は該当シナリオのみ未保存テキストで検査し、各診断へ Studio 用カテゴリ（`category`）を付与するとともに、ロード失敗プラグインに起因する未定義コマンドエラーを集約する。
   */
  private diagnose(override?: { file: string; text: string }, inputs = this.checkInputs()): CheckedDiagnostic[] {
    const config = this.configFromText(inputs.config);
    const names = inputs.files;
    if (override && !names.includes(override.file)) names.push(override.file);
    const files = new Map<string, { script: Script; text: string }>();
    // 非 UTF-8 エンコーディングのシナリオは `bad-encoding` 診断のみを出し文字化け行の構文エラーは抑止する（`lim check` と同仕様）
    const encodings = new Map<string, string>();
    for (const file of names.sort()) {
      if (file === override?.file) {
        files.set(file, { script: parse(override.text, file, { speakers: this.cast.speakers }), text: override.text });
        continue;
      }
      const { script, text } = this.read(file);
      files.set(file, { script, text });
      const encoding = text.includes("\uFFFD") ? scenarioFileEncoding(this.path(file), text) : null;
      if (encoding) encodings.set(file, encoding);
    }
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
    const schema = (name: "liminalia" | "cast" | "lang") => {
      try {
        return configSchema(name);
      } catch {
        // JSON Schema ファイルを読み込めない環境（スマホ版 Service Worker など）では JSON 構文チェックのみを行う
        return null;
      }
    };
    // 素材ファイルの実在確認（同一パスへの重複 stat を避けるため Map でメモ化する）
    const exists = new Map<string, boolean>();
    const has = (folder: string, path: string) => {
      const key = `${folder}/${path}`;
      let found = exists.get(key);
      if (found === undefined) exists.set(key, (found = existsSync(join(this.project.paths.assets, folder, path))));
      return found;
    };
    const index = this.assets();
    const castFile = relative(this.project.root, this.project.paths.cast).split(sep).join("/");
    const templateRules = screenTemplateRules();
    const { config: configText, cast: castText } = inputs;
    let assetActual: ReturnType<typeof assetNames>;
    let assetHead: ReturnType<typeof assetHeads>;
    let assetSvgText: ReturnType<typeof assetSvgTexts>;
    if (this.watchingAssets && this.assetCheckCache && this.assetCheckCache.rev === this.assetRev) {
      assetActual = this.assetCheckCache.actual;
      assetHead = this.assetCheckCache.head;
      assetSvgText = this.assetCheckCache.svgText;
    } else {
      assetActual = assetNames(this.project.paths.assets);
      assetHead = assetHeads(this.project.paths.assets);
      assetSvgText = assetSvgTexts(this.project.paths.assets);
      if (this.watchingAssets) this.assetCheckCache = { rev: this.assetRev, actual: assetActual, head: assetHead, svgText: assetSvgText };
    }
    const pluginConfigKey = `${configText ?? ""}|${this.assetRev}`;
    if (!this.pluginCheckCache || this.pluginCheckCache.configKey !== pluginConfigKey) {
      this.pluginCheckCache = {
        configKey: pluginConfigKey,
        screens: templateRules ? pluginScreens(this.project.root, config.plugins) : [],
        versions: engineVersionDiagnostics(this.project),
      };
    }
    const diagnostics = projectDiagnostics({
      root: this.project.root,
      files,
      config,
      configText,
      cast: this.cast.cast,
      speakers: this.cast.speakers,
      castText,
      castFile,
      schemas: { liminalia: schema("liminalia"), cast: schema("cast"), lang: schema("lang") },
      registry: this.registry,
      baseRegistry: this.baseRegistry,
      plugins: this.commandPlugins,
      data: this.dataReader(),
      dataText: (name) => {
        const path = join(this.project.paths.data, ...name.split("/"));
        return path.startsWith(this.project.paths.data + sep) && existsSync(path) ? readFileSync(path, "utf8") : undefined;
      },
      dataFolder: relative(this.project.root, this.project.paths.data).split(sep).join("/") || "data",
      translations: (config.languages ?? []).slice(1).map((language) => ({ language, text: read(join(this.project.paths.lang, `${language}.json`)) })),
      // ファイル名の大文字・小文字不一致（`asset-case-mismatch`）も `lim check` と同様に検査する
      assets: { exists: has, files: (folder) => index[folder], actual: assetActual, head: assetHead, svgText: assetSvgText },
      voiceLockText: inputs.voiceLock,
      // パック内のシナリオおよび翻訳ファイルも検査対象に含める（`lim check` と同仕様）
      packs: listPackSources(this.project.root),
      // プロジェクト CSS（`ui.css`）およびその中の `url()` 素材参照を検査する
      projectFiles: this.recordedProjectFiles(),
      readFont: (file) => {
        const path = join(this.project.paths.assets, "others", file);
        return existsSync(path) ? readFileSync(path) : null;
      },
      encodings,
      // カスタム画面テンプレート（`ui.templates`）を検査する（標準画面ルールはサーバー起動元から `setScreenTemplateRules` で注入）
      screenTemplates: templateRules ? { rules: templateRules, plugins: this.pluginCheckCache.screens } : null,
      // プラグイン `package.json` のエンジンバージョン互換性診断を追加する
      more: this.pluginCheckCache.versions,
      adjust: (list, syntax) => {
        const out = [...list];
        // ロード失敗したプラグインがある場合、それに付随する大量の「未定義のコマンド」エラーをプラグイン読み込みエラー診断へ集約する
        const brokenPlugins = this.brokenPlugins();
        if (brokenPlugins.length > 0) {
          const isUnknown = (d: Diagnostic) => d.code === "unknown-command" && /^コマンド @\S+ はありません$/.test(d.message);
          const unknown = out.filter(isUnknown);
          const names = [...new Set(unknown.map((d) => /@(\S+)/.exec(d.message)![1]!))];
          for (let i = out.length - 1; i >= 0; i--) if (isUnknown(out[i]!)) out.splice(i, 1);
          out.unshift(...pluginLoadDiagnostics(brokenPlugins, names, unknown.length));
        }
        // カテゴリ分類を確定してから抑制する（lim-ignore で抑制されてもカテゴリは変わらない）
        return out.map((d): CheckedDiagnostic => ({ ...d, category: syntax.has(d) ? "syntax" : categoryOf(d) }));
      },
    }, this.fileChecks);
    // 未使用の lim-ignore に対する警告は抑制処理後に追加されるため未分類になる（シナリオ記法として syntax カテゴリに分類）
    return diagnostics.map((d): CheckedDiagnostic => ("category" in d ? (d as CheckedDiagnostic) : { ...d, category: "syntax" }));
  }

  /**
   * ヘッドレス実行用のランタイムオプションを構築する（現在地スイープ・全ルートテスト・ボイス番号固定で共用）。
   * プレイヤーと同じ `@liminalia/runtime` の `projectRuntimeOptions` を最新の `liminalia.json` と `voice-lock.json` から生成する（原文言語・翻訳なし）。
   */
  runtimeOptions(loadData: (name: string) => unknown = this.dataReader()): ProjectRuntimeOptions & { programCache: ProgramCache } {
    // コンパイル済みプログラムは本文と話者一覧が変わらない限り実行間で再利用する（`ProgramCache`）
    return { ...projectRuntimeOptions({ config: this.readConfig(), speakers: this.cast.speakers, commands: this.implementations, cast: this.cast.cast, voiceLock: this.readVoiceLock(), loadData }), programCache: this.programCache };
  }


  /** `voice-lock.json` を読み取る（未存在・破損時はプレイヤーと同様に null を返し、エラー報告は `check()` 側に任せる）。 */
  private readVoiceLock(): VoiceLock | null {
    try {
      return readVoiceLock(this.project);
    } catch {
      // パース不能な `voice-lock.json` は未固定扱いで実行を継続する（`bad-voice-lock` 診断で別途報告される）
      return null;
    }
  }

  /**
   * エントリポイントおよび各ファイル単独からの全ルートテストを実行する（`lim coverage` 相当）。
   * 実行結果は当時のファイルハッシュとともに `.liminalia/coverage.json` に保存する（キャンセル時は保存しない）。
   */
  async coverage(runs = DEFAULT_COVERAGE_RUNS, onProgress?: (p: CoverageProgress) => void, signal?: AbortSignal): Promise<CoverageResult> {
    // 下書き指定（`// lim: draft`）のシナリオはカバレッジ実行および変更検知の対象から除外する
    const scripts = new Map(this.files().map((file) => [file, this.read(file)] as const).filter(([, parsed]) => !parsed.script.draft));
    const hashes = Object.fromEntries([...scripts].map(([file, parsed]) => [file, parsed.hash]));
    const inputs = this.coverageInputs();
    const entry = this.readConfig().entry || this.project.config.entry;
    const options = {
      ...(signal ? { signal } : {}),
      loadSource: async (file: string) => {
        const parsed = scripts.get(file);
        if (!parsed) throw new StudioError(404, `${file}.lim がありません`);
        return this.programSource(file, parsed);
      },
      runtime: this.runtimeOptions(),
      runs,
    };
    const promised = promisedTargets({ scripts, registry: this.registry, hooks: this.targetHooks, data: this.dataReader() });
    const route = await routeCoverage({
      ...options,
      entry,
      ...(onProgress ? { onProgress: (p: { done: number; total: number }) => onProgress({ phase: "route", file: entry, ...p }) } : {}),
    });
    const report = await coverage({
      ...options,
      ...(onProgress ? { onProgress: (p: { done: number; total: number; file: string }) => onProgress({ phase: "files", ...p }) } : {}),
      files: [...scripts.keys()],
      promised,
    });
    const fileResult = (file: string, lines: number[], reached?: ReadonlySet<number>) => {
      const unreached = lines.filter((line) => !reached?.has(line));
      return { file, lines: lines.length, reached: lines.length - unreached.length, unreached };
    };
    const result: CoverageResult = {
      at: new Date().toISOString(),
      files: report.files.map((f) => fileResult(f.file, f.lines, route.reached.get(f.file))),
      diagnostics: route.diagnostics.map((d) => d.diagnostic),
      route: { entry, runs: route.runs.length, complete: route.complete },
      fileCheck: {
        files: report.files.map((f) => fileResult(f.file, f.lines, f.reached)),
        diagnostics: report.diagnostics.map((d) => d.diagnostic),
        incompleteFiles: report.files.filter((f) => !f.complete).length,
      },
      hashes,
      engine: ENGINE_VERSION,
      inputs,
    };
    if (!signal?.aborted) {
      try {
        writeAtomic(this.coveragePath(), `${JSON.stringify(result)}\n`);
      } catch (e) {
        // キャッシュファイルへの保存に失敗しても計算結果自体はそのまま返す
        console.error(e);
      }
    }
    return result;
  }

  private coveragePath(): string {
    return join(this.project.root, ".liminalia", "coverage.json");
  }

  /**
   * 前回保存された全ルートテスト結果を読み取る（未実行・破損時は null）。
   * エンジンバージョンが異なる場合や、実行後にシナリオ・設定（`coverageInputs`）が変更されている場合は `outdated: true` を付与する。
   */
  lastCoverage(): CoverageResult | null {
    let r: CoverageResult;
    try {
      const path = this.coveragePath();
      if (!existsSync(path)) return null;
      r = JSON.parse(readFileSync(path, "utf8")) as CoverageResult;
      if (!(typeof r.at === "string" && Array.isArray(r.files) && Array.isArray(r.diagnostics))) return null;
    } catch {
      // 保存結果が存在しない、または読み取れない場合は未実行として null を返す
      return null;
    }
    const { outdated: _, ...result } = r;
    if (result.engine !== ENGINE_VERSION) return { ...result, outdated: "engine" };
    if (!result.route || !result.fileCheck) return { ...result, outdated: "scope" };
    if (result.inputs !== this.coverageInputs()) return { ...result, outdated: "settings" };
    return result;
  }

  /**
   * シナリオ本文以外で全ルートテストの実行結果に影響する入力群（`liminalia.json`・`cast.json`・`voice-lock.json`・`data/*.json`・プラグインコマンド定義元）の統合ハッシュを算出する。
   */
  coverageInputs(): string {
    const hash = createHash("sha256");
    const add = (name: string, path: string) => {
      let text = "";
      try {
        text = readFileSync(path, "utf8");
      } catch {
        // 未存在・読み取り不能ファイルは空データとしてハッシュに含める（後から作成・修復された際にハッシュが変化するようにするため）
      }
      hash.update(`${name}\0${text}\0`);
    };
    add("liminalia.json", join(this.project.root, "liminalia.json"));
    add("cast.json", this.project.paths.cast);
    // `voice-lock.json` と全プロジェクトデータファイルもハッシュ計算に含める
    add("voice-lock.json", this.project.paths.voiceLock);
    for (const name of dataFiles(this.project.paths.data)) add(`data/${name}`, join(this.project.paths.data, ...name.split("/")));
    hash.update(JSON.stringify(Object.entries(this.sources).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
    return hash.digest("hex").slice(0, 16);
  }

  // ---- シナリオ分岐マップ（フローチャート） ----

  private mapCacheEntry(): {
    key: string;
    map: StoryMap;
    scripts: Map<string, Script>;
    mapJson: string | null;
    mapGz: (() => Promise<Buffer>) | null;
    castJson: string | null;
    castGz: (() => Promise<Buffer>) | null;
  } {
    const config = this.readConfig();
    const endingKinds = config.endingKinds;
    const variables = (config.variables as Record<string, Value> | undefined) ?? {};
    const key = `${this.generation}|${this.dataRev}|${this.project.config.entry}|${JSON.stringify(endingKinds ?? null)}|${JSON.stringify(variables)}`;
    if (this.watchingAssets && this.mapCache?.key === key) return this.mapCache;
    const input = this.mapInput();
    const map = buildStoryMap({ ...input, entry: this.project.config.entry, variables, ...(endingKinds ? { endingKinds } : {}) });
    const scripts = new Map<string, Script>();
    for (const [file, v] of input.scripts) scripts.set(file, v.script);
    const entry = { key, map, scripts, mapJson: null, mapGz: null, castJson: null, castGz: null };
    this.mapCache = entry;
    return entry;
  }

  /** 全シナリオから構築した分岐マップ（StoryMap）を返す。 */
  storyMap(): StoryMap {
    return this.mapCacheEntry().map;
  }

  /** StoryMap とパース済み Script マップを単一パスで取得する（GET /map/cast での二重読み込み防止用）。 */
  storyMapWithScripts(): { map: StoryMap; scripts: Map<string, Script> } {
    const entry = this.mapCacheEntry();
    return { map: entry.map, scripts: entry.scripts };
  }

  /** StoryMap の JSON 文字列と遅延 gzip 圧縮プロバイダを返す（未変更の間キャッシュを再利用）。 */
  storyMapJson(): { json: string; gz: () => Promise<Buffer> } {
    const entry = this.mapCacheEntry();
    const json = (entry.mapJson ??= JSON.stringify(entry.map));
    return {
      json,
      gz: entry.mapGz ??= gzipOnce(json),
    };
  }

  /** シーン別話者一覧の JSON 文字列と遅延 gzip 圧縮プロバイダを返す（未変更の間キャッシュを再利用）。 */
  mapCastJson(): { json: string; gz: () => Promise<Buffer> } {
    const entry = this.mapCacheEntry();
    const json = (entry.castJson ??= JSON.stringify(sceneSpeakers(entry.map, entry.scripts)));
    return {
      json,
      gz: entry.castGz ??= gzipOnce(json),
    };
  }

  /**
   * 任意のシナリオ本文マップ（ファイル名 → 本文）から StoryMap を構築する（AI 作業コピーのフローチャート差分計算用）。
   * パーサー設定・コマンド遷移定義・プロジェクトデータは読み込み済みの現プロジェクトのものを使用し、作業コピー側のプラグインコードは実行しない。
   */
  storyMapOf(texts: ReadonlyMap<string, string>): StoryMap {
    const scripts = new Map<string, { script: Script; text: string }>();
    for (const file of [...texts.keys()].sort()) {
      const text = texts.get(file)!;
      scripts.set(file, { script: this.parseText(file, text), text });
    }
    const endingKinds = this.readConfig().endingKinds;
    return buildStoryMap({ scripts, registry: this.registry, hooks: this.targetHooks, data: this.dataReader(), entry: this.project.config.entry, variables: this.readVariables(), ...(endingKinds ? { endingKinds } : {}) });
  }

  /** StoryMap 構築および全ルートテストに渡すスクリプト・コマンドレジストリ・フック・データ入力一式を組み立てる。 */
  private mapInput(): Pick<StoryMapInput, "scripts" | "registry" | "hooks" | "data"> {
    const scripts = new Map<string, { script: Script; text: string }>();
    for (const file of this.files()) {
      const { script, text } = this.read(file);
      scripts.set(file, { script, text });
    }
    return { scripts, registry: this.registry, hooks: this.targetHooks, data: this.dataReader() };
  }

  /** プロジェクトデータ（`paths.data` の `.json`）を名前で読み取る単発リーダーを生成する（同一リーダー内では結果をメモ化）。 */
  /** ファイルの `mtime` を確認し、更新されていれば自動で再読み込みする長期利用向けプロジェクトデータリーダーを生成する（スイーパー常駐用）。 */
  private liveDataReader(): (name: string) => unknown {
    const cache = new Map<string, { mtime: number; value: unknown }>();
    return (raw: string): unknown => {
      const name = withJson(raw);
      const path = join(this.project.paths.data, ...name.split("/"));
      if (!path.startsWith(this.project.paths.data + sep)) return undefined;
      let mtime: number;
      try {
        mtime = statSync(path).mtimeMs;
      } catch {
        // 削除されたデータファイルはキャッシュからも除去して undefined を返す
        cache.delete(name);
        return undefined;
      }
      const known = cache.get(name);
      if (known && known.mtime === mtime) return known.value;
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        // JSON パースエラー時は undefined を返す（エラー自体は構文チェック側で報告される）
        value = undefined;
      }
      cache.set(name, { mtime, value });
      return value;
    };
  }

  private dataReader(): (name: string) => unknown {
    const cache = new Map<string, unknown>();
    return (raw: string): unknown => {
      const name = withJson(raw);
      if (!cache.has(name)) {
        let value: unknown;
        try {
          const path = join(this.project.paths.data, ...name.split("/"));
          if (path.startsWith(this.project.paths.data + sep) && existsSync(path)) value = JSON.parse(readFileSync(path, "utf8"));
        } catch {
          // JSON パースエラー時は undefined を返す（エラー自体は構文チェック側で報告される）
          value = undefined;
        }
        cache.set(name, value);
      }
      return cache.get(name);
    };
  }

  // ---- 現在地スイープ（行ごとのステージ・変数状態推論） ----

  /** 編集中（未保存）のシナリオテキストをメモリ上でスイープ実行する（ディスク上のファイルや保存済みスイープキャッシュは変更しない）。 */
  async draftSweep(file: string, text: string, line: number, signal: AbortSignal): Promise<Sweep> {
    this.path(file);
    const source = this.sweepSource;
    const disk = this.read(file);
    const pinned = this.pinned.get(file)?.sweep;
    const savedSweep = pinned?.hash === disk.hash ? pinned : this.sweeps.get(file)?.hash === disk.hash ? this.sweeps.get(file)!.sweep : null;
    let entry;
    if (pinned?.hash === disk.hash && pinned.target) entry = (await this.sweeper.entryReaching(file, pinned.target, undefined, signal)).entry;
    else if (this.sweeps.get(file)?.hash === disk.hash) entry = await this.sweeper.entryOf(file);
    signal.throwIfAborted();
    // 編集開始行より手前にある直近の未変更トップレベル本文行をチェックポイントとして復元し、ファイル先頭からの全リプレイを省略する
    const diffLine = firstDiffLine(disk.text, text);
    let checkpoint = savedSweep ? draftCheckpoint(savedSweep, file, Math.min(diffLine, line) - 1) : null;
    if (checkpoint && text.split("\n").length < checkpoint.at.line) checkpoint = null;
    const draft = new Sweeper({
      ...source,
      runtime: { ...source.runtime, programCache: new Map(this.programCache) },
      loadSource: (name) => name === file ? Promise.resolve(text) : source.loadSource(name),
      pause: () => {
        signal.throwIfAborted();
        return pauseSweep();
      },
    });
    // 行チェックポイントが使えない場合でも、ファイル流入位置より前のステップ番号がずれていなければ流入エントリ状態を引き継ぐ
    let from = checkpoint;
    if (!from && entry) {
      from = diffLine > entry.at.line ? entry : null;
    }
    const captureFrom = Math.max(1, line - 40);
    const sweep = await draft.sweep(file, from, line, captureFrom);
    return { ...sweep, hash: hashText(text) };
  }

  /**
   * AI 作業コピーのシナリオ群を使って指定ファイル・行から開始する一時セーブデータを構築する（`server/agent-play.ts` 用）。
   * プロジェクト本体や保存済みスイープキャッシュは変更しない。変更が単一ファイルのみなら既存スイープの流入状態を引き継いで高速化し、通常ルートで未到達の行は到達ルートを探索する。
   */
  async workcopyPlayStart(
    file: string,
    line: number,
    loadWorkcopy: (name: string) => string | null,
    changedFiles: ReadonlySet<string>,
    allWorkcopyTexts: () => Map<string, string>,
    signal?: AbortSignal,
  ): Promise<PlayStart | null> {
    const text = loadWorkcopy(file);
    if (text === null) return null;
    const source = this.sweepSource;
    const onlyThisFile = changedFiles.size === 0 || (changedFiles.size === 1 && changedFiles.has(file));
    let from;
    if (onlyThisFile && this.files().includes(file)) {
      const disk = this.read(file);
      const pinned = this.pinned.get(file)?.sweep;
      let entry;
      if (pinned?.hash === disk.hash && pinned.target) entry = (await this.sweeper.entryReaching(file, pinned.target, undefined, signal)).entry;
      else if (this.sweeps.get(file)?.hash === disk.hash) entry = await this.sweeper.entryOf(file);
      signal?.throwIfAborted();
      const prefix = entry && disk.text.split("\n").slice(0, entry.at.line).join("\n");
      from = entry && prefix === text.split("\n").slice(0, entry.at.line).join("\n") ? entry : undefined;
    }
    const draft = new Sweeper({
      ...source,
      runtime: { ...source.runtime, programCache: new Map(this.programCache) },
      loadSource: async (name) => {
        signal?.throwIfAborted();
        await pauseSweep();
        const w = loadWorkcopy(name);
        return w !== null ? w : this.read(name).text;
      },
      pause: () => {
        signal?.throwIfAborted();
        return pauseSweep();
      },
    });
    const speakers = this.cast.speakers;
    // 対象行自体の開始セーブ（本文行やコマンド行）が得られればその 1 行のスイープのみで即座に確定し、
    // 空行や通常ルート未到達の分岐行では前後状態の補間および到達ルート探索へ進む
    const point = await draft.sweep(file, from, line, line);
    if (point.lines[line] || point.after[line]?.before) {
      const exact = playStart(point, text, speakers, line);
      if (exact?.line === line && exact.basis === "line") return exact;
    }
    let sweep: Sweep = { ...(await draft.sweep(file, from)), hash: hashText(text) };
    let start = playStart(sweep, text, speakers, line);
    if (start && !(start.line in sweep.lines || start.line in sweep.after)) {
      const texts = allWorkcopyTexts();
      const scripts = new Map<string, Script>();
      for (const [name, src] of texts) scripts.set(name, this.parseText(name, src));
      const guide = routeGuide(this.storyMapOf(texts), scripts, file, start.line);
      const stop: SweepSignal = {
        get aborted() {
          return !!signal?.aborted;
        },
      };
      const found = await draft.entryReaching(file, start.line, guide, stop);
      if (found.entry) {
        sweep = { ...(await draft.sweep(file, found.entry)), hash: hashText(text), target: start.line };
        start = playStart(sweep, text, speakers, line);
      }
    }
    return start;
  }

  /** 同じ作品の探索は直列化する。失敗を呼び出し元に伝えても後続の探索は続ける。 */
  private queueSweep<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async collectSweep(file: string, source: Parsed, range?: LineRange | "track", entry?: Reached, target?: number): Promise<CachedSweep> {
    const window = captureWindow(source, range);
    const cast = this.cast.cast as Cast;
    const recorder = window ? stageRecorder({ rules: this.autoLayoutOption().autoLayout, side: castSides(cast) }, cast) : null;
    const capture = window && recorder ? { ...window, stage: recorder.stage } : undefined;
    const sweep: Sweep = { ...(await this.sweeper.sweep(file, entry, undefined, capture)), hash: source.hash, ...(target !== undefined ? { target } : {}) };
    return { hash: source.hash, sweep, json: null, gz: null, track: recorder?.finish(sweep) ?? null, ...(window ? { window } : {}), ...(entry ? { entry } : {}) };
  }

  /** ファイル全体の演出と指定範囲の詳細を同じ試行から得る。達成済みの経路は範囲の移動後も維持する。 */
  private async prepareSweep(file: string, range?: LineRange | "track", normalOnly = false): Promise<CachedSweep> {
    const source = this.read(file);
    const cache = !normalOnly && this.pinned.get(file)?.hash === source.hash ? this.pinned : this.sweeps;
    const old = cache.get(file);
    const previous = old?.hash === source.hash ? old : undefined;
    if (previous && covers(previous, range)) {
      remember(cache, file, previous);
      return previous;
    }
    const generation = this.generation;
    const cached = await this.collectSweep(file, source, range, previous?.entry, previous?.sweep.target);
    if (generation === this.generation) {
      remember(cache, file, cached);
      if (!previous || previous.sweep.how !== cached.sweep.how) this.routeRevision++;
    }
    return cached;
  }

  /** 範囲を省略すると、部分的なキャッシュがあっても必ず全行を返す。 */
  sweep(file: string, range?: LineRange): Promise<{ sweep: Sweep; json: string; gz: () => Promise<Buffer> }> {
    return this.queueSweep(async () => {
      const entry = await this.prepareSweep(file, range);
      return {
        sweep: entry.sweep,
        get json() {
          return (entry.json ??= JSON.stringify(entry.sweep));
        },
        gz: () => (entry.gz ??= gzipOnce(entry.json ??= JSON.stringify(entry.sweep)))(),
      };
    });
  }

  /**
   * 指定行へ到達するスイープ状態を取得する。現在のスイープ（通常ルートまたは前回の探索ルート）で既に到達済みならそれを返し、
   * 未到達ならその行を通過する選択肢ルートを探索して再計算する（`Sweeper.entryReaching`）。発見したルートはファイル変更または別行の再探索まで `pinned` に保持される。
   */
  async reach(file: string, line: number, signal?: AbortSignal, range?: LineRange): Promise<SweepReach> {
    if (signal?.aborted) return { sweep: null, reason: "cancelled" };
    // 別の行に対する探索リクエストが来た場合は進行中の探索をキャンセルする（同一行なら進行中の結果を共有）。
    // 待機中にいずれかの `.lim` が編集された場合やクライアント接続が切れた場合も探索を中断する
    const key = `${file}:${line}`;
    if (key !== this.reachKey) {
      this.reachKey = key;
      this.reachToken++;
    }
    const token = this.reachToken;
    const generation = this.generation;
    const window = range ? `${range.from}/${range.to}` : "all";
    let shared = this.activeReach;
    if (!shared || shared.token !== token || shared.generation !== generation || shared.range !== window || !shared.clients) {
      const job: ActiveReach = {
        token, generation, range: window, clients: 0,
        result: this.findLine(file, line, range, () => job.clients === 0 || token !== this.reachToken || generation !== this.generation),
      };
      shared = this.activeReach = job;
    }
    const current = shared;
    current.clients++;
    const release = () => {
      if (--current.clients === 0 && this.activeReach === current) this.activeReach = undefined;
    };
    signal?.addEventListener("abort", release, { once: true });
    try {
      const r = await current.result;
      return signal?.aborted || generation !== this.generation || token !== this.reachToken ? { sweep: null, reason: "cancelled" } : r;
    } finally {
      signal?.removeEventListener("abort", release);
      if (!signal?.aborted) release();
    }
  }

  private findLine(file: string, line: number, range: LineRange | undefined, stopped: () => boolean): Promise<SweepReach> {
    const stop: SweepSignal = {
      get aborted() {
        return stopped();
      },
    };
    return this.queueSweep(async (): Promise<SweepReach> => {
      if (stop.aborted) return { sweep: null, reason: "cancelled" };
      const source = this.read(file);
      const has = (s: Sweep) => line in s.lines || line in s.after;
      const want = range ? { from: Math.min(line, range.from), to: Math.max(line, range.to) } : undefined;
      let pinned = this.pinned.get(file);
      if (pinned?.hash === source.hash) {
        if (!covers(pinned, want)) pinned = await this.prepareSweep(file, want);
        if (stop.aborted) return { sweep: null, reason: "cancelled" };
        if (has(pinned.sweep)) return { sweep: pinned.sweep };
      }
      let normal = this.sweeps.get(file);
      if (normal?.hash === source.hash) {
        if (!covers(normal, want)) normal = await this.prepareSweep(file, want, true);
        if (stop.aborted) return { sweep: null, reason: "cancelled" };
        if (has(normal.sweep)) {
          this.pinned.delete(file);
          this.routeRevision++;
          return { sweep: normal.sweep };
        }
      }
      const found = await this.sweeper.entryReaching(file, line, this.routeGuide(file, line), stop);
      if (!found.entry) return { sweep: null, reason: found.reason };
      const cached = await this.collectSweep(file, source, want, found.entry, line);
      if (stop.aborted) return { sweep: null, reason: "cancelled" };
      remember(this.pinned, file, cached);
      this.routeRevision++;
      return { sweep: cached.sweep };
    });
  }

  /** 未到達行への到達ルート探索を高速化するための静的グラフガイド（`../sweep.ts` の `routeGuide`）を構築する。 */
  private routeGuide(file: string, line: number): RouteGuide {
    const { map, scripts } = this.mapCacheEntry();
    return routeGuide(map, scripts, file, line);
  }

  /** 指定ファイルのステージ持続トラック（背景・立ち絵・BGM 等の区間情報）をスイープ結果から抽出して返す。 */
  stageTrack(file: string): Promise<StageTrack> {
    return this.queueSweep(async () => {
      const cached = await this.prepareSweep(file, "track");
      if (cached.track) return cached.track;
      const cast = this.cast.cast as Cast;
      return cached.track = stageTrack(cached.sweep, { rules: this.autoLayoutOption().autoLayout, side: castSides(cast) }, cast);
    });
  }
}

/** ランタイム設定のうち現在地スイープの実行経路・状態に影響する項目のキャッシュキー算出。 */
/**
 * ランタイム設定のうちスイープ結果に影響する項目からキャッシュ比較キーを生成する（CG 一覧 `cg` はスイープ結果を変えないため除外し、
 * 話者・コマンド・キャストは `cast.json` 変更時やプラグイン再読み込み時に別途クリアされるため含めない）。
 */
function sweepKey(o: SweepSource["runtime"]): string {
  return JSON.stringify([o.variables ?? {}, o.language ?? "", o.chapters ?? [], o.gameVersion ?? "", o.chatDialogue ?? null, o.stripQuotes?.() ?? false, o.commandDefaults ?? {}, o.autoLayout ?? null, o.achievementGoals ?? {}, o.endingAchievements ?? {}, o.endingKinds ?? null, o.voiceLock ?? null]);
}

export const PLUGIN_REASONS_EN: Record<string, string> = {
  パッケージが見つかりません: "package not found",
  フォルダがありません: "folder not found",
  "package.json がありません": "no package.json",
  "読み込むモジュールが見つかりません（npm install で入れるか、import の書き方を確かめます）": "a module it imports wasn't found (install it with npm install or check the import)",
};

/** プラグイン読み込み失敗理由の日本語文言（`@liminalia/project` の定型理由）を英語に翻訳する。 */
export function pluginReasonEn(reason: string): string {
  const fixed = PLUGIN_REASONS_EN[reason];
  if (fixed) return fixed;
  let m = /^入口のファイル (.+) がありません$/.exec(reason);
  if (m) return `the entry file ${m[1]} doesn't exist`;
  m = /^読み込むモジュール (.+) が見つかりません（npm install で入れるか、import の書き方を確かめます）$/.exec(reason);
  if (m) return `the module ${m[1]} it imports wasn't found (install it with npm install or check the import)`;
  m = /^(.+) の書き方の誤り（(.*)）$/.exec(reason);
  if (m) return `a syntax error in ${m[1]} (${m[2]})`;
  return reason;
}

/**
 * ロード失敗したプラグイン群に対する診断リスト（「プラグイン」カテゴリ）を生成する。
 * 失敗プラグイン由来の「未定義のコマンド」一覧（`names`・`count`）は呼び出し側で分離し、先頭のプラグイン診断メッセージに統合して案内する。
 */
export function pluginLoadDiagnostics(broken: readonly Pick<PluginLoadError, "spec" | "message">[], names: readonly string[], count: number): Diagnostic[] {
  const shown = names.slice(0, 5).map((n) => `@${n}`);
  const more = names.length > 5;
  return broken.map((e, i): Diagnostic => ({
    severity: "error",
    code: "plugin-load",
    message: pluginLoadMessage(e),
    messageEn: `Can't load the plugin ${e.spec} (${pluginReasonEn(e.message)})`,
    file: "liminalia.json",
    line: 1,
    plugin: e.spec,
    ...(i === 0 && count > 0
      ? {
          hint: `未定義のコマンド ${[...shown, ...(more ? ["…"] : [])].join("、")}（${count} か所）は、このプラグインのものかもしれません。読み込めるように直すと消えます`,
          hintEn: `The unknown ${count === 1 ? "command" : "commands"} ${[...shown, ...(more ? ["…"] : [])].join(", ")} (${count} ${count === 1 ? "place" : "places"}) may belong to this plugin. They go away once it loads`,
        }
      : {}),
  }));
}

/** 診断項目を Studio チェック画面の表示カテゴリ（`CheckCategory`）に分類する（構文エラーかどうかは呼び出し側で判定）。 */
export function categoryOf(d: Diagnostic): CheckCategory {
  if (d.plugin) return "plugin";
  switch (d.code) {
    case "bad-cast":
    case "cast-ambiguous":
    case "unknown-speaker":
    case "unused-speaker":
    case "unknown-cast":
    case "unknown-appearance":
    case "unknown-variant":
    case "unknown-position":
    case "model-plugin-missing":
      return "cast";
    case "unknown-file":
    case "unknown-label":
    case "duplicate-label":
    case "bad-target":
    case "unreachable-line":
    case "unused-label":
    case "call-without-return":
      return "target";
    case "missing-asset":
    case "asset-case-mismatch":
    case "missing-voice":
    case "unshown-cg":
    case "lfs-pointer":
    case "svg-external-image":
    // プロジェクト CSS（`ui.css`）のファイル未存在および `url()` 参照先の素材未存在エラー
    case "ui-css-missing":
    case "ui-css-asset":
      return "asset";
    // 括弧対応や句読点連続などの本文タイポグラフィ検査
    case "bracket-mismatch":
    case "doubled-punctuation":
    case "space-after-exclamation":
    case "single-ellipsis":
    case "prolonged-dash":
    case "aozora-ruby":
    case "tyrano-tag":
      return "syntax";
    case "bad-value":
      // キャスト型引数の未登録キャラクター ID エラーは `cast` カテゴリへ振り分ける
      return /(キャラクター|キャスト) .* は登録されていません/.test(d.message) ? "cast" : "command";
    default:
      return "command";
  }
}

/** データ名に `.json` 拡張子がなければ補完する（`code.en` → `code.en.json` のようにドットを含むベース名にも対応）。 */
function withJson(name: string): string {
  return name.endsWith(".json") ? name : `${name}.json`;
}

/** 2 つのテキストを行単位で比較し、最初に異なる行番号（1 始まり、完全一致なら行数 + 1）を返す。 */
function firstDiffLine(a: string, b: string): number {
  const la = a.split("\n");
  const lb = b.split("\n");
  const len = Math.min(la.length, lb.length);
  for (let i = 0; i < len; i++) {
    if (la[i] !== lb[i]) return i + 1;
  }
  return la.length === lb.length ? len + 1 : len + 1;
}

/**
 * 保存済みの `Sweep` から `maxLine` 以下で最も近いトップレベル行の `Reached` チェックポイントを復元する。
 * 長いシナリオの後半を編集中に `draftSweep` が毎回 1 行目から全リプレイするのを避けるために使用する。
 */
function draftCheckpoint(sweep: Sweep, file: string, maxLine: number): Reached | null {
  if (maxLine < 1) return null;
  let bestLine = 0;
  for (const k of Object.keys(sweep.lines)) {
    const l = Number(k);
    if (l <= maxLine && l > bestLine) {
      const st = sweep.lines[l]!;
      // サブルーチン呼び出し中でないトップレベル（`callStack` が空）かつ同一ファイル内の実行位置のみを安全な再開点とする
      if (st.save.position.unit === file && st.save.callStack.length === 0) bestLine = l;
    }
  }
  if (bestLine === 0) return null;
  const st = sweep.lines[bestLine]!;
  const game: Record<string, Value> = { ...sweep.base.game, ...st.save.game };
  if (st.unset) for (const name of st.unset) delete game[name];
  const assigned = { ...sweep.base.assigned, ...st.assigned };
  const runChoices = sweep.runs[st.choices.run] ?? [];
  return {
    save: { ...st.save, game },
    temp: st.temp ?? sweep.base.temp ?? {},
    system: st.save.system ?? sweep.base.system ?? {},
    at: { file, line: bestLine },
    choices: runChoices.slice(0, st.choices.count).map((c) => ({ file: c.file, line: c.line, picked: c.option, text: c.text, count: 1 })),
    assigned,
  };
}
