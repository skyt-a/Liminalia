import { tr } from "../lang.ts";

const STARTUP_TIMEOUT = 20_000;

/** 稼働中の Service Worker がある場合、画面を開いたままバックグラウンドで更新有無を確認する。 */
export async function checkForWorkerUpdate(registration?: ServiceWorkerRegistration): Promise<void> {
  try {
    const current = registration ?? await navigator.serviceWorker?.getRegistration();
    if (current && !current.installing && !current.waiting) await current.update();
  } catch (error) {
    // オフライン等で更新確認に失敗しても、インストール済みのバージョンでそのまま動作を継続できる
    console.debug("Could not check for a Studio update", error);
  }
}

/** 初回起動時に Service Worker がページの制御権を取得するまで待機する。タイムアウト時は呼び出し元の再試行画面へ制御を戻す。 */
export async function connectStudioWorker(workers: ServiceWorkerContainer): Promise<void> {
  const registration = workers.register("/sw.js", { scope: "/", updateViaCache: "none" });
  if (workers.controller) {
    void registration.then(checkForWorkerUpdate, (error: unknown) => console.debug("Could not check the Studio worker", error));
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const check = () => { if (workers.controller) finish(); };
    const finish = (error?: unknown) => {
      clearTimeout(timer);
      workers.removeEventListener("controllerchange", check);
      if (error !== undefined) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(tr(
      "Studio の起動に時間がかかっています。接続を確認して、再読み込みしてください。",
      "Studio is taking longer than expected to start. Check your connection, then reload.",
    ))), STARTUP_TIMEOUT);
    workers.addEventListener("controllerchange", check);
    void registration.then(check, (error: unknown) => finish(error ?? new Error(tr("Studio の起動に失敗しました。", "Studio couldn't start."))));
    check();
  });
}
