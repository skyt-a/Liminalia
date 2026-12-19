import type { Diagnostic, Expr } from "./ast.ts";
import { parseTargetText } from "./args.ts";
import { ExprError, parseExpr } from "./expr.ts";
import { TARGET_FUNCTIONS } from "./registry.ts";
import { isVariablePath, renameVariableInLine } from "./variables.ts";

/**
 * シナリオ自動テスト（lim test で実行する tests/*.limtest）のパーサーとリネーム処理。
 * 1 ファイル内に `# テスト名` で始まるテストケースを複数記述できる。
 *
 * ```
 * // ユイと北の道で会うと信頼が上がる
 * # 北の道
 * from start#intro
 * set game.trust = 1
 * choose 北の道を行く
 * choose 2
 * expect game.trust == 2
 * expect reach ending#good
 * expect text "星が見える"
 * expect no-errors
 * ```
 *
 * ステートメント一覧（インデントは任意、`//` は行コメント）:
 * - `from 場所`: 開始位置（`ファイル` または `ファイル#ラベル`。省略時は liminalia.json の entry）
 * - `from-state ファイル.json`: セーブデータ（lim trace --json の save 出力またはセーブ JSON 本体）から再開（テストファイルからの相対パス）
 * - `set 変数 = 式`: 実行開始前に設定する初期変数（game. / system. / temp.）
 * - `seed 数値`: 乱数シード（デフォルトは 1）
 * - `choose テキスト` / `choose 番号`: 選択肢で選ぶ項目（記述順に消費）。番号は 1 始まり、テキストは完全一致または部分一致する選択肢にマッチ
 * - `rest stop|first|rotate`: choose を使い切った後の挙動（デフォルト stop: 次の選択肢で停止、first: 常に 1 番目を選択、rotate: 到達するたび順番に選択）
 * - `limit 数値`: 最大表示ページ数の上限（デフォルトは 5000）
 * - `expect 式`: 終了時点で条件式が true であることを検証
 * - `expect reach 場所` / `expect not reach 場所`: 指定箇所（`ファイル`、`ファイル#ラベル`、`ファイル:行`）への到達／未到達を検証
 * - `expect text "テキスト"` / `expect not text "テキスト"`: いずれかのページの本文に指定テキストが含まれる（含まれない）ことを検証
 * - `expect ending 種別`: 指定したエンディング種別（プレイ終了コマンドの ending= 値、bad 等）で終了したことを検証。未定義の種別文字列を指定した場合はエンディングタイトル（title=）の部分一致で判定
 * - `expect end`: シナリオ末尾またはプレイ終了コマンド（@title-screen 等）まで完走したことを検証（選択肢不足やページ上限での途中停止を失敗とする）
 * - `expect no-errors` / `expect no-warnings`: 実行時エラー（または警告を含む）が発生しないことを検証（エラーはこの指定がなくても失敗扱い）
 */
export interface ScenarioTest {
  name: string;
  /** `# テスト名` の行番号（1 始まり）。 */
  line: number;
  from?: string;
  fromState?: string;
  sets: { path: string; value: Expr; source: string; line: number }[];
  seed?: number;
  choices: { pick: number | string; line: number }[];
  rest: "stop" | "first" | "rotate";
  limit?: number;
  expects: TestExpectation[];
}

export type TestExpectation = { line: number; source: string } & (
  | { kind: "expr"; expr: Expr }
  | { kind: "reach"; place: string; not: boolean }
  | { kind: "text"; text: string; not: boolean }
  | { kind: "ending"; name: string }
  | { kind: "end" }
  | { kind: "no-errors" }
  | { kind: "no-warnings" }
);

/** シナリオテストファイルの拡張子。 */
export const SCENARIO_TEST_EXTENSION = ".limtest";

/** .limtest ファイルをパースする。構文エラー行は診断（code: "bad-test"）として記録する。entry は修正ヒントの例示に使用するプロジェクトの開始ファイル名。 */
export function parseScenarioTests(source: string, file: string, options: { entry?: string } = {}): { tests: ScenarioTest[]; diagnostics: Diagnostic[] } {
  const tests: ScenarioTest[] = [];
  const diagnostics: Diagnostic[] = [];
  const bad = (line: number, message: string, hint?: string) => diagnostics.push({ severity: "error", code: "bad-test", message, file, line, ...(hint ? { hint } : {}) });
  const expr = (text: string, line: number): Expr | null => {
    try {
      return parseExpr(text);
    } catch (e) {
      bad(line, `式を読めません: ${e instanceof ExprError || e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  let current: ScenarioTest | null = null;
  const rows = source.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const line = i + 1;
    const text = rows[i]!.replace(/\r$/, "").trim();
    if (text === "" || text.startsWith("//")) continue;
    if (text.startsWith("#")) {
      const name = text.replace(/^#+/, "").trim();
      if (name === "") {
        bad(line, "テストの名前がありません", "# 北の道でユイと会う");
        continue;
      }
      current = { name, line, sets: [], choices: [], rest: "stop", expects: [] };
      tests.push(current);
      continue;
    }
    if (!current) {
      bad(line, "テストは `# 名前` の行から書きます", "# 北の道でユイと会う");
      continue;
    }
    const m = /^([a-z][a-z-]*)(?:\s+(.*))?$/.exec(text);
    const word = m?.[1] ?? "";
    const rest = (m?.[2] ?? "").trim();
    switch (word) {
      case "from": {
        const target = parseTargetText(rest);
        if (!target || target.file === null) bad(line, "from には `ファイル` か `ファイル#ラベル` を書きます", "from start#intro");
        else current.from = rest;
        break;
      }
      case "from-state":
        if (rest === "") bad(line, "from-state にはセーブの JSON のファイルを書きます", "from-state saves/chapter2.json");
        else current.fromState = rest;
        break;
      case "set": {
        const s = /^(\S+?)\s*=\s*(.+)$/.exec(rest);
        if (!s || !isVariablePath(s[1]!)) {
          bad(line, "set は `set 変数 = 式` の形で書きます（変数は game.、system.、temp.）", "set game.trust = 2");
          break;
        }
        const value = expr(s[2]!, line);
        if (value) current.sets.push({ path: s[1]!, value, source: s[2]!, line });
        break;
      }
      case "seed":
        if (!/^\d+$/.test(rest)) bad(line, "seed には整数を書きます", "seed 3");
        else current.seed = Number(rest);
        break;
      case "choose":
        if (rest === "") bad(line, "choose には選択肢の文か番号（上から 1 で数える）を書きます", "choose 北の道を行く");
        else if (/^\d+$/.test(rest)) {
          if (Number(rest) < 1) bad(line, "choose の番号は上から 1 で数えます", "choose 1");
          else current.choices.push({ pick: Number(rest) - 1, line });
        } else current.choices.push({ pick: unquote(rest), line });
        break;
      case "rest":
        if (rest !== "stop" && rest !== "first" && rest !== "rotate") bad(line, "rest には stop、first、rotate のどれかを書きます", "rest first");
        else current.rest = rest;
        break;
      case "limit":
        if (!/^\d+$/.test(rest) || Number(rest) < 1) bad(line, "limit には 1 以上の整数（ページの数）を書きます", "limit 20000");
        else current.limit = Number(rest);
        break;
      case "expect": {
        const e = expectation(rest, line);
        if (e) current.expects.push(e);
        break;
      }
      default:
        bad(line, `この行を読めません: ${text}`, "from、from-state、set、seed、choose、rest、limit、expect のどれかで始めます");
    }
  }
  return { tests, diagnostics };

  function expectation(text: string, line: number): TestExpectation | null {
    const base = { line, source: text };
    if (text === "no-errors" || text === "no-warnings" || text === "end") return { ...base, kind: text };
    const m = /^(not\s+)?(reach|text)\s+(.+)$/.exec(text);
    if (m) {
      const not = m[1] !== undefined;
      if (m[2] === "reach") {
        const place = m[3]!.trim();
        if (/^#[\p{L}\p{N}_-]+$/u.test(place)) {
          // シナリオ内の @jump #ラベル と同じ記法だが、テストは複数ファイルをまたいで実行されるためファイル名付きの `ファイル#ラベル` を要求する
          const start = current?.from ? parseTargetText(current.from)?.file : undefined;
          bad(line, "reach の場所には、ラベルのあるファイルの名前も書きます（`ファイル#ラベル`）", `expect ${not ? "not " : ""}reach ${start ?? options.entry ?? "start"}${place}`);
          return null;
        }
        if (!/^[\w./-]+(?:#[\p{L}\p{N}_-]+|:\d+)?$/u.test(place)) {
          bad(line, "reach には `ファイル`、`ファイル#ラベル`、`ファイル:行` を書きます", "expect reach ending#good");
          return null;
        }
        return { ...base, kind: "reach", place, not };
      }
      return { ...base, kind: "text", text: unquote(m[3]!.trim()), not };
    }
    const ending = /^ending\s+(.+)$/.exec(text);
    if (ending) return { ...base, kind: "ending", name: unquote(ending[1]!.trim()) };
    if (text === "") {
      bad(line, "expect には確認することを書きます", "expect game.trust == 2");
      return null;
    }
    const e = expr(text, line);
    return e ? { ...base, kind: "expr", expr: e } : null;
  }
}

/**
 * リネーム操作（lim rename および Studio）で .limtest 内を書き換える対象種別。
 * label の file は対象ラベルが属するファイル名（toFile はシーンを別ファイルへ移動する場合の移動先ファイル名）、
 * speaker は話者名（ページの表示話者と比較する `expect text` も更新対象）。
 */
export type ScenarioTestRename =
  | { kind: "file"; from: string; to: string }
  | { kind: "label"; file: string; from: string; to: string; toFile?: string }
  | { kind: "variable"; from: string; to: string }
  | { kind: "speaker"; from: string; to: string };

/** 式内でジャンプ先文字列を第 1 引数に取る関数（visits, read）の呼び出しにマッチする正規表現。 */
const TARGET_CALL = new RegExp(`(\\b(?:${[...TARGET_FUNCTIONS].join("|")})\\(\\s*)("(?:\\\\.|[^"\\\\])*")`, "g");

/**
 * シナリオテストファイル（.limtest）内の識別子・参照先をリネームする（行数、インデント、コメントは維持）。
 * - file: `from` と `expect reach` の位置指定（`ファイル`、`ファイル#ラベル`、`ファイル:行`）、および `set` / `expect` 式内の `visits("…")` / `read("…")`
 * - label: 上記箇所の `ファイル#ラベル`
 * - variable: `set` の代入先変数と右辺の式、`expect` の条件式
 * - speaker: `expect text` の文字列が話者名と完全一致する箇所
 * left には自動置換できなかった行番号（基準ファイルが特定できない式内の `#ラベル` 単体参照）が入る。changed と left はいずれも 1 始まりの行番号。
 */
export function renameInScenarioTests(source: string, change: ScenarioTestRename): { text: string; changed: number[]; left: number[] } {
  const rows = source.split("\n");
  const changed: number[] = [];
  const left = new Set<number>();
  /** 位置指定（`ファイル`、`ファイル#ラベル`、`ファイル:行`）のリネーム後文字列を返す。変更対象外なら null。 */
  const place = (p: string): string | null => {
    if (change.kind === "file") {
      const m = /^([^#:]+)([#:].*)?$/.exec(p);
      return m && m[1] === change.from ? `${change.to}${m[2] ?? ""}` : null;
    }
    if (change.kind === "label") return p === `${change.file}#${change.from}` ? `${change.toFile ?? change.file}#${change.to}` : null;
    return null;
  };
  /** 式内の変数またはジャンプ先参照をリネームした文字列を返す（i は 0 始まりの行インデックス。置換不能な `#ラベル` 単体参照は left に記録）。 */
  const expr = (e: string, i: number): string => {
    if (change.kind === "variable") return renameVariableInLine(e, change.from, change.to);
    if (change.kind !== "file" && change.kind !== "label") return e;
    return e.replace(TARGET_CALL, (whole, head: string, literal: string) => {
      let value: unknown;
      try {
        value = JSON.parse(literal);
      } catch {
        // 文字列リテラルとしてパースできない場合はそのまま残す
        return whole;
      }
      if (typeof value !== "string") return whole;
      if (change.kind === "label" && value === `#${change.from}`) left.add(i + 1);
      const next = place(value);
      return next === null ? whole : `${head}${JSON.stringify(next)}`;
    });
  };
  const quoted = (t: string) => t.length >= 2 && t.startsWith('"') && t.endsWith('"');
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i]!;
    const cr = raw.endsWith("\r") ? "\r" : "";
    const line = cr ? raw.slice(0, -1) : raw;
    let next = line;
    let m: RegExpExecArray | null;
    if ((m = /^(\s*from\s+)(\S+)(\s*)$/.exec(line))) {
      const p = place(m[2]!);
      if (p !== null) next = `${m[1]}${p}${m[3]}`;
    } else if ((m = /^(\s*expect\s+(?:not\s+)?reach\s+)(\S+)(\s*)$/.exec(line))) {
      const p = place(m[2]!);
      if (p !== null) next = `${m[1]}${p}${m[3]}`;
    } else if ((m = /^(\s*expect\s+(?:not\s+)?text\s+)(.+?)(\s*)$/.exec(line))) {
      if (change.kind === "speaker" && unquote(m[2]!) === change.from) next = `${m[1]}${quoted(m[2]!) ? JSON.stringify(change.to) : change.to}${m[3]}`;
    } else if ((m = /^(\s*set\s+)(\S+?)(\s*=\s*)(.+?)(\s*)$/.exec(line))) {
      const path = change.kind === "variable" && m[2] === change.from ? change.to : m[2]!;
      next = `${m[1]}${path}${m[3]}${expr(m[4]!, i)}${m[5]}`;
    } else if ((m = /^(\s*expect\s+)(.+?)(\s*)$/.exec(line)) && !/^(?:(?:not\s+)?(?:reach|text)\s|ending\s|end$|no-errors$|no-warnings$)/.test(m[2]!)) {
      next = `${m[1]}${expr(m[2]!, i)}${m[3]}`;
    }
    if (next !== line) {
      rows[i] = next + cr;
      changed.push(i + 1);
    }
  }
  return { text: rows.join("\n"), changed, left: [...left].sort((a, b) => a - b) };
}

/** `"…"` で囲まれた文字列リテラルならエスケープ（`\"`, `\\`）を展開して内容を返し、それ以外はそのまま返す。 */
function unquote(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1).replace(/\\(.)/g, "$1");
  return text;
}
