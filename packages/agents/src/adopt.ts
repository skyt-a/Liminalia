import { containedFile as workFile } from "@liminalia/project/contained-path";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyHunks, merge3, mergedText } from "@liminalia/editor/merge3";
import type { AdoptResult, ChangedFile } from "./types.ts";
import { draftText, type Workcopy } from "./workcopy.ts";

/**
 * 作業コピーの変更をプロジェクト本体へ反映する。Git の merge / commit は使わない（反映後のバージョン管理はユーザーの運用に委ねる）。
 *
 * ファイルごとに 3 つの版（作業コピー作成時のベース内容、プロジェクト本体の現在内容、作業コピーの変更内容）を比較する:
 * - 本体側が未変更なら、作業コピーの内容をそのまま書き込む
 * - 本体側も変更されていれば 3-way マージ（@liminalia/editor/merge3）を行い、競合した場合は書き込まず conflicts に記録する
 * - 作業コピーで削除されたファイルは、本体側が未変更であれば削除する
 * ファイルの書き込み・削除は AdoptWriter 経由で行う（Studio サーバーでは StudioWorkspace を通し、変更履歴に反映前の版を残す）。
 */

export interface AdoptWriter {
  /** プロジェクト本体の現在のファイル内容を返す（存在しなければ null）。 */
  read(path: string): string | null;
  /** expected は三者マージで比較した作者の内容。書き込み時の競合検査にも使う。 */
  write(path: string, text: string, expected?: string | null): void;
  remove(path: string, expected?: string | null): void;
}

/** プロジェクトディレクトリ上のファイルを直接読み書きする AdoptWriter（テストおよび CLI 用）。 */
export function folderWriter(root: string): AdoptWriter {
  return {
    read: (p) => (existsSync(workFile(root, p)) ? readFileSync(workFile(root, p), "utf8") : null),
    write: (p, text) => {
      mkdirSync(dirname(workFile(root, p)), { recursive: true });
      writeFileSync(workFile(root, p), text);
    },
    remove: (p) => rmSync(workFile(root, p), { force: true }),
  };
}

/** 反映対象外とする実行コードファイル（JS / TS）。 */
export const CODE_FILE = /\.[cm]?[jt]sx?$/i;

/** ハンク単位での部分反映に対応するファイル（.lim シナリオファイル）。 */
export const PICKABLE_FILE = /\.lim$/i;

/** 部分反映したファイルについて、最後に本体側へ反映した内容を記録するパス（作業コピー内。システム指示でエージェントに編集禁止を伝えている）。 */
const TAKEN_FILE = join(".liminalia-task", "taken.json");

/**
 * 部分反映済みファイルの最終反映テキスト（パス → 内容）を読み取る。
 * 次回の反映時はこれを 3-way マージのベースとし、ハンク番号もこの内容と作業コピーとの差分で算出する
 * （初期ベースのままだと、反映済みハンクが本体側と作業コピー側の両方に存在し、空行や同一行が多いシナリオで差分アライメントのずれによる二重反映が起きうるため）。
 */
export function readTaken(w: Workcopy): Map<string, string> {
  try {
    return new Map(Object.entries(JSON.parse(readFileSync(workFile(w.path, TAKEN_FILE), "utf8")) as Record<string, string>));
  } catch {
    // 部分反映の記録ファイルがまだ存在しない場合
    return new Map();
  }
}

function writeTaken(w: Workcopy, taken: ReadonlyMap<string, string>): void {
  const file = workFile(w.path, TAKEN_FILE);
  if (taken.size === 0) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(Object.fromEntries(taken)));
  }
}

/** 部分反映の記録ファイル（taken.json）の生テキストを返す（存在しなければ null）。反映の Undo 時に直前の状態を復元するために使う。 */
export function readTakenRaw(w: Workcopy): string | null {
  const file = workFile(w.path, TAKEN_FILE);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** 部分反映の記録ファイル（taken.json）を生テキストのまま書き戻す（null の場合はファイルを削除する）。 */
export function writeTakenRaw(w: Workcopy, raw: string | null): void {
  const file = workFile(w.path, TAKEN_FILE);
  if (raw === null) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, raw);
  }
}

/** 反映結果と、ハンクが 1 つも選択されず書き込みを見送ったファイル一覧（履歴には残さず、TaskManager が完了判定に使用する）。 */
export type AdoptOutcome = AdoptResult & { skipped?: string[] };

interface AdoptSnapshot {
  drafts: ReadonlyMap<string, string>;
  taken: Map<string, string>;
  shown?: Readonly<Record<string, string>>;
  mergeResults?: Record<string, string>;
}

// 隣接する編集をまとめた後の本文を再マージすると、別々だった変更が一つの競合に見える。
// 確認した提案と、実際に書き込んだ本文が両方とも同じ場合だけ、その結果を再利用する。
function mergeStamp(shown: string, text: string): string {
  return createHash("sha256").update(shown).update(text).digest("hex");
}

function alreadyMerged(snapshot: AdoptSnapshot, path: string, mine: string | null): boolean {
  const stamp = snapshot.mergeResults?.[path];
  const shown = snapshot.shown?.[path];
  return !!stamp && !!shown && mine !== null && !snapshot.taken.has(path) && stamp === mergeStamp(shown, mine);
}

/** 単一ファイルについてプロジェクト本体の現在内容（mine）と作業コピーの内容（theirs）を照合・マージした結果（same は書き込み不要）。 */
type Resolved = { kind: "same" } | { kind: "write"; text: string; merged: boolean } | { kind: "conflict" };

function resolve(base: string | null, mine: string | null, theirs: string): Resolved {
  if (mine === base || mine === theirs) return mine === theirs ? { kind: "same" } : { kind: "write", text: theirs, merged: false };
  // 作業コピー作成後にプロジェクト本体側も編集されている場合は 3-way マージを行う
  if (base === null || mine === null) return { kind: "conflict" };
  const m = merge3(base, mine, theirs);
  if (!m.clean) return { kind: "conflict" };
  return { kind: "write", text: mergedText(m), merged: true };
}

/**
 * 反映前に作業コピー側のテキスト（theirs）を書き換えるコールバック（アセットを別名で追加した際のシナリオ内パス参照の書き換えなど）。
 * base は作業コピー作成時の初期内容（新規ファイルなら null）。作業コピー上の実ファイルは変更せず、マージ入力の theirs のみを差し替える。
 */
export type AdoptRewrite = (path: string, theirs: string, base: string | null) => string;

/**
 * 作業コピーの変更をプロジェクト本体へ反映する。paths 省略時は全変更ファイル、指定時は対象ファイルのみを反映する。
 * picks（パス → 反映するハンク番号配列。`hunks(base, theirs)` の 0 始まりインデックス。base は readTaken があればその内容、なければ作業コピー作成時の初期内容）は、
 * 変更されたシナリオファイル（.lim）にのみ適用される。
 * 選択されたハンクのみをベースに適用したテキストを theirs の代わりとして通常のマージ処理（本体側も変更されていれば 3-way マージ）を行う。
 * 部分反映後に未反映の変更が残るファイルは partial に、1 つもハンクを選ばず書き込まなかったファイルは skipped に入る。
 * 新規追加・削除ファイルはハンク分割しない（空配列ならスキップ、それ以外はファイル単位で反映）。picks に含まれないパスはファイル全体を反映する。
 * rewrite 指定時は theirs を書き換えてから反映・ハンク算出を行う。
 */
export function adopt(w: Workcopy, changes: readonly ChangedFile[], writer: AdoptWriter, paths?: readonly string[], picks?: Readonly<Record<string, readonly number[]>>, rewrite?: AdoptRewrite, snapshot?: AdoptSnapshot): AdoptOutcome {
  const pick = paths ? new Set(paths) : null;
  const result: AdoptResult = { written: [], conflicts: [], merged: [] };
  const partial: string[] = [];
  const skipped: string[] = [];
  const taken = snapshot?.taken ?? readTaken(w);
  let tookChanged = false;
  try {
    for (const c of changes) {
      if (pick && !pick.has(c.path)) continue;
      // 実行コード（プラグインや UI の JS / TS）は自動反映せず conflicts に入れる（ユーザーが内容を確認して手動で反映する）
      if (CODE_FILE.test(c.path)) {
        result.conflicts.push(c.path);
        continue;
      }
      const chosen = picks && PICKABLE_FILE.test(c.path) && Object.hasOwn(picks, c.path) ? picks[c.path]! : null;
      const base = taken.get(c.path) ?? w.base.get(c.path) ?? null;
      const mine = writer.read(c.path);
      if (snapshot && alreadyMerged(snapshot, c.path, mine)) continue;
      // 照合後に作業コピーを読み直さず、確認済みの同じ文字列を使う。
      const read = c.kind === "deleted" ? null : snapshot ? snapshot.drafts.get(c.path)! : draftText(w, c.path);
      // アセットを別名や別パスで反映済みの場合は、シナリオ内の参照パスを書き換える（ここでの base は部分反映後ではなく作業コピー作成時の初期内容）
      const theirs = read !== null && rewrite ? rewrite(c.path, read, w.base.get(c.path) ?? null) : read;
      // 新規追加・削除ファイルはハンク分割しない（選択ハンクが空配列なら反映を見送る）
      if (chosen && chosen.length === 0 && (base === null || theirs === null)) {
        skipped.push(c.path);
        continue;
      }
      if (theirs === null) {
        // 作業コピー側で削除されたファイル: プロジェクト本体側が未変更であれば削除する
        if (mine === null) continue;
        if (mine === base && writer.read(c.path) === mine) {
          writer.remove(c.path, mine);
          result.written.push(c.path);
        } else result.conflicts.push(c.path);
        continue;
      }
      const target = chosen && base !== null ? applyHunks(base, theirs, chosen) : theirs;
      const r = resolve(base, mine, target);
      // 選択したハンク以外にも未反映の変更が残っているか（全ハンク反映時の結果と異なるか）
      const rest = target !== theirs && textOf(r, mine) !== textOf(resolve(base, mine, theirs), mine);
      if (r.kind === "conflict") {
        result.conflicts.push(c.path);
        continue;
      }
      if (rest && target === base) {
        // ハンクが 1 つも選ばれなかった場合は書き込まずに残す
        skipped.push(c.path);
        continue;
      }
      if (r.kind === "write") {
        if (writer.read(c.path) !== mine) {
          result.conflicts.push(c.path);
          continue;
        }
        writer.write(c.path, r.text, mine);
        result.written.push(c.path);
        if (r.merged) {
          result.merged.push(c.path);
          const shown = snapshot?.shown?.[c.path];
          if (!rest && shown && snapshot?.mergeResults) snapshot.mergeResults[c.path] = mergeStamp(shown, r.text);
        }
      }
      // 書き込み成功後、部分反映なら反映後の内容を taken に記録し、全変更を反映し終えたら記録を削除する
      if (rest) {
        partial.push(c.path);
        taken.set(c.path, target);
        tookChanged = true;
      } else if (taken.delete(c.path)) tookChanged = true;
    }
  } finally {
    // 途中でエラーが起きても、そこまでに部分反映した内容は保存しておく（次回の反映で二重適用されるのを防ぐ）
    if (tookChanged) writeTaken(w, taken);
  }
  if (partial.length > 0) result.partial = partial;
  return skipped.length > 0 ? { ...result, skipped } : result;
}

/** マージ結果のテキストを取り出す（競合時は null）。 */
function textOf(r: Resolved, mine: string | null): string | null {
  return r.kind === "same" ? mine : r.kind === "write" ? r.text : null;
}

/**
 * 現在の提案（changes / snapshot）に含まれる全ファイルがプロジェクト本体へ反映済みか判定する。
 * 過去の反映済みファイル名集合ではなく、現在の提案内容とプロジェクト本体の現在内容を照合する。
 */
export function allChangesApplied(
  w: Workcopy,
  changes: readonly ChangedFile[],
  writer: AdoptWriter,
  snapshot: AdoptSnapshot,
): boolean {
  for (const c of changes) {
    if (CODE_FILE.test(c.path)) return false;
    if (snapshot.taken.has(c.path)) return false;
    const mine = writer.read(c.path);
    if (alreadyMerged(snapshot, c.path, mine)) continue;
    if (c.kind === "deleted") {
      if (mine !== null) return false;
      continue;
    }
    const theirs = snapshot.drafts.get(c.path);
    if (theirs === undefined) return false;
    const base = w.base.get(c.path) ?? null;
    const resolved = resolve(base, mine, theirs);
    if (resolved.kind === "conflict") return false;
    if (resolved.kind === "write" && resolved.text !== mine) return false;
  }
  return true;
}

/**
 * 単一ファイルの差分表示用に、ベース・プロジェクト本体の現在内容・作業コピーの内容を返す。
 * taken は部分反映済みファイルの最終反映内容（readTaken に存在する場合のみ）。残りの未反映ハンクは taken と theirs の差分になる。
 */
export function filePair(
  w: Workcopy,
  path: string,
  writer: AdoptWriter,
  partial = readTaken(w),
): {
  base: string | null;
  mine: string | null;
  theirs: string | null;
  taken?: string;
} {
  const taken = partial.get(path);
  return {
    base: w.base.get(path) ?? null,
    mine: writer.read(path),
    theirs: existsSync(workFile(w.path, path)) ? draftText(w, path) : null,
    ...(taken !== undefined ? { taken } : {}),
  };
}
