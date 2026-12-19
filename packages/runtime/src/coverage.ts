import { parse, type Diagnostic, type Statement } from "@liminalia/lang";
import type { RuntimeOptions } from "./runtime.ts";
import { explore } from "./route.ts";

/** ファイル単位カバレッジ実行の試行回数上限の既定値（`lim coverage --runs` および Studio の全ルートテスト）。未探索分岐がなくなれば上限前に終了する。 */
export const DEFAULT_COVERAGE_RUNS = 8;

export interface CoverageOptions {
  /** カバレッジ計測対象のシナリオファイル名一覧（拡張子なし）。 */
  files: readonly string[];
  loadSource(file: string): Promise<string>;
  /** ランタイム設定。onAssign は経路探索側が内部使用するため無視され、onStep は各ステップの実行ごとに呼ばれる。 */
  runtime?: RuntimeOptions;
  /** ファイルごとの最大試行回数（既定は DEFAULT_COVERAGE_RUNS）。すべての分岐候補を探索し終えた場合は上限前に終了する。 */
  runs?: number;
  /** 乱数シード配列（`random()` の結果に影響）。各シードにつき最大 runs 回まで探索する（既定は `[1]`）。 */
  seeds?: readonly number[];
  /**
   * プラグインコマンドが静的宣言した遷移先一覧（`"file:line"` → ジャンプ先配列、@liminalia/lang の promisedTargets）。
   * 実行時に到達したコマンドの宣言済み遷移先のうち、ヘッドレス実行で一度も選択肢（ctx.choose / ctx.pick）に提示されなかったものを警告する。
   */
  promised?: ReadonlyMap<string, readonly string[]>;
  /** 1 回の試行完了ごとに呼ばれる進捗コールバック（Studio の進捗表示用。done は完了回数、total は最大総回数、file は対象ファイル）。 */
  onProgress?(p: { done: number; total: number; file: string }): void;
  /** 中断用シグナル（中断時はそこまでに収集した結果を返す）。 */
  signal?: AbortSignal;
}

export interface CoverageReport {
  /** complete は対象ファイルの全分岐候補を探索し終えたかを示す（上限到達や中断で打ち切った場合は false）。 */
  files: { file: string; /** 本文行の行番号一覧。 */ lines: number[]; /** 到達した本文行の集合。 */ reached: Set<number>; complete: boolean }[];
  /** 実行時に発生した診断一覧（同一内容の診断は集約して発生回数を記録）。 */
  diagnostics: { diagnostic: Diagnostic; count: number }[];
  /** 試行の終了理由（`"end"`、`"error"`、別ファイル遷移など）ごとの回数マップ。既出状態への合流で打ち切った試行は除外する。 */
  endings: Map<string, number>;
}

/** RuntimeOptions から経路探索エンジンが内部制御するコールバック（onStep / onAssign）を取り除いた設定を生成する。 */
function runtimeFor(o: RuntimeOptions | undefined, seed: number, defaults: Partial<RuntimeOptions>): Omit<RuntimeOptions, "onAssign" | "onStep"> {
  const { onStep: _onStep, onAssign: _onAssign, ...rest } = o ?? {};
  return { onError: "continue", ...defaults, ...rest, seed };
}

/** 1 試行分の診断結果を集約マップへ加算する。 */
function addDiagnostics(into: Map<string, { diagnostic: Diagnostic; count: number }>, found: readonly Diagnostic[]): void {
  for (const d of found) {
    const key = `${d.code} ${d.file}:${d.line} ${d.message}`;
    const seen = into.get(key);
    if (seen) seen.count++;
    else into.set(key, { diagnostic: d, count: 1 });
  }
}

/**
 * 全シナリオファイルをヘッドレスで選択肢を変えながら複数回実行し、本文行カバレッジと実行時診断を収集する（`lim coverage` および Studio の全ルートテスト）。
 * 各ファイルの先頭から未探索の選択肢を優先的に広げる探索（route.ts の explore）を最大 runs 回実行し、全候補を網羅した時点で終了する。
 * 別ファイルへ遷移した時点でその試行は打ち切り、遷移先ファイルの網羅は遷移先自身の探索に委ねる。
 * `random()` の分岐はシード値に依存するため、seeds に複数指定された場合はシードごとに探索を繰り返す。
 * promised が渡された場合、到達したコマンドの宣言済み遷移先のうち一度も選択肢として提示されなかったものを `target-never-offered` 警告として報告する。
 */
export async function coverage(o: CoverageOptions): Promise<CoverageReport> {
  const runs = o.runs ?? DEFAULT_COVERAGE_RUNS;
  const seeds = o.seeds?.length ? o.seeds : [1];
  const speakers = o.runtime?.speakers ?? [];
  const files: CoverageReport["files"] = [];
  for (const f of o.files) {
    const lines = new Set<number>();
    const walk = (body: Statement[]) => {
      for (const s of body) {
        if (s.kind === "say" || s.kind === "prose") lines.add(s.line);
        if (s.kind === "if") for (const b of s.branches) walk(b.body);
        if (s.kind === "define") walk(s.body);
      }
    };
    const script = parse(await o.loadSource(f), f, { speakers });
    // 下書き指定（`// lim: draft`）のファイルはプレイヤーから到達しないため実行せず、カバレッジ集計からも除外する
    if (script.draft) continue;
    walk(script.body);
    files.push({ file: f, lines: [...lines].sort((a, b) => a - b), reached: new Set(), complete: true });
  }

  const diagnostics = new Map<string, { diagnostic: Diagnostic; count: number }>();
  const endings = new Map<string, number>();
  /** 到達したコマンド位置（`"file:line"`）と、その位置で実際に選択肢として提示されたジャンプ先集合。 */
  const visited = new Set<string>();
  const offered = new Map<string, Set<string>>();
  const total = files.length * seeds.length * runs;
  let done = 0;
  const onStep = o.runtime?.onStep;
  for (const entry of files) {
    const f = entry.file;
    for (const seed of seeds) {
      if (o.signal?.aborted) {
        entry.complete = false;
        break;
      }
      let left = false;
      let found: Diagnostic[] = [];
      const explored = await explore({
        start: f,
        runs,
        ...(o.signal ? { signal: o.signal } : {}),
        loadSource: (file) => o.loadSource(file),
        // `@call` 専用サブルーチンファイルも先頭から直接実行するため、呼び出し元スタックのない `@return` はエラーにせず次行へフォールスルーさせて後続ラベルも網羅する
        runtime: { ...runtimeFor(o.runtime, seed, { maxSteps: 200_000 }), returnWithoutCall: "continue" },
        ...(o.promised || onStep
          ? {
              step: (at: { file: string; line: number }) => {
                visited.add(`${at.file}:${at.line}`);
                onStep?.(at);
              },
            }
          : {}),
        present: (e, w) => {
          if (e.type !== "page") return;
          if (e.at.file !== f) {
            left = true;
            w.runtime.stop();
            return;
          }
          entry.reached.add(e.at.line);
        },
        choice: (at, _options, _w, targets) => {
          const site = `${at.file}:${at.line}`;
          if (!o.promised?.has(site)) return;
          const seen = offered.get(site) ?? new Set<string>();
          for (const t of targets ?? []) if (t) seen.add(t);
          offered.set(site, seen);
        },
        onDiagnostic: (d) => found.push(d),
        begin: () => {
          left = false;
          found = [];
        },
        ran: async ({ result, merged, choiceLimit }) => {
          if (!merged) {
            const ending = left ? "別ファイルへ" : choiceLimit ? "選択回数の上限" : result.reason;
            endings.set(ending, (endings.get(ending) ?? 0) + 1);
          }
          addDiagnostics(diagnostics, found);
          if (o.onProgress) {
            o.onProgress({ done: ++done, total, file: f });
            // 進捗イベントのフラッシュやキャンセル要求を受け付けられるよう、1 試行ごとにイベントループへ制御を戻す
            await new Promise((r) => setTimeout(r, 0));
          }
        },
      });
      if (!explored.complete) entry.complete = false;
      // 全分岐を上限より早く探索し終えた場合も、進捗カウンタをそのファイルの上限枠分だけ進める
      done += runs - explored.runs;
    }
  }
  for (const [site, targets] of o.promised ?? []) {
    if (!visited.has(site)) continue;
    const seen = offered.get(site);
    const missing = targets.filter((t) => !seen?.has(t));
    if (missing.length === 0) continue;
    const at = site.lastIndexOf(":");
    const diagnostic: Diagnostic = {
      severity: "warning",
      code: "target-never-offered",
      message: `コマンドが宣言したジャンプ先 ${missing.join("、")} が、自動実行したときに一度も選択肢に出ませんでした（全ルートテストやルート探索では通れません）`,
      file: site.slice(0, at),
      line: Number(site.slice(at + 1)),
      hint: "このコマンドの run で、画面操作なしで自動実行するときに選ぶ一覧（ctx.pick か ctx.choose）にこのジャンプ先を入れてください。targets と同じ一覧から作ると漏れません",
    };
    diagnostics.set(`${diagnostic.code} ${site}`, { diagnostic, count: 1 });
  }
  return { files, diagnostics: [...diagnostics.values()], endings };
}

export interface RouteCoverageOptions {
  /** ゲーム開始位置（`ファイル` または `ファイル#ラベル`、liminalia.json の entry）。 */
  entry: string;
  loadSource(file: string): Promise<string>;
  /** ランタイム設定。onAssign は経路探索側が内部使用するため無視され、onStep は各ステップの実行ごとに呼ばれる。 */
  runtime?: RuntimeOptions;
  /** シードごとの最大試行回数（既定は 8）。すべての分岐候補を探索し終えた場合は上限前に終了する。 */
  runs?: number;
  seeds?: readonly number[];
  signal?: AbortSignal;
  /** 1 回の試行完了ごとに呼ばれる進捗コールバック。 */
  onProgress?(p: { done: number; total: number }): void;
  /**
   * エンディング到達とみなすコマンド位置のマップ（`"file:line"` → エンディング名、`@title-screen ending=` 等）。該当行に到達した時点でその試行を完了とする。
   */
  endings?: ReadonlyMap<string, string>;
}

export interface RouteCoverageReport {
  /** ファイル名 → ファイル横断実行で到達した本文行番号の集合。 */
  reached: Map<string, Set<number>>;
  /** 到達した終了状態（エンディング名 → 到達回数）。終了コマンド以外で止まった試行は `"ファイルの終わり（file:行）"` 等のキーで記録される。 */
  endings: Map<string, number>;
  /**
   * 各試行の終了結果と選択回数の一覧。
   * merged が true の要素は、過去に通過済みの同一状態の選択肢へ合流したため途中で打ち切った試行（endings 集計には含めない）。
   */
  runs: { seed: number; run: number; ending: string; choices: number; at: { file: string; line: number } | null; merged?: true }[];
  /** 全分岐候補を探索し終えたか（上限到達や中断で打ち切った場合は false）。 */
  complete: boolean;
  diagnostics: { diagnostic: Diagnostic; count: number }[];
}

/**
 * エントリ位置（entry）からファイルを横断して終端まで探索実行する（`lim coverage` のルートカバレッジ）。
 * 前章で設定された変数を引き継いだまま次ファイルへ進むため、章を跨ぐフラグ分岐も検証できる。
 * 未探索の選択肢を広げる戦略（route.ts の explore）で実行し、endings に登録された終了コマンド行へ到達した時点でその試行を完了とする。
 */
export async function routeCoverage(o: RouteCoverageOptions): Promise<RouteCoverageReport> {
  const runs = o.runs ?? 8;
  const seeds = o.seeds?.length ? o.seeds : [1];
  const reached = new Map<string, Set<number>>();
  const endings = new Map<string, number>();
  const diagnostics = new Map<string, { diagnostic: Diagnostic; count: number }>();
  const out: RouteCoverageReport["runs"] = [];
  let complete = true;
  const onStep = o.runtime?.onStep;
  for (const [seedIndex, seed] of seeds.entries()) {
    let ending: string | null = null;
    let last: { file: string; line: number } | null = null;
    let found: Diagnostic[] = [];
    const explored = await explore({
      start: o.entry,
      runs,
      ...(o.signal ? { signal: o.signal } : {}),
      loadSource: (file) => o.loadSource(file),
      runtime: runtimeFor(o.runtime, seed, { maxSteps: 400_000 }),
      step: (at, w) => {
        last = at;
        const name = o.endings?.get(`${at.file}:${at.line}`);
        if (name !== undefined && ending === null) {
          ending = name;
          w.runtime.stop();
        }
        onStep?.(at);
      },
      present: (e) => {
        if (e.type !== "page") return;
        const set = reached.get(e.at.file) ?? new Set<number>();
        set.add(e.at.line);
        reached.set(e.at.file, set);
      },
      onDiagnostic: (d) => found.push(d),
      begin: () => {
        ending = null;
        last = null;
        found = [];
      },
      ran: async ({ index, result, walk, merged, choiceLimit }) => {
        const at = last as { file: string; line: number } | null;
        const where = at ? `${at.file}:${at.line}` : o.entry;
        const reason = ending as string | null;
        const name = reason ?? (choiceLimit ? `終わらない（${where} で選択回数の上限）` : result.reason === "end" ? `ファイルの終わり（${where}）` : result.reason === "max-steps" ? `終わらない（${where} で手数の上限）` : result.reason === "error" ? `エラーで止まった（${where}）` : `止まった（${where}）`);
        if (!merged) endings.set(name, (endings.get(name) ?? 0) + 1);
        out.push({ seed, run: index, ending: name, choices: walk.choices.length, at, ...(merged ? { merged: true as const } : {}) });
        addDiagnostics(diagnostics, found);
        if (o.onProgress) {
          o.onProgress({ done: seedIndex * runs + index + 1, total: seeds.length * runs });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      },
    });
    if (!explored.complete) complete = false;
    if (o.signal?.aborted) break;
  }
  return { reached, endings, runs: out, complete, diagnostics: [...diagnostics.values()] };
}
