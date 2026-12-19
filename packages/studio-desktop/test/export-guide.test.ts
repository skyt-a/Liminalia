import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPORT_CHANNELS } from "../src/shared/export-api.ts";
import { GUIDE_PAGES, guidesFor } from "../src/shared/export-guide.ts";

/** エクスポート完了画面に表示する公開・配布手順ガイド判定（src/shared/export-guide.ts）の単体テスト。 */
describe("書き出しのあとの公開の手引き", () => {
  it("ブラウザ版には Web で公開する手引き、Mac、Windows、Linux 版には配る手引きを出す", () => {
    expect(guidesFor(["/p/dist/browser/story"])).toEqual(["web"]);
    expect(guidesFor(["/p/dist/browser/story.zip"])).toEqual(["web"]);
    expect(guidesFor(["/p/dist/mac/2026-11-08_1200/Story.app", "C:\\p\\dist\\windows\\2026\\story.zip"])).toEqual(["desktop"]);
    expect(guidesFor(["/p/dist/browser/story", "/p/dist/linux/x/story.tar.gz"])).toEqual(["web", "desktop"]);
    expect(guidesFor(["/p/dist/android/app.apk"])).toEqual([]);
  });

  it("手引きはサイトにある頁（日本語と英語）を指し、書き出しの画面から開ける", () => {
    const content = resolve(import.meta.dirname, "../../../site/src/content");
    for (const path of Object.values(GUIDE_PAGES)) {
      const [section, page] = path.split("/").filter(Boolean);
      const file = (lang: string) => join(content, lang, section!, `${section === "tutorial" ? "10-" : ""}${page}.md`);
      expect(existsSync(file("")), path).toBe(true);
      expect(existsSync(file("en")), path).toBe(true);
    }
    expect(EXPORT_CHANNELS).toContain("openGuide");
  });
});
