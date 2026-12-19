import { TEXT } from "./strings.ts";
import type { ScreenTemplates } from "./template.ts";
import { swallow } from "./ui.ts";

let messageId = 0;

/**
 * はい／いいえの確認ダイアログを HTML テンプレート（標準または `ui.templates.confirm`）から生成する。返された `el` は回答確定時に自動で DOM から除去される。
 * `close()` で外部からキャンセル終了（結果は `false`。Esc / 右クリック / パッド B 押下時にシステム側から呼ばれる）できる。
 * テンプレート内に `dialog` / `alertdialog` ロールがない場合はルート要素に `role="alertdialog"` を付与し、`data-field="message"` を `aria-describedby` に紐づける。
 */
export function confirmScreen(templates: ScreenTemplates, message: string, kind: string): { el: HTMLElement; answer: Promise<boolean>; close(): void } {
  let settle: (ok: boolean) => void = () => undefined;
  const answer = new Promise<boolean>((resolve) => (settle = resolve));
  let done = false;
  const finish = (ok: boolean) => {
    if (done) return;
    done = true;
    view.dispose();
    view.el.remove();
    settle(ok);
  };
  // 画面スクリプト（`ui/screens/confirm/confirm.js`）があればルート要素と API を渡す（`api.result(true)` で「はい」確定）
  const view = templates.screen("confirm", {
    fields: { message, yes: TEXT.confirm.yes, no: TEXT.confirm.no, kind },
    roles: { ok: () => finish(true), cancel: () => finish(false), close: () => finish(false) },
    result: (value) => finish(value === true),
  });
  const root = view.el;
  if (!root.matches("[role=dialog], [role=alertdialog]") && !root.querySelector("[role=dialog], [role=alertdialog]")) root.setAttribute("role", "alertdialog");
  // 確認メッセージをアクセシブル説明文に設定する（見出しがあれば `aria-labelledby` に使い、見出しのないテンプレートでは確認文自体をラベルにして無名ダイアログを防ぐ）
  const dialog = root.matches("[role=dialog], [role=alertdialog]") ? root : root.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]")!;
  const text = root.querySelector<HTMLElement>('[data-field="message"]');
  if (text) {
    text.id ||= `lm-confirm-message-${++messageId}`;
    if (!dialog.hasAttribute("aria-describedby")) dialog.setAttribute("aria-describedby", text.id);
    if (!root.querySelector(".lm-screen-title, h1, h2") && !dialog.hasAttribute("aria-label") && !dialog.hasAttribute("aria-labelledby")) dialog.setAttribute("aria-labelledby", text.id);
  }
  swallow(root);
  const first = view.autofocus;
  if (first) requestAnimationFrame(() => first.focus({ preventScroll: true }));
  return { el: root, answer, close: () => finish(false) };
}
