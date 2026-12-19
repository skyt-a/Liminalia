import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * IndexedDB 接続がブラウザ側から閉じられても（ストレージ整理や iOS のバックグラウンド凍結など）、次回アクセス時に再接続して書き込めることを検証する。
 * Node.js 環境には IndexedDB がないため、テストに必要な最小限のインメモリモックを使用する。
 */
const later = (fn: () => void) => setTimeout(fn, 0);

class FakeRequest<T> {
  result!: T;
  error: DOMException | null = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

class FakeTx {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: DOMException | null = null;
  constructor(private readonly data: Map<string, Map<string, unknown>>) {
    later(() => this.oncomplete?.());
  }
  objectStore(name: string) {
    const store = this.data.get(name)!;
    const answer = <T>(value: T) => {
      const r = new FakeRequest<T>();
      r.result = value;
      later(() => r.onsuccess?.());
      return r;
    };
    return {
      get: (key: string) => answer(store.get(key)),
      put: (value: unknown, key: string) => answer(void store.set(key, value)),
      delete: (key: string) => answer(void store.delete(key)),
    };
  }
}

class FakeDB {
  closed = false;
  onclose: (() => void) | null = null;
  onversionchange: (() => void) | null = null;
  constructor(private readonly data: Map<string, Map<string, unknown>>) {}
  transaction(): FakeTx {
    if (this.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
    return new FakeTx(this.data);
  }
  close(): void {
    this.closed = true;
  }
}

const state = { opens: 0, failNext: false, last: null as FakeDB | null, data: new Map<string, Map<string, unknown>>() };

beforeEach(() => {
  vi.resetModules();
  state.opens = 0;
  state.failNext = false;
  state.data = new Map([["kv", new Map()], ["blobs", new Map()], ["overlay", new Map()]]);
  vi.stubGlobal("indexedDB", {
    open: () => {
      const r = new FakeRequest<FakeDB>();
      state.opens++;
      later(() => {
        if (state.failNext) {
          state.failNext = false;
          r.error = new DOMException("open failed", "UnknownError");
          r.onerror?.();
          return;
        }
        r.result = state.last = new FakeDB(state.data);
        r.onsuccess?.();
      });
      return r;
    },
  });
  vi.stubGlobal("IDBKeyRange", { bound: () => null });
});

describe("端末の保存の接続", () => {
  it("ブラウザが接続を閉じたら、次の要求で開き直す", async () => {
    const db = await import("../src/sw/db.ts");
    await db.kvSet("a", 1);
    expect(state.opens).toBe(1);
    state.last!.close();
    state.last!.onclose?.();
    await db.kvSet("b", 2);
    expect(state.opens).toBe(2);
    expect(await db.kvGet("a")).toBe(1);
    expect(await db.kvGet("b")).toBe(2);
  });

  it("知らせなく閉じていた接続でも、一度だけ開き直してやり直す", async () => {
    const db = await import("../src/sw/db.ts");
    await db.kvSet("a", 1);
    state.last!.close();
    expect(await db.kvGet("a")).toBe(1);
    expect(state.opens).toBe(2);
  });

  it("開けなかったときも、次の要求でまた開く", async () => {
    const db = await import("../src/sw/db.ts");
    state.failNext = true;
    await expect(db.kvGet("a")).rejects.toMatchObject({ name: "UnknownError" });
    await db.kvSet("a", 1);
    expect(await db.kvGet("a")).toBe(1);
    expect(state.opens).toBe(2);
  });
});
