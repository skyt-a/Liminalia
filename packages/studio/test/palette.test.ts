import { describe, expect, it } from "vitest";
import { foldText, fuzzyScore, itemScore, quickShown } from "../src/client/panes/overlays.tsx";
import { assetInsertLine, castSpriteStep, charaInsertLine, paletteItems, variableItems } from "../src/client/palette.ts";
import { parseQuickQuery, QuickHistory, romajiToHiragana } from "../src/client/quick-search.ts";
import { Look } from "../src/client/look.tsx";

describe("⌘K の探し方", () => {
  it("カタカナとひらがな、全角と半角、大文字と小文字を同じに見る", () => {
    expect(foldText("アカリＡＢ")).toBe("あかりab");
    expect(fuzzyScore("あかり", "アカリ")).toBe(0);
    expect(fuzzyScore("ｱｶﾘ", "アカリ")).toBe(0);
    expect(fuzzyScore("BACK", "backgrounds")).toBe(0);
  });

  it("名前で当たったものを、説明や種類だけで当たったものより前にする", () => {
    const named = itemScore("背景", { label: "背景を表示", detail: "" });
    const byKind = itemScore("背景", { label: "hill.webp", detail: "", kind: "背景" });
    expect(named).not.toBeNull();
    expect(byKind).not.toBeNull();
    expect(named!).toBeLessThan(byKind!);
    expect(itemScore("zzz", { label: "a", detail: "b" })).toBeNull();
  });

  it("ファイル、シーン、画面、キャラクター、素材、操作を並べ、押すとそれぞれの口を呼ぶ", () => {
    const calls: string[] = [];
    const items = paletteItems({
      files: [{ file: "start", lines: 10, hash: "", labels: [{ name: "menu", line: 3 }] }],
      current: null,
      screens: [{ id: "cast", title: "キャラクター" }],
      cast: { アカリ: { appearances: {} } } as never,
      look: new Look(() => ""),
      assets: { backgrounds: ["room/night.webp"] },
      assetKind: () => "背景",
      bookmarks: [{ file: "start", line: 5, text: "アカリ「やあ」" }],
      actions: [{ label: "テストプレイ", detail: "", run: () => calls.push("play") }],
      open: (file, line) => calls.push(`open ${file} ${line}`),
      setSurface: (id) => calls.push(`surface ${id}`),
      openCast: (who) => calls.push(`cast ${who}`),
      openAsset: (kind, path) => calls.push(`asset ${kind} ${path}`),
    });
    const pick = (label: string) => items.find((i) => i.label === label)!.run();
    pick("start.lim");
    pick("# menu");
    pick("アカリ「やあ」");
    pick("キャラクター");
    pick("アカリ");
    pick("room/night.webp");
    pick("テストプレイ");
    expect(calls).toEqual(["open start 1", "open start 3", "open start 5", "surface cast", "cast アカリ", "asset backgrounds room/night.webp", "play"]);
    expect(items.find((i) => i.label === "テストプレイ")!.kind).toBe("操作");
  });

  it("シーンはフローチャートの題、最初の本文、タグと状態でも探せ、題か本文を名前の後ろに添える", () => {
    const scenes: Record<string, { title?: string; text?: string; marks?: string }> = {
      "ep1#morning": { text: "ユイカ「おはよう、ハル」", marks: "要確認 #伏線" },
      "ep1#night": { title: "夜の事務所", text: "　雨が降っていた。" },
    };
    const items = paletteItems({
      files: [{ file: "ep1", lines: 20, hash: "", labels: [{ name: "morning", line: 1 }, { name: "night", line: 10 }] }],
      current: null,
      screens: [],
      cast: {} as never,
      look: new Look(() => ""),
      assets: {},
      assetKind: () => "",
      bookmarks: [],
      scene: (id) => scenes[id],
      actions: [],
      open: () => undefined,
      setSurface: () => undefined,
      openCast: () => undefined,
      openAsset: () => undefined,
    });
    const night = items.find((i) => i.label === "# night")!;
    const morning = items.find((i) => i.label === "# morning")!;
    expect(night.note).toBe("夜の事務所");
    expect(morning.note).toBe("ユイカ「おはよう、ハル」");
    const best = (q: string) => items.map((it) => ({ it, s: itemScore(q, it) })).filter((x) => x.s !== null).sort((a, b) => a.s! - b.s!)[0]?.it.label;
    expect(best("事務所")).toBe("# night");
    expect(best("雨が")).toBe("# night");
    expect(best("おはよう")).toBe("# morning");
    expect(best("#伏線")).toBe("# morning");
    expect(best("要確認")).toBe("# morning");
    // 本文テキストに対しては非連続の曖昧一致を行わない（長文が任意のクエリに過剰ヒットするのを防ぐため）
    expect(itemScore("雨た", night)).toBeNull();
  });

  it("ローマ字入力からひらがな・カタカナの項目を探せる", () => {
    expect(romajiToHiragana("akari")).toBe("あかり");
    expect(romajiToHiragana("chotto")).toBe("ちょっと");
    expect(romajiToHiragana("kya-")).toBe("きゃー");
    expect(romajiToHiragana("bgm")).toBeNull();
    const score = itemScore("akari", { label: "アカリ", detail: "" });
    expect(score).not.toBeNull();
    const direct = itemScore("akari", { label: "akari.webp", detail: "" });
    expect(direct).not.toBeNull();
    expect(direct!).toBeLessThan(score!);
  });

  it("プレフィックスで種別絞り込みと AI 直接相談モードを切り替えられる", () => {
    expect(parseQuickQuery("#night")).toEqual({ category: "scene", aiOnly: false, text: "night" });
    expect(parseQuickQuery("@アカリ")).toEqual({ category: "cast", aiOnly: false, text: "アカリ" });
    expect(parseQuickQuery("!rain")).toEqual({ category: "asset", aiOnly: false, text: "rain" });
    expect(parseQuickQuery("$flag")).toEqual({ category: "variable", aiOnly: false, text: "flag" });
    expect(parseQuickQuery(">テスト")).toEqual({ category: "action", aiOnly: false, text: "テスト" });
    expect(parseQuickQuery("?演出を強めて")).toEqual({ category: null, aiOnly: true, text: "演出を強めて" });

    const items = paletteItems({
      files: [{ file: "ep1", lines: 10, hash: "", labels: [{ name: "rain", line: 3 }] }],
      current: null,
      screens: [],
      cast: { rain: { appearances: {} } } as never,
      look: new Look(() => ""),
      assets: { bgm: ["rain.ogg"] },
      assetKind: () => "BGM",
      bookmarks: [],
      actions: [],
      open: () => undefined,
      setSurface: () => undefined,
      openCast: () => undefined,
      openAsset: () => undefined,
    });

    const onlyScene = quickShown(items, "#rain", null);
    expect(onlyScene.shown.map((i) => i.category)).toEqual(["scene"]);
    const onlyCast = quickShown(items, "@rain", null);
    expect(onlyCast.shown.map((i) => i.category)).toEqual(["cast"]);
    const onlyAsset = quickShown(items, "!rain", null);
    expect(onlyAsset.shown.map((i) => i.category)).toEqual(["asset"]);

    const aiMode = quickShown(items, "?もっと緊迫感を", (q, opts) =>
      opts?.aiOnly ? [{ label: `AI:${q}`, detail: "", run: () => undefined }] : [],
    );
    expect(aiMode.aiOnly).toBe(true);
    expect(aiMode.shown.map((i) => i.label)).toEqual(["AI:もっと緊迫感を"]);
  });

  it("コンテキスト優先度と Frecency 履歴で並び順が決まる", () => {
    const history = new QuickHistory(`test-${Date.now()}`);
    const now = 1_700_000_000_000;
    history.record("item:b", now - 1000);
    history.record("item:b", now);

    const items = [
      { id: "item:a", label: "項目A", detail: "", run: () => undefined },
      { id: "item:b", label: "項目B", detail: "", run: () => undefined },
      { id: "item:c", label: "項目C", detail: "", priority: 30, run: () => undefined },
    ];

    const empty = quickShown(items, "", null, { history, now });
    expect(empty.shown.map((i) => i.id)).toEqual(["item:c", "item:b", "item:a"]);
  });

  it("シナリオ編集中は素材の即挿入・プレビュー・サブアクション・立ち絵ステップを提供する", () => {
    expect(assetInsertLine("backgrounds", "room/night.webp")).toBe("@bg room/night.webp");
    expect(assetInsertLine("bgm", "my track.ogg")).toBe('@bgm "my track.ogg"');
    expect(assetInsertLine("se", "door.wav")).toBe("@se door.wav");
    expect(assetInsertLine("voice", "v01.ogg")).toBe("@voice v01.ogg");
    expect(assetInsertLine("images", "cg1.png")).toBe("@image cg1.png");
    expect(assetInsertLine("video", "op.mp4")).toBe("@movie op.mp4");
    expect(charaInsertLine("アカリ", { variant: "smile", pos: "left" })).toBe("@chara アカリ smile pos=left");

    const inserted: string[][] = [];
    const opened: string[] = [];
    const cast = {
      アカリ: {
        speaker: "あかり",
        defaultAppearance: "school",
        appearances: {
          school: { variants: { normal: { image: "akari/normal.png" }, smile: { image: "akari/smile.png" } } },
        },
      },
    } as never;

    const items = paletteItems({
      files: [{ file: "ep1", lines: 20, hash: "", labels: [{ name: "scene1", line: 4 }] }],
      current: { file: "ep1", labels: [{ name: "scene1", line: 4 }] },
      screens: [],
      cast,
      look: new Look(() => ""),
      assets: { backgrounds: ["room.webp"], bgm: ["rain.ogg"] },
      assetKind: (k) => (k === "backgrounds" ? "背景" : "BGM"),
      bookmarks: [],
      sceneExcerpt: () => ["# scene1", "あかり「こんにちは」"],
      actions: [],
      canInsert: true,
      insert: (lines) => inserted.push(lines),
      assetUrl: (k, p) => `/assets/${k}/${p}`,
      activeSpeaker: "あかり",
      open: (f, l) => opened.push(`${f}:${l}`),
      setSurface: () => undefined,
      openCast: (w) => opened.push(`cast:${w}`),
      openAsset: (k, p) => opened.push(`asset:${k}/${p}`),
    });

    const bg = items.find((i) => i.label === "room.webp")!;
    expect(bg.preview).toEqual({ type: "image", url: "/assets/backgrounds/room.webp", meta: "@bg room.webp" });
    bg.run();
    bg.actions![0]!.run();

    const bgm = items.find((i) => i.label === "rain.ogg")!;
    expect(bgm.preview).toEqual({ type: "audio", url: "/assets/bgm/rain.ogg", meta: "@bgm rain.ogg" });
    bgm.run();

    const scene = items.find((i) => i.label === "# scene1")!;
    expect(scene.preview?.type).toBe("scene");
    scene.actions![0]!.run();

    const chara = items.find((i) => i.label === "アカリ")!;
    expect(chara.priority).toBe(26);
    expect(chara.preview?.type).toBe("cast");
    chara.run();
    expect(chara.actions![0]!.step).toBeDefined();
    chara.actions![1]!.run();

    // ローマ字・英語キーワードで素材や画面に当たる
    expect(itemScore("haikei", bg)).not.toBeNull();
    expect(itemScore("ongaku", bgm)).not.toBeNull();

    const step = castSpriteStep("アカリ", cast["アカリ"], (lines) => inserted.push(lines), (k, p) => `/assets/${k}/${p}`);
    const stepItems = typeof step.items === "function" ? step.items() : step.items;
    expect(stepItems.map((i) => i.label)).toEqual(["normal", "smile"]);
    stepItems[1]!.actions![1]!.run(); // 左に挿入

    const vars = variableItems(
      [{ path: "game.trust", scope: "game", writes: [{ file: "ep1", line: 5 }], reads: [{ file: "ep1", line: 12 }] }],
      () => undefined,
      { openAt: (f, l) => opened.push(`var:${f}:${l}`), canInsert: true, insert: (lines) => inserted.push(lines) },
    );
    expect(vars[0]!.preview?.type).toBe("variable");
    vars[0]!.actions![0]!.run();

    expect(inserted).toEqual([
      ["@bg room.webp"],
      ["@bgm rain.ogg"],
      ["@jump #scene1"],
      ["あかり「」"],
      ["@chara アカリ smile pos=left"],
      ["@set game.trust = "],
    ]);
    expect(opened).toEqual(["asset:backgrounds/room.webp", "cast:アカリ"]);
  });

  it("セリフ・変数挿入のカーソル位置、ステージ合成プレビュー、別ファイル抜粋ローダを組み立てる", async () => {
    const calls: { lines: string[]; cursorOffset?: number }[] = [];
    const cast = {
      アカリ: {
        speaker: "あかり",
        defaultAppearance: "school",
        appearances: { school: { variants: { smile: { image: "akari/smile.png" } } } },
      },
    } as never;

    const items = paletteItems({
      files: [{ file: "ep2", lines: 30, hash: "", labels: [{ name: "roof", line: 10 }] }],
      current: { file: "ep1", labels: [] },
      screens: [],
      cast,
      look: new Look(() => ""),
      assets: { backgrounds: ["sky.webp"] },
      assetKind: () => "背景",
      bookmarks: [],
      sceneExcerpt: () => [],
      loadSceneExcerpt: async (f, l) => [`# ${f}:${l}`, "　風が吹いていた。"],
      stageContext: { bgUrl: "/assets/backgrounds/room.webp", sprites: [{ url: "/assets/characters/akari/normal.png", pos: "left" }] },
      actions: [],
      canInsert: true,
      insert: (lines, cursorOffset) => calls.push({ lines, ...(cursorOffset !== undefined ? { cursorOffset } : {}) }),
      assetUrl: (k, p) => `/assets/${k}/${p}`,
      open: () => undefined,
      setSurface: () => undefined,
      openCast: () => undefined,
      openAsset: () => undefined,
    });

    // セリフ挿入: 「」の内側（"あかり「".length === 4）にカーソルを置く
    const chara = items.find((i) => i.label === "アカリ")!;
    chara.run();
    expect(calls[0]).toEqual({ lines: ["あかり「」"], cursorOffset: 4 });
    // キャラクターのプレビューに現在の背景が付く
    expect(chara.preview?.type).toBe("cast");
    if (chara.preview?.type === "cast") expect(chara.preview.stageBgUrl).toBe("/assets/backgrounds/room.webp");

    // 背景素材のプレビューに現在の立ち絵が合成される
    const bg = items.find((i) => i.label === "sky.webp")!;
    expect(bg.preview?.type).toBe("image");
    if (bg.preview?.type === "image") {
      expect(bg.preview.stage).toEqual({
        bgUrl: "/assets/backgrounds/sky.webp",
        sprites: [{ url: "/assets/characters/akari/normal.png", pos: "left" }],
      });
    }

    // 別ファイルのシーンに非同期抜粋ローダが付く
    const scene = items.find((i) => i.label === "# roof")!;
    expect(scene.preview?.type).toBe("scene");
    if (scene.preview?.type === "scene") {
      expect(await scene.preview.loadExcerpt?.()).toEqual(["# ep2:10", "　風が吹いていた。"]);
    }

    // 変数の @set / @if 挿入も入力位置にカーソルを置く
    const vars = variableItems(
      [{ path: "game.flag", scope: "game", writes: [], reads: [] }],
      () => undefined,
      { canInsert: true, insert: (lines, cursorOffset) => calls.push({ lines, ...(cursorOffset !== undefined ? { cursorOffset } : {}) }) },
    );
    vars[0]!.actions![0]!.run();
    vars[0]!.actions![1]!.run();
    expect(calls[1]).toEqual({ lines: ["@set game.flag = "], cursorOffset: "@set game.flag = ".length });
    expect(calls[2]).toEqual({ lines: ["@if game.flag", "  ", "@end"], cursorOffset: "@if game.flag\n  ".length });
  });
});
