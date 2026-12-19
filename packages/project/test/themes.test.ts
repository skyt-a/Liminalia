import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UI_THEMES } from "@liminalia/lang";
import { copyUiThemeAssets, listUiThemes } from "../src/index.ts";

describe("作品のテーマ", () => {
  const dirs: string[] = [];
  const project = () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-themes-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("themes/<id>/theme.json を一覧に足し、同じ名前なら作品のものを使う", () => {
    const dir = project();
    expect(listUiThemes(dir).map((t) => t.id)).toEqual(UI_THEMES.map((t) => t.id));
    for (const [id, name] of [["mine", "自作"], ["washi", "作品の和紙"]] as const) {
      mkdirSync(join(dir, "themes", id), { recursive: true });
      writeFileSync(join(dir, "themes", id, "theme.json"), JSON.stringify({ name, ui: { message: { background: "#123456" } } }));
    }
    const themes = listUiThemes(dir);
    expect(themes.filter((t) => t.id === "washi").map((t) => t.name)).toEqual(["作品の和紙"]);
    expect(themes.find((t) => t.id === "mine")).toMatchObject({ name: "自作", nameEn: "自作", local: true, ui: { message: { background: "#123456" } } });
  });

  it("素材を assets/images/themes/<id>/ へ写す（用意したものも作品のものも）", () => {
    const dir = project();
    const mansion = UI_THEMES.find((t) => t.id === "mansion")!;
    copyUiThemeAssets(dir, mansion);
    expect(readFileSync(join(dir, "assets/images/themes/mansion/frame.svg"), "utf8")).toContain("<svg");
    mkdirSync(join(dir, "themes/mine/assets"), { recursive: true });
    writeFileSync(join(dir, "themes/mine/assets/a.svg"), "<svg/>");
    writeFileSync(join(dir, "themes/mine/theme.json"), "{}");
    copyUiThemeAssets(dir, listUiThemes(dir).find((t) => t.id === "mine")!);
    expect(existsSync(join(dir, "assets/images/themes/mine/a.svg"))).toBe(true);
  });
});

/**
 * プロジェクト内のテーマフォルダやアセットがプロジェクト外へのシンボリックリンクになっている場合に、
 * 外部テーマを一覧に含めず、外部ファイルやリンクをアセットへコピーせず、コピー先がリンクでも外部へ書き込まないことを検証する。
 */
describe("作品のテーマとリンク", () => {
  const dirs: string[] = [];
  const temp = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), `liminalia-themes-${name}-`));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** プロジェクト外のダミー領域（テーマ形式のフォルダと機密ファイルを配置）。 */
  const outsideTheme = () => {
    const outside = temp("outside");
    mkdirSync(join(outside, "assets"), { recursive: true });
    writeFileSync(join(outside, "theme.json"), JSON.stringify({ name: "外のテーマ" }));
    writeFileSync(join(outside, "assets", "secret.svg"), "外のファイル");
    return outside;
  };
  const ids = (dir: string) => listUiThemes(dir).filter((t) => t.local).map((t) => t.id);

  it("themes、テーマのフォルダ、theme.json が外へのリンクなら並べない（作品の中を指すリンクは並べる）", () => {
    const outside = outsideTheme();
    const a = temp("a");
    symlinkSync(outside, join(a, "themes"), "dir");
    expect(ids(a)).toEqual([]);
    const b = temp("b");
    mkdirSync(join(b, "themes", "own"), { recursive: true });
    symlinkSync(outside, join(b, "themes", "linked"), "dir");
    writeFileSync(join(b, "themes", "own", "theme.json"), "{}");
    mkdirSync(join(b, "themes", "file"));
    symlinkSync(join(outside, "theme.json"), join(b, "themes", "file", "theme.json"), "file");
    mkdirSync(join(b, "shared"));
    writeFileSync(join(b, "shared", "theme.json"), "{}");
    symlinkSync(join(b, "shared"), join(b, "themes", "inner"), "dir");
    expect(ids(b)).toEqual(["inner", "own"]);
  });

  it("作品のテーマの素材のフォルダが外へのリンクなら、何も写さずに断る", () => {
    const outside = outsideTheme();
    const dir = temp("p");
    mkdirSync(join(dir, "themes", "mine"), { recursive: true });
    writeFileSync(join(dir, "themes", "mine", "theme.json"), "{}");
    symlinkSync(join(outside, "assets"), join(dir, "themes", "mine", "assets"), "dir");
    const mine = listUiThemes(dir).find((t) => t.id === "mine")!;
    expect(() => copyUiThemeAssets(dir, mine)).toThrow(/フォルダの外を指すリンク/);
    expect(existsSync(join(dir, "assets"))).toBe(false);
  });

  it("素材の中のリンク（ファイルもフォルダも）は写さず、実際のファイルだけを写す", () => {
    const outside = outsideTheme();
    const dir = temp("p");
    mkdirSync(join(dir, "themes", "mine", "assets", "sub"), { recursive: true });
    writeFileSync(join(dir, "themes", "mine", "theme.json"), "{}");
    writeFileSync(join(dir, "themes", "mine", "assets", "own.svg"), "<svg/>");
    writeFileSync(join(dir, "themes", "mine", "assets", "sub", "deep.svg"), "<svg/>");
    symlinkSync(join(outside, "assets", "secret.svg"), join(dir, "themes", "mine", "assets", "secret.svg"), "file");
    symlinkSync(join(outside, "assets"), join(dir, "themes", "mine", "assets", "outer"), "dir");
    copyUiThemeAssets(dir, listUiThemes(dir).find((t) => t.id === "mine")!);
    const to = join(dir, "assets", "images", "themes", "mine");
    expect(readdirSync(to).sort()).toEqual(["own.svg", "sub"]);
    expect(lstatSync(join(to, "sub", "deep.svg")).isFile()).toBe(true);
  });

  it("写す先（assets/images や themes/<id>）が外へのリンクなら、外へ書かずに断る", () => {
    for (const at of ["assets/images", "assets/images/themes/mansion"]) {
      const outside = temp("outside");
      const dir = temp("p");
      mkdirSync(join(dir, at, ".."), { recursive: true });
      symlinkSync(outside, join(dir, at), "dir");
      expect(() => copyUiThemeAssets(dir, UI_THEMES.find((t) => t.id === "mansion")!)).toThrow(/フォルダの外を指すリンク/);
      expect(readdirSync(outside)).toEqual([]);
    }
  });
});
