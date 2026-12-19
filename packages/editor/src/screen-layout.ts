import type { ScreenLayoutIssue } from "./protocol.ts";

/** プレイヤーの DOM 上で画面内の操作要素（ボタン、リンク、フォーム要素）の画面外はみ出し・テキスト切れ・要素間の重なりを検出する（背景や立ち絵は演出要素のため対象外）。 */
export function inspectScreenLayout(): ScreenLayoutIssue[] {
  const stage = document.querySelector(".stage");
  if (!stage) return [];
  const bounds = stage.getBoundingClientRect();
  const panels = [...stage.querySelectorAll<HTMLElement>(".lm-screen, .lm-dialog-backdrop, .lm-panel")].filter((p) => p.getClientRects().length && getComputedStyle(p).visibility !== "hidden");
  const scope = panels.at(-1) ?? stage;
  const elements = scope.querySelectorAll<HTMLElement>('button, a[href], input, select, [role="button"]');
  const items: { label: string; rect: DOMRect; element: HTMLElement }[] = [];
  const issues: ScreenLayoutIssue[] = [];
  const tolerance = 3;
  for (const element of elements) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (!rect.width || !rect.height || style.visibility !== "visible" || Number(style.opacity) <= 0.05 || element.closest("[aria-hidden=true], [inert]")) continue;
    let clipped = false;
    for (let parent = element.parentElement; parent && parent !== scope && parent !== stage; parent = parent.parentElement) {
      const s = getComputedStyle(parent);
      if (/^(auto|scroll)$/.test(s.overflowX) || /^(auto|scroll)$/.test(s.overflowY)) {
        const view = parent.getBoundingClientRect();
        if (rect.left < view.left - tolerance || rect.top < view.top - tolerance || rect.right > view.right + tolerance || rect.bottom > view.bottom + tolerance) {
          clipped = true;
          break;
        }
      }
    }
    if (clipped) continue;
    const label = (element.getAttribute("aria-label") || element.textContent || element.getAttribute("title") || element.getAttribute("data-role") || element.tagName).trim().replace(/\s+/g, " ").slice(0, 80);
    if (rect.left < bounds.left - tolerance || rect.top < bounds.top - tolerance || rect.right > bounds.right + tolerance || rect.bottom > bounds.bottom + tolerance) issues.push({ kind: "outside", label });
    if ((style.overflowX === "hidden" || style.overflowX === "clip") && element.scrollWidth > element.clientWidth + tolerance) issues.push({ kind: "clipped", label });
    if ((style.overflowY === "hidden" || style.overflowY === "clip") && element.scrollHeight > element.clientHeight + tolerance) issues.push({ kind: "clipped", label });
    for (const other of items) {
      if (element.contains(other.element) || other.element.contains(element)) continue;
      const x = Math.min(rect.right, other.rect.right) - Math.max(rect.left, other.rect.left);
      const y = Math.min(rect.bottom, other.rect.bottom) - Math.max(rect.top, other.rect.top);
      if (x > tolerance && y > tolerance && x * y >= Math.min(rect.width * rect.height, other.rect.width * other.rect.height) * 0.15) issues.push({ kind: "overlap", label, other: other.label });
    }
    items.push({ label, rect, element });
  }
  return issues.slice(0, 20);
}
