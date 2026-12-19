import { createMemo, createSignal, flush, For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { STUDIO_API, type ReviewAction, type ReviewComment, type ReviewThread } from "../../protocol.ts";
import { S } from "../strings.ts";
import { when } from "./history.tsx";
import { askConfirm } from "../confirm-dialog.tsx";
import { Icon } from "../ui/icon.tsx";

/**
 * 右ペインのレビューコメント欄（ReviewPanel）およびコメント一覧画面（reviews-view.tsx）と共有するカード群（ThreadCard / Composer）。
 *
 * ReviewPanel コンポーネントの props（値は Accessor）:
 * - threads: 現在のカーソル行に紐づくスレッド一覧（GET /reviews の結果とカーソル行から親が抽出）。
 *   内容が同一であれば入力途中の返信が消えないよう再描画を抑止する（内部の createMemo で比較）。
 * - composing: 新規コメント入力欄の対象行情報（閉じていれば null）。新しいオブジェクトが渡されるたびに入力欄を初期化して再生成する。
 * - src: コメント操作・再取得 API（ReviewActions）と新規スレッド作成関数（create）。
 * - posted(at): 投稿完了時に composing を閉じるコールバック。cancel(): 新規入力キャンセル時のコールバック。
 *
 * 外枠の <section class="pane review-pane"> と hidden 制御は呼び出し元（app/right.tsx の ReviewSection）が管理する。
 */

/** コメントペインとコメント一覧画面で共通利用する操作インターフェース。act はサーバー更新後に一覧を再取得し（失敗時は通知を出して false）、author は現在の投稿者名を返す。 */
export interface ReviewActions {
  act(action: ReviewAction): Promise<boolean>;
  author(): string;
}

/**
 * コメント入力フォーム（⌘Enter で送信、Escape でキャンセル）。送信成功時に入力欄をクリアする。initial は編集時の既存テキスト。
 * コメント一覧画面側で入力途中の返信テキストを DOM へ転記して input イベントを送出するため、値は Signal で管理せず textarea 要素から直接読み取る。
 */
export function Composer(props: { placeholder: string; submit: string; onSubmit(text: string): Promise<boolean>; onCancel?: () => void; initial?: string }) {
  let input: HTMLTextAreaElement | undefined;
  const [disabled, setDisabled] = createSignal(() => (props.initial ?? "").trim() === "");
  const run = async () => {
    if (!input) return;
    const text = input.value.trim();
    if (text === "") return;
    setDisabled(true);
    if (await props.onSubmit(text)) input.value = "";
    setDisabled(input.value.trim() === "");
  };
  return (
    <div class="review-compose">
      <textarea
        ref={(el) => {
          input = el;
          el.value = props.initial ?? "";
        }}
        class="review-input"
        rows={2}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        onInput={(e) => setDisabled(e.currentTarget.value.trim() === "")}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault();
            void run();
          } else if (e.key === "Escape" && props.onCancel) {
            e.preventDefault();
            props.onCancel();
          }
        }}
      />
      <div class="review-compose-row">
        <Show when={props.onCancel}>
          <button type="button" class="ghost" onClick={() => props.onCancel?.()}>
            {S.reviews.cancel}
          </button>
        </Show>
        <button type="button" class="primary" title={S.reviews.postTitle} disabled={disabled()} onClick={() => void run()}>
          {props.submit}
        </button>
      </div>
    </div>
  );
}

/**
 * レビュースレッドのカード（コメント一覧、返信フォーム、解決／再開トグル、自分のコメントの編集・削除）。
 * head はカード上部のヘッダー要素（ファイル位置など）、quote はその下に表示する対象行の引用要素。
 */
export function ThreadCard(props: { thread: ReviewThread; src: ReviewActions; head?: JSX.Element; quote?: JSX.Element }) {
  const t = () => props.thread;
  const hasHead = () => props.head !== undefined;
  const resolve = () => (
    <button type="button" class="ghost review-resolve" onClick={() => void props.src.act({ kind: "resolve", id: t().id, resolved: !t().resolved })}>
      {t().resolved ? S.reviews.reopen : S.reviews.resolve}
    </button>
  );
  return (
    <article class={["review-thread", { "is-resolved": t().resolved }]} data-review={t().id}>
      <Show when={hasHead()}>
        <header class="review-head">
          {props.head}
          <span class="spacer" />
          {resolve()}
        </header>
        {props.quote}
      </Show>
      <For each={t().comments}>{(c) => <Comment thread={t()} comment={c} src={props.src} />}</For>
      <Show when={t().resolved && t().resolvedAt}>{(at) => <p class="review-resolved">{S.reviews.resolvedBy(t().resolvedBy ?? "", when(at()))}</p>}</Show>
      <Show when={!t().resolved}>
        <Composer placeholder={S.reviews.replyPlaceholder} submit={S.reviews.reply} onSubmit={(text) => props.src.act({ kind: "reply", id: t().id, body: text })} />
      </Show>
      <Show when={!hasHead()}>
        <div class="review-foot">{resolve()}</div>
      </Show>
    </article>
  );
}

/**
 * コメントの投稿経路ラベル（「テストプレイで追加」「プレビューで追加」、エディタ行から追加された場合は undefined）を返す。
 * テストプレイ経由のコメントはゲーム画面オリジンからの postMessage で送られたものであるため、Studio 内プレビュー経由と区別して表示する。
 */
export function reviewVia(thread: Pick<ReviewThread, "via" | "stage">): string | undefined {
  return thread.via === "test-play" ? S.reviews.testPlay.added : thread.stage ? S.reviews.stage.added : undefined;
}

/**
 * 単一コメントの表示コンポーネント（投稿者名、日時、本文、編集・削除、テストプレイ時の再現情報とスクリーンショット）。
 * lead はスレッド先頭コメントのメタ行左端に差し込む要素、via は日時の後ろに添える投稿経路ラベル、noImage が true なら画像を省略する（一覧画面で左列に表示する場合）。
 */
export function Comment(props: { thread: ReviewThread; comment: ReviewComment; src: ReviewActions; lead?: JSX.Element; via?: string | undefined; noImage?: boolean }) {
  const c = () => props.comment;
  // 編集モード時は本文の位置に入力フォームを表示する（保存完了後にスレッド一覧ごと再描画される）
  const [editing, setEditing] = createSignal(false);
  const [large, setLarge] = createSignal(false);
  const [broken, setBroken] = createSignal(false);
  const [replaying, setReplaying] = createSignal(false);
  const [replay, setReplay] = createSignal<{ note: string; shot?: string } | null>(null);
  const reproduce = async () => {
    if (replaying()) return;
    setReplaying(true);
    setReplay(null);
    try {
      const response = await fetch(`${STUDIO_API}/reviews/replay`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: props.thread.id }) });
      const result = (await response.json()) as { ok?: boolean; steps?: number; error?: string; shot?: string };
      const note = response.ok ? result.ok ? S.reviews.replayDone(result.steps ?? 0) : S.reviews.replayStopped(result.steps ?? 0) : result.error ?? S.reviews.replayFailed;
      setReplay({ note, ...(result.shot ? { shot: result.shot } : {}) });
    } catch (error) {
      setReplay({ note: error instanceof Error ? error.message : S.reviews.replayFailed });
    } finally {
      setReplaying(false);
    }
  };
  let box: HTMLDivElement | undefined;
  const startEdit = () => {
    setEditing(true);
    // 編集フォームの DOM 描画を flush してから textarea にフォーカスを移す
    flush();
    box?.querySelector("textarea")?.focus();
  };
  return (
    <div ref={box} class="review-comment">
      <div class={["review-meta", { "has-lead": props.lead !== undefined }]}>
        <Show when={props.lead !== undefined}>
          {props.lead}
          <span class="spacer" />
        </Show>
        <b>{c().author || S.reviews.noAuthor}</b>
        <span class="review-time" title={c().edited ? S.reviews.editedAt(when(c().edited!)) : ""}>
          {c().edited ? `${when(c().time)} ${S.reviews.editedMark}` : when(c().time)}
        </span>
        <Show when={c().feedback}>
          {(feedback) => (
            <span class="review-via" title={S.reviews.feedbackTitle}>
              {S.reviews.feedbackVia(feedback().build ?? "")}
            </span>
          )}
        </Show>
        <Show when={props.via}>{(via) => <span class="review-via">{via()}</span>}</Show>
        <Show when={props.lead === undefined}>
          <span class="spacer" />
        </Show>
        <Show when={c().author === props.src.author()}>
          <button type="button" class="ghost icon-btn review-edit" title={S.reviews.edit} aria-label={S.reviews.edit} onClick={startEdit}>
            <Icon name="edit" />
          </button>
        </Show>
        <button
          type="button"
          class="ghost icon-btn review-del"
          title={S.reviews.remove}
          aria-label={S.reviews.remove}
          onClick={async () => {
            if (await askConfirm(S.reviews.removeConfirm)) void props.src.act({ kind: "delete", id: props.thread.id, comment: c().id });
          }}
        >
          <Icon name="close" />
        </button>
      </div>
      <Show when={editing()} fallback={<p class="review-body">{c().body}</p>}>
        <Composer placeholder={S.reviews.placeholder} submit={S.reviews.save} onSubmit={(body) => props.src.act({ kind: "edit", id: props.thread.id, comment: c().id, body })} onCancel={() => setEditing(false)} initial={c().body} />
      </Show>
      <Show when={c().feedback?.recording}>
        <button type="button" class="ghost" disabled={replaying()} onClick={() => void reproduce()}>{replaying() ? S.reviews.replaying : S.reviews.replay}</button>
        <a href={`${STUDIO_API}/reviews/recording?id=${encodeURIComponent(props.thread.id)}`} download={`${props.thread.id}.liminalia-playtest.json`}>
          {S.reviews.recording}
        </a>
      </Show>
      <Show when={replay()}>{(result) => (
        <div role="status">
          <p class="review-body">{result().note}</p>
          <Show when={result().shot}>{(s) => <img class="review-shot is-large" src={s()} alt={S.reviews.replayShot} />}</Show>
        </div>
      )}</Show>
      <Show when={props.noImage ? undefined : c().image}>
        {(image) => (
          // クリックで拡大表示と通常サイズを切り替える
          <img
            class={["review-shot", { "is-large": large() }]}
            src={`${STUDIO_API}/reviews/shot?path=${encodeURIComponent(image())}`}
            alt={S.reviews.shotAlt}
            title={S.reviews.shotTitle}
            loading="lazy"
            hidden={broken()}
            onClick={() => setLarge((on) => !on)}
            onError={() => setBroken(true)}
          />
        )}
      </Show>
    </div>
  );
}

export type Composing = { file: string; line: number; text: string; end?: { line: number; text: string } };

/** 右ペインのコメント欄用アクション型（既存スレッド操作に加えて新規スレッド作成 create を持つ）。 */
export type ReviewPaneActions = ReviewActions & { create(file: string, line: number, text: string, body: string, end?: { line: number; text: string }): Promise<boolean> };

/** 2 つのスレッド配列の内容が同一か比較する（同一なら再描画を抑止して入力途中の返信テキストを保護する）。 */
const sameThreads = (a: readonly ReviewThread[], b: readonly ReviewThread[]) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** 右ペインのコメント欄本体（見出し、スレッドカード一覧、新規コメント入力欄）。外枠の <section class="pane review-pane"> と hidden 制御は呼び出し元が管理する。 */
export function ReviewPanel(props: { threads: Accessor<readonly ReviewThread[]>; composing: Accessor<Composing | null>; src: ReviewPaneActions; posted(at: Composing): void; cancel(): void }) {
  // スレッド内容が同一なら前回の配列参照を維持し、カードの再生成と返信入力中のテキスト消失を防ぐ
  const threads = createMemo(() => props.threads(), { equals: sameThreads });
  return (
    <>
      <h5>{S.reviews.title}</h5>
      <div class="review-pane-body">
        <For each={threads()}>{(t) => <ThreadCard thread={t} src={props.src} />}</For>
        {/* 新規コメント入力欄は composing オブジェクトが切り替わるたびに keyed で再生成する */}
        <Show when={props.composing()} keyed>
          {(at) => (
            <div class="review-new">
              <span class="review-new-at">{at.end ? S.reviews.newAtRange(at.line, at.end.line) : S.reviews.newAt(at.line)}</span>
              <Composer
                placeholder={S.reviews.placeholder}
                submit={S.reviews.post}
                onSubmit={async (body) => {
                  const ok = await props.src.create(at.file, at.line, at.text, body, at.end);
                  if (ok) props.posted(at);
                  return ok;
                }}
                onCancel={() => props.cancel()}
              />
            </div>
          )}
        </Show>
      </div>
    </>
  );
}
