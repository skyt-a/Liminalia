// AI 連携スクリーンショット撮影（shots-ai.ts）用の ACP モックエージェント。チュートリアルプロジェクト（scenario/start.lim）に対応した定型応答を返す。
//   node fake-agent.mjs <ja|en>
// - 提案のセルフチェック: 渡された提案コード（```lim ブロック）をそのまま返す
// - 「操作: 続きを提案」: 解説文と ```lim ブロックの台詞提案を返す
// - その他の相談: 短い定型回答を返す
// - タスク依頼: start.lim の編集権限を要求し、承認されたら所定の 2 箇所を書き換える
// Studio がエージェントへ送るシステムプロンプトの識別見出しは UI 言語にかかわらず日本語のため、日本語キーワードで分岐する
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const LANG = process.argv[2] === "en" ? "en" : "ja";
const WORDS = {
  ja: {
    next: "栞が言い足すひと言を、一つ置きます。\n\n```lim\n栞「返す日は、気にしなくて大丈夫ですよ」\n```",
    answer: "選んだ行の前後を読みました。栞の口調は、ていねい語でそろっています。",
    done: "冒頭の二行を直しました。",
    swaps: [
      ["放課後の図書室は、いつもより静かだった。", "放課後の図書室は、雨の音しか聞こえなかった。"],
      ["返却の棚の前で、見慣れない女の子が本を抱えている。", "返却の棚の前で、濡れた傘を提げた女の子が本を抱えている。"],
    ],
  },
  en: {
    next: "Here is one more line for Shiori.\n\n```lim\nShiori \"Don't worry about when to bring it back.\"\n```",
    answer: "I read the lines around your selection. Shiori stays polite throughout.",
    done: "I rewrote the first two lines.",
    swaps: [
      ["After school, the library was quieter than usual.", "After school, the only sound in the library was the rain."],
      ["By the returns shelf stood a girl I had never seen before, with an armful of books.", "By the returns shelf stood a girl with a wet umbrella and an armful of books."],
    ],
  },
}[LANG];

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const say = (text) => send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
let cwd = "";
let nextId = 100;
const waiting = new Map();
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-agent", version: "0.0.1" }, authMethods: [] } });
  if (m.method === "session/new") {
    cwd = m.params.cwd;
    return send({ id: m.id, result: { sessionId: "s1" } });
  }
  if (m.method === "session/cancel") return;
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    if (text.includes("かならず行う自己点検")) {
      const target = /## 校閲するシナリオ\n```lim\n([\s\S]*?)\n```/.exec(text)?.[1] ?? "";
      say(`修正推奨: なし\n\n\`\`\`lim\n${target}\n\`\`\``);
    } else if (text.includes("操作: 続きを提案")) say(WORDS.next);
    else if (text.includes("操作: ")) say(WORDS.answer);
    else {
      // タスク依頼: ファイル書き込み前に編集ツールの承認を要求する
      const file = join(cwd, "scenario/start.lim");
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "start.lim", kind: "edit", status: "pending", locations: [{ path: file }] } } });
      const id = nextId++;
      send({ id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1", title: "start.lim" }, options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
      const answer = await new Promise((r) => waiting.set(id, r));
      if (answer.outcome?.optionId === "ok") {
        let body = readFileSync(file, "utf8");
        for (const [from, to] of WORDS.swaps) body = body.replace(from, to);
        writeFileSync(file, body);
      }
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
      say(WORDS.done);
    }
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
  if (m.id !== undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m.result);
    waiting.delete(m.id);
  }
});
