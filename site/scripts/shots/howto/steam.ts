// Steam 向けにビルド・公開準備を行う（プロジェクト設定の「Steam」、lim publish steam --dry-run）
import { lim, terminal, tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  const json = JSON.parse(s.read("liminalia.json"));
  json.extra = { ...(json.extra ?? {}), achievements: [{ id: "first_visit", title: tr(s, "はじめての図書室", "First Visit to the Library"), description: tr(s, "栞と出会った", "Met Shiori") }] };
  json.build = { ...(json.build ?? {}), steam: { appId: 1234560, depots: { mac: 1234562 }, achievements: { first_visit: "ACH_FIRST_VISIT" } } };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
  await s.page.waitForTimeout(1500);
  const p = s.page;
  await p.locator("button.proj").first().click();
  await p.waitForTimeout(1200);
  await p.getByRole("button", { name: s.t("書き出し"), exact: true }).last().click();
  await p.waitForTimeout(1500);
  const head = p.locator(".proj-section-head", { hasText: "Steam" }).first();
  await head.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await p.waitForTimeout(500);
  await s.shot("h-steam-settings", { mark: [p.locator('[data-path="build.steam.appId"]'), p.locator('[data-path="build.steam.achievements"]')], full: true });

  // Mac 版をビルドし、アップロードは行わず dry-run で SteamPipe 用 VDF を生成する
  console.log(lim(s, ["build", ".", "mac"]).split("\n").slice(-6).join("\n"));
  await terminal(s, "h-steam-dry-run", "lim publish steam --dry-run", lim(s, ["publish", ".", "steam", "--dry-run"]));
}
