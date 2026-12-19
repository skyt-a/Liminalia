// 承認ルールテスト用のモック ACP エージェント。プロンプト受信時にテスト計画（引数 JSON ファイル、またはプロンプト内の `承認: <JSON>`）の
// バッチごとに権限リクエストを同時送信し、バッチ内の全応答を受け取ってから次のバッチへ進む。編集が許可された場合は提案の newText を書き込む。
// 全バッチ完了後、`answers=名前:選択値,...` 形式のメッセージを返してターンを終了する。
// 計画 JSON 内の `{{cwd}}` は作業ディレクトリの絶対パスに置換される。
// 計画形式: [[{ "name": "a", "kind": "read", "title": "...", "locations": ["assets/x.png"], "rawInput": {...}, "content": [...] }, ...], ...]
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let cwd = "";
let nextId = 100;
let callId = 0;
const waiting = new Map();
const rl = createInterface({ input: process.stdin });
const update = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
const abs = (p) => (isAbsolute(p) ? p : join(cwd, p));
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-acp-approvals", version: "0.0.1" }, authMethods: [] } });
  if (m.method === "session/new") {
    cwd = m.params.cwd;
    return send({ id: m.id, result: { sessionId: "s1" } });
  }
  if (m.method === "session/cancel") {
    for (const [, r] of waiting) r({ outcome: { outcome: "cancelled" } });
    return;
  }
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    const file = process.argv[2];
    // 計画 JSON 内の `{{cwd}}` を作業コピーの絶対パスに展開する（`cd "<作業ディレクトリ>" && ...` 形式の再現用）
    const raw = file ? readFileSync(file, "utf8") : /承認: (.+)$/m.exec(text)?.[1] ?? "[]";
    const plan = JSON.parse(raw.replaceAll("{{cwd}}", JSON.stringify(cwd).slice(1, -1)));
    const answers = [];
    for (const batch of plan) {
      const asks = batch.map((a) => {
        const toolCallId = `t${++callId}`;
        const locations = (a.locations ?? []).map((p) => ({ path: abs(p) }));
        const content = (a.content ?? []).map((c) => (c.type === "diff" ? { ...c, path: abs(c.path) } : c));
        update({ sessionUpdate: "tool_call", toolCallId, title: a.title, kind: a.kind ?? "other", status: "pending", locations, ...(a.rawInput ? { rawInput: a.rawInput } : {}), ...(content.length ? { content } : {}) });
        const id = nextId++;
        send({ id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId, title: a.title }, options: a.options ?? [{ optionId: "ok", name: "Allow", kind: "allow_once" }, { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
        return new Promise((r) => waiting.set(id, r)).then((answer) => {
          const picked = answer.outcome?.optionId ?? answer.outcome?.outcome ?? "?";
          answers.push(`${a.name}:${picked}`);
          if (picked !== "no" && picked !== "cancelled") for (const c of content) if (c.type === "diff") writeFileSync(c.path, c.newText);
          update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
          return picked;
        });
      });
      const got = await Promise.all(asks);
      if (got.includes("cancelled")) return send({ id: m.id, result: { stopReason: "cancelled" } });
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `answers=${answers.join(",")}` } });
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
  if (m.id !== undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m.result);
    waiting.delete(m.id);
  }
});
