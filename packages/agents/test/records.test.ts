import { existsSync, realpathSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { primaryTarget, targetsOf } from "@liminalia/editor/agent-targets";
import { folderWriter, isConsult, TaskManager, threadOf, type AgentDefinition, type ConsultInfo, type TaskRecord, type TaskStatus } from "../src/index.ts";

/**
 * タスクレコードの後方・前方互換テスト（docs/design/ai-mode.md 第 15 章「相談を TaskRecord に載せたときの、記録の互換」）。
 * fixtures/records には、相談機能追加前（第 1 段、fa471375）の TaskManager がモックエージェントで出力した実レコード
 * （承認待ち、実行中、確認待ち、反映済み、破棄、失敗、匿名比較グループ。パスは <work> 等に置換済み）を格納している。
 * 互換要件:
 * - 旧バージョンのレコードを現行バージョンでそのまま読み込めること
 * - 現行バージョンの相談レコードを旧バージョンの読み込みロジックで読んでも破綻せず、回答テキストを取得できること
 * - フィールドは追加のみとし、必須フィールドやステータスの種別は増やさないこと
 */
const RECORDS = resolve(import.meta.dirname, "fixtures/records");
const IN_FLIGHT: TaskStatus[] = ["running", "waiting", "preparing", "checking"];

let work: string;
let store: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-records-"));
  store = join(work, "store");
  mkdirSync(join(store, "tasks"), { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const gate = async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] });

function manager() {
  const seen: TaskRecord[] = [];
  const removed: string[] = [];
  const m = new TaskManager({ root: join(work, "game"), title: "星を待つ丘", store, env: process.env, gate, writer: folderWriter(join(work, "game")), changed: (t) => seen.push(structuredClone(t)), removed: (t) => removed.push(t.id) });
  return { m, seen, removed };
}

const fixture = (name: string): TaskRecord => {
  const record = JSON.parse(readFileSync(join(RECORDS, `${name}.json`), "utf8")) as TaskRecord;
  if (record.workcopy?.path.startsWith("<work>/")) record.workcopy.path = join(realpathSync.native(work), record.workcopy.path.slice("<work>/".length));
  return record;
};
const fixtureNames = () => readdirSync(RECORDS).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
const place = (name: string) => {
  const record = fixture(name);
  writeFileSync(join(store, "tasks", `${record.id}.json`), JSON.stringify(record));
};

/** 相談機能追加前（fa471375）のストレージ読み込み処理（旧 tasks.ts のコンストラクタ相当）。現行の相談レコードを旧バージョンで読んだ場合の挙動を検証する。 */
function legacyLoad(): TaskRecord[] {
  const out: TaskRecord[] = [];
  for (const f of readdirSync(join(store, "tasks"))) {
    if (!f.endsWith(".json")) continue;
    try {
      const t = JSON.parse(readFileSync(join(store, "tasks", f), "utf8")) as TaskRecord;
      if (t.status === "running" || t.status === "waiting" || t.status === "preparing" || t.status === "checking") {
        t.status = t.changes.length > 0 || t.workcopy ? "ready" : "failed";
        if (t.status === "failed") t.error ??= "制作画面を閉じたので止まりました";
      }
      out.push(t);
    } catch {
      // 破損したレコードファイルは無視する
    }
  }
  return out;
}

/** 旧バージョンの UI（agents-view.tsx）が参照する必須フィールドと型がすべて揃っているか検証する。 */
function legacyShaped(t: TaskRecord): boolean {
  const statuses: TaskStatus[] = ["preparing", "running", "waiting", "checking", "ready", "failed", "cancelled", "adopted", "discarded"];
  return (
    [t.id, t.prompt, t.group, t.created, t.updated].every((v) => typeof v === "string") &&
    typeof t.agent?.id === "string" &&
    typeof t.agent.name === "string" &&
    ["acp", "codex", "claude", "cli"].includes(t.agent.protocol) &&
    statuses.includes(t.status) &&
    Array.isArray(t.events) &&
    Array.isArray(t.changes) &&
    "workcopy" in t &&
    "gate" in t &&
    "capabilities" in t
  );
}

/** 旧バージョンの UI が回答として表示する末尾のメッセージを取得する。 */
function lastMessage(t: TaskRecord): string {
  for (let i = t.events.length - 1; i >= 0; i--) {
    const e = t.events[i]!;
    if (e.type === "message" && e.text.trim()) return e.text.trim();
  }
  return "";
}

const def: AgentDefinition = { id: "local:consulter", name: "Consulter", protocol: "acp", command: "/nonexistent/consulter", args: [], source: "local" };
const SOURCE = { file: "start", from: 3, to: 4, expect: "窓の外では雨が上がりかけていた。\nアカリ「……もうすぐだね」" };
const info = (): ConsultInfo => ({ mode: "action", action: "continue", source: SOURCE });
const chat = (message: string): ConsultInfo => ({ mode: "chat", message, source: SOURCE });

/** 指定テキストを応答して完了するモック相談ランナーを返す。 */
function answering(m: TaskManager, text: string) {
  return async (t: TaskRecord) => {
    t.status = "running";
    m.touch(t);
    m.push(t, { type: "message", text: "考え中" });
    t.events = t.events.filter((e) => e.type !== "message");
    m.push(t, { type: "message", text, id: "result", done: true });
    t.consult!.result = { kind: "text", text, lim: "", issues: [], warnings: [], review: null };
    t.status = "ready";
    m.touch(t);
  };
}

describe("前の版の記録", () => {
  it("そのまま読める（相談の項目を持たないので、依頼として扱う）", () => {
    // 承認待ち・実行中・確認待ち・反映済みのフィクスチャは同一タスクIDの状態遷移なので、1件ずつディレクトリを空にして読み込む
    for (const name of fixtureNames()) {
      for (const f of readdirSync(join(store, "tasks"))) rmSync(join(store, "tasks", f));
      place(name);
      const before = fixture(name);
      const { m } = manager();
      expect(m.list().map((x) => x.id), name).toEqual([before.id]);
      const t = m.get(before.id)!;
      expect(t.stage, name).toBeUndefined();
      expect(t.consult, name).toBeUndefined();
      expect(isConsult(t), name).toBe(false);
      // thread ID を持たない旧レコードは group ID にフォールバックする
      expect(threadOf(t), name).toBe(before.group);
      // 実行途中で終了していたレコードは旧バージョンと同様に停止扱い（ready または failed）とし、それ以外はそのまま復元される
      if (IN_FLIGHT.includes(before.status)) expect(t.status, name).toBe(before.workcopy || before.changes.length > 0 ? "ready" : "failed");
      else expect(t, name).toEqual(before);
    }
  });

  it("目隠しの組は、組と並びの項目が残る", () => {
    place("blind-0");
    place("blind-1");
    const { m } = manager();
    const [a, b] = [m.get(fixture("blind-0").id)!, m.get(fixture("blind-1").id)!];
    expect(a.group).toBe(b.group);
    expect([a.blind, b.blind]).toEqual([true, true]);
    expect(new Set([a.slot, b.slot])).toEqual(new Set([0, 1]));
  });

  it("書き直しても（保存し直しても）、新しい項目を足さず、前の項目はそのまま残る", () => {
    place("ready");
    const { m } = manager();
    const t = m.get(fixture("ready").id)!;
    m.touch(t);
    const saved = JSON.parse(readFileSync(join(store, "tasks", `${t.id}.json`), "utf8")) as Record<string, unknown>;
    const before = fixture("ready") as unknown as Record<string, unknown>;
    expect(Object.keys(saved).sort()).toEqual(Object.keys(before).sort());
    expect({ ...saved, updated: null }).toEqual({ ...before, updated: null });
  });

  it("作業コピーの無い記録（破棄したもの）を消せる", async () => {
    place("discarded");
    const { m, removed } = manager();
    const id = fixture("discarded").id;
    await m.remove(id);
    expect(m.get(id)).toBeNull();
    expect(existsSync(join(store, "tasks", `${id}.json`))).toBe(false);
    expect(removed).toEqual([id]);
  });
});

describe("対象の並び（TaskRecord.targets）", () => {
  const TARGETS = [
    { kind: "lines" as const, file: "start", line: 3, to: 4, text: "窓の外では雨が上がりかけていた。" },
    { kind: "scene" as const, file: "start", label: "night" },
    { kind: "character" as const, id: "akari", name: "アカリ" },
    { kind: "asset" as const, path: "backgrounds/hill_night.webp" },
    { kind: "comment" as const, id: "c-1", file: "start", line: 9 },
  ];

  it("前の版の記録は対象の並びを持たず、target を一つの対象として読める", () => {
    for (const name of fixtureNames()) {
      const t = fixture(name);
      expect(t.targets, name).toBeUndefined();
      expect(targetsOf(t).length, name).toBe(t.target ? 1 : 0);
    }
    expect(targetsOf({ target: { file: "start", line: 3, to: 4 } })).toEqual([{ kind: "lines", file: "start", line: 3, to: 4 }]);
    expect(targetsOf({ target: { file: "start", label: "night" } })).toEqual([{ kind: "scene", file: "start", label: "night" }]);
    expect(targetsOf({})).toEqual([]);
  });

  it("対象の並びを持つ記録は、保存して読み直しても同じで、前の版の読み方でも読める（target に、はじめの行の範囲が入っている）", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "口調をそろえて", agents: [def], target: primaryTarget(TARGETS)!, targets: TARGETS, consult: { info: chat("口調をそろえて"), run: answering(m, "そろえる所を挙げます。") } });
    await new Promise((r) => setTimeout(r, 20));
    expect(m.get(t!.id)!.targets).toEqual(TARGETS);
    // 新しい TaskManager インスタンスでストレージから再読み込みする
    const again = manager().m.get(t!.id)!;
    expect(again.targets).toEqual(TARGETS);
    expect(again.target).toEqual({ file: "start", line: 3, to: 4, text: "窓の外では雨が上がりかけていた。" });
    // targets を認識しない旧バージョンの読み込み処理でもレコード構造は有効で、先頭の対象を target から参照できる
    const old = legacyLoad().find((x) => x.id === t!.id)!;
    expect(legacyShaped(old)).toBe(true);
    expect(old.target).toMatchObject({ file: "start", line: 3, to: 4 });
  });

  it("形の合わない対象は外して読む（一つも残らなければ、対象の並びを持たない。記録は読める）", () => {
    place("ready");
    const id = fixture("ready").id;
    const file = join(store, "tasks", `${id}.json`);
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...raw, targets: [{ kind: "lines", file: "../etc/passwd", line: 1 }, { kind: "asset", path: "/abs/x.png" }, { kind: "unknown" }, "x", { kind: "character", id: "akari" }, { kind: "character", id: "akari" }] }));
    expect(manager().m.get(id)!.targets).toEqual([{ kind: "character", id: "akari" }]);
    writeFileSync(file, JSON.stringify({ ...raw, targets: { kind: "lines" } }));
    const t = manager().m.get(id)!;
    expect(t.targets).toBeUndefined();
    expect(t.status).toBe("ready");
  });
});

describe("相談の記録", () => {
  it("作業コピーを作らず、頼んだ内容と結果を記録に保存し、読み直しても同じ", async () => {
    const { m, seen } = manager();
    // 回答生成の開始を保留し、依頼直後のレコード状態を検証する
    let start!: () => void;
    const held = new Promise<void>((r) => (start = r));
    const answer = answering(m, "雨は上がりかけていた。");
    const [t] = m.start({ prompt: "続きを提案", agents: [def], target: { file: "start", line: 3, to: 4 }, consult: { info: info(), run: async (rec) => (await held, answer(rec)) } });
    expect(t!.stage).toBe("consult");
    expect(t!.workcopy).toBeNull();
    expect(t!.changes).toEqual([]);
    expect(t!.gate).toBeNull();
    expect(t!.status).toBe("preparing");
    // 初回の相談では group ID がそのまま thread ID になり、開始時点でレコードがディスクに保存される
    expect(t!.thread).toBe(t!.group);
    expect(JSON.parse(readFileSync(join(store, "tasks", `${t!.id}.json`), "utf8"))).toMatchObject({ stage: "consult", status: "preparing" });
    start();
    await until(() => m.get(t!.id)!.status === "ready");
    // UI 側のコールバックには開始時および進捗更新のたびに通知される
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.map((x) => x.status)).toContain("running");
    expect(existsSync(join(store, "work"))).toBe(false);
    const again = manager().m.get(t!.id)!;
    expect(isConsult(again)).toBe(true);
    expect(again.consult).toMatchObject({ mode: "action", action: "continue", source: { file: "start", from: 3, to: 4 }, result: { kind: "text", text: "雨は上がりかけていた。" } });
    expect(again.target).toEqual({ file: "start", line: 3, to: 4 });
  });

  it("続けて相談すると、新しい組が前の組と同じ依頼の id を持つ", async () => {
    const { m } = manager();
    const [first] = m.start({ prompt: "どう思う？", agents: [def], consult: { info: chat("どう思う？"), run: answering(m, "一つ目") } });
    const [second] = m.start({ prompt: "ほかには？", agents: [def], consult: { thread: threadOf(first!), info: chat("ほかには？"), run: answering(m, "二つ目") } });
    expect(second!.group).not.toBe(first!.group);
    expect(threadOf(second!)).toBe(threadOf(first!));
    // 通常タスクと相談タスクが混在しても単一のレコード一覧で管理できる
    expect(m.list().map((x) => x.id).sort()).toEqual([first!.id, second!.id].sort());
    await until(() => m.list().every((x) => x.status === "ready"));
  });

  it("前の版の読み方でも読め、答えが前の版の画面の出し方（最後の返事）で読める", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "続きを提案", agents: [def], consult: { info: info(), run: answering(m, "雨は上がりかけていた。") } });
    await until(() => m.get(t!.id)!.status === "ready");
    const legacy = legacyLoad().find((x) => x.id === t!.id)!;
    expect(legacy).toBeDefined();
    expect(legacyShaped(legacy)).toBe(true);
    expect(legacy.status).toBe("ready");
    expect(lastMessage(legacy)).toBe("雨は上がりかけていた。");
    // 実行途中で中断された相談レコードは、旧バージョンでは変更なしの失敗（failed）として扱われる
    const running = { ...legacy, status: "running" as const };
    writeFileSync(join(store, "tasks", `${t!.id}.json`), JSON.stringify(running));
    const stopped = legacyLoad().find((x) => x.id === t!.id)!;
    expect([stopped.status, stopped.error]).toEqual(["failed", "制作画面を閉じたので止まりました"]);
  });

  it("動いている途中で閉じた相談は、新しい版でも止まったものとして読む", () => {
    const { m } = manager();
    m.start({ prompt: "続きを提案", agents: [def], consult: { info: info(), run: () => new Promise<void>(() => undefined) } });
    // 完了しない相談を実行中のまま新しい TaskManager を起動する（Studio を閉じて再起動したケース）
    const again = manager().m.list()[0]!;
    expect(isConsult(again)).toBe(true);
    expect([again.status, again.error]).toEqual(["failed", "制作画面を閉じたので止まりました"]);
  });

  it("壊れた相談の記録は、画面を止めずに、依頼の記録として読む", () => {
    place("ready");
    const base = fixture("ready");
    const write = (id: string, extra: Record<string, unknown>) => writeFileSync(join(store, "tasks", `${id}.json`), JSON.stringify({ ...base, id, ...extra }));
    write("x-nothing", { stage: "consult" });
    // 行範囲（source）なしの相談は自由チャット（chat）のみ許可し、定型アクション（action）では source を必須とする
    write("x-no-source", { stage: "consult", consult: { mode: "action", action: "continue" } });
    write("x-bad-source", { stage: "consult", consult: { mode: "chat", source: { file: 3 } } });
    write("ok-no-range", { stage: "consult", consult: { mode: "chat", message: "この素材はどこで使えそう？" } });
    write("x-bad-mode", { stage: "consult", consult: { mode: "weird", source: { file: "a", from: 1, to: 1, expect: "" } } });
    write("x-bad-stage", { stage: "other", thread: 3 });
    const { m } = manager();
    // 行範囲を持たない自由チャット（アセットや UI パーツに関する相談など）は有効な相談レコードとして読み込む
    expect(isConsult(m.get("ok-no-range")!)).toBe(true);
    for (const id of ["x-nothing", "x-no-source", "x-bad-source", "x-bad-mode", "x-bad-stage"]) {
      const t = m.get(id)!;
      expect(t, id).not.toBeNull();
      expect(isConsult(t), id).toBe(false);
      expect(t.stage, id).toBeUndefined();
      expect(threadOf(t), id).toBe(base.group);
    }
  });

  it("止める口を登録でき、続けて頼む・取り込むことはできず、削除すると片付けの知らせが出る", async () => {
    const { m, removed } = manager();
    let stopped = 0;
    const [t] = m.start({
      prompt: "続きを提案",
      agents: [def],
      consult: {
        info: info(),
        // キャンセルされるまで回答チャンクを生成し続けるモック相談処理
        run: (rec) =>
          new Promise<void>((done) => {
            m.setCanceler(rec.id, () => {
              stopped++;
              done();
            });
            rec.status = "running";
            m.touch(rec);
          }),
      },
    });
    await until(() => m.get(t!.id)!.status === "running");
    await m.cancel(t!.id);
    expect(stopped).toBe(1);
    await expect(m.followUp(t!.id, "続けて")).rejects.toThrow("相談");
    expect(() => m.adopt(t!.id)).toThrow();
    await m.remove(t!.id);
    expect(m.get(t!.id)).toBeNull();
    expect(readdirSync(join(store, "tasks"))).toEqual([]);
    expect(removed).toEqual([t!.id]);
    // 破棄後はキャンセラも解除されていることを確認する
    await m.cancel(t!.id);
    expect(stopped).toBe(1);
  });

  it("答えを作る途中で投げられたら、記録は失敗になり、理由が残る", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "続きを提案", agents: [def], consult: { info: info(), run: async () => Promise.reject(new Error("接続できません")) } });
    await until(() => m.get(t!.id)!.status === "failed");
    expect(m.get(t!.id)!.error).toBe("接続できません");
    expect(isConsult(m.get(t!.id)!)).toBe(true);
  });
});

async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("待ちきれません");
    await new Promise((r) => setTimeout(r, 10));
  }
}
