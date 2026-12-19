import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGate } from "../src/gate.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("取り込む前の関門", { timeout: 120_000 }, () => {
  let work: string;
  let before: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "liminalia-gate-"));
    before = join(work, "before");
    cpSync(TEMPLATE, before, { recursive: true });
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const copy = (name: string) => {
    const dir = join(work, name);
    cpSync(before, dir, { recursive: true });
    return dir;
  };

  it("変えていない作品は通る", async () => {
    const r = await runGate(before);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
  });

  it("文法の誤りを止める", async () => {
    const dir = copy("broken");
    writeFileSync(join(dir, "scenario", "start.lim"), `${readFileSync(join(dir, "scenario", "start.lim"), "utf8")}\n@jump no_such_label_xyz\n`);
    const r = await runGate(dir);
    expect(r.ok).toBe(false);
    expect(r.check.errors).toBeGreaterThan(0);
  });

  it("足した行がどの道筋からも届かなければ止める（元から届かない行は数えない）", async () => {
    const dir = copy("dead");
    // どこからも参照されないラベル配下に本文を追加する
    const text = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    const next = `${text.replace(/\n+$/, "")}\n\n# nowhere_xyz\n届かない行。\n`;
    writeFileSync(join(dir, "scenario", "start.lim"), next);
    const added = next.split("\n").indexOf("届かない行。") + 1;
    const r = await runGate(dir, { changed: new Map([["start", [added]]]), before });
    expect(r.unreachable.map((u) => [u.file, u.line])).toEqual([["start", added]]);
    // テンプレートの start は既定の試行回数だと探索上限に達するため「未到達の可能性あり（maybe）」扱いとなりゲートを失敗させないが、試行回数を増やすと確定できる
    const full = await runGate(dir, { changed: new Map([["start", [added]]]), before, runs: 64 });
    expect(full.unreachable).toEqual([{ file: "start", line: added, ...(full.unreachable[0]?.maybe ? { maybe: true } : {}) }]);
  });
});
