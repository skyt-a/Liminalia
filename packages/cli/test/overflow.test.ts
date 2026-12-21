import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  detectLayoutIssues,
  parseOverflowLanguages,
  resolveOverflowLanguages,
  type OverflowReport,
  type PageLayoutSnapshot,
} from "../src/commands/overflow.ts";

const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

function baseSnapshot(overrides: Partial<PageLayoutSnapshot> = {}): PageLayoutSnapshot {
  return {
    stage: { width: 1280, height: 720 },
    at: { file: "start", line: 12 },
    choosing: false,
    ended: false,
    mode: "game",
    pages: 1,
    sig: "1:start:12:p:10:game",
    message: {
      box: { left: 60, top: 542, right: 1220, bottom: 692 },
      innerBox: { left: 61, top: 543, right: 1219, bottom: 691 },
      contentBox: { left: 101, top: 569, right: 1179, bottom: 661 },
      textBox: { left: 101, top: 569, right: 1179, bottom: 660 },
      glyphBounds: { left: 101, top: 572, right: 860, bottom: 658 },
      lastNvlPageBox: null,
      scrollOverflowX: 0,
      scrollOverflowY: 0,
      scroll: false,
      nvl: false,
      vertical: false,
      balloon: false,
      excerpt: "テストの本文です。",
    },
    name: {
      text: "アカリ",
      box: { left: 88, top: 520, right: 200, bottom: 560 },
      innerBox: { left: 89, top: 521, right: 199, bottom: 559 },
      textBounds: { left: 106, top: 525, right: 182, bottom: 555 },
      scrollOverflowX: 0,
      scrollOverflowY: 0,
    },
    rubies: [],
    choices: null,
    ...overrides,
  };
}

describe("detectLayoutIssues", () => {
  it("収まっている標準画面では問題を返さない", () => {
    expect(detectLayoutIssues(baseSnapshot(), { language: "ja", scene: "start" })).toEqual([]);
  });

  it("固定高さのメッセージウィンドウからのテキストはみ出しを検出する", () => {
    const snap = baseSnapshot({
      message: {
        ...baseSnapshot().message!,
        textBox: { left: 101, top: 569, right: 1179, bottom: 710 },
        glyphBounds: { left: 101, top: 572, right: 1150, bottom: 706 },
        excerpt: "This translated English sentence is much longer than the fixed box.",
      },
    });
    const issues = detectLayoutIssues(snap, { language: "en", scene: "start#opening", lang: "en" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "message-overflow",
      language: "en",
      file: "start",
      line: 12,
    });
    expect(issues[0]!.px).toBeGreaterThan(40);
    expect(issues[0]!.message).toContain("Text overflows the message window");
  });

  it("ui.message.scroll が有効なときは縦のスクロール量をはみ出しとみなさない", () => {
    const snap = baseSnapshot({
      message: {
        ...baseSnapshot().message!,
        scroll: true,
        textBox: { left: 101, top: 569, right: 1179, bottom: 820 },
        glyphBounds: { left: 101, top: 572, right: 1120, bottom: 815 },
        scrollOverflowY: 160,
      },
    });
    expect(detectLayoutIssues(snap, { language: "en", scene: "start" })).toEqual([]);
  });

  it("NVL で古い段落が上に流れても許容し、1 段落だけで画面を超える場合は検出する", () => {
    const okNvl = baseSnapshot({
      message: {
        ...baseSnapshot().message!,
        nvl: true,
        box: { left: 0, top: 0, right: 1280, bottom: 720 },
        innerBox: { left: 0, top: 0, right: 1280, bottom: 720 },
        contentBox: { left: 150, top: 72, right: 1130, bottom: 624 },
        glyphBounds: { left: 150, top: 480, right: 980, bottom: 610 },
        lastNvlPageBox: { left: 150, top: 480, right: 1130, bottom: 615 },
      },
      name: null,
    });
    expect(detectLayoutIssues(okNvl, { language: "ja", scene: "start" })).toEqual([]);

    const hugeParagraph = baseSnapshot({
      message: {
        ...okNvl.message!,
        lastNvlPageBox: { left: 150, top: 20, right: 1130, bottom: 660 },
      },
      name: null,
    });
    expect(detectLayoutIssues(hugeParagraph, { language: "en", scene: "start" }).map((x) => x.kind)).toEqual(["message-overflow"]);
  });

  it("隣り合うルビ同士の重なりとメッセージウィンドウ外へのはみ出しを検出する", () => {
    const snap = baseSnapshot({
      rubies: [
        {
          base: "観測",
          ruby: "かんそくステーション",
          baseBox: { left: 102, top: 575, right: 154, bottom: 601 },
          rtBox: { left: 48, top: 562, right: 185, bottom: 574 },
        },
        {
          base: "記録",
          ruby: "きろくアーカイブ",
          baseBox: { left: 156, top: 575, right: 208, bottom: 601 },
          rtBox: { left: 140, top: 562, right: 252, bottom: 574 },
        },
      ],
    });
    const issues = detectLayoutIssues(snap, { language: "ja", scene: "start" });
    expect(issues.map((x) => x.kind)).toEqual(["ruby-overlap", "ruby-overflow"]);
    expect(issues[0]!.px).toBe(45);
    expect(issues[0]!.message).toContain("かんそくステーション");
  });

  it("名前欄のはみ出し、選択肢のはみ出し、選択肢とメッセージウィンドウの重なりを検出する", () => {
    const nameSnap = baseSnapshot({
      name: {
        text: "とても長い肩書きつきの表示名キャラクター",
        box: { left: 88, top: 520, right: 1245, bottom: 560 },
        innerBox: { left: 89, top: 521, right: 1244, bottom: 559 },
        textBounds: { left: 106, top: 525, right: 1240, bottom: 555 },
        scrollOverflowX: 0,
        scrollOverflowY: 0,
      },
    });
    expect(detectLayoutIssues(nameSnap, { language: "ja", scene: "start" }).map((x) => x.kind)).toEqual(["name-overflow"]);

    const choiceSnap = baseSnapshot({
      choosing: true,
      // 選択肢表示中に直前のページのはみ出しが残っていても、@choice 行に二重計上しない
      message: {
        ...baseSnapshot().message!,
        textBox: { left: 101, top: 569, right: 1179, bottom: 720 },
      },
      choices: {
        inline: false,
        buttons: [
          {
            text: "An extraordinarily verbose translated choice option that exceeds fixed button height",
            box: { left: 360, top: 440, right: 920, bottom: 504 },
            innerBox: { left: 361, top: 441, right: 919, bottom: 503 },
            contentBox: { left: 393, top: 455, right: 887, bottom: 489 },
            textBounds: { left: 393, top: 448, right: 887, bottom: 524 },
            scrollOverflowX: 0,
            scrollOverflowY: 22,
          },
          {
            text: "メッセージウィンドウに重なる下の選択肢",
            box: { left: 360, top: 526, right: 920, bottom: 580 },
            innerBox: { left: 361, top: 527, right: 919, bottom: 579 },
            contentBox: { left: 393, top: 540, right: 887, bottom: 566 },
            textBounds: { left: 450, top: 542, right: 830, bottom: 564 },
            scrollOverflowX: 0,
            scrollOverflowY: 0,
          },
        ],
      },
    });
    const issues = detectLayoutIssues(choiceSnap, { language: "en", scene: "start#menu" });
    expect(issues.map((x) => x.kind)).toEqual(["choice-overflow", "choice-overlap"]);
  });
});

describe("言語オプションの解決", () => {
  it("省くとプロジェクトのすべての言語を対象にし、未設定の言語は断る", () => {
    expect(parseOverflowLanguages(undefined)).toBeUndefined();
    expect(parseOverflowLanguages("en, zh ,en")).toEqual(["en", "zh"]);
    expect(() => parseOverflowLanguages(" , ")).toThrow(/--language/);

    expect(resolveOverflowLanguages(["ja", "en"], undefined)).toEqual({ languages: ["ja", "en"], passQuery: true });
    expect(resolveOverflowLanguages(undefined, undefined)).toEqual({ languages: ["ja"], passQuery: false });
    expect(resolveOverflowLanguages(["ja", "en"], ["en"])).toEqual({ languages: ["en"], passQuery: true });
    expect(() => resolveOverflowLanguages(["ja", "en"], ["fr"], "ja")).toThrow(/このプロジェクトの言語ではありません/);
    expect(() => resolveOverflowLanguages(["ja", "en"], ["fr"], "en")).toThrow(/is not a language of this project/);
  });
});

const work = mkdtempSync(join(tmpdir(), "liminalia-overflow-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("lim overflow (browser)", { timeout: 180_000 }, () => {
  it("標準のひな形でははみ出しもルビの重なりも出ない", () => {
    const dir = join(work, "clean");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = spawnSync(process.execPath, [LIM, "overflow", dir, "--json"], { encoding: "utf8", timeout: 120_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const report = JSON.parse(r.stdout) as OverflowReport;
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.pages).toBeGreaterThan(5);
  });

  it("多言語プロジェクトで原文のルビ衝突と翻訳後のメッセージ・選択肢はみ出しを検出する", () => {
    const dir = join(work, "i18n-overflow");
    cpSync(TEMPLATE, dir, { recursive: true });
    const configPath = join(dir, "liminalia.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    config.languages = ["ja", "en"];
    config.entry = "start";
    config.titleScreen = false;
    config.ui = {
      message: { x: 60, y: 560, width: 1160, height: 110 },
      choice: { width: 420, fixedWidth: true, height: 64 },
    };
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    rmSync(join(dir, "scenario/epilogue.lim"), { force: true });
    writeFileSync(
      join(dir, "scenario/start.lim"),
      [
        "# start",
        "@window show",
        "アカリ「ここは{r 観測|かんそくステーション}{r 拠点|きょてんアーカイブ}です。」 #line:l1",
        "@choice",
        "- 次へ進む -> #done #line:c1",
        "- 戻る -> #done #line:c2",
        "@end",
        "# done",
        "終わり。 #line:l2",
        "",
      ].join("\n"),
    );

    expect(spawnSync(process.execPath, [LIM, "i18n", dir, "en"], { encoding: "utf8" }).status).toBe(0);
    const langPath = join(dir, "lang/en.json");
    const langFile = JSON.parse(readFileSync(langPath, "utf8")) as {
      lines: Record<string, { source: string; text: string }>;
    };
    for (const [k, entry] of Object.entries(langFile.lines)) {
      if (k.includes("l1")) {
        entry.text =
          "This translated English line has been expanded into a very long multi-sentence explanation that easily overflows a 110px tall fixed message window when rendered in the player.";
      }
      if (k.includes("c1")) {
        entry.text = "Proceed immediately to the next astronomical observation sequence without waiting for confirmation";
      }
      if (k.includes("c2")) {
        entry.text = "Back";
      }
      if (k.includes("l2")) {
        entry.text = "The end.";
      }
    }
    mkdirSync(join(dir, "lang"), { recursive: true });
    writeFileSync(langPath, `${JSON.stringify(langFile, null, 2)}\n`);

    const r = spawnSync(process.execPath, [LIM, "overflow", dir, "--json"], { encoding: "utf8", timeout: 120_000 });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    const report = JSON.parse(r.stdout) as OverflowReport;
    expect(report.ok).toBe(false);
    expect(report.scope).toMatchObject({ start: "scene-defaults", followsChoices: false });
    expect(report.stoppedAtChoices.some((stop) => stop.language === "en")).toBe(true);
    expect(report.languages).toEqual(["ja", "en"]);
    expect(report.issues.some((x) => x.language === "ja" && x.kind === "ruby-overlap" && x.line === 3)).toBe(true);
    expect(report.issues.some((x) => x.language === "en" && x.kind === "message-overflow" && x.line === 3)).toBe(true);
    expect(report.issues.some((x) => x.language === "en" && x.kind === "choice-overflow")).toBe(true);

    const gh = spawnSync(process.execPath, [LIM, "overflow", dir, "--language", "en", "--github", "--lang", "en"], {
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(gh.status).toBe(1);
    expect(gh.stdout).toContain("::error ");
    expect(gh.stdout).toContain("lim overflow message-overflow");
    expect(gh.stdout).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
  });
});
