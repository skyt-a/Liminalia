import { desktopApi } from "./app/desktop.ts";

/**
 * OS ネイティブ通知（Studio が非アクティブな間に AI の承認待ちや完了を通知する）。
 * デスクトップ版ではネイティブアプリ側に委譲し（クリック時にウィンドウを前面化して該当ビューを開く）、ブラウザ版では Web Notification API を使用する。
 */

function browserNotification(): typeof Notification | null {
  return typeof Notification === "function" ? Notification : null;
}

/** OS 通知を利用可能な環境か判定する（非対応環境では設定トグル自体を表示しない）。 */
export function canOsNotify(): boolean {
  return typeof desktopApi()?.notify === "function" || browserNotification() !== null;
}

/** 通知有効化時に権限を要求する（デスクトップ版は常時利用可能）。拒否された場合は false を返す。 */
export async function allowOsNotify(): Promise<boolean> {
  if (typeof desktopApi()?.notify === "function") return true;
  const N = browserNotification();
  if (!N) return false;
  if (N.permission === "granted") return true;
  if (N.permission === "denied") return false;
  try {
    return (await N.requestPermission()) === "granted";
  } catch {
    // 権限要求が失敗する環境では通知を無効とする
    return false;
  }
}

/** Studio のウィンドウまたはタブが非表示・非フォーカス状態か判定する。 */
export function lookingAway(): boolean {
  return document.hidden || !document.hasFocus();
}

/** OS 通知を表示する。クリックされたら open を呼び出す（デスクトップ版はアプリ側が view を開く）。 */
export function osNotify(title: string, body: string, view: string, open: () => void): void {
  const desktop = desktopApi();
  if (typeof desktop?.notify === "function") {
    // OS 通知に失敗しても Studio 内のトースト通知とタブバッジは維持される
    void desktop.notify({ title, body, view }).catch(() => undefined);
    return;
  }
  const N = browserNotification();
  if (!N || N.permission !== "granted") return;
  try {
    const n = new N(title, { body });
    n.onclick = () => {
      window.focus();
      open();
      n.close();
    };
  } catch {
    // Notification 生成に失敗した場合は Studio 内通知のみにフォールバックする
  }
}
