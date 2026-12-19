import { randomBytes } from "node:crypto";
import { lanServer, type LanTls } from "./lan-transport.ts";

type Server = ReturnType<typeof lanServer>;
import { BlockList, type Socket } from "node:net";
import QRCode from "qrcode";
import type { LanPlayer } from "@liminalia/cli/lan-player";

export interface PlayNetwork { address: string; prefix: number }
export interface PlayLink { url: string; qr: string }

async function listen(server: Server, address: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const error = (err: Error) => { server.off("listening", ready); reject(err); };
    const ready = () => {
      server.off("error", error);
      resolve((server.address() as { port: number }).port);
    };
    server.once("error", error);
    server.once("listening", ready);
    server.listen(port, address);
  });
}

/** 同一サブネット内の端末からゲーム本編のみを試遊するための専用 HTTP サーバー。Studio 編集画面や LAN 共有プロキシとは分離して動作する。 */
export function lanPlay(prepare: () => Promise<LanPlayer>, preferredPort: number) {
  let active: { server: Server; game: LanPlayer; link: PlayLink; network: PlayNetwork; fingerprint: string | undefined } | undefined;
  const sockets = new Set<Socket>();
  async function stop(): Promise<void> {
    const current = active;
    active = undefined;
    if (!current) return;
    const closed = new Promise<void>(done => current.server.close(() => done()));
    for (const socket of sockets) socket.destroy();
    await closed;
    current.game.close();
  }
  const onNetwork = (network?: PlayNetwork) => !!active && active.network.address === network?.address && active.network.prefix === network.prefix;
  return {
    onNetwork,
    link: () => active?.link,
    stop,
    async start(network: PlayNetwork, tls?: LanTls): Promise<PlayLink> {
      if (active && onNetwork(network) && active.fingerprint === tls?.fingerprint) return active.link;
      const scheme = tls ? "https" : "http";
      await stop();
      const subnet = new BlockList();
      subnet.addSubnet(network.address, network.prefix, "ipv4");
      const game = await prepare();
      const invite = randomBytes(24).toString("hex");
      const session = randomBytes(32).toString("hex");
      let host = "";
      let cookie = "";
      const server = lanServer(tls, (req, res) => {
        if (!host || !req.socket.remoteAddress || !subnet.check(req.socket.remoteAddress, "ipv4") || req.headers.host !== host || (req.headers.origin && req.headers.origin !== `${scheme}://${host}`)) {
          res.writeHead(403).end();
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD" }).end(); return; }
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        const raw = (req.url ?? "/").split("?", 1)[0]!;
        if (raw === `/join/${invite}`) {
          res.writeHead(303, { Location: "/", "Set-Cookie": `${cookie}; HttpOnly; SameSite=Lax; Path=/${tls ? "; Secure" : ""}`, "Cache-Control": "no-store" }).end();
          return;
        }
        if (!(req.headers.cookie ?? "").split(/;\s*/).includes(cookie)) { res.writeHead(403).end(); return; }
        let path: string;
        try { path = decodeURIComponent(raw); }
        catch {
          // パーセントエンコーディングをデコードできない不正な URL リクエストはファイル解決前に 400 で拒否する
          res.writeHead(400).end();
          return;
        }
        if (!path.startsWith("/") || (path !== "/" && path.slice(1).split("/").some(part => !part || part.startsWith(".") || /[:\\\p{Cc}]/u.test(part)))) {
          res.writeHead(404).end();
          return;
        }
        if (/\.svg$/i.test(path)) res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        // ストリーム送信途中のクライアント切断やファイル消失時は、当該レスポンスのみを終了させる
        void game.serve(path, req, res).catch(() => {
          if (res.headersSent) res.destroy();
          else res.writeHead(500).end();
        });
      });
      server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
      try {
        let port: number;
        try { port = await listen(server, network.address, preferredPort); }
        catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || !preferredPort) throw err;
          port = await listen(server, network.address, 0);
        }
        host = `${network.address}:${port}`;
        cookie = `${tls ? "__Host-" : ""}liminalia_play_${port}=${session}`;
        const url = `${scheme}://${host}/join/${invite}`;
        const link = { url, qr: await QRCode.toDataURL(url, { margin: 4, width: 384 }) };
        active = { server, game, link, network, fingerprint: tls?.fingerprint };
        return link;
      } catch (err) {
        if (server.listening) { server.close(); server.closeAllConnections(); }
        game.close();
        throw err;
      }
    },
  };
}
