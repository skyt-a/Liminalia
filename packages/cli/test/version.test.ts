import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareVersions, engineVersion as rootVersion, localDate, releaseChangelog, setEngineVersion, tagEngineVersion, UNRELEASED, unreleasedIsEmpty, versionDrift } from "../../../scripts/version.mjs";
import { BUILD_HISTORY, recordBuild } from "../src/commands/build.ts";
import { engineVersion } from "../src/version.ts";

/** エンジンバージョンの一元管理（ルート package.json と scripts/version.mjs）およびビルド履歴記録（build-history.jsonl）のテスト。 */

const ROOT = resolve(import.meta.dirname, "../../..");
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-version-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
const write = (file: string, value: unknown) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

describe("エンジンの版", () => {
  it("パッケージと lim --version が、リポジトリ直下の package.json の版にそろっている", () => {
    expect(versionDrift(ROOT)).toEqual([]);
    expect(engineVersion()).toBe(rootVersion(ROOT));
    expect(json(join(ROOT, "packages/studio-desktop/package.json")).version).toBe(rootVersion(ROOT));
    expect(json(join(ROOT, "packages/vscode/package.json")).version).toBe(rootVersion(ROOT));
  });

  it("CHANGELOG.md に「未公開」の見出しがある", () => {
    expect(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").split("\n")).toContain(UNRELEASED);
  });

  it("set は、直下とパッケージの版をそろえ、内部依存を workspace:* に保ち、CHANGELOG の「未公開」をその版の見出しにする", () => {
    const dir = temp();
    write(join(dir, "package.json"), { name: "liminalia", version: "0.1.0", private: true, devDependencies: { "@liminalia/a": "workspace:*" } });
    write(join(dir, "packages/a/package.json"), { name: "@liminalia/a", version: "0.1.0", dependencies: { "@liminalia/b": "0.1.0", vite: "^7.0.0" } });
    write(join(dir, "packages/b/package.json"), { name: "@liminalia/b", version: "0.0.1", devDependencies: { "@liminalia/a": "0.1.0" } });
    const lock = "lockfileVersion: '9.0'\n";
    writeFileSync(join(dir, "pnpm-lock.yaml"), lock);
    writeFileSync(join(dir, "CHANGELOG.md"), "# 変更履歴\n\n## 未公開\n\n- 足した\n\n## 0.1.0（2026-11-01）\n\n- 始めた\n");
    expect(versionDrift(dir).length).toBeGreaterThan(0);

    expect(setEngineVersion("0.2.0", { root: dir, date: "2026-12-01" })).toEqual(["package.json", "packages/a/package.json", "packages/b/package.json", "CHANGELOG.md"]);
    expect(versionDrift(dir)).toEqual([]);
    expect(json(join(dir, "packages/a/package.json")).dependencies).toEqual({ "@liminalia/b": "workspace:*", vite: "^7.0.0" });
    expect(json(join(dir, "packages/b/package.json")).devDependencies).toEqual({ "@liminalia/a": "workspace:*" });
    expect(json(join(dir, "package.json")).devDependencies["@liminalia/a"]).toBe("workspace:*");
    expect(readFileSync(join(dir, "pnpm-lock.yaml"), "utf8")).toBe(lock);
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe("# 変更履歴\n\n## 未公開\n\n## 0.2.0（2026-12-01）\n\n- 足した\n\n## 0.1.0（2026-11-01）\n\n- 始めた\n");
    // 同一バージョンを再度 setEngineVersion しても CHANGELOG に重複した見出しを追加しない
    setEngineVersion("0.2.0", { root: dir, date: "2026-12-02" });
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8").match(/## 0\.2\.0/g)).toHaveLength(1);
  });

  it("版の形でないものは書き換えずに止める", () => {
    const dir = temp();
    write(join(dir, "package.json"), { name: "liminalia", version: "0.1.0" });
    mkdirSync(join(dir, "packages"));
    expect(() => setEngineVersion("v0.2", { root: dir })).toThrow(/1\.2\.3/);
    expect(json(join(dir, "package.json")).version).toBe("0.1.0");
  });

  it("見出しの日付は手元の日付（UTC ではない。日本の 0 時から 9 時に前の日にならない）", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 日本時間の 11 月 8 日 01:30（UTC では前日の 11 月 7 日 16:30）
      vi.setSystemTime(new Date("2026-11-07T16:30:00Z"));
      expect(localDate()).toBe("2026-11-08");
      const dir = temp();
      write(join(dir, "package.json"), { name: "liminalia", version: "0.1.0" });
      mkdirSync(join(dir, "packages"));
      writeFileSync(join(dir, "CHANGELOG.md"), "# 変更履歴\n\n## 未公開\n\n- 足した\n");
      setEngineVersion("0.2.0", { root: dir });
      expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toContain("## 0.2.0（2026-11-08）");
    } finally {
      vi.useRealTimers();
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("今の版より小さい版へは --force が無ければ上げない（同じ版はよい）", () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    const dir = temp();
    write(join(dir, "package.json"), { name: "liminalia", version: "0.2.0" });
    mkdirSync(join(dir, "packages"));
    expect(() => setEngineVersion("0.1.9", { root: dir, date: "2026-12-01" })).toThrow("0.1.9 は今の版 0.2.0 より小さい版です（下げるなら --force を付けます）");
    expect(json(join(dir, "package.json")).version).toBe("0.2.0");
    expect(setEngineVersion("0.2.0", { root: dir, date: "2026-12-01" })).toContain("package.json");
    setEngineVersion("0.1.9", { root: dir, date: "2026-12-01", force: true });
    expect(json(join(dir, "package.json")).version).toBe("0.1.9");
  });

  it("「未公開」に何も書いていないかを調べる（set が知らせる）", () => {
    expect(unreleasedIsEmpty("# 変更履歴\n\n## 未公開\n\n## 0.1.0（2026-11-01）\n\n- 始めた\n")).toBe(true);
    expect(unreleasedIsEmpty("# 変更履歴\n\n## 未公開\n\n- 足した\n\n## 0.1.0（2026-11-01）\n")).toBe(false);
    expect(unreleasedIsEmpty("# 変更履歴\n\n## 0.1.0（2026-11-01）\n")).toBe(true);
  });

  it("作品の CI のひな形は、公開 npm の @liminalia/cli の今の版（LIMINALIA_ENGINE_VERSION）でエンジンを入れる", () => {
    const files = ["liminalia-check.yml", "liminalia-export.yml", "liminalia-publish.yml", "en/liminalia-check.yml"];
    for (const f of files) {
      const text = readFileSync(join(ROOT, "templates/ci", f), "utf8");
      expect(text, f).toMatch(new RegExp(`^ {2}LIMINALIA_ENGINE_VERSION: "${rootVersion(ROOT).replace(/\./g, "\\.")}"$`, "m"));
      expect(text, f).toContain('"@liminalia/cli@$LIMINALIA_ENGINE_VERSION"');
      expect(text, f).not.toContain("skyt-a/liminalia");
      expect(text, f).not.toContain(".liminalia-engine");
    }
  });

  it("set は作品の CI のひな形の LIMINALIA_ENGINE_VERSION も今の版にし、check はずれを知らせる", () => {
    const dir = temp();
    write(join(dir, "package.json"), { name: "liminalia", version: "0.1.0" });
    mkdirSync(join(dir, "packages"));
    mkdirSync(join(dir, "templates/ci/en"), { recursive: true });
    const yml = (ver: string) => `name: x\n\nenv:\n  # コメント\n  LIMINALIA_ENGINE_VERSION: "${ver}"\n\njobs: {}\n`;
    writeFileSync(join(dir, "templates/ci/a.yml"), yml("0.1.0"));
    writeFileSync(join(dir, "templates/ci/en/a.yml"), yml("main"));
    expect(versionDrift(dir)).toEqual(["templates/ci/en/a.yml: LIMINALIA_ENGINE_VERSION が main"]);
    expect(setEngineVersion("0.2.0", { root: dir })).toEqual(["package.json", "templates/ci/a.yml", "templates/ci/en/a.yml"]);
    expect(readFileSync(join(dir, "templates/ci/a.yml"), "utf8")).toBe(yml("0.2.0"));
    expect(readFileSync(join(dir, "templates/ci/en/a.yml"), "utf8")).toBe(yml("0.2.0"));
    expect(versionDrift(dir)).toEqual([]);
  });

  it("tag は、版を上げてコミットしたところに v<版> の注釈つきタグを付ける（push はしない）。未公開の変更、作業中の変更、同じタグがあれば付けない", () => {
    const dir = temp();
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    git("config", "tag.gpgsign", "false");
    write(join(dir, "package.json"), { name: "liminalia", version: "0.1.0" });
    mkdirSync(join(dir, "packages"));
    writeFileSync(join(dir, "CHANGELOG.md"), "# 変更履歴\n\n## 未公開\n\n- 足した\n\n## 0.1.0（2026-11-01）\n");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    // CHANGELOG の「未公開」セクションに項目が残っている状態（バージョン更新前）ではタグ付けを拒否する
    expect(() => tagEngineVersion({ root: dir })).toThrow("CHANGELOG.md の「未公開」に変更があります");
    setEngineVersion("0.2.0", { root: dir, date: "2026-12-01" });
    expect(() => tagEngineVersion({ root: dir })).toThrow("コミットしていない変更があります");
    git("commit", "-q", "-am", "release: 0.2.0");
    const released = git("rev-parse", "HEAD");
    expect(tagEngineVersion({ root: dir, dryRun: true })).toEqual({ tag: "v0.2.0", commit: released, version: "0.2.0" });
    expect(git("tag", "--list")).toBe("");
    expect(tagEngineVersion({ root: dir })).toEqual({ tag: "v0.2.0", commit: released, version: "0.2.0" });
    expect(git("cat-file", "-t", "v0.2.0")).toBe("tag");
    expect(git("rev-parse", "v0.2.0^{commit}")).toBe(released);
    expect(() => tagEngineVersion({ root: dir })).toThrow("タグ v0.2.0 はもうあります");
    // コミット指定でのタグ付け: バージョンを更新した過去コミットを対象に検証し、HEAD の未公開変更には影響されない
    writeFileSync(join(dir, "CHANGELOG.md"), readFileSync(join(dir, "CHANGELOG.md"), "utf8").replace("## 未公開\n", "## 未公開\n\n- 次の変更\n"));
    git("commit", "-q", "-am", "next");
    git("tag", "-d", "v0.2.0");
    expect(() => tagEngineVersion({ root: dir })).toThrow("CHANGELOG.md の「未公開」に変更があります");
    expect(tagEngineVersion({ root: dir, commit: released.slice(0, 8) })).toEqual({ tag: "v0.2.0", commit: released, version: "0.2.0" });
  });

  it("「未公開」が無い CHANGELOG には、最初の版の見出しの前に足す", () => {
    expect(releaseChangelog("# 変更履歴\n\n## 0.1.0（2026-11-01）\n", "0.2.0", "2026-12-01")).toBe("# 変更履歴\n\n## 未公開\n\n## 0.2.0（2026-12-01）\n\n## 0.1.0（2026-11-01）\n");
  });
});

describe("書き出しの記録", () => {
  it("書き出し先の build-history.jsonl に、作品の版とエンジンの版を一行ずつ足す（書き出したものは書き出し先からのパス）", () => {
    const out = temp();
    const file = recordBuild(out, { date: "2026-11-07T00:00:00.000Z", id: "my_game", version: "1.2.0", engine: "0.2.0", targets: ["browser", "mac"], outputs: [join(out, "browser", "my_game"), join(out, "mac", "My Game_20261107_000000", "My Game.app")] });
    recordBuild(out, { date: "2026-11-08T00:00:00.000Z", id: "my_game", version: "1.2.1", engine: "0.2.0", targets: ["browser"], variant: "demo", outputs: [join(out, "browser", "my_game-demo")] });
    expect(file).toBe(join(out, BUILD_HISTORY));
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([
      { date: "2026-11-07T00:00:00.000Z", id: "my_game", version: "1.2.0", engine: "0.2.0", targets: ["browser", "mac"], outputs: ["browser/my_game", "mac/My Game_20261107_000000/My Game.app"] },
      { date: "2026-11-08T00:00:00.000Z", id: "my_game", version: "1.2.1", engine: "0.2.0", targets: ["browser"], variant: "demo", outputs: ["browser/my_game-demo"] },
    ]);
  });
});
