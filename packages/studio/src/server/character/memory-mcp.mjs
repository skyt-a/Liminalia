// 「キャラクターに聞く」および「読み合わせ」でエージェントに渡す過去シナリオ（記憶）検索用 MCP サーバー（stdio 通信）。
// 外部依存を持たず、単体の Node.js または Electron の Node モードでそのまま動作する。
//
//   node memory-mcp.mjs <記憶データJSONパス>
//
// 記憶ファイルには Studio サーバー側で「対象行より前のプレイ履歴のみ」が書き出されて渡される（読み取り専用）。
// 未来の章や別ルートのシナリオは含まれないため、ネタバレ遮断を保ったままプロンプト予算外の遠い過去を検索できる。
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const FILE = process.argv[2];
const PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 30;
const MAX_READ_PAGES = 40;

let cachedPages = null;
const loadPages = () => {
  if (cachedPages) return cachedPages;
  try {
    const v = JSON.parse(readFileSync(FILE, "utf8"));
    cachedPages = Array.isArray(v?.pages) ? v.pages : [];
  } catch {
    // 読み取りに失敗した場合は空の履歴として扱う
    cachedPages = [];
  }
  return cachedPages;
};

const clean = (t) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim() : "");
const text = (s, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });

const formatPage = (p) => {
  const stage = Array.isArray(p.stage) && p.stage.length > 0 ? ` 〔${p.stage.join("、")}〕` : "";
  const who = p.name || p.speaker;
  const body = who ? `${who}「${p.text}」` : p.text;
  return `［${p.n}］${stage}\n${body}`;
};

const formatHit = (p) => {
  const who = p.name || p.speaker;
  const oneLine = String(p.text ?? "").replace(/\s+/g, " ").slice(0, 140);
  return who ? `［${p.n}］ ${who}「${oneLine}」` : `［${p.n}］ ${oneLine}`;
};

const TOOLS = [
  {
    name: "search_memory",
    description:
      "これまでの出来事や過去の台詞をキーワードや話者名で検索する。見つかった記憶のページ番号（［数字］）と抜粋を返す。前後を詳しく読むときは read_memory を使う。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "探す言葉（空白区切りで複数指定可）" },
        speaker: { type: "string", description: "特定の話者名で絞る（任意）" },
        limit: { type: "number", description: "返す件数（既定 15、最大 30）" },
      },
    },
    run(args) {
      const pages = loadPages();
      if (pages.length === 0) return text("参照できる過去の記憶はありません。");
      const query = clean(args.query);
      const speaker = clean(args.speaker).toLowerCase();
      const words = query ? query.toLowerCase().split(" ").filter(Boolean) : [];
      if (words.length === 0 && !speaker) {
        return text("query または speaker のどちらかを指定してください。", true);
      }
      const limit = Math.max(1, Math.min(MAX_LIMIT, Number(args.limit) || DEFAULT_LIMIT));
      const hits = pages.filter((p) => {
        if (speaker) {
          const who = `${p.name ?? ""} ${p.speaker ?? ""}`.toLowerCase();
          if (!who.includes(speaker)) return false;
        }
        if (words.length > 0) {
          const hay = `${p.name ?? ""} ${p.speaker ?? ""} ${p.text ?? ""} ${Array.isArray(p.stage) ? p.stage.join(" ") : ""}`.toLowerCase();
          if (!words.every((w) => hay.includes(w))) return false;
        }
        return true;
      });
      if (hits.length === 0) {
        return text(`該当する記憶は見つかりませんでした（全 ${pages.length} ページ中）。`);
      }
      const shown = hits.slice(0, limit);
      const head = hits.length > shown.length ? `一致 ${hits.length} 件（先頭 ${shown.length} 件を表示）:` : `一致 ${hits.length} 件:`;
      return text(`${head}\n${shown.map(formatHit).join("\n")}`);
    },
  },
  {
    name: "read_memory",
    description: "指定したページ番号の範囲の記憶（台詞・地の文・舞台の変化）を読む。1 回あたり最大 40 ページまで。",
    inputSchema: {
      type: "object",
      properties: {
        from_page: { type: "number", description: "読み始めるページ番号（1 以上）" },
        to_page: { type: "number", description: "読み終えるページ番号（省くと from_page から 20 ページ分）" },
      },
      required: ["from_page"],
    },
    run(args) {
      const pages = loadPages();
      if (pages.length === 0) return text("参照できる過去の記憶はありません。");
      const from = Math.max(1, Math.floor(Number(args.from_page) || 0));
      if (!Number.isFinite(from) || from < 1) return text("from_page は 1 以上の番号を指定してください。", true);
      const rawTo = args.to_page === undefined ? from + 19 : Math.floor(Number(args.to_page) || from);
      const to = Math.min(pages.length, Math.max(from, Math.min(from + MAX_READ_PAGES - 1, rawTo)));
      const slice = pages.filter((p) => p.n >= from && p.n <= to);
      if (slice.length === 0) return text(`ページ ${from}〜${to} に該当する記憶はありません（全 ${pages.length} ページ）。`);
      return text(`全 ${pages.length} ページのうち ${from}〜${to}:\n${slice.map(formatPage).join("\n")}`);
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
        serverInfo: { name: "character-memory", version: "1" },
        instructions: "この時点より前の出来事や台詞を思い出すための読み取り専用ツール。ツールを使ったことやページ番号には触れず、自分の記憶として自然に話してください。",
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
  process.stderr.write("記憶のファイルを渡してください\n");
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
