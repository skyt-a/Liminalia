/**
 * エラーを握り潰している catch 節を検出するカスタムリンター（scripts/lint.mjs の liminalia/noSilentCatch ルール）。
 * Biome の noEmptyBlockStatements は空ブロック（`catch {}`）のみを対象とするため、
 * `catch { return null; }` や `.catch(() => undefined)` のようにエラー値を使わず無視するケースをここで検査する。
 *
 * 検出対象: try-catch 節および Promise の `.catch(fn)` のうち、以下のいずれも満たさないもの。
 * - catch 引数のエラー値の参照（ログ出力、通知、型分岐、ラップして再スローなど）
 * - 例外の再スロー（throw）
 * - console.* または通知・ログ記録用関数（log, warn, report*, notify*, toast, tell*, fail, alert 等）の呼び出し
 * - 理由を説明するコメント（catch 行の 1 行前からハンドラ末尾までの範囲内）
 * 意図的に無視してよいケース（未存在ファイルのフォールバックや後片付け失敗の無視など）は、理由コメントを記載すれば検出対象外になる。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let tsMod;
const loadTs = () => (tsMod ??= require("typescript"));

const CACHE_VERSION = 1;
const SELF_MTIME = (() => {
  try {
    return statSync(fileURLToPath(import.meta.url)).mtimeMs;
  } catch {
    // 自身の更新時刻が読めない環境ではキャッシュ無効化キーを固定値にする
    return 0;
  }
})();

/** 検査対象のソースファイルを列挙する（ランタイム・Studio・CLI 本体のみ。テストやビルド・開発スクリプトは除外）。 */
export function sourceFiles(root) {
  const out = [];
  const skip = new Set(["node_modules", "test", "tests", "dev", "scripts", "fixtures", "dist", "out", "syntaxes", ".vite"]);
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name) && !e.name.startsWith(".")) walk(p);
      } else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) && !/\.d\.[cm]?ts$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
    }
  };
  const packages = join(root, "packages");
  for (const name of readdirSync(packages)) if (statSync(join(packages, name)).isDirectory()) walk(join(packages, name));
  return out.map((f) => relative(root, f).split("\\").join("/")).sort();
}

const REPORTER = /^(log|warn|error|report\w*|notify\w*|toast|tell\w*|fail|alert|logError|recordError)$/;

/** AST 解析後のソースから全コメントの開始オフセットを昇順で収集する（文字列リテラルやテンプレート内の "//" を誤検出しない）。 */
function commentStarts(ts, sf) {
  const text = sf.text;
  const out = [];
  const add = (pos) => out.push(pos);
  const visit = (node) => {
    const children = node.getChildren(sf);
    if (children.length === 0) {
      ts.forEachLeadingCommentRange(text, node.pos, add);
      ts.forEachTrailingCommentRange(text, node.end, add);
      return;
    }
    for (const c of children) visit(c);
  };
  visit(sf);
  return out.sort((a, b) => a - b);
}

/** ネストした関数定義の内部には入らずに子孫 AST ノードを走査し、条件 test を満たすノードがあるか返す。 */
function some(ts, node, test) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (test(n)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(n) && n !== node) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function calleeName(ts, call) {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return ts.isIdentifier(e.expression) && e.expression.text === "console" ? "console" : e.name.text;
  return null;
}

/** 単一ファイル内でエラーを黙殺している catch 箇所（1 始まりの行番号と形式）を検出して返す。 */
export function silentCatches(file, text) {
  // catch を含まないファイルは TypeScript パーサを呼ばずに終了する
  if (!text.includes("catch")) return [];
  const ts = loadTs();
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.(ts|mts|cts)$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const lineStart = (pos) => {
    const { line } = sf.getLineAndCharacterOfPosition(pos);
    return sf.getPositionOfLineAndCharacter(Math.max(0, line - 1), 0);
  };
  // コメント走査はサイレント候補が見つかったときだけ遅延計算する
  let comments = null;
  const hasComment = (start, end) => {
    comments ??= commentStarts(ts, sf);
    // comments は昇順なので二分探索で範囲内を探す
    let lo = 0;
    let hi = comments.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (comments[mid] < start) lo = mid + 1;
      else hi = mid;
    }
    return lo < comments.length && comments[lo] < end;
  };
  const silent = (binding, body, at) => {
    if (binding && !ts.isIdentifier(binding)) return false;
    const name = binding?.text;
    if (name && some(ts, body, (n) => ts.isIdentifier(n) && n.text === name && n !== binding)) return false;
    if (some(ts, body, (n) => ts.isThrowStatement(n))) return false;
    if (some(ts, body, (n) => ts.isCallExpression(n) && (calleeName(ts, n) === "console" || REPORTER.test(calleeName(ts, n) ?? "")))) return false;
    if (hasComment(lineStart(at), body.end)) return false;
    return true;
  };
  const visit = (node) => {
    if (ts.isCatchClause(node)) {
      if (silent(node.variableDeclaration?.name, node.block, node.getStart(sf))) out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, form: "catch" });
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "catch" && node.arguments.length === 1) {
      const fn = node.arguments[0];
      if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && silent(fn.parameters[0]?.name, fn.body, node.expression.name.getStart(sf))) {
        out.push({ line: sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf)).line + 1, form: ".catch" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** リポジトリのすべて（または onlyFiles に含まれるファイルだけ）の診断。mtime+size キャッシュで未変更ファイルの再解析を省く。 */
export function silentCatchDiagnostics(root, onlyFiles = null) {
  const cachePath = join(root, "node_modules/.cache/liminalia-silent-catch.json");
  let prev = {};
  try {
    if (existsSync(cachePath)) {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
      if (parsed?.version === CACHE_VERSION && parsed?.selfMtime === SELF_MTIME && parsed.files) prev = parsed.files;
    }
  } catch {
    // キャッシュ破損時は空から再構築する
    prev = {};
  }
  const next = onlyFiles ? { ...prev } : {};
  let dirty = false;
  const allFiles = onlyFiles ? [...onlyFiles].filter((p) => p.startsWith("packages/") && /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(p) && !/\.d\.[cm]?ts$/.test(p) && !/\.test\./.test(p) && !/(^|\/)(node_modules|test|tests|dev|scripts|fixtures|dist|out|syntaxes|\.vite)\//.test(p) && existsSync(join(root, p))).sort() : sourceFiles(root);
  const out = [];
  for (const path of allFiles) {
    const abs = join(root, path);
    const st = statSync(abs);
    const hit = prev[path];
    let list;
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      list = hit.items;
    } else {
      list = silentCatches(path, readFileSync(abs, "utf8"));
      dirty = true;
    }
    next[path] = { mtimeMs: st.mtimeMs, size: st.size, items: list };
    for (const c of list) {
      out.push({
        category: "lint/liminalia/noSilentCatch",
        location: { path, start: { line: c.line } },
        message: c.form === "catch" ? "失敗を使わずに捨てる catch です。理由をコメントに書くか、記録して知らせます" : "失敗を使わずに捨てる .catch です。理由をコメントに書くか、記録して知らせます",
      });
    }
  }
  if (dirty || (!onlyFiles && Object.keys(prev).length !== allFiles.length)) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify({ version: CACHE_VERSION, selfMtime: SELF_MTIME, files: next }));
    } catch {
      // キャッシュ書き込み失敗は lint 結果に影響しないため無視する
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const root = process.argv[2] ?? process.cwd();
  const all = silentCatchDiagnostics(root);
  const per = {};
  for (const d of all) per[d.location.path] = (per[d.location.path] ?? 0) + 1;
  if (process.argv.includes("--list")) for (const d of all) console.log(`${d.location.path}:${d.location.start.line}`);
  else for (const [f, n] of Object.entries(per).sort((a, b) => b[1] - a[1])) console.log(`${n}\t${f}`);
  console.log(`合わせて ${all.length} 件`);
}
