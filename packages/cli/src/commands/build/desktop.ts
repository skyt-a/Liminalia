import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createPackage } from "@electron/asar";
import { packager } from "@electron/packager";
import type { ProjectConfig } from "@liminalia/project";
import { childPath } from "@liminalia/project/contained-path";
import { decodePng, encodePng, resizePixels } from "@liminalia/web/pwa-icons";
import { THIRD_PARTY_LICENSES_FILE } from "../../build-licenses.ts";
import { encryptAssetFile, encryptProjectFiles, hashFile, relativeName } from "../../encrypt.ts";
import { desktopDir, electronVersion as engineElectronVersion } from "../../engine-paths.ts";
import { addMacAsarIntegrity, addWindowsAsarIntegrity, applyFuses, type GameFuses } from "../../fuses.ts";
import { buildInstaller, fileVersion } from "../../installer/nsis.ts";
import { linuxDesktopEntry, linuxLauncher, linuxLauncherName } from "../../linux.ts";
import { pngIcon } from "../../mobile/android.ts";
import { macSigning, notarizeMacApp, signMacApp } from "../../sign/mac.ts";
import { signError } from "../../sign/windows.ts";
import { stageSteamPlugin } from "../../steam-plugin.ts";
import { tarGz } from "../../tar.ts";
import { zipFolder } from "../../zip.ts";
import { templateDir } from "../new.ts";
import { folderFiles, writeAssetLists } from "./assets.ts";
import { copyFile, fail, sizeOf, stamp, step, walk, type BuildSession } from "./shared.ts";
import { movePath } from "./output.ts";
import { updateFor, wrapCommand } from "./steam-update.ts";

/** ロケール識別子やファイル名（"zh-Hans", "pt_BR.lproj", "en-US.pak", "ja_FEMININE.lproj" 等）から主言語サブタグ（"zh", "pt", "en", "ja"）を取り出す。 */
const primaryLanguage = (name: string): string => name.replace(/\.(lproj|pak)$/i, "").split(/[-_]/)[0]!.toLowerCase();

/**
 * Electron のロケールファイル（Windows / Linux の locales/*.pak、macOS の *.lproj）のうち、languages（プロジェクトの対応言語）および英語のいずれとも
 * 主言語サブタグが一致しないものを削除し、削除件数を返す（例: "zh" 指定時は zh-CN と zh-TW の両方を残し、macOS の Base.lproj も保持する）。
 * Chromium は OS 言語に対応するロケールが無い場合に en-US へフォールバックするため、英語は常に保持する。
 */
export function removeElectronLocales(dirs: string[], languages: string[]): number {
  const keep = new Set(["en", ...languages.map(primaryLanguage)]);
  let removed = 0;
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!/\.(lproj|pak)$/i.test(name) || name === "Base.lproj" || keep.has(primaryLanguage(name))) continue;
      // macOS アプリの Resources 直下にある非ロケール用 .pak（chrome_100_percent.pak など）は削除対象から除外する
      if (name.endsWith(".pak") && !dir.endsWith("locales")) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

/**
 * デスクトップ版アイコン設定（build.icon、Windows は build.winIcon も参照）の不備を検査する。
 * 未設定、ファイル不在、または初期テンプレートの仮アイコン（templates/default/icon.png）のまま変更されていない場合は理由メッセージを返し、問題なければ null を返す。
 */
export function desktopIconProblem(root: string, icon: string | undefined, winIcon?: string): string | null {
  if (!icon) return winIcon ? "アイコンが未設定です。Mac 版は既定のアイコンになります（プロジェクト設定の「アイコン」に 1024px の PNG 画像を指定してください）" : "アイコンが未設定です。Mac 版は既定のアイコン、Windows 版と Linux 版はアイコンなしで書き出します（プロジェクト設定の「アイコン」に 1024px の PNG 画像を指定してください）";
  const file = resolve(root, icon);
  if (!existsSync(file)) return `アイコン ${icon} が見つかりません`;
  let placeholder: string | null = null;
  try {
    placeholder = join(templateDir("default"), "icon.png");
  } catch {
    // テンプレートディレクトリが存在しない環境（単体配布時など）では仮アイコンとの比較をスキップする
  }
  const hash = (f: string) => hashFile(f, "sha1").toString("hex");
  if (placeholder && existsSync(placeholder) && hash(placeholder) === hash(file)) return `アイコン ${icon} がひな形の仮のアイコンのままです。配布前にプロジェクトのアイコンに差し替えてください`;
  return null;
}

/** デスクトップ版ターゲットごとの対応 CPU アーキテクチャ候補（先頭がデフォルト値）とターゲット別環境変数名。 */
const DESKTOP_ARCHES = {
  mac: { arches: ["universal", "arm64", "x64"], env: "LIMINALIA_MAC_ARCH" },
  windows: { arches: ["x64", "arm64", "ia32"], env: "LIMINALIA_WINDOWS_ARCH" },
  linux: { arches: ["x64", "arm64"], env: "LIMINALIA_LINUX_ARCH" },
} as const;

type DesktopArch<T extends keyof typeof DESKTOP_ARCHES> = (typeof DESKTOP_ARCHES)[T]["arches"][number];

/**
 * デスクトップ版ターゲットの CPU アーキテクチャを決定して検証する。
 * 優先順はターゲット別環境変数（LIMINALIA_MAC_ARCH / LIMINALIA_WINDOWS_ARCH / LIMINALIA_LINUX_ARCH）、共通環境変数 LIMINALIA_ARCH、liminalia.json の build.<target>.arch
 * （1 回のビルドでターゲットごとに異なるアーキテクチャを指定する場合はターゲット別環境変数を使用する）。
 * macOS のデフォルトは universal（Intel / Apple Silicon 両対応の単一バイナリ。arm64 または x64 単体に絞るとサイズは約半分になる）。
 * Windows と Linux のデフォルトは x64（LIMINALIA_ARCH=universal 指定時は Windows / Linux では未指定と同じ既定値として扱う）。
 */
export function desktopArch<T extends keyof typeof DESKTOP_ARCHES>(target: T, env: Readonly<Record<string, string | undefined>>, fromConfig: string | undefined): DesktopArch<T> {
  const spec = DESKTOP_ARCHES[target];
  const own = env[spec.env] || undefined;
  const shared = env.LIMINALIA_ARCH && !(target !== "mac" && env.LIMINALIA_ARCH === "universal") ? env.LIMINALIA_ARCH : undefined;
  const [arch, from] = own ? [own, spec.env] : shared ? [shared, "LIMINALIA_ARCH"] : fromConfig ? [fromConfig, `build.${target}.arch`] : [spec.arches[0], ""];
  if ((spec.arches as readonly string[]).includes(arch)) return arch as DesktopArch<T>;
  const hint = from === "LIMINALIA_ARCH" ? "。LIMINALIA_ARCH はどの書き出し先にも効くので、先ごとに決めるなら LIMINALIA_MAC_ARCH、LIMINALIA_WINDOWS_ARCH、LIMINALIA_LINUX_ARCH に書きます" : "";
  const list = spec.arches.join("、");
  // 英語ログ翻訳テーブル（build-lines-en.ts）がターゲット別の固定文面でマッチさせるため、ターゲット名を動的に先頭展開せず分岐で記述する
  if (target === "mac") return fail(`Mac 版の CPU（${from}）は ${list} のどれかです: ${arch}${hint}`);
  if (target === "windows") return fail(`Windows 版の CPU（${from}）は ${list} のどれかです: ${arch}${hint}`);
  return fail(`Linux 版の CPU（${from}）は ${list} のどれかです: ${arch}${hint}`);
}

/**
 * デスクトップ版に同梱される Electron ランタイム側のライセンスファイル一覧。
 * LICENSE は Electron 本体、LICENSES.chromium.html は Chromium およびその同梱コンポーネント（FFmpeg、Node.js 等）のライセンス表記。
 * Windows / Linux ではアプリディレクトリ内、macOS では .app と同じ階層に出力されるため、macOS の zip / dmg 生成時は .app と並べて格納する
 * （公式サイト /license/third-party/ の同梱ライセンス説明と整合させる）。
 */
export const ELECTRON_LICENSE_FILES = ["LICENSE", "LICENSES.chromium.html"] as const;

/** デスクトップ版に同梱する全ライセンスファイル一覧（Electron 側ライセンスとゲーム側サードパーティライセンスの合計）。 */
export const DESKTOP_LICENSE_FILES = [...ELECTRON_LICENSE_FILES, THIRD_PARTY_LICENSES_FILE] as const;

/**
 * macOS の .app バンドルを ditto コマンドで zip 化する（Finder の「圧縮」と同等の形式で、Framework 内のシンボリックリンク・実行権限・コード署名・拡張属性を保持する。
 * 汎用 zip コマンドや yazl ではシンボリックリンクが実体化されて署名が破損するため ditto を使用する）。
 * extras（ライセンスファイル等）が指定された場合は、存在するファイルのみ zip ルート直下に .app と並べて格納する。
 */
export function macAppZip(app: string, zipPath: string, extras: readonly string[] = []): string {
  rmSync(zipPath, { force: true });
  const files = extras.filter((f) => existsSync(f));
  if (files.length === 0) {
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zipPath]);
    return zipPath;
  }
  // .app と同梱ファイルを一時ステージングディレクトリに並べ、そのディレクトリ全体を zip 化する
  const stage = `${zipPath}.parts`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  try {
    execFileSync("ditto", [app, join(stage, basename(app))]);
    for (const f of files) copyFileSync(f, join(stage, basename(f)));
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", stage, zipPath]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return zipPath;
}

/**
 * macOS の .app バンドルから hdiutil で配布用 dmg を作成する（内部に .app と /Applications へのシンボリックリンク「Applications」を配置する）。
 * extras（ライセンスファイル等）が指定された場合は、存在するファイルのみ .app と並べて格納する。
 */
export function macAppDmg(app: string, dmgPath: string, volume: string, work: string, extras: readonly string[] = []): string {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  execFileSync("ditto", [app, join(work, basename(app))]);
  for (const f of extras) if (existsSync(f)) copyFileSync(f, join(work, basename(f)));
  symlinkSync("/Applications", join(work, "Applications"));
  rmSync(dmgPath, { force: true });
  const r = spawnSync("hdiutil", ["create", "-volname", volume, "-srcfolder", work, "-fs", "HFS+", "-format", "UDZO", "-ov", dmgPath], { encoding: "utf8" });
  rmSync(work, { recursive: true, force: true });
  if (r.status !== 0) fail(`dmg を作成できませんでした\n${(r.stderr || r.stdout || "").trim()}`);
  return dmgPath;
}

/** デスクトップ版パッケージングに使用する Electron のバージョンを取得する（engine-paths.ts 参照。解決できない場合は例外を投げる）。 */
function electronVersion(): string {
  const version = engineElectronVersion();
  if (!version) throw new Error("デスクトップ版アプリの作成に必要な実行環境のバージョンを取得できませんでした");
  return version;
}

/**
 * Windows 版アプリ用のアイコン（.ico）を用意する。build.winIcon が指定されていればそれを使い、未指定なら build.icon（macOS 版と共通の PNG）から生成する。
 * 生成する .ico は各サイズの PNG フレームを格納する形式（Windows Vista 以降で標準対応）のため Wine 等は不要。
 * macOS では sips、それ以外の OS では PNG デコーダ・リサイザを用いて 16〜256px の各サイズを生成する。
 */
export function windowsIcon(work: string, root: string, winIcon: string | undefined, icon: string | undefined): string | null {
  if (winIcon) {
    const ico = resolve(root, winIcon);
    if (existsSync(ico)) return ico;
    console.log(`  警告: アイコン ${winIcon} が見つかりません`);
  }
  const png = pngIcon(icon ? resolve(root, icon) : null, work);
  if (!png) return null;
  const images: Buffer[] = [];
  const widthOf = (data: Buffer) => data.readUInt32BE(16);
  if (process.platform === "darwin") {
    for (const size of [16, 24, 32, 48, 64, 128, 256]) {
      const out = join(work, `win-icon-${size}.png`);
      execFileSync("sips", ["-s", "format", "png", "-z", String(size), String(size), png, "--out", out], { stdio: "ignore" });
      images.push(readFileSync(out));
    }
  } else {
    // macOS 以外（Linux CI 環境など）では内蔵 PNG リサイザで縮小する（@liminalia/web の pwa-icons.ts）。デコード非対応形式の PNG は 256px 以下であればそのまま格納する
    const data = readFileSync(png);
    const decoded = decodePng(data);
    if (decoded && decoded.width === decoded.height) {
      for (const size of [16, 24, 32, 48, 64, 128, 256]) images.push(encodePng(resizePixels(decoded, size, size)));
    } else if (widthOf(data) > 256) {
      console.log("  警告: アイコンが 256px より大きく、この OS では縮小できないため、Windows 版はアイコンなしで書き出します（Windows 用アイコンに .ico ファイルを指定すると使用されます）");
      return null;
    } else images.push(data);
  }
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const w = widthOf(img);
    const h = img.readUInt32BE(20);
    const at = 6 + i * 16;
    header.writeUInt8(w >= 256 ? 0 : w, at);
    header.writeUInt8(h >= 256 ? 0 : h, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(img.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += img.length;
  });
  const out = join(work, "icon.ico");
  writeFileSync(out, Buffer.concat([header, ...images]));
  return out;
}

/** PNG（実体が ICO でも可）から macOS 用の .icns アイコンを生成する。解像度が小さい場合は粗くなる旨を警告する。 */
function macIcon(work: string, root: string, icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  const src = resolve(root, icon);
  if (!existsSync(src)) {
    console.log(`  警告: アイコン ${icon} が見つかりません`);
    return undefined;
  }
  if (src.endsWith(".icns")) return src;
  if (process.platform !== "darwin") return undefined;
  const base = join(work, "icon-base.png");
  execFileSync("sips", ["-s", "format", "png", src, "--out", base], { stdio: "ignore" });
  const width = Number(/pixelWidth: (\d+)/.exec(execFileSync("sips", ["-g", "pixelWidth", base], { encoding: "utf8" }))?.[1] ?? 0);
  if (width < 512) console.log(`  警告: アイコン ${basename(src)} が ${width}px しかないため、Mac では粗く表示されます（512px 以上を推奨）`);
  const set = join(work, "icon.iconset");
  rmSync(set, { recursive: true, force: true });
  mkdirSync(set, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) {
    for (const [size, name] of [[s, `icon_${s}x${s}.png`], [s * 2, `icon_${s}x${s}@2x.png`]] as const) {
      execFileSync("sips", ["-z", String(size), String(size), base, "--out", join(set, name)], { stdio: "ignore" });
    }
  }
  const icns = join(work, "icon.icns");
  execFileSync("iconutil", ["-c", "icns", set, "-o", icns]);
  return icns;
}

/** ビルドしたデスクトップアプリを起動し、タイトル画面到達時のスクリーンショット撮影と正常終了を確認する（desktop/main.cjs の LIMINALIA_SMOKE モードを使用）。 */
function verifyDesktop(executable: string, shot: string): void {
  console.log("  確認: 起動してタイトル画面が表示されるまで待機");
  const r = spawnSync(executable, [], { env: { ...process.env, LIMINALIA_SMOKE: shot }, encoding: "utf8", timeout: 150_000 });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.status !== 0 || !output.includes("LIMINALIA_SMOKE ok")) fail(`書き出したアプリが正しく起動しません\n${output.split("\n").slice(-20).join("\n")}`);
  if (output.split("\n").some((l) => l.startsWith("error:"))) fail(`書き出したアプリでエラーが出ました\n${output}`);
  console.log(`  確認: タイトル画面まで起動しました（${shot}）`);
}

type SteamResolved = ReturnType<typeof import("./steam-update.ts").steamFor>;
type WindowsInstallerCfg = Exclude<NonNullable<NonNullable<ProjectConfig["build"]>["windows"]>["installer"], boolean | undefined>;

export interface DesktopTargetOptions {
  arches: { mac: DesktopArch<"mac">; windows: DesktopArch<"windows">; linux: DesktopArch<"linux"> };
  useAsar: boolean;
  resizable: boolean;
  zip: boolean;
  macZip: boolean;
  macDmg: boolean;
  assetKey: Buffer;
  steam: SteamResolved;
  steamArchive: Buffer | null;
  macSign: ReturnType<typeof macSigning>;
  installer: WindowsInstallerCfg | null;
  makensis: string | null;
  fusesFor: (platform: "darwin" | "win32" | "linux") => GameFuses | null;
  signWin: (file: string) => void;
}

async function stageElectronApp(s: BuildSession, d: DesktopTargetOptions, platform: "darwin" | "win32" | "linux"): Promise<string> {
  const { project, config: cfg, build: b, work, webDir, appName, version, compressedFor, addCsp } = s;
  const appDir = join(work, "electron-app");
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  const desktop = desktopDir();
  // Steam 連携ランタイム（steam.cjs）はゲーム内 Steam 機能を使用するプロジェクトにのみ同梱する
  for (const f of readdirSync(desktop)) {
    if (!f.endsWith(".cjs") || (f === "steam.cjs" && !d.steamArchive)) continue;
    copyFile(join(desktop, f), join(appDir, f));
  }
  cpSync(webDir, join(appDir, "web"), { recursive: true });
  addCsp(join(appDir, "web", "index.html"));
  // デスクトップ版圧縮アセット（build.desktop.compress）のマニフェストを出力する（アセット実体は後続の addAssets で resources 配下に格納する）
  const small = await compressedFor("desktop");
  if (small) writeAssetLists(join(appDir, "web", "project"), small);
  // シナリオ・データ・キャスト・翻訳・フローチャートも暗号化する（build.encrypt 有効時。アプリ実行時に復号する）
  if (b.encrypt) encryptProjectFiles(join(appDir, "web"), d.assetKey);
  const updateCfg = updateFor(b.update, d.steam);
  // デスクトップ版カスタムストア連携モジュール（build.store.desktop）。Steam 版では使用せず、有効時は親ディレクトリごと store/ にコピーする
  let storeModule: string | null = null;
  if (!d.steam && b.store?.desktop?.module) {
    const file = resolve(project.root, b.store.desktop.module);
    if (!existsSync(file)) fail(`デスクトップ版ストア連携モジュールのファイル ${b.store.desktop.module} が見つかりません`);
    cpSync(dirname(file), join(appDir, "store"), { recursive: true });
    storeModule = `store/${basename(file)}`;
    console.log(`  ストア連携モジュールを追加: ${relative(project.root, file)}`);
  }
  writeFileSync(
    join(appDir, "game.json"),
    JSON.stringify({
      title: appName,
      id: cfg.id,
      width: project.screen.width,
      height: project.screen.height,
      resizable: d.resizable,
      ...(d.steam ? { steam: d.steamArchive ? d.steam : { appId: d.steam.appId, integration: false } } : {}),
      // セーブデータ保存先（未指定時は Windows / Linux が実行ファイル横、macOS が OS 標準ディレクトリ。main.cjs 側で解決）
      ...(cfg.saves?.location ? { saves: cfg.saves.location } : {}),
      // セーブデータを引き継ぎ可能な旧作・体験版などの「プロジェクト ID → タイトル」マップ（引き継ぎ元のセーブ保存先探索に使用）
      ...(cfg.saves?.carryFrom ? { carryFrom: cfg.saves.carryFrom } : {}),
      // アセット・データ復号用のキー（build.encrypt 有効時）
      ...(b.encrypt ? { encrypt: d.assetKey.toString("base64") } : {}),
      ...(b.gpu === "default" ? { gpu: "default" } : {}),
      ...(cfg.ui?.screen?.fullscreen === false ? { fullscreen: false } : {}),
      // アップデート確認設定（build.update。Steam 版は Steam クライアントが更新を配信するため update.steam 未指定時は含めない）
      ...(updateCfg ? { update: updateCfg } : {}),
      ...(storeModule ? { store: { module: storeModule, ...(b.store?.desktop?.options ? { options: b.store.desktop.options } : {}) } } : {}),
    }),
  );
  if (d.steamArchive) {
    stageSteamPlugin(appDir, platform, d.steamArchive);
    console.log("  Steam 連携機能を追加");
  }
  writeFileSync(
    join(appDir, "package.json"),
    JSON.stringify(
      { name: cfg.id.replace(/[^a-z0-9-]/gi, "-").toLowerCase(), productName: appName, version, author: process.env.LIMINALIA_AUTHOR ?? cfg.author ?? appName, main: "main.cjs", private: true },
      null,
      2,
    ),
  );
  return appDir;
}

/** アセットを暗号化した一時ディレクトリを生成する（build.encrypt のデスクトップ版専用。復号キーは game.json に格納しアプリ側で復号する）。 */
function encryptedAssets(s: BuildSession, d: DesktopTargetOptions, plain: string): string {
  const dir = join(s.work, `assets-encrypted-${basename(plain)}`);
  if (existsSync(dir)) return dir;
  step("素材を暗号化");
  for (const f of walk(plain)) {
    const to = join(dir, relative(plain, f));
    mkdirSync(dirname(to), { recursive: true });
    encryptAssetFile(f, to, d.assetKey, relativeName(plain, f));
  }
  return dir;
}

async function addAssets(s: BuildSession, d: DesktopTargetOptions, resourcesDir: string): Promise<void> {
  const small = (await s.compressedFor("desktop"))?.dir;
  if (d.useAsar || s.build.encrypt) {
    const plain = small ?? s.assetsFolder();
    const source = s.build.encrypt ? encryptedAssets(s, d, plain) : plain;
    if (d.useAsar) return createPackage(source, join(resourcesDir, "assets.asar"));
    s.copyAssets(folderFiles(source), join(resourcesDir, "assets"));
  } else s.copyAssets(small ? folderFiles(small) : s.assets, join(resourcesDir, "assets"));
  // CoW クローンでは Finder 情報などの拡張属性（xattr）も引き継がれ、macOS アプリ内に残ると codesign が失敗するため除去する
  if (process.platform === "darwin") spawnSync("/usr/bin/xattr", ["-cr", join(resourcesDir, "assets")], { stdio: "ignore" });
}

/**
 * Electron Fuses をバイナリに書き込む（build.desktop.fuses。パッケージングとアセット配置の後、コード署名の前に実行する）。
 * electron 引数は macOS なら .app、Windows なら .exe、Linux なら実行ファイルのパス。
 * asar 完全性検証を有効にする場合は、後から追加した assets.asar のハッシュも検証対象リストへ追記する（未登録の asar があると起動できないため。追記不能な環境では完全性検証を無効化して出力する）。
 */
async function lockFuses(d: DesktopTargetOptions, platform: "darwin" | "win32" | "linux", electron: string, resources: string): Promise<void> {
  const fuses = d.fusesFor(platform);
  if (!fuses) {
    console.log("  アプリの保護設定は既定のまま書き出します");
    return;
  }
  const assetsAsar = join(resources, "assets.asar");
  if (fuses.EnableEmbeddedAsarIntegrityValidation && existsSync(assetsAsar)) {
    const problem = platform === "darwin" ? addMacAsarIntegrity(electron, [assetsAsar]) : addWindowsAsarIntegrity(electron, dirname(electron), [assetsAsar]);
    if (problem) {
      console.warn(`  警告: ${problem}。ファイルの改ざん検証を無効にして書き出します`);
      fuses.EnableEmbeddedAsarIntegrityValidation = false;
    }
  }
  await applyFuses(electron, fuses);
  console.log("  アプリの保護設定を適用");
}

/**
 * Electron 同梱のロケールファイルをプロジェクト対応言語と英語のみに削減する（build.desktop.locales で追加指定でき、"all" なら削減しない）。
 * Windows / Linux は locales/*.pak、macOS はアプリ本体および Electron Framework 内の *.lproj が対象。
 */
function trimLocales(s: BuildSession, platform: "darwin" | "win32" | "linux", root: string): void {
  const extra = s.build.desktop?.locales;
  if (extra === "all") return;
  const languages = [...(s.config.languages ?? ["ja"]), ...(extra ?? [])];
  const dirs = platform === "darwin" ? [join(root, "Contents/Resources"), join(root, "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources")] : [join(root, "locales")];
  const removed = removeElectronLocales(dirs, languages);
  if (removed > 0) console.log(`  不要な言語ファイルを除外しました（${removed} 件）`);
}

export async function buildMacTarget(s: BuildSession, d: DesktopTargetOptions): Promise<string[]> {
  const { project, config: cfg, build: b, options: o, out, work, fileName, fileSafeName, version, licensesText } = s;
  const arch = d.arches.mac;
  step(`Mac 版（${arch}）`);
  const icon = macIcon(work, project.root, b.icon);
  const dest = join(out, "mac", `${fileSafeName}_${stamp()}`);
  mkdirSync(dest, { recursive: true });
  const bundleId = process.env.LIMINALIA_BUNDLE_ID ?? b.bundleId ?? `liminalia.game.${cfg.id.replace(/[^A-Za-z0-9.-]/g, "-")}`;
  if (!b.bundleId && !process.env.LIMINALIA_BUNDLE_ID) console.log(`  警告: バンドル ID が未設定のため、既定の ${bundleId} を使います`);
  const [appParent] = await packager({
    dir: await stageElectronApp(s, d, "darwin"),
    out: join(work, "mac"),
    name: fileName,
    platform: "darwin",
    arch,
    electronVersion: electronVersion(),
    appVersion: version,
    appBundleId: bundleId,
    appCategoryType: "public.app-category.adventure-games",
    // steamworks.js の macOS 用ネイティブバイナリは Intel / Apple Silicon 両対応構成で同一パスに入るため、osxUniversal の重複チェック対象として許可する
    ...(arch === "universal" ? { osxUniversal: { x64ArchFiles: "**/node_modules/steamworks.js/dist/osx/**" } } : {}),
    // Steam SDK 等のネイティブバイナリは asar 内から直接ロードできないため app.asar.unpacked へ展開する
    asar: d.useAsar ? { unpack: "**/*.{node,dylib,dll,so}" } : false,
    prune: false,
    overwrite: true,
    quiet: true,
    ...(icon ? { icon } : {}),
  });
  const appPath = join(appParent!, `${fileName}.app`);
  console.log("  素材をコピー");
  await addAssets(s, d, join(appPath, "Contents/Resources"));
  // Electron デフォルトの Info.plist に含まれる未使用の権限要求文言（カメラ・マイク・Bluetooth 等）を削除する
  const plist = join(appPath, "Contents/Info.plist");
  for (const key of ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSAudioCaptureUsageDescription"]) {
    spawnSync("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, plist], { stdio: "ignore" });
  }
  trimLocales(s, "darwin", appPath);
  await lockFuses(d, "darwin", appPath, join(appPath, "Contents/Resources"));
  if (d.macSign) {
    // 配布用の Developer ID 署名（build.mac.signIdentity）。ネストされた内部バイナリから順に Hardened Runtime と Entitlements を付与して署名する
    console.log(`  署名（${d.macSign.identity}）`);
    await signMacApp(appPath, d.macSign, join(work, "mac-sign"), { thirdPartyLibraries: !!d.steamArchive || (!d.steam && !!b.store?.desktop?.module) }).catch((e: unknown) => fail(`Mac 版に署名できませんでした\n${signError(e)}`));
  } else {
    // アドホック署名（Apple Silicon 環境でのローカル起動に必須。外部配布用の Developer ID 署名・公証ではない）
    console.log("  アドホック署名");
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "ignore" });
    execFileSync("codesign", ["--verify", "--deep", "--strict", appPath]);
  }
  const final = join(dest, `${fileName}.app`);
  movePath(appPath, final);
  writeFileSync(join(appParent!, THIRD_PARTY_LICENSES_FILE), licensesText);
  for (const f of DESKTOP_LICENSE_FILES) if (existsSync(join(appParent!, f))) movePath(join(appParent!, f), join(dest, f));
  if (d.macSign?.notary) {
    try {
      notarizeMacApp(final, d.macSign.notary, join(work, "mac-notarize"));
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  console.log(`  ${relative(project.root, final)}（${sizeOf(final)}）`);
  // 配布用アーカイブの生成（公証を行った場合は staple 完了後）。スモークテスト起動で実行履歴等が付く前のクリーンなアプリをパッケージングする
  const made = [final];
  // macOS の zip / dmg には .app と同じ階層に出力したライセンスファイル群も同梱する（Windows / Linux はアプリフォルダ内にあるため自動的に含まれる）
  const licenses = DESKTOP_LICENSE_FILES.map((f) => join(dest, f));
  if (d.macZip) made.push(macAppZip(final, join(dest, `${fileSafeName}.zip`), licenses));
  if (d.macDmg) made.push(macAppDmg(final, join(dest, `${fileSafeName}.dmg`), fileName, join(work, "dmg"), licenses));
  for (const f of made.slice(1)) console.log(`  ${relative(project.root, f)}（${sizeOf(f)}）`);
  if (o.verify && process.platform === "darwin") verifyDesktop(join(final, "Contents/MacOS", fileName), join(dest, "verify-title.png"));
  return made;
}

export async function buildWindowsTarget(s: BuildSession, d: DesktopTargetOptions): Promise<string[]> {
  const { project, config: cfg, build: b, options: o, out, work, appName, fileName, fileSafeName, version, feedback, licensesText } = s;
  const arch = d.arches.windows;
  step(`Windows 版（${arch}）`);
  const ico = windowsIcon(work, project.root, b.winIcon, b.icon);
  const dest = join(out, "windows", `${fileSafeName}_${stamp()}`);
  mkdirSync(dest, { recursive: true });
  const [appDir] = await packager({
    dir: await stageElectronApp(s, d, "win32"),
    out: join(work, "windows"),
    name: fileName,
    // Electron Packager は実行ファイル名を NFD に正規化するため、Windows 上で濁点を含む名前が元の NFC と一致しなくなる。
    // いったん ASCII の仮名でパッケージングし、ビルド後に指定されたファイル名へリネームする。
    executableName: "LiminaliaGame",
    platform: "win32",
    arch,
    electronVersion: electronVersion(),
    appVersion: fileVersion(version),
    appCopyright: cfg.author ?? appName,
    win32metadata: { ProductName: appName, FileDescription: appName, InternalName: cfg.id },
    // Steam SDK 等のネイティブバイナリは asar 内から直接ロードできないため app.asar.unpacked へ展開する
    asar: d.useAsar ? { unpack: "**/*.{node,dylib,dll,so}" } : false,
    prune: false,
    overwrite: true,
    quiet: true,
    ...(ico && existsSync(ico) ? { icon: ico } : {}),
  });
  if (fileName !== "LiminaliaGame") renameSync(join(appDir!, "LiminaliaGame.exe"), join(appDir!, `${fileName}.exe`));
  console.log("  素材をコピー");
  await addAssets(s, d, join(appDir!, "resources"));
  // Electron 本体の LICENSE と同じ階層に、ゲーム側サードパーティライブラリのライセンス表記も出力する
  writeFileSync(join(appDir!, THIRD_PARTY_LICENSES_FILE), licensesText);
  const folder = join(dest, fileSafeName);
  movePath(appDir!, folder);
  trimLocales(s, "win32", folder);
  await lockFuses(d, "win32", join(folder, `${fileName}.exe`), join(folder, "resources"));
  // 外部配布ストア用のラッパーツール適用（build.windows.wrap）。コード署名はラッパー適用後に行う
  const wrap = wrapCommand(b.windows?.wrap);
  if (wrap) {
    console.log(`  実行ファイルを包む（${wrap[0]}）`);
    const [cmd, ...args] = wrap.map((a) => a.replaceAll("{file}", join(folder, `${fileName}.exe`)));
    try {
      execFileSync(cmd!, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      fail(`実行ファイルを包めませんでした\n${signError(e)}`);
    }
  }
  d.signWin(join(folder, `${fileName}.exe`));
  const made = [folder];
  if (d.zip) {
    console.log("  zip に圧縮");
    const zipPath = join(dest, `${fileSafeName}.zip`);
    await zipFolder(dest, fileSafeName, zipPath);
    made.push(zipPath);
  }
  if (d.installer && d.makensis) {
    console.log("  インストーラーを作成");
    const setup = childPath(dest, `${fileSafeName}_${version}_Setup.exe`) ?? fail(`インストーラーの保存先が ${dest} の直下になりません（バージョンに / や \\ を入れないでください）`);
    try {
      buildInstaller(
        d.makensis,
        { title: appName, id: `${cfg.id}${o.variant ? `_${o.variant}` : ""}${feedback ? "_test" : ""}`, version, ...(cfg.author ? { publisher: cfg.author } : {}), folderName: fileSafeName, exeName: fileName, sourceDir: folder, outFile: setup, icon: ico && existsSync(ico) ? ico : null, config: d.installer },
        join(work, "installer.nsi"),
      );
    } catch (e) {
      fail(`インストーラーを作成できませんでした\n${signError(e)}`);
    }
    d.signWin(setup);
    made.push(setup);
    console.log(`  ${relative(project.root, setup)}（${sizeOf(setup)}）`);
  }
  console.log(`  ${relative(project.root, folder)}（${sizeOf(folder)}）`);
  if (o.verify) console.log("  確認: Windows 版の起動確認は Windows 機か Wine で行ってください");
  return made;
}

export async function buildLinuxTarget(s: BuildSession, d: DesktopTargetOptions): Promise<string[]> {
  const { project, config: cfg, build: b, options: o, out, work, appName, fileName, fileSafeName, linuxExe, version, licensesText } = s;
  const arch = d.arches.linux;
  step(`Linux 版（${arch}）`);
  const dest = join(out, "linux", `${fileSafeName}_${stamp()}`);
  mkdirSync(dest, { recursive: true });
  const png = pngIcon(b.icon ? resolve(project.root, b.icon) : null, work);
  const [appDir] = await packager({
    dir: await stageElectronApp(s, d, "linux"),
    out: join(work, "linux"),
    name: fileName,
    executableName: linuxExe,
    platform: "linux",
    arch,
    electronVersion: electronVersion(),
    appVersion: version,
    appCopyright: cfg.author ?? appName,
    asar: d.useAsar ? { unpack: "**/*.{node,dylib,dll,so}" } : false,
    prune: false,
    overwrite: true,
    quiet: true,
    ...(png ? { icon: png } : {}),
  });
  console.log("  素材をコピー");
  await addAssets(s, d, join(appDir!, "resources"));
  // Electron 本体の LICENSE と同じ階層に、ゲーム側サードパーティライブラリのライセンス表記も出力する
  writeFileSync(join(appDir!, THIRD_PARTY_LICENSES_FILE), licensesText);
  const folder = join(dest, fileSafeName);
  movePath(appDir!, folder);
  trimLocales(s, "linux", folder);
  await lockFuses(d, "linux", join(folder, linuxExe), join(folder, "resources"));
  // 起動用シェルスクリプト（ユーザー名前空間サンドボックス非対応環境では --no-sandbox を自動付与）とデスクトップエントリ（.desktop）・アイコンを配置する
  const launcher = linuxLauncherName(linuxExe);
  const desktopFile = `${cfg.id}.desktop`;
  if (png) copyFileSync(png, join(folder, "icon.png"));
  writeFileSync(join(folder, launcher), linuxLauncher({ exe: linuxExe, desktop: desktopFile, icon: png ? "icon.png" : null }), { mode: 0o755 });
  writeFileSync(join(folder, desktopFile), linuxDesktopEntry({ title: appName, launcher, ...(cfg.description ? { comment: cfg.description } : {}) }), { mode: 0o755 });
  const made = [folder];
  if (d.zip) {
    // 実行権限ビットを保持するため tar.gz でアーカイブ化する（zip では Linux の実行権限が失われる場合がある）。アーカイブ内の所有者は root（UID/GID 0）に統一する
    console.log("  tar.gz に圧縮");
    const archive = join(dest, `${fileSafeName}.tar.gz`);
    const executables = new Set([linuxExe, "chrome-sandbox", "chrome_crashpad_handler", launcher, desktopFile].map((f) => `${fileSafeName}/${f}`));
    await tarGz(dest, fileSafeName, archive, { executable: (p) => executables.has(p) || /\.(so(\.\d+)*|node)$/.test(p) });
    made.push(archive);
  }
  console.log(`  ${relative(project.root, folder)}（${sizeOf(folder)}。起動は ${launcher}、実行ファイルは ${linuxExe}）`);
  if (o.verify) console.log("  確認: Linux 版の起動確認は Linux 機で行ってください");
  return made;
}
