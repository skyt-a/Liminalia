/**
 * スマホ版でブラウザの戻る操作（Android の戻るボタン/ジェスチャー、iOS の画面端スワイプ）によりドロワーやモーダルを閉じる仕組み。
 * パネルを開く際に history エントリを 1 つ積み、戻る操作で最上位パネルを閉じる。画面上の閉じるボタンで閉じた場合は積んだ履歴を巻き戻す（その popstate では閉じ処理を行わない）。
 * これを行わないと、戻る操作でアプリ自体が閉じたりプロジェクト選択画面へ戻ってしまう。
 */
interface Entry {
  id: number;
  close: () => void;
}

const stack: Entry[] = [];
let seq = 0;
/** プログラム側から history.go で巻き戻し中の残り回数（該当分の popstate は無視する）。 */
let ignoring = 0;
/** 履歴巻き戻し中に新しく開かれたパネルの待機キュー（巻き戻し完了後に history.pushState しないと遷移先がずれるため）。 */
const waiting: Entry[] = [];
let listening = false;

const push = (entry: Entry) => history.pushState({ ...(history.state as object | null), liminaliaBack: entry.id }, "");

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", () => {
    if (ignoring > 0) {
      ignoring--;
      if (ignoring === 0) for (const e of waiting.splice(0)) push(e);
      return;
    }
    stack.pop()?.close();
  });
}

/**
 * パネルオープン時に登録し、戻る操作で close を呼び出す。戻り値の解除関数は画面内の閉じるボタン押下時に呼ぶ（積んだ履歴を巻き戻す。複数回呼んでも安全）。
 */
export function closeOnBack(close: () => void): () => void {
  listen();
  const entry: Entry = { id: ++seq, close };
  stack.push(entry);
  if (ignoring > 0) waiting.push(entry);
  else push(entry);
  return () => {
    const i = stack.indexOf(entry);
    if (i < 0) return;
    // このパネルより上に積まれた子パネルもまとめて除去する（まだ history に push していない待機分は巻き戻し数に含めない）
    const removed = stack.splice(i);
    const steps = removed.filter((e) => {
      const w = waiting.indexOf(e);
      if (w < 0) return true;
      waiting.splice(w, 1);
      return false;
    }).length;
    if (steps === 0) return;
    ignoring++;
    history.go(-steps);
  };
}

/**
 * スマホ版（html.is-mobile）のときのみ closeOnBack を有効化し、デスクトップ版では履歴を積まず no-op の解除関数を返す。
 * メニュー、確認ダイアログ、コマンドパレット（⌘K）、マージパネル、パーツ挿入パネルなどデスクトップ・スマホ共通コンポーネントで使用する。
 */
export function closeOnBackIfMobile(close: () => void): () => void {
  return typeof document !== "undefined" && document.documentElement.classList.contains("is-mobile") ? closeOnBack(close) : () => undefined;
}

/** 現在スタックに積まれているパネル数を返す（テスト用）。 */
export function backDepth(): number {
  return stack.length;
}
