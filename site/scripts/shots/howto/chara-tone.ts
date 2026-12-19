// 立ち絵の色調補正（@tone による夜・夕方の色調適用、「ゲームの設定」でのカスタム色調追加）のスクリーンショット撮影
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  const akari = who(s, "アカリ");
  const waitForSprite = async (g: Page) => {
    await g.locator(`.sprite[data-who="${akari}"]`).waitFor({ timeout: 45000 });
  };
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「すっかり暗くなっちゃったね」
@bg hill_night.webp time=1s
アカリ「でも、ここからだと星がよく見える」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "It's gotten really dark, hasn't it?"
@bg hill_night.webp time=1s
Akari "But you can see the stars so well from here."
`,
    ),
  );
  await s.open();
  // 色調を変える前の夜の場面
  await s.play("h-chara-tone-before", { skip: 2, before: waitForSprite });

  await s.blocks();
  await s.searchParts(tr(s, "色調", "tone"));
  await s.addPart("色調", "hill_night", "system");
  await s.setText("tone", "night");
  await s.setText("time", "1000");
  await s.save();
  await s.shot("h-chara-tone-part", { mark: [s.part("色調", "system"), s.field("tone"), s.field("time")] });
  await s.play("h-chara-tone-after", { skip: 2, wait: 5000, before: waitForSprite });
  console.log(s.scenario());

  // カスタム色調の登録（「ゲームの設定」→「立ち絵の色調」）。
  // フォーム操作の手順を省くため、あらかじめ liminalia.json に定義を書き込んでから設定画面を開いて撮影する
  const json = JSON.parse(s.read("liminalia.json"));
  json.ui = { ...(json.ui ?? {}), tones: { rain: { color: "#a0b0c8", saturation: 0.8, brightness: 0.9 } } };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
  await s.open();
  await s.view("ゲーム設定");
  const section = await s.gameSection("tones");
  await section.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(1200);
  await s.shot("h-chara-tone-custom", { mark: [section] });
  console.log("liminalia.json ui.tones:", JSON.stringify((JSON.parse(s.read("liminalia.json")) as { ui?: { tones?: unknown } }).ui?.tones));

  // 動作確認のみ（撮影なし）: 追加したカスタム色調名（rain）が @tone で適用されることを検証する
  const sou = who(s, "ソウ");
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
@chara アカリ normal
@tone rain
アカリ「雨、降ってきたね」
`,
      `# start
@bg hill_night.webp
@chara Akari normal
@tone rain
Akari "Looks like it's starting to rain."
`,
    ),
  );
  const g = await s.browser.newPage({ viewport: { width: 1280, height: 720 } });
  const warnings: string[] = [];
  g.on("console", (m) => {
    if (m.text().includes("色調")) warnings.push(m.text());
  });
  await g.goto(new URL("?start=start&autostart=1&skip=1", s.url).href, { waitUntil: "networkidle" });
  await g.waitForTimeout(3000);
  const filter = await g.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`.sprite[data-who="${id}"]`);
    return el ? el.style.getPropertyValue("--tone-filter") : "(no sprite)";
  }, akari);
  console.log("rain tone filter:", filter, "warnings:", warnings);

  // 動作確認のみ（撮影なし）: who 指定で特定キャラクターのみ適用され、none で解除されることを検証する
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal at=left
@chara ソウ normal at=right
@tone sepia who=アカリ
アカリ「むかしの写真みたい」
@tone none
アカリ「戻った」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal at=left
@chara Sou normal at=right
@tone sepia who=Akari
Akari "It's like an old photo."
@tone none
Akari "Back to normal."
`,
    ),
  );
  for (const skip of [1, 2]) {
    await g.goto(new URL(`?start=start&autostart=1&skip=${skip}`, s.url).href, { waitUntil: "networkidle" });
    await g.waitForTimeout(2500);
    const tones = await g.evaluate((ids) =>
      ids.map((id) => {
        const f = document.querySelector<HTMLElement>(`.sprite[data-who="${id}"]`)?.style.getPropertyValue("--tone-filter") ?? "";
        const name = /#([\w-]+)/.exec(f)?.[1];
        const values = name ? document.getElementById(name)?.querySelector("feColorMatrix")?.getAttribute("values") : null;
        return `${id}: ${f || "-"} ${values ?? ""}`;
      }),
    [akari, sou]);
    console.log(`page ${skip}:`, tones.join(" / "));
  }
  await g.close();
}
