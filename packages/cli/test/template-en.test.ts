import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNew } from "../src/commands/new.ts";

/**
 * 英語環境での lim new（英語サンプル「Waiting for Stars」および空テンプレート）の検証。
 * 生成ファイルに日本語が含まれないこと、キャラクター ID が公式サイト英語版ガイドと同じ（Akari, Sou）であること、
 * 構文チェックとテストを通過することを確認する（デスクトップ版 Studio の英語新規作成も同じ runNew を使用する）。
 */

const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
/** 日本語文字および全角括弧・句読点にマッチする正規表現。 */
const JAPANESE = /[぀-ヿ㐀-鿿（）「」『』、。]/;
const TEXT = new Set([".lim", ".json", ".limtest", ".txt", ".yml", ".md", ""]);
const PLAIN_ENV = { ...process.env, LIMINALIA_LANG: "", LC_ALL: "", LC_MESSAGES: "", LANG: "" };

function lim(args: string[], env: NodeJS.ProcessEnv = PLAIN_ENV) {
  const r = spawnSync(process.execPath, [LIM, ...args], { env, encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: r.stdout, all: `${r.stdout}${r.stderr}` };
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

/** テキストファイルから日本語を含む行を「ファイルパス:行番号 内容」の形式で抽出する。 */
function japaneseIn(dir: string): string[] {
  return files(dir)
    .filter((f) => TEXT.has(extname(f)))
    .flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (JAPANESE.test(line) ? [`${relative(dir, f)}:${i + 1} ${line}`] : [])),
    );
}

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-template-en-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("lim new --lang en（英語の見本）", { timeout: 120_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = join(work, "stars");
    const r = lim(["new", dir, "--lang", "en", "--ci"]);
    expect(r.code, r.all).toBe(0);
  });

  it("置いたファイル（台本、キャスト、設定、テスト、CI、素材の説明）に日本語が無い", () => {
    expect(japaneseIn(dir)).toEqual([]);
    for (const f of ["scenario/start.lim", "scenario/epilogue.lim", "tests/start.limtest", ".github/workflows/liminalia-check.yml", "SAMPLE-ASSETS.txt", ".gitignore", "icon.png", "assets/backgrounds/hill_dusk.webp", "assets/characters/akari/normal.webp"]) {
      expect(existsSync(join(dir, f)), f).toBe(true);
    }
    expect(existsSync(join(dir, "素材について.txt"))).toBe(false);
  });

  it("人物の ID はサイトの英語のやりたいこと別と同じで、原文の言語は英語", () => {
    const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
    expect(Object.keys(cast.cast)).toEqual(["Akari", "Sou"]);
    expect(cast.speakers).toEqual(["Akari", "Sou", "Radio"]);
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    expect(config).toMatchObject({ id: "stars", title: "stars", languages: ["en"] });
    // 公式サイト英語版ガイド（howto）内の @chara で使われているサンプルキャラクター 2 人と一致することを確認する
    const howto = resolve(import.meta.dirname, "../../../site/src/content/en/howto");
    const used = new Set(readdirSync(howto).flatMap((f) => [...readFileSync(join(howto, f), "utf8").matchAll(/^@chara (Akari|Sou)\b/gm)].map((m) => m[1]!)));
    expect([...used].sort()).toEqual(["Akari", "Sou"]);
  });

  it("lim check（警告も）、lim test、lim fmt --check を通る", () => {
    expect(lim(["check", dir, "--strict"]).code).toBe(0);
    const test = lim(["test", dir, "--lang", "en"]);
    expect(test.code, test.all).toBe(0);
    expect(test.out).toContain("3 of 3 tests passed");
    expect(lim(["fmt", dir, "--check"]).code).toBe(0);
  });

  it("作ったあとの案内は英語で、一行目にテストプレイ（lim dev）を出し、端末が英語でなければ命令に --lang en を付ける", () => {
    const r = lim(["new", join(work, "guide"), "--lang", "en"]);
    expect(r.code).toBe(0);
    const steps = r.out.split("\n").filter((l) => l.startsWith("  "));
    expect(steps[0]).toMatch(/^ {2}Test play: +lim dev \S*guide --lang en$/);
    expect(r.out).toContain("Liminalia Studio app");
    expect(r.out).not.toContain("lim studio");
    expect(r.out).toMatch(/lim check \S*guide --lang en/);
    // 端末のロケールが英語の場合は、案内されるコマンド例に --lang en を付けない
    const plain = lim(["new", join(work, "guide2"), "--lang", "en"], { ...PLAIN_ENV, LANG: "en_US.UTF-8" });
    expect(plain.out).toMatch(/lim check \S*guide2\n/);
  });

  it("CI のひな形は lim の出力も英語にする", () => {
    expect(readFileSync(join(dir, ".github/workflows/liminalia-check.yml"), "utf8")).toContain("LIMINALIA_LANG: en");
  });

  it("端末の言語が英語なら、--lang が無くても英語の見本を作る", () => {
    const other = join(work, "from-terminal");
    expect(lim(["new", other], { ...PLAIN_ENV, LANG: "en_US.UTF-8" }).code).toBe(0);
    expect(japaneseIn(other)).toEqual([]);
  });

  it("制作アプリの新規作成と同じ runNew でも、英語を選べば英語の見本になる", () => {
    const other = join(work, "from-studio");
    const log = console.log;
    console.log = () => undefined;
    try {
      runNew(other, { title: "Waiting for Stars", id: "waiting", language: "en" });
    } finally {
      console.log = log;
    }
    expect(japaneseIn(other)).toEqual([]);
  });
});

describe("英語の見本（templates/default-en）と日本語の見本（templates/default）", () => {
  const TEMPLATES = resolve(import.meta.dirname, "../../../templates");
  const ids: Record<string, string> = { アカリ: "Akari", ソウ: "Sou", ラジオ: "Radio" };
  /** 本文以外の構造行（コマンド、ラベル、選択肢のジャンプ先）を抽出し、キャラクター ID を英語名に正規化する。 */
  const skeleton = (text: string) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .flatMap((l) => (l.startsWith("@") || l.startsWith("# ") ? [l] : l.startsWith("- ") ? [l.replace(/^- .*?->/, "- ->")] : []))
      .map((l) => l.replace(/アカリ|ソウ|ラジオ/g, (m) => ids[m]!).replace(/@set temp\.news = ".*"$/, "@set temp.news = …"));

  it("物語の流れ（コマンド、ラベル、選択肢の行き先）が同じ（日本語の見本を直したら英語の見本も直す）", () => {
    for (const f of ["scenario/start.lim", "scenario/epilogue.lim"]) {
      expect(skeleton(readFileSync(join(TEMPLATES, "default-en", f), "utf8")), f).toEqual(skeleton(readFileSync(join(TEMPLATES, "default", f), "utf8")));
    }
  });

  it("キャストの立ち絵と枠、設定（id、title、languages のほか）が同じ", () => {
    const ja = JSON.parse(readFileSync(join(TEMPLATES, "default/cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
    const en = JSON.parse(readFileSync(join(TEMPLATES, "default-en/cast.json"), "utf8")) as typeof ja;
    expect(en.speakers).toEqual(ja.speakers.map((s) => ids[s] ?? s));
    expect(en.cast).toEqual(Object.fromEntries(Object.entries(ja.cast).map(([k, v]) => [ids[k] ?? k, v])));
    const { id: _a, title: _b, ...jaConfig } = JSON.parse(readFileSync(join(TEMPLATES, "default/liminalia.json"), "utf8")) as Record<string, unknown>;
    const { id: _c, title: _d, languages, ...enConfig } = JSON.parse(readFileSync(join(TEMPLATES, "default-en/liminalia.json"), "utf8")) as Record<string, unknown>;
    expect(languages).toEqual(["en"]);
    expect(enConfig).toEqual(jaConfig);
  });
});

describe("lim new --lang en --blank --ci（英語の白紙）", () => {
  it("置いたファイルに日本語が無い", () => {
    const dir = join(work, "blank");
    expect(lim(["new", dir, "--lang", "en", "--blank", "--ci"]).code).toBe(0);
    expect(japaneseIn(dir)).toEqual([]);
  });
});
