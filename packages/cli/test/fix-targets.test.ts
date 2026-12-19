import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { applyFix, CORE_COMMANDS, createRegistry, missingAssets, parse, type Diagnostic } from "@liminalia/lang";
import { applyFixesToText } from "../src/apply-fixes.ts";
import { runCheck } from "../src/commands/check.ts";
import { replaceFixCodes } from "../../lang/test/source-strings.ts";

/**
 * 行内テキスト置換型の自動修正（fix.kind === "replace"）が、該当診断の対象箇所のみを正確に置換するかを全対象診断コードについて検証する。
 * - 同一行に同じ記述（snippet）を 2 つ並べ、列位置（column）付きの診断がそれぞれの対象箇所（1 つ目 / 2 つ目）のみに適用されること（地の文、台詞、インデント行、選択肢内の {@…}）
 * - 列位置を持たない診断は、同一行のどちらに適用しても結果が同じになるケース（2 つの診断オブジェクトが同一）に限られること
 * - lim check --fix と同じ処理（applyFixesToText）で診断コードごとに一括適用した後、再チェックで新たなエラーが発生しないこと
 * 対象の診断コードはソースコード上の `kind: "replace"` から自動収集する（新規追加時にテストケースを書き忘れると失敗する）。
 */

const REPO = resolve(import.meta.dirname, "../../..");
const TEMPLATE = join(REPO, "templates/default");
const work = mkdtempSync(join(tmpdir(), "liminalia-fix-targets-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** テストケース定義。snippet は同一行に 2 つ並べて検証するもの、places は配置する行種別（地の文・台詞・インデント・選択肢）。 */
type Sample = { code: string; snippet: string; places?: readonly Place[] } | { code: string; line: string };
type Place = "prose" | "speech" | "indented" | "option";
const COMMAND: readonly Place[] = ["prose", "speech", "indented", "option"];
const TEXT: readonly Place[] = ["prose"];

/** formatVersion: 4 のプロジェクトで検証するテストケース一覧。 */
const SAMPLES: readonly Sample[] = [
  { code: "renamed-param", snippet: "{@chara-hide アカリ fade=1s}", places: COMMAND },
  { code: "renamed-param", snippet: "{@chara-hide アカリ fade=( 1000 )}", places: TEXT },
  { code: "too-many-positional", snippet: "{@chara-hide アカリ 1s}", places: COMMAND },
  { code: "positional-by-name", snippet: "{@chara-hide who=アカリ}", places: COMMAND },
  { code: "bad-value", snippet: "{@chara-hide アカリ time=300}", places: COMMAND },
  // 位置指定の数値パラメータと旧パラメータ名（リテラル表記を保ったまま単位等を補完するケース）
  { code: "bad-value", snippet: "{@chara-hide-all 300}", places: COMMAND },
  { code: "bad-value", snippet: "{@chara-hide アカリ fade=300}", places: TEXT },
  { code: "same-as-default", snippet: "{@chara-hide アカリ time=1s}", places: COMMAND },
  // 修正後の @bg がアセット欠落エラーにならないよう、テンプレートに実在する背景画像を指定する（インラインコマンドのアセットも検査されるため）
  { code: "unknown-command", snippet: "{@bgg hill_dusk.webp}", places: COMMAND },
  { code: "renamed-command", snippet: "{@hide アカリ}", places: COMMAND },
  { code: "unknown-param", snippet: "{@chara-hide アカリ tmie=1s}", places: COMMAND },
  { code: "unknown-variant", snippet: "{@chara アカリ smlie}", places: COMMAND },
  { code: "unknown-position", snippet: "{@chara アカリ normal at=lfet}", places: COMMAND },
  { code: "unknown-appearance", snippet: "{@chara アカリ normal appearance=defualt}", places: COMMAND },
  { code: "hide-name-unknown", snippet: "{@cutin-hide bannr}", places: TEXT },
  { code: "fullwidth-symbol", snippet: "{@chara-hide アカリ time＝2s}", places: COMMAND },
  { code: "bad-ruby", snippet: "{r 漢字｜かんじ}", places: TEXT },
  { code: "asset-case-mismatch", snippet: "{img Mark.png}", places: TEXT },
  { code: "unknown-function", snippet: '{= lenn("ab")}', places: TEXT },
  { code: "unset-variable", snippet: "{= game.scroe}", places: TEXT },
  { code: "doubled-punctuation", snippet: "あ。。", places: TEXT },
  { code: "space-after-exclamation", snippet: "あ！あ", places: TEXT },
  { code: "single-ellipsis", snippet: "あ…あ", places: TEXT },
  { code: "prolonged-dash", snippet: "どうしてーー", places: TEXT },
  { code: "aozora-ruby", snippet: "、漢字《かんじ》", places: TEXT },
  { code: "tyrano-tag", snippet: "[p]", places: TEXT },
  // 行頭専用など 1 行に 1 つしか置けないケース
  { code: "fullwidth-symbol", line: "＠bg hill_dusk.webp" },
  // 後続の行（# end など）が @define ブロック内に取り込まれないよう、直後に @end で閉じる
  { code: "unknown-type", line: "@define m(x: strin)\n@end" },
  { code: "unknown-label", line: "@jump #ende" },
  { code: "unknown-label", line: "@jump memo#b" },
  { code: "unknown-file", line: "@jump memoo#a" },
  { code: "asset-case-mismatch", line: "@bg Hill_Dusk.webp" },
  { code: "trailing-comment", line: "　地の文です // メモ" },
  { code: "trailing-comment", line: "@bg hill_dusk.webp // メモ" },
  { code: "bad-guard", line: "@set game.score = 1 if=game.score" },
  { code: "bad-guard", line: "@bg hill_dusk.webp if=game.score" },
  { code: "unknown-speaker", line: "アカリ：「こんにちは」" },
  { code: "unknown-ending-kind", line: "@title-screen ending=bda" },
  { code: "unknown-ending-kind", line: '@title-screen ending="BAD END"' },
];

/** formatVersion: 2 のプロジェクトで検証するテストケース（旧記法の非推奨診断）。 */
const LEGACY: readonly Sample[] = [{ code: "legacy-ending", line: '@title-screen ending="BAD END"' }];

/** replace 型の自動修正を持つが、通常のシナリオ行テストの対象外とする診断コードと検証先。 */
const NOT_SCRIPT: Record<string, string> = {
  "unknown-config-key": "liminalia.json と cast.json の行に当てる（台本の行ではない）",
  // lim check 単体ではアセット一覧を渡さないため候補名の修正案を出さない（Studio / VS Code 相当のアセット一覧付きケースは後続テストで検証）
  "missing-asset": "下の「無い素材の近い名前」で確かめる",
  // エントリポイントからの音声再生フローを追跡する診断のため、先頭シナリオファイルで別途検証する
  "redundant-stop": "下の「音の止め忘れ」で確かめる",
  "undeclared-variable": "check.variables が declared の作品で、下の「宣言していない変数」で確かめる",
};

/** テストケースから各行種別のテスト行を生成する。at は同一行に並べた 2 つの snippet の開始列オフセット。 */
function sampleLines(s: Sample): { place: Place | "once"; text: string; at: number[] }[] {
  if ("line" in s) return [{ place: "once", text: s.line, at: [] }];
  return (s.places ?? COMMAND).map((place) => {
    const head = place === "prose" ? "地の文" : place === "speech" ? "アカリ「声" : place === "indented" ? "  地の文" : "- 行く";
    const tail = place === "speech" ? "です」" : place === "option" ? " -> #end" : "です。";
    const text = `${head}${s.snippet}と${s.snippet}${tail}`;
    const first = text.indexOf(s.snippet);
    return { place, text, at: [first, text.indexOf(s.snippet, first + 1)] };
  });
}

/** テスト用プロジェクトを作成し、全テスト行を 1 つのシナリオファイルに並べる（戻り値の rows は行番号 → テスト行情報）。 */
function makeProject(name: string, samples: readonly Sample[], format: number): { dir: string; rows: Map<number, { sample: Sample; text: string; place: Place | "once"; at: number[] }> } {
  const dir = join(work, name);
  cpSync(TEMPLATE, dir, { recursive: true });
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  config.format = format;
  config.commandDefaults = { ...(config.commandDefaults as object), "chara-hide": { time: "1s" } };
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config, null, 2));
  mkdirSync(join(dir, "assets", "images"), { recursive: true });
  writeFileSync(join(dir, "assets", "images", "mark.png"), readFileSync(join(dir, "icon.png")));
  const out = ["# fx", "@set game.score = 0", "@cutin x name=banner stay=true"];
  // 複数行のテストケース（@define\n@end など）が含まれても行番号がずれないよう、改行数を含めて現在行を算出する
  const lineNo = () => out.reduce((n, s) => n + s.split("\n").length - 1, out.length) + 1;
  const rows = new Map<number, { sample: Sample; text: string; place: Place | "once"; at: number[] }>();
  for (const sample of samples) {
    for (const row of sampleLines(sample)) {
      if (row.place === "option") {
        out.push("@choice");
        rows.set(lineNo(), { sample, ...row });
        out.push(row.text, "- 戻る -> #end", "@end");
      } else {
        rows.set(lineNo(), { sample, ...row });
        out.push(row.text);
      }
    }
  }
  out.push("# end", "　おわり。", "");
  writeFileSync(join(dir, "scenario", "fx.lim"), out.join("\n"));
  writeFileSync(join(dir, "scenario", "memo.lim"), "# a\n　メモ。\n");
  return { dir, rows };
}

async function diagnosticsOf(dir: string, file = "fx"): Promise<Diagnostic[]> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await runCheck(dir, true);
    return (JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { diagnostics: Diagnostic[] }).diagnostics.filter((d) => d.file === file);
  } finally {
    log.mockRestore();
  }
}

/** 各テストケースについて、自動修正が対象箇所のみに適用され、適用後に新規エラーが発生しないことを検証する。 */
async function verify(name: string, samples: readonly Sample[], format: number): Promise<Set<string>> {
  const { dir, rows } = makeProject(name, samples, format);
  const before = await diagnosticsOf(dir);
  const seen = new Set<string>();
  for (const [line, row] of rows) {
    const code = row.sample.code;
    const where = `${code} ${row.place}: ${row.text}`;
    const ds = before.filter((d) => d.line === line && d.code === code && d.fix?.kind === "replace");
    expect(ds.length, where).toBeGreaterThan(0);
    seen.add(code);
    if (row.place === "once") {
      for (const d of ds) expect(applyFix(row.text, d.fix!, d.column), where).not.toBeNull();
      continue;
    }
    if (ds.every((d) => d.column === undefined)) {
      // column を持たない自動修正は、どちらの出現箇所に対する診断でも完全に同一の内容になるもののみ許容する
      for (const d of ds) expect(d, where).toEqual(ds[0]);
      continue;
    }
    // column を持つ自動修正: 1 つ目の診断は 1 つ目の出現位置のみ、2 つ目の診断は 2 つ目の出現位置のみを書き換えること
    const sorted = [...ds].sort((a, b) => a.column! - b.column!);
    expect(sorted.length, where).toBe(2);
    const length = "snippet" in row.sample ? row.sample.snippet.length : 0;
    sorted.forEach((d, k) => {
      const r = applyFix(row.text, d.fix!, d.column);
      expect(r, where).not.toBeNull();
      if (!r || r.remove) return;
      expect(r.at >= row.at[k]! && r.at < row.at[k]! + length, `${where} の ${k + 1} つ目（${r.text}）`).toBe(true);
    });
  }
  // lim check --fix と同じく診断コード単位で一括適用して再チェックし、適用前になかったエラーが発生しないことを確認する
  const errors = (list: readonly Diagnostic[]) => new Set(list.filter((d) => d.severity === "error").map((d) => `${d.line} ${d.code}`));
  const was = errors(before);
  const text = readFileSync(join(dir, "scenario", "fx.lim"), "utf8");
  for (const code of new Set([...rows.values()].map((r) => r.sample.code))) {
    const fixed = applyFixesToText(text, before.filter((d) => d.code === code));
    expect(fixed.applied.length, code).toBeGreaterThan(0);
    writeFileSync(join(dir, "scenario", "fx.lim"), fixed.text);
    const now = [...errors(await diagnosticsOf(dir))].filter((e) => !was.has(e));
    expect(now, `${code} を当てたあとの新しいエラー`).toEqual([]);
  }
  writeFileSync(join(dir, "scenario", "fx.lim"), text);
  return seen;
}

describe("直し方の当たる所（L1）", () => {
  it("直し方を付ける code の全部に見本がある（ソースの kind: \"replace\" から集める）", () => {
    const root = join(REPO, "packages");
    const files = ["lang", "std", "project", "sdk"].flatMap((p) =>
      readdirSync(join(root, p, "src"), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `${p}/src/${f}`),
    );
    const codes = [...replaceFixCodes(root, files).keys()];
    expect(codes.length).toBeGreaterThan(30);
    const covered = new Set([...SAMPLES, ...LEGACY].map((s) => s.code));
    expect(codes.filter((c) => !covered.has(c) && !(c in NOT_SCRIPT)).sort()).toEqual([]);
  });

  it("同じ行の同じ字面のうち、診断の指す所にだけ当たり、当てたあとに新しいエラーが出ない", async () => {
    const seen = await verify("now", SAMPLES, 4);
    const legacy = await verify("legacy", LEGACY, 2);
    expect([...new Set([...SAMPLES, ...LEGACY].map((s) => s.code))].filter((c) => !seen.has(c) && !legacy.has(c))).toEqual([]);
  }, 120_000);

  it("無い素材の近い名前（制作画面と VS Code が素材の一覧を渡す）も、指す所にだけ当たる", () => {
    const registry = createRegistry(CORE_COMMANDS);
    const line = "地の文{img mak.png}と{img mak.png}です。";
    const script = parse(line, "a");
    const ds = missingAssets({ scripts: new Map([["a", script]]), registry, cast: {}, castFile: "cast.json", exists: () => false, files: () => ["mark.png"] }).filter((d) => d.code === "missing-asset");
    expect(ds.map((d) => d.column)).toEqual([9, 23]);
    expect(ds.map((d) => {
      const r = applyFix(line, d.fix!, d.column);
      return r && !r.remove ? r.at : null;
    })).toEqual([8, 22]);
  });

  it("中身を持つ命令（@staff-roll の {img}、@html の <img src>）の中の素材の名前にも当たる", async () => {
    const dir = join(work, "blocks");
    cpSync(TEMPLATE, dir, { recursive: true });
    mkdirSync(join(dir, "assets", "images"), { recursive: true });
    writeFileSync(join(dir, "assets", "images", "mark.png"), readFileSync(join(dir, "icon.png")));
    // クォート内のパス先頭に空白が含まれていても置換位置が一致すること
    const lines = ["# x", "@staff-roll", "  {img Mark.png}", "  作 ゆい", "@end", "@html", '  <p><img src="Mark.png"></p>', '  <p><img src=" Mark.png"></p>', "@end", "　おわり。", ""];
    writeFileSync(join(dir, "scenario", "fx.lim"), lines.join("\n"));
    const ds = (await diagnosticsOf(dir)).filter((d) => d.code === "asset-case-mismatch");
    expect(ds.map((d) => d.line)).toEqual([3, 7, 8]);
    for (const d of ds) {
      const r = applyFix(lines[d.line - 1]!, d.fix!, d.column);
      expect(r && !r.remove ? r.text : null, `${d.line} 行目`).toBe(lines[d.line - 1]!.replace("Mark.png", "mark.png"));
    }
  }, 60_000);

  it("音の止め忘れ（redundant-stop）と宣言していない変数（undeclared-variable）も、当てたあとの行が通る", async () => {
    const dir = join(work, "start-file");
    cpSync(TEMPLATE, dir, { recursive: true });
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, format: 4, variables: { "game.trust": 0 }, check: { variables: "declared" } }, null, 2));
    rmSync(join(dir, "scenario"), { recursive: true });
    mkdirSync(join(dir, "scenario"));
    const text = ["@scene-change hill_dusk.webp stop-bgm=true", "@set game.trust = 1", "@set game.trsut += 1", "　本文。", ""].join("\n");
    writeFileSync(join(dir, "scenario", "start.lim"), text);
    const before = await diagnosticsOf(dir, "start");
    for (const code of ["redundant-stop", "undeclared-variable"]) {
      const d = before.find((x) => x.code === code);
      expect(d?.fix?.kind, code).toBe("replace");
      const fixed = applyFixesToText(text, [d!]);
      expect(fixed.applied.length, code).toBe(1);
      writeFileSync(join(dir, "scenario", "start.lim"), fixed.text);
      expect((await diagnosticsOf(dir, "start")).filter((x) => x.severity === "error"), code).toEqual([]);
      writeFileSync(join(dir, "scenario", "start.lim"), text);
    }
  }, 60_000);

  it("lim check --fix は、同じ行のほかの命令の同じ字面を書き換えない（報告の三つの行）", async () => {
    const dir = join(work, "check-fix");
    cpSync(TEMPLATE, dir, { recursive: true });
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, format: 4, commandDefaults: { bg: { time: "1s" } } }, null, 2));
    const lines = ["# x", "地の文{@flash fade=200ms}と{@bg hill_night.webp fade=200ms}です。", "地の文{@flash time=1s}と{@bg hill_night.webp time=1s}です。", "地の文{@wait 1s}です{@bg hill_night.webp 1s}。", ""];
    writeFileSync(join(dir, "scenario", "fx.lim"), lines.join("\n"));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await runCheck(dir, false, "ja", { fix: ["renamed-param", "same-as-default", "too-many-positional"] });
    } finally {
      log.mockRestore();
    }
    expect(readFileSync(join(dir, "scenario", "fx.lim"), "utf8").split("\n")).toEqual([
      "# x",
      "地の文{@flash fade=200ms}と{@bg hill_night.webp time=200ms}です。",
      "地の文{@flash time=1s}と{@bg hill_night.webp}です。",
      "地の文{@wait 1s}です{@bg hill_night.webp}。",
      "",
    ]);
  }, 60_000);
});
