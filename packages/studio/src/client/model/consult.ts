import { targetsOf } from "@liminalia/editor/agent-targets";
import { CONSULT_REPLACE_ONLY, followUpAsksOf, isConsult, type ConsultInfo, type ConsultResult, type ConsultSource, type TaskRecord } from "@liminalia/editor/agent-types";
import { isText, lineKind } from "../../model/lim-lines.ts";
import { hunks as lineHunks } from "./diff.ts";
import type { LineEdit } from "./line-edits.ts";

/**
 * AI 相談モードの提案をシナリオへ適用する編集計画および差分表示データの構築モデル（UI 非依存）。
 * 実際の書き込みは `ScriptWriter` が担い（開いているファイルはエディタ変更、閉じているファイルは API 書き込み）、対象行が相談時点から変化していれば適用を中止する。
 */

/** 提案の適用方式（`"replace"`: 選択行を提案で置換、`"insert"`: 選択行を残して直後に提案を挿入）。 */
export type ApplyHow = "replace" | "insert";

/** 提案の適用編集を生成する（いずれの方式でも相談時点の選択行 `expect` が未変更であることを事前検証する）。 */
/** 提案コードが「元の選択行テキスト＋改行＋末尾追記分」の形になっている場合、末尾の追記部分のみを切り出して返す（該当しなければ `null`）。 */
export function appendTailOf(source: Pick<ConsultSource, "expect">, lim: string): string | null {
  if (!source.expect) return null;
  const prefix = `${source.expect}\n`;
  if (!lim.startsWith(prefix)) return null;
  const tail = lim.slice(prefix.length);
  return tail.trim().length > 0 ? tail : null;
}

export function applyEdit(source: ConsultSource, lim: string, how: ApplyHow): LineEdit {
  const base = { from: source.from, to: source.to, expect: source.expect };
  const tail = appendTailOf(source, lim);
  if (tail !== null) {
    return how === "insert" ? { ...base, text: lim } : { ...base, text: tail.replace(/^\n+/, "") || tail };
  }
  return how === "replace" ? { ...base, text: lim } : { ...base, text: `${source.expect}\n${lim}` };
}

/** 直後への追記・続き生成の意図を示すプロンプト語彙パターン（自由相談やコマンド提案の既定アクション判定用）。 */
const INSERT_INTENT = /(続き|書き足|付け足|つけ足|後ろに足|後に足|後ろへ足|後ろに追加|後に追加|追記|挿入|次の行|次の展開|足して|付け加えて|付け加え|\b(?:continue|append|insert\s+after|add\s+after)\b)/i;
/** 既存行の書き換え・校正・推敲の意図を示すプロンプト語彙パターン。 */
const REPLACE_INTENT = /(校正|修正|直して|直す|直し|磨い|磨く|書き直|書き換|言い換|置き換|推敲|改善|変更|整え|削って|削る|短く|膨らま|微妙|不自然|違和感|変[？?]|自然にし|テンポ|誤字|脱字|表記|\b(?:proofread|polish|rewrite|revise|replace|fix|edit)\b)/i;

/** 利用可能な適用方式リストを推奨順（先頭がプライマリボタン）で返す（置換専用アクションでは `"insert"` を含めない）。 */
export function applyChoices(info: Pick<ConsultInfo, "action" | "message" | "instruction" | "source"> & { result?: Pick<ConsultResult, "lim"> | undefined }): ApplyHow[] {
  const replaceOnly = !!info.action && CONSULT_REPLACE_ONLY.includes(info.action);
  // 提案内容が「選択行そのまま＋末尾追記」の形であれば、実態に合わせて「後ろに追加」をプライマリにする
  if (info.source && info.result?.lim && appendTailOf(info.source, info.result.lim) !== null) {
    return replaceOnly ? ["insert"] : ["insert", "replace"];
  }
  if (replaceOnly) return ["replace"];
  if (info.action === "continue") return ["insert", "replace"];
  const ask = [info.message, info.instruction].filter(Boolean).join("\n").trim();
  if (ask) {
    const wantsReplace = REPLACE_INTENT.test(ask);
    const wantsInsert = INSERT_INTENT.test(ask);
    if (wantsReplace && !wantsInsert) return ["replace", "insert"];
    if (wantsInsert && !wantsReplace) return ["insert", "replace"];
    // 特定の行を選択した自由相談では、明示的な追記表現がない限り「置き換える」をプライマリにする
    if (!info.action) return ["replace", "insert"];
  }
  // 演出提案や整合性チェックでも、元の行を含めた書き換え案になっていれば「置き換える」をプライマリにする
  if (info.source?.expect && info.result?.lim) {
    const origLines = info.source.expect
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const limText = info.result.lim;
    if (origLines.length > 0 && origLines.some((line) => limText.includes(line))) return ["replace", "insert"];
  }
  if (info.action === "consistency") return ["replace", "insert"];
  return ["insert", "replace"];
}

/** 相談ターゲットから対象行範囲を解決する（ラベルのみのシーン指定はシーン全体の開始〜終了行へ展開し、解決不能時は `null`）。 */
export function consultRange(target: { file: string; line?: number; to?: number; label?: string }, scene: (file: string, label: string) => { from: number; to: number } | null): { file: string; from: number; to: number } | null {
  if (target.line) return { file: target.file, from: target.line, to: Math.max(target.line, target.to ?? target.line) };
  const lines = target.label ? scene(target.file, target.label) : null;
  return lines ? { file: target.file, ...lines } : null;
}

/** 指定ラベル `label` のシーンが占める行範囲（ラベル行から次ラベル直前行、またはファイル末尾まで）を返す。 */
export function sceneLines(labels: readonly { name: string; line: number }[], total: number, label: string): { from: number; to: number } | null {
  const sorted = [...labels].sort((a, b) => a.line - b.line);
  const at = sorted.findIndex((l) => l.name === label);
  if (at < 0) return null;
  const from = sorted[at]!.line;
  const to = (sorted[at + 1]?.line ?? total + 1) - 1;
  return { from, to: Math.max(from, to) };
}

/** 相談ターンの見出し文字列を返す（クイック操作はアクション名＋補足指示、自由相談はプロンプト本文）。 */
export function consultTitle(t: Pick<TaskRecord, "prompt" | "consult">, actions: Readonly<Record<string, string>>): string {
  const c = t.consult;
  if (!c || c.mode !== "action" || !c.action) return t.prompt;
  return [actions[c.action] ?? t.prompt, c.instruction].filter(Boolean).join(": ");
}

/**
 * 相談回答の表示テキストを整形する。自動校閲付きの提案では「### 案の意図」セクションのみを抽出し、
 * 校閲済みであることはバッジ表示および呼び出し側の注記で表現する。
 */
export function answerText(result: Pick<ConsultResult, "text" | "review">): string {
  if (!result.review?.automatic) return result.text;
  const m = /^### 案の意図\n([\s\S]*?)(?:\n\n### 校閲結果\n[\s\S]*)?$/.exec(result.text.trim());
  return m ? m[1]!.trim() : result.text;
}

/**
 * 置換提案における変更ハンク1つ分の情報（行番号は適用前の元シナリオ基準・1始まり）。
 * 校正のように大半の行がそのまま残る提案でも、実際に変更された行だけを差分として抽出する。
 */
export interface ProposalHunk {
  /** 削除される元シナリオの行範囲（両端を含む、純粋な追加ハンクでは `null`）。 */
  del: { from: number; to: number } | null;
  /** 追加行を挿入する基準行番号（この行の直後に挿入）。 */
  after: number;
  /** 提案側で追加される行テキスト配列。 */
  add: string[];
  /** 全ハンク適用後のシナリオにおける追加先頭行の行番号。 */
  addFrom: number;
}

/** 元の選択行配列（`from` 行目開始）と提案行配列を比較し、変更ハンク一覧を返す（完全一致なら空配列）。 */
export function proposalHunks(original: readonly string[], proposal: readonly string[], from: number): ProposalHunk[] {
  return lineHunks(original, proposal).map((h) => ({
    del: h.aEnd > h.aStart ? { from: from + h.aStart, to: from + h.aEnd - 1 } : null,
    after: from + h.aEnd - 1,
    add: proposal.slice(h.bStart, h.bEnd),
    addFrom: from + h.bStart,
  }));
}

/** 指定行番号に対応するハンクのインデックスを返す（指摘箇所クリック時の該当ハンクフォーカス用、該当なしは `-1`）。 */
export function hunkAt(list: readonly Pick<ProposalHunk, "del" | "after">[], line: number): number {
  return list.findIndex((h) => (h.del ? h.del.from <= line && line <= h.del.to : h.after === line || h.after + 1 === line));
}

/**
 * 置換提案の各ハンクが現在のシナリオ上でどの状態にあるかの分類。
 * `"open"`: 未適用（元の行のまま）、`"taken"`: 提案適用済み、`"edited"`: 別内容に手動編集または別提案で更新済み。
 */
export type PartState = "open" | "taken" | "edited";

export interface PartPlace {
  state: PartState;
  /** 現在のシナリオ上におけるこのハンク位置の先頭行番号（1始まり）。 */
  at: number;
  /** 現在のシナリオ上でこのハンク箇所が占めている行数。 */
  size: number;
  /** 元テキストの行配列 `del` と提案テキストの行配列 `add`。 */
  del: readonly string[];
  add: readonly string[];
}

/** 置換提案全体の現在のシナリオ上での照合結果（ハンク別状態リストと選択範囲の現在の終端行）。 */
export interface ProposalPlace {
  parts: PartPlace[];
  to: number;
}

/** 手動編集箇所（`edited`）の終端を探す際に先読みする最大行数上限。 */
const EDITED_SPAN = 400;

/**
 * 置換提案の各ハンクが現在のシナリオ行配列 `lines` 上で未適用・適用済み・別編集済みのいずれにあるかをテキスト照合で特定する。
 * チャンク単位の部分適用後・⌘Z 後・リロード後・別ウィンドウ間でも一貫して状態を復元でき、ハンク間の未変更行が失われていれば `null` を返す。
 */
export function placeProposal(original: readonly string[], proposal: readonly string[], from: number, lines: readonly string[]): ProposalPlace | null {
  const hs = lineHunks(original, proposal);
  const seg = (i: number) => original.slice(i === 0 ? 0 : hs[i - 1]!.aEnd, i === hs.length ? original.length : hs[i]!.aStart);
  /** 現在の行配列のインデックス `p`（0始まり）から `list` と完全一致する行が並んでいるか判定する。 */
  const has = (p: number, list: readonly string[]) => p + list.length <= lines.length && list.every((l, k) => lines[p + k] === l);
  /** 照合失敗した `(ハンク添字, 現在行インデックス)` のメモ化セット（指数的なバックトラックを防止）。 */
  const failed = new Set<string>();
  const go = (i: number, p: number): { parts: PartPlace[]; end: number } | null => {
    const same = seg(i);
    if (!has(p, same)) return null;
    const q = p + same.length;
    if (i === hs.length) return { parts: [], end: q };
    const key = `${i}:${q}`;
    if (failed.has(key)) return null;
    const h = hs[i]!;
    const del = original.slice(h.aStart, h.aEnd);
    const add = proposal.slice(h.bStart, h.bEnd);
    const tries: [PartState, readonly string[]][] = del.length >= add.length ? [["open", del], ["taken", add]] : [["taken", add], ["open", del]];
    for (const [state, body] of tries) {
      if (!has(q, body)) continue;
      const rest = go(i + 1, q + body.length);
      if (rest) return { parts: [{ state, at: q + 1, size: body.length, del, add }, ...rest.parts], end: rest.end };
    }
    if (seg(i + 1).length > 0) {
      for (let r = q; r <= lines.length && r - q <= EDITED_SPAN; r++) {
        if ((r - q === del.length && has(q, del)) || (r - q === add.length && has(q, add))) continue;
        const rest = go(i + 1, r);
        if (rest) return { parts: [{ state: "edited", at: q + 1, size: r - q, del, add }, ...rest.parts], end: rest.end };
      }
    } else if (i === hs.length - 1) {
      // 選択範囲末尾に接するハンクが別編集されている場合は終端境界を特定できないため、サイズ 0 の edited として扱い後続行を書き換えないようにする
      // （「残りを反映」実行時もこの位置より後ろには手を触れない）
      return { parts: [{ state: "edited", at: q + 1, size: 0, del, add }], end: q };
    }
    failed.add(key);
    return null;
  };
  const found = from >= 1 ? go(0, from - 1) : null;
  return found ? { parts: found.parts, to: found.end } : null;
}

/** 未適用の単一ハンク `part` を現在の行位置に合わせて適用する `LineEdit` を生成する（適用直前に元の行内容 `expect` を検証）。 */
export function partEdit(part: PartPlace, lines: readonly string[]): LineEdit {
  if (part.size > 0) return { from: part.at, to: part.at + part.size - 1, expect: part.del.join("\n"), text: part.add.length > 0 ? part.add.join("\n") : null };
  // 純粋な挿入ハンクは直前行の内容を guard 条件に指定し、挿入位置がずれていないことを保証する
  return { from: part.at, to: part.at - 1, expect: "", text: part.add.join("\n"), ...(part.at > 1 ? { guard: { line: part.at - 1, text: lines[part.at - 2] ?? "" } } : {}) };
}

/**
 * 未適用かつスキップ指定（`keep`）されていない残りの全ハンクを一括適用する `LineEdit` を生成する
 * （すでに適用済みのハンクや手動編集済みの区間は現在の内容をそのまま維持し、反映対象が0件なら `null`）。
 */
export function restEdit(place: ProposalPlace, from: number, lines: readonly string[], keep: ReadonlySet<number>): LineEdit | null {
  const out: string[] = [];
  let at = from;
  let any = false;
  place.parts.forEach((p, i) => {
    out.push(...lines.slice(at - 1, p.at - 1));
    const put = p.state === "open" && !keep.has(i);
    out.push(...(put ? p.add : lines.slice(p.at - 1, p.at - 1 + p.size)));
    if (put) any = true;
    at = p.at + p.size;
  });
  out.push(...lines.slice(at - 1, place.to));
  if (!any) return null;
  if (place.to < from) return { from, to: from - 1, expect: "", text: out.join("\n") };
  return { from, to: place.to, expect: lines.slice(from - 1, place.to).join("\n"), text: out.length > 0 ? out.join("\n") : null };
}

/**
 * 相談カードに表示する差分プレビュー行モデル。置換時は変更ハンク単位で削除・追加行を並べ（中間の未変更行は省略行数 `gap` に集約）、
 * 追加時は選択行末尾への追加行のみを並べる。
 */
export type ProposalRow = { kind: "del" | "add"; line: number; text: string } | { kind: "gap"; skipped: number };

export function proposalRows(source: ConsultSource, lim: string, how: ApplyHow, shown?: (index: number) => boolean): ProposalRow[] {
  const tail = appendTailOf(source, lim);
  if (how === "insert") return (tail ?? lim).split("\n").map((text, i) => ({ kind: "add", line: source.to + 1 + i, text }));
  const added = (tail !== null ? tail.replace(/^\n+/, "") || tail : lim).split("\n");
  const original = source.expect.split("\n");
  const out: ProposalRow[] = [];
  let last: number | null = null;
  // shown フィルタ指定時は対象ハンクのみを表示し、適用済み・スキップ済みハンクは省略行数に含める
  for (const [i, h] of proposalHunks(original, added, source.from).entries()) {
    if (shown && !shown(i)) continue;
    // 元シナリオ基準でのこのハンクの開始行位置（純粋な追加ハンクは挿入基準行の次行）
    const start = h.del ? h.del.from : h.after + 1;
    if (last !== null && start > last) out.push({ kind: "gap", skipped: start - last });
    if (h.del) for (let l = h.del.from; l <= h.del.to; l++) out.push({ kind: "del", line: l, text: original[l - source.from]! });
    h.add.forEach((text, i) => out.push({ kind: "add", line: h.addFrom + i, text }));
    last = h.del ? h.del.to + 1 : h.after + 1;
  }
  return out;
}

/** AI 応答内のコードブロック提案を適用する対象ファイル・行範囲。 */
export interface ProposalTarget {
  file: string;
  from: number;
  to: number;
}

/** シナリオ提案として適用ボタンを表示するフェンスコードブロックの言語タグ集合（`lim` / `liminalia` / `ks` の明示指定のみ対象）。 */
const SCENARIO_CODE_LANGS = new Set(["lim", "liminalia", "ks"]);

export function isScenarioCodeLang(lang: string): boolean {
  return SCENARIO_CODE_LANGS.has(lang.trim().toLowerCase());
}

const isStructural = (line: string): boolean => {
  const k = lineKind(line, []);
  return k === "command" || k === "label" || k === "comment" || k === "option";
};

/**
 * 応答内の提案コードブロックを対象行範囲への置換テキストにマージする。
 * 元の範囲にコマンド行や空行が含まれ、提案側が同数の本文行（台詞・地の文）のみを出力している場合は、
 * 既存のコマンド行・空行を温存したまま本文行だけを差し替える。それ以外は提案テキスト全体でそのまま置換する。
 */
export function mergeCodeProposal(originalLines: readonly string[], proposal: string): string {
  const normalized = proposal.replace(/\r\n/g, "\n");
  const propLines = normalized.split("\n");
  if (!originalLines.some(isStructural) || propLines.some(isStructural)) return normalized;
  const propText = propLines.filter((l) => isText(lineKind(l, [])));
  const origTextCount = originalLines.filter((l) => isText(lineKind(l, []))).length;
  if (propText.length === 0 || propText.length !== origTextCount) return normalized;
  let at = 0;
  return originalLines.map((line) => (isText(lineKind(line, [])) ? propText[at++]! : line)).join("\n");
}

/**
 * 依頼・相談タスクレコードからコードブロック提案の既定適用先（ファイルと行範囲）を解決する
 * （相談の `source` または直近フォローアップの対象から順に探索）。
 */
export function proposalTargetOf(
  task: Pick<TaskRecord, "stage" | "target" | "targets" | "consult" | "events">,
  scene: (file: string, label: string) => { from: number; to: number } | null,
): ProposalTarget | null {
  if (isConsult(task)) {
    const s = task.consult.source;
    return s ? { file: s.file, from: s.from, to: s.to } : null;
  }
  const lists = [...followUpAsksOf(task).reverse().map((a) => a.targets), targetsOf(task)];
  for (const list of lists) {
    for (const t of list) {
      if (t.kind === "lines") return { file: t.file, from: t.line, to: Math.max(t.line, t.to ?? t.line) };
      if (t.kind === "scene" && t.label) {
        const r = scene(t.file, t.label);
        if (r) return { file: t.file, ...r };
      }
    }
  }
  return null;
}
