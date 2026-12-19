import type { ServerResponse } from "node:http";
import type { StudioEvent } from "../protocol.ts";

// 長い AI 応答が連続しても履歴の容量を抑える。範囲から外れた接続には再同期を要求する。
const HISTORY_LIMIT = 128;
const HISTORY_CHARS = 1024 * 1024;

interface Client {
  res: ServerResponse;
  sent: number;
  blocked: boolean;
  cursor: boolean;
  timer?: ReturnType<typeof setInterval>;
}

/** スマホがスリープ等で一時切断している間の変更を同一サーバーから再配信する。 */
export function phoneEvents() {
  const generation = Date.now().toString(36);
  const clients = new Set<Client>();
  const history: string[] = [];
  let chars = 0;
  let seq = 0;
  let subscribed = false;
  const id = () => `${generation}:${seq}`;

  // write が false のときも今回のデータは Node 側で受理済み。以降のイベントは
  // 個々のソケットに積まず、drain 後に共通履歴の続きから送る。
  function write(client: Client, message: string): void {
    if (client.res.write(message) !== false) return;
    client.blocked = true;
    client.res.once("drain", () => {
      client.blocked = false;
      if (clients.has(client)) resume(client);
    });
  }

  function resume(client: Client): void {
    while (!client.blocked && client.sent < seq) {
      const behind = seq - client.sent;
      if (behind > history.length) {
        client.sent = seq;
        write(client, `event: resync\nid: ${id()}\ndata: {}\n\n`);
      } else {
        client.sent++;
        write(client, history[history.length - behind]!);
      }
    }
    if (!client.blocked && client.cursor) {
      client.cursor = false;
      write(client, `event: cursor\nid: ${id()}\ndata: {}\n\n`);
    }
  }

  return {
    cursor(phone = true) {
      // /project を取得して EventSource に接続するまでの通知も保存する。
      if (phone) subscribed = true;
      return id();
    },
    publish(event: StudioEvent) {
      seq++;
      if (!subscribed) return;
      const entry = `id: ${id()}\ndata: ${JSON.stringify(event)}\n\n`;
      history.push(entry);
      chars += entry.length;
      for (const client of clients) if (!client.blocked) resume(client);
      while (history.length > HISTORY_LIMIT || chars > HISTORY_CHARS) chars -= history.shift()!.length;
    },
    connect(res: ServerResponse, since: string) {
      subscribed = true;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
      const [epoch, number] = since.split(":");
      const sent = since ? Number(number) : seq;
      const valid = !since || (epoch === generation && Number.isSafeInteger(sent) && sent >= 0 && sent <= seq);
      const client: Client = { res, sent: valid ? sent : -Infinity, blocked: false, cursor: true };
      clients.add(client);
      res.on("close", () => {
        clearInterval(client.timer);
        clients.delete(client);
      });
      write(client, "retry: 1000\n\n");
      resume(client);
      client.timer = setInterval(() => {
        if (!client.blocked) write(client, "event: heartbeat\ndata: {}\n\n");
      }, 15_000);
    },
    close() {
      for (const client of clients) {
        clearInterval(client.timer);
        client.res.end();
      }
      clients.clear();
      history.length = chars = 0;
      subscribed = false;
    },
  };
}
