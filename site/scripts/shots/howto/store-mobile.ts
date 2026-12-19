// モバイルストア向けに公開設定を行う（プロジェクト設定の「モバイルアプリ設定」と「モバイルの実績連携」）
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  // 実績を1件定義したプロジェクト構成にする
  const json = JSON.parse(s.read("liminalia.json"));
  json.extra = { ...(json.extra ?? {}), achievements: [{ id: "first_visit", title: tr(s, "はじめての図書室", "First Visit to the Library"), description: tr(s, "栞と出会った", "Met Shiori") }] };
  json.build = {
    ...(json.build ?? {}),
    bundleId: "com.example.library_shiori",
    buildNumber: 3,
    android: { keystore: "/Users/you/keys/upload.jks", alias: "upload", storePasswordEnv: "LIMINALIA_ANDROID_STORE_PASSWORD" },
    gameCenter: { achievements: { first_visit: "com.example.library_shiori.first_visit" } },
    playGames: { appId: "1234567890", achievements: { first_visit: "CgkIxxxxxxxxEAIQAQ" } },
  };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
  await s.open();
  const p = s.page;
  const build = p.locator(".proj-bar").getByRole("button", { name: s.t("書き出し", "project.sections.build"), exact: true });
  const advanced = p.locator("details.proj-advanced").filter({ has: p.getByText(s.t("ストア配信、署名、モバイル、Steam などの詳細設定", "project.buildAdvanced"), { exact: true }) });
  const capture = async (name: string, label: string, key: string) => {
    if (!(await build.isVisible())) await s.view("プロジェクト");
    if (!(await advanced.isVisible())) await build.click();
    if ((await advanced.getAttribute("open")) === null) await advanced.locator("summary").click();
    const heading = advanced.getByRole("heading", { name: s.t(label, key), exact: true });
    await heading.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await s.shot(name, { mark: [heading], full: true });
  };
  await capture("h-store-mobile-settings", "モバイルアプリ設定（iOS、Android）", "project.settingsGroups.mobile");
  await capture("h-store-mobile-achievements", "モバイルの実績連携", "project.settingsGroups.mobileAchievements");
}
