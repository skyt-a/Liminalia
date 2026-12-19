import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { makeShape, type ShapeInfo } from "../dev/shapes.ts";

/** 未到達行の到達ルート探索（ws.reach / GET /sweep/reach）がイベントループをブロックせず、別リクエスト到着時にキャンセルされることを検証する。 */

let dir: string;
let ws: StudioWorkspace;
let info: ShapeInfo;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-sweep-yield-"));
  info = makeShape("history", dir);
  ws = await StudioWorkspace.open(loadProject(dir));
  await ws.sweep(info.file);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** ms ミリ秒間隔でタイマー遅延を監視し、最大イベントループ停止時間（ミリ秒）を計測するヘルパー。 */
function watchStalls(ms = 10): { worst(): number; stop(): void } {
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, ms);
  return { worst: () => worst, stop: () => clearInterval(timer) };
}

describe("届かない行の探索", () => {
  it("探している間も、ほかの処理へときどき手を離す", async () => {
    const stalls = watchStalls();
    const started = performance.now();
    const reach = ws.reach(info.file, info.unreachable!);
    // 1 秒ほど探索を走らせてから別の行の探索を要求し、先行していた探索をキャンセルさせる
    await new Promise((r) => setTimeout(r, 1000));
    const other = ws.reach(info.file, info.unreachable! - 1);
    const first = await reach;
    stalls.stop();
    expect(first).toEqual({ sweep: null, reason: "cancelled" });
    expect(performance.now() - started).toBeLessThan(5000);
    // 定期的な yield（30ms 間隔）により、イベントループの最大遅延が許容範囲内に収まることを確認する
    expect(stalls.worst()).toBeLessThan(250);
    await other;
  }, 30000);

  it("ファイルが変わったら、探している途中のものをやめる", async () => {
    const reach = ws.reach(info.file, info.unreachable!);
    await new Promise((r) => setTimeout(r, 500));
    const { text, hash } = ws.fileText(info.file);
    const w = ws.write(info.file, `${text}\n`, hash, false);
    expect(w.ok).toBe(true);
    expect(await reach).toEqual({ sweep: null, reason: "cancelled" });
  }, 30000);

  it("頼みが切れたらやめる", async () => {
    const abort = new AbortController();
    const reach = ws.reach(info.file, info.unreachable!, abort.signal);
    await new Promise((r) => setTimeout(r, 300));
    abort.abort();
    expect(await reach).toEqual({ sweep: null, reason: "cancelled" });
  }, 30000);
});
