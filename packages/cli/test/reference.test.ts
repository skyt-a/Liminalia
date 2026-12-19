import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectReference, referenceMarkdown } from "../src/commands/reference.ts";

describe("lim reference", () => {
  it("docs/commands.md が命令の仕様と一致している（食い違ったら lim reference --out docs/commands.md で作り直す）", async () => {
    const generated = referenceMarkdown(await collectReference(null));
    expect(readFileSync(new URL("../../../docs/commands.md", import.meta.url), "utf8")).toBe(generated);
  });

  it("プロジェクトのコマンドの既定値（commandDefaults）を、標準の既定値を添えて出す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-reference-defaults-"));
    try {
      writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ id: "ref", title: "ref", entry: "start", commandDefaults: { chara: { time: "400ms", appearance: "default", wait: "true" }, "bg-place": { time: "1s" } } }));
      const groups = await collectReference(dir);
      const md = referenceMarkdown(groups);
      expect(md).toContain("| time | 時間 | `400ms`（プロジェクトの設定。標準は `0ms`） | 表示や差し替えにかける時間 |");
      expect(md).toContain("| appearance | 立ち絵セット名 | `default`（プロジェクトの設定） |");
      expect(groups[0]!.commands.find((c) => c.name === "chara")!.waits).toBe(true);
      expect(groups.find((g) => g.source === "std")!.commands.find((c) => c.name === "bg-place")!.params.time!.default).toBe("1s");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--lang en は英語で出し、--json の仕様には英語の項目が入る", async () => {
    const groups = await collectReference(null);
    const md = referenceMarkdown(groups, "en");
    expect(md).toContain("# Command reference");
    expect(md).toContain("## Built-in commands");
    expect(md).toContain("## Standard commands (@liminalia/std)");
    expect(md).toContain("### @bg\n\nChange the background\n\nWaits until it finishes before continuing (`wait=false` continues without waiting).");
    expect(md).toContain("| image (unnamed, position 1) | Asset (backgrounds; unlocks the image if it's a CG in Extras) | Required | Background image |");
    expect(md).toContain("| `randint(a, b)` | An integer from a to b, inclusive |");
    expect(md).toContain("### @choice option lines");
    // 英語出力の組込・標準コマンドの説明と使用例に日本語が残らないことを確認する（インポート非対応タグの補足行を除く）
    expect(md.split("\n").filter((l) => !l.startsWith("| `[") && /[\u3040-\u30ff\u4e00-\u9fff]/.test(l))).toEqual([]);
    expect(md).toContain("### @chara\n\nShow a sprite or change it.");
    expect(md).toContain("```\n@chara Akari smile at=left time=300ms\n```");
    expect(md).toContain("```\n- Examine the door -> #door ");
    // 日本語出力では日本語の使用例がそのまま出力される
    expect(referenceMarkdown(groups)).toContain("```\n@chara ユイカ smile at=left time=300ms\n```");
    const bg = groups[0]!.commands.find((c) => c.name === "bg")!;
    expect(bg.summaryEn).toBe("Change the background");
    expect(bg.params.time!.docEn).toBe("Transition time");
    expect(bg.keywordsEn).toContain("wipe");
    // --json 出力には英語用の使用例（exampleEn）も含まれる（日本語例と共通で不要なコマンドでは undefined）
    const notify = groups[1]!.commands.find((c) => c.name === "notify")!;
    expect(notify.exampleEn).toBe('@notify "A new page was added to the notebook" kind=success when=scene-break');
    expect(bg.exampleEn).toBeUndefined();
    expect(groups.map((g) => g.titleEn)).toEqual(["Built-in commands", "Standard commands (@liminalia/std)"]);
  });

  it("プラグインのコマンドは --lang en で英語の要約を出し、英語の無いものは日本語を出す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-reference-en-"));
    try {
      // 英語ドキュメントを持つプラグイン（examples/stamp-plugin）と持たないプラグインの両方を読み込む
      const stampPlugin = resolve(import.meta.dirname, "../../../examples/stamp-plugin");
      const plain = join(dir, "plugins", "plain");
      mkdirSync(plain, { recursive: true });
      writeFileSync(join(plain, "package.json"), JSON.stringify({ name: "plain", version: "0.0.0", type: "module", exports: { "./commands": "./commands.mjs" } }));
      writeFileSync(join(plain, "commands.mjs"), 'export default { name: "plain", commands: [{ name: "plain-cmd", summary: "日本語だけの要約", params: {}, example: "@plain-cmd" }] };\n');
      writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ id: "ref", title: "ref", entry: "start", plugins: [stampPlugin, "./plugins/plain"] }));
      const groups = await collectReference(dir);
      const md = referenceMarkdown(groups, "en");
      expect(md).toContain("## Commands of the stamp plugin");
      const stamp = groups.find((g) => g.source === "stamp")!.commands.find((c) => c.name === "stamp")!;
      expect(md).toContain(`### @stamp\n\n${stamp.summaryEn}\n`);
      const spec = groups.find((g) => g.source === "plain")!.commands.find((c) => c.name === "plain-cmd")!;
      expect(spec.summaryEn).toBeUndefined();
      expect(md).toContain(`### @plain-cmd\n\n${spec.summary}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("組み込みと標準の命令が重ならない", async () => {
    const [core, std] = await collectReference(null);
    const names = new Set(core!.commands.map((c) => c.name));
    expect(std!.commands.filter((c) => names.has(c.name))).toEqual([]);
  });

  it("取り込み元の .ks のタグは、標準の変換表とプラグインの \"./import\" の変換表から載る", async () => {
    const [, std] = await collectReference(null);
    expect(std!.commands.find((c) => c.name === "image")?.ks).toEqual(["image", "tb_image_show"]);
    expect(Object.keys(std!.unsupportedTags ?? {})).toContain("bgcamera");
    const dir = mkdtempSync(join(tmpdir(), "liminalia-reference-"));
    try {
      const plugin = resolve(import.meta.dirname, "../../../examples/stamp-plugin");
      writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ id: "ref", title: "ref", entry: "start", plugins: [plugin] }));
      const groups = await collectReference(dir);
      const stamp = groups.find((g) => g.source === "stamp")!;
      expect(stamp.commands.map((c) => [c.name, c.ks])).toEqual([
        ["stamp", ["stamp_show"]],
        ["stamp-burst", []],
        ["stamp-pick", []],
        ["stamp-clear", ["stamp_clear"]],
        ["stamp-challenge", []],
      ]);
      expect(groups.find((g) => g.source === "std")!.commands.find((c) => c.name === "image")?.ks).toEqual(["image", "tb_image_show"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
