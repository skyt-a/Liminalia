import { oldRange, type DiffHunk } from "./agent-diff.ts";

/**
 * AI 提案の内容について追加質問（相談）する際、プロンプト末尾に添付する差分テキストを生成する（UI 非依存モデル）。
 * 読み取り専用の相談エージェントは作業コピーを直接参照しないため、提案の差分ハンクを最大 `ATTACH_MAX` 文字まで整形してプロンプトに埋め込む。
 */

/** プロンプトに添付する差分テキストの最大文字数上限。 */
export const ATTACH_MAX = 6000;

/** ファイル別の差分ハンク群から unified diff 風の添付テキストを生成する（追加行 `+`、削除行 `-`、前後文脈行は先頭空白）。 */
export function diffAttachment(label: string, files: readonly { path: string; groups: readonly DiffHunk[] }[]): string {
  const out: string[] = [`以下は、${label} の変更です。この案について質問します。`];
  for (const f of files) {
    if (f.groups.length === 0) continue;
    out.push("", `[${f.path}]`);
    for (const g of f.groups) {
      out.push(`@@ ${g.from}〜${g.to} 行 @@`);
      for (const r of g.rows) out.push(`${r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}${r.text}`);
    }
  }
  return cut(out.join("\n"));
}

function cut(text: string): string {
  return text.length > ATTACH_MAX ? `${text.slice(0, ATTACH_MAX)}\n（以下は長いので省きました）` : text;
}

/** 質問本文の末尾に区切り線付きで添付テキストを結合する。 */
export function withAttachment(question: string, attach: string | null): string {
  return attach ? `${question}\n\n---\n${attach}` : question;
}

/** シナリオディレクトリ配下の `.lim` パスから拡張子なしのシナリオ名を取り出す（シナリオ以外のパスは `null`）。 */
export function scenarioFileOf(path: string, scenario: string): string | null {
  const head = `${scenario.replace(/\/+$/, "")}/`;
  return path.startsWith(head) && path.endsWith(".lim") && path.length > head.length + 4 ? path.slice(head.length, -4) : null;
}

/** 相談リクエストに指定する対象範囲（ファイル名・任意のシーン `label` または行範囲 `line`〜`to`）。 */
export interface AskTarget {
  file: string;
  line?: number;
  to?: number;
  label?: string;
}

/**
 * 提案に対する質問時のターゲット範囲を決定する。元の依頼にターゲットがあればそれを引き継ぎ、
 * なければ提案が変更した最初のシナリオファイルの変更前基準の行範囲を返す（シナリオ変更がない場合は `null`）。
 */
export function askTarget(target: AskTarget | undefined, files: readonly { path: string; groups: readonly DiffHunk[] }[], scenario: string): AskTarget | null {
  if (target) return target;
  for (const f of files) {
    const file = scenarioFileOf(f.path, scenario);
    const range = oldRange(f.groups);
    if (file && range) return { file, line: range.from, to: range.to };
  }
  return null;
}
