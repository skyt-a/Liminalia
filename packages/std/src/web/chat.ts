import { castForSpeaker } from "@liminalia/lang";
import { CHAT_KEEP, type Chat, type ChatMessage, type StageState, type Value } from "@liminalia/runtime";
import type { DialogueView, Renderer, RenderContext, Restorer } from "@liminalia/web";
import * as C from "../commands/chat.ts";
import "./chat.css";

/**
 * チャットアプリ風 UI の描画処理。
 * - @chat-open / @chat のみを使うプロジェクトでは、メッセージウィンドウ前面の overlay レイヤーに端末風パネルを表示する。
 * - ui.chat.dialogue が有効なプロジェクトでは、ステージ全面のチャット画面をメッセージウィンドウの手前（暗転や選択肢の下）に配置し、通常の台詞・地の文もここに追加する。
 */

type Args = Record<string, Value>;

/** 通常台詞をステージ全面のチャット UI で表示するモード（ui.chat.dialogue）か判定する。 */
const fills = (ctx: RenderContext) => ctx.ui?.chat?.dialogue === true;

/** 現在開いているチャットパネルを返す（クローズ演出中の要素は除外し、次の本文が消えかけのパネルに追加されるのを防ぐ）。 */
function panel(ctx: RenderContext): HTMLElement | null {
  return ctx.stage.querySelector<HTMLElement>(":scope > .lim-chat:not(.is-closing), :scope > .overlay > .lim-chat:not(.is-closing)");
}

const listOf = (root: HTMLElement) => root.querySelector<HTMLElement>(".lim-chat-list")!;

function appear(ctx: RenderContext, row: HTMLElement): void {
  if (!ctx.skipping) row.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" });
}

/** メッセージ一覧を末尾までスクロールする。 */
function toEnd(root: HTMLElement | null): void {
  if (!root) return;
  const list = listOf(root);
  list.scrollTop = list.scrollHeight;
}

/** 新しい吹き出し行を追加し、上限を超えた古い行を DOM から除去する（現在表示中ページの分として CHAT_KEEP + 1 件まで保持）。 */
function add(list: HTMLElement, row: HTMLElement): void {
  list.append(row);
  while (list.childElementCount > CHAT_KEEP + 1) list.firstElementChild!.remove();
}

/** 話者の丸型顔アイコン要素を生成する（立ち絵の顔画像がなければ表示名の先頭1文字を表示）。 */
function faceOf(ctx: RenderContext, m: Pick<ChatMessage, "speaker" | "label" | "face">): HTMLElement {
  const el = document.createElement("span");
  el.className = "lim-chat-face";
  el.textContent = [...(m.label ?? m.speaker)][0] ?? "";
  const color = ctx.host.nameColor(m.speaker);
  if (color) el.style.backgroundColor = color;
  // 表情指定がなければ該当キャストのデフォルト立ち絵から顔アイコンを取得する
  const who = m.face?.who ?? castForSpeaker(ctx.cast, m.speaker);
  if (who) {
    void ctx.host.castFace(who, m.face ?? { appearance: "", variant: "" }).then(
      (url) => {
        if (!url) return;
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        el.replaceChildren(img);
        el.style.removeProperty("background-color");
      },
      () => undefined,
    );
  }
  return el;
}

/** 空の吹き出し行を生成する。直前の行と同一話者の場合はプロジェクト設定に応じて名前と顔アイコンを省略する。 */
function rowFor(ctx: RenderContext, m: ChatMessage, list: HTMLElement | null): { row: HTMLElement; bubble: HTMLElement } {
  const row = document.createElement("div");
  row.className = `lim-chat-row${m.me ? " is-me" : ""}`;
  if (m.at) row.dataset.at = m.at;
  const c = ctx.ui?.chat;
  const last = list?.lastElementChild as HTMLElement | null | undefined;
  const same = !m.me && last?.dataset.speaker === m.speaker;
  if (!m.me) {
    row.dataset.speaker = m.speaker;
    if (c?.showFace) {
      row.classList.add("has-face");
      if (same) row.classList.add("is-next");
      row.append(faceOf(ctx, m));
    }
    if (c?.showName !== "none" && !(c?.showName === "first" && same)) {
      const name = document.createElement("span");
      name.className = "lim-chat-name";
      name.textContent = m.label ?? m.speaker;
      // 全画面チャットモード（ui.chat.dialogue）では通常のメッセージウィンドウと同様にキャラクター別の名前色を適用する
      if (fills(ctx)) name.style.color = ctx.host.nameColor(m.speaker);
      row.append(name);
    }
  }
  const bubble = document.createElement("div");
  bubble.className = `lim-chat-bubble${m.image ? " has-image" : ""}`;
  row.append(bubble);
  return { row, bubble };
}

/** 吹き出し要素にメッセージ本文または添付画像を挿入する。 */
function fill(ctx: RenderContext, bubble: HTMLElement, m: ChatMessage): void {
  if (m.parts) ctx.host.writeParts(bubble, m.parts, !m.note);
  else if (m.text) bubble.append(m.text);
  if (m.image) {
    const img = document.createElement("img");
    img.src = ctx.asset("images", m.image);
    img.alt = "";
    bubble.append(img);
  }
}

function noteRow(): HTMLElement {
  const el = document.createElement("div");
  el.className = "lim-chat-note";
  return el;
}

/** 表示完了済みのメッセージ1件分の行要素を構築する（復元・再描画用）。 */
function messageRow(ctx: RenderContext, m: ChatMessage, list: HTMLElement | null): HTMLElement {
  if (m.note) {
    const note = noteRow();
    fill(ctx, note, m);
    return note;
  }
  const { row, bubble } = rowFor(ctx, m, list);
  fill(ctx, bubble, m);
  return row;
}

/** 相手の発言前に「…」の入力中アニメーションを指定時間表示し、完了後に吹き出しを空に戻す。 */
async function showTyping(ctx: RenderContext, root: HTMLElement, bubble: HTMLElement): Promise<void> {
  const ms = ctx.ui?.chat?.typing ?? 0;
  if (ms <= 0 || ctx.skipping || ctx.studio) return;
  bubble.classList.add("is-typing");
  bubble.append(...[0, 1, 2].map(() => Object.assign(document.createElement("i"), { className: "lim-chat-dot" })));
  toEnd(root);
  await ctx.host.pause(ms);
  bubble.classList.remove("is-typing");
  bubble.replaceChildren();
}

/** 現在のチャット状態からチャットパネル全体の DOM を再構築する。 */
function build(ctx: RenderContext, chat: Chat): HTMLElement {
  for (const old of ctx.stage.querySelectorAll(":scope > .lim-chat, :scope > .overlay > .lim-chat")) old.remove();
  const root = document.createElement("div");
  root.className = "lim-chat";
  const head = document.createElement("div");
  head.className = "lim-chat-head";
  head.textContent = chat.title;
  const list = document.createElement("div");
  list.className = "lim-chat-list";
  for (const m of chat.messages) list.append(messageRow(ctx, m, list));
  root.append(head, list);
  if (fills(ctx)) {
    root.classList.add("is-dialogue");
    // @chat-open で明示的に開いたパネルは @window hide 中でも非表示にしない（従来の @window hide → @chat-open の記述と互換を保つ）
    if (!chat.auto) root.classList.add("is-opened");
    ctx.message.root.before(root);
  } else ctx.layers.overlay.append(root);
  list.scrollTop = list.scrollHeight;
  return root;
}

export const renderers: Record<string, Renderer> = {
  "chat-open": (ctx, _a, _wait, stage) => {
    const chat = C.readChat(stage.extra);
    if (!chat) return;
    const root = build(ctx, chat);
    if (ctx.skipping) return;
    const from = fills(ctx) ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translate(-50%, -46%)" }, { opacity: 1, transform: "translate(-50%, -50%)" }];
    root.animate(from, { duration: 260, easing: "ease-out" });
  },
  chat: async (ctx, a: Args, wait, stage) => {
    const chat = C.readChat(stage.extra);
    if (!chat) return;
    const root = panel(ctx) ?? build(ctx, { ...chat, messages: chat.messages.slice(0, -1) });
    const list = listOf(root);
    const m = chat.messages.at(-1)!;
    const last = list.lastElementChild as HTMLElement | null;
    // ロード直後の再実行では復元済みの末尾バブルと重複するため、未追加の場合のみ新規行を追加する
    if (!m.at || last?.dataset.at !== m.at) {
      const { row, bubble } = rowFor(ctx, m, list);
      add(list, row);
      appear(ctx, row);
      if (!m.me) await showTyping(ctx, root, bubble);
      fill(ctx, bubble, m);
      if (fills(ctx)) ctx.host.setTextTarget(bubble);
    } else if (fills(ctx)) ctx.host.setTextTarget(last.querySelector<HTMLElement>(".lim-chat-bubble") ?? ctx.message.text);
    list.scrollTo({ top: list.scrollHeight, behavior: ctx.skipping ? "auto" : "smooth" });
    // バックログに残す
    void ctx.host.systemRequest?.({ name: "backlog-add", args: { text: `${m.label ?? m.speaker}「${m.text || "（画像）"}」` } });
    if (wait && a.wait !== false) await ctx.waitClick();
  },
  // プレイヤーが選んだ選択肢テキスト（ランタイムが履歴に追加済み）を自分側の吹き出しとして描画する
  "chat-chosen": (ctx, _a, _wait, stage) => {
    const chat = C.readChat(stage.extra);
    const m = chat?.messages.at(-1);
    if (!chat || !m) return;
    const root = panel(ctx) ?? build(ctx, { ...chat, messages: chat.messages.slice(0, -1) });
    const list = listOf(root);
    const row = messageRow(ctx, m, list);
    add(list, row);
    appear(ctx, row);
    toEnd(root);
  },
  "chat-close": (ctx) => {
    const root = panel(ctx);
    if (!root) return;
    if (ctx.skipping) return root.remove();
    root.classList.add("is-closing");
    void root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }).finished.then(() => root.remove());
  },
};

/** 通常台詞からチャット表示を自動開始する際の初期空状態を生成する。 */
function emptyChat(ctx: RenderContext): Chat {
  const c = ctx.ui?.chat;
  return { title: c?.title ?? "", me: c?.me ?? "", messages: [], auto: true };
}

export const dialogue: DialogueView = {
  async page(ctx, p, stage: StageState) {
    const chat = C.readChat(stage.extra);
    const c = ctx.ui?.chat;
    const root = panel(ctx) ?? build(ctx, chat ?? emptyChat(ctx));
    const list = listOf(root);
    if (p.speaker === null) {
      const note = noteRow();
      add(list, note);
      appear(ctx, note);
      toEnd(root);
      return note;
    }
    const me = p.speaker === (chat?.me || c?.me);
    const who = castForSpeaker(ctx.cast, p.speaker);
    const pose = who ? (stage.sprites[who] ?? stage.faces?.[who]) : undefined;
    const { row, bubble } = rowFor(ctx, { speaker: p.speaker, text: "", image: "", me, ...(p.label ? { label: p.label } : {}), ...(who && pose ? { face: { who, appearance: pose.appearance, variant: pose.variant } } : {}) }, list);
    row.classList.toggle("is-read", p.read);
    add(list, row);
    appear(ctx, row);
    toEnd(root);
    if (!me && !p.read && !p.instant) await showTyping(ctx, root, bubble);
    return bubble;
  },
  follow(ctx) {
    toEnd(panel(ctx));
  },
  choosing(ctx, on, layer) {
    const style = ctx.stage.style;
    const first = layer.firstElementChild;
    if (!on || !first) {
      style.removeProperty("--chat-reply-h");
      return;
    }
    // 本文より先に選択肢が表示された場合でもチャットパネル上に重なるよう空パネルを先に生成する
    if (!panel(ctx)) build(ctx, emptyChat(ctx));
    // 選択肢エリアの高さ（ステージ拡大率と UI スケールを除算した論理 px）を算出し、メッセージリスト下部の余白変数に反映する
    const scale = (ctx.stage.getBoundingClientRect().width / (ctx.stage.offsetWidth || 1)) * ctx.uiScale || 1;
    const top = first.getBoundingClientRect().top;
    style.setProperty("--chat-reply-h", `${Math.ceil((layer.getBoundingClientRect().bottom - top) / scale) + 18}px`);
    toEnd(panel(ctx));
  },
  clear(ctx) {
    panel(ctx)?.querySelector(".lim-chat-list")?.replaceChildren();
  },
};

/**
 * 表示言語の切り替え時に、開いているチャット画面のタイトルと過去ログの吹き出しを現在の言語で再描画する。
 * 現在テキスト送り中の末尾バブル（まだ stage.extra に確定していない行）は出力先として参照されているため同じ DOM 要素を維持する。
 */
export const relocalizers: Restorer[] = [
  (ctx: RenderContext, stage: StageState) => {
    const root = panel(ctx);
    const chat = C.readChat(stage.extra);
    if (!root || !chat) return;
    const head = root.querySelector<HTMLElement>(".lim-chat-head");
    if (head) head.textContent = chat.title;
    const list = listOf(root);
    const reading = [...list.children].slice(chat.messages.length);
    const top = list.scrollTop;
    const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    list.replaceChildren();
    for (const m of chat.messages) list.append(messageRow(ctx, m, list));
    list.append(...reading);
    list.scrollTop = atEnd ? list.scrollHeight : top;
  },
];

export const restorers: Restorer[] = [
  (ctx: RenderContext, stage: StageState) => {
    panel(ctx)?.remove();
    const chat = C.readChat(stage.extra);
    // 通常台詞から自動生成されたチャット状態は、ui.chat.dialogue が無効な設定では復元しない（閉じられない端末枠が残るのを防ぐ）
    if (chat && (!chat.auto || fills(ctx))) build(ctx, chat);
  },
];
