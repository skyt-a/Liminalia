import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lastmodFor, parseGitLog, readGit, sourceFor } from "../lastmod.mjs";

const files = new Set([
  "site/src/data/specs/ai.ts",
  "site/src/data/specs/language.ts",
  "site/src/content/howto/camera.md",
  "site/src/content/en/howto/camera.md",
  "site/src/content/guide/05-cast.md",
  "site/src/content/tutorial/01-setup.md",
  "site/src/content/en/tutorial/01-setup.md",
]);
const exists = (rel: string) => files.has(rel);
const list = (dir: string) => [...files].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));

describe("ページの元のファイル", () => {
  it("技術資料のページは site/src/data/specs/ のデータファイル", () => {
    expect(sourceFor("/docs/mcp/", exists)).toBe("site/src/data/specs/ai.ts");
    expect(sourceFor("/en/docs/mcp/", exists)).toBe("site/src/data/specs/ai.ts");
    expect(sourceFor("/docs/script/", exists)).toBe("site/src/data/specs/language.ts");
    expect(sourceFor("/en/docs/check/", exists)).toBe("site/src/data/specs/language.ts");
  });

  it("やりたいこと別、Studio ガイド、チュートリアルは site/src/content の .md（先頭の番号は道筋に出ない）", () => {
    expect(sourceFor("/howto/camera/", exists, list)).toBe("site/src/content/howto/camera.md");
    expect(sourceFor("/en/howto/camera/", exists, list)).toBe("site/src/content/en/howto/camera.md");
    expect(sourceFor("/guide/cast/", exists, list)).toBe("site/src/content/guide/05-cast.md");
    expect(sourceFor("/tutorial/setup/", exists, list)).toBe("site/src/content/tutorial/01-setup.md");
    expect(sourceFor("/en/tutorial/setup/", exists, list)).toBe("site/src/content/en/tutorial/01-setup.md");
  });

  it("一覧のページ、リファレンス、トップには単一の元ファイルが無い", () => {
    for (const path of ["/", "/en/", "/docs/", "/howto/", "/guide/", "/reference/", "/reference/bgm/", "/en/reference/bgm/", "/faq/", "/plugins/live2d/", "/docs/nothing/", "/howto/nothing/"]) {
      expect(sourceFor(path, exists, list), path).toBeUndefined();
    }
  });
});

describe("git の記録から日時を読む", () => {
  const log = "\0" + "2026-12-10T12:18:58+09:00\n\nsite/src/data/specs/ai.ts\nsite/src/content/howto/camera.md\n" + "\0" + "2026-11-30T09:00:00+09:00\n\nsite/src/data/specs/ai.ts\nsite/src/data/specs/language.ts\n";

  it("ファイルごとに一番新しい日時を取る", () => {
    const dates = parseGitLog(log);
    expect(dates.get("site/src/data/specs/ai.ts")).toBe("2026-12-10T12:18:58+09:00");
    expect(dates.get("site/src/content/howto/camera.md")).toBe("2026-12-10T12:18:58+09:00");
    expect(dates.get("site/src/data/specs/language.ts")).toBe("2026-11-30T09:00:00+09:00");
  });

  it("記録の無いファイルと、コミットしていない変更があるファイルには付けない", () => {
    const dates = parseGitLog(log);
    expect(lastmodFor("/docs/mcp/", { dates, dirty: new Set(), exists })).toBe("2026-12-10T12:18:58+09:00");
    expect(lastmodFor("/docs/script/", { dates, dirty: new Set(), exists })).toBe("2026-11-30T09:00:00+09:00");
    expect(lastmodFor("/howto/camera/", { dates, dirty: new Set(), exists, list })).toBe("2026-12-10T12:18:58+09:00");
    expect(lastmodFor("/guide/cast/", { dates, dirty: new Set(), exists, list })).toBeUndefined();
    expect(lastmodFor("/docs/mcp/", { dates, dirty: new Set(["site/src/data/specs/ai.ts"]), exists })).toBeUndefined();
    expect(lastmodFor("/reference/bgm/", { dates, dirty: new Set(), exists })).toBeUndefined();
  });
});

it("初回取り込みの日時を掲載せず、以後に変更されたページだけ更新日を付ける", () => {
  const root = mkdtempSync(join(tmpdir(), "site-lastmod-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root });
    git("init", "-q");
    const path = "site/src/content/howto/camera.md";
    mkdirSync(join(root, "site/src/content/howto"), { recursive: true });
    writeFileSync(join(root, path), "A");
    git("add", path);
    git("commit", "-qm", "initial");
    expect(readGit(root)?.dates.has(path)).toBe(false);
    writeFileSync(join(root, path), "B");
    git("commit", "-qam", "update");
    expect(readGit(root)?.dates.get(path)).toBe(git("log", "-1", "--format=%aI").toString().trim());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
