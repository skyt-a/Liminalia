import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCommandPlugins, loadProject } from "@liminalia/project";

const BIN = resolve(import.meta.dirname, "../bin/lim.mjs");
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const OFFICIAL_PLUGINS_REPO = resolve(import.meta.dirname, "../../../../liminalia-plugin");

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("lim plugin コマンドと標準機能統合", () => {
  it("lim plugin search で公式カタログをキーワード・分類・適用範囲で検索できる", () => {
    if (!existsSync(join(OFFICIAL_PLUGINS_REPO, "catalog.json"))) return;
    const res = spawnSync(process.execPath, [BIN, "plugin", "search", "Live2D", "--scope", "project", "--json"], {
      encoding: "utf8",
      env: { ...process.env, LIMINALIA_PLUGIN_CATALOG: OFFICIAL_PLUGINS_REPO },
    });
    expect(res.status, res.stderr).toBe(0);
    const items = JSON.parse(res.stdout) as { id: string; category?: string; scope?: string }[];
    expect(items.some((x) => x.id === "live2d" && x.scope === "project" && x.category === "motion")).toBe(true);
  }, 20_000);

  it("旧 minimal 構成でも標準コマンドがすべて最初から有効で、統合済み ID の install は標準搭載案内を返す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lim-plugin-split-"));
    temps.push(dir);
    cpSync(TEMPLATE, dir, { recursive: true });
    const cfgPath = join(dir, "liminalia.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    cfg.featureProfile = "minimal";
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");

    const loaded = await loadCommandPlugins(loadProject(dir));
    const names = new Set(loaded.flatMap((p) => p.commands.map((c) => c.name)));
    expect(names.has("image")).toBe(true);
    expect(names.has("investigate")).toBe(true);
    expect(names.has("archive")).toBe(true);
    expect(names.has("speedlines")).toBe(true);

    const inst = spawnSync(process.execPath, [BIN, "plugin", "install", dir, "std-adventure", "--json"], {
      encoding: "utf8",
    });
    expect(inst.status, inst.stderr).toBe(0);
    expect(JSON.parse(inst.stdout)).toEqual({ id: "std-adventure", builtin: true });
  }, 20_000);

  it("lim plugin new --template minigame で育成とミニゲームの標準ひな形とデータを生成し、lim check と lim trace がそのまま通る", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lim-plugin-new-"));
    temps.push(dir);
    cpSync(TEMPLATE, dir, { recursive: true });

    const created = spawnSync(process.execPath, [BIN, "plugin", "new", dir, "training", "--template", "minigame", "--json"], {
      encoding: "utf8",
    });
    expect(created.status, created.stderr).toBe(0);
    const info = JSON.parse(created.stdout) as { spec: string; template: string; commands: string[]; dataFile: string | null };
    expect(info).toMatchObject({
      spec: "./plugins/training",
      template: "minigame",
      commands: ["training-play"],
      dataFile: "training.json",
    });
    expect(existsSync(join(dir, "data/training.json"))).toBe(true);
    expect(existsSync(join(dir, "plugins/training/src/shared.ts"))).toBe(true);

    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(dir, "scenario/minigame_demo.lim"),
      [
        "# start",
        "@training-play default great=#great_done exhausted=#tired_done next=#done",
        "# great_done",
        "大成功で育成を終えた。",
        "@stop",
        "# tired_done",
        "体力限界まで鍛えた。",
        "@stop",
        "# done",
        "通常通り育成を終えた。",
        "@stop",
        "",
      ].join("\n"),
      "utf8",
    );

    const checked = spawnSync(process.execPath, [BIN, "check", dir, "--json"], { encoding: "utf8" });
    expect(checked.status, `${checked.stdout}\n${checked.stderr}`).toBe(0);

    const traced = spawnSync(process.execPath, [BIN, "trace", dir, "minigame_demo#start", "--choose", "0", "--json"], {
      encoding: "utf8",
    });
    expect(traced.status, traced.stderr).toBe(0);
    const traceJson = JSON.parse(traced.stdout) as { save: { game: Record<string, number> } };
    expect(traceJson.save.game.training_score).toBeGreaterThanOrEqual(60);
    expect(traceJson.save.game.training_stamina).toBeGreaterThan(15);
    expect(traceJson.save.game.training_skill).toBeGreaterThan(0);
  }, 30_000);
});
