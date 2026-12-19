import type { FeedbackImportResult, FileInfo, ReviewList, ReviewThread } from "../protocol.ts";
import { createEffect, createMemo, createSignal, flush, For, Show, untrack, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Check } from "./agent-settings-parts.tsx";
import { errorText } from "./errors.ts";
import { locateReview, type ReviewPlace } from "./model/reviews.ts";
import { Comment, Composer, reviewVia, type ReviewActions } from "./panes/review.tsx";
import { when } from "./panes/history.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** レビューコメントビューが Studio 本体から受け取る依存インターフェース。 */
export interface ReviewsSource extends ReviewActions {
  /** 現在のコメント一覧を返す（未読み込み時は null）。 */
  list(): ReviewList | null;
  /** 指定ファイルの現在テキスト（開いているファイルは編集中の内容）を返す。読み込めない場合は null。 */
  text(file: string): Promise<string | null>;
  files(): readonly FileInfo[];
  open(file: string, line: number): void;
  /** コメント投稿者名を設定する（空文字の場合は git の user.name に戻す）。 */
  setAuthor(name: string): Promise<void>;
  /** プレイテスト版のフィードバックファイルをコメントとしてインポートする。 */
  importFeedback(files: { name: string; data: unknown }[]): Promise<FeedbackImportResult>;
  notify(text: string): void;
  /** コメントに添付されたスクリーンショットの URL を返す（path は reviews/ からの相対パス）。 */
  shotUrl(path: string): string;
  /** AI 連携インターフェースを返す。AI 無効時は null となり、「AI で修正」ボタンと右サイドパネルを非表示にする。 */
  ai(): ReviewsAi | null;
}

/** レビューコメント画面から利用する AI 連携インターフェース。 */
export interface ReviewsAi {
  /** 指定コメントをコンテキストに添えて AI 入力欄を開く（送信はユーザーが行う）。 */
  fix(ids: readonly string[]): void;
  /** 指定コメントを対象とする進行中タスクの状態（スレッド ID、経過時間テキスト、エージェント色相）を返す。なければ null。 */
  askOf(id: string): { thread: string; text: string; hue: number } | null;
  /** 指定スレッドの AI タスク画面を開く。 */
  openAsk(thread: string): void;
  /** 画面右側の AI サイドパネルの開閉状態（上部バーのボタンに連動）と描画要素。 */
  sideOpen: Accessor<boolean>;
  side(): JSX.Element;
}

/** フィードバックファイル選択ダイアログを開いてインポートし、結果を通知する。 */
async function pickFeedback(src: ReviewsSource): Promise<void> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.multiple = true;
  const files = await new Promise<File[]>((resolve) => {
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
  if (files.length === 0) return;
  let imported = 0;
  const skipped: FeedbackImportResult["skipped"] = [];
  for (const file of files) {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      skipped.push({ name: file.name, reason: "format" });
      continue;
    }
    try {
      const r = await src.importFeedback([{ name: file.name, data }]);
      imported += r.imported;
      skipped.push(...r.skipped);
    } catch (e) {
      src.notify(S.reviews.failed(errorText(e)));
      return;
    }
  }
  const reasons = [...new Set(skipped.map((s) => s.reason))].map((r) => S.reviews.feedbackSkipped[r]!);
  src.notify(skipped.length === 0 ? S.reviews.feedbackImported(imported) : S.reviews.feedbackImportedSome(imported, skipped.length, reasons.join(S.listSep)));
}

export interface ReviewsView {
  view: BuiltinView;
  /** コメント一覧の更新を通知し、表示中であれば再描画する。 */
  refresh(): void;
}

type Filter = "open" | "resolved" | "all";
const FILTERS: Filter[] = ["open", "resolved", "all"];

/** 1 件のコメントカード表示データ（スレッド情報と現在ファイル内での解決位置。読み込み失敗時は lines が null）。 */
interface ReviewCardData {
  t: ReviewThread;
  place: ReviewPlace | null;
  lines: string[] | null;
}

/** 一覧ペインの描画データ（未描画時は null、0 件時は空状態メッセージ、該当あり時はファイル別カード群）。 */
type ReviewsBody = null | { empty: string } | { groups: { file: string; cards: ReviewCardData[] }[] };

const matches = (f: Filter, t: ReviewThread) => f === "all" || (f === "open") === !t.resolved;

/**
 * Studio 標準の「コメント」タブを構築する。シナリオ行に紐づくレビューコメント（reviews/）をファイル別に表示し、
 * 返信・解決・削除および該当行へのジャンプを提供する。上部タブには未解決件数バッジを表示する。
 */
export function reviewsView(src: ReviewsSource): ReviewsView {
  /** 一覧の更新カウンタ。refresh() でインクリメントし、画面の再評価をトリガーする。 */
  const [rev, setRev] = createSignal(0);
  const screen: Screen = { component: (p) => <ReviewsScreen screen={p} src={src} rev={rev()} />, class: ["reviews-view"] };
  const view: BuiltinView = {
    id: "reviews",
    title: S.reviews.title,
    screen,
  };
  return {
    view,
    refresh: () => {
      setRev((n) => n + 1);
    },
  };
}

/**
 * レビューコメント画面のルートコンポーネント（コンテナは section.view-surface.reviews-view）。
 * 表示中のみ src.list()・フィルタ・rev に応じて各ファイル本文を読み込みカード一覧を構築する。非表示中は直前の状態を保持する。
 */
export function ReviewsScreen(props: { screen: ScreenProps; src: ReviewsSource; rev: number }) {
  const [visible, setVisible] = createSignal(false);
  const [filter, setFilter] = createSignal<Filter>("open");
  /** 「更新」ボタン押下カウンタ。スレッド一覧はそのままに対象ファイルの内容を再読み込みする。 */
  const [reload, setReload] = createSignal(0);
  /** 一括操作用に選択中の未解決コメント ID 集合と、返信欄を開いているコメント ID 集合。 */
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [replying, setReplying] = createSignal<ReadonlySet<string>>(new Set());
  const flip = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  let author!: HTMLInputElement;
  let bodyEl!: HTMLElement;
  /**
   * 表示中に評価されるスレッド一覧スナップショット（表示開始時、rev 更新時、手動更新時に再取得する）。
   * 非表示中は直前の値を維持する（初回表示前は null）。
   */
  const listed = createMemo<{ list: ReviewList | null; rev: number; reload: number } | null>((prev) => {
    if (!visible()) return prev ?? null;
    return { list: props.src.list(), rev: props.rev, reload: reload() };
  });
  const threads = createMemo(() => {
    const l = listed();
    return l ? (l.list?.threads ?? []) : null;
  });
  /** フィルタ適用後の表示対象（0 件なら空メッセージ、1 件以上ならファイル別スレッドマップ）。 */
  const wanted = createMemo((): { empty: string } | { files: string[]; byFile: Map<string, ReviewThread[]> } | null => {
    const l = listed();
    if (l === null) return null;
    const all = l.list?.threads ?? [];
    const f = filter();
    const shown = all.filter((t) => matches(f, t));
    if (shown.length === 0) return { empty: all.length === 0 ? S.reviews.empty : S.reviews.noHits };
    // ファイル順はシナリオ一覧の並びに合わせ、同一ファイル内は現在の行番号順に並べる
    const order = props.src.files().map((x) => x.file);
    const byFile = new Map<string, ReviewThread[]>();
    for (const t of shown) byFile.set(t.file, [...(byFile.get(t.file) ?? []), t]);
    const files = [...byFile.keys()].sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9) || a.localeCompare(b));
    return { files, byFile };
  });
  /** ファイル本文を読み込んで位置解決したカード群と、生成元の wanted 参照。 */
  const [cards, setCards] = createSignal<{ from: unknown; groups: { file: string; cards: ReviewCardData[] }[] } | null>(null);
  // 表示対象が変わったら各ファイルを非同期で読み込み、完了時点で対象が変わっていなければ反映する（読み込み中は直前の表示を維持）
  createEffect(
    () => wanted(),
    (w) => {
      if (!w || !("files" in w)) return;
      void Promise.all(w.files.map((x) => props.src.text(x))).then((texts) => {
        if (untrack(wanted) !== w) return;
        const groups = w.files.map((file, i) => {
          const lines = texts[i]?.split("\n") ?? null;
          const placed = w.byFile.get(file)!.map((t) => ({ t, place: lines ? locateReview(t, lines) : null }));
          placed.sort((a, b) => (a.place?.line ?? a.t.line) - (b.place?.line ?? b.t.line));
          return { file, cards: placed.map(({ t, place }) => ({ t, place, lines })) };
        });
        // 再描画で入力途中の返信が消えないよう、既存スレッドの textarea 値を退避する
        const drafts = new Map<string, string>();
        for (const a of bodyEl.querySelectorAll<HTMLElement>(".review-thread")) {
          const v = a.querySelector<HTMLTextAreaElement>("textarea")?.value;
          if (v) drafts.set(a.dataset.review!, v);
        }
        setCards({ from: w, groups });
        // カード DOM の更新をフラッシュしてから退避していた返信下書きを復元する
        flush();
        for (const [id, v] of drafts) {
          const area = bodyEl.querySelector<HTMLTextAreaElement>(`.review-thread[data-review="${CSS.escape(id)}"] textarea`);
          if (area) {
            area.value = v;
            area.dispatchEvent(new Event("input"));
          }
        }
      });
    },
  );
  /** 一覧本文の表示状態（ファイル読み込み完了までは直前の表示を維持する）。 */
  const body = createMemo<ReviewsBody>((prev) => {
    const w = wanted();
    if (w === null) return prev ?? null;
    if ("empty" in w) return w;
    const c = cards();
    return c && c.from === w ? { groups: c.groups } : (prev ?? null);
  });
  // 投稿者名入力欄がフォーカス中でなければ、一覧データの投稿者名を反映する
  createEffect(
    () => listed(),
    (l) => {
      if (l && document.activeElement !== author) author.value = l.list?.author ?? "";
    },
  );
  props.screen.handle({
    show: () => {
      setVisible(true);
    },
    hide: () => {
      setVisible(false);
    },
    refresh: () => {
      setReload((n) => n + 1);
    },
  });
  /** 現在のフィルタで表示中の未解決コメント ID 一覧と、そのうち選択されている ID 一覧。 */
  const shownOpen = createMemo(() => (threads() ?? []).filter((t) => !t.resolved && matches(filter(), t)).map((t) => t.id));
  const picked = createMemo(() => shownOpen().filter((id) => selected().has(id)));
  const sel: ReviewsSelection = {
    has: (id) => selected().has(id),
    set: (id, on) => setSelected(flip(selected(), id, on)),
    replying: (id) => replying().has(id),
    setReplying: (id, on) => {
      setReplying(flip(replying(), id, on));
      if (!on) return;
      // 返信欄が描画された直後のフレームで textarea にフォーカスを移す
      requestAnimationFrame(() => bodyEl.querySelector<HTMLTextAreaElement>(`.review-thread[data-review="${CSS.escape(id)}"] .reviews-reply textarea`)?.focus());
    },
  };
  /** 選択中の未解決コメントを一括で解決済みにする。 */
  const resolvePicked = async () => {
    const ids = picked();
    let done = 0;
    for (const id of ids) if (await props.src.act({ kind: "resolve", id, resolved: true })) done++;
    setSelected(new Set<string>());
    if (done > 0) props.src.notify(S.reviews.list.resolvedAll(done));
  };
  /** このビューが表示中かつ上部バーで AI サイドパネルが開かれているか。 */
  const aiSide = createMemo(() => visible() && !!props.src.ai()?.sideOpen());
  return (
    <div class={["reviews-layout", { "has-ai": aiSide() }]}>
      <div class="reviews-main">
        <ReviewsPage
          filter={filter()}
          threads={threads()}
          body={body()}
          src={props.src}
          sel={sel}
          picked={picked()}
          openCount={shownOpen().length}
          selectAll={(on) => setSelected(on ? new Set(shownOpen()) : new Set<string>())}
          fixPicked={() => props.src.ai()?.fix(picked())}
          resolvePicked={() => void resolvePicked()}
          authorRef={(input) => (author = input)}
          bodyRef={(b) => (bodyEl = b)}
          pickFilter={(f) => setFilter(f)}
          setAuthor={(name) => void props.src.setAuthor(name)}
          importFeedback={() => void pickFeedback(props.src)}
        />
      </div>
      {/* 右側の AI サイドパネル。この画面が表示中かつサイドパネルが開いている間のみマウントする */}
      <Show when={aiSide()}>{props.src.ai()!.side()}</Show>
    </div>
  );
}

/** コメントの選択状態と返信欄の開閉状態を保持するインターフェース（一覧再描画をまたいで維持される）。 */
export interface ReviewsSelection {
  has(id: string): boolean;
  set(id: string, on: boolean): void;
  replying(id: string): boolean;
  setReplying(id: string, on: boolean): void;
}

/** コメント画面のプレゼンテーション層（ヘッダーバー、一括操作バー、ファイル別コメント一覧）。 */
export function ReviewsPage(props: {
  filter: Filter;
  /** 全スレッド一覧（初回読み込み前は null となり、フィルタボタンも非表示にする）。 */
  threads: readonly ReviewThread[] | null;
  body: ReviewsBody;
  src: ReviewsSource;
  sel: ReviewsSelection;
  /** 現在表示中の未解決コメントのうち選択されている ID 一覧。 */
  picked: readonly string[];
  /** 現在表示中の未解決コメント件数。 */
  openCount: number;
  selectAll(on: boolean): void;
  fixPicked(): void;
  resolvePicked(): void;
  authorRef(el: HTMLInputElement): void;
  bodyRef(el: HTMLElement): void;
  pickFilter(f: Filter): void;
  setAuthor(name: string): void;
  importFeedback(): void;
}) {
  const t = S.reviews.list;
  return (
    <>
      {/* 画面内のフィルタ切替は他ビューと同様にヘッダー行の右側へ配置する */}
      <div class="reviews-bar">
        <h2 class="page-title">{S.reviews.title}</h2>
        <div class="segmented" role="group" aria-label={S.reviews.title}>
          <Show when={props.threads}>
            <For each={FILTERS}>
              {(f) => (
                <button type="button" class="seg" aria-pressed={f === props.filter ? "true" : "false"} data-filter={f} onClick={() => props.pickFilter(f)}>
                  {S.reviews.filters[f]!}
                </button>
              )}
            </For>
          </Show>
        </div>
        <Show when={props.threads}>{(threads) => <span class="reviews-total">{t.count(threads().filter((x) => matches(props.filter, x)).length)}</span>}</Show>
        <span class="spacer" />
        <label class="reviews-author-field">
          <span>{S.reviews.author}</span>
          <input
            type="text"
            class="reviews-author"
            placeholder={S.reviews.authorPlaceholder}
            aria-label={S.reviews.author}
            ref={(el) => props.authorRef(el)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.isComposing) e.currentTarget.blur();
            }}
            onChange={(e) => props.setAuthor(e.currentTarget.value.trim())}
          />
        </label>
        <button type="button" class="reviews-import" title={S.reviews.feedbackImportTitle} onClick={() => props.importFeedback()}>
          {S.reviews.feedbackImport}
        </button>
      </div>
      <div class="reviews-scroll">
        <div class="reviews-body" ref={(el) => props.bodyRef(el)}>
          {/* 選択中コメントの一括操作バー（未解決コメント表示中のみ） */}
          <Show when={props.openCount > 0}>
            <div class={["reviews-selbar", { on: props.picked.length > 0 }]} role="group" aria-label={t.selected(props.picked.length)}>
              <Show when={props.picked.length > 0}>
                <b class="reviews-selbar-count">{t.selected(props.picked.length)}</b>
                <Show when={props.src.ai()}>
                  <button type="button" class="primary reviews-fix-picked" onClick={() => props.fixPicked()}>
                    <Icon name="spark" />
                    {S.reviews.fix}
                  </button>
                </Show>
                <button type="button" class="reviews-resolve-picked" onClick={() => props.resolvePicked()}>
                  {S.reviews.resolve}
                </button>
              </Show>
              <span class="spacer" />
              <button type="button" class="ghost reviews-select-all" onClick={() => props.selectAll(props.picked.length < props.openCount)}>
                {props.picked.length < props.openCount ? t.selectAllOpen : t.clearSelection}
              </button>
            </div>
          </Show>
          {(() => {
            const b = props.body;
            if (b === null) return null;
            if ("empty" in b) return <p class="reviews-empty">{b.empty}</p>;
            return b.groups.map((g) => (
              <section class="reviews-file">
                <h3 class="reviews-file-name">
                  <span class="mono">{`${g.file}.lim`}</span>
                  <span class="reviews-file-count">{t.count(g.cards.length)}</span>
                </h3>
                <div class="reviews-table">
                  {g.cards.map((c) => (
                    <ReviewRow card={c} src={props.src} sel={props.sel} />
                  ))}
                </div>
              </section>
            ));
          })()}
        </div>
      </div>
    </>
  );
}

/**
 * スレッド 1 件分のカード行。選択チェックボックス、スクリーンショット、対象行プレビュー、投稿情報、返信一覧、操作ボタンを表示する。
 * AI 有効時は「AI で修正」（実行中は進行状況とタスク遷移ボタン）を表示する。個別コメントの編集・削除・再現操作は panes/review.tsx 側で扱う。
 */
function ReviewRow(props: { card: ReviewCardData; src: ReviewsSource; sel: ReviewsSelection }) {
  const t = S.reviews.list;
  const th = () => props.card.t;
  const line = () => props.card.place?.line ?? th().line;
  const to = () => props.card.place?.to ?? th().end?.line ?? line();
  const open = () => props.src.open(th().file, line());
  const image = () => th().comments.find((c) => c.image)?.image;
  const [large, setLarge] = createSignal(false);
  const ask = createMemo(() => (th().resolved ? null : (props.src.ai()?.askOf(th().id) ?? null)));
  const status = () => {
    const c = props.card;
    return !c.lines ? null : !c.place ? <span class="review-status is-lost">{S.reviews.lost}</span> : !c.place.exact ? <span class="review-status">{S.reviews.edited}</span> : null;
  };
  const quote = () => {
    const c = props.card;
    return c.place && c.lines ? c.lines[c.place.line - 1]!.trim() : c.t.text;
  };
  /** 先頭コメントのヘッダー行左側に表示する行ジャンプボタンと現在行テキストのプレビュー。 */
  const lead = (
    <>
      <button type="button" class="ghost review-where mono" title={S.reviews.where(`${th().file}.lim`, line())} onClick={open}>
        {to() > line() ? t.lineRange(line(), to()) : t.lineAt(line())}
      </button>
      {status()}
      <span class="reviews-quote" title={quote()}>
        {quote()}
      </span>
    </>
  );
  return (
    <article class={["review-thread reviews-row", { "is-resolved": th().resolved, on: props.sel.has(th().id) }]} data-review={th().id}>
      <span class="reviews-check">
        <Show when={!th().resolved}>
          <Check on={props.sel.has(th().id)} label={t.select} change={(on) => props.sel.set(th().id, on)} />
        </Show>
      </span>
      <span class="reviews-shot">
        <Show when={image()}>
          {(src) => (
            <button type="button" class="reviews-shot-button" title={S.reviews.shotTitle} aria-label={t.shotOf(line())} aria-expanded={large() ? "true" : "false"} onClick={() => setLarge((on) => !on)}>
              <img src={props.src.shotUrl(src())} alt={t.shotOf(line())} loading="lazy" decoding="async" />
            </button>
          )}
        </Show>
      </span>
      <div class="reviews-content">
        <For each={th().comments}>{(c, i) => <Comment thread={th()} comment={c} src={props.src} lead={i() === 0 ? lead : undefined} via={i() === 0 ? reviewVia(th()) : undefined} noImage={i() === 0} />}</For>
        <Show when={large() ? image() : undefined}>{(src) => <img class="review-shot is-large" src={props.src.shotUrl(src())} alt={t.shotOf(line())} title={S.reviews.shotTitle} onClick={() => setLarge(false)} />}</Show>
        <Show when={th().resolved && th().resolvedAt}>{(at) => <p class="review-resolved">{S.reviews.resolvedBy(th().resolvedBy ?? "", when(at()))}</p>}</Show>
        <div class="reviews-acts">
          <Show when={ask()}>
            {(a) => (
              <>
                <span class="agents-chip sm agent reviews-asking" style={{ "--agent-hue": String(a().hue) }}>
                  <i class="agents-dot" aria-hidden="true" />
                  {`${t.asking}　${a().text}`}
                </span>
                <button type="button" class="ghost reviews-open-ask" onClick={() => props.src.ai()?.openAsk(a().thread)}>
                  {t.openAsk}
                </button>
              </>
            )}
          </Show>
          <Show when={!ask() && !th().resolved && props.src.ai()}>
            <button type="button" class="ghost reviews-fix" onClick={() => props.src.ai()?.fix([th().id])}>
              {S.reviews.fix}
            </button>
          </Show>
          <Show when={!th().resolved}>
            <button type="button" class="ghost reviews-reply-toggle" aria-expanded={props.sel.replying(th().id) ? "true" : "false"} onClick={() => props.sel.setReplying(th().id, !props.sel.replying(th().id))}>
              {S.reviews.reply}
            </button>
          </Show>
          <Show when={!ask()}>
            <button type="button" class="ghost review-resolve" onClick={() => void props.src.act({ kind: "resolve", id: th().id, resolved: !th().resolved })}>
              {th().resolved ? S.reviews.reopen : S.reviews.resolve}
            </button>
          </Show>
          <button type="button" class="ghost reviews-open-script" onClick={open}>
            {t.openScript}
          </button>
        </div>
        <Show when={!th().resolved && props.sel.replying(th().id)}>
          <div class="reviews-reply">
            <Composer
              placeholder={S.reviews.replyPlaceholder}
              submit={S.reviews.reply}
              onSubmit={async (text) => {
                const ok = await props.src.act({ kind: "reply", id: th().id, body: text });
                if (ok) props.sel.setReplying(th().id, false);
                return ok;
              }}
              onCancel={() => props.sel.setReplying(th().id, false)}
            />
          </div>
        </Show>
      </div>
    </article>
  );
}
