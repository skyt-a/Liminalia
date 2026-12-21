/**
 * TTS テキスト読み上げ（設定画面の「テキスト読み上げ」）およびスクリーンリーダー向けライブリージョン管理。
 * - TTS 読み上げ: ページ表示完了時に話者名と本文をブラウザの `speechSynthesis` で読み上げる（ルビ付き語はルビの読みを使用、ボイス再生がある台詞はスキップ）。
 *   オートモード中は読み上げ完了（`speaking`）を待ってから次ページへ進める。
 *   選択肢表示時やキーボード／ゲームパッドでのボタンフォーカス移動時にも対象ラベルを読み上げ、次の操作で中断する。
 * - スクリーンリーダー連携: 本文 DOM は 1 文字ずつの要素に分割されているため、ページ完了時に連結テキストを `aria-live` 領域へ出力して読み上げさせる。
 */
import { TEXT } from "./strings.ts";

export class Accessibility {
  private readonly live: HTMLElement;
  private voiceOn = false;
  private language = "ja";

  constructor(stage: HTMLElement) {
    this.live = document.createElement("div");
    this.live.className = "lm-sr-only";
    this.live.setAttribute("role", "log");
    this.live.setAttribute("aria-live", "polite");
    stage.append(this.live);
    this.live.setAttribute("aria-relevant", "additions");
    // キーボードやゲームパッドでボタンにフォーカスが移ったときのみラベルを読み上げる（ポインタクリック時は読まない）
    stage.addEventListener("focusin", (e) => {
      if (!this.voiceOn) return;
      const el = e.target as HTMLElement | null;
      if (!el?.matches?.("button, [role=button], input, select") || !el.matches(":focus-visible")) return;
      const label = el.getAttribute("aria-label") || el.textContent || (el as HTMLInputElement).value || "";
      if (label.trim()) this.say(label.trim());
    });
  }

  /** TTS 読み上げの有効／無効と読み上げ言語を設定する。 */
  set(o: { voice: boolean; language: string }): void {
    this.voiceOn = o.voice && typeof speechSynthesis !== "undefined";
    this.language = o.language || "ja";
    if (!this.voiceOn) this.stop();
  }

  /** 次回の本文または選択肢と一緒に読み上げる補足説明キュー（`@describe` や画像の `alt`）。 */
  private descriptions: string[] = [];

  /** 視覚表示しない読み上げ専用の情景説明を追加する（次の本文または選択肢の直前に読み上げられる）。 */
  describe(text: string): void {
    const t = text.trim();
    if (t) this.descriptions.push(t);
  }

  /** 蓄積された補足説明キューを取り出してクリアする。 */
  private takeDescriptions(): string[] {
    return this.descriptions.splice(0);
  }

  /** 同じ台詞が連続しても log に新しい項目として追加する。 */
  private publish(text: string): void {
    const entry = document.createElement("span");
    entry.textContent = text;
    this.live.replaceChildren(entry);
  }

  /** ページ表示完了を通知する。`voiced` が `true`（ボイス再生あり）の場合は TTS での本文読み上げを省略する。`spoken` はルビ展開済みの読み上げ用文字列。 */
  page(speaker: string | null, text: string, voiced: boolean, spoken = text): void {
    const notes = this.takeDescriptions();
    // 本文テキストをそのままライブリージョンへ渡す（括弧の有無は `ui.text.quotes` 適用済み）。話者名との連結形式は現在の言語設定に従う
    this.publish([...notes, speaker ? TEXT.a11y.line(speaker, text) : text].join(" "));
    const read = !voiced && spoken.trim() ? [speaker ? TEXT.a11y.speak(speaker, spoken) : spoken] : [];
    if (this.voiceOn && notes.length + read.length > 0) this.say([...notes, ...read].join(" "), true);
  }

  /** 本文の TTS 読み上げが進行中か（オートモードはこの完了を待ってから次ページへ送る）。 */
  get speaking(): boolean {
    return this.voiceOn && this.reading && typeof speechSynthesis !== "undefined" && (speechSynthesis.speaking || speechSynthesis.pending);
  }

  /** 現在再生中の音声が本文読み上げか（ボタンフォーカス読み上げと区別するフラグ）。 */
  private reading = false;

  /**
   * メッセージ枠外のテキスト（章タイトル演出など）をスクリーンリーダーと TTS へ即時通知する（`RenderSystem.announce`）。
   * キューにある `@describe` の補足説明は消費せず次回の本文用に残す。
   */
  announce(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.publish(t);
    if (this.voiceOn) this.say(t);
  }

  /** 選択肢一覧の表示をスクリーンリーダーと TTS へ通知する。 */
  choices(options: readonly string[], heading: string): void {
    const notes = this.takeDescriptions();
    this.publish([...notes, TEXT.a11y.list(heading, options)].join(" "));
    if (this.voiceOn) this.say([...notes, TEXT.a11y.speakList(heading, options)].join(" "));
  }

  stop(): void {
    this.reading = false;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }

  private say(text: string, page = false): void {
    this.stop();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.language;
    if (page) {
      this.reading = true;
      // テスト用のモック実装（`EventTarget` 非継承）でも動作するよう `onend` / `onerror` プロパティで終了を受け取る
      u.onend = u.onerror = () => (this.reading = false);
    }
    speechSynthesis.speak(u);
  }
}
