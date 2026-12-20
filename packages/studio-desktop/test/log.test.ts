import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LOG_LIMIT, log, logFile, openLog, type EchoStream } from "../src/main/log.ts";

const LOG_MODULE_URL = pathToFileURL(resolve(import.meta.dirname, "../src/main/log.ts")).href;
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-log-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("アプリケーションログ出力", () => {
  it("出力先パイプが切断されても EPIPE の無限ループにならずファイルへ記録を続ける", async () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const script = [
      `import { openLog, log } from ${JSON.stringify(LOG_MODULE_URL)};`,
      `openLog(${JSON.stringify(path)});`,
      `let uncaught = 0;`,
      `process.on("uncaughtException", (e) => {`,
      `  uncaught++;`,
      `  if (uncaught > 20) process.exit(2);`,
      `  log("アプリ", "処理されない例外: " + (e instanceof Error ? (e.stack ?? e.message) : String(e)));`,
      `});`,
      `log("アプリ", "before-close");`,
      `process.stdin.once("data", () => {`,
      `  for (let i = 0; i < 10; i++) log("アプリ", "after-close-" + i);`,
      `  setTimeout(() => {`,
      `    log("アプリ", "final-check uncaught=" + uncaught);`,
      `    process.exit(uncaught === 0 ? 0 : 3);`,
      `  }, 100);`,
      `});`,
    ].join("\n");

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }>((resolvePromise, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, LIMINALIA_STUDIO_ECHO: "1" },
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.stdout.once("data", () => {
        child.stdout.destroy();
        setTimeout(() => child.stdin.write("go\n"), 20);
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("子プロセスがタイムアウトしました"));
      }, 5000);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolvePromise({ code, signal, stderr });
      });
    });

    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const content = readFileSync(path, "utf8");
    expect(content).toContain("before-close");
    expect(content).toContain("after-close-0");
    expect(content).toContain("after-close-9");
    expect(content).toContain("final-check uncaught=0");
    expect(content).not.toContain("EPIPE");
  });

  it("openLog 前（ファイル未設定）に標準出力が切断されても未捕捉例外を起こさない", async () => {
    const script = [
      `import { log } from ${JSON.stringify(LOG_MODULE_URL)};`,
      `let uncaught = 0;`,
      `process.on("uncaughtException", () => { uncaught++; process.exit(2); });`,
      `log("アプリ", "ready");`,
      `process.stdin.once("data", () => {`,
      `  for (let i = 0; i < 5; i++) log("アプリ", "after-" + i);`,
      `  setTimeout(() => process.exit(uncaught === 0 ? 0 : 3), 100);`,
      `});`,
    ].join("\n");

    const code = await new Promise<number | null>((resolvePromise, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stdout.once("data", () => {
        child.stdout.destroy();
        setTimeout(() => child.stdin.write("go\n"), 20);
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("子プロセスがタイムアウトしました"));
      }, 5000);
      child.once("exit", (c) => {
        clearTimeout(timer);
        resolvePromise(c);
      });
    });

    expect(code).toBe(0);
  });

  it("起動時に上限を超えているログファイルを .old.log へローテーションする", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const oldPath = join(dir, "studio.old.log");
    writeFileSync(path, "x".repeat(300));

    openLog(path, { limit: 200 });
    expect(logFile()).toBe(path);
    expect(existsSync(oldPath)).toBe(true);
    expect(statSync(oldPath).size).toBe(300);
    expect(existsSync(path)).toBe(false);

    log("アプリ", "起動後");
    expect(readFileSync(path, "utf8")).toContain("起動後");
  });

  it("実行中も上限を超える前にローテーションし、ファイルサイズを上限以下に保つ", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const oldPath = join(dir, "studio.old.log");
    const limit = 250;

    openLog(path, { limit });
    for (let i = 0; i < 40; i++) {
      log("アプリ", `line-${String(i).padStart(2, "0")}-${"a".repeat(20)}`);
    }

    expect(existsSync(path)).toBe(true);
    expect(existsSync(oldPath)).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(limit);
    expect(statSync(oldPath).size).toBeLessThanOrEqual(limit);
    expect(readFileSync(path, "utf8")).toContain("line-39-");
  });

  it("単一ログが上限を超える場合も上限以下に切り詰めて書き込む", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const limit = 120;

    openLog(path, { limit });
    log("アプリ", "あ".repeat(100));

    expect(statSync(path).size).toBeLessThanOrEqual(limit);
    const content = readFileSync(path, "utf8");
    expect(content.endsWith("\n")).toBe(true);
    expect(content).not.toContain("\uFFFD");
  });

  it("リネームに失敗しても現在ファイルを切り詰めてサイズ上限を守る", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const oldPath = join(dir, "studio.old.log");
    const limit = 200;
    // .old.log の位置にディレクトリを置いて renameSync を失敗させる
    mkdirSync(oldPath);

    openLog(path, { limit });
    for (let i = 0; i < 20; i++) log("アプリ", `entry-${i}-${"b".repeat(20)}`);

    expect(statSync(path).size).toBeLessThanOrEqual(limit);
    expect(readFileSync(path, "utf8")).toContain("entry-19-");
  });

  it("実行中にログファイルが外部から削除された場合は不要なローテーションをしない", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    const oldPath = join(dir, "studio.old.log");
    const limit = 200;

    openLog(path, { limit });
    log("アプリ", "x".repeat(100));
    rmSync(path);
    log("アプリ", "y".repeat(100));

    expect(existsSync(oldPath)).toBe(false);
    expect(readFileSync(path, "utf8")).toContain("y".repeat(100));
  });

  it("標準出力の書き込みが同期的に失敗した場合も以降のエコーを止めてファイル記録を続ける", () => {
    const dir = tempDir();
    const path = join(dir, "studio.log");
    let calls = 0;
    const emitter = new EventEmitter();
    const broken: EchoStream = {
      on: (event, listener) => emitter.on(event, listener),
      write: () => {
        calls++;
        throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
      },
    };
    const prevEcho = process.env.LIMINALIA_STUDIO_ECHO;
    process.env.LIMINALIA_STUDIO_ECHO = "1";
    try {
      openLog(path, { limit: 10_000, stdout: broken });
      log("アプリ", "one");
      log("アプリ", "two");
      log("アプリ", "three");
    } finally {
      if (prevEcho === undefined) delete process.env.LIMINALIA_STUDIO_ECHO;
      else process.env.LIMINALIA_STUDIO_ECHO = prevEcho;
    }

    expect(calls).toBe(1);
    const content = readFileSync(path, "utf8");
    expect(content).toContain("one");
    expect(content).toContain("two");
    expect(content).toContain("three");
  });

  it("既定の上限は 5 MB（5,000,000 バイト）である", () => {
    expect(LOG_LIMIT).toBe(5_000_000);
  });
});
