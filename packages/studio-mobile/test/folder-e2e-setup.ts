import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Page } from "playwright-core";
import { browsers } from "../../web/test/e2e/harness.ts";

/** macOS の headless shell は Worker が OPFS フォルダを開くと終了するため、通常版 Chrome を一時プロファイルで使う。 */
export function folderBrowsers() {
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const path = process.env.LIMINALIA_CHROME ?? process.env.LIMINALIA_CHROMIUM;
  return browsers(path ?? (process.platform === "darwin" && existsSync(chrome) ? chrome : undefined));
}

/** デフォルトテンプレート一式をブラウザ内の OPFS テスト用フォルダへコピーして開く。 */
export async function openTestFolder(page: Page, port: number, changes: Record<string, string> = {}): Promise<void> {
  const root = resolve(import.meta.dirname, "../../../templates/default");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]);
  const files = walk(root).map((file) => ({ path: relative(root, file), data: readFileSync(file).toString("base64") }));
  await page.addInitScript(() => {
    (window as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });
  });
  await page.goto(`http://localhost:${port}/app/`);
  await page.evaluate(async ({ files, changes }) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });
    const put = async (path: string, data: Uint8Array) => {
      const parts = path.split("/"); const name = parts.pop()!; let current = dir;
      for (const part of parts) current = await current.getDirectoryHandle(part, { create: true });
      const stream = await (await current.getFileHandle(name, { create: true })).createWritable();
      await stream.write(data as unknown as BufferSource); await stream.close();
    };
    for (const file of files) await put(file.path, Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)));
    for (const [path, text] of Object.entries(changes)) await put(path, new TextEncoder().encode(text));
  }, { files, changes });
  await page.getByRole("button", { name: "PC のフォルダを開く" }).click();
  await page.waitForURL("**/__liminalia/studio", { timeout: 30_000 });
}
