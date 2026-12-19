import { createCipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import { serviceWorkerSource } from "../src/browser-service-worker.ts";
import { encryptAsset } from "../src/encrypt.ts";

const key = Buffer.alloc(32, 7);
const scope = "https://example.test/game/";
const url = scope + "assets/song.ogg?v=1";
const original = Buffer.alloc(1024 * 1024 + 37);
for (let i = 0; i < original.length; i++) original[i] = (i * 17) % 251;
const etag = '"revision-1"';
const iv = Buffer.alloc(16, 255);
const cipher = createCipheriv("aes-256-ctr", key, iv);
const encrypted = Buffer.concat([Buffer.from("LMEN"), iv, cipher.update(original), cipher.final()]);

type FetchEvent = { request: Request; respondWith: (result: Promise<Response>) => void; waitUntil: (work: Promise<void>) => void };
/** ビルドに含まれるコードをそのまま実行し、発生した HTTP 要求とオフライン保存のバイト列を検査する。 */
function worker(serve: (req: Request) => Response | Promise<Response>, offline = false) {
  let handle: (event: FetchEvent) => void;
  const self = {
    registration: { scope },
    addEventListener(name: string, fn: typeof handle) {
      if (name === "fetch") handle = fn;
    },
  };
  const stored = new Map<string, Buffer>();
  const cache = {
    async match(id: string) {
      const data = stored.get(id);
      return data && new Response(new Uint8Array(data));
    },
    async put(id: string, response: Response) {
      stored.set(id, Buffer.from(await response.arrayBuffer()));
    },
  };
  const jobs: Promise<void>[] = [];
  const requests: Request[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return serve(request);
  };
  const source = serviceWorkerSource(key, offline ? { cache: "test-1", prefix: "test-", precache: [] } : null);
  new Function("self", "fetch", "caches", source)(self, fetch, { open: async () => cache });
  const read = (range?: string) => {
    let response!: Promise<Response>;
    handle({
      request: new Request(url, range ? { headers: { range } } : {}),
      respondWith: (work) => { response = work; },
      waitUntil: (work) => jobs.push(work),
    });
    return response;
  };
  return { read, requests, stored, finish: () => Promise.all(jobs) };
}

function part(request: Request, body: Buffer, tag = etag) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range")!);
  if (!match) return new Response(new Uint8Array(body), { headers: { etag: tag } });
  const start = Number(match[1]);
  const end = Number(match[2]);
  const chunk = body.subarray(start, end + 1);
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(chunk.subarray(0, 13));
      if (chunk.length > 13) controller.enqueue(chunk.subarray(13));
      controller.close();
    },
  }), { status: 206, headers: { etag: tag, "content-range": "bytes " + start + "-" + end + "/" + body.length, "content-type": "audio/ogg" } });
}

const bytes = async (r: Response) => Buffer.from(await r.arrayBuffer());
describe("暗号化ブラウザ版のシーク", () => {
  it.each([true, false])("複数のシークで先頭を共有し、要求範囲だけを元に戻す（暗号化 %s）", async (encoded) => {
    const server = worker((req) => part(req, encoded ? encrypted : original));
    const ranges = ["bytes=17-35000", "bytes=-53", "bytes=1048573-"];
    const [first, tail, last] = await Promise.all(ranges.map(server.read)) as [Response, Response, Response];
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe("bytes 17-35000/" + original.length);
    expect(first.headers.get("content-length")).toBe("34984");
    expect(first.headers.get("content-type")).toBe("audio/ogg");
    expect((await bytes(first)).equals(original.subarray(17, 35001))).toBe(true);
    expect((await bytes(tail)).equals(original.subarray(-53))).toBe(true);
    expect((await bytes(last)).equals(original.subarray(1048573))).toBe(true);
    expect((await server.read("bytes=99999999-")).status).toBe(416);
    expect(server.requests).toHaveLength(4);
    expect(server.requests[0]!.headers.get("range")).toBe("bytes=0-19");
    expect(server.requests[1]!.headers.get("range")).toBe(encoded ? "bytes=37-35020" : ranges[0]);
    expect(server.requests.slice(1).every((r) => r.headers.get("if-range") === etag)).toBe(true);
  });

  it.each(["unsupported", "weak", "changed", "mismatch"])("版が異なるか部分取得できないときは安全に全体を使う（%s）", async (kind) => {
    const next = Buffer.from("変更後の別の曲です。".repeat(200));
    const fresh = encryptAsset(next, key);
    const server = worker((req) => {
      if (kind === "unsupported" || !req.headers.has("range")) return new Response(new Uint8Array(fresh));
      if (kind === "weak") return part(req, fresh, "W/" + etag);
      if (req.headers.has("if-range")) return kind === "changed" ? new Response(new Uint8Array(fresh)) : part(req, encrypted, '"other"');
      return part(req, encrypted);
    });
    const response = await server.read("bytes=9-78");
    expect((await bytes(response)).equals(next.subarray(9, 79))).toBe(true);
    expect((await bytes(await server.read())).equals(next)).toBe(true);
    expect(server.requests).toHaveLength(kind === "unsupported" ? 1 : kind === "mismatch" ? 3 : 2);
  });

  it("オフライン用の全体取得は並行シーク中に一度だけ。暗号文を保存し、ネットワークなしでシークできる", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const server = worker(async (req) => {
      if (!req.headers.has("range")) await gate;
      return part(req, encrypted);
    }, true);
    const responses = await Promise.all([server.read("bytes=13-15"), server.read("bytes=30-49")]);
    release();
    await Promise.all(responses.map(bytes));
    await server.finish();
    expect(server.requests.filter((r) => !r.headers.has("range"))).toHaveLength(1);
    expect(server.stored.get(url)?.equals(encrypted)).toBe(true);
    const count = server.requests.length;
    expect((await bytes(await server.read("bytes=33-5000"))).equals(original.subarray(33, 5001))).toBe(true);
    expect(server.requests).toHaveLength(count);
  });

  it("取得失敗を残さず、やり直し時は複数の全体要求をまとめる", async () => {
    let failed = true;
    const server = worker(() => failed ? new Response("missing", { status: 404 }) : new Response(encrypted));
    const errors = await Promise.all([server.read(), server.read()]);
    expect(await Promise.all(errors.map((res) => res.text()))).toEqual(["missing", "missing"]);
    failed = false;
    const data = await Promise.all([server.read().then(bytes), server.read().then(bytes)]);
    expect(data.every((d) => d.equals(original))).toBe(true);
    expect(server.requests).toHaveLength(2);
  });
});
