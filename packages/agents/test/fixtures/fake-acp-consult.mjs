// 相談モードのテスト用モック ACP エージェント。ファイル書き込みは行わず、プロンプト内容に応じた定型レスポンスを返す。
// - 校閲（セルフレビュー）リクエスト: 対象シナリオ（```lim コードブロック）を修正なしでそのまま返す
// - 「操作: 続きを提案」: 説明文と ```lim コードブロックの提案を返す
// - 「操作: 表現を磨く」＋部分適用テストの指示: 二つの差分を含む提案を返す
// - 「操作: 整合性チェック」: 指摘 2 件を含む JSON を返す
// - 「操作: 演出を提案」: キャンセルされるまで応答を保留する（キャンセル時に cancelled を返す）
// - その他の相談: 「お答えします」とプロンプト文字数を返す
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const chunk = (text) => send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
let turns = 0;
/** 応答を保留しているリクエスト ID（session/cancel 受信時に cancelled を返す）。 */
let pending = null;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-acp-consult", version: "0.0.1" }, authMethods: [] } });
  if (m.method === "session/new") return send({ id: m.id, result: { sessionId: "s1" } });
  if (m.method === "session/cancel") {
    if (pending !== null) send({ id: pending, result: { stopReason: "cancelled" } });
    pending = null;
    return;
  }
  if (m.method === "session/prompt") {
    turns++;
    const text = m.params.prompt[0].text;
    if (text.includes("これは AI が直前に作った案の、かならず行う自己点検です")) {
      const target = /## 校閲するシナリオ\n```lim\n([\s\S]*?)\n```/.exec(text)?.[1] ?? "";
      chunk(`修正推奨: なし\n\n\`\`\`lim\n${target}\n\`\`\``);
    } else if (text.includes("矛盾の疑いと表記ゆれを JSON で答えてください")) {
      // バックグラウンド AI レビュー用: シナリオ 1 行目の表記ゆれ指摘 1 件と、範囲外行番号の指摘 1 件（フィルタで除外される）を返す
      chunk(JSON.stringify({ findings: [{ kind: "variant", file: "start", line: 1, message: "呼び方の揺れ", detail: "「アカリ」と「あかり」が混ざっています" }, { kind: "contradiction", file: "start", line: 99999, message: "行の外" }] }));
    } else if (text.includes("子の仕事の一覧を JSON で答えてください")) {
      // 分割実行の計画作成用: シナリオのシーンを 4 つのサブタスクに分割して返す（4 番目は 1・2 番目の完了後に実行）
      chunk(`分けました。\n\n\`\`\`json\n${JSON.stringify({ shared: "変数 game.seen と #night を共有", jobs: [
        { title: "はじめの地の文", scope: { file: "start", scenes: ["start"] }, prompt: "置換: 古い天文台 => 古い天文台（直した）" },
        { title: "夜のシーン", scope: { file: "start", scenes: ["night"] }, prompt: "置換: 星の天井 => 星の天井（直した）" },
        { title: "外のシーン", scope: { file: "start", scenes: ["outside"] }, prompt: "置換: 夜の風が頬に冷たかった => 夜の風が頬に冷たかった（直した）" },
        { title: "結びの確認", scope: { file: "start", scenes: ["ending"] }, prompt: "置換: 約束です => 約束です（直した）", after: [0, 1] },
      ] })}\n\`\`\``);
    } else if (text.includes("操作: 演出を提案")) {
      pending = m.id;
      return;
    } else if (text.includes("操作: 整合性チェック")) {
      chunk(JSON.stringify({ summary: "二つ見つけました", issues: [{ severity: "warning", line: 23, title: "呼び方", detail: "「天文台」と「観測所」が混ざっています" }, { severity: "info", line: null, title: "時系列", detail: "夕方のはずが、夜の描写があります" }] }));
    } else if (text.includes("操作: 表現を磨く") && text.includes("二つの変更を試す")) {
      chunk("校正案です。\n\n```lim\n　霧が晴れた。\n　橋を渡った。\n　川を眺めた。\n　空が冷えた。\n　駅へ向かった。\n```");
    } else if (text.includes("操作: 続きを提案")) chunk("息をつかせます。\n\n```lim\nアカリ「……ふう」\n```");
    else chunk(`お答えします。${turns} 回目、頼みの長さは ${text.length} 字です。`);
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
});
