import { createEffect } from "solid-js";
import { TEST_PLAY_FROM_PLAY, TEST_PLAY_HOT_EVENT, TEST_PLAY_SESSION_COMMENTS, testPlayNotice, testPlayThreadId, type TestPlayMessage } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import { shotShowAt } from "../model/pick-info.ts";
import { testPlayCommentGate, testPlayCount, type TestPlayComment } from "../model/test-play-comments.ts";
import { S } from "../strings.ts";
import type { StudioApp } from "./context.ts";
import { desktopApi } from "./desktop.ts";

/**
 * テストプレイ画面（packages/web の play-dev.ts）からのイベント通知を受信して連携する。
 * - デスクトップ版では Electron シェルブリッジ経由（ファイルジャンプ時は Studio ウィンドウを前面化）、ブラウザ版では別オリジン間のため開発サーバー WebSocket 経由で送受信する。
 * - 開始通知・実行時エラーは testPlay/start・testPlay/diagnostic へ dispatch し、ジャンプ要求はエディタで該当行を開く。
 * - テストプレイ側で投稿されたコメント（test-play-comment）は Studio オリジン側の検証ゲート（model/test-play-comments.ts）を通過したもののみ reviews API へ保存し、ack と未解決コメント数・AI 有効可否のみをテストプレイ側へ返信する。
 */
export function listenTestPlay(app: StudioApp): void {
  const desktop = desktopApi();
  const hot = import.meta.hot;
  const viaDesktop = typeof desktop?.onTestPlay === "function";
  /** テストプレイ側へ応答メッセージを返す（ブリッジ未対応の旧版デスクトップシェルでは送信しない）。 */
  const reply = (m: Extract<TestPlayMessage, { type: "test-play-ack" | "test-play-comments" }>): void => {
    if (!viaDesktop) hot?.send(TEST_PLAY_HOT_EVENT, m);
    else if (typeof desktop!.testPlayReply === "function")
      void desktop!.testPlayReply(m).catch(() => {
        // テストプレイウィンドウ閉鎖直後などで送信できなくても無視する（テストプレイ側はタイムアウトで自己通知する）
      });
  };
  const link: Link = { app, reply, gate: testPlayCommentGate(), shots: Promise.resolve() };
  const sendCount = () => reply({ type: "test-play-comments", count: testPlayCount(app.store.reviews.peekList()?.threads), ai: !!app.tools.screens.ai });
  const receive = (raw: unknown) => {
    // スキーマ不一致のメッセージや Studio 発のメッセージ種別は破棄する
    const m = testPlayNotice(raw);
    if (!m || !(TEST_PLAY_FROM_PLAY as readonly string[]).includes(m.type)) return;
    onTestPlay(link, m);
    // 新規起動したテストプレイ画面へ現在の未解決コメント件数と AI 利用可否を初期送信する
    if (m.type === "test-play-start") sendCount();
  };
  if (viaDesktop) desktop!.onTestPlay!(receive);
  else if (hot) hot.on(TEST_PLAY_HOT_EVENT, receive);
  else return;
  // コメントの追加・解決・再読み込みに連動して最新の未解決件数をテストプレイ側へ同期する
  app.tools.owned(() =>
    createEffect(
      () => testPlayCount(app.store.reviews.list()?.threads),
      () => sendCount(),
    ),
  );
}

interface Link {
  app: StudioApp;
  reply(m: Extract<TestPlayMessage, { type: "test-play-ack" | "test-play-comments" }>): void;
  gate: ReturnType<typeof testPlayCommentGate>;
  /** サーバー側スクリーンショット再現撮影を 1 件ずつ順番に実行するための直列プロミス。 */
  shots: Promise<void>;
}

function onTestPlay(link: Link, m: TestPlayMessage): void {
  const { app } = link;
  switch (m.type) {
    case "test-play-open":
      // 現在開いているファイル以外でも指定行を開き、Studio ウィンドウへフォーカスする（存在しないファイルは open 側でエラー通知）
      link.reply({ type: "test-play-ack", id: m.id });
      window.focus();
      void app.tools.script.open(m.file, Math.max(1, m.line));
      return;
    case "test-play-start":
      // 新規テストプレイ開始に伴い、前回セッションの実行時エラー診断をクリアする
      void app.dispatch({ type: "testPlay/start", session: m.session });
      return;
    case "test-play-diagnostic":
      void app.dispatch({ type: "testPlay/diagnostic", session: m.session, diagnostic: m.diagnostic });
      return;
    case "test-play-reviews":
      // ack を返して Studio を前面化し、レビューコメント一覧画面を開く
      link.reply({ type: "test-play-ack", id: m.id });
      window.focus();
      app.tools.layout.setSurface("reviews");
      return;
    case "test-play-comment":
      void saveComment(link, m);
      return;
  }
}

/**
 * テストプレイ画面から送信されたコメントを保存する。対象行テキストは Studio 側でファイルから直接読み取り、投稿者名と日時はサーバー側で付与する。
 * スクリーンショットはテストプレイの画面データを受け取らず開発サーバー側で該当行から再現撮影し、ai 指定時は AI 相談の対象候補へ追加する（送信自体はユーザーが行い、入力中のドラフトは上書きしない）。
 */
async function saveComment(link: Link, m: TestPlayComment): Promise<void> {
  const { app, gate } = link;
  const { store, tools } = app;
  const verdict = gate.accept(m, (file) => store.project.peek()?.files.find((f) => f.file === file)?.lines ?? null);
  if (!verdict.ok) {
    // 同一メッセージ ID の重複受信時は初回 ack 送信済みのため応答を省く
    if (verdict.reason === "seen") return;
    link.reply({ type: "test-play-ack", id: m.id, ok: false });
    if (verdict.reason === "limit" && gate.firstLimit(m.session)) tools.notify(S.reviews.testPlay.limit(TEST_PLAY_SESSION_COMMENTS));
    return;
  }
  const text = ((await tools.reviews.text(m.file))?.split("\n")[m.line - 1] ?? "").trim();
  const result = await tools.reviews.fromTestPlay({ kind: "create", file: m.file, line: m.line, text, body: verdict.body, testPlay: m.id });
  link.reply({ type: "test-play-ack", id: m.id, ...(result === "failed" ? { ok: false } : {}) });
  // 複数タブ起動時に別タブが先に保存を完了していた場合は、スクリーンショット撮影や AI 連携もそちらに任せる
  if (result !== "made") return;
  const id = testPlayThreadId(m.id);
  const made = store.reviews.peekList()?.threads.find((t) => t.id === id);
  if (!made) return;
  // 連続投稿で開発サーバーの撮影負荷が重ならないようスクリーンショット撮影は直列実行する
  if (m.shot && !tools.mobile) link.shots = link.shots.then(() => attachShot(app, made.id, made.comments[0]!.id, m.file, m.line));
  // AI 入力欄に作成中の依頼がある場合は内容を壊さず対象候補として提案する（tools.screens.offerReviews）
  if (m.ai && tools.screens.ai) tools.screens.offerReviews([made.id]);
}

/** 指定行の再現スクリーンショットを開発サーバーで非同期撮影してコメントに添付する（未到達行はスキップし、コメント保存自体はブロックしない）。 */
async function attachShot(app: StudioApp, id: string, comment: string, file: string, line: number): Promise<void> {
  const { store, tools } = app;
  try {
    const sweep = await tools.api.sweep(file, { from: line, to: line });
    const show = shotShowAt(sweep, line);
    if (!show) return;
    store.reviews.setList(await tools.api.reviewShot({ id, comment, show }));
    void app.dispatch({ type: "reviews/apply", reanchor: false });
  } catch (e) {
    tools.notify(S.reviews.stage.shotFailed(errorText(e)));
  }
}
