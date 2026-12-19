/**
 * サイト全体のスクリーンショットを一括で再撮影・更新するオーケストレーター（UI 変更時に最新の画面へ揃えるために実行）。
 * 各撮影スクリプトを並列（または順次）実行し、一部が失敗しても残りを続行して最後に更新枚数と失敗ジョブを集計報告する。
 * 再撮影前後で視覚的差分のない画像は元のバイナリへ復元し、不要な Git 差分が発生しないようにする。
 *
 *   pnpm run shots                         全ジョブ実行（紹介動画 video を除く日英すべて）
 *   pnpm run shots howto theme          対象グループまたは個別トピック（例: howto/quake）を指定して実行
 *   pnpm run shots --lang ja            対象言語を限定（ja または en、省略時は両方）
 *   pnpm run shots --jobs 2             最大並列実行数（既定 4）
 *   pnpm run shots --list               実行予定のジョブ一覧のみ表示
 *   pnpm run shots --check              撮影を行わず、生成スクリプト未登録の画像とサイト内で未使用の画像を検査
 *
 * 撮影グループ一覧:
 * - tutorial        チュートリアルと Studio ガイド（shots.ts tutorial: t*, g*, s*）
 * - howto           やりたいこと別ガイド（shots.ts howto: トピック単位で実行、h-*）
 * - theme           UI テーマ一覧サンプル（theme-shots.ts: theme-*）
 * - plugin-command  カスタムコマンド作成ガイド（shots-plugin-command.ts: h-plugin-command-*）
 * - home            トップページのゲーム画面と OGP 画像（shots-home.ts: typeset-game, p-save, p-config, og.png）
 * - studio-snapshot トップページのインタラクティブ Studio モック（studio-snapshot.ts: public/studio-mock/）
 * - demo            トップページのガイド開始画面とショーケース（shots-demo.mjs: demo-guide-start, showcase-*）
 * - ai-flow         AI 連携ワークフロー例（shots-ai-flow.mjs: ai-flow-*）
 * - ai              Studio ガイド「AI に任せる」（shots-ai.ts: s-ai-*、モックエージェント使用）
 * - video           紹介動画（video.ts: 負荷が高いため明示指定時のみ実行）
 *
 * 新規撮影スクリプトを追加した場合は jobs() に登録すること。
 * tutorial ジョブはデスクトップ版ビルド画面の撮影に studio-desktop のフロントエンド成果物を参照するため事前にビルドし、
 * さらに完成版プロジェクト（site/tutorial/）を更新して後続の howto ジョブのベースになるため最優先（first: true）で実行する。
 * 全ジョブ終了後にレスポンシブ縮小画像（shots-small.mjs）を再生成する。失敗ジョブが 1 件でもあれば終了コード 1 を返す。
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sameLook } from "./shots/lib.ts";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const scripts = join(site, "scripts");
const pub = join(site, "public");

type Lang = "ja" | "en";
interface Job {
  /** レポート表示用のジョブ識別子（例: "howto/quake:en"）。 */
  id: string;
  /** CLI 引数での絞り込みに使うグループ名。 */
  group: string;
  /** site/scripts/ 基準の実行スクリプト名とコマンドライン引数。 */
  run: string[];
  /** 固定ポート使用や高負荷録画のため他ジョブと並列実行しない場合に true。 */
  alone?: boolean;
  /** 実行前に @liminalia/studio-desktop のビルドが必要か。 */
  desktop?: boolean;
  /** 他ジョブが参照するベース成果物を更新するため最初に単独実行するか。 */
  first?: boolean;
}

const args = process.argv.slice(2);
const take = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const has = (flag: string): boolean => {
  const at = args.indexOf(flag);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const langArg = take("--lang");
if (langArg !== undefined && langArg !== "ja" && langArg !== "en") throw new Error(`--lang は ja か en です: ${langArg}`);
const LANGS: Lang[] = langArg ? [langArg] : ["ja", "en"];
const JOBS = Math.max(1, Number(take("--jobs") ?? 4));
const LIST = has("--list");
const CHECK = has("--check");
const picked = args;

const langFlag = (lang: Lang): string[] => (lang === "en" ? ["--lang", "en"] : []);

/** 全撮影ジョブの定義リストを生成する（日英共通画像のジョブは言語非依存で 1 回のみ登録）。 */
function jobs(): Job[] {
  const out: Job[] = [];
  const topics = readdirSync(join(scripts, "shots/howto")).filter((f) => f.endsWith(".ts")).map((f) => basename(f, ".ts")).sort();
  for (const lang of LANGS) {
    // tutorial は完了時に site/tutorial/ を更新し、後続の howto ジョブがそのプロジェクトをコピーして使うため最優先で実行する
    out.push({ id: `tutorial:${lang}`, group: "tutorial", run: ["shots.ts", "tutorial", ...langFlag(lang)], desktop: true, first: true });
    for (const topic of topics) out.push({ id: `howto/${topic}:${lang}`, group: "howto", run: ["shots.ts", "howto", topic, ...langFlag(lang)] });
    // theme は固定ポートを言語横断で使用するため直列実行（alone: true）にする
    out.push({ id: `theme:${lang}`, group: "theme", run: ["theme-shots.ts", "all", ...langFlag(lang)], alone: true });
    out.push({ id: `plugin-command:${lang}`, group: "plugin-command", run: ["shots-plugin-command.ts", ...langFlag(lang)] });
    out.push({ id: `home:${lang}`, group: "home", run: ["shots-home.ts", ...langFlag(lang)] });
    out.push({ id: `studio-snapshot:${lang}`, group: "studio-snapshot", run: ["studio-snapshot.ts", ...langFlag(lang)] });
    out.push({ id: `ai:${lang}`, group: "ai", run: ["shots-ai.ts", ...langFlag(lang)] });
    out.push({ id: `video:${lang}`, group: "video", run: ["video.ts", ...langFlag(lang)], alone: true });
  }
  out.push({ id: "demo", group: "demo", run: ["shots-demo.mjs"] });
  out.push({ id: "ai-flow", group: "ai-flow", run: ["shots-ai-flow.mjs"] });
  return out;
}

/** CLI 引数で選択されたジョブ一覧を返す（引数省略時は video を除く全ジョブ。howto/quake のような個別指定にも対応）。 */
function select(all: Job[]): Job[] {
  if (picked.length === 0) return all.filter((j) => j.group !== "video");
  const known = new Set(all.flatMap((j) => [j.group, j.id.replace(/:(ja|en)$/, "")]));
  for (const p of picked) if (!known.has(p)) throw new Error(`対象がありません: ${p}（${[...new Set(all.map((j) => j.group))].join("、")}、howto/<話題>）`);
  return all.filter((j) => picked.includes(j.group) || picked.includes(j.id.replace(/:(ja|en)$/, "")));
}

// ---- スクリーンショット一覧とカバレッジ検査 ----

/** Git 管理対象の全スクリーンショットファイル（縮小版 w900/・w640/ を除く public/ からの相対パス）を列挙する。 */
function photos(): string[] {
  const out: string[] = [];
  const shots = join(pub, "shots");
  for (const f of readdirSync(shots, { recursive: true }).map(String)) if (f.endsWith(".webp") && !/^w\d+\//.test(f) && !basename(f).startsWith(".")) out.push(join("shots", f));
  for (const f of ["og.png", "og-en.png", "video/studio-tour-poster.webp", "video/en/studio-tour-poster.webp"]) if (existsSync(join(pub, f))) out.push(f);
  return out.sort();
}
const hashOf = (file: string): string => createHash("sha1").update(readFileSync(file)).digest("hex");

/** どの撮影スクリプトからも参照されていない孤立画像（unscripted）と、どのページからも参照されていない未使用画像（unused）を検出する。 */
function coverage(): { unscripted: string[]; unused: string[] } {
  const read = (dir: string, ext: RegExp): string =>
    readdirSync(dir, { recursive: true })
      .map(String)
      .filter((f) => ext.test(f) && !f.includes("node_modules"))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");
  const code = read(scripts, /\.(ts|mjs)$/);
  const pages = read(join(site, "src"), /\.(astro|md|mdx|ts|json|css)$/);
  const unscripted: string[] = [];
  const unused: string[] = [];
  for (const p of photos().filter((f) => f.startsWith("shots/"))) {
    const name = basename(p, ".webp");
    // テーマサンプル画像は theme-<themeId>-... の形式で動的に命名される（theme-shots.ts）
    if (!code.includes(name) && !name.startsWith("theme-")) unscripted.push(p);
    // 英語版の画像は日本語ページと同じベースファイル名で /shots/en/ から参照される
    if (!pages.includes(`${name}.webp`) && !pages.includes(`${name}"`) && !pages.includes(`${name}'`)) unused.push(p);
  }
  return { unscripted, unused };
}

function reportCoverage(): void {
  const { unscripted, unused } = coverage();
  if (unscripted.length > 0) {
    console.log(`\n● 撮り方の無い写真（${unscripted.length} 枚。どのスクリプトにも名前がありません）`);
    for (const p of unscripted) console.log(`  ${p}`);
  }
  if (unused.length > 0) {
    console.log(`\n● どのページも使っていない写真（${unused.length} 枚）`);
    for (const p of unused) console.log(`  ${p}`);
  }
  if (unscripted.length === 0 && unused.length === 0) console.log("\n撮り方の無い写真と、使っていない写真はありません");
}

// ---- ジョブ実行 ----

const todo = select(jobs());
if (LIST) {
  for (const j of todo) console.log(`${j.id}\t${j.run.join(" ")}`);
  process.exit(0);
}
if (CHECK) {
  reportCoverage();
  process.exit(0);
}

const logs = mkdtempSync(join(tmpdir(), "liminalia-shots-"));
const keep = join(logs, "before");
// 視覚的差分のない画像を復元し、実際に変更された枚数を集計するため、実行前の全画像をバックアップしておく
const before = new Map<string, string>();
for (const p of photos()) {
  before.set(p, hashOf(join(pub, p)));
  mkdirSync(dirname(join(keep, p)), { recursive: true });
  cpSync(join(pub, p), join(keep, p));
}

if (todo.some((j) => j.desktop)) {
  console.log("● studio-desktop の画面を組み立てる");
  execFileSync(process.execPath, ["--import", "tsx", join(repo, "packages/studio-desktop/scripts/build.ts")], { cwd: repo, stdio: ["ignore", "ignore", "inherit"] });
}

interface Result {
  job: Job;
  ok: boolean;
  seconds: number;
  log: string;
}
/** 1 ジョブあたりのタイムアウト時間（ミリ秒）。 */
const LIMIT = 40 * 60_000;

function runJob(job: Job): Promise<Result> {
  const log = join(logs, `${job.id.replace(/[/:]/g, "-")}.log`);
  const started = Date.now();
  return new Promise((done) => {
    const file = createWriteStream(log);
    const [script, ...rest] = job.run;
    // 子孫プロセス（ブラウザや開発サーバー）が残留しないようジョブごとに独立したプロセスグループで起動し、終了時にグループごと終了させる
    const child = spawn(process.execPath, [...(script!.endsWith(".ts") ? ["--import", "tsx"] : []), join(scripts, script!), ...rest], { cwd: repo, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // プロセスグループが既に終了している場合の ESRCH 等は無視する
      }
    };
    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(grace);
      killGroup("SIGKILL");
      file.end();
      const seconds = Math.round((Date.now() - started) / 1000);
      console.log(`  ${code === 0 ? "○" : "×"} ${job.id}（${seconds} 秒）`);
      done({ job, ok: code === 0, seconds, log });
    };
    const timer = setTimeout(() => {
      file.write(`\n${LIMIT / 60_000} 分たっても終わらないので止めました\n`);
      killGroup("SIGKILL");
    }, LIMIT);
    let grace: ReturnType<typeof setTimeout> | undefined;
    // 親プロセス終了後、stdio ストリームのクローズを最大 5 秒だけ待機する（孫プロセスがパイプを保持したまま残ってもハングさせない）
    child.on("exit", (code) => {
      grace = setTimeout(() => finish(code), 5000);
    });
    child.on("close", (code) => finish(code));
  });
}

console.log(`● 撮り直す（${todo.length} 件、同時に ${JOBS} 件）`);
const results: Result[] = [];
/** ジョブ配列を最大 JOBS 並列のワーカープールで実行する。 */
async function runAll(list: Job[]): Promise<void> {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: Math.min(JOBS, queue.length) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) results.push(await runJob(job));
    }),
  );
}
await runAll(todo.filter((j) => j.first));
await runAll(todo.filter((j) => !j.first && !j.alone));
for (const job of todo.filter((j) => j.alone)) results.push(await runJob(job));

// ---- 視覚的差分のない画像の復元と変更分の集計 ----

const changed: string[] = [];
const added: string[] = [];
let restored = 0;
for (const p of photos()) {
  const old = before.get(p);
  if (old === undefined) {
    added.push(p);
    continue;
  }
  if (hashOf(join(pub, p)) === old) continue;
  if (await sameLook(join(keep, p), join(pub, p))) {
    cpSync(join(keep, p), join(pub, p));
    restored++;
  } else changed.push(p);
}
rmSync(keep, { recursive: true, force: true });

console.log("● 幅の小さい版");
execFileSync(process.execPath, [join(scripts, "shots-small.mjs")], { cwd: site, stdio: "inherit" });

// ---- 実行結果サマリー ----

const failed = results.filter((r) => !r.ok);
console.log(`\n● 結果: 撮り方 ${results.length} 件のうち失敗 ${failed.length} 件。変わった写真 ${changed.length} 枚、新しい写真 ${added.length} 枚${restored > 0 ? `、見た目が同じで元に戻した写真 ${restored} 枚` : ""}`);
const group = (list: string[]): string[] => {
  const by = new Map<string, number>();
  for (const p of list) {
    const name = basename(p).replace(/\.(webp|png)$/, "");
    const key = `${p.includes("/en/") || p === "og-en.png" ? "英語 " : ""}${/^h-/.test(name) ? "やりたいこと別" : /^theme-/.test(name) ? "テーマ" : /^[tg]\d/.test(name) ? "チュートリアル" : /^s-/.test(name) ? "Studio の使い方" : "トップなど"}`;
    by.set(key, (by.get(key) ?? 0) + 1);
  }
  return [...by].map(([k, n]) => `${k} ${n} 枚`);
};
if (changed.length > 0) console.log(`  変わった写真: ${group(changed).join("、")}`);
for (const p of added) console.log(`  新しい写真: ${p}`);
for (const r of failed) {
  console.log(`\n× ${r.job.id}（${relative(repo, join(scripts, r.job.run[0]!))} ${r.job.run.slice(1).join(" ")}）`);
  const tail = readFileSync(r.log, "utf8").trimEnd().split("\n").slice(-12);
  for (const line of tail) console.log(`    ${line}`);
}
reportCoverage();
console.log(`\n記録: ${logs}${statSync(logs).isDirectory() ? "/" : ""}`);
console.log("変わった写真は git diff --stat site/public で確かめられます");
process.exitCode = failed.length === 0 ? 0 : 1;
