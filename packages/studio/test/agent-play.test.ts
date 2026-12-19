import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition, TaskRecord } from "@liminalia/agents";
import { loadProject } from "@liminalia/project";
import { combinePlugins } from "@liminalia/plugin-host";
import { HeadlessHost, Runtime, type SaveData } from "@liminalia/runtime";
import std from "@liminalia/std/commands";
import { firstChangedLine, mapLine, pickPlayStartLine, prepareAgentPlay, resolveDraftPlayTarget } from "../src/server/agent-play.ts";
import { agentsApi, type AgentsApi } from "../src/server/agents.ts";
import { PlayFromStore } from "../src/server/play-from.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * AI 提案の「ここからテストプレイ」（POST /agents/play）単体テスト。
 * 遠い直前ラベルまで戻さず、選択箇所または数行手前の区切りの良い位置から作業コピーのシナリオで開始する一時セーブが構築されることを検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures/fake-acp.mjs");
const DEF: AgentDefinition = { id: "local:alpha", name: "Alpha", protocol: "acp", command: process.execPath, args: [FAKE], source: "local" };

describe("開始行の選び方（pickPlayStartLine）", () => {
  const speakers = ["アカリ", "ソウ"];

  it("数行前の空行・コメントを区切りにして、その直後の演出命令から始める", () => {
    const lines = [
      "# scene",
      "アカリ「前の段落」",
      "",
      "@chara アカリ smile",
      "アカリ「一つ目」",
      "ソウ「二つ目」",
      "アカリ「編集した行」",
    ];
    expect(pickPlayStartLine(lines, speakers, 7)).toBe(4);
  });

  it("選んだ行の直前が空行なら、選んだ行そのものから始める", () => {
    const lines = [
      "# scene",
      "アカリ「前の段落」",
      "",
      "ソウ「編集した行」",
    ];
    expect(pickPlayStartLine(lines, speakers, 4)).toBe(4);
  });

  it("選んだ行の直前に演出命令があり、その前が空行なら演出命令から始める", () => {
    const lines = [
      "# scene",
      "アカリ「前の段落」",
      "",
      "@chara ソウ serious",
      "@se rustle",
      "ソウ「編集した行」",
    ];
    expect(pickPlayStartLine(lines, speakers, 6)).toBe(4);
  });

  it("区切りが無い長い連なりでは 2 ページ前（直前の演出命令を含む）から始める", () => {
    const lines = [
      "# scene",
      "アカリ「1」",
      "ソウ「2」",
      "@chara アカリ smile",
      "アカリ「3」",
      "ソウ「4」",
      "アカリ「5」",
    ];
    expect(pickPlayStartLine(lines, speakers, 7)).toBe(4);
  });

  it("@bg や @scene-change が数行前にあれば、その転換命令から始める", () => {
    const lines = [
      "# scene",
      "アカリ「前」",
      "@bg hill_night.webp",
      "アカリ「夜になった」",
      "ソウ「編集した行」",
    ];
    expect(pickPlayStartLine(lines, speakers, 5)).toBe(3);
  });

  it("ラベルや @if・@else・@end・@choice などの流れの境界を越えてさかのぼらない", () => {
    const lines = [
      "# scene",
      "アカリ「分岐の前」",
      "@if flag",
      "@chara アカリ smile",
      "アカリ「分岐の中」",
      "@else",
      "ソウ「別の枝」",
      "@end",
      "アカリ「合流後」",
    ];
    expect(pickPlayStartLine(lines, speakers, 5)).toBe(4);
    expect(pickPlayStartLine(lines, speakers, 7)).toBe(7);
    expect(pickPlayStartLine(lines, speakers, 9)).toBe(9);
  });

  it("選択肢の中の行は @choice の直前の問いかけまで戻る", () => {
    const lines = [
      "# scene",
      "アカリ「前の話」",
      "",
      "アカリ「どうする？」",
      "@choice",
      "  行く -> #go",
      "  残る -> #stay",
      "@end",
    ];
    expect(pickPlayStartLine(lines, speakers, 6)).toBe(4);
  });

  it("@define の中は始められない（null）、ラベルの行はその行のまま", () => {
    const lines = ["@define greet()", "アカリ「やあ」", "@end", "# top", "アカリ「本編」"];
    expect(pickPlayStartLine(lines, speakers, 2)).toBeNull();
    expect(pickPlayStartLine(lines, speakers, 4)).toBe(4);
  });
});

describe("行の対応付けと対象の解決（mapLine / firstChangedLine / resolveDraftPlayTarget）", () => {
  it("上に行が足された・消されたときも、元の選択行に対応する案の行へ移す", () => {
    const before = ["a", "b", "c", "d", "e"].join("\n");
    const inserted = ["a", "x1", "x2", "b", "c", "d2", "e"].join("\n");
    expect(mapLine(before, inserted, 4)).toBe(6);
    const deleted = ["a", "d2", "e"].join("\n");
    expect(mapLine(before, deleted, 4)).toBe(2);
  });

  it("シーン指定で行番号が無いときは、そのシーン内で最初に変わった行を拾う", () => {
    const before = ["# one", "古い1", "", "# two", "そのまま", "古い2"].join("\n");
    const after = ["# one", "新しい1", "", "# two", "そのまま", "新しい2"].join("\n");
    expect(firstChangedLine(before, after, { from: 4, to: 6 })).toBe(6);
    const resolved = resolveDraftPlayTarget({
      target: { file: "start", label: "two" },
      changes: [{ path: "scenario/start.lim", kind: "modified", text: true, added: 2, removed: 2 }],
      scenario: "scenario",
      speakers: [],
      base: () => before,
      draft: () => after,
    });
    expect(resolved).toEqual({ file: "start", line: 6 });
  });
});

describe("案の作業コピーでテストプレイの準備（prepareAgentPlay）", () => {
  let base: string;
  let dir: string;
  let ws: StudioWorkspace;
  let agents: AgentsApi;
  let playFrom: PlayFromStore;
  const saved = process.env.LIMINALIA_AGENT_STORE;
  const { implementations } = combinePlugins([std]);

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), "liminalia-agent-play-"));
    dir = join(base, "game");
    cpSync(TEMPLATE, dir, { recursive: true });
    process.env.LIMINALIA_AGENT_STORE = join(base, "store");
    const project = loadProject(dir);
    ws = await StudioWorkspace.open(project);
    agents = agentsApi(project, async () => ws, () => undefined);
    await agents.ready();
    playFrom = new PlayFromStore();
  });

  afterEach(async () => {
    await agents.close();
    if (saved === undefined) delete process.env.LIMINALIA_AGENT_STORE;
    else process.env.LIMINALIA_AGENT_STORE = saved;
    rmSync(base, { recursive: true, force: true });
  });

  async function startTask(target?: TaskRecord["target"]): Promise<TaskRecord> {
    const m = agents.manager();
    const [t] = m.start({ prompt: "足す: 作業用の仮変更。", agents: [DEF], ...(target ? { target } : {}) });
    const end = Date.now() + 30_000;
    for (;;) {
      const now = m.get(t!.id)!;
      if (now.status === "ready" || now.status === "failed") return now;
      if (Date.now() > end) throw new Error(`待ちきれません: ${now.status}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function runSave(workcopyPath: string, save: SaveData, maxPages = 5) {
    const host = new HeadlessHost({
      loadSource: async (file) => readFileSync(join(workcopyPath, "scenario", `${file}.lim`), "utf8"),
      maxPages,
      whenChoicesRunOut: "stop",
    });
    const runtime = new Runtime(host, { speakers: ws.castFile.speakers, commands: implementations });
    host.onLimit = () => runtime.stop();
    await runtime.load(JSON.parse(JSON.stringify(save)) as SaveData);
    return { trace: host.trace, state: runtime.state };
  }

  it("選択した行があるとき、直前のラベルではなく選択箇所付近の区切りから、前のシーンの状態を引き継いで案の台本を再生する", async () => {
    const original = readFileSync(join(dir, "scenario", "start.lim"), "utf8").split("\n");
    // `# midnight`（97 行目）から十分離れた 113 行目のソウの台詞を対象に指定する
    const targetLine = 113;
    expect(original[targetLine - 1]).toContain("ソウ");

    const t = await startTask({ file: "start", line: targetLine, to: targetLine, label: "midnight" });
    const workStart = join(t.workcopy!.path, "scenario", "start.lim");
    const edited = [...original];
    edited[targetLine - 1] = "ソウ「案で書き換えた台詞です」";
    writeFileSync(workStart, edited.join("\n"));

    const res = await prepareAgentPlay(agents, ws, playFrom, { id: t.id });
    expect(res.file).toBe("start");
    expect(res.start).toBe("start#midnight");
    expect(res.from).not.toBeNull();
    // 直前ラベル（97 行目）まで戻らず、113 行目直近の区切り位置（110 行目付近）から開始されることを確認
    expect(res.line).toBeGreaterThan(97);
    expect(res.line).toBeLessThanOrEqual(targetLine);

    const entry = playFrom.get(res.from);
    expect(entry).not.toBeNull();
    // 先行シーンで設定された背景と BGM のステージ状態がセーブデータに正しく引き継がれていることを確認
    expect(entry!.save.stage.background).toBe("hill_night.webp");
    expect(entry!.save.stage.bgm).toMatchObject({ file: "quiet_night.wav" });

    // 生成されたセーブデータから再生して数ページ以内に提案で書き換えた台詞へ到達することを確認
    const { trace } = await runSave(t.workcopy!.path, entry!.save, 5);
    const texts = trace.filter((x) => x.type === "page").map((x) => (x as { text: string }).text);
    expect(texts.some((s) => s.includes("案で書き換えた台詞です"))).toBe(true);
  });

  it("案が選択行より上に行を足していても、ずれた先の行に合わせて開始位置を決める", async () => {
    const original = readFileSync(join(dir, "scenario", "start.lim"), "utf8").split("\n");
    const targetLine = 113;
    const t = await startTask({ file: "start", line: targetLine, to: targetLine, label: "midnight" });
    const workStart = join(t.workcopy!.path, "scenario", "start.lim");
    const edited = [...original];
    // 前方（100 行目付近）への行挿入で行番号がずれた提案（113 行目 → 116 行目）でも変更行へ追従することを確認
    edited[targetLine - 1] = "ソウ「ずれた先の書き換え台詞」";
    edited.splice(100, 0, "アカリ「追加1」", "アカリ「追加2」", "アカリ「追加3」");
    writeFileSync(workStart, edited.join("\n"));

    const res = await prepareAgentPlay(agents, ws, playFrom, { id: t.id });
    expect(res.from).not.toBeNull();
    expect(res.line).toBeGreaterThan(100);
    expect(res.line).toBeLessThanOrEqual(targetLine + 3);

    const { trace } = await runSave(t.workcopy!.path, playFrom.get(res.from)!.save, 5);
    const texts = trace.filter((x) => x.type === "page").map((x) => (x as { text: string }).text);
    expect(texts.some((s) => s.includes("ずれた先の書き換え台詞"))).toBe(true);
  });

  it("既定のルートでは通らない枝（@else の中など）の行でも、到達する道筋を探してセーブを作る", async () => {
    const original = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    const lines = original.split("\n");
    // `# watch` ルート通過時のみ到達する `# ending` 内の `@else` 分岐行（150 行目）を対象に指定する
    const targetLine = lines.findIndex((l) => l.includes("この扉は、閉めないでおくよ")) + 1;
    expect(targetLine).toBeGreaterThan(0);
    const t = await startTask({ file: "start", line: targetLine, to: targetLine, label: "ending" });
    const workStart = join(t.workcopy!.path, "scenario", "start.lim");
    const edited = [...lines];
    edited[targetLine - 1] = "ソウ「黙っていた側の書き換え」";
    writeFileSync(workStart, edited.join("\n"));

    const res = await prepareAgentPlay(agents, ws, playFrom, { id: t.id });
    expect(res.from).not.toBeNull();
    expect(res.start).toBe("start#ending");
    // `@else` の分岐境界を越えて `@elif` 側へ誤って遡らないことを確認
    expect(res.line).toBeGreaterThanOrEqual(targetLine - 1);
    expect(res.line).toBeLessThanOrEqual(targetLine);
    const { trace } = await runSave(t.workcopy!.path, playFrom.get(res.from)!.save, 5);
    const texts = trace.filter((x) => x.type === "page").map((x) => (x as { text: string }).text);
    expect(texts.some((s) => s.includes("黙っていた側の書き換え"))).toBe(true);
  });

  it("不正な id・無い依頼・破棄した作業コピーは 400 / 404 で断る", async () => {
    const t = await startTask({ file: "start", line: 113, label: "midnight" });
    await expect(prepareAgentPlay(agents, ws, playFrom, { id: "../bad" })).rejects.toMatchObject({ status: 400 });
    await expect(prepareAgentPlay(agents, ws, playFrom, { id: "missing" })).rejects.toMatchObject({ status: 404 });
    await expect(prepareAgentPlay(agents, ws, playFrom, { id: t.id, line: 0 })).rejects.toMatchObject({ status: 400 });
    await agents.manager().discard(t.id);
    await expect(prepareAgentPlay(agents, ws, playFrom, { id: t.id })).rejects.toMatchObject({ status: 404 });
  });
});
