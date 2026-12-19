import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appsUnder } from "../scripts/launch-services.ts";

/** macOS の LaunchServices 登録解除対象となる `.app` バンドル探索（scripts/launch-services.ts）の単体テスト。 */
describe("組み立てたアプリを探す", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("版のフォルダの下の .app を深さ 3 まで探し、.app の中は見ない", () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-ls-"));
    const app = (p: string) => mkdirSync(join(dir, p, "Contents", "MacOS"), { recursive: true });
    app("0.1.21/mac-arm64/Liminalia Studio.app");
    app("0.1.21/mac-x64/Liminalia Studio.app");
    app("0.1.21/Liminalia-Studio-0.1.21-mac-arm64.zip.parts/Liminalia Studio.app");
    app("0.1.21/mac-arm64/Liminalia Studio.app/Contents/Frameworks/Helper.app");
    app("a/b/c/d/Too Deep.app");
    writeFileSync(join(dir, "0.1.21", "Liminalia-Studio-0.1.21-mac-arm64.zip"), "");
    const found = appsUnder(dir).map((p) => p.slice(dir.length + 1)).sort();
    expect(found).toEqual(["0.1.21/Liminalia-Studio-0.1.21-mac-arm64.zip.parts/Liminalia Studio.app", "0.1.21/mac-arm64/Liminalia Studio.app", "0.1.21/mac-x64/Liminalia Studio.app"]);
    expect(appsUnder(join(dir, "nothing"))).toEqual([]);
  });
});
