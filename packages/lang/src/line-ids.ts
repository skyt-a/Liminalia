import type { Script, Statement } from "./ast.ts";
import { translatableOccurrences, type TranslationEntry, type TranslationFile } from "./i18n.ts";
import type { Registry } from "./registry.ts";
import { hash } from "./text-hash.ts";
import { voiceLines, type VoiceLock } from "./voice-lock.ts";

/**
 * 固定行 ID（例: `ユイ「おはよう」 #line:a1b2c3d4`）。Yarn Spinner の `#line:` や Ren'Py の `id` に相当する。
 *
 * 台詞、地の文、選択肢行の末尾に半角スペースまたはタブを挟んで `#line:ID` を記述する（ID に使用できる文字は英数字、`_`、`-`）。
 * 付与された行では翻訳キー（`ファイル:l@ID`、選択肢は `ファイル:c@ID`）とボイス番号固定キー（`ファイル:v@ID`）が原文ハッシュに依存しなくなるため、
 * 原文を微修正しても翻訳やボイス番号の紐付けが外れない（訳文は引き続き使用され `translatedFrom` に旧原文を記録し、ボイス番号は「要再収録」状態になる）。
 * 未付与の行は従来どおり原文ハッシュからキーを生成する。`lim i18n --stamp-ids` で未付与の行へ一括採番できる。
 */
export const LINE_ID_PATTERN = /[ \t]+#line:([A-Za-z0-9_-]+)$/;

/** 行末の `#line:…` パターン（無効な文字を含む記述も検出し、構文エラーとして診断するために使う）。 */
const LINE_ID_LIKE = /[ \t]+#line:(\S*)$/;

/**
 * 行末の `#line:ID` を本文から分離する。
 * - id: 抽出した行 ID（未付与または不正形式の場合は null）
 * - body: `#line:ID` を除いた本文（不正形式の場合は元の行全体）
 * - column: `#line:` の開始オフセット（0始まり、存在しない場合は -1）
 * - bad: `#line:` の後ろが有効な ID 形式でない場合に true
 */
export function splitLineId(line: string): { body: string; id: string | null; column: number; bad: boolean } {
  const m = LINE_ID_PATTERN.exec(line);
  if (m) return { body: line.slice(0, m.index), id: m[1]!, column: line.lastIndexOf("#line:"), bad: false };
  const like = LINE_ID_LIKE.exec(line);
  if (like) return { body: line, id: null, column: line.lastIndexOf("#line:"), bad: true };
  return { body: line, id: null, column: -1, bad: false };
}

/** シナリオ内のすべての固定行 ID と行番号を収集する（台詞、地の文、選択肢。@if や @define ブロック内も含む）。 */
export function lineIdsOf(script: Script): { id: string; line: number }[] {
  const out: { id: string; line: number }[] = [];
  walkTextLines(script.body, (s) => {
    if (s.id) out.push({ id: s.id, line: s.line });
  });
  return out;
}

/** 台詞、地の文、選択肢の各ノードを記述順に走査する。 */
function walkTextLines(body: readonly Statement[], visit: (s: { id?: string | undefined; line: number }) => void): void {
  for (const s of body) {
    if (s.kind === "say" || s.kind === "prose") visit(s);
    else if (s.kind === "choice") for (const o of s.options) visit(o);
    else if (s.kind === "if") for (const b of s.branches) walkTextLines(b.body, visit);
    else if (s.kind === "define") walkTextLines(s.body, visit);
  }
}

/** 固定行 ID が未付与の台詞、地の文、選択肢の行番号一覧（1始まり）を返す。 */
export function linesWithoutId(script: Script): number[] {
  const out: number[] = [];
  walkTextLines(script.body, (s) => {
    if (!s.id) out.push(s.line);
  });
  return out;
}

/**
 * 固定行 ID が未付与の台詞、地の文、選択肢の行末に ` #line:ID` を一括付与する（`lim i18n --stamp-ids` 用。総行数は変化しない）。
 * ID は8桁の16進文字列とし、taken（プロジェクト内の既存 ID 集合。新規採番分も追加される）と重複しない値を割り当てる。
 * 構文エラーにより台詞・地の文・選択肢としてパースされなかった行には付与しない。
 */
export function stampLineIds(source: string, script: Script, taken: Set<string>): { text: string; stamped: number } {
  const targets = new Set(linesWithoutId(script));
  if (targets.size === 0) return { text: source, stamped: 0 };
  const rows = source.split("\n");
  let stamped = 0;
  for (const lineNo of targets) {
    const raw = rows[lineNo - 1];
    if (raw === undefined) continue;
    const cr = raw.endsWith("\r");
    const body = (cr ? raw.slice(0, -1) : raw).replace(/[ \t]+$/, "");
    let id = "";
    for (let salt = 0; id === "" || taken.has(id); salt++) id = hash(`${script.file}\u0000${lineNo}\u0000${body}\u0000${salt}`);
    taken.add(id);
    rows[lineNo - 1] = `${body} #line:${id}${cr ? "\r" : ""}`;
    stamped++;
  }
  return { text: rows.join("\n"), stamped };
}

/** キー移行の1エントリ（context は対象行のシーン名で、旧エントリの contexts から該当シーンの訳文を選択するために使う）。 */
export interface KeyMove {
  from: string;
  to: string;
  context: string;
}

/**
 * 行 ID 付与前後のシナリオ AST を比較し、翻訳キーの移行リスト（原文ハッシュキー → 固定行 ID キー）を生成する。行番号・種別・原文が一致する箇所を対応付ける。
 * 同一原文が複数回出現して1つの翻訳キーを共有していた行は、行ごとの固定 ID キーへ分割され、それぞれに同じ訳文がコピーされる。
 */
export function translationKeyMoves(before: Script, after: Script, registry?: Registry): KeyMove[] {
  const old = new Map(translatableOccurrences(before, registry).map((o) => [`${o.line}\u0000${o.kind}\u0000${o.source}`, o.key]));
  const out: KeyMove[] = [];
  for (const o of translatableOccurrences(after, registry)) {
    const from = old.get(`${o.line}\u0000${o.kind}\u0000${o.source}`);
    if (from !== undefined && from !== o.key) out.push({ from, to: o.key, context: o.context });
  }
  return out;
}

/**
 * 翻訳ファイル内のキーを固定行 ID キーへ移行する（`lim i18n --stamp-ids` 用）。
 * 移行先キーには対象行のシーン別訳文（無ければ共通訳文）をコピーし、移行済みの旧キーは削除する。移行先キーが既に存在する場合は上書きしない。
 */
export function moveTranslationKeys(file: TranslationFile, moves: readonly KeyMove[]): TranslationFile {
  if (moves.length === 0 || !file.lines) return file;
  const lines: Record<string, TranslationEntry> = { ...file.lines };
  const moved = new Set<string>();
  for (const m of moves) {
    const e = file.lines[m.from];
    if (!e) continue;
    moved.add(m.from);
    if (lines[m.to]) continue;
    const text = (m.context ? e.contexts?.[m.context] : undefined) || e.text;
    const { contexts: _contexts, ...rest } = e;
    lines[m.to] = { ...rest, text };
  }
  const targets = new Set(moves.map((m) => m.to));
  for (const k of moved) if (!targets.has(k)) delete lines[k];
  return { ...file, lines };
}

/** 行 ID 付与前後のシナリオ AST を比較し、ボイス番号固定キー（voice-lock.json）の移行リスト（原文ハッシュキー → 固定行 ID キー）を生成する。 */
export function voiceKeyMoves(before: Script, after: Script): KeyMove[] {
  const old = new Map(voiceLines(before).map((l) => [l.line, l.key]));
  const out: KeyMove[] = [];
  for (const l of voiceLines(after)) {
    const from = old.get(l.line);
    if (from !== undefined && from !== l.key) out.push({ from, to: l.key, context: "" });
  }
  return out;
}

/** voice-lock.json 内のキーを固定行 ID キーへ移行する。割り当て済みのボイス番号と「要再収録」フラグはそのまま引き継ぐ。 */
export function moveVoiceLockKeys(lock: VoiceLock, moves: readonly KeyMove[]): VoiceLock {
  if (moves.length === 0) return lock;
  const lines = { ...lock.lines };
  for (const m of moves) {
    const e = lock.lines[m.from];
    if (!e || lines[m.to]) continue;
    lines[m.to] = e;
    delete lines[m.from];
  }
  return { ...lock, lines };
}
