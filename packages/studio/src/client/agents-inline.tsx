import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { characterOf, isConsult, threadOf } from "@liminalia/editor/agent-types";
import { formatDirectionMemo, parseDirectionMemos, type DirectionMemoBlock } from "../direction-memos.ts";
import type { AgentTaskView } from "../protocol.ts";
import { placeKey } from "./agents-draft.ts";
import { ACTIVE, BLIND_HUE, hue, isHidden, whoOf, type AgentsSource, type AgentTarget, type CharacterRef } from "./agents-shared.ts";
import { CharacterFace, CharacterInline } from "./agent-character-view.tsx";
import { rehearsalProposal } from "./agent-rehearsal-state.ts";
import { sayOf, type AskedLine } from "./model/character-ask.ts";
import { AgentPicker } from "./agents-agent-pick.tsx";
import { InlineAsk } from "./agents-inline-ask.tsx";
import type { AgentsSession, PartsShown } from "./agents-session.tsx";
import type { DraftMark } from "./editor/draft-diff.tsx";
import type { MemoExpandState } from "./editor/memo-decorations.tsx";
import type { TocDraft } from "./panes/toc.tsx";
import { applyInline, clearScopedHunkNotes, hunkTouchesProse, inlineDiff, previewInlineHunk, setScopedHunkNote, type InlineHunk, type ScopedHunkNotes } from "./model/agent-inline.ts";
import { answerText, appendTailOf, applyChoices, applyEdit, hunkAt, mergeCodeProposal, placeProposal, proposalHunks, restEdit, type ApplyHow, type ProposalHunk, type ProposalPlace } from "./model/consult.ts";
import { applyCodeProposal } from "./code-proposal.tsx";
import type { ConsultActionId } from "@liminalia/editor/agent-types";
import { composerMode, needsReview } from "./model/agent-threads.ts";
import { hunks as lineHunks } from "./model/diff.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * シナリオエディタ上のインライン差分・提案レビュー機能。確認待ちの AI 提案を現在開いているシナリオの該当行位置に重ねて表示する。
 * - 状態管理（createInlineReview）: 表示対象の提案、開いているファイルの差分（`GET agents/diff`）を現在の編集バッファ行へマッピングした結果（model/agent-inline.ts）、
 *   ハンクごとの採否選択、現在フォーカス中のハンクを管理する。
 * - レビューバー（InlineReviewBar）: エディタヘッダー直下に配置し、案の切り替え、変更件数、前後のハンク移動、「選んだ N か所を反映」を提供する。
 * - 相談モードの回答（置換・挿入案）も選択行位置にインライン表示し、その場で置換・別案生成・プレビュー・追加相談・破棄を行える。
 * - 選択行直下のインライン AI 入力ウィジェット（agents-inline-ask.tsx）およびインラインメモの描画データも統合して `marks`（editor/draft-diff.tsx）へ渡す。
 * 競合ハンク（依頼開始後に同箇所が手動編集された変更）には採否チェックを出さず、反映リクエストからも必ず除外する（競合を含むとサーバー側が書き込みを拒否するため）。
 */

/** シナリオエディタ側から注入するホストインターフェース。 */
export interface InlineHost {
  ses: AgentsSession;
  /** 現在開いているシナリオファイル名（未オープン時は null）。 */
  file(): string | null;
  /** 現在開いているシナリオの行配列（未保存の編集内容を含む、ドキュメント変更時のみ更新）。 */
  lines(): readonly string[] | null;
  /** 現在のカーソル行番号（1 始まり。所属シーン内の演出メモ集計に使用）。 */
  cursor?(): number | null;
  /** 指定行へカーソルを移動して画面内へスクロールする。 */
  goto(line: number): void;
  /** 現在のエディタ本文を一括置換する（競合箇所で「案の行を使う」を選んだ際など、Undo 可能な単一トランザクションとして適用）。 */
  replace(lines: string[], cursor: number): void;
  /** 現在開いているシナリオファイルの変更履歴を開く。 */
  openHistory(): void;
  /** 右ペインのプレビューに提案適用後の仮本文を表示する（read は仮本文と対象行を返す関数、null で現在のプロジェクト内容に戻す）。 */
  preview(read: (() => { text: string; line: number }) | null): void;
  /** AI 会話ペインを表示する（通常レイアウトでは右サイドバーの AI ペイン、「AI」タブ表示中はそのまま）。 */
  showAi(): void;
  /** 現在開いているシナリオの指定行範囲から `AgentTarget` を生成する（未オープン時は null）。 */
  target(from: number, to: number): AgentTarget | null;
  /** タッチ操作デバイスかどうか。 */
  touch: boolean;
}

export type InlineReview = ReturnType<typeof createInlineReview>;

/**
 * インライン差分ハンクの一意識別キー（提案側の開始行番号＋追加行テキスト）。
 * エディタ編集や部分反映でハンク配列のインデックスが詰め直されても変化しない安定したキーとして使用する。
 */
const keyOf = (h: InlineHunk): string => `${h.addFrom}\u0001${h.add.join("\n")}`;

/** ハンクの先頭行番号を返す（ジャンプ時のカーソル移動先）。 */
const lineOf = (h: InlineHunk): number => h.del?.from ?? Math.max(1, h.after);

/** 即時送信せずシナリオ上に保持しておくインラインメモのデータ構造。 */
export interface InlineMemo {
  id: string;
  file: string;
  from: number;
  to: number;
  text: string;
  createdAt: number;
}

/** インライン送信直後からシナリオ上に進捗・回答を表示するためのエントリ。 */
interface InlineSentEntry {
  id: string;
  file: string;
  from: number;
  to: number;
  prompt: string;
  kind: "consult" | "task";
  character?: { id: string; name: string };
  createdAt: number;
  taskId: string | null;
}

const MEMO_STORAGE_KEY = "liminalia.studio.inlineMemos";

function loadStoredMemos(): InlineMemo[] {
  try {
    const raw = localStorage.getItem(MEMO_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is InlineMemo =>
        typeof m === "object" &&
        m !== null &&
        typeof m.id === "string" &&
        typeof m.file === "string" &&
        typeof m.from === "number" &&
        typeof m.to === "number" &&
        typeof m.text === "string",
    );
  } catch {
    // localStorage が利用できない環境では空配列から開始する
    return [];
  }
}

function saveStoredMemos(list: readonly InlineMemo[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(MEMO_STORAGE_KEY);
    else localStorage.setItem(MEMO_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // localStorage への書き込みに失敗した環境では無視する
  }
}

/** インライン送信後にシナリオ上へ表示する進捗・回答プレビューカード。 */
function SentInlineBox(props: {
  src: AgentsSource;
  entry: InlineSentEntry;
  task: AgentTaskView | null;
  where: string;
  onOpenAi(): void;
  onClose(): void;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const status = () => props.task?.status ?? "preparing";
  const running = () => status() === "preparing" || status() === "running" || status() === "waiting" || status() === "checking";
  const done = () => status() === "ready" || status() === "adopted";
  const failed = () => status() === "failed" || status() === "cancelled" || status() === "discarded";
  const replyText = () => {
    const t = props.task;
    if (!t) return "";
    if (t.status === "failed" && t.error) return t.error.trim();
    if (!done()) return "";
    if (isConsult(t) && t.consult.result) {
      const says = sayOf(t);
      if (says.length > 0) return says.map((line) => `「${line}」`).join("\n");
      return answerText(t.consult.result).trim();
    }
    const texts = t.events.filter((ev): ev is Extract<typeof ev, { type: "message" }> => ev.type === "message").map((ev) => ev.text);
    return texts.join("").trim();
  };
  const isLong = () => replyText().length > 180 || replyText().split("\n").length > 3;
  const shownReply = () => {
    const full = replyText();
    if (!full || expanded() || !isLong()) return full;
    const lines = full.split("\n").slice(0, 3).join("\n");
    return lines.length > 180 ? `${lines.slice(0, 180)}…` : `${lines}…`;
  };
  const statusLabel = () => {
    if (!props.task) return S.agents.inline.sentPending;
    if (running()) return props.entry.character ? S.agents.character.thinking : S.agents.inline.sentRunning;
    if (failed()) return S.agents.inline.sentError;
    return S.agents.inline.sentDone;
  };
  return (
    <div class={["blk-sent", { "is-running": running(), "is-done": done(), "is-err": failed() }]}>
      <div class="blk-sent-head">
        <Show when={props.entry.character}>
          {(ch) => (
            <span class="ca-tgt">
              <CharacterFace src={props.src} who={ch().id} size={18} />
              <span class="ca-chip-text">{ch().name}</span>
            </span>
          )}
        </Show>
        <span class="blk-sent-status">
          <i class="blk-sent-dot" aria-hidden="true" />
          {statusLabel()}
        </span>
        <span class="blk-sent-where">{props.where}</span>
        <span class="spacer" />
        <button type="button" class="ghost blk-sent-btn" onClick={() => props.onOpenAi()}>
          {S.agents.inline.sentOpenAi}
        </button>
        <button type="button" class="ghost icon-btn" title={S.agents.inline.sentClose} aria-label={S.agents.inline.sentClose} onClick={() => props.onClose()}>
          <Icon name="close" />
        </button>
      </div>
      <div class="blk-sent-prompt">{props.entry.prompt}</div>
      <Show when={shownReply()}>
        <div class="blk-sent-reply">
          <div class="blk-sent-reply-text">{shownReply()}</div>
          <Show when={isLong()}>
            <button type="button" class="ghost blk-sent-more" onClick={() => setExpanded((v) => !v)}>
              {expanded() ? S.agents.inline.sentCollapse : S.agents.inline.sentExpand}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** シナリオ上に保存されたインラインメモカード。 */
function MemoInlineBox(props: {
  memo: InlineMemo;
  index: number;
  where: string;
  onEdit(): void;
  onRemove(): void;
}) {
  return (
    <div class="blk-memo">
      <div class="blk-memo-head">
        <span class="blk-memo-badge">{S.agents.inline.memoLabel(props.index + 1)}</span>
        <span class="blk-memo-where">{props.where}</span>
        <span class="spacer" />
        <button type="button" class="ghost blk-memo-btn" onClick={() => props.onEdit()}>
          {S.agents.inline.memoEdit}
        </button>
        <button type="button" class="ghost icon-btn" title={S.agents.inline.memoDelete} aria-label={S.agents.inline.memoDelete} onClick={() => props.onRemove()}>
          <Icon name="close" />
        </button>
      </div>
      <div class="blk-memo-body" onClick={() => props.onEdit()}>
        {props.memo.text}
      </div>
    </div>
  );
}

/** インライン差分・提案レビューのリアクティブ状態を生成する（Solid のオーナー配下で 1 度だけ初期化する）。 */
export function createInlineReview(host: InlineHost) {
  const ses = host.ses;
  const pathOf = (file: string) => `${ses.state()?.scenario ?? "scenario"}/${file}.lim`;
  /** 現在エディタ上にインライン差分を表示する対象タスク（選択中のタスクがレビュー待ち・未クローズかつ現在のファイルに変更を持つ場合）。 */
  const task = createMemo<AgentTaskView | null>(() => {
    const c = ses.current();
    const f = host.file();
    if (!c || !f || !needsReview(c) || !c.workcopy || ses.inlineClosed().has(c.id)) return null;
    return ses.scenarioChanges(c).includes(f) ? c : null;
  });
  /** 差分取得のキャッシュキー（タスク ID・ファイルパス・更新タイムスタンプ。追加依頼や部分反映の後は再取得される）。 */
  const key = createMemo(() => {
    const t = task();
    const f = host.file();
    return t && f ? `${t.id}\u0001${pathOf(f)}\u0001${t.updated}` : "";
  });
  /** 取得済みの差分行ペア（base は基準行配列で部分反映後は直近の反映結果、theirs は提案側の行配列、taken は部分反映済みの変更数）。 */
  const [pair, setPair] = createSignal<{ key: string; base: string[]; theirs: string[]; taken: number } | null>(null);
  /** 採否チェックを外したハンクキー集合（off）、競合で「現在の行を残す」を選んだハンクキー集合（kept）、および現在選択中のハンクインデックス（cur）。 */
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const [kept, setKept] = createSignal<ReadonlySet<string>>(new Set());
  const [cur, setCur] = createSignal(0);
  /** タスク ID・ファイル名・ハンクキー単位で保持する個別修正指示メモ（ファイルを切り替えても保持）。 */
  const [hunkNotesByScope, setHunkNotesByScope] = createSignal<ScopedHunkNotes>({});
  const noteScope = () => {
    const t = task();
    const f = host.file();
    return t && f ? `${t.id}\u0001${f}` : "";
  };
  const hunkNotes = createMemo<Readonly<Record<string, string>>>(() => hunkNotesByScope()[noteScope()] ?? {});
  const [editingHunkKey, setEditingHunkKey] = createSignal<string | null>(null);
  /** 前後ハンクへの移動や指摘箇所からのジャンプを実行した通算カウンタ（エディタ側のスクロールトリガー用）。 */
  const [moved, setMoved] = createSignal(0);
  /** 直近のジャンプ要因（`"go"`: 前後ボタン移動、`"focus"`: 会話カード等の指摘行からのジャンプ）。対象外のカードへの誤スクロール防止用。 */
  const [movedBy, setMovedBy] = createSignal<"go" | "focus">("go");
  let wanted = "";
  let lastScope = "";
  // 初期状態では取得せず、対象タスク・ファイルのキーが変化したときのみ差分を取得する
  createEffect(
    key,
    (k) => {
    wanted = k;
    if (!k) return void setPair(null);
    const [id, path] = k.split("\u0001") as [string, string];
    void ses.src.api.agentDiff(id, path).then(
      (p) => {
        if (wanted !== k) return;
        const base = p.taken ?? p.base ?? "";
        setPair({ key: k, base: base.split("\n"), theirs: (p.theirs ?? "").split("\n"), taken: p.taken !== undefined ? lineHunks((p.base ?? "").split("\n"), base.split("\n")).length : 0 });
      },
      () => {
        if (wanted === k) setPair(null);
      },
    );
    },
    { defer: true },
  );
  // 別のタスクまたは別ファイルに切り替わった際は採否状態とカーソル位置をリセットする（同一タスクの更新時は維持）
  createEffect(
    () => {
      const t = task();
      return t ? `${t.id}\u0001${host.file() ?? ""}` : "";
    },
    (scope) => {
      // 部分反映処理中などに一時的にタスク参照が空になっても、同じタスク・ファイルに戻った場合は選択状態を維持する
      if (scope === "" || scope === lastScope) return;
      lastScope = scope;
      setOff(new Set<string>());
      setKept(new Set<string>());
      setCur(0);
      setEditingHunkKey(null);
    },
    { defer: true },
  );
  const loaded = createMemo(() => {
    const p = pair();
    return p && p.key === key() ? p : null;
  });
  const diff = createMemo(() => {
    const p = loaded();
    const lines = host.lines();
    return p && lines ? inlineDiff(p.base, p.theirs, lines) : null;
  });
  /** エディタ上に表示する差分ハンク一覧（競合で「現在の行を残す」を選択済みのハンクは除外）。 */
  const shown = createMemo<InlineHunk[]>(() => (diff()?.hunks ?? []).filter((h) => !kept().has(keyOf(h))));
  /** 反映対象として選択されているハンク一覧（非競合かつチェック済みのハンク）。 */
  const picked = createMemo(() => shown().filter((h) => !h.conflict && !off().has(keyOf(h))));
  /** 既にプロジェクトへ反映済みの変更ハンク数（部分反映後用）。 */
  const adopted = createMemo(() => (loaded()?.taken ?? 0) + (diff()?.same ?? 0));
  const at = createMemo(() => Math.min(cur(), Math.max(0, shown().length - 1)));
  const turn = () => (task() ? ses.currentTurn() : null);
  const hidden = () => {
    const t = task();
    return !!t && isHidden(t, ses.revealed());
  };
  const toggle = (h: InlineHunk) =>
    setOff((now) => {
      const k = keyOf(h);
      return new Set(now.has(k) ? [...now].filter((x) => x !== k) : [...now, k]);
    });
  /** 前後の差分ハンクへ移動し、該当行へエディタカーソルをジャンプする。 */
  const go = (delta: number) => {
    const list = shown();
    if (list.length === 0) return;
    const next = (at() + delta + list.length) % list.length;
    setCur(next);
    setMovedBy("go");
    setMoved((n) => n + 1);
    host.goto(lineOf(list[next]!));
  };
  /** 競合がなくそのまま反映可能なハンク一覧。 */
  const clean = createMemo(() => shown().filter((h) => !h.conflict));
  /** 部分反映後に残りの非競合ハンクのチェックがすべて外れている状態か（この場合の「残りを反映」ボタンは残り全件を反映する）。 */
  const restOnly = createMemo(() => adopted() > 0 && clean().length > 0 && picked().length === 0);
  /** 選択中のハンクをプロジェクトへ反映する（現在開いているファイルのみ対象。「残りを反映」状態では残りの非競合ハンクをすべて反映）。 */
  const adopt = async (): Promise<void> => {
    const t = task();
    const f = host.file();
    const d = diff();
    const list = restOnly() ? clean() : picked();
    if (!t || !f || !d || list.length === 0) return;
    // サーバー側はディスク上のファイルと照合するため、未保存のエディタ変更を先にフラッシュする
    const stamp = t.updated;
    const path = pathOf(f);
    await ses.src.flush();
    // 全ハンク選択時はファイル単位で反映し、部分選択時は選択ハンクのインデックス配列（picks）のみを送信する（競合および未選択ハンクは除外）
    const whole = list.length === d.hunks.length;
    await ses.act(t, "adopt", { paths: [path], ...(whole ? {} : { picks: { [path]: list.flatMap((h) => h.ids) } }), stamp }, S.agents.inline.adoptedNote(list.length), { label: S.history.open, run: () => host.openHistory() });
  };
  /** 競合ハンクに対して提案側の行を採用する（エディタバッファ上で該当箇所を直接置換し、競合を解消する）。 */
  const useTheirs = (h: InlineHunk) => {
    const lines = host.lines();
    if (lines) host.replace(applyInline(lines, [h]), lineOf(h));
  };
  const keepMine = (h: InlineHunk) => setKept((now) => new Set([...now, keyOf(h)]));

  // ---- 相談モードの回答（置換・挿入提案）のインライン表示と部分適用 ----

  /**
   * 現在選択中の相談タスクが持つ未適用のコード提案（対象行が現在のファイル内にあり、提案生成時点から変更されていない場合）。
   * シナリオ上のインライン表示を閉じていても会話カード側へ残りハンク数を同期するために算出する。
   * 置換提案は変更ハンク単位に分割し（校正など大部分の行が変わらない提案でも変更箇所だけを明示するため）、ハンク単位での個別適用・却下に対応する（placeProposal）。
   */
  const consultBase = createMemo(() => {
    const t = ses.current();
    const f = host.file();
    const lines = host.lines();
    if (!t || !f || !lines || !isConsult(t) || !ses.hasProposal(t)) return null;
    const src = t.consult.source;
    if (!src || src.file !== f) return null;
    const choices = applyChoices(t.consult);
    const how = choices[0]!;
    const rawLim = t.consult.result!.lim;
    const add = (how === "insert" ? appendTailOf(src, rawLim) ?? rawLim : rawLim).split("\n");
    const kept = ses.keptOf(t.id);
    if (how === "insert") {
      // 挿入提案は対象範囲のテキストが生成時から未変更の場合のみ有効とする
      if (lines.slice(src.from - 1, src.to).join("\n") !== src.expect) return null;
      return { task: t, choices, how, from: src.from, to: src.to, add, parts: [{ del: null, after: src.to, add, addFrom: src.to + 1 }] as ProposalHunk[], place: null as ProposalPlace | null, kept, open: [] as number[] };
    }
    const original = src.expect.split("\n");
    const parts = proposalHunks(original, add, src.from);
    // 単一ハンク以下の置換提案は対象範囲全体が生成時から未変更の場合のみ有効とする
    if (parts.length < 2 && lines.slice(src.from - 1, src.to).join("\n") !== src.expect) return null;
    // 複数ハンク提案でハンク間の未変更アンカー行が書き換えられていた場合は位置合わせ不能として非表示にする
    const place = placeProposal(original, add, src.from, lines);
    if (!place) return null;
    const open = place.parts.flatMap((p, i) => (p.state === "open" && !kept.has(i) ? [i] : []));
    return { task: t, choices, how, from: src.from, to: src.to, add, parts, place, kept, open };
  });
  /** エディタ上にインライン表示する相談提案（インライン表示が手動で閉じられていない場合）。 */
  const proposal = createMemo(() => {
    const b = consultBase();
    return b && !ses.inlineClosed().has(b.task.id) ? b : null;
  });
  type Proposal = NonNullable<ReturnType<typeof proposal>>;
  /** ハンク単位で個別に採否を選択できる提案か（置換提案かつ変更ハンクが 2 か所以上ある場合）。 */
  const perPart = (p: Proposal): p is Proposal & { place: ProposalPlace } => p.place !== null && p.parts.length > 1;
  // 会話カード側の差分表示へ残りの未処理ハンク状態を同期する（変化があったときのみ）
  createEffect(
    () => {
      const b = consultBase();
      return b && perPart(b) ? JSON.stringify({ id: b.task.id, open: b.open, done: b.place.parts.filter((x) => x.state === "taken").length, total: b.parts.length }) : "";
    },
    (v) => void ses.setPartsShown(v ? (JSON.parse(v) as PartsShown) : null),
  );
  /** レポートや自由相談テキストに含まれる複数案コードブロックのインライン提案（作業コピー差分や単一構造化提案がない場合）。 */
  const reportProposal = createMemo(() => {
    const t = ses.current();
    const f = host.file();
    const lines = host.lines();
    if (!t || !f || !lines || ses.inlineClosed().has(t.id) || proposal() || task()) return null;
    const rp = ses.reportProposals(t);
    if (!rp || rp.target.file !== f) return null;
    if (rp.target.from < 1 || rp.target.to < rp.target.from || rp.target.to > lines.length) return null;
    const index = Math.min(ses.reportPick(t.id), rp.options.length - 1);
    const picked = rp.options[index]!;
    const orig = lines.slice(rp.target.from - 1, rp.target.to);
    const add = mergeCodeProposal(orig, picked.code).split("\n");
    return { task: t, target: rp.target, options: rp.options, index, picked, from: rp.target.from, to: rp.target.to, add, parts: proposalHunks(orig, add, rp.target.from) };
  });
  type ReportProposal = NonNullable<ReturnType<typeof reportProposal>>;
  // ---- 提案ハンクからエディタ表示用デコレーション（DraftMark）への変換 ----

  /** 会話カード等の指摘行からジャンプ指定された対象位置（ses.inlineFocus）。前後移動と同じカウンタ機構でスクロールを発火する。 */
  const [focused, setFocused] = createSignal<{ id: string; line: number } | null>(null);
  createEffect(
    () => ses.inlineFocus(),
    (f) => {
      if (!f) return;
      setFocused({ id: f.id, line: f.line });
      setMovedBy("focus");
      setMoved((n) => n + 1);
    },
    { defer: true },
  );
  /** 分割カードの識別キー（先頭カードは単一ハンク時と同一のベースキーを使用）。 */
  const pieceKey = (base: string, i: number) => (i === 0 ? base : `${base}:${i}`);
  /**
   * 提案ハンク配列をエディタ上に並べるインラインカード配列へ変換する。
   * 単一ハンクならそのカードにヘッダーと操作フッターを両方付与し、複数ハンクなら先頭カードにヘッダー・末尾カードに操作フッターを付与したうえで、
   * 現在フォーカス中のカードの枠線を強調する。変更行が 0 件の場合は選択範囲先頭にヘッダーと操作のみのカードを配置する。
   */
  const piecesOf = (id: string, base: string, parts: readonly ProposalHunk[], from: number, range: string) => {
    if (parts.length === 0) return [{ key: base, del: null, after: from - 1, add: [] as readonly string[], label: S.agents.inline.proposal(range), first: true, last: true, current: true }];
    const f = focused();
    const at = f && f.id === id ? hunkAt(parts, f.line) : 0;
    return parts.map((h, i) => ({
      key: pieceKey(base, i),
      del: h.del,
      after: h.after,
      add: h.add as readonly string[],
      label: parts.length === 1 ? S.agents.inline.proposal(range) : S.agents.inline.proposalPart(range, i + 1),
      first: i === 0,
      last: i === parts.length - 1,
      current: parts.length === 1 || i === at,
    }));
  };
  /** ハンク別採否モードにおける個別ハンクカードの識別キー（インデックスは提案生成時の固定番号で、一部適用・却下後もずれない）。 */
  const partKey = (id: string, i: number) => `consult:${id}:part${i}`;
  /** ジャンプ指定行に対応するハンクインデックスを返す（該当なしは -1）。 */
  const focusedPart = (id: string, parts: readonly ProposalHunk[]) => {
    const f = focused();
    return f && f.id === id ? hunkAt(parts, f.line) : -1;
  };
  /**
   * ハンク別採否モードのインラインカード配列を構築する。
   * 選択範囲の先頭に全体ヘッダー・一括操作カードを置き、未処理の各ハンク位置に個別変更カードと個別操作ボタンを配置する（先頭カードの part は -1）。
   */
  const partPieces = (p: Proposal & { place: ProposalPlace }, range: string) => {
    const want = focusedPart(p.task.id, p.parts);
    const cur = p.open.includes(want) ? want : (p.open[0] ?? -1);
    return [
      { key: `consult:${p.task.id}`, del: null, after: p.from - 1, add: [] as readonly string[], label: S.agents.inline.proposal(range), current: false, part: -1 },
      ...p.open.map((i) => {
        const x = p.place.parts[i]!;
        return { key: partKey(p.task.id, i), del: x.size > 0 ? { from: x.at, to: x.at + x.size - 1 } : null, after: x.at - 1 + x.size, add: x.add, label: S.agents.inline.proposalPart(range, i + 1), current: i === cur, part: i };
      }),
    ];
  };
  /** 指摘行からのジャンプ時にスクロール対象とするインラインカードのキーと移動カウンタ。 */
  const focusPiece = createMemo(() => {
    const f = focused();
    const p = proposal();
    const rp = p ? null : reportProposal();
    const id = p?.task.id ?? rp?.task.id;
    const parts = p?.parts ?? rp?.parts;
    if (!f || moved() === 0 || movedBy() !== "focus" || !id || !parts || f.id !== id) return null;
    const i = hunkAt(parts, f.line);
    if (i < 0) return null;
    if (p && perPart(p)) return p.open.includes(i) ? { key: partKey(id, i), n: moved() } : null;
    return { key: pieceKey(p ? `consult:${id}` : `report:${id}`, i), n: moved() };
  });
  /** ヘッダーに添える変更ハンク件数ラベル（単一ハンク時は空文字、一部処理後は「残り N か所」表記）。 */
  const countText = (count: number | null, rest: number | null = null) => (count === 0 ? S.agents.noChanges : rest !== null ? S.agents.inline.rest(rest) : count !== null && count > 1 ? S.agents.inline.changes(count) : "");

  /** 提案ハンク配列の合計追加行数と削除行数を集計する。 */
  const partsDelta = (parts: readonly ProposalHunk[]) => ({ added: parts.reduce((n, h) => n + h.add.length, 0), removed: parts.reduce((n, h) => n + (h.del ? h.del.to - h.del.from + 1 : 0), 0) });
  /** 「キャラクターに聞く」または掛け合い回答から選択行向けに生成されたインライン提案（該当スレッドが開いており対象行が未変更の間のみ表示）。 */
  const characterProposal = createMemo(() => {
    const f = host.file();
    const lines = host.lines();
    if (!f || !lines) return null;
    const rehearsal = ses.rehearsal.active();
    if (rehearsal && ses.thread()?.id === threadOf(rehearsal.task)) {
      const draft = rehearsalProposal(rehearsal.task, rehearsal.indices, ses.src.speakers(), ses.src.scriptLanguage?.() ?? "", rehearsal.source);
      if (draft?.source.file === f && lines.slice(draft.source.from - 1, draft.source.to).join("\n") === draft.source.expect) {
        const text = draft.add.join("\n");
        const loc = rehearsal.source ? `${rehearsal.source.file}:${rehearsal.source.from}-${rehearsal.source.to}:` : "";
        return {
          kind: "rehearsal" as const,
          task: rehearsal.task, key: `rehearsal:${rehearsal.task.id}:${loc}${rehearsal.indices.join(",")}`,
          name: "", source: draft.source, made: { replace: text, insert: text },
        };
      }
    }
    return null;
  });
  type CharacterProposal = NonNullable<ReturnType<typeof characterProposal>>;
  const characterHunk = (p: CharacterProposal) => ({
    del: p.made.replace === null ? null : { from: p.source.from, to: p.source.to },
    after: p.source.to,
    add: (p.made.replace ?? p.made.insert).split("\n"),
  });
  /** シーン目次（TOC）に表示する変更サマリー（依頼差分は追加・削除行数と変更行リスト、相談・レポート提案は対象行範囲）。 */
  const tocDraft = createMemo<TocDraft | null>(() => {
    const f = host.file();
    if (!f) return null;
    const cp = characterProposal();
    if (cp) {
      const hunk = characterHunk(cp);
      return { file: f, kind: "proposal", ...partsDelta([{ ...hunk, addFrom: hunk.after + 1 }]), lines: [hunk.del?.from ?? hunk.after] };
    }
    const p = proposal();
    if (p) return { file: f, kind: "proposal", ...partsDelta(perPart(p) ? p.parts.filter((_, i) => p.open.includes(i)) : p.parts), lines: [p.from] };
    const rp = reportProposal();
    if (rp) return { file: f, kind: "proposal", ...partsDelta(rp.parts), lines: [rp.from] };
    if (!task() || !diff()) return null;
    const list = shown();
    if (list.length === 0) return null;
    return { file: f, kind: "change", added: list.reduce((n, h) => n + h.add.length, 0), removed: list.reduce((n, h) => n + (h.del ? h.del.to - h.del.from + 1 : 0), 0), lines: list.map(lineOf) };
  });

  /** 現在プレビューに仮適用中の相談提案 ID（previewId は effect 内から非リアクティブに参照するためのミラー変数）。 */
  const [previewing, setPreviewing] = createSignal<string | null>(null);
  let previewId: string | null = null;
  /** 提案テキストのエディタ適用処理中フラグ（二重実行防止用）。 */
  let applying = false;
  const proposalHunk = (p: Proposal, how: ApplyHow) => ({ del: how === "replace" ? { from: p.from, to: p.to } : null, after: p.to, add: p.add });
  /** 現在のエディタ行配列に提案を仮適用した行配列を返す（ハンク別採否モードでは未処理の残りハンクのみを適用）。 */
  const proposalLines = (p: Proposal, lines: readonly string[]): string[] => {
    if (!p.place) return applyInline(lines, [{ ...proposalHunk(p, p.how), ids: [], addFrom: 1, conflict: false }]);
    const e = restEdit(p.place, p.from, lines, p.kept);
    return e ? [...lines.slice(0, e.from - 1), ...(e.text === null ? [] : e.text.split("\n")), ...lines.slice(e.to)] : [...lines];
  };
  const stopPreview = () => {
    if (previewId === null) return;
    previewId = null;
    setPreviewing(null);
    host.preview(null);
  };
  const togglePreview = (p: Proposal) => {
    if (previewId === p.task.id) return stopPreview();
    if (taskPreviewState !== null) {
      taskPreviewState = null;
      setTaskPreview(null);
    }
    previewId = p.task.id;
    setPreviewing(p.task.id);
    // プレビュー参照のたびに最新のエディタ本文へ提案を合成して返す（ハンク別採否で一部決定済みの場合は残りハンクのみ適用）
    host.preview(() => {
      const cur = proposal();
      const use = cur && cur.task.id === p.task.id ? cur : p;
      return { text: proposalLines(use, host.lines() ?? []).join("\n"), line: use.how === "replace" ? use.from : use.to + 1 };
    });
  };
  const startReportPreview = (rp: ReportProposal) => {
    if (taskPreviewState !== null) {
      taskPreviewState = null;
      setTaskPreview(null);
    }
    previewId = rp.task.id;
    setPreviewing(rp.task.id);
    host.preview(() => {
      const cur = reportProposal();
      const use = cur && cur.task.id === rp.task.id ? cur : rp;
      return { text: applyInline(host.lines() ?? [], [{ del: { from: use.from, to: use.to }, after: use.to, add: use.add, ids: [], addFrom: 1, conflict: false }]).join("\n"), line: use.from };
    });
  };
  const toggleReportPreview = (rp: ReportProposal) => {
    if (previewId === rp.task.id) return stopPreview();
    startReportPreview(rp);
  };
  // 表示中のインライン提案が消えた場合（適用完了・破棄・別タスクへの切り替え・対象行の編集）はプレビューを現在のプロジェクト内容に戻す
  createEffect(
    () => characterProposal()?.key ?? proposal()?.task.id ?? reportProposal()?.task.id ?? null,
    (id) => {
      if (previewId !== null && previewId !== id) stopPreview();
    },
    { defer: true },
  );
  // レポート複数案のプレビュー中に選択案タブを切り替えた場合はプレビュー内容も追従して更新する
  createEffect(
    () => {
      const rp = reportProposal();
      return rp && previewing() === rp.task.id ? `${rp.task.id}:${rp.index}` : "";
    },
    (key) => {
      if (!key) return;
      queueMicrotask(() => {
        const rp = reportProposal();
        if (rp && previewId === rp.task.id) startReportPreview(rp);
      });
    },
    { defer: true },
  );
  /** 依頼タスクの作業コピー差分をプレビュー表示している状態（hunkKey が null なら選択変更全体のプレビュー、文字列なら該当ハンク単体のプレビュー）。 */
  type TaskPreviewState = { taskId: string; scope: string; hunkKey: string | null };
  const [taskPreview, setTaskPreview] = createSignal<TaskPreviewState | null>(null);
  let taskPreviewState: TaskPreviewState | null = null;
  const stopTaskPreview = () => {
    if (taskPreviewState === null) return;
    taskPreviewState = null;
    setTaskPreview(null);
    host.preview(null);
  };
  // 描画処理内で taskPreview Signal を更新するとリアクティブループになるため、状態更新とプレビュー描画呼び出しを分離する
  const drawTaskPreview = (tp: TaskPreviewState) => {
    if (tp.hunkKey === null) {
      host.preview(() => {
        const h = shown()[at()];
        return { text: applyInline(host.lines() ?? [], picked()).join("\n"), line: h ? lineOf(h) : 1 };
      });
      return;
    }
    const h = shown().find((x) => keyOf(x) === tp.hunkKey);
    if (!h) return stopTaskPreview();
    // 単一ハンクの個別プレビューでは、採否チェック状態にかかわらず指定ハンクのみを仮適用して表示する
    host.preview(() => previewInlineHunk(host.lines() ?? [], shown().find((x) => keyOf(x) === tp.hunkKey) ?? h));
  };
  const startTaskPreview = (t: AgentTaskView, hunkKey: string | null = null) => {
    stopPreview();
    const state: TaskPreviewState = { taskId: t.id, scope: `${t.id}\u0001${host.file() ?? ""}`, hunkKey };
    taskPreviewState = state;
    setTaskPreview(state);
  };
  // 依頼タスクのインライン差分が非表示になったら（クローズ・反映完了・タスクやファイルの切り替え）プレビューを現在のプロジェクトに戻す
  createEffect(
    () => {
      const t = task();
      return t ? `${t.id}\u0001${host.file() ?? ""}` : null;
    },
    (scope) => {
      if (taskPreviewState !== null && taskPreviewState.scope !== scope) stopTaskPreview();
    },
    { defer: true },
  );
  // タスク差分のプレビュー中に採否チェック状態や対象ハンクが変化したらプレビュー内容を再描画する
  createEffect(
    () => {
      const tp = taskPreview();
      if (!tp) return "";
      if (tp.hunkKey !== null) {
        const target = shown().find((x) => keyOf(x) === tp.hunkKey);
        return target ? `hunk\u0001${tp.hunkKey}\u0001${lineOf(target)}` : `missing\u0001${tp.hunkKey}`;
      }
      return `all\u0001${picked().map(keyOf).join("\u0002")}\u0001${at()}`;
    },
    (key) => {
      if (!key) return;
      // プレビュー切り替え・終了直前に予約されたマイクロタスクが古い状態を復元しないようガードする
      const state = taskPreviewState;
      queueMicrotask(() => {
        if (state && state === taskPreviewState && task()?.id === state.taskId) drawTaskPreview(state);
      });
    },
    { defer: true },
  );
  /** プレビューヘッダーに表示する「現在のプロジェクト｜案」切り替えトグルの状態（プレビュー可能な提案がない場合は null）。 */
  const previewSwitch = createMemo<{ label: string; hue: number | null; on: boolean; set(on: boolean): void } | null>(() => {
    const cp = characterProposal();
    if (cp) return { label: S.agents.inline.draft, hue: null, on: previewing() === cp.key, set: (on) => (on === (previewId === cp.key) ? undefined : toggleCharacterPreview(cp)) };
    const p = proposal();
    if (p) return { label: S.agents.inline.draft, hue: null, on: previewing() === p.task.id, set: (on) => (on === (previewId === p.task.id) ? undefined : togglePreview(p)) };
    const rp = reportProposal();
    if (rp) {
      const who = whoOf(rp.task, isHidden(rp.task, ses.revealed()), ses.indexIn(rp.task));
      return { label: rp.options.length > 1 ? S.agents.inline.option(rp.index + 1) : S.agents.inline.draft, hue: who.hue, on: previewing() === rp.task.id, set: (on) => (on === (previewId === rp.task.id) ? undefined : toggleReportPreview(rp)) };
    }
    const t = task();
    if (!t || !diff() || shown().length === 0) return null;
    const who = whoOf(t, hidden(), ses.indexIn(t));
    return { label: who.letter, hue: who.hue, on: taskPreview()?.taskId === t.id, set: (on) => (on ? startTaskPreview(t) : stopTaskPreview()) };
  });

  /** キャラクター相談／掛け合い由来の提案をエディタ本文へ適用し、適用後に提案カードを閉じる。 */
  const applyCharacter = async (cp: CharacterProposal, how: ApplyHow) => {
    const text = how === "replace" ? cp.made.replace : cp.made.insert;
    if (applying || text === null || characterProposal()?.key !== cp.key) return;
    applying = true;
    stopPreview();
    try {
      const undone = () => void ses.rehearsal.mark(cp.task, null);
      const done = await ses.src.applyConsult({ file: cp.source.file, ...applyEdit(cp.source, text, how) }, how, undone);
      if (done) {
        ses.rehearsal.close();
        await ses.rehearsal.mark(cp.task, how);
      }
    } finally {
      applying = false;
    }
  };
  /** キャラクター相談由来の提案をゲーム画面プレビューに仮適用／解除する。 */
  const toggleCharacterPreview = (cp: CharacterProposal) => {
    if (previewId === cp.key) return stopPreview();
    if (taskPreviewState !== null) {
      taskPreviewState = null;
      setTaskPreview(null);
    }
    previewId = cp.key;
    setPreviewing(cp.key);
    // プレビュー参照時に対象行が移動していれば追従後の行位置へ提案を差し込む
    host.preview(() => {
      const now = characterProposal();
      const use = now && now.key === cp.key ? now : cp;
      const hunk = characterHunk(use);
      return { text: applyInline(host.lines() ?? [], [{ ...hunk, ids: [], addFrom: 1, conflict: false }]).join("\n"), line: hunk.del?.from ?? hunk.after + 1 };
    });
  };
  /** キャラクター提案カードのヘッダー・操作描画用オブジェクトを組み立てる（リアクティブ値をここで解決してプレーンな値で渡す）。 */
  const characterView = (cp: CharacterProposal) => ({
    cp,
    agent: whoOf(cp.task, isHidden(cp.task, ses.revealed()), ses.indexIn(cp.task)).name,
    range: S.agents.pane.rangeLines(cp.source.from, cp.source.to),
    on: previewing() === cp.key,
  });

  const applyReportOption = async (rp: ReportProposal, how: ApplyHow) => {
    if (applying) return;
    applying = true;
    stopPreview();
    try {
      const done = await applyCodeProposal(ses.src, rp.target, rp.picked.code, how);
      if (done) ses.closeInline(rp.task.id);
    } finally {
      applying = false;
    }
  };
  const reportProposalView = (rp: ReportProposal) => {
    const who = whoOf(rp.task, isHidden(rp.task, ses.revealed()), ses.indexIn(rp.task));
    const on = previewing() === rp.task.id;
    const range = S.agents.pane.rangeLines(rp.from, rp.to);
    const title = rp.options.length > 1 ? S.agents.inline.optionAt(rp.index + 1, rp.options.length) : S.agents.pane.answerOf(who.name);
    return {
      title,
      subtitle: rp.picked.title,
      who,
      range,
      count: rp.parts.length as number | null,
      left: [
        ...(rp.options.length > 1 ? rp.options.map((_, i) => ({ label: S.agents.inline.option(i + 1), look: "soft", on: i === rp.index, run: () => ses.pickReportOption(rp.task, i) })) : []),
        { label: S.agents.consulting.replace, look: "primary", on: false, run: () => void applyReportOption(rp, "replace") },
        { label: S.agents.consulting.insert, look: "", on: false, run: () => void applyReportOption(rp, "insert") },
        { label: S.agents.inline.previewDraft, look: "soft", on, run: () => toggleReportPreview(rp) },
      ],
      right: [{ label: S.agents.inline.close, look: "ghost", on: false, run: () => ses.closeInline(rp.task.id) }],
    };
  };

  const applyProposal = async (p: Proposal, how: ApplyHow) => {
    if (applying) return;
    applying = true;
    stopPreview();
    try {
      await ses.consultHost.apply(p.task, how);
      setSentEntries((prev) => prev.filter((x) => x.taskId !== p.task.id));
    } finally {
      applying = false;
    }
  };
  // ---- 相談提案のハンク単位アクション（個別反映・現在の行を維持・追加相談） ----

  /** 現在表示中の提案から指定インデックスの未処理ハンクを取得する（処理済みや対象外なら null）。 */
  const openPart = (id: string, i: number) => {
    const p = proposal();
    const part = p && p.task.id === id && perPart(p) && p.open.includes(i) ? p.place.parts[i]! : null;
    return part ? { p: p!, part } : null;
  };
  /** 指定ハンク 1 か所のみをエディタ本文へ適用する（これですべてのハンクが処理済みになれば提案全体を適用完了状態にする）。 */
  const takePart = async (id: string, i: number) => {
    const hit = openPart(id, i);
    const lines = host.lines();
    if (applying || !hit || !lines) return;
    applying = true;
    stopPreview();
    try {
      const done = hit.p.open.length === 1;
      await ses.applyPart(hit.p.task, hit.part, lines, done);
      if (done) setSentEntries((prev) => prev.filter((x) => x.taskId !== hit.p.task.id));
    } finally {
      applying = false;
    }
  };
  /** 指定ハンク 1 か所を却下して現在の行を維持する（残りハンクが 0 件になった際、1 か所でも適用済みなら適用完了、全件却下ならクローズ扱いにする）。 */
  const keepPartAt = (id: string, i: number) => {
    const hit = openPart(id, i);
    if (!hit) return;
    const last = hit.p.open.length === 1;
    ses.keepPart(hit.p.task, i, !last ? null : hit.p.place!.parts.some((x) => x.state !== "open") ? "applied" : "closed");
  };
  /** 指定ハンクの行範囲を対象スコープにセットして追加相談を開始する（挿入のみのハンクでは挿入位置の直前行を対象にする）。 */
  const askPart = (id: string, i: number) => {
    const hit = openPart(id, i);
    if (!hit) return;
    const { at, size } = hit.part;
    const from = size > 0 ? at : Math.max(1, at - 1);
    const target = host.target(from, size > 0 ? at + size - 1 : from);
    if (!target) return;
    host.showAi();
    ses.followUpOn(hit.p.task, target);
  };
  /** 個別ハンクカード下部に並べるアクション定義（この箇所を反映、現在の行を残す、追加で相談）。 */
  const partActions = (id: string, i: number) => [
    { label: S.agents.inline.adoptPart, look: "primary", on: false, run: () => void takePart(id, i) },
    { label: S.agents.inline.keepMine, look: "", on: false, run: () => keepPartAt(id, i) },
    { label: S.agents.inline.followUp, look: "ghost", on: false, run: () => askPart(id, i) },
  ];

  /** 相談提案カードのヘッダー・操作ボタン描画用モデルを構築する（リアクティブ値を解決して渡す）。 */
  const proposalView = (p: Proposal) => {
    const c = p.task.consult!;
    const ch = characterOf(p.task);
    const who = whoOf(p.task, isHidden(p.task, ses.revealed()), ses.indexIn(p.task));
    const on = previewing() === p.task.id;
    const many = perPart(p);
    /** 複数ハンクのうち一部が既に適用・編集・却下済みかどうか。 */
    const partial = many && p.open.length < p.parts.length;
    const id = p.task.id;
    return {
      title: ch ? S.agents.character.answerFrom(ch.name ?? ch.id) : c.mode === "action" && c.action ? S.agents.consulting.actions[c.action]! : S.agents.pane.answerOf(who.name),
      who,
      range: S.agents.pane.rangeLines(p.from, p.to),
      /** 変更ハンク総数（挿入提案時は null）と、一部処理後の残り未処理ハンク数。 */
      count: p.how === "replace" ? p.parts.length : null,
      rest: partial ? p.open.length : null,
      reviewed: !!c.result?.review?.automatic,
      /** 左側アクション群（置換・挿入・別案・プレビュー・却下ハンクの復元）と右側アクション群（追加相談・破棄）。 */
      left: [
        ...p.choices.flatMap((how, n) =>
          partial && how === "replace" && p.open.length === 0
            ? []
            : [{ label: how === "insert" ? S.agents.consulting.insert : partial ? S.agents.inline.adoptRest : S.agents.consulting.replace, look: n === 0 ? "primary" : "", on: false, run: () => void applyProposal(p, how) }],
        ),
        ...(c.mode === "action" ? [{ label: S.agents.consulting.retry, look: "", on: false, run: () => ses.consultHost.retry(p.task) }] : []),
        { label: S.agents.inline.previewDraft, look: "soft", on, run: () => togglePreview(p) },
        ...(p.kept.size > 0 ? [{ label: S.agents.inline.restoreKept(p.kept.size), look: "", on: false, run: () => ses.restoreParts(id) }] : []),
      ],
      right: [
        {
          label: S.agents.inline.followUp,
          look: "ghost",
          on: false,
          run: () => {
            host.showAi();
            ses.followUp();
          },
        },
        { label: S.agents.pane.delete, look: "ghost", on: false, run: () => ses.consultHost.remove(p.task) },
      ],
    };
  };

  // ---- 選択行直下のインライン AI 入力ウィジェット・インラインメモ・送信後ステータス表示 ----

  /** インライン入力ウィジェットを展開中のファイル名と行範囲（別ファイルへ切り替えた場合は非表示にする）。 */
  const [asking, setAsking] = createSignal<{ file: string; from: number; to: number } | null>(null);
  /** 現在インライン編集中の保存メモ ID（新規入力時は null）。 */
  const [editingMemoId, setEditingMemoId] = createSignal<string | null>(null);
  /** 即時送信せずシナリオ上にストックしているインラインメモ一覧（複数ファイル横断、localStorage に永続化）。 */
  const [memos, setMemosSignal] = createSignal<InlineMemo[]>(loadStoredMemos());
  const setMemos = (next: InlineMemo[] | ((prev: InlineMemo[]) => InlineMemo[])) => {
    const resolved = typeof next === "function" ? next(untrack(memos)) : next;
    setMemosSignal(resolved);
    saveStoredMemos(resolved);
  };
  /** 現在のファイル内でのメモ前後ジャンプ用カーソル位置。 */
  const [memoCursor, setMemoCursor] = createSignal(0);
  /** インライン送信後にシナリオ上へ表示を維持しているエントリ一覧。 */
  const [sentEntries, setSentEntries] = createSignal<InlineSentEntry[]>([]);
  /** メモ反映の非同期前処理（保存・エージェント初期化）実行中のロック対象。 */
  const [memoSending, setMemoSending] = createSignal<{ file: string; from: number; to: number; all?: boolean } | null>(null);
  const rangesOverlap = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from <= b.to && b.from <= a.to;
  let inlineSeq = 0;
  const nextId = (prefix: string) => `${prefix}:${Date.now().toString(36)}:${++inlineSeq}`;

  /** インライン送信直後にエントリを登録し、応答到着前からシナリオ上に進捗カードを表示する。 */
  const recordSent = (file: string, from: number, to: number, prompt: string, kind: "consult" | "task", character?: { id: string; name: string }) => {
    const id = nextId("sent");
    const span = { from, to };
    const tasks = untrack(() => ses.state()?.tasks ?? []);
    setSentEntries((prev) => [
      ...prev.filter((e) => {
        if (e.file !== file || !rangesOverlap(e, span)) return true;
        // 同じ行範囲に残っている完了・エラー済みの古いカードは新しい送信カードへ差し替えて重複表示を防ぐ
        const linked = e.taskId ? (tasks.find((t) => t.id === e.taskId) ?? null) : null;
        return linked ? ACTIVE.has(linked.status) : true;
      }),
      { id, file, from, to, prompt, kind, ...(character ? { character } : {}), createdAt: Date.now(), taskId: null },
    ]);
    return {
      link: (taskId: string) => setSentEntries((prev) => prev.map((e) => (e.id === id ? { ...e, taskId } : e))),
      cancel: () => setSentEntries((prev) => prev.filter((e) => e.id !== id)),
    };
  };

  // タスク ID 未紐付けの送信エントリに対し、直後に生成された AgentTaskView を自動紐付けする
  createEffect(
    () => ses.state()?.tasks ?? [],
    (tasks) => {
      const list = untrack(sentEntries);
      if (!list.some((e) => e.taskId === null) || tasks.length === 0) return;
      let changed = false;
      const next = list.map((e) => {
        if (e.taskId !== null) return e;
        const hit = tasks.find((t) => {
          const ts = Date.parse(t.created);
          if (!Number.isFinite(ts) || ts < e.createdAt - 5000) return false;
          const ch = characterOf(t);
          if (e.character ? ch?.id !== e.character.id : ch !== null) return false;
          const sameFile =
            t.target?.file === e.file ||
            t.consult?.source?.file === e.file ||
            (t.targets?.some((x) => "file" in x && x.file === e.file) ?? false);
          return sameFile;
        });
        if (!hit) return e;
        changed = true;
        return { ...e, taskId: hit.id };
      });
      if (changed) setSentEntries(next);
    },
  );

  const askAt = createMemo(() => {
    const a = asking();
    return a && a.file === host.file() ? a : null;
  });
  /** 指定行範囲をターゲットにセットして新規相談用のドラフトを初期化する（ターゲット解決不能時は false）。 */
  const aim = (from: number, to: number): boolean => {
    const target = host.target(from, to);
    if (!target) return false;
    // インライン入力にはターゲットタグ行を表示しないため、未送信のまま残っていた他の固定ピン（アセット・コメント・問題等）は事前にクリアする
    ses.draft.clearPins();
    ses.draft.setTarget(target);
    ses.newRequest();
    return true;
  };
  /** 選択行の直下にインライン AI 入力ウィジェットを開く（「AI に相談」ボタンまたは ⌥⌘A）。 */
  const ask = (range: { from: number; to: number }) => {
    const f = host.file();
    if (!f || !aim(range.from, range.to)) return;
    setEditingMemoId(null);
    // 「キャラクターに聞く」のインライン入力が開いていれば閉じて重複表示を防ぐ
    ses.character.closeInline();
    // AI ペインをまだ一度も開いていない場合はここでエージェント一覧を初期取得する（インライン入力のエージェント選択用）
    void ses.ready();
    setAsking({ file: f, from: range.from, to: range.to });
  };
  /** 現在開いているシナリオ内の演出メモ（`// @memo` / `// @dir`）ブロック一覧。 */
  const directionMemos = createMemo<DirectionMemoBlock[]>(() => {
    const ls = host.lines();
    return ls ? parseDirectionMemos(ls.join("\n")) : [];
  });
  /** 現在のカーソル行が属するシーン内の演出メモ一覧。 */
  const sceneDirectionMemos = createMemo<DirectionMemoBlock[]>(() => {
    const all = directionMemos();
    if (all.length === 0) return [];
    const ls = host.lines();
    if (!ls) return all;
    const line = Math.min(ls.length, Math.max(1, host.cursor?.() ?? 1));
    return all.filter((m) => m.scene.from <= line && line <= m.scene.to && m.to <= m.scene.to);
  });

  /** 選択行を対象に定型クイック操作を即時送信する（行ツールバーの「クイック操作」用。回答は同位置にインライン表示される）。 */
  const operate = (range: { from: number; to: number }, action: ConsultActionId) => {
    const f = host.file();
    if (!f || !aim(range.from, range.to)) return;
    // 入力直後のメモや本文をサーバー側が読み取れるよう先に保存し、エージェント一覧の初期化完了を確認してから送信する
    void (async () => {
      await ses.src.flush();
      await ses.ready();
      if (ses.draft.count() === 0) return ses.src.notify(S.agents.pane.needAgent);
      setAsking(null);
      setEditingMemoId(null);
      recordSent(f, range.from, range.to, S.agents.consulting.actions[action] ?? action, "consult");
      ses.draft.operate(action);
    })();
  };
  /** 指定行範囲のメモに対する反映操作の状態（待機中・送信/実行中・回答または提案表示中）。 */
  const memoState = (range: { from: number; to: number }): MemoExpandState => {
    const f = host.file();
    if (!f) return "idle";
    const sending = memoSending();
    if (sending && sending.file === f && (sending.all || rangesOverlap(sending, range))) return "busy";
    const tasks = ses.state()?.tasks ?? [];
    const closedIds = ses.inlineClosed();
    let shownCard = false;
    for (const e of sentEntries()) {
      if (e.file !== f) continue;
      const linked = e.taskId ? (tasks.find((t) => t.id === e.taskId) ?? null) : null;
      const active = !linked || ACTIVE.has(linked.status);
      if (e.kind === "task" && active) return "busy";
      if (!rangesOverlap(e, range)) continue;
      if (active) return "busy";
      if (!closedIds.has(linked.id)) shownCard = true;
    }
    const p = proposal();
    if (p?.task.consult.source && p.task.consult.source.file === f && rangesOverlap(p.task.consult.source, range)) return "shown";
    const rp = reportProposal();
    if (rp && rp.target.file === f && rangesOverlap(rp.target, range)) return "shown";
    const activeTask = task();
    if (activeTask && ACTIVE.has(activeTask.status)) return "busy";
    return shownCard ? "shown" : "idle";
  };
  /** 現在開いているファイルでメモ反映の送信・実行が進行中かどうか。 */
  const memoBusy = (): boolean => {
    const f = host.file();
    if (!f) return false;
    const sending = memoSending();
    if (sending && sending.file === f) return true;
    const tasks = ses.state()?.tasks ?? [];
    for (const e of sentEntries()) {
      if (e.file !== f) continue;
      const linked = e.taskId ? (tasks.find((t) => t.id === e.taskId) ?? null) : null;
      if (!linked || ACTIVE.has(linked.status)) return true;
    }
    return false;
  };
  /** 単一の演出メモ（`// @memo`）を相談モードでシナリオへ反映する（実行中・結果表示中の重複起動を防ぐ）。 */
  const expandMemo = (range: { from: number; to: number }) => {
    const f = host.file();
    if (!f || untrack(() => memoState(range)) !== "idle") return;
    if (!aim(range.from, range.to)) return;
    setMemoSending({ file: f, from: range.from, to: range.to });
    void (async () => {
      try {
        await ses.src.flush();
        await ses.ready();
        if (ses.draft.count() === 0) return ses.src.notify(S.agents.pane.needAgent);
        setAsking(null);
        setEditingMemoId(null);
        recordSent(f, range.from, range.to, S.agents.consulting.actions.expandMemo ?? "expandMemo", "consult");
        ses.draft.operate("expandMemo");
      } finally {
        setMemoSending((cur) => (cur?.file === f && cur.from === range.from && cur.to === range.to ? null : cur));
      }
    })();
  };
  /** 複数の演出メモをまとめて反映する（1 件かつ相談可能な場合は単発相談、複数件は隔離作業コピーでの依頼タスクとして一括反映しインライン差分へ反映）。 */
  const expandMemoBlocks = (blocks: readonly DirectionMemoBlock[]) => {
    if (blocks.length === 0) return;
    if (blocks.length === 1 && !untrack(() => ses.draft.consultBlocked())) {
      expandMemo({ from: blocks[0]!.from, to: blocks[0]!.to });
      return;
    }
    const f = host.file();
    if (!f || untrack(memoBusy)) return;
    const span = { file: f, from: blocks[0]!.from, to: blocks[blocks.length - 1]!.to, all: true as const };
    setMemoSending(span);
    void (async () => {
      try {
        await ses.src.flush();
        await ses.ready();
        if (ses.draft.count() === 0) return ses.src.notify(S.agents.pane.needAgent);
        ses.draft.clearPins();
        for (const b of blocks) {
          const tgt = host.target(b.from, b.to);
          ses.draft.pin(tgt ?? { file: f, line: b.from, ...(b.to > b.from ? { to: b.to } : {}) });
        }
        const listText = blocks
          .map((m, i) => `${i + 1}. [${S.agents.pane.rangeLines(m.from, m.to)}] ${m.text.replace(/\n/g, " / ")}`)
          .join("\n");
        const promptText = S.agents.inline.memoBatchPrompt(pathOf(f), blocks.length, listText);
        const last = blocks[blocks.length - 1]!;
        recordSent(f, last.from, last.to, S.agents.inline.memoDirectionCount(blocks.length), "task");
        ses.newRequest();
        ses.draft.setPrompt(promptText);
        setAsking(null);
        setEditingMemoId(null);
        // Solid のバッチ更新で prompt とモード種別が確定してから submit を呼び出す
        await Promise.resolve();
        ses.draft.submit();
      } finally {
        setMemoSending((cur) => (cur === span ? null : cur));
      }
    })();
  };
  const expandSceneMemos = () => expandMemoBlocks(untrack(sceneDirectionMemos));
  const expandFileMemos = () => expandMemoBlocks(untrack(directionMemos));

  /** インライン入力ウィジェットを送信せずに閉じる。 */
  const closeAsk = (a: { file: string; from: number; to: number }) => {
    setAsking(null);
    setEditingMemoId(null);
    // 未送信で閉じた場合はその行の固定ピンのみを解除し、動的ターゲット追従を再有効化する
    const pinned = host.target(a.from, a.to);
    if (pinned) ses.draft.dropPin(placeKey(pinned));
    ses.draft.setLiveOff(false);
  };
  /** インライン入力の内容を送信せず、シナリオファイル（`.lim`）上の `// @memo` コメント行または保存メモとして残す。 */
  const saveMemo = (a: { file: string; from: number; to: number }, text: string) => {
    const body = text.trim();
    if (!body) return;
    const editId = untrack(editingMemoId);
    const curLines = a.file === host.file() ? host.lines() : null;
    if (editId) {
      setMemos((prev) => prev.map((m) => (m.id === editId ? { ...m, file: a.file, from: a.from, to: a.to, text: body } : m)));
    } else if (curLines) {
      const idx = Math.max(0, Math.min(a.from - 1, curLines.length));
      const indent = /^[ \t]*/.exec(curLines[idx] ?? "")?.[0] ?? "";
      const inserted = formatDirectionMemo(body, indent).split("\n");
      const next = [...curLines.slice(0, idx), ...inserted, ...curLines.slice(idx)];
      host.replace(next, idx + 1);
    } else {
      setMemos((prev) => [...prev, { id: nextId("memo"), file: a.file, from: a.from, to: a.to, text: body, createdAt: Date.now() }]);
    }
    ses.draft.setPrompt("");
    closeAsk(a);
  };
  /** 保存済みのインラインメモをインライン入力ウィジェットで再編集する。 */
  const editMemo = (m: InlineMemo) => {
    if (m.file !== host.file()) return;
    if (!aim(m.from, m.to)) return;
    ses.character.closeInline();
    void ses.ready();
    setEditingMemoId(m.id);
    ses.draft.setPrompt(m.text);
    setAsking({ file: m.file, from: m.from, to: m.to });
  };
  const removeMemo = (id: string) => {
    setMemos((prev) => prev.filter((m) => m.id !== id));
    if (untrack(editingMemoId) === id) setEditingMemoId(null);
  };
  const clearMemos = () => {
    setMemos([]);
    setEditingMemoId(null);
  };
  /** 現在のファイル内にある演出メモ（`// @memo`）と保存メモの間を前後にジャンプする。 */
  const goMemo = (delta: number) => {
    const f = host.file();
    const lineNums = [
      ...directionMemos().map((m) => m.from),
      ...memos().filter((m) => m.file === f).map((m) => m.from),
    ].sort((a, b) => a - b);
    const unique = [...new Set(lineNums)];
    if (unique.length === 0) return;
    const next = (memoCursor() + delta + unique.length) % unique.length;
    setMemoCursor(next);
    host.goto(unique[next]!);
  };
  /** 保存済みの全インラインメモを 1 つの依頼／相談リクエストにまとめて一括送信する。 */
  const sendAllMemos = () => {
    const list = untrack(memos);
    if (list.length === 0) return;
    void ses.ready().then(() => {
      if (ses.draft.count() === 0) return ses.src.notify(S.agents.pane.needAgent);
      const curFile = host.file();
      ses.draft.clearPins();
      for (const m of list) {
        const tgt = m.file === curFile ? host.target(m.from, m.to) : null;
        ses.draft.pin(tgt ?? { file: m.file, line: m.from, ...(m.to > m.from ? { to: m.to } : {}) });
      }
      const combined =
        list.length === 1
          ? list[0]!.text
          : [
              S.agents.inline.memoCount(list.length),
              ...list.map((m, i) => `${i + 1}. [${S.agents.pane.range(m.file, m.from, m.to)}]\n${m.text}`),
            ].join("\n\n");
      const kind = "task" as const;
      const now = Date.now();
      setSentEntries((prev) => [
        ...prev,
        ...list.map((m) => ({
          id: nextId("sent"),
          file: m.file,
          from: m.from,
          to: m.to,
          prompt: m.text,
          kind,
          createdAt: now,
          taskId: null,
        })),
      ]);
      ses.newRequest();
      ses.draft.setPrompt(combined);
      setAsking(null);
      setEditingMemoId(null);
      setMemos([]);
      ses.draft.submit();
    });
  };
  /** 選択行の直下に「キャラクターに聞く」インライン入力を開く（通常の「AI に相談」インライン入力が開いていれば閉じる）。 */
  const askCharacter = (asked: AskedLine, who: CharacterRef) => {
    const a = untrack(asking);
    if (a) closeAsk(a);
    ses.character.openInline(asked, who);
  };
  const askFoot = (a: { file: string; from: number; to: number }) => (
    <InlineAsk
      ses={ses}
      where={S.agents.pane.range(a.file, a.from, a.to)}
      close={() => closeAsk(a)}
      onSent={(prompt, kind) => recordSent(a.file, a.from, a.to, prompt, kind)}
      onSaveMemo={(text) => saveMemo(a, text)}
      openRight={() => {
        setAsking(null);
        setEditingMemoId(null);
        host.showAi();
        ses.draft.focusPrompt.run();
      }}
    />
  );

  const conflictNote = (h: InlineHunk) => (h.del ? S.agents.inline.conflictLines(h.del.from, h.del.to) : S.agents.inline.conflictAfter(h.after));
  /** 競合ハンク下部の「最新の内容で再実行」アクション。 */
  const retry = () => {
    const t = task();
    if (t) void ses.retryTask(t);
  };

  /** エディタ側でスクロール表示させる対象カードのキーと移動カウンタ。 */
  const reveal = createMemo(() => {
    // 相談提案やレポート提案の表示中は指摘行からのジャンプ先カードを優先する
    if (proposal() || reportProposal()) return focusPiece();
    const h = shown()[at()];
    return moved() > 0 && movedBy() === "go" && h ? { key: `ai:${keyOf(h)}`, n: moved() } : null;
  });

  /** 入力ウィジェット等の非差分インラインカード用の DraftMark を生成する（行削除や採否チェックを持たないカード）。 */
  const boxOf = (key: string, after: number, label: string, foot: () => JSX.Element, rev: string): DraftMark => ({
    key,
    del: null,
    after,
    add: [],
    label,
    current: false,
    off: false,
    warn: false,
    checked: null,
    pickLabel: "",
    toggle: () => undefined,
    accent: true,
    foot,
    rev,
  });
  /** 「AI に相談」インライン入力ウィジェットの DraftMark（選択行の直下に配置）。 */
  const askMark = createMemo<DraftMark | null>(() => {
    const a = askAt();
    return a ? boxOf("ask", a.to, S.agents.inline.askLabel, () => askFoot(a), `${a.from}-${a.to}`) : null;
  });
  /** インライン入力を開いた通算番号（同一行で開き直した際にも確実に再マウントさせるリビジョン用）。 */
  const opened = new WeakMap<object, number>();
  let openedNext = 0;
  /** 「キャラクターに聞く」インライン入力ウィジェットの DraftMark（選択行の直下に配置）。 */
  const characterMark = createMemo<DraftMark | null>(() => {
    const c = ses.character.inline();
    if (!c?.asked || c.asked.file !== host.file()) return null;
    let n = opened.get(c);
    if (n === undefined) {
      n = ++openedNext;
      opened.set(c, n);
    }
    return boxOf(
      "character-ask",
      c.asked.to,
      S.agents.character.label(c.who.name),
      () => (
        <CharacterInline
          ses={ses}
          conv={c}
          onSent={(asked, who, prompt, kind) => recordSent(asked.file, asked.from, asked.to, prompt, kind, { id: who.id, name: who.name })}
        />
      ),
      String(n),
    );
  });
  /** エディタ上に表示する提案・差分の DraftMark 配列（相談提案、レポート提案、または依頼の作業コピー差分）。 */
  const changes = createMemo<DraftMark[] | null>(() => {
    /** 分割済み提案カード（piecesOf の要素）をエディタ描画用の DraftMark に変換する（ヘッダーと操作は指定された先頭・末尾カードにのみ付与）。 */
    const markOf = (c: ReturnType<typeof piecesOf>[number], head: NonNullable<DraftMark["head"]>, actions: NonNullable<DraftMark["actions"]>): DraftMark => ({
      key: c.key,
      del: c.del,
      after: c.after,
      add: c.add,
      label: c.label,
      current: c.current,
      off: false,
      warn: false,
      checked: null,
      pickLabel: "",
      toggle: () => undefined,
      ...(c.first ? { head } : {}),
      ...(c.last ? { actions } : {}),
    });
    const actionsOf = (v: { left: readonly { label: string; look: string; on: boolean; run(): void }[]; right: readonly { label: string; look: string; on: boolean; run(): void }[] }) =>
      [...v.left, ...v.right].map((a): NonNullable<DraftMark["actions"]>[number] => ({ label: a.label, ...(a.look === "primary" || a.look === "ghost" ? { look: a.look } : {}), ...(a.on ? { on: true } : {}), run: a.run }));
    const cp = characterProposal();
    if (cp) {
      const v = characterView(cp);
      const rehearsal = cp.kind === "rehearsal";
      const insertOnly = cp.made.replace === null;
      return [
        {
          key: cp.key,
          ...characterHunk(cp),
          label: rehearsal ? S.agents.rehearsal.proposal(cp.source.to) : S.agents.character.proposal(cp.name, cp.source.from, cp.source.to),
          current: true,
          off: false,
          warn: false,
          checked: null,
          pickLabel: "",
          toggle: () => undefined,
          head: { text: rehearsal ? `${S.agents.rehearsal.title}　${S.agents.rehearsal.proposal(cp.source.to)}` : `${S.agents.character.answerFrom(cp.name)}　${v.agent}　${v.range}` },
          actions: [
            ...(insertOnly ? [] : [{ label: S.agents.consulting.replace, look: "primary" as const, run: () => void applyCharacter(cp, "replace") }]),
            { label: S.agents.consulting.insert, ...(insertOnly ? { look: "primary" as const } : {}), run: () => void applyCharacter(cp, "insert") },
            { label: S.agents.inline.previewDraft, ...(v.on ? { on: true } : {}), run: () => toggleCharacterPreview(cp) },
            { label: S.agents.pane.delete, look: "ghost" as const, run: () => ses.rehearsal.close() },
          ],
        },
      ];
    }
    const p = proposal();
    if (p) {
      const v = proposalView(p);
      const head = { ...(v.reviewed ? { pill: { text: S.agents.consulting.reviewed, look: "ok" as const } } : {}), text: [v.title, v.who.name, v.range, countText(v.count, v.rest)].filter(Boolean).join("　") };
      const actions = actionsOf(v);
      if (perPart(p))
        return partPieces(p, v.range).map(
          (c): DraftMark => ({
            key: c.key,
            del: c.del,
            after: c.after,
            add: c.add,
            label: c.label,
            current: c.current,
            off: false,
            warn: false,
            checked: null,
            pickLabel: "",
            toggle: () => undefined,
            ...(c.part < 0 ? { head, actions } : { actions: actionsOf({ left: partActions(p.task.id, c.part), right: [] }) }),
          }),
        );
      return piecesOf(p.task.id, `consult:${p.task.id}`, p.parts, p.from, v.range).map((c) => markOf(c, head, actions));
    }
    const rp = reportProposal();
    if (rp) {
      const v = reportProposalView(rp);
      const head = { text: [v.title, v.subtitle, v.range, countText(v.count)].filter(Boolean).join("　") };
      const actions = actionsOf(v);
      return piecesOf(rp.task.id, `report:${rp.task.id}`, rp.parts, rp.from, v.range).map((c) => markOf(c, head, actions));
    }
    const curTask = task();
    if (!curTask || !diff()) return null;
    const now = at();
    const offNow = off();
    const docLines = host.lines() ?? [];
    const speakers = ses.src.speakers();
    const notesMap = hunkNotes();
    const editKey = editingHunkKey();
    const canFollow = composerMode(curTask).kind === "follow-up";
    const tp = taskPreview();
    return shown().map((h, i): DraftMark => {
      const k = keyOf(h);
      const prose = !h.conflict && hunkTouchesProse(h, docLines, speakers);
      const savedNote = notesMap[k] ?? "";
      const isEditing = editKey === k;
      const isPreviewingThis = tp?.taskId === curTask.id && tp.hunkKey === k;
      const toggleHunkPreview = () => {
        if (taskPreviewState?.taskId === curTask.id && taskPreviewState.hunkKey === k) {
          stopTaskPreview();
          host.goto(lineOf(h));
        } else {
          setCur(i);
          host.goto(lineOf(h));
          startTaskPreview(curTask, k);
        }
      };
      const saveHunkNote = (val: string) => {
        const scope = noteScope();
        if (scope) setHunkNotesByScope((prev) => setScopedHunkNote(prev, scope, k, val));
        setEditingHunkKey(null);
      };
      const hasFoot = !h.conflict && (isEditing || savedNote !== "");
      const foot = hasFoot
        ? () => {
            if (isEditing) {
              let box: HTMLTextAreaElement | undefined;
              requestAnimationFrame(() => box?.focus({ preventScroll: true }));
              return (
                <div class="cm-hunk-note">
                  <textarea
                    ref={(el) => (box = el)}
                    class="cm-hunk-note-input"
                    rows={2}
                    placeholder={S.agents.inline.hunkNotePlaceholder}
                    aria-label={S.agents.inline.hunkNotePlaceholder}
                    value={savedNote}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
                        e.preventDefault();
                        saveHunkNote(e.currentTarget.value);
                      } else if (e.key === "Escape" && !e.isComposing) {
                        e.preventDefault();
                        setEditingHunkKey(null);
                      }
                    }}
                  />
                  <div class="cm-hunk-note-acts">
                    <button type="button" class="primary cm-hunk-note-save" onClick={() => saveHunkNote(box?.value ?? "")}>
                      {S.agents.inline.hunkNoteSave}
                    </button>
                    {savedNote ? (
                      <button type="button" class="ghost cm-hunk-note-clear" onClick={() => saveHunkNote("")}>
                        {S.agents.inline.hunkNoteClear}
                      </button>
                    ) : null}
                    <button type="button" class="ghost" onClick={() => setEditingHunkKey(null)}>
                      {S.reviews.cancel}
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <div class="cm-hunk-note is-saved">
                <span class="cm-hunk-note-text">{savedNote}</span>
                <button type="button" class="ghost" onClick={() => setEditingHunkKey(k)}>
                  {S.agents.inline.memoEdit}
                </button>
                <button type="button" class="ghost cm-hunk-note-clear" onClick={() => saveHunkNote("")}>
                  {S.agents.inline.hunkNoteClear}
                </button>
              </div>
            );
          }
        : undefined;
      return {
        key: `ai:${k}`,
        del: h.del,
        after: h.after,
        add: h.add,
        label: S.agents.inline.hunk(i + 1),
        current: i === now,
        off: !h.conflict && offNow.has(k),
        warn: h.conflict,
        checked: h.conflict ? null : !offNow.has(k),
        pickLabel: S.agents.inline.pick,
        toggle: () => toggle(h),
        ...(h.conflict
          ? {
              head: { pill: { text: S.agents.inline.conflict, look: "warn" as const }, text: conflictNote(h) },
              actions: [
                { label: S.agents.inline.rerun, look: "primary" as const, run: () => retry() },
                { label: S.agents.inline.useTheirs, run: () => useTheirs(h) },
                { label: S.agents.inline.keepMine, look: "ghost" as const, run: () => keepMine(h) },
              ],
            }
          : {
              head: {
                pill: { text: prose ? S.agents.inline.proseChanged : S.agents.inline.directionOnly, look: prose ? ("warn" as const) : ("ok" as const) },
                text: S.agents.inline.hunk(i + 1),
              },
              actions: [
                {
                  label: isPreviewingThis ? S.agents.inline.previewOriginal : S.agents.inline.previewHunk,
                  ...(isPreviewingThis ? { on: true } : {}),
                  run: toggleHunkPreview,
                },
                ...(canFollow
                  ? [
                      {
                        label: savedNote ? S.agents.inline.hunkNoteEdit : S.agents.inline.hunkNote,
                        ...(isEditing || savedNote !== "" ? { on: true } : {}),
                        run: () => setEditingHunkKey(isEditing ? null : k),
                      },
                    ]
                  : []),
              ],
              ...(foot ? { foot, rev: isEditing ? `edit:${savedNote}` : `saved:${savedNote}` } : {}),
            }),
      };
    });
  });
  /** 現在のファイルに保存されているインラインメモの DraftMark 配列（再編集中のメモは入力ウィジェット側に譲って除外）。 */
  const memoMarks = createMemo<DraftMark[]>(() => {
    const f = host.file();
    if (!f) return [];
    const editId = editingMemoId();
    const all = memos();
    return all.flatMap((m, i) => {
      if (m.file !== f || m.id === editId) return [];
      return [
        boxOf(
          `memo:${m.id}`,
          m.to,
          S.agents.inline.memoLabel(i + 1),
          () => (
            <MemoInlineBox
              memo={m}
              index={i}
              where={S.agents.pane.rangeLines(m.from, m.to)}
              onEdit={() => editMemo(m)}
              onRemove={() => removeMemo(m.id)}
            />
          ),
          `${m.from}-${m.to}-${m.text}`,
        ),
      ];
    });
  });

  /** インライン送信後エントリの DraftMark 配列（既に差分や置換提案カードが表示されているタスクは重複を避けて除外）。 */
  const sentMarks = createMemo<DraftMark[]>(() => {
    const f = host.file();
    if (!f) return [];
    const tasks = ses.state()?.tasks ?? [];
    const closedIds = ses.inlineClosed();
    const activeProposalId = proposal()?.task.id ?? reportProposal()?.task.id ?? task()?.id ?? null;
    return sentEntries().flatMap((e) => {
      if (e.file !== f) return [];
      const linked = e.taskId ? (tasks.find((t) => t.id === e.taskId) ?? null) : null;
      if (linked && (activeProposalId === linked.id || closedIds.has(linked.id))) return [];
      const rev = `${linked?.status ?? "pending"}:${linked?.updated ?? ""}`;
      return [
        boxOf(
          `sent:${e.id}`,
          e.to,
          e.character ? S.agents.character.label(e.character.name) : S.agents.inline.askLabel,
          () => (
            <SentInlineBox
              src={ses.src}
              entry={e}
              task={linked}
              where={S.agents.pane.rangeLines(e.from, e.to)}
              onOpenAi={() => {
                if (linked) ses.selectThread(threadOf(linked));
                host.showAi();
              }}
              onClose={() => setSentEntries((prev) => prev.filter((x) => x.id !== e.id))}
            />
          ),
          rev,
        ),
      ];
    });
  });

  /** コードエディタに渡す全インライン表示要素（変更差分・提案、インライン入力、保存メモ、送信後カード）の統合配列。 */
  const marks = createMemo<DraftMark[] | null>(() => {
    const base = changes();
    const extra = [...memoMarks(), ...sentMarks(), askMark(), characterMark()].filter((m): m is DraftMark => m !== null);
    return extra.length > 0 ? [...(base ?? []), ...extra] : base;
  });
  const activeHunkNotes = createMemo(() => {
    const notesMap = hunkNotes();
    return shown().flatMap((h, i) => {
      const note = notesMap[keyOf(h)]?.trim();
      return note ? [{ h, index: i + 1, note }] : [];
    });
  });
  const sendHunkNotes = async (): Promise<void> => {
    const t = task();
    const f = host.file();
    const scope = noteScope();
    const list = activeHunkNotes();
    if (!t || !f || !scope || list.length === 0 || composerMode(t).kind !== "follow-up") return;
    await ses.src.flush();
    const blocks = list.map(({ h, index, note }) => {
      const from = h.del?.from ?? Math.max(1, h.after);
      const to = h.del?.to ?? from;
      const where = S.agents.pane.rangeLines(from, to);
      const quoted = h.add.length > 0 ? h.add.map((l) => `> ${l}`).join("\n") : "";
      return [`${index}. [${where}]`, ...(quoted ? [quoted] : []), note].join("\n");
    });
    const text = S.agents.inline.hunkNotesPrompt(pathOf(f), blocks.join("\n\n"));
    host.showAi();
    const ok = await ses.act(t, "follow-up", { text });
    if (ok) {
      setHunkNotesByScope((prev) => clearScopedHunkNotes(prev, scope));
      setEditingHunkKey(null);
    }
  };

  return {
    ses,
    task,
    turn,
    hidden,
    /** 差分データの読み込みが完了しているか（未完了の間はレビューバーの件数表示を伏せる）。 */
    ready: () => diff() !== null,
    shown,
    picked,
    restOnly,
    adopted,
    at,
    go,
    adopt,
    hunkNoteCount: createMemo(() => activeHunkNotes().length),
    sendHunkNotes,
    useTheirs,
    keepMine,
    retry,
    close: () => {
      const t = task();
      if (t) ses.closeInline(t.id);
    },
    marks,
    reveal,
    ask,
    askCharacter,
    operate,
    expandMemo,
    memoState,
    memoBusy,
    directionMemos,
    sceneDirectionMemos,
    expandSceneMemos,
    expandFileMemos,
    memos,
    memoInFileCount: createMemo(() => memos().filter((m) => m.file === host.file()).length),
    goMemo,
    clearMemos,
    sendAllMemos,
    /** インライン入力を開けるか（モバイル環境でもデスクトップと同様にインライン相談・メモを利用可能）。 */
    canAsk: true,
    /** 他機能によってプレビュー表示が上書きされた際に提案プレビューの ON 状態を解除する通知フック。 */
    previewTaken: () => {
      if (previewId !== null) {
        previewId = null;
        setPreviewing(null);
      }
      if (taskPreviewState !== null) {
        taskPreviewState = null;
        setTaskPreview(null);
      }
    },
    tocDraft,
    previewSwitch,
    /** インライン入力ウィジェットが現在開いているかどうか。 */
    asking: () => askAt() !== null,
  };
}

/**
 * エディタヘッダー直下のインライン差分レビューバー。案の切り替え、変更件数、前後ハンクへの移動、並列比較、「選んだ N か所を反映」、閉じるボタンを並べる。
 * `compact` 表示（「AI」タブ右ペインのシナリオ表示）では案の切り替え・変更件数・反映ボタンのみに絞る。
 */
export function InlineReviewBar(props: { review: InlineReview; compact: boolean }) {
  const r = props.review;
  const ses = r.ses;
  const t = S.agents.inline;
  const count = () => r.shown().length;
  /** 指定タスクが現在開いているシナリオファイルに対してインライン差分を表示可能か（レビュー待ち・作業コピーあり・該当ファイルに変更あり）。 */
  const showable = (x: AgentTaskView) => needsReview(x) && !!x.workcopy && ses.scenarioChanges(x).some((f) => ses.scenarioChanges(r.task()!).includes(f));
  const comparable = () => (r.turn()?.list.filter((x) => x.workcopy && x.changes.length > 0).length ?? 0) > 1;
  const who = (x: AgentTaskView, n: number) => whoOf(x, r.hidden(), n);
  return (
    <Show when={r.task()}>
      {(task) => (
        <div class={["review-bar", { compact: props.compact }]} role="toolbar" aria-label={t.bar}>
          <Show
            when={(r.turn()?.list.length ?? 0) > 1}
            fallback={
              <span class="agents-chip on agent" style={{ "--agent-hue": String(r.hidden() ? BLIND_HUE : hue(task().agent.id)) }}>
                <i class="agents-dot" aria-hidden="true" />
                {who(task(), ses.indexIn(task())).letter}
              </span>
            }
          >
            <div class="agents-segd" role="group" aria-label={S.agents.pane.casesLabel}>
              <For each={r.turn()!.list} keyed={(x) => x.id}>
                {(x, n) => (
                  <button
                    type="button"
                    class={["agents-seg", { on: x().id === task().id }]}
                    style={{ "--agent-hue": String(r.hidden() ? BLIND_HUE : hue(x().agent.id)) }}
                    aria-pressed={x().id === task().id ? "true" : "false"}
                    disabled={!showable(x())}
                    onClick={() => ses.showInline(x())}
                  >
                    <i class="agents-dot" aria-hidden="true" />
                    {who(x(), n()).letter}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={r.ready()}>
            <b class="review-bar-count">{r.adopted() > 0 ? t.rest(count()) : t.changes(count())}</b>
            <Show when={r.adopted() > 0}>
              <span class="agents-note">{t.adoptedCount(r.adopted())}</span>
            </Show>
            <Show when={!props.compact && count() > 0}>
              <span class="agents-note review-bar-at">{t.position(r.at() + 1, count())}</span>
              <button type="button" class="ghost icon-btn review-bar-prev" title={t.prev} aria-label={t.prev} onClick={() => r.go(-1)}>
                <Icon name="chevron" />
              </button>
              <button type="button" class="ghost icon-btn review-bar-next" title={t.next} aria-label={t.next} onClick={() => r.go(1)}>
                <Icon name="chevron" />
              </button>
            </Show>
          </Show>
          <span class="spacer" />
          <Show when={r.hidden()}>
            <button type="button" class="review-bar-reveal" title={S.agents.revealTitle} onClick={() => r.turn() && ses.pane.reveal(r.turn()!.id)}>
              {S.agents.reveal}
            </button>
          </Show>
          <Show when={!props.compact && comparable()}>
            <button type="button" class="review-bar-compare" onClick={() => r.turn() && ses.setComparing(r.turn()!.id)}>
              <Icon name="split" />
              {S.agents.compare}
            </button>
          </Show>
          <Show when={r.hunkNoteCount() > 0 && composerMode(task()).kind === "follow-up"}>
            <button type="button" class="review-bar-followup" onClick={() => void r.sendHunkNotes()}>
              <Icon name="spark" />
              {t.sendHunkNotes(r.hunkNoteCount())}
            </button>
          </Show>
          <button type="button" class="primary review-bar-adopt" disabled={!r.ready() || (r.picked().length === 0 && !r.restOnly())} onClick={() => void r.adopt()}>
            {r.restOnly() ? t.adoptRest : t.adoptPicked(r.picked().length)}
          </button>
          <Show when={!props.compact}>
            <button type="button" class="ghost review-bar-close" onClick={() => r.close()}>
              {t.close}
            </button>
          </Show>
        </div>
      )}
    </Show>
  );
}

/** プレビューペインのヘッダーに表示する「案を表示中」バッジ（提案内容を仮適用してプレビューしている間のみ表示）。 */
export function DraftPreviewChip(props: { review: InlineReview }) {
  const sw = () => props.review.previewSwitch();
  return (
    <Show when={sw()?.on ? sw() : null}>
      {(x) => (
        <span class={["agents-chip on sm draft-preview-chip", { agent: x().hue !== null }]} style={x().hue !== null ? { "--agent-hue": String(x().hue) } : undefined}>
          <Show when={x().hue !== null}>
            <i class="agents-dot" aria-hidden="true" />
          </Show>
          {S.agents.inline.previewShowing(x().hue !== null ? x().label : "")}
        </span>
      )}
    </Show>
  );
}

/** プレビュー操作バーの「現在のプロジェクト｜案」切り替えセグメント（プレビュー可能な提案がある間のみ表示）。 */
export function DraftPreviewSwitch(props: { review: InlineReview }) {
  const sw = () => props.review.previewSwitch();
  return (
    <Show when={sw()}>
      {(x) => (
        <span class="agents-segd draft-preview-switch" role="group" aria-label={S.agents.inline.previewSwitch}>
          <button type="button" class={["agents-seg", { on: !x().on }]} aria-pressed={x().on ? "false" : "true"} onClick={() => x().set(false)}>
            {S.agents.inline.currentProject}
          </button>
          <button type="button" class={["agents-seg", { on: x().on }]} aria-pressed={x().on ? "true" : "false"} onClick={() => x().set(true)}>
            {x().label}
          </button>
        </span>
      )}
    </Show>
  );
}

/** シナリオ内の演出メモ（`// @memo`）および保存メモの前後ジャンプと、シーン単位／ファイル全体での一括展開を行うバー。 */
export function InlineMemoBar(props: { review: InlineReview }) {
  const r = props.review;
  const ses = r.ses;
  const d = ses.draft;
  const t = S.agents.inline;
  const dirCount = () => r.directionMemos().length;
  const sceneCount = () => r.sceneDirectionMemos().length;
  const storedTotal = () => r.memos().length;
  const storedInFile = () => r.memoInFileCount();
  const otherFiles = () => Math.max(0, storedTotal() - storedInFile());
  const inFileTotal = () => dirCount() + storedInFile();
  createEffect(
    () => dirCount() > 0 || storedTotal() > 0,
    (has) => {
      if (has) void ses.ready();
    },
  );
  return (
    <Show when={(dirCount() > 0 || storedTotal() > 0) && !r.task()}>
      <div class="memo-bar" role="toolbar" aria-label={t.memoBar}>
        <span class="memo-bar-pill">
          <Icon name="spark" />
          <b>{dirCount() > 0 ? t.memoDirectionCount(dirCount()) : t.memoCount(storedTotal())}</b>
        </span>
        <Show when={otherFiles() > 0}>
          <span class="agents-note">{t.memoOtherFiles(otherFiles())}</span>
        </Show>
        <Show when={inFileTotal() > 0}>
          <button type="button" class="ghost icon-btn review-bar-prev" title={t.memoPrev} aria-label={t.memoPrev} onClick={() => r.goMemo(-1)}>
            <Icon name="chevron" />
          </button>
          <button type="button" class="ghost icon-btn review-bar-next" title={t.memoNext} aria-label={t.memoNext} onClick={() => r.goMemo(1)}>
            <Icon name="chevron" />
          </button>
        </Show>
        <span class="spacer" />
        <Show
          when={dirCount() > 0}
          fallback={
            <>
              <AgentPicker draft={d} pane={ses.pane} agents={ses.agents()} />
              <button type="button" class="ghost" onClick={() => r.clearMemos()}>
                {t.memoClearAll}
              </button>
              <button type="button" class="primary" disabled={d.busy() || d.count() === 0} onClick={() => r.sendAllMemos()}>
                {t.memoSendAll}
              </button>
            </>
          }
        >
          <AgentPicker draft={d} pane={ses.pane} agents={ses.agents()} />
          <Show when={sceneCount() > 0 && sceneCount() < dirCount()}>
            <button type="button" class="ghost memo-expand-scene" disabled={d.busy() || d.count() === 0 || r.memoBusy()} onClick={() => r.expandSceneMemos()}>
              {r.memoBusy() ? t.memoExpandBusy : t.memoExpandScene(sceneCount())}
            </button>
          </Show>
          <button
            type="button"
            class="primary memo-expand-file"
            disabled={d.busy() || d.count() === 0 || r.memoBusy() || (dirCount() === 1 && r.memoState(r.directionMemos()[0]!) !== "idle")}
            onClick={() => r.expandFileMemos()}
          >
            {r.memoBusy() ? t.memoExpandBusy : dirCount() === 1 ? t.memoExpand : t.memoExpandFile(dirCount())}
          </button>
        </Show>
      </div>
    </Show>
  );
}
