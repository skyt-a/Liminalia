import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { textFiles } from "../src/workcopy.ts";

/**
 * 作業コピー作成時にベースとして読み込むプロジェクト内テキストファイルの列挙テスト。
 * サブプロジェクト（動画生成ツール等）配下の node_modules には数万ファイルが含まれることがあり、
 * タスク開始のたびに走査するとサーバーが長時間ブロックするため除外対象を検証する。
 */
let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function project(files: readonly string[]): string {
  dir = mkdtempSync(join(tmpdir(), "liminalia-textfiles-"));
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), "x");
  }
  return dir;
}

describe("作品の本文のファイル", () => {
  it("作品の文字のファイルだけを数える（素材のフォルダと、文字でないファイルは入れない）", () => {
    const root = project(["scenario/start.lim", "cast.json", "liminalia.json", "assets/backgrounds/a.svg", "assets/backgrounds/a.png", "scenario/memo.bin"]);
    expect(textFiles(root)).toEqual(["cast.json", "liminalia.json", "scenario/start.lim"]);
  });

  it("作品の先頭の node_modules、.git、dist、exports は、これまでどおり数えない", () => {
    const root = project(["scenario/start.lim", "node_modules/a/index.js", ".git/x.json", "dist/index.html", "exports/a.json"]);
    expect(textFiles(root)).toEqual(["scenario/start.lim"]);
  });

  it("入れ子の node_modules と .git（作品の中の別の仕組みが持つもの）は数えない。その仕組みの本文は数える", () => {
    const root = project(["scenario/start.lim", "movie/src/scene.ts", "movie/package.json", "movie/node_modules/react/index.js", "movie/node_modules/react/package.json", "tools/a/b/node_modules/y.json", "tools/.git/z.json"]);
    expect(textFiles(root)).toEqual(["movie/package.json", "movie/src/scene.ts", "scenario/start.lim"]);
  });

  it("plugins の中の node_modules は数える（プラグインが動くために要る。作業コピーのチェックでプラグインが動く）", () => {
    const root = project(["plugins/x/commands.js", "plugins/x/node_modules/dep/index.js", "plugins/x/node_modules/dep/package.json", "plugins/x/node_modules/dep/.git/y.json"]);
    expect(textFiles(root)).toEqual(["plugins/x/commands.js", "plugins/x/node_modules/dep/index.js", "plugins/x/node_modules/dep/package.json"]);
  });
});
