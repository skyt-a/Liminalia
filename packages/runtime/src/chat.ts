import type { TextOrigin } from "./retranslate.ts";
import type { NvlPart, StageState } from "./state.ts";
import type { Value } from "./value.ts";

/**
 * チャット画面の状態定義（stage.extra の "std.chat"）。
 * 画面描画および `@chat-open` / `@chat` コマンド自体は @liminalia/std が担うが、通常の台詞をチャット吹き出しとして表示するモード
 * （ui.chat.dialogue）では、ランタイムが既読ページと選択済み選択肢を履歴へ追加する（NVL 段落と同様、セーブ/ロードやヘッドレス経路探索でも状態を一致させるため）。
 */
export interface ChatMessage {
  speaker: string;
  text: string;
  /** 添付画像のパス（images フォルダ基準、スタンプや写真用）。 */
  image: string;
  /** 自分側の発言か（true なら右寄せで表示）。 */
  me: boolean;
  /** メッセージを追加したコマンドの実行位置（同一コマンドからの再実行時に重複追加を防ぐ）。 */
  at?: string;
  /** 地の文・システム注記か（true なら中央に小さく 1 行表示）。 */
  note?: boolean;
  /** 多言語翻訳後の話者表示名（指定時は speaker の代わりにこちらを表示）。 */
  label?: string;
  /** ルビや文字装飾付きの本文フラグメント配列（存在する場合は text の代わりに描画）。 */
  parts?: NvlPart[];
  /** 発言時点の顔アイコン情報（キャラクター ID、立ち絵セット、表情差分）。 */
  face?: { who: string; appearance: string; variant: string };
  /** 言語切り替え時に再翻訳するための原文参照情報（text / label 用、retranslate.ts）。 */
  i18n?: Record<string, TextOrigin>;
}

export interface Chat {
  title: string;
  /** 自分側として右寄せ表示する話者 ID。 */
  me: string;
  messages: ChatMessage[];
  /** `@chat-open` を使わず通常台詞から自動開始されたチャット画面か（ui.chat.dialogue 無効時は非表示）。 */
  auto?: boolean;
  /** 言語切り替え時に再翻訳するための原文参照情報（title 用、retranslate.ts）。 */
  i18n?: Record<string, TextOrigin>;
}

/** 通常の台詞をチャット吹き出しとして表示するモードの設定（ui.chat.dialogue 有効時、me と title は ui.chat から引き継ぐ）。 */
export interface ChatDialogue {
  me?: string;
  title?: string;
}

export const CHAT_KEY = "std.chat";
/** セーブデータ肥大化を防ぐために保持する最新メッセージ数の上限（超過分は古い順から破棄）。 */
export const CHAT_KEEP = 60;

export function readChat(extra: Record<string, Value>): Chat | null {
  return (extra[CHAT_KEY] as unknown as Chat | undefined) ?? null;
}

/** 通常本文をチャット画面へ流す状態か判定する（`@nvl on`、`@vertical on`、`@balloon on` の間は標準メッセージ枠へ戻す）。 */
export function chatDialogueActive(stage: StageState): boolean {
  return stage.nvl !== true && stage.vertical !== true && !stage.balloon;
}

/** チャット履歴の末尾にメッセージを追加する（未開始ならチャット状態を自動生成）。 */
export function pushChatMessage(extra: Record<string, Value>, o: ChatDialogue | null, message: (chat: Chat) => ChatMessage): void {
  const chat = readChat(extra) ?? { title: o?.title ?? "", me: o?.me ?? "", messages: [], auto: true };
  extra[CHAT_KEY] = { ...chat, messages: [...chat.messages, message(chat)].slice(-CHAT_KEEP) } as unknown as Value;
}

/** チャット履歴のメッセージをすべて消去する（`@clear` 用）。 */
export function clearChatMessages(extra: Record<string, Value>): void {
  const chat = readChat(extra);
  if (chat) extra[CHAT_KEY] = { ...chat, messages: [] } as unknown as Value;
}

/**
 * 台詞全体を囲む外側の鉤括弧（「…」『…』）をストリーム順に取り除くステートフル関数を生成する
 * （吹き出し自体が括弧の役割を担うため。内側の入れ子括弧や心の声を表す丸括弧（…）は維持する）。
 * 本文は装飾やルビの境界で分割されて渡されるため、1 ページにつき 1 インスタンスを通して使用する。
 */
export function chatQuoteStripper(): (text: string) => string {
  let state: "start" | "inside" | "done" = "start";
  let open = "";
  let close = "";
  let depth = 0;
  return (text) => {
    let out = "";
    for (const ch of text) {
      if (state === "start") {
        state = "done";
        if (ch === "「" || ch === "『") {
          state = "inside";
          open = ch;
          close = ch === "「" ? "」" : "』";
          depth = 1;
          continue;
        }
      } else if (state === "inside") {
        if (ch === open) depth++;
        else if (ch === close && --depth === 0) {
          state = "done";
          continue;
        }
      }
      out += ch;
    }
    return out;
  };
}

/** フラグメント配列からプレーンテキストを抽出する（ルビは親文字のみ、インライン画像は除外）。 */
export function chatPartsText(parts: readonly NvlPart[]): string {
  return parts.map((p) => ("br" in p ? "\n" : p.style.image ? "" : p.text)).join("");
}
