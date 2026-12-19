import type { Diagnostic, DiagnosticFix, Inline, Script, Statement } from "./ast.ts";
import { plainText } from "./inline.ts";

/**
 * シナリオ本文（台詞、地の文、選択肢テキスト）の約物・組版ルール検査（静的チェックの一部で、プロジェクトごとに無効化可能）。
 *
 * - `bracket-mismatch`（warning）: 「」『』（）【】の閉じ忘れ、開き忘れ、ネスト不一致（1 つの台詞・地の文・選択肢行単位で検査）。
 * - `doubled-punctuation`（warning）: 同一句読点の連続（`。。`、`、、`）。
 * - `space-after-exclamation`（info）: 文中の `！` / `？` 直後に全角スペースがない箇所（閉じ括弧、連続する `！？`、`…`、`―`、行末の直前、および
 *   「都会！ってこと」「危ない！と叫ぶ」のように引用助詞等で受ける場合は不要。半角スペースは全角への置換を提案し、同一行内の複数箇所は個別に報告する）。
 * - `single-ellipsis`（info）: 三点リーダー（`…`）やダッシュ（`―`）の単独使用（2 文字連続の `……` / `――` を推奨）。
 * - `prolonged-dash`（warning）: ダッシュの代わりに長音記号（`ー`）が 2 つ以上連続している箇所（例: 「どうしてーー」→「どうして――」。カタカナ直後の長音は除外）。
 *
 * liminalia.json の `check.punctuation` で制御可能: `false` で全ルール無効化、`{ "off": ["single-ellipsis", …] }` で個別ルールのみ無効化。
 *
 * `space-after-exclamation`, `single-ellipsis`, `prolonged-dash` は日本語組版の慣習ルールのため、プロジェクトの原文言語（`languages[0]`、未設定時は `"ja"`）が
 * 日本語の場合のみ適用し、英語シナリオの `"Wait…"` や `"Hmm—"` には適用しない（日本語シナリオの `"…"` 単独行も検査できるよう、行単位の日本語文字有無では判定しない）。
 * 括弧の不一致と句読点の重複は言語を問わず誤記として検査する。
 */
export const PUNCTUATION_CODES = ["bracket-mismatch", "doubled-punctuation", "space-after-exclamation", "single-ellipsis", "prolonged-dash"] as const;
export type PunctuationCode = (typeof PUNCTUATION_CODES)[number];

/** liminalia.json の `check.punctuation` 設定型（`false` で全ルール無効化、`off` 配列で指定ルールを個別無効化）。 */
export type PunctuationConfig = boolean | { off?: string[] };

const PAIRS: Record<string, string> = { "「": "」", "『": "』", "（": "）", "【": "】" };
const CLOSERS = new Set(Object.values(PAIRS));
/** `！` / `？` の直後に置かれる場合に全角スペース挿入を不要とする文字パターン（閉じ括弧、後続の `！？`、三点リーダー、ダッシュ、空白類）。 */
const NO_SPACE_BEFORE = /[」』）】〉》\])！？!?…‥―─ー〜～\s　]/;
/** `！` / `？` の直後に続いてスペースを入れない引用・並列助詞パターン（例: 「都会！ってこと」「危ない！と叫ぶ」）。 */
const QUOTED_AFTER = /^(?:って|っと|と|など|なんて|とか)/;

/** 日本語組版固有のスタイルルール（原文言語が日本語のプロジェクトにのみ適用する）。 */
export const JAPANESE_STYLE_CODES: ReadonlySet<PunctuationCode> = new Set(["space-after-exclamation", "single-ellipsis", "prolonged-dash"]);

/** 有効な約物チェックコードの集合を返す（`config === false` なら空集合。`language` が日本語以外の場合は日本語組版ルールを除外する）。 */
export function punctuationCodes(config: PunctuationConfig | undefined, language?: string): Set<PunctuationCode> {
  if (config === false) return new Set();
  const off = new Set(typeof config === "object" && config && Array.isArray(config.off) ? config.off : []);
  const japanese = language === undefined || language === "" || language === "ja";
  return new Set(PUNCTUATION_CODES.filter((c) => !off.has(c) && (japanese || !JAPANESE_STYLE_CODES.has(c))));
}

/** 1 行分の表示プレーンテキスト（ルビは親文字のみ、インラインコマンド除去済み）に対して約物チェックを実行する。 */
export function punctuationProblems(text: string, codes: ReadonlySet<PunctuationCode>): { code: PunctuationCode; severity: "warning" | "info"; message: string; hint?: string; fix?: DiagnosticFix }[] {
  const out: ReturnType<typeof punctuationProblems> = [];
  if (codes.has("bracket-mismatch")) {
    const stack: string[] = [];
    let bad: string | null = null;
    for (const c of text) {
      if (PAIRS[c]) stack.push(c);
      else if (CLOSERS.has(c)) {
        const open = stack.pop();
        if (open === undefined) {
          bad = `閉じ括弧 ${c} に対応する開き括弧がありません`;
          break;
        }
        if (PAIRS[open] !== c) {
          bad = `${open} を ${c} で閉じています（${PAIRS[open]} で閉じます）`;
          break;
        }
      }
    }
    if (bad === null && stack.length > 0) bad = `${stack.at(-1)} の閉じ括弧 ${PAIRS[stack.at(-1)!]} がありません`;
    if (bad !== null) out.push({ code: "bracket-mismatch", severity: "warning", message: bad, hint: "括弧の組をそろえます" });
  }
  if (codes.has("doubled-punctuation")) {
    const m = /([、。，．])\1+/.exec(text);
    if (m) out.push({ code: "doubled-punctuation", severity: "warning", message: `句読点 ${m[1]} が重なっています`, hint: `${m[0]} を ${m[1]} にします`, fix: { kind: "replace", find: m[0], with: m[1]! } });
  }
  if (codes.has("space-after-exclamation")) {
    for (let at = text.search(/[！？]/); at >= 0; ) {
      const next = text[at + 1];
      // 文中で半角スペースが置かれている場合は全角スペースへの置換を提案する
      const after = text[at + 2];
      if (next === " " && after !== undefined && !NO_SPACE_BEFORE.test(after)) {
        const mark = text[at]!;
        out.push({ code: "space-after-exclamation", severity: "info", message: `文の途中の ${mark} の後の空白が半角です`, hint: `${mark} の後の空白を全角にします`, fix: { kind: "replace", find: `${mark} ${after}`, with: `${mark}　${after}` } });
      } else if (next !== undefined && !NO_SPACE_BEFORE.test(next) && !QUOTED_AFTER.test(text.slice(at + 1))) {
        const mark = text[at]!;
        const pair = mark + next;
        const spaced = `${mark}　${next}`;
        // 1 行に複数箇所ある場合も個別に診断を出し、一括修正時に順次適用できるようにする
        out.push({ code: "space-after-exclamation", severity: "info", message: `文の途中の ${mark} の後に全角の空白がありません`, hint: `${pair} を ${spaced} にします`, fix: { kind: "replace", find: pair, with: spaced } });
      }
      const rest = text.slice(at + 1).search(/[！？]/);
      at = rest < 0 ? -1 : at + 1 + rest;
    }
  }
  if (codes.has("single-ellipsis")) {
    const m = /(?<!…)…(?!…)|(?<!―)―(?!―)/.exec(text);
    if (m) {
      const c = m[0];
      const two = c + c;
      // Quick Fix の置換対象は前後 1 文字を含めて指定する（同一行内の正しい「……」の片側を 3 連に誤置換しないため）
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      const after = text.slice(m.index + 1, m.index + 2);
      out.push({ code: "single-ellipsis", severity: "info", message: c === "―" ? "ダッシュ ― が一つだけです" : "三点リーダー … が一つだけです", hint: `${two} と二つ重ねます`, fix: { kind: "replace", find: before + c + after, with: before + two + after } });
    }
  }
  if (codes.has("prolonged-dash")) {
    const m = /(?<![ァ-ヶー])ー{2,}(?![ァ-ヶ])/.exec(text);
    if (m) {
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 1);
      out.push({
        code: "prolonged-dash",
        severity: "warning",
        message: "ダッシュの代わりに長音記号 ー が連続しています",
        hint: `${m[0]} を ―― にします`,
        fix: { kind: "replace", find: before + m[0] + after, with: `${before}――${after}` },
      });
    }
  }
  return out;
}

/**
 * パース済み Script ごとの約物チェック結果キャッシュ（有効ルール集合キー → 診断配列）。
 * 結果は Script と有効ルールのみで決まるため、Studio で保存のたびにプロジェクト全体を再チェックしても未編集の Script インスタンスは再計算しない。
 * 呼び出し側で配列がソート・変更されてもキャッシュが汚染されないよう、返却時は各診断オブジェクトを浅くコピーして返す。
 */
const punctuationMemo = new WeakMap<Script, { key: string; out: Diagnostic[] }>();

/** シナリオ AST 内の台詞、地の文、選択肢テキストの約物を検査する。language はプロジェクトの原文言語（省略時は日本語）。 */
export function checkPunctuation(script: Script, config: PunctuationConfig | undefined, language?: string): Diagnostic[] {
  const codes = punctuationCodes(config, language);
  if (codes.size === 0) return [];
  const key = [...codes].sort().join(",");
  const memo = punctuationMemo.get(script);
  if (memo?.key === key) return memo.out.map((d) => ({ ...d }));
  const out: Diagnostic[] = [];
  // インライン構文エラー（`{r 漢字}` の閉じ忘れなど）がある行は、途中までしか読めていないテキストで括弧対応を誤検知しないようスキップする
  const broken = new Set(script.diagnostics.filter((d) => d.severity === "error").map((d) => d.line));
  const add = (content: Inline[], line: number) => {
    if (broken.has(line)) return;
    for (const p of punctuationProblems(plainText(content), codes)) out.push({ severity: p.severity, code: p.code, message: p.message, file: script.file, line, ...(p.hint ? { hint: p.hint } : {}), ...(p.fix ? { fix: p.fix } : {}) });
  };
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "say" || s.kind === "prose") add(s.content, s.line);
      else if (s.kind === "choice") for (const o of s.options) add(o.content, o.line);
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  punctuationMemo.set(script, { key, out: out.map((d) => ({ ...d })) });
  return out;
}
