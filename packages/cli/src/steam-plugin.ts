import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Steam パートナーがこの端末で明示的に追加する。作品やアプリのフォルダには保存しない。
export const STEAM_VERSION = "0.4.0";
const archive = `steamworks.js-${STEAM_VERSION}.tgz`;
const url = `https://registry.npmjs.org/steamworks.js/-/${archive}`;
const bytes = 3149968;
const integrity = "O5TTRs7ucCRql4IA/kYUIQYeghTsXqf3rAm81sC22RDId264LQYqQjuaMEUSqL60I5LdULiGu0W2/A+ZDcKBKA==";
const installedPath = () => join(homedir(), ".liminalia", "tools", "steam", archive);

function checked(data: Buffer): Buffer {
  if (data.length !== bytes || createHash("sha512").update(data).digest("base64") !== integrity) {
    throw new Error(`steamworks.js ${STEAM_VERSION} のファイルが正しくありません`);
  }
  return data;
}

function readArchive(file: string): Buffer {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size !== bytes) throw new Error(`steamworks.js ${STEAM_VERSION} のファイルが正しくありません`);
  return checked(readFileSync(file));
}

/** ビルド時はネットワークアクセスを行わず、ハッシュ照合済みのローカル tarball を全 OS 向けビルドで共通利用する。 */
export function steamPlugin(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const file = env.LIMINALIA_STEAMWORKS_ARCHIVE || installedPath();
  return existsSync(file) ? readArchive(file) : null;
}

export function steamPluginInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return steamPlugin(env) !== null;
  } catch {
    // 破損等で検証に失敗した場合は未導入扱いにして再インストールを許可する（ビルド実行時は readArchive から原因を通知する）
    return false;
  }
}

/** npm のインストールスクリプトは実行しない。取得や照合に失敗しても前のファイルは残す。 */
export async function installSteamPlugin(localFile?: string): Promise<void> {
  const dest = installedPath();
  if (!localFile && steamPluginInstalled({})) return;
  let data: Buffer;
  if (localFile) {
    data = readArchive(localFile);
  } else {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok || !response.body) throw new Error(`steamworks.js を取得できませんでした（HTTP ${response.status}）`);
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > bytes) throw new Error("Steam 連携のファイルが大きすぎます");
      chunks.push(chunk);
    }
    data = checked(Buffer.concat(chunks));
  }
  mkdirSync(dirname(dest), { recursive: true });
  const temp = `${dest}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { force: true });
  }
}

const nativeFiles = {
  win32: ["win64/steam_api64.dll", "win64/steamworksjs.win32-x64-msvc.node"],
  darwin: ["osx/libsteam_api.dylib", "osx/steamworksjs.darwin-arm64.node", "osx/steamworksjs.darwin-x64.node"],
  linux: ["linux64/libsteam_api.so", "linux64/steamworksjs.linux-x64-gnu.node"],
};

/** tarball から対象 OS のランタイムバイナリとライセンス表記のみを展開する（ビルド用の `.lib` 等は除外）。 */
export function stageSteamPlugin(appDir: string, platform: keyof typeof nativeFiles, data: Buffer): void {
  const dest = join(appDir, "node_modules", "steamworks.js");
  const files = ["index.js", "package.json", "LICENSE", ...nativeFiles[platform].map((file) => `dist/${file}`)];
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
  mkdirSync(dest, { recursive: true });
  execFileSync(tar, ["-xzf", "-", "--strip-components", "1", ...files.map((file) => `package/${file}`)], { cwd: dest, input: checked(data) });
  for (const file of files) if (!statSync(join(dest, file)).isFile()) throw new Error(`Steam 連携に必要な ${file} がありません`);
}
