import { afterEach, describe, expect, it, vi } from "vitest";
import { formatBytes, LONG_FRAME, PerfMonitor, resourceKind } from "../src/perf-watch.ts";

describe("重さの計測", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("素材の種類は assets/ のフォルダか拡張子で決める", () => {
    expect(resourceKind("http://localhost:5180/assets/backgrounds/room.png")).toBe("image");
    expect(resourceKind("/assets/voice/yui/001.ogg?v=abc")).toBe("audio");
    expect(resourceKind("/assets/others/fonts/a.woff2")).toBe("font");
    expect(resourceKind("/assets/video/op.webm")).toBe("video");
    expect(resourceKind("/assets/images/%E7%B5%B5.webp")).toBe("image");
    expect(resourceKind("/data/notes.txt")).toBe("other");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("フレームを数え、長いフレームと一番長いものを出す。reset で 0 に戻す", () => {
    const callbacks: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => callbacks.push(cb));
    vi.stubGlobal("document", { getElementsByTagName: () => ({ length: 42 }) });
    const m = new PerfMonitor();
    m.start("test");
    let t = 1000;
    const frame = (delta: number) => {
      t += delta;
      callbacks.shift()!(t);
    };
    frame(0);
    for (let i = 0; i < 60; i++) frame(16);
    frame(LONG_FRAME + 30);
    const s = m.snapshot();
    expect(s.frames).toEqual({ count: 61, long: 1, longest: LONG_FRAME + 30 });
    expect(s.fps).toBeGreaterThan(50);
    expect(s.dom).toBe(42);
    m.reset();
    expect(m.snapshot().frames).toEqual({ count: 0, long: 0, longest: 0 });
    m.stop("test");
    expect(m.snapshot().fps).toBeNull();
  });
});

describe("長時間の計測", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("全件の集計と同着順の上位 10 件を保ち、過去のスナップショットとは共有しない", () => {
    let receive!: (list: { getEntries(): unknown[] }) => void;
    vi.stubGlobal("PerformanceObserver", class {
      constructor(cb: typeof receive) { receive = cb; }
      observe() {}
    });
    vi.stubGlobal("document", { getElementsByTagName: () => ({ length: 0 }) });
    const m = new PerfMonitor();
    const rows = Array.from({ length: 2000 }, (_, i) => ({ name: "/assets/voice/" + i + ".ogg", duration: i % 11, transferSize: 100 }));
    receive({ getEntries: () => rows });
    const first = m.snapshot();
    expect(first.resources.audio).toEqual({ count: 2000, bytes: 200000 });
    expect(first.slowest).toHaveLength(10);
    expect(first.slowest.map((r) => r.name.split("/").at(-1))).toEqual(Array.from({ length: 10 }, (_, i) => (i * 11 + 10) + ".ogg"));
    first.slowest[0]!.ms = 0;
    first.resources.audio.count = 1;
    m.reset();
    receive({ getEntries: () => [{ name: "/assets/voice/last.ogg", duration: 200, encodedBodySize: 13 }] });
    expect(m.snapshot().resources.audio).toEqual({ count: 2001, bytes: 200013 });
    expect(m.snapshot().slowest.slice(0, 2).map((r) => r.ms)).toEqual([200, 10]);
  });

  it("停止直後に再開しても次のフレームを二重に数えない", () => {
    const calls: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => calls.push(cb));
    const m = new PerfMonitor();
    m.start("ui");
    m.stop("ui");
    m.start("ui");
    for (const callback of calls.splice(0)) callback(120);
    expect(calls).toHaveLength(1);
  });
});
