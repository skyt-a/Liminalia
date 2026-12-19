import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { S } from "../../../studio/src/client/strings.ts";
import { S_EN } from "../../../studio/src/client/strings-en.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

describe.skipIf(!e2e)("スマホ接続の文言", { timeout: 120_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { start: "Hello.\n" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const { browser } of list ?? []) await browser.close();
    await project?.close();
  });

  for (const [language, text] of [["ja", S.lan], ["en", S_EN.lan]] as const) {
    it(`${language}: 開く・コードを作る・終了・空の応答・エラーも同じ言語で出す`, async () => {
      for (const { browser } of list) {
        const page = await browser.newPage();
        await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
        let response: { status: number; body: Record<string, string | boolean> } = { status: 200, body: { url: "http://example.test/connect", qr: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" } };
        let trusted = false;
        await page.route("**/__lan/control?*", route => {
          trusted = route.request().headers()["x-liminalia-trusted-network"] === "1";
          return route.fulfill({ status: response.status, json: response.body });
        });
        await page.goto(`${project.studioUrl}__liminalia/studio?lang=${language}&desktop=1`);
        await page.locator(".topbar-more").click();
        await page.getByRole("menuitem", { name: text.menu, exact: true }).click();
        const dialog = page.locator("dialog[open]");
        expect(await dialog.locator("h3").textContent()).toBe(text.title);
        expect(await dialog.locator(".lan-intro").textContent()).toBe(text.description);
        await dialog.getByRole("button", { name: text.start, exact: true }).click();
        await dialog.getByRole("button", { name: text.newQr, exact: true }).waitFor();
        expect(await dialog.getByAltText(text.qrAlt).count()).toBe(1);
        expect(await dialog.getByLabel(text.url).inputValue()).toBe(response.body.url);
        expect(await dialog.textContent()).toContain(text.expires);
        await dialog.getByRole("button", { name: text.stop, exact: true }).click();
        await dialog.getByText(text.stopped, { exact: true }).waitFor();
        response = { status: 200, body: { confirmHttp: true } };
        await dialog.getByRole("button", { name: text.start, exact: true }).click();
        const allowHttp = dialog.getByRole("button", { name: text.startHttp });
        await allowHttp.waitFor();
        expect(await allowHttp.isDisabled()).toBe(true);
        expect(trusted).toBe(false);
        await dialog.getByRole("checkbox", { name: text.trusted }).check();
        response = { status: 200, body: {} };
        await allowHttp.click();
        await dialog.getByText(text.failed, { exact: true }).waitFor();
        expect(trusted).toBe(true);
        expect(await dialog.getByLabel(text.url).count()).toBe(0);
        response = { status: 500, body: { certificate: true } };
        await dialog.getByRole("button", { name: text.start, exact: true }).click();
        await dialog.getByText(text.certificate, { exact: true }).waitFor();
        expect(trusted).toBe(false);
        response = { status: 500, body: {} };
        await dialog.getByRole("button", { name: text.start, exact: true }).click();
        await dialog.getByText(text.failed, { exact: true }).waitFor();
        await dialog.getByRole("button", { name: text.close, exact: true }).click();
        expect(await page.locator("dialog[open]").count()).toBe(0);
        await page.goto(`${project.studioUrl}__liminalia/studio?lang=${language}`);
        await page.locator(".topbar-more").click();
        await page.getByRole("menu").waitFor();
        expect(await page.getByRole("menuitem", { name: text.menu, exact: true }).count()).toBe(0);
        await page.goto(`${project.studioUrl}__liminalia/studio?lang=${language}&lan=1`);
        await page.getByText(text.connectedToMac, { exact: true }).waitFor();
        expect(await page.getByRole("menuitem", { name: text.menu, exact: true }).count()).toBe(0);
        await page.close();
      }
    });
  }
});
