import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewCache, StudioSourceCache, TimerGate, type Timers } from "../src/studio-stage.ts";

/** Vitest のフェイクタイマーに requestAnimationFrame（16ms 間隔）を組み合わせたタイマー実装。 */
function fakeTimers(): Timers {
  return {
    setTimeout: (h, ms, ...args) => setTimeout(h, ms, ...args) as unknown as number,
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (h, ms, ...args) => setInterval(h, ms, ...args) as unknown as number,
    clearInterval: (id) => clearInterval(id),
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 16) as unknown as number,
    cancelAnimationFrame: (id) => clearTimeout(id),
  };
}

describe("止められるタイマー", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("動いている間はそのまま呼ぶ", () => {
    const gate = new TimerGate(fakeTimers(), () => 0);
    const calls: string[] = [];
    gate.timers.setTimeout((a) => calls.push(String(a)), 100, "x");
    vi.advanceTimersByTime(100);
    expect(calls).toEqual(["x"]);
  });

  it("止めている間に時刻の来た呼び出しは控え、再開で来た順に呼ぶ", () => {
    const gate = new TimerGate(fakeTimers(), () => 42);
    const calls: string[] = [];
    gate.timers.setTimeout(() => calls.push("文字送り"), 300);
    gate.timers.setTimeout(() => calls.push("オート"), 100);
    gate.timers.requestAnimationFrame((t) => calls.push(`描画 ${t}`));
    gate.pause();
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
    expect(gate.pending).toBe(3);
    gate.resume();
    expect(calls).toEqual(["描画 42", "オート", "文字送り"]);
    expect(gate.pending).toBe(0);
  });

  it("控えたものも取り消せる", () => {
    const gate = new TimerGate(fakeTimers(), () => 0);
    const calls: string[] = [];
    const a = gate.timers.setTimeout(() => calls.push("a"), 10);
    gate.timers.setTimeout(() => calls.push("b"), 10);
    const f = gate.timers.requestAnimationFrame(() => calls.push("f"));
    gate.pause();
    vi.advanceTimersByTime(50);
    gate.timers.clearTimeout(a);
    gate.timers.cancelAnimationFrame(f);
    gate.resume();
    expect(calls).toEqual(["b"]);
  });

  it("繰り返しは止めている間の回を飛ばす", () => {
    const gate = new TimerGate(fakeTimers(), () => 0);
    let n = 0;
    gate.timers.setInterval(() => n++, 100);
    vi.advanceTimersByTime(300);
    gate.pause();
    vi.advanceTimersByTime(1000);
    gate.resume();
    expect(n).toBe(3);
    vi.advanceTimersByTime(100);
    expect(n).toBe(4);
  });

  it("包む前のタイマーは止まらない", () => {
    const gate = new TimerGate(fakeTimers(), () => 0);
    let fired = false;
    gate.pause();
    gate.real.setTimeout(() => (fired = true), 10);
    vi.advanceTimersByTime(10);
    expect(fired).toBe(true);
  });

  it("再開で呼んだものが止め直したら、残りはまた控える。投げても残りは呼ぶ", () => {
    const gate = new TimerGate(fakeTimers(), () => 0);
    const calls: string[] = [];
    gate.timers.setTimeout(() => {
      calls.push("投げる");
      throw new Error("x");
    }, 10);
    gate.timers.setTimeout(() => {
      calls.push("止め直す");
      gate.pause();
    }, 20);
    gate.timers.setTimeout(() => calls.push("残り"), 30);
    gate.pause();
    vi.advanceTimersByTime(50);
    gate.resume();
    expect(calls).toEqual(["投げる", "止め直す"]);
    expect(gate.pending).toBe(1);
    gate.resume();
    expect(calls).toEqual(["投げる", "止め直す", "残り"]);
    // コールバック内でスローされた例外は、後続タイマー処理後に再スローされる
    expect(() => vi.runOnlyPendingTimers()).toThrow("x");
  });
});

describe("StudioSourceCache", () => {
  it("同じファイルかつ版ハッシュが一致するときだけキャッシュを返し、版不明や別ファイルでは古いキャッシュを使わない", () => {
    const cache = new StudioSourceCache();
    cache.set("chapter1", "old text", "chapter1", "hash-v1");

    expect(cache.get("chapter1", "chapter1", "hash-v1")).toBe("old text");
    // バージョンハッシュが変化した場合、空文字の場合、または別ファイルの場合はキャッシュを使用しない
    expect(cache.get("chapter1", "chapter1", "hash-v2")).toBeNull();
    expect(cache.get("chapter1", "chapter1", "")).toBeNull();
    expect(cache.get("chapter1", "chapter2", "hash-v1")).toBeNull();

    // バージョンハッシュ未指定で更新した場合は古いキャッシュエントリを破棄する
    cache.set("chapter1", "fresh text", "chapter1", "");
    expect(cache.get("chapter1", "chapter1", "hash-v1")).toBeNull();

    cache.set("chapter1", "v2 text", "chapter1", "hash-v2");
    expect(cache.get("chapter1", "chapter1", "hash-v2")).toBe("v2 text");
    cache.invalidate("chapter1");
    expect(cache.get("chapter1", "chapter1", "hash-v2")).toBeNull();
  });
});

describe("プレビューの保持上限", () => {
  it("最近参照した章と大きな単独の章を残し、差し替え・削除・全消去も文字数に反映する", () => {
    const cache = new PreviewCache<{ source: string }>(2, 6);
    const put = (k: string, source: string) => cache.set(k, { source });
    put("a", "a");
    put("b", "b");
    expect(cache.get("a")?.source).toBe("a");
    put("c", "c");
    expect([...cache.keys()]).toEqual(["a", "c"]);
    put("c", "1234567");
    expect([...cache.keys()]).toEqual(["c"]);
    put("c", "12");
    put("d", "3456");
    expect(cache.size).toBe(2);
    cache.delete("d");
    put("e", "3456");
    expect(cache.size).toBe(2);
    cache.clear();
    put("f", "123");
    put("g", "456");
    expect(cache.size).toBe(2);
  });
});
