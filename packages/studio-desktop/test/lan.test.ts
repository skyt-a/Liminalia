import { get } from "node:http";
import { channel } from "node:diagnostics_channel";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "vite";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get as secureGet } from "node:https";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lanTls } from "../src/engine/lan-transport.ts";
import { lanSharing, selectLanAddress } from "../src/engine/lan.ts";

const network = async () => ({ address: "127.0.0.1", prefix: 32 });

it("prefers the Mac's active LAN over a VM bridge listed first", () => {
  const ipv4 = (address: string) => ({ address, family: "IPv4" as const, internal: false, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: `${address}/24` });
  const interfaces = {
    bridge100: [ipv4("10.211.55.2")],
    en0: [ipv4("10.0.1.10")],
    en12: [ipv4("10.0.0.20")],
  };
  expect(selectLanAddress(interfaces, "darwin", "en12")).toBe("10.0.0.20");
  expect(selectLanAddress(interfaces, "darwin")).toBe("10.0.1.10");
  const sharedWifi = { bridge100: interfaces.bridge100, en0: [ipv4("100.96.2.15")] };
  expect(selectLanAddress(sharedWifi, "darwin", "en0", true)).toBe("100.96.2.15");
  expect(selectLanAddress({ en0: [ipv4("100.128.0.1")] }, "darwin", "en0", true)).toBeUndefined();
});

describe("LAN sharing", () => {
  const active: boolean[] = [];
  const lan = lanSharing(value => active.push(value), undefined, { network });
  let closeVite: (() => Promise<void>) | undefined;
  afterAll(async () => { await lan.close(); await closeVite?.(); });
  it("requires local control and one-time pairing, then revokes access", async () => {
    let streams = 0;
    const vite = await createServer({ configFile: false, plugins: [lan.plugin, {
      name: "test-phone-stream",
      configureServer(server) {
        server.middlewares.use("/__liminalia/studio", (_req, res) => res.end("Studio"));
        server.middlewares.use("/changes", (_req, res) => {
          streams++;
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write("event: cursor\ndata: {}\n\n");
          res.once("close", () => streams--);
        });
      },
    }], server: { host: "127.0.0.1", port: 0 }, logLevel: "silent" });
    await vite.listen(); closeVite = () => vite.close();
    const local = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
    expect((await fetch(`${local}/__lan/control?action=start`, { method: "POST" })).status).toBe(403);
    const control = (action: string, trusted = true) => fetch(`${local}/__lan/control?action=${action}`, { method: "POST", headers: { origin: local, "x-liminalia-lan": "1", ...(trusted ? { "x-liminalia-trusted-network": "1" } : {}) } });
    expect(await (await control("start", false)).json()).toEqual({ confirmHttp: true });
    expect(active).toEqual([]);
    const started = await (await control("start")).json() as { url: string; qr: string };
    expect(started.qr).toMatch(/^data:image\/png;base64,/);
    const base = new URL(started.url).origin;
    expect((await fetch(`${base}/`, { redirect: "manual" })).status).toBe(403);
    const pairing = await fetch(started.url, { redirect: "manual" });
    expect(pairing.status).toBe(303);
    const setCookie = pairing.headers.get("set-cookie")!;
    expect(setCookie).not.toContain("Max-Age");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookie = setCookie.split(";")[0]!;
    expect(cookie.startsWith(`liminalia_lan_${new URL(local).port}=`)).toBe(true);
    const entry = new URL(pairing.headers.get("location")!, base);
    entry.searchParams.set("phone-entry", "1");
    const denied = await fetch(entry);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("set-cookie")).toBeNull();
    const resumed = await fetch(entry, { headers: { cookie: `another=1; ${cookie}` } });
    expect(resumed.status).toBe(200);
    expect(resumed.headers.get("set-cookie")).toBeNull();
    expect((await fetch(started.url, { redirect: "manual" })).status).toBe(403);
    const reopen = await fetch(started.url, { redirect: "manual", headers: { cookie } });
    expect(reopen.status).toBe(303);
    expect(reopen.headers.get("set-cookie")).toBeNull();
    for (let n = 0; n < 3; n++) {
      const abort = new AbortController();
      const changes = await fetch(`${base}/changes`, { headers: { cookie }, signal: abort.signal });
      expect(changes.status).toBe(200);
      expect(streams).toBe(1);
      abort.abort();
      await expect.poll(() => streams).toBe(0);
    }
    expect((await fetch(`${base}/__lan/control?action=stop`, { method: "POST", headers: { cookie, origin: base, "x-liminalia-lan": "1" } })).status).toBe(403);
    expect((await fetch(`${base}/@vite/client`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base}/@vite/client`, { headers: { cookie, origin: "http://evil.example" } })).status).toBe(403);
    // 2台目の端末を新しくペアリングした時点で、1台目のセッションは失効する（複数人による同時共有の防止）
    const secondQr = await (await control("start")).json() as { url: string };
    const secondPair = await fetch(secondQr.url, { redirect: "manual" });
    expect(secondPair.status).toBe(303);
    const secondCookie = secondPair.headers.get("set-cookie")!.split(";")[0]!;
    expect((await fetch(`${base}/@vite/client`, { headers: { cookie } })).status).toBe(403);
    expect((await fetch(`${base}/@vite/client`, { headers: { cookie: secondCookie } })).status).toBe(200);
    channel(`liminalia.studio.mobile-paired.${new URL(local).port}`).publish(null);
    // 切断された keep-alive ソケットとは別の接続で、旧 Cookie の失効も確認する。
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(base, { agent: false, headers: { cookie: secondCookie } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    expect(status).toBe(403);
    expect(active).toEqual([true]);
    expect((await control("stop")).status).toBe(200);
    expect(active).toEqual([true, false]);
    await expect(fetch(`${base}/@vite/client`, { headers: { cookie: secondCookie } })).rejects.toThrow();
    const again = await (await control("start")).json() as { url: string };
    expect((await fetch(`${new URL(again.url).origin}/@vite/client`, { headers: { cookie: secondCookie } })).status).toBe(403);
    expect((await control("stop")).status).toBe(200);
    expect(active).toEqual([true, false, true, false]);
  });
});

it("証明書の片方だけが設定された状態で HTTP に切り替えない", () => {
  expect(() => lanTls({ key: "missing" }, "127.0.0.1")).toThrow("証明書");
});

it.skipIf(spawnSync("openssl", ["version"]).status !== 0)("一時証明書を使い HTTPS で接続し、共有の Cookie は上流に渡さない", async () => {
  const temp = mkdtempSync(join(tmpdir(), "liminalia-lan-tls-"));
  const tls = { key: join(temp, "key.pem"), cert: join(temp, "cert.pem") };
  const lan = lanSharing(undefined, undefined, { network, tls });
  let close: (() => Promise<void>) | undefined;
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", tls.key, "-out", tls.cert], { stdio: "ignore" });
    expect(() => lanTls(tls, "127.0.0.2")).toThrow("証明書");
    expect(() => lanTls({ ...tls, project: temp }, "127.0.0.1")).toThrow("証明書");
    const ca = readFileSync(tls.cert);
    const getTls = (url: string, headers = {}) => new Promise<IncomingMessage>((done, fail) => {
      secureGet(url, { ca, headers, agent: false }, res => { res.resume(); done(res); }).on("error", fail);
    });
    const vite = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 }, logLevel: "silent", plugins: [lan.plugin, {
      name: "test-local",
      configureServer(server) {
        server.middlewares.use("/test", (req, res) => { res.writeHead(req.headers.cookie ? 400 : 200).end(); });
      },
    }] });
    close = () => vite.close();
    await vite.listen();
    const origin = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
    const start = async () => (await (await fetch(`${origin}/__lan/control?action=start`, { method: "POST", headers: { origin, "x-liminalia-lan": "1" } })).json() as { url: string }).url;
    const link = await start();
    expect(new URL(link).protocol).toBe("https:");
    const pair = await getTls(link);
    expect(pair.statusCode).toBe(303);
    const setCookie = pair.headers["set-cookie"]![0]!;
    expect(setCookie).toMatch(/^__Host-liminalia_lan_.*; Secure/);
    const cookie = setCookie.split(";")[0]!;
    const base = new URL(link).origin;
    expect((await getTls(`${base}/test`, { cookie, origin: base })).statusCode).toBe(200);
    expect((await getTls(await start())).statusCode).toBe(303);
    expect((await getTls(`${base}/test`, { cookie })).statusCode).toBe(403);
  } finally {
    await lan.close();
    await close?.();
    rmSync(temp, { recursive: true, force: true });
  }
});
