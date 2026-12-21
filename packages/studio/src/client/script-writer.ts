import type { StudioScript } from "../plugin.ts";
import type { Api } from "./api.ts";
import type { UndoStep } from "./edit-undo.ts";
import { toFile, toLf } from "./model/eol.ts";
import type { LineEdit } from "./model/line-edits.ts";
import { planLineEdits } from "./model/line-edits.ts";

interface SplitEditor {
  readOnly: boolean;
  text(): string;
  replace(text: string): number;
}

/** シナリオエディタ以外のビュー（フローチャートやシーン一覧など）からシナリオ行を更新するためのホスト依存インターフェース。 */
export interface ScriptWriterHost {
  api: Api;
  script: StudioScript;
  splitEditor?(file: string): SplitEditor | null;
  /** 現在開いているファイルの未保存変更を書き込む（マージ解決中は reject する）。 */
  flush(): Promise<void>;
  /** 書き込み完了後にファイル一覧とプロジェクト全体の診断を再取得する。 */
  changed(): Promise<void>;
  /** 開いているファイルのエディタ Undo 履歴の深さを返す（Undo ステップ記録用）。 */
  undoDepth?(): number;
  /** 実行した一連の書き換えステップをビュー側の ⌘Z 履歴（edit-undo.ts）へ記録する。 */
  recorded?(steps: UndoStep[]): void;
}

/** 書き込みに失敗したファイル情報。readonly は読み取り専用、changed は読み込み後の競合変更を表す。 */
export interface ScriptWriteFailure {
  file: string;
  reason: "readonly" | "changed";
}

/**
 * 各ビューからシナリオファイルを書き換えるヘルパー。
 * すべての更新は書き込み API（PUT /file）を経由するため変更履歴に記録され、読み込み後に外部変更があった場合は上書きを防止する。
 * エディタで開いているファイルはエディタ変更として適用し（⌘Z と自動保存に統合）、閉じているファイルは読み込んで直接書き込む。
 */
export class ScriptWriter {
  constructor(private readonly host: ScriptWriterHost) {}

  /** 開いているファイルの保留中の保存を即座に完了させる。 */
  flush(): Promise<void> {
    return this.host.flush();
  }

  /** 未保存の変更をフラッシュしたうえで、指定ファイルの最新テキストとハッシュを取得する。 */
  async read(file: string): Promise<{ text: string; hash: string }> {
    await this.host.flush();
    const f = await this.host.api.file(file);
    return { text: f.text, hash: f.hash };
  }

  /** ファイル別の行編集リストを適用する（同一ファイル内の編集はすべて適用するか一切適用しないかのアトミック操作）。 */
  async apply(edits: ReadonlyMap<string, readonly LineEdit[]>): Promise<{ written: string[]; failed: ScriptWriteFailure[] }> {
    const written: string[] = [];
    const failed: ScriptWriteFailure[] = [];
    const steps: UndoStep[] = [];
    for (const [file, list] of edits) {
      if (list.length === 0) continue;
      const split = this.host.splitEditor?.(file);
      const r = split ? await this.applySplit(file, list, split)
        : this.host.script.current()?.file === file ? await this.applyOpen(file, list) : await this.applyClosed(file, list);
      if (typeof r === "string") failed.push({ file, reason: r });
      else {
        written.push(file);
        steps.push(r);
      }
    }
    if (steps.length > 0) this.host.recorded?.(steps);
    if (written.length > 0) await this.host.changed();
    return { written, failed };
  }

  private async applySplit(file: string, edits: readonly LineEdit[], editor: SplitEditor): Promise<ScriptWriteFailure["reason"] | UndoStep> {
    if (editor.readOnly) return "readonly";
    const before = editor.text();
    const after = applyLineEdits(before, edits);
    if (after === null) return "changed";
    const depth = editor.replace(after);
    await this.host.flush();
    return { file, before, after, depth };
  }

  private async applyOpen(file: string, edits: readonly LineEdit[]): Promise<ScriptWriteFailure["reason"] | UndoStep> {
    const before = this.host.script.text() ?? "";
    const r = this.host.script.apply(edits.map((e) => ({ ...e, file })));
    if (!r.ok) return r.reason === "readonly" ? "readonly" : "changed";
    const step: UndoStep = { file, before, after: this.host.script.text() ?? "", depth: this.host.undoDepth?.() ?? null };
    await this.host.flush();
    return step;
  }

  private async applyClosed(file: string, edits: readonly LineEdit[]): Promise<ScriptWriteFailure["reason"] | UndoStep> {
    const current = await this.host.api.file(file);
    // 行内容の照合と編集適用はエディタ内と同じ LF 正規化テキスト上で行い、CRLF ファイルでも呼び出し元の expect と一致させる。
    // ディスク書き込み時には元ファイルの改行コードへ復元する
    const next = applyLineEdits(toLf(current.text), edits);
    if (next === null) return "changed";
    const text = toFile(next, current.text);
    // 読み取り後に外部で変更されていた場合は行位置ずれを防ぐため書き込まず、呼び出し元での再取得・再試行に委ねる。
    // 書き込み完了後に changed() で一括診断を行うため、個別ファイル書き込み時の全体チェックは省略する
    const w = await this.host.api.write({ file, text, baseHash: current.hash, check: false });
    return w.ok ? { file, before: current.text, after: text, depth: null } : "changed";
  }
}

/** 行編集リストをテキストへ適用する。対象行が expect と不一致または範囲外の場合は何も変更せず null を返す。 */
export function applyLineEdits(text: string, edits: readonly LineEdit[]): string | null {
  const plan = planLineEdits(text, edits);
  if (!plan.ok) return null;
  let out = text;
  for (const c of [...plan.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}
