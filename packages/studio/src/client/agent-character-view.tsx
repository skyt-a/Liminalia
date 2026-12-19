import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { characterOf, isConsult } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import type { AskDraft, CharacterAskKind, CharacterConv } from "./agent-character-state.ts";
import type { AgentsSession } from "./agents-session.tsx";
import { TaskCard } from "./agents-thread.tsx";
import { ACTIVE, clockText, hue, type AgentsSource, type CharacterRef } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { applyCodeProposal, caretTargetOf, CodeProposalBlock, sameProposalTarget } from "./code-proposal.tsx";
import { openCharacterPicker } from "./character-picker.tsx";
import { openMenu } from "./menu.tsx";
import { characterThread, type Thread } from "./model/agent-threads.ts";
import { applyChoices, proposalRows, type ApplyHow, type ProposalTarget } from "./model/consult.ts";
import { askedOf, firstAgent, isOwnDialogue, proposalOf, rangeable, rangeEnd, rangeOf, sayOf, type AskedLine, type CharacterRange } from "./model/character-ask.ts";
import { isEnglish } from "./parts-palette.tsx";
import { recordText } from "./record-text.ts";
import { keyLabel } from "./shortcuts.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * 「キャラクターに聞く」機能の UI コンポーネント群（docs/design/ai-mode.md、状態管理は agent-character-state.ts）。
 * - CharacterThread: AI ペイン内の会話画面（ヘッダー、質問とセリフ形式の回答履歴、下部コンポーザー）
 * - CharacterInline: シナリオエディタ内のインライン入力（選択行の直下に agents-inline.tsx がマウント）
 * - CharacterListMark / characterMeta: スレッド一覧行に表示する顔アイコンとサブタイトル文字列
 */

const C = () => S.agents.character;

/** キャラクターの丸型顔アイコン（サイズは .ca-face.s14 等の CSS で指定し、顔画像がない場合は無地の丸を表示）。 */
export function CharacterFace(props: { src: AgentsSource; who: string; size: 14 | 18 | 20 | 28 }) {
  return (
    <span class={`ca-face s${props.size}`} aria-hidden="true">
      {props.src.face ? props.src.face(props.who) : <i class="ca-face-dot" />}
    </span>
  );
}

/** 回答話者名の表示（先頭にキャラクターイメージカラーのドットを添え、未設定時はグレーにする）。 */
function SpeakerName(props: { src: AgentsSource; who: CharacterRef }) {
  return (
    <span class="ca-sp-h" style={{ "--c": props.src.color?.(props.who.id) ?? "var(--mauve-8)" }}>
      {props.who.name}
    </span>
  );
}

/** エージェントの表示名を返す（カタログに存在しない場合は ID をそのまま返す）。 */
const agentLabel = (ses: AgentsSession, id: string): string => ses.agents().find((a) => a.id === id)?.name ?? id;

/** 会話ヘッダー用の参照範囲ラベル（範囲なしは「台詞とメモだけ」、範囲ありは「話の範囲: N 行まで」）。 */
function headRange(r: CharacterRange): string {
  const end = rangeEnd(r);
  return end === null ? C().noRange : C().range(C().until(end));
}

/** 入力欄チップ用の参照範囲ラベル（「話の範囲: 台詞とメモだけ」または「話の範囲: N 行まで」）。 */
function chipRange(r: CharacterRange): string {
  const end = rangeEnd(r);
  return C().range(end === null ? C().noRange : C().until(end));
}

/** エラー表示文言を返す（タイムアウトと未到達行はキャラクター相談専用文言、それ以外は共通の相談エラー文言を使用）。 */
function failText(t: AgentTaskView): string {
  const f = t.consult?.failure;
  if (f?.code === "timeout") return C().timeout(t.agent.name);
  if (f?.code === "unreachable") return C().unreachable;
  const say = f ? S.agents.consulting.failure[f.code] : undefined;
  if (say) return say(f?.detail ?? "");
  return t.error ? recordText(t.error) : C().failed;
}

/** ターンの応答状態（思考中 / 回答完了 / 失敗。キャンセル時も失敗と同じ表示枠で扱う）。 */
function askState(t: AgentTaskView): "thinking" | "answered" | "failed" {
  if (ACTIVE.has(t.status)) return "thinking";
  const hasLim = t.consult?.result?.kind === "lim" && !!t.consult.result.lim;
  return (t.status === "ready" || t.status === "adopted") && (sayOf(t).length > 0 || hasLim) ? "answered" : "failed";
}

/** テキストをクリップボードにコピーし、完了または失敗を通知する。 */
async function copyText(src: AgentsSource, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    src.notify(C().copied);
  } catch (e) {
    src.notify(errorText(e));
  }
}

/**
 * 「キャラクターに聞く」の会話スレッド画面。
 * 上部にヘッダー（顔アイコン・「○○に聞く」・対象行・参照範囲・エージェント）、中央に質問と回答の履歴、下部に入力欄を配置する。
 * thread は保存済みスレッド（未送信の新規会話時は null）。
 */
export function CharacterThread(props: { ses: AgentsSession; conv: CharacterConv; thread: Thread | null }) {
  const ses = props.ses;
  const src = ses.src;
  const conv = props.conv;
  const who = conv.who;
  /** スレッド内の全質問タスク一覧（1ターンにつき1タスク）。 */
  const asks = createMemo(() => (props.thread?.turns ?? []).map((turn) => turn.list[0]!));
  const last = () => asks().at(-1) ?? null;
  /** ヘッダーに表示する参照範囲（対象行固定の会話では直近ターンの記録値、それ以外は下書きの選択値）。 */
  const headRangeOf = (): CharacterRange => {
    const l = last();
    return conv.asked && l ? rangeOf(characterOf(l)) : conv.draft.range();
  };
  const headAgent = (): { id: string; name: string } | null => {
    const l = last();
    if (conv.asked && l) return { id: l.agent.id, name: l.agent.name };
    const pick = conv.draft.agent();
    return pick ? { id: pick.id, name: agentLabel(ses, pick.id) } : null;
  };
  let scroller: HTMLDivElement | undefined;
  let stick = true;
  let prevAsks = 0;
  const onScroll = () => {
    if (scroller) stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
  };
  const scrollKey = createMemo(() => {
    const l = last();
    return `${asks().length}:${l?.status ?? ""}:${l ? sayOf(l).length : 0}:${l?.consult?.result?.lim?.length ?? 0}:${l?.changes.length ?? 0}`;
  });
  // 新規質問の追加時、または最下部付近を表示中に回答が更新された場合のみ自動スクロールする（過去ログ閲覧中や他スレッド更新時はスクロールしない）
  createEffect(scrollKey, () => {
    const count = asks().length;
    const l = last();
    const isFirst = prevAsks === 0;
    const addedAsk = !isFirst && count > prevAsks;
    prevAsks = count;
    const shouldScroll = addedAsk || (isFirst ? count > 1 || (!!l && ACTIVE.has(l.status)) : stick);
    if (!shouldScroll) return;
    if (addedAsk) stick = true;
    requestAnimationFrame(() => {
      if (scroller && (addedAsk || stick)) scroller.scrollTop = scroller.scrollHeight;
    });
  });
  return (
    <div class="ca-thread" data-character={who.id} data-conv={conv.id}>
      <div class="ca-ait" ref={(el) => (scroller = el)} onScroll={onScroll}>
        <div class="ca-col g6">
          <span class="ca-row g8">
            <CharacterFace src={src} who={who.id} size={20} />
            <span class="ca-tt2">{C().title(who.name)}</span>
          </span>
          <div class="ca-row g6 wrap ca-head-chips">
            <Show when={conv.asked}>{(a) => <span class="agents-chip sm on">{C().at(a().file, a().from, a().to)}</span>}</Show>
            {/* インライン入力から未送信のまま右ペインへ移した場合も、参照範囲が未到達ならエラー色で強調する */}
            <span class={["agents-chip sm", { "is-err": conv.draft.reach() === "unreachable" }]} data-range={headRangeOf().how}>
              {headRange(headRangeOf())}
            </span>
            <Show when={headAgent()}>
              {(a) => (
                <span class="agents-chip sm agent" style={{ "--agent-hue": String(hue(a().id)) }}>
                  <i class="agents-dot" aria-hidden="true" />
                  <span class="ca-chip-text">{a().name}</span>
                </span>
              )}
            </Show>
          </div>
        </div>
        <For each={asks()} keyed={(t) => t.id}>
          {(t) => (
            <Show when={isConsult(t())} fallback={<CharacterTaskTurn ses={ses} conv={conv} task={t()} />}>
              <AskedTurn ses={ses} conv={conv} task={t()} />
            </Show>
          )}
        </For>
      </div>
      <div class="ca-aic">
        <Composer ses={ses} conv={conv} thread={props.thread} />
      </div>
    </div>
  );
}

/** 当該ターン内で記憶検索などのツールが呼び出されたユニーク回数を返す（同一 tool id の進捗イベントは1回と数える）。 */
function toolCallCount(t: AgentTaskView): number {
  const ids = new Set<string>();
  for (const e of t.events) if (e.type === "tool") ids.add(e.id);
  return ids.size;
}

/** キャラクター視点での編集依頼ターン表示（依頼文とワークコピーの変更差分・反映カード）。 */
function CharacterTaskTurn(props: { ses: AgentsSession; conv: CharacterConv; task: AgentTaskView }) {
  const ses = props.ses;
  const t = () => props.task;
  const asked = () => askedOf(t());
  return (
    <>
      <div class="ca-me" data-task={t().id}>
        <p class="ca-me-text">{t().prompt}</p>
        <Show when={asked()} fallback={<span class="ca-s ca-mut ca-tn">{clockText(t().created)}</span>}>
          {(a) => (
            <div class="ca-row g6">
              <span class="agents-chip sm square">{C().at(a().file, a().from, a().to)}</span>
              <span class="spacer" />
              <span class="ca-s ca-mut ca-tn">{clockText(t().created)}</span>
            </div>
          )}
        </Show>
      </div>
      <TaskCard task={t()} hidden={false} index={ses.indexIn(t())} pane={ses.pane} act={ses.act} code={ses.peek.code} retry={(task) => void ses.retryTask(task)} />
    </>
  );
}

/** 相談モードの1ターン表示（質問バブルと、思考中 / セリフ回答 / 失敗の表示）。 */
function AskedTurn(props: { ses: AgentsSession; conv: CharacterConv; task: AgentTaskView }) {
  const ses = props.ses;
  const src = ses.src;
  const who = props.conv.who;
  const t = () => props.task;
  const asked = () => askedOf(t());
  const state = () => askState(t());
  const cancelled = () => t().status === "cancelled";
  const tools = () => toolCallCount(t());
  return (
    <>
      <div class="ca-me" data-task={t().id}>
        <p class="ca-me-text">{t().consult?.message ?? t().prompt}</p>
        {/* 対象行付きの会話では質問文の下に対象行チップと送信時刻を並べ、それ以外は時刻のみ表示する */}
        <Show when={props.conv.asked} fallback={<span class="ca-s ca-mut ca-tn">{clockText(t().created)}</span>}>
          <div class="ca-row g6">
            <Show when={asked()}>{(a) => <span class="agents-chip sm square">{C().at(a().file, a().from, a().to)}</span>}</Show>
            <span class="spacer" />
            <span class="ca-s ca-mut ca-tn">{clockText(t().created)}</span>
          </div>
        </Show>
      </div>
      <div class="ca-say" data-task={t().id} data-state={state()}>
        <CharacterFace src={src} who={who.id} size={28} />
        <Switch>
          <Match when={state() === "thinking"}>
            <div class="ca-row g8 ca-thinking">
              <SpeakerName src={src} who={who} />
              <span class="ca-pill is-ac">{C().thinking}</span>
              <Show when={tools() > 0}>
                <span class="agents-chip sm">{C().memoryUsed(tools())}</span>
              </Show>
            </div>
          </Match>
          <Match when={state() === "answered"}>
            <div class="ca-col g2">
              <div class="ca-row g8">
                <SpeakerName src={src} who={who} />
                <Show when={tools() > 0}>
                  <span class="agents-chip sm">{C().memoryUsed(tools())}</span>
                </Show>
                <span class="spacer" />
                <span class="ca-s ca-mut ca-tn">{clockText(t().updated)}</span>
              </div>
              <For each={sayOf(t())} keyed={false}>
                {(line, i) => <SayLine ses={ses} who={who} index={i} text={line()} />}
              </For>
              <Show when={t().consult?.result?.kind === "lim" && !!t().consult?.result?.lim}>
                <CharacterProposalBlock ses={ses} task={t()} />
              </Show>
            </div>
          </Match>
          <Match when={state() === "failed"}>
            <div class={["ca-card", { "is-err": !cancelled() }]}>
              <div class="ca-row g8">
                <span class={["ca-pill", { "is-err": !cancelled() }]}>{cancelled() ? S.agents.status.cancelled : C().failed}</span>
                <span class="ca-s ca-mut ca-tn">{clockText(t().updated)}</span>
              </div>
              <Show when={!cancelled()}>
                <span class="ca-fail">{failText(t())}</span>
              </Show>
              <div class="ca-row g6">
                <button type="button" class="primary ca-btn sm" data-act="rerun" onClick={() => void ses.character.retry(t())}>
                  {C().rerun}
                </button>
                <Show when={!cancelled()}>
                  <button type="button" class="ca-btn sm" data-act="connection" onClick={() => src.openSettings("agents")}>
                    {C().checkConnection}
                  </button>
                </Show>
              </div>
            </div>
          </Match>
        </Switch>
      </div>
    </>
  );
}

/** キャラクター回答のセリフ1行。ホバーまたはフォーカス時に「コピー」と「いまの選択に追加」アクションを表示する。 */
function SayLine(props: { ses: AgentsSession; who: CharacterRef; index: number; text: string }) {
  const [inserting, setInserting] = createSignal(false);
  const caret = () => caretTargetOf(props.ses.src);
  const insertAtCaret = async () => {
    const at = caret();
    if (!at || inserting()) return;
    const speaker = props.who.speakers[0] ?? props.who.name;
    const made = proposalOf("", props.ses.src.speakers(), props.text, {
      speaker,
      english: isEnglish(props.ses.src.scriptLanguage?.() ?? ""),
    });
    if (!made) return;
    setInserting(true);
    try {
      await applyCodeProposal(props.ses.src, at, made.insert, "insert");
    } finally {
      setInserting(false);
    }
  };
  return (
    <div class="ca-lnw" tabindex={0} data-line={props.index}>
      <div class="ca-ln">「{props.text}」</div>
      <div class="ca-row g6 ca-ln-acts">
        <button type="button" class="ghost ca-btn sm" data-act="copy" onClick={() => void copyText(props.ses.src, props.text)}>
          {C().copy}
        </button>
        <Show when={caret()}>
          <button type="button" class="ghost ca-btn sm" data-act="insert-caret" disabled={inserting()} onClick={() => void insertAtCaret()}>
            {C().insertHere}
          </button>
        </Show>
      </div>
    </div>
  );
}

/** キャラクターの回答に含まれた修正提案（```lim）。元の行への差分表示・反映に加え、いまシナリオで選んでいる別の場所へも適用できる。 */
function CharacterProposalBlock(props: { ses: AgentsSession; task: AgentTaskView }) {
  const host = props.ses.consultHost;
  const t = () => props.task;
  const info = () => t().consult!;
  const result = () => info().result!;
  const source = () => info().source ?? null;
  const caret = () => caretTargetOf(props.ses.src);
  const applied = () => info().applied ?? null;
  const [applying, setApplying] = createSignal(false);
  const [useCaret, setUseCaret] = createSignal(false);
  const canSwitch = () => {
    const s = source();
    const c = caret();
    return !!s && !!c && !sameProposalTarget({ file: s.file, from: s.from, to: s.to }, c);
  };
  const first = () => applyChoices(info())[0]!;
  const parts = () => host.partsShown?.(t()) ?? null;
  const partial = () => {
    const p = parts();
    return !!p && p.open.length < p.total;
  };
  const rows = createMemo(() => {
    const s = source();
    if (!s) return [];
    const p = parts();
    const open = p ? new Set(p.open) : null;
    return proposalRows(s, result().lim, first(), open ? (i) => open.has(i) : undefined);
  });
  const apply = async (how: ApplyHow) => {
    if (applying() || applied()) return;
    setApplying(true);
    try {
      await host.apply(t(), how);
    } finally {
      setApplying(false);
    }
  };
  const applyOther = async (target: ProposalTarget, code: string, how: ApplyHow, undone?: () => void) =>
    applyCodeProposal(props.ses.src, target, code, how, undone);
  return (
    <Show
      when={source() && !useCaret()}
      fallback={
        <Show when={caret()}>
          {(at) => (
            <div class="ca-prop">
              <Show when={source()}>
                <div class="ca-row g6">
                  <button type="button" class="ghost ca-btn sm" onClick={() => setUseCaret(false)}>
                    {S.agents.consulting.useOrigin}
                  </button>
                </div>
              </Show>
              <CodeProposalBlock code={result().lim} target={at()} apply={applyOther} open={(file, line) => props.ses.src.open(file, line)} />
            </div>
          )}
        </Show>
      }
    >
      <Show
        when={!applied()}
        fallback={
          <div class="ca-prop is-applied">
            <div class="ca-row g6">
              <span class="agent-card-meta">{S.agents.consulting.appliedRow(applied()!, source()!.from, source()!.to)}</span>
              <span class="spacer" />
              <Show when={host.canUndo(t())}>
                <button type="button" class="ghost ca-btn sm" onClick={() => host.undo(t())}>
                  {S.assets.undo}
                </button>
              </Show>
            </div>
          </div>
        }
      >
        <div class="ca-prop">
          <Show when={(parts()?.done ?? 0) > 0}>
            <p class="agents-note">{S.agents.inline.adoptedCount(parts()!.done)}</p>
          </Show>
          <Show when={rows().length > 0} fallback={<p class="agents-note">{partial() ? S.agents.consulting.noRest : S.agents.consulting.noChange}</p>}>
            <div class="agents-diff" role="group" aria-label={S.agents.pane.proposalLabel}>
              <For each={rows()}>
                {(row) =>
                  row.kind === "gap" ? (
                    <div class="agents-dgap">{S.agents.pane.omitted(row.skipped)}</div>
                  ) : (
                    <div class={`agents-dl ${row.kind}`}>
                      {row.kind === "del" ? (
                        <button type="button" class="n agents-dl-open" title={S.agents.consulting.goLine(row.line)} onClick={() => host.openAt(t(), source()!.file, row.line)}>
                          {row.line}
                        </button>
                      ) : (
                        <span class="n" />
                      )}
                      <span class="n">{row.kind === "add" ? row.line : ""}</span>
                      <span class="mk">{row.kind === "add" ? "+" : "−"}</span>
                      <span class="tx">{row.text || " "}</span>
                    </div>
                  )
                }
              </For>
            </div>
          </Show>
          <Show when={result().warnings.length > 0}>
            <ul class="consult-warnings">
              <For each={result().warnings}>
                {(w) => (
                  <li>
                    {w.line ? `${S.agents.consulting.lines(w.line, w.line)}: ` : ""}
                    {recordText(w.message)}
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <div class="ca-prop-acts">
            <button type="button" class={["agent-inline-show ca-btn sm", { on: host.inlineShowing(t()) }]} aria-pressed={host.inlineShowing(t()) ? "true" : "false"} data-act="show" onClick={() => host.toggleInline(t())}>
              {host.inlineShowing(t()) ? S.agents.inline.showing : S.agents.inline.show}
            </button>
            <For each={applyChoices(info())}>
              {(how, n) => (
                <button type="button" class={["ca-btn sm", { primary: n() === 0 }]} disabled={applying() || (how === "replace" && partial() && parts()!.open.length === 0)} onClick={() => void apply(how)}>
                  {how === "insert" ? S.agents.consulting.insert : partial() ? S.agents.inline.adoptRest : S.agents.consulting.replace}
                </button>
              )}
            </For>
            <Show when={canSwitch()}>
              <button type="button" class="ghost ca-btn sm" onClick={() => setUseCaret(true)}>
                {S.agents.consulting.useCaret}
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </Show>
  );
}

/**
 * 会話下部のメッセージ入力欄（対象行固定の会話では追加質問のみ入力）。
 * 指定した参照範囲の行がエントリから未到達の場合は枠とチップを赤く表示し、送信ボタンを無効化する。
 */
function Composer(props: { ses: AgentsSession; conv: CharacterConv; thread: Thread | null }) {
  const ses = props.ses;
  const src = ses.src;
  const ch = ses.character;
  const conv = props.conv;
  const d = conv.draft;
  const who = conv.who;
  const [popOpen, setPopOpen] = createSignal(false);
  const consult = () => d.kind() === "consult";
  let ta: HTMLTextAreaElement | undefined;
  // 未到達判定による送信ブロックは未送信下書きにのみ適用する（対象行固定の既存スレッドは直近ターンの範囲を引き継ぐ）
  const unreachable = () => d.reach() === "unreachable";
  const send = async () => {
    if (await ch.send(conv, props.thread)) ta?.focus();
  };
  // 未送信の新規会話を開いた直後はテキストエリアへ自動フォーカスする
  if (conv.id === ch.PENDING) requestAnimationFrame(() => ta?.isConnected && ta.focus());
  return (
    <div class={["ca-cmp", { "is-unreachable": unreachable() }]} data-conv={conv.id} data-kind={d.kind()}>
      <Show when={!conv.asked}>
        <div class="ca-row g6">
          <span class="ca-tgt">
            <CharacterFace src={src} who={who.id} size={18} />
            <span class="ca-chip-text">{who.name}</span>
          </span>
          <button
            type="button"
            class={["agents-chip sm ca-range", { "is-err": unreachable() }]}
            aria-haspopup="dialog"
            aria-expanded={popOpen() ? "true" : "false"}
            onClick={() => setPopOpen(!popOpen())}
          >
            <span class="ca-chip-text">{chipRange(d.range())}</span>
            <Show when={!unreachable()}>
              <Icon name="chevron" />
            </Show>
          </button>
        </div>
        <Show when={ch.picking() === d}>
          <div class="ca-row g6 ca-picking">
            <span class="ca-s ca-mut">{C().picking}</span>
            <span class="spacer" />
            <button type="button" class="ghost ca-btn sm" onClick={() => ch.cancelPick()}>
              {C().cancel}
            </button>
          </div>
        </Show>
        <Show when={popOpen()}>
          <RangePop ses={ses} draft={d} close={() => setPopOpen(false)} />
        </Show>
      </Show>
      <Show when={conv.asked}>
        {(() => {
          const caret = () => src.caret?.() ?? null;
          const cur = () => d.asked();
          const caretDiffers = () => {
            const c = caret();
            if (!c) return false;
            const a = cur();
            const to = Math.max(c.from, c.to ?? c.from);
            return !a || a.file !== c.file || a.from !== c.from || a.to !== to;
          };
          const caretLabel = () => {
            const c = caret();
            return c ? C().at(c.file, c.from, Math.max(c.from, c.to ?? c.from)) : "";
          };
          return (
            <Show when={cur() || caret()}>
              <div class="ca-row g6">
                <Show when={cur()}>{(a) => (
                  <span class="ca-tgt">
                    <button type="button" class="ca-tgt-open" title={C().at(a().file, a().from, a().to)} onClick={() => src.open(a().file, a().from)}>
                      <span class="ca-chip-text">{middleTruncated(C().at(a().file, a().from, a().to))}</span>
                    </button>
                    <button type="button" class="ghost agents-tgt-x" title={S.agents.clearTarget} aria-label={S.agents.clearTarget} onClick={() => d.setAsked(null)}>
                      <Icon name="close" />
                    </button>
                  </span>
                )}</Show>
                <Show when={caretDiffers()}>
                  <button type="button" class="agents-chip sm" title={caretLabel()} onClick={() => void ch.useSelection(d)}>
                    {cur() ? C().changeTarget : C().attachTarget}
                  </button>
                </Show>
              </div>
            </Show>
          );
        })()}
      </Show>
      <Show when={unreachable()}>
        <span class="ca-s ca-err">{C().unreachable}</span>
      </Show>
      <textarea
        ref={(el) => (ta = el)}
        class="agents-prompt ca-prompt"
        rows="1"
        placeholder={consult() ? (conv.asked ? C().more : C().placeholder(who.name)) : S.agents.askPlaceholder}
        aria-label={consult() ? (conv.asked ? C().more : C().placeholder(who.name)) : S.agents.askPlaceholder}
        value={d.prompt()}
        onInput={(e) => d.setPrompt(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="ca-bar">
        <div class="agents-kind agents-segd" role="group" aria-label={S.agents.consulting.kind}>
          <button type="button" class={["agents-seg", { on: consult() }]} aria-pressed={consult() ? "true" : "false"} disabled={d.consultBlocked()} title={d.consultBlocked() ? S.agents.pane.cliNoConsult : S.agents.consulting.kindConsultTitle} onClick={() => d.setKind("consult")}>
            {S.agents.consulting.kindConsult}
          </button>
          <button type="button" class={["agents-seg", { on: !consult() }]} aria-pressed={consult() ? "false" : "true"} title={S.agents.consulting.kindTaskTitle} onClick={() => d.setKind("task")}>
            {S.agents.consulting.kindTask}
          </button>
        </div>
        <Show when={!conv.asked}>
          <AgentChip ses={ses} draft={d} />
        </Show>
        <span class="spacer" />
        <button type="button" class="primary ca-btn sm ca-send" disabled={unreachable()} onClick={() => void send()}>
          {S.agents.send}
        </button>
      </div>
    </div>
  );
}

/**
 * 物語の参照範囲を選択するポップオーバー（「台詞とメモだけ」「選んだ行まで」「カーソルの行まで」「行を選ぶ」）。
 * 行番号には参照範囲の終端行（選択行の1つ手前の行）を用い、シナリオ未オープン時や1行目では行基準の選択肢を無効化する。
 */
function RangePop(props: { ses: AgentsSession; draft: AskDraft; close(): void }) {
  const src = props.ses.src;
  const ch = props.ses.character;
  type Opt = { how: CharacterRange["how"]; at: string | null; range: CharacterRange | null };
  const opts = createMemo((): Opt[] => {
    const c = src.caret?.() ?? null;
    const r = props.draft.range();
    const end = (file: string, line: number) => C().at(file, line - 1);
    const selected: CharacterRange | null = c && rangeable(c.from) ? { how: "selected", file: c.file, line: c.from } : null;
    const cursor: CharacterRange | null = c && rangeable(c.cursor) ? { how: "cursor", file: c.file, line: c.cursor } : null;
    return [
      { how: "none", at: null, range: { how: "none" } },
      { how: "selected", at: selected && end(selected.file, selected.line), range: selected },
      { how: "cursor", at: cursor && end(cursor.file, cursor.line), range: cursor },
      { how: "pick", at: r.how === "pick" ? end(r.file, r.line) : null, range: null },
    ];
  });
  let el: HTMLDivElement | undefined;
  const away = (e: PointerEvent) => {
    const target = e.target as HTMLElement | null;
    if (el && target && !el.contains(target) && !target.closest(".ca-range")) props.close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.stopPropagation();
    props.close();
  };
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("keydown", esc, true);
  onCleanup(() => {
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", esc, true);
  });
  const choose = (o: Opt) => {
    if (o.how === "pick") {
      ch.pickLine(props.draft);
      props.close();
      return;
    }
    if (!o.range) return;
    props.draft.setRange(o.range);
    props.close();
  };
  return (
    <div class="ca-pop" role="radiogroup" aria-label={C().rangeTitle} ref={(e) => (el = e)}>
      <For each={opts()} keyed={(o) => o.how}>
        {(o) => {
          const on = () => props.draft.range().how === o().how;
          return (
            <button type="button" role="radio" class={["ca-opt", { on: on() }]} aria-checked={on() ? "true" : "false"} data-how={o().how} disabled={o().how !== "pick" && !o().range} onClick={() => choose(o())}>
              <span class={["ca-rd", { on: on() }]} aria-hidden="true" />
              <span>{C().options[o().how]}</span>
              <Show when={o().at}>
                {(at) => (
                  <>
                    <span class="spacer" />
                    <span class="ca-mono ca-s ca-mut">{at()}</span>
                  </>
                )}
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}

/**
 * 送信先エージェント選択チップ（クリックで利用可能なエージェント一覧を展開し、選択時は新規依頼と共通のモデル設定を引き継ぐ）。
 * big=true はシナリオ内インライン入力用の大きめサイズ（高さ 26px）。
 */
function AgentChip(props: { ses: AgentsSession; draft: AskDraft; big?: boolean }) {
  const ses = props.ses;
  return (
    <Show when={props.draft.agent()} fallback={<Show when={ses.state()}>{<span class="agents-chip sm wr">{C().noAgent}</span>}</Show>}>
      {(pick) => (
        <button
          type="button"
          class={["agents-chip agent ca-agent", { sm: !props.big }]}
          style={{ "--agent-hue": String(hue(pick().id)) }}
          aria-label={C().agent}
          aria-haspopup="menu"
          onClick={(e) => {
            const at = e.currentTarget.getBoundingClientRect();
            openMenu(
              Math.round(at.left),
              Math.round(at.bottom + 4),
              (props.draft.kind() === "task" ? ses.character.taskAgents() : ses.character.agents()).map((a) => ({ label: a.name, current: a.id === pick().id, run: () => props.draft.setAgent(firstAgent([a], ses.draft.picks()) ?? { id: a.id }) })),
            );
          }}
        >
          <i class="agents-dot" aria-hidden="true" />
          <span class="ca-chip-text">{agentLabel(ses, pick().id)}</span>
          <Icon name="chevron" />
        </button>
      )}
    </Show>
  );
}

/**
 * シナリオエディタ内のインライン質問入力（行ツールバーの「○○に聞く」から選択行の直下に表示）。
 * 参照範囲は選択行の手前までに固定され、範囲を細かく変更したい場合は「AI 欄で開く」で右ペインへ引き継ぐ。
 */
export function CharacterInline(props: {
  ses: AgentsSession;
  conv: CharacterConv;
  onSent?: (asked: AskedLine, who: CharacterRef, prompt: string, kind: CharacterAskKind) => { link(taskId: string): void; cancel(): void };
}) {
  const ses = props.ses;
  const src = ses.src;
  const ch = ses.character;
  const conv = props.conv;
  const d = conv.draft;
  const who = conv.who;
  const asked = conv.asked!;
  const allChars = () => src.characters?.() ?? [];
  const consult = () => d.kind() === "consult";
  const ops = () => (isOwnDialogue(asked.text, src.speakers(), who.speakers) ? C().ops : C().sceneOps);
  let ta: HTMLTextAreaElement | undefined;
  const unreachable = () => d.reach() === "unreachable";
  requestAnimationFrame(() => {
    if (!ta?.isConnected) return;
    ta.focus();
    ta.select();
  });
  return (
    <div class={["ca-inl", { "is-unreachable": unreachable() }]} role="group" aria-label={C().label(who.name)} data-character={who.id} data-kind={d.kind()}>
      <div class="ca-row g6">
        <Show
          when={allChars().length > 1}
          fallback={
            <span class="ca-tgt">
              <CharacterFace src={src} who={who.id} size={18} />
              <span class="ca-chip-text">{who.name}</span>
            </span>
          }
        >
          <button
            type="button"
            class="ca-tgt ca-tgt-btn"
            aria-label={C().pickWho}
            aria-haspopup="dialog"
            onClick={(e) => {
              const at = e.currentTarget.getBoundingClientRect();
              openCharacterPicker(Math.round(at.left), Math.round(at.bottom + 4), {
                characters: allChars(),
                currentId: who.id,
                preferredIds: src.sceneCharacters?.(asked.file, asked.from, asked.to),
                title: C().pickWho,
                face: src.face,
                anchor: at,
                pick: (c) => ch.setInlineWho(c),
              });
            }}
          >
            <CharacterFace src={src} who={who.id} size={18} />
            <span class="ca-chip-text">{who.name}</span>
            <Icon name="chevron" />
          </button>
        </Show>
        <span class="ca-tgt" title={C().at(asked.file, asked.from, asked.to)}>
          <Icon name="lines" />
          <span class="ca-chip-text">{middleTruncated(C().at(asked.file, asked.from, asked.to))}</span>
        </span>
        <span class={["agents-chip sm ca-inl-range", { "is-err": unreachable() }]}>{chipRange(d.range())}</span>
        <span class="spacer" />
        <button type="button" class="ghost icon-btn ca-x" title={C().close} aria-label={C().close} onClick={() => ch.closeInline()}>
          <Icon name="close" />
        </button>
      </div>
      <Show when={unreachable()}>
        <span class="ca-s ca-err">{C().unreachable}</span>
      </Show>
      <textarea
        ref={(el) => (ta = el)}
        class="agents-prompt ca-prompt"
        rows="1"
        aria-label={consult() ? C().placeholder(who.name) : S.agents.askPlaceholder}
        placeholder={consult() ? C().placeholder(who.name) : S.agents.askPlaceholder}
        value={d.prompt()}
        onInput={(e) => d.setPrompt(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void ch.sendInline(props.onSent);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            ch.closeInline();
          }
        }}
      />
      <Show when={consult()}>
        <div class="ca-ops">
          <For each={ops()} keyed={false}>
            {(op) => (
              <button
                type="button"
                class={["agents-chip ca-op", { on: d.prompt() === op() }]}
                onClick={() => {
                  d.setPrompt(op());
                  ta?.focus();
                }}
              >
                {op()}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="ca-row g6">
        <div class="agents-kind agents-segd" role="group" aria-label={S.agents.consulting.kind}>
          <button type="button" class={["agents-seg", { on: consult() }]} aria-pressed={consult() ? "true" : "false"} disabled={d.consultBlocked()} title={d.consultBlocked() ? S.agents.pane.cliNoConsult : S.agents.consulting.kindConsultTitle} onClick={() => ch.setInlineKind("consult")}>
            {S.agents.consulting.kindConsult}
          </button>
          <button type="button" class={["agents-seg", { on: !consult() }]} aria-pressed={consult() ? "false" : "true"} title={S.agents.consulting.kindTaskTitle} onClick={() => ch.setInlineKind("task")}>
            {S.agents.consulting.kindTask}
          </button>
        </div>
        <AgentChip ses={ses} draft={d} big />
        <span class="spacer" />
        <button type="button" class="ghost ca-btn sm" data-act="to-side" onClick={() => ch.inlineToSide()}>
          {C().toSide}
        </button>
        <button type="button" class="primary ca-btn sm ca-send" disabled={unreachable()} onClick={() => void ch.sendInline(props.onSent)}>
          {S.agents.send}
          <kbd class="ca-kbd">{keyLabel("⌘↩")}</kbd>
        </button>
      </div>
    </div>
  );
}

/** スレッド一覧行の先頭アイコン（「キャラクターに聞く」のスレッドなら顔アイコン、それ以外は非表示）。 */
export function CharacterListMark(props: { src: AgentsSource; thread: Thread }) {
  const info = () => characterThread(props.thread);
  return <Show when={info()}>{(i) => <CharacterFace src={props.src} who={i().id} size={14} />}</Show>;
}

/** スレッド一覧行の2行目メタ情報（「話の範囲: 68 行まで、2 問」や思考中 / 失敗の状態文言。対象外スレッドなら null）。 */
export function characterMeta(thread: Thread): string | null {
  const info = characterThread(thread);
  if (!info) return null;
  if (info.state === "running") return C().thinking;
  if (info.state === "failed") return C().failed;
  const range = info.until ? C().until(info.until.line - 1) : C().noRange;
  return C().listMeta(range, C().questions(info.questions));
}
