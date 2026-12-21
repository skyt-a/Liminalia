/**
 * シナリオエディタ以外の各画面（タイムライン・BGM ループ・ボイス割当・ゲーム設定など）で行った編集を、その画面の ⌘Z / ⇧⌘Z で Undo / Redo する履歴管理。
 * 全ファイル一括置換や「まとめて修正」のような複数ファイル横断の変更も1操作として記録し、通知トーストの「元に戻す」から一括で巻き戻せる（`undoEntry`）。
 *
 * 対象範囲と CodeMirror 履歴との整合ルール:
 * - 各画面は自分が記録した操作のみを新しい順に巻き戻し、シナリオエディタ上での直接編集は別画面からは取り消さない（意図しない変更消失を防ぐため）。
 * - シナリオファイルのほか、`liminalia.json`（`"@config"`）や翻訳ファイル（`"@lang/<言語>"`）もホストコールバック経由で同様に扱う。
 * - 現在エディタで開いているファイルへの変更はエディタ変更として適用されており、記録時点の履歴深度（`depth`）から進んでいなければ CodeMirror の `undo()` / `redo()` をそのまま呼んで履歴を一本化する。
 * - 記録後にエディタ側で追加入力や先行 Undo が行われ、現在の内容が記録時の「変更後」と食い違っている場合は `stale` として巻き戻しを拒否する。
 * - 開いていないファイルはディスク上の内容が記録時と一致する場合のみ書き戻し、すでに「変更前」の内容に戻っているファイルはスキップする。
 */

/** 1ファイル分の変更ステップ。`depth` は開いているファイルをエディタ経由で変更した直後の CodeMirror Undo 履歴深度（非オープンファイルは `null`）。 */
export interface UndoStep {
  file: string;
  before: string;
  after: string;
  depth: number | null;
}

/** 現在開いているファイルに対するエディタ操作アダプタ。 */
export interface UndoEditor {
  file: string;
  readOnly?: boolean;
  text(): string;
  /** CodeMirror の現在の Undo / Redo 履歴深度を返す。 */
  depth(): number;
  redoDepth(): number;
  /** CodeMirror のネイティブ `undo` / `redo` を実行する。 */
  undo(): void;
  redo(): void;
  /** ドキュメント全文をユーザー編集トランザクションとして置換する。 */
  replace(text: string): void;
}

export interface EditUndoHost {
  editor(file: string): UndoEditor | null;
  read(file: string): Promise<{ text: string; hash: string }>;
  /** ファイルのハッシュが `baseHash` と一致する場合のみ書き込む（競合時は `false`）。 */
  write(file: string, text: string, baseHash: string): Promise<boolean>;
}

/** Undo / Redo 実行結果。`ok`: 成功（`disk` はディスク書き込みを伴ったか）、`empty`: 対象履歴なし、`stale`: 後続変更との競合により中止。 */
export type UndoResult = { kind: "ok"; disk: boolean } | { kind: "empty" } | { kind: "stale"; file: string } | { kind: "partial"; files: string[] };

/** 画面ごとに保持する最大 Undo 履歴件数。 */
const LIMIT = 50;

/** 1回分の記録済み操作ステップ配列（`undoEntry` の識別キーとしても使用）。 */
export type UndoOp = readonly UndoStep[];

type Plan = { step: UndoStep; how: "history" | "replace" | "none" } | { step: UndoStep; how: "disk"; hash: string };

export class EditUndo {
  private busy = false;
  private readonly done: UndoStep[][] = [];
  private readonly undone: UndoStep[][] = [];

  constructor(private readonly host: EditUndoHost) {}

  /** 1操作分の変更ステップ群を記録し、Redo スタックをクリアする（実質的な内容変化がない場合は記録せず `null` を返す）。 */
  record(steps: readonly UndoStep[]): UndoOp | null {
    const real = steps.filter((s) => s.before !== s.after);
    if (real.length === 0) return null;
    this.done.push(real);
    if (this.done.length > LIMIT) this.done.shift();
    this.undone.length = 0;
    return real;
  }

  /** 指定した操作が現在も Undo スタック内に残っているか判定する。 */
  has(op: UndoOp): boolean {
    return this.done.includes(op as UndoStep[]);
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** 次に Undo される直近の操作を返す（履歴が空なら `null`）。 */
  nextUndo(): UndoOp | null {
    return this.done.at(-1) ?? null;
  }

  /** 次に Redo される操作を返す（Redo スタックが空なら `null`）。 */
  nextRedo(): UndoOp | null {
    return this.undone.at(-1) ?? null;
  }

  /** 最新の記録済み操作を1つ元に戻す。 */
  undo(): Promise<UndoResult> {
    return this.move(this.done, this.undone, this.done.at(-1), "back");
  }

  /** 直前に元に戻した操作をやり直す。 */
  redo(): Promise<UndoResult> {
    return this.move(this.undone, this.done, this.undone.at(-1), "forward");
  }

  /**
   * 指定した操作をピンポイントで元に戻す（通知トーストの「元に戻す」用）。
   * 最新操作でなくても、対象ファイル群がその後変更されていなければ巻き戻せる（変更されていれば `stale`、すでに巻き戻し済みなら `empty`）。
   */
  undoEntry(op: UndoOp): Promise<UndoResult> {
    return this.move(this.done, this.undone, this.has(op) ? (op as UndoStep[]) : undefined, "back");
  }

  private async move(from: UndoStep[][], to: UndoStep[][], op: UndoStep[] | undefined, dir: "back" | "forward"): Promise<UndoResult> {
    if (!op || this.busy) return { kind: "empty" };
    this.busy = true;
    try {
      return await this.apply(from, to, op, dir);
    } finally {
      this.busy = false;
    }
  }

  private async apply(from: UndoStep[][], to: UndoStep[][], op: UndoStep[], dir: "back" | "forward"): Promise<UndoResult> {
    const steps = dir === "back" ? [...op].reverse() : op;
    const now = (s: UndoStep) => (dir === "back" ? s.after : s.before);
    const next = (s: UndoStep) => (dir === "back" ? s.before : s.after);
    // 書き込みを始める前に、全対象ファイルが記録時点の内容と一致しているか事前検証する（1つでも競合していれば一切書き換えない）
    const plans: Plan[] = [];
    for (const step of steps) {
      const ed = this.host.editor(step.file);
      if (ed && ed.file === step.file) {
        // エディタ側の ⌘Z で先行して変更前の内容に戻っている場合は適用済みとしてスキップする
        if (ed.text() === next(step)) {
          plans.push({ step, how: "none" });
          continue;
        }
        if (ed.readOnly || ed.text() !== now(step)) return { kind: "stale", file: step.file };
        const top = dir === "back" ? ed.depth() === step.depth : step.depth !== null && ed.depth() === step.depth - 1 && ed.redoDepth() > 0;
        plans.push({ step, how: step.depth !== null && top ? "history" : "replace" });
      } else {
        const disk = await this.host.read(step.file);
        if (disk.text === next(step)) {
          plans.push({ step, how: "none" });
          continue;
        }
        if (disk.text !== now(step)) return { kind: "stale", file: step.file };
        plans.push({ step, how: "disk", hash: disk.hash });
      }
    }
    // ディスクへの書き込みがすべて成功するまでエディタの履歴は動かさない。
    const written: UndoStep[] = [];
    const restore = async (): Promise<string[]> => {
      const failed: string[] = [];
      for (const step of written.reverse()) {
        try {
          const current = await this.host.read(step.file);
          if (current.text === now(step)) continue;
          // 途中で別の編集が入ったファイルは復元時にも上書きしない。
          if (current.text !== next(step) || !await this.host.write(step.file, now(step), current.hash)) failed.push(step.file);
        } catch {
          // 復元できないファイルをまとめて通知し、残りの復元も試す。
          failed.push(step.file);
        }
      }
      return failed;
    };
    const conflict = async (file: string): Promise<UndoResult> => {
      const files = await restore();
      return files.length ? { kind: "partial", files } : { kind: "stale", file };
    };
    for (const p of plans) {
      if (p.how !== "disk") continue;
      const { step } = p;
      if (this.host.editor(step.file)?.file === step.file) return conflict(step.file);
      try {
        if (!await this.host.write(step.file, next(step), p.hash)) return conflict(step.file);
        written.push(step);
      } catch (error) {
        const files = await restore();
        if (files.length) return { kind: "partial", files };
        throw error;
      }
    }
    // 通信中のペイン切り替えや追加入力を検出し、再検証と反映の間には await を挟まない。
    const editors = [];
    for (const p of plans) {
      if (p.how === "none" || p.how === "disk") continue;
      const ed = this.host.editor(p.step.file);
      if (!ed || ed.readOnly || ed.file !== p.step.file || ed.text() !== now(p.step)) return conflict(p.step.file);
      editors.push({ ed, p });
    }
    for (const { ed, p } of editors) {
      if (p.how === "history") {
        if (dir === "back") ed.undo();
        else ed.redo();
      }
      // CodeMirror の履歴トランザクション結合単位の差で期待テキストとずれた場合は、全文置換で内容を一致させる
      if (ed.text() !== next(p.step)) ed.replace(next(p.step));
    }
    const index = from.indexOf(op);
    if (index >= 0) {
      from.splice(index, 1);
      to.push(op);
    }
    return { kind: "ok", disk: written.length > 0 };
  }
}
