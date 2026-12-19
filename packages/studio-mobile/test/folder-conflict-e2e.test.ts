import type { Server } from "node:http";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { e2e } from "../../web/test/e2e/harness.ts";
import { serve } from "../scripts/serve.ts";
import { folderBrowsers } from "./folder-e2e-setup.ts";

const port = 4319;
const initial = "# start\n最初の本文です。\n";
const historyFile = "20261219-080000-000.lim";

async function prepare(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("liminalia.studio.tourDone", "1");
    Object.assign(window, {
      showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle("novel"),
    });
  });
  await page.goto(`http://localhost:${port}/app/?choose=1`);
  const choose = page.getByRole("button", { name: "PC のフォルダを開く" });
  await choose.waitFor();
  await page.evaluate(async ({ initial, historyFile }) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });
    const scripts = await root.getDirectoryHandle("scenario", { create: true });
    const meta = await root.getDirectoryHandle(".liminalia", { create: true });
    const history = await meta.getDirectoryHandle("history", { create: true });
    const original = await history.getDirectoryHandle("start", { create: true });
    for (const [dir, file, content] of [
      [root, "liminalia.json", JSON.stringify({ id: "rename-e2e", title: "改名テスト", entry: "start" })],
      [scripts, "start.lim", initial],
      [original, historyFile, "旧版"],
    ] as const) {
      const writer = await (await dir.getFileHandle(file, { create: true })).createWritable();
      await writer.write(content);
      await writer.close();
    }
  }, { initial, historyFile });
  await choose.click();
  await page.locator(".cm-content").first().waitFor({ timeout: 30_000 });
}

describe.skipIf(!e2e)("フォルダでのシナリオ改名（ブラウザ E2E）", { timeout: 60_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.close();
  });

  it.each([
    ["通常の改名で本文と開始ファイルの設定を移す", "normal"],
    ["改名先を作れないときは旧原稿と開始ファイルの設定を残す", "destination"],
    ["履歴の削除に失敗しても開始ファイルの本文を失わない", "history"],
  ] as const)("%s", async (_, mode) => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await prepare(page);
      const result = await page.evaluate(async ({ mode, historyFile }) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel");
        const scripts = await root.getDirectoryHandle("scenario");
        if (mode === "destination") await scripts.getDirectoryHandle("after.lim", { create: true });
        // 旧履歴の削除だけを失敗させ、本文を移した後のエラーを実際の OPFS で起こす。
        let lock: FileSystemWritableFileStream | undefined;
        if (mode === "history") {
          const meta = await root.getDirectoryHandle(".liminalia");
          const history = await meta.getDirectoryHandle("history");
          const original = await history.getDirectoryHandle("start");
          lock = await (await original.getFileHandle(historyFile)).createWritable({ keepExistingData: true });
        }
        try {
          const response = await fetch("/__liminalia/studio/api/files/rename", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: "start", to: "after" }),
          });
          const { problem } = await (await fetch("/__mobile/saving")).json();
          const config = await (await root.getFileHandle("liminalia.json")).getFile();
          const { entry } = JSON.parse(await config.text());
          const files: Record<string, string> = {};
          for await (const [name, handle] of scripts as unknown as AsyncIterable<[string, FileSystemHandle]>) {
            if (handle.kind === "file") files[name] = await (await (await scripts.getFileHandle(name)).getFile()).text();
          }
          return { ok: response.ok, problem, files, entry };
        } finally {
          await lock?.abort();
        }
      }, { mode, historyFile });
      // 仮想ファイルシステムの応答とは別に、フォルダ上で参照先の原稿が読めることを検証する。
      expect(result.files[result.entry + ".lim"]).toBe(initial);
      if (mode === "normal") {
        expect(result.ok).toBe(true);
        expect(result.problem).toBeNull();
        expect(result.entry).toBe("after");
        expect(result.files).not.toHaveProperty(["start.lim"]);
      } else {
        expect(!result.ok || !!result.problem).toBe(true);
        if (mode === "destination") expect(result.entry).toBe("start");
      }
    } finally {
      await context.close();
    }
  });
});
