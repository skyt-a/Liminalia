import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Plugin, ViteDevServer } from "vite";
import { GAME_BASE_HEADER, GAME_ORIGIN_ALLOWED, LAN_PROXY_HEADER, ORIGINS_META, STUDIO_PAGE, TEST_PLAY_HOT_EVENT, isAgentsPath, phoneAgentsAllowed, testPlayNotice, type DevOrigins, type TestPlayMessage } from "@liminalia/studio/protocol";

/**
 * Studio 画面とゲーム画面のオリジン分離ミドルウェア（セキュリティ監査 2026-11-22 M-1）。
 *
 * Vite 開発サーバーはメインポートで Studio 画面を配信し、別ポート（gamePort）でゲーム側のページ（プレビュー、画面サンプル、テストプレイ、スクリーンショット撮影）を配信する。
 * 両方の HTTP サーバーで同じ Vite ミドルウェアと WebSocket を共有し、どちらのオリジン宛てかは受信ソケットのローカルポート番号で判定する（リクエストヘッダーは偽装可能なため信用しない）。
 * - ゲーム用ポート: Studio 専用エンドポイント（`/__liminalia/…`, `/__lan/…`）は、ゲーム側に許可された API（`GAME_ORIGIN_ALLOWED`）を除きすべて拒否する。
 *   プロジェクト内の任意スクリプト（プラグイン、画面 JS、SVG）はこのオリジン上で実行されるため、ファイル読み書きやプラグイン登録 API にはアクセスできない。
 * - Studio 用ポート: ゲームページ（`/`）は直接返さずゲーム用ポートへリダイレクトし、Studio API へのクロスオリジンリクエストはすべて拒否する。
 *   Studio 本体と立ち絵位置調整画面以外のレスポンスには `Content-Security-Policy: sandbox` を付与し、プロジェクト内 HTML を直接開かれても Studio オリジン上でスクリプトが実行されないようにする。
 *
 * ブラウザ上のテストプレイ画面と Studio 間の通知（`TestPlayMessage`）は、別オリジン間で `BroadcastChannel` が使えないため Vite の WebSocket で中継して全接続クライアントへ配信する（スキーマ検証を通過したメッセージのみ）。
 * - この中継によってゲームオリジン側の許可 API は増えない（開発サーバー自身はメッセージ内容に応じた副作用を持たず、レビューコメントの `reviews/` への保存は通知を受け取った Studio 側が Studio オリジンの API 経由で行う）。
 * - プロジェクトのスクリプトも同じ WebSocket に接続してメッセージの送受信ができるため、Studio からテストプレイ側へ返す応答は受信確認・未解決コメント件数・AI モード有無の真偽値のみに限定し、コメント本文やファイル内訳・画像は流さない。
 * - テストプレイからのコメント投稿（`test-play-comment`）は自由記述テキストを含むため、文字数上限・対象ファイルの存在・行番号範囲・重複 ID・件数上限を Studio 側およびサーバー側で検証する（docs/design/ai-mode.md 第 22 章）。
 * - LAN 共有（`studio-desktop` の `lan.ts` 経由のプロキシ要求）は従来どおり単一オリジンで動作する（オリジン分離の対象外）。
 */

export interface OriginSplit {
  plugin: Plugin;
  /** ゲームオリジン用の HTTP リスナーを起動する（Vite 本体サーバーの起動後に呼ぶ。`port: 0` なら空きポートを自動割当）。 */
  listen(server: ViteDevServer, port: number): Promise<number>;
  close(): Promise<void>;
  readonly gamePort: number;
}

/** Studio オリジン上で `sandbox` CSP を付けずに配信する Studio 本体のドキュメントパス。 */
const STUDIO_DOCUMENTS = new Set([STUDIO_PAGE, `${STUDIO_PAGE}/`, "/__liminalia/cast"]);
/** ゲーム本体のエントリパス（Studio 用ポートへのアクセス時はゲーム用ポートへリダイレクトする）。 */
const GAME_DOCUMENTS = new Set(["/", "/index.html"]);

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;

function pathOf(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    // 不正な URL はルートパス "/" として扱い、Studio API パスにはマッチさせない
    return "/";
  }
}

/**
 * WebSocket で中継可能なテストプレイ通知メッセージかをスキーマ検証する（内容の整合性は受信した Studio 側で検証する）。
 * デスクトップ版 Studio（`studio-desktop` の `shared/test-play.ts`）と共通の `testPlayNotice`（`@liminalia/studio/protocol`）を使用し、双方向のメッセージ種別を受け付ける。
 */
export function testPlayMessage(m: unknown): TestPlayMessage | null {
  return testPlayNotice(m);
}

/** Studio 専用 API パスか判定する（原則 Studio オリジンからのみアクセス可）。 */
export function studioOnlyPath(path: string): boolean {
  return path.startsWith("/__liminalia/") || path === "/__liminalia" || path.startsWith("/__lan/");
}

/** ゲームオリジンからのアクセスを許可する API エンドポイントか判定する。 */
export function allowedOnGame(method: string, path: string): boolean {
  return GAME_ORIGIN_ALLOWED.some((a) => (a.method === method || (method === "HEAD" && a.method === "GET")) && (a.prefix ? path.startsWith(a.path) && !path.includes("..") : path === a.path));
}

/** クロスオリジンリクエストか判定する（`Origin` のホスト不一致、または `Sec-Fetch-Site` が `same-site` / `cross-site`）。`Origin` ヘッダーがない通常遷移等は同一オリジンとみなす。 */
export function crossOrigin(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    // パースできない不正な Origin ヘッダーは安全側（クロスオリジン扱い）に倒して拒否する
    return true;
  }
}

export function originSplit(): OriginSplit {
  let game: Server | null = null;
  let gamePort = 0;
  let studioPort = 0;
  let vite: ViteDevServer | null = null;

  const deny = (res: ServerResponse) => {
    res.statusCode = 403;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Forbidden");
  };

  const plugin: Plugin = {
    name: "liminalia-origin-split",
    apply: "serve",
    enforce: "pre",
    configureServer(server) {
      vite = server;
      server.ws.on(TEST_PLAY_HOT_EVENT, (data: unknown) => {
        const m = testPlayMessage(data);
        if (m) server.ws.send({ type: "custom", event: TEST_PLAY_HOT_EVENT, data: m });
      });
      server.middlewares.use((req, res, next) => {
        // 127.0.0.1 の別ポート（複数の Studio ウィンドウやゲーム iframe）を別プロセスに分離させる
        res.setHeader("Origin-Agent-Cluster", "?1");
        // 外部クライアントから付与された内部用ヘッダーを除去する（後続ミドルウェアへの偽装防止）
        delete req.headers[GAME_BASE_HEADER];
        if (gamePort === 0) return next();
        const path = pathOf(req);
        const method = req.method ?? "GET";
        const local = req.socket.localPort;
        if (local === gamePort) {
          if (studioOnlyPath(path) && !allowedOnGame(method, path)) return deny(res);
          return next();
        }
        // LAN 共有プロキシ（studio-desktop の lan.ts が専用ヘッダーを付与して Studio ポートへ転送する要求）は単一オリジンのまま処理する。
        // ブラウザ上の別オリジンページはこのカスタムヘッダー付きリクエストを送信できない（cors: false のためプリフライトが通らない）が、
        // 念のためクロスオリジン判定された要求はプロキシ経由とみなさない（正規のプロキシは Origin を Studio ポートに書き換える）
        if (req.headers[LAN_PROXY_HEADER] === "1" && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? "") && !crossOrigin(req)) {
          // モバイル端末側から要求されたスクリーンショット撮影・計測も、ローカルのゲーム用ポートを対象に開かせる
          req.headers[GAME_BASE_HEADER] = `http://127.0.0.1:${gamePort}`;
          // LAN と外出先の中継には許可表を適用する。共通 API の操作や本文は Studio サーバーで確認する。
          if (isAgentsPath(path) && !phoneAgentsAllowed(method, path)) return deny(res);
          return next();
        }
        if (studioOnlyPath(path) && crossOrigin(req)) return deny(res);
        const host = (req.headers.host ?? "").replace(/:\d+$/, "");
        const url = new URL(req.url ?? "/", "http://localhost");
        // LAN プロキシを経由しない直接アクセスでは、?lan=1 付きであってもゲームページをゲーム用ポートへリダイレクトする
        // （ゲーム iframe 等から Studio ポートの /?lan=1 を開かれても、Studio オリジン上でプロジェクトのスクリプトを実行させない）
        if (GAME_DOCUMENTS.has(path) && (method === "GET" || method === "HEAD") && LOOPBACK.test(host)) {
          res.statusCode = 307;
          res.setHeader("Location", `http://${host}:${gamePort}${url.pathname}${url.search}`);
          res.setHeader("Cache-Control", "no-store");
          return res.end();
        }
        // Studio 画面は他オリジンの iframe 埋め込みを禁止し、それ以外のドキュメントには sandbox CSP を適用する
        res.setHeader("Content-Security-Policy", STUDIO_DOCUMENTS.has(path) ? "frame-ancestors 'self'" : "sandbox");
        // スクリーンショット撮影やパフォーマンス計測が接続するゲームオリジンのベース URL（Studio サーバーの serverBase 用）
        req.headers[GAME_BASE_HEADER] = `http://${LOOPBACK.test(host) ? host : "127.0.0.1"}:${gamePort}`;
        next();
      });
    },
    transformIndexHtml() {
      if (gamePort === 0) return [];
      const origins: DevOrigins = { studio: studioPort, game: gamePort };
      return [{ tag: "meta", attrs: { name: ORIGINS_META, content: JSON.stringify(origins) }, injectTo: "head-prepend" }];
    },
    async closeServer(this: unknown, ...args: unknown[]) {
      const reason = (args[0] as { reason?: string } | undefined)?.reason;
      if (reason !== "restart") await close();
    },
  } as Plugin;

  async function close(): Promise<void> {
    const s = game;
    game = null;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((done) => s.close(() => done()));
  }

  async function listen(server: ViteDevServer, port: number): Promise<number> {
    vite = server;
    const address = server.httpServer?.address() as AddressInfo | null;
    if (!address) return 0;
    studioPort = address.port;
    const s = createServer((req, res) => (vite ?? server).middlewares(req, res));
    // HMR 等の WebSocket upgrade 要求を現在の Vite HTTP サーバーへ転送する（サーバー再起動後も最新のインスタンスを参照）
    s.on("upgrade", (req, socket, head) => {
      const target = (vite ?? server).httpServer;
      if (target) target.emit("upgrade", req, socket, head);
      else socket.destroy();
    });
    const tryListen = (p: number) =>
      new Promise<void>((done, fail) => {
        const failed = (e: Error) => {
          s.off("listening", ok);
          fail(e);
        };
        const ok = () => {
          s.off("error", failed);
          done();
        };
        s.once("error", failed);
        s.once("listening", ok);
        s.listen(p, address.address);
      });
    try {
      await tryListen(port);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || port === 0) throw e;
      await tryListen(0);
    }
    game = s;
    gamePort = (s.address() as AddressInfo).port;
    return gamePort;
  }

  return {
    plugin,
    listen,
    close,
    get gamePort() {
      return gamePort;
    },
  };
}
