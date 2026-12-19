/**
 * `lim playtest` でブラウザページ内に注入して実行する自動進行スクリプト定義（外部モジュール非依存）。
 * デスクトップ版 Studio のメインプロセスがビルド済みブラウザ版を非表示ウィンドウで自動テストする際にも共有される（`packages/studio-desktop/src/main/playtest.ts`）。
 */

/** `lim playtest` の既定パラメータ（`--runs`, `--max-pages`, `--timeout`, `--stuck`）。 */
export const PLAYTEST_DEFAULTS = { runs: 1, maxPages: 5000, timeoutSeconds: 600, stuckSeconds: 20 } as const;

/**
 * タイトル画面から「はじめから」を開始するページ内評価スクリプト。標準システム画面の `newGame` またはカスタム画面の開始ボタンを押下し、
 * 既に本編画面に入っている場合を含め開始できれば true、開始できなければ false を返す。
 * 開始前に `host.automated = true` を有効化し、ユーザー操作待ちの画面（プラグイン画面、`@investigate`、`@text-input` 等）や動画は各コマンドの `autoplay` で自動進行させる（遷移先を選ぶ画面は通常の選択肢に変換され、`DRIVE_SOURCE` 側で選択する）。
 */
export const BEGIN_SOURCE = `(() => {
  const l = window.__liminalia;
  l.host.automated = true;
  if (l.screen().mode === "game") return true;
  if (typeof l.system.newGame === "function") {
    void l.system.newGame();
    return true;
  }
  const button = [...document.querySelectorAll("button, [role=button]")].find((b) => /はじめから|New Game|Start/i.test(b.textContent || ""));
  if (button) button.click();
  return !!button;
})()`;

/**
 * 本編を最後まで自動進行させるページ内評価スクリプト（トランスパイラが挿入する `__name` ヘルパー等の未定義参照を避けるため、`page.evaluate` へ文字列として渡す）。
 * 引数は `{ run, choose, maxPages, timeout, stuck }`。連続でページ送りを行い、選択肢では `choose` 配列を順に消費したのち `run + その選択肢への再訪回数` 番目を選択する。
 * `window.__liminaliaPlaytest`（`--log` / `--shots` / `--avoid-*` 用フック: `playtest-watch.ts`）が存在する場合は、各ページで `step`、選択肢で `pick`（`choose` 固定分を除く）および `choice` を呼び出す。
 */
export const DRIVE_SOURCE = `async (o) => {
  const l = window.__liminalia;
  const hook = window.__liminaliaPlaytest || null;
  const picks = [...o.choose];
  const seen = new Map();
  const choices = [];
  const deadline = performance.now() + o.timeout;
  let lastPages = -1;
  let lastAt = "";
  let moved = performance.now();
  for (;;) {
    const now = l.runtime() && l.runtime().at ? l.runtime().at.file + ":" + l.runtime().at.line : null;
    if (l.ended) return { outcome: "ended", pages: l.pages(), choices, at: now };
    if (l.screen().mode === "title") return { outcome: "title", pages: l.pages(), choices, at: now };
    if (performance.now() > deadline) return { outcome: "timeout", pages: l.pages(), choices, at: now };
    const pages = l.pages();
    if (pages !== lastPages || (now || "") !== lastAt) {
      lastPages = pages;
      lastAt = now || "";
      moved = performance.now();
    }
    if (pages >= o.maxPages) return { outcome: "max-pages", pages, choices, at: now };
    if (performance.now() - moved > o.stuck) return { outcome: "stuck", pages, choices, at: now };
    if (hook) await hook.step();
    const buttons = [...document.querySelectorAll(".layer.choices button")].filter((b) => !b.disabled);
    if (l.system.status && l.system.status.choosing && buttons.length > 0) {
      const key = buttons.map((b) => b.textContent || "").join("\\u0000");
      const n = seen.get(key) || 0;
      seen.set(key, n + 1);
      const explicit = picks.length > 0;
      let i = (explicit ? picks.shift() : o.run + n) % buttons.length;
      if (hook && !explicit) i = hook.pick(buttons, i);
      if (hook) await hook.choice(buttons, i);
      choices.push((buttons[i].textContent || "").trim() || String(i));
      buttons[i].click();
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    l.host.advance();
    await new Promise((r) => setTimeout(r, 15));
  }
}`;
