// 全ルートテストで抜けを見つける（チェックの画面、未到達の行、フローチャート、修正案から直す）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** 全ルートテストを実行し、完了するまで待機する。 */
async function runAll(s: Studio): Promise<void> {
  const p = s.page;
  await p.locator(".check-coverage-run").click();
  await p.locator(".check-run-card .check-card-value").waitFor({ timeout: 120_000 });
  await p.locator(".check-coverage-run:enabled").waitFor({ timeout: 120_000 });
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  // 2つ目の選択肢のジャンプ先に意図的なタイポを入れる（#tales → #tale）
  const tales = tr(s, "古い童話集を借りる", "Borrow the old book of fairy tales");
  s.writeScenario(s.scenario().replace(`- ${tales} -> #tales`, `- ${tales} -> #tale`));
  await s.open();
  await s.view("チェック");
  await runAll(s);
  await s.shot("h-route-test-run", { mark: [p.locator(".check-card").first(), p.locator(".check-card").nth(2)], full: true });
  await s.shot("h-route-test-hint", { mark: [p.locator(".diag.diag-error .hint").first()] });

  // 動作確認（撮影なし）: 未到達カードをクリックすると該当行へジャンプする
  await p.locator(".check-range").first().click();
  await p.waitForTimeout(1500);
  console.log(`未到達を押した先: ${await p.locator(".ed-title").first().textContent()}`);

  // フローチャート上で未到達シーンが薄く表示されることを確認する
  await s.view("フローチャート");
  await p.waitForTimeout(2500);
  await s.shot("h-route-test-flow", { mark: [p.locator(".map-card.is-unreached").first()], full: true });

  // エラー診断をクリックして該当行へ移動し、修正候補に従ってジャンプ先を修正する
  await s.view("チェック");
  await p.locator(".diag.diag-error").first().click();
  await p.waitForTimeout(1500);
  const line = await s.cmLine(/#tale\b/);
  await s.shot("h-route-test-line", { mark: [line] });
  await s.rewrite((text) => text.replace(`- ${tales} -> #tale`, `- ${tales} -> #tales`));

  // もう一度実行する
  await s.view("チェック");
  await runAll(s);
  // エラー解消後はカバレッジ欄に「すべての行に到達しました」が表示される（info 診断が残っている場合は「問題なし」の1行表示にはならない）
  const ok = p.getByText(s.t("すべての行に到達しました", "check.allReached"), { exact: true }).first();
  await ok.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await p.waitForTimeout(400);
  await s.shot("h-route-test-done", { mark: [ok] });
  console.log(s.scenario().split("\n").filter((l) => l.includes("->")).join("\n"));
}
