import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { boundaryViolations, importsOf, STUDIO_APPS, publicClosure, NPM_PACKAGE_DIRS, ROOT } from "../public-boundary.mjs";

/** npm パッケージと VS Code 拡張が、配布対象外の Studio クライアントなどに依存しないことを確認する。 */

const tmpFile = (code) => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-boundary-"));
  const file = join(dir, "a.ts");
  writeFileSync(file, code);
  return file;
};

describe("公開する部品の境目", () => {
  it("公開する入口から、配布対象外の部品（Studio アプリなど）に届かない", () => {
    // 境界違反が検出された場合は、共通ロジックを公開側パッケージ（packages/editor や packages/screens 等）へ切り出すか、公開側からの import を解消する
    expect(boundaryViolations()).toEqual([]);
  });

  it("公開側には、拡張機能とプラグインを書く部品が入り、制作アプリは入らない", () => {
    const files = [...publicClosure().files].map((f) => relative(ROOT, f));
    for (const p of [...NPM_PACKAGE_DIRS, "vscode"]) expect(files.some((f) => f.startsWith(`packages/${p}/`)), p).toBe(true);
    for (const p of STUDIO_APPS) expect(files.filter((f) => f.startsWith(`packages/${p}/`)), p).toEqual([]);
  });

  it("型だけの読み込み、書き出し、動的な読み込みも拾い、コメントの中の例は拾わない", () => {
    const file = tmpFile(
      [
        'import type { A } from "@liminalia/studio/protocol";',
        'export { b } from "./b.ts";',
        "const c = await import(\"./c.ts\");",
        'import "./side.ts";',
        "type D = import(\"./d.ts\").D;",
        '// import { x } from "@liminalia/web";',
        '/* export * from "@liminalia/cli"; */',
        'const s = "// 文字列の中";',
        "const t = `/** @param {import(\"@liminalia/web\").Api} api */\\nimport x from \"@liminalia/cli\";`;",
      ].join("\n"),
    );
    expect(importsOf(file).sort()).toEqual(["./b.ts", "./c.ts", "./d.ts", "./side.ts", "@liminalia/studio/protocol"]);
  });

  it("相対の読み込みをたどって、届いた先を数える", () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-boundary-"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "a.ts"), 'import { b } from "./sub/b.ts";\n');
    writeFileSync(join(dir, "sub/b.ts"), 'export const b = 1;\nexport type { C } from "../c.ts";\n');
    writeFileSync(join(dir, "c.ts"), "export type C = number;\n");
    const { files } = publicClosure([join(dir, "a.ts")]);
    expect([...files].map((f) => relative(dir, f)).sort()).toEqual(["a.ts", "c.ts", "sub/b.ts"]);
  });
});
