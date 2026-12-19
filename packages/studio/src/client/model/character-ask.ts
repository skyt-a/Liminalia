import { characterOf, type AgentPick, type CharacterAsk } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../../protocol.ts";
import { escapeText, speakerOf, withSaid } from "../../model/lim-lines.ts";

/**
 * 「キャラクターに聞く」機能（`docs/design/ai-mode.md`）の UI 非依存モデル。
 * キャラクターに渡す物語知識の範囲、質問対象行の再特定、回答台詞からのシナリオ提案生成、初期エージェント選択を担う（リアクティブ状態は `agent-character-state.ts`）。
 */

/**
 * キャラクターに渡す物語知識の範囲。`none` は過去台詞と制作メモのみ（本編展開は渡さない）、それ以外は指定 `line` 行の手前までの展開を渡す（`line >= 2`、例: 「68 行まで」は `line = 69`）。
 * `how` は範囲の決定方法（ラジオ選択 UI 用、履歴レコードからの復元時は `"pick"`）。
 */
export type CharacterRange = { how: "none" } | { how: "selected" | "cursor" | "pick"; file: string; line: number };

/** 質問の起点となった対象行範囲と質問時点の本文テキスト。 */
export interface AskedLine {
  file: string;
  from: number;
  to: number;
  text: string;
}

/** 物語知識範囲の終端行番号（「68 行まで」の `68`、`none` 時は `null`）を返す。 */
export const rangeEnd = (range: CharacterRange): number | null => (range.how === "none" ? null : range.line - 1);

/** 指定行の手前までを物語知識範囲に設定可能か判定する（1行目の手前には行が存在しないため `line >= 2`）。 */
export const rangeable = (line: number): boolean => line >= 2;

/** 保存レコードの知識範囲情報を `CharacterRange` に変換する（決定元の区別は持たないため `"pick"` として扱う）。 */
export function rangeOf(ask: CharacterAsk | null): CharacterRange {
  return ask?.until ? { how: "pick", file: ask.until.file, line: ask.until.line } : { how: "none" };
}

/** 2つの知識範囲が実質的に同じ終端位置を指しているか判定する（`how` の違いは無視）。 */
export function sameRange(a: CharacterRange, b: CharacterRange): boolean {
  if (a.how === "none" || b.how === "none") return a.how === b.how;
  return a.file === b.file && a.line === b.line;
}

/** タスクレコードから質問対象行情報を復元する（相談は `consult.source`、依頼は `target` を参照、なければ `null`）。 */
export function askedOf(t: Pick<AgentTaskView, "consult" | "target">): AskedLine | null {
  const s = t.consult?.source;
  if (s) return { file: s.file, from: s.from, to: s.to, text: s.expect };
  const tgt = t.target;
  if (tgt && tgt.line !== undefined) return { file: tgt.file, from: tgt.line, to: tgt.to ?? tgt.line, text: tgt.text ?? "" };
  return null;
}

/** タスクレコードで使用されたエージェントとオプションを抽出し、再質問用に返す。 */
export const pickOf = (t: Pick<AgentTaskView, "agent">): AgentPick => ({ id: t.agent.id, ...(t.agent.options ? { options: t.agent.options } : {}) });

/** キャラクターの回答から抽出された提案台詞行配列を返す（なければ空配列）。 */
export const sayOf = (t: Pick<AgentTaskView, "consult">): readonly string[] => t.consult?.result?.say ?? [];

/** タスクレコードが「キャラクターに聞く」の対話タスクか判定する。 */
export const isCharacterTask = (t: Pick<AgentTaskView, "stage" | "consult" | "character">): boolean => characterOf(t) !== null;

/**
 * 質問対象だった行範囲を現在のシナリオ本文から再特定する。元の行位置のテキストが一致すればそのまま返し、
 * 行挿入等でずれていれば同一テキストの最近傍位置を返す。テキスト自体が編集済みなら元の行番号を維持する。
 */
export function locateAsked(asked: AskedLine, lines: readonly string[]): AskedLine {
  const n = asked.to - asked.from + 1;
  const at = (i: number) => i >= 0 && i + n <= lines.length && lines.slice(i, i + n).join("\n") === asked.text;
  const want = asked.from - 1;
  if (at(want)) return asked;
  let best = -1;
  for (let i = 0; i + n <= lines.length; i++) if (at(i) && (best < 0 || Math.abs(i - want) < Math.abs(best - want))) best = i;
  return best < 0 ? asked : { ...asked, from: best + 1, to: best + n };
}

/** 質問対象行が移動した行数分だけ同一ファイル内の物語知識範囲もシフトし、対象行直前までの相対関係を維持する。 */
export function shiftRange(range: CharacterRange, before: AskedLine | null, after: AskedLine | null): CharacterRange {
  if (range.how === "none" || !before || !after || range.file !== before.file) return range;
  const d = after.from - before.from;
  return d === 0 ? range : { ...range, line: Math.max(2, range.line + d) };
}

/** 質問対象行の本文が質問時点から未変更のまま残っているか判定する。 */
export const askedIntact = (asked: AskedLine, lines: readonly string[]): boolean => lines.slice(asked.from - 1, asked.to).join("\n") === asked.text;

const stripLineId = (line: string): string => line.replace(/\s+#line:[A-Za-z0-9_-]+$/, "");
const normalizeQuotedLine = (line: string): string => stripLineId(line.trim().replace(/^>\s*/, "").trim());
const normalizeScriptLine = (line: string): string => stripLineId(line.trim());

/**
 * 質問メッセージ内にシナリオの別箇所の行が貼り付けられているかを照合し、今回対象とすべき `AskedLine` を解決する。
 * - シナリオ内の連続行（途中の空行は許容）に一意一致すればその行範囲を返す。
 * - 複数箇所に一致する場合、または現在の対象行と異なる台詞が貼られているのに一意特定できない場合は誤置換防止のため `null` を返す。
 * - シナリオ行の引用が含まれない通常の質問文なら `currentAsked` をそのまま維持する。
 */
export function resolveAskedFromMessage(
  message: string,
  currentAsked: AskedLine | null,
  file: string,
  lines: readonly string[],
  speakers: readonly string[],
): AskedLine | null {
  const scriptNorm = lines.map(normalizeScriptLine);
  const msgLines = message.replace(/\r\n?/g, "\n").split("\n").map(normalizeQuotedLine);
  const nonEmptyMsg = msgLines.filter((l) => l !== "");
  if (nonEmptyMsg.length === 0) return currentAsked;

  // 前後空白と #line:ID を除いた正規化行で照合し、質問文中の連続した非空行ブロックと一致する区間を探す
  type Span = { from: number; to: number; count: number };
  const byText = new Map<string, number[]>();
  for (let i = 0; i < scriptNorm.length; i++) {
    const key = scriptNorm[i]!;
    if (!key) continue;
    const list = byText.get(key);
    if (list) list.push(i);
    else byText.set(key, [i]);
  }

  const isDistinctiveSingle = (line: string): boolean => line.startsWith("@") || speakerOf(line, speakers) !== null || line.length >= 10;

  let bestCount = 0;
  const bestSpans = new Map<string, Span>();
  for (let qi = 0; qi < nonEmptyMsg.length; qi++) {
    const firstKey = nonEmptyMsg[qi]!;
    const starts = byText.get(firstKey);
    if (!starts) continue;
    for (const startIdx of starts) {
      let si = startIdx;
      let qj = qi;
      let lastMatch = startIdx;
      let count = 0;
      while (qj < nonEmptyMsg.length && si < scriptNorm.length) {
        if (scriptNorm[si] === "") {
          si++;
          continue;
        }
        if (scriptNorm[si] !== nonEmptyMsg[qj]) break;
        lastMatch = si;
        count++;
        si++;
        qj++;
      }
      if (count === 1 && !isDistinctiveSingle(firstKey)) continue;
      if (count > bestCount) {
        bestCount = count;
        bestSpans.clear();
        bestSpans.set(`${startIdx}:${lastMatch}`, { from: startIdx + 1, to: lastMatch + 1, count });
      } else if (count === bestCount) {
        bestSpans.set(`${startIdx}:${lastMatch}`, { from: startIdx + 1, to: lastMatch + 1, count });
      }
    }
  }

  if (bestCount > 0) {
    if (bestSpans.size === 1) {
      const only = [...bestSpans.values()][0]!;
      return { file, from: only.from, to: only.to, text: lines.slice(only.from - 1, only.to).join("\n") };
    }
    // 同一内容が複数箇所にある場合は現在の対象行がその中に含まれているときだけ維持し、それ以外は誤適用防止のため対象解除する
    if (currentAsked && currentAsked.file === file) {
      for (const s of bestSpans.values()) {
        if (s.from >= currentAsked.from && s.to <= currentAsked.to) return currentAsked;
      }
    }
    return null;
  }

  // 一意一致しなかった場合でも、現在の対象行と異なる台詞行が引用されていれば古い対象行への誤適用を防ぐため解除する
  const currentNorm = new Set((currentAsked?.text ?? "").replace(/\r\n?/g, "\n").split("\n").map(normalizeScriptLine).filter(Boolean));
  const hasOtherDialogue = nonEmptyMsg.some((l) => speakerOf(l, speakers) !== null && !currentNorm.has(l));
  if (hasOtherDialogue) return null;

  return currentAsked;
}

/**
 * 選択テキストが対話相手キャラクター（`whoSpeakers`）自身の台詞のみで構成されているか判定する
 * （空行を除く全行が台詞であり話者が `whoSpeakers` に含まれれば `true`、地の文や他キャラの台詞が混在すれば `false`）。
 */
export function isOwnDialogue(text: string, speakers: readonly string[], whoSpeakers: readonly string[]): boolean {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0 || whoSpeakers.length === 0) return false;
  const own = new Set(whoSpeakers);
  return lines.every((l) => {
    const sp = speakerOf(l, speakers);
    return sp !== null && own.has(sp);
  });
}

/**
 * キャラクターの回答台詞1行からシナリオへの適用案（置換用と直後追加用）を生成する。
 * - 対象行が対話相手自身の単一行台詞（または `fallback` 未指定）なら、既存の `#line:` を引き継ぐ置換案と、`#line:` を除いた追加案の双方を返す。
 * - 複数行・地の文・他キャラ台詞への応答として `fallback` が渡された場合は、対話相手の新規台詞行として直後追加案のみ（`replace: null`）を返す。
 */
export function proposalOf(
  line: string,
  speakers: readonly string[],
  said: string,
  fallback?: { speaker: string; ownSpeakers?: readonly string[]; english?: boolean },
): { replace: string | null; insert: string } | null {
  const text = said.trim();
  if (text === "") return null;
  if (!line.includes("\n")) {
    const sp = speakerOf(line, speakers);
    const sameSpeaker = !fallback?.ownSpeakers || (sp !== null && fallback.ownSpeakers.includes(sp));
    if (sameSpeaker) {
      const replace = withSaid(line, speakers, text, true);
      const insert = withSaid(line, speakers, text, false);
      if (replace !== null && insert !== null) return { replace, insert };
    }
  }
  if (!fallback?.speaker || /[\r\n\u2028\u2029]/.test(text)) return null;
  const firstLine = line.split("\n")[0] ?? "";
  const indent = /^[\t ]*/.exec(firstLine)?.[0] ?? "";
  const escaped = escapeText(text);
  const insert = fallback.english ? `${indent}${fallback.speaker} “${escaped}”` : `${indent}${fallback.speaker}「${escaped}」`;
  return { replace: null, insert };
}

/**
 * 初期選択するエージェントを決定する。相談対応エージェント一覧 `list` のうち、直近の選択 `picks` に含まれる先頭エージェントとそのオプションを優先し、
 * 該当がなければ `list` の先頭を返す（利用可能なエージェントが0件なら `null`）。
 */
export function firstAgent(list: readonly { id: string }[], picks: Readonly<Record<string, readonly Readonly<Record<string, string>>[]>>): AgentPick | null {
  const id = Object.keys(picks).find((k) => list.some((a) => a.id === k)) ?? list[0]?.id;
  if (!id) return null;
  const values = Object.fromEntries(Object.entries(picks[id]?.[0] ?? {}).filter(([, v]) => v !== ""));
  return Object.keys(values).length > 0 ? { id, options: values } : { id };
}
