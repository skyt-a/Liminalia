import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiTab, request, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 承認ブロックおよび承認待ち一覧（docs/design/ai-mode.md 第8章「作業中と承認待ち」）をモック ACP エージェント（fake-acp-approvals.mjs）で検証する E2E テスト。
 * 読み取りの一括承認ブロックと「この依頼中は読み取りを許可」、コマンドの「作業コピー内」タグ、作業コピー外へアクセスするコマンドの警告カード、
 * 編集の「差分を表示」、承認待ち一覧フッターの許可ルール（×ボタンで解除）および「権限と承認の設定」への遷移を確認する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("承認のルール（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    const plan = [
      // 読み取り対象を特定できない読み取り操作は承認を求め、同一キーのため 1 つのブロックに集約される
      [
        { name: "r1", kind: "read", title: "素材を読む 1" },
        { name: "r2", kind: "read", title: "素材を読む 2" },
      ],
      // プロジェクト内 MCP の読み取りは承認不要。同一キーの読み取りは記憶済みルールにより自動許可される
      [{ name: "mcp", title: "mcp_liminalia_check" }, { name: "r3", kind: "read", title: "素材を読む 3" }],
      // 作業コピー内コマンド、ネットワーク通信コマンド、毎回確認設定のファイル編集を同時に要求する
      [
        { name: "cmd", kind: "execute", title: "lim check --json", rawInput: { command: "lim check --json" } },
        { name: "net", kind: "execute", title: "npm install sharp", rawInput: { command: "npm install sharp" } },
        { name: "edit", kind: "edit", title: "start.lim に書く", content: [{ type: "diff", path: "scenario/e2e.lim", oldText: "一行目\n", newText: "一行目\n足した行\n" }] },
      ],
    ];
    run = await startStudio({
      tag: "approval-e2e",
      before: (_root, work) => writeFileSync(join(work, "plan.json"), JSON.stringify(plan)),
      agents: (work) => [fakeAcp("beta", "Beta", "fake-acp-approvals.mjs", join(work, "plan.json"))],
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("読み取りをまとめて覚え、外に出るコマンドは赤い箱で覚えさせず、編集の差分を開き、依頼のルールを外せる", async () => {
    const { page, errors } = await run.open();
    const mid = await openAiTab(page);
    await request(mid, { kind: "task", agents: ["local:beta"], approval: "ask", text: "承認のルールを確かめる" });

    // 会話カード: 2 件の読み取りが 1 つのブロック（「素材の読み取りの承認リクエスト」「2 件」）に集約され、許可ボタン群が並ぶ
    const box = mid.locator(".agent-card .agent-approval");
    await box.first().waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agent-card .agent-approval li").length === 2, null, { timeout: 10_000 });
    expect(await box.count()).toBe(1);
    expect(await box.locator("li").allTextContents()).toEqual(["素材を読む 1", "素材を読む 2"]);
    expect(await box.locator(".agents-appr-head b").textContent()).toBe("素材の読み取りの承認リクエスト");
    expect(await box.locator(".agents-appr-head .agents-pill").textContent()).toBe("2 件");
    expect(await box.locator(".agent-approval-actions button").allTextContents()).toEqual(["2 件を許可", "この依頼中は読み取りを許可", "以後はすべて自動許可", "拒否"]);
    // 読み取り先を特定できないリクエストには推定チップを表示しない
    expect(await box.locator(".agents-appr-chip").count()).toBe(0);
    await box.locator(".agents-appr-remember").click();

    // 次のステップ: プロジェクト内 MCP 読み取りと記憶済みルールに一致する読み取りは自動通過し、残る 3 件の承認リクエストを承認待ち一覧で確認する
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agent-card .agent-approval").length === 3, null, { timeout: 30_000 });
    const openInbox = async () => {
      await page.locator(".agents-pane.list .agents-sec-inbox").click();
      await page.locator(".agents-inbox").waitFor();
    };
    expect(await page.locator(".agents-pane.list .agents-sec-inbox").textContent()).toBe("承認待ち 3 件");
    await openInbox();
    // 承認待ち一覧はモーダルダイアログではなくペイン内のインライン表示になる
    const inbox = page.locator(".agents-inbox");
    expect(await page.locator("dialog[open]").count()).toBe(0);
    expect(await inbox.locator(".agents-phd-title").textContent()).toBe("承認待ち");
    expect(await inbox.locator(".agents-sec-count").textContent()).toBe("3");
    expect(await inbox.locator(".agents-inbox-title").first().textContent()).toBe("承認のルールを確かめる");
    // ヘッダ右側に許可ルール件数、フッターに有効な許可ルール（「この依頼中素材の読み取り」）を表示する
    expect(await inbox.locator(".agents-inbox-rules").textContent()).toBe("許可ルール 1 件");
    expect(await inbox.locator(".agents-inbox-foot .agents-lbl").textContent()).toBe("許可ルール");
    expect(await inbox.locator(".agents-inbox-rule").textContent()).toBe("この依頼中素材の読み取り");
    // フッターから「権限と承認の設定」を開くと Studio 設定ダイアログの該当セクションが開き、閉じて承認待ち一覧へ戻れば作業を継続できる
    await inbox.locator(".agents-inbox-perms").click();
    const settings = page.locator("dialog.studio-settings[open]");
    await settings.locator('.agents-set-item.on[data-section="perms"]').waitFor({ timeout: 10_000 });
    await settings.locator(".studio-settings-close").click();
    await settings.waitFor({ state: "detached" });
    await openInbox();
    const boxes = inbox.locator(".agent-approval");
    // コマンド実行: 「作業コピー内」チップ、コマンド表示欄、「この依頼中は許可」ボタンを確認する
    const cmd = boxes.filter({ hasText: "lim check --json" });
    expect(await cmd.locator(".agents-appr-head b").textContent()).toBe("コマンド実行");
    expect(await cmd.locator(".agents-chip.ok").textContent()).toBe("作業コピー内");
    expect(await cmd.locator(".agents-code").textContent()).toBe("lim check --json");
    expect(await cmd.locator(".agent-approval-actions button").allTextContents()).toEqual(["許可", "この依頼中は許可", "以後はすべて自動許可", "拒否"]);
    // 作業コピー外（ネットワーク）にアクセスするコマンド: 警告スタイルのカードと見出しを表示し、「この依頼中は許可」ボタンを出さない
    const net = boxes.filter({ hasText: "npm install sharp" });
    expect(await net.getAttribute("class")).toContain("agents-appr-risk");
    expect(await net.locator(".agents-appr-head b").textContent()).toBe("作業コピー外にアクセスするコマンド");
    expect(await net.locator(".agents-chip.err").textContent()).toBe("ネットワーク");
    expect(await net.locator(".agent-approval-actions button").allTextContents()).toEqual(["許可", "以後はすべて自動許可", "拒否"]);
    expect(await net.locator(".agents-appr-note").textContent()).toBe("「この依頼中は許可」は選択できません");
    expect(await net.locator(".agents-appr-remember").count()).toBe(0);
    // ファイル編集: 「毎回確認」チップ、対象パスと追加行数を表示し、「差分を表示」でインライン差分を展開する
    const edit = boxes.filter({ hasText: "scenario/e2e.lim" });
    expect(await edit.locator(".agents-appr-chip").textContent()).toBe("毎回確認");
    expect(await edit.locator(".agents-appr-edit .agents-pill.ok").textContent()).toBe("+1");
    // 対象パスは編集行のみに表示し、パス一覧（.agents-paths）と重複表示しない
    expect(await edit.locator(".agents-paths").count()).toBe(0);
    expect(await edit.locator(".agent-approval-actions button").allTextContents()).toEqual(["許可", "以後はすべて自動許可", "差分を表示", "拒否"]);
    await edit.locator(".agents-appr-diff-open").click();
    await edit.locator(".agents-appr-diff .agents-dl.add").waitFor();
    expect(await edit.locator(".agents-appr-diff .agents-dl.add .tx").textContent()).toBe("足した行");
    expect(await edit.locator(".agents-appr-diff-open").textContent()).toBe("差分を閉じる");

    // コマンドを「この依頼中は許可」で承認し、許可ルールが追加されることを確認する
    await cmd.locator(".agents-appr-remember").click();
    await page.waitForFunction(() => document.querySelectorAll(".agents-inbox-rule").length === 2, null, { timeout: 10_000 });
    expect(await inbox.locator(".agents-inbox-rule").allTextContents()).toEqual(["この依頼中素材の読み取り", "この依頼中lim check"]);
    // 追加した許可ルールを × ボタンで解除し、残りのリクエストを拒否または許可して一覧を空にする
    await inbox.locator(".agents-inbox-rule", { hasText: "lim check" }).locator(".agents-inbox-rule-remove").click();
    await page.waitForFunction(() => document.querySelectorAll(".agents-inbox-rule").length === 1, null, { timeout: 10_000 });
    await net.locator("button.danger").click();
    await edit.locator("button.primary").click();
    await page.waitForFunction(() => !document.querySelector(".agents-inbox .agent-approval"), null, { timeout: 10_000 });
    expect(await inbox.locator(".agents-inbox-body .agents-note").textContent()).toBe("承認待ちはありません");
    // 承認待ち一覧ヘッダの戻るボタンで会話画面へ戻ると、提案カードが確認待ち（is-ready）状態になる
    await inbox.locator(".agents-inbox-close").click();
    await inbox.waitFor({ state: "detached" });
    await mid.locator(".agent-card.is-ready").waitFor({ timeout: 30_000 });
    const reply = await mid.locator(".agent-card").textContent();
    for (const part of ["r1:ok", "r2:ok", "mcp:ok", "r3:ok", "cmd:ok", "net:no", "edit:ok"]) expect(reply).toContain(part);
    expect(errors).toEqual([]);
    await page.close();
  });
});
