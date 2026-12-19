import { afterEach, expect, it, vi } from "vitest";
import { cancelThumb, resetThumbsForTest, setThumb, thumbUrl } from "../src/client/thumbs.ts";

afterEach(() => {
  resetThumbsForTest();
  vi.unstubAllGlobals();
});

function request(i: number) {
  return thumbUrl("/assets/images/" + i + ".png", 256, { cacheKey: String(i) });
}

it("同じ素材の照会を共有し、一覧を一度に開いても同時照会数を制限する", async () => {
  let active = 0, peak = 0;
  const match = vi.fn(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return new Response("thumb");
  });
  vi.stubGlobal("caches", { open: async () => ({ match }) });
  const batch = await Promise.all(Array.from({ length: 100 }, (_, i) => request(i % 50)));
  expect(peak).toBeLessThanOrEqual(24);
  expect(match).toHaveBeenCalledTimes(50);
  expect(new Set(batch).size).toBe(50);
  expect(batch.every((url) => url.startsWith("blob:"))).toBe(true);
});

it("永続キャッシュが使えない場合も、待っているサムネイルを生成する", async () => {
  vi.stubGlobal("caches", { open() { throw new Error("Storage disabled"); } });
  const fetchThumb = vi.fn(async () => new Response("thumb", { headers: { "X-Liminalia-Thumb": "1" } }));
  vi.stubGlobal("fetch", fetchThumb);
  const batch = await Promise.all(Array.from({ length: 60 }, (_, i) => request(i)));
  expect(fetchThumb).toHaveBeenCalledTimes(60);
  expect(batch.every((url) => url.startsWith("blob:"))).toBe(true);
});

it("画面外へ出た画像をすぐに開き直すと新しい取得結果だけを使う", async () => {
  const img = Object.assign(new EventTarget(), { dataset: {}, complete: true, naturalWidth: 10 }) as HTMLImageElement;
  const thumb = () => new Response("thumb", { headers: { "X-Liminalia-Thumb": "1" } });
  let finish!: (response: Response) => void;
  const fetchThumb = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(thumb());
  vi.stubGlobal("fetch", fetchThumb);
  const url = "/assets/images/item.png";
  setThumb(img, url, 256, { eager: true });
  cancelThumb(img);
  setThumb(img, url, 256, { eager: true });
  await vi.waitFor(() => expect(img.dataset.thumbState).toBe("ready"));
  const active = img.src;
  expect(active).toMatch(/^blob:/);
  finish(thumb());
  await new Promise((resolve) => setImmediate(resolve));
  expect(img.src).toBe(active);
  expect(fetchThumb).toHaveBeenCalledTimes(2);
  cancelThumb(img);
});
