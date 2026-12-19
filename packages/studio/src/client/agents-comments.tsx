import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ReviewThread } from "../protocol.ts";
import { Check } from "./agent-settings-parts.tsx";
import type { AgentsSession } from "./agents-session.tsx";
import { reviewNumbers } from "./model/review-marks.ts";
import { locateReview } from "./model/reviews.ts";
import { S } from "./strings.ts";

/**
 * レビューコメント起点の AI 依頼パネル。新規依頼の入力欄上部に選択中のコメントスレッド一覧を表示する。
 * チェックを外したコメントは送信対象から除外され、下部に「スクリーンショットを添付」と「反映時にコメントを解決」のオプションを配置する。
 * 右サイドバーの AI ペインと「AI」タブで同一コンポーネントを共用する。
 * テストプレイ画面から投稿されたコメントには投稿元バッジ（「テストプレイで追加」）を表示する。
 */
export function CommentAskPanel(props: { ses: AgentsSession }) {
  const ses = props.ses;
  const t = S.reviews.ask;
  /** 各コメントスレッドの現在の追従行番号マップ（シナリオ読み込み完了までは記録時の行番号にフォールバック）。 */
  const [lines, setLines] = createSignal<ReadonlyMap<string, number>>(new Map());
  const list = createMemo(() => ses.askedReviews());
  // 対象コメント一覧が変化したら最新のシナリオ本文から現在行番号を再解決する
  createEffect(
    () => list(),
    (threads) => {
      void Promise.all([...new Set(threads.map((x) => x.file))].map(async (f) => [f, await ses.src.scriptLines(f)] as const)).then((loaded) => {
        const text = new Map(loaded);
        const next = new Map<string, number>();
        for (const th of threads) {
          const at = locateReview(th, text.get(th.file) ?? []);
          if (at) next.set(th.id, at.line);
        }
        setLines(next);
      });
    },
  );
  const lineOf = (th: ReviewThread) => lines().get(th.id) ?? th.line;
  /** エディタ上の表示と一致させたコメント通し番号マップ（ファイルごとに未解決コメントを行番号順で採番）。 */
  const numbers = createMemo(() => reviewNumbers(ses.src.reviews(), (th) => lines().get(th.id) ?? null));
  const on = (id: string) => !ses.commentAsk()?.off.has(id);
  const shots = createMemo(() => ses.pickedReviews().filter((x) => x.comments.some((c) => c.image)).length);
  return (
    <section class="agents-comments" aria-label={t.title}>
      <div class="agents-comments-head">
        <b class="agents-comments-title">{t.title}</b>
        <span class="spacer" />
        <span class="agents-note">{t.open(list().length)}</span>
      </div>
      <ul class="agents-comments-list">
        <For each={list()} keyed={(x) => x.id}>
          {(th) => {
            const image = () => th().comments.find((c) => c.image)?.image;
            const element = () => {
              const e = th().stage?.element;
              if (!e) return "";
              const kind = S.agents.pointAt.kinds[e.kind] ?? e.kind;
              return e.name ? S.agents.pointAt.named(kind, e.name) : kind;
            };
            return (
              <li class={["agents-comment", { off: !on(th().id) }]} data-review={th().id}>
                <Check on={on(th().id)} label={t.pick(lineOf(th()))} change={(v) => ses.toggleAsked(th().id, v)} />
                <span class="line-thumb lg" aria-hidden="true">
                  <Show when={image()}>{(src) => <img class="line-thumb-shot" alt="" loading="lazy" decoding="async" src={ses.src.reviewShotUrl(src())} />}</Show>
                </span>
                <div class="agents-comment-body">
                  <span class="agents-comment-where">
                    <span class="review-no">{String(numbers().get(th().id) ?? "")}</span>
                    <button type="button" class="ghost mono agents-comment-line" onClick={() => ses.src.open(th().file, lineOf(th()))}>
                      {t.where(`${th().file}.lim`, lineOf(th()))}
                    </button>
                    <span class="agents-note">{element()}</span>
                    <Show when={th().stage?.sourceAt && (th().stage!.sourceAt!.file !== th().file || th().stage!.sourceAt!.line !== lineOf(th())) ? th().stage!.sourceAt! : null}>
                      {(orig) => (
                        <button type="button" class="ghost mono agents-comment-line" onClick={() => ses.src.open(orig().file, orig().line)}>
                          {S.reviews.stage.openOrigin(orig().file, orig().line, orig().file === th().file)}
                        </button>
                      )}
                    </Show>
                    <Show when={th().via === "test-play"}>
                      <span class="agents-note agents-comment-via">{S.reviews.testPlay.added}</span>
                    </Show>
                  </span>
                  <span class="agents-comment-text">{th().comments[0]?.body ?? ""}</span>
                </div>
              </li>
            );
          }}
        </For>
      </ul>
      <div class="agents-comments-opts">
        <span class="agents-comments-opt">
          <Check on={ses.commentAsk()?.shots ?? false} label={t.attachShots} disabled={shots() === 0} change={(v) => ses.setAskOption({ shots: v })} />
          <span>{t.attachShots}</span>
        </span>
        <span class="spacer" />
        <span class="agents-comments-opt">
          <Check on={ses.commentAsk()?.resolve ?? false} label={t.resolveAfter} change={(v) => ses.setAskOption({ resolve: v })} />
          <span>{t.resolveAfter}</span>
        </span>
      </div>
    </section>
  );
}
