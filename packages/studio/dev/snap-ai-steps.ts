import type { Page } from "playwright-core";

/**
 * AI 機能の画面キャプチャ手順（シナリオ内インライン差分・相談フロー）。
 * モックエージェント（Alpha）に行の置換と追記を依頼し、承認待ち提案の差分がシナリオ該当行に表示される状態を撮影する。
 * 続けて、行選択から ⌘⌥A で開くインライン相談入力と、相談の提案結果をシナリオ行上で受け取る状態を撮影する。
 */
export async function run(page: Page, shot: (n: string) => Promise<void>): Promise<void> {
  await page.locator(".topbar .tab-ai").click();
  await page.waitForTimeout(800);
  await page.locator(".agents-kind button", { hasText: "依頼" }).click();
  await page.locator(".agents-agent-chip").click();
  await page.locator('.agent-row[data-agent="local:alpha"] .agents-cb').first().click();
  await page.keyboard.press("Escape");
  await page.fill(".agents-prompt", "置換: 町のだれも使わなくなった古い天文台だ => もうだれも使わない古い天文台だ\n置換: ソウ「入っていいよ。ここはもう、だれの物でもないから」 => ソウ「入っていい。ここはもう、だれの物でもない」\n置換: @chara アカリ normal at=left => @chara アカリ smile at=left\n足す: アカリ「また来ます」");
  await page.locator(".agents-send").click();
  await page.waitForTimeout(2000);
  if (await page.locator(".agent-approval button.primary").count()) await page.locator(".agent-approval button.primary").first().click();
  // 提案が確認待ち状態になると、右ペインのシナリオ上に差分が表示されレビューバーが出現する
  await page.waitForSelector(".review-bar", { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await shot("28-ai-tab");
  console.log("bar:", await page.locator(".review-bar").innerText().catch(() => "none"));
  console.log("hunks:", await page.locator(".cm-draft-hunk").count(), "del lines:", await page.locator(".cm-line.cm-draft-del").count());
  await page.locator(".tabs-main .tab", { hasText: "シナリオ" }).click();
  await page.waitForTimeout(800);
  await shot("08-review");
  await page.locator(".review-bar-next").click();
  await page.waitForTimeout(500);
  await shot("08-review-next");
  // 先頭ハンクの採用チェックを外す
  await page.locator(".cm-draft-pick").first().click();
  await page.waitForTimeout(300);
  await shot("08-review-off");
  console.log("bar:", await page.locator(".review-bar").innerText().catch(() => "none"));
  await page.locator(".review-bar-prev").click();
  await page.waitForTimeout(600);
  // ダークテーマに切り替えて視認性を確認・撮影する
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.classList.add("dark-theme");
    document.documentElement.classList.remove("light-theme");
  });
  await page.waitForTimeout(300);
  await shot("08-review-dark");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.classList.remove("dark-theme");
    document.documentElement.classList.add("light-theme");
  });

  // 行を選択して ⌘⌥A で開くインライン相談入力
  await page.locator(".review-bar-close").click();
  await page.evaluate(`(() => {
    const v = window.__liminaliaStudioApp.debug.editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.line(27).from, head: v.state.doc.line(28).to }, scrollIntoView: true });
    v.focus();
  })()`);
  await page.keyboard.press("ControlOrMeta+Alt+KeyA");
  await page.locator(".cm-draft-hunk.accent .blk-ask-prompt").waitFor();
  await page.waitForTimeout(600);
  // 相談先エージェントをモックの相談用エージェント（Consult）に切り替える
  await page.locator(".blk-ask .agents-agent-chip").click();
  await page.locator('.agent-row[data-agent="local:alpha"] .agents-cb').first().click();
  await page.locator('.agent-row[data-agent="local:consult"] .agents-cb').first().click();
  await page.keyboard.press("Escape");
  await page.locator(".blk-ask-prompt").fill("二人のやりとりの続きを、一言だけ。");
  await page.waitForTimeout(300);
  await shot("05-select");
  // 相談の回答をシナリオの該当行位置で受け取る（モックエージェントは「続きを提案」に対して末尾追記の提案ハンクを返す）
  await page.locator(".blk-ask .agents-op", { hasText: "続きを提案" }).click();
  const proposal = page.locator('.cm-draft-hunk[data-hunk^="consult:"]');
  await proposal.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
  console.log("proposal:", (await proposal.locator(".cm-draft-head").innerText()).replace(/\n/g, " | "), "/", (await proposal.locator(".cm-draft-foot").innerText()).replace(/\n/g, " | "));
  await shot("06-inline");
  await proposal.locator(".cm-draft-foot button", { hasText: "案でプレビュー" }).click();
  await page.waitForTimeout(2000);
  await shot("06-inline-preview");
}
