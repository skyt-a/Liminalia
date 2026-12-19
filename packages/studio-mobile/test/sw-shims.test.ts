import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { build, type Plugin } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { configSchema } from "@liminalia/project";
import { swBuildOptions } from "../scripts/sw-options.ts";
import { MiniBuffer } from "../src/shims/buffer.ts";

/**
 * モバイル / ブラウザ版 Service Worker における Node.js 代替モジュール（src/shims）の網羅性テスト。
 * Studio 開発サーバー（packages/studio/src/server など）が名前付き import する関数は esbuild ビルド時に検証されるが、
 * Buffer のメソッド呼び出しや import.meta.url 起点のファイル読み込みはビルドも型チェックも通過して実行時に初めて失敗し得る
 * （過去にアセット上書き時の Buffer.prototype.equals 不足による 500 エラーや、JSON Schema 読み込み失敗による未知項目検出漏れが発生）。
 * 本番と同じ esbuild 設定でバンドル対象となる全ソースファイルを収集して静的検査する。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
let files: { path: string; text: string }[] = [];

/** esbuild 設定にディスクから読み込んだファイルパスを記録するプラグインを追加する（onLoad で差し替えられた仮想モジュールは除外）。 */
function withRecorder(options: ReturnType<typeof swBuildOptions>, read: Set<string>): ReturnType<typeof swBuildOptions> {
  const recorder: Plugin = { name: "record", setup: (b) => b.onLoad({ filter: /.*/ }, (a) => void read.add(a.path)) };
  return { ...options, plugins: [...(options.plugins ?? []), recorder] };
}

beforeAll(async () => {
  const read = new Set<string>();
  const result = await build({ ...withRecorder(swBuildOptions("test"), read), absWorkingDir: ROOT, write: false, metafile: true, minify: false, logLevel: "silent" });
  files = Object.keys(result.metafile!.inputs)
    .filter((f) => f.startsWith("packages/") && !f.includes("/node_modules/") && !f.startsWith("packages/studio-mobile/src/shims/") && /\.[cm]?[jt]s$/.test(f) && read.has(join(ROOT, f)))
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}, 120_000);

/** Node.js の Buffer が持ち Uint8Array にはないメソッド名一覧を抽出する（MiniBuffer は Uint8Array を継承するため差分のみ不足し得る）。 */
const ownNames = (of: object, base: object[]) => {
  const inherited = new Set(base.flatMap((b) => Object.getOwnPropertyNames(b)));
  return Object.getOwnPropertyNames(of).filter((n) => !inherited.has(n) && typeof (of as Record<string, unknown>)[n] === "function");
};
const BUFFER_METHODS = ownNames(Buffer.prototype, [Uint8Array.prototype, Object.getPrototypeOf(Uint8Array.prototype), Object.prototype]);
const BUFFER_STATICS = ownNames(Buffer, [Uint8Array, Object.getPrototypeOf(Uint8Array), Function.prototype]);

/**
 * Buffer 固有メソッドと同名だが Buffer 以外のオブジェクトに対するメソッド呼び出しの許可リスト（ストリームの .write、Intl.Collator の .compare など）。
 * メソッド名ごとに使用を許可する理由を記載し、未登録メソッドが呼ばれていれば MiniBuffer への実装を要求する。
 */
const NOT_BUFFER: Readonly<Record<string, string>> = {
  write: "作業場（ws.write）、作品のデータ（data.write）、ストリーム（res.write）の書き込みと同じ名前。Buffer に文字を書く write は使わない",
};

/** import.meta.url の使用を許可するファイルと理由の一覧（Service Worker バンドル内では "file:///sw.js" となり相対ファイル読み込みが失敗するため）。 */
const META_URL: Readonly<Record<string, string>> = {
  "packages/project/src/index.ts": "STD_PLUGIN の createRequire だけ。スマホ版の createRequire は /__packages/ のパスを返す（shims/node-misc.ts）",
  "packages/studio/src/server/catalog.ts": "リポジトリの catalog を探すだけで、無ければ一覧は空",
  "packages/studio/src/server/samples.ts": "ひな形の場所を探すだけで、無ければ null（スマホ版はひな形の素材を写さない）",
  "packages/studio/src/server/index.ts": "制作画面のページの場所を、ページを返すときに探すだけ。file: でなければ null（スマホ版は自分の studio.html を配る）",
  "packages/studio/src/server/playtest/runner.ts": "Node でのみ読書メモの MCP を探す。Service Worker では process の確認で先に戻る",
  "packages/studio/src/server/character/memory.ts": "Node でのみ過去記憶の MCP を用意する。Service Worker では process.versions?.node の確認で先に戻る",
};

describe("スマホ版の Service Worker の shim", () => {
  it("束に届くファイルを集められる", () => {
    expect(files.some((f) => f.path === "packages/studio/src/server/file-undo.ts")).toBe(true);
    expect(BUFFER_METHODS).toContain("equals");
  });

  it("MiniBuffer の equals は中身で比べる", () => {
    const a = MiniBuffer.from("あいう");
    expect(a.equals(MiniBuffer.from("あいう"))).toBe(true);
    expect(a.equals(new Uint8Array(a))).toBe(true);
    expect(a.equals(MiniBuffer.from("あいえ"))).toBe(false);
    expect(a.equals(MiniBuffer.from("あい"))).toBe(false);
  });

  it("束に届くファイルが呼ぶ Buffer の関数は、どれも MiniBuffer にある", () => {
    const missing: string[] = [];
    for (const { path, text } of files) {
      for (const m of text.matchAll(/\bBuffer\.(\w+)\s*\(/g)) {
        if (BUFFER_STATICS.includes(m[1]!) && typeof (MiniBuffer as unknown as Record<string, unknown>)[m[1]!] !== "function") missing.push(`${path}: Buffer.${m[1]}`);
      }
      for (const name of BUFFER_METHODS) {
        if (!new RegExp(`\\.${name}\\s*\\(`).test(text) || NOT_BUFFER[name]) continue;
        if (typeof (MiniBuffer.prototype as unknown as Record<string, unknown>)[name] !== "function") missing.push(`${path}: .${name}()`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("設定の Schema は、組み立てで中に書いたものを Node と同じ形で返す", async () => {
    const entry = `import { configSchema } from ${JSON.stringify(join(ROOT, "packages/project/src/config-schema.ts"))};\nglobalThis.out = ["liminalia", "cast", "lang"].map((n) => configSchema(n));`;
    const { entryPoints: _, ...options } = swBuildOptions("test");
    const r = await build({ ...options, stdin: { contents: entry, resolveDir: ROOT, loader: "ts" }, write: false, minify: false, logLevel: "silent" });
    const context: { out?: unknown[] } = {};
    runInNewContext(r.outputFiles![0]!.text, context);
    expect(context.out).toEqual([configSchema("liminalia"), configSchema("cast"), configSchema("lang")]);
  });

  it("import.meta.url を使うのは、スマホ版で困らないと確かめたファイルだけ", () => {
    const used = files.filter((f) => f.text.includes("import.meta.url")).map((f) => f.path);
    expect(used.filter((p) => !META_URL[p])).toEqual([]);
  });
});
