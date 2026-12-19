import { createEffect, useContext } from "solid-js";
import { AppContext, ShellContext } from "./context.ts";
import { Inspector } from "../panes/inspector.tsx";
import { ReviewPanel, type ReviewPaneActions } from "../panes/review.tsx";
import type { ArgEdits } from "../model/rewrite.ts";

/** コマンド編集フォームが初期化層（app/assemble.ts）へ委譲する操作インターフェース。 */
export interface InspectorParts {
  /** フォーム入力値の変更を対象行のコマンドへ反映する。 */
  edit(edits: ArgEdits): void;
  close(): void;
}

/** 右ペインのコマンド編集フォームセクション（開閉状態とフォーム内容は store.inspector を購読する）。 */
export function InspectorSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.inspector;
  const inspector = app.store.inspector;
  return (
    <section class="pane inspector" hidden={!inspector.open()}>
      <Inspector body={inspector.body} edit={(edits) => parts.edit(edits)} close={() => parts.close()} />
    </section>
  );
}

/** 右ペインのレビューコメント欄が初期化層へ委譲する操作群とキャンセル時の同期描画フック。 */
export interface ReviewParts {
  src: ReviewPaneActions;
  cancel(): void;
}

/**
 * 右ペインのレビューコメントセクション（カーソル行のスレッド一覧と新規コメント入力欄を表示し、どちらも無い行では非表示にする）。
 * 新規入力開始時やガターマーカー押下時（reviews.reveal）は描画後に可視範囲へスクロールし、入力欄へフォーカスを移す。
 */
export function ReviewSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.reviews;
  const reviews = app.store.reviews;
  let pane: HTMLElement | undefined;
  createEffect(
    () => reviews.reveal(),
    (r) => {
      if (!r || !pane) return;
      pane.scrollIntoView({ block: "nearest" });
      if (r.focus) pane.querySelector<HTMLTextAreaElement>(".review-new textarea")?.focus();
    },
    { defer: true },
  );
  return (
    <section class="pane review-pane" hidden={!reviews.shown()} ref={(el) => (pane = el)}>
      <ReviewPanel threads={reviews.threads} composing={reviews.composing} src={parts.src} posted={() => reviews.posted()} cancel={() => parts.cancel()} />
    </section>
  );
}
