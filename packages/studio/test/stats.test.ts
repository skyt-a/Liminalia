import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { ignoreVariant, textReport, unignoreVariant } from "../src/server/stats.ts";
import { sortStatsRows, statsCsv, statsRows, unifyReplace } from "../src/client/panes/stats.tsx";
import type { VariantGroup } from "@liminalia/lang";

/** チェック画面の文字数集計および表記ゆれ除外設定のテスト（GET /stats、POST /stats/ignore）。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;
let ws: StudioWorkspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-stats-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("文字数と表記ゆれ", () => {
  it("パック（packs/<フォルダ>/scenario）の台本も packs/<フォルダ>/scenario/<台本> の名前で数え、その行からは飛ばない（2026-11-19 の rest-p）", () => {
    mkdirSync(join(dir, "packs/extra/scenario"), { recursive: true });
    writeFileSync(join(dir, "packs/extra/pack.json"), JSON.stringify({ id: "extra", title: "おまけ" }));
    writeFileSync(join(dir, "packs/extra/scenario/bonus.lim"), "# bonus\nアカリ「おまけ」\n");
    const r = textReport(ws);
    expect(r.stats.files.at(-1)).toMatchObject({ file: "packs/extra/scenario/bonus", say: { lines: 1 } });
    expect(r.packFiles).toEqual(["packs/extra/scenario/bonus"]);
    expect(statsRows(r, "files", "").at(-1)).toMatchObject({ name: "packs/extra/scenario/bonus.lim", go: null });
  });

  it("保存したシナリオで数え、書いた表記ゆれを出し、除外すると liminalia.json に足して出さなくなる", () => {
    const before = textReport(ws);
    expect(before.stats.files.map((f) => f.file)).toEqual(ws.files());
    expect(before.stats.total.say.lines).toBeGreaterThan(0);
    const start = ws.fileText("start");
    ws.write("start", `${start.text}\nアカリ「出来るかな」\nソウ「できるさ」\n`, start.hash);
    const after = textReport(ws);
    expect(after.stats.total.say.lines).toBe(before.stats.total.say.lines + 2);
    expect(after.variants.map((g) => g.id)).toContain("kana:できる");
    ignoreVariant(ws, "kana:できる");
    ignoreVariant(ws, "kana:できる");
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")).stats).toEqual({ variants: { ignore: ["kana:できる"] } });
    expect(textReport(ws).variants.map((g) => g.id)).not.toContain("kana:できる");
    expect(textReport(ws).ignored).toEqual(["kana:できる"]);
    // 除外を取り消すと検出対象に戻り、空になった stats 設定キーは liminalia.json から削除される
    unignoreVariant(ws, "kana:できる");
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")).stats).toBeUndefined();
    expect(textReport(ws).variants.map((g) => g.id)).toContain("kana:できる");
    expect(textReport(ws).ignored).toEqual([]);
  });

  it("用語集の別表記を組にする", () => {
    const start = ws.fileText("start");
    ws.write("start", `${start.text}\nアカリ「月の都へ」\nソウ「月の都か」\nアカリ「ルナリアだよ」\n`, start.hash);
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8"));
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, extra: { ...config.extra, glossary: [{ id: "moon", term: "月の都", aliases: ["ルナリア"], description: "月" }] } }, null, 2));
    const g = textReport(ws).variants.find((v) => v.id === "glossary:月の都");
    expect(g?.forms.map((f) => [f.label, f.count])).toEqual([["月の都", 2], ["ルナリア", 1]]);
  });
});

describe("多い書き方にそろえる", () => {
  const group = (forms: VariantGroup["forms"]): VariantGroup => ({ id: "x", kind: "kana", label: "", forms });
  it("少ない書き方の置換を使い、二つ以上なら置き換える文字が同じものを一つにまとめる", () => {
    expect(unifyReplace(group([{ label: "a", count: 3, occurrences: [] }, { label: "b", count: 1, occurrences: [], replace: { query: "b", regex: false, text: "a" } }]))).toEqual({ query: "b", regex: false, text: "a" });
    expect(
      unifyReplace(group([{ label: "…", count: 3, occurrences: [] }, { label: "・・・", count: 1, occurrences: [], replace: { query: "[・･]{3,}", regex: true, text: "…" } }, { label: "...", count: 1, occurrences: [], replace: { query: "a.b", regex: false, text: "…" } }])),
    ).toEqual({ query: "(?:[・･]{3,})|a\\.b", regex: true, text: "…" });
    expect(unifyReplace(group([{ label: "a", count: 3, occurrences: [] }, { label: "b", count: 1, occurrences: [] }]))).toBeNull();
  });
});

describe("内訳の表", () => {
  it("列で並べ替え（同じなら元の順）、今の並びのまま CSV にする", () => {
    const r = textReport(ws);
    const rows = statsRows(r, "files", "先頭");
    expect(rows.map((x) => x.name)).toEqual(ws.files().map((f) => `${f}.lim`));
    const bySay = sortStatsRows(rows, { key: "sayChars", desc: true });
    expect(bySay.map((x) => x.values.sayChars)).toEqual([...rows.map((x) => x.values.sayChars!)].sort((a, b) => b - a));
    expect(sortStatsRows(rows, { key: "sayChars", desc: false }).map((x) => x.values.sayChars)).toEqual([...rows.map((x) => x.values.sayChars!)].sort((a, b) => a - b));
    expect(sortStatsRows(rows, null)).toEqual(rows);
    const csv = statsCsv(bySay, "files", { name: "名前", say: "台詞", sayChars: "台詞の文字数" });
    const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(lines[0]).toBe("名前,台詞,台詞の文字数,prose,proseChars,choice,voiced");
    expect(lines[1]!.split(",")[0]).toBe(bySay[0]!.name);
    expect(lines).toHaveLength(rows.length + 1);
    const speakers = statsRows(r, "speakers", "先頭");
    expect(statsCsv(speakers, "speakers", {}).split("\r\n")[0]).toBe("\uFEFFname,say,sayChars,voiced");
  });
});
