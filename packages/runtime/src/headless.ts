import type { Diagnostic } from "@liminalia/lang";
import type { ChoiceLook, Host, PresentEvent } from "./host.ts";
import type { Value } from "./value.ts";

export type TraceEntry =
  /** label は名前欄に表示する文字列（翻訳名や一時表示名。speaker と同一の場合は省略）。 */
  | { type: "page"; file: string; line: number; speaker: string | null; label?: string; text: string; voice?: string }
  | { type: "command"; name: string; args: Record<string, Value> }
  | { type: "choice"; options: string[]; selected: number | null }
  | { type: "diagnostic"; diagnostic: Diagnostic };

export interface HeadlessOptions {
  loadSource(file: string): Promise<string>;
  /** プロジェクトデータ（paths.data 配下の JSON）を読み込む関数（コマンドの ctx.data 用。省略時はデータ参照不可）。 */
  loadData?(name: string): Promise<unknown>;
  /**
   * 選択肢で順番に選ぶ指定のキュー。数値はインデックス（0 始まり）、文字列は選択肢ラベル（完全一致または部分一致）。
   * キューを使い切った後は whenChoicesRunOut に従う。文字列に一致する選択肢が無い場合は `unknown-option` 診断を記録してフォールバックする。
   */
  choices?: (number | string)[];
  /**
   * choices キューを使い切った後の選択戦略。既定は `"rotate"`（同一選択肢に再到達するたび次の候補を順番に選ぶため、
   * ハズレ選択肢で元の選択肢へループする構造でも最終的に全候補を試して先へ進める）。
   */
  whenChoicesRunOut?: "rotate" | "first" | "stop";
  /** 実行を打ち切る最大ページ数。 */
  maxPages?: number;
}

/**
 * UI を持たないヘッドレス実行用の Host 実装。待機処理はすべて即座に完了し、実行イベントを trace 配列に記録する。
 * 単体テスト、CLI の `lim trace`、AI エージェントによる動作確認で使用する。
 */
export class HeadlessHost implements Host {
  /**
   * 自動実行モードフラグ（Host.automated）。既定の true では対話コマンドの autoplay ハンドラで即座に進行する。
   * テスト内で `present` をモックしてプレイヤーの UI 操作をシミュレートする場合は false に設定する。
   */
  automated = true;
  readonly trace: TraceEntry[] = [];
  private page: Extract<TraceEntry, { type: "page" }> | null = null;
  private pages = 0;
  private readonly choices: (number | string)[];
  private readonly seenChoices = new Map<string, number>();
  /** 選択肢（位置 + 選択肢文言）ごとの前回到達時ページ数と、本文ページを挟まず連続到達した回数（無限選択肢ループの検出用）。 */
  private readonly choiceLoops = new Map<string, { pages: number; repeats: number }>();
  onLimit: (() => void) | null = null;
  /** ランタイムの現在実行位置を返すコールバック。無限ループや不一致選択肢の診断にファイル名・行番号を付与するために使用する。 */
  where: (() => { file: string; line: number } | null) | null = null;

  constructor(private readonly options: HeadlessOptions) {
    this.choices = [...(options.choices ?? [])];
  }

  loadSource(file: string): Promise<string> {
    return this.options.loadSource(file);
  }

  loadData(name: string): Promise<unknown> {
    return this.options.loadData ? this.options.loadData(name) : Promise.resolve(undefined);
  }

  async present(event: PresentEvent): Promise<Value | void> {
    switch (event.type) {
      case "page":
        this.page = { type: "page", file: event.at.file, line: event.at.line, speaker: event.speaker, ...(event.label ? { label: event.label } : {}), text: "", ...(event.voice ? { voice: `${event.voice.folder}/${event.voice.file}` } : {}) };
        this.trace.push(this.page);
        if (++this.pages >= (this.options.maxPages ?? Infinity)) this.onLimit?.();
        break;
      case "text":
        if (this.page) this.page.text += event.text;
        break;
      case "br":
        if (this.page) this.page.text += "\n";
        break;
      case "command":
        this.trace.push({ type: "command", name: event.name, args: event.args });
        break;
    }
  }

  async waitClick(): Promise<void> {}

  /** 診断出力用の現在位置を返す（位置不明時は `{ file: "", line: 0 }`）。 */
  private place(): { file: string; line: number } {
    const at = this.where?.() ?? null;
    return at ? { file: at.file, line: at.line } : { file: "", line: 0 };
  }

  async choose(texts: string[], _signal?: AbortSignal, looks?: (ChoiceLook | null)[]): Promise<number | null> {
    // テキストを持たない画像ボタンやクリッカブル領域の選択肢は画像パスで記録する
    const options = texts.map((t, i) => t || looks?.[i]?.image || t);
    const key = options.join("\u0000");
    // 本文ページを一度も出力せずに同じ選択肢へ戻り続ける無限ループを検出し、全選択肢を一巡しても抜けられなければ停止する
    // （停止しないとランタイムの最大ステップ数上限に達するまで trace が肥大化する）。
    // 同じ選択肢文言でもシナリオ上の別行にある選択肢は別個に集計する（「次へ」のみの選択肢を連続配置した構成を誤検出しないため）
    const at = this.where?.();
    const loopKey = at ? `${at.file}:${at.line}\u0000${key}` : key;
    const loop = this.choiceLoops.get(loopKey);
    const repeats = loop && loop.pages === this.pages ? loop.repeats + 1 : 0;
    this.choiceLoops.set(loopKey, { pages: this.pages, repeats });
    if (repeats > Math.max(2, options.length * 2)) {
      this.trace.push({ type: "choice", options, selected: null });
      this.trace.push({
        type: "diagnostic",
        diagnostic: { severity: "warning", code: "choice-loop", message: `選択肢「${options.join(" / ")}」に、本文を挟まずに ${repeats} 回続けて戻ったため止めました（どれを選んでも本文の無い選択肢へ戻ります）`, ...this.place(), hint: "抜ける選択肢を追加するか、--choose で選ぶものを決めます" },
      });
      this.onLimit?.();
      return null;
    }
    let next = this.choices.shift();
    if (typeof next === "string") {
      const text = next;
      const exact = options.indexOf(text);
      next = exact >= 0 ? exact : options.findIndex((o) => o.includes(text));
      if (next < 0) {
        this.trace.push({ type: "diagnostic", diagnostic: { severity: "warning", code: "unknown-option", message: `選ぶ選択肢「${text}」がありません（${options.join(" / ")}）`, ...this.place() } });
        next = undefined;
      }
    }
    const policy = this.options.whenChoicesRunOut ?? "rotate";
    let selected: number | null;
    if (next !== undefined) selected = next;
    else if (policy === "stop") selected = null;
    else if (policy === "first") selected = 0;
    else {
      const seen = this.seenChoices.get(key) ?? 0;
      this.seenChoices.set(key, seen + 1);
      selected = seen % options.length;
    }
    this.trace.push({ type: "choice", options, selected });
    return selected;
  }

  onDiagnostic(diagnostic: Diagnostic): void {
    this.trace.push({ type: "diagnostic", diagnostic });
  }
}
