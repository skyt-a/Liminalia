// リモート承認・権限種別テスト用のモック ACP エージェント。プロンプト内の指定に応じた権限リクエストを送り、承認された場合のみ作業コピーを更新する。
// プロンプト内の指定ディレクティブ:
//   「種類: edit」「種類: read」「種類: execute」「種類: fetch」「種類: other」等: 要求する ACP ツール種別（デフォルトは edit）
//   「選択肢: always」: 永続許可（allow_always）の選択肢も含める
//   「足す: <1行>」: シナリオ末尾に追記する行（デフォルトの出力先は scenario/start.lim）
//   「ファイル: <名前>」: 追記先シナリオ（scenario/<名前>.lim）。複数タスクの追記位置が競合するのを避けるために使用
//   「設定も」: liminalia.json のタイトルも変更する（シナリオ以外のファイル変更テスト用）
//   「パス: <パス>」: 操作対象パス（locations。複数指定可。相対パスは作業コピー基準、`/` 始まりは絶対パス）。
//     省略時は edit 系が scenario/start.lim、read / search が assets/backgrounds/morning.png、それ以外はなし
//   「場所なし」: locations を付与しない
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let cwd = "";
let nextId = 100;
const waiting = new Map();
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-acp-approvals", version: "0.0.1" }, authMethods: [] } });
  if (m.method === "session/new") {
    cwd = m.params.cwd;
    return send({ id: m.id, result: { sessionId: "s1" } });
  }
  if (m.method === "session/cancel") return;
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    const kind = /種類: (\w+)/.exec(text)?.[1] ?? "edit";
    const title = kind === "execute" ? "node -v" : kind === "read" ? "assets/backgrounds/morning.png を読む" : "scenario/start.lim に書く";
    // 操作対象パス（locations）。未指定時はツール種別ごとのデフォルトパスを使う
    const given = [...text.matchAll(/パス: (\S+)/g)].map((m) => m[1]);
    const fallback = kind === "edit" || kind === "delete" || kind === "move" ? ["scenario/start.lim"] : kind === "read" || kind === "search" ? ["assets/backgrounds/morning.png"] : [];
    const places = /場所なし/.test(text) ? [] : (given.length > 0 ? given : fallback).map((p) => (p.startsWith("/") ? p : join(cwd, p)));
    const locations = places.length > 0 ? { locations: places.map((path) => ({ path })) } : {};
    const options = [
      { optionId: "ok", name: "Allow", kind: "allow_once" },
      ...(/選択肢: always/.test(text) ? [{ optionId: "always", name: "Allow always", kind: "allow_always" }] : []),
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ];
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title, kind, status: "pending", ...locations } } });
    const id = nextId++;
    // locations は request_permission には含めず、先行する tool_call 通知側で送信する（アダプタ側のマージ処理を検証するため）
    send({ id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1", title }, options } });
    const answer = await new Promise((r) => waiting.set(id, r));
    if (answer.outcome?.outcome === "cancelled") return send({ id: m.id, result: { stopReason: "cancelled" } });
    if (answer.outcome?.optionId === "ok" || answer.outcome?.optionId === "always") {
      const add = /足す: (.+)$/m.exec(text)?.[1];
      const file = /ファイル: (\w+)/.exec(text)?.[1] ?? "start";
      if (add) appendFileSync(join(cwd, `scenario/${file}.lim`), `\n${add}\n`);
      if (/設定も/.test(text)) {
        const path = join(cwd, "liminalia.json");
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), title: "スマホで反映してはいけない題名" }, null, 2));
      }
    }
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "終わりました" } } } });
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
  if (m.id !== undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m.result);
    waiting.delete(m.id);
  }
});
