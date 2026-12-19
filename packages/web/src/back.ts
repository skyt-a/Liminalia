/**
 * 「戻る」操作（Android の戻るボタン・戻るジェスチャー、モバイルブラウザの履歴戻る: window.__liminalia.back）をシステム画面より優先して捕捉するハンドラスタック。
 * @text-input や @dialog のようにシステム画面管理外で開くモーダル UI が登録し、LIFO（後入れ先出し）順で呼び出す。
 */
const handlers: (() => boolean)[] = [];

/** 戻るハンドラをスタックに積み、登録解除関数を返す。 */
export function pushBackHandler(handler: () => boolean): () => void {
  handlers.push(handler);
  return () => {
    const i = handlers.lastIndexOf(handler);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** スタック最上位のハンドラを実行する（処理した場合は true、システム画面へ委譲する場合は false、スタックが空なら null）。 */
export function runBackHandler(): boolean | null {
  const top = handlers.at(-1);
  return top ? top() : null;
}

/**
 * モバイルブラウザおよびスタンドアロン PWA のブラウザ「戻る」操作をゲーム内の戻る動作に割り当てる。
 * ダミーの履歴エントリを1件 pushState しておき、popstate 発火時に back() が処理した場合は再度 pushState し、未処理（タイトル画面等）ならそのまま前ページへ戻す。
 * Chrome の User Activation 要件（ユーザー操作なしで積んだ履歴が戻る時にスキップされる挙動）に対応するため、click / keydown 時に履歴エントリを補充する。
 */
export function installHistoryBack(back: () => boolean, win: Window = window): void {
  const standalone = typeof win.matchMedia === "function" && win.matchMedia("(display-mode: standalone)").matches;
  const nav = win.navigator;
  // iPadOS の Safari はデスクトップ版 UA（Macintosh）を返すため maxTouchPoints でもモバイル判定する
  const mobile = /Android|iPhone|iPad|iPod|Mobile/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
  if (!standalone && !mobile) return;
  const MARK = "liminalia-back";
  const armed = () => (win.history.state as { [MARK]?: boolean } | null)?.[MARK] === true;
  const arm = () => {
    if (!armed()) win.history.pushState({ ...(win.history.state ?? {}), [MARK]: true }, "");
  };
  win.addEventListener("click", arm, { capture: true });
  win.addEventListener("keydown", arm, { capture: true });
  win.addEventListener("popstate", () => {
    // ダミー履歴エントリから戻った popstate イベント時のみ処理する
    if (armed()) return;
    let handled = false;
    try {
      handled = back();
    } catch (e) {
      console.warn(e);
    }
    if (handled) arm();
    else win.history.back();
  });
}
