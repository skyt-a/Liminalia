import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioPlayer } from "../src/audio.ts";

afterEach(() => vi.unstubAllGlobals());

describe("短い BGM の先読み", () => {
  it.each(["206", "200", "partial", "unknown"])("%s の全曲分だけを流用し、同時に先読みしてもデコードは一度", async (kind) => {
    const full = new TextEncoder().encode("OpusHeadLOOPSTART=48000").buffer;
    const requests: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range");
      requests.push(range);
      if (!range || kind === "200") return new Response(full);
      const count = kind === "partial" ? 8 : full.byteLength;
      const total = kind === "unknown" ? "*" : full.byteLength;
      return new Response(full.slice(0, count), { status: 206, headers: { "content-range": "bytes 0-" + (count - 1) + "/" + total } });
    });
    const decode = vi.fn(async (_data: ArrayBuffer) => ({ length: 256, numberOfChannels: 1 }));
    vi.stubGlobal("AudioContext", class {
      sampleRate = 44100;
      createGain() { return { connect() {} }; }
      createAnalyser() { return { connect() {} }; }
      decodeAudioData = decode;
    });
    const audio = new AudioPlayer((_kind, file) => file);
    audio.preload("bgm", "theme.ogg");
    audio.preload("bgm", "theme.ogg");
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
    expect(decode).toHaveBeenCalledWith(full);
    expect(requests).toEqual(kind === "partial" || kind === "unknown" ? ["bytes=0-262143", null] : ["bytes=0-262143"]);
  });
});
