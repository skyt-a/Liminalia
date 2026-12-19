import { createSignal, For, Show } from "solid-js";
import { CONSULT_NEEDS_INSTRUCTION, type ConsultActionId } from "@liminalia/editor/agent-types";
import { AgentPicker } from "./agents-agent-pick.tsx";
import { AttachChip, AttachmentChips, hasDraggedFiles, pastedFiles } from "./agents-composer.tsx";
import { createMentions, MentionChip, MentionPop } from "./agents-mention.tsx";
import type { AgentsSession } from "./agents-session.tsx";
import { keyLabel } from "./shortcuts.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * シナリオエディタの選択行直下に展開するインライン AI 相談ウィジェット。
 * 新規依頼用ドラフト（右サイドバーの AI 入力欄と共有）をコンパクトに表示し、選択行を対象に送信またはクイック操作を実行すると閉じて同位置にインライン回答を表示する（agents-inline.tsx）。
 * 「右ペインで開く」を押すと入力途中のテキストを保ったまま右サイドバーの AI 入力欄へ引き継ぐ。
 */

/** インライン入力ウィジェットに並べる主要クイック操作一覧（その他の操作は行ツールバーや右サイドバーの AI ペインから利用可能）。 */
const OPS: readonly ConsultActionId[] = ["polish", "continue", "expand", "direction", "consistency"];

export function InlineAsk(props: {
  ses: AgentsSession;
  /** 対象範囲の表示ラベル（例: 「start.lim 63〜64 行」）。 */
  where: string;
  close(): void;
  openRight(): void;
  /** 送信完了時にプロンプト内容をシナリオ上の記録として通知するコールバック。 */
  onSent?(prompt: string, kind: "consult" | "task"): void;
  /** AI へ送信せずシナリオ上のメモとして保存するコールバック。 */
  onSaveMemo?(text: string): void;
}) {
  const ses = props.ses;
  const d = ses.draft;
  const [dragging, setDragging] = createSignal(false);
  const canMemo = () => d.prompt().trim() !== "";
  const canSend = () => !d.busy() && d.count() > 0 && d.prompt().trim() !== "";
  const send = () => {
    if (!canSend()) return;
    const text = d.prompt().trim();
    props.onSent?.(text, "task");
    d.submit();
    props.close();
  };
  const saveMemo = () => {
    const text = d.prompt().trim();
    if (!text || !props.onSaveMemo) return;
    props.onSaveMemo(text);
  };
  let rootEl: HTMLDivElement | undefined;
  let promptEl: HTMLTextAreaElement | undefined;
  const mentions = createMentions({ draft: () => d, src: () => ses.src, root: () => rootEl, prompt: () => promptEl, fixed: true });
  const operate = (id: ConsultActionId) => {
    if (d.count() === 0) return ses.src.notify(S.agents.pane.needAgent);
    if (d.hasBinaryFile()) return ses.src.notify(S.agents.pane.attach.consultNoBinary);
    // 追加指示テキストが必須の操作（「やりたいことからコマンド」等）はインラインボタンには含めていないが念のためガードする
    if (CONSULT_NEEDS_INSTRUCTION.includes(id) && !d.prompt().trim()) return;
    const label = S.agents.consulting.actions[id] ?? id;
    const extra = d.prompt().trim();
    props.onSent?.(extra ? `${label}: ${extra}` : label, "consult");
    d.operate(id);
    props.close();
  };
  return (
    <div
      class={["blk-ask", { "is-drag": dragging() }]}
      role="group"
      aria-label={S.agents.inline.askLabel}
      ref={(el) => (rootEl = el)}
      onDragOver={(e) => {
        if (!hasDraggedFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasDraggedFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        const list = [...(e.dataTransfer?.files ?? [])];
        if (list.length > 0) d.addFiles(list);
      }}
      onKeyDown={(e) => {
        // ポップアップ（エージェント選択や `@` メンション候補）が開いている間の Esc キーはそのポップアップのみを閉じる
        if (e.key === "Escape" && !e.isComposing && !mentions.open() && !(e.target as HTMLElement).closest(".agents-pop")) props.close();
      }}
    >
      <div class="blk-ask-row">
        <span class="agents-tgt blk-ask-target">
          <span class="agents-tgt-body">
            <Icon name="lines" />
            <span class="agents-tgt-text">{props.where}</span>
          </span>
        </span>
        <AttachmentChips draft={d} consult={false} />
        <MentionChip m={mentions} />
        <AttachChip draft={d} disabled={d.busy()} />
        <span class="spacer" />
        <button type="button" class="ghost icon-btn" title={S.agents.pane.closeSide} aria-label={S.agents.pane.closeSide} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      <MentionPop m={mentions} draft={d} src={ses.src} />
      <textarea
        class="blk-ask-prompt"
        rows="2"
        placeholder={S.agents.askPlaceholder}
        aria-label={S.agents.inline.askLabel}
        value={d.prompt()}
        // DOM マウント直後の次フレームでテキストエリアへフォーカスを移す
        ref={(el) => {
          promptEl = el;
          requestAnimationFrame(() => el.isConnected && el.focus());
        }}
        onInput={(e) => {
          d.setPrompt(e.currentTarget.value);
          mentions.typed(e.currentTarget);
        }}
        onPaste={(e) => {
          const files = pastedFiles(e.clipboardData);
          if (files.length === 0) return;
          const text = e.clipboardData?.getData("text/plain") ?? "";
          if (!text) e.preventDefault();
          d.addFiles(files);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault();
            if (e.shiftKey && props.onSaveMemo) saveMemo();
            else send();
          }
        }}
      />
      <Show when={dragging()}>
        <div class="agents-drop-hint">{S.agents.pane.attach.drop}</div>
      </Show>
      <Show when={!d.consultBlocked()}>
        <div class="agents-ops" role="group" aria-label={S.agents.consulting.operations}>
          <For each={OPS}>
            {(id) => (
              <button type="button" class="agents-op" data-action={id} disabled={d.busy() || d.count() === 0 || d.hasBinaryFile()} onClick={() => operate(id)}>
                {S.agents.consulting.actions[id]}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="blk-ask-row">
        <AgentPicker draft={d} pane={ses.pane} agents={ses.agents()} />
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => props.openRight()}>
          {S.agents.inline.openRight}
        </button>
        <Show when={props.onSaveMemo}>
          <button type="button" class="blk-ask-memo" disabled={!canMemo()} onClick={() => saveMemo()}>
            {S.agents.inline.saveMemo}
          </button>
        </Show>
        <button type="button" class="primary blk-ask-send" disabled={!canSend()} onClick={() => send()}>
          {S.agents.send}
          <kbd class="agents-kbd">{keyLabel("⌘↩")}</kbd>
        </button>
      </div>
    </div>
  );
}
