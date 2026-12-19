import { collectTranslatable, textHash, voiceLines, type Script, type TranslationEntry, type TranslationFile, type VoiceLock, type VoiceLockEntry } from "@liminalia/lang";
import type { ReviewThread } from "./protocol.ts";
import { rewriteInlineTargets, type LabelTarget, type SpecOf } from "./label-rename.ts";

/**
 * シーン（ラベル）名変更に伴う、シナリオ本体以外の関連データの追従更新ロジック（UI・ファイル I/O 非依存）。
 * Studio 開発サーバー（server/labels.ts）と VS Code 拡張（packages/vscode の actions.ts）から利用され、ファイル読み書きは呼び出し側が担う。
 *
 * - 翻訳キーと voice-lock.json のキーは「ファイル名＋原文」から生成されるためラベル名自体は含まないが、本文中の `{@…}` のジャンプ先書き換えで
 *   原文が変わった行については対応するキーを付け替える（行数が変わらない書き換え前後の同一行を比較）
 * - 翻訳ファイルのシーン別訳（contexts）のキーを変更後のラベル名に更新する
 * - レビューコメントのスレッドが参照している対象行テキストを更新後の行内容に差し替える
 */

/** 書き換え前後の同一行を比較し、原文変更で変わったキーの対応表（旧キー → 新キーと新原文）を作る。 */
export function keyMoves<T extends { key: string; line: number; source: string }>(before: readonly T[], after: readonly T[]): Map<string, { key: string; source: string }> {
  const byLine = new Map(after.map((x) => [x.line, x] as const));
  const out = new Map<string, { key: string; source: string }>();
  for (const x of before) {
    const next = byLine.get(x.line);
    if (next && next.key !== x.key) out.set(x.key, { key: next.key, source: next.source });
  }
  return out;
}

/** 翻訳キーの付け替えマップ（旧キー → 新キー・新原文・ファイル名）。 */
export type TranslationMoves = ReadonlyMap<string, { key: string; source: string; file: string }>;

export function translationMoves(before: ReadonlyMap<string, Script>, after: ReadonlyMap<string, Script>): TranslationMoves {
  const moves = new Map<string, { key: string; source: string; file: string }>();
  for (const [file, script] of before) {
    const next = after.get(file);
    if (!next) continue;
    for (const [k, v] of keyMoves(collectTranslatable(script), collectTranslatable(next))) moves.set(k, { ...v, file });
  }
  return moves;
}

/**
 * 単一言語の翻訳データにラベル名変更を反映する（訳文内の `{@…}` のジャンプ先書き換えと、シーン別訳 contexts のラベルキー更新を行う）。
 * 変更がない場合は null を返す。
 */
export function moveTranslationFile(file: TranslationFile, moves: TranslationMoves, t: LabelTarget, specOf: SpecOf): TranslationFile | null {
  /** シーン別訳（contexts）のキーを変更後のラベル名に更新する（対象ファイルのエントリのみ）。 */
  const scene = (k: string, e: TranslationEntry): TranslationEntry => {
    if (k.slice(0, k.lastIndexOf(":")) !== t.file || !e.contexts || !(t.from in e.contexts)) return e;
    return { ...e, contexts: Object.fromEntries(Object.entries(e.contexts).map(([c, v]) => [c === t.from ? t.to : c, v])) };
  };
  const move = (table: Record<string, TranslationEntry>): Record<string, TranslationEntry> =>
    Object.fromEntries(
      Object.entries(table).map(([k, e]) => {
        const m = moves.get(k);
        return m ? [m.key, scene(m.key, { ...e, source: m.source, text: rewriteInlineTargets(e.text, m.file, t, specOf) })] : [k, scene(k, e)];
      }),
    );
  const next: TranslationFile = { ...file, ...(file.lines ? { lines: move(file.lines) } : {}), ...(file.stale ? { stale: move(file.stale) } : {}) };
  return JSON.stringify(next) === JSON.stringify(file) ? null : next;
}

/** ボイス番号固定ファイル（voice-lock.json）のキー付け替えマップ（旧キー → 新キーと新原文）を作る。 */
export function voiceLockMoves(before: ReadonlyMap<string, Script>, after: ReadonlyMap<string, Script>): Map<string, { key: string; source: string }> {
  const moves = new Map<string, { key: string; source: string }>();
  for (const [file, script] of before) {
    const next = after.get(file);
    if (next) for (const [k, v] of keyMoves(voiceLines(script), voiceLines(next))) moves.set(k, v);
  }
  return moves;
}

/** voice-lock.json のデータにキー付け替えを反映する。変更がない場合は null を返す。 */
export function moveVoiceLock(lock: VoiceLock, moves: ReadonlyMap<string, { key: string; source: string }>): VoiceLock | null {
  if (moves.size === 0) return null;
  const move = (table: Record<string, VoiceLockEntry>) =>
    Object.fromEntries(
      Object.entries(table).map(([k, e]) => {
        const m = moves.get(k);
        return m ? [m.key, { ...e, source: m.source }] : [k, e];
      }),
    );
  const next: VoiceLock = { ...lock, lines: move(lock.lines), ...(lock.retired ? { retired: move(lock.retired) } : {}) };
  return JSON.stringify(next) === JSON.stringify(lock) ? null : next;
}

/** テキストが書き換わった行の情報（ファイル名、行番号、変更前後の行テキスト）。 */
export interface MovedLine {
  file: string;
  line: number;
  before: string;
  after: string;
}

/**
 * 書き換えられた行に紐づくレビュースレッドの引用テキストを更新し、変更があったスレッドのみ返す。
 * 同一テキストの行が複数ある場合は、行番号が一致するスレッドを優先して対応づける。
 */
export function moveReviewThreads(threads: readonly ReviewThread[], moved: readonly MovedLine[]): ReviewThread[] {
  if (moved.length === 0) return [];
  const out: ReviewThread[] = [];
  for (const t of threads) {
    const same = moved.filter((m) => m.file === t.file && m.before.trim() === t.text);
    const m = same.find((x) => x.line === t.line) ?? same[0];
    if (!m) continue;
    out.push({ ...t, line: m.line, text: m.after.trim(), hash: textHash(m.after.trim()) });
  }
  return out;
}

/** lim regress のベースライン画像ファイル名（`ファイル_ラベル.png`、2 ページ目以降は `ファイル_ラベル~2.png`）のリネーム対応表（旧名 → 新名）を返す。 */
export function baselineRenames(names: readonly string[], t: LabelTarget): Map<string, string> {
  const name = (file: string, label: string) => `${file}#${label}`.replace(/[#/\\:*?"<>|]/g, "_");
  const from = name(t.file, t.from);
  const to = name(t.toFile ?? t.file, t.to);
  const taken = new Set(names);
  const out = new Map<string, string>();
  for (const f of names) {
    const rest = f === `${from}.png` ? ".png" : f.startsWith(`${from}~`) && f.endsWith(".png") ? f.slice(from.length) : null;
    if (rest === null) continue;
    const dest = `${to}${rest}`;
    if (taken.has(dest)) continue;
    out.set(f, dest);
  }
  return out;
}

/** JSON テキストのインデント幅・文字（2 行目先頭のタブまたはスペース数、判定不能時はスペース 2 個）を検出する。データファイル書き戻し時に元のフォーマットを維持するために使う。 */
export function jsonIndent(text: string): string | number {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return 2;
  return m[1]!.startsWith("\t") ? "\t" : m[1]!.length;
}
