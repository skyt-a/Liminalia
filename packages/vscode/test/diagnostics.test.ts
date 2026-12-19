import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Diagnostic } from "@liminalia/lang";
import { describe, expect, it } from "vitest";
import { toLspDiagnostic } from "../src/features.ts";
import { LimProject } from "../src/model.ts";
import { baseRegistry, findProjectRoot, insideWorkspace, loadCommands, readProjectInfo } from "../src/project.ts";
import { fixture, FIXTURE } from "./helpers.ts";

const REPO = join(FIXTURE, "..", "..", "..", "..");
const brief = (list: readonly Diagnostic[]) => list.map((d) => `${d.file}:${d.line} ${d.severity} ${d.code}`).sort();

describe("検査", () => {
  it("lim check と同じ指摘を出す", { timeout: 60_000 }, async () => {
    const { project } = await fixture({ "scenario/start.lim": "# start\n@jump nowhere\n@bg room_night.jpg time=300\n@chara ユイカ angry\n@glint time=1s\n" });
    // 未保存オーバーレイなし（ディスク上のファイル内容）で lim check CLI の出力と一致するか検証する
    const disk = await fixture();
    const cli = JSON.parse(execFileSync(process.execPath, [join(REPO, "packages/cli/bin/lim.mjs"), "check", FIXTURE, "--json"], { cwd: REPO, encoding: "utf8" })) as { diagnostics: Diagnostic[] };
    expect(brief(disk.project.diagnostics())).toEqual(brief(cli.diagnostics));
    // 未使用話者（info）も lim check と同様に cast.json の該当 speakers 行に報告される
    // 背景を設定した start からジャンプしてくる chapter2 の先頭に背景指定がない場合の通知（info）
    expect(brief(cli.diagnostics)).toEqual(["cast.json:2 info unused-speaker", "chapter2:1 info scene-start-no-bg", "lang/en.json:1 warning missing-translation"]);
    // 未保存バッファ上のエラー検証（プラグインの @glint は既知コマンドとして認識され、@jump 直後の未到達コマンド行は info になる）
    expect(brief(project.diagnostics().filter((d) => d.file === "start"))).toEqual([
      "start:2 error unknown-file",
      "start:3 error bad-value",
      "start:3 info unreachable-line",
      "start:4 error unknown-variant",
    ]);
  });

  it("保存前の別のファイルの中身も見る", async () => {
    const { project } = await fixture({ "scenario/chapter2.lim": "# east\n@call common#interlude\n" });
    expect(brief(project.diagnostics().filter((d) => d.file === "start"))).toEqual(["start:15 error unknown-label"]);
  });

  it("@use し忘れた部品は、どこにあるかを示す", async () => {
    const { project } = await fixture({ "scenario/chapter2.lim": "# south\n@title-card text=終わり\n" });
    const d = project.diagnostics().find((x) => x.file === "chapter2");
    expect(d?.code).toBe("unknown-command");
    expect(d?.hint).toBe("ファイルの先頭に @use common を書きます");
  });

  it("プラグインを読めなければ、知らない命令は警告にする", () => {
    const project = new LimProject({ registry: baseRegistry(), speakers: [], cast: {}, files: new Map([["a", { uri: "file:///a.lim", text: "@glint\n" }]]), pluginFailures: ["demo: 読めません"] });
    const [d] = project.diagnostics();
    expect(d?.severity).toBe("warning");
    expect(d?.message).toContain("読み込めなかったプラグイン");
  });

  it("LSP の診断の範囲（桁があればその語、無ければ行）", () => {
    const lines = ["@bg room_night.jpg time=300", "  @jump nowhere  "];
    const withColumn = toLspDiagnostic({ severity: "error", code: "bad-value", message: "fade: 時間には単位が必要です", hint: "300ms", file: "a", line: 1, column: 20 }, lines);
    expect(withColumn.range).toEqual({ start: { line: 0, character: 19 }, end: { line: 0, character: 27 } });
    expect(withColumn.message).toBe("fade: 時間には単位が必要です\n→ 300ms");
    expect(withColumn.severity).toBe(1);
    const whole = toLspDiagnostic({ severity: "warning", code: "x", message: "m", file: "a", line: 2 }, lines);
    expect(whole.range).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 15 } });
  });

  it("英語の VS Code では、文とヒントを英語にする（lim check --lang en と同じ）", async () => {
    const { project } = await fixture({ "scenario/start.lim": "# start\n@jump nowhere\n@bg room_night.jpg time=300\n" });
    const start = project.diagnostics().filter((d) => d.file === "start");
    const lines = project.lines("start");
    const en = start.map((d) => toLspDiagnostic(d, lines, "en").message);
    const ja = start.map((d) => toLspDiagnostic(d, lines).message);
    // 存在しないファイル参照、単位なしの時間指定、@jump 後の未到達行の3件
    expect(en).toHaveLength(3);
    for (const m of en) expect(String(m)).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
    expect(ja.some((m) => /[ぁ-んァ-ヶ一-龠]/.test(String(m)))).toBe(true);
    // 診断対象範囲（range）と診断コード（code）は表示言語に依存しない
    expect(start.map((d) => toLspDiagnostic(d, lines, "en").range)).toEqual(start.map((d) => toLspDiagnostic(d, lines).range));
    // 翻訳ファイル未作成（missing-translation）のメッセージも英語化される
    const missing = (await fixture()).project.diagnostics().find((d) => d.code === "missing-translation")!;
    expect(toLspDiagnostic(missing, [""], "en").message).toBe("There's no translation file for en (the original text is shown in that language)\n→ Create it with lim i18n en");
  });

  it("プラグインを読めなかったときの添え書きも英語にする", () => {
    const project = new LimProject({ registry: baseRegistry(), speakers: [], cast: {}, files: new Map([["a", { uri: "file:///a.lim", text: "@glint\n" }]]), pluginFailures: ["demo: 読めません"] });
    const [d] = project.diagnostics();
    expect(toLspDiagnostic(d!, ["@glint"], "en").message).toMatch(/^[^ぁ-んァ-ヶ一-龠]*\(it may be a command of a plugin that couldn't be loaded\)/);
  });
});

describe("プロジェクトの読み込み", () => {
  it("上のフォルダの liminalia.json を探す", () => {
    expect(findProjectRoot(join(FIXTURE, "scenario", "start.lim"))).toBe(FIXTURE);
  });

  it("信頼していないフォルダではプラグインを動かさない", async () => {
    const loaded = await loadCommands(readProjectInfo(FIXTURE), { trusted: false, workspaceFolders: [FIXTURE], node: process.execPath });
    expect(loaded.registry.has("glint")).toBe(false);
    expect(loaded.registry.has("bg")).toBe(true);
    expect(loaded.failures).toHaveLength(1);
  });

  // 言語サーバー本番と同様に別プロセスの Node.js でプロジェクトプラグインを検証する
  it("ワークスペースを信頼していても、ワークスペースのフォルダの外のプロジェクトではプラグインを動かさない", { timeout: 30_000 }, async () => {
    const info = readProjectInfo(FIXTURE);
    const outside = await loadCommands(info, { trusted: true, workspaceFolders: [join(FIXTURE, "scenario"), join(FIXTURE, "..", "no-such-folder")], node: process.execPath });
    expect(outside.registry.has("glint")).toBe(false);
    expect(outside.registry.has("bg")).toBe(true);
    expect(outside.failures).toEqual([expect.stringContaining("ワークスペースのフォルダの外にあるため、プラグインを読み込みません")]);
    // フォルダを開いていないウィンドウ（workspaceFolders が空）の場合
    expect((await loadCommands(info, { trusted: true, workspaceFolders: [], node: process.execPath })).registry.has("glint")).toBe(false);
    // ワークスペースフォルダ自身またはそのサブディレクトリ配下のプロジェクトであればプラグインを読み込む
    expect((await loadCommands(info, { trusted: true, workspaceFolders: [FIXTURE], node: process.execPath })).registry.has("glint")).toBe(true);
    expect((await loadCommands(info, { trusted: true, workspaceFolders: [join(FIXTURE, "..")], node: process.execPath })).registry.has("glint")).toBe(true);
  });

  it("ワークスペースの中か（シンボリックリンクは実体で比べる）", () => {
    const tmp = mkdtempSync(join(tmpdir(), "liminalia-ws-"));
    try {
      const ws = join(tmp, "ws");
      const other = join(tmp, "other");
      mkdirSync(join(ws, "game"), { recursive: true });
      mkdirSync(other);
      symlinkSync(other, join(ws, "link"), "dir");
      expect(insideWorkspace(join(ws, "game"), [ws])).toBe(true);
      expect(insideWorkspace(ws, [ws])).toBe(true);
      expect(insideWorkspace(other, [ws])).toBe(false);
      expect(insideWorkspace(join(ws, "link"), [ws])).toBe(false);
      expect(insideWorkspace(`${ws}-sibling`, [ws])).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("このプロセスで読めないプラグインは別の Node.js で読む", { timeout: 60_000 }, async () => {
    const info = readProjectInfo(FIXTURE);
    const loaded = await loadCommands(info, { trusted: true, workspaceFolders: [FIXTURE], node: process.execPath, inProcess: false });
    expect(loaded.failures).toEqual([]);
    expect(loaded.registry.get("glint")?.params.time?.default).toBe("200ms");
    const missing = await loadCommands(info, { trusted: true, workspaceFolders: [FIXTURE], node: join(FIXTURE, "no-such-node"), inProcess: false });
    expect(missing.registry.has("glint")).toBe(false);
    expect(missing.failures[0]).toContain("プラグインを読み込めません");
  });
});
