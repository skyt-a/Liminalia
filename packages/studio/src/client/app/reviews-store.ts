import { createMemo, type Accessor } from "solid-js";
import type { ReviewList, ReviewStageMark, ReviewThread, ShotRequest } from "../../protocol.ts";
import type { Composing } from "../panes/review.tsx";
import { cell } from "./cell.ts";

/**
 * レビューコメントの状態 slice（全スレッド一覧、カーソル行のスレッド表示、新規コメント入力欄、およびプレビュー上のピン留めコメント）。
 * - 一覧（GET /reviews）はプレーンな値で保持し、reviews-actions.ts の act 経由で更新・再取得する。
 * - アクティブエディタのカーソル行と該当スレッド ID 群は reviews-actions.ts が CodeMirror から算出して place で格納する。
 * - 新規入力欄は compose で予約して次の place で表示し、対象行範囲からカーソルが外れると自動で閉じる（入力途中のテキストが消えないよう表示中は同一オブジェクト参照を維持する）。
 */
/** プレビュー画面上のクリックで作成されるピン留めコメントの下書き情報（対象ファイル・行・画面座標・対象 DOM 要素）。 */
export interface StageMarkDraft {
  file: string;
  line: number;
  /** コメント対象行のシナリオ本文テキスト。 */
  text: string;
  stage: ReviewStageMark;
  /** クリック時点のプレビュー描画スナップショット（プレビューはアニメーション等で変化し続けるため、スクリーンショット撮影用に押下時点の状態を保持する。永続化はしない）。 */
  shot: Pick<ShotRequest, "show" | "cast"> | null;
}

/**
 * プレビュー上へのコメント追加モードの状態 slice。
 * on の間はプレビュー前面のオーバーレイでクリック位置を受け取り、draft が作成されるとプレビュー直下にコメント入力カードを表示する。
 */
export interface StageMarkSlice {
  on: Accessor<boolean>;
  setOn(on: boolean): void;
  draft: Accessor<StageMarkDraft | null>;
  setDraft(draft: StageMarkDraft | null): void;
}

export interface ReviewsSlice {
  /** プロジェクト全体のコメントスレッド一覧（未取得時は null）。 */
  list: Accessor<ReviewList | null>;
  peekList(): ReviewList | null;
  setList(list: ReviewList): void;
  /** 右ペインに表示する現在行のスレッド配列と、新規コメント入力状態（非表示時は null）。 */
  threads: Accessor<readonly ReviewThread[]>;
  composing: Accessor<Composing | null>;
  /** 右ペインのコメントセクションを表示するか（既存スレッドまたは新規入力欄がある場合 true）。 */
  shown: Accessor<boolean>;
  /** 指定行（または end までの範囲）への新規コメント入力を予約する（直後の place 呼び出しで表示される）。 */
  compose(at: Composing): void;
  /** 現在のカーソル行と該当行に紐づくスレッド ID 配列を更新する（ファイル未オープン時は file・line とも null）。 */
  place(file: string | null, line: number | null, ids: readonly string[]): void;
  /** コメント投稿完了を通知し、次回の place 更新時に入力欄を閉じる。 */
  posted(): void;
  /** 新規コメント入力をキャンセルして即座に入力欄を閉じる。 */
  cancel(): void;
  /**
   * 右ペインのコメント欄を可視範囲へスクロールさせるトリガー（focus 指定時は入力欄へフォーカスも移す）。
   * 要求ごとに新オブジェクトを格納し、描画後に右ペイン側コンポーネントの effect が処理する。
   */
  reveal: Accessor<{ focus: boolean } | null>;
  askReveal(focus: boolean): void;
  /** プレビュー画面上でのコメントピン追加モード状態。 */
  mark: StageMarkSlice;
}

export function reviewsSlice(): ReviewsSlice {
  const [list, setList, peekList] = cell<ReviewList | null>(null);
  const [ids, setIds] = cell<readonly string[]>([]);
  const [composing, setComposing] = cell<Composing | null>(null);
  const [reveal, setReveal] = cell<{ focus: boolean } | null>(null);
  const [marking, setMarking] = cell(false);
  const [markDraft, setMarkDraft] = cell<StageMarkDraft | null>(null);
  /** 次回の place 呼び出しで表示するための新規コメント入力予約。 */
  let pending: Composing | null = null;
  let last: { file: string | null; line: number | null; ids: readonly string[] } = { file: null, line: null, ids: [] };
  const threads = createMemo(() => {
    const all = list()?.threads ?? [];
    return ids().flatMap((id) => all.find((t) => t.id === id) ?? []);
  });
  const shown = createMemo(() => threads().length > 0 || composing() !== null);
  const place = (file: string | null, line: number | null, at: readonly string[]) => {
    last = { file, line, ids: at };
    const c = pending;
    // カーソルが新規コメントの対象行（または範囲）から外れた場合は入力欄を閉じる
    if (c && (c.file !== file || line === null || line < c.line || line > (c.end?.line ?? c.line))) pending = null;
    setIds(at);
    setComposing(pending);
  };
  return {
    list,
    peekList,
    setList,
    threads,
    composing,
    shown,
    compose: (at) => {
      pending = at;
    },
    place,
    posted: () => {
      pending = null;
    },
    cancel: () => {
      pending = null;
      place(last.file, last.line, last.ids);
    },
    reveal,
    askReveal: (focus) => setReveal({ focus }),
    mark: {
      on: marking,
      setOn: (on) => {
        setMarking(on);
        if (!on) setMarkDraft(null);
      },
      draft: markDraft,
      setDraft: setMarkDraft,
    },
  };
}
