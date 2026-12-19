import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProject } from "@liminalia/project";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginImports } from "../src/node.ts";

let dir: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** `import.tyrano.profile` がプロジェクト内パッケージを参照するテスト用プロジェクトを生成する（ロード時にマーカーファイルを書き出す）。 */
function project(): { root: string; mark: string } {
  dir = mkdtempSync(join(tmpdir(), "liminalia-plugin-imports-"));
  const root = join(dir, "game");
  const mark = join(dir, "ran.txt");
  mkdirSync(join(root, "profile"), { recursive: true });
  writeFileSync(join(root, "liminalia.json"), JSON.stringify({ id: "sample", title: "作品", entry: "start", import: { tyrano: { profile: "./profile" } } }));
  writeFileSync(join(root, "profile", "package.json"), JSON.stringify({ name: "profile", type: "module", exports: { "./import": "./import.mjs" } }));
  writeFileSync(join(root, "profile", "import.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "ran");\nexport default { tags: {} };\n`);
  return { root, mark };
}

describe("作品の取り込み設定（import.tyrano.profile）", () => {
  it("ふだんは読み込む", async () => {
    const { root, mark } = project();
    const got = await loadPluginImports(loadProject(root));
    expect(got.some((p) => p.dir === join(root, "profile"))).toBe(true);
    expect(existsSync(mark)).toBe(true);
  });

  it("AI の作業コピーを調べる子（LIMINALIA_AGENT_PLUGINS がある）では、作品の中のコードを読み込まない", async () => {
    const { root, mark } = project();
    vi.stubEnv("LIMINALIA_AGENT_PLUGINS", "[]");
    const got = await loadPluginImports(loadProject(root));
    expect(got.some((p) => p.dir === join(root, "profile"))).toBe(false);
    expect(existsSync(mark)).toBe(false);
  });
});
