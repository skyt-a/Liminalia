import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import subsetFont from "subset-font";
import { plainText, type Inline, type Statement } from "@liminalia/lang";
import { projectPacks, projectPackScripts, projectScripts, type Project } from "@liminalia/project";
import { webDir } from "./engine-paths.ts";

/**
 * プロジェクト内で実際に使用されている文字のみを残すフォントサブセット化モジュール（build.subsetFonts）。
 * サブセットに含める文字集合:
 * - 常時保持する基本文字: ASCII、ひらがな、カタカナ、全角英数字・記号、約物（プレイヤーの名前入力等で使用される文字）
 * - シナリオの本文・話者名・選択肢、data/*.json、翻訳ファイル（lang/*.json）、liminalia.json 内の文字列（おまけタイトルなど）
 * - プロジェクト導入プラグインのソースコード（UI 文言）およびエンジン標準システム画面の UI 文言
 * - build.subsetFonts.text で明示的に追加指定された文字
 * 生成したサブセットフォントは .liminalia/build-cache/fonts にキャッシュし、フォントファイルと対象文字集合が変わらなければ再利用する。
 */
export interface FontSubsetOptions {
  /** サブセット化対象のフォントファイル一覧（assets ディレクトリからの相対パス。例: "others/fonts/a.otf"）。 */
  files: string[];
  /** 追加でサブセットに含める文字列。 */
  text?: string;
}

const ALWAYS = (() => {
  let s = "";
  const range = (a: number, b: number) => {
    for (let c = a; c <= b; c++) s += String.fromCodePoint(c);
  };
  range(0x20, 0x7e); // ASCII 印字可能文字
  range(0x3000, 0x30ff); // 全角記号、ひらがな、カタカナ
  range(0xff01, 0xff9f); // 全角英数字・記号、半角カタカナ
  range(0x2010, 0x2027); // ダッシュ、三点リーダー（…）、二点リーダー（‥）などの一般句読点
  return s;
})();

/** プロジェクト全体で使用される文字を重複なく収集して連結文字列として返す。 */
export function projectCharacters(project: Project, extra = ""): string {
  const chars = new Set<string>([...ALWAYS, ...extra]);
  const add = (s: string) => {
    for (const c of s) chars.add(c);
  };
  const visit = (body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "say") {
        add(s.speaker);
        add(plainText(s.content));
      } else if (s.kind === "prose") add(plainText(s.content));
      else if (s.kind === "choice") for (const o of s.options) add(plainText(o.content as Inline[]));
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  // 本体および全パックのシナリオ（ビルド成果物にはプロジェクトの全パックが含まれるため）
  for (const { script, text } of [...projectScripts(project).values(), ...projectPackScripts(project).flatMap((p) => [...p.scripts.values()])]) {
    visit(script.body);
    // コマンドパラメータ内の文字列（@layer-text, @dialog など）も漏らさず拾う
    for (const line of text.split("\n")) if (line.trimStart().startsWith("@")) add(line);
  }
  const addFiles = (dir: string, exts: RegExp) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) addFiles(path, exts);
      else if (exts.test(e.name) && statSync(path).size < 8 * 1024 * 1024) add(readFileSync(path, "utf8"));
    }
  };
  addFiles(project.paths.data, /\.json$/i);
  addFiles(project.paths.lang, /\.json$/i);
  // パック内のデータ、翻訳、キャスト、および pack.json 内のタイトル文字列など
  for (const pack of projectPacks(project)) addFiles(pack, /\.json$/i);
  add(readFileSync(join(project.root, "liminalia.json"), "utf8"));
  // プロジェクト固有プラグインのソースコード内の UI 文言（先頭の標準コマンドプラグインは除外）
  for (const dir of project.plugins.slice(1)) addFiles(join(dir, "src"), /\.(ts|js|mjs|css|html|json)$/i);
  // エンジン標準システム画面の文言定義ファイル
  addFiles(join(webDir(), "src/system"), /^strings.*\.ts$/);
  return [...chars].join("");
}

/** 指定フォントをサブセット化して assetsDir 内のファイルを置換し、各ファイルの処理前後のバイト数を返す。 */
export async function subsetFonts(project: Project, assetsDir: string, o: FontSubsetOptions, cache = join(project.root, ".liminalia", "build-cache", "fonts")): Promise<{ file: string; before: number; after: number }[]> {
  const text = projectCharacters(project, o.text ?? "");
  mkdirSync(cache, { recursive: true });
  const out: { file: string; before: number; after: number }[] = [];
  for (const rel of o.files) {
    const path = join(assetsDir, rel);
    if (!existsSync(path)) throw new Error(`サブセット化対象のフォントが見つかりません: ${rel}`);
    const font = readFileSync(path);
    const ext = extname(rel).toLowerCase();
    const format = ext === ".woff2" ? "woff2" : ext === ".woff" ? "woff" : "sfnt";
    const key = createHash("sha1").update(font).update(text).update(format).digest("hex");
    const cached = join(cache, `${key}${ext}`);
    const small = existsSync(cached) ? readFileSync(cached) : await subsetFont(font, text, { targetFormat: format });
    if (!existsSync(cached)) writeFileSync(cached, small);
    writeFileSync(path, small);
    out.push({ file: rel, before: font.length, after: small.length });
  }
  return out;
}
