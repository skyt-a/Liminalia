import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { importPlaytestKnowledge } from "../src/main/playtest-knowledge.ts";

it("imports bounded prior-project excerpts and reading notes without following links", async () => {
  const root = await mkdtemp(join(tmpdir(), "liminalia-prior-"));
  try {
    const project = join(root, "project");
    const outside = join(root, "outside");
    await mkdir(join(project, "story"), { recursive: true });
    await mkdir(outside);
    await mkdir(join(project, ".liminalia"));
    await writeFile(join(project, "liminalia.json"), JSON.stringify({ paths: { scenario: "story" } }));
    await writeFile(join(project, "story", "start.lim"), "The key was hidden in the garden.");
    await writeFile(join(project, "story", "binary.txt"), Buffer.from([0, 1, 2]));
    await writeFile(join(project, "story", ".hidden.md"), "Hidden note");
    await writeFile(join(outside, "private.md"), "Outside content");
    await symlink(join(outside, "private.md"), join(project, "story", "linked.md"), "file");
    await symlink(outside, join(project, "story", "linked-folder"), process.platform === "win32" ? "junction" : "dir");
    const records = join(project, ".liminalia", "playtests.json");
    await writeFile(records, JSON.stringify({ runs: [{ pages: [{ text: "Full raw pages" }], handoffs: [{ summary: "A lost key" }], memo: [{ text: "A spare key" }] }] }));
    expect(await importPlaytestKnowledge(records, "file")).toContain("A spare key");
    const content = await importPlaytestKnowledge(project, "project");
    expect(content).toContain("The key was hidden in the garden.");
    expect(content).toContain("A lost key");
    expect(content).not.toMatch(/Hidden note|Outside content|Full raw pages|binary\.txt/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
