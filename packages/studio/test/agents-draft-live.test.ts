import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { createDraft } from "../src/client/agents-draft.ts";
import type { AgentsSource, AgentTarget } from "../src/client/agents-shared.ts";

function fakeSource(cursor: () => AgentTarget | null): AgentsSource {
  return {
    api: {} as AgentsSource["api"],
    notify: () => undefined,
    show: () => undefined,
    openSettings: () => undefined,
    badge: () => undefined,
    cursor,
    open: () => undefined,
    assets: () => ({}),
    assetUrl: () => "",
    flush: async () => undefined,
    applyConsult: async () => false,
    sceneRange: () => null,
    scenes: () => [],
    scriptLines: async () => null,
    speakers: () => [],
    speakerColors: () => ({}),
    references: async () => [],
    addReference: async () => undefined,
    mentions: async () => [],
    suggestions: async () => [],
    lastConsult: async () => null,
    rememberConsult: () => undefined,
    recipes: async () => [],
    saveRecipes: async () => undefined,
    prefs: async () => ({ agents: {}, notifyOff: {}, references: [] }),
    reviews: () => [],
    resolveReviews: async () => undefined,
    reviewShotUrl: () => "",
    commentAsks: async () => ({}),
    saveCommentAsks: async () => undefined,
    thingAsks: async () => ({}),
    saveThingAsks: async () => undefined,
  };
}

describe("入力欄の対象タグ（固定タグと選択中の破線タグの併用）", () => {
  it("固定タグがあっても、別の範囲を選ぶと横に破線タグが並び、送信対象にも両方入る", () => {
    const { draft, setCur, dispose } = createRoot((dispose) => {
      const [cur, setCur] = createSignal<AgentTarget | null>({ file: "start", line: 10, to: 12 });
      const draft = createDraft(fakeSource(cur), () => [], async () => undefined, () => undefined, {
        target: { file: "start", line: 10, to: 12 },
      });
      return { draft, setCur, dispose };
    });
    try {
      // 固定済みタグと同一範囲をエディタで選択している間は重複する破線（ライブ）タグを出さないことを確認
      expect(draft.pins()).toHaveLength(1);
      expect(draft.live()).toBeNull();
      expect(draft.places()).toEqual([{ file: "start", line: 10, to: 12 }]);

      // 別の行範囲を選択すると固定タグの横に破線タグが並び、送信対象に両方含まれることを確認
      setCur({ file: "start", line: 30, to: 34 });
      flush();
      expect(draft.live()).toEqual({ file: "start", line: 30, to: 34 });
      expect(draft.places()).toEqual([
        { file: "start", line: 10, to: 12 },
        { file: "start", line: 30, to: 34 },
      ]);
      expect(draft.sendTargets(false).map((t) => (t.kind === "lines" ? `${t.line}-${t.to}` : t.kind))).toEqual(["10-12", "30-34"]);

      // 破線タグをピン留めすると実線タグ 2 件になり破線タグが消えることを確認
      draft.pinLive();
      flush();
      expect(draft.pins()).toHaveLength(2);
      expect(draft.live()).toBeNull();

      // 破線タグを × で閉じると固定タグのみが残ることを確認
      setCur({ file: "start", line: 50, to: 52 });
      flush();
      expect(draft.live()).toEqual({ file: "start", line: 50, to: 52 });
      draft.dropLive();
      flush();
      expect(draft.live()).toBeNull();
      expect(draft.pins()).toHaveLength(2);
    } finally {
      dispose();
    }
  });

  it("コメント対象の依頼では無関係なカーソル行を破線タグとして足さない", () => {
    createRoot((dispose) => {
      const [cur] = createSignal<AgentTarget | null>({ file: "start", line: 20 });
      const draft = createDraft(fakeSource(cur), () => [], async () => undefined, () => undefined, {
        comments: { count: () => 2, has: () => true, clear: () => undefined, shots: () => 0, items: () => [] },
      });
      expect(draft.live()).toBeNull();
      dispose();
    });
  });
});
