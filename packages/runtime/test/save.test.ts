import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HeadlessHost, migrateSave, migrateWith, Runtime, SAVE_VERSION, saveProblem, type SaveData } from "../src/index.ts";

/** 各スキーマバージョンのセーブデータフィクスチャを読み込む（SAVE_VERSION 更新時は旧フィクスチャを残したまま新バージョン用を追加する）。 */
const sample = (version: number) => JSON.parse(readFileSync(new URL(`./fixtures/save-v${version}.json`, import.meta.url), "utf8")) as SaveData;
const SOURCE = '@bg room\n@chara ユイ smile at=left\n@set game.n = 1\n@set game.name = "ゆい"\n一\n@set game.n += 1\n二\n三は{= game.n}';

it("セーブの辞書は組み込みの名前も自分の項目として複製する", () => {
  const rt = new Runtime(new HeadlessHost({ loadSource: async () => "" }));
  rt.state.game.data = JSON.parse('{"__proto__":{"x":1},"toString":2,"plain":3}');
  const copy = rt.save().game.data;
  expect(Object.keys(copy as object)).toEqual(["__proto__", "toString", "plain"]);
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  expect(copy).toEqual(rt.state.game.data);
  expect(copy).not.toBe(rt.state.game.data);
});

describe("NVL の読み終えた段落", () => {
  const SCRIPT = "@nvl on\n一の{r 段|だん}\n二\n三\n@clear\n四\n";
  /** `clicks` 回目のクリック待ち到達時点でセーブデータを取得する。 */
  const saveAt = async (clicks: number) => {
    const host = new HeadlessHost({ loadSource: async () => SCRIPT });
    const runtime = new Runtime(host);
    let n = 0, saved: SaveData | null = null;
    host.waitClick = async () => {
      if (++n === clicks) saved = JSON.parse(JSON.stringify(runtime.save())) as SaveData;
    };
    await runtime.start("a");
    return saved! as SaveData;
  };
  const texts = (save: SaveData) => (save.stage.nvlPages ?? []).map((p) => p.parts.flatMap((x) => ("text" in x ? [x.text] : [])).join(""));

  it("読み終えた段落を状態に積み、今のページは積まない", async () => {
    const save = await saveAt(3);
    expect(texts(save)).toEqual(["一の段", "二"]);
    expect(save.stage.nvlPages?.[0]?.parts.find((x) => "ruby" in x && x.ruby)).toMatchObject({ text: "段", ruby: "だん" });
  });

  it("@clear で消える", async () => {
    expect(texts(await saveAt(4))).toEqual([]);
  });
});

describe("立ち絵の大きさ・顔窓・枠の絵の状態", () => {
  const run = async (script: string) => {
    const host = new HeadlessHost({ loadSource: async () => script, maxPages: 5 });
    const runtime = new Runtime(host, { speakers: ["ユイ"] });
    await runtime.start("a");
    return runtime.state.stage;
  };

  it("@chara の width・height は書き直すまで保つ", async () => {
    const stage = await run("@chara ユイ a width=10 height=20\n@chara ユイ b\n本文");
    expect(stage.sprites.ユイ).toMatchObject({ variant: "b", width: 10, height: 20 });
  });

  it("@face で faceShown が決まり、@face-off で消える", async () => {
    expect((await run("@face ユイ a\n本文")).faceShown).toMatchObject({ who: "ユイ", variant: "a" });
    expect((await run("@face ユイ a\n@face-off\n本文")).faceShown).toBeUndefined();
  });

  it("@window-image は省くと戻す", async () => {
    expect((await run("@window-image a.png\n本文")).windowImage).toBe("a.png");
    expect((await run("@window-image a.png\n@window-image\n本文")).windowImage).toBeUndefined();
  });
});

describe("セーブの版", () => {
  it("どの版の見本も今の版にして続きから遊べる", async () => {
    for (let v = 1; v <= SAVE_VERSION; v++) {
      const host = new HeadlessHost({ loadSource: async () => SOURCE });
      const runtime = new Runtime(host, { speakers: ["ユイ"] });
      expect(await runtime.load(sample(v))).toMatchObject({ reason: "end" });
      expect(runtime.state.version).toBe(SAVE_VERSION);
      expect(host.trace.flatMap((t) => (t.type === "page" ? [t.text] : []))).toEqual(["二", "三は2"]);
      expect(runtime.state.stage.sprites.ユイ).toMatchObject({ variant: "smile", at: "left" });
    }
  });

  it("新しい版のセーブ・壊れたセーブは読まずに知らせる", async () => {
    const newer = { ...sample(1), version: SAVE_VERSION + 1 };
    expect(saveProblem(newer)).toBe("newer");
    expect(saveProblem({ version: 1 })).toBe("broken");
    expect(saveProblem(null)).toBe("broken");
    expect(saveProblem(sample(1))).toBeNull();

    const host = new HeadlessHost({ loadSource: async () => SOURCE });
    const result = await new Runtime(host).load(newer as SaveData);
    expect(result.reason).toBe("error");
    expect(host.trace.some((t) => t.type === "diagnostic" && t.diagnostic.code === "save-version")).toBe(true);
    expect(host.trace.some((t) => t.type === "page")).toBe(false);
  });

  it("変換は版の順にたどり、元のセーブを変えない", () => {
    const raw = { version: 1, position: { unit: "a", index: 0 }, game: { hp: 3 } };
    const migrations = [(s: Record<string, unknown>) => ({ ...s, game: { life: (s.game as { hp: number }).hp } }), (s: Record<string, unknown>) => ({ ...s, added: true })];
    expect(migrateWith(raw, migrations, 3)).toEqual({ version: 3, position: { unit: "a", index: 0 }, game: { life: 3 }, added: true });
    expect(raw).toEqual({ version: 1, position: { unit: "a", index: 0 }, game: { hp: 3 } });
    expect(migrateWith({ ...raw, version: 2 }, migrations, 3)).toMatchObject({ version: 3, game: { hp: 3 }, added: true });
    expect(() => migrateWith(raw, migrations.slice(0, 1), 3)).toThrow("変換する処理がありません");
    expect(migrateSave(sample(1))).toEqual(sample(1));
  });
});

it("旧版のゲーム変数をデータで移し、旧セーブの値を変えない", async () => {
  const host = new HeadlessHost({ loadSource: async () => "再開。" });
  const runtime = new Runtime(host, { gameVersion: "1.2.0", saveMigrations: [
    { from: "", to: "1.1.0", rename: { affection: "love" } },
    { from: "1.1.0", to: "1.2.0", defaults: { love: 0, kindness: 1 } },
  ] });
  await runtime.start("a");
  const old: SaveData = { ...runtime.save(), position: { unit: "a", index: 0 }, game: { affection: 3 } };
  delete old.gameVersion;
  await runtime.load(old);
  expect(runtime.state).toMatchObject({ gameVersion: "1.2.0", game: { love: 3, kindness: 1 } });
  expect(runtime.state.game).not.toHaveProperty("affection");
  expect(old.game).toStrictEqual({ affection: 3 });
});

describe("状態の写し（clonePlain）", () => {
  it("structuredClone と同じ値で、元とつながらない。ふつうでないものも写す", async () => {
    const { clonePlain } = await import("../src/state.ts");
    const date = new Date(0);
    const v = { a: [1, { b: "x", c: null }], d: { e: true, f: [[2]] }, g: date, h: undefined };
    const c = clonePlain(v);
    expect(c).toEqual(structuredClone(v));
    c.a.push(3);
    (c.d.f[0] as number[]).push(9);
    expect(v.a).toHaveLength(2);
    expect(v.d.f[0]).toEqual([2]);
    expect(c.g).not.toBe(date);
    expect(c.g.getTime()).toBe(0);
  });
});

describe("saves.migrations のファイル分割・ラベル改名と安全なフォールバック", () => {
  const loader = (files: Record<string, string>) => async (file: string) => {
    if (!Object.hasOwn(files, file)) throw new Error(`ENOENT: ${file}`);
    return files[file]!;
  };
  const pageTexts = (host: HeadlessHost) => host.trace.flatMap((t) => (t.type === "page" ? [t.text] : []));

  it("ファイル分割（scenes）で対象ラベルのセーブだけを新ファイルへ移し、残ったシーンのセーブと visits を正しく保つ", async () => {
    const v1Files = {
      ep4: [
        "# office",
        "事務所の一行目。",
        "事務所の二行目。",
        "@jump #overpass",
        "# overpass",
        "雨の歩道橋に着いた。",
        "傘をたたむ。",
      ].join("\n"),
    };
    let officeSave!: SaveData;
    let overpassSave!: SaveData;
    const host1 = new HeadlessHost({ loadSource: loader(v1Files) });
    const rt1 = new Runtime(host1, { gameVersion: "1.0.0" });
    let clicks = 0;
    host1.waitClick = async () => {
      clicks++;
      if (clicks === 2) officeSave = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
      if (clicks === 3) overpassSave = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
    };
    await rt1.start("ep4");
    expect(officeSave.position.anchor?.label).toBe("office");
    expect(overpassSave.position.anchor?.label).toBe("overpass");

    const v2Files = {
      ep4: ["# office", "追加された導入。", "事務所の一行目。", "事務所の二行目。", "@jump ep4_2#overpass"].join("\n"),
      ep4_2: ["# overpass", "前置きが追加された。", "雨の歩道橋に着いた。", "傘をたたむ。"].join("\n"),
    };
    const migrations = [{ from: "1.0.0", to: "1.1.0", scenes: { "ep4#overpass": "ep4_2#overpass" } }];

    const hostOverpass = new HeadlessHost({ loadSource: loader(v2Files) });
    const rtOverpass = new Runtime(hostOverpass, { gameVersion: "1.1.0", saveMigrations: migrations });
    expect(await rtOverpass.load(overpassSave)).toMatchObject({ reason: "end" });
    expect(pageTexts(hostOverpass)).toEqual(["雨の歩道橋に着いた。", "傘をたたむ。"]);
    expect(rtOverpass.state.visits?.["ep4_2#overpass"]).toBe(1);
    expect(rtOverpass.state.visits?.["ep4#overpass"]).toBeUndefined();

    const hostOffice = new HeadlessHost({ loadSource: loader(v2Files) });
    const rtOffice = new Runtime(hostOffice, { gameVersion: "1.1.0", saveMigrations: migrations });
    expect(await rtOffice.load(officeSave)).toMatchObject({ reason: "end" });
    expect(pageTexts(hostOffice)).toEqual(["事務所の二行目。", "前置きが追加された。", "雨の歩道橋に着いた。", "傘をたたむ。"]);
  });

  it("anchor.label を持たない旧セーブでも、旧ファイル削除後の分割先から該当行やラベル先頭を探して再開する", async () => {
    const v1Files = {
      old_ep: ["# part1", "前半。", "# part2", "後半の重要な一行。", "結び。"].join("\n"),
    };
    let legacySave!: SaveData;
    const host1 = new HeadlessHost({ loadSource: loader(v1Files) });
    const rt1 = new Runtime(host1, { gameVersion: "1.0.0" });
    let clicks = 0;
    host1.waitClick = async () => {
      if (++clicks === 2) {
        legacySave = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
        // 旧版セーブを模して label を消す
        if (legacySave.position.anchor) delete legacySave.position.anchor.label;
      }
    };
    await rt1.start("old_ep");

    const v2Files = {
      ep_a: ["# part1", "前半。"].join("\n"),
      ep_b: ["# part2", "追加行。", "後半の重要な一行。", "結び。"].join("\n"),
    };
    const host2 = new HeadlessHost({ loadSource: loader(v2Files) });
    const rt2 = new Runtime(host2, {
      gameVersion: "1.2.0",
      saveMigrations: [
        { from: "1.0.0", to: "1.1.0", scenes: { "old_ep#part1": "ep_a#part1", "old_ep#part2": "ep_b#old_part2" } },
        { from: "1.1.0", to: "1.2.0", scenes: { "ep_b#old_part2": "ep_b#part2" } },
      ],
    });
    expect(await rt2.load(legacySave)).toMatchObject({ reason: "end" });
    expect(pageTexts(host2)).toEqual(["後半の重要な一行。", "結び。"]);
  });

  it("ファイル全体改名とラベル改名後に本文がすべて書き換わっても、移動先ラベルの先頭へ安全にフォールバックする", async () => {
    const v1Files = { ch1: ["# old_intro", "書き換え前の古い一文。", "古い二文目。"].join("\n") };
    let saved!: SaveData;
    const host1 = new HeadlessHost({ loadSource: loader(v1Files) });
    const rt1 = new Runtime(host1, { gameVersion: "1.0.0" });
    host1.waitClick = async () => {
      if (!saved) saved = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
    };
    await rt1.start("ch1");

    const v2Files = {
      prologue: [
        "# unrelated",
        "ここは別シーン。",
        "@stop",
        "# new_intro",
        "@set game.entered = true",
        "まったく新しく書き直された導入。",
        "二行目。",
      ].join("\n"),
    };
    const host2 = new HeadlessHost({ loadSource: loader(v2Files) });
    const rt2 = new Runtime(host2, {
      gameVersion: "1.1.0",
      saveMigrations: [{ from: "1.0.0", to: "1.1.0", scenes: { ch1: "prologue", "prologue#old_intro": "prologue#new_intro" } }],
    });
    expect(await rt2.load(saved)).toMatchObject({ reason: "end" });
    expect(rt2.state.game.entered).toBe(true);
    expect(pageTexts(host2)).toEqual(["まったく新しく書き直された導入。", "二行目。"]);
    expect(host2.trace.some((t) => t.type === "diagnostic" && t.diagnostic.code === "save-relocated")).toBe(true);
  });

  it("#line:ID がある行は、行番号がずれて本文が全面改稿されても同じ ID の行から再開する", async () => {
    const v1 = ["# scene", "元の台詞です。 #line:hero_1", "次の台詞。 #line:hero_2"].join("\n");
    let saved!: SaveData;
    const host1 = new HeadlessHost({ loadSource: async () => v1 });
    const rt1 = new Runtime(host1);
    host1.waitClick = async () => {
      if (!saved) saved = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
    };
    await rt1.start("a");
    expect(saved.position.anchor?.id).toBe("hero_1");

    const v2 = ["# scene", "前に足した行。", "全面的に推敲した新しい台詞！ #line:hero_1", "次の台詞。 #line:hero_2"].join("\n");
    const host2 = new HeadlessHost({ loadSource: async () => v2 });
    const rt2 = new Runtime(host2);
    await rt2.load(saved);
    expect(pageTexts(host2)).toEqual(["全面的に推敲した新しい台詞！", "次の台詞。"]);
  });

  it("アンカー不一致時に隣接する別ラベル（#bad_end）や偽の @if 分岐の中へ誤って飛び込まない", async () => {
    const v1 = [
      "# main_scene",
      "残る一行目。",
      "削除される二行目。",
      "# bad_end",
      "バッドエンドの台詞。",
    ].join("\n");
    let saved!: SaveData;
    const host1 = new HeadlessHost({ loadSource: async () => v1 });
    const rt1 = new Runtime(host1);
    let clicks = 0;
    host1.waitClick = async () => {
      if (++clicks === 2) {
        saved = JSON.parse(JSON.stringify(rt1.save())) as SaveData;
        rt1.stop();
      }
    };
    await rt1.start("a");

    // 2 行目が削除され、直後に不成立条件の `@if` と `#bad_end` が続くケース（行番号の近さだけで選ぶと別分岐や別ラベルへ誤進入する）
    const v2 = [
      "# main_scene",
      "残る一行目。",
      "@if false",
      "絶対に通らない秘密の台詞。",
      "@end",
      "@jump #safe_clear",
      "# bad_end",
      "バッドエンドの台詞。",
      "@stop",
      "# safe_clear",
      "安全に合流した。",
    ].join("\n");
    const host2 = new HeadlessHost({ loadSource: async () => v2 });
    const rt2 = new Runtime(host2);
    await rt2.load(saved);
    expect(pageTexts(host2)).toEqual(["残る一行目。", "安全に合流した。"]);
  });

  it("不正な scenes 指定は readSaveMigrations で拒否する", async () => {
    const { readSaveMigrations } = await import("../src/save.ts");
    expect(() => readSaveMigrations([{ from: "1.0", to: "1.1", scenes: { "#no_file": "a#b" } }])).toThrow(/scenes/);
    expect(() => readSaveMigrations([{ from: "1.0", to: "1.1", scenes: { "a#": "b" } }])).toThrow(/scenes/);
    expect(() => readSaveMigrations([{ from: "1.0", to: "1.1", scenes: { "a::macro": "b" } }])).toThrow(/scenes/);
  });
});

it("独立した @wait-click の途中で保存したときだけ、同じクリック待ちから再開する", async () => {
  const loadSource = async () => "@set game.n = 0\n@wait-click\n@set game.n += 1\n本文\n";
  const host = new HeadlessHost({ loadSource });
  const slots: SaveData[] = [];
  let nextStep!: SaveData;
  const rt = new Runtime(host, {
    beforeStep: ({ line }) => { if (line === 3) nextStep = rt.save(); },
  });
  host.waitClick = async () => { slots.push(rt.save()); };
  await rt.start("a");
  expect(slots.map((s) => s.game.n)).toEqual([0, 1]);
  const resume = async (save: SaveData) => {
    const again = new HeadlessHost({ loadSource });
    const loaded = new Runtime(again);
    const seen: unknown[] = [];
    again.waitClick = async () => { seen.push(loaded.state.game.n); };
    await loaded.load(JSON.parse(JSON.stringify(save)));
    return seen;
  };
  expect(await resume(slots[0]!)).toEqual([0, 1]);
  expect(await resume(slots[1]!)).toEqual([1]);
  // 旧版が保存していた次の命令の位置は巻き戻さない。
  expect(await resume(nextStep)).toEqual([1]);
});
