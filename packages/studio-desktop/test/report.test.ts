import { describe, expect, it } from "vitest";
import { parseDistribution } from "../src/main/app-update.ts";
import { DEFAULT_REPORT_PAGE, lastLines, maskHome, projectExcerpt, redactReportLog, reportPageUrl, reportText, reportUrlAllowed, type ReportDraft } from "../src/shared/report.ts";
import { distributionFields, studioRelease } from "../scripts/signing.ts";

/** 問題報告テキスト生成・ホームディレクトリマスク・送信先 URL 構築（src/shared/report.ts）の単体テスト。 */

const draft: ReportDraft = {
  app: "Liminalia Studio 0.1.17\nmacOS 15.3 (darwin arm64)",
  project: '{\n  "id": "game"\n}',
  projectTitle: "Game",
  log: "2026-11-07 10:00:00 [アプリ] 開きました",
  logLines: 1,
  reportUrl: DEFAULT_REPORT_PAGE,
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

  it("認証情報や URL による漏洩を避け、通常のログと行数は保つ", () => {
    const sensitive = [
      "Authorization: Bearer test value",
      "cookie: session=example; other=secret",
      'request: {"accessToken": "sample value"}',
      "example --api-key arg",
      "OPENAI_API_KEY=example",
      "github_pat_0123456789abcdef",
      "token: sk-proj-0123456789abcdef",
      "https://example.com/some?sig=123",
      "https://someone:pass@example.com/path",
      "-----BEGIN RSA PRIVATE KEY-----",
      "base64",
      "-----END RSA PRIVATE KEY-----",
    ];
    expect(redactReportLog("base64\n-----END PRIVATE KEY-----\nnormal")).toBe("[redacted]\n[redacted]\nnormal");
    const ordinary = ["token count 42", "https://example.com/path", "起動しました"];
    expect(redactReportLog([...sensitive, ...ordinary].join("\n")).split("\n")).toEqual([...sensitive.map(() => "[redacted]"), ...ordinary]);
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
  it("報告先は入力と無関係な固定 URL にし、旧設定の件名・本文は空にする", () => {
    expect(reportPageUrl(DEFAULT_REPORT_PAGE)).toBe("https://github.com/skyt-a/Liminalia/issues/new");
    expect(reportPageUrl("https://example.com/form?type=bug&title={title}&body={body}#old={body}")).toBe("https://example.com/form?type=bug&title=&body=#old=");
    expect(reportUrlAllowed("https://{title}.example.com/report")).toBe(false);
    expect(reportUrlAllowed("https://user:pass@example.com/report")).toBe(false);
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
