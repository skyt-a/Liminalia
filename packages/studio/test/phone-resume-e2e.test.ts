import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// スマートフォン接続は LAN 共有プロキシ（studio-desktop の lan.ts）を経由するため、プロキシヘッダを付与して単一オリジン構成を再現する
import { expect, it } from "vitest";
import { browsers, e2e, startProject } from "../../web/test/e2e/harness.ts";

it.skipIf(!e2e)("スマホは切断中の変更を受け直し、タブが破棄されても編集中の行へ戻る", async () => {
  const project = await startProject({ scenario: { start: "最初の本文。\n@stop", chapter: "編集中の本文。\n別の行。\n最後の行。\n@stop" } });
  const opened = await browsers();
  try {
    for (const { browser, name } of opened) {
      const context = await browser.newContext({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      let scripts = 0;
      let connections = 0;
      page.on("request", req => {
        if (req.resourceType() === "script" && req.frame() === page.mainFrame()) scripts++;
        if (req.url().includes("/api/events?")) connections++;
      });
      await page.goto(project.studioUrl + "__liminalia/studio?lan=1", { waitUntil: "commit" });
      await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor);
      await expect.poll(() => connections).toBe(1);
      expect(scripts).toBeLessThan(12);
      await page.evaluate(() => (window as any).__liminaliaStudioApp.open("chapter", 1));
      const text = () => page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.text() as string);
      const selection = () => page.evaluate(() => { const s = (window as any).__liminaliaStudioApp.debug.editor.state.selection.main; return [s.anchor, s.head]; });
      // シナリオの 1 行目をタップして文字入力する（範囲選択中は自動保存が保留されるため単一カーソル位置に揃えておく）
      await page.locator(".cm-line", { hasText: "編集中の本文。" }).tap();
      await page.waitForSelector(".studio.kb-open");
      await page.evaluate(() => {
        const ed = (window as any).__liminaliaStudioApp.debug.editor;
        const line = ed.state.doc.line(1);
        ed.view.dispatch({ changes: { from: line.from, to: line.to, insert: "復帰後にも残す本文。" }, selection: { anchor: line.from + 5 }, userEvent: "input.type" });
      });
      const chapter = join(project.dir, "scenario/chapter.lim");
      await expect.poll(() => readFileSync(chapter, "utf8"), { timeout: 10000 }).toContain("復帰後にも残す本文。");
      const file = readFileSync(chapter, "utf8");
      const origin = await page.evaluate(() => performance.timeOrigin);
      const oldHash = await page.evaluate(() => (window as any).__liminaliaStudioApp.project.files.find((f: {file: string}) => f.file === "start").hash);
      const visibility = (hidden: boolean) => page.evaluate(hidden => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
      await visibility(true);
      await context.setOffline(true);
      writeFileSync(join(project.dir, "scenario/start.lim"), `Mac での変更 ${name}\n@stop`);
      await context.setOffline(false);
      await visibility(false);
      await expect.poll(() => connections).toBeGreaterThan(1);
      await page.waitForFunction(hash => (window as any).__liminaliaStudioApp.project.files.find((f: {file: string}) => f.file === "start").hash !== hash, oldHash);
      // ページリロードを伴わずに編集中のドキュメント内容とカーソル位置が維持される
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
      expect(await text()).toContain("復帰後にも残す本文。");
      expect(await selection()).toEqual([5, 5]);
      // OS がページを破棄し、新しい Document から起動する場合も、同じファイルの同じカーソルへ戻る
      await visibility(true);
      await page.reload({ waitUntil: "commit" });
      await page.waitForFunction(() => (window as any).__liminaliaStudioApp?.debug.file === "chapter");
      await expect.poll(text).toContain("復帰後にも残す本文。");
      await expect.poll(selection).toEqual([5, 5]);
      expect(readFileSync(chapter, "utf8")).toBe(file);
      // 同じファイルの別の行がスリープ中に直された場合、スマホの変更と Mac 側の変更を両方残す
      await visibility(true);
      writeFileSync(chapter, file.replace("最後の行。", "Mac 側で直した。"));
      await visibility(false);
      await expect.poll(text, { timeout: 12000 }).toContain("Mac 側で直した。");
      const disk = readFileSync(chapter, "utf8");
      expect(disk).toContain("復帰後にも残す本文。");
      expect(disk).toContain("Mac 側で直した。");
      await context.close();
      writeFileSync(chapter, "編集中の本文。\n別の行。\n最後の行。\n@stop");
    }
  } finally {
    for (const {browser} of opened) await browser.close();
    await project.close();
  }
}, 120_000);

it.skipIf(!e2e)("保存済みのスマホの入口はオフラインで開き、Wi-Fi が戻ると同じタブで作品を開く", async () => {
  const project = await startProject({ scenario: { start: "復帰テスト。\n@stop" } });
  const opened = await browsers();
  const url = project.studioUrl + "__liminalia/studio?lan=1";
  try {
    for (const { browser, name } of opened) {
      const context = await browser.newContext({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, locale: "ja-JP" });
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      await page.goto(url, { waitUntil: "commit" });
      await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor);
      await page.goto("about:blank");
      await context.setOffline(true);
      await page.goto(url, { waitUntil: "commit" });
      await page.getByText("Mac の応答を待っています。", { exact: false }).waitFor({ timeout: 12000 });
      const origin = await page.evaluate(() => performance.timeOrigin);
      await context.setOffline(false);
      await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor, null, { timeout: 15000 });
      expect(await page.evaluate(() => performance.timeOrigin), name).toBe(origin);
      await context.close();
    }
  } finally {
    for (const { browser } of opened) await browser.close();
    await project.close();
  }
}, 90_000);

it.skipIf(!e2e)("スマホ復帰時の一時的な認証エラーを再試行し、認証が戻らない場合だけ QR を案内する", async () => {
  const project = await startProject({ scenario: { start: "復帰する台本。\n@stop" } });
  const opened = await browsers();
  try {
    for (const { browser, name } of opened) {
      const page = await browser.newPage({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, isMobile: true, hasTouch: true, locale: "ja-JP" });
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      let entries = 0, projects = 0, files = 0;
      let revoked = false;
      await page.route("**/*phone-entry=1*", route => {
        entries++;
        return revoked || entries === 1 ? route.fulfill({ status: 403 }) : route.continue();
      });
      await page.route("**/api/project", route => ++projects === 1 ? route.fulfill({ status: 401 }) : route.continue());
      await page.route("**/api/file?file=start", route => ++files === 1 ? route.fulfill({ status: 403 }) : route.continue());
      await page.goto(project.studioUrl + "__liminalia/studio?lan=1&shell=2", { waitUntil: "commit" });
      await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor);
      expect(entries, name).toBe(2);
      expect(projects, name).toBeGreaterThanOrEqual(2);
      expect(files, name).toBeGreaterThanOrEqual(2);
      revoked = true;
      entries = 0;
      await page.reload({ waitUntil: "commit" });
      await page.getByText("新しいQRコード", { exact: false }).waitFor({ timeout: 15000 });
      expect(entries, name).toBe(4);
      await page.close();
    }
  } finally {
    for (const { browser } of opened) await browser.close();
    await project.close();
  }
}, 100_000);

it.skipIf(!e2e)("Mac の起動中の応答と無応答の通知接続から、自動で同じ編集画面に復帰する", async () => {
  const project = await startProject({ scenario: { start: "復帰する台本。\n@stop" } });
  const opened = await browsers();
  try {
    for (const {browser} of opened) {
      const page = await browser.newPage({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, isMobile: true, hasTouch: true, locale: "ja-JP" });
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      let projects = 0, files = 0, connections = 0;
      await page.route("**/api/project", route => ++projects === 1 ? route.fulfill({ status: 502 }) : route.continue());
      await page.route("**/api/file?file=start", route => ++files === 1 ? route.fulfill({ status: 503 }) : route.continue());
      let release!: () => void;
      const stalled = new Promise<void>(r => { release = r; });
      await page.route("**/api/events?*", async route => {
        if (++connections === 1) { await stalled; await route.abort().catch(() => {}); }
        else await route.continue();
      });
      try {
        await page.goto(project.studioUrl + "__liminalia/studio?lan=1", { waitUntil: "commit" });
        const origin = await page.evaluate(() => performance.timeOrigin);
        await page.getByText("Mac に再接続中…", { exact: true }).first().waitFor();
        await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor);
        await expect.poll(() => connections, { timeout: 20000 }).toBeGreaterThan(1);
        await page.getByText("Mac に接続中", { exact: true }).waitFor();
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
        expect(await page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.text())).toContain("復帰する台本");
      } finally { release(); await page.close(); }
    }
  } finally {
    for (const {browser} of opened) await browser.close();
    await project.close();
  }
}, 100_000);
