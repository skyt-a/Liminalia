import type { Locator, Page } from "playwright-core";

/**
 * ゲーム設定画面の指定セクション（.game-section）を見出しボタンクリックで展開し、その Locator を返す（すでに開いていればクリックしない）。
 * 検索クエリが空の間は選択中セクションのフィールドのみが DOM に描画される（game-view.tsx の updateSections）。
 * root にはゲーム設定ビュー（.view-surface[data-view="game"]）または Page を渡す。
 */
export async function openGameSection(root: Locator | Page, id: string): Promise<Locator> {
  const section = root.locator(`.game-section[data-section="${id}"]`);
  const button = section.locator(":scope > .game-heading > .game-category-button");
  await button.waitFor();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await section.locator(":scope > .game-category-body").waitFor();
  return section;
}

/** 指定された data-field 属性を持つフィールド（.game-field）の親セクションを展開し、そのフィールドの Locator を返す。 */
export async function openGameField(root: Locator | Page, path: string): Promise<Locator> {
  const field = root.locator(`.game-section [data-field="${path}"]`).first();
  await field.waitFor({ state: "attached" });
  const id = await field.evaluate((el) => el.closest<HTMLElement>(".game-section")?.dataset.section ?? "");
  await openGameSection(root, id);
  await field.waitFor();
  return field;
}
