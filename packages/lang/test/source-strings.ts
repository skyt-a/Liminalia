import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * TypeScript ソースコードの AST から文字列リテラルや診断コードを抽出するテストヘルパー（診断やビルド進捗メッセージの英訳カタログ網羅性テストで使用）。
 * テンプレートリテラルの `${…}` はプレースホルダ `X` に正規化し、三項演算子などの分岐も個別に展開して収集する。
 */
export const JAPANESE = /[぀-ヿ㐀-鿿]/;

function parseFile(path: string): ts.SourceFile {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function materialize(n: ts.Node): string | null {
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => `X${s.literal.text}`).join("");
  return null;
}

/** 指定ファイル群に含まれる日本語文字列リテラルをすべて抽出する。 */
export function japaneseStrings(root: string, files: readonly string[]): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  for (const file of files) {
    const path = join(root, file);
    const sf = parseFile(path);
    const walk = (n: ts.Node): void => {
      const text = materialize(n);
      if (text !== null && JAPANESE.test(text)) out.push({ where: `${relative(root, path)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, text });
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

/** 指定された関数名（または `new` コンストラクタ、例: `"console.log"`）の引数に渡されている日本語文字列をすべて抽出する（分岐やネストされた `${…}` 内も含む）。 */
export function japaneseArguments(root: string, files: readonly string[], callees: ReadonlySet<string>): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  for (const file of files) {
    const path = join(root, file);
    const sf = parseFile(path);
    const strings = (n: ts.Node): void => {
      if (ts.isConditionalExpression(n)) return [n.whenTrue, n.whenFalse].forEach(strings);
      if (ts.isBinaryExpression(n)) return [n.left, n.right].forEach(strings);
      if (ts.isParenthesizedExpression(n)) return strings(n.expression);
      const text = materialize(n);
      if (text !== null && JAPANESE.test(text)) out.push({ where: `${relative(root, path)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, text });
      if (ts.isTemplateExpression(n)) for (const s of n.templateSpans) strings(s.expression);
    };
    const walk = (n: ts.Node): void => {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const e = n.expression;
        const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? `${e.expression.getText()}.${e.name.text}` : "";
        if (callees.has(name)) n.arguments?.forEach(strings);
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

/** ソース内で生成される診断コード文字列（`code: "x"` プロパティ、および `report("error", "x", …)` 形式の第 2 引数）をすべて収集する。 */
export function diagnosticCodes(root: string, files: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const file of files) {
    const sf = parseFile(join(root, file));
    const walk = (n: ts.Node): void => {
      if (ts.isPropertyAssignment(n) && n.name.getText() === "code" && ts.isStringLiteralLike(n.initializer)) out.add(n.initializer.text);
      if (ts.isCallExpression(n) && n.arguments.length >= 2) {
        const [a, b] = n.arguments;
        if (a && b && ts.isStringLiteralLike(a) && /^(error|warning|info)$/.test(a.text) && ts.isStringLiteralLike(b)) out.add(b.text);
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

/**
 * 行内テキスト置換の Quick Fix（`kind: "replace"`）を付与し得る診断コードと出現箇所のマップを AST から抽出する。
 * `kind: "replace"` の生成箇所から親ブロックへ遡って最初に見つかる診断コードを記録し、診断コードを持たないヘルパー関数（`hintFrom` 等）内で生成されている場合は呼び出し元へ遡って追跡する
 * （戻り値の `.hint` のみを取り出して `.fix` を使っていない呼び出し箇所は除外する）。
 */
export function replaceFixCodes(root: string, files: readonly string[]): Map<string, string[]> {
  const sources = files.map((file) => ({ file, sf: parseFile(join(root, file)) }));
  const codesIn = (n: ts.Node): Set<string> => {
    const out = new Set<string>();
    const walk = (m: ts.Node): void => {
      if (ts.isPropertyAssignment(m) && m.name.getText() === "code" && ts.isStringLiteralLike(m.initializer)) out.add(m.initializer.text);
      if (ts.isCallExpression(m) && m.arguments.length >= 2) {
        const [a, b] = m.arguments;
        if (a && b && ts.isStringLiteralLike(a) && /^(error|warning|info)$/.test(a.text) && ts.isStringLiteralLike(b)) out.add(b.text);
      }
      ts.forEachChild(m, walk);
    };
    walk(n);
    return out;
  };
  /** 診断コード → 検出箇所（`"ファイル:行"`）のリスト。 */
  const found = new Map<string, string[]>();
  const add = (code: string, where: string) => (found.get(code) ?? found.set(code, []).get(code)!).push(where);
  const seenHelpers = new Set<string>();
  const climb = (start: ts.Node, where: string): void => {
    for (let n: ts.Node | undefined = start.parent; n; n = n.parent) {
      if (ts.isFunctionDeclaration(n) && n.name) {
        // 関数本体内に診断コードがないヘルパー関数の場合は、その関数の全呼び出し箇所から遡る
        const name = n.name.text;
        if (seenHelpers.has(name)) return;
        seenHelpers.add(name);
        for (const { file, sf } of sources) {
          const visit = (m: ts.Node): void => {
            if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && m.expression.text === name) follow(m, `${where} ← ${file}:${sf.getLineAndCharacterOfPosition(m.getStart()).line + 1}`);
            ts.forEachChild(m, visit);
          };
          visit(sf);
        }
        return;
      }
      if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isObjectLiteralExpression(n) || ts.isCallExpression(n)) {
        const codes = codesIn(n);
        if (codes.size > 0) {
          for (const c of codes) add(c, where);
          return;
        }
      }
    }
  };
  /**
   * Quick Fix 生成ヘルパーの呼び出し式から、戻り値の `fix` が最終的に渡される診断生成箇所を追跡する。
   * 一旦ローカル変数に代入されている場合は、その変数をそのまま渡している箇所（引数、スプレッド展開、プロパティ値）および `.fix` 参照箇所を追跡し、`.hint` / `.message` のみの参照や条件判定のみの箇所は除外する。
   */
  function follow(call: ts.Expression, where: string): void {
    // 三項演算子、Null 合体演算子、括弧式などの内部にある場合は外側の式まで引き上げてから親を調べる
    while (ts.isConditionalExpression(call.parent) || ts.isParenthesizedExpression(call.parent) || ts.isAsExpression(call.parent) || ts.isNonNullExpression(call.parent) || (ts.isBinaryExpression(call.parent) && /^(\?\?|\|\|)$/.test(call.parent.operatorToken.getText()))) call = call.parent as ts.Expression;
    const parent = call.parent;
    if (ts.isPropertyAccessExpression(parent)) {
      if (parent.name.text === "fix") climb(parent, where);
      return;
    }
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      const variable = parent.name.text;
      let scope: ts.Node = parent;
      while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      const refs = (m: ts.Node): void => {
        if (ts.isIdentifier(m) && m.text === variable && m !== parent.name) {
          const up = m.parent;
          if (ts.isPropertyAccessExpression(up) && up.expression === m) {
            if (up.name.text === "fix") climb(up, where);
          } else if (ts.isSpreadAssignment(up) || ts.isSpreadElement(up) || ts.isPropertyAssignment(up) || ts.isShorthandPropertyAssignment(up) || (ts.isCallExpression(up) && up.arguments.includes(m as ts.Expression))) climb(m, where);
          else if (ts.isReturnStatement(up)) climb(m, where);
        }
        ts.forEachChild(m, refs);
      };
      refs(scope);
      return;
    }
    climb(call, where);
  }
  for (const { file, sf } of sources) {
    const visit = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n) && n.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "kind" && ts.isStringLiteralLike(p.initializer) && p.initializer.text === "replace" || (ts.isPropertyAssignment(p) && p.name.getText() === "kind" && ts.isAsExpression(p.initializer) && ts.isStringLiteralLike(p.initializer.expression) && p.initializer.expression.text === "replace"))) {
        climb(n, `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return found;
}
