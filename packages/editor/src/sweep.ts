import { parseExpr, type AutoLayoutContext, type Cast, variablePaths, type Expr, type Script, type Statement } from "@liminalia/lang";
import { capture, evaluate, findRoute, walk, type ChoiceMade, type Reached, type RuntimeOptions, type RuntimeSnapshot, type StageState, type Value, type Walk } from "@liminalia/runtime";
import type { AfterState, LineState, Origin, RouteStep, StageMarks, StageTrack, StoryMap, Sweep } from "./protocol.ts";
import { stagePositions } from "./stage-positions.ts";

/**
 * シナリオファイルの各行における実行状態スナップショット（Sweep）を生成するエンジン。ブラウザと Node.js の両方で動作する。
 *
 * 1. 到達ルート探索: エントリポイントからヘッドレス実行し、@liminalia/runtime の findRoute（バックトラック探索、lim build --seed と同等）で
 *    対象ファイルの最初のコマンドに到達するルートを探す。探索途中で通過した他ファイルの初回進入状態もキャッシュし、いずれかの .lim が変更されるまで再利用する。
 * 2. ファイル内スキャン: ファイル進入時点の状態から選択肢のオフセットを変えて複数回実行し、本文行・選択肢行の初回到達時の状態（lines）を記録する。
 *    それ以外の行（コマンド、@set、@if、ラベルなど）は行実行完了直後の状態（after）を記録する。行の実行完了は、呼び出し深度が同等以下の次のコマンド実行直前
 *    （@call や @define 呼び出しでは呼び出し先からの復帰時点）で確定させる。対象ファイル外へ出た場合（@call 等で戻る途中を除く）はその試行を終了する。
 *    変数・代入元は進入時点（base）からの差分のみを保持し、選択履歴は試行ごとの配列（runs）への参照で保持する（protocol/sweep.ts の lineSave 等で復元）。
 *    持続演出トラック（stageTrack）は、生成された Sweep から背景・BGM・ループ SE・立ち絵の状態のみを抽出する。
 * 3. 未到達行の再探索: 他ファイルで設定される変数で分岐する @if ブロックなど、1 の初回到達ルートだけでは通過できない行については、
 *    entryReaching でその行を通過するルートをバックトラック探索し、得られた進入状態から 2 のファイル内スキャンをやり直す。
 */

export interface SweepSource {
  /** 標準コマンドのみの Studio。追加コマンドが訪問・既読の辞書を直接書き換える可能性があれば省略する。 */
  standardCommands?: boolean;
  loadSource(file: string): Promise<string>;
  /** シナリオ実行エンジンのオプション（話者定義やカスタムコマンドなど）。 */
  runtime: Omit<RuntimeOptions, "onAssign">;
  /** 「はじめから」実行時のエントリポイント（ファイル名、または `ファイル名#ラベル名`）。 */
  entry: string;
  /** 探索ループの途中で定期的に呼ばれるフック（Promise を返した場合は待機する）。保存リクエスト等の他処理へイベントループを譲るために使用する。 */
  pause?(): void | Promise<void>;
}

/** 未到達行のルート探索を途中キャンセルするためのシグナル（aborted が true になると次のチェックポイントで "cancelled" を返す）。 */
export interface SweepSignal {
  readonly aborted: boolean;
}

/** ファイル内スキャンの最大試行回数（選択肢の分岐数がこれを超えてもここで打ち切る）。 */
const MAX_RUNS = 8;
/** ファイル到達ルート探索の制限時間（ミリ秒）。時間内に見つからない場合はファイル先頭から初期状態で実行する。 */
const ROUTE_BUDGET_MS = 2000;
/** 特定行への到達ルート探索（entryReaching）の制限時間（ミリ秒）。 */
const LINE_ROUTE_BUDGET_MS = 15_000;

/** 特定行への到達ルート探索（entryReaching）を誘導するためのヒューリスティック情報。 */
export interface RouteGuide {
  /** シナリオ全体の分岐フローチャート（選択肢の遷移先ノードとノード間の接続エッジ）。 */
  map: StoryMap;
  /** 対象行への進入条件に関わる変数を条件成立値にセットする @set 行の候補リスト（いずれかを先に通過すると到達できる可能性が高い中継点）。 */
  waypoints: { file: string; line: number }[];
}
/** 1 回の試行あたりの最大実行ステップ数。 */
const MAX_STEPS = 500_000;

// 進入状態はそれまでの変数と訪問履歴を含む。通過した全ファイル分を
// 持ち続けると総量が二次的に増える。行検索は前後 2 状態を持つため半数。
const ENTRY_LIMIT = 64;
const LINE_ENTRY_LIMIT = 32;
// 一つのルートが大きい作品では件数だけで制限すると、後半の変数・代入元が何十組も残る。
// 同じ世代で見た最大の進入状態を基準に、二つのキャッシュをそれぞれ約 64K 項目に収める。
const ROUTE_ITEMS = 64 * 1024;

function routeItems(r: Reached): number {
  return r.choices.length + Object.keys(r.assigned).length + Object.keys(r.save.game).length + Object.keys(r.save.visits ?? {}).length * 2;
}

function remember<T>(cache: Map<string, T>, key: string, entry: T, limit: number): void {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > limit) cache.delete(cache.keys().next().value!);
}

/** 指定範囲のみ再開状態を作る。演出一覧には範囲外も含め、本文と選択肢の先頭を実行順に渡す。 */
interface CaptureWindow {
  from: number;
  to: number;
  stage?: (line: number, current: StageState) => void;
}

export class Sweeper {
  /** ファイル名 → 初回進入状態と、そこまでに通ったファイル（対象ファイル自身は含まない）。 */
  private readonly entries = new Map<string, { reached: Reached; deps: Set<string> } | null>();
  private entryLimit = ENTRY_LIMIT;
  private lineLimit = LINE_ENTRY_LIMIT;
  /** 全ルートのバックトラック探索がタイムアウトせず完了したか（true の場合、キャッシュにないファイルは到達不能と即判定できる）。 */
  private exhausted = false;
  private revision = 0;
  // 標準コマンドだけで進む場合は、直前に到達した先頭で止めた探索を後続ファイルへ引き継げる。
  private trail: ReturnType<Sweeper["entryTrail"]> | undefined;
  private searching: Promise<void> | undefined;
  /** `ファイル:行` → その行を通過するルートでのファイル進入状態および対象行到達状態（entryReaching のキャッシュ）。 */
  private readonly lineEntries = new Map<string, { entry: Reached; at?: Reached } | { entry: null; reason: "unreachable" | "timeout" }>();

  constructor(private readonly source: SweepSource) {}

  /** キャッシュしている全到達ルートを破棄する（複数ファイル変更時や全体リセット時）。 */
  reset(): void {
    this.discardTrail();
    this.entries.clear();
    this.entryLimit = ENTRY_LIMIT;
    this.revision++;
    this.lineEntries.clear();
    this.lineLimit = LINE_ENTRY_LIMIT;
    this.exhausted = false;
  }

  /**
   * 1 つの .lim ファイルだけが変わったときの選択的キャッシュ破棄。
   * 変更されたファイルを通過せずに到達した他ファイル（および変更ファイル自身の先頭からの進入状態）の entry は維持し、
   * 保存直後の findRoute 再探索を回避する。
   */
  invalidateFile(changedFile: string): void {
    this.discardTrail();
    this.revision++;
    this.lineEntries.clear();
    this.lineLimit = LINE_ENTRY_LIMIT;
    this.exhausted = false;
    for (const [f, entry] of this.entries) {
      if (!entry || entry.deps.has(changedFile) || (f === changedFile && entry.reached.save.position.index !== 0)) this.entries.delete(f);
    }
  }

  /**
   * エントリポイントから対象ファイルへ到達するルートと進入時点の状態を返す（到達できない場合は null）。
   * 探索途中で通過した他ファイルの初回進入状態もあわせてキャッシュする。バックトラック探索の順序は目標ファイルに依存しないため、
   * 途中記録された状態はそのファイルを直接目標にして探索した場合の結果と一致する（タイムアウト打ち切り時を除く）。
   */
  async entryOf(file: string): Promise<Reached | null> {
    const known = this.entries.get(file);
    if (known !== undefined) {
      remember(this.entries, file, known, this.entryLimit);
      return known?.reached ?? null;
    }
    if (this.exhausted) return null;
    if (this.searching) {
      await this.searching;
      return this.entryOf(file);
    }
    // 以前通過したが上限で省いたファイルは、先頭から探して最初の進入経路を再現する。
    if (this.trail?.passed.has(file)) this.discardTrail();
    const trail = this.trail ??= this.entryTrail();
    const work = this.searching = trail.seek(file);
    try {
      await work;
      return this.entries.get(file)?.reached ?? null;
    } finally {
      if (this.searching === work) this.searching = undefined;
      if (this.trail === trail && !trail.paused()) this.trail = undefined;
    }
  }

  private discardTrail(): void {
    this.trail?.cancel();
    this.trail = undefined;
    this.searching = undefined;
  }

  /**
   * findRoute の探索順は目標ファイルに依存しない。実行を最初の命令の直前で止めると、
   * 次回は選択肢の巡回回数、呼び出し元、変数や乱数も含めた同じ探索を続けられる。
   * 追加コマンドには外部状態があり得るので、通常どおり要求ごとに探索を完了する。
   */
  private entryTrail() {
    const base = this.base();
    const resumable = this.source.standardCommands && !this.source.runtime.beforeStep;
    const passed = new Set<string>();
    let target: string;
    let deadline: number;
    let cancelled = false;
    let timedOut = false;
    let skipped = false;
    let current: Walk | undefined;
    let visited = new Set<string>();
    let resume: (() => void) | undefined;
    let done: () => void;
    let fail: (error: unknown) => void;
    const search = async () => {
      await findRoute({
        ...base,
        mergeSameTargets: !!this.source.standardCommands,
        onAttemptLimit: () => { timedOut = true; },
        start: this.source.entry,
        runtime: resumable ? {
          ...base.runtime,
          beforeStep: (at) => {
            if (!this.entries.has(target) || cancelled) return base.runtime.beforeStep?.(at);
            return new Promise<void>((resolve) => {
              resume = resolve;
              done();
            });
          },
        } : base.runtime,
        step: (at, w) => {
          if (cancelled) throw stop;
          if (w !== current) {
            current = w;
            visited = new Set<string>();
          }
          // マクロへの進入はファイル本体の先頭と数えない。
          if (!passed.has(at.file) && !w.runtime.state.position.unit.includes("::")) {
            passed.add(at.file);
            if (!this.entries.has(at.file)) {
              if (at.file === target || this.entries.size < this.entryLimit) {
                const reached = capture(w, at);
                const weight = routeItems(reached) + visited.size;
                this.entryLimit = Math.min(this.entryLimit, Math.max(1, Math.floor(ROUTE_ITEMS / Math.max(1, weight))));
                remember(this.entries, at.file, { reached, deps: new Set(visited) }, this.entryLimit);
              } else skipped = true;
            }
          }
          visited.add(at.file);
        },
        reached: () => {
          if (cancelled) throw stop;
          if (this.entries.has(target)) return true;
          if (Date.now() > deadline) timedOut = true;
          return timedOut;
        },
      });
      if (!cancelled && !this.entries.has(target) && !timedOut) {
        this.exhausted = !skipped && this.entries.size < this.entryLimit;
        remember(this.entries, target, null, this.entryLimit);
      }
    };
    const stop = Symbol("discarded");
    return {
      passed,
      paused: () => !!resume,
      seek: (file: string) => new Promise<void>((resolve, reject) => {
        target = file;
        deadline = Date.now() + ROUTE_BUDGET_MS;
        done = resolve;
        fail = reject;
        if (resume) {
          const next = resume;
          resume = undefined;
          next();
        } else {
          void search().then(() => done(), (error) => error === stop ? done() : fail(error));
        }
      }),
      cancel: () => {
        cancelled = true;
        current?.runtime.stop();
        resume?.();
        resume = undefined;
      },
    };
  }

  /**
   * 指定したファイルの指定行を通過するルートにおいて、対象行到達の直前に対象ファイルへ進入した時点の状態を返す。
   * 見つからない場合は reason（"unreachable": 全探索しても未到達 / "timeout": 制限時間切れ / "cancelled": 中断）を返す。
   *
   * 単純なバックトラック探索だけではループ選択肢を含む大規模プロジェクトで時間内に到達できないため、guide 指定時は以下の順で探索する:
   * - 選択肢ではフローチャート上で現在の目標ノードにより近い遷移先から優先して試す
   * - waypoints（進入条件変数を設定する候補行）がある場合、各候補を中継点として「中継点 → 目標行」の順に通るルートを試す
   * いずれの中継点経由でも見つからなければ、中継点なしでフローチャート距離順のみを使って探索する。
   * 到達できた場合は at に対象行到達時点の状態（そこまでの選択履歴と変数状態、lim reach で使用）も付与する。budgetMs は探索制限時間（既定 15 秒）。
   */
  async entryReaching(file: string, line: number, guide?: RouteGuide, signal?: SweepSignal, budgetMs = LINE_ROUTE_BUDGET_MS): Promise<{ entry: Reached; at?: Reached } | { entry: null; reason: "unreachable" | "timeout" | "cancelled" }> {
    const revision = this.revision;
    const cancelled = () => revision !== this.revision || !!signal?.aborted;
    if (cancelled()) return { entry: null, reason: "cancelled" };
    const key = `${file}:${line}`;
    const known = this.lineEntries.get(key);
    if (known) {
      remember(this.lineEntries, key, known, this.lineLimit);
      return known;
    }
    const deadline = Date.now() + budgetMs;
    const plans: { file: string; line: number }[][] = [...(guide?.waypoints ?? []).map((w) => [w]), []];
    let timedOut = false;
    let exhausted = true;
    for (const waypoints of plans) {
      const r = await this.searchLine(file, line, waypoints, guide?.map ?? null, deadline, { get aborted() { return cancelled(); } });
      // 中断された場合（別行の探索開始、ファイル更新、リクエスト切断）はキャッシュせず即座に返す
      if (cancelled()) return { entry: null, reason: "cancelled" };
      if (r.entry) {
        const result = { entry: r.entry, ...(r.at ? { at: r.at } : {}) };
        const weight = routeItems(r.entry) + (r.at ? routeItems(r.at) : 0);
        this.lineLimit = Math.min(this.lineLimit, Math.max(1, Math.floor(ROUTE_ITEMS / Math.max(1, weight))));
        remember(this.lineEntries, key, result, this.lineLimit);
        return result;
      }
      if (r.timedOut) {
        timedOut = true;
        exhausted = false;
        break;
      }
      // 指定した中継点を通るルートが存在しないだけの可能性があるため他候補も試す（中継点なしで全探索し終えた場合のみ "unreachable" とする）
      if (waypoints.length > 0) exhausted = false;
      else exhausted = true;
    }
    const result = { entry: null, reason: timedOut || !exhausted ? ("timeout" as const) : ("unreachable" as const) };
    // タイムアウト時はキャッシュしない（次回リクエスト時に再試行できるようにする）
    if (result.reason === "unreachable") remember(this.lineEntries, key, result, this.lineLimit);
    return result;
  }

  /** waypoints を順に通過してから対象ファイルの指定行へ到達するルートを探索する（entryReaching の 1 プラン分）。 */
  private async searchLine(file: string, line: number, waypoints: { file: string; line: number }[], map: StoryMap | null, deadline: number, signal?: SweepSignal): Promise<{ entry: Reached | null; at: Reached | null; timedOut: boolean }> {
    const goals = [...waypoints, { file, line }];
    // 同じ選択肢を再試行するたびに全シーンを探さない。
    const nodes = new Map<string, string | undefined>();
    const base = this.base();
    // 編集・破棄時に探索ごと無効化される。試行中の同じ台本を何千回も stat しない。
    const loaded = new Map<string, Promise<string>>();
    const distances = map ? goals.map((g) => distancesTo(map, nodeAt(map, g.file, g.line)?.id ?? null)) : null;
    // 選択肢の矢印を from ノード ID ごとに事前索引化（order の O(E) 線形走査を回避）
    const choiceEdgesByFrom = new Map<string, StoryMap["edges"]>();
    if (map) {
      for (const e of map.edges) {
        if (e.kind !== "choice") continue;
        let list = choiceEdgesByFrom.get(e.from);
        if (!list) choiceEdgesByFrom.set(e.from, (list = []));
        list.push(e);
      }
    }
    let current: Walk | null = null;
    let goal = 0;
    let entry: Reached | null = null;
    let inside = false;
    /** 中継点をすべて通過した後に対象ファイルへ入り、目標行を通らないままファイル外へ出たかどうか（この試行では到達不能なため早期打ち切りする）。 */
    let passed = false;
    let hit: Reached | null = null;
    let hitAt: Reached | null = null;
    let timedOut = false;
    await findRoute({
      ...base,
      loadSource: (f) => {
        if (!this.source.standardCommands) return base.loadSource(f);
        let read = loaded.get(f);
        if (!read) loaded.set(f, read = base.loadSource(f));
        return read;
      },
      mergeSameTargets: !!this.source.standardCommands,
      onAttemptLimit: () => { if (!waypoints.length) timedOut = true; },
      start: this.source.entry,
      attempts: 5000,
      step: (at, w) => {
        if (w !== current) {
          current = w;
          goal = 0;
          entry = null;
          inside = false;
          passed = false;
        }
        if (hit) return;
        if (goal < waypoints.length && at.file === waypoints[goal]!.file && at.line === waypoints[goal]!.line) goal++;
        // @define マクロ内部の実行は他ファイルからの呼び出しに過ぎないためファイル進入とみなさない
        const here = at.file === file && !w.runtime.state.position.unit.includes("::");
        if (here && !inside) entry = capture(w, at);
        // 対象ファイル外へ出たか判定（@call や @define 呼び出し先から戻る途中の場合はまだファイル内にいるとみなす）
        if (inside && !here && goal === waypoints.length && !w.runtime.state.callStack.some((f) => unitFile(f.return.unit) === file)) passed = true;
        inside = here;
        if (here && at.line === line && goal === waypoints.length) {
          hit = entry;
          hitAt = capture(w, at);
        }
      },
      // 選択肢はフローチャート上で現在の目標ノードまでの距離が近い遷移先から優先して試す
      ...(map && distances
        ? {
            order: (at: { file: string; line: number }, options: string[], _w: Walk, targets?: (string | null)[]) => {
              const key = `${at.file}:${at.line}`;
              if (!nodes.has(key)) nodes.set(key, nodeAt(map, at.file, at.line)?.id);
              const from = nodes.get(key);
              const dist = distances[Math.min(goal, distances.length - 1)]!;
              const edges = from ? (choiceEdgesByFrom.get(from) ?? []) : [];
              // ジャンプ先が判明していればそのノード、不明ならフローチャートの選択肢エッジをラベル文字列で照合する
              return options
                .map((text, i) => {
                  const to = targets?.[i] ?? edges.find((x) => x.label === text)?.to;
                  return { i, d: to ? (dist.get(to) ?? Infinity) : Infinity };
                })
                .sort((a, b) => a.d - b.d || a.i - b.i)
                .map((x) => x.i);
            },
          }
        : {}),
      // 中継点通過後に一度入った対象ファイルを目標行未通過のまま抜けた試行は、ゲーム終端まで流さずその場で打ち切って次の分岐を試す
      giveUp: () => passed || !!signal?.aborted,
      reached: () => {
        if (hit) return true;
        if (Date.now() > deadline || signal?.aborted) timedOut = true;
        return timedOut;
      },
    });
    return { entry: hit, at: hitAt, timedOut: !hit && timedOut };
  }

  /** ファイル内の各行の状態を収集する（hash は呼び出し側で付与）。from を渡すとその状態から開始し（未到達行用のルート指定）、capture に開始行または範囲を渡すと範囲外の詳細な状態を省略する。 */
  async sweep(file: string, from?: Reached | null, untilLine?: number, capture?: number | CaptureWindow): Promise<Omit<Sweep, "hash">> {
    const entry = from === undefined ? await this.entryOf(file) : from;
    const base: Sweep["base"] = entry ? { game: entry.save.game, temp: entry.temp, system: entry.system, assigned: entry.assigned, stage: entry.save.stage } : { game: {}, assigned: {} };
    const lines: Record<number, LineState> = {};
    const after: Record<number, AfterState> = {};
    const stages: StageState[] = [];
    const stageIndex = new Map<string, number>();
    const runs: RouteStep[][] = [];
    let options = 1;
    let run = 0;
    // walk の選択履歴と代入元は追記される。各行では必要な長さと差分だけを
    // 直ちに取り出し、後で参照することのない全履歴のコピーを作らない。
    const order = new Map(Object.keys(base.assigned).map((key, i) => [key, i]));
    let origins: Record<string, Origin> | undefined;
    const assignedSinceEntry = (w: Walk) => {
      if (origins) return origins;
      const assigned: Record<string, Origin> = {};
      // 従来の全件マージと同じ列挙順にする。進入時点で存在したキーが先。
      const paths = Object.keys(w.assigned);
      if (order.size) paths.sort((a, b) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size));
      for (const path of paths) {
        const o = w.assigned[path]!;
        const b = base.assigned[path];
        if (!b || b.file !== o.file || b.line !== o.line) assigned[path] = o;
      }
      return origins = assigned;
    };
    let previous: RuntimeSnapshot | undefined;
    let delta: Pick<LineState, "unset"> & { game: Record<string, Value> };
    const snapshot = (w: Walk): LineState => {
      const save = w.runtime.historySnapshot(previous, this.source.standardCommands);
      if (save.game !== previous?.game) delta = gameDelta(save.game, base.game);
      previous = save;
      const assigned = assignedSinceEntry(w);
      const temp = this.source.runtime.fastHeadless === false ? structuredClone(w.runtime.state.temp) : save.temp;
      return { save: { ...save, game: delta.game }, ...(delta.unset ? { unset: delta.unset } : {}), temp, assigned, choices: { run, count: w.choices.length } };
    };
    const window = typeof capture === "object" ? capture : undefined;
    const first = typeof capture === "number" ? capture : window?.from ?? -Infinity;
    const last = window?.to ?? Infinity;
    const shouldCapture = (line: number) => line >= first && line <= last;
    const visit = (at: { file: string; line: number }, w: Walk): boolean => {
      // 他ファイルへ遷移したらこの試行を終了する（@call や @define 呼び出しで戻る途中の場合は継続）
      if (at.file !== file) return !w.runtime.state.callStack.some((f) => unitFile(f.return.unit) === file);
      if (shouldCapture(at.line) && !(at.line in lines)) lines[at.line] = snapshot(w);
      // fastHeadless の再開用補正はメッセージ窓だけで、持続演出には影響しない。
      window?.stage?.(at.line, lines[at.line]?.save.stage ?? (this.source.runtime.fastHeadless === false ? w.runtime.save().stage : w.runtime.state.stage));
      return at.line === untilLine;
    };
    /** 実行完了待ちになっている対象ファイル内の行スタック（呼び出し深度の浅い順）。 */
    let pending: { line: number; depth: number; before: NonNullable<AfterState["before"]> }[] = [];
    const indexStage = (stage: StageState) => {
      const key = JSON.stringify(stage);
      let index = stageIndex.get(key);
      if (index === undefined) {
        index = stages.push(stage) - 1;
        stageIndex.set(key, index);
      }
      return index;
    };
    const settle = (w: Walk, depth: number, keep: { line: number; depth: number } | null): LineState | null => {
      let lastSnap: LineState | null = null;
      while (pending.length > 0 && pending.at(-1)!.depth >= depth) {
        const p = pending.at(-1)!;
        if (keep && p.line === keep.line && p.depth === keep.depth) break;
        pending.pop();
        // 本文行・選択肢行はページ表示時点の状態を lines に記録済みのためスキップする
        if (p.line in lines || p.line in after) continue;
        lastSnap ??= snapshot(w);
        after[p.line] = { ...afterState(lastSnap, indexStage), before: p.before };
      }
      return lastSnap;
    };
    const step = (at: { file: string; line: number }, w: Walk) => {
      if (!pending.length && (at.file !== file || !shouldCapture(at.line))) return;
      const depth = w.runtime.state.callStack.length;
      const here = at.file === file ? { line: at.line, depth } : null;
      // 1 行が複数ステップに展開されるコマンドは、同一行の全ステップが完了するまで確定を待つ
      const settledSnap = settle(w, depth, here);
      if (untilLine !== undefined && untilLine in after) {
        w.runtime.stop();
        return;
      }
      if (here && shouldCapture(here.line) && !(here.line in lines) && !(here.line in after) && pending.at(-1)?.line !== here.line) {
        const { save: { stage, ...save }, unset } = settledSnap ?? snapshot(w);
        pending.push({ ...here, before: { save, stage: indexStage(stage), ...(unset ? { unset } : {}) } });
      }
    };
    for (let k = 0; k < Math.min(MAX_RUNS, options); k++) {
      run = k;
      previous = undefined;
      origins = undefined;
      pending = [];
      const done = await walk({
        ...this.base(),
        // 進入前の代入元は base.assigned に残し、walk では進入後の変更だけを記録する。
        start: entry ? { save: entry.save, temp: entry.temp, system: entry.system } : file,
        offset: k,
        assigned: () => { origins = undefined; },
        page: visit,
        choice: (at, texts, w) => {
          if (at.file === file) options = Math.max(options, texts.length);
          return visit(at, w);
        },
        step,
      });
      // ファイル末尾や打ち切り地点で完了した未確定行もその時点の状態で記録する
      settle(done.walk, 0, null);
      // 選択履歴は末尾に追記されるだけなので、各行からはこの試行完了時の配列の先頭要素数を参照すればよい
      runs.push(done.walk.choices.map(routeStep));
      if (untilLine !== undefined && (untilLine in lines || untilLine in after)) break;
    }
    return { file, route: entry ? entry.choices.map(routeStep) : [], how: entry ? "entry" : "file-start", base, runs, lines, after, stages };
  }

  private base() {
    const runtime = { onError: "continue" as const, maxSteps: MAX_STEPS, ...this.source.runtime };
    const pause = this.source.pause;
    if (pause && !runtime.beforeStep) {
      // 本文や演出が一度も現れない計算ループでも保存・中断リクエストを処理できるようにする。
      let steps = 0;
      runtime.beforeStep = () => { if (++steps % 256 === 0) return pause(); };
    }
    return { loadSource: this.source.loadSource, runtime, ...(pause ? { pause } : {}) };
  }
}

function gameDelta(current: Record<string, Value>, base: Record<string, Value>) {
  const game: Record<string, Value> = {};
  for (const [name, value] of Object.entries(current)) if (!sameValue(base[name], value)) game[name] = value;
  const unset = Object.keys(base).filter((name) => !(name in current));
  return { game, ...(unset.length > 0 ? { unset } : {}) };
}

function afterState({ save, unset, temp, assigned, choices }: LineState, stageIndex: (stage: StageState) => number): AfterState {
  const { stage, game, ...next } = save;
  return { stage: stageIndex(stage), game, next, ...(unset ? { unset } : {}), temp, assigned, choices };
}

function sameValue(a: Value | undefined, b: Value): boolean {
  if (a === b) return true;
  if (a === undefined || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Sweep を指定した行範囲（両端を含む）に絞り込む（GET /sweep の from / to 用）。stages も範囲内の after が参照する要素のみに絞ってインデックスを振り直す。 */
export function sweepRange(sweep: Sweep, range: { from: number; to: number }): Sweep {
  const inRange = (line: string) => Number(line) >= range.from && Number(line) <= range.to;
  const lines: Record<number, LineState> = {};
  for (const [line, state] of Object.entries(sweep.lines)) if (inRange(line)) lines[Number(line)] = state;
  const after: Record<number, AfterState> = {};
  const stages: StageState[] = [];
  const renumber = new Map<number, number>();
  const stageAt = (old: number) => {
    const found = renumber.get(old);
    if (found !== undefined) return found;
    const index = stages.push(sweep.stages[old]!) - 1;
    renumber.set(old, index);
    return index;
  };
  for (const [line, state] of Object.entries(sweep.after)) {
    if (!inRange(line)) continue;
    after[Number(line)] = {
      ...state,
      stage: stageAt(state.stage),
      ...(state.before ? { before: { ...state.before, stage: stageAt(state.before.stage) } } : {}),
    };
  }
  return { ...sweep, lines, after, stages };
}

/** 実行順に初回到達時の演出だけを記録する。ジャンプ先が前後しても、出力は行番号順で採番する。 */
export function stageRecorder(layout?: AutoLayoutContext, cast?: Readonly<Cast>) {
  const unique = new Map<string, StageMarks>();
  const marks: Record<number, StageMarks> = {};
  function stage(line: number, current: StageState) {
    if (line in marks) return;
    const value = stageMarks(current, layout, cast);
    const key = JSON.stringify(value);
    const known = unique.get(key);
    if (!known) unique.set(key, value);
    marks[line] = known ?? value;
  }
  function finish({ file, hash, how }: Pick<Sweep, "file" | "hash" | "how">): StageTrack {
    const states: StageMarks[] = [];
    const index = new Map<StageMarks, number>();
    const lines: Record<number, number> = {};
    for (const [line, value] of Object.entries(marks)) {
      let i = index.get(value);
      if (i === undefined) index.set(value, i = states.push(value) - 1);
      lines[Number(line)] = i;
    }
    return { file, hash, how, states, lines };
  }
  return { stage, finish };
}

/** Sweep から持続演出トラック（各行の背景・BGM・ループ SE・立ち絵）を抽出する。 */
export function stageTrack(sweep: Sweep, layout?: AutoLayoutContext, cast?: Readonly<Cast>): StageTrack {
  const recorder = stageRecorder(layout, cast);
  for (const [line, state] of Object.entries(sweep.lines)) recorder.stage(Number(line), state.save.stage);
  return recorder.finish(sweep);
}

/** StageState から持続演出情報を抽出する。自動配置の立ち絵位置はプロジェクトの autoLayout ルールに従って解決する（stage-positions.ts）。 */
export function stageMarks(stage: StageState, layout?: AutoLayoutContext, cast?: Readonly<Cast>): StageMarks {
  const loopingSe: StageMarks["loopingSe"] = {};
  for (const [ch, se] of Object.entries(stage.loopingSe)) loopingSe[ch] = { file: se.file, volume: se.volume };
  const sprites: StageMarks["sprites"] = {};
  const at = stagePositions(stage.sprites, layout, cast);
  for (const [who, sp] of Object.entries(stage.sprites)) sprites[who] = { variant: sp.variant, appearance: sp.appearance, at: at.get(who)!, flip: sp.flip };
  return {
    background: stage.background,
    bgm: stage.bgm ? { file: stage.bgm.file, volume: stage.bgm.volume, loop: stage.bgm.loop } : null,
    loopingSe,
    sprites,
  };
}

function routeStep(c: ChoiceMade): RouteStep {
  return { file: c.file, line: c.line, option: c.picked, text: c.text };
}

function unitFile(unit: string): string {
  const i = unit.indexOf("::");
  return i < 0 ? unit : unit.slice(0, i);
}

/** 指定行が属するフローチャート上のシーンノード（直前のラベルから次のラベルまで、またはファイル先頭シーン）を返す。 */
function nodeAt(map: StoryMap, file: string, line: number) {
  let best: StoryMap["nodes"][number] | null = null;
  for (const n of map.nodes) if (n.file === file && n.line <= line && (!best || n.line > best.line)) best = n;
  return best ?? map.nodes.find((n) => n.file === file) ?? null;
}

/** フローチャート上で各ノードから goal ノードまでの最短エッジ数を逆向き探索で求める（エッジの条件式は考慮しない）。 */
function distancesTo(map: StoryMap, goal: string | null): Map<string, number> {
  const dist = new Map<string, number>();
  if (goal === null) return dist;
  const into = new Map<string, string[]>();
  for (const e of map.edges) if (!e.missing) (into.get(e.to) ?? into.set(e.to, []).get(e.to)!).push(e.from);
  dist.set(goal, 0);
  const queue = [goal];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    for (const from of into.get(id) ?? []) {
      if (dist.has(from)) continue;
      dist.set(from, dist.get(id)! + 1);
      queue.push(from);
    }
  }
  return dist;
}

/** `a && b && c` のような論理積式を個別の条件式 `[a, b, c]` に分解する（`&&` でなければ単一要素の配列）。 */
function conjuncts(e: Expr): Expr[] {
  return e.kind === "binary" && e.op === "&&" ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
}

/**
 * 特定行への到達ルート探索用のガイド情報を構築する（Sweeper.entryReaching 用）。
 * フローチャートに加え、対象行を囲む @if 条件および対象シーンへ入るエッジの条件式に含まれる game / system 変数について、
 * 条件を満たすリテラル値を代入している @set 行を中継点候補（waypoints）として抽出する。
 */
export function routeGuide(map: StoryMap, scripts: ReadonlyMap<string, Script>, file: string, line: number): RouteGuide {
  const nearest = nodeAt(map, file, line);
  const node = nearest && nearest.line <= line ? nearest : undefined;
  const conds: Expr[] = [];
  for (const e of map.edges) {
    if (e.to !== node?.id || !e.cond || e.cond === "else") continue;
    try {
      conds.push(parseExpr(e.cond));
    } catch {
      // パースできない条件式はガイド抽出から除外する
    }
  }
  // 対象行を囲む @if / @elif 分岐の条件式を収集する
  const enclosing = (body: Statement[]): boolean => {
    for (const st of body) {
      if (st.kind !== "if") continue;
      for (const b of st.branches) {
        if (!b.body.length || line < b.body[0]!.line || line > b.body.at(-1)!.line) continue;
        if (b.condition) conds.push(b.condition);
        enclosing(b.body);
        return true;
      }
    }
    return false;
  };
  const own = scripts.get(file);
  if (own) enclosing(own.body);
  const wanted = new Set(conds.flatMap((c) => variablePaths(c)).filter((p) => p.startsWith("game.") || p.startsWith("system.")));
  const waypoints: { file: string; line: number }[] = [];
  if (wanted.size === 0) return { map, waypoints };
  // 条件式を `&&` で分解した各部分式について、単一の変数だけで成否が決まるもののみ値との整合性を検証する。
  // 他の game / system 変数も参照する部分式は単一変数だけでは評価できないためスキップする（例: `a && b` に a だけ与えると b が未定義で常に false になるため）
  const parts = conds.flatMap(conjuncts).map((c) => ({ c, paths: variablePaths(c) }));
  const fits = (path: string, value: Value) =>
    parts.every(({ c, paths }) => {
      if (!paths.includes(path) || paths.some((p) => p !== path && (p.startsWith("game.") || p.startsWith("system.")))) return true;
      const [scope, name] = path.split(".") as [string, string];
      try {
        return Boolean(evaluate(c, { lookup: (n) => (n === scope ? { [name]: value } : n === "game" || n === "system" || n === "temp" ? {} : null), random: () => 0 }));
      } catch {
        return true;
      }
    });
  const visit = (f: string, body: Statement[]) => {
    for (const st of body) {
      if (st.kind === "set" && st.op === "=") {
        const path = variablePaths(st.target)[0];
        if (path && wanted.has(path) && (st.value.kind !== "literal" || fits(path, st.value.value as Value))) waypoints.push({ file: f, line: st.line });
      } else if (st.kind === "if") for (const b of st.branches) visit(f, b.body);
      else if (st.kind === "define") visit(f, st.body);
    }
  };
  for (const [f, script] of scripts) visit(f, script.body);
  return { map, waypoints };
}
