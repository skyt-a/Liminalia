import { withCastImageVersion } from "@liminalia/editor/image-revisions";
import { autocompletion, insertCompletionText, pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { EditorState, Extension } from "@codemirror/state";
import type { StageState } from "@liminalia/runtime";
import { hoverTooltip, type Tooltip } from "@codemirror/view";
import type { JSX } from "@solidjs/web";
import { appearanceKey, AUTO_POSITION, CHOICE_OPTION, commandExample, CORE_COMMANDS, createRegistry, defineSpec, GUARD_PARAM, markShownCast, normalizeBooleanArgs, parse, parseArgs, positionNames, resolveVariant, variantLayers, variantPreview, TEXT_VARIANTS, type CastEntry, type CommandSpec, type ParamSpec, type ParamType, type Statement } from "@liminalia/lang";
import { commandSiteAt } from "@liminalia/lang/line-syntax";
import { assetCandidates, isImage } from "../model/assets.ts";
import { classifyLines, type LineInfo } from "../model/lines.ts";
import { S, specDoc, specSummary, studioLanguage } from "../strings.ts";
import { analysisField, ctxOf, nearestState, stageAt, sweepField, type Analysis, type ScriptContext } from "./context.ts";
import { replaySpriteLine } from "../model/shown-replay.ts";
import { allowHoverAt, hideOtherLineOnInput } from "./hover-visibility.ts";
import { dialogueCompletionLifecycle, dialogueCompletionState, recentDialogueCompletion } from "./dialogue-completion.ts";
import { matchSpeaker, rankSpeakers } from "../model/speaker-ranking.ts";
import { castNear } from "../model/cast-ranking.ts";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * シナリオエディタの入力補完とホバードキュメント表示。
 * 行頭の話者名、`@` コマンド名、引数名（`key=`）、引数型別の値（列挙値・真偽値・キャスト・表情差分・立ち絵セット・立ち位置・ジャンプ先・
 * 素材パス・サジェスト候補付き文字列）、本文中のインライン記法、選択肢のジャンプ先と後続オプション（`if=`・見た目）を補完する。
 * 素材候補は現在のファイル内で使用中のパスを優先表示し、画像素材はサムネイルを添える。各コマンド・引数の説明は `CommandSpec` から生成する。
 */

/**
 * ファイル内のマクロ定義関連行（`@define` 直上の `//` コメント、`@define`〜`@end` ブロック、`@use` 行）のみを抽出した文字列を返す。
 * キー入力ごとにファイル全体を再パースせず、この抽出文字列が変化したときだけ `@liminalia/lang` でマクロ仕様を再解析する。
 */
export function macroSource(lines: readonly string[], table: readonly LineInfo[]): string {
  const parts: string[] = [];
  for (let i = 0; i < table.length; i++) {
    const info = table[i]!;
    if (info.kind !== "flow" || info.inDefine || (info.name !== "define" && info.name !== "use")) continue;
    if (info.name === "use") {
      parts.push(lines[i]!);
      continue;
    }
    let from = i;
    while (from > 0 && table[from - 1]!.kind === "comment" && !table[from - 1]!.inDefine) from--;
    let to = i;
    while (to + 1 < table.length && table[to + 1]!.inDefine) to++;
    parts.push(lines.slice(from, to + 1).join("\n"));
    i = to;
  }
  return parts.join("\n\n");
}

/** 直近に解析した `macroSource` に対応する自ファイル内マクロ仕様と `@use` 参照先リストのキャッシュ。 */
let macroRead: { source: string; file: string; specs: Map<string, CommandSpec>; uses: string[]; from: Pick<ScriptContext, "specs" | "macros"> } | null = null;
/** 同一 `Analysis` インスタンスに対する統合 `macroSpecs` の計算キャッシュ（描画中に行単位で重複計算するのを防ぐ）。 */
const macroSpecsCache = new WeakMap<Analysis, { file: string; specs: ScriptContext["specs"]; macros: ScriptContext["macros"]; files: ScriptContext["files"]; result: Map<string, CommandSpec> }>();

/**
 * `@define` マクロを通常コマンドと同様に補完・検証するための仕様マップを構築する。
 * 自ファイル内の未保存 `@define` と、`@use` 先ファイルのマクロ（`/project` 経由）を統合し、`defineSpec` で引数型（`asset`・`cast`・`enum` 等）と
 * 直上コメントの要約を抽出する。同名マクロはランタイムと同じく「自ファイル定義 → `@use` 順」で優先する。
 */
export function macroSpecs(state: EditorState): Map<string, CommandSpec> {
  const ctx = ctxOf(state);
  const analysis = state.field(analysisField);
  const cached = macroSpecsCache.get(analysis);
  if (cached && cached.file === ctx.file && cached.specs === ctx.specs && cached.macros === ctx.macros && cached.files === ctx.files) {
    return cached.result;
  }
  const { lines, table } = analysis;
  const source = macroSource(lines, table);
  if (macroRead?.source !== source || macroRead.file !== ctx.file || macroRead.from.specs !== ctx.specs || macroRead.from.macros !== ctx.macros) {
    const specs = new Map<string, CommandSpec>();
    const uses: string[] = [];
    const defines = new Map<string, Extract<Statement, { kind: "define" }>>();
    if (source !== "") {
      for (const s of parse(source, ctx.file, { speakers: ctx.speakers }).body) {
        if (s.kind === "use") uses.push(s.file);
        if (s.kind !== "define" || s.name === "" || specs.has(s.name)) continue;
        const spec = defineSpec(s)!;
        specs.set(s.name, spec.summary ? spec : { ...spec, summary: S.completion.macro });
        defines.set(s.name, s);
      }
    }
    // キャスト型引数が「現在表示中のキャラクター」を対象とするかを推論する（他ファイルのマクロは開発サーバー側の判定結果を利用）
    const project = new Map((ctx.macros ?? []).map((m) => [m.name, m] as const));
    markShownCast(defines, specs, (name) => project.get(name) ?? ctx.specs.get(name));
    macroRead = { source, file: ctx.file, specs, uses, from: ctx };
  }
  let result: Map<string, CommandSpec>;
  if (macroRead.uses.length === 0 || !ctx.macros) {
    result = macroRead.specs;
  } else {
    const out = new Map(macroRead.specs);
    const project = new Map(ctx.macros.map((m) => [m.name, m] as const));
    for (const file of macroRead.uses) {
      for (const d of ctx.files.find((f) => f.file === file)?.defines ?? []) {
        const spec = project.get(d.name);
        if (spec && !out.has(d.name)) out.set(d.name, spec.summary ? spec : { ...spec, summary: S.completion.macro });
      }
    }
    result = out;
  }
  macroSpecsCache.set(analysis, { file: ctx.file, specs: ctx.specs, macros: ctx.macros, files: ctx.files, result });
  return result;
}

export function specFor(state: EditorState, name: string): CommandSpec | undefined {
  return macroSpecs(state).get(name) ?? ctxOf(state).specs.get(name);
}

function allSpecs(state: EditorState): CommandSpec[] {
  const macros = macroSpecs(state);
  return [...[...ctxOf(state).specs.values()].filter((s) => !macros.has(s.name)), ...macros.values()];
}

/** 現在のファイル内で該当コマンド・引数にすでに指定されている値一覧を収集する（素材候補の優先表示用）。 */
function usedValues(state: EditorState, command: string, param: string, spec: CommandSpec): string[] {
  const { lines, table } = state.field(analysisField);
  const out = new Set<string>();
  table.forEach((info, i) => {
    if (info.kind !== "command" || info.name !== command) return;
    const rest = lines[i]!.trim().slice(command.length + 1);
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, parseArgs(rest, 1).args)) {
      const name = a.key ?? spec.positional[position++];
      if (name === param && a.value.kind === "string") out.add(a.value.value);
    }
  });
  return [...out].sort();
}

const typeName = (t: ParamType) => S.types[t.kind] ?? t.kind;

/** 型・必須・既定値ラベルの区切り文字（英語 UI ではカンマ、日本語 UI では読点）。 */
const sep = () => (studioLanguage() === "en" ? ", " : "、");

function paramInfo(name: string, p: ParamSpec): string {
  const bits = [`${name}: ${typeName(p.type)}`];
  if (p.required) bits.push(S.hover.required);
  if (p.default !== undefined) bits.push(p.projectDefault ? S.hover.projectDefaultValue(p.default) : S.hover.defaultValue(p.default));
  return `${bits.join(sep())}\n${specDoc(p)}`;
}

/** 補完詳細パネルおよびホバーツールチップの DOM ラッパー（CodeMirror がクローズ時に `destroy()` を呼ぶ）。 */
type InfoView = { dom: HTMLElement; destroy(): void };

function infoView(make: () => JSX.Element): InfoView {
  const dom = widgetDom(make);
  return { dom, destroy: () => disposeWidgetDom(dom) };
}

/** コマンド仕様（名前・要約・引数一覧・使用例）の説明 DOM を生成する（リアクティブ購読を作らない静的 DOM）。 */
function specInfo(spec: CommandSpec): () => InfoView {
  return () => {
    const title = `@${spec.name}`;
    const summary = specSummary(spec);
    const names = Object.keys(spec.params);
    const example = spec.example ? `${S.hover.example}: ${commandExample(spec, studioLanguage() === "en")}` : null;
    return infoView(() => {
      const rows = names.flatMap((n) => {
        const p = spec.params[n]!;
        const term = `${spec.positional.includes(n) ? "" : `${n}=`}${spec.positional.includes(n) ? `‹${n}›` : ""}`;
        const desc = `${typeName(p.type)}${p.required ? `${sep()}${S.hover.required}` : ""}${p.default !== undefined ? `${sep()}${p.projectDefault ? S.hover.projectDefaultValue(p.default) : S.hover.defaultValue(p.default)}` : ""} — ${specDoc(p)}`;
        return [<dt>{term}</dt>, <dd>{desc}</dd>];
      });
      // 余分なコメントノードや空テキストノードが混入しないよう、子要素配列を単一式で組み立てる
      const parts = [<div class="lim-doc-title">{title}</div>, <div>{summary}</div>, ...(rows.length > 0 ? [<dl>{rows}</dl>] : []), ...(example === null ? [] : [<code>{example}</code>])];
      return <div class="lim-doc">{parts}</div>;
    });
  };
}

/** 画像素材（立ち絵差分・背景など）のサムネイル付きプレビュー要素を生成する。 */
function thumbInfo(ctx: ScriptContext, folder: string, image: string): () => InfoView {
  return () => {
    return infoView(() => <img class="lim-thumb" src={ctx.assetUrl(folder, image)} alt="" />);
  };
}

/** 顔アイコン付きの補完候補（キャラクターおよび表情差分候補の先頭に丸アイコンを表示）。 */
type FaceCompletion = Completion & { face?: { who: string; appearance: string; variant: string } };

/** 補完リスト先頭にキャラクターの顔アイコンを描画するレンダラ設定。 */
const faceOption = {
  position: 20,
  render(completion: Completion, state: EditorState): Node | null {
    const face = (completion as FaceCompletion).face;
    const draw = ctxOf(state).face;
    return face && draw ? draw(face.who, face.appearance, face.variant) : null;
  },
};

/** コマンド行内における現在のカーソル位置の引数解析コンテキスト。 */
interface ArgPlace {
  spec: CommandSpec;
  /** すでに記述されている引数マップ（引数名 → リテラル文字列値）。 */
  given: Map<string, string>;
  /** 現在入力中のトークンの開始オフセット。 */
  from: number;
  /** 現在入力中のトークン文字列（`key=` を含む）。 */
  word: string;
  /** 次に割り当てられる位置引数のパラメータ名。 */
  nextPositional: string | undefined;
}

function argPlace(state: EditorState, spec: CommandSpec, argsStart: number, pos: number): ArgPlace {
  const text = state.sliceDoc(argsStart, pos);
  const lastSpace = Math.max(text.lastIndexOf(" "), -1);
  const word = text.slice(lastSpace + 1);
  const done = text.slice(0, lastSpace + 1);
  const given = new Map<string, string>();
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, parseArgs(done, 1).args)) {
    const name = a.key ?? spec.positional[position++];
    if (name !== undefined) given.set(name, a.value.kind === "string" ? a.value.value : "");
  }
  return { spec, given, from: argsStart + lastSpace + 1, word, nextPositional: spec.positional[position] };
}

/**
 * キャスト型引数を持つ組み込み・標準コマンドのうち、「現在表示中のキャラクター」を優先上位に出さない引数（`コマンド.引数`）とその理由。
 * 表示中キャラクターに対する操作引数は型定義側に `shown` を付与する。キャスト型引数はそのいずれかに必ず分類する（`test/shown-before.test.ts` で検証）。
 */
export const CAST_NOT_SHOWN_PARAMS: Readonly<Record<string, string>> = {
  "chara.who": "これから出す人物を書く（表示中の人物の差し替えにも使うが、出していない人物が主）",
  "face.who": "立ち絵を出していない人物の顔ウィンドウに使う",
};

/** コンテキスト未設定時のフォールバックおよび立ち絵コマンド増分再生に使うコアコマンドレジストリ。 */
const BUILTIN_SPECS = createRegistry(CORE_COMMANDS);

/**
 * 指定行の直前時点でステージ上に表示されているキャラクター ID 一覧を返す（到達範囲外や未取得範囲では `null`）。
 * ファイル先頭に先行状態がない場合は、前ファイルから引き継いだベースステージ状態を基準にする。
 * `sweep` 取得後に編集された行（`SweepInfo.edited`）が上方にある場合は、最上位の編集行より前の確定状態を起点にして対象行まで増分リプレイする:
 * 編集行はテキスト構文から立ち絵変化（`@chara`・`@chara-hide`・`@chara-hide-all`・`@scene-change`）を適用し、
 * 未編集行は `sweep` の隣接状態間の立ち絵差分を適用する（未通過分岐やマクロ・プラグインコマンドの効果を誤ってテキスト解釈しないため）。
 */
export function shownBefore(state: EditorState, line: number): string[] | null {
  const info = state.field(sweepField, false);
  if (!info) return null;
  const edited = [...(info.edited ?? [])].filter((l) => l < line);
  const first = edited.length > 0 ? Math.min(...edited) : line;
  let start = first > 1 ? nearestState(state, first - 1) : null;
  let from: number;
  let prev: StageState | null;
  if (start) {
    from = start.line + 1;
    prev = start.state.stage;
  } else if (info.window.from <= 1 && line <= info.window.to && info.sweep.base.stage) {
    // 取得済みウィンドウがファイル先頭から始まっている場合は、ファイル突入時のベースステージ状態を初期値にする
    from = 1;
    prev = info.sweep.base.stage;
  } else {
    // 取得済みウィンドウより上方で編集があった場合（起点不明）は、直近の確定状態からフォールバックする
    start = edited.length > 0 && line > 1 ? nearestState(state, line - 1) : null;
    if (!start) return null;
    from = start.line + 1;
    prev = start.state.stage;
  }
  let shown = Object.keys(prev.sprites);
  const analysis = state.field(analysisField, false);
  const lines = analysis?.lines ?? state.doc.toString().split("\n");
  const table = analysis?.table ?? classifyLines(lines, []);
  const specOf = (name: string) => (analysis ? specFor(state, name) : undefined) ?? BUILTIN_SPECS.get(name);
  /** `sweep` の隣接する2状態間で発生した立ち絵の追加・退場差分だけを現在セットへ適用する。 */
  const delta = (from: StageState, to: StageState) => {
    const before = new Set(Object.keys(from.sprites));
    shown = [...shown.filter((who) => !before.has(who) || who in to.sprites), ...Object.keys(to.sprites).filter((who) => !before.has(who) && !shown.includes(who))];
  };
  for (let l = from; l < line; l++) {
    const now = stageAt(info, l);
    if (info.edited?.has(l)) {
      const row = table[l - 1];
      const command = row?.kind === "command" && row.name !== null && !row.inDefine ? row.name : null;
      const replayed = command !== null ? replaySpriteLine(shown, lines[l - 1] ?? "", specOf(command)) : null;
      if (replayed) shown = replayed;
      // テキスト構文から直接解釈できないコマンド行（マクロ・プラグインコマンド・if= 付きなど）は編集前の状態差分を維持する（引数追記のみのケースが多いため）。
      // コマンド行でなくなった場合は適用しない
      else if (command !== null && now) delta(prev, now);
      // 編集行自体の古いスナップショットを基準位置に進め、次の未編集区間との差分計算に使う
      if (now) prev = now;
    } else if (now) {
      delta(prev, now);
      prev = now;
    }
  }
  return shown;
}

/**
 * キャスト型引数（`spec` の `param`）の補完候補を生成する。カーソル行の近傍に登場するキャラクター（`castNear`）を近い順に上位配置し、
 * さらに `shown` 属性を持つ引数（退場・移動・揺れなど表示中キャラへの操作）では現在ステージに表示中のキャラクターを最上位に並べる
 * （分岐や執筆途中で表示状態が変わる場合もあるため非表示キャラクターも下位候補に残す）。優先順は `boost` 値で制御する。
 */
export function castOptions(state: EditorState, spec: CommandSpec, param: string, line: number): Completion[] {
  const ctx = ctxOf(state);
  const { lines, table } = state.field(analysisField);
  const near = castNear(ctx.cast, lines, table, line, (name) => specFor(state, name));
  const type = spec.params[param]?.type;
  const shownNow = type?.kind === "cast" && type.shown ? (shownBefore(state, line) ?? []).filter((who) => who in ctx.cast) : [];
  const shown = [...near.filter((v) => shownNow.includes(v)), ...shownNow.filter((v) => !near.includes(v))];
  const top = [...shown, ...near.filter((v) => !shown.includes(v))];
  const option = (v: string, i: number): FaceCompletion => {
    const onStage = shown.includes(v);
    return { label: v, type: "variable", detail: onStage ? S.completion.shown : S.completion.cast, face: { who: v, appearance: "", variant: "" }, ...(i < top.length ? { boost: 2 * (top.length - i) / top.length } : {}) };
  };
  return [...top, ...Object.keys(ctx.cast).filter((v) => !top.includes(v))].map(option);
}

function valueOptions(state: EditorState, spec: CommandSpec, param: string, given: Map<string, string>, line: number): Completion[] {
  const ctx = ctxOf(state);
  const p = spec.params[param];
  if (!p) return [];
  const t = p.type;
  const whoName = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "cast");
  const entry: CastEntry | undefined = whoName ? ctx.cast[given.get(whoName) ?? ""] : undefined;
  const appearanceName = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "appearance");
  const appearance = entry ? appearanceKey(entry, appearanceName ? given.get(appearanceName) : undefined) : "";
  switch (t.kind) {
    case "enum":
      return t.values.map((v) => ({ label: v, type: "enum", detail: S.completion.value }));
    case "string":
      // サジェスト候補付きの自由文字列引数（色調やイージング名など）は、定義候補とファイル内既出値を統合して提示する（任意の値も記述可能）
      return t.suggest ? [...new Set([...t.suggest, ...usedValues(state, spec.name, param, spec)])].map((v) => ({ label: v, type: "constant", detail: S.completion.value })) : [];
    case "bool":
      return ["true", "false"].map((v) => ({ label: v, type: "keyword" }));
    case "cast":
      return castOptions(state, spec, param, line);
    case "appearance":
      return entry ? Object.entries(entry.appearances).map(([k, a]) => ({ label: k, type: "class", detail: a.label ?? S.completion.appearance })) : [];
    case "variant":
      return entry
        ? Object.entries(entry.appearances[appearance]?.variants ?? {}).map(([k, v]): FaceCompletion => ({ label: k, type: "class", detail: S.completion.variant, info: thumbInfo(ctx, "characters", v.image), face: { who: given.get(whoName!) ?? "", appearance, variant: k } }))
        : [];
    case "position": {
      const variantName = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "variant");
      const variant = entry && variantName ? entry.appearances[appearance]?.variants[given.get(variantName) ?? ""] : undefined;
      const names = variant ? positionNames(variant) : ["left", "center", "right"];
      return [...names, AUTO_POSITION].map((v) => ({ label: v, type: "constant", detail: S.positions[v] ?? S.completion.position }));
    }
    case "target":
      return targetOptions(state);
    case "asset": {
      // folder= 引数が明示されているコマンドではその指定フォルダから素材候補を引く（lim build と同じ解決順）
      const folder = given.get("folder") || t.folder;
      return assetCandidates(ctx.assets, folder, usedValues(state, spec.name, param, spec)).map((c) => ({
        label: c.path,
        type: "text",
        detail: c.used ? (c.exists ? S.completion.used : S.completion.missing) : S.completion.asset(folder),
        ...(c.used ? { boost: 2 } : {}),
        ...(c.exists && isImage(c.path) ? { info: thumbInfo(ctx, folder, c.path) } : {}),
      }));
    }
    default:
      return [];
  }
}

/** コマンド引数部のキー名（`key=`）および引数値を補完する（引用符 `"…"` や括弧 `(…)` の内部を入力中はキー補完を出さない）。 */
function argCompletion(state: EditorState, spec: CommandSpec, argsStart: number, pos: number): CompletionResult | null {
  if (insideValue(state.sliceDoc(argsStart, pos))) return null;
  const place = argPlace(state, spec, argsStart, pos);
  const eq = /^([a-z][a-z0-9-]*)=(.*)$/.exec(place.word);
  if (eq) {
    const options = valueOptions(state, spec, eq[1]!, place.given, state.doc.lineAt(pos).number);
    return options.length > 0 ? { from: place.from + eq[1]!.length + 1, options, validFor: /^[^\s]*$/ } : null;
  }
  const options: Completion[] = [];
  if (place.nextPositional) options.push(...valueOptions(state, spec, place.nextPositional, place.given, state.doc.lineAt(pos).number).map((o) => ({ ...o, boost: 1 + (o.boost ?? 0) })));
  for (const [name, p] of Object.entries(spec.params)) {
    if (spec.positional.includes(name) || place.given.has(name)) continue;
    if (p.type.kind === "bool") options.push({ label: name, type: "property", detail: "true", info: paramInfo(name, p) });
    options.push({ label: `${name}=`, type: "property", detail: typeName(p.type), info: paramInfo(name, p) });
  }
  // 全コマンド行に共通で記述可能な条件引数 if=(式) を候補に追加する（式が false ならその行をスキップ。選択肢行の if= は仕様側で定義済み）
  if (!("if" in spec.params) && !place.given.has("if")) options.push({ label: "if=", apply: "if=()", type: "property", detail: typeName(GUARD_PARAM.type), info: paramInfo("if", GUARD_PARAM), boost: -1 });
  if (options.length === 0) return null;
  return { from: place.from, options, validFor: /^[^\s=]*$/ };
}

/** 引数文字列の末尾が未閉鎖の `"…"` または `(…)` の内部にあるか判定する（式中の空白直後で別引数名を補完しないため）。 */
function insideValue(text: string): boolean {
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "(") depth++;
    else if (!quoted && c === ")") depth--;
  }
  return quoted || depth > 0;
}

function targetOptions(state: EditorState): Completion[] {
  const ctx = ctxOf(state);
  const { table } = state.field(analysisField);
  const out: Completion[] = [];
  for (const info of table) if (info.kind === "label" && info.name) out.push({ label: `#${info.name}`, type: "namespace", detail: S.completion.label });
  for (const f of ctx.files) {
    if (f.file === ctx.file) continue;
    out.push({ label: f.file, type: "namespace", detail: S.completion.file });
    for (const l of f.labels) out.push({ label: `${f.file}#${l.name}`, type: "namespace", detail: S.completion.label });
  }
  return out;
}

/** シナリオエディタの標準オートコンプリートソース。 */
export function complete(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context;
  const recent = recentDialogueCompletion(context);
  if (recent) return recent;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const ctx = ctxOf(state);
  const info = state.field(analysisField).table[line.number - 1];

  // 選択肢行のジャンプ先（`-> ` 直後）および後続オプション（条件 `if=`・スタイル指定）の補完
  const arrow = /^\s*- .* -> (\S*)$/.exec(before);
  if (arrow) return { from: pos - arrow[1]!.length, options: targetOptions(state), validFor: /^[\w#./-]*$/ };
  const optionArgs = info?.kind === "option" ? /^\s*- .* -> \S+ /.exec(before) : null;
  if (optionArgs) return argCompletion(state, CHOICE_OPTION, line.from + optionArgs[0].length, pos);

  // 行頭の `@` コマンド名（およびマクロ名）の補完
  const cmdName = /^(\s*)@([a-z0-9-]*)$/.exec(before);
  if (cmdName) {
    return {
      from: pos - cmdName[2]!.length,
      options: allSpecs(state).map((s) => ({ label: s.name, type: "function", detail: specSummary(s), info: specInfo(s) })),
      validFor: /^[a-z0-9-]*$/,
    };
  }
  // `@jump` / `@call` のジャンプ先ラベル・ファイル名の補完
  const jump = /^\s*@(?:jump|call) (\S*)$/.exec(before);
  if (jump) return { from: pos - jump[1]!.length, options: targetOptions(state), validFor: /^[\w#./-]*$/ };

  // コマンド引数部の補完（通常の `@` コマンド行および本文中の `{@…}` インラインコマンド）
  const lineCmd = /^(\s*)@([a-z][a-z0-9-]*) /.exec(before);
  const inlineCmd = /\{@([a-z][a-z0-9-]*) ([^}]*)$/.exec(before);
  const m = lineCmd ? { name: lineCmd[2]!, start: line.from + lineCmd[0].length } : inlineCmd ? { name: inlineCmd[1]!, start: pos - inlineCmd[2]!.length } : null;
  if (m && !["if", "elif", "while", "for", "set", "let", "define", "function", "use", "jump", "call", "return", "content"].includes(m.name)) {
    const spec = specFor(state, m.name);
    if (!spec) return null;
    return argCompletion(state, spec, m.start, pos);
  }

  // 台詞・地の文内の `{…}` インライン記法の補完
  const brace = /\{([a-z=@]*)$/.exec(before);
  if (brace && info && (info.kind === "say" || info.kind === "prose")) {
    // 行頭の話者名直後の `{` であれば、その行限りの表示名指定 `{name …}` も候補に含める
    const afterSpeaker = ctx.speakers.some((s) => before.trimStart() === `${s}{${brace[1]}`);
    const inline: Completion[] = [
      ...(afterSpeaker ? [{ label: "{name", apply: "{name ", type: "keyword", detail: S.inlineSyntax.name }] : []),
      ...(["click", "noclick", "br"] as const).map((name): Completion => ({
        label: `{${name}}`, type: "keyword", detail: S.inlineSyntax[name],
        apply: (view, completion, from, to) => {
          // 自動補完された閉じ波括弧 `}` が直後にすでにある場合は重複挿入しない
          const end = view.state.sliceDoc(to, to + 1) === "}" ? to + 1 : to;
          view.dispatch({ ...insertCompletionText(view.state, `{${name}}`, from, end), annotations: pickedCompletion.of(completion) });
        },
      })),
      { label: "{r", apply: "{r ", type: "keyword", detail: S.inlineSyntax.r },
      { label: "{=", apply: "{= ", type: "keyword", detail: S.inlineSyntax["="] },
      { label: "{@", apply: "{@", type: "keyword", detail: S.inlineSyntax["@"] },
      { label: "{speed", apply: "{speed ", type: "keyword", detail: S.inlineSyntax.speed },
      { label: "{b", apply: "{b ", type: "keyword", detail: S.inlineSyntax.b },
      { label: "{i", apply: "{i ", type: "keyword", detail: S.inlineSyntax.i },
      { label: "{c", apply: "{c #", type: "keyword", detail: S.inlineSyntax.c },
      { label: "{size", apply: "{size ", type: "keyword", detail: S.inlineSyntax.size },
      { label: "{mark", apply: "{mark #", type: "keyword", detail: S.inlineSyntax.mark },
      { label: "{dot", apply: "{dot ", type: "keyword", detail: S.inlineSyntax.dot },
      { label: "{img", apply: "{img ", type: "keyword", detail: S.inlineSyntax.img },
      { label: "{fx", apply: "{fx ", type: "keyword", detail: S.inlineSyntax.fx },
      ...TEXT_VARIANTS.map((v) => ({ label: `{${v}`, apply: `{${v} `, type: "keyword", detail: S.inlineSyntax[v] })),
    ];
    // `{@` の直後はインライン実行可能なコマンド名を補完する
    if (brace[1]!.startsWith("@")) {
      return { from: pos - brace[1]!.length + 1, options: allSpecs(state).map((s) => ({ label: s.name, type: "function", detail: specSummary(s), info: specInfo(s) })), validFor: /^[a-z0-9-]*$/ };
    }
    return { from: pos - brace[1]!.length - 1, options: inline, validFor: /^\{[a-z=@]*$/ };
  }

  // 行頭の話者名補完。確定時は台詞の開始記号まで挿入する（原文言語が英語なら `Yui "`、それ以外は `ユイ「`）
  const opener = /^en(?:-|$)/i.test(ctx.language ?? "") ? ' "' : "「";
  const speakers = () => rankSpeakers(ctx.speakers, state.field(analysisField).table, line.number, ctx.files, ctx.file);
  const head = /^([^\s@#/{\\「『（("“-][^\s「『（("“]*)$/.exec(before);
  if (head && (!info || info.kind === "prose" || info.kind === "blank")) {
    const query = head[1]!;
    return {
      from: line.from,
      filter: false,
      options: speakers().filter((s) => matchSpeaker(s, query) !== null).map((s) => ({ label: s, apply: `${s}${opener}`, type: "text", detail: S.completion.speaker })),
      getMatch: (option) => matchSpeaker(option.label, query) ?? [],
    };
  }
  if (context.explicit && /^\s*$/.test(before)) {
    return { from: pos, filter: false, options: speakers().map((s) => ({ label: s, apply: `${s}${opener}`, type: "text", detail: S.completion.speaker })) };
  }
  return null;
}

/** コマンド名および各引数（省略記法の真偽値を含む）のホバー時に仕様ドキュメントを表示する。 */
/** AI / プラグインの文脈サジェストで補完リスト最上部に追加する最大素材件数。 */
export const SUGGEST_MAX = 5;

/** カーソルが通常のコマンド行の素材パス引数値の位置にあるか判定し、コマンド・引数・対象フォルダと開始位置を返す（インライン `{@…}` は対象外）。 */
function assetPlace(state: EditorState, pos: number): { command: string; param: string; folder: string; from: number } | null {
  const line = state.doc.lineAt(pos);
  const lineCmd = /^(\s*)@([a-z][a-z0-9-]*) /.exec(line.text.slice(0, pos - line.from));
  const spec = lineCmd ? specFor(state, lineCmd[2]!) : undefined;
  if (!lineCmd || !spec) return null;
  const argsStart = line.from + lineCmd[0].length;
  if (insideValue(state.sliceDoc(argsStart, pos))) return null;
  const place = argPlace(state, spec, argsStart, pos);
  const eq = /^([a-z][a-z0-9-]*)=/.exec(place.word);
  const param = eq ? eq[1]! : place.nextPositional;
  const type = param ? spec.params[param]?.type : undefined;
  if (!param || type?.kind !== "asset") return null;
  return { command: spec.name, param, folder: place.given.get("folder") || type.folder, from: eq ? place.from + eq[0].length : place.from };
}

/** 指定行の前後にある台詞・地の文テキストを収集する（前方 `before` 行・後方 `after` 行。文脈に応じた素材サジェスト用）。 */
export function nearText(state: EditorState, lineNo: number, before = 3, after = 2): { before: string[]; after: string[] } {
  const { table } = state.field(analysisField);
  const text = (n: number): string | null => {
    const kind = table[n - 1]?.kind;
    const t = kind === "say" || kind === "prose" ? state.doc.line(n).text.trim() : "";
    return t === "" ? null : t;
  };
  const out = { before: [] as string[], after: [] as string[] };
  for (let n = lineNo - 1; n >= 1 && out.before.length < before; n--) {
    const t = text(n);
    if (t !== null) out.before.unshift(t);
  }
  for (let n = lineNo + 1; n <= state.doc.lines && out.after.length < after; n++) {
    const t = text(n);
    if (t !== null) out.after.push(t);
  }
  return out;
}

/**
 * 執筆中の前後の文脈に合う素材候補（プラグインの `suggestAssets`）を補完リスト最上部に非同期追加する。
 * 標準補完ソース（`complete`）とは分離し、応答が遅くても通常候補の表示をブロックしない。非対応・非素材位置・候補0件時は何もしない。
 */
export function suggest(context: CompletionContext): Promise<CompletionResult | null> | null {
  const { state, pos } = context;
  const ctx = ctxOf(state);
  const place = ctx.suggestAssets ? assetPlace(state, pos) : null;
  if (!place) return null;
  const candidates = ctx.assets[place.folder] ?? [];
  if (candidates.length === 0) return null;
  const abort = new AbortController();
  context.addEventListener("abort", () => abort.abort());
  const line = state.doc.lineAt(pos).number;
  const asked = ctx.suggestAssets!({ file: ctx.file, line, command: place.command, param: place.param, folder: place.folder, candidates, ...nearText(state, line), signal: abort.signal });
  if (!asked) return null;
  const have = new Set(candidates);
  return asked.then(
    (found): CompletionResult | null => {
      const paths = [...new Set(found.map((f) => f.path))].filter((p) => have.has(p)).slice(0, SUGGEST_MAX);
      if (paths.length === 0) return null;
      return {
        from: place.from,
        // boost 上限値（99）から順に下げて付与し、提案スコア順のまま通常候補より上部に並べる
        options: paths.map((path, i) => ({ label: path, type: "text", detail: S.completion.suggested, boost: 99 - i, ...(isImage(path) ? { info: thumbInfo(ctx, place.folder, path) } : {}) })),
        validFor: /^[^\s]*$/,
      };
    },
    () => null,
  );
}

/**
 * 表情差分引数のホバーツールチップに表示する立ち絵プレビュー画像 URL 配列を返す（立ち絵セット省略時は標準セットを使用）。
 * パーツ合成立ち絵は下層から順に全レイヤー URL を返し、単一画像立ち絵は1要素配列、未解決時は `null`（テキスト説明のみ表示）を返す。
 */
export function spritePreviewUrls(state: EditorState, spec: CommandSpec, given: ReadonlyMap<string, string>): string[] | null {
  const ctx = ctxOf(state);
  const names = Object.keys(spec.params);
  const whoName = names.find((n) => spec.params[n]!.type.kind === "cast");
  const variantName = names.find((n) => spec.params[n]!.type.kind === "variant");
  const appearanceName = names.find((n) => spec.params[n]!.type.kind === "appearance");
  const entry = whoName ? ctx.cast[given.get(whoName) ?? ""] : undefined;
  const variant = variantName ? given.get(variantName) : undefined;
  if (!entry || !variant) return null;
  const found = resolveVariant(entry, appearanceName ? (given.get(appearanceName) ?? "") : "", variant);
  if (!found.variant) return null;
  const set = entry.appearances[found.appearance];
  const layers = variantLayers(set, found.variant);
  if (layers && layers.length > 0) return layers.map((path) => ctx.assetUrl("characters", path));
  const image = variantPreview(set, found.variant);
  // 画像差し替え後も古いキャッシュが表示されないよう cacheKey バージョンを付与する
  return image ? [withCastImageVersion(ctx.assetUrl("characters", image), found.variant.cacheKey)] : null;
}

const hover = hoverTooltip((view, pos): Tooltip | null => {
  if (!allowHoverAt(view.state, pos)) return null;
  const line = view.state.doc.lineAt(pos);
  const text = line.text;
  const offset = pos - line.from;
  const site = commandSiteAt(text, offset, "root");
  if (!site) return null;
  const spec = specFor(view.state, site.name);
  if (!spec) return null;
  if (offset >= site.at && offset <= site.nameEnd) {
    return { pos: line.from + site.at, end: line.from + site.nameEnd, above: true, create: specInfo(spec) };
  }
  // トークン単位で個別パースすることで、入力途中の `fade=` 等があっても後続引数のオフセットがずれないようにする
  const entries = site.args.flatMap((token) => {
    const arg = parseArgs(token.text, token.start + 1).args[0];
    return arg ? [{ token, arg }] : [];
  });
  const normalized = normalizeBooleanArgs(spec, entries.map((e) => e.arg));
  // 記述済み引数マップ（引数名 → リテラル値）を構築し、差分ホバー時の対象キャラクター・立ち絵セット解決に使う
  const given = new Map<string, string>();
  let named = 0;
  for (const a of normalized) {
    const n = a.key ?? spec.positional[named++];
    if (n !== undefined && a.value.kind === "string") given.set(n, a.value.value);
  }
  let position = 0;
  for (let i = 0; i < entries.length; i++) {
    const { token } = entries[i]!;
    const arg = normalized[i]!;
    const name = arg.key ?? spec.positional[position++];
    if (offset < token.start || offset >= token.end || !name) continue;
    const p = spec.params[name] ?? (name === "if" ? GUARD_PARAM : undefined);
    if (!p) return null;
    return {
      pos: line.from + token.start,
      end: line.from + token.end,
      above: true,
      create: () => {
        const text = paramInfo(name, p);
        const sprite = p.type.kind === "variant" ? spritePreviewUrls(view.state, spec, given) : null;
        return infoView(() => {
          // パーツ合成レイヤー群は同一フレーム内に順番に重ねて描画する（配列後半が前面）
          const layers = sprite ? sprite.map((src) => <img src={src} alt="" />) : null;
          const parts = layers ? [text, <div class="lim-sprite-preview">{layers}</div>] : [text];
          return <div class="lim-doc">{parts}</div>;
        });
      },
    };
  }
  return null;
}, { hideOn: (tr, tooltip) => hideOtherLineOnInput(tr, tooltip.pos) === true });

/** エディタの入力補完およびホバー拡張一式を返す（タッチ端末ではホバーツールチップと本文入力中の自動話者補完を無効化し、専用ツールバーからの話者入力に委ねる）。 */
export function completionExtensions(touch = false): Extension {
  if (touch) {
    const withoutSpeakers = (context: CompletionContext) => {
      const result = complete(context);
      return result?.options[0]?.detail === S.completion.speaker ? null : result;
    };
    return [dialogueCompletionState, dialogueCompletionLifecycle, autocompletion({ override: [withoutSpeakers, suggest], icons: false, activateOnTyping: true, defaultKeymap: false, addToOptions: [faceOption] })];
  }
  return [dialogueCompletionState, dialogueCompletionLifecycle, autocompletion({ override: [complete, suggest], icons: false, activateOnTyping: true, addToOptions: [faceOption] }), hover];
}
