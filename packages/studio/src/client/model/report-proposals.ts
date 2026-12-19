import { isConsult, type TaskRecord } from "@liminalia/editor/agent-types";
import { parseBlocks, type Block } from "../agent-text.tsx";
import { isScenarioCodeLang, proposalTargetOf, type ProposalTarget } from "./consult.ts";

/**
 * AI のテキスト回答（作業コピーを直接編集していないレポートや相談回答）から、
 * エディタ上で切り替えて差分プレビュー・適用できるシナリオ書き換え候補（複数案）を抽出する。
 *
 * - ```lim 等のコードブロック（「変更前」等のブロックは除外）
 * - 番号付きリストや見出しの直後に並ぶ引用ブロック（> ...、「変更前」等は除外）
 */

export interface ReportProposalOption {
  /** 0 始まりの候補インデックス。 */
  index: number;
  /** 直前の見出しやリスト項目から抽出した短い案タイトル（該当なしは ""）。 */
  title: string;
  /** 置換・挿入に使用するシナリオコード本文。 */
  code: string;
}

const MAX_REPORT_OPTIONS = 8;

/** 変更前・元の行を示す見出しラベル（提案候補から除外するためのパターン）。 */
const BEFORE_LABEL = /^(?:変更前|修正前|元の(?:行|文|台詞|テキスト)|現在(?:の(?:行|文|台詞))?|(?:before|original)\b)/i;

/** 対象ブロックの直前にある見出し・リスト項目・短文段落から案のラベルを抽出する。 */
function labelBefore(blocks: readonly Block[], at: number): string {
  const prev = blocks[at - 1];
  if (!prev) return "";
  let raw = "";
  if (prev.kind === "heading") raw = prev.text;
  else if (prev.kind === "list") raw = prev.items.at(-1) ?? "";
  else if (prev.kind === "para") {
    const lastLine = prev.text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .at(-1);
    if (lastLine && lastLine.length <= 120) raw = lastLine;
  }
  return raw
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^(?:案\s*[A-Za-z0-9０-９一二三四五]+|Option\s*\d+|パターン\s*\d+|\d+[.)．]|[①-⑩])\s*[:：\-—・]?\s*/i, "")
    .replace(/[:：]\s*$/, "")
    .trim();
}

/** 引用ブロックがシナリオ書き換え候補として妥当か判定する。 */
function looksLikeQuoteOption(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return false;
  // 見出しや箇条書きのみで構成される引用ブロックは解説文とみなして除外する
  if (lines.every((l) => /^#{1,6}\s+/.test(l) || /^[-*+]\s+/.test(l))) return false;
  return true;
}

/** 回答の Markdown から切り替え可能な書き換え案のリストを抽出する。 */
export function extractReportProposals(markdown: string): ReportProposalOption[] {
  if (!markdown.trim()) return [];
  const blocks = parseBlocks(markdown);

  const codeOptions: { title: string; code: string }[] = [];
  const quoteOptions: { title: string; code: string }[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.kind === "code" && isScenarioCodeLang(b.lang ?? "")) {
      const code = b.text.replace(/\r\n?/g, "\n").trim();
      if (!code) continue;
      const title = labelBefore(blocks, i);
      if (BEFORE_LABEL.test(title)) continue;
      codeOptions.push({ title, code });
    } else if (b.kind === "quote" && looksLikeQuoteOption(b.text)) {
      const code = b.text.replace(/\r\n?/g, "\n").trim();
      const title = labelBefore(blocks, i);
      if (BEFORE_LABEL.test(title)) continue;
      quoteOptions.push({ title, code });
    }
  }

  // 複数案の ```lim コードブロックを最優先し、無ければ 2 件以上の引用ブロック案、それも無ければ単一の ```lim コードブロックを採用する
  const picked = codeOptions.length >= 2 ? codeOptions : quoteOptions.length >= 2 ? quoteOptions : codeOptions.length === 1 ? codeOptions : [];
  return picked.slice(0, MAX_REPORT_OPTIONS).map((o, index) => ({ index, title: o.title.slice(0, 60), code: o.code }));
}

/** 回答本文中に明記された `<file>.lim の <N>[〜<M>] 行目` または `<file>.lim:<N>` 表記から適用先を抽出する。 */
export function mentionedProposalTarget(markdown: string, fallbackFile?: string): ProposalTarget | null {
  const m = /(?:scenario\/)?([\w/-]+)\.lim(?:\s*の\s*|\s*[:：]\s*|\s+)(\d+)(?:\s*[〜~\-–]\s*(\d+))?\s*行?/.exec(markdown);
  if (m) {
    const file = m[1]!;
    const from = Number(m[2]);
    const to = m[3] ? Math.max(from, Number(m[3])) : from;
    if (from >= 1) return { file, from, to };
  }
  if (fallbackFile) {
    const lineOnly = /(\d+)(?:\s*[〜~\-–]\s*(\d+))?\s*行目/.exec(markdown);
    if (lineOnly) {
      const from = Number(lineOnly[1]);
      const to = lineOnly[2] ? Math.max(from, Number(lineOnly[2])) : from;
      if (from >= 1) return { file: fallbackFile, from, to };
    }
  }
  return null;
}

/** レポート・相談回答の提案適用先を決定する（タスクに行指定が無ければ回答本文の行番号表記から補完する）。 */
export function resolveReportProposalTarget(
  task: Pick<TaskRecord, "stage" | "target" | "targets" | "consult" | "events">,
  markdown: string,
  scene: (file: string, label: string) => { from: number; to: number } | null,
): ProposalTarget | null {
  const direct = proposalTargetOf(task, scene);
  // 相談の選択元（consult.source）や明示的な行範囲ターゲットがあればそのまま採用する
  const hasExplicitLine = isConsult(task) ? !!task.consult?.source : !!(task.target?.line || task.targets?.some((t) => t.kind === "lines"));
  if (direct && hasExplicitLine) return direct;
  // シーン全体指定やスコープ未指定の場合、回答本文に具体的な行番号が明記されていればそちらを優先する
  const mentioned = mentionedProposalTarget(markdown, direct?.file ?? task.target?.file);
  return mentioned ?? direct;
}
