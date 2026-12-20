import type { WebContents } from "electron";
import type { ProjectEntry } from "./projects.ts";

export const FLUSH_TIMEOUT_MS = 5000;
export type FlushResult = { kind: "ok" } | { kind: "timeout" } | { kind: "failed"; message: string };
const unavailable = (): FlushResult => ({ kind: "failed", message: "Studio is unavailable" });

/** 閉じるときは読み込み画面なども許容する。検証・配布には明示的な保存完了が必要。 */
export async function flushStudio(contents: WebContents, timeoutMs = FLUSH_TIMEOUT_MS, requireReady = false): Promise<FlushResult> {
  if (contents.isDestroyed() || contents.isCrashed()) return requireReady ? unavailable() : { kind: "ok" };
  const script = `(async () => {
    const studio = window.__liminaliaStudio;
    if (!studio || typeof studio.flush !== "function") return false;
    try {
      await studio.flush();
      return true;
    } catch (e) {
      return String(e && e.message ? e.message : e);
    }
  })()`;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<FlushResult>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  try {
    const run = contents.executeJavaScript(script, true).then((result: unknown): FlushResult => {
      if (result === true || (result === false && !requireReady)) return { kind: "ok" };
      return typeof result === "string" ? { kind: "failed", message: result } : unavailable();
    });
    return await Promise.race([run, timeout]);
  } catch (e) {
    return { kind: "failed", message: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 書き出しウィンドウは制作画面から独立している。待機中に閉じたり開き直した場合も中止する。 */
export async function flushForRun(entry: Pick<ProjectEntry, "url" | "closed" | "restarting" | "win">): Promise<FlushResult> {
  const url = entry.url;
  const ready = () => url && entry.url === url && !entry.closed && !entry.restarting && !entry.win.isDestroyed();
  if (!ready()) return unavailable();
  const result = await flushStudio(entry.win.webContents, FLUSH_TIMEOUT_MS, true);
  return ready() && !entry.win.webContents.isCrashed() ? result : unavailable();
}
