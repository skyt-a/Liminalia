import type { Diagnostic, IgnoreDirective, Script, Severity } from "./ast.ts";

/**
 * 診断コードごとに重要度（severity）を変更する設定（liminalia.json の check.severity）。"off" を指定するとその診断を出力しない。
 * 変更対象は warning と info のみ（error は実行やエクスポートに支障するため無効化・降格できない）。warning を "error" に昇格させると lim check を失敗させられる。
 *
 * ```json
 * "check": { "severity": { "single-ellipsis": "off", "unused-label": "warning", "unknown-speaker": "error" } }
 * ```
 */
export type SeverityLevel = Severity | "off";
export type SeverityConfig = Record<string, SeverityLevel>;

export const SEVERITY_LEVELS: readonly SeverityLevel[] = ["error", "warning", "info", "off"];

export interface SuppressOptions {
  /** シナリオ一覧（ファイル名 → AST の ignores）。シナリオ内の `// lim-ignore` ディレクティブ参照用。 */
  scripts?: ReadonlyMap<string, Pick<Script, "ignores">> | Iterable<readonly [string, Pick<Script, "ignores">]>;
  /** liminalia.json の check.severity 設定値（不正なエントリは無視し、有効な設定のみ適用する）。 */
  severity?: unknown;
  /**
   * どの診断も抑制しなかった未使用の `lim-ignore` を情報診断（unused-ignore）として報告するかどうか。
   * 単一ファイル検査ではファイル横断の診断が含まれず誤判定になるため、プロジェクト全体チェック時のみ true にする。
   */
  reportUnused?: boolean;
  /** 別パスの検査でのみ発生する外部診断コード集合（unused-ignore の未使用判定から除外する）。 */
  externalCodes?: ReadonlySet<string>;
}

/** check.severity から有効な設定エントリのみを抽出したマップ（診断コード → 重要度）を返す。 */
export function severityConfig(raw: unknown): Map<string, SeverityLevel> {
  const out = new Map<string, SeverityLevel>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [code, level] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof level === "string" && (SEVERITY_LEVELS as readonly string[]).includes(level)) out.set(code, level as SeverityLevel);
  }
  return out;
}

/** check.severity の設定形式を検証し、不正があれば liminalia.json 1 行目の bad-config 診断を返す。 */
export function checkSeverityConfig(raw: unknown): Diagnostic[] {
  if (raw === undefined) return [];
  const out: Diagnostic[] = [];
  const at = { file: "liminalia.json", line: 1 };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    out.push({ severity: "error", code: "bad-config", message: "check.severity は 診断の code → 重さ（error、warning、info、off）の形で書きます", messageEn: "Write check.severity as diagnostic code → level (error, warning, info, off)", hint: '"severity": { "single-ellipsis": "off" }', ...at });
    return out;
  }
  for (const [code, level] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof level === "string" && (SEVERITY_LEVELS as readonly string[]).includes(level)) continue;
    out.push({ severity: "error", code: "bad-config", message: `check.severity の ${code} の重さ ${JSON.stringify(level)} は使えません（error、warning、info、off のどれか）`, messageEn: `The level ${JSON.stringify(level)} for ${code} in check.severity isn't valid (use error, warning, info, or off)`, ...at });
  }
  return out;
}

/**
 * 診断リストにシナリオ内の `// lim-ignore` ディレクティブと liminalia.json の `check.severity` を適用してフィルタ・重要度変換を行う（lim check、Studio、VS Code 拡張の最終段で使用）。
 * - `// lim-ignore コード…` は直後の非コメント行、`// lim-ignore-file コード…` はファイル全体で指定コードの warning / info を抑制する（コード省略時は全 warning / info を抑制）
 * - `check.severity` は診断コード単位で重要度を変更する（`"off"` で出力抑制）
 * いずれの手段でも error レベルの診断は抑制・降格できない。
 */
export function suppressDiagnostics<T extends Diagnostic>(diagnostics: readonly T[], o: SuppressOptions = {}): (T | Diagnostic)[] {
  const levels = severityConfig(o.severity);
  const scripts: Iterable<readonly [string, Pick<Script, "ignores">]> = o.scripts ?? [];
  /** ファイルごとの無視ディレクティブ一覧（used は 1 件以上の診断を抑制したか、error は error 診断の抑制を試みたか）。 */
  const byFile = new Map<string, (IgnoreDirective & { used: boolean; error: boolean })[]>();
  for (const [file, script] of scripts) {
    if (script.ignores && script.ignores.length > 0) byFile.set(file, script.ignores.map((i: IgnoreDirective) => ({ ...i, used: false, error: false })));
  }
  if (levels.size === 0 && byFile.size === 0) return [...diagnostics];
  const out: (T | Diagnostic)[] = [];
  for (const d of diagnostics) {
    const directives = byFile.get(d.file);
    if (directives) {
      const hits = directives.filter((i) => (i.target === "file" || i.target === d.line) && (i.codes.length === 0 || i.codes.includes(d.code)));
      if (hits.length > 0) {
        if (d.severity === "error") {
          for (const h of hits) if (h.codes.length > 0) h.error = true;
        } else {
          for (const h of hits) h.used = true;
          continue;
        }
      }
    }
    const level = d.severity === "error" ? undefined : levels.get(d.code);
    if (level === "off") continue;
    out.push(level && level !== d.severity ? { ...d, severity: level } : d);
  }
  if (o.reportUnused) {
    for (const [file, directives] of byFile) {
      for (const i of directives) {
        if (i.used) continue;
        if (i.codes.some((code) => o.externalCodes?.has(code))) continue;
        const what = i.codes.length > 0 ? i.codes.join(" ") : "";
        out.push({
          severity: "info",
          code: "unused-ignore",
          message: i.error
            ? `lim-ignore ではエラーを非表示にできません（${what}）`
            : i.target === "file"
              ? what
                ? `この lim-ignore-file（${what}）で非表示にする診断がファイルにありません`
                : "この lim-ignore-file で非表示にする診断がファイルにありません"
              : what
                ? `この lim-ignore（${what}）で非表示にする診断が次の行にありません`
                : "この lim-ignore で非表示にする診断が次の行にありません",
          file,
          line: i.line,
          hint: i.error ? "エラーは修正します。このコメントは削除します" : "不要であればこのコメントを削除します。code の綴りも確認します",
          fix: { kind: "delete-line", text: i.text },
        });
      }
    }
  }
  return out;
}

/** 直後の行を対象とする `// lim-ignore …` コメント行の正規表現。 */
const LINE_IGNORE = /^(\s*)\/\/\s*lim-ignore(?:\s+(.*))?$/;

/**
 * 指定行（1 始まり）で特定の診断コードを抑制するためのテキスト編集を生成する（Studio のクイックフィックス「この行では表示しない」用）。
 * 直前行が既存の `// lim-ignore` であればそこにコードを追記し、なければ同じインデントで `// lim-ignore <code>` 行を直前に挿入する。
 * row は編集対象行（1 始まり）、before は編集前の行テキスト、text は置換後のテキスト（行挿入時は改行を含む）。既に抑制済みの場合は null を返す。
 */
export function ignoreLineEdit(rows: readonly string[], line: number, code: string): { row: number; before: string; text: string } | null {
  const target = rows[line - 1];
  if (target === undefined) return null;
  const above = line >= 2 ? rows[line - 2]! : null;
  const m = above === null ? null : LINE_IGNORE.exec(above.replace(/\r$/, ""));
  if (m && above !== null) {
    const codes = (m[2] ?? "").split(/[\s,、]+/).filter((c) => c !== "");
    // コード指定なしの lim-ignore は既に全診断を抑制している
    if (codes.length === 0 || codes.includes(code)) return null;
    const cr = above.endsWith("\r") ? "\r" : "";
    return { row: line - 1, before: above, text: `${above.slice(0, above.length - cr.length).replace(/\s+$/, "")} ${code}${cr}` };
  }
  const indent = /^[ \t]*/.exec(target)![0];
  const newline = target.endsWith("\r") ? "\r\n" : "\n";
  return { row: line, before: target, text: `${indent}// lim-ignore ${code}${newline}${target}` };
}
