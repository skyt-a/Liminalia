import type { StageState } from "@liminalia/runtime";

/**
 * 描画レイヤーのイベント型（`RenderContext.on`）。カスタム演出が名前欄や立ち絵レイヤーを `MutationObserver` で監視せずに、
 * ページ・話者・立ち絵・ロード状態の変化へ同期するために使用する。
 * - `page`: 新しいページの表示を開始した直後（前ページの本文消去直後。`speaker` は話者で地の文は `null`、`label` は名前欄の表示文字列）
 * - `speaker`: 話者が前ページから変化したとき（地の文への変化も含む。`previous` は直前の話者）
 * - `sprites`: 表示中の立ち絵状態（`stage.sprites` のキャラクター、立ち絵セット、差分）が変化したとき。DOM 要素を操作する場合は `ctx.spriteReady(who)` を待つ
 * - `restore`: セーブ状態からステージを再構築した直後（ロード、ロールバック、Studio プレビューを含む。全 `restorers` 実行完了後）
 * - `load-end`: システムのロード処理（スロット、バックログ、前の選択肢、章、フローチャート）による再構築が完了したとき（`from` は `load-start` と同じ）
 * - `screen-close`: システム画面またはカスタム画面が閉じたとき。`menu-close` はそのうちポーズメニュー（右クリック / Esc）が閉じたとき
 */
export type RenderEvent =
  | { type: "page"; at: { file: string; line: number }; speaker: string | null; label: string | null }
  | { type: "speaker"; speaker: string | null; previous: string | null }
  | { type: "sprites"; sprites: StageState["sprites"]; stage: StageState }
  | { type: "restore"; stage: StageState }
  | { type: "load-end"; from: "slot" | "backlog" | "choice" | "flowchart" | "chapter" }
  | { type: "screen-close"; name: string }
  | { type: "menu-close" };

export type RenderEventType = RenderEvent["type"];
export type RenderEventOf<T extends RenderEventType> = Extract<RenderEvent, { type: T }>;

/** 描画イベントのリスナー管理クラス。 */
export class RenderEvents {
  private readonly listeners = new Map<RenderEventType, Set<(e: RenderEvent) => void>>();

  on<T extends RenderEventType>(type: T, listener: (e: RenderEventOf<T>) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const l = listener as (e: RenderEvent) => void;
    set.add(l);
    return () => void set.delete(l);
  }

  emit(event: RenderEvent): void {
    for (const l of [...(this.listeners.get(event.type) ?? [])]) {
      try {
        l(event);
      } catch (e) {
        console.warn(`描画の出来事 ${event.type} の受け手が失敗しました`, e);
      }
    }
  }
}
