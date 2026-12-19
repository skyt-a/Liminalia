import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFromTyrano } from "../src/commands/import.ts";
import { createFromStory } from "../src/commands/import-story.ts";
import { McpServer } from "../src/commands/mcp.ts";
import { runNew } from "../src/commands/new.ts";

/**
 * 「AI を使う」設定はデスクトップ版 Studio の新規プロジェクト作成ダイアログでのみ確認する（docs/design/ai-mode.md 第 18 章）。
 * lim new（MCP の create_project 経由を含む）やインポートでの作成時は確認せず有効のままとし、ローカル設定（.liminalia/studio.json）を生成しない。
 * 配布テンプレート内に作成者の .liminalia/studio.json（AI 無効設定など）が含まれていても、lim new は .liminalia ディレクトリをコピーしない。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const TYRANO_FIXTURE = resolve(import.meta.dirname, "../../ks-import/test/fixtures/builder-project");
const INK_FIXTURE = resolve(import.meta.dirname, "../../story-import/test/fixtures/lighthouse.ink");
let base: string;

/** ローカル設定（.liminalia/studio.json）が存在しないか、"ai" キーが含まれていないことを確認する。 */
function hasNoAiMark(project: string): boolean {
  const file = join(project, ".liminalia", "studio.json");
  return !existsSync(file) || !("ai" in (JSON.parse(readFileSync(file, "utf8")) as object));
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "liminalia-new-ai-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("lim new は「AI を使う」を聞かず、入のまま作る", () => {
  it("作った作品に、手元の設定（.liminalia/studio.json）は無い（無ければ入）", () => {
    const dest = join(base, "game");
    runNew(dest, { title: "星の見本" });
    expect(existsSync(join(dest, "liminalia.json"))).toBe(true);
    expect(existsSync(join(dest, ".liminalia", "studio.json"))).toBe(false);
    expect(hasNoAiMark(dest)).toBe(true);
  });

  it("切の印の入ったひな形（作者の手元の設定）から作っても、印は写さない", () => {
    const tpl = join(base, "tpl");
    cpSync(TEMPLATE, tpl, { recursive: true });
    mkdirSync(join(tpl, ".liminalia"), { recursive: true });
    writeFileSync(join(tpl, ".liminalia", "studio.json"), JSON.stringify({ ai: { enabled: false } }));
    const dest = join(base, "game");
    runNew(dest, { title: "星の見本", template: tpl });
    expect(existsSync(join(dest, "liminalia.json"))).toBe(true);
    expect(existsSync(join(dest, ".liminalia", "studio.json"))).toBe(false);
  });

  it("インポートで作っても（TyranoScript、Ink など）、聞かずに入のまま（制作アプリのダイアログを通らない lim new --from-* と同じ道）", async () => {
    const tyrano = join(base, "from-tyrano");
    await createFromTyrano(tyrano, { source: TYRANO_FIXTURE });
    expect(existsSync(join(tyrano, "liminalia.json"))).toBe(true);
    expect(hasNoAiMark(tyrano)).toBe(true);
    const ink = join(base, "from-ink");
    await createFromStory("ink", ink, { source: INK_FIXTURE });
    expect(existsSync(join(ink, "liminalia.json"))).toBe(true);
    expect(hasNoAiMark(ink)).toBe(true);
  }, 120_000);

  it("MCP の create_project（lim new を呼ぶ）で作っても、聞かずに入のまま", async () => {
    const server = new McpServer([base]);
    try {
      const r = (await server.handle({ id: 1, method: "tools/call", params: { name: "create_project", arguments: { name: "by-mcp", title: "星の見本" } } })) as { result: { isError?: boolean } };
      expect(r.result.isError).not.toBe(true);
      expect(existsSync(join(base, "by-mcp", "liminalia.json"))).toBe(true);
      expect(hasNoAiMark(join(base, "by-mcp"))).toBe(true);
    } finally {
      server.close();
    }
  }, 120_000);
});
