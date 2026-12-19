import { describe, expect, it } from "vitest";
import { TEST_PLAY_COUNT_MAX, TEST_PLAY_SESSION_COMMENTS, testPlayNotice, testPlayThreadId } from "../src/protocol.ts";
import { testPlayCommentGate, testPlayCount, type TestPlayComment } from "../src/client/model/test-play-comments.ts";
import { BAD, FROM_PLAY_OK, FROM_STUDIO_OK } from "./fixtures/test-play-notices.ts";

/**
 * テストプレイ画面からのコメント通知を Studio 側で検証するゲート処理の単体テスト。
 * ゲームオリジン上のスクリプトからも送信可能なため、存在しないファイル、範囲外の行番号、長すぎる本文、重複 ID、セッション上限超過を拒否する。
 */

const lines = (file: string): number | null => ({ start: 161, "ch1/night": 40 })[file] ?? null;
const notice = (o: Partial<TestPlayComment> = {}): TestPlayComment => ({ type: "test-play-comment", id: "c1", session: "s1", file: "start", line: 69, body: "「のぼらない」が唐突に聞こえる", shot: true, ai: false, ...o });

describe("テストプレイの知らせの形", () => {
  it("決まった形だけを通し、余計な項目（画像、名前、行の中身）は落とす", () => {
    for (const { raw, out } of [...FROM_PLAY_OK, ...FROM_STUDIO_OK]) expect(testPlayNotice(raw), JSON.stringify(raw)).toEqual(out);
    for (const bad of BAD) expect(testPlayNotice(bad), JSON.stringify(bad)).toBeNull();
  });

  it("スレッドの id は、知らせの id から決まる（reviews/ のファイル名に使える形）", () => {
    expect(testPlayThreadId("abc123")).toBe("tp-abc123");
    expect(testPlayThreadId("a".repeat(32))).toMatch(/^[a-z0-9-]{1,64}$/);
  });
});

describe("テストプレイのコメントの関門", () => {
  it("知っているファイルの、範囲の内の行のコメントを受け、本文の前後の空白を除く", () => {
    const gate = testPlayCommentGate();
    expect(gate.accept(notice({ body: "  直してほしい\n" }), lines)).toEqual({ ok: true, body: "直してほしい" });
    expect(gate.accept(notice({ id: "c2", file: "ch1/night", line: 40 }), lines)).toMatchObject({ ok: true });
    // HTML タグを含む文字列もそのまま保持する（描画側で textContent として安全に出力する）
    expect(gate.accept(notice({ id: "c3", body: "<img src=x onerror=alert(1)>" }), lines)).toEqual({ ok: true, body: "<img src=x onerror=alert(1)>" });
  });

  it("知らないファイルと、範囲の外の行は捨てる", () => {
    const gate = testPlayCommentGate();
    for (const o of [{ file: "nowhere" }, { file: "../liminalia" }, { file: "start.lim" }, { line: 162 }, { file: "ch1/night", line: 41 }]) expect(gate.accept(notice(o), lines), JSON.stringify(o)).toEqual({ ok: false, reason: "place" });
    // 拒否された通知はセッション件数カウントにも受理済み ID セットにも記録しない
    expect(gate.accept(notice(), lines)).toMatchObject({ ok: true });
  });

  it("形の違うもの、長すぎる本文、空の本文は捨てる（中継を通らずに届いても）", () => {
    const gate = testPlayCommentGate();
    const bad: Partial<Record<keyof TestPlayComment, unknown>>[] = [{ body: "あ".repeat(2001) }, { body: " \n " }, { body: 3 }, { id: "../x" }, { id: "A" }, { session: "" }, { line: 0 }, { line: 1.5 }, { file: 3 }];
    for (const o of bad) expect(gate.accept(notice(o as Partial<TestPlayComment>), lines), JSON.stringify(o).slice(0, 60)).toEqual({ ok: false, reason: "shape" });
    expect(gate.accept(null as unknown as TestPlayComment, lines)).toEqual({ ok: false, reason: "shape" });
    // 文字数上限ちょうど（2000 文字）の本文は受理する
    expect(gate.accept(notice({ body: "あ".repeat(2000) }), lines)).toMatchObject({ ok: true });
  });

  it("同じ id の知らせは、一度だけ受ける（本文や session を変えても）", () => {
    const gate = testPlayCommentGate();
    expect(gate.accept(notice(), lines)).toMatchObject({ ok: true });
    expect(gate.accept(notice(), lines)).toEqual({ ok: false, reason: "seen" });
    expect(gate.accept(notice({ body: "別の文", session: "s2", line: 3 }), lines)).toEqual({ ok: false, reason: "seen" });
  });

  it("一回のテストプレイ（session）で受けるのは上限まで。超えた分は捨て、お知らせは session ごとに一度", () => {
    const gate = testPlayCommentGate();
    for (let i = 0; i < TEST_PLAY_SESSION_COMMENTS; i++) expect(gate.accept(notice({ id: `a${i}` }), lines).ok, String(i)).toBe(true);
    expect(gate.accept(notice({ id: "over1" }), lines)).toEqual({ ok: false, reason: "limit" });
    expect(gate.accept(notice({ id: "over2" }), lines)).toEqual({ ok: false, reason: "limit" });
    expect(gate.firstLimit("s1")).toBe(true);
    expect(gate.firstLimit("s1")).toBe(false);
    // 別セッション（新しいテストプレイ）からの通知は独立してカウントされる
    expect(gate.accept(notice({ id: "next", session: "s2" }), lines)).toMatchObject({ ok: true });
    expect(gate.firstLimit("s2")).toBe(true);
    expect(TEST_PLAY_SESSION_COMMENTS).toBe(30);
  });

  it("session を名乗り直し続けても、覚える数は増え続けない", () => {
    const gate = testPlayCommentGate(1);
    for (let i = 0; i < 500; i++) expect(gate.accept(notice({ id: `i${i}`, session: `s${i}` }), lines).ok).toBe(true);
    // 多数のセッションが作成されても直近のセッション状態は保持され、上限チェックが機能する
    expect(gate.accept(notice({ id: "again", session: "s499" }), lines)).toEqual({ ok: false, reason: "limit" });
  });
});

describe("テストプレイへ知らせる数", () => {
  it("未解決のコメントの数だけ（プロジェクト全体。上限を超えたら上限の数）", () => {
    expect(testPlayCount(null)).toBe(0);
    expect(testPlayCount([{ resolved: false }, { resolved: true }, { resolved: false }])).toBe(2);
    expect(testPlayCount(Array.from({ length: 12_000 }, () => ({ resolved: false })))).toBe(TEST_PLAY_COUNT_MAX);
  });
});
