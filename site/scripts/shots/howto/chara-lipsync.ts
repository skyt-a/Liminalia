// 口パクとまばたき設定（キャラクター画面の「口パクとまばたき」パネル。サンプル素材にはパーツ差分画像が無いため登録 UI のみ撮影）
import { join } from "node:path";
import { ENGINE, type Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  const akari = who(s, "アカリ");
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「ねえ、少しだけ寄り道していかない？　星がよく見える場所があるんだ」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Hey, want to take a little detour? I know a place where you can really see the stars."
`,
    ),
  );
  await s.open();
  await s.view("キャラクター");
  await s.page.locator(".chars-item", { hasText: akari }).first().click();
  await s.page.waitForTimeout(800);
  const normal = s.page.locator(".chars-variant", { hasText: "normal" }).first();
  const button = s.page.locator(".chars-actions button", { hasText: s.t("口パクとまばたき") }).first();
  await s.shot("h-chara-lipsync-open", { mark: [normal, button], full: true });
  await normal.click();
  await s.page.waitForTimeout(800);
  const detail = s.page.locator(".chars-detail").first();
  await detail.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(300);
  const lip = s.page.locator(".chars-detail .chars-field", { hasText: s.t("口パク") }).first();
  const blink = s.page.locator(".chars-detail .chars-field", { hasText: s.t("まばたき") }).first();
  await s.shot("h-chara-lipsync-panel", { mark: [lip.locator(".chars-frames > .ghost"), blink.locator(".chars-frames > .ghost")], clip: detail });

  // 動作確認のみ（撮影なし）: 重ね画像を選択すると cast.json の lip に登録され、ゲーム画面上で立ち絵のオーバーレイ要素が生成されることを検証する
  await lip.locator("input[type=file]").setInputFiles(join(ENGINE, "site/tutorial/assets/characters/栞/think.webp"));
  await s.page.waitForTimeout(1500);
  const cast = JSON.parse(s.read("cast.json")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, { lip?: string[] }> }> }> };
  console.log("lip:", JSON.stringify(cast.cast[akari]!.appearances["default"]!.variants["normal"]!.lip));
  const g = await s.browser.newPage({ viewport: { width: 1280, height: 720 } });
  await g.goto(new URL("?start=start&autostart=1&skip=1", s.url).href, { waitUntil: "networkidle" });
  let seen = 0;
  for (let i = 0; i < 20; i++) {
    seen = Math.max(seen, await g.evaluate(() => [...document.querySelectorAll<HTMLImageElement>(".sprite-face img")].filter((img) => img.style.visibility === "visible").length));
    await g.waitForTimeout(100);
  }
  console.log("face layers shown while text runs:", seen);
  await g.close();
}
