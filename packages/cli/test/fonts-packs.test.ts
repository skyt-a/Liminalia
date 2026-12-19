import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { projectCharacters } from "../src/fonts.ts";

/**
 * フォントのサブセット化（build.subsetFonts）で保持する文字集合に、拡張パック（packs/<フォルダ>/）内のシナリオ・翻訳・データファイルの文字も含まれることを検証する。
 * ビルド成果物には全パックが含まれるため、パック内の文字がサブセットから漏れるとフォールバックフォントで表示されてしまう。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-fonts-packs-"));
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("書体の切り詰めとパック", () => {
  it("パックの台本、訳、データにだけある字も残す", () => {
    const pack = join(dir, "packs", "extra");
    for (const sub of ["scenario", "lang", "data"]) mkdirSync(join(pack, sub), { recursive: true });
    writeFileSync(join(pack, "pack.json"), JSON.stringify({ id: "extra", title: "おまけ" }));
    // 本体側には出現しない文字（鬱、麒、麟）をパック内に配置する
    writeFileSync(join(pack, "scenario", "bonus.lim"), "# bonus\nアカリ「鬱」\n");
    writeFileSync(join(pack, "lang", "en.json"), JSON.stringify({ language: "en", lines: { "bonus:l0": { source: "x", text: "麒" } } }));
    writeFileSync(join(pack, "data", "notes.json"), JSON.stringify({ title: "麟" }));
    const chars = projectCharacters(loadProject(dir));
    for (const c of ["鬱", "麒", "麟"]) expect(chars, c).toContain(c);
  });
});
