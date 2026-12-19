import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { siteIds, writeVerificationFiles } from "../site-ids.mjs";

it("サイト運用設定がないときは解析を無効にし、所有確認ファイルを作らない", () => {
  const dir = mkdtempSync(join(tmpdir(), "site-ids-"));
  try {
    const file = pathToFileURL(join(dir, "website.json"));
    const out = pathToFileURL(join(dir, "dist") + sep);
    const empty = siteIds(file);
    expect(empty).toEqual({});
    writeVerificationFiles(out, empty);
    expect(existsSync(out)).toBe(false);

    mkdirSync(out);
    const settings = { analytics: "example-analytics", indexNow: "example-index", bing: "example-bing" };
    writeFileSync(file, JSON.stringify(settings));
    writeVerificationFiles(out, siteIds(file));
    expect(readFileSync(new URL("example-index.txt", out), "utf8").trim()).toBe(settings.indexNow);
    expect(readFileSync(new URL("BingSiteAuth.xml", out), "utf8")).toContain("<user>example-bing</user>");
    writeFileSync(file, JSON.stringify({ ...settings, indexNow: "../forbidden" }));
    expect(() => siteIds(file)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
