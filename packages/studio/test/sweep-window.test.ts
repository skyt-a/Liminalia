import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { stageRecorder, stageTrack, Sweeper, sweepRange } from "../src/sweep.ts";
import { packSweep, unpackSweep } from "../src/sweep-wire.ts";

const { implementations } = combinePlugins([std]);
const runtime = { commands: implementations };

describe("Studio で連続して場面を移る", () => {
  it("連続移動と並行要求で同じ章を繰り返し読み込まず、編集したら古い経路を破棄する", async () => {
    let loads = 0;
    let initial = 1;
    const loadSource = async (file: string) => {
      loads++;
      const index = Number(file.substring(1));
      return "@set game.n += " + (index ? 1 : initial) + "\n本文。\n" + (index < 119 ? "@jump f" + (index + 1) : "@stop");
    };
    const s = new Sweeper({ entry: "f0", loadSource, runtime, standardCommands: true });
    const entries = await Promise.all(Array.from({ length: 120 }, (_, i) => s.entryOf("f" + i)));
    expect(entries.map((e) => e?.save.game.n ?? 0)).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(loads).toBe(120);
    expect((await s.entryOf("f0"))?.save.game.n).toBeUndefined();
    expect((await s.entryOf("f10"))?.save.game.n).toBe(10);
    initial = 7;
    s.invalidateFile("f0");
    expect((await s.entryOf("f11"))?.save.game.n).toBe(17);
    s.reset();
    expect((await s.entryOf("f119"))?.save.game.n).toBe(125);
    expect((await s.entryOf("f98"))?.save.game.n).toBe(104);
    s.reset();
  });

  it("読み込み中に変わった台本の古い探索結果を再利用しない", async () => {
    let release!: (s: string) => void;
    const pending = new Promise<string>((r) => { release = r; });
    let first = true;
    const s = new Sweeper({ entry: "a", runtime, loadSource: async () => {
      if (!first) return "@set game.n = 2\n新しい行。";
      first = false;
      return pending;
    } });
    const old = s.entryReaching("a", 2);
    s.invalidateFile("a");
    release("@set game.n = 1\n古い行。");
    expect(await old).toEqual({ entry: null, reason: "cancelled" });
    const fresh = await s.entryReaching("a", 2);
    expect(fresh.entry && fresh.at?.save.game.n).toBe(2);
  });

  it("同じ行の同時探索をまとめ、片方のキャンセルでほかの要求を止めない", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-reach-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      writeFileSync(join(dir, "scenario/start.lim"), "本文。\n@stop\n");
      const ws = await StudioWorkspace.open(loadProject(dir));
      const abort = new AbortController();
      const a = ws.reach("start", 1, abort.signal);
      const b = ws.reach("start", 1);
      const c = ws.reach("start", 1);
      abort.abort();
      expect(await a).toEqual({ sweep: null, reason: "cancelled" });
      const result = await b;
      expect(result.sweep?.lines[1]).toBeDefined();
      expect(await c).toBe(result);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("同じ行き先でも後続の式が選択履歴を読む場合は、必要な枝を探索し直す", async () => {
    const lines = ["@choice", "- 左 -> #a", "- 右 -> #a", "@end", "# a"];
    for (let i = 0; i < 15; i++) lines.push("@choice", "- A -> #b" + i, "- B -> #b" + i, "@end", "# b" + i);
    lines.push('@if chosen("右")', "右の本文。", "@end", "@stop");
    const s = new Sweeper({ entry: "a", loadSource: async () => lines.join("\n"), runtime, standardCommands: true });
    const r = await s.entryReaching("a", lines.indexOf("右の本文。") + 1);
    if (!r.entry) throw new Error(r.reason);
    expect(r.at?.choices[0]?.text).toBe("右");
    expect(r.at?.choices).toHaveLength(16);
    // 同じ選択肢文の組は既存の巡回順で選ぶ。
    expect(r.at?.save.chosen).toEqual({ 右: 1, A: 8, B: 7 });
  });

  it("保存済みの経路を再開しても、選択肢から戻るルート、呼び出し元、変数、既読を変えない", async () => {
    const files: Record<string, string> = {
      start: "@set game.x = 1\n@choice\n- 寄る -> #a\n- 別の章 -> second\n@end\n# a\n@call side\n@jump finish",
      side: "ひと休み。\n@set game.x += 1\n@return",
      finish: "終わり。\n@stop",
      second: "もう一つの章。\n@jump finish",
    };
    const loadSource = async (file: string) => files[file]!;
    const s = new Sweeper({ entry: "start", loadSource, runtime, standardCommands: true });
    for (const file of ["start", "side", "finish", "second", "absent"]) {
      const expected = await new Sweeper({ entry: "start", loadSource, runtime }).entryOf(file);
      expect(await s.entryOf(file)).toStrictEqual(expected);
    }
  });

  it("範囲外に分岐と演出を含んでも、全体の演出一覧・指定行の実行前後を同じ順で返す", async () => {
    const text = "@choice\n- 後 -> #last\n- 前 -> #first\n@end\n# first\n@bg a.webp\n一。\n@set game.count = 2\n@jump #end\n# last\n@bg b.webp\n二。\n# end\n三。\n@stop";
    const s = new Sweeper({ entry: "a", loadSource: async () => text, runtime, standardCommands: true });
    const full = { ...await s.sweep("a"), hash: "f" };
    for (const range of [{ from: 6, to: 9 }, { from: 10, to: 11 }, { from: 12, to: 15 }]) {
      const recorder = stageRecorder();
      const part = { ...await s.sweep("a", undefined, undefined, { ...range, stage: recorder.stage }), hash: "f" };
      expect(sweepRange(part, range)).toStrictEqual(sweepRange(full, range));
      expect(recorder.finish(part)).toStrictEqual(stageTrack(full));
    }
    s.reset();
  });

  it("範囲用のキャッシュから飛び出しても、別範囲や全体の要求を欠落させない", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-window-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      const chunk = "@set game.n += 1\n本文。\n";
      writeFileSync(join(dir, "scenario/start.lim"), chunk.repeat(1100));
      const ws = await StudioWorkspace.open(loadProject(dir));
      const small = { from: 1, to: 60 };
      const [{ sweep: first }, track] = await Promise.all([ws.sweep("start", small), ws.stageTrack("start")]);
      expect(first.lines[2]).toBeDefined();
      expect(first.lines[2200]).toBeUndefined();
      expect(Object.keys(track.lines)).toHaveLength(1100);
      const far = { from: 2141, to: 2200 };
      const reached = await ws.reach("start", 2200, undefined, far);
      expect(reached.sweep?.lines[2200]?.save.game.n).toBe(1100);
      const { sweep: full } = await ws.sweep("start");
      expect(full.lines[2]).toBeDefined();
      expect(sweepRange(reached.sweep!, far)).toStrictEqual(sweepRange(full, far));
      expect(sweepRange(first, small)).toStrictEqual(sweepRange(full, small));
      expect(await ws.stageTrack("start")).toStrictEqual(track);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("大量の変数・代入元・命令の実行直前を差分から任意の順で復元する", async () => {
    const text = Array.from({ length: 150 }, (_, i) => "# c" + i + "\n@set game.x" + i + " = " + i + "\n本文。").join("\n");
    const s = new Sweeper({ entry: "a", loadSource: async () => text, runtime, standardCommands: true });
    const full = { ...await s.sweep("a"), hash: "f" };
    const packed = packSweep(full, true);
    expect(packed.delta?.assigned?.length).toBeGreaterThan(30);
    expect(packed.delta?.game?.length).toBeGreaterThan(30);
    const raw = JSON.stringify(packed);
    expect(raw.length).toBeLessThan(JSON.stringify(packSweep(full)).length / 3);
    const restored = unpackSweep(JSON.parse(raw));
    expect(restored.lines[450]!.save.game.x149).toBe(149);
    expect(restored.after[449]!.before!.save.game.x149).toBeUndefined();
    expect(restored.lines[6]!.assigned["game.x1"]).toEqual({ file: "a", line: 5 });
    expect(structuredClone(restored)).toStrictEqual(JSON.parse(JSON.stringify(full)));
    s.reset();
  });
});
