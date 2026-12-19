import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * リポジトリ内 examples/ 配下のサンプルプロジェクト（日本語版・英語版）が、lim check でエラー・警告ゼロかつシナリオテストをパスすることを検証する。
 * 公式サイトのショーケース（site/src/pages/showcase.astro）では、これらのビルド成果物とプロジェクト一式をそのまま配布している。
 */

const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const EXAMPLES = resolve(import.meta.dirname, "../../../examples");

function lim(args: string[]) {
  const r = spawnSync(process.execPath, [LIM, ...args], { encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("見本の作品（examples/）", { timeout: 120_000 }, () => {
  for (const [name, lang] of [
    ["lighthouse", "ja"],
    ["lighthouse-en", "en"],
  ] as const) {
    const dir = join(EXAMPLES, name);

    it(`${name}: 構文チェックでエラーも警告も無い`, () => {
      const r = lim(["check", dir, "--json"]);
      expect(r.code, r.err).toBe(0);
      const diagnostics = JSON.parse(r.out) as { severity: string; code: string; message: string }[] | { diagnostics: { severity: string; code: string; message: string }[] };
      const list = Array.isArray(diagnostics) ? diagnostics : diagnostics.diagnostics;
      expect(list.filter((d) => d.severity !== "info").map((d) => `${d.code}: ${d.message}`)).toEqual([]);
    });

    it(`${name}: 台本のテストが通る`, () => {
      const r = lim(["test", dir, "--json"]);
      expect(r.code, r.out + r.err).toBe(0);
    });

    it(`${name}: 原文の言語と素材`, () => {
      const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { languages?: string[] };
      expect(config.languages?.[0] ?? "ja").toBe(lang);
      for (const f of ["assets/backgrounds/cape_dusk.png", "assets/backgrounds/cape_night.png", "assets/backgrounds/cape_morning.png", "assets/characters/yuika/normal.png", "assets/characters/haru/smile.png", "assets/bgm/waves.wav", "assets/se/bell.wav"]) {
        expect(existsSync(join(dir, f)), f).toBe(true);
      }
    });
  }
});
