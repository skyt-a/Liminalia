import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPackage } from "@electron/asar";
import { parseAst } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { engineBundle } from "../src/commands/size.ts";
import { docHelpers, squeezeTemplates, stripDocs } from "../src/strip-docs.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
/**
 * エンジンバンドル（テンプレートプロジェクトをビルドした際の engine/*.js, *.css）のうち、初期ロード対象チャンクの gzip 圧縮サイズ上限（バジェット）。
 * 上限を超えるとテストが失敗する。新機能追加などで妥当なサイズ増加がある場合は、内訳（scripts/bundle-breakdown.mjs）を確認したうえで上限を引き上げる。
 */
// 2026-11-07: ランタイムで不要な構文チェック・サンプル定義・英語コマンド表を除外（244 KB → 231 KB）、クラッシュ記録・統計確認・常設ボタン・立ち絵拡張フック等を追加（230.4 KB）→ 初期上限 240 KB
// 2026-11-08: 標準コマンドの描画処理を遅延チャンクへ分離（未使用時は初期ロード 222 KB、全チャンク合計 247 KB → 全体上限 260 KB）
// 2026-11-09: v0.4.0 でセーブ/ロード・履歴・タイトル・コンフィグ画面を HTML テンプレート化するにあたり全体上限を 270 KB に更新（初期 226.7 KB / 全体 261.6 KB）
// 2026-11-22: @define / @with ブロック内ラベルへのジャンプ時エラー検出を追加（全体 270.1 KB → 全体上限 272 KB）
// 2026-11-27: 初期ロード対象が 240.0 KB（245,790 B）で上限を 30 B 超過したため、初期上限を 248 KB に更新
// 2026-12-09: セーブ移行処理に加え、立ち絵アクション（@chara-act / @chara-act-off）と @keyframe の区間別 ease= を追加（初期 248.2 KB → 初期上限 252 KB）
// 2026-12-19: 空気感演出（@atmosphere）、背景・立ち絵色調プリセット拡充、テーマ装飾 CSS 変数と縦型レイアウト調整を追加（初期 258.2 KB → 初期上限 260 KB）
const ENGINE_GZIP_BUDGET = 260 * 1024;
/** 全チャンク合計（遅延ロードチャンクを含む全 engine/*.js, *.css の個別 gzip 合計）のサイズ上限。 */
// 2026-11-22: @liminalia/sdk をインターフェースのみに分離し、web/index.ts で描画コンポーネントを SDK へ登録する構成にしたため未使用描画コードもバンドルに残り 273.2 KB → 上限 276 KB
// 2026-11-27: 全体サイズが 279.8 KB（286,490 B）となっていたため上限を 284 KB に更新
// 2026-12-09: セーブデータの scenes 移行、ラベル境界フォールバック、端末別シャードの単調マージ保護などを追加し 287.1 KB → 上限 292 KB
// 2026-12-11: 画面スクリプトの api.perform、セーブ画面モード切替、フォント選択、確認ダイアログ種別ごとの省略設定、カーソル自動非表示時間などを追加し 292.3 KB → 上限 294 KB
// 2026-12-19: 上記 @atmosphere・色調・テーマ装飾追加に伴い全体 301.4 KB → 上限 304 KB
const ENGINE_ALL_GZIP_BUDGET = 304 * 1024;

const strip = (code: string, table = false) => stripDocs(code, parseAst(code), table);

describe("書き出すエンジンから命令の説明文を外す", () => {
  it("命令の表は説明、例、探す言葉を空にし、名前、型、既定の値と実行の中身は残す", () => {
    const code = `const duration = (doc, def) => ({ type: { kind: "duration" }, default: def, doc });
export const COMMANDS = [{
  name: "bg",
  summary: "背景を切り替える",
  summaryEn: \`Change\`,
  positional: ["image"],
  params: { image: { type: { kind: "asset" }, required: true, doc: "背景の画像" }, fade: duration("切り替える時間", "500ms"), text: t.text("見せる文字", ""), mode: t.enum(["a", "b"], "動き", "a") },
  example: "@bg a.png",
  keywords: ["背景", "場面"],
  preview: { lines: ["@bg {bg}"], reset: ["@bg {bg2}"] },
  run(args) { return { summary: args.summary, message: "実行の中の文" }; },
}];`;
    const out = strip(code);
    expect(out).not.toMatch(/背景を切り替える|Change|背景の画像|切り替える時間|見せる文字|動き|@bg a.png|場面|\{bg\}/);
    expect(out).toContain('name: "bg"');
    expect(out).toContain('positional: ["image"]');
    expect(out).toContain('default: def, doc })');
    expect(out).toContain('duration("", "500ms")');
    expect(out).toContain('t.enum(["a", "b"], "", "a")');
    expect(out).toContain('message: "実行の中の文"');
    expect(out).toContain("summary: args.summary");
    // 変換後のコードが構文エラーなく JS としてパースできること
    expect(() => parseAst(out)).not.toThrow();
  });

  it("説明と見出しの引数を持つ部品（function の宣言も）と、中に式のある説明も外す", () => {
    const code = `function filterParam(doc, required = false) { return { filter: { type: { kind: "enum" }, doc: \`\${doc}（muffled こもった音）\` } }; }
const L = (label, labelEn, doc, docEn) => ({ label, labelEn, doc, docEn });
export const SPEC = { params: { ...filterParam("このボイスのフィルター") }, data: d.record({ x: d.string(L("見出し", "Label", "説明", "Doc")) }), key: t.dataKey(FILE, "places", "場所の名前") };`;
    const out = strip(code);
    expect(out).not.toMatch(/こもった音|このボイスのフィルター|見出し|Label|説明|"Doc"|場所の名前/);
    expect(out).toContain('"places"');
    expect(() => parseAst(out)).not.toThrow();
  });

  it("説明にしか使わない引数を持つ部品と、ほかのファイルから読んだ説明の部品の引数も外す", () => {
    // registry-play.ts の soundFilterParam(doc) を registry.ts がインポートし、説明文の断片を渡すパターン
    const play = `export function soundFilterParam(doc, required = false) { return { filter: { doc: \`\${doc}（muffled）\` } }; }`;
    const exported = docHelpers(parseAst(play)).exported;
    expect([...exported]).toEqual([["soundFilterParam", [0]]]);
    const code = `import { soundFilterParam } from "./registry-play.ts";
const soundFilterParams = (what) => ({ ...soundFilterParam(\`\${what}に掛ける音のフィルター\`) });
const targetParams = (what, layers) => ({ name: t.string(\`\${what}対象の名前\`), layer: t.enum(layers, \`\${what}レイヤー\`) });
const kept = (what) => ({ name: what, doc: \`\${what}の説明\` });
export const SPEC = { params: { ...soundFilterParams("効果音"), ...targetParams("動かす", LAYERS), ...kept("残す名前") } };`;
    const out = stripDocs(code, parseAst(code), false, (source) => (source === "./registry-play.ts" ? exported : undefined));
    expect(out).not.toMatch(/に掛ける音のフィルター|効果音|対象の名前|動かす|レイヤー|の説明/);
    // 説明文以外にも使われる引数（kept の name）や、説明文ではない引数（layers）は維持されること
    expect(out).toContain('kept("残す名前")');
    expect(out).toContain('targetParams("", LAYERS)');
    expect(() => parseAst(out)).not.toThrow();
  });

  it("英語の表は、export した表を中身ごと空にし、ほかの値の文字列もすべて外す", () => {
    const out = strip(`const FADE = "Fade-in time";\nconst SHARED = { fade: FADE };\nexport const EN = { bg: { summary: "Change the background", params: { fade: FADE, image: "Background image" }, keywords: ["background"] } };\nexport function f(t) { return t[0]; }`, true);
    expect(out).not.toMatch(/Fade-in time|Change the background|Background image|background"/);
    expect(out).toContain("export const EN = {}");
    // export されていないオブジェクトは内部の文字列リテラルのみ空にし、関数定義は維持する
    expect(out).toContain("const SHARED = { fade: FADE }");
    expect(out).toContain('const FADE = ""');
    expect(out).toContain("export function f(t) { return t[0]; }");
    expect(() => parseAst(out)).not.toThrow();
  });
});

describe("書き出すエンジンの、標準の画面のテンプレート", () => {
  it("要素の間の、改行を含む空白だけを外す（文の中の空白と、改行の無い空白は残す）", () => {
    const code = "const T = `<template data-part=\"screen\">\n<div class=\"a\">\n  <b>名前</b> <i>説明</i>\n  <p>二つ\n目</p>\n</div>\n</template>\n`;";
    expect(squeezeTemplates(code)).toBe("const T = `<template data-part=\"screen\"><div class=\"a\"><b>名前</b> <i>説明</i><p>二つ\n目</p></div></template>\n`;");
  });
});

describe("エンジンの束の大きさ", { timeout: 300_000 }, () => {
  let root: string;
  let web: string;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "liminalia-engine-bundle-"));
    cpSync(TEMPLATE, join(root, "game"), { recursive: true });
    // CLI 実行時と同じく別プロセスでビルドする（開発サーバー設定やプラグインを tsx 経由で読み込むため）
    const r = spawnSync(process.execPath, [LIM, "build", join(root, "game"), "browser", "--no-verify", "--no-import"], { encoding: "utf8", timeout: 280_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    web = join(root, "game", "dist", "browser", "hoshi_wo_matsu_oka");
  }, 300_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it(`ひな形の作品のエンジンの束は、遊び始める前に読むものが gzip で ${ENGINE_GZIP_BUDGET / 1024} KB まで、すべてで ${ENGINE_ALL_GZIP_BUDGET / 1024} KB まで。命令の説明文は入らない`, () => {
    const engine = engineBundle(web)!;
    expect(engine.files).toBeGreaterThan(0);
    expect(engine.initial.files).toBeGreaterThan(0);
    expect(engine.initial.gzip, `遊び始める前に読むエンジンの束が gzip で ${Math.round(engine.initial.gzip / 1024)} KB になった`).toBeLessThanOrEqual(ENGINE_GZIP_BUDGET);
    expect(engine.gzip, `エンジンの束が gzip で ${Math.round(engine.gzip / 1024)} KB になった`).toBeLessThanOrEqual(ENGINE_ALL_GZIP_BUDGET);
    // 標準コマンドの描画コンポーネントのうち、テンプレートプロジェクトで未使用のもの（図鑑など）は初期チャンクに含めない
    expect(engine.initial.bytes).toBeLessThan(engine.bytes);
    // 標準画面テンプレート（メニュー、選択肢など）は初回表示時に遅延ロードする別チャンクに分離し、確認ダイアログのみ初期チャンクに含める
    const page = readFileSync(join(web, "index.html"), "utf8");
    const files = readdirSync(join(web, "engine"));
    const lazy = files.filter((f) => /^lazy-screens-[\w-]+\.js$/.test(f));
    expect(lazy).toHaveLength(1);
    // セーブ/ロード、履歴、タイトル、コンフィグの各画面テンプレートも同じ遅延ロードチャンクに含まれること
    const lazyCode = readFileSync(join(web, "engine", lazy[0]!), "utf8");
    const core = files.filter((f) => /^core-[\w-]+\.js$/.test(f)).map((f) => readFileSync(join(web, "engine", f), "utf8")).join("\n");
    for (const mark of ['class="lm-screen lm-menu"', 'class="lm-screen lm-saveload"', 'class="lm-screen lm-backlog"', 'class="lm-title-menu"', 'class="lm-screen lm-config"']) {
      expect(lazyCode, mark).toContain(mark);
      expect(core, mark).not.toContain(mark);
    }
    expect(core).toContain('class="lm-dialog-backdrop"');
    // 標準画面テンプレート（@liminalia/screens）は要素間の改行・インデントを除去してバンドルされること
    expect(lazyCode).toContain('<div class="lm-screen lm-menu"><div class="lm-menu-panel">');
    expect(lazyCode).not.toMatch(/class="lm-screen lm-menu">\s*\n/);
    expect(page).not.toContain("lazy-screens");
    const js = readdirSync(join(web, "engine"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(web, "engine", f), "utf8"))
      .join("\n");
    for (const doc of ["背景を切り替える", "Change the background", "チャットアプリ風の画面を開く", "@chat-open ユイ me=ソウ"]) expect(js, doc).not.toContain(doc);
    // コマンド名自体はバンドル内に残ること
    expect(js).toContain("chat-open");
  });

  it("デスクトップ版の app.asar の中の束も数える", async () => {
    const src = join(root, "app-src");
    mkdirSync(join(src, "web", "engine"), { recursive: true });
    writeFileSync(join(src, "web", "engine", "index-a.js"), "x".repeat(1000));
    writeFileSync(join(src, "main.cjs"), "");
    const app = join(root, "Game", "resources");
    mkdirSync(app, { recursive: true });
    await createPackage(src, join(app, "app.asar"));
    expect(engineBundle(join(root, "Game"))).toMatchObject({ bytes: 1000, files: 1 });
  });
});
