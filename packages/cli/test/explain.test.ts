import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { checkProject, CORE_COMMANDS, createRegistry, DIAGNOSTIC_CODES_EN, parse } from "@liminalia/lang";
import { explainText } from "../src/commands/explain.ts";
import { maxPositional } from "../src/usage.ts";
import { compareDiagnostics } from "../src/commands/check.ts";
import { DIAGNOSTIC_DOCS } from "../src/diagnostic-docs.ts";
import { diagnosticDocsFromMarkdown, renderDiagnosticDocs } from "../src/diagnostic-docs-source.ts";
import { DIAGNOSTIC_EXAMPLES } from "../src/diagnostic-examples.ts";

const bin = new URL("../bin/lim.mjs", import.meta.url).pathname;
const format = readFileSync(new URL("../../../docs/design/format.md", import.meta.url), "utf8");

describe("lim explain", () => {
  it("説明は docs/design/format.md の code の表から作ったものと同じ（表を直したら scripts/diagnostic-docs.ts を流す）", () => {
    expect(readFileSync(new URL("../src/diagnostic-docs.ts", import.meta.url), "utf8")).toBe(renderDiagnosticDocs(diagnosticDocsFromMarkdown(format)));
  });

  it("エンジンのすべての code が資料の表に載っている", () => {
    expect(Object.keys(DIAGNOSTIC_CODES_EN).filter((c) => !DIAGNOSTIC_DOCS[c])).toEqual([]);
  });

  it("標準の命令、プラグインの口、実行器が出す code も資料の表と英語の表に載っている（ソースの code: と report() から拾う）", () => {
    const root = new URL("../../", import.meta.url).pathname;
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
      });
    const codes = new Set<string>();
    for (const pkg of ["std", "sdk", "project", "runtime", "lang", "web"]) {
      for (const file of walk(join(root, pkg, "src"))) {
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(/\bcode: "([a-z][a-z0-9-]+)"/g)) codes.add(m[1]!);
        for (const m of text.matchAll(/(?:report|diagnostic)\("(?:error|warning|info)", "([a-z][a-z0-9-]+)"/g)) codes.add(m[1]!);
      }
    }
    expect(codes.size).toBeGreaterThan(100);
    expect([...codes].filter((c) => !DIAGNOSTIC_DOCS[c]).sort()).toEqual([]);
    expect([...codes].filter((c) => !DIAGNOSTIC_CODES_EN[c]).sort()).toEqual([]);
  });

  it("書き方の例でその code が出て、直した形では出ない", () => {
    const registry = createRegistry(CORE_COMMANDS);
    const codesOf = (text: string) => new Set(checkProject(new Map([["start", parse(text, "start", { speakers: ["ユイ"] })]]), { registry, speakers: ["ユイ"] }).map((d) => d.code));
    for (const [code, { bad, good }] of Object.entries(DIAGNOSTIC_EXAMPLES)) {
      expect(codesOf(bad).has(code), `${code} の例`).toBe(true);
      expect(codesOf(good).has(code), `${code} の直した形`).toBe(false);
    }
  });

  it("重さ、中身、例と直した形、資料の節を出す（英語も）", () => {
    const ja = explainText("unknown-label")!;
    expect(ja).toContain("unknown-label（エラー）");
    expect(ja).toContain("@jump #north_road");
    expect(ja).toContain("資料: https://liminalia.skyta.dev/docs/design/format/ の「9. 構文チェック」");
    const en = explainText("unknown-label", "en")!;
    expect(en).toContain("unknown-label (error)");
    expect(en).toContain("This label doesn't exist");
    expect(explainText("no-such-code")).toBeNull();
  });
});

describe("lim の入口", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", cwd: tmpdir() });

  it("--version と --help と explain は作品の外でも動き、知らない命令とオプションは近い名前を示して 2 で止まる", () => {
    expect(run("--version").stdout).toMatch(/^lim \S+/);
    const help = run("check", "--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("lim check");
    const command = run("chek");
    expect(command.status).toBe(2);
    expect(command.stderr).toContain("check のことですか？");
    const flag = run("check", "--josn");
    expect(flag.status).toBe(2);
    expect(flag.stderr).toContain("--json のことですか？");
    // --flag=value 形式でも = の前をフラグ名として判定し候補を提示する（parseFlags と共通）
    expect(run("check", "--josn=x").stderr).toContain("--json のことですか？");
    expect(run("coverage", "--min-lines=80").stderr).not.toContain("オプションはありません");
    // 単一ハイフンの短縮フラグ（-j）や余分な位置引数もエラーにする（フラグの値は位置引数に数えない）
    const short = run("check", ".", "-j");
    expect(short.status).toBe(2);
    expect(short.stderr).toContain("-j というオプションはありません");
    const extra = run("check", ".", "extra");
    expect(extra.status).toBe(2);
    expect(extra.stderr).toContain("余分な引数があります: extra");
  }, 150_000);

  it("使い方の行から、旗でない引数の数の上限を数える（…があれば上限なし、旗の値は数えない）", () => {
    expect(maxPositional("check")).toBe(1);
    expect(maxPositional("rename")).toBe(4);
    expect(maxPositional("new")).toBe(1);
    expect(maxPositional("build")).toBe(2);
    expect(maxPositional("test")).toBe(Infinity);
    expect(maxPositional("mcp")).toBe(0);
  });
});

describe("診断の並び", () => {
  it("ファイル、行、桁の順", () => {
    const d = (file: string, line: number, column?: number) => ({ severity: "error" as const, code: "x", message: "m", file, line, ...(column ? { column } : {}) });
    const list = [d("start", 3, 5), d("cast.json", 1), d("start", 3), d("chapter10", 1), d("chapter2", 9), d("start", 1)];
    expect(list.sort(compareDiagnostics).map((x) => `${x.file}:${x.line}:${x.column ?? 0}`)).toEqual(["cast.json:1:0", "chapter2:9:0", "chapter10:1:0", "start:1:0", "start:3:0", "start:3:5"]);
  });
});
