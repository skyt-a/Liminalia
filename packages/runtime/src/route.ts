import type { Diagnostic } from "@liminalia/lang";
import type { ChoiceLook, Host, PresentEvent } from "./host.ts";
import { Runtime, type RunResult, type RuntimeOptions } from "./runtime.ts";
import { clonePlain, type SaveData } from "./state.ts";
import type { Scope, Value } from "./value.ts";

/**
 * ヘッドレス実行による到達ルート（どの選択肢を選んで対象地点へ至るか）の探索エンジン（ブラウザ・Node.js 両対応）。
 * ビルド同梱のシードセーブ生成（`lim build --seed`）や Studio の各行プレビュー（現在地状態の復元）で使用する。
 *
 * 選択戦略: まず `plan`（N 回目の選択で選ぶインデックス列）に従い、使い切った後は同一選択肢（選択肢文言の並びが同じ箇所）に
 * 再到達するたび `(offset + 到達回数)` 番目を巡回選択する。これによりハズレ選択肢で同じ選択肢へ戻るループ構造からも脱出できる。
 */

/** 1 回の選択肢選択の記録。 */
export interface ChoiceMade {
  file: string;
  line: number;
  /** 選択したインデックス（0 始まり）、選択肢の総数、および選択した文言。 */
  picked: number;
  count: number;
  text: string;
  /** `order` で試行順を並び替えた場合の、その順序内でのインデックス（`picked = order[rank]`）。 */
  rank?: number;
}

/** 変数パス → その変数を最後に更新したシナリオ位置のマップ。 */
export type Assignments = Record<string, { file: string; line: number }>;

/** 探索実行中の進行状態（各フック関数へ渡されるコンテキスト）。 */
export interface Walk {
  runtime: Runtime;
  /** ここまでに選んだ選択肢の履歴（`start` にセーブデータを渡した場合は再開後の選択のみ）。 */
  choices: ChoiceMade[];
  /** ここまでに変数が代入された行の記録（`start` で初期マップが渡された場合はそこへ追記）。 */
  assigned: Assignments;
}

export interface WalkOptions {
  loadSource(file: string): Promise<string>;
  /** ランタイム設定（話者一覧やカスタムコマンドなど）。`onAssign` と `onStep` は `walk` 内部で使用するため除外する。 */
  runtime?: Omit<RuntimeOptions, "onAssign" | "onStep">;
  /** 探索を中断するためのシグナル。 */
  signal?: AbortSignal;
  /** 開始位置（`ファイル` または `ファイル#ラベル`）、または再開元のセーブ状態一式（`temp` / `system` / `assigned` を含む）。 */
  start: string | { save: SaveData; temp?: Scope; system?: Scope; assigned?: Assignments };
  /** 各選択ステップで選ぶインデックスの予定列（`order` 指定時は `order` 配列内の位置）。 */
  plan?: readonly number[];
  offset?: number;
  /**
   * 選択肢の試行順序（元の選択肢インデックスの並び替え配列）を返す関数。
   * 指定時は `plan` もこの順序配列内の位置として解釈され、`plan` 消化後は同一選択肢への再到達ごとにこの順序で次の候補を選ぶ（目標地点に近い選択肢の優先探索用）。
   */
  order?(at: { file: string; line: number }, options: string[], walk: Walk, targets?: (string | null)[]): number[];
  /**
   * `plan` を消化した後に選ぶ選択肢インデックスを動的に決定する関数。
   * 未指定時は `offset` からの巡回選択を行い、`order` が指定されている場合は `order` が優先される。
   */
  pick?(at: { file: string; line: number }, options: string[], walk: Walk, targets?: (string | null)[]): number;
  /** Host へ送出される全表示イベント（ページ、本文、改行、コマンド）ごとに、`page` / `choice` フックより先に呼ばれるコールバック。 */
  present?(event: PresentEvent, walk: Walk): void;
  /** 新規ページ出力の直前に呼ばれるコールバック（この時点の `runtime.save()` は当該ページ先頭から再開するセーブデータになる）。true を返すと探索を停止する。key は既読判定用のページキー。 */
  page?(at: { file: string; line: number; key?: string }, walk: Walk): boolean | void;
  /** ページの本文出力が完了してクリック待ちに入った時点で呼ばれるコールバック（`dialogue` を含む実プレイ同等のセーブデータ取得用）。 */
  waitClick?(walk: Walk): void;
  /** 選択肢提示の直前（選択確定前）に呼ばれるコールバック（この時点の `runtime.save()` は選択肢表示状態から再開するセーブデータになる。targets は各選択肢のジャンプ先）。true を返すと探索を停止する。 */
  choice?(at: { file: string; line: number }, options: string[], walk: Walk, targets?: (string | null)[]): boolean | void;
  /** 各ステップ（Instruction）の実行直前に呼ばれるコールバック（この時点の `runtime.save()` は直前ステップ完了後・当該ステップ再開用のセーブデータになる）。 */
  step?(at: { file: string; line: number }, walk: Walk): void;
  /** 代入元の記録を更新したときに知らせる（Studio のプレビューで未変更の記録を共有するため）。 */
  assigned?(): void;
  /**
   * 表示イベント送出時および選択肢選択前に呼ばれる非同期中断ポイント。
   * Promise を返すと解決まで待機するため、長時間のヘッドレス探索中にイベントループ（開発サーバーの他リクエスト処理など）へ制御を譲る用途に使える。
   */
  pause?(): void | Promise<void>;
  onDiagnostic?(d: Diagnostic): void;
  onVisitCountRead?(key: string): void;
  onChosenRead?(text: string): void;
}

/** 選択肢の表示文字列配列を返す（テキストを持たない画像ボタンは画像パスで代替）。 */
function optionTexts(texts: string[], looks?: (ChoiceLook | null)[]): string[] {
  return texts.map((t, i) => t || looks?.[i]?.image || t);
}

/** 指定条件でシナリオを 1 回ヘッドレス実行し、停止・終端到達・ステップ上限到達のいずれかで結果を返す。 */
export async function walk(o: WalkOptions): Promise<{ result: RunResult; walk: Walk }> {
  const plan = o.plan ?? [];
  const offset = o.offset ?? 0;
  const seen = new Map<string, number>();
  const start = typeof o.start === "string" ? null : o.start;
  const state: Walk = { runtime: null as unknown as Runtime, choices: [], assigned: { ...(start?.assigned ?? {}) } };
  const host: Host = {
    ...(o.runtime?.loadData ? { loadData: async (name) => o.runtime?.loadData?.(name) } : {}),
    // 非対話の自動実行モード（対話コマンドは autoplay の返値で即座に進行させる）
    automated: true,
    loadSource: (file) => o.loadSource(file),
    present: async (event: PresentEvent) => {
      o.present?.(event, state);
      if (event.type === "page" && o.page?.(event.key ? { ...event.at, key: event.key } : event.at, state)) runtime.stop();
      const paused = o.pause?.();
      if (paused) await paused;
    },
    waitClick: async () => {
      o.waitClick?.(state);
    },
    choose: async (texts, _signal, looks, targets) => {
      const paused = o.pause?.();
      if (paused) await paused;
      const at = runtime.at ?? { file: "", line: 0 };
      if (o.choice?.(at, optionTexts(texts, looks), state, targets)) {
        runtime.stop();
        return null;
      }
      const key = texts.join("\u0000");
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      const order = o.order?.(at, optionTexts(texts, looks), state, targets);
      if (order && order.length === texts.length) {
        const rank = Math.min(plan[state.choices.length] ?? n % texts.length, texts.length - 1);
        const picked = order[rank]!;
        state.choices.push({ file: at.file, line: at.line, picked, count: texts.length, text: optionTexts(texts, looks)[picked] ?? "", rank });
        return picked;
      }
      const planned = plan[state.choices.length];
      const picked = Math.min(Math.max(0, planned ?? o.pick?.(at, optionTexts(texts, looks), state, targets) ?? (offset + n) % texts.length), texts.length - 1);
      state.choices.push({ file: at.file, line: at.line, picked, count: texts.length, text: optionTexts(texts, looks)[picked] ?? "" });
      return picked;
    },
    ...(o.onDiagnostic ? { onDiagnostic: (d: Diagnostic) => o.onDiagnostic!(d) } : {}),
    ...(o.onVisitCountRead ? { onVisitCountRead: o.onVisitCountRead } : {}),
    ...(o.onChosenRead ? { onChosenRead: o.onChosenRead } : {}),
  };
  const signal = o.signal;
  let steps = 0;
  const runtime = new Runtime(host, {
    fastHeadless: true,
    ...o.runtime,
    ...(signal ? {
      beforeStep: (at): Promise<void> | void => {
        const wait = o.runtime?.beforeStep?.(at);
        // 表示イベントを伴わない長い計算ループ中でも AbortSignal や他リクエストを処理できるよう定期的にイベントループへ制御を戻す
        if (++steps % 2048 !== 0 && !signal.aborted) return wait;
        return Promise.resolve(wait).then(async () => {
          if (!signal.aborted) await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (signal.aborted) runtime.stop();
        });
      },
    } : {}),
    onAssign: (path: string, _value: Value, at: { file: string; line: number }) => {
      state.assigned[path] = at;
      o.assigned?.();
    },
    ...(o.step ? { onStep: (at: { file: string; line: number }) => o.step!(at, state) } : {}),
  });
  state.runtime = runtime;
  if (start) {
    const save = { ...start.save, ...(start.temp ? { temp: start.temp } : {}) };
    return { result: await runtime.load(save, { ...(start.system ? { system: start.system } : {}) }), walk: state };
  }
  return { result: await runtime.start(o.start as string), walk: state };
}

/** 目標地点へ到達した時点のスナップショット一式。 */
export interface Reached {
  /** 到達したページ（または選択肢）から再開できるセーブデータ。 */
  save: SaveData;
  temp: Scope;
  system: Scope;
  at: { file: string; line: number };
  /** 目標地点へ到達するまでに選んだ選択肢の履歴。 */
  choices: ChoiceMade[];
  assigned: Assignments;
}

export interface FindRouteOptions extends Omit<WalkOptions, "page" | "choice" | "plan" | "offset"> {
  /** 標準コマンドのみで、探索側も選択履歴の中身を条件に使わない Studio の経路探索用。 */
  mergeSameTargets?: boolean;
  /** 未試行の経路が残ったまま試行回数の上限に達したときに通知する。 */
  onAttemptLimit?(): void;
  /**
   * 目標地点に到達したか判定するコールバック（ページ出力直前および選択肢提示直前に呼ばれる。選択肢での停止が不要なら `"choice"` 時に false を返す）。
   * 未到達ルートであっても、通過途中の walk 状態を別ファイルへの経路キャッシュとして記録する用途にも利用できる。
   */
  reached(kind: "page" | "choice", at: { file: string; line: number }, walk: Walk): boolean;
  /**
   * 現在の試行を早期打ち切りするか判定するコールバック（ページ・選択肢の直前で `reached` が false のときに呼ばれる）。
   * true を返すと終端まで流さず即座に試行を打ち切り、次の選択プランへバックトラックする。
   */
  giveUp?(walk: Walk): boolean;
  /** バックトラック試行回数の上限（既定は 400）。 */
  attempts?: number;
}

/** 現在の Walk から指定位置 `at` 時点の到達スナップショット（Reached）を生成する。 */
export function capture(walk: Walk, at: { file: string; line: number }): Reached {
  return {
    save: walk.runtime.save(),
    temp: clonePlain(walk.runtime.state.temp),
    system: clonePlain(walk.runtime.system),
    at,
    choices: walk.choices.map((c) => ({ ...c })),
    assigned: { ...walk.assigned },
  };
}

/**
 * バックトラック探索により `start` から `reached` 条件を満たす地点への到達ルートを探す。
 * 未到達で終了した場合は最後の選択を次の候補へ進めて再試行し（全候補を試したら 1 つ前の選択へ遡る）、最初に到達できたルートを返す。
 * 上限回数内に到達できなければ null を返す。
 */
export async function findRoute(o: FindRouteOptions): Promise<Reached | null> {
  // 同じ探索内の再試行だけで共有する。読み込み時に本文と話者を再照合する。
  const programCache = o.runtime?.programCache ?? new Map();
  let plan: number[] = [];
  const observed = new Set<string>();
  let merge = !!o.mergeSameTargets;
  const runtime = { ...o.runtime, programCache };
  const onChosenRead = (text: string) => {
    o.onChosenRead?.(text);
    if (observed.size >= 2048) merge = false;
    else observed.add(text);
  };
  const limit = o.attempts ?? 400;
  for (let attempt = 0; attempt < limit; attempt++) {
    if (o.signal?.aborted) return null;
    const equivalent = merge ? new Map<number, string[]>() : undefined;
    const box: { found: Reached | null } = { found: null };
    const check = (kind: "page" | "choice", at: { file: string; line: number }, w: Walk) => {
      if (box.found) return false;
      if (!o.reached(kind, at, w)) return o.giveUp?.(w) ?? false;
      box.found = capture(w, at);
      return true;
    };
    const { walk: w } = await walk({
      ...o, runtime, plan,
      ...(merge ? { onChosenRead } : {}),
      page: (at, w) => check("page", { file: at.file, line: at.line }, w),
      choice: (at, _options, w) => {
        if (equivalent && w.runtime.sameChoiceDestination()) equivalent.set(w.choices.length, w.runtime.state.choice!.options.map((opt) => opt.original));
        return check("choice", at, w);
      },
    });
    if (box.found) return box.found;
    // 後続のどれかの経路で chosen が参照した文があれば、行き先が同じでもその選択肢は省略できない。
    const redundant = (i: number) => merge && equivalent?.get(i)?.every((text) => !observed.has(text));
    // 末尾の選択を次の候補へ切り替えて再試行する（order 指定時は rank 順で次の候補へ進める）
    const choices = w.choices;
    const pos = (c: ChoiceMade) => c.rank ?? c.picked;
    let i = choices.length - 1;
    while (i >= 0 && (redundant(i) || pos(choices[i]!) + 1 >= choices[i]!.count)) i--;
    if (i < 0) break;
    if (attempt + 1 === limit) o.onAttemptLimit?.();
    plan = [...choices.slice(0, i).map(pos), pos(choices[i]!) + 1];
  }
  return null;
}

// ---- 未探索分岐を広げる網羅探索（全ルートテスト・lim coverage） ----

/** 選択履歴ツリー上の 1 つの分岐ノード（特定の選択列を経て到達した選択肢）。 */
interface ExploreNode {
  /** 親とそこで選んだ番号。全ノードに経路全体を複製せず、再試行するときだけ復元する。 */
  parent: ExploreNode | undefined;
  via: number;
  depth: number;
  children: (ExploreNode | undefined)[];
  /** 選択肢の出現位置（`"file:line"`）と選択肢文言の一覧。 */
  site: string;
  options: string[];
  /** 各選択肢インデックスが既に試行済みかを示すフラグ配列。 */
  tried: boolean[];
}

export interface ExploreOptions extends Omit<WalkOptions, "start" | "plan" | "offset" | "order" | "pick" | "choice" | "onVisitCountRead"> {
  /** 探索開始位置（`ファイル` または `ファイル#ラベル`）。 */
  start: string;
  /** 最大試行回数。 */
  runs: number;
  /** 選択肢提示の直前（選択確定前）に呼ばれるコールバック（targets は各選択肢のジャンプ先）。true を返すとその試行を打ち切る。 */
  choice?(at: { file: string; line: number }, options: string[], walk: Walk, targets?: (string | null)[]): boolean | void;
  /** 各試行の開始前に呼ばれるコールバック（試行単位の一時状態の初期化用。index は 0 始まりの試行番号）。 */
  begin?(index: number): void;
  /**
   * 各試行の終了ごとに呼ばれるコールバック。
   * merged が true の場合は、過去の試行で通過済みの同一状態の選択肢へ合流したため途中打ち切りしたことを表す（後続経路は既出試行で探索されるため終了種別には加算しない）。
   */
  ran?(run: { index: number; result: RunResult; walk: Walk; merged: boolean; choiceLimit: boolean }): void | Promise<void>;
}

export interface Exploration {
  /** 実際に実行した試行回数。 */
  runs: number;
  /** すべての分岐候補を探索し終えたか（試行回数上限または中断シグナルで打ち切った場合は false）。 */
  complete: boolean;
}

/**
 * 未試行の選択肢を優先的に広げながらシナリオを反復実行する網羅探索（Studio の全ルートテストおよび `lim coverage` で使用）。
 *
 * - 実行済みの選択列をツリー（ExploreNode）として記憶し、次の試行では未試行の「分岐ノード + 選択肢インデックス」の組を 1 つ選んでそこまでの選択列を再現してから選ぶ。
 *   候補の優先順位は、その箇所でまだ一度も選ばれていない選択肢を最優先とし、次にツリーの浅い分岐（序盤の選択肢）を優先する。
 *   未試行の組がなくなれば全分岐網羅完了（`complete: true`）として終了する。
 * - 再現区間を抜けた後に初めて遭遇する選択肢では、その箇所での累計選択回数が最も少ない候補を選ぶ（ループ構造でも別候補を選んで脱出できる）。
 * - 過去の試行と同一の状態（実行位置、変数、コールスタック、ステージ状態等）で同じ選択肢に再到達した場合は後続の挙動が一致するため合流（`merged: true`）として打ち切る。
 *   ラベル訪問回数や選択済み履歴も条件式から参照され得るため状態比較キーに含める。
 * - `random()` は固定シードで決定論的に動作するため、同じ選択列を辿れば同じ分岐を再現できる。
 */
export async function explore(o: ExploreOptions): Promise<Exploration> {
  const { start, runs: limit, signal, choice, begin, ran, ...rest } = o;
  const programCache = o.runtime?.programCache ?? new Map();
  let root: ExploreNode | undefined;
  const pending = new Set<ExploreNode>();
  const states = new Set<string>();
  /** 選択肢（位置 + 文言）ごとの全試行を通じた累計選択回数。 */
  const taken = new Map<string, number>();
  const takenKey = (site: string, text: string) => `${site}\u0000${text}`;
  let plan: number[] = [];
  let runs = 0;
  let truncated = false;
  const depthLimit = Math.min(512, Math.max(32, limit * 4));
  while (runs < limit && !signal?.aborted) {
    const index = runs++;
    begin?.(index);
    let merged = false;
    let choiceLimit = false;
    let current: ExploreNode | undefined;
    let via = 0;
    const { result, walk: w } = await walk({
      ...rest,
      runtime: { ...rest.runtime, programCache },
      start,
      ...(signal ? { signal } : {}),
      choice: (at, options, w, targets) => {
        if (choice?.(at, options, w, targets)) return true;
        if (w.choices.length >= depthLimit) {
          choiceLimit = true;
          return true;
        }
        const known: ExploreNode | undefined = current ? current.children[via] : root;
        if (known) {
          current = known;
          return false;
        }
        // 新規経路上の選択肢: 過去に同一状態で通過済みであれば後続の探索は重複するため合流扱いとして停止する
        const key = stateKey(w.runtime, at, options);
        if (states.has(key)) {
          merged = true;
          return true;
        }
        states.add(key);
        const node: ExploreNode = { parent: current, via, depth: w.choices.length, children: [], site: `${at.file}:${at.line}`, options, tried: options.map(() => false) };
        if (current) current.children[via] = node;
        else root = node;
        current = node;
        pending.add(node);
        return false;
      },
      pick: (at, options, w) => {
        const i = w.choices.length;
        const site = `${at.file}:${at.line}`;
        let picked = 0;
        if (i < plan.length) picked = Math.min(plan[i]!, options.length - 1);
        else {
          // その箇所で累計選択回数が最小の候補を選ぶ（同数なら先頭側を優先）
          let fewest = Infinity;
          options.forEach((text, n) => {
            const count = taken.get(takenKey(site, text)) ?? 0;
            if (count < fewest) [fewest, picked] = [count, n];
          });
        }
        via = picked;
        if (current && picked < current.tried.length) {
          current.tried[picked] = true;
          if (current.tried.every(Boolean)) pending.delete(current);
        }
        const key = takenKey(site, options[picked] ?? "");
        taken.set(key, (taken.get(key) ?? 0) + 1);
        return picked;
      },
    });
    if (choiceLimit || result.reason === "max-steps") truncated = true;
    await ran?.({ index, result, walk: w, merged, choiceLimit });
    // 次に試す未探索分岐を決定する（累計選択回数が少ない選択肢を最優先し、同数なら浅い分岐を優先）
    let next: { node: ExploreNode; n: number; count: number } | null = null;
    for (const node of pending) {
      for (let n = 0; n < node.tried.length; n++) {
        if (node.tried[n]) continue;
        const count = taken.get(takenKey(node.site, node.options[n] ?? "")) ?? 0;
        if (!next || count < next.count || (count === next.count && node.depth < next.node.depth)) next = { node, n, count };
      }
    }
    if (!next) return { runs, complete: !truncated && !signal?.aborted };
    plan = new Array(next.node.depth + 1);
    plan[next.node.depth] = next.n;
    for (let node = next.node; node.parent; node = node.parent) plan[node.depth - 1] = node.via;
  }
  return { runs, complete: false };
}

/**
 * 選択肢到達時点のランタイム状態を表す比較用シリアライズキー。このキーが一致すれば後続の実行経路・終了状態・診断結果は同一になる。
 * 実行位置、選択肢文言、コールスタック、全変数スコープ（game / system / temp / ローカル変数）、乱数状態、ステージ状態、
 * 退避ステージ（savedStages）、および条件式から参照されたラベル訪問回数・選択履歴を含める。
 */
function stateKey(runtime: Runtime, at: { file: string; line: number }, options: string[]): string {
  const s = runtime.save();
  const place = (p: { unit: string; index: number }) => [p.unit, p.index];
  return JSON.stringify([
    at.file,
    at.line,
    options,
    place(s.position),
    s.callStack.map((f) => [place(f.return), f.locals, f.result ?? null, f.content ?? null, f.scene ?? false]),
    s.locals,
    s.game,
    s.seed,
    s.visits ?? null,
    s.chosen ?? null,
    s.variants ?? null,
    s.clock ?? null,
    s.gameVersion ?? null,
    s.stage,
    s.plugins ?? null,
    s.interaction ?? null,
    s.choice ?? null,
    s.dialogue ?? null,
    s.sleep ?? null,
    s.checkpoints ?? null,
    runtime.state.temp,
    runtime.system,
  ]);
}
