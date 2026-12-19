import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { entryLinks, resetLink } from "../src/app/entry-links.ts";

/** エントリ画面フッターのライセンス・プライバシーポリシーリンクおよびリセット導線のテスト（監査 W-4・W-8）。 */
const SITE = "https://liminalia.skyta.dev";
const PAGES = resolve(import.meta.dirname, "../../../site/src/pages");

describe("entryLinks", () => {
  for (const english of [false, true]) {
    it(english ? "英語は英語のページへ" : "日本語は日本語のページへ", () => {
      const links = entryLinks(english);
      expect(links).toHaveLength(3);
      for (const link of links.filter((l) => l.href.startsWith("https://"))) {
        const path = new URL(link.href).pathname;
        expect(link.href.startsWith(`${SITE}/`)).toBe(true);
        expect(path.startsWith("/en/")).toBe(english);
        // リンク先のページが公式サイトのソースツリー上に実在することを確認する
        expect(existsSync(`${PAGES}${path}.astro`)).toBe(true);
        // 外部・別ページは新規タブかつ rel="noopener" で開き、遷移先から元ウィンドウを操作させない
        expect(link.target).toBe("_blank");
        expect(link.rel).toBe("noopener");
      }
      expect(links.map((l) => l.href)).toContain("/THIRD-PARTY-NOTICES.txt");
      expect(links.map((l) => l.href)).toContain("/LICENSE.txt");
      expect(links.map((l) => l.href).filter((h) => h.endsWith("/privacy"))).toHaveLength(1);
      for (const l of links) expect(l.label).not.toMatch(/[・·]/);
    });
  }

  it("保存を消す画面は同じオリジンの /reset（Worker が出す。Service Worker は通さない）", () => {
    for (const english of [false, true]) {
      expect(resetLink(english).href).toBe("/reset");
      expect(resetLink(english).label).not.toMatch(/[・·]/);
    }
  });
});
