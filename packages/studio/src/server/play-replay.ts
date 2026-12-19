import type { Page } from "playwright-core";
import type { PlayAction, PlayRecording, PlayState } from "@liminalia/editor/play-recording";

export interface ReplayResult {
  ok: boolean;
  steps: number;
  state: PlayState | null;
  expected?: PlayState;
  error?: string;
}

/** Playwright / Electron からプレイヤーページ内でシリアライズ実行される状態取得関数（外部スコープの変数を参照しないこと）。 */
export function stateInPlayer(expect?: PlayState): PlayState | null {
  const game = window.__liminalia;
  if (!game) return null;
  const runtime = game.runtime();
  const at = runtime?.at;
  const screen = game.screen();
  const state: PlayState = {
    ...(screen.mode ? { mode: screen.mode } : {}),
    screen: screen.screen ?? null,
    at: at ? `${at.file}:${at.line}` : null,
    pages: game.pages(),
    waiting: game.host.waiting,
    choosing: game.host.choosing,
    background: runtime?.state.stage.background ?? null,
  };
  return !expect || Object.entries(expect).every(([k, v]) => state[k as keyof PlayState] === v) ? state : null;
}

export function recordingUrl(baseUrl: string, recording: PlayRecording): string {
  const url = new URL(baseUrl);
  if (recording.start) url.searchParams.set("start", recording.start);
  if (recording.autostart) url.searchParams.set("autostart", "1");
  return url.href;
}

export async function applyPlayAction(page: Page, action: PlayAction, timeout: number): Promise<void> {
  const stage = page.locator(".stage");
  if (action.type === "key") await page.keyboard.press(action.key);
  if (action.type === "role") await stage.locator(`[data-role="${action.role}"]:visible`).nth(action.index).click({ timeout });
  if (action.type === "click" || action.type === "wheel") {
    const box = await stage.boundingBox({ timeout });
    if (!box) throw new Error("ゲーム画面が見つかりません");
    const x = box.x + action.x * box.width;
    const y = box.y + action.y * box.height;
    if (action.type === "click") await page.mouse.click(x, y, { button: action.button });
    else {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, action.delta);
    }
  }
}


export type BrowserInput =
  | { type: "key"; key: string }
  | { type: "click"; x: number; y: number; button: "left" | "middle" | "right" }
  | { type: "wheel"; x: number; y: number; delta: number };

/** PlayAction をブラウザページ内の CSS ピクセル座標・入力イベントへ解決する（DevTools Protocol 送信用、ページ内実行のため外部変数を参照しないこと）。 */
export function resolveBrowserInput(action: PlayAction): BrowserInput | null {
  if (action.type === "expect") return null;
  if (action.type === "key") return action;
  const stage = document.querySelector(".stage");
  if (!stage) return null;
  if (action.type === "role") {
    const elements = [...stage.querySelectorAll(`[data-role="${action.role}"]`)].filter((node) => node.getClientRects().length && getComputedStyle(node).visibility === "visible");
    const el = elements[action.index];
    if (!el) return null;
    el.scrollIntoView({ block: "nearest" });
    const b = el.getBoundingClientRect();
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    const top = document.elementFromPoint(x, y);
    return top && el.contains(top) ? { type: "click", x, y, button: "left" } : null;
  }
  const box = stage.getBoundingClientRect();
  return box.width && box.height ? { ...action, x: box.left + box.width * action.x, y: box.top + box.height * action.y } : null;
}

export async function replayInStudio(provider: import("./browser.ts").BrowserProvider, url: string, record: PlayRecording, signal: AbortSignal): Promise<ReplayResult & { shot?: string }> {
  const page = await provider.open(recordingUrl(url, record), record.viewport);
  let steps = 0;
  let expected: PlayState | undefined;
  let error: string | undefined;
  try {
    const started = Date.now();
    try {
      for (const step of record.steps) {
        signal.throwIfAborted();
        expected = step.expect;
        const remaining = Math.min(8000, 120_000 - (Date.now() - started));
        if (remaining <= 0) throw new Error("操作記録の再生時間の上限に達しました");
        await page.waitFor(stateInPlayer, expected, remaining);
        if (step.action.type !== "expect") {
          if (!page.input) throw new Error("このブラウザでは操作を再生できません");
          await page.input(step.action, remaining);
        }
        steps++;
      }
    } catch (e) {
      signal.throwIfAborted();
      error = e instanceof Error ? e.message.split("\n")[0]! : String(e);
    }
    const state = await page.evaluate(stateInPlayer, undefined);
    const shot = `data:image/png;base64,${(await page.screenshot()).toString("base64")}`;
    return { ok: !error, steps, state, shot, ...(error ? { error, ...(expected ? { expected } : {}) } : {}) };
  } finally {
    await page.close();
  }
}
