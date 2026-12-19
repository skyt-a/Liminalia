import { SYSTEM_ACTIONS, type ScreenAction } from "../plugin.ts";
import { menuAllows, menuLabel, type MenuAction, type MenuContext, type MenuEntry } from "./menu.ts";
import type { ScreenTemplates } from "./template.ts";

const ACTION_NAMES: ReadonlySet<string> = new Set(SYSTEM_ACTIONS);

/**
 * 右クリックや Esc で開くゲーム中システムメニューを画面テンプレート（標準または ui.templates.menu）から生成する。
 * 項目を選択するとメニューを閉じて該当アクションを実行する（close はメニューを閉じるのみ）。
 * 項目の並び順と表示対象はテンプレートに従い、現在の状態で実行不可のアクション（menuAllows が false）は非表示にする。
 * screens にはメニューへ追加するカスタム登録画面（defineScreen の menu: true）を渡す。
 * 既存 CSS やテストセレクタとの互換性のため各ボタンに data-action 属性を付与し、カスタムスクリプト（ui/screens/menu/menu.js）があれば実行する。
 */
export function menuPanel(templates: ScreenTemplates, o: MenuContext & { auto: boolean; skip: boolean; screens?: { action: ScreenAction; label: string }[]; run(a: MenuEntry): void; close(): void }): { el: HTMLElement; dispose(): void } {
  const roles: Record<string, (() => void) | null> = { close: o.close };
  for (const action of SYSTEM_ACTIONS) roles[action] = menuAllows(action, o) ? () => o.run(action) : null;
  const view = templates.screen("menu", {
    fields: { auto: String(o.auto), skip: String(o.skip) },
    roles,
    lists: { screens: (o.screens ?? []).map((s) => ({ fields: { label: s.label }, roles: { open: () => o.run(s.action) } })) },
  });
  const root = view.el;
  for (const b of root.querySelectorAll<HTMLElement>("[data-role]")) {
    const action = b.dataset.role as MenuAction;
    if (!ACTION_NAMES.has(action)) continue;
    b.dataset.action = action;
    // ラベルが空のボタン要素にはそのアクションの標準ラベル文字列を設定する
    if (!b.hasChildNodes()) b.textContent = menuLabel(action);
  }
  (o.screens ?? []).forEach((s, i) => {
    const row = view.items("screens")[i];
    if (row) (row.matches("[data-role]") ? row : (row.querySelector<HTMLElement>("[data-role]") ?? row)).dataset.action = s.action;
  });
  // モーダル背景（ルート要素自身）をクリックした場合はメニューを閉じる
  root.addEventListener("click", (e) => {
    if (e.target === root) o.close();
  });
  const first = view.autofocus;
  if (first) requestAnimationFrame(() => first.focus({ preventScroll: true }));
  return { el: root, dispose: view.dispose };
}
