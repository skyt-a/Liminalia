import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STUDIO_API } from "../src/protocol.ts";
import { announceStudio, findRunningStudio, localServerUrl, RUNNING_FILE, studioPageUrl } from "../src/server/running.ts";

/** 起動中 Studio インスタンスの検出ファイル（.liminalia/studio-server.json）のテスト。識別の応答のみ返す軽量モック HTTP サーバーを使用する。 */
describe("開いている制作画面", () => {
  const root = mkdtempSync(join(tmpdir(), "liminalia-running-"));
  let http: Server;
  let url: string;
  let answerRoot = root;
  beforeAll(async () => {
    http = createServer((req, res) => {
      if (req.url === `${STUDIO_API}/server`) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ root: answerRoot, pid: process.pid }));
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => http.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  it("書いた開発サーバーが同じ作品だと答えれば見つけ、消せば無い", async () => {
    expect(await findRunningStudio(root)).toBeNull();
    const remove = announceStudio(root, `${url}/`, "desktop");
    const found = await findRunningStudio(root);
    expect(found).toMatchObject({ url, app: "desktop", pid: process.pid });
    expect(studioPageUrl(found!.url)).toBe(`${url}/__liminalia/studio`);
    // ポートが再利用されて別プロジェクトを開いている開発サーバーが応答した場合は未起動（null）として扱う
    answerRoot = join(root, "other");
    expect(await findRunningStudio(root)).toBeNull();
    answerRoot = root;
    remove();
    expect(existsSync(join(root, RUNNING_FILE))).toBe(false);
  });

  it("この機械の開発サーバーでない URL の控えは読まず、問い合わせもしない", async () => {
    expect(localServerUrl("http://127.0.0.1:20431/")).toBe("http://127.0.0.1:20431");
    expect(localServerUrl("http://localhost:5173")).toBe("http://localhost:5173");
    expect(localServerUrl("http://[::1]:5173")).toBe("http://[::1]:5173");
    for (const bad of ["https://example.com:443", "http://example.com:80", "http://10.0.0.5:5173", "http://127.0.0.1.example.com:80", "http://user:pw@127.0.0.1:5173", "http://127.0.0.1:5173/x", "http://127.0.0.1:5173/?a=b", "http://127.0.0.1", "file:///etc/hosts", "javascript:alert(1)", 42, null]) {
      expect(localServerUrl(bad), String(bad)).toBeNull();
    }
    // 外部ホストを指す不正な URL が書かれていた場合、生存中の PID であっても外部へリクエストを送信しない
    let asked = false;
    const outside = createServer((_req, res) => {
      asked = true;
      res.end(JSON.stringify({ root, pid: process.pid }));
    });
    await new Promise<void>((r) => outside.listen(0, "0.0.0.0", r));
    try {
      const port = (outside.address() as AddressInfo).port;
      writeFileSync(join(root, RUNNING_FILE), JSON.stringify({ url: `http://0.0.0.0:${port}`, pid: process.pid, app: "cli", root, started: "" }));
      expect(await findRunningStudio(root, 500)).toBeNull();
      expect(asked).toBe(false);
    } finally {
      await new Promise((r) => outside.close(r));
      rmSync(join(root, RUNNING_FILE), { force: true });
    }
  });

  it("プロセスが無い・答えない控えは無いものとし、あとから書いた別の開発サーバーの控えは消さない", async () => {
    writeFileSync(join(root, RUNNING_FILE), JSON.stringify({ url, pid: 2 ** 22 + 12345, app: "cli", root, started: "" }));
    expect(await findRunningStudio(root)).toBeNull();
    writeFileSync(join(root, RUNNING_FILE), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid, app: "cli", root, started: "" }));
    expect(await findRunningStudio(root, 500)).toBeNull();
    const remove = announceStudio(root, url, "cli");
    const other = { url: "http://127.0.0.1:1", pid: process.pid, app: "desktop", root, started: "" };
    writeFileSync(join(root, RUNNING_FILE), JSON.stringify(other));
    remove();
    expect(JSON.parse(readFileSync(join(root, RUNNING_FILE), "utf8"))).toEqual(other);
  });
});
