import { workCss } from "virtual:liminalia/work-css";

/**
 * プロジェクトのカスタム CSS（liminalia.json の ui.css）を <head> に適用する。
 * 開発サーバーおよびビルド時は virtual:liminalia/work-css から url() 解決済みの CSS を受け取る（ビルド時は参照アセットもバンドルされる）。
 *
 * - テーマやプラグインの CSS より後に評価されるよう <head> 末尾に <style> を配置し、後からプラグインや遅延チャンクの <style> / <link> が追加された場合も末尾へ移動し直す
 * - 開発サーバーでは CSS ファイル保存や ui.css 変更時に liminalia:work-css イベントでページリロードなしに差し替える
 * - Studio の画面編集タブで未保存のインライン CSS ドラフト（setWorkCssDraft）はカスタム CSS のさらに後ろに追加する
 * - Studio で未保存のファイル単位ドラフト（setWorkCssFileDraft）は該当ファイルの CSS を一時置換し、ui.css 未登録のファイルなら末尾に追加する
 */

/** 開発サーバーがカスタム CSS をホットリロードする際のカスタムイベント名（detail は workCss と同じ配列形式）。 */
export const WORK_CSS_EVENT = "liminalia:work-css";

let files: readonly { file: string; css: string }[] = workCss;
let draftText = "";
/** Studio で編集中の未保存 CSS ファイルのドラフト（なければ null）。 */
let fileDraft: { file: string; css: string } | null = null;
const styles: HTMLStyleElement[] = [];
let draftStyle: HTMLStyleElement | null = null;
let installed = false;

/** このモジュールが管理する <style> 要素一覧（カスタム CSS 群の末尾に未保存ドラフトを連結）。 */
const ours = (): HTMLStyleElement[] => [...styles, ...(draftStyle ? [draftStyle] : [])];

function render(): void {
  const shown = fileDraft ? (files.some((f) => f.file === fileDraft!.file) ? files.map((f) => (f.file === fileDraft!.file ? fileDraft! : f)) : [...files, fileDraft]) : files;
  while (styles.length > shown.length) styles.pop()!.remove();
  shown.forEach((f, i) => {
    let el = styles[i];
    if (!el) {
      el = document.createElement("style");
      styles.push(el);
    }
    el.dataset.lmWorkCss = f.file;
    if (el.textContent !== f.css) el.textContent = f.css;
  });
  if (draftText !== "" && !draftStyle) {
    draftStyle = document.createElement("style");
    draftStyle.dataset.lmWorkCss = "draft";
  }
  if (draftStyle) draftStyle.textContent = draftText;
  toEnd();
}

/** 管理下の <style> 要素群を <head> 末尾へ移動する（すでに末尾に並んでいれば何もしない）。 */
function toEnd(): void {
  const list = ours();
  if (list.length === 0) return;
  const tail = [...document.head.children].slice(-list.length);
  if (tail.length === list.length && list.every((el, i) => tail[i] === el)) return;
  document.head.append(...list);
}

/** カスタム CSS の適用と <head> 監視を開始する（プラグインの setup 完了後に 1 回呼ぶ）。 */
export function installWorkCss(): void {
  if (installed) return;
  installed = true;
  render();
  // 外部から新しい <style> / <link> が追加されたら管理下の <style> を末尾へ再配置する（自身の要素移動は無視）
  new MutationObserver((records) => {
    const mine = new Set<Node>(ours());
    if (records.some((r) => [...r.addedNodes].some((n) => !mine.has(n) && (n instanceof HTMLStyleElement || n instanceof HTMLLinkElement)))) toEnd();
  }).observe(document.head, { childList: true });
  window.addEventListener(WORK_CSS_EVENT, (e) => {
    files = (e as CustomEvent<{ file: string; css: string }[]>).detail;
    render();
  });
}

/** Studio の画面編集タブで編集中の未保存 CSS ファイル内容をプレビュー適用する（null で解除）。 */
export function setWorkCssFileDraft(draft: { file: string; css: string } | null): void {
  fileDraft = draft;
  if (installed) render();
}

/** Studio の画面編集タブで未保存の追加 CSS ルールをプレビュー適用する（空文字列で解除）。 */
export function setWorkCssDraft(text: string): void {
  draftText = text;
  if (installed) render();
}
