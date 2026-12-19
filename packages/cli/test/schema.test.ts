import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCheck } from "../src/commands/check.ts";
import { runI18n } from "../src/commands/i18n.ts";
import { runNew } from "../src/commands/new.ts";
import { SCHEMA_BASE_URL, schemaUrl } from "../src/schema-url.ts";

/** 設定ファイル用の JSON Schema が site/public/schemas/ に配置され、lim new と lim i18n が生成する JSON の先頭に $schema が付与されることを検証する。 */

const REPO = resolve(import.meta.dirname, "../../..");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "liminalia-schema-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function quietly<T>(run: () => T): T {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    return run();
  } finally {
    log.mockRestore();
  }
}

async function quietAsync<T>(run: () => Promise<T>): Promise<T> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    return await run();
  } finally {
    log.mockRestore();
  }
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("$schema", () => {
  it("サイトの置き場は packages/project/schemas と同じ名前", () => {
    expect(SCHEMA_BASE_URL).toBe("https://liminalia.skyta.dev/schemas/");
    for (const name of ["liminalia", "cast", "lang"] as const) expect(readdirSync(join(REPO, "packages/project/schemas"))).toContain(schemaUrl(name).slice(SCHEMA_BASE_URL.length));
  });

  it("lim new は liminalia.json と cast.json の先頭に $schema を書く（白紙も）。検査は通る", async () => {
    for (const [name, o] of [["sample", {}], ["blank", { blank: true }]] as const) {
      const dir = join(root, name);
      quietly(() => runNew(dir, { title: "見本", ...o }));
      const config = json(join(dir, "liminalia.json"));
      expect(Object.keys(config)[0]).toBe("$schema");
      expect(config.$schema).toBe(schemaUrl("liminalia"));
      const cast = json(join(dir, "cast.json"));
      expect(Object.keys(cast)[0]).toBe("$schema");
      expect(cast.$schema).toBe(schemaUrl("cast"));
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        expect(await runCheck(dir, true)).toBe(true);
        const out = JSON.parse(log.mock.calls.map((c) => String(c[0])).join("\n")) as { diagnostics: { code: string; message: string }[] };
        expect(out.diagnostics.filter((d) => d.message.includes("$schema"))).toEqual([]);
      } finally {
        log.mockRestore();
      }
    }
  });

  it("lim i18n が作る訳のファイルにも書き、合わせ直しても残す（作品が書いたものはそのまま）", async () => {
    const dir = join(root, "game");
    quietly(() => runNew(dir, { title: "見本" }));
    await quietAsync(() => runI18n(dir, "en"));
    const lang = join(dir, "lang", "en.json");
    expect(Object.keys(json(lang))[0]).toBe("$schema");
    expect(json(lang).$schema).toBe(schemaUrl("lang"));
    writeFileSync(lang, JSON.stringify({ ...json(lang), $schema: "../schemas/lang.schema.json" }, null, 2));
    await quietAsync(() => runI18n(dir, "en"));
    expect(json(lang).$schema).toBe("../schemas/lang.schema.json");
  });

  it("サイトの下ごしらえが packages/project/schemas を public/schemas に写す", () => {
    const out = join(root, "schemas");
    execFileSync(process.execPath, [join(REPO, "site/scripts/prepare-schemas.mjs"), out]);
    for (const name of readdirSync(join(REPO, "packages/project/schemas"))) {
      expect(readFileSync(join(out, name), "utf8")).toBe(readFileSync(join(REPO, "packages/project/schemas", name), "utf8"));
    }
  });
});
