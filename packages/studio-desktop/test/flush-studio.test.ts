import { runInNewContext } from "node:vm";
import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { FLUSH_TIMEOUT_MS, flushForRun, flushStudio } from "../src/main/flush-studio.ts";

function project(flush?: () => Promise<void>) {
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    executeJavaScript: (script: string) => runInNewContext(script, { window: { __liminaliaStudio: { flush } } }),
  } as unknown as WebContents;
  return { url: "studio", closed: false, restarting: false, win: { webContents: contents, isDestroyed: () => false } } as Parameters<typeof flushForRun>[0];
}

describe("配布・検証前の保存確認", () => {
  it("読み込み中に閉じるのは許可するが、保存完了の確認なしに書き出さない", async () => {
    const entry = project();
    expect(await flushStudio(entry.win.webContents)).toEqual({ kind: "ok" });
    expect((await flushForRun(entry)).kind).toBe("failed");
    expect((await flushForRun(project(async () => {}))).kind).toBe("ok");
  });

  it("競合や画面の終了・切り替えがあれば中止する", async () => {
    expect(await flushForRun(project(async () => { throw new Error("conflict"); }))).toEqual({ kind: "failed", message: "conflict" });
    const entry = project(async () => { entry.closed = true; });
    expect((await flushForRun(entry)).kind).toBe("failed");
    const missing = project(async () => {});
    missing.win.webContents.executeJavaScript = () => { throw new Error("gone"); };
    expect((await flushForRun(missing)).kind).toBe("failed");
  });

  it("保存の応答がなければ制限時間で中止する", async () => {
    vi.useFakeTimers();
    try {
      const pending = flushForRun(project(() => new Promise<void>(() => { /* 応答なし */ })));
      await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS);
      expect(await pending).toEqual({ kind: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });
});
