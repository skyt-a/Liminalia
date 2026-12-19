import { pageKeys, voiceLines, type Argument, type ChoiceOption, type Expr, type Inline, type Param, type Script, type Statement, type Target } from "@liminalia/lang";

/**
 * コンパイル済みの実行単位（Unit）。シナリオファイル本体と各 `@define` マクロ本体がそれぞれ 1 つの Unit になる。
 * 構造化制御構文（`@if` / `@for` / `@while`）はフラットな条件ジャンプ（Instruction 列）へ展開されるため、
 * 実行位置を `(unit.id, index)` のペアだけで表現でき、そのままセーブデータへシリアライズできる。
 */
export interface Unit {
  /** Unit 識別子（例: `"chapter1"` または `"chapter1::title-card"`）。 */
  id: string;
  file: string;
  instructions: Instruction[];
  /** ラベル名 → Instruction インデックスのマップ（ファイル本体の Unit のみ保持）。 */
  labels: Record<string, number>;
  /** `@if` 等のブロック内部に定義されたラベル集合（外部からのジャンプは不可、`lim check` ではエラー）。 */
  nestedLabels?: Set<string>;
  /** マクロ仮引数リスト（`@define` の Unit のみ保持）。 */
  params?: Param[];
}

/** Unit 内のラベルを Instruction インデックス昇順でキャッシュする（台詞や選択肢のたびにラベル辞書全体を走査しないため）。 */
const labelsByPosition = new WeakMap<Unit, [string, number][]>();

export function unitContextAt(unit: Unit, index: number): string {
  let labels = labelsByPosition.get(unit);
  if (!labels) {
    labels = Object.entries(unit.labels).sort((a, b) => a[1] - b[1]);
    labelsByPosition.set(unit, labels);
  }
  let lo = 0;
  let hi = labels.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (labels[mid]![1] <= index) lo = mid + 1;
    else hi = mid;
  }
  return labels[lo - 1]?.[0] ?? "";
}

export type Instruction =
  /** name はこの行限りの表示名上書き（`話者{name ...}`）、id は行末の固定行 ID（`#line:ID`、翻訳キー用）。 */
  | { op: "say"; speaker: string | null; name?: Inline[]; content: Inline[]; line: number; id?: string }
  /** body は `@end` までの生テキストブロックを持つコマンド（`@html` 等）の本文。content は `@with` で渡されるブロック Unit の ID。 */
  | { op: "command"; name: string; args: Argument[]; body?: string; content?: string; line: number }
  | { op: "branch"; condition: Expr; /** 条件不成立時のジャンプ先インデックス。 */ otherwise: number; line: number }
  | { op: "goto"; to: number; line: number }
  | { op: "choice"; options: ChoiceOption[]; args?: Argument[]; line: number }
  | { op: "set"; target: Expr; operator: "=" | "+=" | "-=" | "*=" | "/="; value: Expr; line: number }
  | { op: "let"; name: string; value: Expr; line: number }
  | { op: "jump" | "call"; target: Target; line: number }
  /** value はマクロやユーザー関数からの戻り値式（`@return (expr)`）。 */
  | { op: "return"; value?: Expr; line: number }
  /** `@with` で渡されたブロックを実行する Instruction（`@define` 内の `@content`）。 */
  | { op: "content"; line: number }
  | { op: "script"; line: number }
  | { op: "label"; name: string; line: number };

export interface Program {
  file: string;
  main: Unit;
  defines: Map<string, Unit>;
  /** `@use` で取り込んだファイル名一覧（該当ファイル内の `@define` / `@function` を参照可能になる）。 */
  uses: string[];
  /** 台詞の行番号 → 自動ボイス連番の固定キー（voice-lock.json 照合用）。 */
  voiceKeys: Map<number, string>;
  /** 本文の行番号 → 既読管理用の安定ページキー（@liminalia/lang の pageKeys）。 */
  pageKeys: Map<number, string>;
  /** `@function` で定義されたユーザー定義式関数マップ（関数名 → UserFunction）。 */
  functions: Map<string, UserFunction>;
}

/** `@function` で定義された式関数。file は定義元ファイル名（関数内から呼ぶ別関数のスコープ解決に使用）。 */
export interface UserFunction {
  file: string;
  params: string[];
  body: Expr;
}

export function buildProgram(script: Script): Program {
  const main: Unit = { id: script.file, file: script.file, instructions: [], labels: Object.create(null) };
  const defines = new Map<string, Unit>();
  emitBlock(script.body, main, defines, false, { withs: 0, loops: 0 });
  const uses = script.body.flatMap((s) => (s.kind === "use" ? [s.file] : []));
  const functions = new Map<string, UserFunction>();
  for (const s of script.body) if (s.kind === "function" && !functions.has(s.name)) functions.set(s.name, { file: script.file, params: s.params, body: s.body });
  return { file: script.file, main, defines, uses, voiceKeys: new Map(voiceLines(script).map((l) => [l.line, l.key])), pageKeys: pageKeys(script), functions };
}

/**
 * AST の文リストを Instruction 列へコンパイルする。
 * counter.withs は `@with` ブロックに振るファイル内通し番号（コンパイル結果は `ファイル::@with:番号` として defines に登録される）。
 */
function emitBlock(body: Statement[], unit: Unit, defines: Map<string, Unit>, inIf: boolean, counter: { withs: number; loops: number }): void {
  const out = unit.instructions;
  for (const s of body) {
    switch (s.kind) {
      case "prose":
        out.push({ op: "say", speaker: null, content: s.content, line: s.line, ...(s.id ? { id: s.id } : {}) });
        break;
      case "say":
        out.push({ op: "say", speaker: s.speaker, ...(s.name ? { name: s.name } : {}), content: s.content, line: s.line, ...(s.id ? { id: s.id } : {}) });
        break;
      case "label":
        unit.labels[s.name] ??= out.length;
        if (inIf) (unit.nestedLabels ??= new Set()).add(s.name);
        out.push({ op: "label", name: s.name, line: s.line });
        break;
      case "command":
        out.push({ op: "command", name: s.name, args: s.args, ...(s.body ? { body: s.body.text } : {}), line: s.line });
        break;
      case "if": {
        if (s.with) {
          // @with: ブロック内部を独立した子 Unit としてコンパイルし、マクロ呼び出しへ渡す（マクロ内の @content で実行される）
          const key = `@with:${++counter.withs}`;
          const child: Unit = { id: `${unit.file}::${key}`, file: unit.file, instructions: [], labels: Object.create(null) };
          emitBlock(s.branches[0]?.body ?? [], child, defines, true, counter);
          child.instructions.push({ op: "return", line: s.line });
          defines.set(key, child);
          out.push({ op: "command", name: s.with.name, args: s.with.args, content: child.id, line: s.line });
          break;
        }
        if (s.each) {
          // @for 変数 in 式: 反復対象の配列（オブジェクトの場合はキー配列）を初回のみ評価して内部ローカル変数に保持し、インデックスを進めながら反復する。
          // 内部変数名は "@" 始まりのためシナリオの式からは直接参照できず、ユーザー変数と衝突しない
          const b = s.branches[0]!;
          const n = ++counter.loops;
          const list: Expr = { kind: "name", name: `@for${n}:list` };
          const index: Expr = { kind: "name", name: `@for${n}:i` };
          out.push({ op: "let", name: `@for${n}:list`, value: { kind: "call", callee: EACH_FUNCTION, args: [s.each.list] }, line: s.line });
          out.push({ op: "let", name: `@for${n}:i`, value: { kind: "literal", value: 0 }, line: s.line });
          const start = out.length;
          const branch: Extract<Instruction, { op: "branch" }> = { op: "branch", condition: { kind: "binary", op: "<", left: index, right: { kind: "call", callee: "len", args: [list] } }, otherwise: -1, line: s.line };
          out.push(branch);
          out.push({ op: "let", name: s.each.name, value: { kind: "index", object: list, index }, line: s.line });
          out.push({ op: "let", name: `@for${n}:i`, value: { kind: "binary", op: "+", left: index, right: { kind: "literal", value: 1 } }, line: s.line });
          emitBlock(b.body, unit, defines, true, counter);
          out.push({ op: "goto", to: start, line: s.line });
          branch.otherwise = out.length;
          break;
        }
        if (s.loop) {
          // @while: 条件不成立なら @end の直後へジャンプし、本体末尾から条件判定へ戻るループを展開する
          const start = out.length;
          const b = s.branches[0]!;
          const branch: Extract<Instruction, { op: "branch" }> = { op: "branch", condition: b.condition!, otherwise: -1, line: b.line };
          out.push(branch);
          emitBlock(b.body, unit, defines, true, counter);
          out.push({ op: "goto", to: start, line: b.line });
          branch.otherwise = out.length;
          break;
        }
        const exits: { op: "goto"; to: number; line: number }[] = [];
        for (const b of s.branches) {
          let branch: Extract<Instruction, { op: "branch" }> | null = null;
          if (b.condition) {
            branch = { op: "branch", condition: b.condition, otherwise: -1, line: b.line };
            out.push(branch);
          }
          emitBlock(b.body, unit, defines, true, counter);
          const exit = { op: "goto" as const, to: -1, line: b.line };
          out.push(exit);
          exits.push(exit);
          if (branch) branch.otherwise = out.length;
        }
        for (const e of exits) e.to = out.length;
        break;
      }
      case "choice":
        out.push({ op: "choice", options: s.options, ...(s.args ? { args: s.args } : {}), line: s.line });
        break;
      case "define": {
        const id = `${unit.file}::${s.name}`;
        const child: Unit = { id, file: unit.file, instructions: [], labels: Object.create(null), params: s.params };
        emitBlock(s.body, child, defines, false, counter);
        child.instructions.push({ op: "return", line: s.line });
        defines.set(s.name, child);
        break;
      }
      case "script":
        out.push({ op: "script", line: s.line });
        break;
      case "set":
        out.push({ op: "set", target: s.target, operator: s.op, value: s.value, line: s.line });
        break;
      case "let":
        out.push({ op: "let", name: s.name, value: s.value, line: s.line });
        break;
      case "jump":
      case "call":
        out.push({ op: s.kind, target: s.target, line: s.line });
        break;
      case "return":
        out.push({ op: "return", ...(s.value ? { value: s.value } : {}), line: s.line });
        break;
      case "content":
        out.push({ op: "content", line: s.line });
        break;
      case "use":
      case "function":
        break;
    }
  }
}

/** `@for` の反復対象値を配列へ正規化するランタイム内部専用関数名（`"@"` 始まりのためユーザー式からは呼び出し不可、value.ts 参照）。 */
export const EACH_FUNCTION = "@each";
