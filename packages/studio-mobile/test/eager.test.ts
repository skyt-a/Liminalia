import { describe, expect, it } from "vitest";
import { PROJECT_FILE_KINDS } from "@liminalia/project";
import { sep } from "node:path";
import { STUDIO_SHARED_FILE } from "../../studio/src/server/studio-state.ts";
import { eagerDirs, isEagerPath, STUDIO_SHARED_PATH } from "../src/sw/eager.ts";

/**
 * リネーム処理などで書き換え対象となる全プロジェクトファイル種別（@liminalia/project の PROJECT_FILE_KINDS）が、
 * モバイル / ブラウザ版のオープン時先行読み込み（eager）対象に含まれることを検証する。
 * 先行読み込みから漏れると書き込み途中にオンデマンド読み込みが発生してリトライ不能になる（過去に tests/*.limtest 漏れでシーン名変更が 409 になった回帰防止）。
 */

/** ファイル種別表記（`tests/` 配下の `.limtest` や `liminalia.json の entry` など）から検証用のサンプル相対パスを生成する。 */
function sample(pattern: string): string {
  if (pattern.startsWith("liminalia.json")) return "liminalia.json";
  return pattern.replace(/（.*$/, "").replace(/\*\*\//g, "sub/").replace(/\*/g, "x");
}

describe("スマホ版で先に読むファイル", () => {
  it("作品のファイルの種類はどれも先に読む", () => {
    const dirs = eagerDirs(null);
    const missing = Object.entries(PROJECT_FILE_KINDS)
      .map(([kind, pattern]) => ({ kind, path: sample(pattern) }))
      .filter(({ path }) => !isEagerPath(path, 1000, dirs));
    expect(missing).toEqual([]);
  });

  it("liminalia.json の paths で場所を変えたフォルダも先に読み、素材は先に読まない", () => {
    const dirs = eagerDirs(new TextEncoder().encode(JSON.stringify({ paths: { scenario: "./story/", lang: "i18n" } })));
    expect(isEagerPath("story/a.lim", 10, dirs)).toBe(true);
    expect(isEagerPath("i18n/en.json", 10, dirs)).toBe(true);
    expect(isEagerPath("tests/a.limtest", 10, dirs)).toBe(true);
    expect(isEagerPath("scenario/a.lim", 10, dirs)).toBe(false);
    expect(isEagerPath("assets/backgrounds/a.png", 10, dirs)).toBe(false);
    expect(isEagerPath("story/huge.lim", 5 * 1024 * 1024, dirs)).toBe(false);
  });

  it("制作画面の共有するデータ（.liminalia/shared.json）は先に読み、手元だけのものは読みに行かない", () => {
    const dirs = eagerDirs(null);
    expect(STUDIO_SHARED_PATH).toBe(STUDIO_SHARED_FILE.split(sep).join("/"));
    expect(isEagerPath(".liminalia/shared.json", 10, dirs)).toBe(true);
    expect(isEagerPath(".liminalia/studio.json", 10, dirs)).toBe(false);
  });
});
