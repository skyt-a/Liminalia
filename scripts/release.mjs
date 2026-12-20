import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { engineVersion, unreleasedIsEmpty, versionDrift } from "./version.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const SOURCE = "skyt-a/Liminalia";
export const RELEASES = SOURCE;
export const LEGACY_RELEASES = "skyt-a/liminalia-releases";
const CHANGELOG_FILE = join(ROOT, "CHANGELOG.md");

export function releaseVersion() {
  const version = engineVersion(ROOT);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("正式な版番号が必要です");
  const drift = versionDrift(ROOT);
  if (drift.length) throw new Error(drift.join("\n"));
  if (!changelogSection(version) || !unreleasedIsEmpty(readFileSync(CHANGELOG_FILE, "utf8"))) throw new Error("CHANGELOG.md と配布する版をそろえてください");
  return version;
}

const read = (command, ...args) => execFileSync(command, args, { cwd: ROOT, encoding: "utf8" }).trim();
export const ghApi = (path) => JSON.parse(read("gh", "api", path));

/** 本番リリース処理が、公開リポジトリ（skyt-a/Liminalia）のタグと同一コミットから実行されていることを検証する。 */
export function checkSource(version, run = read) {
  if (run("git", "status", "--porcelain")) throw new Error("作業ツリーに未コミットの変更があります");
  const head = run("git", "rev-parse", "HEAD");
  const repo = JSON.parse(run("gh", "api", "repos/" + SOURCE));
  if (repo.visibility !== "public" || repo.full_name !== SOURCE) throw new Error("正本が公開されていません");
  const tagged = JSON.parse(run("gh", "api", "repos/" + SOURCE + "/commits/v" + version));
  if (!head || tagged.sha !== head) throw new Error("公開タグと HEAD が一致しません");
  return head;
}

/** npm レジストリから公開済みパッケージのメタデータを実際に取得し、一般の CI 環境からインストール可能な状態になっていることを確認する（stage publish 完了直後の未反映を防ぐ）。 */
export async function checkRegistry(version, request = fetch) {
  const results = [];
  for (const dir of ["sdk", "cli"]) {
    const name = "@liminalia/" + dir;
    const res = await request("https://registry.npmjs.org/" + name + "/" + version, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(name + "@" + version + " を npm から取得できません。承認と公開状況を確認してください（HTTP " + res.status + "）");
    const pkg = await res.json();
    if (pkg.name !== name || pkg.version !== version || pkg.license !== "MIT" || !pkg.dist?.integrity) throw new Error(name + " の公開済み情報が一致しません");
    results.push({ name, file: "liminalia-" + dir + "-" + version + ".tgz", integrity: pkg.dist.integrity });
  }
  return results;
}

/** CHANGELOG.md から指定バージョンの変更履歴セクションを抽出する。該当セクションが無ければ空文字列を返す。 */
export function changelogSection(version, text = existsSync(CHANGELOG_FILE) ? readFileSync(CHANGELOG_FILE, "utf8") : "") {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^##\\s+${escaped}(?:\\s|（|\\(|$)`);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return "";
  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join("\n").trim();
}

/** ファイルの SHA-256 ハッシュを 16 進文字列で返す（大容量の配布バイナリでもメモリを圧迫しないようチャンク単位で読み込む）。 */
export function sha256File(file) {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes = 0;
    while ((bytes = readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, bytes));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** VS Code 拡張の配布用 VSIX ファイル名を返す（packages/vscode/scripts/package.ts の出力名と対応）。 */
export const vsixName = (version) => `liminalia-${version}.vsix`;

/** GitHub Release（skyt-a/Liminalia）に掲載する本文を生成する。 */
export function publicReleaseBody(version, dir, options = {}) {
  const beta = options.beta ?? false;
  const macNotarized = options.macNotarized ?? !beta;
  const winSigned = options.winSigned ?? !beta;
  const notes = changelogSection(version, options.changelog);
  const parts = [`Liminalia Studio ${version}${beta ? " のベータ版です。" : " です。"}`];
  if (notes) parts.push(notes);
  if (!macNotarized && !winSigned) {
    parts.push("Mac 版は Apple の公証を、Windows 版はコード署名を受けていません。初めて開く際の手順は[ダウンロードページ](https://liminalia.skyta.dev/download/)をご覧ください。Windows 版は実機での動作確認が必要です。");
  } else if (!macNotarized) {
    parts.push("Mac 版は Apple の公証を受けていません。初めて開く際の手順は[ダウンロードページ](https://liminalia.skyta.dev/download/)をご覧ください。");
  } else if (!winSigned) {
    parts.push("Windows 版はコード署名を受けていません。初めて開く際の手順は[ダウンロードページ](https://liminalia.skyta.dev/download/)をご覧ください。Windows 版は実機での動作確認が必要です。");
  }
  const vsix = vsixName(version);
  const hasVsix = Boolean(dir && existsSync(join(dir, vsix)));
  if (hasVsix) parts.push(`VS Code の拡張機能は \`${vsix}\` です。VS Code のコマンドパレットで「拡張機能: VSIX からのインストール…」を選び、このファイルを指定して入れます。`);
  parts.push(`Liminalia Studio ${version}${beta ? " (beta)" : ""}. See the [download page](https://liminalia.skyta.dev/en/download/) for installation instructions.`);
  if (hasVsix) parts.push(`The VS Code extension is \`${vsix}\`. Install it with "Extensions: Install from VSIX..." in the VS Code Command Palette.`);
  const isTarball = (name) => name.startsWith("liminalia-") && name.endsWith("-" + version + ".tgz");
  if (dir && existsSync(dir) && readdirSync(dir).some(isTarball)) {
    parts.push("SDK と CLI の npm パッケージを添付しています。ソースとライセンスは [Liminalia](https://github.com/skyt-a/Liminalia) を参照してください。");
  }
  if (dir && existsSync(dir)) {
    const prefix = `Liminalia-Studio-${version}-`;
    const files = readdirSync(dir)
      .filter((name) => (name.startsWith(prefix) && /\.(dmg|zip|exe)$/i.test(name)) || name === vsix || isTarball(name))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (files.length > 0) {
      const sums = files.map((name) => `${sha256File(join(dir, name))}  ${name}`);
      parts.push(`## SHA-256\n\n\`\`\`\n${sums.join("\n")}\n\`\`\``);
    }
  }
  return `${parts.join("\n\n")}\n`;
}
