/**
 * サイト掲載用の Studio・ゲーム画面スクリーンショットを撮影して public/shots/ に出力するスクリプト。
 * Studio の UI や操作フローを変更した際に再実行する。事前にデスクトップ版 Studio の画面をビルドしておくこと
 * （`npx tsx packages/studio-desktop/scripts/build.ts`）。
 *
 *   npx tsx site/scripts/shots.ts tutorial [ch4]               チュートリアル（章指定時はそこまで進めて該当章のみ撮影）
 *   npx tsx site/scripts/shots.ts tutorial [ch4] --lang en     チュートリアルと Studio ガイドを英語 UI で撮影（public/shots/en/）
 *   npx tsx site/scripts/shots.ts tutorial export [--lang en]  ビルド・書き出し画面のみ撮影（t9-export, t9-export-done, s-export-edition）
 *   npx tsx site/scripts/shots.ts howto [名前 …] [--lang en]   やりたいこと別ガイド（名前は scripts/shots/howto/ のファイル名）
 *   npx tsx site/scripts/shots.ts all                          日本語版の全対象を撮影
 */
import { mkdirSync } from "node:fs";
import { howto } from "./shots/howto.ts";
import { outDir } from "./shots/lib.ts";
import type { Lang } from "./shots/story.ts";
import { tutorial } from "./shots/tutorial.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--lang");
const lang = (at >= 0 ? args.splice(at, 2)[1] : "ja") as Lang;
if (lang !== "ja" && lang !== "en") throw new Error(`--lang は ja か en です: ${lang}`);
mkdirSync(outDir(lang), { recursive: true });
const [what = "all", ...rest] = args;
if (what === "tutorial" || what === "all") await tutorial(what === "all" ? null : (rest[0] ?? null), lang);
if (what === "howto" || what === "all") await howto(what === "all" ? [] : rest, lang);
// ブラウザと開発サーバーの終了後にイベントループ上の未解放ハンドルでプロセスが残留しないよう明示的に終了する
process.exit(process.exitCode ?? 0);
