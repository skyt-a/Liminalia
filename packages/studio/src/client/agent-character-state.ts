import { createEffect, createMemo, createSignal, getOwner, runWithOwner, untrack } from "solid-js";
import { characterOf, isConsult, threadOf, type AgentPick, type CharacterAsk, type ConsultRequestBody } from "@liminalia/editor/agent-types";
import type { AgentCatalogView, AgentTaskView } from "../protocol.ts";
import { usable } from "./agents-agent-pick.tsx";
import type { Picks } from "./agents-memory.ts";
import { ACTIVE, type AgentsSource, type CharacterRef } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import type { Thread } from "./model/agent-threads.ts";
import { askedOf, firstAgent, isOwnDialogue, locateAsked, pickOf, rangeable, rangeOf, resolveAskedFromMessage, shiftRange, type AskedLine, type CharacterRange } from "./model/character-ask.ts";
import { S } from "./strings.ts";

/**
 * 「キャラクターに聞く」機能（docs/design/ai-mode.md）のクライアント状態管理。エージェントセッション（agents-session.tsx）内で初期化し、
 * ses.character として公開する。主な管理対象:
 * - 各会話スレッドの下書き入力（質問文、参照する物語の範囲、使用エージェント）。過去の会話履歴は consult.character から復元する
 * - 未送信の新規会話（キャラクター画面の「（名前）に聞く」およびシナリオ内インライン入力の「右の欄で開く」）。選択スレッド（selThread）に
 *   PENDING_THREAD をセットして表示し、別スレッドへの切り替え時に非表示にする
 * - シナリオ内インライン入力（行ツールバーの「（名前）に聞く」から選択行の直下に展開）
 * - 回答内の提案ブロック（「シナリオで表示」で対象行位置にインライン差分表示する: agents-inline.tsx）
 * - 「行を選ぶ」モード（エディタ上でカーソルが移動した行を物語の参照範囲に設定）
 */

/** 未送信の新規キャラクター会話を表示中であることを示す選択スレッド ID。 */
export const PENDING_THREAD = "character:new";

/** 指定した物語範囲の行へエントリから到達可能かの判定状態（確認中 / 到達可能 / 未到達）。 */
export type Reach = "checking" | "ok" | "unreachable";

/** キャラクターへの送信モード（consult: セリフで応答する読み取り専用の相談、task: キャラクター視点・記憶を保ったワークコピー編集依頼）。 */
export type CharacterAskKind = "consult" | "task";

/** 会話下部の入力フォーム状態（質問文、相談 / 依頼の種別、物語の参照範囲、使用エージェント）。 */
export interface AskDraft {
  prompt(): string;
  setPrompt(text: string): void;
  kind(): CharacterAskKind;
  setKind(kind: CharacterAskKind): void;
  /** 相談モードに対応した利用可能エージェントが1つもない場合は true。 */
  consultBlocked(): boolean;
  range(): CharacterRange;
  /** 物語の参照範囲を設定する（行範囲が指定された場合は到達可能性の非同期チェックも開始する）。 */
  setRange(range: CharacterRange): void;
  /** 送信先エージェント（未選択時は利用可能な先頭エージェントにフォールバック）。 */
  agent(): AgentPick | null;
  setAgent(pick: AgentPick): void;
  /** 質問の対象として紐付けたシナリオ行範囲（解除時は null）。 */
  asked(): AskedLine | null;
  setAsked(asked: AskedLine | null): void;
  /** 指定した物語範囲の行への到達可能性（範囲指定なしの場合は null）。 */
  reach(): Reach | null;
  /** リクエスト送信処理中かどうか。 */
  sending(): boolean;
}

interface DraftInner extends AskDraft {
  setSending(on: boolean): void;
}

/** 「キャラクターに聞く」の会話単位モデル（保存済みスレッド、未送信の新規会話、またはシナリオ内インライン入力）。 */
export interface CharacterConv {
  /** 会話スレッドの識別子（保存済みスレッドの ID、未送信時は PENDING_THREAD、インライン入力時は INLINE）。 */
  id: string;
  who: CharacterRef;
  /** 起点となったシナリオ行（存在する場合は参照範囲とエージェントが固定され、追加質問も同じ行文脈で送信される）。 */
  asked: AskedLine | null;
  draft: AskDraft;
}

/** 親の AgentsSession から受け取る依存インターフェース。 */
export interface CharacterHost {
  src: AgentsSource;
  agents(): AgentCatalogView;
  /** 新規依頼用のデフォルトエージェント選択設定。 */
  picks(): Picks;
  ready(): Promise<void>;
  load(): Promise<void>;
  /** 現在選択中のスレッド ID の取得と切り替え。 */
  selected(): string | null;
  select(id: string): void;
  /** 一覧へ戻る等の手動ナビゲーションごとに加算される連番（送信待機中にユーザーが一覧へ戻った後、自動で会話画面へ引き戻さないために使用）。 */
  navSeq?(): number;
  threads(): readonly Thread[];
  /** 全タスク一覧（回答から選んだ提案タスクの参照用）。 */
  tasks(): readonly AgentTaskView[];
}

const INLINE = "character:inline";

export type CharacterAskState = ReturnType<typeof createCharacterAsk>;

/** 「キャラクターに聞く」の状態ストアを生成する（AgentsSession のルート Owner 配下で1回だけ呼び出す）。 */
export function createCharacterAsk(host: CharacterHost) {
  const owner = getOwner();
  const src = host.src;
  /** 相談モードで利用可能なエージェント一覧（ワンショット CLI プロトコルは相談非対応のため除外）。 */
  const usableAgents = createMemo(() => host.agents().filter((a) => a.protocol !== "cli" && usable(a, host.picks())));
  /** 編集依頼モードで利用可能なエージェント一覧（ローカル CLI エージェントも含む）。 */
  const taskAgents = createMemo(() => host.agents().filter((a) => usable(a, host.picks())));
  const fallbackAgent = (kind: CharacterAskKind = "consult") => firstAgent(kind === "task" ? taskAgents() : usableAgents(), host.picks());
  /** 指定行への到達可能性をサーバーで検証する（ディスク上のシナリオを基準にするため、未保存変更を先にフラッシュする）。 */
  const check = async (file: string, line: number): Promise<boolean> => {
    await src.flush();
    return src.api.characterReach(file, line);
  };

  const makeDraft = (init: { prompt?: string; kind?: CharacterAskKind; range: CharacterRange; agent?: AgentPick | null; asked?: AskedLine | null }): DraftInner =>
    runWithOwner(owner, () => {
      const [prompt, setPrompt] = createSignal(init.prompt ?? "");
      const [kind, setKindNow] = createSignal<CharacterAskKind>(init.kind ?? "consult");
      const [range, setRangeNow] = createSignal<CharacterRange>(init.range);
      const [chosen, setChosen] = createSignal<AgentPick | null>(init.agent ?? null);
      const [asked, setAsked] = createSignal<AskedLine | null>(init.asked ?? null);
      const [reach, setReach] = createSignal<Reach | null>(init.range.how === "none" ? null : "checking");
      const [sending, setSending] = createSignal(false);
      let token = 0;
      const verify = (r: CharacterRange) => {
        const mine = ++token;
        if (r.how === "none") return void setReach(null);
        setReach("checking");
        check(r.file, r.line).then(
          (ok) => {
            if (mine === token) setReach(ok ? "ok" : "unreachable");
          },
          // 通信失敗等で事前チェックできなかった場合は送信をブロックしない（送信後のバックエンド処理側でも到達検証が行われるため）
          () => {
            if (mine === token) setReach("ok");
          },
        );
      };
      if (init.range.how !== "none") queueMicrotask(() => verify(init.range));
      const consultBlocked = () => usableAgents().length === 0 && taskAgents().length > 0;
      const setKind = (next: CharacterAskKind) => {
        if (next === "consult" && consultBlocked()) return;
        setKindNow(next);
        if (next === "consult") {
          const cur = untrack(chosen);
          if (cur && !usableAgents().some((a) => a.id === cur.id)) setChosen(null);
        }
      };
      return {
        prompt,
        setPrompt: (text: string) => void setPrompt(text),
        kind,
        setKind,
        consultBlocked,
        range,
        setRange: (r: CharacterRange) => {
          setRangeNow(r);
          verify(r);
        },
        agent: () => chosen() ?? fallbackAgent(kind()),
        setAgent: (pick: AgentPick) => void setChosen(pick),
        asked,
        setAsked: (next: AskedLine | null) => void setAsked(next),
        reach,
        sending,
        setSending: (on: boolean) => void setSending(on),
      };
    })!;

  // ---- 保存済みスレッドの会話モデル ----

  /** スレッド ID → 会話モデルのキャッシュ（スレッドを切り替えても入力途中の下書きを保持する）。 */
  const convs = new Map<string, CharacterConv>();
  /** 指定スレッドが「キャラクターに聞く」の会話であれば対応する CharacterConv を返す（それ以外は null）。 */
  const convOf = (th: Thread): CharacterConv | null => {
    const first = th.turns[0]!.list[0]!;
    const c = characterOf(first);
    if (!c) return null;
    const have = convs.get(th.id);
    if (have) return have;
    const last = th.turns.at(-1)!.list[0]!;
    const asked = askedOf(first);
    // 起点行（asked）がある会話では参照範囲とエージェントが固定される（送信時は直近ターンの記録値を引き継ぐ）
    const lastKind: CharacterAskKind = isConsult(last) ? "consult" : "task";
    const made: CharacterConv = { id: th.id, who: { id: c.id, name: c.name ?? c.id, speakers: c.speakers }, asked, draft: makeDraft(asked ? { kind: lastKind, range: { how: "none" }, asked: askedOf(last) } : { kind: lastKind, range: rangeOf(characterOf(last)), agent: pickOf(last), asked: askedOf(last) }) };
    convs.set(th.id, made);
    return made;
  };
  /** 当該スレッドの直近ターンがまだ実行中（応答待ち）かどうかを判定する。 */
  const busyOf = (th: Thread | null): boolean => !!th && th.turns.at(-1)!.list.some((t) => ACTIVE.has(t.status));

  // ---- 未送信の新規会話 ----

  const [pending, setPending] = createSignal<CharacterConv | null>(null);
  /** 現在表示中の未送信会話（別スレッドが選択されたら null になる）。 */
  const pendingShown = createMemo(() => (host.selected() === PENDING_THREAD ? pending() : null));
  /**
   * 指定キャラクターとの未送信会話を初期状態でセットする（キャラクター画面の「（名前）に聞く」用、参照範囲は「台詞とメモだけ」）。
   * AI ペイン自体の表示切り替えは呼び出し側で行う。
   */
  const start = (who: CharacterRef): void => {
    // デフォルトエージェントを決定できるよう、未ロードであればエージェント一覧の取得を開始する
    void host.ready();
    setPending({ id: PENDING_THREAD, who, asked: null, draft: makeDraft({ range: { how: "none" } }) });
    host.select(PENDING_THREAD);
  };

  // ---- 質問・依頼の送信 ----

  /**
   * 質問または編集依頼をサーバーへ送信する。
   * 起点行（asked）がある場合は現在のシナリオ上で位置を再解決し、行番号がずれていれば同一ファイル内の参照範囲も同じ行数だけシフトさせる。
   * 送信に成功したら対象スレッドを選択状態にして threadId / taskId を返し、失敗時はエラーを通知して null を返す。
   */
  const ask = async (o: { kind: CharacterAskKind; who: CharacterRef; asked: AskedLine | null; range: CharacterRange; agent: AgentPick; message: string; thread?: string; onResolvedAsked?: (asked: AskedLine | null) => void }): Promise<{ threadId: string; taskId: string } | null> => {
    const seq = host.navSeq?.();
    try {
      await src.flush();
      let asked = o.asked;
      let range = o.range;
      if (asked) {
        const lines = await src.scriptLines(asked.file);
        if (lines) {
          const moved = locateAsked(asked, lines);
          const resolved = resolveAskedFromMessage(o.message, moved, asked.file, lines, src.speakers());
          if (resolved && resolved.file === asked.file && resolved.from === moved.from && resolved.to === moved.to) {
            range = shiftRange(range, asked, moved);
          }
          asked = resolved;
          o.onResolvedAsked?.(resolved);
        }
      }
      // 話者名リストは現在の cast.json から再取得する（過去ログに記録された話者名がリネーム等で古くなっている場合に備える）
      const speakers = src.character?.({ id: o.who.id })?.speakers ?? o.who.speakers;
      const character: CharacterAsk = { id: o.who.id, speakers: [...speakers], ...(range.how !== "none" ? { until: { file: range.file, line: range.line } } : {}) };
      const made =
        o.kind === "task"
          ? await src.api.startAgents(
              o.message,
              [o.agent],
              asked ? { file: asked.file, line: asked.from, ...(asked.to > asked.from ? { to: asked.to } : {}), attach: true } : undefined,
              false,
              o.thread,
              undefined,
              undefined,
              character,
            )
          : await src.api.consult({
              mode: "chat",
              message: o.message,
              character,
              ...(asked ? { file: asked.file, from: asked.from, to: asked.to } : {}),
              agents: [o.agent],
              ...(o.thread ? { thread: o.thread } : {}),
            } satisfies ConsultRequestBody);
      await host.load();
      const first = made[0];
      if (!first) return null;
      const threadId = threadOf(first);
      if (seq === undefined || host.navSeq?.() === seq) host.select(threadId);
      return { threadId, taskId: first.id };
    } catch (e) {
      src.notify(S.agents.character.askFailed(errorText(e)));
      return null;
    }
  };
  /** 会話入力欄の下書きを送信する（th は保存済みスレッド、未送信会話やインライン入力からの初回送信時は null）。 */
  const send = async (conv: CharacterConv, th: Thread | null): Promise<{ threadId: string; taskId: string } | null> => {
    const d = conv.draft as DraftInner;
    const message = d.prompt().trim();
    if (!message || d.sending()) return null;
    // 前のターンの応答待機中は同一スレッドへの連続送信を禁止する（サーバー側でも拒否される）
    if (busyOf(th)) {
      src.notify(S.agents.pane.lockedTitle);
      return null;
    }
    if (d.reach() === "unreachable") return null;
    const last = th?.turns.at(-1)?.list[0] ?? null;
    // 起点行が固定された会話での追加質問は、直近ターンと同じ参照範囲・同じエージェント設定を引き継ぐ
    const fixed = !!conv.asked && !!last;
    const range = fixed ? rangeOf(characterOf(last!)) : d.range();
    const agent = fixed && (d.kind() === "task" || usableAgents().some((a) => a.id === last!.agent.id)) ? pickOf(last!) : d.agent();
    if (!agent) {
      src.notify(S.agents.character.noAgent);
      return null;
    }
    d.setSending(true);
    try {
      const sent = await ask({ kind: d.kind(), who: conv.who, asked: d.asked(), range, agent, message, ...(th ? { thread: th.id } : {}), onResolvedAsked: (next) => d.setAsked(next) });
      if (!sent) return null;
      d.setPrompt("");
      if (conv.id === PENDING_THREAD && untrack(pending) === conv) setPending(null);
      return sent;
    } finally {
      d.setSending(false);
    }
  };
  /**
   * 失敗した質問を同一の質問文・参照範囲・エージェント設定で同じスレッドに再送する。
   * 再送に成功したら元の失敗タスクレコードを削除し、同一の質問が重複して並ばないようにする。
   */
  const retry = async (t: AgentTaskView): Promise<void> => {
    const c = characterOf(t);
    if (!c) return;
    const id = await ask({ kind: isConsult(t) ? "consult" : "task", who: { id: c.id, name: c.name ?? c.id, speakers: c.speakers }, asked: askedOf(t), range: rangeOf(c), agent: pickOf(t), message: t.consult?.message ?? t.prompt, thread: threadOf(t) });
    if (!id) return;
    try {
      await src.api.agentTask(t.id, "remove");
      await host.load();
    } catch {
      // 失敗タスクの削除に失敗した場合はそのまま残す（再送された質問はその下に追記される）
    }
  };

  // ---- エディタ上での「行を選ぶ」モード ----

  /** 参照範囲の終端行を選択中の状態（開始時点のカーソル位置キーを記録し、そこからカーソルが移動したら選択行として確定する）。 */
  const [picking, setPicking] = createSignal<{ draft: AskDraft; start: string } | null>(null);
  const caretKey = (): string => {
    const c = src.caret?.() ?? null;
    return c ? `${c.file}:${c.cursor}` : "";
  };
  /** エディタで現在選択中の行範囲を下書きの対象行（asked）に設定する（直後の pickLine はエディタを前面に出してカーソル移動先を参照範囲の終端行に設定する）。 */
  const useSelection = async (draft: AskDraft): Promise<void> => {
    const c = src.caret?.() ?? null;
    if (!c) return;
    const from = Math.max(1, c.from);
    const to = Math.max(from, c.to ?? from);
    const lines = await src.scriptLines(c.file);
    const text = lines ? lines.slice(from - 1, to).join("\n") : "";
    draft.setAsked({ file: c.file, from, to, text });
  };
  const pickLine = (draft: AskDraft): void => {
    setPicking({ draft, start: untrack(caretKey) });
    src.showScript?.();
  };
  const cancelPick = (): void => void setPicking(null);
  createEffect(
    () => {
      const p = picking();
      const c = p ? (src.caret?.() ?? null) : null;
      return p && c ? { p, file: c.file, line: c.cursor, key: `${c.file}:${c.cursor}` } : null;
    },
    (now) => {
      if (!now || now.key === now.p.start) return;
      if (!rangeable(now.line)) {
        src.notify(S.agents.character.pickFirst);
        setPicking({ ...now.p, start: now.key });
        return;
      }
      now.p.draft.setRange({ how: "pick", file: now.file, line: now.line });
      setPicking(null);
    },
  );

  // ---- シナリオ内インライン入力（行ツールバーの「（名前）に聞く」） ----

  const [inline, setInline] = createSignal<CharacterConv | null>(null);
  const defaultInlinePrompt = (asked: AskedLine, who: CharacterRef): string =>
    isOwnDialogue(asked.text, src.speakers(), who.speakers) ? S.agents.character.ops[0]! : S.agents.character.sceneOps[0]!;
  /** 選択行の直下にキャラクター質問用のインライン入力を開く（初期プロンプトは推奨質問の先頭、参照範囲は選択行の直前行まで）。 */
  const openInline = (asked: AskedLine, who: CharacterRef): void => {
    void host.ready();
    setInline({ id: INLINE, who, asked, draft: makeDraft({ prompt: defaultInlinePrompt(asked, who), asked, range: rangeable(asked.from) ? { how: "selected", file: asked.file, line: asked.from } : { how: "none" } }) });
  };
  /** インライン入力で質問対象のキャラクターを切り替える（プロンプトが未編集の初期値であれば新しい相手に合わせて更新する）。 */
  const setInlineWho = (who: CharacterRef): void => {
    const conv = untrack(inline);
    if (!conv?.asked || conv.who.id === who.id) return;
    const prevDefault = defaultInlinePrompt(conv.asked, conv.who);
    if (conv.draft.prompt() === prevDefault) conv.draft.setPrompt(defaultInlinePrompt(conv.asked, who));
    setInline({ ...conv, who });
  };
  const closeInline = (): void => void setInline(null);
  /**
   * シナリオ内インライン入力から送信する。
   * onSent が渡された場合はシナリオ上に送信後ステータスカードを残して入力欄を閉じ（AI ペインは自動展開しない）、未指定時のみ AI ペインを開く。
   */
  const sendInline = async (
    onSent?: (asked: AskedLine, who: CharacterRef, prompt: string, kind: CharacterAskKind) => { link(taskId: string): void; cancel(): void },
  ): Promise<void> => {
    const conv = untrack(inline);
    if (!conv) return;
    const d = conv.draft as DraftInner;
    const message = d.prompt().trim();
    if (!message || d.sending() || d.reach() === "unreachable") return;
    if (!d.agent()) {
      src.notify(S.agents.character.noAgent);
      return;
    }
    const handle = onSent && conv.asked ? onSent(conv.asked, conv.who, message, d.kind()) : null;
    if (handle && untrack(inline) === conv) setInline(null);
    const sent = await send(conv, null);
    if (sent) {
      if (handle) handle.link(sent.taskId);
      else {
        if (untrack(inline) === conv) setInline(null);
        src.showHere?.();
      }
    } else {
      handle?.cancel();
    }
  };
  /** 入力途中の内容を保ったままインライン入力を閉じ、右ペイン（AI 欄）の未送信会話画面へ引き継ぐ。 */
  const inlineToSide = (): void => {
    const conv = untrack(inline);
    if (!conv) return;
    setPending({ ...conv, id: PENDING_THREAD });
    setInline(null);
    host.select(PENDING_THREAD);
    src.showHere?.();
  };

  /** インライン入力で相談モードと編集依頼モードを切り替える（未編集の既定プロンプトは依頼モードへ切り替えた際にクリアする）。 */
  const setInlineKind = (next: CharacterAskKind): void => {
    const conv = untrack(inline);
    if (!conv) return;
    const prev = conv.draft.kind();
    if (prev === next) return;
    conv.draft.setKind(next);
    if (conv.asked && next === "task" && conv.draft.prompt() === defaultInlinePrompt(conv.asked, conv.who)) {
      conv.draft.setPrompt("");
    } else if (conv.asked && next === "consult" && conv.draft.prompt().trim() === "") {
      conv.draft.setPrompt(defaultInlinePrompt(conv.asked, conv.who));
    }
  };

  return {
    PENDING: PENDING_THREAD,
    /** 相談モードで利用可能なエージェント一覧（入力欄のエージェント選択メニューに表示）。 */
    agents: usableAgents,
    /** 編集依頼モードで利用可能なエージェント一覧（ローカル CLI エージェントを含む）。 */
    taskAgents,
    setInlineKind,
    convOf,
    busyOf,
    pending: pendingShown,
    start,
    send,
    retry,
    picking: () => picking()?.draft ?? null,
    useSelection,
    pickLine,
    cancelPick,
    inline,
    openInline,
    setInlineWho,
    closeInline,
    sendInline,
    inlineToSide,
  };
}
