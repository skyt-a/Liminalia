import { normalizeBooleanArgs } from "./args.ts";
import type { Inline, Script, Statement, Target } from "./ast.ts";
import { endingKinds, endingRef, type EndingRef } from "./endings.ts";
import { scanHtml } from "./html.ts";
import { speechLine } from "./speech.ts";
import { plainText, printInline } from "./inline.ts";
import { targetCandidates } from "./project.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * シナリオ全体から構築する分岐グラフ（ストーリーマップ）。シーン（ファイル先頭、および各ラベルから次のラベルまで）をノード、遷移をエッジで表す。
 * エッジの種別:
 * - next: 次のラベルへのフォールスルー
 * - jump / call: @jump / @call による遷移
 * - choice: 選択肢による分岐（label に選択肢テキストが入る）
 * - command: target 型パラメータを持つコマンド、またはプラグインの targets フックが返す遷移先（label にコマンド名が入る）
 * cond には @if / @elif / @else ブロック内からの遷移時にその分岐条件が入る（@else は "else"）。
 */
export interface StoryMap {
  /** ゲーム開始位置（entry）のシーン ID。 */
  entry: string;
  nodes: MapNode[];
  edges: MapEdge[];
}

export interface MapNode {
  /** `"ファイル"` または `"ファイル#ラベル"` 形式のシーン ID。 */
  id: string;
  file: string;
  label: string | null;
  /** シーンの開始行（ラベル行、ファイル先頭シーンなら最初の文の行）と終了行。 */
  line: number;
  end: number;
  /** シーン内の本文ページ数。 */
  pages: number;
  /** シーン内の最初の本文プレビュー（話者名付き、ルビは親文字のみ、長文は省略。本文がない場合は空文字列）。 */
  text: string;
  /** 最初の本文の翻訳参照キー（printInline で正規化した原文と話者名、行 ID）。本文がない場合は未設定。 */
  textKey?: { source: string; speaker?: string; id?: string };
  /** シーン内の最初の本文行番号（本文がない場合は line）。カバレッジの通過／未通過判定の基準行になる。 */
  anchor: number;
  /**
   * シーンの終端種別。end（ファイル末尾で停止）、return（@return）、stop（@stop）、exit（プレイ終了コマンド: CommandSpec.ends が true、コマンド名は endCommand）。
   * 他のシーンへ遷移して終わる場合は未設定。
   */
  ends?: "end" | "return" | "stop" | "exit";
  endCommand?: string;
  /**
   * エンディング情報（プレイ終了コマンドの ending= と title= から抽出、endings.ts 参照）。
   * kind はエンディング種別（bad 等）、title はエンディング名（原文）、legacy は旧仕様で ending= に直接タイトル文字列を書いた場合の値。ストーリーマップの終端バッジ表示に使用する。
   */
  ending?: EndingRef;
}

export interface MapEdge {
  from: string;
  to: string;
  kind: "next" | "jump" | "call" | "choice" | "command";
  /** 選択肢の表示テキストまたはコマンド名。 */
  label?: string;
  /** 選択肢テキストの翻訳参照キー（printInline で正規化した原文）。 */
  labelSource?: string;
  /** 選択肢行の固定行 ID（`#line:ID`。指定時は翻訳を ID で参照する）。 */
  labelId?: string;
  cond?: string;
  /** 遷移元ステートメントの行番号。 */
  line: number;
  /** 遷移先シーンが存在しない場合は true（構文チェックの未定義ターゲットと同じ条件。to には記述されたジャンプ先文字列がそのまま入る）。 */
  missing?: true;
}

/** プラグインコマンドから遷移先候補を取得するフック関数（@liminalia/sdk の CommandDefinition.targets）。 */
export type TargetHook = (args: Readonly<Record<string, string>>, data: (name: string) => unknown) => { targets: string[]; leaves?: boolean };

export interface StoryMapInput {
  /** ファイル名からパース済み AST と元テキスト（条件式のソース抽出用）へのマップ（ファイル名順）。 */
  scripts: ReadonlyMap<string, { script: Script; text: string }>;
  registry: Registry;
  /** liminalia.json の entry（`ファイル` または `ファイル#ラベル`）。 */
  entry: string;
  hooks: ReadonlyMap<string, TargetHook>;
  data: (name: string) => unknown;
  /** liminalia.json の variables（式指定のジャンプ先候補を静的推論するために使用）。 */
  variables?: Readonly<Record<string, unknown>>;
  /** liminalia.json の endingKinds（プロジェクト定義のエンディング種別。ending= の値を種別として解釈するために使用）。 */
  endingKinds?: unknown;
}

/** シーンの本文プレビューの最大文字数。 */
const TEXT_LIMIT = 48;

/**
 * シナリオ群から分岐グラフ（StoryMap）を構築する。
 * シーン単位はファイル先頭（最初のラベルより前に文がある場合）および各ラベルから次のラベルまでとし、
 * シーン内の @jump, @call, 選択肢, ジャンプ先を持つコマンド（@if 分岐内の場合は条件付き）をエッジとして抽出し、
 * シーン末尾が他所へ遷移しない場合は直後のラベルへのフォールスルーエッジ（next）を追加する。@define マクロ定義の内部は走査しない。
 */
export function buildStoryMap(input: StoryMapInput): StoryMap {
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  /** 先頭に文がなく最初のラベルから始まるファイルについて、`"ファイル"` から最初の `"ファイル#ラベル"` へ解決するエイリアスマップ。 */
  const alias = new Map<string, string>();
  const pending: { from: string; target: Target | string; file: string; edge: Omit<MapEdge, "from" | "to"> }[] = [];
  const candidatesOf = targetCandidates(new Map([...input.scripts].map(([f, s]) => [f, s.script])), { registry: input.registry, ...(input.variables ? { variables: input.variables } : {}) });
  const kinds = endingKinds(input.endingKinds);

  for (const [file, { script, text }] of input.scripts) {
    const lines = text.split("\n");
    // トップレベルのステートメント列をラベル単位のセクションに分割する
    const sections: { id: string; label: string | null; line: number; body: Statement[] }[] = [];
    let current: (typeof sections)[number] = { id: file, label: null, line: 1, body: [] };
    for (const s of script.body) {
      if (s.kind === "label") {
        sections.push(current);
        current = { id: `${file}#${s.name}`, label: s.name, line: s.line, body: [] };
      } else current.body.push(s);
    }
    sections.push(current);
    const head = sections[0]!;
    const meaningful = (body: Statement[]) => body.some((s) => s.kind !== "use" && s.kind !== "define" && s.kind !== "function");
    if (!meaningful(head.body)) {
      sections.shift();
      if (sections[0]) alias.set(file, sections[0].id);
    } else head.line = head.body.find((s) => s.kind !== "use" && s.kind !== "define" && s.kind !== "function")?.line ?? 1;

    sections.forEach((sec, i) => {
      const next = sections[i + 1];
      const end = next ? next.line - 1 : lines.length;
      const stats: { pages: number; text: string; anchor: number; textKey?: { source: string; speaker?: string; id?: string } } = { pages: 0, text: "", anchor: 0 };
      // 実行時にジャンプ先を評価する式（`@jump (game.next)` 等）は、推論された全候補（または to= の明示候補）へエッジを引く
      const add = (edge: Omit<MapEdge, "from" | "to">, target: Target | string) => {
        if (typeof target !== "string" && target.expr) {
          for (const c of candidatesOf(target, file) ?? []) pending.push({ from: sec.id, target: c, file, edge });
          return;
        }
        pending.push({ from: sec.id, target, file, edge });
      };
      const visit = (body: Statement[], cond: string | undefined) => {
        for (const s of body) {
          switch (s.kind) {
            case "say":
            case "prose":
              stats.pages++;
              if (!stats.text) {
                stats.text = clip(s.kind === "say" ? speechLine(s.speaker, plainText(s.content)) : plainText(s.content).trim());
                stats.anchor = s.line;
                stats.textKey = { source: printInline(s.content), ...(s.kind === "say" && s.speaker ? { speaker: s.speaker } : {}), ...(s.id ? { id: s.id } : {}) };
              }
              break;
            case "jump":
            case "call":
              add({ kind: s.kind, line: s.line, ...(cond ? { cond } : {}) }, s.target);
              break;
            case "choice":
              for (const o of s.options) add({ kind: "choice", label: clip(plainText(o.content as Inline[])), labelSource: printInline(o.content as Inline[]), ...(o.id ? { labelId: o.id } : {}), line: o.line, ...(cond ? { cond } : {}) }, o.target);
              break;
            case "if":
              for (const b of s.branches) {
                // 行単位の条件ガード if=(式) はその条件式、@for はループ行テキスト（配列が空でない場合の分岐条件）を表示用に使う
                const own = s.guard !== undefined ? s.guard : s.each ? condText(lines[b.line - 1] ?? "") : b.condition === null ? "else" : condText(lines[b.line - 1] ?? "");
                visit(b.body, cond ? `${cond} かつ ${own}` : own);
              }
              break;
            case "command":
              for (const t of commandTargets(s, input.registry.get(s.name), input.hooks.get(s.name), input.data).targets) add({ kind: "command", label: s.name, line: s.line, ...(cond ? { cond } : {}) }, t);
              break;
            default:
              break;
          }
        }
      };
      visit(sec.body, undefined);
      // シーンの終端判定（宣言文を除いたトップレベル最後のステートメントから決定）
      const last = [...sec.body].reverse().find((s) => s.kind !== "use" && s.kind !== "define" && s.kind !== "function");
      let ends: MapNode["ends"];
      let endCommand: string | undefined;
      let ending: EndingRef | undefined;
      let falls = true;
      if (last?.kind === "jump" || last?.kind === "choice") falls = false;
      else if (last?.kind === "return") {
        falls = false;
        ends = "return";
      } else if (last?.kind === "command") {
        if (last.name === "stop") {
          falls = false;
          ends = "stop";
        } else if (input.registry.get(last.name)?.ends) {
          // プレイ終了コマンド（プラグインの @title-screen 等）。ending= や title= が指定されていればエンディング情報を記録する
          falls = false;
          ends = "exit";
          endCommand = last.name;
          const args = commandArgs(last, input.registry.get(last.name)!);
          ending = endingRef(args.ending, args.title, kinds) ?? undefined;
        } else if (commandTargets(last, input.registry.get(last.name), input.hooks.get(last.name), input.data).leaves) falls = false;
      }
      if (falls) {
        if (next) pending.push({ from: sec.id, target: next.id, file, edge: { kind: "next", line: end } });
        else ends = "end";
      }
      nodes.push({ id: sec.id, file, label: sec.label, line: sec.line, end, pages: stats.pages, text: stats.text, ...(stats.textKey ? { textKey: stats.textKey } : {}), anchor: stats.anchor || sec.line, ...(ends ? { ends } : {}), ...(endCommand ? { endCommand } : {}), ...(ending ? { ending } : {}) });
    });
  }

  const ids = new Set(nodes.map((n) => n.id));
  // 他シーンへの遷移エッジを持つシーンは stop 終端とみなさない（独自に遷移するコマンド直後の待機用 @stop など）
  const leaving = new Set(pending.map((p) => p.from));
  for (const n of nodes) if (n.ends === "stop" && leaving.has(n.id)) delete n.ends;
  const resolve = (target: Target | string, file: string): { id: string; missing: boolean } => {
    let id: string;
    if (typeof target === "string") {
      const [f = "", label] = target.split("#");
      id = label === undefined ? f || file : `${f || file}#${label}`;
    } else id = target.label === null ? (target.file ?? file) : `${target.file ?? file}#${target.label}`;
    id = alias.get(id) ?? id;
    return { id, missing: !ids.has(id) };
  };
  const seen = new Set<string>();
  for (const p of pending) {
    const { id, missing } = resolve(p.target, p.file);
    const key = `${p.from}>${id}>${p.edge.kind}>${p.edge.label ?? ""}>${p.edge.cond ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ from: p.from, to: id, ...p.edge, ...(missing ? { missing: true as const } : {}) });
  }
  return { entry: resolve(input.entry, input.entry.split("#")[0] ?? "").id, nodes, edges };
}

/** コマンド行のリテラル引数を名前付き文字列レコードに変換する（位置指定パラメータもパラメータ名で格納）。 */
function commandArgs(s: Extract<Statement, { kind: "command" }>, spec: CommandSpec): Record<string, string> {
  const args: Record<string, string> = {};
  let pos = 0;
  for (const a of normalizeBooleanArgs(spec, s.args)) {
    const key = a.key ?? spec.positional[pos++];
    if (key && a.value.kind === "string") args[key] = a.value.value;
    // 数値リテラル（@pick room=3 等）も文字列化して渡す（プラグインの targets フックは文字列レコードを受け取るため）
    else if (key && a.value.kind === "number") args[key] = String(a.value.value);
    // ending=true は真偽値リテラルとしてパースされるが、エンディング種別名 "true" として扱う
    else if (key === "ending" && spec.ends && a.value.kind === "bool" && a.value.value) args[key] = "true";
  }
  return args;
}

/**
 * プラグインコマンドが targets フックで申告した遷移先をコマンド行ごとに収集する（`"ファイル:行"` → `"ファイル#ラベル"` または `"ファイル"` の配列）。
 * ヘッドレスの全ルートテストで、選択肢として提示されなかった未通過の遷移先を報告するために使用する（@if や @define 内も対象）。
 */
export function promisedTargets(input: Pick<StoryMapInput, "scripts" | "registry" | "hooks" | "data">): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [file, { script }] of input.scripts) {
    const visit = (body: Statement[]) => {
      for (const s of body) {
        if (s.kind === "if") for (const b of s.branches) visit(b.body);
        if (s.kind === "define") visit(s.body);
        if (s.kind !== "command") continue;
        const hook = input.hooks.get(s.name);
        const spec = input.registry.get(s.name);
        if (!hook || !spec) continue;
        let targets: string[];
        try {
          targets = hook(commandArgs(s, spec), input.data).targets;
        } catch {
          continue;
        }
        const own = [...new Set(targets.map((t) => (t.startsWith("#") ? `${file}${t}` : t)))];
        if (own.length > 0) out.set(`${file}:${s.line}`, own);
      }
    };
    visit(script.body);
  }
  return out;
}

/** コマンドが持つ全ジャンプ先（target 型パラメータ値およびプラグインの targets フックの返り値）と、後続行へ進まないか（leaves）を返す。 */
function commandTargets(s: Extract<Statement, { kind: "command" }>, spec: CommandSpec | undefined, hook: TargetHook | undefined, data: (name: string) => unknown): { targets: string[]; leaves: boolean } {
  if (!spec) return { targets: [], leaves: false };
  const args = commandArgs(s, spec);
  const targets = Object.entries(spec.params)
    .filter(([name, p]) => p.type.kind === "target" && args[name] !== undefined)
    .map(([name]) => args[name]!);
  // @html 内のジャンプ要素（wait=true の場合のみクリック操作待ちで停止し、そこから遷移できる）
  if (s.name === "html" && s.body && s.args.some((a) => a.key === "wait" && a.value.kind === "bool" && a.value.value)) {
    const jumps = scanHtml(s.body.text).jumps.map((j) => j.target);
    if (jumps.length > 0) return { targets: [...targets, ...jumps], leaves: true };
  }
  if (!hook) return { targets, leaves: false };
  try {
    const r = hook(args, data);
    return { targets: [...targets, ...r.targets], leaves: r.leaves === true };
  } catch {
    return { targets, leaves: false };
  }
}

/** @if / @elif / @while 行から先頭のコマンド名を除いた条件式テキストを抽出する。 */
function condText(line: string): string {
  return line.trim().replace(/^@(if|elif|while)\s+/, "");
}

/** ストーリーマップやフローチャート表示用にテキストを最大文字数で切り詰める（翻訳テキストの切り詰めにも使用）。 */
export function clip(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > TEXT_LIMIT ? `${t.slice(0, TEXT_LIMIT - 1)}…` : t;
}
