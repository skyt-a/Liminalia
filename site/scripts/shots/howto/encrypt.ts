// 素材とシナリオを暗号化する（プロジェクト設定「書き出し」の build.encrypt）
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  await p.locator("button.proj").first().click();
  await p.waitForTimeout(1200);
  await p.getByRole("button", { name: s.t("書き出し"), exact: true }).last().click();
  await p.waitForTimeout(1500);
  const encrypt = p.locator('[data-path="build.encrypt"]');
  await encrypt.scrollIntoViewIfNeeded();
  await encrypt.locator("input[type=checkbox]").check();
  await p.waitForTimeout(1200);
  await s.shot("h-encrypt-setting", { mark: [encrypt], full: true });
  console.log(JSON.stringify(JSON.parse(s.read("liminalia.json")).build));
}
