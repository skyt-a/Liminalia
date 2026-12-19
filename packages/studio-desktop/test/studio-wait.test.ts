import { describe, expect, it } from "vitest";
import { waitForStudio, type StudioFetch } from "../src/shared/studio-wait.ts";

/**
 * プロジェクトウィンドウで Studio を開く前の待機処理（shared/studio-wait.ts）のテスト。
 * 新規作成直後は開発サーバー起動後もプロジェクト読み込みに時間がかかるため、旧実装のように 10 秒で「準備中」に切り替えてポーリングを打ち切らないことを検証する。
 */

const response = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** sleep 呼び出しで時刻が進むモックタイマー。 */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

describe("waitForStudio", () => {
  it("答えられない間（区切りを過ぎた・つながらない）は問い直し、答えが届いたら開く", async () => {
    const c = clock();
    let calls = 0;
    const fetch: StudioFetch = async () => {
      calls++;
      // 最初の 3 回は 15 秒タイムアウトし、4 回目は接続失敗、5 回目で応答を返すケース
      if (calls <= 3) {
        c.advance(15_000);
        throw new DOMException("timeout", "TimeoutError");
      }
      if (calls === 4) throw new TypeError("fetch failed");
      return response(200);
    };
    const slow: number[] = [];
    const r = await waitForStudio("http://127.0.0.1:1/api/project", { fetch, alive: () => true, now: c.now, sleep: c.sleep, onSlow: (ms) => slow.push(ms) });
    expect(r).toEqual({ kind: "ready" });
    expect(calls).toBe(5);
    // 長時間待機時のコールバックはログ出力と再読み込み表示のため 1 度だけ呼ばれる
    expect(slow).toHaveLength(1);
    expect(slow[0]).toBeGreaterThanOrEqual(10_000);
  });

  it("開発サーバーが断ったら、理由を添えてすぐやめる（準備中の画面）", async () => {
    const r = await waitForStudio("u", { fetch: async () => response(500, { error: "cast.json を読めません" }), alive: () => true, sleep: async () => undefined });
    expect(r).toEqual({ kind: "failed", status: 500, error: "cast.json を読めません" });
    const plain = await waitForStudio("u", { fetch: async () => response(404, "no json"), alive: () => true, sleep: async () => undefined });
    expect(plain).toEqual({ kind: "failed", status: 404, error: null });
  });

  it("ウィンドウが閉じた・開発サーバーを起動し直したら、待つのをやめて何も開かない", async () => {
    let alive = true;
    let calls = 0;
    const r = await waitForStudio("u", {
      fetch: async () => {
        calls++;
        if (calls === 2) alive = false;
        throw new TypeError("fetch failed");
      },
      alive: () => alive,
      sleep: async () => undefined,
    });
    expect(r).toBeNull();
    expect(calls).toBe(2);
  });
});
