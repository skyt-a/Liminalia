import { describe, expect, it, vi } from "vitest";
import { checkTools } from "../src/client/app/check-actions.ts";
import { testPlay, exportGame, recordVideo } from "../src/client/app/run.ts";
import { ScriptSession, type ScriptTools } from "../src/client/app/script-session.ts";
import type { StudioStore } from "../src/client/app/store.ts";
import type { StudioTools } from "../src/client/app/tools.ts";

vi.mock("../src/client/app/desktop.ts", () => ({ inDesktop: () => true }));

describe("未保存の原稿を検証・配布しない", () => {
  it("制作画面の保存失敗時はテストプレイ、書き出し、録画を開かない。再保存後に起動できる", async () => {
    const store = {} as StudioStore;
    const notify = vi.fn();
    const script = new ScriptSession(store, { notify } as unknown as ScriptTools);
    const flush = vi.spyOn(script, "flush").mockRejectedValue(new Error("offline"));
    const askApp = vi.fn();
    const app = { store, tools: { script, notify, askApp } as unknown as StudioTools };
    for (const action of [testPlay, exportGame, recordVideo]) action(app);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(3));
    expect(askApp).not.toHaveBeenCalled();
    flush.mockResolvedValue(undefined);
    for (const action of [testPlay, exportGame, recordVideo]) action(app);
    await vi.waitFor(() => expect(askApp).toHaveBeenCalledTimes(3));
  });

  it("全ルートテストは失敗時に開始せず、実行中フラグを戻して再試行できる", async () => {
    const setRun = vi.fn();
    const store = { coverage: { setRun } } as unknown as StudioStore;
    const flush = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const coverageStream = vi.fn(() => []);
    const tools = { script: { flush }, api: { coverageStream }, notify: vi.fn() } as unknown as StudioTools;
    const checks = checkTools(store, tools, vi.fn());
    await checks.run({ type: "coverage/run" });
    expect(coverageStream).not.toHaveBeenCalled();
    expect(setRun).toHaveBeenCalledWith({ failure: "offline" });
    expect(setRun).toHaveBeenLastCalledWith({ progress: null, running: false });
    await checks.run({ type: "coverage/run" });
    expect(coverageStream).toHaveBeenCalledTimes(1);
  });
});
