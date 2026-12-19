// 立ち絵の位置とサイズ調整（キャラクター画面「位置」タブでのドラッグ操作、x / y の直接座標指定）のスクリーンショット撮影
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  const akari = who(s, "アカリ");
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「ここからだと、町がぜんぶ見えるんだ」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "From here, you can see the whole town."
`,
    ),
  );
  await s.open();
  await s.blocks();
  await s.select(tr(s, "ここからだと", "From here"));
  await s.settle(1500);

  // キャラクターの画面の「位置」
  await s.view("キャラクター");
  const positionTab = s.page.locator(".chars-bar").getByRole("button", { name: s.t("位置", "cast.modes.position"), exact: true });
  await positionTab.click({ timeout: 90000 });
  const f = s.page.frameLocator("iframe.cast-frame").first();
  await f.locator("#target:not([hidden])").waitFor({ timeout: 90000 });
  await f.locator("#who").selectOption(akari);
  // 背景を敷く
  await f.locator("#background").selectOption({ value: "hill_dusk.webp" });
  await s.shot("h-chara-position-tab", { mark: [positionTab, f.locator("#who"), f.locator("#variant"), f.locator("#position")], full: true });

  // ホイールで大きくする（中心を保つ）
  let box = (await f.locator("#target").boundingBox())!;
  const cx = box.x + box.width / 2;
  await s.page.mouse.move(cx, box.y + box.height / 2);
  for (let i = 0; i < 3; i++) {
    await s.page.mouse.wheel(0, -100);
    await s.page.waitForTimeout(150);
  }
  await s.page.waitForTimeout(500);
  // ドラッグで少し下へ
  box = (await f.locator("#target").boundingBox())!;
  const cy = box.y + box.height / 2;
  await s.page.mouse.move(cx, cy);
  await s.page.mouse.down();
  await s.page.mouse.move(cx, cy + 20, { steps: 8 });
  await s.page.mouse.move(cx, cy + 40, { steps: 8 });
  await s.page.mouse.up();
  await s.page.waitForTimeout(500);
  const values = await Promise.all(["left", "top", "width", "height"].map((id) => f.locator(`#${id}`).inputValue()));
  console.log("frame:", values.join(" "));
  await s.shot("h-chara-position-drag", { mark: [f.locator("#target"), f.locator(".numbers")], full: true });

  // 調整結果をすべての表情差分に反映する（確認ダイアログを承認）
  s.page.once("dialog", (d) => {
    console.log("dialog:", d.message());
    void d.accept();
  });
  await f.locator("#sync-all").click();
  await s.page.waitForTimeout(800);
  await s.shot("h-chara-position-sync", { mark: [f.locator("#sync-all"), f.locator("#save")], full: true });
  await f.locator("#save").click();
  await s.page.waitForTimeout(1500);
  const cast = JSON.parse(s.read("cast.json")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, { frame?: unknown }> }> }> };
  const variants = cast.cast[akari]!.appearances["default"]!.variants;
  for (const [k, v] of Object.entries(variants)) console.log("cast:", k, JSON.stringify(v.frame));

  await s.play("h-chara-position-game", { skip: 1 });

  // x / y パラメータでの直接配置（@chara 行を選択して右ペインから入力。フォーム自体の画像は記事内で未使用のため撮影しない）
  await s.blocks();
  await s.edit(new RegExp(`${akari}.*normal`));
  await s.setText("x", "80");
  await s.setText("y", "60");
  await s.save();
  await s.play("h-chara-position-xy-game", { skip: 1 });
  console.log(s.scenario());
}
