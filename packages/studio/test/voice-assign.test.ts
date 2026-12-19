import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CORE_COMMANDS, parse, parseCsv } from "@liminalia/lang";
import { exportVoiceScript, loadProject } from "@liminalia/project";
import type { VoiceRow } from "../src/protocol.ts";
import { assignInOrder, dropTarget, filterVoiceRows, matchVoiceFiles, voiceLineEdit, voiceStatus } from "../src/client/model/voice-assign.ts";
import { applyLineEdits } from "../src/client/script-writer.ts";
import { assetUsage } from "../src/server/manage.ts";
import { autoVoiceUses, voiceList } from "../src/server/voices.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const voiceSpec = CORE_COMMANDS.find((c) => c.name === "voice")!;

const row = (over: Partial<VoiceRow>): VoiceRow => ({ voice: "", folder: "voice", how: "none", voiceLine: null, speaker: "ユイ", text: "「こんにちは」", note: "", previous: "", scene: "a", file: "a", line: 1, exists: false, pendingAuto: false, source: "", voiceSource: null, ...over });

describe("行の状態と絞り込み", () => {
  it("ファイルが決まっていなければ未設定、決まっていて無ければファイルが無い", () => {
    expect(voiceStatus(row({}))).toBe("unset");
    expect(voiceStatus(row({ voice: "a.ogg", how: "voice" }))).toBe("missing");
    expect(voiceStatus(row({ voice: "a.ogg", how: "voice", exists: true }))).toBe("set");
  });

  it("話者・ファイル・状態で絞る", () => {
    const rows = [row({ speaker: "ユイ", file: "a", line: 1 }), row({ speaker: "ミナ", file: "a", line: 2, voice: "m.ogg", exists: true }), row({ speaker: "ユイ", file: "b", line: 3, voice: "y.ogg" })];
    expect(filterVoiceRows(rows, { speaker: "ユイ", file: null, status: null }).map((r) => r.line)).toEqual([1, 3]);
    expect(filterVoiceRows(rows, { speaker: null, file: "a", status: null }).map((r) => r.line)).toEqual([1, 2]);
    expect(filterVoiceRows(rows, { speaker: null, file: null, status: "unset" }).map((r) => r.line)).toEqual([1]);
    expect(filterVoiceRows(rows, { speaker: "ユイ", file: "b", status: "missing" }).map((r) => r.line)).toEqual([3]);
  });
});

describe("@voice の行の書き換え", () => {
  const lines = ["# start", "@voice old.ogg", "ユイ「はい」", "  ミナ「いいえ」"];

  it("未設定の行には台詞の直前に足す（字下げは台詞に合わせる）", () => {
    const edit = voiceLineEdit(row({ line: 4, source: lines[3]! }), { folder: "voice", path: "new one.ogg" }, lines, voiceSpec)!;
    expect(edit).toEqual({ from: 4, to: 3, expect: "", guard: { line: 4, text: "  ミナ「いいえ」" }, text: '  @voice "new one.ogg"' });
    expect(applyLineEdits(lines.join("\n"), [edit])).toBe(["# start", "@voice old.ogg", "ユイ「はい」", '  @voice "new one.ogg"', "  ミナ「いいえ」"].join("\n"));
  });

  it("@voice の行があればその値を替える", () => {
    const edit = voiceLineEdit(row({ line: 3, voice: "old.ogg", how: "voice", voiceLine: 2, source: lines[2]!, voiceSource: lines[1]! }), { folder: "voice", path: "yui/new.ogg" }, lines, voiceSpec)!;
    expect(edit).toEqual({ from: 2, to: 2, expect: "@voice old.ogg", guard: { line: 3, text: "ユイ「はい」" }, text: "@voice yui/new.ogg" });
  });

  it("別のフォルダの声には folder= を添え、voice に戻すと外す", () => {
    expect(voiceLineEdit(row({ line: 3 }), { folder: "se", path: "a.ogg" }, lines, voiceSpec)!.text).toBe("@voice a.ogg folder=se");
    const withFolder = ["@voice a.ogg folder=se", "ユイ「はい」"];
    expect(voiceLineEdit(row({ line: 2, voice: "a.ogg", folder: "se", how: "voice", voiceLine: 1, voiceSource: withFolder[0]! }), { folder: "voice", path: "b.ogg" }, withFolder, voiceSpec)!.text).toBe("@voice b.ogg");
  });

  it("@voice-auto と番号で決まる行に同じファイルを選んでも、余計な @voice を書かない", () => {
    expect(voiceLineEdit(row({ line: 3, voice: "yui/001.ogg", how: "auto" }), { folder: "voice", path: "yui/001.ogg" }, lines, voiceSpec)).toBeNull();
  });

  it("番号で決まる行に落としたファイルは、その名前で置く（@voice は書かない）。ほかは voice の直下", () => {
    expect(dropTarget(row({ voice: "yui/001.ogg", how: "auto" }), "take3.ogg")).toEqual({ folder: "voice", path: "yui/001.ogg" });
    expect(dropTarget(row({}), "take3.ogg")).toEqual({ folder: "voice", path: "take3.ogg" });
    expect(dropTarget(row({ voice: "a.ogg", folder: "se", how: "voice", voiceLine: 2 }), "take3.ogg")).toEqual({ folder: "se", path: "take3.ogg" });
  });

  it("行が違えば applyLineEdits は何も変えない", () => {
    expect(applyLineEdits("a\nb", [{ from: 1, to: 1, expect: "x", text: "y" }])).toBeNull();
  });

  it("台詞のすぐ上のメモより上へ足し、メモと台詞を離さない", () => {
    const text = ["# start", "// 怒って", "  // 小声で", "ユイ「あ」"];
    const edit = voiceLineEdit(row({ line: 4, source: text[3]! }), { folder: "voice", path: "a.ogg" }, text, voiceSpec)!;
    expect(edit).toMatchObject({ from: 2, to: 1 });
    expect(applyLineEdits(text.join("\n"), [edit])).toBe(["# start", "@voice a.ogg", "// 怒って", "  // 小声で", "ユイ「あ」"].join("\n"));
  });

  it("読んだあとで行がずれたり変わったりしていれば書かない（足すときも、@voice の行を替えるときも）", () => {
    const text = ["# start", "@voice old.ogg", "ユイ「はい」", "ミナ「いいえ」"];
    const adding = row({ line: 4, source: text[3]! });
    const replacing = row({ line: 3, voice: "old.ogg", how: "voice", voiceLine: 2, source: text[2]!, voiceSource: text[1]! });
    const target = { folder: "voice", path: "n.ogg" };
    const run = (r: VoiceRow, now: string[]) => applyLineEdits(now.join("\n"), [voiceLineEdit(r, target, now, voiceSpec)!]);
    expect(run(adding, text)).toContain("@voice n.ogg\nミナ「いいえ」");
    expect(run(replacing, text)).toContain("@voice n.ogg\nユイ「はい」");
    // 対象行より前に行が挿入されて行番号がずれた場合は適用しない
    const shifted = ["足した地の文", ...text];
    expect(run(adding, shifted)).toBeNull();
    expect(run(replacing, shifted)).toBeNull();
    // 同じ行番号でも台詞本文が変更されていた場合は適用しない
    const edited = text.map((l) => l.replace("いいえ", "ええ").replace("はい", "うん"));
    expect(run(adding, edited)).toBeNull();
    expect(run(replacing, edited)).toBeNull();
    // 既存の @voice 行の指定ファイルが変わっていた場合は適用しない
    expect(run(replacing, [text[0]!, "@voice other.ogg", text[2]!, text[3]!])).toBeNull();
  });
});

describe("落としたファイルと台本の行の対応", () => {
  it("台本のファイル名で対応させ、同じファイルを使う行はまとめる。一致しないものは分ける", () => {
    const rows = [row({ line: 1, voice: "yui/001.ogg", how: "auto" }), row({ line: 2, voice: "yui/001.ogg", how: "auto" }), row({ line: 3, voice: "yui/002.ogg", how: "voice", voiceLine: 2, exists: true }), row({ line: 4 })];
    const r = matchVoiceFiles(rows, ["001.ogg", "002.OGG", "extra.ogg", "note.txt"]);
    expect(r.matched.map((m) => [m.name, m.target.path, m.rows.length, m.exists])).toEqual([
      ["001.ogg", "yui/001.ogg", 2, false],
      ["002.OGG", "yui/002.ogg", 1, true],
    ]);
    expect(r.missed).toEqual([
      { name: "extra.ogg", reason: "no-match" },
      { name: "note.txt", reason: "not-audio" },
    ]);
  });

  it("違うフォルダに同じ名前があれば、決められないものとして分ける", () => {
    const rows = [row({ line: 1, voice: "yui/001.ogg", how: "auto" }), row({ line: 2, voice: "mina/001.ogg", how: "auto" })];
    expect(matchVoiceFiles(rows, ["001.ogg"])).toEqual({ matched: [], missed: [{ name: "001.ogg", reason: "ambiguous" }] });
  });

  it("未設定の行へ名前の順（数は数として）に割り当てる。行が足りなければ残す", () => {
    const rows = [row({ line: 1 }), row({ line: 2, voice: "a.ogg", exists: true }), row({ line: 3 })];
    const m = assignInOrder(["take10.ogg", "take2.ogg", "take30.ogg"], rows);
    expect([...m].map(([name, r]) => [name, r.line])).toEqual([
      ["take2.ogg", 1],
      ["take10.ogg", 3],
    ]);
  });
});

describe("GET /voices（lim voice-script と同じ決まり）", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let ws: StudioWorkspace;
  const script = `@voice-auto アカリ pattern="akari/{n:3}.ogg"
# night
アカリ「一つ目」
@voice extra/special.ogg
アカリ「二つ目」
ソウ「声なし」
@voice 無い.ogg folder=se
ソウ「効果音のフォルダ」
`;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-voices-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    writeFileSync(join(dir, "scenario", "voiced.lim"), script);
    mkdirSync(join(dir, "assets", "voice", "akari"), { recursive: true });
    mkdirSync(join(dir, "assets", "voice", "extra"), { recursive: true });
    writeFileSync(join(dir, "assets", "voice", "akari", "007.ogg"), "x");
    writeFileSync(join(dir, "assets", "voice", "akari", "099.ogg"), "x");
    writeFileSync(join(dir, "assets", "voice", "extra", "special.ogg"), "x");
    ws = await StudioWorkspace.open(loadProject(dir));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const voiced = () => voiceList(ws).rows.filter((r) => r.file === "voiced");

  it("行に読んだときの本文を持たせる", () => {
    const rows = voiced();
    expect(rows[0]).toMatchObject({ source: "アカリ「一つ目」", voiceSource: null });
    expect(rows[1]).toMatchObject({ source: "アカリ「二つ目」", voiceSource: "@voice extra/special.ogg" });
  });

  it("@voice とメモを挟んだ台詞を、どちらの順でも対応づける", async () => {
    writeFileSync(join(dir, "scenario", "voiced.lim"), ["@voice a.ogg", "//! 上の @voice", "アカリ「一」", "//! 下の @voice", "@voice b.ogg", "アカリ「二」", "//! メモだけ", "アカリ「三」"].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    expect(voiced().map((r) => [r.line, r.voice, r.voiceLine, r.how, r.note])).toEqual([
      [3, "a.ogg", 1, "voice", "上の @voice"],
      [6, "b.ogg", 5, "voice", "下の @voice"],
      [8, "", null, "none", "メモだけ"],
    ]);
  });

  it("足したあとで読み直しても、メモと @voice が同じ台詞に付く。値を替えても動かない", async () => {
    const path = join(dir, "scenario", "voiced.lim");
    writeFileSync(path, ["# night", "//! 怒って", "アカリ「一」"].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const text = () => readFileSync(path, "utf8");
    const first = voiced()[0]!;
    expect(first.note).toBe("怒って");
    writeFileSync(path, applyLineEdits(text(), [voiceLineEdit(first, { folder: "voice", path: "a.ogg" }, text().split("\n"), voiceSpec)!])!);
    ws = await StudioWorkspace.open(loadProject(dir));
    const second = voiced()[0]!;
    expect(text()).toBe(["# night", "@voice a.ogg", "//! 怒って", "アカリ「一」"].join("\n"));
    expect(second).toMatchObject({ voice: "a.ogg", voiceLine: 2, how: "voice", note: "怒って" });
    writeFileSync(path, applyLineEdits(text(), [voiceLineEdit(second, { folder: "voice", path: "b.ogg" }, text().split("\n"), voiceSpec)!])!);
    expect(text()).toBe(["# night", "@voice b.ogg", "//! 怒って", "アカリ「一」"].join("\n"));
  });

  it("番号の固定がなければ @voice-auto の行は未設定（番号がまだ）、@voice の行はファイルの有無で分かれる", () => {
    const rows = voiced();
    expect(rows.map((r) => [r.line, r.speaker, r.voice, r.folder, r.how, r.voiceLine, r.exists, r.pendingAuto])).toEqual([
      [3, "アカリ", "", "voice", "none", null, false, true],
      [5, "アカリ", "extra/special.ogg", "voice", "voice", 4, true, false],
      [6, "ソウ", "", "voice", "none", null, false, false],
      [8, "ソウ", "無い.ogg", "se", "voice", 7, false, false],
    ]);
    expect(voiceList(ws).hashes.voiced).toBe(ws.script("voiced").hash);
  });

  it("番号の固定があれば @voice-auto の行は pattern から決まる", async () => {
    const parsed = parse(script, "voiced", { speakers: ws.castFile.speakers });
    const first = parsed.body.find((s) => s.kind === "say")!;
    expect(first.line).toBe(3);
    const { voiceLines } = await import("@liminalia/lang");
    const key = voiceLines(parsed)[0]!.key;
    writeFileSync(join(dir, "voice-lock.json"), JSON.stringify({ lines: { [key]: { speaker: "アカリ", n: 7, source: "" } } }));
    const row3 = voiced()[0]!;
    expect([row3.voice, row3.how, row3.exists, row3.pendingAuto]).toEqual(["akari/007.ogg", "auto", true, false]);
    // ボイス番号が固定（ロック）されている場合は、固定された番号の音声ファイルのみが使用中アセットとして集計される
    const usage = assetUsage(ws);
    expect(usage["voice/akari/007.ogg"]).toContainEqual({ in: "script", file: "voiced", line: 3 });
    expect(usage["voice/akari/099.ogg"]).toBeUndefined();
  });

  it("lim voice-script の全体.csv と同じファイルを出す", () => {
    const r = exportVoiceScript(ws.project, join(dir, "exports/voice-script"));
    const csv = parseCsv(readFileSync(join(r.folder, "全体.csv"), "utf8"));
    const byPlace = new Map(csv.slice(1).map((c) => [c[6]!, c[0]!]));
    const rows = voiceList(ws).rows;
    expect(rows).toHaveLength(r.lines);
    for (const row of rows) expect(row.voice).toBe(byPlace.get(`${row.file}:${row.line}`));
  });

  it("英語（lim voice-script --lang en、Studio の英語の表示）は all.csv と summary.csv に英語の見出しで書く", () => {
    const folder = join(dir, "exports/voice-script-en");
    const r = exportVoiceScript(ws.project, folder, "en");
    const all = parseCsv(readFileSync(join(folder, "all.csv"), "utf8"));
    expect(all[0]).toEqual(["Voice", "Speaker", "Line", "Direction", "Previous line", "Scene", "Location", "Why it doesn't play", "File", "Re-record"]);
    expect(all).toHaveLength(r.lines + 1);
    expect(parseCsv(readFileSync(join(folder, "summary.csv"), "utf8"))[0]).toEqual(["Speaker", "Lines", "Characters", "Lines without a voice file"]);
    expect(existsSync(join(folder, "全体.csv"))).toBe(false);
  });

  it("番号の固定がまだ無ければ、型に当たるファイルはすべて @voice-auto の行で使うものとする", () => {
    expect(autoVoiceUses(ws).filter((u) => u.path === "akari/099.ogg")).toEqual([{ folder: "voice", path: "akari/099.ogg", use: { in: "script", file: "voiced", line: 1 } }]);
    expect(autoVoiceUses(ws).some((u) => u.path === "extra/special.ogg")).toBe(false);
  });
});
