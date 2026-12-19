/**
 * テストプレイ通知メッセージのバリデーション用フィクスチャ（受理ケースと拒否ケース）。
 * ブラウザ中継（packages/cli の origin-split.ts）とデスクトップ版 Studio（packages/studio-desktop の shared/test-play.ts）の双方のテストで共有し、検証基準の乖離を防ぐ。
 */

/** テストプレイ画面から Studio への有効メッセージと正規化後の期待値（未定義プロパティは除去される）。 */
export const FROM_PLAY_OK: readonly { raw: unknown; out: unknown }[] = [
  { raw: { type: "test-play-start", session: "s1" }, out: { type: "test-play-start", session: "s1" } },
  { raw: { type: "test-play-open", id: "a1", file: "start", line: 12, extra: "x" }, out: { type: "test-play-open", id: "a1", file: "start", line: 12 } },
  {
    raw: { type: "test-play-diagnostic", session: "s1", diagnostic: { severity: "warning", code: "missing-asset", message: "無い", file: "start", line: 3, stack: "…" } },
    out: { type: "test-play-diagnostic", session: "s1", diagnostic: { severity: "warning", code: "missing-asset", message: "無い", file: "start", line: 3 } },
  },
  {
    raw: { type: "test-play-comment", id: "c1", session: "s1", file: "start", line: 69, body: "「のぼらない」が唐突に聞こえる", shot: true, ai: false, author: "だれか", image: "data:image/png;base64,AAAA", text: "行の中身" },
    out: { type: "test-play-comment", id: "c1", session: "s1", file: "start", line: 69, body: "「のぼらない」が唐突に聞こえる", shot: true, ai: false },
  },
  { raw: { type: "test-play-reviews", id: "r1", file: "start" }, out: { type: "test-play-reviews", id: "r1" } },
];

/** Studio からテストプレイ画面への有効メッセージと正規化後の期待値。 */
export const FROM_STUDIO_OK: readonly { raw: unknown; out: unknown }[] = [
  { raw: { type: "test-play-ack", id: "a1" }, out: { type: "test-play-ack", id: "a1" } },
  { raw: { type: "test-play-ack", id: "a1", ok: true }, out: { type: "test-play-ack", id: "a1" } },
  { raw: { type: "test-play-ack", id: "a1", ok: false, reason: "x" }, out: { type: "test-play-ack", id: "a1", ok: false } },
  { raw: { type: "test-play-comments", count: 2, ai: true, bodies: ["本文"], files: { start: 2 } }, out: { type: "test-play-comments", count: 2, ai: true } },
  { raw: { type: "test-play-comments", count: 0, ai: false }, out: { type: "test-play-comments", count: 0, ai: false } },
];

const comment = { type: "test-play-comment", id: "c1", session: "s1", file: "start", line: 69, body: "本文", shot: false, ai: false };

/** 双方向で拒否される不正メッセージ群（未知の type、スキーマ不一致、文字数上限超過など）。 */
export const BAD: readonly unknown[] = [
  null,
  "test-play-open",
  [],
  { type: "studio:open" },
  { type: "test-play-write", file: "start", text: "…" },
  { type: "test-play-open", id: "a", file: "start", line: 1.5 },
  { type: "test-play-open", id: "a", file: 3, line: 1 },
  { type: "test-play-open", id: "a".repeat(65), file: "start", line: 1 },
  { type: "test-play-open", id: "a", file: "f".repeat(201), line: 1 },
  { type: "test-play-open", id: "", file: "start", line: 1 },
  { type: "test-play-start", session: "s".repeat(65) },
  { type: "test-play-diagnostic", session: "s", diagnostic: { severity: "fatal", code: "x", message: "m", file: "f", line: 1 } },
  { type: "test-play-diagnostic", session: "s", diagnostic: null },
  { type: "test-play-diagnostic", session: "s", diagnostic: { severity: "error", code: "x", message: "m".repeat(2001), file: "f", line: 1 } },
  // コメント通知: 本文の文字数上限超過、空白のみ、非文字列
  { ...comment, body: "あ".repeat(2001) },
  { ...comment, body: "   " },
  { ...comment, body: ["本文"] },
  // コメント通知: id と session はファイル名に使用するため半角英小文字と数字のみ許可
  { ...comment, id: "../x" },
  { ...comment, id: "C1" },
  { ...comment, id: "a".repeat(33) },
  { ...comment, id: "" },
  { ...comment, session: "s 1" },
  { ...comment, session: undefined },
  // コメント通知: line は 1 以上の整数、file は空でない文字列のみ許可
  { ...comment, line: 0 },
  { ...comment, line: -1 },
  { ...comment, line: "69" },
  { ...comment, line: 10_000_000 },
  { ...comment, file: "" },
  { ...comment, file: null },
  // コメント通知: shot と ai は boolean 値のみ許可
  { ...comment, shot: "yes" },
  { ...comment, ai: 1 },
  { ...comment, shot: undefined },
  { type: "test-play-reviews" },
  { type: "test-play-ack", id: "a", ok: "no" },
  { type: "test-play-ack" },
  // コメント件数通知: count は 0〜9999 の整数、ai は boolean 値のみ許可
  { type: "test-play-comments", count: -1, ai: true },
  { type: "test-play-comments", count: 1.5, ai: true },
  { type: "test-play-comments", count: 10_000, ai: true },
  { type: "test-play-comments", count: "2", ai: true },
  { type: "test-play-comments", count: 2 },
];
