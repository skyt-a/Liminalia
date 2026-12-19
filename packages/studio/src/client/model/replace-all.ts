import { applyFix, applyLinesFix, type DiagnosticFix } from "@liminalia/lang";
import type { SearchFile, SearchSpan } from "../../protocol.ts";
import { replaceSpans } from "../../search.ts";

/**
 * 全ファイル一括置換のコアモデル（UI 非依存）。マッチ行を置換後プレビュー付きで構築し、除外指定された行をスキップしてテキストを更新する。
 * 検索自体は全体検索と同じ開発サーバー API（POST /search、実装は ../../search.ts）を使用し、複数行またぎのマッチは扱わない。
 */

/** 置換対象の 1 行（before は検索時点の行テキスト、after は置換後の行テキスト）。 */
export interface ReplaceLine {
  line: number;
  before: string;
  after: string;
  /** この行内のマッチ件数。 */
  count: number;
  /** before 内のマッチ範囲配列（正規表現検索時はキャプチャグループ情報を含む）。 */
  spans: readonly SearchSpan[];
  /** 行全体を削除するフラグ（true の場合 after は使用しない。チェックパネルの「まとめて削除」用）。 */
  remove?: true;
}

/** 検索時点のファイル情報（hash は検索時のコンテンツハッシュで、保存時に baseHash として渡す）。 */
export interface ReplaceSource {
  file: string;
  hash: string;
  readOnly: boolean;
}

export interface ReplaceFile extends ReplaceSource {
  lines: ReplaceLine[];
  /** パック内のシナリオである場合のパックディレクトリ名（Studio からは読み取り専用）。 */
  pack?: string;
}

/**
 * 検索結果から置換後プレビュー付きのファイル一覧を生成する。regex=true の場合は置換文字列中の $& や $1 等を展開する。
 * パック内のシナリオ（pack 指定あり）は Studio から編集できないため強制的に読み取り専用（置換対象外）とする。
 */
export function replaceFiles(found: readonly SearchFile[], replacement: string, regex: boolean, readOnly: (file: string) => boolean): ReplaceFile[] {
  return found.map((f) => ({
    file: f.file,
    hash: f.hash,
    readOnly: f.pack !== undefined || readOnly(f.file),
    ...(f.pack !== undefined ? { pack: f.pack } : {}),
    lines: f.lines.map((l) => ({ line: l.line, before: l.text, spans: l.spans, count: l.spans.length, after: replaceSpans(l.text, l.spans, replacement, regex) })),
  }));
}

/** 1 ファイル分の置換適用結果。stale はプレビュー生成後に行内容が変化していたためスキップした行数。 */
export interface AppliedReplace {
  text: string;
  count: number;
  stale: number;
}

/** 選択された置換行を現在のドキュメントに適用する。検索時点から内容が変わっている行は上書きを防ぐためスキップし、remove 指定行は行ごと削除する。 */
export function applyReplace(text: string, lines: readonly ReplaceLine[]): AppliedReplace {
  const all = text.split("\n");
  const removed = new Set<number>();
  let count = 0;
  let stale = 0;
  for (const l of lines) {
    if (all[l.line - 1] !== l.before) {
      stale++;
      continue;
    }
    if (l.remove) removed.add(l.line - 1);
    else all[l.line - 1] = l.after;
    count += l.count;
  }
  return { text: (removed.size > 0 ? all.filter((_, i) => !removed.has(i)) : all).join("\n"), count, stale };
}

/** 行削除指定（チェックの delete-line 修正用。text は連続空白を正規化した対象行テキスト）。 */
export interface LineRemoval {
  file: string;
  line: number;
  text: string;
}

/** 診断クイックフィックスの適用指定（column は診断の対象列）。 */
export interface LineFix {
  file: string;
  line: number;
  column?: number;
  fix: DiagnosticFix;
}

/**
 * 診断のクイックフィックス群を一括置換と共通の ReplaceLine 計画に変換する。検索時点のテキストと一致しない行はスキップし、
 * 同一行に複数の修正がある場合は直前の修正結果に対して順次適用する。読み取り専用ファイルは除外する。
 */
export function fixPlans(sources: readonly (ReplaceSource & { text: string })[], fixes: readonly LineFix[]): { source: ReplaceSource; lines: ReplaceLine[] }[] {
  const byFile = new Map<string, LineFix[]>();
  for (const f of fixes) (byFile.get(f.file) ?? byFile.set(f.file, []).get(f.file)!).push(f);
  return sources.flatMap((source) => {
    const wanted = byFile.get(source.file);
    if (!wanted || source.readOnly) return [];
    const rows = source.text.split("\n");
    const byLine = new Map<number, ReplaceLine>();
    for (const f of wanted) {
      const before = rows[f.line - 1];
      if (before === undefined) continue;
      const prev = byLine.get(f.line);
      if (prev?.remove) continue;
      if (f.fix.kind === "replace-lines") {
        // 複数行を 1 行に統合する修正（@mask ブロックの @scene-change 化など）: 先頭行を置換し後続行を削除扱いにする（他修正と重複する行はスキップ）
        const m = prev ? null : applyLinesFix(rows, f.line - 1, f.fix);
        if (!m || Array.from({ length: m.count - 1 }, (_, k) => f.line + 1 + k).some((l) => byLine.has(l))) continue;
        byLine.set(f.line, { line: f.line, before, after: m.text, count: 1, spans: [{ at: 0, length: before.length }] });
        for (let k = 1; k < m.count; k++) byLine.set(f.line + k, { line: f.line + k, before: rows[f.line - 1 + k]!, after: "", count: 0, spans: [], remove: true });
        continue;
      }
      const r = applyFix(prev ? prev.after : before, f.fix, prev ? undefined : f.column);
      if (!r) continue;
      if (r.remove) byLine.set(f.line, { line: f.line, before, after: "", count: 1, spans: [], remove: true });
      else byLine.set(f.line, { line: f.line, before, after: r.text, count: (prev?.count ?? 0) + 1, spans: prev ? prev.spans : [{ at: r.at, length: r.length }] });
    }
    const lines = [...byLine.values()].sort((a, b) => a.line - b.line);
    return lines.length > 0 ? [{ source, lines }] : [];
  });
}

/** 行削除リストを一括置換と共通の削除用 ReplaceLine 計画に変換する。 */
export function removalPlans(sources: readonly (ReplaceSource & { text: string })[], removals: readonly LineRemoval[]): { source: ReplaceSource; lines: ReplaceLine[] }[] {
  return fixPlans(sources, removals.map((r) => ({ file: r.file, line: r.line, fix: { kind: "delete-line", text: r.text } })));
}

export const lineKey = (file: string, line: number) => `${file}:${line}`;

/** UI 上でチェック解除されたファイル・行および読み取り専用ファイルを除いた実行計画を返す。 */
export function selectedPlans(files: readonly ReplaceFile[], offFiles: ReadonlySet<string>, offLines: ReadonlySet<string>): { source: ReplaceFile; lines: ReplaceLine[] }[] {
  return files.flatMap((source) => {
    if (source.readOnly || offFiles.has(source.file)) return [];
    const lines = source.lines.filter((l) => !offLines.has(lineKey(source.file, l.line)));
    return lines.length > 0 ? [{ source, lines }] : [];
  });
}

// ---- 置換実行（エディタで開いているファイルはエディタ変更、未オープンはファイル保存 API 経由） ----

export interface ReplaceHost {
  /** 指定ファイルがエディタで開かれていれば現在のテキストを返す（未オープン時は null）。 */
  openText(file: string): string | null;
  /** 開いているファイルにエディタの編集トランザクションとして反映する（⌘Z で Undo 可能、ディスク保存は自動保存に委ねる）。 */
  applyOpen(file: string, text: string): void;
  /** 指定ファイルが現在読み取り専用か再確認する。 */
  readOnly(file: string): boolean;
  /** ディスク上の最新テキストとコンテンツハッシュを読み取る。 */
  read(file: string): Promise<{ text: string; hash: string }>;
  /** ファイル保存 API 経由で書き込む（変更履歴に記録される）。外部変更で競合（409）した場合は false を返す。 */
  write(file: string, text: string, baseHash: string): Promise<boolean>;
}

export interface ReplaceOutcome {
  /** 置換された総件数と対象ファイル名一覧。 */
  replaced: number;
  files: string[];
  /** 読み取り専用のためスキップしたファイル名一覧。 */
  readOnly: string[];
  /** 検索後に外部で変更されており（ハッシュ不一致または 409）スキップしたファイル名一覧。 */
  conflicted: string[];
  /** 通信エラー等で書き込みに失敗したファイル名一覧。 */
  failed: string[];
  /** プレビュー生成後に行内容が変化していたため一部または全部の行をスキップしたファイル名一覧。 */
  stale: string[];
  /** 更新された各ファイルの変更前後テキスト（open=true はエディタ反映分。一括 Undo 用に保持）。 */
  changes: { file: string; before: string; after: string; open: boolean }[];
}

/** 置換計画を順次実行する。途中で失敗したファイルがあっても残りの処理を継続し、未オープンファイルは直前に再読み込みしてハッシュ一致を確認してから書き込む。 */
export async function runReplace(host: ReplaceHost, plans: readonly { source: ReplaceSource; lines: readonly ReplaceLine[] }[]): Promise<ReplaceOutcome> {
  const out: ReplaceOutcome = { replaced: 0, files: [], readOnly: [], conflicted: [], failed: [], stale: [], changes: [] };
  for (const { source, lines } of plans) {
    const { file } = source;
    if (host.readOnly(file)) {
      out.readOnly.push(file);
      continue;
    }
    const open = host.openText(file);
    let text = open;
    if (text === null) {
      try {
        const disk = await host.read(file);
        if (disk.hash !== source.hash) {
          out.conflicted.push(file);
          continue;
        }
        text = disk.text;
      } catch (e) {
        console.error(e);
        out.failed.push(file);
        continue;
      }
    }
    const applied = applyReplace(text, lines);
    if (applied.stale > 0) out.stale.push(file);
    if (applied.count === 0) continue;
    if (open !== null) host.applyOpen(file, applied.text);
    else {
      try {
        if (!(await host.write(file, applied.text, source.hash))) {
          out.conflicted.push(file);
          continue;
        }
      } catch (e) {
        console.error(e);
        out.failed.push(file);
        continue;
      }
    }
    out.replaced += applied.count;
    out.files.push(file);
    out.changes.push({ file, before: text, after: applied.text, open: open !== null });
  }
  return out;
}
