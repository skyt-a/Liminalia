import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { addSampleAssets, sampleTemplateDir } from "../src/server/samples.ts";
import { assetRequests, assetRequestsCsv, writeAssetRequests } from "../src/server/asset-requests.ts";
import { placeholderSvg, servePlaceholder } from "../src/server/missing-placeholder.ts";
import { projectFixOf, sceneFile } from "../src/client/fix-actions.ts";
import { freeName } from "../src/client/placeholder-assets.ts";
import { referenceUrl, siteUrl, SITE_URL, STUDIO_PAGE } from "../src/protocol.ts";

/** 初回利用時のオンボーディング補助機能（空プロジェクトへのサンプル素材追加、素材依頼 CSV 出力、欠損画像プレースホルダ、クイックフィックス、公式ドキュメント URL）のテスト。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-onboarding-"));
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** lim new --blank 相当の空プロジェクト状態（素材とキャラクター定義を削除）を作るヘルパー。 */
function blank(): void {
  rmSync(join(dir, "assets"), { recursive: true, force: true });
  rmSync(join(dir, "素材について.txt"), { force: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "cast.json"), JSON.stringify({ speakers: [], cast: {} }));
  rmSync(join(dir, "scenario"), { recursive: true, force: true });
  mkdirSync(join(dir, "scenario"));
  writeFileSync(join(dir, "scenario", "start.lim"), "# start\n　ここから。\n");
}

describe("サンプル素材から追加", () => {
  it("ひな形の CC0 の素材を写し、説明のファイルも置く。同じ名前は写さない", async () => {
    blank();
    expect(sampleTemplateDir()).toBe(TEMPLATE);
    const ws = await StudioWorkspace.open(loadProject(dir));
    const r = addSampleAssets(ws);
    expect(r.added).toContain("backgrounds/hill_dusk.webp");
    expect(r.added).toContain("characters/akari/normal.webp");
    expect(r.added).toContain("bgm/quiet_night.wav");
    expect(r.skipped).toEqual([]);
    expect(existsSync(join(dir, "assets/se/chime.wav"))).toBe(true);
    expect(readFileSync(join(dir, "素材について.txt"), "utf8")).toContain("CC0 1.0");
    // アセットキャッシュが再走査され、追加したサンプル素材が一覧に反映される
    expect(ws.assets().backgrounds).toContain("hill_dusk.webp");
    // 2 回目の実行では既存ファイルを上書きコピーしない
    writeFileSync(join(dir, "assets/backgrounds/hill_dusk.webp"), "mine");
    const again = addSampleAssets(ws);
    expect(again.added).toEqual([]);
    expect(again.skipped).toContain("backgrounds/hill_dusk.webp");
    expect(readFileSync(join(dir, "assets/backgrounds/hill_dusk.webp"), "utf8")).toBe("mine");
  });

  it("原文が英語の作品には、英語の見本の説明（SAMPLE-ASSETS.txt）を置く", async () => {
    blank();
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, languages: ["en"] }));
    const ws = await StudioWorkspace.open(loadProject(dir));
    const r = addSampleAssets(ws);
    expect(r.added).toContain("backgrounds/hill_dusk.webp");
    expect(r.note).toBe("SAMPLE-ASSETS.txt");
    expect(readFileSync(join(dir, "SAMPLE-ASSETS.txt"), "utf8")).toContain("CC0 1.0");
    expect(existsSync(join(dir, "素材について.txt"))).toBe(false);
  });

  it("ひな形が無ければ 404", async () => {
    const ws = await StudioWorkspace.open(loadProject(dir));
    expect(() => addSampleAssets(ws, null)).toThrow("サンプル素材が見つかりません");
  });
});

describe("仮の素材の名前", () => {
  it("使われていれば番号を付ける", () => {
    expect(freeName("placeholder-bg.png", new Set())).toBe("placeholder-bg.png");
    expect(freeName("placeholder-bg.png", new Set(["placeholder-bg.png", "placeholder-bg-2.png"]))).toBe("placeholder-bg-3.png");
  });
});

describe("素材の依頼表", () => {
  it("無い素材、無い差分、収録していないボイスを、初めて使う行と回数と一緒に並べる", async () => {
    const start = join(dir, "scenario/start.lim");
    const lines = readFileSync(start, "utf8").split("\n");
    lines.splice(16, 0, "@bg school_gate.webp", "@chara アカリ crying at=left", "@voice akari_001.ogg", "アカリ「……」", "@bg school_gate.webp");
    writeFileSync(start, lines.join("\n"));
    const ws = await StudioWorkspace.open(loadProject(dir));
    const rows = assetRequests(ws);
    expect(rows.map((r) => [r.kind, r.folder, r.name, r.who ?? "", r.file, r.line, r.count])).toEqual([
      ["asset", "backgrounds", "school_gate.webp", "", "start", 17, 2],
      ["variant", "characters", "crying", "アカリ", "start", 18, 1],
      ["asset", "voice", "akari_001.ogg", "", "start", 19, 1],
    ]);
    expect(rows[0]!.text).toBe("@bg school_gate.webp");
    const csv = assetRequestsCsv(rows, false);
    expect(csv.startsWith("﻿種類,フォルダ,名前,キャラクター,初めて使うファイル,行,その行,使う回数\r\n")).toBe(true);
    expect(csv).toContain("立ち絵の差分,characters,crying,アカリ,start.lim,18,@chara アカリ crying at=left,1\r\n");
    expect(assetRequestsCsv(rows, true)).toContain("Kind,Folder,Name,Character,First used in,Line,Text,Uses");
    // ファイル書き出し時は exports/asset-requests.csv に保存される
    expect(writeAssetRequests(ws, false)).toEqual({ path: "exports/asset-requests.csv", count: 3 });
    expect(readFileSync(join(dir, "exports/asset-requests.csv"), "utf8")).toBe(csv);
  });

  it("カンマや引用符を含む本文は囲む", () => {
    const csv = assetRequestsCsv([{ kind: "asset", folder: "backgrounds", name: "a.png", file: "s", line: 1, text: 'これは"本文",です', count: 1 }], false);
    expect(csv).toContain('"これは""本文"",です"');
  });
});

describe("無い画像の札（プレビューとテストプレイ）", () => {
  const call = (path: string, referer?: string) => {
    const headers: Record<string, string> = {};
    const res = {
      statusCode: 0,
      body: "",
      setHeader: (k: string, v: string) => void (headers[k.toLowerCase()] = v),
      end(b?: string) {
        this.body = b ?? "";
      },
    };
    const req = { method: "GET", url: path, headers: referer ? { referer } : {} } as unknown as IncomingMessage;
    const handled = servePlaceholder(loadProject(dir), req, res as unknown as ServerResponse);
    return { handled, res, headers };
  };

  it("無い背景と立ち絵は、名前を書いた SVG を返す（覚えさせない）", () => {
    const bg = call("/assets/backgrounds/school_gate.webp", "http://localhost:5180/?studio=1");
    expect(bg.handled).toBe(true);
    expect(bg.headers["content-type"]).toBe("image/svg+xml; charset=utf-8");
    expect(bg.headers["cache-control"]).toBe("no-store");
    expect(bg.res.body).toContain('width="1280" height="720"');
    expect(bg.res.body).toContain("backgrounds/school_gate.webp");
    expect(bg.res.body).toContain("素材がありません");
    const fg = call("/assets/characters/%E3%83%A6%E3%82%A4/normal.png");
    expect(fg.res.body).toContain("ユイ/normal.png");
    expect(fg.res.body).toContain('height="648"');
  });

  it("ある素材、音、制作画面そのものの頼み、フォルダの外は返さない", () => {
    expect(call("/assets/backgrounds/hill_dusk.webp").handled).toBe(false);
    expect(call("/assets/bgm/none.ogg").handled).toBe(false);
    expect(call("/assets/backgrounds/none.webp", `http://localhost:5180${STUDIO_PAGE}`).handled).toBe(false);
    expect(call("/assets/backgrounds/../../liminalia.json").handled).toBe(false);
    expect(call("/project/scenario/start.lim").handled).toBe(false);
  });

  it("名前は SVG の中で逃がす。英語の作品は英語", () => {
    expect(placeholderSvg("image", "<a>&.png", { width: 1280, height: 720 }, "en")).toContain("image/&lt;a&gt;&amp;.png");
    expect(placeholderSvg("image", "x.png", { width: 1280, height: 720 }, "en")).toContain("Missing asset");
  });
});

describe("制作画面が実行する直し方", () => {
  it("診断の fixes（勧める順）の中の、キャラクターに追加、シーンを追加の形を受ける", () => {
    expect(projectFixOf({ fixes: [{ kind: "add-speaker", name: "ナゾ" }] })).toEqual({ kind: "add-speaker", name: "ナゾ" });
    expect(projectFixOf({ fixes: [{ kind: "replace", find: "a", with: "b" }, { kind: "add-label", file: "part/two", label: "after" }] })).toEqual({ kind: "add-label", file: "part/two", label: "after" });
    // テキスト置換フィックスや識別子として不正な名前を含むフィックスはプロジェクト一括修正の対象外とする
    expect(projectFixOf({ fix: { kind: "replace", find: "a", with: "b" } })).toBeNull();
    expect(projectFixOf({ fixes: [{ kind: "add-speaker", name: "空白 あり" }] })).toBeNull();
    expect(projectFixOf({ fixes: [{ kind: "add-label", file: "start", label: "a#b" }] })).toBeNull();
    expect(projectFixOf({})).toBeNull();
  });

  it("シーンを追加する先は file（.lim は外す）。空なら診断のファイル", () => {
    expect(sceneFile({ kind: "add-label", label: "x", file: "" }, { file: "start" })).toBe("start");
    expect(sceneFile({ kind: "add-label", label: "x", file: "epilogue" }, { file: "start" })).toBe("epilogue");
    expect(sceneFile({ kind: "add-label", label: "x", file: "epilogue.lim" }, { file: "start" })).toBe("epilogue");
  });
});

describe("サイトへのリンク", () => {
  it("サイトの URL は一か所、英語の表示は /en の下", () => {
    expect(SITE_URL).toBe("https://liminalia.skyta.dev");
    expect(siteUrl("/guide/")).toBe("https://liminalia.skyta.dev/guide/");
    expect(siteUrl("/guide/", "en")).toBe("https://liminalia.skyta.dev/en/guide/");
    expect(referenceUrl("scene-change", "en")).toBe("https://liminalia.skyta.dev/en/reference/scene-change/");
  });

  it("ひな形の頭のコメントはサイトを指す", () => {
    const head = readFileSync(join(TEMPLATE, "scenario/start.lim"), "utf8").split("\n").slice(0, 4).join("\n");
    expect(head).toContain(`${SITE_URL}/tutorial/`);
    expect(readdirSync(TEMPLATE)).toContain("gitignore");
  });
});
