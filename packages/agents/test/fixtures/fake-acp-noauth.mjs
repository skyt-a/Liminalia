// 未ログイン状態のテスト用モック ACP エージェント。session/new を認証エラー（-32000）で拒否する。
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "fake-acp-noauth", version: "0.0.1" }, authMethods: [{ id: "login", name: "Login" }] } });
  if (m.method === "session/new") return send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
  if (m.id !== undefined) return send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});
