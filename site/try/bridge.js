// プレイグラウンド用プレイヤーの index.html にエンジン本体より先に注入されるブリッジスクリプト（scripts/prepare-try.mjs が挿入）。
// エンジン本体には手を加えず、以下の 3 点のフックを追加する:
// - project/scenario/<name>.lim の fetch に対し、親ページ（src/pages/try.astro）から渡されたシナリオを返す。
//   親ページは window.__limTry.source(name) で「はじめから」押下時点のシナリオ文字列を返す（存在しないファイルは null）。
//   親ページが存在しない場合（プレイヤー単体で開いた場合）は、ビルド成果物に同梱されたサンプルシナリオをそのまま読み込む。
// - ?autostart=1 で開始ゲート（「クリックで開始」）を省略して起動した場合、最初のポインタ／キー操作で Web Audio をアンロックする。
// - 英語版（?lang=en）で開いた場合、エンジンの開始ゲートの日本語文言（「クリックで開始」）を "Click to start" に書き換える。
(() => {
  let host = null;
  try {
    if (window.parent !== window && window.parent.__limTry) host = window.parent.__limTry;
  } catch {
    host = null;
  }
  if (host) {
    const realFetch = window.fetch.bind(window);
    const scenario = new URL("project/scenario/", location.href).pathname;
    window.fetch = (input, init) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, location.href);
      if (url.origin === location.origin && url.pathname.startsWith(scenario) && url.pathname.endsWith(".lim")) {
        const name = decodeURIComponent(url.pathname.slice(scenario.length, -".lim".length));
        const text = host.source(name);
        return Promise.resolve(text === null ? new Response("", { status: 404 }) : new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      }
      return realFetch(input, init);
    };
  }
  const unlock = () => {
    try {
      window.__liminalia?.host?.audio?.unlock?.();
    } catch {
      // Web Audio のアンロックに失敗してもゲーム進行自体は継続できるため無視する
    }
  };
  addEventListener("pointerdown", unlock, { capture: true });
  addEventListener("keydown", unlock, { capture: true });
  if (new URLSearchParams(location.search).get("lang") === "en" && new URLSearchParams(location.search).get("autostart") !== "1") {
    const relabel = () => {
      const gate = document.querySelector(".layer.start");
      if (!gate) return false;
      watch.disconnect();
      gate.textContent = "Click to start";
      return true;
    };
    const watch = new MutationObserver(relabel);
    addEventListener("DOMContentLoaded", () => {
      if (!relabel()) watch.observe(document.body, { childList: true, subtree: true });
    });
  }
})();
