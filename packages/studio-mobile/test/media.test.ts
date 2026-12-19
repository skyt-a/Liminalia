import { describe, expect, it } from "vitest";
import { mediaResponse } from "../src/sw/media.ts";

describe("フォルダ素材の配信", () => {
  const bytes = new TextEncoder().encode("abcdefghij");
  const headers = () => new Headers({ "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff" });
  const request = (range?: string) => new Request("https://example.test/media", { headers: range ? { Range: range } : {} });

  it.each([new File([bytes], "movie.mp4"), bytes])("先頭、途中、末尾、範囲外、全体を同じ内容で返す", async (source) => {
    for (const [range, body, contentRange] of [
      ["bytes=0-1", "ab", "bytes 0-1/10"],
      ["bytes=2-5", "cdef", "bytes 2-5/10"],
      ["bytes=7-", "hij", "bytes 7-9/10"],
      ["bytes=-2", "ij", "bytes 8-9/10"],
      ["bytes=7-100", "hij", "bytes 7-9/10"],
    ] as const) {
      const response = mediaResponse(request(range), source, headers());
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe(contentRange);
      expect(response.headers.get("content-length")).toBe(String(body.length));
      expect(response.headers.get("content-type")).toBe("video/mp4");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe(body);
    }
    expect(mediaResponse(request("bytes=10-"), source, headers()).status).toBe(416);
    expect(await mediaResponse(request(), source, headers()).text()).toBe("abcdefghij");
  });
});
