import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Inline, Literal, Script, Statement, Target } from "./ast.ts";
import { parseLiteral, parseTargetText } from "./args.ts";
import { commandText } from "./cg.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * 音声演出の抜け・重複チェック（lim check および Studio のチェック機能。liminalia.json の check.sound）。
 * シナリオの実行フロー（@jump, @call, 選択肢, フォールスルー）に沿って制御フローを追跡し、BGM とループ SE（環境音）の再生状態を解析する。
 * すべての到達経路で状態が一意に確定する場合のみ報告し、分岐により確定しない箇所は「不明（unknown）」として警告しない。
 * - long-silence（警告）: BGM もループ SE も再生されない状態で、本文（台詞・地の文）が check.sound.silence 行（デフォルト 30 行）以上連続している
 * - redundant-stop（情報）: 再生中でない音声に対する停止コマンド（@stop-bgm, @scene-change stop-bgm=true, @stop-se）
 * - loop-across-files（情報）: 別ファイルで開始したループ SE が、@jump や選択肢で遷移した先でも停止されず鳴り続けている
 *
 * 開始位置（entry）およびエクストラの回想・チャプター開始位置は全音声停止状態から開始し、ロード後フック（afterLoad）や未到達シーンは状態不明から開始する。
 * マクロ（@define）は呼び出し箇所で展開して追跡し、@call 先は @return までに音声状態を変更しなければ呼び出し前の状態を維持、変更すれば該当音声を不明状態にする。
 */

/** check.sound.off で無効化できる診断コード一覧。 */
export const SOUND_CHECKS = ["long-silence", "redundant-stop", "loop-across-files"] as const;
/** 無音区間として警告する連続本文行数のデフォルト値（check.sound.silence）。 */
export const DEFAULT_SILENCE_LINES = 30;

/** liminalia.json の check.sound 設定。false を指定すると音声チェック全体を無効化する。 */
export interface SoundCheckConfig {
  /** BGM もループ SE も鳴っていない本文がこの行数（1 以上）続いた場合に警告する（デフォルト 30）。 */
  silence?: number;
  /** 意図的に無音とするシーン一覧（`ファイル` または `ファイル#ラベル`）。該当シーン内の本文は無音行数にカウントしない。 */
  quiet?: string[];
  /** ファイルをまたいで継続再生を許可するループ SE のパス一覧（sound ディレクトリからの相対パス）。 */
  carry?: string[];
  /** 無効化する診断コード一覧（long-silence, redundant-stop, loop-across-files）。 */
  off?: string[];
}

export interface SoundCheckInput {
  scripts: ReadonlyMap<string, Script>;
  /** 組み込みおよびプラグインのコマンド仕様レジストリ（プロジェクト設定 commandDefaults を適用済み）。 */
  registry: Registry;
  /** liminalia.json の check.sound 設定値。 */
  config?: unknown;
  /** ゲーム開始位置（liminalia.json の entry）。全音声停止状態から追跡を開始する（未指定時は全箇所を状態不明から開始）。 */
  entry?: string;
  /** 新規再生として開始する位置一覧（エクストラの回想やチャプター選択の target）。全音声停止状態から追跡を開始する。 */
  fresh?: Iterable<string>;
  /** シナリオ外から呼び出される位置一覧（afterLoad など）。再生状態が不明な状態から追跡を開始する。 */
  references?: Iterable<string>;
  /** プラグインコマンドが遷移しうるジャンプ先マップ（`ファイル:行` → ジャンプ先配列、promisedTargets）。コマンド実行時点の音声状態で遷移する。 */
  promised?: ReadonlyMap<string, readonly string[]>;
  /** 式指定のジャンプ先に対する遷移先候補を解決する関数（targetCandidates）。 */
  candidates?: (target: Target, file: string) => string[] | null;
}

// ---- 音声再生状態の表現 ----

type Bgm = "off" | "on" | "paused" | "unknown";
/** ループ再生中の SE 状態。from は再生を開始したファイル名（不明時は null）、line は開始行番号（一意に定まらない場合は null）。 */
interface Loop {
  file: string | null;
  from: string | null;
  line: number | null;
}
/** SE チャンネルの状態。oneshot は単発 SE を再生した状態（再生完了前かもしれないがループ再生ではない）。 */
type Channel = Loop | "off" | "oneshot" | "unknown";
interface Silence {
  count: number;
  /** 無音行数のカウント開始行とそのシーン ID（`ファイル` または `ファイル#ラベル`）。未カウント時は null。 */
  start: { file: string; line: number; scene: string } | null;
}
interface State {
  bgm: Bgm;
  /** チャンネル名（"0" など）ごとの SE 状態マップ。未登録チャンネルの状態は rest に従う。 */
  se: Map<string, Channel>;
  rest: "off" | "unknown";
  /** BGM もループ SE も停止していると確定できる場合の連続本文行数情報。確定できない場合は null。 */
  silent: Silence | null;
}

const fresh = (): State => ({ bgm: "off", se: new Map(), rest: "off", silent: { count: 0, start: null } });
const unknown = (): State => ({ bgm: "unknown", se: new Map(), rest: "unknown", silent: null });
const clone = (s: State): State => ({ bgm: s.bgm, se: new Map(s.se), rest: s.rest, silent: s.silent ? { count: s.silent.count, start: s.silent.start } : null });
const channel = (s: State, c: string): Channel => s.se.get(c) ?? s.rest;
const isLoop = (c: Channel): c is Loop => typeof c === "object";

function sameChannel(a: Channel, b: Channel): boolean {
  if (isLoop(a) && isLoop(b)) return a.file === b.file && a.from === b.from && a.line === b.line;
  return a === b;
}

function joinChannel(a: Channel, b: Channel): Channel {
  if (sameChannel(a, b)) return a;
  if (isLoop(a) && isLoop(b)) {
    if (a.file !== b.file) return "unknown";
    return { file: a.file, from: a.from === b.from ? a.from : null, line: a.from === b.from && a.line === b.line ? a.line : null };
  }
  if ((a === "off" && b === "oneshot") || (a === "oneshot" && b === "off")) return "oneshot";
  return "unknown";
}

/** 2 つの実行経路が合流した時点の音声状態をマージする（両経路で一致する状態のみ保持し、不一致は unknown にする）。 */
function join(a: State, b: State): State {
  const rest = a.rest === "off" && b.rest === "off" ? "off" : "unknown";
  const se = new Map<string, Channel>();
  for (const c of new Set([...a.se.keys(), ...b.se.keys()])) {
    const v = joinChannel(channel(a, c), channel(b, c));
    if (!sameChannel(v, rest)) se.set(c, v);
  }
  let silent: Silence | null = null;
  if (a.silent && b.silent) silent = a.silent.count <= b.silent.count ? a.silent : b.silent;
  return { bgm: a.bgm === b.bgm ? a.bgm : "unknown", se, rest, silent };
}

function same(a: State, b: State): boolean {
  if (a.bgm !== b.bgm || a.rest !== b.rest || a.se.size !== b.se.size) return false;
  for (const [c, v] of a.se) if (!sameChannel(v, channel(b, c))) return false;
  if (!a.silent || !b.silent) return a.silent === b.silent;
  const x = a.silent.start;
  const y = b.silent.start;
  return a.silent.count === b.silent.count && (x === y || (!!x && !!y && x.file === y.file && x.line === y.line));
}

/**
 * 現在 BGM もループ SE も鳴っていないと確定できるかを判定する。
 * loops はプロジェクト全体でループ SE に使用されるチャンネル集合（静的に列挙できた場合のみ）。
 * 他のチャンネル状態が不明（rest が unknown）でも、loops 内の全チャンネルが停止していればループ SE は鳴っていないと判定できる。
 */
function quietNow(s: State, loops: ReadonlySet<string> | null): boolean {
  if (s.bgm !== "off" && s.bgm !== "paused") return false;
  for (const v of s.se.values()) if (v !== "off" && v !== "oneshot") return false;
  if (s.rest === "off") return true;
  if (!loops) return false;
  for (const c of loops) {
    const v = channel(s, c);
    if (v !== "off" && v !== "oneshot") return false;
  }
  return true;
}

/** 音声状態の変更後に無音カウンタを更新する（再生開始時はリセット、全停止時は 0 からカウント開始）。 */
function settle(s: State, loops: ReadonlySet<string> | null): void {
  if (!quietNow(s, loops)) s.silent = null;
  else s.silent ??= { count: 0, start: null };
}

/** 指定チャンネルの SE 状態を更新する（デフォルト状態 rest と同じ場合はマップから削除）。 */
function setChannel(s: State, c: string, v: Channel): void {
  if (sameChannel(v, s.rest)) s.se.delete(c);
  else s.se.set(c, v);
}

/** 全 SE チャンネルの状態を不明（unknown）にする。 */
function seUnknown(s: State): void {
  s.se.clear();
  s.rest = "unknown";
}

// ---- シナリオのセグメント（シーン単位）と走査コンテキスト ----

interface Segment {
  id: string;
  file: string;
  stmts: Statement[];
  /** 同一ファイル内の直後のセグメント ID（ファイル末尾の場合は null）。 */
  next: string | null;
}

/** 呼び出し先（@call 先、プラグインコマンドの遷移先、call=true の選択肢）が音声状態を変更するかの要約。opaque は別箇所への遷移等で追跡不能な場合。 */
interface Effect {
  bgm: boolean;
  se: boolean;
  opaque: boolean;
}

/** コマンドパラメータの評価値マップ（明示指定値およびデフォルト値。マクロ内の `(パラメータ)` 参照は呼び出し元の実引数で解決）。 */
type ArgValues = Map<string, { value: Literal; written: boolean }>;

interface Walk {
  /** 本文やコマンドの診断位置として記録するファイル名（マクロ展開中は呼び出し元のファイル名）。 */
  file: string;
  /** 相対ジャンプ先の基準となるファイル名（マクロ展開中はマクロ定義元のファイル名）。 */
  home: string;
  /** 現在走査中のシーン ID（`ファイル` または `ファイル#ラベル`）。 */
  scene: string;
  quiet: boolean;
  report: boolean;
  /** マクロ呼び出し時のパラメータ束縛マップ。 */
  env: ReadonlyMap<string, Literal>;
  /** マクロ展開中、@return で戻る時点の音声状態を収集する配列。 */
  returns: State[] | null;
  /** @with ブロックからマクロ内の @content に渡された本体と走査コンテキスト。 */
  content: { body: Statement[]; walk: Walk } | null;
  /** マクロ展開中の場合、一番外側の呼び出し行番号（診断の報告位置）。 */
  site: number | null;
  /** 現在展開中のマクロ呼び出しスタック（再帰上限チェック用）。 */
  stack: readonly string[];
}

const MAX_MACRO_DEPTH = 12;
/** 走査ステップ数の上限（大規模プロジェクトでの無限ループやハングを防ぎ、超過時は音声チェックを打ち切る）。 */
const MAX_STEPS = 3_000_000;

/** プロジェクト全体のシナリオを走査し、音声演出の抜けや不要な停止を検証する。 */
export function checkSound(input: SoundCheckInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const config = readSoundConfig(input.config, input.scripts, out);
  if (!config) return out;
  const { registry } = input;
  const enabled = (code: string) => !config.off.has(code);

  // ---- シーン分割とマクロ収集 ----
  const segments = new Map<string, Segment>();
  const order: string[] = [];
  const macros = new Map<string, { stmt: Extract<Statement, { kind: "define" }>; file: string }>();
  for (const [file, script] of input.scripts) {
    let current: Segment = { id: file, file, stmts: [], next: null };
    const list: Segment[] = [current];
    for (const s of script.body) {
      if (s.kind === "label") {
        current = { id: `${file}#${s.name}`, file, stmts: [], next: null };
        list.push(current);
        continue;
      }
      if (s.kind === "define") {
        if (s.name !== "" && !macros.has(s.name)) macros.set(s.name, { stmt: s, file });
        continue;
      }
      current.stmts.push(s);
    }
    list.forEach((seg, i) => {
      seg.next = list[i + 1]?.id ?? null;
      if (!segments.has(seg.id)) {
        segments.set(seg.id, seg);
        order.push(seg.id);
      }
    });
  }
  const sceneQuiet = (id: string, file: string) => config.quiet.has(id) || config.quiet.has(file);

  const nodesOf = (target: Target, file: string): string[] => {
    const list = target.expr ? (target.candidates ?? input.candidates?.(target, file) ?? []) : [null];
    const ids: string[] = [];
    for (const c of list) {
      const t = c === null ? target : parseTargetText(c.trim());
      if (!t || t.expr) continue;
      const f = t.file ?? file;
      const id = t.label === null ? f : `${f}#${t.label}`;
      if (segments.has(id)) ids.push(id);
    }
    return ids;
  };
  const nodeOfText = (text: string, file: string): string | null => {
    const t = parseTargetText(text.trim());
    if (!t || t.expr) return null;
    const f = t.file ?? file;
    const id = t.label === null ? f : `${f}#${t.label}`;
    return segments.has(id) ? id : null;
  };

  // ---- パラメータ解決 ----
  // 同じ命令を全シーンで何度も解析するので、命令仕様だけで決まる部分を検査中に共有する。
  const pluginEffects = new Map<CommandSpec, ReturnType<typeof pluginEffect>>();
  const effectOf = (spec: CommandSpec) => {
    let effect = pluginEffects.get(spec);
    if (!effect) pluginEffects.set(spec, effect = pluginEffect(spec));
    return effect;
  };
  const defaults = new Map<CommandSpec, ArgValues>();
  const readArgs = (spec: CommandSpec | undefined, args: readonly Argument[], env: ReadonlyMap<string, Literal>): ArgValues => {
    const values: ArgValues = new Map();
    let position = 0;
    for (const a of spec ? normalizeBooleanArgs(spec, args) : args) {
      const key = a.key ?? spec?.positional[position++];
      if (key === undefined) continue;
      let value = a.value;
      if (value.kind === "expr" && value.expr.kind === "name") value = env.get(value.expr.name) ?? value;
      values.set(key, { value, written: true });
    }
    if (!spec) return values;
    let fallback = defaults.get(spec);
    if (!fallback) {
      fallback = new Map();
      for (const [key, p] of Object.entries(spec.params)) {
        if (p.default === undefined) continue;
        try {
          fallback.set(key, { value: parseLiteral(p.default), written: false });
        } catch {
          // パースできないデフォルト値は無視する
        }
      }
      defaults.set(spec, fallback);
    }
    for (const [key, p] of fallback) if (!values.has(key)) values.set(key, p);
    return values;
  };
  const boolOf = (v: ArgValues, key: string): boolean | undefined => {
    const x = v.get(key)?.value;
    return x?.kind === "bool" ? x.value : undefined;
  };
  const textOf = (v: ArgValues, key: string): string | undefined => {
    const x = v.get(key)?.value;
    return x?.kind === "string" ? x.value : x?.kind === "number" ? String(x.value) : undefined;
  };
  const has = (v: ArgValues, key: string) => v.has(key);

  /**
   * プロジェクト内でループ SE に使われる全チャンネル名の集合（`@se … loop=true` の channel）。
   * チャンネル名が式やマクロ引数で動的に決まる箇所や、ループ SE を鳴らすプラグインコマンドが存在する場合は静的に列挙できないため null を返す。
   */
  const loopChannels = ((): Set<string> | null => {
    const found = new Set<string>();
    let open = true;
    const see = (name: string, args: readonly Argument[]) => {
      if (macros.has(name)) return;
      const spec = registry.get(name);
      if (name === "se") {
        const v = readArgs(spec, args, new Map());
        if (boolOf(v, "loop") === false) return;
        const c = textOf(v, "channel");
        if (c === undefined) open = false;
        else found.add(c);
      } else if (spec && !CORE_SOUND.has(name) && effectOf(spec).se) open = false;
    };
    const visit = (body: readonly Statement[]) => {
      for (const st of body) {
        if (st.kind === "command") see(st.name, st.args);
        else if (st.kind === "say" || st.kind === "prose") for (const c of inlineCommands(st.content)) see(c.name, c.args);
        else if (st.kind === "if") {
          if (st.with) see(st.with.name, st.with.args);
          for (const b of st.branches) visit(b.body);
        } else if (st.kind === "define") visit(st.body);
      }
    };
    for (const script of input.scripts.values()) visit(script.body);
    return open ? found : null;
  })();

  // ---- 呼び出し先の音声変更解析 ----
  const effects = new Map<string, Effect>();
  const commandEffect = (name: string, args: readonly Argument[], seen: Set<string>): Effect => {
    const none: Effect = { bgm: false, se: false, opaque: false };
    const macro = macros.get(name);
    if (macro) {
      if (seen.has(`@${name}`)) return none;
      seen.add(`@${name}`);
      return blockEffect(macro.stmt.body, macro.file, seen);
    }
    const spec = registry.get(name);
    if (spec?.ends || name === "stop") return none;
    switch (name) {
      case "bgm":
      case "stop-bgm":
      case "pause-bgm":
      case "resume-bgm":
        return { bgm: true, se: false, opaque: false };
      case "se":
      case "stop-se":
      case "pause-se":
      case "resume-se":
        return { bgm: false, se: true, opaque: false };
      case "scene-change": {
        const v = readArgs(spec, args, new Map());
        return { bgm: has(v, "bgm") || boolOf(v, "stop-bgm") !== false, se: false, opaque: false };
      }
      case "awake-game":
      case "rollback":
      case "autoload":
        return { bgm: true, se: true, opaque: true };
    }
    if (spec && !CORE_SOUND.has(name)) {
      const e = effectOf(spec);
      if (e.bgm || e.se) return { ...e, opaque: false };
    }
    return none;
  };
  const blockEffect = (body: readonly Statement[], file: string, seen: Set<string>): Effect => {
    const e: Effect = { bgm: false, se: false, opaque: false };
    const add = (x: Effect) => {
      e.bgm ||= x.bgm;
      e.se ||= x.se;
      e.opaque ||= x.opaque;
    };
    for (const s of body) {
      if (s.kind === "command") add(commandEffect(s.name, s.args, seen));
      else if (s.kind === "say" || s.kind === "prose") for (const c of inlineCommands(s.content)) add(commandEffect(c.name, c.args, seen));
      else if (s.kind === "if") {
        if (s.with) add(commandEffect(s.with.name, s.with.args, seen));
        for (const b of s.branches) add(blockEffect(b.body, file, seen));
      } else if (s.kind === "jump" || s.kind === "choice") e.opaque = true;
      else if (s.kind === "call") for (const id of nodesOf(s.target, file)) add(regionEffect(id, seen));
    }
    return e;
  };
  /**
   * 呼び出し先セグメントから @return（またはファイル末尾）に至るまでの音声変更効果を集計する（途中のラベルは越えて追跡）。
   * トップレベルの @jump や @stop で他所へ遷移して終わるセグメントは、その遷移行の効果を含めず呼び出し元へ戻らない（returns = false）と記録する。
   */
  const returnsOf = new Map<string, boolean>();
  const regionEffect = (id: string, seen = new Set<string>()): Effect => {
    const memo = effects.get(id);
    if (memo) return memo;
    if (seen.has(id)) return { bgm: false, se: false, opaque: false };
    seen.add(id);
    const e: Effect = { bgm: false, se: false, opaque: false };
    let returns = true;
    for (let seg = segments.get(id); seg; seg = seg.next ? segments.get(seg.next) : undefined) {
      const top = seg.stmts.findIndex((s) => s.kind === "return" || s.kind === "jump" || (s.kind === "command" && (s.name === "stop" || registry.get(s.name)?.ends === true) && !macros.has(s.name)));
      const leaves = top >= 0 && seg.stmts[top]!.kind !== "return";
      const body = top < 0 ? seg.stmts : seg.stmts.slice(0, leaves ? top : top + 1);
      const x = blockEffect(body, seg.file, seen);
      e.bgm ||= x.bgm;
      e.se ||= x.se;
      e.opaque ||= x.opaque;
      // トップレベルが他所への遷移で終わっていても、途中の @if 分岐内に @return があれば戻る経路が存在する
      if (leaves) returns = hasReturn(body);
      if (top >= 0) break;
    }
    effects.set(id, e);
    returnsOf.set(id, returns);
    return e;
  };
  /** 呼び出し先セグメントから呼び出し元へ戻る経路が存在するかを返す（内部で regionEffect を先に計算する）。 */
  const regionReturns = (id: string): boolean => {
    regionEffect(id);
    return returnsOf.get(id) ?? true;
  };
  /** サブルーチン呼び出し（@call、call=true の選択肢、プラグインコマンドの遷移先）へ渡す状態を作る。呼び出し先は同一シーンの延長のため、再生中ループ SE の開始ファイル情報はクリアする。 */
  const called = (s: State): State => {
    const t = clone(s);
    for (const [c, v] of t.se) if (isLoop(v)) t.se.set(c, { file: v.file, from: null, line: null });
    return t;
  };
  const applyEffect = (s: State, e: Effect): State => {
    if (e.opaque) return unknown();
    const t = clone(s);
    if (e.bgm) t.bgm = "unknown";
    if (e.se) seUnknown(t);
    settle(t, loopChannels);
    return t;
  };

  // ---- 診断の記録 ----
  const reported = new Set<string>();
  const report = (d: Diagnostic) => {
    if (!enabled(d.code)) return;
    const key = `${d.code}:${d.file}:${d.line}:${d.message}`;
    if (reported.has(key)) return;
    reported.add(key);
    out.push(d);
  };
  /** 無音区間の記録マップ（カウント開始位置 → 最大連続行数とその終了位置）。 */
  const stretches = new Map<string, { start: NonNullable<Silence["start"]>; count: number; end: { file: string; line: number } }>();
  /** 別ファイルから継続再生されているループ SE の記録マップ（再生元と継続先ファイルの組 → 最初の本文行）。 */
  const carried = new Map<string, { file: string; line: number; loop: Loop; channel: string }>();

  // ---- データフロー解析（不動点反復） ----
  const entries = new Map<string, State>();
  const queued = new Set<string>();
  let steps = 0;
  let gaveUp = false;
  /** 最終パス（診断出力フェーズ）かどうか。状態は収束済みのため遷移先への再伝播は行わない。 */
  let reporting = false;
  const flow = (id: string, s: State) => {
    if (reporting) return;
    const old = entries.get(id);
    const next = old ? join(old, s) : clone(s);
    if (old && same(old, next)) return;
    entries.set(id, next);
    queued.add(id);
  };

  const text = (s: State, w: Walk, line: number) => {
    const at = w.site ?? line;
    if (s.silent && !w.quiet) {
      if (s.silent.count === 0 || !s.silent.start) s.silent = { count: 0, start: { file: w.file, line: at, scene: w.scene } };
      s.silent = { count: s.silent.count + 1, start: s.silent.start };
      if (w.report && s.silent.start) {
        const key = `${s.silent.start.file}:${s.silent.start.line}`;
        const old = stretches.get(key);
        if (!old || old.count < s.silent.count) stretches.set(key, { start: s.silent.start, count: s.silent.count, end: { file: w.file, line: at } });
      }
    }
    if (w.report) {
      for (const [c, v] of s.se) {
        if (!isLoop(v) || v.from === null || v.from === w.file || v.file === null || config.carry.has(v.file)) continue;
        const key = `${v.from}:${v.line ?? ""}:${c}>${w.file}`;
        const old = carried.get(key);
        if (!old || old.line > at) carried.set(key, { file: w.file, line: at, loop: v, channel: c });
      }
    }
  };

  /** 単一コマンドの実行による音声状態遷移を計算する。後続行へ制御が進まない場合（プレイ終了やジャンプ等）は null を返す。 */
  const command = (name: string, args: readonly Argument[], line: number, s: State, w: Walk, content?: Statement[], inText = false): State | null => {
    const macro = macros.get(name);
    if (macro) return callMacro(macro, args, line, s, w, content);
    if (content) return s;
    const spec = registry.get(name);
    if (name === "stop" || spec?.ends) return null;
    const at = w.site ?? line;
    // 本文内のインラインコマンド（{@…}）は行単位の削除修正を付与できない
    const deleteLine = () => inText ? {} : { fix: { kind: "delete-line" as const, text: commandText(name, args) } };
    switch (name) {
      case "bgm": {
        const v = readArgs(spec, args, w.env);
        const loop = boolOf(v, "loop");
        s.bgm = loop === true ? "on" : "unknown";
        break;
      }
      case "stop-bgm":
        if (w.report && w.site === null && s.bgm === "off") {
          report({
            severity: "info",
            code: "redundant-stop",
            message: "@stop-bgm の時点で BGM は鳴っていません（どの流れから来ても止める曲がありません）",
            file: w.file,
            line: at,
            hint: "不要であればこの行を削除します（BGM を鳴らすつもりだったなら、前に @bgm を書きます）",
            ...deleteLine(),
          });
        }
        s.bgm = "off";
        break;
      case "pause-bgm":
        if (s.bgm === "on") s.bgm = "paused";
        break;
      case "resume-bgm":
        if (s.bgm === "paused") s.bgm = "on";
        break;
      case "scene-change": {
        const v = readArgs(spec, args, w.env);
        if (has(v, "bgm")) s.bgm = "on";
        else {
          const stop = boolOf(v, "stop-bgm");
          if (stop === true) {
            if (w.report && w.site === null && s.bgm === "off" && v.get("stop-bgm")?.written) {
              report({
                severity: "info",
                code: "redundant-stop",
                message: "stop-bgm=true の時点で BGM は鳴っていません（どの流れから来ても止める曲がありません）",
                file: w.file,
                line: at,
                hint: "不要であれば stop-bgm=true を削除します（BGM を鳴らすつもりだったなら、前に @bgm を書きます）",
                fix: { kind: "replace", find: " stop-bgm=true", with: "" },
              });
            }
            s.bgm = "off";
          } else if (stop === undefined) s.bgm = "unknown";
        }
        break;
      }
      case "se": {
        const v = readArgs(spec, args, w.env);
        const c = textOf(v, "channel");
        const loop = boolOf(v, "loop");
        if (c === undefined) seUnknown(s);
        else if (loop === true) {
          const file = textOf(v, "file");
          setChannel(s, c, { file: file ?? null, from: w.file, line: at });
        } else if (loop === false) setChannel(s, c, "oneshot");
        else setChannel(s, c, "unknown");
        break;
      }
      case "stop-se": {
        const v = readArgs(spec, args, w.env);
        const c = textOf(v, "channel");
        if (c === undefined) break;
        if (w.report && w.site === null && channel(s, c) === "off") {
          report({
            severity: "info",
            code: "redundant-stop",
            message: `@stop-se の時点でチャンネル ${c} の効果音は鳴っていません（どの流れから来ても止める音がありません）`,
            file: w.file,
            line: at,
            hint: "不要であればこの行を削除します（ループの効果音を鳴らすつもりだったなら、前に @se … loop=true を書きます）",
            ...deleteLine(),
          });
        }
        setChannel(s, c, "off");
        break;
      }
      case "pause-se":
      case "resume-se": {
        const v = readArgs(spec, args, w.env);
        // 一時停止・再開の対象外または既に停止しているチャンネルはそのまま維持し、再生中だったチャンネルは不明状態にする
        const c = textOf(v, "channel");
        if (has(v, "channel") && c === undefined) seUnknown(s);
        for (const k of c === undefined ? [...s.se.keys()] : [c]) if (channel(s, k) !== "off") setChannel(s, k, "unknown");
        if (c === undefined && s.rest !== "off") seUnknown(s);
        break;
      }
      case "awake-game":
      case "rollback":
      case "autoload":
        return unknown();
      default:
        if (spec && !CORE_SOUND.has(name)) {
          const e = effectOf(spec);
          if (e.bgm) s.bgm = "unknown";
          if (e.se) seUnknown(s);
        }
    }
    // プラグインコマンドが遷移しうるジャンプ先へ現在の音声状態を伝播し、戻る経路があればその音声変更効果を反映する
    const promised = w.site === null ? input.promised?.get(`${w.file}:${line}`) : undefined;
    if (promised && promised.length > 0) {
      settle(s, loopChannels);
      let after = s;
      for (const t of promised) {
        const id = nodeOfText(t, w.home);
        if (!id) continue;
        flow(id, called(s));
        // 呼び出し元へ戻らない遷移先（末尾で別箇所へ @jump する等）の効果はコマンド直後の状態にマージしない
        if (regionReturns(id)) after = applyEffect(after, regionEffect(id));
      }
      return after;
    }
    settle(s, loopChannels);
    return s;
  };

  const callMacro = (macro: { stmt: Extract<Statement, { kind: "define" }>; file: string }, args: readonly Argument[], line: number, s: State, w: Walk, content?: Statement[]): State | null => {
    const { stmt } = macro;
    if (w.stack.includes(stmt.name) || w.stack.length >= MAX_MACRO_DEPTH) return unknown();
    const env = new Map<string, Literal>();
    let position = 0;
    for (const a of args) {
      const key = a.key ?? stmt.params[position++]?.name;
      if (key === undefined) continue;
      let value = a.value;
      if (value.kind === "expr" && value.expr.kind === "name") value = w.env.get(value.expr.name) ?? value;
      env.set(key.replace(/-/g, "_"), value);
    }
    for (const p of stmt.params) if (!env.has(p.name.replace(/-/g, "_")) && p.defaultValue) env.set(p.name.replace(/-/g, "_"), p.defaultValue);
    const inner: Walk = { ...w, home: macro.file, env, returns: [], content: content ? { body: content, walk: w } : null, site: w.site ?? line, stack: [...w.stack, stmt.name] };
    const end = block(stmt.body, s, inner);
    const results = [...(end ? [end] : []), ...inner.returns!];
    if (results.length === 0) return null;
    return results.reduce((a, b) => join(a, b));
  };

  const inline = (content: readonly Inline[], s: State, w: Walk, line: number): State | null => {
    let cur: State | null = s;
    for (const c of inlineCommands(content)) {
      if (!cur) return null;
      cur = command(c.name, c.args, line, cur, w, undefined, true);
    }
    return cur;
  };

  /** ステートメント列を順に走査し、末尾到達時の音声状態を返す（全経路が他所へ遷移した場合は null）。 */
  const block = (body: readonly Statement[], start: State, w: Walk): State | null => {
    let s: State | null = start;
    for (const stmt of body) {
      if (!s) return null;
      if (++steps > MAX_STEPS) {
        gaveUp = true;
        return null;
      }
      switch (stmt.kind) {
        case "say":
        case "prose":
          s = inline(stmt.content, s, w, stmt.line);
          if (s) text(s, w, stmt.line);
          break;
        case "command":
          s = command(stmt.name, stmt.args, stmt.line, s, w);
          break;
        case "if": {
          if (stmt.with) {
            s = command(stmt.with.name, stmt.with.args, stmt.line, s, w, stmt.branches[0]?.body ?? []);
            break;
          }
          if (stmt.loop) {
            // @while ループ: 0 回以上反復するため状態が収束するまでマージし、診断報告時は収束状態で 1 回だけ走査する
            const quiet = { ...w, report: false };
            let at: State = s;
            for (let i = 0; i < 8; i++) {
              const after = block(stmt.branches[0]?.body ?? [], clone(at), quiet);
              const next = after ? join(at, after) : at;
              if (same(next, at)) break;
              at = next;
            }
            if (w.report) block(stmt.branches[0]?.body ?? [], clone(at), w);
            s = at;
            break;
          }
          let merged: State | null = null;
          for (const b of stmt.branches) {
            const after = block(b.body, clone(s), w);
            if (after) merged = merged ? join(merged, after) : after;
          }
          if (!stmt.branches.some((b) => b.condition === null)) merged = merged ? join(merged, s) : s;
          s = merged;
          break;
        }
        case "choice": {
          settle(s, loopChannels);
          let rest: State = s;
          for (const o of stmt.options) {
            if (!o.args.some((a) => a.key === "call" && a.value.kind === "bool" && a.value.value)) continue;
            for (const id of nodesOf(o.target, w.home)) {
              flow(id, called(s));
              rest = applyEffect(rest, regionEffect(id));
            }
          }
          for (const o of stmt.options) {
            if (o.args.some((a) => a.key === "call" && a.value.kind === "bool" && a.value.value)) continue;
            for (const id of nodesOf(o.target, w.home)) flow(id, rest);
          }
          // timeout= 指定がある選択肢は時間切れ時に @end の直後へフォールスルーする
          s = stmt.args?.some((a) => a.key === "timeout") ? rest : null;
          break;
        }
        case "jump":
          settle(s, loopChannels);
          for (const id of nodesOf(stmt.target, w.home)) flow(id, s);
          s = null;
          break;
        case "call": {
          settle(s, loopChannels);
          let after: State = s;
          for (const id of nodesOf(stmt.target, w.home)) {
            flow(id, called(s));
            // 呼び出し元へ戻らない @call の直後は状態を特定できないため unknown にする
            after = regionReturns(id) ? applyEffect(after, regionEffect(id)) : unknown();
          }
          s = after;
          break;
        }
        case "return":
          if (w.returns) w.returns.push(s);
          s = null;
          break;
        case "content":
          if (w.content) s = block(w.content.body, s, { ...w.content.walk, report: w.report });
          break;
        default:
          break;
      }
    }
    return s;
  };

  const walkSegment = (id: string, report: boolean) => {
    const seg = segments.get(id)!;
    const start = entries.get(id);
    if (!start) return;
    const w: Walk = { file: seg.file, home: seg.file, scene: id, quiet: sceneQuiet(id, seg.file), report, env: new Map(), returns: null, content: null, site: null, stack: [] };
    const end = block(seg.stmts, clone(start), w);
    if (end && seg.next && !report) flow(seg.next, end);
  };
  const drain = () => {
    // Set は挿入順で、処理中に再登録した場面も末尾へ回る。
    for (const id of queued) {
      if (gaveUp) break;
      queued.delete(id);
      walkSegment(id, false);
    }
  };

  // 初期状態の登録: entry と回想・チャプター開始は全停止（fresh）、外部フック（afterLoad 等）は状態不明（unknown）
  const entryId = input.entry ? nodeOfText(input.entry, "") : null;
  if (entryId) flow(entryId, fresh());
  for (const t of input.fresh ?? []) {
    const id = nodeOfText(t, "");
    if (id) flow(id, fresh());
  }
  for (const t of input.references ?? []) {
    const id = nodeOfText(t, "");
    if (id) flow(id, unknown());
  }
  drain();
  // どこからも到達しないファイル先頭、次いで未到達セグメントは状態不明（unknown）から走査する
  for (const id of order) if (!entries.has(id) && !id.includes("#")) flow(id, unknown());
  drain();
  for (const id of order) if (!entries.has(id)) flow(id, unknown());
  drain();
  if (gaveUp) return out;

  reporting = true;
  for (const id of order) walkSegment(id, true);

  if (config.silence !== null) {
    for (const { start, count, end } of stretches.values()) {
      if (count < config.silence) continue;
      report({
        severity: "warning",
        code: "long-silence",
        message: `ここから BGM も環境音も鳴らないまま、本文が ${count} 行続きます（${end.file}:${end.line} まで）`,
        file: start.file,
        line: start.line,
        hint: `この前で @bgm か、環境音（@se … loop=true）を鳴らします。わざと音を消したシーンなら、liminalia.json の check.sound.quiet に "${start.scene}" を追加します（知らせる行数は check.sound.silence。既定 ${DEFAULT_SILENCE_LINES}）`,
      });
    }
  }
  for (const { file, line, loop, channel: c } of carried.values()) {
    const from = loop.line === null ? loop.from! : `${loop.from}:${loop.line}`;
    report({
      severity: "info",
      code: "loop-across-files",
      message: `${from} で鳴らしたループの効果音 ${loop.file}（チャンネル ${c}）が、${file} でも鳴り続けています`,
      file,
      line,
      hint: `シーンが替わったなら、${file} へ移る前か ${file} の頭で @stop-se channel=${c} を書きます。続けて鳴らすなら liminalia.json の check.sound.carry に "${loop.file}" を追加します`,
    });
  }
  return out;
}

/** 組み込みの音声関連コマンド集合（プラグインコマンドの副作用推定から除外する）。 */
const CORE_SOUND = new Set(["bgm", "stop-bgm", "se", "stop-se", "pause-bgm", "resume-bgm", "pause-se", "resume-se", "bgm-volume", "se-volume", "wait-bgm", "wait-se", "scene-change"]);

/** プラグインコマンドのパラメータ定義（bgm アセットや sound アセット + loop の有無）から音声への影響を推定する。 */
function pluginEffect(spec: CommandSpec): { bgm: boolean; se: boolean } {
  const params = Object.values(spec.params);
  const bgm = params.some((p) => p.type.kind === "asset" && p.type.folder === "bgm");
  const se = params.some((p) => p.type.kind === "asset" && p.type.folder === "se") && "loop" in spec.params;
  return { bgm, se };
}

/** ステートメント列内（@if 分岐内を含む）に @return が存在するかを判定する。 */
function hasReturn(body: readonly Statement[]): boolean {
  for (const s of body) {
    if (s.kind === "return") return true;
    if (s.kind === "if" && s.branches.some((b) => hasReturn(b.body))) return true;
  }
  return false;
}

/** 本文インライン要素内のコマンド（{@…}）を再帰的に抽出する。 */
function inlineCommands(content: readonly Inline[], out: { name: string; args: Argument[] }[] = []): { name: string; args: Argument[] }[] {
  for (const n of content) {
    if (n.kind === "command") out.push({ name: n.name, args: n.args });
    else if ("children" in n) inlineCommands(n.children, out);
  }
  return out;
}

/** check.sound の設定値を検証・正規化する（形式不正時は bad-config を報告し、false 指定時はチェック無効として null を返す）。 */
function readSoundConfig(raw: unknown, scripts: ReadonlyMap<string, Script>, out: Diagnostic[]): { silence: number | null; quiet: Set<string>; carry: Set<string>; off: Set<string> } | null {
  const FILE = "liminalia.json";
  const config = { silence: DEFAULT_SILENCE_LINES as number | null, quiet: new Set<string>(), carry: new Set<string>(), off: new Set<string>() };
  if (raw === undefined || raw === true) return config;
  if (raw === false) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    out.push({ severity: "error", code: "bad-config", message: "check.sound は { silence, quiet, carry, off } の形で書きます（false ですべて外します）", file: FILE, line: 1 });
    return config;
  }
  const r = raw as Record<string, unknown>;
  if (r.silence !== undefined) {
    if (typeof r.silence === "number" && Number.isInteger(r.silence) && r.silence >= 1) config.silence = r.silence;
    else out.push({ severity: "error", code: "bad-config", message: "check.sound.silence は 1 以上の整数で書きます", file: FILE, line: 1 });
  }
  const list = (key: "quiet" | "carry" | "off"): string[] => {
    const v = r[key];
    if (v === undefined) return [];
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
    out.push({ severity: "error", code: "bad-config", message: `check.sound.${key} は文字列の並びで書きます`, file: FILE, line: 1 });
    return [];
  };
  for (const q of list("quiet")) {
    const [file = "", label] = q.split("#");
    const script = scripts.get(file);
    if (!script || (label !== undefined && !script.body.some((s) => s.kind === "label" && s.name === label))) {
      out.push({ severity: "warning", code: "bad-config", message: `check.sound.quiet の ${q} のシーンがシナリオにありません`, file: FILE, line: 1 });
    }
    config.quiet.add(q);
  }
  for (const c of list("carry")) config.carry.add(c);
  for (const o of list("off")) {
    if ((SOUND_CHECKS as readonly string[]).includes(o)) config.off.add(o);
    else out.push({ severity: "error", code: "bad-config", message: `check.sound.off の ${JSON.stringify(o)} は外せる診断ではありません（${SOUND_CHECKS.join("、")}）`, file: FILE, line: 1 });
  }
  if (config.off.has("long-silence")) config.silence = null;
  return config;
}

/**
 * liminalia.json の設定から音声チェックの開始位置（checkSound 用の entry, fresh, references）を抽出する。
 * entry はゲーム開始位置、fresh はエクストラの回想およびチャプター開始位置、references はロード後フック（afterLoad）。
 */
export function soundStarts(config: { entry?: unknown; afterLoad?: unknown; extra?: unknown }): { entry?: string; fresh: string[]; references: string[] } {
  const extra = config.extra as { replay?: unknown; chapters?: unknown } | undefined;
  const fresh: string[] = [];
  for (const list of [extra?.replay, extra?.chapters]) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      const target = (r as { target?: unknown } | null)?.target;
      if (typeof target === "string" && target !== "") fresh.push(target);
    }
  }
  return {
    ...(typeof config.entry === "string" && config.entry !== "" ? { entry: config.entry } : {}),
    fresh,
    references: typeof config.afterLoad === "string" && config.afterLoad !== "" ? [config.afterLoad] : [],
  };
}
