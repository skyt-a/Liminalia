import { resolveBrowserInput } from "@liminalia/studio/play-replay";
import { pollUntil, type BrowserPage, type BrowserProvider } from "@liminalia/studio/browser";
import type { EngineCommand, EngineMessage, PageRequest } from "../shared/engine-protocol.ts";

/**
 * Studio のスクリーンショット撮影およびパフォーマンス計測で使用する BrowserProvider 実装（@liminalia/studio の server/browser.ts）。
 * パッケージ済みアプリのエンジンプロセス側には Chromium を同梱していないため、メインプロセス（main/pages.ts）へ IPC で要求を送り、
 * Electron の非表示 BrowserWindow 上でプレイヤーページを開いて操作する（要求は "page"、応答は "page-reply"。shared/engine-protocol.ts）。
 */
export function electronPages(send: (m: EngineMessage) => void, onCommand: (listener: (c: EngineCommand) => void) => void): BrowserProvider {
  let next = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  onCommand((c) => {
    if (c.type !== "page-reply") return;
    const w = waiting.get(c.id);
    if (!w) return;
    waiting.delete(c.id);
    if (c.ok) w.resolve(c.value);
    else w.reject(new Error(c.error));
  });
  const ask = <T>(request: PageRequest): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      send({ type: "page", id, request });
    });

  return {
    async open(url, size) {
      const page = await ask<number>({ op: "open", url, width: size.width, height: size.height });
      let closed = false;
      const evaluate: BrowserPage["evaluate"] = (fn, arg) => ask({ op: "eval", page, code: `(${fn.toString()})(${JSON.stringify(arg) ?? "undefined"})` });
      return {
        evaluate,
        waitFor: (fn, arg, timeout) => pollUntil(evaluate, fn, arg, timeout),
        input: async (action, timeout) => {
          if (action.type === "expect") return;
          await pollUntil(evaluate, resolveBrowserInput, action, timeout);
          const input = await evaluate(resolveBrowserInput, action);
          if (!input) throw new Error("操作する位置が見つかりません");
          await ask({ op: "input", page, input });
        },
        screenshot: async (o) => Buffer.from(await ask<string>({ op: "shot", page, ...(o?.jpeg !== undefined ? { jpeg: o.jpeg } : {}) }), "base64"),
        problems: () => ask<string[]>({ op: "problems", page }),
        close: async () => {
          if (closed) return;
          closed = true;
          await ask({ op: "close", page });
        },
      };
    },
  };
}
