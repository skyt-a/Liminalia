import { TEXT } from "./system/strings.ts";
import "./build-watch.css";

/**
 * Web 配信版でプレイ中にデプロイされた新バージョンを検知して再読み込みを案内するウォッチャー（開発サーバー・デスクトップ版・モバイルアプリでは不使用）。
 * - 起動時のビルドタイムスタンプ（project/build.json の date）とサーバー上の最新値（SW キャッシュをバイパスする project/build.json?lm-latest）を比較する。
 * - Service Worker（lm-sw.js）利用時は waiting 状態の新 Worker の存在からも更新を検知する（リロードするまでは旧 Worker により整合した旧アセット一式でプレイ継続可能）。
 * - 更新検知時はステージ上に更新通知バナーを表示し、「読み直す」押下で新 Worker を有効化してからリロードする（リロード前のオートセーブはシステム画面側の unload 処理が担う）。
 * チェックは起動直後の遅延実行、タブ復帰時（visibilitychange）、および一定間隔タイマーで行う。
 */
export interface BuildWatchOptions {
  /** 起動時点のビルド識別タイムスタンプ。 */
  stamp: string;
  /** 更新通知バナーの配置先コンテナ（ステージ要素）。 */
  parent: HTMLElement;
  /** 配信サーバー上の最新タイムスタンプ取得関数（テスト差し替え用、取得失敗時は null）。 */
  latest?(): Promise<string | null>;
  /** 定期チェックの間隔（ミリ秒、既定は 10 分）。 */
  every?: number;
}

export interface BuildWatch {
  /** 即座に更新チェックを実行し、新バージョンを検知したらバナーを表示して true を返す。 */
  check(): Promise<boolean>;
  dispose(): void;
}

async function latestStamp(): Promise<string | null> {
  try {
    const r = await fetch("project/build.json?lm-latest", { cache: "no-store" });
    if (!r.ok) return null;
    const json = (await r.json()) as { date?: unknown };
    return typeof json.date === "string" ? json.date : null;
  } catch {
    return null;
  }
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  try {
    return (await navigator.serviceWorker?.getRegistration()) ?? null;
  } catch {
    return null;
  }
}

export function watchBuild(o: BuildWatchOptions): BuildWatch {
  let shown = false;
  let banner: HTMLElement | null = null;
  const show = () => {
    if (shown) return;
    shown = true;
    const text = document.createElement("span");
    text.textContent = TEXT.update.web;
    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "lm-update-reload";
    reload.textContent = TEXT.update.reload;
    reload.addEventListener("click", () => void restart());
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = TEXT.close;
    close.addEventListener("click", () => banner?.remove());
    banner = document.createElement("div");
    banner.className = "lm-update";
    banner.setAttribute("role", "status");
    banner.append(text, reload, close);
    // バナー上のクリックやホイール操作が背面の本文送りに伝播しないよう遮断する
    for (const type of ["click", "wheel", "pointerdown"] as const) banner.addEventListener(type, (e) => e.stopPropagation());
    o.parent.append(banner);
  };
  /** 待機中の新 Service Worker へ切り替えてからページをリロードする（タイムアウト付き）。 */
  const restart = async () => {
    const reg = await registration();
    // build.json の更新だけ先に検知され、新 Service Worker の検出がまだ始まっていない場合は update() を試みる
    if (reg && !reg.waiting && !reg.installing) {
      await Promise.race([
        reg.update().catch(() => {
          // update チェックに失敗しても既に installing / waiting の Worker があれば後続処理へ進む
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
      ]);
    }
    const next = reg?.waiting ?? reg?.installing ?? null;
    if (next) {
      const reached = (states: readonly string[], ms: number) =>
        Promise.race([
          new Promise<void>((resolve) => {
            const done = () => states.includes(next.state) && resolve();
            next.addEventListener("statechange", done);
            done();
          }),
          new Promise((r) => setTimeout(r, ms)),
        ]);
      await reached(["installed", "activating", "activated", "redundant"], 10_000);
      // controllerchange が発火しない WebKit 環境でも確実に切り替わるよう state が activated になるまで待機する
      next.postMessage("lm-skip-waiting");
      await reached(["activated", "redundant"], 3000);
      // タイムアウトまでに activated へ遷移しなかった場合は登録解除してからリロードし、新ビルドを直接読み込ませる
      if (next.state !== "activated") await reg?.unregister().catch(() => false);
    }
    location.reload();
  };
  const check = async (): Promise<boolean> => {
    if (shown) return true;
    const reg = await registration();
    // Service Worker のスクリプト更新チェックも並行してトリガーする（更新があれば updatefound で検知）
    void reg?.update().catch(() => undefined);
    const latest = await (o.latest ?? latestStamp)();
    if ((latest !== null && latest !== o.stamp) || (reg?.waiting && navigator.serviceWorker?.controller)) {
      show();
      return true;
    }
    return false;
  };
  // 既存 Worker 稼働中に新 Worker のインストールが完了して待機状態に入ったら更新バナーを表示する
  void registration().then((reg) => {
    reg?.addEventListener("updatefound", () => {
      const next = reg.installing;
      next?.addEventListener("statechange", () => {
        if (next.state === "installed" && navigator.serviceWorker?.controller) show();
      });
    });
  });
  const onVisible = () => {
    if (document.visibilityState === "visible") void check();
  };
  document.addEventListener("visibilitychange", onVisible);
  const first = setTimeout(() => void check(), 30_000);
  const timer = setInterval(() => void check(), o.every ?? 10 * 60_000);
  return {
    check,
    dispose() {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      banner?.remove();
    },
  };
}
