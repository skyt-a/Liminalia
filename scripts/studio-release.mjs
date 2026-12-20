#!/usr/bin/env node
/** macOS 上でデスクトップ版 Studio と VS Code 拡張の公式配布物をビルド・公開するスクリプト。--publish 未指定時は一時鍵でローカル検証のみ行う。 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import update from "../packages/desktop/update.cjs";
import { compareVersions } from "./version.mjs";
import { contentDifferences } from "./npm-publish.mjs";
import { changelogSection, checkRegistry, checkSource, LEGACY_RELEASES, publicReleaseBody, RELEASES, releaseVersion, ROOT, sha256File, SOURCE, vsixName } from "./release.mjs";
import { runStudioPackage, studioPackageInvocation, studioToolEnv } from "./studio-release-env.mjs";

const toolEnv = (cmd) => studioToolEnv(process.env, cmd);
const run = (cmd, args, env = toolEnv(cmd)) => execFileSync(cmd, args, { cwd: ROOT, env, stdio: "inherit" });
const output = (cmd, ...args) => execFileSync(cmd, args, { cwd: ROOT, env: toolEnv(cmd), encoding: "utf8" }).trim();
const ghApi = (path) => JSON.parse(output("gh", "api", path));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const releaseRoot = "repos/" + RELEASES + "/releases";
const url = "https://github.com/" + RELEASES + "/releases";
const page = "https://liminalia.skyta.dev/download/";

export function releaseOptions(args) {
  if (args.length === 2 && args.includes("--review") && args.includes("--publish")) {
    return { publish: true, review: true };
  }
  if (args.length > 1 || args.some((arg) => !["--dry-run", "--publish"].includes(arg))) {
    throw new Error("pnpm run studio:release [--dry-run | --publish [--review]]");
  }
  return { publish: args[0] === "--publish", review: false };
}

async function askForTag(tag) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    rl.setPrompt(`生成先の ZIP を別の場所に展開して動作を確認してください。Studio ${tag} を最新版として公開する場合は ${tag} を入力してください。空のまま Enter で中止します。\n> `);
    rl.prompt();
    for await (const reply of rl) return reply;
    return ""; // 入力が途中で閉じた場合も中止する
  } finally {
    rl.close();
  }
}

// 対話確認の待機中にファイルが差し替えられていないかハッシュを再検証し、確認済みの成果物のみをアップロードする
export async function reviewArtifacts(tag, files, ask = askForTag) {
  const hashes = files.map(sha256File);
  if ((await ask(tag)) !== tag) throw new Error("公開を中止しました");
  for (const [i, file] of files.entries()) {
    if (sha256File(file) !== hashes[i]) throw new Error("確認中に配布ファイルが変わりました " + basename(file));
  }
}

export function studioAssets(version) {
  return ["mac-arm64.dmg", "mac-arm64.zip", "mac-x64.dmg", "mac-x64.zip", "windows-x64-Setup.exe", "windows-x64.zip"]
    .map((suffix) => `Liminalia-Studio-${version}-${suffix}`);
}

export function assertNewRelease(version, latest, releases) {
  const tag = "v" + version;
  if (releases.some((r) => r.tag_name === tag)) throw new Error(tag + " は下書きまたは公開済みです。既存の配布物は上書きしません");
  if (!/^v\d+\.\d+\.\d+$/.test(latest.tag_name) || compareVersions(version, latest.tag_name.slice(1)) <= 0) {
    throw new Error("現在の配布版より新しい版を指定してください");
  }
}

export function selectBaselineRelease(releases, fetchLatest) {
  const published = releases.some((r) => !r.draft && !r.prerelease);
  const repo = published ? RELEASES : LEGACY_RELEASES;
  return { repo, latest: fetchLatest(repo) };
}

export function buildBridgeManifest(manifest, tag, repo = RELEASES) {
  const base = `https://github.com/${repo}/releases/download/${tag}/`;
  const { signature: _ignored, ...rest } = manifest;
  const files = Object.fromEntries(
    Object.entries(manifest.app?.files ?? {}).map(([key, file]) => [key, { ...file, url: new URL(file.url, base).toString() }]),
  );
  return { ...rest, app: { ...manifest.app, files } };
}

export function checkUploaded(files, assets) {
  if (assets.length !== files.length) throw new Error("配布ファイルの数が一致しません");
  for (const path of files) {
    const a = assets.find((v) => v.name === basename(path));
    if (a?.state !== "uploaded" || a.size !== statSync(path).size || a.digest !== "sha256:" + sha256File(path)) {
      throw new Error("アップロードの照合に失敗しました: " + basename(path));
    }
  }
}

// VS Code Marketplace、Open VSX、GitHub Release で公開する VSIX を、タグの CI ジョブが生成した同一ビルド成果物に統一する
export function testedRun(runs, head, tag) {
  const run = runs.find((r) => r.headSha === head && r.headBranch === tag && r.conclusion === "success" && r.event === "push");
  if (!run || !Number.isSafeInteger(run.databaseId)) throw new Error("このタグの release.yml の成功を確認できません");
  return String(run.databaseId);
}

function copyPublishedExtension(work, head, tag, file, dest) {
  const runs = JSON.parse(output("gh", "run", "list", "--repo", SOURCE, "--workflow", "release.yml", "--commit", head, "--event", "push", "--json", "databaseId,headSha,headBranch,conclusion,event"));
  const dir = join(work, "tested");
  run("gh", ["run", "download", testedRun(runs, head, tag), "--repo", SOURCE, "--name", "release-" + head, "--dir", dir]);
  const vsix = join(dir, file);
  const lines = readFileSync(join(dir, "SHA256SUMS"), "utf8").split(/\r?\n/);
  if (!lines.includes(sha256File(vsix) + "  " + file)) throw new Error("タグで確認した VSIX と一致しません");
  copyFileSync(vsix, dest);
}

async function publicPackages(version, local, dest) {
  for (const pkg of await checkRegistry(version)) {
    const file = join(dest, pkg.file);
    const res = await fetch(`https://registry.npmjs.org/${pkg.name}/-/${pkg.name.split("/")[1]}-${version}.tgz`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(pkg.name + " をダウンロードできません");
    const data = Buffer.from(await res.arrayBuffer());
    if (pkg.integrity !== "sha512-" + createHash("sha512").update(data).digest("base64")) throw new Error(pkg.name + " の SHA-512 が一致しません");
    writeFileSync(file, data);
    const differences = contentDifferences(file, join(local, pkg.file));
    if (differences.length) throw new Error(pkg.name + " の内容が npm と一致しません\n" + differences.slice(0, 10).join("\n"));
  }
}

function signingKey(publish) {
  if (!publish) return update.generateSigningKey();
  const path = process.env.LIMINALIA_STUDIO_UPDATE_SIGN_KEY || join(homedir(), ".liminalia/update-keys/liminalia-studio.pem");
  const privateKeyPem = readFileSync(path, "utf8");
  const publicKey = update.publicKeyOf(privateKeyPem);
  if (process.env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY && process.env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY !== publicKey) {
    throw new Error("指定された公開鍵と更新署名鍵が一致しません");
  }
  return { privateKeyPem, publicKey };
}

function checkRelease(version) {
  const releases = ghApi(releaseRoot + "?per_page=100");
  const { repo, latest } = selectBaselineRelease(releases, (target) => ghApi("repos/" + target + "/releases/latest"));
  assertNewRelease(version, latest, releases);
  return repo;
}

async function publishLegacyBridge(version, tag, work, signed, privateKeyPem, publicKey) {
  const legacy = ghApi("repos/" + LEGACY_RELEASES);
  if (legacy.archived) {
    console.log(LEGACY_RELEASES, "はアーカイブ済みのため、旧版向け自動更新の橋渡しをスキップします");
    return;
  }
  const legacyRoot = "repos/" + LEGACY_RELEASES + "/releases";
  const existing = ghApi(legacyRoot + "?per_page=100");
  if (existing.some((r) => r.tag_name === tag)) {
    console.log(LEGACY_RELEASES, tag, "はすでに存在するため、旧版向け自動更新の橋渡しをスキップします");
    return;
  }
  const bridge = join(work, "bridge-update.json");
  writeFileSync(bridge, `${JSON.stringify(buildBridgeManifest(signed, tag, RELEASES), null, 2)}\n`);
  run(process.execPath, ["scripts/sign-update-manifest.cjs", bridge], {
    PATH: process.env.PATH, LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM: privateKeyPem, LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY: publicKey,
  });
  const verified = read(bridge);
  if (!update.verifyManifestSignature(verified, [publicKey]).ok) throw new Error("橋渡し用更新情報の署名が無効です");
  const bridgeFile = join(work, "update.json");
  copyFileSync(bridge, bridgeFile);
  const bridgeBody = [
    `Liminalia Studio ${version} 以降の配布先は [${RELEASES}](https://github.com/${RELEASES}/releases/tag/${tag}) に一本化しました。`,
    "このリリースには、0.15.0 以前の Liminalia Studio から自動更新するための `update.json` のみを置いています。",
    "",
    `Starting with Liminalia Studio ${version}, releases are published on [${RELEASES}](https://github.com/${RELEASES}/releases/tag/${tag}).`,
    "This release contains only `update.json` to bridge automatic updates from Liminalia Studio 0.15.0 and earlier.",
  ].join("\n") + "\n";
  const draft = JSON.parse(execFileSync("gh", ["api", legacyRoot, "--method", "POST", "--input", "-"], {
    env: toolEnv("gh"),
    input: JSON.stringify({ tag_name: tag, name: `Liminalia Studio ${version} (update bridge)`, body: bridgeBody, draft: true }),
    encoding: "utf8",
  }));
  if (!draft.draft || !draft.id || draft.tag_name !== tag) throw new Error("橋渡しリリースの下書き作成を確認できません");
  run("gh", ["release", "upload", tag, bridgeFile, "--repo", LEGACY_RELEASES]);
  const ready = ghApi(legacyRoot + "/" + draft.id);
  if (!ready.draft || ready.tag_name !== tag) throw new Error("橋渡しリリースの下書き状態が変わりました");
  checkUploaded([bridgeFile], ready.assets);
  run("gh", ["api", "--silent", "--method", "PATCH", legacyRoot + "/" + draft.id, "-F", "draft=false", "-f", "make_latest=true"]);
  const live = await fetch("https://github.com/" + LEGACY_RELEASES + "/releases/latest/download/update.json", { signal: AbortSignal.timeout(30_000) });
  if (!live.ok || update.sha256File(bridgeFile) !== createHash("sha256").update(Buffer.from(await live.arrayBuffer())).digest("hex")) {
    throw new Error("旧配布先の橋渡し用更新情報を確認できません");
  }
  console.log("旧版向け自動更新の橋渡しを公開しました", "https://github.com/" + LEGACY_RELEASES + "/releases/tag/" + tag);
}

async function release(args) {
  const { publish, review } = releaseOptions(args);
  if (review && !process.stdin.isTTY) throw new Error("--review は対話できる端末で実行してください");
  if (process.platform !== "darwin") throw new Error("Mac で実行してください");
  const version = releaseVersion();
  const tag = "v" + version;
  const head = publish ? checkSource(version, output) : null;
  let baselineRepo = RELEASES;
  if (publish) {
    baselineRepo = checkRelease(version);
    await checkRegistry(version);
  }
  const { privateKeyPem, publicKey } = signingKey(publish);
  if (publish) {
    const current = await fetch("https://github.com/" + baselineRepo + "/releases/latest/download/update.json", { signal: AbortSignal.timeout(30_000) });
    if (!current.ok || !update.verifyManifestSignature(await current.json(), [publicKey]).ok) {
      throw new Error("現在配信中の更新情報と署名鍵が一致しません");
    }
  }
  console.log(tag, publish ? "配布版の作成" : "ローカル検証。仮の署名を使用し、アップロードしません");
  const work = mkdtempSync(join(tmpdir(), "liminalia-release-"));
  const artifacts = join(work, "artifacts");
  mkdirSync(artifacts);
  const env = toolEnv("build");
  const local = join(work, "npm");
  const verifyHome = join(work, "verify-home");
  mkdirSync(verifyHome, { mode: 0o700 });
  // 第三者依存をインストールする検証には、公開・署名変数や通常の npm 認証設定を渡さない。
  const verifyEnv = {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => /^(?:PATH|TMPDIR|LANG|LC_[A-Z_]+|PLAYWRIGHT_BROWSERS_PATH)$/.test(key))),
    HOME: verifyHome,
    XDG_CONFIG_HOME: join(verifyHome, ".config"),
    NPM_CONFIG_USERCONFIG: join(verifyHome, ".npmrc"),
    NPM_CONFIG_GLOBALCONFIG: join(verifyHome, "npmrc"),
  };
  run(process.execPath, ["scripts/npm-pack.mjs", "--out", local, "--verify", "--publish-check"], verifyEnv);
  const tarballs = join(local, "tarballs");
  const tgzNames = ["sdk", "cli"].map((name) => `liminalia-${name}-${version}.tgz`);
  if (publish) await publicPackages(version, tarballs, artifacts);
  else for (const name of tgzNames) copyFileSync(join(tarballs, name), join(artifacts, name));
  const vsix = vsixName(version);
  if (publish) copyPublishedExtension(work, head, tag, vsix, join(artifacts, vsix));
  else {
    run("pnpm", ["--filter", "@liminalia/vscode", "run", "package"], env);
    copyFileSync(join(ROOT, "packages/vscode", vsix), join(artifacts, vsix));
  }

  const out = join(ROOT, "packages/studio-desktop/out", version);
  // パッケージ作成が途中で止まっても既存のチェック用ファイルを公開しない。
  if (existsSync(out)) {
    const backup = mkdtempSync(join(ROOT, "packages/studio-desktop/out", "previous-"));
    renameSync(out, join(backup, version));
    console.log("前回の出力の保存先", backup);
  }
  const pack = studioPackageInvocation(
    process.env, version, publish, publish ? url + "/latest/download/update.json" : "https://example.invalid/update.json",
    publicKey, publish ? "https://github.com/" + RELEASES + "/issues/new?title={title}&body={body}" : "",
  );
  if (publish) console.log("配布用のアプリを作成し、起動を確認します。署名と公証の処理には時間がかかることがあります。");
  runStudioPackage(pack, ROOT);
  const binaries = studioAssets(version);
  for (const name of binaries) copyFileSync(join(out, name), join(artifacts, name));
  const notes = join(work, "notes.txt");
  writeFileSync(notes, changelogSection(version));
  run("pnpm", ["run", "studio:update-manifest", "--version", version, "--page", page, "--notes-file", notes], env);
  const manifest = join(artifacts, "update.json");
  copyFileSync(join(out, "update/update.json"), manifest);
  run(process.execPath, ["scripts/sign-update-manifest.cjs", manifest], {
    PATH: process.env.PATH, LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM: privateKeyPem, LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY: publicKey,
  });
  const signed = read(manifest);
  if (signed.app?.version !== version || !update.verifyManifestSignature(signed, [publicKey]).ok) throw new Error("更新情報の署名が無効です");
  for (const key of ["mac-arm64", "mac-x64", "windows"]) {
    const zip = signed.app.files[key];
    const expected = "Liminalia-Studio-" + version + "-" + (key === "windows" ? "windows-x64" : key) + ".zip";
    if (!zip || zip.url !== expected || zip.size !== statSync(join(artifacts, expected)).size || zip.sha256 !== sha256File(join(artifacts, expected))) throw new Error("更新用 ZIP の照合に失敗しました: " + key);
  }
  const macNotarized = ["arm64", "x64"].every((arch) => read(join(out, "mac-" + arch, "Liminalia Studio.app/Contents/Resources/app/package.json")).liminaliaStudio?.notarized);
  const winSigned = !!read(join(out, "windows/Liminalia Studio/resources/app/package.json")).liminaliaStudio?.codeSigned;
  const beta = !(macNotarized && winSigned);
  const body = publicReleaseBody(version, artifacts, { beta, macNotarized, winSigned });
  const files = [...binaries, vsix, ...tgzNames, "update.json"].map((name) => join(artifacts, name));
  writeFileSync(join(work, "release.md"), body);
  console.log("生成先", artifacts);
  if (!publish) return;
  if (review) await reviewArtifacts(tag, files);

  if (checkSource(version, output) !== head) throw new Error("作業中に HEAD が変わりました");
  checkRelease(version);
  // 先に draft リリースとして作成・アップロードし、全アセットのサイズと SHA-256 がローカル成果物と一致した場合のみ公開状態に切り替える
  const draft = JSON.parse(execFileSync("gh", ["api", releaseRoot, "--method", "POST", "--input", "-"], {
    env: toolEnv("gh"),
    input: JSON.stringify({ tag_name: tag, target_commitish: head, name: `Liminalia Studio ${version}${beta ? "（ベータ版）" : ""}`, body: body + `\n[Source](https://github.com/${SOURCE}/commit/${head})\n`, draft: true }),
    encoding: "utf8",
  }));
  if (!draft.draft || !draft.id || draft.tag_name !== tag) throw new Error("下書きの作成を確認できません");
  run("gh", ["release", "upload", tag, ...files, "--repo", RELEASES]);
  const ready = ghApi(releaseRoot + "/" + draft.id);
  if (!ready.draft || ready.tag_name !== tag) throw new Error("下書きの状態が変わりました");
  checkUploaded(files, ready.assets);
  run("gh", ["api", "--silent", "--method", "PATCH", releaseRoot + "/" + draft.id, "-F", "draft=false", "-f", "make_latest=true"]);
  for (const file of files) run("curl", ["-fsIL", "--retry", "5", "--retry-all-errors", "-o", "/dev/null", url + "/download/" + tag + "/" + basename(file)]);
  const live = await fetch(url + "/latest/download/update.json", { signal: AbortSignal.timeout(30_000) });
  if (!live.ok || update.sha256File(manifest) !== createHash("sha256").update(Buffer.from(await live.arrayBuffer())).digest("hex")) throw new Error("最新の更新情報を確認できません");
  console.log("公開を確認しました", url + "/tag/" + tag);
  await publishLegacyBridge(version, tag, work, signed, privateKeyPem, publicKey);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  release(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
