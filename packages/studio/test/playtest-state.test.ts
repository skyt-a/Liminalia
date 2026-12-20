import { createRoot, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { PlaytestRunDelta, PlaytestRunView, PlaytestsState, PlaytestSummary } from "@liminalia/editor/playtest-types";
import { createPlaytestStore, type PlaytestStoreHost } from "../src/client/agent-playtest-state.ts";

/** AI テストプレイ画面のクライアント状態ストア（実行記録キャッシュと増分更新）のテスト。 */

const agent = { id: "claude", name: "Claude Code" };

const summary = (id: string, pages: number): PlaytestSummary => ({ id, at: "2026-12-04T00:00:00.000Z", start: "start", entry: true, persona: "p", personaKind: "casual", agent, status: "running", ms: 0, pages, findings: 0, last: null });

const view = (id: string, pages: number): PlaytestRunView => ({
  id,
  at: "2026-12-04T00:00:00.000Z",
  start: "start",
  entry: true,
  persona: "p",
  personaKind: "casual",
  agent,
  status: "running",
  ms: 0,
  pages: Array.from({ length: pages }, (_, i) => ({ n: i + 1, file: "start", line: i + 2, speaker: null, text: `p${i + 1}` })),
  reactions: [],
  choices: [],
  turns: [],
  final: null,
  hashes: {},
  changed: false,
  stale: [],
  moved: {},
  finalMoved: {},
});

/** 呼び出しごとに新しいオブジェクト参照を返すモック API ホスト（状態は pages と runs で制御する）。 */
function fakeHost() {
  const at = { pages: 3, runs: ["a"] as string[] };
  const host: PlaytestStoreHost = {
    api: {
      playtests: async (): Promise<PlaytestsState> => ({ runs: at.runs.map((id) => summary(id, at.pages)), ignored: [], running: null }),
      playtest: async (id: string) => structuredClone(view(id, at.pages)),
      startPlaytest: async () => ({ started: true, id: "a" }),
      resumePlaytest: async () => ({ started: true, id: "a" }),
      cancelPlaytest: async () => ({ runs: [], ignored: [], running: null }),
      ignorePlaytestReaction: async () => ({ runs: [], ignored: [], running: null }),
      removePlaytest: async () => ({ runs: [], ignored: [], running: null }),
    } as unknown as PlaytestStoreHost["api"],
    notify: () => undefined,
    every: 1_000_000,
  };
  return { host, at };
}

describe("AI でテストプレイの記録の写し", () => {
  it("読み直した中身が同じなら写しを替えず（長い記録を描き直さない）、変わったときだけ替える", async () => {
    const { host, at } = fakeHost();
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      await store.load();
      await store.read("a");
      flush();
      const first = store.view("a");
      expect(first?.pages).toHaveLength(3);

      // 読者応答待ち中の再フェッチで内容に変化が無ければ、既存のビュー参照をそのまま維持する
      await store.read("a");
      flush();
      expect(store.view("a")).toBe(first);

      // ページ数が増えた場合は新しいビュー参照に更新する
      at.pages = 4;
      await store.read("a");
      flush();
      expect(store.view("a")).not.toBe(first);
      expect(store.view("a")?.pages).toHaveLength(4);
    } finally {
      dispose();
    }
  });

  it("一覧から消えた記録は、同じ中身でも、もう一度読めば写しに入る", async () => {
    const { host, at } = fakeHost();
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      await store.load();
      await store.read("a");
      flush();
      expect(store.view("a")).not.toBeNull();

      // 別ウィンドウで実行記録が削除された場合はキャッシュからも除外される
      at.runs = [];
      await store.load();
      flush();
      expect(store.view("a")).toBeNull();

      // 同 ID の記録が再度現れた場合は再フェッチでキャッシュに格納される
      at.runs = ["a"];
      await store.load();
      await store.read("a");
      flush();
      expect(store.view("a")?.pages).toHaveLength(3);
    } finally {
      dispose();
    }
  });

  it("増分取得で増えたページだけを足し、既存ページの参照と ignored の参照を維持する", async () => {
    let rev = 1;
    let deltaCalls = 0;
    const base = view("a", 3);
    base.rev = rev;
    const host: PlaytestStoreHost = {
      api: {
        playtests: async (): Promise<PlaytestsState> => ({ runs: [{ ...summary("a", rev === 1 ? 3 : 5), rev }], ignored: ["r1"], running: "a" }),
        playtest: async () => structuredClone(base),
        playtestDelta: async (_id: string, since: { memoEdits?: number; rev?: number }): Promise<PlaytestRunDelta> => {
          deltaCalls++;
          if (since.rev === rev) {
            return { delta: true, id: "a", rev, ms: 100, status: "running", pending: null, pages: [], reactions: [], choices: [], turns: [], handoffs: [], retries: [] };
          }
          if (rev === 3) {
            expect(since.memoEdits).toBe(1);
            return { delta: true, id: "a", rev, ms: 300, status: "running", pending: null, pages: [], reactions: [], choices: [], turns: [], handoffs: [], retries: [], memo: [], memoLog: [{ op: "remove", id: 1, page: 5, before: "A" }] };
          }
          return {
            delta: true,
            id: "a",
            rev,
            ms: 200,
            status: "running",
            pending: null,
            pages: [
              { n: 4, file: "start", line: 5, speaker: null, text: "p4" },
              { n: 5, file: "start", line: 6, speaker: null, text: "p5" },
            ],
            seenPages: [2],
            reactions: [],
            choices: [],
            turns: [{ from: 1, to: 5, interest: 3 }],
            handoffs: [],
            retries: [],
            memo: [{ id: 1, page: 5, text: "A" }],
            memoLog: [{ op: "add", id: 1, page: 5, text: "A" }],
          };
        },
        startPlaytest: async () => ({ started: true, id: "a" }),
        resumePlaytest: async () => ({ started: true, id: "a" }),
        cancelPlaytest: async () => ({ runs: [], ignored: [], running: null }),
        ignorePlaytestReaction: async () => ({ runs: [], ignored: [], running: null }),
        removePlaytest: async () => ({ runs: [], ignored: [], running: null }),
      } as unknown as PlaytestStoreHost["api"],
      notify: () => undefined,
      every: 1_000_000,
    };
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      await store.load();
      await store.read("a");
      flush();
      const first = store.view("a")!;
      const firstIgnored = store.ignored();
      const firstPage0 = first.pages[0];
      expect(first.pages).toHaveLength(3);

      // 変更なしの増分取得ではキャッシュ参照を差し替えない
      await store.read("a");
      flush();
      expect(deltaCalls).toBe(1);
      expect(store.view("a")).toBe(first);

      // 一覧の再読み込みで ignored の要素が変わらなければ既存の Set 参照を維持する
      await store.load();
      flush();
      expect(store.ignored()).toBe(firstIgnored);

      // 増分がある場合: 新規ページが追加され、変更のないページ 1 のオブジェクト参照は維持されつつページ 2 に seen が反映される
      rev = 2;
      await store.read("a");
      flush();
      const second = store.view("a")!;
      expect(second).not.toBe(first);
      expect(second.pages).toHaveLength(5);
      expect(second.pages[0]).toBe(firstPage0);
      expect(second.pages[1]?.seen).toBe(true);
      expect(second.turns).toHaveLength(1);
      expect(second.memo?.map((note) => note.text)).toEqual(["A"]);
      rev = 3;
      await store.read("a");
      flush();
      const third = store.view("a")!;
      expect(third.pages).toBe(second.pages);
      expect(third.memo).toEqual([]);
      expect(third.memoLog?.map((edit) => edit.op)).toEqual(["add", "remove"]);
    } finally {
      dispose();
    }
  });
});

describe("AI でテストプレイの読み直し", () => {
  it("動いているあいだの読み込みが返ってこなくても、待つ時間の上限で諦めて読み直し、終わった記録まで追いつく", async () => {
    const at = { pages: 99, rev: 1, running: "a" as string | null, status: "running" as "running" | "done", hang: true };
    const sum = (): PlaytestSummary => ({ ...summary("a", at.pages), status: at.status, rev: at.rev });
    const full = (): PlaytestRunView => ({ ...view("a", at.pages), status: at.status, rev: at.rev });
    /** AbortSignal で中断されるまで解決しないハング通信を再現するヘルパー。 */
    const stuck = (signal?: AbortSignal) => new Promise<never>((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
    const host: PlaytestStoreHost = {
      api: {
        playtests: async (): Promise<PlaytestsState> => ({ runs: [sum()], ignored: [], running: at.running }),
        playtest: async () => full(),
        playtestDelta: async (_id: string, since: { pages: number }, signal?: AbortSignal): Promise<PlaytestRunView | PlaytestRunDelta> => {
          if (at.hang) {
            at.hang = false;
            return stuck(signal);
          }
          if (at.status !== "running") return full();
          const pages = Array.from({ length: at.pages - since.pages }, (_, i) => ({ n: since.pages + i + 1, file: "start", line: since.pages + i + 2, speaker: null, text: "p" }));
          return { delta: true, id: "a", rev: at.rev, ms: 0, status: "running", pending: null, pages, reactions: [], choices: [], turns: [], handoffs: [], retries: [] };
        },
        startPlaytest: async () => ({ started: true, id: "a" }),
      } as unknown as PlaytestStoreHost["api"],
      notify: () => undefined,
      every: 5,
      wait: 30,
    };
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      await store.start({ persona: "p", personaKind: "casual", agent: "claude" });
      flush();
      expect(store.view("a")?.pages).toHaveLength(99);
      // 初回の増分フェッチがタイムアウトで中断されても、次回のポーリングで正常に再取得される
      at.pages = 300;
      at.rev = 2;
      await vi.waitFor(() => {
        flush();
        expect(store.view("a")?.pages).toHaveLength(300);
      });
      at.pages = 5960;
      at.rev = 3;
      at.status = "done";
      at.running = null;
      await vi.waitFor(() => {
        flush();
        expect(store.running()).toBeNull();
        expect(store.runs()[0]?.status).toBe("done");
        expect(store.view("a")?.pages).toHaveLength(5960);
      });
    } finally {
      dispose();
    }
  });
});

describe("AI でテストプレイの再開", () => {
  it("選択肢に戻らずに終えたとき（前の版の最後までの記録が、バッドエンドで終わっていなかった）と、再開できなかったときは知らせる", async () => {
    const { host } = fakeHost();
    const notes: string[] = [];
    host.notify = (text) => void notes.push(text);
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      expect(await store.resume("a")).toEqual({ started: true, id: "a" });
      expect(notes).toEqual([]);

      host.api.resumePlaytest = async () => ({ started: true, id: "a", ended: true });
      expect(await store.resume("a")).toEqual({ started: true, id: "a" });
      expect(notes).toEqual(["バッドエンドで終わっていないため、選択肢に戻らずに終えました"]);

      host.api.resumePlaytest = async () => {
        throw new Error("start.lim 3 行のページから、記録と合いません");
      };
      expect(await store.resume("a")).toEqual({
        started: false,
        reason: "failed",
        error: "テストプレイを再開できませんでした（start.lim 3 行のページから、記録と合いません）",
      });
      expect(notes.at(-1)).toBe("テストプレイを再開できませんでした（start.lim 3 行のページから、記録と合いません）");
    } finally {
      dispose();
    }
  });

  it("一時停止と再開で状態とビューが更新される", async () => {
    let status: "running" | "paused" = "running";
    const summary = () => ({ id: "a", at: "2026-12-10T00:00:00Z", start: "start", entry: true, persona: "p", personaKind: "casual" as const, agent: { id: "claude", name: "Claude" }, status, ms: 100, pages: 3, findings: 0, rev: status === "paused" ? 2 : 3, last: null });
    const full = () => ({ ...summary(), pages: [], reactions: [], choices: [], turns: [], final: null, hashes: {}, changed: false, stale: [], moved: {}, finalMoved: {} });
    const host: PlaytestStoreHost = {
      api: {
        playtests: async () => ({ runs: [summary()], ignored: [], running: "a" }),
        playtest: async () => full(),
        pausePlaytest: async () => {
          status = "paused";
          return { runs: [summary()], ignored: [], running: "a" };
        },
        unpausePlaytest: async () => {
          status = "running";
          return { runs: [summary()], ignored: [], running: "a" };
        },
        cancelPlaytest: async () => ({ runs: [{ ...summary(), status: "cancelled" as const }], ignored: [], running: null }),
      } as unknown as PlaytestStoreHost["api"],
      notify: () => undefined,
      every: 60_000,
    };
    const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
    try {
      await store.load();
      await store.read("a");
      flush();
      expect(store.runs()[0]?.status).toBe("running");
      expect(store.view("a")?.status).toBe("running");
      await store.pause("a");
      flush();
      expect(store.runs()[0]?.status).toBe("paused");
      expect(store.view("a")?.status).toBe("paused");
      await store.unpause("a");
      flush();
      expect(store.runs()[0]?.status).toBe("running");
      expect(store.view("a")?.status).toBe("running");
    } finally {
      dispose();
    }
  });
});

it("テストプレイ履歴の保護警告は同じ状態のまま何度も表示しない", async () => {
  const { host } = fakeHost();
  const notify = vi.fn();
  host.notify = notify;
  let warning = true;
  host.api.playtests = async () => ({ runs: [], ignored: [], running: null, ...(warning ? { storageWarning: "unreadable" as const } : {}) });
  const { store, dispose } = createRoot((dispose) => ({ store: createPlaytestStore(host), dispose }));
  try {
    await store.load();
    await store.load();
    expect(notify).toHaveBeenCalledTimes(1);
    warning = false;
    await store.load();
    warning = true;
    await store.load();
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
  }
});
