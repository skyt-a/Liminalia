import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportDraft, sendReport } from "../src/main/report.ts";
import { DEFAULT_REPORT_PAGE } from "../src/shared/report.ts";

const { openExternal, writeText, logFile } = vi.hoisted(() => ({
  logFile: vi.fn<() => string | null>(() => null),
  openExternal: vi.fn(async (_url: string) => undefined),
  writeText: vi.fn((_text: string) => undefined),
}));
vi.mock("electron", () => ({ app: { getLocale: () => "ja", getVersion: () => "1.0" }, shell: { openExternal }, clipboard: { writeText } }));
vi.mock("../src/main/distribution.ts", () => ({ distribution: () => ({ reportUrl: null }) }));
vi.mock("../src/main/projects.ts", () => ({ openProjects: () => [], focusedProject: () => null }));
vi.mock("../src/main/log.ts", () => ({ log: () => undefined, logFile }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("問題の報告ページを開く", () => {
  it("ログはプレビューへ渡す前に秘密の情報とホームを伏せる", () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-report-draft-"));
    try {
      const path = join(dir, "test.log");
      writeFileSync(path, [homedir() + "/example", "Authorization: Bearer synthetic", "正常"].join("\n"));
      logFile.mockReturnValueOnce(path);
      vi.stubGlobal("process", Object.assign(Object.create(process), { getSystemVersion: () => "test" }));
      expect(reportDraft()).toMatchObject({ log: "~/example\n[redacted]\n正常", logLines: 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("短い文章でも長い文章でも全文をコピーし、ブラウザには報告ページの URL しか渡さない", async () => {
    vi.stubEnv("LIMINALIA_STUDIO_REPORT_URL", "");
    for (const text of ["最初の行\nログ", "long".repeat(3000)]) {
      expect(await sendReport(text)).toEqual({ ok: true, copied: true });
      expect(writeText).toHaveBeenLastCalledWith(text);
      expect(openExternal).toHaveBeenLastCalledWith(DEFAULT_REPORT_PAGE);
    }
    expect(openExternal).toHaveBeenCalledTimes(2);
  });

  it("旧設定でも差し込み欄は空にして報告内容は渡さない", async () => {
    vi.stubEnv("LIMINALIA_STUDIO_REPORT_URL", "https://example.com/report?subject={title}&content={body}");
    await sendReport("この内容はブラウザに渡さない");
    expect(openExternal).toHaveBeenCalledWith("https://example.com/report?subject=&content=");
  });

  it("Windows 以外でも長すぎる報告先は開かず、本文のコピーは残す", async () => {
    vi.stubEnv("LIMINALIA_STUDIO_REPORT_URL", "https://example.com/" + "x".repeat(6000));
    expect(await sendReport("test")).toEqual({ ok: false, copied: true });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("コピーできなかったときは開かず、外部ページを開けない場合と区別する", async () => {
    vi.stubEnv("LIMINALIA_STUDIO_REPORT_URL", "");
    writeText.mockImplementationOnce(() => { throw new Error("clipboard"); });
    expect(await sendReport("test")).toEqual({ ok: false, copied: false });
    expect(openExternal).not.toHaveBeenCalled();
    openExternal.mockRejectedValueOnce(new Error("browser"));
    expect(await sendReport("test")).toEqual({ ok: false, copied: true });
  });
});
