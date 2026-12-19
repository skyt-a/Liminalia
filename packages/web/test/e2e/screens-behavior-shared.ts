import type { Browser, Page } from "playwright-core";

/**
 * `screens-behavior-*.test.ts` で共有する E2E 検証ヘルパー群。
 * 内部 DOM の階層構造に依存せず、公開状態（`window.__liminalia.screen()`）、フォーカス要素のラベルと公開 CSS クラス（`screen-catalog.ts` の parts / classes）、
 * ARIA ロール／属性、システムイベント（`system.onEvent`）、自動録画用選択候補（`host.offered()`）を通してプレイヤー視点の挙動を検証する。
 * 待機は固定時間 sleep ではなく状態変化（`waitForFunction`）で行う。
 */

/** 現在の画面モード（title / game）と最前面のシステム画面名を取得する。 */
export const screenNow = (p: Page) => p.evaluate(() => window.__liminalia!.screen()) as Promise<{ mode: string; screen: string | null }>;

/** 最前面のシステム画面が指定名になるまで待機する（`null` 指定時はすべてのシステム画面が閉じるまで待機）。 */
export async function waitScreen(p: Page, name: string | null): Promise<void> {
  await p.waitForFunction((n) => window.__liminalia!.screen().screen === n, name, { timeout: 15_000 });
}

/** 画面モードが指定値（`"title"` / `"game"`）になるまで待機する。 */
export async function waitMode(p: Page, mode: string): Promise<void> {
  await p.waitForFunction((m) => window.__liminalia!.screen().mode === m, mode, { timeout: 15_000 });
}

/** メッセージ本文に指定テキストが表示され、かつクリック待ち状態になるまで待機する。 */
export async function waitText(p: Page, text: string): Promise<void> {
  await p.waitForFunction((s) => !!document.querySelector(".message .text")?.textContent?.includes(s) && window.__liminalia!.host.waiting, text, { timeout: 20_000 });
}

/** 現在のフォーカス要素が指定セレクタの要素（またはその子孫）になるまで待機する。 */
export async function waitFocus(p: Page, selector: string): Promise<void> {
  await p.waitForFunction((s) => !!document.activeElement?.closest(s), selector, { timeout: 10_000 });
}

/** 現在フォーカスされている要素の表示テキスト（空の場合は `aria-label`）を取得する。 */
export const focusedLabel = (p: Page) =>
  p.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return null;
    return (a.textContent ?? "").trim() || a.getAttribute("aria-label") || "";
  }) as Promise<string | null>;

/** 現在フォーカスされている要素が指定セレクタ（またはその子孫）に一致するか判定する。 */
export const focusedIs = (p: Page, selector: string) => p.evaluate((s) => !!document.activeElement?.closest(s), selector) as Promise<boolean>;

/** ゲームパッドの論理ボタンを押下して離す（`input.ts` の `pressPadButton` を直接呼び出す Steam Input 等と同等の経路）。 */
export async function pad(p: Page, button: string): Promise<void> {
  // 関数オブジェクトで渡すと Vitest が動的 import() を変換してしまうため、文字列スクリプトとして評価する
  await p.evaluate(`import("/src/system/input.ts").then((m) => { m.pressPadButton(${JSON.stringify(button)}, true); m.pressPadButton(${JSON.stringify(button)}, false); })`);
}

/** 指定システム画面ルート要素の `role`、`aria-modal`、およびアクセシブル名（`aria-labelledby` 参照テキストまたは `aria-label`）を取得する。 */
export const dialogOf = (p: Page, name: string) =>
  p.evaluate((n) => {
    const root = document.querySelector<HTMLElement>(`[data-lm-screen="${n}"]`);
    if (!root) return null;
    const dialog = root.matches("[role=dialog], [role=alertdialog]") ? root : root.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]");
    if (!dialog) return { role: null, modal: null, label: null };
    const by = dialog.getAttribute("aria-labelledby");
    const label = by ? (document.getElementById(by)?.textContent ?? null) : dialog.getAttribute("aria-label");
    return { role: dialog.getAttribute("role"), modal: dialog.getAttribute("aria-modal"), label };
  }, name) as Promise<{ role: string | null; modal: string | null; label: string | null } | null>;

/** `speechSynthesis` をモックに差し替え、読み上げテキスト履歴を `window.__said` に記録する（ページ遷移前に呼び出す）。 */
export async function captureSpeech(p: Page): Promise<void> {
  await p.addInitScript(() => {
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    Object.defineProperty(window, "speechSynthesis", { value: { speak: (u: { text: string }) => said.push(u.text), cancel: () => undefined, speaking: false, pending: false }, configurable: true });
    (window as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = class {
      lang = "";
      constructor(public text: string) {}
    };
  });
}

/** システムイベント（`screen-open`, `screen-close` など）の `window.__events` への記録を開始する。 */
export async function recordEvents(p: Page): Promise<void> {
  await p.evaluate(() => {
    const w = window as unknown as { __events: string[] };
    w.__events = [];
    window.__liminalia!.system.onEvent!((e) => {
      if (e.type === "screen-open" || e.type === "screen-close") w.__events.push(`${e.type}:${e.name}`);
    });
  });
}
export const events = (p: Page) => p.evaluate(() => (window as unknown as { __events: string[] }).__events.splice(0)) as Promise<string[]>;

/** 新規ページでプロジェクトを開く（`start` 指定時は該当シナリオから開始、省略時はタイトル画面を表示）。 */
export async function open(browser: Browser, url: string, o: { start?: string; viewport?: { width: number; height: number }; speech?: boolean; init?: () => void } = {}): Promise<Page> {
  const p = await browser.newPage({ viewport: o.viewport ?? { width: 1280, height: 720 } });
  if (o.speech) await captureSpeech(p);
  if (o.init) await p.addInitScript(o.init);
  await p.goto(`${url}?autostart=1${o.start ? `&start=${encodeURIComponent(o.start)}` : ""}`);
  if (o.start) await p.waitForFunction(() => !!document.querySelector(".message .text .ch") && window.__liminalia!.host.waiting, undefined, { timeout: 60_000 });
  else await p.waitForSelector(".lm-title", { timeout: 60_000 });
  return p;
}

/**
 * ステージ外にテスト用のボタン要素を配置してフォーカスを当てる（システム画面を閉じた後のフォーカス復帰検証用。
 * クイックメニューのボタンはシステム画面表示中に非表示化されるため、復帰先プローブを独立に置く）。
 */
export async function focusProbe(p: Page): Promise<void> {
  await p.evaluate(() => {
    let b = document.getElementById("lm-test-probe");
    if (!b) {
      b = document.createElement("button");
      b.id = "lm-test-probe";
      b.textContent = "probe";
      b.style.cssText = "position:fixed;left:0;top:0;width:4px;height:4px;opacity:0.01";
      document.body.append(b);
    }
    b.focus();
  });
}

/** フォーカスがテスト用プローブ要素（`focusProbe`）に復帰しているか判定する。 */
export const onProbe = (p: Page) => p.evaluate(() => document.activeElement?.id === "lm-test-probe") as Promise<boolean>;
