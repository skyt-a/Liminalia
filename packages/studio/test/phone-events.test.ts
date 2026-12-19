import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { phoneEvents } from "../src/server/phone-events.ts";

class Connection extends EventEmitter {
  messages: string[] = [];
  writable = true;
  writeHead() {}
  write(s: string) {
    this.messages.push(s);
    return this.writable;
  }
  end() { this.emit("close"); }
  connect(events: ReturnType<typeof phoneEvents>, since = "") {
    events.connect(this as unknown as ServerResponse, since);
  }
  updates() {
    return this.messages.filter((s) => s.startsWith("id: ")).map((s) => JSON.parse(s.split("data: ")[1]!));
  }
}

describe("スマホのイベント配信", () => {
  it("PC だけなら直列化せず、スマホが作品を取得した時点から再生する", () => {
    const events = phoneEvents();
    const toJSON = vi.fn(() => ({ type: "cast-changed" }));
    const e = { type: "cast-changed" as const, toJSON };
    const pc = events.cursor(false);
    events.publish(e);
    expect(toJSON).not.toHaveBeenCalled();
    const since = events.cursor();
    events.publish(e);
    const phone = new Connection();
    phone.connect(events, since);
    expect(phone.updates()).toEqual([{ type: "cast-changed" }]);
    const tooEarly = new Connection();
    tooEarly.connect(events, pc);
    expect(tooEarly.messages.join("")).toContain("event: resync");
    events.close();
  });

  it("遅い接続では drain まで書かず、受理済みの通知を重複させずに追いつく", () => {
    const events = phoneEvents();
    const slow = new Connection(), fast = new Connection();
    slow.connect(events);
    fast.connect(events);
    slow.writable = false;
    for (let i = 0; i < 30; i++) events.publish({ type: "file-changed", file: "a", hash: String(i) });
    expect(slow.updates()).toHaveLength(1);
    expect(fast.updates()).toHaveLength(30);
    slow.writable = true;
    slow.emit("drain");
    expect(slow.updates()).toEqual(fast.updates());
    events.close();
  });

  it("容量超過時は再同期し、接続中の相手には大きなイベントもそのまま届ける", () => {
    const events = phoneEvents();
    const since = events.cursor();
    const slow = new Connection(), fast = new Connection();
    slow.connect(events);
    fast.connect(events);
    slow.writable = false;
    events.publish({ type: "cast-changed" });
    events.publish({ type: "assets-changed", paths: ["x".repeat(2 * 1024 * 1024)] });
    expect(fast.updates()).toHaveLength(2);
    slow.writable = true;
    slow.emit("drain");
    expect(slow.messages.at(-1)).toContain("event: resync");
    const another = new Connection();
    another.connect(events, since);
    expect(another.messages.join("")).toContain("event: resync");
    events.publish({ type: "reviews-changed" });
    expect(another.updates()).toEqual([{ type: "reviews-changed" }]);
    events.close();
  });
});
