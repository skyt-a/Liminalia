import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createState } from "@liminalia/runtime";
import { draftQueue } from "../src/client/app/draft-queue.ts";

const draft = (source: string) => ({
  type: "liminalia:stage-show" as const,
  save: createState("start"),
  draft: { file: "start", text: "本文" + source },
  source,
});

describe("編集プレビューの連続入力", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("描画中は最新の下書き 1 件だけを待機させ、古い完了通知を反映しない", () => {
    const posted: string[] = [];
    const q = draftQueue((m) => posted.push(m.source!));
    for (let i = 0; i < 500; i++) q.send(draft(String(i)));
    expect(posted).toEqual(["0"]);
    expect(q.shown("0")).toBe(false);
    expect(posted).toEqual(["0", "499"]);
    expect(q.shown("0")).toBe(false);
    expect(q.shown("499")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("応答が無くても最新の本文を表示し、遅い完了通知を受け取れる", () => {
    const post = vi.fn();
    const q = draftQueue(post);
    q.send(draft("a"));
    q.send(draft("b"));
    vi.advanceTimersByTime(250);
    expect(post).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(500);
    expect(q.shown("a")).toBe(false);
    expect(q.shown("b")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("移動や再接続後には、待機中だった下書きで表示を戻さない", () => {
    const post = vi.fn();
    const q = draftQueue(post);
    q.send(draft("a"));
    q.send(draft("b"));
    q.send({ type: "liminalia:stage-show", save: createState("other") });
    expect(q.shown()).toBe(true);
    q.send(draft("c"));
    q.send(draft("d"));
    q.reset();
    vi.advanceTimersByTime(1000);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("一時停止や手動操作の前に末尾まで送る", () => {
    const post = vi.fn();
    const q = draftQueue(post);
    q.send(draft("a"));
    const b = draft("b");
    q.send(b);
    q.flush();
    expect(post).toHaveBeenLastCalledWith(b);
    expect(q.shown("b")).toBe(true);
  });
});
