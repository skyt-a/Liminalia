#!/usr/bin/env node
/** タグ push で起動する GitHub ホストのリリースジョブから、検証済みの SDK と CLI パッケージのみを npm へ公開（または承認待ちステージング）する。 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NPM_PUBLIC } from "./npm-pack-public.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** npm pack が出力する tarball ファイル名を返す（例: @liminalia/web → liminalia-web-1.2.3.tgz）。 */
export const tarballName = (name, version) => `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;

/** 公開時の dist-tag を返す。ハイフンを含むプレリリース版（1.2.3-beta.1 等）は "next"、通常版は "latest"。 */
export const distTag = (version) => (version.includes("-") ? "next" : "latest");

/** 公開対象パッケージの一覧（依存順）と不足している tarball ファイル名を返す。names は依存順に並んだパッケージ名配列。 */
export function publishOrder(dir, version, names) {
  const order = names.map((name) => ({ name, file: join(dir, tarballName(name, version)) }));
  return { order, missing: order.filter((p) => !existsSync(p.file)).map((p) => tarballName(p.name, version)) };
}

/** 指定バージョンが既に npm レジストリに公開済みか確認する。未公開パッケージ（E404）や該当バージョンなしは false を返し、通信エラー等は例外を投げる。 */
export function alreadyPublished(name, version, run = npm) {
  const r = run(["view", `${name}@${version}`, "version", "--json"]);
  if (r.status !== 0) {
    if (/E404|404 Not Found/.test(`${r.stdout}${r.stderr}`)) return false;
    throw new Error(`npm で ${name}@${version} があるかを確かめられません\n${r.stderr}`);
  }
  return r.stdout.trim() !== "";
}

/** tarball を一時ディレクトリへ展開し、パッケージ内相対パス → ファイル内容（Buffer）の Map を返す。 */
function tarballContents(file) {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-npm-tgz-"));
  try {
    // Studio 配布時の npm との照合も通る。展開に署名設定や公開権限は要らない。
    const { PATH, TMPDIR, LANG, LC_ALL, LC_CTYPE, SystemRoot, TEMP, TMP } = process.env;
    const r = spawnSync("tar", ["-xzf", file, "-C", dir], { encoding: "utf8", env: { PATH, TMPDIR, LANG, LC_ALL, LC_CTYPE, SystemRoot, TEMP, TMP } });
    if (r.status !== 0) throw new Error(`${file} を展開できません\n${r.stderr}`);
    const out = new Map();
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (!e.isFile()) throw new Error("tarball に通常のファイル以外が含まれています");
        else out.set(relative(dir, p).split("\\").join("/"), readFileSync(p));
      }
    };
    walk(dir);
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 2 つの tarball を展開してファイル単位で内容を比較し、差分の説明配列を返す（gzip 圧縮率やタイムスタンプの差は無視する）。 */
export function contentDifferences(a, b, read = tarballContents) {
  const x = read(a);
  const y = read(b);
  const out = [];
  for (const [path, data] of x) {
    if (!y.has(path)) out.push(`${path} が片方にしかありません`);
    else if (!data.equals(y.get(path))) out.push(`${path} の中身が違います`);
  }
  for (const path of y.keys()) if (!x.has(path)) out.push(`${path} が片方にしかありません`);
  return out;
}

function npm(args) {
  return spawnSync("npm", args, { encoding: "utf8", shell: process.platform === "win32" });
}

/** 依存順にパッケージを公開し、公開済み・スキップ済みのリストを返す。run は npm コマンド実行関数（テスト時にモック差し替え可能）。 */
export function publishAll(o) {
  const { dir, version, dryRun = false, stage = false, provenance = false, sameAs, run = npm, log = console.log, differences = contentDifferences } = o;
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`版は 1.2.3 の形で書きます: ${version}`);
  const names = o.names ?? NPM_PUBLIC.map((dir) => JSON.parse(readFileSync(join(ROOT, "packages", dir, "package.json"), "utf8")).name);
  const { order, missing } = publishOrder(dir, version, names);
  if (missing.length > 0) throw new Error(`tarball が足りないので、一つも出しません: ${missing.join("、")}（${dir}）`);
  if (sameAs) {
    const other = publishOrder(sameAs, version, names);
    if (other.missing.length > 0) throw new Error(`比べる tarball が足りないので、一つも出しません: ${other.missing.join("、")}（${sameAs}）`);
    const bad = order.flatMap((p, i) => differences(p.file, other.order[i].file).map((d) => `${p.name}: ${d}`));
    if (bad.length > 0) throw new Error(`確かめた tarball と中身が違うので、一つも出しません（${sameAs}）\n  ${bad.slice(0, 20).join("\n  ")}`);
    log(`確かめた tarball と中身が同じです: ${names.join("、")}`);
  }
  const tag = distTag(version);
  const published = [];
  const skipped = [];
  for (const p of order) {
    if (alreadyPublished(p.name, version, run)) {
      log(`飛ばします: ${p.name}@${version} はもう npm にあります`);
      skipped.push(p.name);
      continue;
    }
    const r = run([...(stage ? ["stage", "publish"] : ["publish"]), p.file, "--access", "public", "--tag", tag, ...(provenance ? ["--provenance"] : []), ...(dryRun ? ["--dry-run"] : [])]);
    // HTTP 409 だけでは承認待ちパッケージの内容一致を保証できないため、成功扱いせずエラーにする
    if (r.status !== 0) throw new Error(`${p.name}@${version} を出せません（出したもの: ${published.join("、") || "なし"}。同じ版でもう一度動かすと続きから出します）\n${r.stderr}`);
    log(`${dryRun ? "出せます（--dry-run）" : stage ? "承認待ちにしました" : "出しました"}: ${p.name}@${version}（dist-tag ${tag}）`);
    published.push(p.name);
  }
  return { published, skipped, tag };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--version" && args[i - 1] !== "--same-as");
  const version = value("--version");
  const sameAs = value("--same-as");
  if (args.includes("--stage") && (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_REPOSITORY !== "skyt-a/Liminalia" || process.env.GITHUB_REF !== "refs/tags/v" + version)) {
    console.error("承認待ちへの提出は正本のリリースタグから実行してください");
    process.exit(2);
  }
  if (!dir || !version || (!args.includes("--stage") && !args.includes("--dry-run"))) {
    console.error("使い方: node scripts/npm-publish.mjs <tarball のフォルダ> --version 1.2.3 --stage [--same-as <フォルダ>] [--provenance] [--dry-run]");
    process.exit(2);
  }
  try {
    const stage = !args.includes("--dry-run");
    const r = publishAll({ dir: resolve(dir), version, dryRun: args.includes("--dry-run"), stage, provenance: args.includes("--provenance"), ...(sameAs ? { sameAs: resolve(sameAs) } : {}) });
    console.log(`npm: ${r.published.length} 個${args.includes("--dry-run") ? "を確かめました" : stage ? "を承認待ちにしました（npmjs.com の Staged Packages で承認すると公開されます）" : "を出しました"}、${r.skipped.length} 個はもうありました（dist-tag ${r.tag}）`);
  } catch (e) {
    console.error(`npm に公開できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
