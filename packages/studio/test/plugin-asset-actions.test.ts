import { describe, expect, it } from "vitest";
import { pluginAssetActions } from "../src/client/plugin-asset-actions.ts";
import { openPluginView } from "../src/client/app/plugins.ts";
import type { StudioApp } from "../src/client/app/context.ts";
import type { StudioAssetRef, StudioContext, StudioPlugin } from "../src/plugin.ts";

/** プロジェクトプラグインのアセット操作メニュー（assetActions）およびプラグインビュー遷移 API（ctx.openView）のテスト。 */

const ctxOf = (name: string) => ({ name }) as unknown as StudioContext;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("素材の操作", () => {
  it("accepts が通した操作だけを並べ、押すとその素材とプラグインの ctx で run を呼ぶ", () => {
    const ran: [StudioAssetRef, string][] = [];
    const plugins: StudioPlugin[] = [
      {
        name: "tidy",
        assetActions: [
          { id: "png", title: "整える", accepts: (a) => a.path.endsWith(".png"), run: (a, ctx) => void ran.push([a, (ctx as unknown as { name: string }).name]) },
          { id: "any", title: "どれにも", run: () => undefined },
        ],
      },
      { name: "plain" },
    ];
    const actions = pluginAssetActions(plugins, ctxOf, () => undefined);
    expect(actions({ kind: "backgrounds", path: "room.webp" }).map((b) => b.key)).toEqual(["tidy/any"]);
    const buttons = actions({ kind: "characters", path: "a/normal.png", cast: { who: "a", appearance: "制服", variant: "normal" } });
    expect(buttons.map((b) => [b.key, b.title])).toEqual([
      ["tidy/png", "整える"],
      ["tidy/any", "どれにも"],
    ]);
    buttons[0]!.run();
    expect(ran).toEqual([[{ kind: "characters", path: "a/normal.png", cast: { who: "a", appearance: "制服", variant: "normal" } }, "tidy"]]);
  });

  it("accepts が投げた操作は出さず、操作ごとに一度だけ、描き終えてから知らせる", async () => {
    const told: string[] = [];
    const actions = pluginAssetActions(
      [{ name: "x", assetActions: [{ id: "bad", title: "壊れた", accepts: () => { throw new Error("読めない"); }, run: () => undefined }] }],
      ctxOf,
      (t) => told.push(t),
    );
    expect(actions({ kind: "image", path: "a.png" })).toEqual([]);
    expect(actions({ kind: "image", path: "b.png" })).toEqual([]);
    expect(told).toEqual([]);
    await settle();
    expect(told).toEqual(["壊れた: 読めない"]);
  });

  it("run が投げても、返した Promise が失敗しても、操作の名前を添えて知らせる", async () => {
    const told: string[] = [];
    const actions = pluginAssetActions(
      [
        {
          name: "x",
          assetActions: [
            { id: "throw", title: "すぐ失敗", run: () => { throw new Error("だめ"); } },
            { id: "reject", title: "あとで失敗", run: () => Promise.reject(new Error("遅れて")) },
          ],
        },
      ],
      ctxOf,
      (t) => told.push(t),
    );
    for (const b of actions({ kind: "image", path: "a.png" })) b.run();
    await settle();
    expect(told).toEqual(["すぐ失敗: だめ", "あとで失敗: 遅れて"]);
  });

  it("run に渡す素材は写し（プラグインが書き換えても、ほかの操作に響かない）", () => {
    const seen: StudioAssetRef[] = [];
    const actions = pluginAssetActions(
      [
        {
          name: "x",
          assetActions: [
            { id: "a", title: "書き換える", run: (a) => void (a.cast!.who = "別人") },
            { id: "b", title: "見る", run: (a) => void seen.push(a) },
          ],
        },
      ],
      ctxOf,
      () => undefined,
    );
    const asset = { kind: "characters", path: "a.png", cast: { who: "a", appearance: "制服", variant: "normal" } };
    for (const b of actions(asset)) b.run();
    expect(asset.cast.who).toBe("a");
    expect(seen[0]!.cast!.who).toBe("a");
  });
});

/** openPluginView の検証に必要な最小限の Studio アプリモック。top はトップバーのビュー定義（組み込みビューは null）、inner は「プラグイン」タブ配下のビュー一覧。 */
function fakeApp(top: Record<string, string | null>, inner: string[], surface = "desk") {
  const log: unknown[] = [];
  let now = surface;
  const app = {
    store: { shell: { peek: () => ({ surface: now }) }, file: { peekName: () => null } },
    dispatch: (a: { type: string }) => (log.push(a.type), Promise.resolve()),
    tools: {
      script: {},
      views: {
        slot: (id: string) => (id in top ? { plugin: top[id] } : undefined),
        has: (id: string) => id in top,
        restoreNav: (id: string, state: unknown) => log.push(["restore", id, state]),
        navState: () => undefined,
      },
      plugins: { views: { has: (id: string) => inner.includes(id) } },
      layout: {
        setSurface: (id: string) => {
          log.push(["surface", id]);
          now = id;
        },
      },
    },
  };
  return { app: app as unknown as StudioApp, log };
}

describe("プラグインの画面を開く口", () => {
  it("上の帯のプラグインの画面へ移り、state を restoreNav へ渡す", () => {
    const { app, log } = fakeApp({ assets: null, plugins: null, tidy: "tidy" }, []);
    expect(openPluginView(app, "tidy", { path: "a.png" })).toBe(true);
    expect(log).toEqual([["surface", "tidy"], ["restore", "tidy", { path: "a.png" }]]);
  });

  it("「プラグイン」のタブの中の画面は、そのタブへ移ってページと中の場所を渡す", () => {
    const { app, log } = fakeApp({ plugins: null }, ["memo"]);
    expect(openPluginView(app, "memo", { row: 3 })).toBe(true);
    expect(log).toEqual([["surface", "plugins"], ["restore", "plugins", { page: "memo", inner: { row: 3 } }]]);
    const again = fakeApp({ plugins: null }, ["memo"]);
    openPluginView(again.app, "memo");
    expect(again.log).toEqual([["surface", "plugins"], ["restore", "plugins", { page: "memo" }]]);
  });

  it("前に出ている画面の中で移るときは、今の場所を戻る履歴に残してから移る", () => {
    const { app, log } = fakeApp({ tidy: "tidy" }, [], "tidy");
    openPluginView(app, "tidy", { path: "b.png" });
    expect(log[0]).toBe("nav/remember");
  });

  it("組み込みの画面と無い画面は開かない", () => {
    const { app, log } = fakeApp({ assets: null, plugins: null }, ["memo"]);
    expect(openPluginView(app, "assets", { kind: "backgrounds" })).toBe(false);
    expect(openPluginView(app, "plugins", { page: "memo" })).toBe(false);
    expect(openPluginView(app, "nothing")).toBe(false);
    expect(log).toEqual([]);
  });
});
