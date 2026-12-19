import { noteStart, type CommandSpec } from "@liminalia/lang";
import type { VoiceRow } from "../../protocol.ts";
import { mediaOf } from "./asset-kind.ts";
import type { LineEdit } from "./line-edits.ts";
import { formatValue, rewriteCommandLine } from "./rewrite.ts";

/**
 * ボイス割り当てのロジック（DOM 非依存）。行のフィルタリング、@voice 行の書き換え、ドロップされた音声ファイルとシナリオ行の対応付けを行う。
 * ボイス対象行の一覧（再生される音声ファイルの解決結果）は、開発サーバーが lim voice-script と同じ規則で生成する（GET /voices）。
 */

/** ボイス割り当て状態。set は設定済み、missing は音声ファイル不在、unset は未設定。 */
export type VoiceStatus = "set" | "missing" | "unset";

export function voiceStatus(row: VoiceRow): VoiceStatus {
  if (row.voice === "") return "unset";
  return row.exists ? "set" : "missing";
}

export interface VoiceFilter {
  /** 話者による絞り込み（null は全話者）。 */
  speaker: string | null;
  /** シナリオファイルによる絞り込み（null は全ファイル）。 */
  file: string | null;
  /** 割り当て状態による絞り込み（null は全状態）。 */
  status: VoiceStatus | null;
}

export function filterVoiceRows(rows: readonly VoiceRow[], filter: VoiceFilter): VoiceRow[] {
  return rows.filter((r) => (filter.speaker === null || r.speaker === filter.speaker) && (filter.file === null || r.file === filter.file) && (filter.status === null || voiceStatus(r) === filter.status));
}

/** 割り当て先の音声ファイル（アセットフォルダ名とフォルダ内相対パス）。 */
export interface VoiceTarget {
  folder: string;
  path: string;
}

/**
 * 行へのボイス割り当てに伴う行編集を生成する。現在と同じファイルなら null を返す（@voice-auto の連番解決行に同一ファイルを選んでも冗長な @voice を追加しない）。
 * 既存の @voice 行があればそのパラメータ値を書き換え、無ければセリフ行の直前に挿入する（インデントはセリフ行に合わせ、直上の // コメントがあればその下に挿入する）。
 * ダイアログ表示中に対象行が変更された場合は書き込まないよう、読み取り時点のテキストを expect と guard に設定する。
 */
export function voiceLineEdit(row: VoiceRow, target: VoiceTarget, lines: readonly string[], spec: CommandSpec): LineEdit | null {
  if (row.voice === target.path && row.folder === target.folder) return null;
  const type = spec.params.file!.type;
  const file = formatValue(type, target.path)!;
  const folder = target.folder === "voice" ? null : target.folder;
  const guard = { line: row.line, text: row.source };
  if (row.voiceLine !== null) {
    const expect = row.voiceSource ?? "";
    return { from: row.voiceLine, to: row.voiceLine, expect, guard, text: rewriteCommandLine(expect, spec, { file, folder }) };
  }
  const indent = /^[ \t]*/.exec(row.source)![0];
  const at = noteStart(lines, row.line);
  return { from: at, to: at - 1, expect: "", guard, text: `${indent}@voice ${file}${folder ? ` folder=${folder}` : ""}` };
}

/** 行にドロップされた音声ファイルの保存先を返す。@voice-auto の連番解決行は期待されるファイル名で配置し（@voice 行を追加せずに再生可能にする）、それ以外は voice フォルダ直下に配置する。 */
export function dropTarget(row: VoiceRow, name: string): VoiceTarget {
  if (row.how === "auto") return { folder: row.folder, path: row.voice };
  return { folder: row.voiceLine !== null ? row.folder : "voice", path: name };
}

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** ドロップされたファイル名が既存のボイス割り当て先と一致した結果。 */
export interface VoiceMatch {
  name: string;
  target: VoiceTarget;
  /** その音声ファイルを再生するシナリオ行の一覧（同一ファイルを複数行で共有する場合を含む）。 */
  rows: VoiceRow[];
  /** 保存先に同名ファイルが既に存在するか（上書きになるか）。 */
  exists: boolean;
}

/** 自動対応付けできなかったファイル。not-audio は非音声ファイル、ambiguous は同一ファイル名の候補が複数存在する状態を表す。 */
export interface VoiceMiss {
  name: string;
  reason: "no-match" | "ambiguous" | "not-audio";
}

/**
 * ドロップされたファイル名を、各行の期待ファイル名（voice からフォルダを除いたベース名、lim voice-script と同一）と大文字・小文字を区別せず照合する。
 * ボイス未設定の行には期待ファイル名が無いためここでは一致せず、一覧表示から手動選択または順番割り当てを行う。
 */
export function matchVoiceFiles(rows: readonly VoiceRow[], names: readonly string[]): { matched: VoiceMatch[]; missed: VoiceMiss[] } {
  /** 小文字ファイル名 → `folder/path` → 該当行一覧のマップ。 */
  const byName = new Map<string, Map<string, VoiceRow[]>>();
  for (const r of rows) {
    if (r.voice === "") continue;
    const key = base(r.voice).toLowerCase();
    const paths = byName.get(key) ?? byName.set(key, new Map()).get(key)!;
    const at = `${r.folder}\u0000${r.voice}`;
    paths.set(at, [...(paths.get(at) ?? []), r]);
  }
  const matched: VoiceMatch[] = [];
  const missed: VoiceMiss[] = [];
  for (const name of names) {
    if (mediaOf(name) !== "audio") {
      missed.push({ name, reason: "not-audio" });
      continue;
    }
    const paths = byName.get(name.toLowerCase());
    if (!paths) missed.push({ name, reason: "no-match" });
    else if (paths.size > 1) missed.push({ name, reason: "ambiguous" });
    else {
      const list = [...paths.values()][0]!;
      const first = list[0]!;
      matched.push({ name, target: { folder: first.folder, path: first.voice }, rows: list, exists: first.exists });
    }
  }
  return { matched, missed };
}

/** 数値部分を数値順で比較する自然順ソート比較関数。 */
const natural = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** 自動一致しなかったファイルを未設定の行へ自然順で順番に割り当てる（ファイル名 → 行）。未設定行が不足した場合は残りを割り当てない。 */
export function assignInOrder(names: readonly string[], rows: readonly VoiceRow[]): Map<string, VoiceRow> {
  const out = new Map<string, VoiceRow>();
  const unset = rows.filter((r) => voiceStatus(r) === "unset");
  [...names].sort(natural).forEach((name, i) => {
    const row = unset[i];
    if (row) out.set(name, row);
  });
  return out;
}
