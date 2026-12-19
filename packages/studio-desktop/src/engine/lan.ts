import { channel } from "node:diagnostics_channel";
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import { BlockList, type Socket } from "node:net";
import { LanCertificateError, lanServer, lanTls, type LanTlsPaths } from "./lan-transport.ts";
import { promisify } from "node:util";
import httpProxy from "http-proxy";
import QRCode from "qrcode";
import type { Plugin } from "vite";
import type { LanPlayer } from "@liminalia/cli/lan-player";
import { lanPlay, type PlayNetwork } from "./lan-play.ts";
import { LAN_PROXY_HEADER, STUDIO_PAGE } from "@liminalia/studio/protocol";

const run = promisify(execFile);
// 旧版の入口は Safari に 1 日キャッシュされる。ペアリング後は再試行に対応した入口を開く。
const phonePage = `${STUDIO_PAGE}?lan=1&shell=2`;
const sessionMs = 8 * 60 * 60_000;

async function macDefaultInterface(): Promise<string | undefined> {
  try {
    const { stdout } = await run("/sbin/route", ["-n", "get", "-inet", "default"], { timeout: 1000 });
    return /^\s*interface:\s*(\S+)/m.exec(stdout)?.[1];
  } catch {
    // ルーターのない LAN でも、利用できるインターフェースから選ぶ。
    return undefined;
  }
}

function localPrefix(address: string, play: boolean): number | null {
  const [a, b = -1] = address.split(".").map(Number);
  if (a === 10) return 8;
  if (a === 172 && b >= 16 && b <= 31) return 12;
  if (a === 192 && b === 168) return 16;
  // キャリア共有アドレスやルーターのない LAN でも、プレイは接続中のサブネットからだけ許す。
  if (play && a === 100 && b >= 64 && b <= 127) return 10;
  if (play && a === 169 && b === 254) return 16;
  return null;
}

export function selectLanAddress(interfaces: ReturnType<typeof networkInterfaces>, platform: NodeJS.Platform, primary?: string, play = false): string | undefined {
  const candidates = Object.entries(interfaces).flatMap(([name, addresses]) =>
    (addresses ?? []).filter((entry) => entry.family === "IPv4" && !entry.internal && localPrefix(entry.address, play) !== null)
      .map(({ address }) => ({ name, address })),
  );
  // macOS では仮想マシンのブリッジが実際の LAN より先に列挙されることがある。
  return candidates.find(({ name }) => name === primary)?.address
    ?? (platform === "darwin" ? candidates.find(({ name }) => /^en\d+$/.test(name))?.address : undefined)
    ?? candidates[0]?.address;
}

async function lanNetwork(play = false): Promise<PlayNetwork | undefined> {
  const interfaces = networkInterfaces();
  const primary = process.platform === "darwin" ? await macDefaultInterface() : undefined;
  const address = selectLanAddress(interfaces, process.platform, primary, play);
  const nic = Object.values(interfaces).flat().find(entry => entry?.address === address);
  if (!address || !nic) return undefined;
  const bits = nic.netmask.split(".").map(n => Number(n).toString(2).padStart(8, "0")).join("");
  if (!/^1*0*$/.test(bits) || bits.length !== 32) throw new Error("LAN のネットマスクを確認できませんでした。");
  const privatePrefix = localPrefix(address, play)!;
  return { address, prefix: Math.max(privatePrefix, bits.replace(/0+$/, "").length) };
}

/** LAN 公開用のリスナーはローカルの Vite サーバーとは別ポート・別ソケットで分離し、ペアリング認証前のリクエストは一切上流へ転送しない。 */
export function lanSharing(sharingChanged?: (active: boolean) => void, game?: { prepare: () => Promise<LanPlayer>; port: number }, options: { tls?: LanTlsPaths; network?: typeof lanNetwork } = {}): { plugin: Plugin; close(): Promise<void> } {
  let localPort = 0;
  let listener: ReturnType<typeof lanServer> | undefined;
  const networkOf = options.network ?? lanNetwork;
  const config = options.tls ?? {};
  let fingerprint: string | undefined;
  let prefix = 0;
  let sessionTimer: NodeJS.Timeout | undefined;
  let peer = "";
  const player = game && lanPlay(game.prepare, game.port);
  let awake = false;
  const updateActivity = () => {
    const active = !!listener || !!player?.link();
    if (awake !== active) { awake = active; sharingChanged?.(active); }
  };
  let proxy: httpProxy | undefined;
  let pair = "";
  let expiry = 0;
  let session = "";
  const sockets = new Set<Socket>();
  let address = "";
  const secret = () => randomBytes(32).toString("hex");
  const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  // 同じ Mac の別作品はポートだけが異なる。作品ごとに Cookie 名を分け、認証の上書きを防ぐ。
  const cookie = () => `${fingerprint ? "__Host-" : ""}liminalia_lan_${localPort}=${session}`;
  const sessionCookie = () => `${cookie()}; HttpOnly; SameSite=Strict; Path=/${fingerprint ? "; Secure" : ""}`;
  const authorized = (req: IncomingMessage) => session !== "" && req.socket.remoteAddress === peer && (req.headers.cookie ?? "").split(/;\s*/).includes(cookie());
  const revoke = (current?: unknown) => {
    clearTimeout(sessionTimer);
    if (!session) return;
    session = "";
    peer = "";
    // TLS では connection の Socket と IncomingMessage の TLSSocket が別のオブジェクトになる。
    for (const socket of sockets) {
      const active = current as Socket | null | undefined;
      if (!active || active.remotePort !== socket.remotePort || active.remoteAddress !== socket.remoteAddress) socket.destroy();
    }
  };
  const stop = async () => {
    pair = "";
    revoke();
    for (const socket of sockets) socket.destroy();
    const s = listener;
    listener = undefined;
    proxy?.close();
    proxy = undefined;
    if (s) {
      updateActivity();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  };
  const start = async (allowHttp: boolean) => {
    const network = await networkOf();
    if (listener && (network?.address !== address || network.prefix !== prefix)) await stop();
    if (!network) throw new Error("接続できるネットワークが見つかりません。同じ Wi-Fi に接続してください。");
    const selected = network.address;
    const tls = lanTls(config, selected);
    if (!tls && !allowHttp) return { confirmHttp: true };
    if (listener && fingerprint !== tls?.fingerprint) await stop();
    const scheme = tls ? "https" : "http";
    if (!listener) {
      address = selected;
      prefix = network.prefix;
      fingerprint = tls?.fingerprint;
      const subnet = new BlockList();
      subnet.addSubnet(address, prefix, "ipv4");
      const allowed = (req: IncomingMessage, host: string) => req.headers.host === host
        && !!req.socket.remoteAddress && subnet.check(req.socket.remoteAddress, "ipv4")
        && (req.headers.origin ? req.headers.origin === `${scheme}://${host}` : req.method === "GET" || req.method === "HEAD");
      // Expect ヘッダー付きリクエストでは proxyReq イベントが発火しないため、createProxyServer の headers オプションで HTTP / WebSocket 共通のプロキシ識別ヘッダーを強制付与する
      const p = httpProxy.createProxyServer({ target: `http://127.0.0.1:${localPort}`, ws: true, changeOrigin: true, headers: { [LAN_PROXY_HEADER]: "1" } });
      proxy = p;
      p.on("proxyReq", (out, req) => {
        if (req.headers.origin) out.setHeader("origin", `http://127.0.0.1:${localPort}`);
      });
      // スマホ側が SSE 等の通知ストリームを切断した際に Vite 側の接続も即座に解放する（GET リクエストボディは既に完了しているため、
      // http-proxy 標準の req.aborted 監視だけでは端末スリープのたびに上流接続が残留する）。
      p.on("proxyRes", (upstream, _req, downstream) => {
        delete upstream.headers["set-cookie"];
        upstream.headers["referrer-policy"] = "no-referrer";
        const cancel = () => upstream.destroy();
        if (downstream.destroyed) cancel();
        else downstream.once("close", cancel);
        upstream.once("close", () => downstream.off("close", cancel));
      });
      p.on("proxyReqWs", (out, req) => {
        if (req.headers.origin) out.setHeader("origin", `http://127.0.0.1:${localPort}`);
      });
      p.on("error", (_err, _req, res) => { if ("writeHead" in res && !res.headersSent) res.writeHead(502).end(); else res.destroy(); });
      // 同一プロジェクトに対する LAN 共有とリモート共有を通じて、最後にペアリングした 1 端末のみのセッションを有効に保つ
      const paired = channel(`liminalia.studio.mobile-paired.${localPort}`);
      const s = lanServer(tls, (req, res) => {
        const expectedHost = `${address}:${(s.address() as { port: number }).port}`;
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Cache-Control", "no-store");
        if (!allowed(req, expectedHost)) { res.writeHead(403).end(); return; }
        const url = URL.parse(req.url ?? "/", `${scheme}://${expectedHost}`);
        if (!url || url.origin !== `${scheme}://${expectedHost}`) { res.writeHead(400).end(); return; }
        if (req.method === "GET" && url.pathname === "/__lan/pair") {
          // カメラアプリやブラウザ履歴から同じペアリング用 QR URL を再度開いた場合も、認証済み端末であればそのまま Studio 画面へリダイレクトする
          if (authorized(req)) {
            res.writeHead(303, { Location: phonePage, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
            return;
          }
          const token = url.searchParams.get("token") ?? "";
          if (!pair || Date.now() > expiry || !/^[a-f0-9]{64}$/.test(token) || !equal(token, pair)) {
            const en = /^en\b/i.test(req.headers["accept-language"] ?? "");
            const html = en
              ? '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connection link expired</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;color:#222}h1{font-size:20px}</style></head><body><h1>This connection link has expired</h1><p>QR codes and connection links expire after 5 minutes or once used. Open the mobile connection panel in Liminalia Studio on your PC to show a new QR code.</p></body></html>'
              : '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>接続リンクの期限切れ</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;color:#222}h1{font-size:20px}</style></head><body><h1>接続リンクの有効期限が切れています</h1><p>QR コードと接続リンクは 5 分経過するか一度使うと無効になります。PC の Liminalia Studio でモバイル接続を開き直し、新しい QR コードを読み取ってください。</p></body></html>';
            res.writeHead(403, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(html);
            return;
          }
          pair = "";
          paired.publish(req.socket);
          session = secret();
          peer = req.socket.remoteAddress!;
          sessionTimer = setTimeout(revoke, sessionMs).unref();
          res.writeHead(303, { "Set-Cookie": sessionCookie(), Location: phonePage, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
          return;
        }
        if (!authorized(req) || url.pathname.startsWith("/__lan/")) { res.writeHead(403).end(); return; }
        // 共有用の認証情報を開発サーバーやプラグインへ渡さない。
        delete req.headers.cookie;
        p.web(req, res);
      });
      s.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
      s.on("upgrade", (req, socket, head) => {
        const host = `${address}:${(s.address() as { port: number }).port}`;
        if (!allowed(req, host) || !req.headers.origin || !authorized(req)) { socket.destroy(); return; }
        delete req.headers.cookie;
        p.ws(req, socket, head);
      });
      const listen = (port: number) => new Promise<void>((resolve, reject) => {
        const ready = () => { s.off("error", failed); resolve(); };
        const failed = (err: Error) => { s.off("listening", ready); reject(err); };
        s.once("error", failed);
        s.once("listening", ready);
        s.listen(port, address);
      });
      // 127.0.0.1 と Wi-Fi インターフェースの IP アドレスは同一ポート番号で個別に bind できるため、プロジェクト固有ポートを再利用し、
      // LAN 共有を再開した際もスマホ側ブラウザタブの URL やローカルの未送信編集状態を引き継げるようにする。
      try { await listen(localPort); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
        await listen(0);
      }
      listener = s;
      paired.subscribe(revoke);
      s.once("close", () => paired.unsubscribe(revoke));
      updateActivity();
    }
    pair = secret(); expiry = Date.now() + 5 * 60_000;
    const port = (listener.address() as { port: number }).port;
    const url = `${scheme}://${address}:${port}/__lan/pair?token=${pair}`;
    return { url, qr: await QRCode.toDataURL(url, { margin: 0, width: 480, errorCorrectionLevel: "H" }) };
  };
  let changes: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = changes.then(fn);
    changes = result.catch(() => { /* 失敗は result で呼び元へ返し、次の共有操作は受け付ける。 */ });
    return result;
  }
  return {
    plugin: { name: "liminalia:lan-sharing", configureServer(server) {
      server.httpServer?.once("listening", () => { const a = server.httpServer?.address(); if (a && typeof a === "object") localPort = a.port; });
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?", 1)[0] !== "/__lan/control") return next();
        const host = req.headers.host ?? "";
        if (req.headers[LAN_PROXY_HEADER] || host !== `127.0.0.1:${localPort}` || req.socket.remoteAddress !== "127.0.0.1" || req.headers.origin !== `http://${host}` || req.headers["x-liminalia-lan"] !== "1" || req.method !== "POST") { res.writeHead(403).end(); return; }
        res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
        const params = new URL(req.url, `http://${host}`).searchParams;
        const action = params.get("action");
        const allowHttp = req.headers["x-liminalia-trusted-network"] === "1";
        void serial(async () => {
          if (params.get("mode") === "play") {
            if (!player) throw new Error("Game sharing is unavailable");
            try {
              if (action === "status" || action === "start") {
                const network = await networkOf(true);
                if (player.link() && !player.onNetwork(network)) await player.stop();
                if (action === "status") return player.link() ?? { stopped: true };
                if (!network) throw new Error("接続できるネットワークが見つかりません。同じ Wi-Fi に接続してください。");
                const tls = lanTls(config, network.address);
                if (!tls && !allowHttp) return { confirmHttp: true };
                return await player.start(network, tls);
              }
              if (action === "stop") { await player.stop(); return { stopped: true }; }
            } finally { updateActivity(); }
          } else if (!params.has("mode")) {
            if (action === "start") return start(allowHttp);
            if (action === "stop") { await stop(); return { stopped: true }; }
          }
          throw new Error("Unknown action");
        })
          .then((data) => res.end(JSON.stringify(data))).catch((e: unknown) => { res.statusCode = 500; res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e), certificate: e instanceof LanCertificateError })); });
      });
    } },
    close: () => serial(async () => { await stop(); await player?.stop(); updateActivity(); }),
  };
}
