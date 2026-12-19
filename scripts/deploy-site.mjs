#!/usr/bin/env node
/** 公式サイトとブラウザ版 Studio をローカル（macOS）から Cloudflare へデプロイするスクリプト。既定（--publish なし）ではビルドと Wrangler の dry-run 検証まで行う。 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkRegistry, checkSource, ghApi, RELEASES, releaseVersion, ROOT, vsixName } from "./release.mjs";
import { studioAssets } from "./studio-release.mjs";
import { siteIds } from "../site/scripts/site-ids.mjs";

export function assertDownloads(version, release) {
  if (release.draft || release.prerelease || release.tag_name !== "v" + version) throw new Error("Studio の配布版とサイトの版が一致しません");
  for (const name of [...studioAssets(version), vsixName(version), "update.json"]) {
    if (!release.assets.some((a) => a.name === name && a.state === "uploaded" && a.size > 0)) throw new Error("配布物がありません: " + name);
  }
}

export function deployOptions(args) {
  const options = new Set(args);
  const targets = ["--site-only", "--mobile-only"].filter((flag) => options.has(flag));
  if (targets.length > 1 || (options.has("--publish") && options.has("--dry-run")) ||
      args.some((a) => !["--publish", "--dry-run", ...targets].includes(a))) {
    throw new Error("pnpm run site:deploy [--dry-run | --publish] [--site-only | --mobile-only]");
  }
  return { publish: options.has("--publish"), site: !options.has("--mobile-only"), mobile: !options.has("--site-only") };
}

async function main(args) {
  const { publish, site, mobile } = deployOptions(args);
  const version = releaseVersion();
  const ids = process.env.LIMINALIA_SITE_IDS || join(homedir(), ".config/liminalia/website.json");
  const checkLive = async () => {
    checkSource(version);
    await checkRegistry(version);
    assertDownloads(version, ghApi("repos/" + RELEASES + "/releases/latest"));
  };
  if (publish) {
    if (site && (!existsSync(ids) || !siteIds(ids).analytics)) throw new Error("サイトの運用設定を LIMINALIA_SITE_IDS で指定してください");
    await checkLive();
  }
  const env = { ...process.env, ASTRO_TELEMETRY_DISABLED: "1", WRANGLER_SEND_METRICS: "false", LIMINALIA_DOWNLOAD_VERSION: version };
  const buildEnv = { ...env };
  for (const key of Object.keys(buildEnv)) {
    if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_") || /^(?:GITHUB_TOKEN|GH_TOKEN|NODE_AUTH_TOKEN|NPM_TOKEN|OVSX_PAT)$/.test(key)) delete buildEnv[key];
  }
  const work = mkdtempSync(join(tmpdir(), "liminalia-site-"));
  buildEnv.LIMINALIA_SITE_IDS = publish ? ids : join(work, "no-production-ids.json");
  const run = (command, args, cwd = ROOT, vars = buildEnv) => execFileSync(command, args, { cwd, env: vars, stdio: "inherit" });
  const targets = [];
  if (mobile) {
    run("pnpm", ["--filter", "@liminalia/studio-mobile", "run", "build"]);
    targets.push("packages/studio-mobile");
  }
  if (site) {
    run("pnpm", ["--dir", "site", "run", "build"]);
    run("pnpm", ["--dir", "site", "run", "check"]);
    const page = readFileSync(join(ROOT, "site/dist/download/index.html"), "utf8");
    if (!page.includes("/releases/download/v" + version + "/")) throw new Error("サイトのダウンロード先が配布版と一致しません");
    targets.push("site");
  }
  const wrangler = join(ROOT, "site/node_modules/.bin/wrangler");
  const command = ["deploy", "--env", "production", "--config", "wrangler.jsonc"];
  for (const target of targets) run(wrangler, [...command, "--dry-run", "--outdir", join(work, target)], join(ROOT, target));
  if (!publish) return console.log("サイトの検査を完了しました。配信していません。");
  await checkLive();
  for (const target of targets) run(wrangler, command, join(ROOT, target), env);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
