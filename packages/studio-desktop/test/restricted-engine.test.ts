import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { engineEnv } from "../src/shared/restricted-open.ts";

/**
 * エンジンワーカープロセス（src/engine/entry.mjs の serve）を `engineEnv`（shared/restricted-open.ts）の環境変数で実際に起動し、
 * 制限モード（restricted: true）ではプロジェクト内プラグインのコードが実行されず、通常モードでは実行されることを検証する統合テスト。
 */

const ENTRY = resolve(import.meta.dirname, "../src/engine/entry.mjs");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** 読み込まれるとマーカーファイルを書き出すテスト用プラグインを含む一時プロジェクトを作成する。 */
function projectWithPlugin(): { root: string; marker: string } {
  const base = mkdtempSync(join(tmpdir(), "liminalia-restricted-"));
  dirs.push(base);
  const root = join(base, "p");
  const r = spawnSync(process.execPath, [LIM, "new", root, "--id", "restricted-check"], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  const plugin = join(root, "plugins", "mark");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "mark", type: "module", exports: { "./commands": "./commands.js" } }));
  writeFileSync(join(plugin, "commands.js"), 'import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./ran.txt", import.meta.url), "ran");\nexport default { name: "mark", commands: [] };\n');
  const config = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(root, "liminalia.json"), `${JSON.stringify({ ...config, plugins: ["./plugins/mark"] }, null, 2)}\n`);
  return { root, marker: join(plugin, "ran.txt") };
}

/** 指定した制限モード設定で開発サーバーを起動し、プラグインチェック完了まで待機してから停止する。 */
async function serve(root: string, restricted: boolean): Promise<void> {
  const cache = join(root, "..", "cache");
  const env = engineEnv({ ...process.env, LIMINALIA_RESTRICTED: undefined }, { restricted, platform: process.platform });
  const child: ChildProcess = fork(ENTRY, ["serve", root, cache], { env: env as NodeJS.ProcessEnv, stdio: "pipe" });
  let output = "";
  child.stdout?.on("data", (c: Buffer) => (output += c.toString("utf8")));
  child.stderr?.on("data", (c: Buffer) => (output += c.toString("utf8")));
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  try {
    await new Promise<void>((ready, fail) => {
      child.on("message", (m: { type?: string; error?: { message?: string } }) => {
        if (m.type === "ready") ready();
        if (m.type === "error") fail(new Error(m.error?.message));
      });
      child.once("exit", (code) => fail(new Error(`開発サーバーが終わりました（${code}）\n${output}`)));
    });
    // サーバー起動後のプラグイン検証（run.ts の checkPlugins）完了を待機する（マーカーファイルが出現したら早期終了）
    for (let i = 0; i < 40 && !existsSync(join(root, "plugins", "mark", "ran.txt")); i++) await new Promise((r) => setTimeout(r, 250));
  } finally {
    child.send({ type: "stop" });
    const killer = setTimeout(() => child.kill(), 5000);
    await exited;
    clearTimeout(killer);
  }
}

describe("エンジンのプロセスと制限付き", () => {
  it("制限付きでは作品のプラグインのコードが動かない", async () => {
    const { root, marker } = projectWithPlugin();
    await serve(root, true);
    expect(existsSync(marker)).toBe(false);
  }, 120_000);

  it("制限付きでなければ今までどおり動く", async () => {
    const { root, marker } = projectWithPlugin();
    await serve(root, false);
    expect(existsSync(marker)).toBe(true);
  }, 120_000);
});
