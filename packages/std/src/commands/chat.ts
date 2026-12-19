import { argOrigin, CHAT_KEEP, CHAT_KEY, readChat, textOrigins, type Chat, type ChatMessage, type Value } from "@liminalia/runtime";
import { t, type CommandDefinition } from "@liminalia/plugin-host";
import { text } from "./image.ts";

/**
 * チャットアプリ風 UI（スマートフォンのメッセージ画面）。@chat-open で画面を開き、@chat で吹き出しを追加してクリックを待ち、@chat-close で閉じる。
 * 表示中のスレッドと吹き出し一覧は stage.extra の "std.chat" に保持してロード時に復元し、バックログ履歴にも記録する。
 * ui.chat.dialogue が有効なプロジェクトでは、通常の台詞行も同じスレッドに追加される（ランタイム側の @liminalia/runtime/chat.ts が処理）。
 */

export { readChat, type Chat, type ChatMessage };

export const COMMANDS: CommandDefinition[] = [
  {
    name: "chat-open",
    summary: "チャットアプリ風の画面を開く。@chat で吹き出しを追加し、@chat-close で閉じる。ui.chat.dialogue の作品では舞台いっぱいに開き、ふだんの台詞も同じ列に積む",
    positional: ["title"],
    params: {
      title: t.text("画面の上に表示する名前（相手の名前やグループ名など）。省略時は ui.chat.title", ""),
      me: t.name("自分の名前（この話者の吹き出しを右に表示する）。省略時は ui.chat.me", ""),
      clear: t.bool("前の吹き出しを消して開く", true),
    },
    example: '@chat-open ユイ me=ソウ',
    async run(args, ctx) {
      const extra = ctx.state.stage.extra;
      const now = readChat(extra);
      const dialogue = ctx.runtime.chatDialogue;
      const origins = textOrigins({ title: text(args.title) ? argOrigin(args, "title") : undefined });
      const chat: Chat = { title: text(args.title) || (dialogue?.title ?? ""), me: text(args.me) || (dialogue?.me ?? ""), messages: args.clear === false && now ? now.messages : [], ...(origins ? { i18n: origins } : {}) };
      extra[CHAT_KEY] = chat as unknown as Value;
      await ctx.present(args, false);
    },
  },
  {
    name: "chat",
    summary: "チャットに吹き出しを追加し、クリックを待つ（バックログにも残す）",
    positional: ["speaker"],
    params: {
      speaker: t.required(t.name("話者")),
      text: t.text("テキスト", ""),
      image: t.asset("images", "画像（スタンプや写真）"),
      wait: t.bool("クリックを待つ", true),
    },
    example: '@chat ユイ text="いまどこ？"',
    waits: true,
    // クリック待ち中にセーブ・ロードした場合はこの @chat から再開する（既に同一位置の吹き出しが追加済みなら重複追加しない）
    async run(args, ctx) {
      ctx.resumeHere();
      const extra = ctx.state.stage.extra;
      const chat = readChat(extra) ?? { title: "", me: ctx.runtime.chatDialogue?.me ?? "", messages: [] };
      const at = `${ctx.state.position.unit}:${ctx.state.position.index}`;
      if (chat.messages.at(-1)?.at !== at) {
        const speaker = text(args.speaker);
        // 多言語対応: 表示ラベルには翻訳後の話者名を使い、既定話者（me）との一致判定は原文の話者名で行う
        const label = ctx.runtime.translator?.speaker(speaker);
        // 言語切り替え時の再翻訳用に原文情報（テキストリテラルと話者名）を保持する
        const i18n = textOrigins({ text: argOrigin(args, "text"), label: speaker ? { kind: "speaker", source: speaker } : undefined });
        const messages = [...chat.messages, { speaker, ...(label && label !== speaker ? { label } : {}), text: text(args.text), image: text(args.image), me: speaker === chat.me, at, ...(i18n ? { i18n } : {}) }].slice(-CHAT_KEEP);
        extra[CHAT_KEY] = { ...chat, messages } as unknown as Value;
      }
      await ctx.present(args, typeof args.wait === "boolean" ? args.wait : true);
    },
  },
  {
    name: "chat-close",
    summary: "チャットアプリ風の画面を閉じる",
    params: {},
    example: "@chat-close",
    apply(_args, extra) {
      delete extra[CHAT_KEY];
    },
  },
];
