import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import update from "../../packages/desktop/update.cjs";
import { readManifest } from "../../packages/studio-desktop/src/main/app-update.ts";
import { checkRegistry, checkSource, LEGACY_RELEASES, RELEASES, ROOT, sha256File, SOURCE } from "../release.mjs";
import { assertNewRelease, buildBridgeManifest, checkUploaded, releaseOptions, reviewArtifacts, selectBaselineRelease, studioAssets, testedRun } from "../studio-release.mjs";
import { assertDownloads, deployOptions } from "../deploy-site.mjs";

describe("リリースとサイト配信の境界", () => {
  it("既定は検査だけ。公開と dry-run の混在、未定義の引数は拒否する", () => {
    for (const parse of [releaseOptions, deployOptions]) {
      expect(parse([]).publish).toBe(false);
      expect(parse(["--dry-run"]).publish).toBe(false);
      expect(parse(["--publish"]).publish).toBe(true);
      expect(() => parse(["--dry-run", "--publish"])).toThrow();
      expect(() => parse(["--publsh"])).toThrow();
    }
    expect(() => deployOptions(["--site-only", "--mobile-only"])).toThrow();
    expect(deployOptions(["--mobile-only"])).toMatchObject({ mobile: true, site: false });
  });

  it("実機で確認してからの配布は --publish と --review を両方指定した場合だけ", () => {
    expect(releaseOptions(["--publish", "--review"])).toEqual({ publish: true, review: true });
    expect(releaseOptions(["--publish"]).review).toBe(false);
    for (const args of [["--review"], ["--dry-run", "--review"], ["--review", "--review"], ["--publish", "--publish"]]) {
      expect(() => releaseOptions(args)).toThrow();
    }
  });

  it("明示的に一致するタグを入力し、すべてのファイルが同じ場合だけ続行する", async () => {
    const dir = mkdtempSync(join(tmpdir(), "studio-review-"));
    try {
      const files = ["test.zip", "update.json"].map((name) => join(dir, name));
      for (const file of files) writeFileSync(file, "initial");
      const tag = "v0.15.0";
      for (const reply of ["", "yes", "v0.14.0"]) {
        await expect(reviewArtifacts(tag, files, async () => reply)).rejects.toThrow(/中止/);
      }
      await expect(reviewArtifacts(tag, files, async () => tag)).resolves.toBeUndefined();
      await expect(reviewArtifacts(tag, files, async () => {
        writeFileSync(files[1], "changed");
        return tag;
      })).rejects.toThrow(/変わりました/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("非公開、未コミット、または別コミットを指すタグからの配布を拒否する", () => {
    const source = (visibility, dirty = "", sha = "a") => (command, op, path) => {
      if (command === "git") return op === "status" ? dirty : "a";
      return JSON.stringify(path.includes("commits/") ? { sha } : { full_name: SOURCE, visibility });
    };
    expect(checkSource("1.2.3", source("public"))).toBe("a");
    expect(() => checkSource("1.2.3", source("private"))).toThrow(/公開/);
    expect(() => checkSource("1.2.3", source("public", "changed"))).toThrow(/コミット/);
    expect(() => checkSource("1.2.3", source("public", "", "b"))).toThrow(/HEAD/);
  });

  it("同じ版、既存の下書き、古い版を上書きしない", () => {
    const latest = { tag_name: "v0.14.0" };
    expect(() => assertNewRelease("0.15.0", latest, [])).not.toThrow();
    for (const v of ["0.14.0", "0.13.2"]) expect(() => assertNewRelease(v, latest, [])).toThrow();
    expect(() => assertNewRelease("0.15.0", latest, [{ draft: true, tag_name: "v0.15.0" }])).toThrow(/上書き/);
  });

  it("本体に公開済みリリースが無い初回だけは旧配布リポジトリを基準にする", () => {
    expect(RELEASES).toBe(SOURCE);
    const fetched = [];
    const fetchLatest = (repo) => {
      fetched.push(repo);
      return { tag_name: repo === LEGACY_RELEASES ? "v0.15.0" : "v0.16.0" };
    };
    expect(selectBaselineRelease([], fetchLatest)).toEqual({ repo: LEGACY_RELEASES, latest: { tag_name: "v0.15.0" } });
    expect(selectBaselineRelease([{ draft: true, tag_name: "v0.16.0" }], fetchLatest)).toEqual({ repo: LEGACY_RELEASES, latest: { tag_name: "v0.15.0" } });
    expect(selectBaselineRelease([{ draft: false, prerelease: false, tag_name: "v0.16.0" }], fetchLatest)).toEqual({ repo: RELEASES, latest: { tag_name: "v0.16.0" } });
    expect(fetched).toEqual([LEGACY_RELEASES, LEGACY_RELEASES, RELEASES]);
  });

  it("旧配布先の橋渡し用 update.json は本体リポジトリの絶対 URL を指し、旧版 Studio の署名検証を通過する", () => {
    const { privateKeyPem, publicKey } = update.generateSigningKey();
    const base = {
      format: "liminalia-update",
      formatVersion: 1,
      app: {
        version: "0.16.0",
        page: "https://liminalia.skyta.dev/download/",
        files: {
          "mac-arm64": { url: "Liminalia-Studio-0.16.0-mac-arm64.zip", sha256: "a".repeat(64), size: 123 },
          windows: { url: "Liminalia-Studio-0.16.0-windows-x64.zip", sha256: "b".repeat(64), size: 456 },
        },
      },
    };
    const signed = update.signManifest(base, privateKeyPem);
    const bridge = buildBridgeManifest(signed, "v0.16.0", RELEASES);
    expect(bridge.signature).toBeUndefined();
    expect(bridge.app.files["mac-arm64"].url).toBe("https://github.com/skyt-a/Liminalia/releases/download/v0.16.0/Liminalia-Studio-0.16.0-mac-arm64.zip");
    expect(bridge.app.files.windows.url).toBe("https://github.com/skyt-a/Liminalia/releases/download/v0.16.0/Liminalia-Studio-0.16.0-windows-x64.zip");
    const signedBridge = update.signManifest(bridge, privateKeyPem);
    const checked = readManifest(signedBridge, `https://github.com/${LEGACY_RELEASES}/releases/latest/download/update.json`, {
      version: "0.15.0",
      platform: "darwin",
      arch: "arm64",
      language: "ja",
      publicKey,
    });
    expect(checked.kind).toBe("available");
    if (checked.kind === "available") {
      expect(checked.version).toBe("0.16.0");
      expect(checked.file?.url).toBe("https://github.com/skyt-a/Liminalia/releases/download/v0.16.0/Liminalia-Studio-0.16.0-mac-arm64.zip");
    }
  });

  it("npm の承認待ちや旧ライセンスを公開済みとして扱わない", async () => {
    const request = (url) => Response.json({ name: new URL(url).pathname.split("/").slice(1, 3).join("/"), version: "1.2.3", license: "MIT", dist: { integrity: "sha512-test" } });
    expect((await checkRegistry("1.2.3", request)).map((p) => p.file)).toEqual(["liminalia-sdk-1.2.3.tgz", "liminalia-cli-1.2.3.tgz"]);
    await expect(checkRegistry("1.2.3", (url) => url.includes("/cli/") ? new Response(null, { status: 404 }) : request(url))).rejects.toThrow(/cli@1.2.3.*404/);
    await expect(checkRegistry("1.2.3", () => Response.json({ version: "1.2.3", license: "UNLICENSED" }))).rejects.toThrow(/一致/);
  });

  it("VSIX は同一タグとコミットのリリースジョブ成功時だけ使う", () => {
    const job = { event: "push", databaseId: 9, headBranch: "v1.2.3", headSha: "a", conclusion: "success" };
    expect(testedRun([job], "a", "v1.2.3")).toBe("9");
    for (const change of [{ headSha: "b" }, { headBranch: "main" }, { conclusion: "failure" }, { event: "pull_request" }]) {
      expect(() => testedRun([{ ...job, ...change }], "a", "v1.2.3")).toThrow();
    }
  });

  it("ファイル数やハッシュが違えば下書きで止める", () => {
    const dir = mkdtempSync(join(tmpdir(), "studio-upload-"));
    try {
      const path = join(dir, "file.zip");
      writeFileSync(path, "abc");
      const asset = { state: "uploaded", name: "file.zip", size: 3, digest: "sha256:" + sha256File(path) };
      expect(() => checkUploaded([path], [asset])).not.toThrow();
      expect(() => checkUploaded([path], [])).toThrow();
      writeFileSync(path, "xyz");
      expect(() => checkUploaded([path], [asset])).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("未公開またはファイル不足のダウンロード先を配信しない", () => {
    const assets = [...studioAssets("1.2.3"), "liminalia-1.2.3.vsix", "update.json"].map((name) => ({ name, size: 1, state: "uploaded" }));
    const release = { tag_name: "v1.2.3", assets };
    expect(() => assertDownloads("1.2.3", release)).not.toThrow();
    expect(() => assertDownloads("1.2.3", { ...release, draft: true })).toThrow();
    expect(() => assertDownloads("1.2.3", { ...release, assets: assets.slice(1) })).toThrow();
    expect(() => assertDownloads("1.2.4", release)).toThrow();
  });

  it("配布用のワークフローはタグ限定で、PR とセルフホストランナーを使わない", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
    expect(workflow).toContain('tags: ["v*"]');
    expect(workflow).toContain("github.event.repository.private == false");
    expect(workflow).not.toMatch(/pull_request|self-hosted|contents: write/);
    expect(workflow).toContain("--stage --provenance");
    expect(workflow).toContain("--oidc");
    expect(workflow).not.toContain("--clobber");
  });
});
