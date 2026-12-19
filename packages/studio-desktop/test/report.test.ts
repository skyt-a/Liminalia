import { describe, expect, it } from "vitest";
import { parseDistribution } from "../src/main/app-update.ts";
import { DEFAULT_REPORT_URL, fillReportUrl, lastLines, maskHome, projectExcerpt, reportText, reportTitle, reportUrlAllowed, type ReportDraft } from "../src/shared/report.ts";
import { distributionFields, studioRelease } from "../scripts/signing.ts";

/** 問題報告テキスト生成・ホームディレクトリマスク・送信先 URL 構築（src/shared/report.ts）の単体テスト。 */

const draft: ReportDraft = {
  app: "Liminalia Studio 0.1.17\nmacOS 15.3 (darwin arm64)",
  project: '{\n  "id": "game"\n}',
  projectTitle: "Game",
  log: "2026-11-07 10:00:00 [アプリ] 開きました",
  logLines: 1,
  reportUrl: DEFAULT_REPORT_URL,
};

describe("報告の中身", () => {
  it("選んだものだけを入れ、書いていなければ未記入と書く", () => {
    const all = reportText(draft, { what: "書き出しで止まる", app: true, project: true, log: true }, false);
    expect(all).toContain("## 何が起きたか\n\n書き出しで止まる");
    expect(all).toContain("## アプリと OS\n\nLiminalia Studio 0.1.17");
    expect(all).toContain('```json\n{\n  "id": "game"\n}\n```');
    expect(all).toContain("## ログ（最後の 1 行）");
    const bare = reportText(draft, { what: " ", app: false, project: false, log: false }, true);
    expect(bare).toBe("## What happened\n\n(not written)\n");
    expect(reportText({ ...draft, logLines: 2 }, { what: "x", app: false, project: false, log: true }, true)).toContain("## Log (last 2 lines)");
  });

  it("題は一行目（長ければ切る）", () => {
    expect(reportTitle("書き出しで止まる\n詳しく", false)).toBe("書き出しで止まる");
    expect(reportTitle("", true)).toBe("Problem report");
    expect(reportTitle("a".repeat(100), true)).toHaveLength(80);
  });

  it("ホームのフォルダを ~ にし、ログは最後の行だけ", () => {
    expect(maskHome("/Users/me/game と /Users/me/x", "/Users/me")).toBe("~/game と ~/x");
    expect(maskHome("C:\\Users\\me\\game C:/Users/me/x", "C:\\Users\\me")).toBe("~\\game ~/x");
    expect(lastLines("a\nb\nc\n", 2)).toEqual({ text: "b\nc", lines: 2 });
    expect(lastLines("", 2)).toEqual({ text: "", lines: 0 });
  });

  it("プロジェクトの抜粋は題、ID、版、プラグインと、書き出しの設定は名前だけ（値に ID や鍵の名前が入るため）", () => {
    const excerpt = JSON.parse(projectExcerpt({ id: "g", title: "G", version: "1.0", plugins: ["./plugins/a"], build: { steam: { appId: 1 }, android: { storePasswordEnv: "PW" } }, ui: { theme: "x" }, variables: { "game.a": 1 } }, 3)) as Record<string, unknown>;
    expect(excerpt).toEqual({ id: "g", title: "G", version: "1.0", plugins: ["./plugins/a"], ui: ["theme"], build: ["android", "steam"], scenarioFiles: 3 });
  });
});

describe("受け付けの場", () => {
  it("{title} と {body} に入れる。長すぎるか {body} が無ければ貼り付けてもらう一文にし、写すよう知らせる", () => {
    const issue = "https://github.com/example/liminalia/issues/new?title={title}&body={body}";
    const short = fillReportUrl(issue, "止まる", "中身", false);
    expect(short).toEqual({ url: `https://github.com/example/liminalia/issues/new?title=${encodeURIComponent("止まる")}&body=${encodeURIComponent("中身")}`, copy: false });
    const long = fillReportUrl(issue, "t", "x".repeat(10_000), true);
    expect(long.copy).toBe(true);
    expect(decodeURIComponent(long.url)).toContain("(The report is on the clipboard. Paste it here.)");
    expect(fillReportUrl("https://example.com/form", "t", "b", false)).toEqual({ url: "https://example.com/form", copy: true });
  });

  it("Windows の URL 上限には報告先と符号化した件名も含める", () => {
    const title = "Windows で書き出し中に止まる";
    const baseLength = fillReportUrl(DEFAULT_REPORT_URL, title, "", false).url.length;
    const body = "x".repeat(2081 - baseLength);
    const fits = fillReportUrl(DEFAULT_REPORT_URL, title, body, false, 2081);
    expect(fits.url).toHaveLength(2081);
    expect(fits.copy).toBe(false);
    const over = fillReportUrl(DEFAULT_REPORT_URL, title, body + "x", false, 2081);
    expect(over.url.length).toBeLessThanOrEqual(2081);
    expect(over.copy).toBe(true);
  });

  it("https だけを使い、配布のときに package.json へ埋める（無ければ null）", () => {
    expect(reportUrlAllowed("https://github.com/x/y/issues/new?title={title}&body={body}")).toBe(true);
    expect(reportUrlAllowed("http://example.com/{body}")).toBe(false);
    expect(reportUrlAllowed("javascript:alert(1)")).toBe(false);
    expect(parseDistribution({ liminaliaStudio: { reportUrl: "https://example.com/r?b={body}" } }).reportUrl).toBe("https://example.com/r?b={body}");
    expect(parseDistribution({ liminaliaStudio: { reportUrl: "http://example.com/r" } }).reportUrl).toBeNull();
    const release = studioRelease([], "/tmp", undefined, { LIMINALIA_STUDIO_REPORT_URL: "https://example.com/r?t={title}" });
    expect(distributionFields(release, "mac")).toEqual({ reportUrl: "https://example.com/r?t={title}" });
    expect(() => studioRelease([], "/tmp", undefined, { LIMINALIA_STUDIO_REPORT_URL: "ftp://x" })).toThrow(/https/);
  });
});
