import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { AgentCatalogView, AgentTaskView } from "../protocol.ts";
import { AgentPicker, usable } from "./agents-agent-pick.tsx";
import type { Draft, DraftAttachment, Pin, SendTarget } from "./agents-draft.ts";
import { createMentions, MentionChip, MentionPop } from "./agents-mention.tsx";
import { QuickMenu } from "./agents-recipes.tsx";
import { TaskPermRow } from "./agents-scope.tsx";
import type { AgentsSession } from "./agents-session.tsx";
import { BLIND_HUE, hue, rangeText, whoOf, type AgentsPane, type AgentTarget } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { composerMode } from "./model/agent-threads.ts";
import { consultRange } from "./model/consult.ts";
import { withPickedContext } from "./model/pick-info.ts";
import { problemFile } from "./model/problem-ask.ts";
import type { ThingAskItem } from "./model/thing-ask.ts";
import { keyLabel } from "./shortcuts.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * AI プロンプト入力欄コンポーネント群。右サイドバーの AI ペインと「AI」タブで共用する。
 * 上から順に対象スコープタグ、指示テキスト入力、参照・書き込み範囲設定、モード種別・エージェント選択・送信ボタンを配置する。
 * - NewComposer: 新規依頼の入力欄（`home`）および既存スレッドに新規依頼・相談を追加する入力欄（`thread`）
 * - ThreadComposer: 既存スレッドで選択中の案（作業コピー）に追加修正を指示する入力欄
 * - TargetTags: 対象スコープのタグ群（破線は現在のエディタ／画面選択に追従する動的ターゲット、実線はピン留めした固定ターゲット）
 */

/** 対象箇所タグの表示ラベルを返す（行範囲は「start.lim 58〜59 行」、シーンは「#night」、ファイル全体は「start.lim」）。 */
function tagText(t: AgentTarget): string {
  return t.line ? rangeText(t) : t.label ? `#${t.label}` : `${t.file}.lim`;
}

/** アセット・キャラクター・画面パーツ用タグの先頭アイコン（画像はサムネイル、キャラクターは顔アイコン、その他は種別アイコン）。 */
function ThingMark(props: { thing: ThingAskItem; face?: ((who: string) => JSX.Element) | undefined }) {
  return (
    <Show when={props.thing.thumb} fallback={<Show when={props.thing.face && props.face} fallback={<Icon name={props.thing.kind === "part" ? "pick" : "folder"} />}>{props.face?.(props.thing.face ?? "")}</Show>}>
      {(url) => (
        <span class="agents-tgt-thumb">
          <img src={url()} alt="" draggable="false" />
        </span>
      )}
    </Show>
  );
}

/** 入力欄に個別タグとして並べる問題項目の最大表示件数（超過分は「ほか N 件」に集約）。 */
const PROBLEM_TAGS = 4;

/** 行範囲・シーン・ファイル対象タグのラベル本体。 */
function PlaceBody(props: { target: AgentTarget }) {
  const text = () => tagText(props.target);
  const body = () => (!props.target.label ? middleTruncated(text()) : text());
  return (
    <Show when={props.target.line} fallback={<span class="mono agents-tgt-text" title={text()}>{body()}</span>}>
      <Icon name="lines" />
      <span class="agents-tgt-text" title={text()}>{body()}</span>
    </Show>
  );
}

/** アセット・キャラクター・画面パーツ対象タグのラベル本体（サムネイル／顔アイコン＋名前）。 */
function ThingBody(props: { thing: ThingAskItem; face?: ((who: string) => JSX.Element) | undefined }) {
  return (
    <>
      <ThingMark thing={props.thing} face={props.face} />
      <span class="agents-tgt-text" title={props.thing.label}>
        {props.thing.kind === "asset" ? middleTruncated(props.thing.label) : props.thing.label}
      </span>
    </>
  );
}

/**
 * 行範囲またはシーンの対象箇所をシナリオエディタで開く（行範囲は開始行、シーンはラベル先頭行、ファイルは先頭）。
 * 「AI」タブのワイド表示時は右側ペインをシナリオ表示に切り替えてからジャンプする。
 */
function openPlace(pane: AgentsPane, t: AgentTarget): void {
  if (pane.wide()) pane.showSide("scenario");
  pane.src.open(t.file, t.line ?? (t.label ? pane.src.sceneRange(t.file, t.label)?.from : undefined));
}

/** 対象タグの解除（×）ボタン。 */
function TagClose(props: { run(): void }) {
  return (
    <button type="button" class="ghost agents-tgt-x" title={S.agents.clearTarget} aria-label={S.agents.clearTarget} onClick={() => props.run()}>
      <Icon name="close" />
    </button>
  );
}

/**
 * ピン留めされた固定対象タグ（実線枠）。コメントは件数まとめタグ、チェック問題は個別タグ（上限超過分は集約）で表示する。
 * 行範囲およびシーンのタグはクリックで該当シナリオ位置を開く。
 */
function PinTag(props: { draft: Draft; pin: Pin; open(t: AgentTarget): void; face?: ((who: string) => JSX.Element) | undefined }) {
  const d = () => props.draft;
  const pin = () => props.pin;
  return (
    <>
      <Show when={pin().kind === "place" ? (pin() as Extract<Pin, { kind: "place" }>) : null}>
        {(p) => {
          const about = () => p().target.excerpt ?? (p().target.label && p().target.line ? `#${p().target.label}` : undefined);
          return (
            <span class="agents-tgt" data-target="fixed">
              <button type="button" class="agents-tgt-body" title={about() ? `${about()}\n${S.agents.pane.openTarget}` : S.agents.pane.openTarget} onClick={() => props.open(p().target)}>
                <PlaceBody target={p().target} />
              </button>
              <TagClose run={() => d().dropPin(p().key)} />
            </span>
          );
        }}
      </Show>
      <Show when={pin().kind === "thing" ? (pin() as Extract<Pin, { kind: "thing" }>) : null}>
        {(p) => (
          <span class="agents-tgt agents-tgt-thing" data-target="thing" data-thing={p().thing.kind}>
            <span class="agents-tgt-body">
              <ThingBody thing={p().thing} face={props.face} />
            </span>
            <TagClose run={() => d().dropPin(p().key)} />
          </span>
        )}
      </Show>
      {/* レビューコメント起点の依頼: 対象コメント件数を 1 つのタグにまとめて表示 */}
      <Show when={pin().kind === "comments"}>
        <span class="agents-tgt agents-tgt-comments" data-target="comments">
          <span class="agents-tgt-body">
            <Icon name="comment" />
            <span class="agents-tgt-text">{S.reviews.ask.tag(d().comments() ?? 0)}</span>
          </span>
          <TagClose run={() => d().clearComments()} />
        </span>
      </Show>
      {/* チェック問題・定期実行の指摘起点の依頼: 問題ごとにタグを表示（上限超過分は「ほか N 件」に集約） */}
      <Show when={pin().kind === "problems"}>
        <For each={d().problems().slice(0, PROBLEM_TAGS)}>
          {(p) => (
            <span class="agents-tgt agents-tgt-problem" data-target="problem" title={p.message}>
              <span class="agents-tgt-body">
                <span class={["agents-pill", p.look === "error" ? "err" : p.look === "warning" ? "warn" : ""]}>{p.kind}</span>
                <span class="agents-tgt-text">{p.file ? middleTruncated(p.line > 0 ? S.check.ask.where(problemFile(p.file), p.line) : problemFile(p.file)) : p.message}</span>
              </span>
              <TagClose run={() => d().dropProblem(p.key)} />
            </span>
          )}
        </For>
        <Show when={d().problems().length > PROBLEM_TAGS}>
          <span class="agents-tgt agents-tgt-problem" data-target="problems-more">
            <span class="agents-tgt-body">
              <span class="agents-tgt-text">{S.agents.pane.suggest.more(d().problems().length - PROBLEM_TAGS)}</span>
            </span>
            <TagClose run={() => d().clearProblems()} />
          </span>
        </Show>
      </Show>
    </>
  );
}

/**
 * 入力欄上部の対象タグ一覧。ピン留めした固定対象（実線タグ、追加順）、現在の選択に追従する動的対象（破線タグ）、
 * および質問対象の提案チップを並べる。
 */
export function TargetTags(props: { draft: Draft; /** 固定された行範囲・シーンタグのクリック時に該当箇所をエディタで開くコールバック。 */ open(t: AgentTarget): void; /** シーン対象時にそのシーンの行数を返す関数（不明時は 0）。 */ sceneLines?: (t: AgentTarget) => number; /** キャラクターの顔アイコンを描画する関数。 */ face?: ((who: string) => JSX.Element) | undefined }) {
  const d = () => props.draft;
  return (
    <>
      <For each={d().pins()} keyed={(p) => p.key}>
        {(p) => <PinTag draft={d()} pin={p()} open={props.open} face={props.face} />}
      </For>
      {/* アセット・キャラクター・画面パーツの現在選択に追従する動的タグ（破線枠、クリックで固定化） */}
      <Show when={d().liveThing()}>
        {(t) => (
          <span class="agents-tgt agents-tgt-thing live" data-target="thing-live" data-thing={t().kind}>
            <button type="button" class="agents-tgt-body" title={S.agents.pane.pinTarget} onClick={() => d().pinLive()}>
              <ThingBody thing={t()} face={props.face} />
            </button>
            <TagClose run={() => d().dropLive()} />
          </span>
        )}
      </Show>
      <Show when={d().live()}>
        {(t) => (
          <span class="agents-tgt live" data-target="live">
            <button type="button" class="agents-tgt-body" title={S.agents.pane.pinTarget} onClick={() => d().pinLive()}>
              {/* シーン全体が対象の場合（ストーリーマップ選択時など）はシーン名と行数を表示 */}
              <PlaceBody target={t()} />
              <Show when={!t().line && t().label ? props.sceneLines?.(t()) : 0}>{(n) => <span class="agents-tgt-note">{S.map.sceneLines(n())}</span>}</Show>
            </button>
            <TagClose run={() => d().dropLive()} />
          </span>
        )}
      </Show>
      <Show when={d().about()}>
        {(a) => (
          <span class="agents-tgt agents-about" title={a().text ? S.agents.askAbout.buttonTitle : undefined}>
            <span class="agents-tgt-body">
              <span class="agents-tgt-text">{a().label}</span>
            </span>
            <button type="button" class="ghost agents-tgt-x" title={S.agents.askAbout.remove} aria-label={S.agents.askAbout.remove} onClick={() => d().setAbout(null)}>
              <Icon name="close" />
            </button>
          </span>
        )}
      </Show>
    </>
  );
}

/** バイト数を添付ファイルチップのツールチップ用文字列に整形する。 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** ドラッグイベントにファイルが含まれているかを判定する。 */
export function hasDraggedFiles(e: DragEvent): boolean {
  return !!e.dataTransfer?.types.includes("Files");
}

/** クリップボードの貼り付けデータから添付可能な File オブジェクトを抽出する。 */
export function pastedFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (const item of [...dt.items]) {
      if (item.kind !== "file") continue;
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  if (out.length === 0 && dt.files && dt.files.length > 0) out.push(...dt.files);
  return out;
}

/** 現在アクティブな AI ペインで外部ファイル添付を受け入れ可能な Draft を返す（受け入れ不可時は null）。 */
export function activeAttachDraft(ses: AgentsSession, opts?: { wide?: boolean }): Draft | null {
  const st = ses.state();
  if (!st?.enabled || ses.inboxOpen()) return null;
  if (ses.inThread()) {
    if (ses.character.pending()) return null;
    const th = ses.thread();
    if (!th) return null;
    if (th.turns[0]?.list[0]?.consult?.rehearsal) return null;
    if (ses.character.convOf(th)) return null;
    const task = ses.current();
    if (!task) return null;
    const turn = ses.turnDraftOf(th);
    if (composerMode(task).kind === "follow-up" && !turn.about()) return ses.followDraftOf(th);
    if (!st.agents.some((a) => usable(a, turn.picks()))) return null;
    return turn;
  }
  if (!opts?.wide && ses.searching()) return null;
  if (!st.agents.some((a) => usable(a, ses.draft.picks()))) return null;
  return ses.draft;
}

/** AI ペイン（右サイドバーおよび AI タブ）全体へのファイルドラッグ＆ドロップを添付ファイルとして受け取るイベントハンドラ群を生成する。 */
export function createAiPaneDrop(ses: AgentsSession, opts?: { wide?: boolean }) {
  const [dragging, setDragging] = createSignal(false);
  return {
    dragging,
    onDragOver: (e: DragEvent) => {
      if (!hasDraggedFiles(e)) return;
      if (e.defaultPrevented) {
        setDragging(false);
        return;
      }
      const target = activeAttachDraft(ses, opts);
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = target ? "copy" : "none";
      setDragging(!!target);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasDraggedFiles(e)) return;
      setDragging(false);
      if (e.defaultPrevented) return;
      e.preventDefault();
      const target = activeAttachDraft(ses, opts);
      const list = [...(e.dataTransfer?.files ?? [])];
      if (target && list.length > 0) target.addFiles(list);
    },
  };
}

/** プロジェクト外から添付したファイル一覧のチップ表示（画像はプレビューサムネイル、その他はファイルアイコンを表示）。 */
export function AttachmentChips(props: { draft: Draft; consult?: boolean }) {
  const d = () => props.draft;
  const warn = (a: DraftAttachment) => !!props.consult && a.kind === "file";
  const attachmentNames = createMemo(() => d().files().map((x) => x.name));
  return (
    <For each={d().files()} keyed={(f) => f.id}>
      {(f) => (
        <span
          class={["agents-tgt agents-tgt-file", { "is-warn": warn(f()) }]}
          data-attachment={f().kind}
          title={warn(f()) ? S.agents.pane.attach.consultNoBinary : `${f().name} (${formatFileSize(f().bytes)})`}
        >
          <span class="agents-tgt-body">
            <Show
              when={f().previewUrl}
              fallback={<Icon name={warn(f()) ? "warning" : "file"} />}
            >
              {(url) => (
                <span class="agents-tgt-thumb">
                  <img src={url()} alt="" draggable="false" />
                </span>
              )}
            </Show>
            <span class="agents-tgt-text">{middleTruncated(f().name, attachmentNames())}</span>
          </span>
          <button
            type="button"
            class="ghost agents-tgt-x"
            title={S.agents.pane.attach.remove}
            aria-label={S.agents.pane.attach.remove}
            onClick={() => d().removeFile(f().id)}
          >
            <Icon name="close" />
          </button>
        </span>
      )}
    </For>
  );
}

/** プロジェクト外のファイルを選択して添付するボタン（非表示の `<input type="file">` を開く）。 */
export function AttachChip(props: { draft: Draft; disabled?: boolean }) {
  let inputEl: HTMLInputElement | undefined;
  return (
    <>
      <input
        ref={(el) => (inputEl = el)}
        type="file"
        multiple
        class="agents-attach-input"
        tabindex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          if (list.length > 0) props.draft.addFiles(list);
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        class="agents-chip dash agents-attach-chip"
        disabled={props.disabled}
        title={S.agents.pane.attach.title}
        aria-label={S.agents.pane.attach.button}
        onClick={() => inputEl?.click()}
      >
        <Icon name="paperclip" />
        <span class="agents-attach-chip-text">{S.agents.pane.attach.button}</span>
      </button>
    </>
  );
}

export function NewComposer(props: {
  /** `home` は新規スレッド作成用の入力欄、`thread` は既存スレッドに新規ターンを追加する入力欄。 */
  variant: "home" | "thread";
  draft: Draft;
  pane: AgentsPane;
  agents: AgentCatalogView;
  /** 現在選択中の提案について質問モードを開始するコールバック（未指定時や質問モード中はボタン非表示）。 */
  ask?: (() => void) | undefined;
  /** 直前の相談応答の完了待ちで追加入力をロックするかどうか。 */
  locked?: boolean;
  /** 送信ボタンの左隣に配置する補助アクション（分割実行プラン進行中の「全体を中止」など）。 */
  stop?: { label: string; run(): void } | undefined;
}) {
  const d = () => props.draft;
  const src = () => props.pane.src;
  const [dragging, setDragging] = createSignal(false);
  let rootEl: HTMLDivElement | undefined;
  let promptEl: HTMLTextAreaElement | undefined;
  d().focusPrompt.run = () => promptEl?.focus();
  const home = () => props.variant === "home";
  /** 送信対象スコープの合計行数（行範囲が定まらない場合は 0）。 */
  const lineCount = createMemo(() => {
    const at = d().aim();
    const r = at ? consultRange(at, (f, label) => src().sceneRange(f, label)) : null;
    return r ? r.to - r.from + 1 : 0;
  });
  /** 利用可能なエージェントが 1 つも存在しないか（該当時は入力・送信を無効化）。 */
  const noAgents = () => !props.agents.some((a) => usable(a, d().picks()));
  const sendBlocked = () => d().busy() || !d().prompt().trim() || d().count() === 0;
  const mentions = createMentions({ draft: d, src, root: () => rootEl, prompt: () => promptEl });
  const placeholder = () => {
    const p = S.agents.pane.placeholders;
    if (noAgents()) return p.noAgents;
    if (!home()) return p.threadTask;
    const at = d().aim();
    // アセット・キャラクター・画面パーツが対象の場合のプレースホルダ
    if (d().thing()) return p.thingTask;
    if (!at) return p.project;
    return at.line ? p.linesTask : p.sceneTask;
  };
  return (
    <div
      class={["agents-cmp", { off: noAgents(), "is-drag": dragging() }]}
      data-kind="task"
      ref={(el) => (rootEl = el)}
      onDragOver={(e) => {
        if (noAgents() || !hasDraggedFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (noAgents() || !hasDraggedFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        const list = [...(e.dataTransfer?.files ?? [])];
        if (list.length > 0) d().addFiles(list);
      }}
    >
      <Show when={!noAgents()}>
        <div class="agents-cmp-chips">
          <TargetTags draft={d()} open={(t) => openPlace(props.pane, t)} face={src().face} sceneLines={(t) => (t.label ? (src().sceneRange(t.file, t.label)?.to ?? 0) - (src().sceneRange(t.file, t.label)?.from ?? 1) + 1 : 0)} />
          <AttachmentChips draft={d()} consult={false} />
          <MentionChip m={mentions} />
          <AttachChip draft={d()} disabled={noAgents()} />
          <Show when={home()}>
            <span class="spacer" />
            <QuickMenu draft={d()} pane={props.pane} locked={!!props.locked} />
          </Show>
        </div>
      </Show>
      <MentionPop m={mentions} draft={d()} src={src()} />
      <textarea
        ref={(el) => (promptEl = el)}
        class="agents-prompt"
        rows={home() ? "2" : "1"}
        placeholder={placeholder()}
        disabled={noAgents()}
        value={d().prompt()}
        onInput={(e) => {
          const el = e.currentTarget;
          d().setPrompt(el.value);
          mentions.typed(el);
        }}
        onPaste={(e) => {
          if (noAgents()) return;
          const files = pastedFiles(e.clipboardData);
          if (files.length === 0) return;
          const text = e.clipboardData?.getData("text/plain") ?? "";
          if (!text) e.preventDefault();
          d().addFiles(files);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault();
            if (!sendBlocked()) d().submit();
          }
        }}
      />
      <Show when={dragging()}>
        <div class="agents-drop-hint">{S.agents.pane.attach.drop}</div>
      </Show>
      <Show when={home() && !noAgents()}>
        <TaskPermRow draft={d()} lines={lineCount()} />
      </Show>
      <div class="agents-bar">
        <Show when={!home()}>
          <span class="agents-chip square sm wr" title={S.agents.consulting.kindTaskTitle}>
            {S.agents.pane.writeCopy}
          </span>
          <Show when={props.ask && !d().about()}>
            <button type="button" class="ghost agents-ask" title={S.agents.askAbout.buttonTitle} onClick={() => props.ask?.()}>
              {S.agents.askAbout.button}
            </button>
          </Show>
        </Show>
        <Show when={!noAgents()}>
          <AgentPicker draft={d()} pane={props.pane} agents={props.agents} />
        </Show>
        <span class="spacer" />
        <Show when={props.stop}>
          {(stop) => (
            <button type="button" class="agents-stop-all" data-act="plan-stop" onClick={() => stop().run()}>
              {stop().label}
            </button>
          )}
        </Show>
        <button type="button" class="primary agents-send" disabled={noAgents() || sendBlocked()} title={S.agents.askTitle} onClick={() => d().submit()}>
          {S.agents.send}
          <kbd class="agents-kbd">{keyLabel("⌘↩")}</kbd>
        </button>
      </div>
    </div>
  );
}

/**
 * 既存スレッドで選択中の案（完了後も作業コピーを保持しているタスク）に追加修正を依頼する入力欄。
 * 上部に対象スコープタグ行（現在の選択に追従する破線タグおよび `@` メンションで固定した対象）を配置し、対象スコープと補足コンテキストを追加指示と併せて送信する。
 */
export function ThreadComposer(props: {
  task: AgentTaskView;
  hidden: boolean;
  index: number;
  /** 追加依頼用のドラフト状態（スレッド単位で対象スコープと入力途中のテキストを保持）。 */
  draft: Draft;
  pane: AgentsPane;
  agents?: AgentCatalogView | undefined;
  /** 送信ボタンの左隣に配置する補助アクション（分割実行プランの「全体を中止」）。 */
  stop?: { label: string; run(): void } | undefined;
  send(text: string, targets: readonly SendTarget[], attachments: readonly string[], agent?: string | import("@liminalia/editor/agent-types").AgentPick): Promise<void>;
  /** 選択中の提案について質問モードへ切り替えるコールバック（未指定時はボタン非表示）。 */
  ask?: (() => void) | undefined;
}) {
  const d = () => props.draft;
  const src = () => props.pane.src;
  const [busy, setBusy] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [replyAgent, setReplyAgent] = createSignal(props.task.agent.id);
  createEffect(
    () => `${props.task.id}:${props.task.agent.id}`,
    () => {
      setReplyAgent(props.task.agent.id);
    },
  );
  const followAgents = createMemo(() =>
    (props.agents ?? []).filter((a) => usable(a, d().picks()) && (!src().api.phoneLan || a.protocol !== "cli")),
  );
  let rootEl: HTMLDivElement | undefined;
  let promptEl: HTMLTextAreaElement | undefined;
  const mentions = createMentions({ draft: d, src, root: () => rootEl, prompt: () => promptEl });
  const who = () => whoOf(props.task, props.hidden, props.index);
  const submit = async () => {
    const value = d().prompt().trim();
    if (!value || busy()) return;
    setBusy(true);
    try {
      const targets = d().sendTargets(false);
      const note = await d().sendNote();
      const attachments = await d().uploadFiles();
      const chosenId = !props.hidden ? replyAgent() : props.task.agent.id;
      const switched = chosenId && chosenId !== props.task.agent.id ? chosenId : undefined;
      const pickedOpts = switched ? d().picks()[switched]?.[0] : undefined;
      const cleanOpts = pickedOpts ? Object.fromEntries(Object.entries(pickedOpts).filter(([k, v]) => v !== "" && k !== "approvals")) : undefined;
      const nextAgent = switched ? (cleanOpts && Object.keys(cleanOpts).length > 0 ? { id: switched, options: cleanOpts } : switched) : undefined;
      await props.send(withPickedContext(value, note), targets, attachments, nextAgent);
      d().setPrompt("");
      d().sent();
    } catch (e) {
      src().notify(S.agents.failed(errorText(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      class={["agents-cmp", { "is-drag": dragging() }]}
      data-kind="follow-up"
      ref={(el) => (rootEl = el)}
      onDragOver={(e) => {
        if (!hasDraggedFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasDraggedFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        const list = [...(e.dataTransfer?.files ?? [])];
        if (list.length > 0) d().addFiles(list);
      }}
    >
      <div class="agents-cmp-chips">
        <TargetTags draft={d()} open={(t) => openPlace(props.pane, t)} face={src().face} sceneLines={(t) => (t.label ? (src().sceneRange(t.file, t.label)?.to ?? 0) - (src().sceneRange(t.file, t.label)?.from ?? 1) + 1 : 0)} />
        <AttachmentChips draft={d()} />
        <MentionChip m={mentions} />
        <AttachChip draft={d()} />
      </div>
      <MentionPop m={mentions} draft={d()} src={src()} />
      <textarea
        ref={(el) => (promptEl = el)}
        class="agents-prompt"
        rows="1"
        placeholder={S.agents.pane.placeholders.threadTask}
        value={d().prompt()}
        onInput={(e) => {
          const el = e.currentTarget;
          d().setPrompt(el.value);
          mentions.typed(el);
        }}
        onPaste={(e) => {
          const files = pastedFiles(e.clipboardData);
          if (files.length === 0) return;
          const text = e.clipboardData?.getData("text/plain") ?? "";
          if (!text) e.preventDefault();
          d().addFiles(files);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <Show when={dragging()}>
        <div class="agents-drop-hint">{S.agents.pane.attach.drop}</div>
      </Show>
      <div class="agents-bar">
        <Show
          when={!props.hidden && followAgents().length > 1}
          fallback={
            <span class="agents-chip sm agent agents-reply-to" style={{ "--agent-hue": String(props.hidden ? BLIND_HUE : hue(props.task.agent.id)) }}>
              <i class="agents-dot" aria-hidden="true" />
              {S.agents.pane.replyTo(who().letter)}
            </span>
          }
        >
          <span class="agents-chip sm agent agents-reply-to" style={{ "--agent-hue": String(hue(replyAgent())) }}>
            <i class="agents-dot" aria-hidden="true" />
            <select
              class="agents-reply-select"
              aria-label={S.agents.pane.replyAgent}
              value={replyAgent()}
              onChange={(e) => setReplyAgent(e.currentTarget.value)}
            >
              <option value={props.task.agent.id} selected={replyAgent() === props.task.agent.id}>
                {S.agents.pane.replyTo(who().letter)}
              </option>
              <For each={followAgents().filter((a) => a.id !== props.task.agent.id)}>
                {(a) => (
                  <option value={a.id} selected={replyAgent() === a.id}>
                    {S.agents.pane.replyTo(a.name)}
                  </option>
                )}
              </For>
            </select>
          </span>
        </Show>
        <span class="agents-chip square sm wr">{S.agents.pane.writeCopy}</span>
        <Show when={props.ask}>
          <button type="button" class="ghost agents-ask" title={S.agents.askAbout.buttonTitle} onClick={() => props.ask?.()}>
            {S.agents.askAbout.button}
          </button>
        </Show>
        <span class="spacer" />
        <Show when={props.stop}>
          {(stop) => (
            <button type="button" class="agents-stop-all" data-act="plan-stop" onClick={() => stop().run()}>
              {stop().label}
            </button>
          )}
        </Show>
        <button type="button" class="primary agents-send" disabled={busy() || !d().prompt().trim()} onClick={() => void submit()}>
          {S.agents.send}
          <kbd class="agents-kbd">{keyLabel("⌘↩")}</kbd>
        </button>
      </div>
    </div>
  );
}
