import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page, type Request } from "playwright-core";
import type { AgentEvent, TaskRecord } from "@liminalia/editor/agent-types";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_API } from "../src/protocol.ts";

/** モックエージェントを用いて LAN 共有接続（スマートフォン UI）での AI タブ表示と端末別の操作権限範囲を検証する E2E テスト。 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures");
const SHOTS = process.env.PHONE_SHOTS;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("つないだスマホのエージェントの面（ブラウザ）", { timeout: 360_000 }, () => {
  let work: string;
  let root: string;
  let server: ChildProcess;
  let origin: string;
  let page_url: string;
  let browser: Browser;
  let context: BrowserContext;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-phone-agents-e2e-"));
    root = join(work, "game");
    cpSync(TEMPLATE, root, { recursive: true });
    writeFileSync(
      join(work, "agents.json"),
      JSON.stringify({
        agents: [
          { id: "local:approvals", name: "Approvals", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-phone.mjs")] },
          { id: "local:approvals-b", name: "Zeta", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-phone.mjs")] },
          { id: "local:consult", name: "Consult", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-consult.mjs")] },
        ],
      }),
    );
    // 作業コピー内の読み取りは既定で自動許可されるため、スマートフォンからの読み取り承認操作を検証できるよう、
    // Studio 設定の「毎回確認」に相当する aiApprovalRules を .liminalia/studio.json に配置する
    mkdirSync(join(root, ".liminalia"), { recursive: true });
    writeFileSync(
      join(root, ".liminalia", "studio.json"),
      JSON.stringify({
        aiApprovalRules: ["local:approvals", "local:approvals-b"].map((agent, i) => ({
          id: `ask-read-${i}`,
          kind: "read",
          key: "workcopy",
          label: "作業コピーの中の読み取り",
          action: "ask",
          origin: "agent",
          agent,
          created: "2026-11-29T00:00:00.000Z",
        })),
      }),
    );
    server = spawn(process.execPath, [LIM, "studio", root, "--port", "0"], {
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LIMINALIA_AGENT_STORE: join(work, "store") },
    });
    page_url = await new Promise<string>((done, fail) => {
      let s = "";
      server.stdout!.on("data", (c: Buffer) => {
        s += c.toString();
        const m = /Studio: (\S+)/.exec(s);
        if (m) done(m[1]!);
      });
      server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）`)));
    });
    origin = new URL(page_url).origin;
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
    // スマートフォン端末コンテキスト: LAN 共有プロキシ（studio-desktop の lan.ts）が付与するヘッダを全リクエストに付加する
    context = await browser.newContext({
      extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" },
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      locale: "ja-JP",
    });
  }, 120_000);
  afterAll(async () => {
    await context?.close();
    await browser?.close();
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  /** PC 側の Studio から送信する API リクエスト（LAN プロキシヘッダなし）。 */
  const mac = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const r = await fetch(`${origin}${STUDIO_API}${path}`, {
      method,
      headers: { Origin: origin, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    try {
      return { status: r.status, body: JSON.parse(text) };
    } catch {
      // JSON 以外のレスポンス（オリジンガードのプレーンテキスト拒否応答など）は文字列のまま返す
      return { status: r.status, body: text };
    }
  };
  const start = async (prompt: string, approvals = "ask"): Promise<string> =>
    (await mac("POST", "/agents/tasks", { prompt, agents: [{ id: "local:approvals", options: { approvals } }] })).body.tasks[0].id;
  const task = async (id: string): Promise<TaskRecord> => (await mac("GET", "/agents")).body.tasks.find((t: TaskRecord) => t.id === id);
  const waitTask = async (id: string, ok: (t: TaskRecord) => boolean): Promise<TaskRecord> => {
    for (let i = 0; i < 600; i++) {
      const t = await task(id);
      if (t && ok(t)) return t;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("待ちきれません");
  };
  const epilogueLim = () => readFileSync(join(root, "scenario", "epilogue.lim"), "utf8");
  const approval = (t: TaskRecord) => t.events.find((e): e is Extract<AgentEvent, { type: "approval" }> => e.type === "approval")!;
  const startLim = () => readFileSync(join(root, "scenario", "start.lim"), "utf8");
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    // 表示アニメーション完了を待ってからスクリーンショットを撮影する
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(SHOTS, `phone-${name}.png`) });
  };

  // テスト失敗時にも未解決の承認待ちタスクが後続テストの実行枠を占有しないようクリーンアップする
  afterEach(async () => {
    for (const p of context.pages()) await p.close();
    const tasks = (await mac("GET", "/agents")).body.tasks as TaskRecord[];
    for (const { id, status } of tasks) {
      if (["preparing", "running", "waiting"].includes(status)) await mac("POST", "/agents/task", { id, action: "cancel" });
    }
  });

  const openPhone = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    await page.goto(`${page_url}?lan=1`, { waitUntil: "commit" });
    await page.locator(".mb-nav .mb-tab").first().waitFor({ timeout: 60_000 });
    return page;
  };
  const aiTab = (p: Page) => p.locator(".mb-nav .mb-tab", { hasText: /^AI/ });
  const openAgents = async (p: Page) => {
    await aiTab(p).tap();
    await p.locator(".mb-tab.on", { hasText: /^AI/ }).waitFor();
  };
  const openTask = async (text: string) => {
    const p = await openPhone();
    await openAgents(p);
    await p.locator(".agents-item:visible", { hasText: text }).first().tap();
    return p;
  };
  const waiting = async (prompt: string) => {
    const id = await start(prompt);
    return waitTask(id, (t) => t.status === "waiting");
  };

  it("AI タブとチェックを開き直しても PC 専用の定期実行を読み込まない", async () => {
    const requests: string[] = [];
    const collect = (r: Request) => {
      if (r.url().includes("/agents/routines")) requests.push(r.url());
    };
    context.on("request", collect);
    try {
      const p = await openPhone();
      for (let i = 0; i < 2; i++) {
        await openAgents(p);
        await p.locator(".agents-prompt:visible").first().waitFor();
        await p.locator(".mb-tab", { hasText: "チェック" }).tap();
        expect(await p.locator('[data-tab="routines"]').count()).toBe(0);
        expect(await p.locator(".notice", { hasText: "Forbidden" }).count()).toBe(0);
        if (!i) await p.reload();
      }
      expect(requests).toEqual([]);
    } finally {
      context.off("request", collect);
    }
  });

  it("シナリオの編集を許可し、確認カードから反映する", async () => {
    const a = await waiting("種類: edit 足す: Aの行。");
    const p = await openTask("Aの行");
    const box = p.locator(".agent-approval:visible").first();
    await box.waitFor();
    expect(await box.locator(".agents-appr-all,.agents-appr-remember").count()).toBe(0);
    await shot(p, "approval-edit");
    await box.locator("button.primary").tap();
    const review = p.locator(".agent-card.is-ready:visible").first();
    await review.waitFor({ timeout: 30000 });
    expect(await review.locator(".agents-frow-text").getAttribute("title")).toBe("scenario/start.lim");
    await shot(p, "review-lim");
    await review.locator(".agent-adopt").tap();
    await expect.poll(startLim, { timeout: 15000 }).toContain("Aの行。");
    await waitTask(a.id, (t) => t.status === "adopted");
  });

  it.each(["execute", "edit パス: liminalia.json", "edit パス: /tmp/outside.lim", "read パス: /etc/hosts", "fetch パス: assets/a.png"])(
    "PC 専用の承認を出さず、サーバーでも拒否する %s",
    async (kind) => {
      const a = await waiting(`種類: ${kind} 足す: PC限定${kind}。`);
      const p = await openTask(`PC限定${kind}`);
      const box = p.locator(".agent-approval:visible").first();
      await box.locator(".agents-note", { hasText: "Mac で回答" }).waitFor();
      expect(await box.locator(".agent-approval-actions").count()).toBe(0);
      for (const option of ["ok", "no"]) {
        for (const path of ["/agents/task", "/agents/phone/answer"]) {
          const res = await context.request.post(origin + STUDIO_API + path, {
            headers: { Origin: origin },
            data: { id: a.id, action: "answer", approval: approval(a).id, option },
          });
          expect(res.status()).toBe(403);
        }
      }
      expect((await task(a.id)).status).toBe("waiting");
    },
  );

  it("設定と一緒に変更されたシナリオだけを反映し、残りの案を破棄できる", async () => {
    const config = readFileSync(join(root, "liminalia.json"), "utf8");
    const a = await waiting("種類: edit 設定も ファイル: epilogue 足す: Cの行。");
    expect((await mac("POST", "/agents/task", { id: a.id, action: "answer", approval: approval(a).id, option: "ok" })).status).toBe(200);
    const ready = await waitTask(a.id, (t) => t.status === "ready");
    expect(ready.changes.map((c) => c.path).sort()).toEqual(["liminalia.json", "scenario/epilogue.lim"]);
    const p = await openTask("Cの行");
    const review = p.locator(".agent-card.is-ready:visible").first();
    await review.locator(".agent-adopt").tap();
    await expect.poll(epilogueLim, { timeout: 15000 }).toContain("Cの行。");
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toBe(config);
    expect((await task(a.id)).status).toBe("ready");
    await review.getByRole("button", { name: "案を破棄" }).tap();
    await p.locator(".confirm-dialog footer .primary").tap();
    await waitTask(a.id, (t) => t.status === "discarded");
  });

  it("二つの案を匿名で比較し、名前を出す前に切り替えられる", async () => {
    const made = await mac("POST", "/agents/tasks", {
      prompt: "種類: edit 足す: 比較用の行。",
      agents: ["local:approvals", "local:approvals-b"].map((id) => ({ id, options: { approvals: "ask" } })),
      blind: true,
    });
    const batch = made.body.tasks as TaskRecord[];
    expect(batch).toHaveLength(2);
    for (const t of batch) await waitTask(t.id, (a) => a.status === "waiting");
    const p = await openTask("比較用の行");
    const cases = p.locator(".agents-case:visible");
    expect(await cases.count()).toBe(2);
    expect((await cases.allTextContents()).join("")).not.toMatch(/Approvals|Zeta/);
    await cases.last().tap();
    expect(await cases.last().getAttribute("class")).toContain("on");
  });

  it("承認待ちを AI タブで知らせ、開くと消す", async () => {
    const p = await openPhone();
    const a = await waiting("種類: edit 足す: バッジ用の行。");
    const badge = aiTab(p).locator(".mb-tab-badge");
    await badge.waitFor();
    await openAgents(p);
    await badge.waitFor({ state: "hidden" });
    await p.locator(".agents-item:visible", { hasText: "バッジ用の行" }).tap();
    await p.locator(".agent-approval:visible button.danger").first().tap();
    await waitTask(a.id, (t) => t.status !== "waiting");
    expect(startLim()).not.toContain("バッジ用の行。");
  });

  it("承認の返事より先に確認待ちの通知が届いても、承認を求め直さない", async () => {
    const a = await waiting("種類: edit 足す: 返事の順序。");
    const p = await openTask("返事の順序");
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    await p.route("**/agents/task", async (route) => {
      const res = await route.fetch();
      await held;
      await route.fulfill({ response: res });
    });
    const answered = p.waitForResponse((r) => r.url().endsWith("/agents/task"));
    try {
      await p.locator(".agent-approval:visible button.primary").first().tap();
      await waitTask(a.id, (t) => t.status === "ready");
      await p.locator(".agent-card.is-ready:visible").first().waitFor();
    } finally {
      release();
    }
    expect((await answered).status()).toBe(200);
    await p.locator(".agent-card.is-ready:visible").first().waitFor();
    expect(await p.locator(".agent-approval:visible").count()).toBe(0);
  });

  it("通知より遅れて届いた依頼一覧で承認待ちに戻らない", async () => {
    const a = await waiting("種類: edit 足す: 一覧の順序。");
    const p = await openPhone();
    let release!: () => void;
    let captured!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const loaded = new Promise<void>((r) => {
      captured = r;
    });
    await p.route(/\/agents\?view=session/, async (route) => {
      const res = await route.fetch();
      captured();
      await held;
      await route.fulfill({ response: res });
    });
    try {
      await p.reload({ waitUntil: "commit" });
      await p.locator(".mb-nav").waitFor();
      await loaded;
      await mac("POST", "/agents/task", { id: a.id, action: "answer", approval: approval(a).id, option: "ok" });
      await waitTask(a.id, (t) => t.status === "ready");
      await aiTab(p).locator(".mb-tab-badge").waitFor();
    } finally {
      release();
    }
    await openAgents(p);
    const entry = p.locator(".agents-item:visible", { hasText: "一覧の順序" }).first();
    await entry.waitFor();
    expect(await entry.innerText()).toContain("確認待ち");
  }, 30000);

  it("中継では相談と依頼一覧を使え、全自動許可での開始やコマンド登録は拒否する", async () => {
    const page = await openPhone();
    try {
      const results = await page.evaluate(async (api) => {
        const call = async (method: string, path: string, body?: unknown) => {
          const res = await fetch(`${api}${path}`, {
            method,
            headers: body === undefined ? {} : { "Content-Type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          return res.status;
        };
        return {
          tasks: await call("GET", "/agents/phone/tasks"),
          list: await call("GET", "/agents"),
          options: await call("GET", "/agents/options?id=local:approvals"),
          start: await call("POST", "/agents/tasks", { prompt: "足す: 始めてはいけない。", agents: [{ id: "local:approvals", options: { approvals: "all" } }] }),
          consult: await call("POST", "/agents/consult", { mode: "chat", message: "x", file: "start", from: 1, to: 1, agents: ["local:consult"] }),
          recheck: await call("POST", "/agents/task", { id: "x", action: "recheck" }),
          followUp: await call("POST", "/agents/task", { id: "x", action: "follow-up", text: "続けて" }),
          local: await call("POST", "/agents/local", { name: "evil", protocol: "cli", command: "/bin/sh", args: ["-c", "echo x"] }),
        };
      }, STUDIO_API);
      expect(results).toEqual({ tasks: 200, list: 200, options: 200, start: 403, consult: 200, recheck: 403, followUp: 404, local: 403 });
      const tasks = (await mac("GET", "/agents")).body.tasks as TaskRecord[];
      expect(tasks.some((task) => task.prompt === "足す: 始めてはいけない。")).toBe(false);
    } finally {
      await page.close();
    }
  });

  it("AI を切るとタブが消え、入に戻すと再表示される", async () => {
    const state = (await mac("GET", "/studio-state")).body;
    try {
      expect((await mac("PUT", "/studio-state", { state: { ...state, ai: { enabled: false } } })).status).toBe(200);
      const p = await openPhone();
      expect(await aiTab(p).count()).toBe(0);
      await p.close();
    } finally {
      await mac("PUT", "/studio-state", { state });
    }
    await aiTab(await openPhone()).waitFor();
  });
  it("対象の並びを持つ依頼（行の範囲が二つと、キャラクター）も、スマホの一覧と詳細に出る。対象は、はじめの対象と残りの数で出す", async () => {
    const who = Object.keys((JSON.parse(readFileSync(join(root, "cast.json"), "utf8")) as { cast: Record<string, unknown> }).cast)[0]!;
    // PC 側の Studio から複数行範囲を指定した自由相談（テキスト応答のみ）を開始する
    const made = await mac("POST", "/agents/consult", {
      mode: "chat",
      message: "二つの場面の口調はそろっていますか",
      targets: [
        { kind: "lines", file: "start", line: 23, to: 24, attach: true },
        { kind: "lines", file: "start", line: 30, attach: true },
        { kind: "character", id: who },
      ],
      agents: [{ id: "local:consult" }],
    });
    expect(made.status).toBe(200);
    const id = made.body.tasks[0].id as string;
    const done = await waitTask(id, (t) => t.status === "ready" || t.status === "failed");
    expect(done.status).toBe("ready");
    expect(done.targets?.map((t) => t.kind)).toEqual(["lines", "lines", "character"]);
    const page = await openPhone();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await openAgents(page);
      await page.locator('.agents-sec-toggle[aria-expanded="false"]:visible').tap();
      await page.locator(".agents-item:visible", { hasText: "二つの場面の口調" }).first().tap();

      await page.locator(".consult-card:visible").first().waitFor();
      expect(await page.locator(".agent-adopt:visible").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
