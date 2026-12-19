import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ACP_REGISTRY_URL, buildCatalog, folderWriter, registryAgents, TaskManager, type TaskRecord } from "../src/index.ts";

/**
 * ローカル環境にインストールされている実エージェントに対して同一プロンプトを並列実行する統合テスト。
 * ユーザー自身の認証セッションを使用するため、環境変数 LIMINALIA_REAL_AGENTS=claude,codex,acp:opencode で対象を明示したときのみ実行する。
 * プロジェクトはテンプレートのコピーを使い、変更の採用（adopt）は行わない。
 */
const wanted = (process.env.LIMINALIA_REAL_AGENTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe.skipIf(wanted.length === 0)("本物のエージェント", () => {
  it("同じ頼みを並べて流し、どれも台本を書き換えて終わる", async () => {
    const work = mkdtempSync(join(tmpdir(), "liminalia-real-agents-"));
    const root = join(work, "game");
    cpSync(TEMPLATE, root, { recursive: true });
    // registry: プレフィックス付きのエージェントは ACP Registry から取得する（npx 経由で起動）
    const registry = wanted.some((w) => w.startsWith("registry:")) ? registryAgents(await (await fetch(ACP_REGISTRY_URL)).json()) : [];
    const catalog = buildCatalog({ path: process.env.PATH ?? "", registry });
    const agents = wanted.map((id) => {
      const a = catalog.find((c) => c.id === id);
      if (!a?.found) throw new Error(`${id} が見つかりません`);
      return { ...a, command: a.found };
    });
    const m = new TaskManager({
      root,
      title: "星を待つ丘",
      store: join(work, "store"),
      env: process.env,
      gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }),
      writer: folderWriter(root),
      changed: () => undefined,
    });
    const tasks = m.start({ prompt: "scenario/epilogue.lim の最後の本文の行のあとに、アカリの台詞を一行だけ足してください（形式は前の台詞と同じ。ほかの行は変えない）。ファイルを書き換えたら終わりです。", agents });
    const answered = new Set<string>();
    const end = Date.now() + 8 * 60_000;
    let all: TaskRecord[] = [];
    for (;;) {
      all = tasks.map((t) => m.get(t.id)!);
      for (const t of all)
        for (const e of t.events)
          if (e.type === "approval" && !answered.has(`${t.id}:${e.id}`)) {
            answered.add(`${t.id}:${e.id}`);
            const allow = e.options.find((o) => o.kind === "allow_always") ?? e.options.find((o) => o.kind === "allow_once")!;
            m.answer(t.id, e.id, allow.id);
          }
      if (all.every((t) => ["ready", "failed", "cancelled"].includes(t.status)) || Date.now() > end) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const summary = all.map((t) => ({ agent: t.agent.id, status: t.status, error: t.error, changes: t.changes.map((c) => c.path), caps: t.capabilities, tools: t.events.filter((e) => e.type === "tool").length, approvals: t.events.filter((e) => e.type === "approval").length }));
    console.log(JSON.stringify(summary, null, 2));
    for (const t of all) {
      expect(t.status, `${t.agent.id}: ${t.error ?? ""}`).toBe("ready");
      expect(t.changes.map((c) => c.path), t.agent.id).toContain("scenario/epilogue.lim");
    }
    // プロジェクト本体のファイルは書き換えられていないことを確認する
    expect(readFileSync(join(root, "scenario", "epilogue.lim"), "utf8")).toBe(readFileSync(join(TEMPLATE, "scenario", "epilogue.lim"), "utf8"));
    await m.closeAll();
    for (const t of all) await m.discard(t.id);
    rmSync(work, { recursive: true, force: true });
  }, 10 * 60_000);
});
