import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STUDIO_API, STUDIO_PAGE } from "@liminalia/studio/protocol";

/**
 * Studio とゲームのオリジン分離テスト（2026-11-22 セキュリティ監査 M-1）。
 * ゲーム画面（プレビュー、画面サンプル、テストプレイ）上で動作するスクリプトから、Studio API（プロジェクトファイルの読み書きやプラグイン登録）へアクセスできないことを検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");

describe("制作画面とゲームのオリジン", { timeout: 120_000 }, () => {
  let work: string;
  let server: ChildProcess;
  let studio: string;
  let game: string;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-origin-"));
    cpSync(TEMPLATE, join(work, "game"), { recursive: true });
    server = spawn(process.execPath, [LIM, "studio", join(work, "game"), "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    [studio, game] = await new Promise<[string, string]>((done, fail) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const s = /Studio: (\S+)/.exec(out);
        const g = /プレイヤー: (\S+)/.exec(out);
        if (s && g) done([new URL(s[1]!).origin, new URL(g[1]!).origin]);
      });
      server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
  }, 120_000);
  afterAll(async () => {
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  /** ゲーム画面内のスクリプトからのリクエストを模倣する（ブラウザが付与する Origin / Sec-Fetch-Site ヘッダーを再現）。 */
  const fromGame = (path: string, init: RequestInit = {}) =>
    fetch(`${game}${path}`, { redirect: "manual", ...init, headers: { Origin: game, "Sec-Fetch-Site": "same-origin", ...(init.headers ?? {}) } });

  it("制作画面とゲームは別のオリジンにある", () => {
    expect(new URL(game).origin).not.toBe(new URL(studio).origin);
  });

  it("ゲームのオリジンからは、作品を読む口も書く口も使えない", async () => {
    expect((await fromGame(`${STUDIO_API}/project`)).status).toBe(403);
    const asset = await fromGame(`${STUDIO_API}/asset?kind=others&name=package.json`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "{}" });
    expect(asset.status).toBe(403);
    const plugins = await fromGame(`${STUDIO_API}/plugins`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plugins: ["."], baseHash: "" }) });
    expect(plugins.status).toBe(403);
    const part = await fromGame(`${STUDIO_API}/part-file`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(part.status).toBe(403);
    expect((await fromGame(`${STUDIO_API}/plugin/x/y`, { headers: { "x-liminalia-studio": "1" } })).status).toBe(403);
    expect((await fromGame("/__liminalia/api/cast")).status).toBe(403);
    expect((await fromGame(STUDIO_PAGE)).status).toBe(403);
    // レビューコメントの読み書き・スクリーンショット撮影 API も拒否する（テストプレイ中のコメントは中継メッセージを受けた Studio 側が書き込む）
    expect((await fromGame(`${STUDIO_API}/reviews`)).status).toBe(403);
    const review = await fromGame(`${STUDIO_API}/reviews`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "create", file: "start", line: 1, text: "", body: "x", testPlay: "abc" }) });
    expect(review.status).toBe(403);
    expect((await fromGame(`${STUDIO_API}/reviews/shot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
  });

  it("ゲームのページから制作画面のオリジンへ送った要求も断る", async () => {
    const r = await fetch(`${studio}${STUDIO_API}/project`, { headers: { Origin: game, "Sec-Fetch-Site": "same-site" } });
    expect(r.status).toBe(403);
    // LAN 共有プロキシ用のヘッダー（x-liminalia-lan-proxy）を偽装しても拒否される
    const lan = await fetch(`${studio}${STUDIO_API}/project`, { headers: { Origin: game, "Sec-Fetch-Site": "same-site", "x-liminalia-lan-proxy": "1" } });
    expect(lan.status).toBe(403);
    // CORS プリフライトリクエスト（OPTIONS）にも許可ヘッダーを返さない
    const pre = await fetch(`${studio}${STUDIO_API}/project`, { method: "OPTIONS", headers: { Origin: game, "Sec-Fetch-Site": "same-site", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-liminalia-lan-proxy" } });
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("ゲームが読む口（画面のテーマの一覧）は、ゲームのオリジンでも使える", async () => {
    expect((await fromGame(`${STUDIO_API}/ui/themes`)).status).toBe(200);
  });

  it("制作画面のオリジンではゲームのページを出さず、ゲームのオリジンへ移す", async () => {
    const r = await fetch(`${studio}/?studio=1`, { redirect: "manual" });
    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toBe(`${game}/?studio=1`);
    // モバイル用プレビュー（?lan=1）も、LAN 共有プロキシ経由でなければゲーム用オリジンへリダイレクトする
    const phone = await fetch(`${studio}/?studio=1&lan=1`, { redirect: "manual" });
    expect(phone.status).toBe(307);
    // Studio ページは他オリジンの iframe への埋め込みを禁止する（frame-ancestors 'self'）
    expect((await fetch(`${studio}${STUDIO_PAGE}`)).headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect((await fetch(`${game}/?studio=1`)).status).toBe(200);
  });

  it("制作画面のオリジンで作品の HTML を開いても、スクリプトは動かない", async () => {
    // プロジェクト内の HTML ファイル（AI やプラグインが生成したアセット等）を Studio オリジンで直接開かれても、CSP sandbox を付与してスクリプト実行を防ぐ
    mkdirSync(join(work, "game", "assets", "others"), { recursive: true });
    writeFileSync(join(work, "game", "assets", "others", "x.html"), "<script>parent.postMessage(1, '*')</script>");
    for (const path of ["/assets/others/x.html", `/@fs${join(work, "game", "assets", "others", "x.html")}`, "/project/scenario/start.lim"]) {
      const r = await fetch(`${studio}${path}`);
      expect(r.headers.get("content-security-policy") ?? "", path).toContain("sandbox");
    }
    // Studio 本体と立ち絵の位置調整ページには sandbox を付与しない
    for (const path of [STUDIO_PAGE, "/__liminalia/cast"]) {
      const r = await fetch(`${studio}${path}`);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-security-policy") ?? "", path).not.toContain("sandbox");
    }
  });

  it("ゲームのオリジンでも保存の自動反映（HMR）がつながる", async () => {
    const client = await (await fetch(`${game}/@vite/client`)).text();
    const token = /wsToken = "([^"]+)"/.exec(client)?.[1];
    expect(token).toBeTruthy();
    const ws = new WebSocket(`${game.replace(/^http/, "ws")}/?token=${token}`, "vite-hmr");
    const first = await new Promise<string>((done) => {
      ws.onmessage = (e) => done(String(e.data));
      ws.onerror = () => done("error");
      setTimeout(() => done("timeout"), 10_000);
    });
    ws.close();
    expect(first).toContain("connected");
  });
});
