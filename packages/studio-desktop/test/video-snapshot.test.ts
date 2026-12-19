import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { videoSnapshot } from "../src/engine/video-snapshot.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test("録画中の変更は写しに入らず、分割録画の再開も同じ写しを使う", async () => {
  const dir = mkdtempSync(join(tmpdir(), "video-snapshot-test-")); dirs.push(dir);
  const root = join(dir, "project"); mkdirSync(join(root, "scenario"), { recursive: true });
  writeFileSync(join(root, "liminalia.json"), JSON.stringify({ id: "sample", title: "sample", entry: "start" }));
  writeFileSync(join(root, "scenario/start.lim"), "before");
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets/image.png"), "old image");
  mkdirSync(join(root, "node_modules/font"), { recursive: true });
  writeFileSync(join(root, "node_modules/font/font.woff2"), "old font");
  const out = join(root, "dist/video");
  const first = await videoSnapshot(root, out, true, false);
  writeFileSync(join(root, "scenario/start.lim"), "after");
  writeFileSync(join(root, "assets/image.png"), "new image");
  writeFileSync(join(root, "node_modules/font/font.woff2"), "new font");
  expect(readFileSync(join(first.root, "scenario/start.lim"), "utf8")).toBe("before");
  expect(readFileSync(join(first.root, "assets/image.png"), "utf8")).toBe("old image");
  expect(readFileSync(join(first.root, "node_modules/font/font.woff2"), "utf8")).toBe("old font");
  expect(await videoSnapshot(root, out, true, true)).toMatchObject({ root: first.root });
  await expect(videoSnapshot(root, out, true, false)).rejects.toThrow();
  await first.cleanup();
  expect(readFileSync(join(first.root, "scenario/start.lim"), "utf8")).toBe("before");
});

test("単一動画用の写しは終了後に削除できる", async () => {
  const dir = mkdtempSync(join(tmpdir(), "video-snapshot-test-")); dirs.push(dir);
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ id: "sample", title: "sample", entry: "start" }));
  const shot = await videoSnapshot(dir, join(dir, "dist/video.mp4"), false, false);
  await shot.cleanup();
  expect(() => readFileSync(join(shot.root, "liminalia.json"))).toThrow();
});
