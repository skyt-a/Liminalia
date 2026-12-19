import { CORE_COMMANDS, createRegistry, parse, type Argument, type CommandSpec, type Inline, type ParamType, type Statement } from "@liminalia/lang";
import { compile } from "./compile.ts";
import { convert, typedValue, type ConvertOptions, type ConvertStats } from "./convert.ts";
import { convertJsExpression } from "./js-expr.ts";
import type { Diagnostic, Params, ScenarioIR } from "./types.ts";

/**
 * TyranoScript のマクロ定義（[macro]〜[endmacro]）を .lim の @define に変換する。
 *
 * - マクロのパラメータは、本体内で参照される `%名前` や `mp.名前` に加え、`*`（全属性転送）使用時は呼び出し側で渡されている属性名から収集する。
 * - パラメータの型は、転送先コマンドのパラメータ型から推論する（duration, bool, number, color。推論できない場合は string）。
 * - .ks のマクロ属性はすべて省略可能なため、@define の各パラメータにも必ずデフォルト値を付与する
 *   （`%名前|既定値` の指定値 → 転送先コマンドのデフォルト値 → 型ごとの空値の優先順）。
 * - パラメータ名の `_` は `-` に変換する（本体内の式からは `_` に戻した識別子で参照する。format.md 8 章参照）。
 */

// ---- &式・%パラメータ のプレースホルダマーカー ----

const OPEN = "";
const CLOSE = "";
const MARK = /([^]*)/g;

/** 値が &式 または %パラメータ のマーカー全体であれば、内側の .lim 式文字列を返す。 */
export function entity(value: string): string | null {
  if (!value.startsWith(OPEN) || !value.endsWith(CLOSE) || value.indexOf(OPEN, 1) >= 0) return null;
  return value.slice(1, -1);
}

/** 文字列中のマーカーを `(式)` 形式に戻す（診断メッセージや変換失敗行の出力用）。 */
export function unmark(text: string): string {
  return text.replace(MARK, (_, e: string) => `(${e})`);
}

/** マクロ本体を変換する際のパラメータ解決コンテキスト。 */
export interface MacroBody {
  /** .ks の属性名から .lim の式内で参照するローカル変数名への対応マップ。 */
  names: Map<string, string>;
  params: Map<string, MacroParam>;
  /** `*`（呼び出し側の全属性転送）を使用しているか。 */
  spread: boolean;
  /**
   * マクロが定義されていた変換先 .lim ファイル名。本体内のジャンプ系コマンドでファイル指定を省略したラベルはこのファイルを基準に解決する。
   * null は @define の出力先と同一ファイル、"" はシナリオ本文として出力しないファイル（ローカルラベルへのジャンプ不可）を表す。
   */
  file: string | null;
}

type Report = (severity: Diagnostic["severity"], code: string, message: string) => void;

/**
 * タグ属性内の `&式` と `%パラメータ` を内部マーカーに変換する。マーカー化された値は後続の ms / bool / str などのフォーマッタで `(式)` として出力される。
 * マクロ定義外の `%パラメータ` は TyranoScript 本体の挙動に合わせてデフォルト値（なければ空文字）に展開し、`*` はマクロの全パラメータを展開して渡す。
 */
export function markEntities(pm: Params, macro: MacroBody | undefined, report: Report): Params {
  const out: Params = {};
  if (pm["*"] !== undefined && macro) {
    for (const p of macro.params.values()) if (pm[p.ks] === undefined) out[p.ks] = `${OPEN}${p.local}${CLOSE}`;
  }
  for (const [key, value] of Object.entries(pm)) {
    if (key === "cond" || key === "*") {
      out[key] = value;
      continue;
    }
    if (value.startsWith("&")) {
      const expr = convertJsExpression(value.slice(1), macro?.names);
      if (expr === null) {
        report("error", "manual-entity", `${key}=${value} の式を変換できません`);
        out[key] = value;
      } else {
        out[key] = `${OPEN}${expr}${CLOSE}`;
      }
      continue;
    }
    if (value.startsWith("%")) {
      const [name = "", def = ""] = value.slice(1).split("|").map((s) => s.trim());
      const local = macro?.names.get(name);
      out[key] = local === undefined ? def : `${OPEN}${local}${CLOSE}`;
      continue;
    }
    out[key] = value;
  }
  return out;
}

// ---- マクロ定義の収集と型推論 ----

export interface MacroParam {
  /** .ks 側の属性名。 */
  ks: string;
  /** @define のパラメータ名（アンダースコアをハイフンに変換した名前）。 */
  name: string;
  /** マクロ本体の式内で参照する識別子名。 */
  local: string;
  type: "string" | "number" | "bool" | "duration" | "color";
  /** .lim 形式でフォーマットされたデフォルト値（型確定後に決定する）。 */
  default: string;
  /** `%名前|既定値` で指定された .ks 側のデフォルト値（指定なしなら null）。 */
  ksDefault: string | null;
  /** 転送先コマンドのパラメータ定義から取得したデフォルト値（.lim 形式）。 */
  slotDefault?: string;
}

/** 変換後のマクロ呼び出しシグネチャ（@define 名とパラメータ定義）。 */
export interface MacroSignature {
  /** .ks 側のマクロ名。 */
  ks: string;
  /** 変換後の @define 名。 */
  name: string;
  /** .ks 側の属性名から MacroParam へのマップ。 */
  params: Map<string, MacroParam>;
  /** @define の出力先ファイル名（拡張子なし）。呼び出し元と同一ファイルに配置する場合は undefined。 */
  library?: string;
}

export interface MacroSource {
  name: string;
  /** マクロが定義されている .ks ファイルパス（data/scenario からの相対パス）。 */
  file: string;
  line: number;
  ir: ScenarioIR;
  /** ScenarioIR.commands 内での [macro] と [endmacro] のインデックス。 */
  start: number;
  end: number;
}

/** ScenarioIR 内の [macro]〜[endmacro] ブロックをすべて抽出する。 */
export function findMacros(ir: ScenarioIR, file: string): MacroSource[] {
  const out: MacroSource[] = [];
  ir.commands.forEach((c, i) => {
    if (c.name === "macro" && c.next !== undefined) out.push({ name: c.pm.name ?? "", file, line: c.line, ir, start: i, end: c.next });
  });
  return out;
}

/**
 * シナリオ本文から到達可能なマクロ（呼び出されるマクロから間接的に呼ばれるマクロを含む）のみを抽出する。
 * system/ 配下やプラグインには作品内で未使用の補助マクロも多く、すべて変換すると不要な手動修正対象が増えるため。
 * roots には本文として変換するファイルの IR を渡す（内部の [macro] 定義ブロック自体は走査時にスキップする）。
 */
export function reachableMacros(sources: readonly MacroSource[], roots: readonly ScenarioIR[]): { used: MacroSource[]; unused: MacroSource[] } {
  const byName = new Map<string, MacroSource[]>();
  for (const m of sources) byName.set(m.name, [...(byName.get(m.name) ?? []), m]);
  const used = new Set<string>();
  const queue: string[] = [];
  const visit = (commands: ScenarioIR["commands"], from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const c = commands[i]!;
      if (c.name === "macro" && c.next !== undefined) {
        i = c.next; // マクロ定義の内部は、そのマクロが実際に呼ばれた時点で走査する
        continue;
      }
      if (byName.has(c.name) && !used.has(c.name)) {
        used.add(c.name);
        queue.push(c.name);
      }
    }
  };
  for (const ir of roots) visit(ir.commands, 0, ir.commands.length);
  while (queue.length > 0) {
    for (const m of byName.get(queue.shift()!) ?? []) visit(m.ir.commands, m.start + 1, m.end);
  }
  return { used: sources.filter((m) => used.has(m.name)), unused: sources.filter((m) => !used.has(m.name)) };
}

/** マクロ呼び出しタグで渡されている属性名を収集する（`*` を使うマクロのパラメータ一覧を決定するため）。 */
export function collectCallKeys(ir: ScenarioIR, names: ReadonlySet<string>, into: Map<string, Set<string>>): void {
  for (const c of ir.commands) {
    if (!names.has(c.name)) continue;
    const keys = into.get(c.name) ?? new Set<string>();
    for (const k of Object.keys(c.pm)) if (k !== "cond" && k !== "*" && !k.startsWith("_")) keys.add(k);
    into.set(c.name, keys);
  }
}

export interface MacroBuild {
  signatures: Map<string, MacroSignature>;
  /** 生成された @define ブロックの行配列（定義元マクロごと）。 */
  defines: { source: MacroSource; lines: string[] }[];
  diagnostics: Diagnostic[];
  stats: ConvertStats;
  speakers: Set<string>;
  cast: Set<string>;
  /** storage 属性で直接指定された立ち絵画像に割り当てた表情バリアント名（convert の variants と同形式）。 */
  variants: Map<string, Map<string, string>>;
}

/**
 * マクロ群を @define に変換する。library を指定した場合は共通ファイルへ集約するシグネチャ（呼び出し側で @use が付与される）を生成する。
 * インポータが専用ルールで直接変換するタグ（TyranoBuilder 標準マクロなど）や、TyranoScript 組み込みタグと同名のマクロ
 * （TyranoScript 本体でも組み込みタグが優先されマクロは呼ばれない）は @define を生成しない。
 */
export function buildMacros(
  sources: readonly MacroSource[],
  options: ConvertOptions,
  callKeys: ReadonlyMap<string, ReadonlySet<string>>,
  /** @define の集約先ライブラリ情報。省略時はマクロが定義されていた各ファイルに配置する。 */
  library?: { file: string; /** マクロ定義元の .ks ファイルに対応する出力先 .lim 名を返す（シナリオ本文として出力しないファイルなら null）。 */ target(file: string): string | null },
): MacroBuild {
  const diagnostics: Diagnostic[] = [];
  const report = (s: MacroSource, severity: Diagnostic["severity"], code: string, message: string) =>
    diagnostics.push({ severity, code, message, file: s.file, line: s.line });
  const registry = options.registry ?? createRegistry(CORE_COMMANDS);

  // 同名のマクロが複数定義されている場合は最初に見つかった定義を採用する
  const chosen = new Map<string, MacroSource>();
  for (const s of sources) {
    const first = chosen.get(s.name);
    if (!first) {
      chosen.set(s.name, s);
      continue;
    }
    if (bodyKey(first) !== bodyKey(s)) {
      report(s, "error", "macro-redefined", `マクロ ${s.name} は ${first.file}:${first.line} にも違う中身で定義されています（${first.file} のものを使います）`);
    }
  }

  const signatures = new Map<string, MacroSignature>();
  const bodies = new Map<string, MacroBody>();
  const usedNames = new Set<string>();
  for (const [name, s] of chosen) {
    if (TYRANO_TAGS.has(name)) {
      report(s, "info", "macro-shadowed", `マクロ ${name} は TyranoScript のタグと同じ名前なので、TyranoScript でも呼ばれません（取り込みません）`);
      continue;
    }
    if (directlyConverted(name, options)) {
      report(s, "info", "macro-direct", `マクロ ${name} は変換が直接扱うので @define にしません`);
      continue;
    }
    let limName = name.toLowerCase().replace(/_/g, "-").replace(/^-+|-+$/g, "");
    if (!/^[a-z][a-z0-9-]*$/.test(limName)) {
      report(s, "error", "macro-name", `マクロ名 ${name} は .lim の命令名（英小文字・数字・-）にできません`);
      continue;
    }
    if (registry.has(limName) || usedNames.has(limName)) {
      const renamed = `${limName}-macro`;
      report(s, "info", "macro-renamed", `マクロ ${name} は命令 @${limName} と重なるので @${renamed} にしました`);
      limName = renamed;
    }
    usedNames.add(limName);
    const body = collectParams(s, callKeys.get(name), (severity, code, message) => report(s, severity, code, message));
    bodies.set(name, { ...body, file: library === undefined ? null : (library.target(s.file) ?? "") });
    signatures.set(name, { ks: name, name: limName, params: body.params, ...(library !== undefined ? { library: library.file } : {}) });
  }

  // パラメータの型を転送先コマンドのパラメータ型から推論する。マクロ間のパラメータ転送があるため、収束するまで反復する
  const run = (name: string) => {
    const s = chosen.get(name)!;
    return convert("", s.file, { ...options, macros: signatures }, { ir: s.ir, from: s.start + 1, to: s.end, macro: bodies.get(name)! });
  };
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const name of signatures.keys()) {
      const sig = signatures.get(name)!;
      const slots = slotTypes(run(name).text, sig, signatures, registry);
      for (const p of sig.params.values()) {
        const slot = slots.get(p.local);
        if (!slot || slot.type === p.type) continue;
        p.type = slot.type;
        if (slot.default !== undefined) p.slotDefault = slot.default;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // 確定した型とデフォルト値で各マクロの @define 行を生成する
  const out: MacroBuild = { signatures, defines: [], diagnostics, stats: { byTag: {} }, speakers: new Set(), cast: new Set(), variants: new Map() };
  for (const sig of signatures.values()) for (const p of sig.params.values()) p.default = finalDefault(p);
  for (const [name, sig] of signatures) {
    const s = chosen.get(name)!;
    const result = run(name);
    diagnostics.push(...result.diagnostics);
    for (const [tag, outcomes] of Object.entries(result.stats.byTag)) {
      const t = (out.stats.byTag[tag] ??= {});
      for (const [k, n] of Object.entries(outcomes) as [keyof typeof outcomes, number][]) t[k] = (t[k] ?? 0) + n;
    }
    for (const sp of result.speakers) out.speakers.add(sp);
    for (const c of result.cast) out.cast.add(c);
    for (const [who, map] of result.variants) {
      const merged = out.variants.get(who) ?? new Map<string, string>();
      out.variants.set(who, merged);
      for (const [variant, image] of map) if (!merged.has(variant)) merged.set(variant, image);
    }
    const params = [...sig.params.values()].map((p) => `${p.name}: ${p.type} = ${p.default}`).join(", ");
    const body = result.text.trimEnd().split("\n").filter((l, i, a) => !(l === "" && (i === 0 || i === a.length - 1)));
    out.defines.push({ source: s, lines: [`// [macro name=${name}]（${s.file}:${s.line}）`, `@define ${sig.name}(${params})`, ...body.map((l) => (l === "" ? "" : `  ${l}`)), "@end"] });
  }
  return out;
}

/** マクロ本体内のタグとスクリプトからパラメータ一覧を収集する。 */
function collectParams(s: MacroSource, callKeys: ReadonlySet<string> | undefined, report: Report): Omit<MacroBody, "file"> {
  const params = new Map<string, MacroParam>();
  const names = new Map<string, string>();
  let spread = false;
  const add = (ks: string, def: string | null) => {
    const existing = params.get(ks);
    if (existing) {
      if (def === null) return;
      if (existing.ksDefault === null) existing.ksDefault = def;
      else if (existing.ksDefault !== def) report("warning", "macro-default", `マクロ ${s.name} の引数 ${ks} の既定値が場所によって違います（${existing.ksDefault} を使います）`);
      return;
    }
    const lower = ks.toLowerCase();
    if (!/^[a-z][a-z0-9_]*$/.test(lower) || ["game", "system", "temp"].includes(lower)) {
      report("error", "macro-param-name", `マクロ ${s.name} の引数名 ${ks} は @define の引数名にできません`);
      return;
    }
    if ([...params.values()].some((p) => p.local === lower)) {
      report("error", "macro-param-name", `マクロ ${s.name} の引数名 ${ks} は、大文字と小文字だけが違う引数と重なります`);
      return;
    }
    params.set(ks, { ks, name: lower.replace(/_/g, "-"), local: lower, type: "string", default: '""', ksDefault: def });
    names.set(ks, lower);
  };
  for (let i = s.start + 1; i < s.end; i++) {
    const c = s.ir.commands[i]!;
    if (c.name === "text" || c.name === "label" || c.name === "iscript") continue;
    if (c.pm["*"] !== undefined) spread = true;
    for (const [key, value] of Object.entries(c.pm)) {
      if (value.startsWith("%")) {
        const [name = "", def] = value.slice(1).split("|").map((v) => v.trim());
        if (name !== "") add(name, def ?? null);
      }
      if (key === "exp" || key === "cond" || value.startsWith("&")) for (const m of value.matchAll(/\bmp\.([A-Za-z_$][\w$]*)/g)) add(m[1]!, null);
    }
  }
  if (spread) for (const k of callKeys ?? []) add(k, null);
  return { names, params, spread };
}

/** 生成された @define 本体をパースし、各ローカルパラメータがどのコマンドのどの型のパラメータに渡されているかを調べる。 */
function slotTypes(text: string, sig: MacroSignature, signatures: ReadonlyMap<string, MacroSignature>, registry: ReadonlyMap<string, CommandSpec>) {
  const locals = new Set([...sig.params.values()].map((p) => p.local));
  const slots = new Map<string, { type: MacroParam["type"]; default?: string }>();
  const specs = new Map<string, CommandSpec>(registry);
  for (const other of signatures.values()) specs.set(other.name, signatureSpec(other));
  const visitArgs = (name: string, args: Argument[]) => {
    const spec = specs.get(name);
    if (!spec) return;
    let position = 0;
    for (const a of args) {
      const key = a.key ?? spec.positional[position++];
      if (key === undefined || a.value.kind !== "expr" || a.value.expr.kind !== "name" || !locals.has(a.value.expr.name)) continue;
      const p = spec.params[key];
      if (!p || slots.has(a.value.expr.name)) continue;
      const type = defineType(p.type);
      if (type !== "string") slots.set(a.value.expr.name, p.default !== undefined ? { type, default: p.default } : { type });
    }
  };
  const visitInline = (content: Inline[]) => {
    for (const n of content) {
      if (n.kind === "command") visitArgs(n.name, n.args);
      else if ("children" in n) visitInline(n.children);
    }
  };
  const visit = (body: Statement[]) => {
    for (const st of body) {
      if (st.kind === "command") visitArgs(st.name, st.args);
      if (st.kind === "say" || st.kind === "prose") visitInline(st.content);
      if (st.kind === "if") for (const b of st.branches) visit(b.body);
    }
  };
  visit(parse(text, "macro").body);
  return slots;
}

function defineType(t: ParamType): MacroParam["type"] {
  switch (t.kind) {
    case "duration":
    case "bool":
    case "color":
      return t.kind;
    case "number":
    case "int":
      return "number";
    default:
      return "string";
  }
}

/**
 * 型確定後のパラメータのデフォルト値（.lim 形式）を決定する。
 * `%名前|既定値` の指定値 → 転送先コマンドのデフォルト値 → 型ごとのゼロ値（.ks では省略属性が空文字になる挙動に対応）の優先順で選ぶ。
 */
function finalDefault(p: MacroParam): string {
  if (p.ksDefault !== null) return typedValue(p.type, p.ksDefault);
  if (p.slotDefault !== undefined) return p.slotDefault;
  return { string: '""', number: "0", bool: "false", duration: "0ms", color: "#000000" }[p.type];
}

/** マクロ間の型推論で参照できるよう、MacroSignature を CommandSpec 形式に変換する。 */
export function signatureSpec(sig: MacroSignature): CommandSpec {
  const params: Record<string, CommandSpec["params"][string]> = {};
  for (const p of sig.params.values()) params[p.name] = { type: { kind: p.type === "number" ? "number" : p.type } as ParamType, default: p.default, doc: "" };
  return { name: sig.name, summary: "", positional: [], params, example: "" };
}

/** 指定タグ名が汎用フォールバックではなく専用ルールで直接変換されるタグかどうかを判定する。 */
function directlyConverted(name: string, options: ConvertOptions): boolean {
  const probe = convert(`[${name}]`, "probe.ks", { ...options, macros: new Map() });
  return probe.stats.byTag[name] !== undefined && probe.stats.byTag[name]!.generic === undefined;
}

function bodyKey(s: MacroSource): string {
  return JSON.stringify(s.ir.commands.slice(s.start + 1, s.end).map((c) => [c.name, c.pm, c.val]));
}

/**
 * 単一ファイル内の [macro] を同一ファイル内の @define に変換する（convert を単体呼び出しする場合のヘルパー）。
 * 返却する defines マップのキーは IR 上の [macro] コマンドのインデックス。
 */
export function localMacros(ir: ScenarioIR, file: string, options: ConvertOptions) {
  const sources = findMacros(ir, file);
  if (sources.length === 0) return { macros: new Map<string, MacroSignature>(), defines: new Map<number, string[]>(), diagnostics: [], stats: { byTag: {} } as ConvertStats };
  const keys = new Map<string, Set<string>>();
  collectCallKeys(ir, new Set(sources.map((s) => s.name)), keys);
  const build = buildMacros(sources, options, keys);
  return {
    macros: build.signatures,
    defines: new Map(build.defines.map((d) => [d.source.start, d.lines])),
    diagnostics: build.diagnostics,
    stats: build.stats,
  };
}

/** .ks ソースをコンパイルしてマクロ定義一覧だけを抽出する（テスト用ヘルパー）。 */
export function compileMacros(source: string, file: string): MacroSource[] {
  return findMacros(compile(source, file), file);
}

/**
 * Liminalia では対応しない TyranoScript タグの一覧。
 * manual: true は手動で代替実装しないと演出や進行の意味が欠落するタグ（レポートで手動対応件数に計上）、
 * manual: false はコマンド出力を省略し、移行方法の案内を警告として残すタグ。
 */
export const UNSUPPORTED: Record<string, { reason: string; manual: boolean }> = {
  deffont: { reason: "既定の文字の見た目は、プラグインの本文の見た目（TextTheme）か CSS で決めます", manual: false },
  position: { reason: "メッセージ枠の位置・大きさ・見た目は、liminalia.json の ui.message（縦書きは @vertical）で決めます", manual: false },
  message_config: { reason: "メッセージ枠の文字の組み方は、CSS かプラグインの本文の見た目（TextTheme）で決めます", manual: false },
  glyph: { reason: "クリック待ちの記号は、プラグインの本文の見た目（TextTheme.glyph）で作ります", manual: false },
  glyph_auto: { reason: "オート中の記号は、システム画面で作ります", manual: false },
  glyph_skip: { reason: "スキップ中の記号は、システム画面で作ります", manual: false },
  glink_config: { reason: "選択肢のボタンの並べ方と出方は CSS で決めます", manual: false },
  cursor: { reason: "マウスカーソルの見た目は CSS で決めます", manual: false },
  wt: { reason: "トランジションの終わりは、トランジションの命令の wait=true で待ちます", manual: false },
  wa: { reason: "アニメーションの終わりは、アニメーションの命令の wait=true で待ちます", manual: false },
  wb: { reason: "イベントを待つ仕組みは持ちません", manual: false },
  wait_cancel: { reason: "@wait を外から止める仕組みは持ちません", manual: false },
  trace: { reason: "開発用の出力です。流れは lim trace で見ます", manual: false },
  erasemacro: { reason: "マクロは @define になり、消せません。消したあとに同じ名前のタグを別の意味で使っているなら、呼び出しを直してください", manual: true },
  graph: { reason: "本文の中に画像は置けません。記号は文字（絵文字）で書くか、@image で置いてください", manual: true },
  html: { reason: "JS（<script>・on… の属性・javascript:）や、ほかのタグ・埋め込みを含む HTML は @html にできません。JS を除いて @html で書き直すか、プラグインの命令と描画（@liminalia/sdk・@liminalia/web）で作ってください", manual: true },
  loadjs: { reason: "JS は読み込みません。同じ働きをプラグインの命令と描画（@liminalia/sdk・@liminalia/web）で作ってください", manual: true },
  loadcss: { reason: "CSS はプラグインの描画側（WebPlugin.setup）で読み込んでください", manual: true },
  speak_on: { reason: "本文の読み上げは、遊ぶ人がコンフィグの「テキスト読み上げ」で切り替えます（シナリオからは切り替えません）", manual: false },
  speak_off: { reason: "本文の読み上げは、遊ぶ人がコンフィグの「テキスト読み上げ」で切り替えます（シナリオからは切り替えません）", manual: false },
  tb_replay_image_button: { reason: "回想の鑑賞のボタンはシステム画面で作ります（@replay-unlock で見られるようにしたものを並べる）", manual: true },
  tb_cg_image_button: { reason: "CG の鑑賞のボタンはシステム画面で作ります（@cg-unlock で見られるようにしたものを並べる）", manual: true },
  tb_replay_start: { reason: "回想の始めの片付けは、システム画面が回想を始めるときに行います", manual: false },
};

/** TyranoScript 組み込みタグ名の一覧（これらと同名のマクロは TyranoScript 本体でも無視されるため @define を生成しない）。 */
const TYRANO_TAGS: ReadonlySet<string> = new Set(
  (
    "anim autoconfig autoload autosave autostart autostop awakegame backlay bg bg2 bgcamera bgmopt bgmovie body breakgame button call camera " +
    "cancelskip changevol chara_config chara_delete chara_face chara_hide chara_hide_all chara_layer chara_layer_mod chara_mod chara_move chara_new " +
    "chara_part chara_part_reset chara_ptext chara_show checkpoint clear_checkpoint clearfix clearstack clearsysvar clearvar clickable close " +
    "closeconfirm_off closeconfirm_on cm commit configdelay ct current cursor deffont delay dialog dialog_config edit else elsif emb endhtml endif " +
    "endignore endkeyframe endlink endmacro endmark endnolog endnowait endscript er erasemacro eval fadeinbgm fadeinse fadeoutbgm fadeoutse filter " +
    "font frame free free_filter free_layermode freeimage freelayer fuki_chara fuki_start fuki_stop glink glink_config glyph glyph_auto glyph_skip " +
    "graph hidemenubutton hidemessage html if ignore image iscript jump kanim keyframe l label layermode layermode_movie layopt link loadcss loadjs " +
    "locate macro mark mask mask_off message_config mode_effect movie mtext nolog nowait p pausebgm pausese playbgm playse plugin popopo position " +
    "preload ptext pushlog quake quake2 r reset_camera resetdelay resetfont resumebgm resumese return rollback ruby s save_img savesnap screen_full " +
    "seopt showload showlog showmenu showmenubutton showsave skipstart skipstop sleepgame speak_off speak_on start_keyconfig stop_bgcamera " +
    "stop_bgmovie stop_kanim stop_keyconfig stop_xanim stopanim stopbgm stopse sysview text title trace trans unload vibrate vibrate_stop voconfig " +
    "vostart vostop wa wait wait_bgmovie wait_camera wait_cancel wait_preload wb wbgm web wse wt xanim xchgbgm"
  ).split(" "),
);
