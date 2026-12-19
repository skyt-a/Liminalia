import type { Diagnostic } from "@liminalia/lang";
import type { ChoiceLook, Host, PresentEvent, RuntimeSnapshot, Value, PrefetchItem } from "@liminalia/runtime";
import type { DomHost } from "../dom-host.ts";
import { plainText, voiceSpeakers, type Backlog } from "./backlog.ts";

/** Session から参照するシステムコントローラ側のインターフェース。 */
export interface SessionOwner {
  /** 新規ページの表示直前に呼ばれるフック（スキップ判定・既読記録・ページ数更新用。key は既読識別用のページキー）。 */
  beforePage(at: { file: string; line: number; key?: string }): void;
  /** ページをバックログへ追加した直後に呼ばれるフック（バックログジャンプ用の再開スナップショット付与用）。 */
  afterPage?(): void;
  /** クリック待ち開始時のオート進行待機時間（ミリ秒）を返す（オート無効時は null）。 */
  autoDelay(chars: number): number | null;
  /** 選択肢の表示開始・終了状態を通知する。 */
  setChoosing(active: boolean): void;
  /** ロールバック後の再訪選択肢で選択を固定する場合、そのインデックスを返す（setChoosing(true) の直後に評価）。 */
  fixedChoice?(): number | null;
  /** 選択肢が決定された際に選択インデックスを通知する。 */
  chose?(index: number): void;
  /** @choice の選択肢が決定された際（タイムアウトによる default 選択を含む）に選択テキストをバックログ記録用に通知する。 */
  chosenText?(text: string): void;
  /** 各選択肢のジャンプ先が既読かどうかを判定する（判定不能な項目は false）。 */
  choiceRead?(targets: readonly (string | null)[]): Promise<boolean[]>;
  /** ボイス再生された話者 ID を通知する（設定画面のキャラクター別音量に表示するため）。 */
  heardVoice?(speaker: string): void;
  /** レンダラーへコマンドを送出する直前のフック（ムービーや立ち絵差分の解放記録用）。 */
  command?(name: string, args: Record<string, Value>): void;
  /** レンダラーでのコマンド描画完了後のフック（メッセージ枠の表示状態変化などの同期用）。 */
  afterCommand?(name: string): void;
  /** クリック待ち状態への遷移・解除を通知する。 */
  waitingChanged?(waiting: boolean): void;
  /** テキスト読み上げ（セルフボイシング）が発話中かどうかを返す（オート進行時は発話完了まで待機する）。 */
  speaking?(): boolean;
  /** 選択肢の制限時間を有効にするか（設定の「選択肢の制限時間」。false の場合はタイムアウトさせず残り時間バーも非表示にする）。 */
  choiceTimers?(): boolean;
  onDiagnostic(d: Diagnostic): void;
}

/**
 * 単一のプレイセッション（Runtime 1 インスタンス）と DomHost の間を仲介する Host アダプタ（Session）。
 * 実際のステージ描画は DomHost に委譲しつつ、バックログ記録・オート／スキップ制御・選択肢状態の管理を行う。
 * ロードやタイトル復帰時は close() で切断し、破棄済み Runtime の残存イベントがステージへ届かないよう遮断する。
 */
/** オート進行時、ボイス再生（またはテキスト読み上げ）完了から次ページへ送るまでの余韻待機時間（ミリ秒）。 */
const VOICE_AUTO_GAP = 600;
/** テキスト読み上げの完了を確認するポーリング間隔（ミリ秒）。 */
const SPEECH_POLL = 200;

export class Session implements Host {
  private alive = true;
  private autoTimer: ReturnType<typeof setTimeout> | undefined;
  /** 現在表示中ページの話者 ID。 */
  private speaker: string | null = null;

  constructor(
    private readonly host: DomHost,
    private readonly owner: SessionOwner,
    private readonly log: Backlog,
  ) {}

  close(): void {
    this.alive = false;
    clearTimeout(this.autoTimer);
  }

  /** 自動実行モードで動作中かどうか（DomHost.automated。コマンドの自動進行に使用）。 */
  get automated(): boolean {
    return this.host.automated;
  }

  clock(): { ms: number; offsetMinutes: number } {
    const date = new Date();
    return { ms: date.getTime(), offsetMinutes: date.getTimezoneOffset() };
  }

  loadSource(file: string): Promise<string> {
    return this.host.loadSource(file);
  }

  loadData(name: string): Promise<unknown> {
    return this.host.loadData ? this.host.loadData(name) : Promise.resolve(undefined);
  }

  chosen(option: { text: string; index: number }): void {
    if (this.alive) this.owner.chosenText?.(option.text);
  }

  countdown(ms: number, signal: AbortSignal): Promise<void> {
    // プレイヤー設定で選択肢の制限時間が無効な場合はタイムアウトさせず、選択完了またはセッション破棄（abort）まで待機する
    if (this.owner.choiceTimers?.() === false) return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    return this.host.countdown(ms, signal);
  }

  prefetch(items: PrefetchItem[]): void {
    if (this.alive) this.host.prefetch(items);
  }

  onDiagnostic(d: Diagnostic): void {
    if (this.alive) this.owner.onDiagnostic(d);
  }

  async reconcile(snapshot: Pick<RuntimeSnapshot, "stage" | "dialogue">, signal: AbortSignal): Promise<void> {
    if (!this.alive || signal.aborted) return;
    if (snapshot.dialogue) {
      this.track(snapshot.dialogue.header);
      for (const part of snapshot.dialogue.page.parts) this.track("br" in part ? { type: "br" } : { type: "text", ...part });
    }
    await this.host.reconcile(snapshot, signal);
    if (this.alive) this.owner.afterCommand?.("restore");
  }

  private track(event: PresentEvent): void {
    switch (event.type) {
      case "page":
        this.owner.beforePage(event.key ? { ...event.at, key: event.key } : event.at);
        this.speaker = event.speaker;
        this.log.page(event.speaker, event.at, event.voice, event.label, event.with);
        this.owner.afterPage?.();
        // 同時再生ボイスの副話者も含めて登場済み話者として通知する（設定画面のキャラクター別音量リスト用）
        for (const who of voiceSpeakers(event.voice, event.speaker)) this.owner.heardVoice?.(who);
        break;
      case "command":
        this.owner.command?.(event.name, event.args);
        // 本文途中のインライン @voice コマンド（Runtime は本文内の @voice のみ Host へ送出する）
        if (event.name === "voice") {
          this.log.voice({ file: String(event.args.file ?? ""), volume: Number(event.args.volume ?? 100), folder: String(event.args.folder ?? "voice") });
          if (this.speaker !== null) this.owner.heardVoice?.(this.speaker);
        }
        break;
      case "text":
        this.log.text(event.text, event.ruby, event.style);
        break;
      case "br":
        this.log.br();
        break;
    }
  }

  async present(event: PresentEvent): Promise<Value | void> {
    if (!this.alive) return;
    this.track(event);
    if (event.type !== "command") return this.host.present(event);
    // 選択肢の制限時間が無効な場合は残り時間プログレスバーの表示コマンドもスキップする
    if (event.name === "choice-timer" && this.owner.choiceTimers?.() === false) return;
    const result = await this.host.present({ ...event, stage: structuredClone(event.stage) });
    if (this.alive) this.owner.afterCommand?.(event.name);
    return result;
  }

  async waitClick(signal: AbortSignal): Promise<void> {
    if (!this.alive) return;
    this.scheduleAuto(true);
    try {
      // DomHost がクリック待ち状態（host.waiting === true）に入ってからシステム側へ状態変化を通知する
      const waiting = this.host.waitClick(signal);
      this.owner.waitingChanged?.(true);
      await waiting;
    } finally {
      clearTimeout(this.autoTimer);
      if (this.alive) this.owner.waitingChanged?.(false);
    }
  }

  /**
   * オート進行タイマーを予約（または再スケジュール）する。
   * クリック待ち開始時のほか、クリック待ち中にオート有効化やモーダル画面クローズで進行条件が変化した際にも呼ばれる。
   */
  scheduleAuto(entering = false): void {
    if (!this.alive || (!entering && !this.host.waiting)) return;
    clearTimeout(this.autoTimer);
    this.waitedSpeech = false;
    const delay = this.owner.autoDelay([...plainText(this.log.current)].length);
    if (delay === null) return;
    this.autoTimer = setTimeout(() => this.autoAdvance(), delay);
  }

  /** オート進行を実行する。ボイス再生中またはテキスト読み上げ中は完了後に余韻時間を置いてから進行する。 */
  private autoAdvance(): void {
    // 待機中にモーダル画面が開かれた場合やオートが解除された場合は進行しない（画面クローズ時に再スケジュールされる）
    if (!this.alive || !this.host.waiting || this.owner.autoDelay(0) === null) return;
    const rest = this.host.audio.voiceRemaining();
    if (rest > 0) {
      this.autoTimer = setTimeout(() => this.autoAdvance(), rest + VOICE_AUTO_GAP);
      return;
    }
    // テキスト読み上げの発話中はポーリングで待機し、完了後に余韻を置いてから送る
    if (this.owner.speaking?.()) {
      this.waitedSpeech = true;
      this.autoTimer = setTimeout(() => this.autoAdvance(), SPEECH_POLL);
      return;
    }
    if (this.waitedSpeech) {
      this.waitedSpeech = false;
      this.autoTimer = setTimeout(() => this.autoAdvance(), VOICE_AUTO_GAP);
      return;
    }
    this.host.advance();
  }

  /** テキスト読み上げ完了を待機したかどうか（完了直後に VOICE_AUTO_GAP の余韻を挟むためのフラグ）。 */
  private waitedSpeech = false;

  async choose(options: string[], signal: AbortSignal, looks?: (ChoiceLook | null)[], targets?: (string | null)[]): Promise<number | null> {
    if (!this.alive) return null;
    this.owner.setChoosing(true);
    try {
      // 既読判定でエラーが起きた場合は既読マーカーなしで選択肢を表示する
      const read = targets && this.owner.choiceRead ? await this.owner.choiceRead(targets).catch(() => []) : [];
      if (!this.alive || signal.aborted) return null;
      const selected = await this.host.choose(options, signal, looks, targets, this.owner.fixedChoice?.() ?? null, read);
      if (selected !== null && this.alive) this.owner.chose?.(selected);
      return selected;
    } finally {
      if (this.alive) this.owner.setChoosing(false);
    }
  }
}
