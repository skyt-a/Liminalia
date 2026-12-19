import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fakeAcp, openAiTab, request, startStudio } from "./ai-e2e.ts";

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("持ち込んだ作品の予定は AI を起動しない。初回に中止した依頼は本文を残し、確認後だけ送る", async () => {
  const copied = { id: "incoming", name: "読み直し", enabled: true, schedule: { kind: "open" }, run: ["check", "aiReview"], agent: { id: "local:alpha" } };
  const run = await startStudio({
    tag: "first-ai-use",
    firstAiUse: true,
    agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
    before(root) {
      mkdirSync(join(root, ".liminalia"), { recursive: true });
      writeFileSync(join(root, ".liminalia/studio.json"), JSON.stringify({ aiRoutines: [copied], approvedReviews: [copied.id] }));
    },
  });
  try {
    const { page, errors } = await run.open();
    const get = async () => (await run.get("agents/routines")).json();
    await expect.poll(async () => (await get()).runs[0]?.ran, { timeout: 15_000 }).toEqual(["check"]);
    expect((await get()).runs[0].skipped).toEqual([{ kind: "aiReview", reason: "approval" }]);
    expect((await run.post("agents/routines/approval", { routine: copied, allow: true })).status).toBe(403);
    const dialog = page.locator("dialog.confirm-dialog[open]");
    expect(await dialog.count()).toBe(0);
    const mid = await openAiTab(page);
    const text = "足す: 新しい文章。";
    let sent = 0;
    page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/agents/tasks")) sent++; });
    await request(mid, { kind: "task", agents: ["local:alpha"], text, approval: "all" });
    await dialog.waitFor();
    expect(sent).toBe(0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(sent).toBe(0);
    expect(await mid.locator(".agents-prompt").first().inputValue()).toBe(text);
    await mid.locator(".agents-send").first().click();
    await dialog.locator("button.primary").click();
    await mid.locator(".agent-card.is-ready").waitFor({ timeout: 30_000 });
    expect(sent).toBe(1);
    expect((await get()).approvedReviews).toEqual([]);
    expect((await run.post("agents/routines/approval", { routine: { ...copied, name: "別の予定" }, allow: true })).status).toBe(409);
    expect((await get()).approvedReviews).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await run.close();
  }
}, 100_000);

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("作品を開いたときの AI 専用の予定はパソコン側の許可後にだけ動き、撤回すると止まる", async () => {
  const routine = { id: "review", name: "確認", enabled: true, schedule: { kind: "open" }, run: ["aiReview"], agent: { id: "local:consult" } };
  const run = await startStudio({
    tag: "approved-review",
    agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")],
    before(root) {
      mkdirSync(join(root, ".liminalia"), { recursive: true });
      writeFileSync(join(root, ".liminalia/studio.json"), JSON.stringify({ aiRoutines: [routine] }));
    },
  });
  try {
    const fire = async () => (await run.post("agents/routines/run", { id: routine.id, trigger: "open" })).json();
    const permit = async (allow: boolean) => (await run.post("agents/routines/approval", { routine, allow })).json();
    expect(await fire()).toEqual({ started: false, reason: "disabled" });
    expect((await permit(true)).approvedReviews).toEqual(["review"]);
    const { page, errors } = await run.open();
    await expect.poll(async () => (await (await run.get("agents/routines")).json()).runs[0]?.ran, { timeout: 25_000 }).toEqual(["aiReview"]);
    expect((await permit(false)).approvedReviews).toEqual([]);
    expect(await fire()).toEqual({ started: false, reason: "disabled" });
    expect(await page.locator(".confirm-dialog").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await run.close();
  }
}, 100_000);
