import { CORE_FUNCTIONS, parseExpr, rootNames, STORY_FUNCTIONS, type Expr } from "@liminalia/lang";

/**
 * TyranoScript の JavaScript 式・代入文を .lim の式言語に変換する。
 * - f / sf / tf を game / system / temp に、=== を == に、シングルクォート文字列をダブルクォート文字列に変換する。
 * - .lim の式としてパースでき、かつ参照するルート変数が game / system / temp のみの場合に限り変換成功とする。
 * - マクロ本体内では、mp.<名前>（マクロパラメータ参照）を @define のパラメータ名に置換する（params に登録されたもののみ）。
 * - それ以外（DOM 操作、jQuery、TYRANO オブジェクト、関数定義など）は null を返し、呼び出し側で手動移行の対象として報告する。
 */

/** マクロパラメータの .ks 側の名前から .lim の式内で参照する名前への対応マップ。 */
export type MacroParamNames = ReadonlyMap<string, string>;

const ROOTS: Record<string, string> = { f: "game", sf: "system", tf: "temp" };
const ALLOWED_ROOTS = new Set(["game", "system", "temp"]);

/** JS 文字列リテラル内のエスケープシーケンスを 1 つ解釈する（at は "\\" 直後のインデックス）。デコード後の文字列と次の読み取り位置を返す。 */
function unescapeJs(js: string, at: number): { text: string; next: number } {
  const c = js[at];
  if (c === undefined) return { text: "", next: at + 1 };
  const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };
  if (simple[c] !== undefined) return { text: simple[c]!, next: at + 1 };
  if (c === "x") {
    const h = /^[0-9a-fA-F]{2}/.exec(js.slice(at + 1))?.[0];
    // \x の直後が 2 桁の 16 進数でない場合、JS の非 strict 仕様に合わせて "x" リテラルとして扱う（\u も同様）
    return h ? { text: String.fromCharCode(parseInt(h, 16)), next: at + 3 } : { text: "x", next: at + 1 };
  }
  if (c === "u") {
    if (js[at + 1] === "{") {
      const m = /^\{([0-9a-fA-F]{1,6})\}/.exec(js.slice(at + 1));
      const cp = m ? parseInt(m![1]!, 16) : NaN;
      return m && cp <= 0x10ffff ? { text: String.fromCodePoint(cp), next: at + 1 + m![0].length } : { text: "u", next: at + 1 };
    }
    const h = /^[0-9a-fA-F]{4}/.exec(js.slice(at + 1))?.[0];
    return h ? { text: String.fromCharCode(parseInt(h, 16)), next: at + 5 } : { text: "u", next: at + 1 };
  }
  if (/[0-7]/.test(c)) {
    // レガシーな 8 進数エスケープ（\0 〜 \377。先頭が 4〜7 なら最大 2 桁、0〜3 なら最大 3 桁）
    let digits = c;
    const max = c <= "3" ? 3 : 2;
    while (digits.length < max && /[0-7]/.test(js[at + digits.length] ?? "")) digits += js[at + digits.length];
    return { text: String.fromCharCode(parseInt(digits, 8)), next: at + digits.length };
  }
  if (c === "\r" || c === "\n") {
    // 行継続（バックスラッシュ直後の改行は空文字として除去する）
    return { text: "", next: c === "\r" && js[at + 1] === "\n" ? at + 2 : at + 1 };
  }
  // その他のエスケープは文字そのものとして扱う（\' → '、\\ → \、\8 → 8）
  return { text: c, next: at + 1 };
}

/** 文字列値を .lim の文字列リテラルに変換する。.lim が対応するエスケープは \", \\, \n のみのため、それ以外の制御文字（\t, \r, NUL など）や行区切り文字（\u2028, \u2029）を含む場合は null を返して手動移行に回す。 */
function limString(value: string): string | null {
  let out = '"';
  for (const ch of value) {
    if (ch === '"' || ch === "\\") out += "\\" + ch;
    else if (ch === "\n") out += "\\n";
    else if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(ch)) return null;
    else out += ch;
  }
  return out + '"';
}

function rewrite(js: string, params?: MacroParamNames): string | null {
  let out = "";
  let i = 0;
  while (i < js.length) {
    const c = js[i]!;
    if (c === "'" || c === '"') {
      let value = "";
      let j = i + 1;
      for (; j < js.length && js[j] !== c; j++) {
        if (js[j] === "\\") {
          const u = unescapeJs(js, j + 1);
          value += u.text;
          j = u.next - 1;
        } else {
          value += js[j];
        }
      }
      if (j >= js.length) return null;
      const s = limString(value);
      if (s === null) return null;
      out += s;
      i = j + 1;
      continue;
    }
    if (c === "`") return null;
    const id = /^[A-Za-z_$][\w$]*/.exec(js.slice(i))?.[0];
    if (id) {
      const prev = out.trimEnd().at(-1);
      if (id === "mp" && prev !== "." && params) {
        const key = /^\.([A-Za-z_$][\w$]*)/.exec(js.slice(i + 2))?.[1];
        const local = key === undefined ? undefined : params.get(key);
        if (local === undefined) return null;
        out += local;
        i += 3 + key!.length;
        continue;
      }
      const root = ROOTS[id];
      out += root !== undefined && prev !== "." && js[i + id.length] === "." ? root : id;
      i += id.length;
      continue;
    }
    if (js.startsWith("===", i) || js.startsWith("!==", i)) {
      out += js.slice(i, i + 2);
      i += 3;
      continue;
    }
    out += c;
    i++;
  }
  return out.trim();
}

/**
 * バックポート時に jsExpression が生成した `String.fromCodePoint(…)` を .lim の文字列リテラルに復元する
 * （ラウンドトリップ検証や再インポートで parseExpr が解釈できるようにするため）。
 * また、オブジェクトリテラル直下の算出プロパティキー `[String.fromCodePoint(…)]:` は角括弧を外して通常の文字列キーにする
 * （文字列リテラル内部や、三項演算子の分岐内にある配列リテラル `c ? [String.fromCodePoint(…)] : d` の角括弧は変更しない）。
 */
function resolveFromCodePoint(js: string): string {
  const resolveCall = (nums: string): string | null => {
    const codes = nums.split(",").map((n) => parseInt(n.trim(), 10));
    if (codes.some((n) => Number.isNaN(n) || n < 0 || n > 0x10ffff)) return null;
    return limString(codes.map((c) => String.fromCodePoint(c)).join(""));
  };
  // { ( [ のネスト管理スタック。{ 内では未閉じの三項演算子 "?" の深さを記録し、"?" に対応する ":" をプロパティ区切りと誤認しないようにする
  const stack: { ch: string; ternary: number }[] = [];
  let out = "";
  let i = 0;
  while (i < js.length) {
    const c = js[i]!;
    // 文字列リテラル内はそのままコピーする（文字列中の String.fromCodePoint は関数呼び出しではないため）
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < js.length && js[j] !== c) j += js[j] === "\\" ? 2 : 1;
      out += js.slice(i, Math.min(j + 1, js.length));
      i = j + 1;
      continue;
    }
    if (c === "[") {
      // オブジェクトリテラル直下の算出キー [String.fromCodePoint(…)]: であれば [ ] を外す（配列や添字アクセスの [ ] は残す）
      const m = /^\[\s*String\.fromCodePoint\(([\d\s,]+)\)\s*\]/.exec(js.slice(i));
      const top = stack[stack.length - 1];
      if (m && top?.ch === "{" && top.ternary === 0 && js.slice(i + m[0].length).match(/^\s*:/) !== null) {
        const resolved = resolveCall(m[1]!);
        out += resolved ?? m[0];
        i += m[0].length;
        continue;
      }
      stack.push({ ch: c, ternary: 0 });
      out += c;
      i++;
      continue;
    }
    if (c === "{" || c === "(") {
      stack.push({ ch: c, ternary: 0 });
      out += c;
      i++;
      continue;
    }
    if (c === "}" || c === ")" || c === "]") {
      stack.pop();
      out += c;
      i++;
      continue;
    }
    if (c === "?") {
      const top = stack[stack.length - 1];
      // ?.（オプショナルチェーン）と ??（Null 合体演算子）は三項演算子ではない
      if (top?.ch === "{" && js[i + 1] !== "." && js[i + 1] !== "?" && js[i - 1] !== "?") top.ternary++;
      out += c;
      i++;
      continue;
    }
    if (c === ":") {
      const top = stack[stack.length - 1];
      if (top?.ch === "{" && top.ternary > 0) top.ternary--;
      out += c;
      i++;
      continue;
    }
    if (c === "S" && js.startsWith("String.fromCodePoint(", i) && !/[\w$.]/.test(js[i - 1] ?? "")) {
      const m = /^String\.fromCodePoint\(([\d\s,]+)\)/.exec(js.slice(i));
      // 数値リテラル以外の引数（String.fromCodePoint(f.x) など）は静的に解決できないためそのまま残す
      if (!m) {
        out += c;
        i++;
        continue;
      }
      const resolved = resolveCall(m[1]!);
      out += resolved ?? m[0];
      i += m[0].length;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** JS の式を .lim の式文字列に変換する。変換できない場合は null を返す。 */
export function convertJsExpression(js: string, params?: MacroParamNames): string | null {
  const rewritten = rewrite(resolveFromCodePoint(js), params);
  if (rewritten === null || rewritten === "") return null;
  const locals = new Set(params?.values() ?? []);
  try {
    const expr = parseExpr(rewritten);
    for (const root of rootNames(expr)) if (!ALLOWED_ROOTS.has(root) && !locals.has(root)) return null;
    if (!onlyKnownCalls(expr)) return null;
    return rewritten;
  } catch {
    return null;
  }
}

/** `f.a = 1; tf.b += 2` のような JS 代入文の列を @set コマンド行の配列に変換する。変換できない文が含まれる場合は null を返す。 */
export function convertJsAssignments(js: string, params?: MacroParamNames): string[] | null {
  const statements = splitStatements(js);
  if (statements === null || statements.length === 0) return null;
  const lines: string[] = [];
  for (const statement of statements) {
    const inc = /^(.+?)\s*(\+\+|--)$/.exec(statement);
    const m = inc ? null : /^(.+?)\s*(\+=|-=|\*=|\/=|=)(?!=)\s*(.+)$/s.exec(statement);
    const lhs = inc ? inc[1]! : m?.[1];
    if (lhs === undefined) return null;
    const target = convertJsExpression(lhs, params);
    // 左辺の変換結果に "=" が含まれる場合（ブラケット添字内の文字列 "=" や "a=b" など）、.lim の @set パーサーが
    // 代入演算子の区切りと誤認して構文エラーになるため、null を返して手動移行に回す
    if (target === null || target.includes("=") || !/^(game|system|temp)(\.[\p{L}\p{N}_$]+|\[[^\]]+\])+$/u.test(target)) return null;
    if (inc) {
      lines.push(`@set ${target} ${inc[2] === "++" ? "+=" : "-="} 1`);
      continue;
    }
    const value = convertJsExpression(m![3]!, params);
    if (value === null) return null;
    lines.push(`@set ${target} ${m![2]} ${value}`);
  }
  return lines;
}

/** 文字列リテラル外のセミコロンおよび改行で JS コードを文単位に分割する。未閉じの文字列などがあれば null を返す。 */
function splitStatements(js: string): string[] | null {
  const out: string[] = [];
  let current = "";
  let quote = "";
  for (let i = 0; i < js.length; i++) {
    const c = js[i]!;
    if (quote) {
      current += c;
      if (c === "\\") {
        current += js[i + 1] ?? "";
        i++;
      } else if (c === quote) {
        quote = "";
      }
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    if (c === ";" || c === "\n") {
      if (current.trim() !== "") out.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  if (quote) return null;
  if (current.trim() !== "") out.push(current.trim());
  return out;
}

/** JS 標準関数（parseInt など）は .lim の組み込み関数と仕様が異なるため、.lim で定義済みの関数呼び出しのみを許可する。 */
function onlyKnownCalls(e: Expr): boolean {
  switch (e.kind) {
    case "call":
      // ランタイム状態を参照するストーリー関数（visits など）は TyranoScript には存在しないため除外する
      return CORE_FUNCTIONS.has(e.callee) && !STORY_FUNCTIONS.has(e.callee) && e.args.every(onlyKnownCalls);
    case "member":
      return onlyKnownCalls(e.object);
    case "index":
      return onlyKnownCalls(e.object) && onlyKnownCalls(e.index);
    case "array":
      return e.items.every(onlyKnownCalls);
    case "object":
      return e.entries.every((x) => onlyKnownCalls(x.value));
    case "unary":
      return onlyKnownCalls(e.operand);
    case "binary":
      return onlyKnownCalls(e.left) && onlyKnownCalls(e.right);
    case "conditional":
      return onlyKnownCalls(e.test) && onlyKnownCalls(e.then) && onlyKnownCalls(e.otherwise);
    case "literal":
    case "name":
      return true;
  }
}
