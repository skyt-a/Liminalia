/**
 * プレビュー操作（一時停止、ミュート、拡大表示、カーソル追従）の状態管理とショートカットキー判定。
 * ミュート・拡大表示・追従の設定はストレージに永続化し、一時停止状態は永続化しない（起動時は常に再生状態）。
 */

/** プレビュー操作の種別（shot はスクリーンショット撮影ボタン専用でキーボードショートカットなし）。 */
export type StageAction = "pause" | "mute" | "large" | "fullscreen" | "follow" | "popout" | "shot";

/** 設定永続化用の KVS インターフェース（localStorage 互換、テスト時はモックに差し替え可能）。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEYS = { muted: "liminalia.studio.stageMuted", large: "liminalia.studio.stageLarge", follow: "liminalia.studio.stageFollow" } as const;

export class StageControls {
  paused = false;
  muted: boolean;
  large: boolean;
  /** プレビュー側でページが進行した際、シナリオエディタのカーソル行を自動追従させるか。 */
  follow: boolean;

  /** store が null またはアクセス不可の環境（localStorage 無効時など）でもメモリ上で動作する。 */
  constructor(private readonly store: KeyValueStore | null, defaultMuted = false) {
    this.muted = this.read(KEYS.muted, defaultMuted);
    this.large = this.read(KEYS.large);
    this.follow = this.read(KEYS.follow);
  }

  /** 指定した状態をトグルし、更新後の真偽値を返す。 */
  toggle(what: "paused" | "muted" | "large" | "follow"): boolean {
    const next = !this[what];
    this[what] = next;
    if (what !== "paused") this.write(KEYS[what], next);
    return next;
  }

  private read(key: string, fallback = false): boolean {
    try {
      const value = this.store?.getItem(key);
      return value === "1" || (value !== "0" && fallback);
    } catch {
      return fallback;
    }
  }

  private write(key: string, value: boolean): void {
    try {
      this.store?.setItem(key, value ? "1" : "0");
    } catch {
      // ストレージ書き込みに失敗する環境でも現セッション内の状態変更は有効にする
    }
  }
}

/** ショートカット判定に必要なキー入力イベントの最小プロパティ。 */
export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * プレビュー操作のショートカットキーを判定する:
 * ⌘⇧P 一時停止／再開、⌘⇧M ミュート切替、⌘⇧B 拡大表示切替、⌘⇧Enter 全画面表示（Esc で解除）、⌘⇧J カーソル追従切替
 * （Windows / Linux では Ctrl+Shift）。Studio 全体のショートカットやエディタ編集ショートカットと競合しない割り当てとする。
 */
export function stageKey(e: KeyPress): StageAction | null {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === "p") return "pause";
  if (key === "m") return "mute";
  if (key === "b") return "large";
  if (key === "enter") return "fullscreen";
  if (key === "j") return "follow";
  return null;
}
