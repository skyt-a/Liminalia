// AI テストプレイの読者エージェントに渡す読書メモ操作用 MCP サーバー（stdio 通信）。外部依存を持たず、Node.js または Electron の Node モードでそのまま動作する。
//
//   node memo-mcp.mjs <読書メモJSONパス>
//
// データファイルはテストプレイ実行側（run.ts）が問い合わせごとに書き出し、応答完了後に読み戻す（マスターは run.ts 側）。
// このサーバーは起動引数で指定された単一ファイルのみを読み書きし、ツール引数による任意パス指定は受け付けない。データ構造は `{ page, next, memo: [{ id, page, text }], log: [...] }`。
// `page` は現在読了済みのページ番号（追加メモに付与）、`next` は次に採番する ID、`log` は追加・編集・削除の操作履歴（読み戻し時にテストプレイ記録へ統合）。
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const FILE = process.argv[2];
const TEXT_MAX = 200;
const PROTOCOL_VERSION = "2025-06-18";

const read = () => {
  try {
    const v = JSON.parse(readFileSync(FILE, "utf8"));
    return { page: Number(v.page) || 0, next: Number(v.next) || 1, memo: Array.isArray(v.memo) ? v.memo : [], log: Array.isArray(v.log) ? v.log : [] };
  } catch {
    // ファイルが存在しない、または読み取れない場合は空状態から開始する
    return { page: 0, next: 1, memo: [], log: [] };
  }
};

const write = (v) => {
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v));
  renameSync(tmp, FILE);
};

const clean = (t) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) : "");
const line = (m) => `#${m.id} ［${m.page}］${m.text}`;
const text = (s, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });

const TOOLS = [
  {
    name: "memo_list",
    description: "読書メモを見る。query を渡すと、その言葉をすべて含むメモだけを返す（空白で区切ると、どれも含むもの）。番号（#）は、書き直す、消すときに使う。",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "探す言葉（省くと全部）" } } },
    run(args) {
      const { memo } = read();
      const words = clean(args.query).toLowerCase().split(" ").filter(Boolean);
      const hit = memo.filter((m) => words.every((w) => m.text.toLowerCase().includes(w)));
      if (memo.length === 0) return text("読書メモはまだありません。");
      if (hit.length === 0) return text(`「${clean(args.query)}」を含む読書メモはありません（全部で ${memo.length} 件）。`);
      return text(hit.map(line).join("\n"));
    },
  },
  {
    name: "memo_add",
    description: "読書メモに書き足す（あとで思い出したい手がかりや事実、残っている謎を、短い一文で）。いま読んでいるページの番号が付く。",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "書き足すこと（200 字まで）" } }, required: ["text"] },
    run(args) {
      const t = clean(args.text);
      if (!t) return text("text が空です。", true);
      const v = read();
      const m = { id: v.next, page: v.page, text: t };
      v.memo.push(m);
      v.next++;
      v.log.push({ op: "add", id: m.id, page: v.page, text: t });
      write(v);
      return text(`書き足しました: ${line(m)}`);
    },
  },
  {
    name: "memo_edit",
    description: "読書メモを書き直す（謎が解けた、思い違いだった、などのとき）。id は memo_list の番号。",
    inputSchema: { type: "object", properties: { id: { type: "number", description: "書き直すメモの番号" }, text: { type: "string", description: "新しい中身（200 字まで）" } }, required: ["id", "text"] },
    run(args) {
      const t = clean(args.text);
      if (!t) return text("text が空です。", true);
      const v = read();
      const m = v.memo.find((x) => x.id === Number(args.id));
      if (!m) return text(`#${args.id} の読書メモはありません。`, true);
      v.log.push({ op: "edit", id: m.id, page: v.page, text: t, before: m.text });
      m.text = t;
      write(v);
      return text(`書き直しました: ${line(m)}`);
    },
  },
  {
    name: "memo_remove",
    description: "読書メモを消す（外れた推理や、もう要らないことを）。id は memo_list の番号。",
    inputSchema: { type: "object", properties: { id: { type: "number", description: "消すメモの番号" } }, required: ["id"] },
    run(args) {
      const v = read();
      const i = v.memo.findIndex((x) => x.id === Number(args.id));
      if (i < 0) return text(`#${args.id} の読書メモはありません。`, true);
      const [m] = v.memo.splice(i, 1);
      v.log.push({ op: "remove", id: m.id, page: v.page, before: m.text });
      write(v);
      return text(`消しました: #${m.id}`);
    },
  },
];

const handle = (msg) => {
  const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return null;
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "reader-memo", version: "1" },
        instructions: "読書メモ（このテストプレイで、あなたが書きためた手がかりや事実）を見る、書き足す、書き直す、消すための道具。",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `ツールがありません: ${String(msg.params?.name)}`);
      try {
        return reply(tool.run(msg.params?.arguments ?? {}));
      } catch (e) {
        return reply(text(e instanceof Error ? e.message : String(e), true));
      }
    }
    default:
      return fail(-32601, `扱えない要求です: ${msg.method}`);
  }
};

if (!FILE) {
  process.stderr.write("読書メモのファイルを渡してください\n");
  process.exit(2);
}
for await (const raw of createInterface({ input: process.stdin })) {
  if (!raw.trim()) continue;
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    // 不正な JSON 入力には JSON-RPC パースエラー（-32700）を返して次の入力を待機する
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON として読めません" } })}\n`);
    continue;
  }
  const r = handle(msg);
  if (r) process.stdout.write(`${JSON.stringify(r)}\n`);
}
