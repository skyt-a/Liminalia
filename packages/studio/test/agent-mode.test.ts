import { describe, expect, it } from "vitest";
import { aiAvailable, aiSelection, aiShown, phoneAgentsAvailable, phoneAgentsShown, withAi } from "../src/client/model/agent-mode.ts";

/**
 * AI UI 配置と選択対象の単体テスト（docs/design/ai-mode.md）。
 * 独立したエージェント専用モードは持たず、「AI」タブはシナリオ画面のレイアウト配分切り替えとして動作する（設定は Studio 設定内、定期実行はチェック画面内）。
 */

describe("入力欄の、いまの選択の対象", () => {
  it("シナリオのカーソルの行を対象にするのは、シナリオの画面だけ", () => {
    expect(aiSelection("desk")).toBe("cursor");
    for (const id of ["reviews", "check", "map", "assets", "cast", "screens", "game", "variables", "plugins", "project", "timeline", "voices", "trash", "my-plugin-view"]) {
      expect(aiSelection(id), id).not.toBe("cursor");
    }
  });

  it("フローチャートは選んだシーン、素材とキャラクターと画面パーツは、その画面で選んだもの", () => {
    expect(aiSelection("map")).toBe("scene");
    for (const id of ["assets", "cast", "screens"]) expect(aiSelection(id), id).toBe("thing");
  });

  it("コメント、チェック、書いていない画面は、いまの選択を対象にしない（その画面から渡したものだけが対象）", () => {
    for (const id of ["reviews", "check", "game", "my-plugin-view", ""]) expect(aiSelection(id), id).toBe("none");
  });
});

describe("AI を使えるか、出すか", () => {
  const here = { restricted: false, mobile: false, lan: false };
  const phone = { restricted: false, mobile: true, lan: true };
  const browserOnly = { restricted: false, mobile: true, lan: false };

  it("制限付きで開いたプロジェクトでは使えない（エージェントを動かさない）", () => {
    expect(aiAvailable(here)).toBe(true);
    expect(aiAvailable({ ...here, restricted: true })).toBe(false);
  });

  /**
   * Studio 開発サーバーに LAN 接続したスマホ（`?lan=1`）では PC と同等の AI 機能一式（相談・依頼・AI テストプレイ）を利用でき、
   * サーバーを持たないブラウザ単体版では非表示になることを検証する。
   */
  it("つないだスマホでは AI 一式を使え、ブラウザ単体版では使えない", () => {
    expect(aiAvailable(phone)).toBe(true);
    expect(aiAvailable(browserOnly)).toBe(false);
    expect(aiAvailable({ restricted: true, mobile: true, lan: true })).toBe(false);
    expect(aiShown(phone, true)).toBe(true);
    expect(aiShown(phone, false)).toBe(false);
    expect(aiShown(browserOnly, true)).toBe(false);
  });

  it("使える環境で、作者が切にしていなければ出す（既定は入）", () => {
    expect(aiShown(here, true)).toBe(true);
    expect(aiShown(here, false)).toBe(false);
    expect(aiShown({ ...here, restricted: true }, true)).toBe(false);
    expect(aiShown({ ...here, mobile: true }, true)).toBe(false);
  });

  it("LAN 接続スマホはフル AI を使うため、狭い閲覧専用の面は出さない", () => {
    expect(phoneAgentsAvailable(phone)).toBe(false);
    expect(phoneAgentsAvailable(browserOnly)).toBe(false);
    expect(phoneAgentsAvailable(here)).toBe(false);
    expect(phoneAgentsShown(phone, true)).toBe(false);
  });
});

describe("「AI を使う」の覚え書き", () => {
  it("切のときだけ ai.enabled に false を書き、入に戻すと鍵ごと消す（既定は入なので何も書かない）", () => {
    const state: { ai?: { enabled: false }; lastOpen?: { file: string; line: number } } = { lastOpen: { file: "start", line: 3 } };
    withAi(state, false);
    expect(state).toEqual({ lastOpen: { file: "start", line: 3 }, ai: { enabled: false } });
    withAi(state, true);
    expect(state).toEqual({ lastOpen: { file: "start", line: 3 } });
    expect("ai" in state).toBe(false);
  });
});
