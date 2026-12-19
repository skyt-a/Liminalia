import { TEST_PLAY_COMMENT_ID, TEST_PLAY_COMMENT_MAX, TEST_PLAY_COUNT_MAX, TEST_PLAY_SESSION_COMMENTS, type ReviewThread, type TestPlayMessage } from "../../protocol.ts";

/**
 * テストプレイウィンドウから送信されたコメント通知を Studio 側で検証・受理するゲート（UI 非依存、docs/design/ai-mode.md 第 22 章）。
 * 通知はゲーム側オリジンから中継されて届くため、ゲーム内の任意スクリプト（プラグインや画面 JS）からの送信も想定して信頼せず以下を検証する:
 * - ペイロード形式をプロトコル定義（testPlayNotice）で再検証する（中継を経由しない経路でも同一ルールを強制）
 * - 対象ファイルが Studio 管理下の既知シナリオであり、行番号がそのファイルの有効行数内に収まることを確認する
 * - 同一 ID の重複通知を拒否し、1 テストプレイセッションあたりの受理上限（TEST_PLAY_SESSION_COMMENTS 件）を強制する
 * - 本文は前後空白を除去したプレーンテキストとして返す（描画時は HTML 解釈せず textContent として出力する）
 * 受理時の動作はコメント 1 件の保存と（指定時のみ）AI 入力欄への対象添付までに限定し、AI への自動送信は行わない。
 */

export type TestPlayComment = Extract<TestPlayMessage, { type: "test-play-comment" }>;

/** 拒否理由（seen: 同一 ID 受信済み、place: 未知のファイルまたは行範囲外、limit: セッション上限到達、shape: スキーマ不正）。 */
export type TestPlayReject = "seen" | "place" | "limit" | "shape";

export interface TestPlayCommentGate {
  /** コメント通知を検証し、受理可能な場合はトリム済み本文を返す。lines は指定シナリオの総行数を返す関数（未知ファイルは null）。 */
  accept(m: TestPlayComment, lines: (file: string) => number | null): { ok: true; body: string } | { ok: false; reason: TestPlayReject };
  /** 指定セッションで上限到達を初めて通知するタイミングでのみ true を返す（警告トーストの重複表示防止用）。 */
  firstLimit(session: string): boolean;
}

/** メモリ上に保持する最大セッション数とコメント ID 数（超過分は古い順から破棄し、以後の重複はサーバー側のスレッド ID 重複チェックで拒否）。 */
const SESSIONS_KEPT = 64;
const IDS_KEPT = SESSIONS_KEPT * TEST_PLAY_SESSION_COMMENTS;

export function testPlayCommentGate(limit = TEST_PLAY_SESSION_COMMENTS): TestPlayCommentGate {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const warned = new Set<string>();
  const forget = <T>(set: { size: number; keys(): IterableIterator<T>; delete(k: T): boolean }, max: number) => {
    while (set.size > max) set.delete(set.keys().next().value as T);
  };
  return {
    accept(m, lines) {
      const key = (v: unknown) => typeof v === "string" && TEST_PLAY_COMMENT_ID.test(v);
      if (!m || !key(m.id) || !key(m.session) || typeof m.file !== "string" || typeof m.body !== "string" || m.body.length > TEST_PLAY_COMMENT_MAX) return { ok: false, reason: "shape" };
      const body = m.body.trim();
      if (body === "" || !Number.isInteger(m.line) || m.line < 1) return { ok: false, reason: "shape" };
      if (seen.has(m.id)) return { ok: false, reason: "seen" };
      const total = lines(m.file);
      if (total === null || m.line > total) return { ok: false, reason: "place" };
      const n = counts.get(m.session) ?? 0;
      if (n >= limit) return { ok: false, reason: "limit" };
      // アクセスされたセッションを LRU の最新位置へ移動する
      counts.delete(m.session);
      counts.set(m.session, n + 1);
      forget(counts, SESSIONS_KEPT);
      seen.add(m.id);
      forget(seen, IDS_KEPT);
      return { ok: true, body };
    },
    firstLimit(session) {
      if (warned.has(session)) return false;
      warned.add(session);
      forget(warned, SESSIONS_KEPT);
      return true;
    },
  };
}

/**
 * テストプレイ画面へ通知するプロジェクト全体の未解決コメント件数を算出する（本文や投稿者名、ファイル別内訳は公開しない）。
 * スレッド一覧の読み込み前は 0、TEST_PLAY_COUNT_MAX を超える場合は上限値に丸める。
 */
export function testPlayCount(threads: readonly Pick<ReviewThread, "resolved">[] | null | undefined): number {
  return Math.min(TEST_PLAY_COUNT_MAX, (threads ?? []).filter((t) => !t.resolved).length);
}
