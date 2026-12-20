import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { isDraftSource } from "@liminalia/lang";
import { buildPack, exportFileNames, hostPlatform, listScenarioFiles, projectFlow, projectPacks, readScenarioFile, STD_PLUGIN, stdWebFeatures, suggestFileName } from "@liminalia/project";
import { childPath } from "@liminalia/project/contained-path";
import type { SeedSave } from "@liminalia/web";
import { build as viteBuild } from "vite";
import { THIRD_PARTY_LICENSES_FILE, thirdPartyLicensesText } from "../build-licenses.ts";
import { estimateBuildSpace } from "../build-space.ts";
import { copyFiles, planCopy, SPACE_RESERVE, type CopyPair } from "../clone.ts";
import type { CompressResult, MobileCompression } from "../compress.ts";
import { loadContext, restrictedBuildMessage } from "../context.ts";
import { injectCsp, originOf } from "../csp.ts";
import { encryptionKey } from "../encrypt.ts";
import { engineChunks } from "../engine-chunks.ts";
import { subsetFonts } from "../fonts.ts";
import { gameFuses, type GameFuses } from "../fuses.ts";
import { findMakensis, makensisHowTo } from "../installer/nsis.ts";
import { buildSeedSave } from "../seed.ts";
import { checkMacSigning, macSigning } from "../sign/mac.ts";
import { signError, signWindowsFile, windowsSigning } from "../sign/windows.ts";
import { steamPlugin } from "../steam-plugin.ts";
import { squeezeScreenTemplates, stripCommandDocs } from "../strip-docs.ts";
import { engineVersion } from "../version.ts";
import { viteCache, WEB_ROOT } from "../web.ts";
import { alignBuildAssetNames, assetHashes, checkAssetReferences, compressFolder, selectAssets, type AssetFile } from "./build/assets.ts";
import { browserBuildName, buildBrowserTarget, DEV_PAGES, devToolsGuard, moveSourceMaps } from "./build/browser.ts";
import { buildLinuxTarget, buildMacTarget, buildWindowsTarget, desktopArch, desktopIconProblem, type DesktopTargetOptions } from "./build/desktop.ts";
import { buildAndroidTarget, buildIosTarget } from "./build/mobile.ts";
import { BuildError, copyFile, envFlag, fail, step, type BuildOptions, type BuildSession } from "./build/shared.ts";
import { exportPathNames, recordBuild, stampedRoot, unsafeExportNames } from "./build/output.ts";
import { steamFor, wrapCommand } from "./build/steam-update.ts";
import { runCheck } from "./check.ts";
import { formatBytes, keepAfterBuild, keepSourceMaps, pruneBuilds, pruneSourceMaps, SOURCEMAPS, STAMPED_TARGETS, type StampedTarget } from "./clean.ts";
import { runImport } from "./import.ts";
import { engineBundle } from "./size.ts";
import { assetsNeededByCheck, assetsToDropForBuild } from "./unused.ts";

// 公開 API / 他コマンド・テストが参照するシンボルを再エクスポート
export { THIRD_PARTY_LICENSES_FILE, thirdPartyLicensesText } from "../build-licenses.ts";
export { decryptBuffer, encryptAsset, encryptContent, encryptProjectFiles } from "../encrypt.ts";
export { alignAssetNames, alignBuildAssetNames, checkAssetReferences, selectAssets, type AssetFile } from "./build/assets.ts";
export { browserBuildDir, browserBuildName, devToolDirs, moveSourceMaps } from "./build/browser.ts";
export { DESKTOP_LICENSE_FILES, desktopArch, desktopIconProblem, ELECTRON_LICENSE_FILES, macAppDmg, macAppZip, removeElectronLocales, windowsIcon } from "./build/desktop.ts";
export { storeBuildNumber } from "./build/mobile.ts";
export type { BuildOptions, BuildTarget } from "./build/shared.ts";
export { BUILD_HISTORY, type BuildRecord, exportPathNames, movePath, recordBuild, unsafeExportNames } from "./build/output.ts";
export { steamFor, updateFor, wrapCommand } from "./build/steam-update.ts";

/**
 * lim build [プロジェクト] <browser|mac|windows|android|ios|all> [--no-import] [--no-verify] [--seed ファイル[#ラベル] ...]
 *
 * 出力先は paths.out（デフォルト dist/）配下の browser/、mac/、windows/、android/、ios/。プロジェクト情報・アイコン・ビルド設定は liminalia.json から読み込む。
 * all 指定時は browser、mac、windows をビルドする（モバイル版は Android SDK / Xcode が必要なため明示指定時のみビルドする）。
 *
 * ビルド前の事前チェック:
 * - import.tyrano が設定されていれば再インポートし、未対応タグ・要手動対応箇所・構文エラーが 0 件かつ本文が完全一致すること
 * - lim check でエラーが 0 件であること
 * - シナリオとキャスト定義から参照されるアセットがすべて存在すること
 * - バンドルしたエンジンに開発用パッケージ（TyranoScript インポート @liminalia/ks-import、立ち絵位置調整画面、
 *   Studio @liminalia/studio）のコードや開発用 HTML（caster.html、studio.html 等）が混入していないこと
 *   （プラグインの "./commands" や "./web" からインポート用モジュールが参照されている場合はビルドを中断する）
 * ビルド完了後、ブラウザ版およびホスト OS 上で実行可能なデスクトップ版は実際に起動し、タイトル画面まで到達することをスモークテストする。
 *
 * ディスク容量について: 同一ボリューム上の作業コピーは CoW クローン（APFS 等）で行うため空き容量をほぼ消費しない。
 * アセットはエンジン本体と分離し、デスクトップ版でも 1 箇所のみに格納する（asar 有効時は assets.asar にパッケージングする）。
 */
export async function runBuild(dir: string, o: BuildOptions): Promise<boolean> {
  try {
    await build(dir, o);
    return true;
  } catch (e) {
    if (e instanceof BuildError) {
      console.error(`\n書き出しを中止しました: ${e.message}`);
      return false;
    }
    throw e;
  }
}

async function build(dir: string, o: BuildOptions): Promise<void> {
  let ctx = await loadContext(dir);
  const { project } = ctx;
  const cfg = project.config;
  const b = cfg.build ?? {};
  // 制限モードで読み込まれたプロジェクト（@liminalia/project の trust.ts）はビルドを拒否する
  if (project.restricted) fail(restrictedBuildMessage());

  // ---- 1. インポートとチェック ----
  if (o.import && cfg.import?.tyrano) {
    step("インポート");
    if (!(await runImport(dir))) fail("インポートで、未対応のタグ、手作業で修正する箇所、構文エラー、本文の不一致のいずれかが見つかりました（import-report.md）");
    ctx = await loadContext(dir);
  }
  step("チェック");
  if (!(await runCheck(dir, false, "ja", { build: true }))) fail("チェックでエラーが見つかりました");

  const names = exportFileNames(cfg, o.targets, hostPlatform(process.platform));
  for (const n of names) for (const p of n.problems.filter((x) => x.level === "warning")) console.log(`  警告: ${n.what}「${n.name}」: ${p.message}`);
  const badNames = names.filter((n) => n.problems.some((p) => p.level === "error"));
  if (badNames.length > 0) {
    for (const n of badNames) for (const p of n.problems.filter((x) => x.level === "error")) console.error(`  ${n.what}「${n.name}」（${n.platform === "windows" ? "Windows" : n.platform === "mac" ? "Mac" : "Linux"}）: ${p.message}`);
    fail(`書き出すファイル名に使えない文字が含まれています。プロジェクト設定の「書き出すファイル名」に別の名前を指定してください（例: ${JSON.stringify(suggestFileName(b.executableName ?? cfg.title, cfg.id))}）`);
  }
  const appName = cfg.title;
  const fileName = b.executableName ?? appName;
  const variant = o.variant ? b.variants?.[o.variant] : undefined;
  if (o.variant && !variant) fail(`エディション「${o.variant}」が設定に見つかりません`);
  const feedback = o.feedback ?? variant?.feedback === true;
  const fileSafeName = `${fileName}${o.variant ? `_${o.variant}` : ""}${feedback ? "_test" : ""}`;
  const linuxExe = b.executableName ?? cfg.id;
  const version = process.env.LIMINALIA_VERSION ?? cfg.version ?? "1.0.0";
  const unsafe = unsafeExportNames(exportPathNames({ targets: o.targets, id: cfg.id, variant: o.variant, feedback, fileSafeName, version, linuxExe }));
  if (unsafe.length > 0) fail(`書き出す名前 ${unsafe.map((n) => JSON.stringify(n)).join("、")} はフォルダやファイルの名前に使えません（プロジェクト ID、バージョン、エディション名に / や \\ や制御文字を入れず、. や .. にしないでください）`);

  const useAsar = envFlag("LIMINALIA_ASAR", b.asar ?? true);
  const resizable = envFlag("LIMINALIA_RESIZE", b.resizable ?? true);
  const zip = o.packaging?.browserZip || o.packaging?.macZip || envFlag("LIMINALIA_ZIP", true);
  const arches = {
    mac: o.targets.includes("mac") ? desktopArch("mac", process.env, b.mac?.arch) : "universal",
    windows: o.targets.includes("windows") ? desktopArch("windows", process.env, b.windows?.arch) : "x64",
    linux: o.targets.includes("linux") ? desktopArch("linux", process.env, b.linux?.arch) : "x64",
  } as const;
  const macZip = o.packaging?.macZip ?? envFlag("LIMINALIA_ZIP", b.mac?.zip ?? false);
  const macDmg = o.packaging?.macDmg ?? envFlag("LIMINALIA_DMG", b.mac?.dmg ?? false);
  const browserZip = o.packaging?.browserZip ?? envFlag("LIMINALIA_ZIP", b.browser?.zip ?? false);
  if (o.targets.includes("mac") && macDmg && process.platform !== "darwin") fail("Mac 版の dmg は Mac でのみ作成できます。dmg を作らない場合は、書き出し設定で dmg の作成をオフにしてください");

  const forbid = [...(b.forbid ?? []), ...(variant?.forbid ?? [])];
  const steam = steamFor(b.steam, o.steam);
  let steamArchive: Buffer | null = null;
  if (steam && o.targets.some((t) => t === "mac" || t === "windows" || t === "linux")) {
    console.log(`  Steam: App ID ${steam.appId}`);
    if (steam.integration !== false) {
      try {
        steamArchive = steamPlugin();
      } catch (e) {
        return fail(`Steam 連携のファイルを確認できませんでした: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!steamArchive) fail("Steam 連携を追加してください（Studio の書き出し画面または lim plugin install steam）。配信だけなら build.steam.integration を false にします");
    }
  }
  const exclude = [...(b.exclude ?? []), ...(variant?.exclude ?? [])];
  const compression = (kind: "browser" | "desktop"): MobileCompression | null => {
    const like = kind === "browser" && o.forPatch ? o.forPatch : kind;
    const settings = like === "browser" ? b.browser?.compress : b.desktop?.compress;
    return settings && (settings.audio || settings.images) && envFlag("LIMINALIA_COMPRESS", true) ? settings : null;
  };
  const assetKey = b.encrypt ? encryptionKey(project.root) : randomBytes(32);
  const browserEncrypt = !!b.browser?.encrypt && o.targets.includes("browser") && !o.forPatch;
  const crashOrigin = b.crashReport?.url ? originOf(b.crashReport.url) : null;
  const feedbackOrigin = feedback && b.feedback?.url ? originOf(b.feedback.url) : null;
  const analyticsOrigin = b.analytics?.url ? originOf(b.analytics.url) : null;
  const connect = [crashOrigin, feedbackOrigin, analyticsOrigin].filter((x): x is string => x !== null);
  const collected = { crashReport: !!b.crashReport?.url, analytics: !!b.analytics?.url, feedback: feedback && !!b.feedback?.url };
  const addCsp = (index: string) => writeFileSync(index, injectCsp(readFileSync(index, "utf8"), b.csp, connect.length > 0 ? { connect: [...new Set(connect)] } : {}));
  const browserOffline = o.forPatch ? false : (b.browser?.offline ?? true);

  if (o.targets.some((t) => t === "mac" || t === "windows" || t === "linux")) {
    const problem = desktopIconProblem(project.root, b.icon, b.winIcon);
    if (problem && steam) fail(`Steam 向けのアイコン: ${problem}`);
    if (problem) console.warn(`  警告: ${problem}`);
  }

  let macSign: ReturnType<typeof macSigning> = null;
  if (o.targets.includes("mac")) {
    try {
      macSign = macSigning(b.mac, project.root);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    if (macSign) {
      const problem = checkMacSigning(macSign);
      if (problem) fail(problem);
      console.log(`  Mac 版の署名: ${macSign.identity}${macSign.notary ? "（公証まで実施）" : "（公証の設定がないため署名のみ。ダウンロードして開くと警告が出る場合があります）"}`);
    }
  }
  let winSign: ReturnType<typeof windowsSigning> = null;
  if (o.targets.includes("windows")) {
    try {
      winSign = windowsSigning(b.windows?.sign, project.root);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    if (winSign?.problem) {
      if (winSign.ifMissing === "skip") console.warn(`  警告: ${winSign.problem}。Windows 版は署名せずに書き出します`);
      else fail(`${winSign.problem}（署名せずに書き出す場合は、Windows の署名設定でスキップを許可してください）`);
    } else if (winSign?.signer) console.log(`  Windows 版の署名: ${winSign.signer.kind === "command" ? `外部の署名ツール（${winSign.signer.command[0]}）` : `証明書（${basename(winSign.signer.pfx)}）`}`);
  }
  const installerCfg = b.windows?.installer;
  const installer = o.targets.includes("windows") && installerCfg && envFlag("LIMINALIA_INSTALLER", true) ? (installerCfg === true ? {} : installerCfg) : null;
  const makensis = installer ? findMakensis() : null;
  if (installer && !makensis) fail(`Windows 用インストーラーの作成ツール（NSIS）が見つかりません。${makensisHowTo()}（インストーラーを作らない場合は、書き出し設定でインストーラーの作成をオフにしてください）`);
  if (o.targets.includes("windows")) wrapCommand(b.windows?.wrap);

  const fusesFor = (platform: "darwin" | "win32" | "linux"): GameFuses | null => {
    const configured = b.desktop?.fuses;
    if (configured === false) return null;
    const r = gameFuses({ platform, asar: useAsar, ...(configured ? { overrides: configured } : {}) });
    return r.problem ? fail(r.problem) : r.fuses;
  };
  for (const [target, platform] of [["mac", "darwin"], ["windows", "win32"], ["linux", "linux"]] as const) if (o.targets.includes(target)) fusesFor(platform);

  const signWin = (file: string) => {
    const signer = winSign?.signer;
    if (!signer) return;
    console.log(`  署名: ${basename(file)}`);
    try {
      signWindowsFile(signer, file, { name: appName });
    } catch (e) {
      fail(`${basename(file)} に署名できませんでした\n${signError(e)}`);
    }
  };

  // ---- 2. アセット参照の検証と同梱アセットの選定 ----
  step("素材の参照を確認");
  const placeholderDir = feedback ? join(tmpdir(), `liminalia-placeholders-${process.pid}`) : null;
  if (placeholderDir) {
    rmSync(placeholderDir, { recursive: true, force: true });
    process.once("exit", () => rmSync(placeholderDir, { recursive: true, force: true }));
  }
  const placeholders = checkAssetReferences(ctx, placeholderDir ? { placeholders: placeholderDir } : {});
  const selected = selectAssets(project.paths.assets, forbid, exclude);
  if (o.onlyUsed ?? b.onlyUsed === true) {
    const { drop, kept, guessed } = await assetsToDropForBuild(project.root);
    const bytes = new Map(drop.map((a) => [a.path, a.bytes]));
    let removed = selected.files.filter((f) => bytes.has(f.rel));
    const { needed, problems } = assetsNeededByCheck(ctx, removed.map((f) => f.rel));
    if (needed.length > 0) {
      const back = new Set(needed);
      removed = removed.filter((f) => !back.has(f.rel));
      console.log(`  外すとチェックで問題が出るため、次の ${needed.length} 件は残します（${needed.slice(0, 5).join("、")}${needed.length > 5 ? ` ほか ${needed.length - 5} 件` : ""}）: ${problems[0]!.message}`);
    }
    const gone = new Set(removed);
    selected.files = selected.files.filter((f) => !gone.has(f));
    if (removed.length > 0) selected.skipped.set("未使用の素材", removed.length);
    console.log(`  使っている素材だけを入れます: ${removed.length} 件（${formatBytes(removed.reduce((n, f) => n + bytes.get(f.rel)!, 0))}）を除外しました`);
    if (removed.length > 0) console.log(`  外した素材: ${removed.slice(0, 10).map((f) => f.rel).join("、")}${removed.length > 10 ? ` ほか ${removed.length - 10} 件` : ""}`);
    for (const k of kept) {
      const u = k.uses[0]!;
      console.log(`  ${k.folder}/ は、素材の名前を式で組み立てるコマンドが ${k.uses.length} か所（最初は ${u.file}.lim:${u.line} ${u.source}）あるため、未使用候補 ${k.files} 件も残します`);
    }
    if (guessed.length > 0) {
      const g = guessed[0]!;
      console.log(`  連番の型か、式でつなぐ名前の一部が文字に出てくるので、${guessed.length} 件は外しません（最初は ${g.path}。${g.where}:${g.line}）`);
    }
  }
  const aligned = alignBuildAssetNames(ctx, selected.files);
  selected.files = aligned.files;
  if (aligned.renamed.length > 0) console.log(`  濁点などの文字形式がシナリオと異なる素材 ${aligned.renamed.length} 件を、シナリオに書いた名前に揃えて入れます（最初は ${aligned.renamed[0]!.rel}）`);
  const assets = [...selected.files, ...placeholders];
  const out = o.outDir ?? project.paths.out;

  const ensureSpace = (pairs: readonly CopyPair[], toDir: string) => {
    const plan = planCopy(pairs, toDir);
    if (!plan.enough) {
      const rel = relative(project.root, toDir);
      const where = rel === "" ? basename(toDir) : rel.startsWith("..") ? toDir : rel;
      fail(`空き容量が足りません: 素材のコピーに ${formatBytes(plan.needed)} 必要ですが、保存先（${where}）のディスク空き容量は ${formatBytes(plan.free)} です。空き容量を確保してからもう一度書き出してください`);
    }
    return plan;
  };
  const copyAssets = (files: readonly AssetFile[], toDir: string): void => {
    const pairs = files.map((f) => ({ from: f.file, to: join(toDir, f.rel) }));
    copyFiles(pairs, ensureSpace(pairs, toDir));
  };
  if (o.targets.includes("browser") && !compression("browser")) ensureSpace(assets.map((f) => ({ from: f.file, to: join(out, "browser", f.rel) })), join(out, "browser"));
  checkBuildSpace();

  function checkBuildSpace(): void {
    const pairs = (d: string) => assets.map((f) => ({ from: f.file, to: join(d, f.rel) }));
    const toOut = planCopy(pairs(join(out, "browser")), out);
    const toWork = planCopy(pairs(tmpdir()), tmpdir());
    const sameDisk = statSync(toOut.dir).dev === statSync(toWork.dir).dev;
    const estimate = estimateBuildSpace({
      targets: o.targets,
      assets: assets.reduce((n, f) => n + statSync(f.file).size, 0),
      copyToOut: [...toOut.methods.values()].includes("copy"),
      copyToWork: [...toWork.methods.values()].includes("copy"),
      sameDisk,
      asar: useAsar,
      encrypt: !!b.encrypt,
      browserEncrypt,
      browserZip,
      zip,
      macZip,
      macDmg,
      installer: !!installer,
      macUniversal: o.targets.includes("mac") && arches.mac === "universal",
    });
    const rel = relative(project.root, out);
    const where = rel === "" ? "" : rel.startsWith("..") ? out : rel;
    const outNeed = estimate.out + (sameDisk ? estimate.work : 0) + SPACE_RESERVE;
    if (sameDisk) {
      if (where) console.log(`  空きの見込み: 約 ${formatBytes(outNeed)}（書き出し先（${where}）のディスク空き容量 ${formatBytes(toOut.free)}）`);
      else console.log(`  空きの見込み: 約 ${formatBytes(outNeed)}（書き出し先のディスク空き容量 ${formatBytes(toOut.free)}）`);
    } else console.log(`  空きの見込み: 書き出し先に約 ${formatBytes(outNeed)}（空き ${formatBytes(toOut.free)}）、一時フォルダに約 ${formatBytes(estimate.work + SPACE_RESERVE)}（空き ${formatBytes(toWork.free)}）`);
    if (outNeed > toOut.free) {
      if (where) fail(`空き容量が足りません: 書き出しに約 ${formatBytes(outNeed)} 必要ですが、書き出し先（${where}）のディスク空き容量は ${formatBytes(toOut.free)} です（アプリ本体、暗号化、配布用ファイルの分を含めた見込み）。空き容量を確保してからもう一度書き出してください`);
      fail(`空き容量が足りません: 書き出しに約 ${formatBytes(outNeed)} 必要ですが、書き出し先のディスク空き容量は ${formatBytes(toOut.free)} です（アプリ本体、暗号化、配布用ファイルの分を含めた見込み）。空き容量を確保してからもう一度書き出してください`);
    }
    if (!sameDisk && estimate.work + SPACE_RESERVE > toWork.free) fail(`空き容量が足りません: 書き出しの作業に約 ${formatBytes(estimate.work + SPACE_RESERVE)} 必要ですが、一時フォルダ（${toWork.dir}）のディスク空き容量は ${formatBytes(toWork.free)} です（アプリ本体、暗号化、配布用ファイルの分を含めた見込み）。空き容量を確保してからもう一度書き出してください`);
  }

  // ---- 3. Web バンドルと共通プロジェクトデータの構築 ----
  const work = join(tmpdir(), `liminalia-build-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  const cleanup = () => rmSync(work, { recursive: true, force: true });
  process.once("exit", cleanup);
  const webDir = join(work, "web");
  const builtAt = new Date().toISOString();
  let assetsOut: string | null = null;
  const assetsFolder = (): string => {
    if (assetsOut) return assetsOut;
    const d = join(work, "assets");
    mkdirSync(d, { recursive: true });
    copyAssets(assets, d);
    return (assetsOut = d);
  };

  try {
    step("エンジンとプラグインをビルド");
    process.env.LIMINALIA_PROJECT = project.root;
    if (o.variant) process.env.LIMINALIA_VARIANT = o.variant;
    else delete process.env.LIMINALIA_VARIANT;
    if (feedback) {
      process.env.LIMINALIA_FEEDBACK = "1";
      if (b.feedback?.url) console.log(`  テスト版: フィードバック機能を入れます（送り先 ${b.feedback.url}）`);
      else console.log("  テスト版: フィードバック機能を入れます（プレイヤーがファイルに保存して渡す）");
    } else delete process.env.LIMINALIA_FEEDBACK;
    if (b.analytics?.url) process.env.LIMINALIA_ANALYTICS = "1";
    else delete process.env.LIMINALIA_ANALYTICS;
    const sourcemap = process.env.LIMINALIA_BUILD_SOURCEMAP === "1" ? "include" : (b.sourcemap ?? null);
    let mapsDir: string | null = null;
    await viteBuild({
      root: WEB_ROOT,
      ...viteCache(project),
      base: "./",
      logLevel: "warn",
      build: { outDir: webDir, emptyOutDir: true, assetsDir: "engine", target: "es2022", chunkSizeWarningLimit: Number.POSITIVE_INFINITY, sourcemap: sourcemap === "include" ? true : sourcemap === "separate" ? "hidden" : false },
      plugins: [devToolsGuard(), stripCommandDocs(), squeezeScreenTemplates(), engineChunks()],
      define: {
        __LIMINALIA_EXPORT__: "true",
        __LIMINALIA_EXTERNAL_COMMANDS__: JSON.stringify(project.plugins.some((d) => resolve(d) !== resolve(STD_PLUGIN))),
        __LIMINALIA_SAVE_MIGRATIONS__: JSON.stringify(project.config.saves?.migrations !== undefined),
        // デスクトップ用パッチも browser を指定してビルドする。混在時と同じくアプリ用の処理を残す。
        __LIMINALIA_BROWSER_ONLY__: JSON.stringify(o.forPatch !== "desktop" && o.targets.every((target) => target === "browser")),
      },
    });
    const engine = engineBundle(webDir, stdWebFeatures(project));
    if (engine) console.log(`  エンジンとプラグイン: ${formatBytes(engine.bytes)}（圧縮後 ${formatBytes(engine.gzip)}）。起動時の読み込みは ${formatBytes(engine.initial.bytes)}（圧縮後 ${formatBytes(engine.initial.gzip)}）`);
    const devPages = DEV_PAGES.filter((page) => existsSync(join(webDir, page)));
    if (devPages.length > 0) fail(`書き出すエンジンに開発用のページが含まれています: ${devPages.join("、")}`);
    if (sourcemap === "separate") {
      const maps = childPath(join(out, SOURCEMAPS), `${browserBuildName(cfg.id, o.variant, feedback)}-${builtAt.replace(/[:.]/g, "-")}`) ?? fail(`ソースマップの保存先が ${join(out, SOURCEMAPS)} の直下になりません`);
      const moved = moveSourceMaps(webDir, maps);
      mapsDir = maps;
      console.log(`  ソースマップ: ${relative(project.root, maps) || maps}（${moved} 件。配布用ファイルには含めません）`);
    } else if (sourcemap === "include") console.log("  ソースマップを書き出しに含めます");

    step("シナリオとデータをコピー");
    for (const { name, path } of listScenarioFiles(project.paths.scenario)) if (!isDraftSource(readScenarioFile(path).text)) copyFile(path, join(webDir, "project/scenario", `${name}.lim`));
    if (existsSync(project.paths.data)) cpSync(project.paths.data, join(webDir, "project/data"), { recursive: true });
    if (existsSync(project.paths.cast)) copyFile(project.paths.cast, join(webDir, "project/cast.json"));
    for (const language of (project.config.languages ?? []).slice(1)) {
      const file = join(project.paths.lang, `${language}.json`);
      if (existsSync(file)) copyFile(file, join(webDir, "project/lang", `${language}.json`));
      else console.warn(`  ${language} の翻訳ファイル（${file}）がないため、その言語では原文を表示します`);
    }

    const seeds: SeedSave[] = [];
    if (o.seed) {
      const [file = "", label = null] = o.seed.target.split("#");
      step(`テスト用セーブデータを作成: ${o.seed.target}（${o.seed.mode}、スロット ${o.seed.slot}）`);
      const save = await buildSeedSave(ctx, { file, label, mode: o.seed.mode }).catch((e: Error) => fail(e.message));
      seeds.push({ id: o.seed.id ?? `${Date.now()}`, slot: o.seed.slot, title: o.seed.title ?? `テスト: ${o.seed.target}`, overwrite: o.seed.overwrite, save });
      console.log(`  ${save.position.unit}:${save.position.index} から始まるセーブデータを同梱します`);
    }
    writeFileSync(join(webDir, "project/seed-saves.json"), JSON.stringify(seeds));
    const licensesText = thirdPartyLicensesText(createRequire(import.meta.url)("vite/package.json").version);
    writeFileSync(join(webDir, THIRD_PARTY_LICENSES_FILE), licensesText);
    writeFileSync(join(webDir, "project/build.json"), JSON.stringify({ id: cfg.id, version: process.env.LIMINALIA_VERSION ?? cfg.version ?? "", engine: engineVersion(), ...(o.variant ? { variant: o.variant } : {}), ...(feedback ? { feedback: true } : {}), date: builtAt }));
    writeFileSync(join(webDir, "project/assets-renamed.json"), "{}");
    writeFileSync(join(webDir, "project/audio-loops.json"), "{}");
    writeFileSync(join(webDir, "project/assets-scale.json"), "{}");
    mkdirSync(join(webDir, "packs"), { recursive: true });
    writeFileSync(join(webDir, "packs", "index.json"), "[]");
    writeFileSync(join(webDir, "project/flow.json"), JSON.stringify(await projectFlow(project)));
    const packDirs = projectPacks(project);
    if (packDirs.length > 0) {
      step("パックを追加");
      const ids: string[] = [];
      for (const packDir of packDirs) {
        const r = await buildPack(project, packDir, join(webDir, "packs", basename(packDir)));
        for (const p of r.problems) console.warn(`  ${r.manifest.id}: ${p}`);
        if (r.problems.length > 0) fail(`パック ${r.manifest.id} のシナリオにエラーがあります`);
        ids.push(basename(packDir));
        console.log(`  ${r.manifest.id}（シナリオ ${r.manifest.files!.scenario.length}、データ ${r.manifest.files!.data.length}、素材 ${r.manifest.files!.assets.length}）`);
      }
      writeFileSync(join(webDir, "packs", "index.json"), JSON.stringify(ids));
    }

    step("素材をコピー");
    console.log(`  ${assets.length} 件（${formatBytes(assets.reduce((n, f) => n + statSync(f.file).size, 0))}）。除外したもの: ${[...selected.skipped].map(([k, v]) => `${k} ${v}`).join("、") || "なし"}`);
    if (b.subsetFonts?.files.length) {
      step("フォントのサブセット化");
      const fonts = join(work, "fonts");
      const byRel = new Map(assets.map((f) => [f.rel, f]));
      for (const rel of b.subsetFonts.files) {
        const font = byRel.get(rel.split(sep).join("/"));
        if (font) copyFile(font.file, join(fonts, font.rel));
      }
      for (const r of await subsetFonts(project, fonts, b.subsetFonts)) {
        console.log(`  ${r.file}: ${(r.before / 1024 / 1024).toFixed(1)} MB → ${(r.after / 1024).toFixed(0)} KB`);
        const font = byRel.get(r.file.split(sep).join("/"));
        if (font) font.file = join(fonts, font.rel);
      }
    }
    writeFileSync(join(webDir, "project/assets.json"), JSON.stringify(assetHashes(assets)));

    // ---- 4. ターゲット別ビルド出力 ----
    const compressed = new Map<string, Promise<CompressResult & { dir: string }>>();
    const compressedFor = (kind: "browser" | "desktop"): Promise<(CompressResult & { dir: string }) | null> => {
      const settings = compression(kind);
      if (!settings) return Promise.resolve(null);
      const key = JSON.stringify(settings);
      let made = compressed.get(key);
      if (!made) {
        made = (async () => {
          if (kind === "browser") step("ブラウザ版の素材を圧縮");
          else step("デスクトップ版の素材を圧縮");
          const compDir = join(work, `assets-compressed-${compressed.size}`);
          copyAssets(assets, compDir);
          return { ...(await compressFolder(compDir, settings, join(project.root, ".liminalia", "build-cache", "compress"))), dir: compDir };
        })();
        compressed.set(key, made);
      }
      return made;
    };

    const session: BuildSession = {
      project, config: cfg, build: b, options: o, out, work, webDir,
      appName, fileName, fileSafeName, linuxExe, version, feedback,
      assets, copyAssets, assetsFolder, compressedFor, addCsp, licensesText, collected,
    };
    const desktopOpts: DesktopTargetOptions = { arches, useAsar, resizable, zip, macZip, macDmg, assetKey, steam, steamArchive, macSign, installer, makensis, fusesFor, signWin };

    const results: string[] = [];
    for (const target of o.targets) {
      if (target === "browser") results.push(...(await buildBrowserTarget(session, { browserEncrypt, browserOffline, browserZip })));
      if (target === "mac") results.push(...(await buildMacTarget(session, desktopOpts)));
      if (target === "windows") results.push(...(await buildWindowsTarget(session, desktopOpts)));
      if (target === "linux") results.push(...(await buildLinuxTarget(session, desktopOpts)));
      if (target === "android") results.push(...(await buildAndroidTarget(session)));
      if (target === "ios") results.push(...(await buildIosTarget(session)));
    }
    console.log("\n書き出しました:");
    for (const r of results) console.log(`- ${relative(project.root, r)}`);
    o.results?.push(...results);
    if (!o.forPatch) {
      const history = recordBuild(out, { id: cfg.id, version, engine: engineVersion(), targets: o.targets, ...(o.variant ? { variant: o.variant } : {}), ...(feedback ? { feedback: true } : {}), outputs: results });
      console.log(`プロジェクトのバージョン ${version}、エンジンのバージョン ${engineVersion()}（${relative(project.root, history)} に記録）`);
    }
    let keep: number | null = null;
    try {
      keep = keepAfterBuild(b.keep, process.env.LIMINALIA_KEEP);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    if (keep !== null) {
      const targets = o.targets.filter((t): t is StampedTarget => (STAMPED_TARGETS as readonly string[]).includes(t));
      const removed = pruneBuilds(out, keep, { targets, protect: results.filter((r) => r.startsWith(out + sep)).map((r) => stampedRoot(out, r)) });
      if (removed.length > 0) console.log(`\n古い書き出しを ${removed.length} 件整理しました（${formatBytes(removed.reduce((n, x) => n + x.bytes, 0))}、最新 ${keep} 件を保持）`);
    }
    let mapsKeep: number | null = null;
    try {
      mapsKeep = keepSourceMaps(b.keepSourcemaps, keep);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    if (mapsKeep !== null && !o.forPatch) {
      const removed = pruneSourceMaps(out, mapsKeep, { protect: mapsDir ? [mapsDir] : [] });
      if (removed.length > 0) console.log(`古いソースマップを ${removed.length} 件整理しました（${formatBytes(removed.reduce((n, x) => n + x.bytes, 0))}、最新 ${mapsKeep} 件を保持）`);
    }
  } finally {
    cleanup();
  }
}
