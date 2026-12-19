import type { BrowserContext, Page } from "playwright-core";

/**
 * E2E 検証スクリプトから Studio 独自の確認ダイアログ（client/confirm-dialog.tsx の askConfirm）へ自動応答するヘルパー。
 * ブラウザ標準の confirm() と異なり Playwright の "dialog" イベントが発火しないため、ダイアログ表示時に decide へ文言を渡し、
 * true なら「はい」、false なら「キャンセル」をクリックする。Page または BrowserContext に対して1度登録すればリロード後も有効になる。
 */
export async function autoConfirm(target: Page | BrowserContext, decide: (message: string) => boolean | Promise<boolean>): Promise<void> {
  await target.exposeBinding("__studioConfirmAnswer", async (_source, message: string) => decide(message));
  await target.addInitScript(() => {
    const seen = new WeakSet<Element>();
    new MutationObserver(() => {
      for (const d of document.querySelectorAll("dialog.confirm-dialog")) {
        if (seen.has(d)) continue;
        seen.add(d);
        const text = d.querySelector(".confirm-dialog-text")?.textContent ?? "";
        void (window as unknown as { __studioConfirmAnswer(m: string): Promise<boolean> }).__studioConfirmAnswer(text).then((yes) => {
          d.querySelector<HTMLButtonElement>(yes ? "footer .primary" : "footer .ghost")?.click();
        });
      }
    }).observe(document, { childList: true, subtree: true });
  });
}
