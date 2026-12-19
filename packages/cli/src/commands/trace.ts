import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isVariablePath, parseExpr, parseLiteral, type CommandSpec, type ParamType, type Registry } from "@liminalia/lang";
import { loadScenarioSource } from "@liminalia/project";
import { evaluate, HeadlessHost, Runtime, type RunResult, type SaveData, type TraceEntry, type Value } from "@liminalia/runtime";
import { loadContext, runtimeOptionsOf } from "../context.ts";
import { formatDiagnostic, inEnglish } from "./check.ts";

/** 実行開始前に設定する変数と値（--set game.x=式。system.* / temp.* も指定可）。 */
export interface TraceSet {
  path: string;
  value: Value;
}

/**
 * lim trace [プロジェクト] <ファイル[#ラベル]> [--choose 1,0,2] [--set game.x=1 …] [--from-state セーブ.json] [--max-pages N] [--json] [--lang en]
 * シナリオをヘッドレス実行し、進行トレースを出力する。
 * - 各ページには開始位置から 1 始まりの連番が付与される（テキスト出力では行頭の [N]、JSON では page フィールド）。プレイヤーの ?start=開始位置&skip=N や lim shot --skip N はこの N ページ目で停止する（tracePages）。
 * - --set は開始前に変数を初期化する（初期値定義より優先）。--from-state は保存済みセーブデータ（または lim trace --json 出力内の save）から再開する。
 * - --json 出力の save には実行終了時点のセーブデータが含まれ、次回の --from-state にそのまま渡せる。
 */
export async function runTrace(dir: string, target: string, opts: { choose: (number | string)[]; maxPages?: number; json: boolean; language?: "ja" | "en"; sets?: TraceSet[]; fromState?: string }): Promise<boolean> {
  const { result, trace: raw, runtime } = await traceProject(dir, target, opts);
  const en = opts.language === "en";
  // --lang en 指定時は診断メッセージとヒントを英語に変換する（lim check --lang en と同様。シナリオ本文やコマンド表示は元のまま）
  const trace = en ? raw.map((t) => (t.type === "diagnostic" ? { ...t, diagnostic: inEnglish(t.diagnostic) } : t)) : raw;
  // ランタイムエラー（式の型不一致、参照ファイル不在など）が発生した場合は失敗扱いにする（CI で検知できるようにするため）
  const ok = result.reason !== "error" && !trace.some((t) => t.type === "diagnostic" && t.diagnostic.severity === "error");
  // 終了位置には最後に実行したコマンドの行位置（runtime.at）を使う（result.at は次に実行予定のインストラクションインデックスでありソース行番号ではない）
  const ended = runtime.at;
  if (opts.json) {
    console.log(JSON.stringify({ ok, result, endedAt: ended, trace, game: runtime.state.game, stage: runtime.state.stage, save: runtime.save() }, null, 2));
    return ok;
  }
  for (const t of trace) console.log(formatTrace(t, runtime.registry, opts.language));
  console.log(`\n${en ? "End" : "終了"}: ${result.reason} (${ended ? `${ended.file}:${ended.line}` : target})`);
  return ok;
}

/** --set 引数（"game.trust=2", "game.name=\"ユイ\"" など）をパースする。右辺は変数参照を含まない .lim リテラル式。 */
export function parseSets(list: readonly string[]): TraceSet[] {
  return list.map((text) => {
    const m = /^([^=\s]+)\s*=\s*(.+)$/.exec(text.trim());
    if (!m || !isVariablePath(m[1]!)) throw new Error(`--set は 変数=式 の形で書きます（game.trust=2、game.name="ユイ"）: ${text}`);
    try {
      return { path: m[1]!, value: evaluate(parseExpr(m[2]!), { lookup: () => null, random: () => 0 }) };
    } catch (e) {
      throw new Error(`--set ${text} の式を求められません: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

/** --from-state で指定された JSON ファイルを読み込む（lim trace --json の出力なら save プロパティ、セーブデータ単体ならオブジェクト全体を使用）。 */
export function readState(path: string): SaveData {
  const raw = JSON.parse(readFileSync(resolve(path), "utf8")) as { save?: SaveData } & Partial<SaveData>;
  const save = (raw && typeof raw === "object" && raw.save ? raw.save : raw) as SaveData;
  if (!save || typeof save !== "object" || !save.position || !save.game) throw new Error(`${path} はセーブの形ではありません（lim trace --json の出力か、セーブデータを渡します）`);
  return save;
}

/** --choose 引数（"1,北の道,0" など）をパースする。整数は 0 始まりの選択肢インデックス、それ以外は選択肢テキストとして扱う。 */
export function parseChoose(text: string | undefined): (number | string)[] {
  if (text === undefined) return [];
  return text
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "")
    .map((x) => (/^\d+$/.test(x) ? Number(x) : x));
}

/** プロジェクトを target からヘッドレス実行する（lim trace のコア処理）。トレース内の各ページには 1 始まりの通し番号が付与される（tracePages）。 */
export async function traceProject(dir: string, target: string, opts: { choose?: (number | string)[]; maxPages?: number; sets?: TraceSet[]; fromState?: string } = {}): Promise<{ result: RunResult; trace: NumberedTrace[]; runtime: Runtime }> {
  const ctx = await loadContext(dir);
  const host = new HeadlessHost({
    // UTF-8 でないシナリオ（Shift_JIS など）は文字化けしたまま実行しないよう読み込み時に検証する
    loadSource: async (file) => loadScenarioSource(ctx.project.paths.scenario, file),
    choices: opts.choose ?? [],
    ...(opts.maxPages !== undefined ? { maxPages: opts.maxPages } : {}),
  });
  const runtime = new Runtime(host, { ...runtimeOptionsOf(ctx), onError: "continue" });
  host.onLimit = () => runtime.stop();
  host.where = () => runtime.at;
  // 開始前の変数設定: system.*（およびセーブ復元時の temp.*）はランタイムへ直接設定し、game.* は開始オプションまたは復元対象のセーブデータへ反映する
  const start: Record<string, Value> = {};
  for (const s of opts.sets ?? []) {
    if (s.path.startsWith("system.") || (opts.fromState && s.path.startsWith("temp."))) runtime.setVariable(s.path, s.value);
    else start[s.path] = s.value;
  }
  let result: RunResult;
  if (opts.fromState) {
    const save = structuredClone(readState(opts.fromState));
    for (const [path, value] of Object.entries(start)) save.game[path.slice("game.".length)] = value;
    result = await runtime.load(save);
  } else result = await runtime.start(target, { variables: start });
  return { result, trace: tracePages(host.trace), runtime };
}

/** ページエントリに通し番号（開始位置から 1 始まりの page）を付与した TraceEntry 型。 */
export type NumberedTrace = Exclude<TraceEntry, { type: "page" }> | (Extract<TraceEntry, { type: "page" }> & { page?: number });

/**
 * トレース内の各ページに開始位置から 1 始まりの番号を付与する。
 * プレイヤーの ?skip=N（lim shot --skip N や VS Code / Studio の「ここからテストプレイ」の早送り）は N ページ目で停止するため、この番号をそのまま指定できる。
 */
export function tracePages(trace: readonly TraceEntry[]): NumberedTrace[] {
  let n = 0;
  return trace.map((t) => (t.type === "page" ? { ...t, page: ++n } : t));
}

export function formatTrace(t: NumberedTrace, registry?: Registry, language: "ja" | "en" = "ja"): string {
  switch (t.type) {
    case "page": {
      // 表示名（名前欄）が話者 ID と異なる場合（上書きや翻訳適用時）は話者名の後ろに［表示名］（英語出力では (表示名)）を添える。行頭の [N] は ?skip=N に対応するページ番号。
      // 日本語出力でも台詞が括弧類で始まらない場合（ui.text.quotes の strip 設定で外された場合など）は全角コロンで話者名と本文を区切る
      const label = t.label ? (language === "en" ? ` (${t.label})` : `［${t.label}］`) : "";
      const sep = !t.speaker ? "" : language === "en" ? ": " : /^[「『（(“"]/.test(t.text) ? "" : "：";
      return `${t.page !== undefined ? `[${t.page}] ` : ""}${t.file}:${t.line}  ${t.speaker ?? ""}${label}${sep}${t.text.replace(/\n/g, "⏎")}`;
    }
    case "command":
      return `    ${commandLine(t.name, shownArgs(registry?.get(t.name), t.args), registry?.get(t.name))}`;
    case "choice":
      return `    ? ${t.options.map((o, i) => (i === t.selected ? `[${o}]` : o)).join(" / ")}`;
    case "diagnostic":
      return `    ! ${formatDiagnostic(t.diagnostic)}`;
  }
}

/**
 * テキスト出力に含めるコマンドパラメータを抽出する。
 * コマンド仕様の標準既定値と一致する項目は省略し、明示指定された値またはプロジェクトの commandDefaults で変更された値のみを残す。仕様未定義のパラメータはそのまま出力する。
 */
export function shownArgs(spec: CommandSpec | undefined, args: Record<string, Value>): Record<string, Value> {
  if (!spec) return args;
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(args)) {
    const p = spec.params[k];
    const standard = p ? (p.projectDefault ? p.standardDefault : p.default) : undefined;
    if (standard !== undefined && JSON.stringify(literalOf(standard)) === JSON.stringify(v)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * コマンド呼び出しを .lim 記法の 1 行テキストにフォーマットする（名前なしのパラメータを先頭に並べ、duration 型は単位付き、文字列は必要な場合のみ引用符で囲む）。
 * コマンド仕様（spec）がない場合はすべて名前付きパラメータとして並べる。
 */
export function commandLine(name: string, args: Record<string, Value>, spec?: CommandSpec): string {
  const parts: string[] = [`@${name}`];
  const rest = { ...args };
  // 名前なしのパラメータ（positional）は先頭から連続して存在する場合のみキー名を省略する（途中が欠けたら以降は名前付きにする）
  for (const p of spec?.positional ?? []) {
    if (!(p in rest)) break;
    parts.push(valueText(rest[p]!, spec?.params[p]?.type));
    delete rest[p];
  }
  for (const [k, v] of Object.entries(rest)) parts.push(`${k}=${valueText(v, spec?.params[k]?.type)}`);
  return parts.join(" ");
}

/** 実行時の値を .lim 記法のリテラル文字列にフォーマットする（duration 型はミリ秒から 300ms / 1.5s 形式へ変換し、文字列は空白や記号を含む場合のみ引用符で囲む）。 */
function valueText(v: Value, type: ParamType | undefined): string {
  if (typeof v === "number" && type?.kind === "duration") return v !== 0 && v % 100 === 0 && v >= 1000 ? `${v / 1000}s` : `${v}ms`;
  if (typeof v === "string") {
    const plain = v !== "" && !/[\s"\\(){}]/.test(v) && parseLiteral(v).kind === "string";
    return plain ? v : JSON.stringify(v);
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/** コマンド仕様上の既定値リテラル文字列（.lim 記法）を実行時の値に変換する（duration はミリ秒数値）。 */
function literalOf(text: string): Value {
  const l = parseLiteral(text);
  return l.kind === "duration" ? l.ms : l.kind === "expr" ? null : l.value;
}
