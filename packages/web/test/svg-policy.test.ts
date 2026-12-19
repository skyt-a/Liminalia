import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SVG アセット配信時に付与する CSP（ドキュメントとして直接開いても内部スクリプトを実行させない設定）が、
 * 開発サーバー、デスクトップ版の liminalia:// プロトコル、モバイル版の Service Worker で統一されていることを検証する。
 * デスクトップ版は Electron ランタイム外では直接実行できないためソース上の定義を検証し、開発サーバーの応答ヘッダーと @image のスクリプト無効化は e2e/svg-image.test.ts で検証する。
 */

const PACKAGES = resolve(import.meta.dirname, "../..");
const source = (file: string) => readFileSync(resolve(PACKAGES, file), "utf8");
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

describe("SVG の応答の CSP", () => {
  it("開発サーバー、デスクトップ版、スマホ版が同じ値を付ける", () => {
    expect(source("web/vite.config.ts")).toContain(`const SVG_CSP = "${POLICY}";`);
    expect(source("desktop/main.cjs")).toContain(`const SVG_CSP = "${POLICY}";`);
    expect(source("studio-mobile/src/sw/index.ts")).toContain(`headers.set("Content-Security-Policy", "${POLICY}")`);
  });

  it("デスクトップ版の liminalia:// は、ファイルを返すすべての所で SVG に CSP を付ける", () => {
    const main = source("desktop/main.cjs");
    const handler = /function serve\(\) \{\n([\s\S]*?)\n\}\n/.exec(main)?.[1] ?? "";
    const returns = handler.split("\n").filter((l) => /return .*serve(File|Encrypted)\(/.test(l));
    expect(returns.length).toBeGreaterThanOrEqual(3);
    for (const line of returns) expect(line, line.trim()).toMatch(/return withSvgPolicy\(file, /);
  });
});
