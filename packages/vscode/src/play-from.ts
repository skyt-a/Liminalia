import { readFileSync } from "node:fs";
import { buildStoryMap, type Registry, type Script, type VoiceLock } from "@liminalia/lang";
import { projectRuntimeOptions, type CommandImpl, type ProjectRuntimeOptions } from "@liminalia/runtime";
import { findPlayStart, type PlaySweeps, type PlayStart } from "@liminalia/editor/play-from";
import { STUDIO_API, type Sweep, type SweepReach } from "@liminalia/editor/protocol";
import { routeGuide, Sweeper } from "@liminalia/editor/sweep";

/**
 * 「ここからテストプレイ」用に、カーソル行を実行する直前の状態（先行シーンや別ファイルで設定された背景・立ち絵・BGM・変数）から再開する
 * セーブデータを構築する。Studio の「ここからテストプレイ」と共通のロジック（@liminalia/editor の findPlayStart）を使い、
 * 到達状態は起動中の Studio 開発サーバー（GET /sweep および GET /sweep/reach）から取得し、取得できない場合は言語サーバー内で
 * 同じスイープ処理（@liminalia/editor の Sweeper と routeGuide）を実行して計算する。
 */

/** Studio 開発サーバーの API エンドポイント経由で到達状態を取得する。 */
export function remoteSweeps(url: string, fetchImpl: typeof fetch = fetch): PlaySweeps {
  const get = async <T>(path: string, query: Record<string, string | number>): Promise<T> => {
    const q = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const res = await fetchImpl(`${url}${STUDIO_API}${path}?${q}`);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return (await res.json()) as T;
  };
  return {
    sweep: (file, range) => get<Sweep>("/sweep", { file, from: range.from, to: range.to }),
    reach: (file, line, range) => get<SweepReach>("/sweep/reach", { file, line, from: range.from, to: range.to }),
  };
}

/** 言語サーバー内で到達状態を計算するために必要なプロジェクト情報（開いているファイルは未保存テキストを含む）。 */
export interface LocalProject {
  /** シナリオ名 → テキスト内容とパース済み AST のマップ。 */
  scripts: ReadonlyMap<string, { script: Script; text: string }>;
  registry: Registry;
  speakers: readonly string[];
  cast: Readonly<Record<string, unknown>>;
  /** ヘッドレス実行可能なコマンド実装一覧（コア組み込み以外の標準コマンド、および同一プロセス内で読み込めたプラグインコマンド）。 */
  implementations: readonly CommandImpl[];
  /** パース済みの liminalia.json 設定。 */
  config: { entry?: unknown; variables?: unknown; afterLoad?: unknown; ui?: unknown; extra?: unknown; commandDefaults?: unknown; endingKinds?: unknown; autoLayout?: unknown; version?: unknown; chapters?: unknown; languages?: unknown };
  /** プロジェクトデータ（paths.data 配下の .json）を名前指定で読み込む。 */
  data(name: string): unknown;
  /** 連番ボイスの番号固定データ（voice-lock.json。未作成または読み込み失敗時は null）。 */
  voiceLock?: VoiceLock | null;
}

/** voice-lock.json を読み込む。ファイルが存在しないかパースできない場合は null を返す（プレイヤー実行時と同じ扱い。構文エラーは診断機能で報告される）。 */
export function readVoiceLockFile(path: string): VoiceLock | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as VoiceLock;
  } catch {
    // パースできない voice-lock.json は未設定として扱う（プレイヤー側の player-info.ts と同じ挙動。JSON エラーは診断の bad-voice-lock で通知される）
    return null;
  }
}

/**
 * ヘッドレス実行時のランタイム設定を生成する（Studio 開発サーバーの StudioWorkspace と同様、プレイヤーと共通の
 * @liminalia/runtime の projectRuntimeOptions で構築する。言語は原文言語、翻訳データなしで実行）。
 */
export function runtimeOptions(p: LocalProject): ProjectRuntimeOptions {
  return projectRuntimeOptions({
    config: p.config,
    speakers: p.speakers,
    commands: p.implementations,
    cast: p.cast,
    voiceLock: p.voiceLock ?? null,
    // プロジェクトデータ（コマンドの ctx.data）。読み込めないとデータ参照で分岐先を決めるコマンドの先に進めない
    loadData: (name) => p.data(name),
  });
}

/** 言語サーバー内で到達状態を計算する（Studio 開発サーバーと同じ Sweeper を使用し、未到達行も同一のヒューリスティックで到達ルートを探索する）。 */
export function localSweeps(p: LocalProject): PlaySweeps {
  const entry = typeof p.config.entry === "string" && p.config.entry !== "" ? p.config.entry : "start";
  const sweeper = new Sweeper({
    loadSource: async (file) => {
      const s = p.scripts.get(file);
      if (!s) throw new Error(`${file}.lim がありません`);
      return s.text;
    },
    runtime: runtimeOptions(p),
    entry,
  });
  return {
    sweep: async (file) => ({ ...(await sweeper.sweep(file)), hash: "" }),
    reach: async (file, line) => {
      const map = buildStoryMap({ scripts: p.scripts, registry: p.registry, entry, hooks: new Map(), data: (name) => p.data(name), variables: runtimeOptions(p).variables ?? {}, endingKinds: p.config.endingKinds });
      const guide = routeGuide(map, new Map([...p.scripts].map(([f, s]) => [f, s.script] as const)), file, line);
      const found = await sweeper.entryReaching(file, line, guide);
      return { sweep: found.entry ? { ...(await sweeper.sweep(file, found.entry)), hash: "" } : null };
    },
  };
}

/** 構築されたテストプレイ開始用セーブデータ（言語サーバーの liminalia/playFrom リクエストの応答）。 */
export interface PlayFromResult {
  save: PlayStart["save"];
  /** 実際に開始する行番号（1始まり）。 */
  line: number;
  basis: PlayStart["basis"];
  /** 指定行への到達ルートが見つからず、手前の到達可能行の状態から開始した場合の元の指定行番号（1始まり）。 */
  noRoute?: number;
  /** 到達状態の計算元（Studio 開発サーバーまたは言語サーバー内ローカル計算）。 */
  source: "studio" | "local";
}

/**
 * file の line 行目（1始まり）からテストプレイを開始するセーブデータを構築する。
 * studio が渡されていれば開発サーバーから到達状態を取得し、失敗時や未指定時は local で計算する。
 * 開始できない行（@define マクロ内部やファイル末尾の空行など）では null を返す。
 */
export async function buildPlayFrom(o: { file: string; text: string; speakers: readonly string[]; line: number; studio?: PlaySweeps; local: () => PlaySweeps; log?: (message: string) => void }): Promise<PlayFromResult | null> {
  const run = async (sweeps: PlaySweeps, source: PlayFromResult["source"]): Promise<PlayFromResult | null> => {
    let noRoute: number | undefined;
    const start = await findPlayStart(sweeps, o.file, o.text, o.speakers, o.line, { noRoute: (l) => (noRoute = l) });
    return start ? { save: start.save, line: start.line, basis: start.basis, ...(noRoute !== undefined ? { noRoute } : {}), source } : null;
  };
  if (o.studio) {
    try {
      return await run(o.studio, "studio");
    } catch (e) {
      o.log?.(`Studio から現在地を取得できないため、言語サーバー側で計算します（${e instanceof Error ? e.message : String(e)}）`);
    }
  }
  return run(o.local(), "local");
}
