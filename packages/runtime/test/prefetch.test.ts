import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
import { buildProgram, collectPrefetch, HeadlessHost, Runtime, type PrefetchItem } from "../src/index.ts";

const registry = createRegistry(CORE_COMMANDS);
const unitOf = (src: string) => buildProgram(parse(src, "a", { speakers: ["ユイ"] })).main;

describe("素材の先読み", () => {
  it("この先の背景・立ち絵・音を、分岐の両側と本文中の命令も含めて集める", () => {
    const unit = unitOf(
      [
        "一",
        "@bg room.jpg",
        "@if game.x",
        "@chara ユイカ smile appearance=winter",
        "@else",
        "@bgm night.ogg",
        "@end",
        "ユイ「{@se bell.wav}やあ」",
        "@bg (temp.next)",
      ].join("\n"),
    );
    expect(collectPrefetch(unit, 0, registry)).toEqual([
      { kind: "asset", folder: "backgrounds", path: "room.jpg" },
      { kind: "sprite", who: "ユイカ", appearance: "winter", variant: "smile" },
      { kind: "asset", folder: "bgm", path: "night.ogg" },
      { kind: "asset", folder: "se", path: "bell.wav" },
    ]);
  });

  it("画像の選択肢のボタンの画像も集める", () => {
    const unit = unitOf(["一", "@choice", "- 扉 -> #a image=button/door.png hover=button/door_on.png", "- 窓 -> #a", "@end", "# a"].join("\n"));
    expect(collectPrefetch(unit, 0, registry)).toEqual([
      { kind: "asset", folder: "images", path: "button/door.png" },
      { kind: "asset", folder: "images", path: "button/door_on.png" },
    ]);
  });

  it("地の文を越えて話者順にボイスを8件先読みし、ジャンプで戻ったときは現在の設定で番号を決める", async () => {
    const source = [
      '@voice-auto ユイ pattern="y{n}.ogg"', '@voice-auto レン pattern="r{n}.ogg" next=5',
      "# again", "先読み", ...Array(45).fill("地の文"), ...Array(5).fill('レン「一」\nユイ「二」'),
      "@if !game.done", "@set game.done = true", "@voice-auto-off レン", "@jump #again", "@end",
    ].join("\n");
    const host = new HeadlessHost({ loadSource: async () => source });
    const pages: string[][] = [];
    const runtime = new Runtime(Object.assign(host, {
      prefetch(items: PrefetchItem[]) {
        if (runtime.at?.line === 4) pages.push(items.flatMap((item) => item.kind === "asset" && item.folder === "voice" ? [item.path] : []));
      },
    }), { speakers: ["ユイ", "レン"] });
    await runtime.start("a");
    expect(pages).toEqual([
      ["r5.ogg", "y1.ogg", "r6.ogg", "y2.ogg", "r7.ogg", "y3.ogg", "r8.ogg", "y4.ogg"],
      ["y6.ogg", "y7.ogg", "y8.ogg", "y9.ogg", "y10.ogg"],
    ]);
  });

  it("見る範囲は limit 個の命令まで", () => {
    const unit = unitOf(["一", "@bg a.jpg", "二", "@bg b.jpg"].join("\n"));
    expect(collectPrefetch(unit, 0, registry, 2)).toEqual([{ kind: "asset", folder: "backgrounds", path: "a.jpg" }]);
  });
});

describe("別のファイルの飛び先の先読み", () => {
  /** 各ページ表示時点までに読み込まれたシナリオファイルと先読み要求されたアセットを記録して実行する。 */
  const run = async (files: Record<string, string>, entry = "a") => {
    const loads: string[] = [];
    const prefetched: string[] = [];
    const host = new HeadlessHost({
      loadSource: async (f: string) => {
        loads.push(f);
        const src = files[f];
        if (src === undefined) throw new Error(`no file ${f}`);
        return src;
      },
    });
    (host as unknown as { prefetch(items: PrefetchItem[]): void }).prefetch = (items) => void prefetched.push(...items.flatMap((i) => (i.kind === "asset" ? [i.path] : [])));
    const atPage: { loads: string[]; prefetched: string[] }[] = [];
    host.waitClick = async () => {
      // 先読みは非同期で進行するため、完了を少し待ってからその時点のスナップショットを記録する
      await new Promise((r) => setTimeout(r, 5));
      atPage.push({ loads: [...loads], prefetched: [...prefetched] });
    };
    await new Runtime(host).start(entry);
    const diagnostics = host.trace.flatMap((t) => (t.type === "diagnostic" ? [`${t.diagnostic.file}:${t.diagnostic.code}`] : []));
    return { atPage, loads, diagnostics };
  };

  it("飛ぶ前のページで飛び先のファイルを読み、飛び先の頭の素材を頼む", async () => {
    const { atPage, loads } = await run({ a: "　一\n@jump b#x", b: "　前\n# x\n@bg far.jpg\n@bgm next.ogg\n　二" });
    expect(atPage[0]!.loads).toEqual(["a", "b"]);
    expect(atPage[0]!.prefetched).toEqual(expect.arrayContaining(["far.jpg", "next.ogg"]));
    // 実際にジャンプした際はキャッシュが使われ、再読み込みが発生しないことを確認する
    expect(loads).toEqual(["a", "b"]);
  });

  it("選択肢の飛び先と @call の飛び先も読む。式の飛び先は読まない", async () => {
    const { atPage } = await run({
      a: '　一\n@choice\n- 左 -> c\n- 右 -> d\n@end\n@call e\n@jump ("f")',
      c: "@bg c.jpg\n　c",
      d: "@bg d.jpg\n　d",
      e: "@bg e.jpg\n@return",
      f: "@bg f.jpg",
    });
    expect(atPage[0]!.loads.slice().sort()).toEqual(["a", "c", "d", "e"]);
    expect(atPage[0]!.prefetched).toEqual(expect.arrayContaining(["c.jpg", "d.jpg", "e.jpg"]));
  });

  it("先読みしたファイルの誤りは、そのファイルへ飛んだときに知らせる。読めないファイルは黙る", async () => {
    const quiet = await run({ a: "　一\n@if false\n@jump b\n@end\n@jump c\n　終わり", b: "@if\n　壊れた", c: "　c" });
    expect(quiet.atPage[0]!.loads).toContain("b");
    expect(quiet.diagnostics.filter((d) => d.startsWith("b:"))).toEqual([]);
    const loud = await run({ a: "　一\n@jump b", b: "@if\n　壊れた" });
    expect(loud.diagnostics.some((d) => d.startsWith("b:"))).toBe(true);
    const missing = await run({ a: "　一\n@if false\n@jump nowhere\n@end\n　二" });
    expect(missing.diagnostics).toEqual([]);
  });
});
