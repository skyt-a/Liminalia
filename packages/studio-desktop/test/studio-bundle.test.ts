import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STD_PLUGIN, type Project } from "@liminalia/project";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { STUDIO_BUNDLES } from "../src/shared/studio-bundle.ts";
import { studioBundles } from "../src/engine/studio-bundle.ts";

let root: string;
const bundles = (...extra: string[]) => studioBundles({ plugins: [STD_PLUGIN, ...extra] } as Project, root);
beforeEach(() => {
  vi.stubEnv("LIMINALIA_STUDIO_SOLID_DEV", "0");
  root = mkdtempSync(join(tmpdir(), "studio-bundle-"));
  for (const [name, entry] of Object.entries(STUDIO_BUNDLES)) {
    mkdirSync(join(root, name, "assets"), { recursive: true });
    writeFileSync(join(root, name, entry.html), name);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("同梱の HTML を対象の編集画面と埋め込みプレビューだけで使う", () => {
  const render = (url: string) => bundles().map((plugin) => {
    const hook = plugin.transformIndexHtml as { handler(html: string, ctx: { path: string; originalUrl: string }): string | undefined };
    return hook.handler("", { path: new URL(url, "http://localhost").pathname, originalUrl: url });
  }).filter(Boolean);
  expect(render(STUDIO_PAGE + "?desktop=1")).toEqual(["editor"]);
  expect(render("/?studio=1")).toEqual(["preview"]);
  for (const path of ["/", "/?play=1", "/?studio=1&lan=1", STUDIO_PAGE + "?lan=1", STUDIO_PAGE + "/extra"]) expect(render(path)).toEqual([]);
});

it("作品固有のコマンドと Studio 拡張を通常の経路で読み込む", () => {
  const dir = join(root, "plugin");
  mkdirSync(dir);
  const manifest = join(dir, "package.json");
  writeFileSync(manifest, JSON.stringify({ exports: { "./web": "./web.js" } }));
  expect(bundles(dir).map((p) => p.name)).toEqual(["liminalia-desktop-editor"]);
  writeFileSync(manifest, JSON.stringify({ exports: { "./studio": "./studio.js" } }));
  expect(bundles(dir)).toEqual([]);
  vi.stubEnv("LIMINALIA_STUDIO_SOLID_DEV", "1");
  expect(bundles().map((p) => p.name)).toEqual(["liminalia-desktop-preview"]);
});
