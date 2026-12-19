import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * プラグインの import 境界テスト。npm に公開するのは @liminalia/sdk と @liminalia/cli のみであるため、
 * 同梱プラグイン、サンプル、ドキュメント内のコード例は @liminalia/sdk の公開エントリポイントとテスト用ヘルパー @liminalia/cli/testing のみを import できる。
 * @liminalia/sdk 自体は実行時依存を持たず、エンジン内部パッケージからは型（import type）のみを参照する（実体は host.ts 経由で注入する）。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const ALLOWED = new Set([
  "@liminalia/sdk",
  "@liminalia/sdk/std",
  "@liminalia/sdk/web",
  "@liminalia/sdk/studio",
  "@liminalia/sdk/studio-server",
  "@liminalia/sdk/import",
  "@liminalia/cli/testing",
]);
const SPECIFIER = /(?:from\s+|import\(\s*|^import\s+)["'](@liminalia\/[^"']+)["']/gm;

function sources(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(ts|mts|js|mjs)$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const specifiers = (text: string) => [...text.matchAll(SPECIFIER)].map((m) => m[1] as string);

describe("プラグインが読む名前", () => {
  it("同梱のプラグインと見本は sdk の入口と @liminalia/cli/testing だけを読む", () => {
    const files = ["plugins", "examples"].flatMap((d) => sources(join(ROOT, d)));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.flatMap((f) => specifiers(readFileSync(f, "utf8")).filter((s) => !ALLOWED.has(s)).map((s) => `${relative(ROOT, f)}: ${s}`));
    expect(offenders).toEqual([]);
  });

  // docs/ は公開用ミラーには含まれないため、存在しない環境ではスキップする
  const DOCS = ["docs/plugins.md", "docs/cast-editor.md"];
  it.skipIf(!existsSync(join(ROOT, DOCS[0] as string)))("プラグインの資料の例は sdk の入口と @liminalia/cli/testing だけを読む", () => {
    for (const doc of DOCS) {
      const blocks = [...readFileSync(join(ROOT, doc), "utf8").matchAll(/```(?:ts|js|typescript|javascript)\n([\s\S]*?)```/g)].map((m) => m[1] as string);
      const offenders = blocks.flatMap(specifiers).filter((s) => !ALLOWED.has(s));
      expect(offenders, doc).toEqual([]);
    }
  });

  it("sdk は依存を持たず、エンジンのパッケージを値として読まない", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "packages/sdk/package.json"), "utf8")) as Record<string, unknown>;
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.peerDependencies ?? {}).toEqual({});
    for (const f of sources(join(ROOT, "packages/sdk/src"))) {
      // import / export 文を走査し、@liminalia/* からの参照がすべて type 修飾付きであることを確認する
      for (const m of readFileSync(f, "utf8").matchAll(/^(import|export)\s+(type\s+)?[^;]*?from\s+["'](@liminalia\/[^"']+)["']/gms)) {
        expect(m[2], `${relative(ROOT, f)}: ${m[3]}`).toBeDefined();
      }
    }
  });
});
