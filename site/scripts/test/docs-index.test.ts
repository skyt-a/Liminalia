import { describe, expect, it } from "vitest";
import { DOC_GROUPS } from "../../src/data/docs.ts";
import { SPEC_CHAPTERS, SPEC_GROUPS, specToMarkdown } from "../../src/data/specs/index.ts";

/**
 * 仕様と技術資料（site/src/data/specs/）の章構成とデータ整合性を検証する。
 * Markdown コレクション（docs/*.md）ではなく TypeScript の構造化データを単一の定義元とする。
 */
describe("仕様と技術資料の構造化データ", () => {
  it("6 区分 16 章が重複なく定義され、DOC_GROUPS と一致する", () => {
    expect(SPEC_GROUPS).toHaveLength(6);
    expect(SPEC_CHAPTERS).toHaveLength(16);
    const ids = SPEC_CHAPTERS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(DOC_GROUPS.flatMap((g) => g.items.map((x) => x.id))).toEqual(ids);
  });

  it("すべての章と節に日英のタイトル、要約、パッケージ、一意のアンカー ID がある", () => {
    for (const ch of SPEC_CHAPTERS) {
      expect(ch.title.ja.trim(), `${ch.id} title.ja`).not.toBe("");
      expect(ch.title.en.trim(), `${ch.id} title.en`).not.toBe("");
      expect(ch.summary.ja.trim(), `${ch.id} summary.ja`).not.toBe("");
      expect(ch.summary.en.trim(), `${ch.id} summary.en`).not.toBe("");
      expect(ch.lead.ja.trim(), `${ch.id} lead.ja`).not.toBe("");
      expect(ch.lead.en.trim(), `${ch.id} lead.en`).not.toBe("");
      expect(ch.packages.length, `${ch.id} packages`).toBeGreaterThan(0);
      expect(ch.sections.length, `${ch.id} sections`).toBeGreaterThanOrEqual(2);

      // 文言規約: 日本語の見出しや要約に区切りの中点「・」を含めない
      expect(ch.title.ja, `${ch.id} title.ja middot`).not.toMatch(/[・·]/);
      expect(ch.summary.ja, `${ch.id} summary.ja middot`).not.toMatch(/[・·]/);

      const slugs = new Set<string>();
      for (const sec of ch.sections) {
        expect(sec.id, `${ch.id}#${sec.id}`).toMatch(/^[a-z0-9-]+$/);
        expect(slugs.has(sec.id), `duplicate slug ${ch.id}#${sec.id}`).toBe(false);
        slugs.add(sec.id);
        expect(sec.title.ja, `${ch.id}#${sec.id} middot`).not.toMatch(/[・·]/);
        for (const sub of sec.subsections ?? []) {
          expect(sub.id, `${ch.id}#${sub.id}`).toMatch(/^[a-z0-9-]+$/);
          expect(slugs.has(sub.id), `duplicate slug ${ch.id}#${sub.id}`).toBe(false);
          slugs.add(sub.id);
          expect(sub.title.ja, `${ch.id}#${sub.id} middot`).not.toMatch(/[・·]/);
        }
      }
    }
  });

  it("すべての章から日英の機械可読 Markdown を生成できる", () => {
    for (const ch of SPEC_CHAPTERS) {
      const ja = specToMarkdown(ch, "ja");
      const en = specToMarkdown(ch, "en");
      expect(ja.startsWith(`# ${ch.title.ja}\n`)).toBe(true);
      expect(en.startsWith(`# ${ch.title.en}\n`)).toBe(true);
      expect(ja.length).toBeGreaterThan(300);
      expect(en.length).toBeGreaterThan(300);
    }
  });
});
