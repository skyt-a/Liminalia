import { describe, expect, it } from "vitest";
import { GAME_ORIGIN_ALLOWED, STUDIO_API, STUDIO_PAGE, TEST_PLAY_FROM_PLAY, TEST_PLAY_FROM_STUDIO } from "@liminalia/studio/protocol";
import { BAD, FROM_PLAY_OK, FROM_STUDIO_OK } from "../../studio/test/fixtures/test-play-notices.ts";
import { allowedOnGame, testPlayMessage } from "../src/origin-split.ts";

/**
 * テストプレイ画面と Studio 間のメッセージ中継（origin-split.ts）の検証。
 * 許可されたスキーマのメッセージのみを中継し、ゲーム用オリジンには Studio API を公開しないことを確認する。
 * テストケース一覧はデスクトップ版 Studio（packages/studio-desktop/test/test-play.test.ts）と共通。
 */
describe("テストプレイの知らせの中継", () => {
  it("決まった形のものだけを流し、余分な項目は落とす（どちら向きの種類も）", () => {
    for (const { raw, out } of [...FROM_PLAY_OK, ...FROM_STUDIO_OK]) expect(testPlayMessage(raw), JSON.stringify(raw)).toEqual(out);
  });

  it("知らない種類、形の違うもの、長すぎる本文は流さない", () => {
    for (const bad of BAD) expect(testPlayMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("知らせの種類は、この七つだけ", () => {
    expect([...TEST_PLAY_FROM_PLAY, ...TEST_PLAY_FROM_STUDIO]).toEqual(["test-play-start", "test-play-diagnostic", "test-play-open", "test-play-comment", "test-play-reviews", "test-play-ack", "test-play-comments"]);
  });

  it("ゲームのオリジンからは案の台本と画像を読める。コメントを読んだり書いたり、撮影したりできるのは制作画面だけ", () => {
    expect(GAME_ORIGIN_ALLOWED).toEqual([
      { method: "GET", path: `${STUDIO_API}/ui/themes` },
      { method: "GET", path: `${STUDIO_API}/play-from/save` },
      { method: "GET", path: `${STUDIO_API}/agents/draft` },
      { method: "GET", path: `${STUDIO_API}/agents/draft-image` },
      { method: "GET", path: `${STUDIO_PAGE}/phone-preview/`, prefix: true },
    ]);
    expect(allowedOnGame("POST", `${STUDIO_API}/reviews`)).toBe(false);
    expect(allowedOnGame("GET", `${STUDIO_API}/reviews`)).toBe(false);
    expect(allowedOnGame("POST", `${STUDIO_API}/reviews/shot`)).toBe(false);
    expect(allowedOnGame("GET", `${STUDIO_API}/reviews/shot`)).toBe(false);
  });
});
