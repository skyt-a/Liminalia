// テスト用モック ACP エージェント。プロンプト受信時に編集承認を要求し、許可されたら scenario/start.lim 末尾に行を追記する。
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { createInterface } from "node:readline";
// 単色 PNG 画像を生成する（IHDR, tEXt("ai\0<name>"), IDAT, IEND。色は name から決定）
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, "ascii"); data.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
function png(width, height, name) {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 256, 7);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.writeUInt8(8, 8);
  head.writeUInt8(2, 9);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) { row[1 + x * 3] = hue; row[2 + x * 3] = (hue * 3) % 256; row[3 + x * 3] = 255 - hue; }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("tEXt", Buffer.from(`ai\0${name}`)), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// 無音 WAV 音声を生成する（8000 Hz, 8-bit, モノラル, 0.5 秒）
function wav() {
  const data = Buffer.alloc(4000, 0x80);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(8000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let cwd = "";
let mcp = [];
let nextId = 100;
const waiting = new Map();
const rl = createInterface({ input: process.stdin });
let cancelled = false;
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-acp", version: "0.0.1" }, authMethods: [] } });
  if (m.method === "session/new") {
    cwd = m.params.cwd;
    mcp = m.params.mcpServers;
    return send({ id: m.id, result: { sessionId: "s1" } });
  }
  if (m.method === "session/cancel") { cancelled = true; return; }
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    if (/^共有事項を確認$/m.test(text)) {
      const shared = text.split("共有する変数、ラベル、シーン間の演出").at(1) ?? "";
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: shared } } } });
    }
    const replace = /^添付で差し替え: (.+)$/m.exec(text);
    if (replace) {
      // プロンプトに添付されたステージング済みファイルパスと Studio が起動した実 MCP サーバーを使って、作業コピー内の画像を差し替える
      const file = /（ファイル: (.+)）$/m.exec(text)?.[1];
      const tool = mcp[0];
      const req = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "import_asset", arguments: { project: cwd, file, kind: "backgrounds", name: replace[1], replace: true } } };
      const out = execFileSync(tool.command, tool.args, { cwd, env: { ...process.env, ...Object.fromEntries(tool.env.map(({ name, value }) => [name, value])) }, input: JSON.stringify(req) + "\n", encoding: "utf8" });
      const result = JSON.parse(out.trim());
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: result.result.content[0].text } } } });
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    // プロンプトにターゲット一覧セクション（「対象（作者が選んだもの）:」）があれば、先頭項目を応答に含めて伝達を検証できるようにする
    const aimed = /^対象（作者が選んだもの）:\n- (.+)$/m.exec(text)?.[1];
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `mcp=${mcp.length} ` } } } });
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "書く", kind: "edit", status: "pending", locations: [{ path: join(cwd, "scenario/start.lim") }] } } });
    const id = nextId++;
    send({ id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1", title: "start.lim に書く" }, options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
    const answer = await new Promise((r) => waiting.set(id, r));
    if (answer.outcome?.outcome === "cancelled" || cancelled) return send({ id: m.id, result: { stopReason: "cancelled" } });
    if (answer.outcome?.optionId === "ok") {
      const add = /足す: (.+)$/m.exec(text)?.[1];
      const swaps = [...text.matchAll(/^置換: (.+?) => (.*)$/gm)];
      // `置換: A => B` ごとに start.lim 内の文字列を置換する（分割実行サブタスクの部分編集用）。置換指定のみの場合は末尾追記を行わない
      if (add !== undefined || swaps.length === 0) appendFileSync(join(cwd, "scenario/start.lim"), `\n${add ?? "AI が足した行。"}\n`);
      for (const m of swaps) {
        const file = join(cwd, "scenario/start.lim");
        writeFileSync(file, readFileSync(file, "utf8").replace(m[1], m[2]));
      }
      // `素材: <種別/パス>` ごとにダミーアセットを生成する（プレビュー可能な 1280x720 単色 PNG、`.wav` の場合は無音 WAV）
      for (const a of text.matchAll(/^素材: (\S+)$/gm)) {
        const file = join(cwd, "assets", ...a[1].split("/"));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, a[1].endsWith(".wav") ? wav() : png(1280, 720, a[1]));
      }
    }
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `終わりました${aimed ? `（対象: ${aimed}）` : ""}` } } } });
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
  if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); }
});
