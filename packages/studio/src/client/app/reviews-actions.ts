import type { ReviewAction, ReviewThread } from "../../protocol.ts";
import { reviewsAt, type ReviewMark } from "../editor/reviews.tsx";
import { errorText } from "../errors.ts";
import { openReviews, placeReviews, type ReviewPlace } from "../model/reviews.ts";
import { S } from "../strings.ts";
import type { StudioStore } from "./store.ts";
import type { ReviewsTools, StudioTools } from "./tools.ts";

/** レビューコメントに関する状態更新アクション。 */
export type ReviewsAction =
  /** コメント一覧を再取得し、ガターマーカー・右ペイン・コメント一覧画面・未解決件数バッジを更新する（失敗時は通知バーに表示）。 */
  | { type: "reviews/load" }
  /** コメントの追加・返信・解決・削除を実行し、成功後に一覧を再取得する（成否の戻り値が必要な箇所では tools.reviews.act を直接呼ぶ）。 */
  | { type: "reviews/act"; action: ReviewAction }
  /**
   * 開いているファイル内の各コメントスレッドの対象行を再特定して行番号左にマーカーを表示する。
   * reanchor（保存直後）が true の場合、編集で移動・変更された近似一致行へスレッドのアンカー情報を更新して保存する。
   */
  | { type: "reviews/apply"; reanchor: boolean }
  /** 右ペインのコメント欄に現在のカーソル行（分割エディタ側にフォーカスがあれば分割側）のスレッドをセットする。 */
  | { type: "reviews/here" }
  /**
   * カーソル行（複数行選択時はその範囲）に対する新規コメント入力欄を開く（split 指定時は分割エディタ側の範囲を対象とする）。
   * 右ペインが閉じていれば同期描画で開いてからフォーカスする。
   */
  | { type: "reviews/compose"; split?: { from: number; to: number } }
  /** ガターのコメントマーカーが押された行のスレッドを右ペインで表示する（split は分割エディタ側）。右ペイン閉鎖時は同期描画で開く。 */
  | { type: "reviews/open-at"; line: number; split?: boolean }
  /** レビュアー表示名を保存する（空欄指定時は削除して OS ユーザー名へ戻す）。.liminalia/studio.json の reviewer を更新してコメント一覧を再取得する。 */
  | { type: "reviews/author"; name: string };

/** レビューコメント管理ツール群が参照する外部ツール型。 */
type Tools = Pick<StudioTools, "api" | "script" | "split" | "notify" | "layout" | "mobile" | "marks" | "screens" | "state">;

/** 指定ファイル内のコメントスレッド群を行範囲ごとのガターマーカーに集約し、各スレッドの現在行位置とともに返す。 */
function reviewMarksIn(threads: readonly ReviewThread[], file: string, lines: readonly string[]): { marks: ReviewMark[]; places: Map<string, ReviewPlace> } {
  const { places } = placeReviews(threads, file, lines);
  const groups = new Map<string, { line: number; to: number; threads: ReviewThread[] }>();
  for (const t of threads) {
    const p = places.get(t.id);
    if (!p) continue;
    const key = `${p.line}:${p.to}`;
    (groups.get(key) ?? groups.set(key, { line: p.line, to: p.to, threads: [] }).get(key)!).threads.push(t);
  }
  const marks = [...groups.values()].map((g) => ({ line: g.line, ...(g.to > g.line ? { to: g.to } : {}), ids: g.threads.map((t) => t.id), open: g.threads.filter((t) => !t.resolved).length }));
  return { marks, places };
}

/**
 * レビューコメント管理ツール群を構築する。スレッド一覧は store.reviews に保持し、再アンカー処理中セットと他ファイルの本文キャッシュをクロージャで持つ。
 * 右ペイン内のスクロール・フォーカス移動は描画後に store.reviews.reveal を購読するコンポーネントの effect が担う。
 */
export function reviewsTools(store: StudioStore, tools: Tools): ReviewsTools {
  const reviews = store.reviews;
  const here = store.file.here;
  const file = () => store.file.peekName();
  const editor = () => tools.script.editor!;
  /** 現在サーバーへアンカー位置更新を送信中のスレッド ID 集合（重複送信防止用）。 */
  const anchoring = new Set<string>();
  /** コメント一覧画面での行位置特定に使う他ファイルのテキストキャッシュ（ハッシュ一致中のみ再利用）。 */
  const texts = new Map<string, { hash: string; text: string }>();

  /** 右ペインが閉じていれば開き、モバイルで AI タブ表示中なら詳細タブへ切り替えて同期描画する。 */
  const showRight = () => {
    if (store.shell.peek().closed.includes("right")) tools.layout.togglePanel("right");
    // デスクトップの編集画面では AI が左ドックに分離されているため、コメント表示時も AI ドックは閉じない
    if (store.shell.peek().mobile && store.shell.peek().rightTab === "ai") tools.layout.setRightTab("detail");
  };

  async function load(): Promise<void> {
    try {
      reviews.setList(await tools.api.reviews());
    } catch (e) {
      tools.notify(S.reviews.loadFailed(errorText(e)));
      return;
    }
    apply(false);
  }

  async function setAuthor(name: string): Promise<void> {
    try {
      await tools.state.update((state) => {
        if (name) state.reviewer = name;
        else delete state.reviewer;
      });
    } catch (e) {
      tools.notify(S.reviews.failed(errorText(e)));
    }
    await load();
  }

  async function act(action: ReviewAction): Promise<boolean> {
    try {
      reviews.setList(await tools.api.review(action));
    } catch (e) {
      tools.notify(S.reviews.failed(errorText(e)));
      return false;
    }
    apply(false);
    return true;
  }

  async function fromTestPlay(action: Extract<ReviewAction, { kind: "create" }> & { testPlay: string }): Promise<"made" | "saved" | "failed"> {
    let list;
    try {
      list = await tools.api.reviewFromTestPlay(action);
    } catch {
      // テストプレイ側からの投稿失敗は呼び出し元へステータスで返し、Studio 側の通知バーには出さない
      return "failed";
    }
    if (!list) return "saved";
    reviews.setList(list);
    apply(false);
    return "made";
  }

  function apply(reanchor: boolean): void {
    const list = reviews.peekList();
    if (!list) return;
    const open = openReviews(list.threads);
    store.shell.write((s) => {
      s.reviews = { text: String(open), hidden: open === 0, title: S.reviews.openCount(open) };
    });
    const f = file();
    if (f) {
      const ed = editor();
      const lines = ed.text().split("\n");
      const { marks, places } = reviewMarksIn(list.threads, f, lines);
      ed.setReviewMarks(marks);
      tools.marks.lineChanged();
      if (reanchor && !ed.state.readOnly) {
        for (const [id, place] of places) {
          if (place.exact || anchoring.has(id)) continue;
          anchoring.add(id);
          const range = place.to > place.line && list.threads.find((t) => t.id === id)?.end ? { end: { line: place.to, text: lines[place.to - 1] ?? "" } } : {};
          void act({ kind: "anchor", id, line: place.line, text: lines[place.line - 1] ?? "", ...range }).finally(() => anchoring.delete(id));
        }
      }
    }
    applySplit();
    placeHere();
    // コメント一覧タブ画面が初期化済みであればそちらの表示も更新する
    tools.screens?.reviews.refresh();
  }

  /** 分割エディタで開いているファイルのコメントマーカーを現在のドキュメント内容に合わせて再配置する。 */
  function applySplit(): void {
    const list = reviews.peekList();
    const split = tools.split;
    const state = split?.state;
    if (!list || !split?.file || !state) return;
    split.setReviewMarks(reviewMarksIn(list.threads, split.file, state.doc.toString().split("\n")).marks);
  }

  /** カーソル行に紐づくスレッドを右ペインへ反映する（新規入力対象行からカーソルが外れた場合は入力欄を閉じる。描画は次の microtask）。 */
  function placeHere(): void {
    if (!tools.script.editor) return;
    const split = here.pane === "split" ? tools.split : null;
    const splitState = split?.state ?? null;
    const f = splitState ? split!.file : file();
    const state = splitState ?? editor().state;
    const line = splitState ? split!.cursorLine() : f ? editor().cursorLine() : null;
    reviews.place(f, line, line !== null ? reviewsAt(state, line) : []);
  }

  function compose(split?: { from: number; to: number }): void {
    if (split) {
      const pane = tools.split;
      const state = pane?.state;
      const f = pane?.file;
      if (!pane || !state || !f || store.shell.peek().surface !== "desk") return;
      const { from, to } = split;
      const doc = state.doc;
      if (pane.cursorLine() < from || pane.cursorLine() > to) pane.gotoLine(from, false);
      here.pane = "split";
      reviews.compose({ file: f, line: from, text: doc.line(from).text, ...(to > from ? { end: { line: to, text: doc.line(to).text } } : {}) });
      showRight();
      placeHere();
      reviews.askReveal(true);
      return;
    }
    const f = file();
    if (!f || store.shell.peek().surface !== "desk") return;
    const ed = editor();
    const doc = ed.state.doc;
    const sel = ed.state.selection.main;
    const line = ed.cursorLine();
    let from = line;
    let to = line;
    if (!sel.empty) {
      from = doc.lineAt(sel.from).number;
      // 選択範囲の終端が行頭ちょうどにある場合は、その末尾行を対象範囲に含めない
      const end = doc.lineAt(sel.to);
      to = Math.max(from, sel.to === end.from && end.number > from ? end.number - 1 : end.number);
    }
    reviews.compose({ file: f, line: from, text: doc.line(from).text, ...(to > from ? { end: { line: to, text: doc.line(to).text } } : {}) });
    showRight();
    // モバイル版ではコメント欄を含む右ペインを前面に切り替える
    tools.mobile?.show("right");
    placeHere();
    reviews.askReveal(true);
  }

  function openAt(line: number, split: boolean): void {
    if (split) {
      tools.split?.gotoLine(line, false);
      here.pane = "split";
      showRight();
    } else {
      editor().gotoLine(line, false);
      showRight();
      tools.mobile?.show("right");
    }
    placeHere();
    reviews.askReveal(false);
  }

  return {
    run: async (action) => {
      switch (action.type) {
        case "reviews/load":
          return load();
        case "reviews/act":
          await act(action.action);
          return;
        case "reviews/apply":
          return apply(action.reanchor);
        case "reviews/here":
          return placeHere();
        case "reviews/compose":
          return compose(action.split);
        case "reviews/open-at":
          return openAt(action.line, action.split === true);
        case "reviews/author":
          return setAuthor(action.name);
      }
    },
    act,
    fromTestPlay,
    applySplit,
    here: placeHere,
    texts,
    text: async (f) => {
      if (f === file()) return editor().text();
      const hash = store.project.peek()!.files.find((x) => x.file === f)?.hash;
      if (!hash) return null;
      const cached = texts.get(f);
      if (cached?.hash === hash) return cached.text;
      try {
        const t = await tools.api.file(f);
        texts.set(f, { hash: t.hash, text: t.text });
        return t.text;
      } catch {
        // ファイル読み込みに失敗した場合は該当ファイルの校正用抜粋を省略する
        return null;
      }
    },
  };
}
