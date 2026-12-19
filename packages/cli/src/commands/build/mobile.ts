import { cpSync, existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { playGamesProblems } from "../../mobile/achievements.ts";
import { androidPlatforms, buildAndroid, compilePlatform, findAndroidTools, findBundletool, PLAY_TARGET_SDK, pngIcon } from "../../mobile/android.ts";
import { appStoreConnectKey, archiveIos, buildIosDevice, buildIosSimulator, createIosProject, exportIos, exportOptionsPlist, installIos, iosTeam, launchIos, pickIosDevice, xcodeVersion } from "../../mobile/ios.ts";
import { collectedSummary, privacyManifest } from "../../mobile/privacy.ts";
import { mobileProductIds } from "../../mobile/store.ts";
import { compressFolder, writeAssetLists } from "./assets.ts";
import { envFlag, fail, sizeOf, stamp, step, type BuildOptions, type BuildSession } from "./shared.ts";

/**
 * モバイルアプリストア用の整数ビルド番号（Android の versionCode、iOS の CFBundleVersion）を決定する。
 * given（LIMINALIA_BUILD_NUMBER または build.buildNumber）が 1 以上の整数ならその値を使い、未指定時はセマンティックバージョンから算出する（例: 1.2.3 → 10203）。
 * 自動算出ではマイナーまたはパッチ番号が 100 以上になると別バージョンと値が衝突するため（例: 1.0.100 と 1.1.0 がともに 10100）、その場合は明示指定を求めるエラー理由を返す。
 */
export function storeBuildNumber(version: string, given: string | number | undefined): number | { problem: string } {
  if (given !== undefined && String(given).trim() !== "") {
    const n = Number(given);
    if (Number.isInteger(n) && n > 0 && n <= 2100000000) return n;
    return { problem: `ストアのビルド番号は 1 から 2100000000 の整数で指定してください: ${given}` };
  }
  const [major = 1, minor = 0, patch = 0] = version.split(".").map((x) => Number.parseInt(x, 10) || 0);
  if (minor >= 100 || patch >= 100 || major >= 210000) return { problem: `バージョン ${version} からはストアのビルド番号を自動生成できません（2 番目または 3 番目の数字が 100 以上だと他のバージョンと重複するためです）。プロジェクト設定の「ビルド番号」に、前回の提出より大きい整数を指定してください` };
  return Math.max(1, major * 10000 + minor * 100 + patch);
}

/**
 * モバイル版アプリに組み込む Web アセット一式（エンジン・シナリオ・アセットを単一ディレクトリに統合したもの）を構築する。
 * build.mobile 設定がある場合はアセットを圧縮し、ファイル名変更マップを project/assets-renamed.json に、
 * 元音源に埋め込まれていたループ位置情報を project/audio-loops.json に出力したうえで、コンテンツハッシュ一覧も圧縮後のファイルで再計算する。
 */
async function mobileWeb(s: BuildSession): Promise<string> {
  const dir = join(s.work, "mobile-web");
  if (existsSync(dir)) return dir;
  cpSync(s.webDir, dir, { recursive: true });
  s.copyAssets(s.assets, join(dir, "assets"));
  const mobile = s.build.mobile;
  if (mobile && (mobile.audio || mobile.images)) {
    step("スマホ版の素材を圧縮");
    const r = await compressFolder(join(dir, "assets"), mobile, join(s.project.root, ".liminalia", "build-cache", "mobile"));
    writeAssetLists(join(dir, "project"), r);
  }
  return dir;
}

/** アプリストア提出用のビルド番号を決定する（環境変数 LIMINALIA_BUILD_NUMBER、build.buildNumber、version の順で解決。storeBuildNumber 参照）。 */
function buildNumber(s: BuildSession): number {
  const r = storeBuildNumber(s.version, process.env.LIMINALIA_BUILD_NUMBER ?? s.build.buildNumber);
  return typeof r === "number" ? r : fail(r.problem);
}

/**
 * モバイルアプリのバンドル ID / パッケージ名（build.bundleId）を各 OS の命名規則に合わせて整形する。
 * Android は英数字とアンダースコア（_）のみで各セグメントを英字始まりにし、iOS は英数字・ハイフン（-）・ドット（.）のみを許可する（_ は不可）。
 */
function mobileAppId(s: BuildSession, os: "android" | "ios"): string {
  const raw = process.env.LIMINALIA_BUNDLE_ID ?? s.build.bundleId ?? `liminalia.game.${s.config.id}`;
  if (!s.build.bundleId && !process.env.LIMINALIA_BUNDLE_ID) console.log(`  警告: バンドル ID が未設定のため、既定の ${raw} を使います`);
  if (os === "ios") return raw.replace(/[^A-Za-z0-9.-]/g, "-");
  return raw
    .split(".")
    .map((part) => part.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=\d)/, "g"))
    .join(".");
}

/** 起動スプラッシュ（ui.splash）先頭ロゴの背景色を取得する（"#rgb" または "#rrggbb" 形式の場合のみ返し、モバイル版のネイティブ起動画面背景色に使用する）。 */
function launchColor(s: BuildSession): string | null {
  const first = s.config.ui?.splash?.logos?.[0]?.background?.trim();
  return first && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(first) ? first : null;
}

/** 画面向き（横向きかどうか）およびアプリアイコン（PNG パスと背景色）の設定を取得する。build.icon のファイルが存在しない場合は警告を出す。 */
function mobileLook(s: BuildSession): { landscape: boolean; portraitReader: boolean; icon: string | null; iconBackground?: string } {
  const icon = s.build.icon ? resolve(s.project.root, s.build.icon) : null;
  if (s.build.icon && !existsSync(icon!)) console.warn(`  警告: アイコン ${s.build.icon} が見つかりません`);
  return { landscape: s.project.screen.width >= s.project.screen.height, portraitReader: s.config.ui?.screen?.portraitReader === true, icon: pngIcon(icon, s.work), ...(s.build.iconBackground ? { iconBackground: s.build.iconBackground } : {}) };
}

export async function buildAndroidTarget(s: BuildSession): Promise<string[]> {
  const { project, build: b, options: o, out, work, appName, fileSafeName, version, collected } = s;
  // Google Play 提出用の App Bundle 生成フラグ（--aab または build.androidAab）
  const aab = o.aab ?? envFlag("LIMINALIA_AAB", b.androidAab ?? false);
  // targetSdk（未設定時は Google Play 要求下限）。対応する Android SDK Platform が未インストールなら Web アセット構築前に中断する
  const targetSdk = b.android?.targetSdk ?? PLAY_TARGET_SDK;
  if (aab && targetSdk < PLAY_TARGET_SDK) fail(`Google Play に提出する App Bundle は対象 Android バージョン（API ${PLAY_TARGET_SDK}）以上が必要です（現在の設定: ${targetSdk}）`);
  try {
    compilePlatform(findAndroidTools().sdk, targetSdk);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    let installed: number[] = [];
    try {
      installed = [...androidPlatforms(findAndroidTools().sdk).keys()].filter((n) => n >= 33);
    } catch {
      // Android SDK が見つからない場合は導入済み一覧を空のままにする
    }
    const newest = Math.max(0, ...installed);
    // ローカル実機での動作確認のみであれば、インストール済みの SDK バージョンを targetSdk に指定することで APK をビルドできる（Google Play 提出は不可）
    if (newest > 0 && !aab) fail(`${message}。手元の端末で試すだけなら、Android 設定の対象 SDK バージョンを ${newest} にすると書き出せます（Google Play には提出できません）`);
    fail(message);
  }
  if (targetSdk < PLAY_TARGET_SDK) console.warn(`  警告: 対象 SDK バージョン ${targetSdk} の APK は Google Play に提出できません（現在は API ${PLAY_TARGET_SDK} 以上が必要）`);
  // アイコン未設定時は警告を出し、Google Play 提出用の App Bundle（--aab）ビルドではエラーで中断する
  const look = mobileLook(s);
  if (!look.icon) {
    if (aab) fail("Google Play に提出する App Bundle にはアイコンが必要です。プロジェクト設定の「アイコン」に正方形の PNG 画像（1024×1024 など）を指定してください");
    console.warn("  警告: アイコンが未設定のため、Android 版は既定のアイコンで書き出します");
  }
  const web = await mobileWeb(s);
  step("Android 版");
  // ストア審査向けデータ収集サマリを表示（Google Play のデータセーフティ対応用。docs/distribution.md 参照）
  console.log(`  ${collectedSummary(collected)}`);
  const dest = join(out, "android", `${fileSafeName}_${stamp()}.apk`);
  // アプリ内課金（Google Play Billing）。課金アイテム定義とネイティブライブラリの両方が揃っている場合のみ組み込む
  const productIds = mobileProductIds(b.store?.products, "android");
  const libraries = (b.store?.android?.libraries ?? []).map((l) => resolve(project.root, l));
  if (productIds.length > 0 && libraries.length === 0) console.warn("  警告: Android 用の課金ライブラリが未設定のため、Android 版はアプリ内課金なしで書き出します");
  for (const l of libraries) if (!existsSync(l)) fail(`Android 用の課金ライブラリファイル ${l} が見つかりません`);
  // 実績連携（Google Play Games Services v2）。build.playGames 設定がある場合のみ組み込む
  const playGames = b.playGames;
  const gamesProblems = playGamesProblems(playGames);
  if (gamesProblems.length > 0) fail(gamesProblems.join("\n"));
  const gamesLibraries = (playGames?.libraries ?? []).map((l) => resolve(project.root, l));
  for (const l of gamesLibraries) if (!existsSync(l)) fail(`Google Play Games のライブラリファイル ${l} が見つかりません`);
  if (playGames) console.log(`  実績（Google Play Games）: ${Object.keys(playGames.achievements).join("、") || "（対応なし）"}`);
  // App Bundle 検証等に必要な bundletool はビルド開始前に解決しておく
  let bundletool: string[] | null = null;
  if (aab) {
    try {
      bundletool = findBundletool();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  const aabPath = dest.replace(/\.apk$/, ".aab");
  // リリース署名設定（keystore、alias、パスワード環境変数名の 3 点が揃っている場合に使用し、未設定時はデバッグ用キーで署名する）
  const a = b.android;
  const signing = a?.keystore && a.alias && a.storePasswordEnv ? { keystore: a.keystore, alias: a.alias, storePasswordEnv: a.storePasswordEnv, ...(a.keyPasswordEnv ? { keyPasswordEnv: a.keyPasswordEnv } : {}) } : null;
  try {
    buildAndroid({
      web,
      work,
      out: dest,
      appId: mobileAppId(s, "android"),
      title: appName,
      version,
      versionCode: buildNumber(s),
      ...look,
      targetSdk,
      ...(signing ? { signing } : {}),
      ...(productIds.length > 0 && libraries.length > 0 ? { billing: { libraries } } : {}),
      ...(playGames ? { playGames: { appId: playGames.appId, achievements: playGames.achievements, libraries: gamesLibraries } } : {}),
      ...(bundletool ? { bundle: { out: aabPath, bundletool } } : {}),
    });
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    fail(`Android 版をビルドできませんでした: ${(err.stderr?.toString().trim() || err.message).split("\n").slice(0, 20).join("\n")}`);
  }
  if (bundletool && signing) console.log(`  ${relative(project.root, aabPath)}（${sizeOf(aabPath)}。Google Play に提出する App Bundle）`);
  else if (bundletool) console.log(`  ${relative(project.root, aabPath)}（${sizeOf(aabPath)}。開発用の鍵で署名したため Google Play には提出できません。公開時は Android の署名設定でアップロード鍵を指定してください）`);
  console.log(`  ${relative(project.root, dest)}（${sizeOf(dest)}${signing ? "" : "。開発用の鍵で署名しました。ストアで公開するときは Android の署名設定で鍵を指定してください"}）`);
  return bundletool ? [dest, aabPath] : [dest];
}

/** Xcode Archive を作成し、ExportOptions.plist に従ってエクスポート（または App Store Connect へアップロード）して成果物パス一覧を返す。 */
function archiveAndExport(s: BuildSession, xcodeproj: string, dest: string, a: NonNullable<BuildOptions["iosArchive"]>): string[] {
  if (process.platform !== "darwin") fail("iOS 版の Archive は Mac でのみ作成できます（Xcode が必要です）");
  const key = appStoreConnectKey();
  if (a.upload && !key) fail("App Store Connect へアップロードするには API キーの設定が必要です（API キーのファイル、キー ID、発行者 ID を設定してください）");
  if (a.upload && a.method !== "app-store") fail("App Store Connect へアップロードできるのは App Store 向けの書き出しのみです");
  let team = "";
  try {
    team = iosTeam(s.build.ios?.team);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  const archive = join(dest, "App.xcarchive");
  const exportDir = join(dest, "export");
  try {
    step(`Archive を作成（チーム ${team}）`);
    archiveIos(xcodeproj, archive, team);
    console.log(`  ${relative(s.project.root, archive)}`);
    step(a.upload ? "App Store Connect へアップロード" : `書き出し（${a.method}）`);
    const ipa = exportIos(archive, exportDir, exportOptionsPlist({ method: a.method, team, upload: a.upload, xcode: xcodeVersion() }), a.upload ? key : null);
    if (ipa) {
      console.log(`  ${relative(s.project.root, ipa)}（${sizeOf(ipa)}）`);
      if (a.method === "app-store") console.log("  App Store Connect へは Transporter アプリからアップロードできます");
      return [archive, ipa];
    }
    console.log("  App Store Connect へアップロードしました（処理が完了すると TestFlight に表示されます）");
    return [archive];
  } catch (e) {
    const err = e as { stderr?: Buffer; stdout?: Buffer; message: string };
    const lines = `${err.stdout?.toString() ?? ""}\n${err.stderr?.toString() ?? ""}`.split("\n").filter((l) => /error|requires|provisioning|certificate/i.test(l)).slice(0, 20).join("\n");
    // App Store 向けエクスポートの署名は Apple Developer Program（有料）登録済みのチームアカウントが必要
    if (a.method === "app-store" && /does not have permission|No profiles/i.test(lines)) return fail(`iOS 版を App Store 向けに書き出せませんでした。Apple Developer Program に登録したチームで、Xcode の Settings → Accounts にアカウントを追加してください（iOS の設定で開発チームを指定できます）\n${lines}`);
    return fail(`iOS 版の Archive と書き出しに失敗しました\n${lines || err.message}`);
  }
}

export async function buildIosTarget(s: BuildSession): Promise<string[]> {
  const { project, build: b, options: o, out, work, appName, fileSafeName, version, collected } = s;
  // アイコン未設定時は警告を出し、App Store 提出用 Archive ビルドではエラーで中断する
  const look = mobileLook(s);
  if (!look.icon) {
    if (o.iosArchive?.method === "app-store") fail("App Store に提出する iOS 版にはアイコンが必要です。プロジェクト設定の「アイコン」に正方形の PNG 画像（1024×1024）を指定してください");
    console.warn("  警告: アイコンが未設定のため、iOS 版はアイコンなしで書き出します（App Store には提出できません）");
  }
  const web = await mobileWeb(s);
  step("iOS 版");
  const dest = join(out, "ios", `${fileSafeName}_${stamp()}`);
  const iosProducts = mobileProductIds(b.store?.products, "ios");
  if (iosProducts.length > 0) console.log(`  アプリ内課金: ${iosProducts.join("、")}`);
  // 実績連携（Game Center）。build.gameCenter 設定がある場合のみ組み込む
  if (b.gameCenter) console.log("  実績（Game Center）");
  // ストア審査向けデータ収集サマリと PrivacyInfo.xcprivacy の準備（docs/distribution.md 参照。build.ios.privacyManifest で独自ファイルに差し替え可能）
  console.log(`  ${collectedSummary(collected)}`);
  const iosPrivacy = (): string => {
    const own = b.ios?.privacyManifest;
    if (!own) return privacyManifest(collected);
    const file = resolve(project.root, own);
    if (!existsSync(file)) fail(`iOS のプライバシーマニフェストファイル ${own} が見つかりません`);
    console.log(`  プライバシーマニフェスト: ${own}`);
    return readFileSync(file, "utf8");
  };
  const launchBg = launchColor(s);
  const xcodeproj = createIosProject({
    web,
    dir: dest,
    appId: mobileAppId(s, "ios"),
    title: appName,
    version,
    build: buildNumber(s),
    ...look,
    ...(b.ios?.team ? { team: b.ios.team } : {}),
    ...(b.ios?.audioSession ? { audioSession: b.ios.audioSession } : {}),
    // ネイティブ起動画面の背景色をゲーム内スプラッシュ（ui.splash）の先頭背景色に合わせる（未指定時は黒）
    ...(launchBg ? { launchBackground: launchBg } : {}),
    ...(iosProducts.length > 0 ? { products: iosProducts } : {}),
    ...(b.gameCenter ? { gameCenter: { achievements: b.gameCenter.achievements ?? {} } } : {}),
    privacy: iosPrivacy(),
  });
  if (o.iosArchive) console.log(`  ${relative(project.root, xcodeproj)}`);
  else console.log(`  ${relative(project.root, xcodeproj)}（App Store に提出する場合は Xcode で開いて Product → Archive を実行してください）`);
  if (o.iosArchive) return [xcodeproj, ...archiveAndExport(s, xcodeproj, dest, o.iosArchive)];
  if (o.device !== undefined) {
    if (process.platform !== "darwin") fail("実機へのインストールは Mac でのみできます");
    try {
      const device = pickIosDevice(o.device === true ? null : o.device);
      const team = iosTeam(b.ios?.team);
      step(`実機用にビルド（チーム ${team}）`);
      const app = buildIosDevice(xcodeproj, join(work, "ios-device"), team);
      step(`${device.name} にインストール`);
      installIos(app, device);
      console.log(`  ${device.name} にインストールしました`);
      // 端末ロック等で自動起動に失敗しても、インストール自体は完了しているためビルド成功扱いにする
      const launched = launchIos(device, mobileAppId(s, "ios"));
      if (launched.ok) console.log(`  ${device.name} で起動しました`);
      else if (launched.locked) console.warn(`  起動できませんでした: ${device.name} がロックされています。ロックを解除して、ホーム画面からアプリを開いてください`);
      else console.warn(`  起動できませんでした（アプリはインストール済みです。ホーム画面から開いてください）:\n${launched.message.split("\n").slice(0, 5).join("\n")}`);
    } catch (e) {
      const err = e as { stderr?: Buffer; message: string };
      const lines = err.stderr?.toString().split("\n").filter((l) => /error/i.test(l)).slice(0, 20).join("\n");
      fail(`実機にインストールできませんでした\n${lines || err.message}`);
    }
  } else if (o.verify && process.platform === "darwin") {
    try {
      const app = buildIosSimulator(xcodeproj, join(work, "ios-build"));
      console.log(`  確認: シミュレータ用にビルドできました（${relative(work, app)}）`);
    } catch (e) {
      const err = e as { stderr?: Buffer; message: string };
      fail(`iOS 版をビルドできませんでした\n${(err.stderr?.toString() ?? err.message).split("\n").filter((l) => /error/i.test(l)).slice(0, 20).join("\n")}`);
    }
  }
  return [xcodeproj];
}
