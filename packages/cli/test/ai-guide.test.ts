import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mergeAiGuide, renderAiGuideBlock, syncAiGuide } from "../src/commands/ai-guide.ts";
import { runNew } from "../src/commands/new.ts";

const CLI = resolve(import.meta.dirname, "..");
const LIM = join(CLI, "bin/lim.mjs");

const temps: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lim-ai-guide-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("mergeAiGuide", () => {
  it("既存テキストのマーカー外を保持しつつ管理ブロックだけを差し替える", () => {
    const oldBlock = renderAiGuideBlock({ scenario: "scenario", assets: "assets", cast: "cast.json", entry: "start", language: "ja" }, "0.1.0");
    const newBlock = renderAiGuideBlock({ scenario: "scenario", assets: "assets", cast: "cast.json", entry: "start", language: "ja" }, "0.2.0");
    const existing = `# 作品固有ルール\n\n口調は丁寧に。\n\n${oldBlock}\n\n## 追記メモ\n`;
    const merged = mergeAiGuide(existing, newBlock);
    expect(merged).toContain("# 作品固有ルール\n\n口調は丁寧に。");
    expect(merged).toContain("## 追記メモ");
    expect(merged).toContain("version=0.2.0");
    expect(merged).not.toContain("version=0.1.0");
  });

  it("マーカーがない既存ファイルの末尾へ追記する", () => {
    const block = renderAiGuideBlock({ scenario: "scenario", assets: "assets", cast: "cast.json", entry: "start", language: "ja" }, "0.2.0");
    const merged = mergeAiGuide("# My Notes\n", block);
    expect(merged.startsWith("# My Notes\n\n<!-- liminalia:ai-guide")).toBe(true);
    expect(merged.endsWith("<!-- /liminalia:ai-guide -->\n")).toBe(true);
  });
});

describe("syncAiGuide と lim ai-guide", () => {
  it("AGENTS.md を生成・検査し、作者追記を壊さず更新できる", () => {
    const root = makeTempDir();
    const project = join(root, "game");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, "liminalia.json"),
      JSON.stringify({ id: "sample", title: "Sample", entry: "chapter1", paths: { scenario: "scripts", assets: "media", cast: "actors.json" } }),
    );

    const beforeCheck = syncAiGuide(project, { check: true });
    expect(beforeCheck.ok).toBe(false);
    expect(beforeCheck.files).toEqual([{ file: "AGENTS.md", status: "missing" }]);

    const created = syncAiGuide(project);
    expect(created.ok).toBe(true);
    expect(created.files).toEqual([{ file: "AGENTS.md", status: "created" }]);
    const agentsPath = join(project, "AGENTS.md");
    const first = readFileSync(agentsPath, "utf8");
    expect(first).toContain("`scripts/chapter1.lim`");
    expect(first).toContain("`actors.json`");
    expect(first).toContain("`media/`");

    // 同じ状態で再実行すれば unchanged、--check も ok
    expect(syncAiGuide(project).files).toEqual([{ file: "AGENTS.md", status: "unchanged" }]);
    expect(syncAiGuide(project, { check: true }).ok).toBe(true);

    // 作者がマーカー外へ追記しても --check は ok のまま
    writeFileSync(agentsPath, `# 作品メモ\n\n登場人物の口調ルール。\n\n${first}`);
    expect(syncAiGuide(project, { check: true }).ok).toBe(true);

    // マーカー内が古くなれば --check で outdated になり、再同期で作者メモを保ったまま最新化する
    const stale = readFileSync(agentsPath, "utf8").replace(/version=[^\s]+/, "version=0.0.1");
    writeFileSync(agentsPath, stale);
    const outdated = syncAiGuide(project, { check: true });
    expect(outdated.ok).toBe(false);
    expect(outdated.files).toEqual([{ file: "AGENTS.md", status: "outdated" }]);

    const updated = syncAiGuide(project);
    expect(updated.ok).toBe(true);
    expect(updated.files).toEqual([{ file: "AGENTS.md", status: "updated" }]);
    const refreshed = readFileSync(agentsPath, "utf8");
    expect(refreshed).toContain("# 作品メモ\n\n登場人物の口調ルール。");
    expect(refreshed).not.toContain("version=0.0.1");
  });

  it("--claude 指定時と既存 CLAUDE.md にマーカーがあるときに CLAUDE.md も同期する", () => {
    const root = makeTempDir();
    const project = join(root, "game");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "liminalia.json"), JSON.stringify({ id: "sample", title: "Sample", entry: "start", languages: ["en"] }));

    const created = syncAiGuide(project, { claude: true });
    expect(created.language).toBe("en");
    expect(created.files.map((f) => f.file)).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(readFileSync(join(project, "CLAUDE.md"), "utf8")).toContain("# Liminalia Project Guide for AI Agents");

    // すでに管理マーカーが入っている CLAUDE.md は --claude なしでも自動追従する
    const stale = readFileSync(join(project, "CLAUDE.md"), "utf8").replace(/version=[^\s]+/, "version=0.0.1");
    writeFileSync(join(project, "CLAUDE.md"), stale);
    const synced = syncAiGuide(project);
    expect(synced.files).toEqual([
      { file: "AGENTS.md", status: "unchanged" },
      { file: "CLAUDE.md", status: "updated" },
    ]);
  });

  it("lim new --ai でプロジェクトと一緒に AGENTS.md が作られ、CLI からも検査できる", () => {
    const root = makeTempDir();
    const project = join(root, "my-story");
    runNew(project, { blank: true, ai: true });
    expect(existsSync(join(project, "AGENTS.md"))).toBe(true);

    const check = spawnSync(process.execPath, [LIM, "ai-guide", project, "--check"], { encoding: "utf8" });
    expect(check.status).toBe(0);

    const enCheck = spawnSync(process.execPath, [LIM, "ai-guide", project, "--lang", "en", "--check"], { encoding: "utf8" });
    // 日本語で生成された AGENTS.md に対して --lang en --check は差分ありで 1 を返す
    expect(enCheck.status).toBe(1);
    expect(enCheck.stderr).toContain("out of date");
  });
});
