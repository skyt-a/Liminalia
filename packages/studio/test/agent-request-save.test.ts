import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../src/client/api.ts";

describe("AI への依頼前の保存", () => {
  afterEach(() => vi.restoreAllMocks());
  it("対象なし、追加の依頼、計画、子の開始は保存を待ち、保存できなければ送らない", async () => {
    const api = new Api();
    vi.spyOn(api, "confirmAiUse").mockResolvedValue(true);
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ task: {}, tasks: [] }));
    const calls = [
      () => api.startAgents("依頼", ["agent"]),
      () => api.agentTask("id", "follow-up", { text: "続き" }),
      () => api.startPlan({ prompt: "計画", agent: "agent" }),
      () => api.startPlanJobs("id"),
    ];
    for (const call of calls) {
      send.mockClear();
      api.beforeAgentTask = async () => { throw new Error("conflict"); };
      await expect(call()).rejects.toThrow("conflict");
      expect(send).not.toHaveBeenCalled();
      let saved!: () => void;
      api.beforeAgentTask = () => new Promise((done) => { saved = done; });
      const pending = call();
      expect(send).not.toHaveBeenCalled();
      saved();
      await pending;
      expect(send).toHaveBeenCalledOnce();
    }
  });
});
