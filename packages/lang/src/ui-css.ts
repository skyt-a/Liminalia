import type { Diagnostic } from "./ast.ts";

/**
 * プロジェクトのカスタム CSS（liminalia.json の ui.css）のパス解決・検証・ルール編集。
 * プロジェクトルートからの相対パスで列挙された CSS ファイルを、Web プレイヤーがテーマおよびプラグイン CSS の後に読み込む。
 * エンジン標準の CSS は `@layer liminalia` 内に配置されているため、プロジェクト側のレイヤー外 CSS は詳細度を競わずに優先適用される。
 *
 * 外部リソース参照の制限: CSS ファイル自身のパスも CSS 内の `url()` や `@import` も、プロジェクトディレクトリ内を指す相対パス
 * （`../` を含んでもよいがプロジェクトルートより上へは出ない）または `data:` URI のみ許可する。`http:` 等の外部 URL や `/` 始まりの絶対パスは
 * エクスポート成果物に含まれず、出力ゲームの Content-Security-Policy でもブロックされるため、`lim check` でエラー／警告として報告する。
 *
 * Studio の画面デザインタブでコンポーネント単位のスタイルを変更する際は、`セレクタ { プロパティ: 値; }` 形式の 1 行ルールを追記・更新する（setCssRule）。
 */

/** `ui.css` が未設定の際に Studio が自動生成して `ui.css` に追加するデフォルトの CSS ファイルパス。 */
export const UI_CSS_DEFAULT = "ui/screens.css";

/** `ui.css` から有効な CSS ファイルパス一覧を抽出する（形式不正のエントリは checkUi 側で報告するためここでは除外する）。 */
export function uiCssFiles(ui: unknown): string[] {
  const list = ui && typeof ui === "object" ? (ui as { css?: unknown }).css : undefined;
  return Array.isArray(list) ? list.filter((f): f is string => typeof f === "string" && uiCssPathProblem(f) === null) : [];
}

/** `ui.css` の個別パス文字列を検証し、不正な場合はエラー理由のメッセージ断片を返す（正常なら null）。プロジェクト内の `.css` への `/` 区切り相対パスのみ許可する。 */
export function uiCssPathProblem(path: string): string | null {
  if (path === "" || !/\.css$/i.test(path)) return "は .css のファイルを書きます";
  if (path.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || normalizeInside(path) === null) return "はプロジェクトフォルダの中のファイルを、プロジェクトフォルダからの相対パスで書きます";
  return null;
}

/** プロジェクトルート基準の `/` 区切りパスを正規化（`.` と `..` を解決）する。プロジェクトルートより上に出る場合は null を返す。 */
function normalizeInside(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length > 0 ? out.join("/") : null;
}

/** CSS 内の `url()` または `@import` による参照情報（line は 1 始まり）。 */
export interface CssReference {
  kind: "url" | "import";
  value: string;
  line: number;
}

/** CSS の構文エラー情報（閉じられていないコメント、文字列リテラル、波括弧、丸括弧）。 */
export interface CssSyntaxProblem {
  line: number;
  reason: "comment" | "string" | "brace" | "paren";
}

/**
 * CSS テキストを字句走査し、`url()` と `@import` の参照一覧および未閉鎖の括弧・引用符・コメントを検出する（コメント・文字列リテラル内の記述は除外）。
 * 個々のプロパティ文法までは検証しない（ブラウザは未知の宣言のみを無視するため、画面全体のスタイルが壊れる未閉鎖エラーのみを検査する）。
 */
export function scanCss(text: string): { references: CssReference[]; problem: CssSyntaxProblem | null } {
  const references: CssReference[] = [];
  let line = 1;
  let i = 0;
  const braces: number[] = [];
  const parens: number[] = [];
  const n = text.length;
  /** 引用符で囲まれた文字列リテラルを読み取り、エスケープ解決後の内容を返す（閉じ引用符がない場合は null）。 */
  const readString = (): string | null => {
    const quote = text[i]!;
    let out = "";
    i++;
    while (i < n) {
      const c = text[i]!;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === "\n") return null;
      if (c === quote) {
        i++;
        return out;
      }
      out += c;
      i++;
    }
    return null;
  };
  const skipSpace = () => {
    while (i < n && /\s/.test(text[i]!)) {
      if (text[i] === "\n") line++;
      i++;
    }
  };
  while (i < n) {
    const c = text[i]!;
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return { references, problem: { line, reason: "comment" } };
      for (let k = i; k < end; k++) if (text[k] === "\n") line++;
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const at = line;
      if (readString() === null) return { references, problem: { line: at, reason: "string" } };
      continue;
    }
    if (c === "{") braces.push(line);
    else if (c === "}") {
      if (braces.pop() === undefined) return { references, problem: { line, reason: "brace" } };
    } else if (c === "(") parens.push(line);
    else if (c === ")") {
      if (parens.pop() === undefined) return { references, problem: { line, reason: "paren" } };
    }
    // url(...) の解析（引用符なしの場合は閉じ丸括弧までを値とする）
    if ((c === "u" || c === "U") && /^url\(/i.test(text.slice(i, i + 4)) && !/[\w-]/.test(text[i - 1] ?? "")) {
      const at = line;
      i += 4;
      skipSpace();
      let value: string | null;
      if (text[i] === '"' || text[i] === "'") value = readString();
      else {
        const end = text.indexOf(")", i);
        if (end < 0) return { references, problem: { line: at, reason: "paren" } };
        value = text.slice(i, end).trim();
        i = end;
      }
      if (value === null) return { references, problem: { line: at, reason: "string" } };
      skipSpace();
      if (text[i] !== ")") return { references, problem: { line: at, reason: "paren" } };
      i++;
      references.push({ kind: "url", value, line: at });
      continue;
    }
    // @import "x.css" の解析（@import url(...) 形式は上の url(...) 分岐で処理される）
    if (c === "@" && /^@import\b/i.test(text.slice(i, i + 8))) {
      const at = line;
      i += 7;
      skipSpace();
      if (text[i] === '"' || text[i] === "'") {
        const value = readString();
        if (value === null) return { references, problem: { line: at, reason: "string" } };
        references.push({ kind: "import", value, line: at });
      }
      continue;
    }
    i++;
  }
  if (braces.length > 0) return { references, problem: { line: braces[braces.length - 1]!, reason: "brace" } };
  if (parens.length > 0) return { references, problem: { line: parens[parens.length - 1]!, reason: "paren" } };
  return { references, problem: null };
}

/**
 * CSS ファイル（プロジェクトルートからの相対パス）内の参照先文字列を解決する。
 * 空文字、`#`（SVG フラグメント参照）、`data:` URI は検証不要（`skip`）、外部 URL や `/` 始まり・プロジェクトルート外への参照は `outside`、
 * それ以外はクエリ・ハッシュを除去したプロジェクトルートからの正規化パス（`path`）を返す。
 */
export function resolveCssReference(cssFile: string, value: string): { skip: true } | { outside: true } | { path: string } {
  const v = value.trim();
  if (v === "" || v.startsWith("#") || /^data:/i.test(v)) return { skip: true };
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith("/") || v.startsWith("\\")) return { outside: true };
  const bare = v.replace(/[?#].*$/, "");
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // パーセントエンコーディングが不正な場合は未デコードのままパス解決を試みる（存在しなければ ui-css-asset で報告される）
  }
  const dir = cssFile.includes("/") ? cssFile.slice(0, cssFile.lastIndexOf("/")) : "";
  const path = normalizeInside(dir ? `${dir}/${decoded}` : decoded);
  return path === null ? { outside: true } : { path };
}

/**
 * CSS 内の `url()` および `@import "…"` のうち、プロジェクト内ファイルを指すパスをコールバック `to` が返す URL に書き換える（`data:` や外部参照は維持）。
 * バンドラ（Vite）を介さず直接 CSS を配信する環境（モバイル版 Studio のプレビューなど）で使用する。
 */
export function rewriteCssReferences(text: string, cssFile: string, to: (path: string) => string): string {
  const swap = (value: string): string | null => {
    const r = resolveCssReference(cssFile, value);
    return "path" in r ? to(r.path) : null;
  };
  return text
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (m, _q: string, value: string) => {
      const url = swap(value);
      return url === null ? m : `url(${JSON.stringify(url)})`;
    })
    .replace(/@import\s+(["'])([^"']*)\1/gi, (m, _q: string, value: string) => {
      const url = swap(value);
      return url === null ? m : `@import ${JSON.stringify(url)}`;
    });
}

/** プロジェクトディレクトリ内のファイルを読み取るインターフェース（パスはプロジェクトルートからの `/` 区切り相対パス）。 */
export interface ProjectFiles {
  /** ファイルのテキスト内容を返す（存在しない・読み取れない場合は null）。 */
  text(path: string): string | null;
  exists(path: string): boolean;
}

const REASONS: Record<CssSyntaxProblem["reason"], string> = {
  comment: "閉じていないコメントがあります",
  string: "閉じていない引用符があります",
  brace: "波括弧の数が合いません",
  paren: "丸括弧の数が合いません",
};

/**
 * プロジェクトのカスタム CSS（`ui.css`）を検証する。
 * 参照先ファイルの欠落（`ui-css-missing`: liminalia.json 側で報告）、構文の未閉鎖エラー（`ui-css-syntax`）、
 * `url()` / `@import` 先のアセット欠落（`ui-css-asset`）、プロジェクト外参照（`ui-css-outside`）を検出し、CSS 内の問題は該当 CSS ファイルの行番号で報告する。
 */
export function checkUiCss(ui: unknown, files: ProjectFiles): Diagnostic[] {
  const out: Diagnostic[] = [];
  const list = ui && typeof ui === "object" ? (ui as { css?: unknown }).css : undefined;
  if (!Array.isArray(list)) return out;
  const seen = new Set<string>();
  /** CSS ファイルを再帰的に検証する（`@import` チェーンを含め同一ファイルは 1 回のみ検査）。 */
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = files.text(file);
    if (text === null) return;
    const { references, problem } = scanCss(text);
    if (problem) out.push({ severity: "error", code: "ui-css-syntax", message: `CSS を読めません（${REASONS[problem.reason]}）`, file, line: problem.line, hint: "閉じていない括弧やコメントを閉じてください" });
    for (const ref of references) {
      const r = resolveCssReference(file, ref.value);
      if ("skip" in r) continue;
      if ("outside" in r) {
        out.push({ severity: "error", code: "ui-css-outside", message: `${ref.value} はプロジェクトの外を指しています（プロジェクトの CSS からは、プロジェクトフォルダの中のファイルか data: だけを読み込めます）`, file, line: ref.line, hint: "素材をプロジェクトフォルダの中に置き、CSS ファイルからの相対パスで書いてください" });
        continue;
      }
      if (!files.exists(r.path)) {
        out.push({ severity: "error", code: "ui-css-asset", message: `${ref.value} がありません（${r.path}）`, file, line: ref.line, hint: "パスを修正するか、ファイルを置いてください" });
        continue;
      }
      if (ref.kind === "import" || /\.css$/i.test(r.path)) visit(r.path);
    }
  };
  list.forEach((f, i) => {
    if (typeof f !== "string" || uiCssPathProblem(f) !== null) return;
    const path = normalizeInside(f)!;
    if (!files.exists(path)) {
      out.push({ severity: "error", code: "ui-css-missing", message: `ui.css[${i}] の ${f} がありません`, file: "liminalia.json", line: 1, hint: `${f} を作るか、ui.css から外してください` });
      return;
    }
    visit(path);
  });
  return out;
}

// ---- Studio の UI エディタが出力する 1 行ルール（`セレクタ { プロパティ: 値; }`）の読み書き ----

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 単一プロパティのみを持つ 1 行 CSS ルール（例: `.lm-menu { color: #fff; }`）にマッチする正規表現を返す（キャプチャ 1: 先頭 BOM、キャプチャ 2: 値）。 */
function ruleLine(selector: string, property: string): RegExp {
  const sel = selector.trim().split(/\s+/).map(escapeRe).join("\\s+");
  return new RegExp(`^(\uFEFF?)[ \\t]*${sel}[ \\t]*\\{[ \\t]*${escapeRe(property)}[ \\t]*:[ \\t]*([^;{}\\n]*?)[ \\t]*;?[ \\t]*\\}[ \\t]*$`, "m");
}

/** 指定したセレクタとプロパティに対応する 1 行 CSS ルールの設定値を取得する（該当行がなければ undefined）。 */
export function cssRuleValue(text: string, selector: string, property: string): string | undefined {
  return ruleLine(selector, property).exec(text)?.[2];
}

/**
 * 指定したセレクタとプロパティの 1 行 CSS ルールを更新する。既存の該当行があれば置換し（`value` が undefined なら行ごと削除）、なければ末尾に追記する。
 * ユーザーが手動で記述した他の CSS ルール行は変更しない。
 */
export function setCssRule(text: string, selector: string, property: string, value: string | undefined): string {
  const re = ruleLine(selector, property);
  const line = value === undefined ? null : `${selector.trim()} { ${property}: ${value.trim()}; }`;
  const m = re.exec(text);
  if (m) {
    if (line !== null) return text.slice(0, m.index) + m[1] + line + text.slice(m.index + m[0].length);
    // 該当行を改行コード（CRLF の場合は \r\n）ごと削除する
    const after = m.index + m[0].length;
    const end = text.startsWith("\r\n", after) ? after + 2 : text[after] === "\n" ? after + 1 : after;
    return text.slice(0, m.index) + m[1] + text.slice(end);
  }
  if (line === null) return text;
  // 追記する行の改行コードは既存ファイルに合わせる（CRLF ファイルに LF を混在させない）
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = text === "" || text.endsWith("\n") ? text : `${text}${eol}`;
  return `${body}${line}${eol}`;
}

/** Studio の UI エディタから適用する単一 CSS プロパティの編集内容（`value` が undefined の場合はルールを削除）。 */
export interface CssRuleEdit {
  selector: string;
  property: string;
  value?: string | undefined;
}

/** 複数の CSS プロパティ編集を順番に適用した CSS テキストを返す。 */
export function setCssRules(text: string, edits: readonly CssRuleEdit[]): string {
  return edits.reduce((t, e) => setCssRule(t, e.selector, e.property, e.value), text);
}
