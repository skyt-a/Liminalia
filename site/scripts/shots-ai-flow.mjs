/**
 * How-to 記事「AI と作る例」（src/content/howto/ai-flow.md）に掲載するゲーム画面スクリーンショット（public/shots/ai-flow-radio.webp, ai-flow-decide.webp）を撮影するスクリプト。
 * 記事の手順どおり標準テンプレートのプロジェクトに記事内のシナリオコードブロック（`# prologue` を含むもの）を scenario/prologue.lim として配置し、
 * `lim shot` で 4 ページ目（ラジオの台詞）と 7 ページ目（末尾の台詞）をキャプチャする（英語版記事も同じ画像を共有）。
 * 記事内のシナリオを更新した際に再実行する（要 cwebp）。
 *
 *   node site/scripts/shots-ai-flow.mjs
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const lim = join(repo, "packages/cli/bin/lim.mjs");
const template = join(repo, "templates/default");

const page = readFileSync(join(site, "src/content/howto/ai-flow.md"), "utf8");
const scenario = [...page.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]).find((code) => /^# prologue$/m.test(code));
if (!scenario) throw new Error("ai-flow.md に「# prologue」のあるシナリオが見つかりません");

const work = mkdtempSync(join(tmpdir(), "liminalia-shots-ai-flow-"));
try {
  const dir = join(work, "hoshi");
  mkdirSync(dir, { recursive: true });
  for (const name of ["assets", "scenario", "cast.json"]) cpSync(join(template, name), join(dir, name), { recursive: true });
  const config = JSON.parse(readFileSync(join(template, "liminalia.json"), "utf8"));
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify({ ...config, id: "hoshi", title: "星を待つ丘", entry: "prologue" }, null, 2)}\n`);
  writeFileSync(join(dir, "scenario/prologue.lim"), scenario);
  for (const [name, skip] of [["ai-flow-radio", 4], ["ai-flow-decide", 7]]) {
    const png = join(work, `${name}.png`);
    // MCP の screenshot ツールが返す開発用キャプチャと見た目を一致させるため、右上の現在位置バッジ（prologue:11 等）はあえて残す
    execFileSync(process.execPath, [lim, "shot", dir, "prologue", "--skip", String(skip), "--settle", "--lang", "ja", "--out", png], { stdio: "inherit", cwd: repo });
    execFileSync("cwebp", ["-quiet", "-q", "82", png, "-o", join(site, `public/shots/${name}.webp`)]);
    console.log(`public/shots/${name}.webp`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
