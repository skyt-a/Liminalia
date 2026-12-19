import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { join, posix, relative, sep, win32 } from "node:path";
import { getRawHeader } from "@electron/asar";
import { flipFuses, FuseState, FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";
import { NtExecutable, NtExecutableResource } from "resedit";

/**
 * ビルドしたゲームおよびデスクトップ版 Studio に適用する Electron Fuses。
 * Electron 実行バイナリ内の機能フラグを切り替えるもので、バイナリが変化するためパッケージ化後かつコード署名前の段階で適用する。
 *
 * - RunAsNode: ELECTRON_RUN_AS_NODE で実行ファイルを単体の Node.js として動作させる機能（悪用防止のため無効化）
 * - EnableNodeOptionsEnvironmentVariable: NODE_OPTIONS による任意コード注入を許可する機能（無効化）
 * - EnableNodeCliInspectArguments: --inspect 等のデバッグ引数を許可する機能（内部検査や暗号鍵の抽出防止のため無効化）
 * - EnableEmbeddedAsarIntegrityValidation: app.asar（および assets.asar）の完全性を検証し、改ざん時に起動を拒否する機能（macOS / Windows で有効化）
 * - OnlyLoadAppFromAsar: app.asar からのみ読み込み、resources/app ディレクトリ配置による差し替えを禁止する機能（有効化）
 */

/** ビルド時に設定する Electron Fuses のキー名一覧（FuseV1Options に対応）。 */
export const GAME_FUSE_NAMES = ["RunAsNode", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments", "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar"] as const;
export type GameFuseName = (typeof GAME_FUSE_NAMES)[number];
export type GameFuses = Record<GameFuseName, boolean>;

/**
 * ビルドするゲーム用の Fuses 設定を返す。
 * Node.js としての実行経路（RunAsNode, NODE_OPTIONS, --inspect）は無効化し、asar パッケージ化時は asar 限定読み込みと完全性検証（macOS / Windows）を有効化する。
 * overrides（build.desktop.fuses）で個別に上書きでき、asar 無効（build.asar: false）のまま asar 用 Fuse を有効化しようとした場合は起動不能になるためエラー理由を problem に返す。
 */
export function gameFuses(o: { platform: "darwin" | "win32" | "linux"; asar: boolean; overrides?: Partial<Record<string, boolean>> }): { fuses: GameFuses; problem: string | null } {
  const fuses: GameFuses = {
    RunAsNode: false,
    EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: false,
    // Linux 版 Electron は asar の完全性検証に未対応
    EnableEmbeddedAsarIntegrityValidation: o.asar && o.platform !== "linux",
    OnlyLoadAppFromAsar: o.asar,
  };
  for (const [name, value] of Object.entries(o.overrides ?? {})) {
    if (!(GAME_FUSE_NAMES as readonly string[]).includes(name)) return { fuses, problem: `デスクトップ版の保護設定に指定できない項目「${name}」があります（指定可能: ${GAME_FUSE_NAMES.join("、")}）` };
    if (typeof value !== "boolean") return { fuses, problem: `デスクトップ版の保護設定の項目「${name}」は true か false で指定してください` };
    fuses[name as GameFuseName] = value;
  }
  if (!o.asar && (fuses.OnlyLoadAppFromAsar || fuses.EnableEmbeddedAsarIntegrityValidation)) return { fuses, problem: "ファイルのアーカイブ化が無効なときは、改ざん検証やアーカイブ専用読み込みの保護設定を有効にできません" };
  return { fuses, problem: null };
}

/**
 * Electron バイナリに Fuses を書き込む。electron には macOS なら .app、Windows なら .exe、Linux なら実行ファイルのパスを渡す。
 * macOS の Universal バイナリでは両アーキテクチャのスライスに書き込まれる。
 */
export async function applyFuses(electron: string, fuses: Partial<GameFuses>): Promise<void> {
  const config: Record<number, boolean> = {};
  for (const [name, value] of Object.entries(fuses)) if (value !== undefined) config[FuseV1Options[name as GameFuseName]] = value;
  await flipFuses(electron, { version: FuseVersion.V1, ...config });
}

/** バイナリに書き込まれている Fuses の状態（Fuse 名 → 有効フラグ）を読み取る。検証用。 */
export async function readFuses(electron: string): Promise<Partial<Record<GameFuseName, boolean>>> {
  const wire = (await getCurrentFuseWire(electron)) as unknown as Record<number, FuseState>;
  const out: Partial<Record<GameFuseName, boolean>> = {};
  for (const name of GAME_FUSE_NAMES) {
    const state = wire[FuseV1Options[name]];
    if (state === FuseState.ENABLE || state === FuseState.DISABLE) out[name] = state === FuseState.ENABLE;
  }
  return out;
}

/** asar ヘッダー（エントリ一覧 JSON）の SHA-256 ハッシュを計算する。Electron 起動時の完全性検証値（@electron/packager と同一方式）。 */
export function asarHeaderHash(asar: string): string {
  return createHash("sha256").update(getRawHeader(asar).headerString).digest("hex");
}

// ---- macOS: Info.plist の ElectronAsarIntegrity と Electron Framework 内のダイジェスト ----

/** Electron 41 以降で Info.plist の改ざん検知用に Electron Framework バイナリ内へ埋め込まれるダイジェスト領域のセンチネル文字列。 */
const DIGEST_SENTINEL = Buffer.from("AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A");

type MacIntegrity = Record<string, { algorithm: string; hash: string }>;

/** ElectronAsarIntegrity の SHA-256 ダイジェストを計算する（Electron の integrity_digest.mm と同様、キー昇順でパス・アルゴリズム・ハッシュを連結）。 */
export function macIntegrityDigest(integrity: MacIntegrity): Buffer {
  const h = createHash("sha256");
  for (const key of Object.keys(integrity).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    h.update(key);
    h.update(integrity[key]!.algorithm);
    h.update(integrity[key]!.hash);
  }
  return h.digest();
}

/** ファイル内のセンチネル出現オフセットをすべて返す（Universal バイナリなら 2 箇所）。 */
function findAll(file: string, needle: Buffer): number[] {
  const data = readFileSync(file);
  const out: number[] = [];
  for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at + 1)) out.push(at);
  return out;
}

/** Electron Framework バイナリ内のダイジェストスロット（センチネル直後の used 1B + version 1B + digest 32B）を読み取る。 */
function readDigestSlots(framework: string): { at: number; used: number; version: number; digest: Buffer }[] {
  const fd = openSync(framework, "r");
  try {
    return findAll(framework, DIGEST_SENTINEL).map((at) => {
      const slot = Buffer.alloc(34);
      readSync(fd, slot, 0, 34, at + DIGEST_SENTINEL.length);
      return { at, used: slot[0]!, version: slot[1]!, digest: slot.subarray(2) };
    });
  } finally {
    closeSync(fd);
  }
}

/**
 * macOS アプリの完全性検証リストに追加の asar（assets.asar 等）を登録する。
 * EnableEmbeddedAsarIntegrityValidation 有効時はアプリ内の全 asar が登録されていないと起動しない（Electron の archive.cc）。
 * @electron/packager が書き込んだ既存ダイジェストとの一致を事前確認したうえで、Info.plist の ElectronAsarIntegrity と Electron Framework 内のダイジェストを更新する。
 * 更新できない場合はエラー理由を返す（呼び出し側で完全性検証 Fuse を無効化する）。
 */
export function addMacAsarIntegrity(app: string, asars: string[]): string | null {
  const plist = join(app, "Contents", "Info.plist");
  let integrity: MacIntegrity;
  try {
    integrity = JSON.parse(execFileSync("plutil", ["-extract", "ElectronAsarIntegrity", "json", "-o", "-", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as MacIntegrity;
  } catch {
    // ElectronAsarIntegrity が存在しない場合はエラー理由を返す
    return "アプリの改ざん検証情報が見つかりませんでした";
  }
  const framework = join(app, "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework");
  const slots = readDigestSlots(framework);
  // パッケージャが書き込んだ既存ダイジェストと再計算値が一致するか検証する（不一致ならフォーマット変更等のため更新不可）
  const before = macIntegrityDigest(integrity);
  for (const s of slots) if (s.used === 1 && (s.version !== 1 || !s.digest.equals(before))) return "アプリの改ざん検証情報が一致しませんでした";
  for (const asar of asars) {
    const key = relative(join(app, "Contents"), asar).split(sep).join(posix.sep);
    const value = { algorithm: "SHA256", hash: asarHeaderHash(asar) };
    integrity[key] = value;
    spawnSync("/usr/libexec/PlistBuddy", ["-c", `Delete :ElectronAsarIntegrity:${key}`, plist], { stdio: "ignore" });
    for (const cmd of [`Add :ElectronAsarIntegrity:${key} dict`, `Add :ElectronAsarIntegrity:${key}:algorithm string ${value.algorithm}`, `Add :ElectronAsarIntegrity:${key}:hash string ${value.hash}`]) {
      execFileSync("/usr/libexec/PlistBuddy", ["-c", cmd, plist], { stdio: "ignore" });
    }
  }
  if (slots.length > 0) {
    const slot = Buffer.concat([Buffer.from([1, 1]), macIntegrityDigest(integrity)]);
    const fd = openSync(framework, "r+");
    try {
      for (const s of slots) writeSync(fd, slot, 0, slot.length, s.at + DIGEST_SENTINEL.length);
    } finally {
      closeSync(fd);
    }
  }
  return null;
}

// ---- Windows: 実行ファイル内の PE リソース INTEGRITY/ELECTRONASAR ----

interface WindowsIntegrityEntry {
  file: string;
  alg: string;
  value: string;
}

/** Windows 実行ファイルの PE リソース INTEGRITY/ELECTRONASAR から asar 完全性検証エントリ（JSON）を読み取る。存在しなければ null。 */
export function windowsAsarIntegrity(exe: string): WindowsIntegrityEntry[] | null {
  const res = NtExecutableResource.from(NtExecutable.from(readFileSync(exe)));
  const entry = res.entries.find((e) => e.type === "INTEGRITY" && e.id === "ELECTRONASAR");
  return entry ? (JSON.parse(Buffer.from(entry.bin).toString("utf8")) as WindowsIntegrityEntry[]) : null;
}

/**
 * Windows 実行ファイルの PE リソース INTEGRITY/ELECTRONASAR に追加の asar（resources/assets.asar 等）を登録する。
 * Electron の仕様に合わせて実行ファイルのあるディレクトリからの相対パスを小文字化して格納する。
 * 更新できない場合はエラー理由を返す（呼び出し側で完全性検証 Fuse を無効化する）。
 */
export function addWindowsAsarIntegrity(exe: string, folder: string, asars: string[]): string | null {
  const executable = NtExecutable.from(readFileSync(exe));
  const res = NtExecutableResource.from(executable);
  const entry = res.entries.find((e) => e.type === "INTEGRITY" && e.id === "ELECTRONASAR");
  if (!entry) return "実行ファイルにアプリの改ざん検証情報が見つかりませんでした";
  const list = JSON.parse(Buffer.from(entry.bin).toString("utf8")) as WindowsIntegrityEntry[];
  for (const asar of asars) {
    const file = relative(folder, asar).split(sep).join(win32.sep);
    const at = list.findIndex((e) => e.file.toLowerCase() === file.toLowerCase());
    const item = { file, alg: "SHA256", value: asarHeaderHash(asar) };
    if (at === -1) list.push(item);
    else list[at] = item;
  }
  const json = Buffer.from(JSON.stringify(list), "utf8");
  entry.bin = json.buffer.slice(json.byteOffset, json.byteOffset + json.length);
  res.outputResource(executable);
  writeFileSync(exe, Buffer.from(executable.generate()));
  return null;
}
