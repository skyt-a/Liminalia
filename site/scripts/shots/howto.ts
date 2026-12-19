/**
 * How-to（やりたいこと別）記事のスクリーンショット（h-<topic>-*）を撮影する共通ランナー。
 * トピックごとにチュートリアル完成版（site/tutorial/）へ標準テンプレートのキャラクター・背景（アカリ、ソウ、丘）を追加した一時プロジェクトを構築し、
 * howto/<topic>.ts の手順で Studio を自動操作して撮影する。
 * 英語版（--lang en）では Studio とゲーム UI を英語表示にし、プロジェクト自体も英語化（キャラクター ID は Shiori / Akari / Sou、本文は story.ts の英訳）して public/shots/en/ に出力する。
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ENGINE, SITE, Studio, stuckShot } from "./lib.ts";
import { finalScenario, story, type Lang } from "./story.ts";

const TEMPLATE = join(ENGINE, "templates/default");

/** 英語撮影時のキャラクター ID 対応表（日本語 ID → 英語 ID）。撮影スクリプト内では who() 経由で参照する。 */
export const CAST_EN: Record<string, string> = { 栞: "Shiori", アカリ: "Akari", ソウ: "Sou" };
/** 撮影言語に応じたキャラクター ID を返す。 */
export const who = (s: Studio, ja: string): string => (s.lang === "en" ? (CAST_EN[ja] ?? ja) : ja);
/** 撮影言語に応じてシナリオ断片や検索語・行マッチ文字列を切り替える。 */
export const tr = <T>(s: Studio, ja: T, en: T): T => (s.lang === "en" ? en : ja);

/** 撮影用プロジェクトの設定・シナリオ・キャラクター ID・立ち絵フォルダ名を英語版に変換する。 */
function toEnglish(dir: string): void {
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  config.title = story("en").title;
  // 原文言語を英語に設定する（英語 UI の Studio で作成したプロジェクトと同等になり、地の文の字下げ無し・英語システム UI になる）
  config.languages = ["en"];
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(dir, "scenario/start.lim"), finalScenario("en"));
  renameSync(join(dir, "assets/characters/栞"), join(dir, "assets/characters/Shiori"));
  const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
  const renamed: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(cast.cast)) renamed[CAST_EN[id] ?? id] = JSON.parse(JSON.stringify(entry).replaceAll('"栞/', '"Shiori/'));
  cast.cast = renamed;
  cast.speakers = cast.speakers.map((x) => CAST_EN[x] ?? x);
  writeFileSync(join(dir, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
}

/** トピックごとの撮影用一時プロジェクトを新規構築してディレクトリパスを返す。 */
export function baseProject(lang: Lang = "ja"): string {
  const dir = join(mkdtempSync(join(tmpdir(), "liminalia-howto-")), "library_shiori");
  // プレビュー画面に言語切替 UI が表示されてスクリーンショットが変わるのを防ぐため、多言語設定（lang/ と languages）は除外する
  cpSync(join(SITE, "tutorial"), dir, { recursive: true, filter: (src) => !/\/(dist|\.liminalia|lang)(\/|$)/.test(src) });
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  delete config.languages;
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(config, null, 2)}\n`);
  for (const f of ["characters/akari", "characters/sou", "backgrounds/hill_night.webp", "backgrounds/hill_morning.webp", "se/gust.wav", "se/radio.wav"])
    cpSync(join(TEMPLATE, "assets", f), join(dir, "assets", f), { recursive: true });
  // 個別トピックの撮影スクリプトが後からアセットを書き込めるよう空サブディレクトリを作成しておく
  for (const f of ["assets/images", "assets/video", "assets/voice", "assets/others", "data"]) mkdirSync(join(dir, f), { recursive: true });
  const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
  const sample = JSON.parse(readFileSync(join(TEMPLATE, "cast.json"), "utf8")) as { cast: Record<string, unknown> };
  for (const who of ["アカリ", "ソウ"]) {
    cast.cast[who] = sample.cast[who];
    if (!cast.speakers.includes(who)) cast.speakers.push(who);
  }
  writeFileSync(join(dir, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
  if (lang === "en") toEnglish(dir);
  return dir;
}

export type HowtoShots = (s: Studio) => Promise<void>;

/** 指定されたトピック（空配列なら全トピック）の撮影を順番に実行する。 */
export async function howto(names: string[], lang: Lang = "ja"): Promise<void> {
  const all = readdirSync(join(import.meta.dirname, "howto")).filter((f) => f.endsWith(".ts")).map((f) => basename(f, ".ts")).sort();
  const pick = names.length > 0 ? names : all;
  for (const name of pick) {
    if (!all.includes(name)) throw new Error(`やりたいこと別の撮り方がありません: ${name}`);
    console.log(`● ${name}`);
    const mod = (await import(`./howto/${name}.ts`)) as { default: HowtoShots };
    // 複数トピックを並列撮影してもポートが衝突しないよう、トピック名のハッシュから固定ポートを割り当てる
    const port = 5300 + ([...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 600);
    const s = await Studio.launch(baseProject(lang), port, lang);
    try {
      // 開発サーバーの初回依存バンドル完了を待てるようナビゲーションタイムアウトを長めに設定する
      s.page.setDefaultNavigationTimeout(120000);
      await s.open();
      await mod.default(s);
    } catch (e) {
      await stuckShot(s, `${name}-${lang}`);
      throw e;
    } finally {
      await s.close();
    }
  }
}

/**
 * 撮影対象のプロジェクトディレクトリで `lim` CLI を実行し、標準出力と標準エラーの結合文字列を返す（非ゼロ終了時も出力を返す）。
 * 英語版の画像に日本語メッセージが混入しないよう LIMINALIA_LANG を撮影言語に合わせる（引数で --lang が明示されていればそちらが優先）。
 */
export function lim(s: Studio, args: string[], env: Record<string, string> = {}): string {
  const r = spawnSync(process.execPath, [join(ENGINE, "packages/cli/bin/lim.mjs"), ...args], {
    cwd: s.dir,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", LIMINALIA_LANG: s.lang, ...env },
    timeout: 15 * 60_000,
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

/** CLI 出力から実行環境固有のパスや署名チーム ID（一時ディレクトリ、ホームディレクトリ等）を汎用表記にマスクする。 */
export function tidy(s: Studio, text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replaceAll(realpathSync(s.dir), "~/library_shiori")
    .replaceAll(s.dir, "~/library_shiori")
    .replaceAll(homedir(), "~")
    .replace(/((?:署名のチーム|Signing team)[^:]*: )[A-Z0-9]{10}/g, "$1ABCDE12345");
}

/** 実行した CLI コマンドとその出力テキストをターミナル風の HTML でレンダリングしてスクリーンショットを保存する。 */
export async function terminal(s: Studio, name: string, command: string, output: string): Promise<void> {
  const g = await s.browser.newPage({ viewport: { width: 1100, height: 400 }, deviceScaleFactor: 2, locale: "ja-JP" });
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  await g.setContent(`<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#18181b}
pre{margin:0;padding:22px 26px;font:14px/1.6 "SF Mono",Menlo,"Hiragino Sans",monospace;color:#e4e4e7;white-space:pre-wrap;word-break:break-all}
.p{color:#a1a1aa}.c{color:#fafafa;font-weight:600}
</style><pre id="t"><span class="p">$ </span><span class="c">${esc(command)}</span>\n${esc(tidy(s, output).trimEnd())}</pre>`);
  const h = await g.locator("#t").evaluate((el) => Math.ceil(el.getBoundingClientRect().height));
  await g.setViewportSize({ width: 1100, height: h });
  await s.shot(name, { page: g, clip: g.locator("#t") });
  await g.close();
}
