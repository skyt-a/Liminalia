import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { servedFile } from "../serve-path.ts";

/**
 * 開発サーバーの静的ファイル配信パス解決（serve-path.ts）を検証する。
 * 隠しディレクトリや配信ルート外へのアクセスを拒否し、制限モード（restricted）ではシンボリックリンク解決後の実体がプロジェクト内にあるファイルのみを許可する。
 */
describe("開発サーバーの配る口", () => {
  let work: string;
  let root: string;
  let outside: string;
  beforeEach(() => {
    work = realpathSync.native(mkdtempSync(join(tmpdir(), "liminalia-serve-")));
    root = join(work, "game");
    outside = join(work, "outside");
    mkdirSync(join(root, "lang", ".dot"), { recursive: true });
    mkdirSync(join(root, "assets", "images"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, "lang", "en.json"), "{}");
    writeFileSync(join(root, "lang", "notes.txt"), "x");
    writeFileSync(join(root, "lang", ".dot", "secret"), "secret");
    writeFileSync(join(root, "lang", ".hidden.json"), "{}");
    writeFileSync(join(root, "assets", "images", "a.png"), "");
    writeFileSync(join(outside, "secret.json"), "{}");
    writeFileSync(join(outside, "b.png"), "");
    // プロジェクト内のパス名からプロジェクト外のディレクトリ・ファイルを指すシンボリックリンク
    symlinkSync(outside, join(root, "assets", "images", "linked"));
    symlinkSync(join(outside, "secret.json"), join(root, "lang", "fr.json"));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it("置き場の中のファイルを配る（? のあとは見ない）", () => {
    expect(servedFile("/en.json?t=1", join(root, "lang"), { exts: [".json"] })).toBe(join(root, "lang", "en.json"));
    expect(servedFile("/images/a.png", join(root, "assets"))).toBe(join(root, "assets", "images", "a.png"));
    expect(servedFile("/", join(root, "lang", "en.json"), { single: true })).toBe(join(root, "lang", "en.json"));
  });

  it(". で始まる区切り、置き場の外、NUL と \\、読めない % は断る", () => {
    const dir = join(root, "lang");
    for (const url of ["/.dot/secret", "/%2Edot/secret", "/.hidden.json", "/../../outside/secret.json", "/..%2F..%2Foutside%2Fsecret.json", "/en.json%00", "/..\\..\\outside\\secret.json", "/%E0%A4%A", "/"]) {
      expect(servedFile(url, dir), url).toBeNull();
    }
  });

  it("拡張子を絞った置き場は、その拡張子だけ", () => {
    expect(servedFile("/notes.txt", join(root, "lang"), { exts: [".json"] })).toBeNull();
    expect(servedFile("/notes.txt", join(root, "lang"))).toBe(join(root, "lang", "notes.txt"));
  });

  it("制限付き（confine）では、リンクをたどった実体が作品の外のものを断る。制限なしは今までどおりリンクをたどる", () => {
    expect(servedFile("/images/linked/b.png", join(root, "assets"), { confine: root })).toBeNull();
    expect(servedFile("/fr.json", join(root, "lang"), { exts: [".json"], confine: root })).toBeNull();
    expect(servedFile("/images/a.png", join(root, "assets"), { confine: root })).toBe(join(root, "assets", "images", "a.png"));
    expect(servedFile("/images/linked/b.png", join(root, "assets"))).toBe(join(root, "assets", "images", "linked", "b.png"));
  });

  it("制限付きで置き場そのものが作品の外へのリンクでも、中のファイルを配らない", () => {
    symlinkSync(outside, join(root, "data"));
    expect(servedFile("/secret.json", join(root, "data"), { confine: root })).toBeNull();
  });
});
