// 受理、開始通知、完了通知を意図的に異なる順序で返す、テスト専用のローカルプロセス。
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.argv[2];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const complete = (id, status) => send({ method: "turn/completed", params: { threadId: "thread", turn: { id, status } } });
let count = 0;
let mode = "";
let delayed;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === "initialize") return send({ id, result: {} });
  if (method === "thread/start") return send({ id, result: { thread: { id: "thread" } } });
  if (method === "turn/start") {
    mode = params.input[0].text;
    const turn = { id: "turn-" + ++count };
    if (mode === "silent") return;
    if (mode === "notify-first") {
      delayed = { id, result: { turn } };
      send({ method: "turn/started", params: { threadId: "thread", turn } });
      send({ method: "item/fileChange/requestApproval", id: 650, params: { threadId: "thread", turnId: turn.id } });
      return;
    }
    if (delayed) {
      send(delayed);
      complete(delayed.result.turn.id, "completed");
      delayed = undefined;
    }
    send({ id, result: { turn } });
    if (mode === "both") send({ method: "turn/started", params: { threadId: "thread", turn } });
    if (mode === "done") complete(turn.id, "completed");
  }
  if (method === "turn/interrupt") {
    appendFileSync(log, params.turnId + "\n");
    if (mode !== "no-ack") send({ id, result: {} });
    if (mode !== "ack-only" && mode !== "notify-first") complete(params.turnId, "interrupted");
  }
  if (!method && id === 650 && result.decision === "cancel") complete("turn-" + count, "interrupted");
});
