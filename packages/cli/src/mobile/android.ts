import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { MEDIA_TYPES } from "@liminalia/lang";
import { updateModule } from "../update.ts";
import { playGamesBridgeJava, playGamesValuesXml, type PlayGamesConfig } from "./achievements.ts";
import { androidIcons, readIcon } from "./icon.ts";

/** 素材の拡張子と MIME タイプの対応表（@liminalia/lang の MEDIA_TYPES）を Java の `TYPES.put(...)` 文に変換する。 */
function mediaTypes(): string {
  return Object.entries(MEDIA_TYPES)
    .map(([ext, type]) => `    TYPES.put(${JSON.stringify(ext.slice(1))}, ${JSON.stringify(type.split(";")[0]!)});`)
    .join("\n");
}

/**
 * Android 版ビルドモジュール。Gradle や外部ビルドツールに依存せず、Android SDK ツール群（aapt2, d8, zipalign, apksigner）と
 * JDK の javac のみで単一 WebView 構成の APK（および AAB）を生成する。
 *
 * - ビルド済み Web 版を APK 内の assets/web/ に格納し、`https://appassets.androidplatform.net/` オリジンで配信する（ES Modules と fetch がそのまま動作）
 * - フルスクリーン表示（システムバー非表示、ノッチ領域はセーフエリア確保）、プロジェクト設定の画面向き固定（appCategory="game" 指定により Android 16 大画面端末でも有効）、
 *   バックグラウンド移行時の音声一時停止に対応。フォントサイズ・表示サイズ・言語変更時も Activity を再生成しない（タイトル画面へ戻さない）
 * - 起動時に端末の Android System WebView が MIN_ANDROID_WEBVIEW 未満なら Google Play での更新を案内する
 * - WebView のレンダラープロセスがクラッシュした場合は WebView を再生成し、バックグラウンド移行時のオートセーブから復帰する
 * - 戻る操作（ボタン / ジェスチャー）はゲーム側（`window.__liminalia.back()`）へ委譲する（API 33 以降は OnBackInvokedCallback を使用し、Android 16 の予測型バックジェスチャーでも誤終了させない）
 * - スクリーンショットやセーブデータのエクスポートは `LiminaliaFiles` ブリッジでデータを受け取り、アプリ内キャッシュ（share/）と自前 ContentProvider（`SharedFiles`）経由で OS の共有シートに渡す（`<a download>` の `data:` / `blob:` にも対応）
 * - セーブデータインポート用の `<input type="file">` で端末のファイルピッカーを起動する
 * - セーブデータはアプリ固有領域の `saves/` にキー単位の個別ファイルで保存する（`LiminaliaSaves` / `SaveFiles`。端末バックアップ対象もここに限定する。
 *   localStorage は WebView のフラッシュ遅延によりバックグラウンド直後の強制終了で消失する恐れがあり、SharedPreferences は更新のたびに全スロットのサムネイルごと書き直すため負荷が高い）。
 *   旧バージョンの SharedPreferences 保存データは初回起動時に移行する。onPause でオートセーブを要求し、onStop で書き込み完了を最大 1.5 秒待機する
 * - 署名は build.android の keystore 指定があればそれを使用し、未指定時はデバッグ用鍵（`~/.liminalia/debug.keystore`）を使用する
 * - Google Play 向け Android App Bundle（.aab）出力時は、リソースを proto 形式で再リンクして bundletool でパッケージ化し、同じ鍵を用いて jarsigner で署名する
 */

export interface AndroidOptions {
  /** ビルド済み Web 版のディレクトリ（index.html および素材一式を含むフォルダ）。 */
  web: string;
  /** ビルド中間ファイルを置く一時作業ディレクトリ。 */
  work: string;
  /** 出力する APK ファイルのパス。 */
  out: string;
  appId: string;
  title: string;
  version: string;
  /** 1 以上の整数。 */
  versionCode: number;
  landscape: boolean;
  portraitReader?: boolean;
  /** アプリアイコン（PNG）のパス。アダプティブアイコン（前景画像＋背景色）と API 25 以前向けのレガシーアイコンを生成する。 */
  icon: string | null;
  /** アダプティブアイコンの背景色（`"#rrggbb"`、build.iconBackground。省略時はアイコン外周の平均色、外周が透明なら白）。 */
  iconBackground?: string;
  /** targetSdkVersion（既定は PLAY_TARGET_SDK）。ビルドにはこの値以上の Android SDK Platform が必要。 */
  targetSdk?: number;
  /** リリース署名設定（未指定時はデバッグ用 keystore を使用）。パスワードは環境変数名で指定する。 */
  signing?: { keystore: string; alias: string; storePasswordEnv: string; keyPasswordEnv?: string };
  /**
   * アプリ内課金設定（Google Play Billing）。libraries には Play Billing Library の AAR と依存 AAR / JAR を渡す。
   * AAR 内の classes.jar と libs/*.jar を組み込み、AndroidManifest.xml の権限や Activity 等をマージする。
   */
  billing?: { libraries: string[] };
  /**
   * 実績連携設定（Google Play Games Services v2: achievements.ts）。libraries には play-services-games-v2 の AAR と依存 AAR / JAR を渡す。
   * 課金ライブラリとあわせて組み込み、AAR 内のリソース（res/）も aapt2 でリンクする。
   */
  playGames?: PlayGamesConfig;
  /**
   * Google Play 提出用の Android App Bundle（.aab）出力設定。out は出力先パス、bundletool は起動コマンド配列（findBundletool の戻り値）。
   * APK と同じ鍵（Play App Signing のアップロード鍵）を用いて jarsigner で署名する。
   */
  bundle?: { out: string; bundletool: string[] };
}

/**
 * AAB ビルド用の bundletool 実行コマンド配列を解決する。
 * 環境変数 LIMINALIA_BUNDLETOOL（.jar または実行ファイル）→ PATH 上の bundletool → `~/.liminalia/tools/bundletool*.jar` の順に探索し、見つからなければインストール案内付きのエラーを投げる。
 */
export function findBundletool(env: Record<string, string | undefined> = process.env): string[] {
  const given = (env.LIMINALIA_BUNDLETOOL ?? "").trim();
  if (given) {
    if (!existsSync(given)) throw new Error(`LIMINALIA_BUNDLETOOL の ${given} がありません`);
    return given.toLowerCase().endsWith(".jar") ? ["java", "-jar", given] : [given];
  }
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    for (const name of process.platform === "win32" ? ["bundletool.bat", "bundletool.cmd", "bundletool.exe"] : ["bundletool"]) if (dir && existsSync(join(dir, name))) return [join(dir, name)];
  }
  const tools = join(homedir(), ".liminalia", "tools");
  const jar = existsSync(tools) ? readdirSync(tools).filter((f) => /^bundletool.*\.jar$/.test(f)).sort().at(-1) : undefined;
  if (jar) return ["java", "-jar", join(tools, jar)];
  throw new Error("Android App Bundle（.aab）の作成に必要なツール（bundletool）が見つかりません。bundletool をインストールしてからもう一度お試しください");
}

/**
 * Google Play が新規アプリおよびアップデートに要求する targetSdkVersion の下限（2026-08-31 以降は Android 16 = API 36:
 * https://developer.android.com/google/play/requirements/target-sdk）。build.android.targetSdk のデフォルト値。
 */
export const PLAY_TARGET_SDK = 36;
/**
 * ゲーム実行に必要な Android System WebView（Chromium）の最小メジャーバージョン。
 * エンジンの CSS が `@layer`（カスケードレイヤー）を使用するため 99 以上を要件とし、起動時に未満であれば更新を促す。
 */
export const MIN_ANDROID_WEBVIEW = 99;
/** コンパイルに使用する android.jar（compileSdk）の最小 API レベル（OnBackInvokedCallback および android:enableOnBackInvokedCallback が API 33 以降のため）。 */
export const MIN_COMPILE_SDK = 33;

/** エラーメッセージ埋め込み用の Android バージョン表記を返す（直後に「の」が続く前提のフォーマット）。 */
function androidName(api: number): string {
  return api >= 33 ? `Android ${api - 20}（API ${api}）` : `API ${api} `;
}

/** インストール済みの Android SDK Platform 一覧（API レベル → ディレクトリパス）を返す。プレビュー版（英字名）や android.jar を欠くものは除外する。 */
export function androidPlatforms(sdk: string): Map<number, string> {
  const out = new Map<number, string>();
  const root = join(sdk, "platforms");
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root)) {
    const m = /^android-(\d+)(?:\.\d+)?(?:-ext\d+)?$/.exec(d);
    if (!m || !existsSync(join(root, d, "android.jar"))) continue;
    const api = Number(m[1]);
    const prev = out.get(api);
    // 同一 API レベルのマイナーリビジョン（android-36 と android-36.1 等）がある場合は新しい方を優先する
    if (!prev || basename(prev).localeCompare(d, undefined, { numeric: true }) < 0) out.set(api, join(root, d));
  }
  return out;
}

/** 指定 API レベルの SDK Platform が未インストールの場合のエラーメッセージ（導入手順付き）を返す。 */
export function missingPlatformMessage(api: number, installed: readonly number[]): string {
  const have = installed.length > 0 ? `インストール済み: API ${[...installed].sort((a, b) => a - b).join("、")}` : "インストールされているバージョンはありません";
  return `Android SDK に ${androidName(api)}の SDK Platform が見つかりません（${have}）。Android Studio の SDK Manager からインストールしてください`;
}

/**
 * ビルドに使用する SDK Platform（compileSdk）を選択する。targetSdk と MIN_COMPILE_SDK の両方を満たす最新バージョンを返し、
 * 該当がなければエラーを投げる（Google Play の要件を満たさない APK が暗黙に生成されるのを防ぐため、ローカル SDK に合わせて targetSdk を下げない）。
 */
export function compilePlatform(sdk: string, targetSdk: number): { api: number; dir: string } {
  const all = androidPlatforms(sdk);
  const need = Math.max(targetSdk, MIN_COMPILE_SDK);
  const api = [...all.keys()].filter((n) => n >= need).sort((a, b) => b - a)[0];
  if (api === undefined) throw new Error(missingPlatformMessage(need, [...all.keys()]));
  return { api, dir: all.get(api)! };
}

/** Android SDK（最新の platform と build-tools）および JDK のパスを検出する。見つからない場合はエラーを投げる。 */
export function findAndroidTools(): { sdk: string; platform: string; buildTools: string; java: string } {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), "Library/Android/sdk"), join(homedir(), "Android/Sdk"), process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android/Sdk") : undefined];
  const sdk = candidates.find((p): p is string => !!p && existsSync(join(p, "platforms")));
  if (!sdk) throw new Error("Android SDK が見つかりません（Android Studio をインストールするか、環境変数 ANDROID_HOME で場所を指定してください）");
  const platforms = androidPlatforms(sdk);
  const newest = [...platforms.keys()].sort((a, b) => b - a)[0];
  if (newest === undefined) throw new Error(`${sdk}/platforms に Android のプラットフォームがありません（Android Studio の SDK Manager でインストールしてください）`);
  const tools = existsSync(join(sdk, "build-tools")) ? readdirSync(join(sdk, "build-tools")).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) : undefined;
  if (!tools) throw new Error(`${sdk}/build-tools がありません（Android Studio の SDK Manager でインストールしてください）`);
  const javaHomes = [process.env.JAVA_HOME, "/Applications/Android Studio.app/Contents/jbr/Contents/Home", "/Applications/Android Studio.app/Contents/jre/Contents/Home", process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs/Android Studio/jbr") : undefined, "C:/Program Files/Android/Android Studio/jbr"];
  const javaHome = javaHomes.find((p): p is string => !!p && existsSync(join(p, "bin", process.platform === "win32" ? "javac.exe" : "javac")));
  if (!javaHome) throw new Error("JDK が見つかりません（Android Studio をインストールするか、環境変数 JAVA_HOME で場所を指定してください）");
  return { sdk, platform: platforms.get(newest)!, buildTools: join(sdk, "build-tools", tools), java: javaHome };
}

export function buildAndroid(o: AndroidOptions): string {
  const tools = findAndroidTools();
  const env = { ...process.env, JAVA_HOME: tools.java, PATH: `${join(tools.java, "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` };
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const bt = (name: string) => join(tools.buildTools, process.platform === "win32" ? `${name}.bat` : name);
  // targetSdk はプロジェクト設定値（既定は PLAY_TARGET_SDK）で固定し、ローカルにインストール済みの SDK バージョンには依存させない
  const targetSdk = o.targetSdk ?? PLAY_TARGET_SDK;
  const androidJar = join(compilePlatform(tools.sdk, targetSdk).dir, "android.jar");
  const pkg = o.appId;
  const dir = join(o.work, "android");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "src", ...pkg.split(".")), { recursive: true });
  mkdirSync(join(dir, "res"), { recursive: true });

  // 1. マニフェスト・リソース・Java ソース・Web アセットの準備（課金・実績利用時は AAR / JAR の展開とマニフェストのマージも行う）
  const libraries = [...new Set([...(o.billing?.libraries ?? []), ...(o.playGames?.libraries ?? [])])];
  const library = libraries.length > 0 ? androidLibraries(libraries, join(dir, "libs")) : null;
  writeFileSync(join(dir, "AndroidManifest.xml"), manifest(o, pkg, library ? mergeLibraryManifests(library.manifests, pkg, { billing: !!o.billing }) : null, { playGames: !!o.playGames }));
  const src = (name: string) => join(dir, "src", ...pkg.split("."), name);
  const sources = [src("MainActivity.java"), src("SharedFiles.java"), src("AssetRanges.java"), src("SaveFiles.java")];
  writeFileSync(src("MainActivity.java"), mainActivity(pkg, !!o.billing, !!o.playGames));
  writeFileSync(src("SharedFiles.java"), sharedFilesJava(pkg));
  writeFileSync(src("AssetRanges.java"), assetRangesJava(pkg));
  writeFileSync(src("SaveFiles.java"), saveFilesJava(pkg));
  if (o.billing) {
    sources.push(src("StoreBridge.java"));
    writeFileSync(src("StoreBridge.java"), storeBridgeJava(pkg));
  }
  if (o.playGames) {
    sources.push(src("AchievementsBridge.java"));
    writeFileSync(src("AchievementsBridge.java"), playGamesBridgeJava(pkg, o.playGames.achievements));
    mkdirSync(join(dir, "res", "values"), { recursive: true });
    writeFileSync(join(dir, "res", "values", "games.xml"), playGamesValuesXml(o.playGames.appId));
  }
  if (o.icon) writeAndroidIcons(o.icon, join(dir, "res"), o.iconBackground);
  writeBackupRules(join(dir, "res"));
  const assets = join(dir, "assets");
  cpSync(o.web, join(assets, "web"), { recursive: true });

  // 2. リソースのコンパイルと APK へのリンク（aapt2）。ライブラリのリソースもオーバーレイでリンクし、各ライブラリパッケージ用の R.java も生成する
  const linkArgs = ["link", "-o", join(dir, "base.apk"), "-I", androidJar, "--manifest", join(dir, "AndroidManifest.xml"), "-A", assets, "--min-sdk-version", "24", "--target-sdk-version", String(targetSdk), "--version-code", String(o.versionCode), "--version-name", o.version];
  run(bt("aapt2"), ["compile", "--dir", join(dir, "res"), "-o", join(dir, "res.zip")]);
  linkArgs.push(join(dir, "res.zip"));
  const gen = join(dir, "gen");
  if (library && library.res.length > 0) {
    library.res.forEach((res, i) => {
      const zip = join(dir, "libs", `res-${i}.zip`);
      run(bt("aapt2"), ["compile", "--dir", res, "-o", zip]);
      linkArgs.push("-R", zip);
    });
    mkdirSync(gen, { recursive: true });
    linkArgs.push("--auto-add-overlay", "--java", gen, ...(library.packages.length > 0 ? ["--extra-packages", library.packages.join(":")] : []));
  }
  run(bt("aapt2"), linkArgs);
  if (existsSync(gen)) sources.push(...walk(gen).filter((f) => f.endsWith(".java")));

  // 3. Java ソースをコンパイルして DEX バイトコードへ変換（javac → d8）
  const classes = join(dir, "classes");
  mkdirSync(classes, { recursive: true });
  const jars = library?.jars ?? [];
  run(join(tools.java, "bin", "javac"), ["-source", "8", "-target", "8", "-bootclasspath", androidJar, ...(jars.length > 0 ? ["-classpath", jars.join(delimiter)] : []), "-nowarn", "-Xlint:-options", "-d", classes, ...sources]);
  const classFiles = walk(classes).filter((f) => f.endsWith(".class"));
  run(bt("d8"), ["--lib", androidJar, "--min-api", "24", "--output", dir, ...classFiles, ...jars]);

  const dexes = readdirSync(dir).filter((f) => /^classes\d*\.dex$/.test(f)).sort();
  // 署名引数の準備（未設定時はデバッグ用 keystore を自動生成。AAB にも同じ鍵を使用する）
  const sign = o.signing ? releaseSigning(o.signing) : debugSigning(tools.java, run);

  // 4. Android App Bundle（.aab）の生成（指定時のみ）。リソースを proto 形式で再リンクし、bundletool のモジュール構造（manifest/, dex/, res/, assets/, resources.pb）に再配置する
  if (o.bundle) {
    const java = (name: string) => join(tools.java, "bin", process.platform === "win32" ? `${name}.exe` : name);
    run(bt("aapt2"), [...linkArgs.map((a) => (a === join(dir, "base.apk") ? join(dir, "proto.apk") : a)), "--proto-format"]);
    const module = join(dir, "module");
    rmSync(module, { recursive: true, force: true });
    updateModule.extractZip(join(dir, "proto.apk"), join(dir, "proto"));
    mkdirSync(join(module, "manifest"), { recursive: true });
    copyFileSync(join(dir, "proto", "AndroidManifest.xml"), join(module, "manifest", "AndroidManifest.xml"));
    for (const name of ["res", "assets", "resources.pb"]) if (existsSync(join(dir, "proto", name))) cpSync(join(dir, "proto", name), join(module, name), { recursive: true });
    mkdirSync(join(module, "dex"), { recursive: true });
    for (const dex of dexes) copyFileSync(join(dir, dex), join(module, "dex", dex));
    const moduleZip = join(dir, "base-module.zip");
    rmSync(moduleZip, { force: true });
    run(java("jar"), ["cMf", moduleZip, "-C", module, "."]);
    mkdirSync(dirname(o.bundle.out), { recursive: true });
    rmSync(o.bundle.out, { force: true });
    const [tool, ...toolArgs] = o.bundle.bundletool.map((a) => (a === "java" ? java("java") : a));
    run(tool!, [...toolArgs, "build-bundle", `--modules=${moduleZip}`, `--output=${o.bundle.out}`]);
    run(java("jarsigner"), [...jarSigning(o.signing), "-sigalg", "SHA256withRSA", "-digestalg", "SHA-256", o.bundle.out, o.signing?.alias ?? "liminaliadebug"]);
    run(java("jarsigner"), ["-verify", o.bundle.out]);
    run(tool!, [...toolArgs, "validate", `--bundle=${o.bundle.out}`]);
  }

  // 5. APK に DEX ファイル（MultiDEX 時は classes2.dex 等も含む）を追加し、zipalign でアラインメントを整えて apksigner で署名する
  for (const dex of dexes) zipAdd(join(dir, "base.apk"), dir, dex);
  const aligned = join(dir, "aligned.apk");
  run(bt("zipalign"), ["-p", "-f", "4", join(dir, "base.apk"), aligned]);
  mkdirSync(dirname(o.out), { recursive: true });
  run(bt("apksigner"), ["sign", ...sign, "--out", o.out, aligned]);
  run(bt("apksigner"), ["verify", o.out]);
  return o.out;
}

/**
 * Android 用アイコンリソースを書き出す。アダプティブアイコン（mipmap-anydpi-v26/ic_launcher.xml の前景画像と背景色）と API 25 以前用のアイコン（192px）を生成する。
 * デコードできない画像ファイルはフォールバックとしてそのまま mipmap/ にコピーする。
 */
export function writeAndroidIcons(icon: string, res: string, background?: string): void {
  const img = readIcon(icon);
  if (!img) {
    console.warn(`  警告: アイコン ${icon} を開けないため、Android 版は適応アイコンにせずに入れます`);
    mkdirSync(join(res, "mipmap"), { recursive: true });
    copyFileSync(icon, join(res, "mipmap", "ic_launcher.png"));
    return;
  }
  const icons = androidIcons(img, background);
  mkdirSync(join(res, "mipmap-xxxhdpi"), { recursive: true });
  writeFileSync(join(res, "mipmap-xxxhdpi", "ic_launcher.png"), icons.legacy);
  writeFileSync(join(res, "mipmap-xxxhdpi", "ic_launcher_foreground.png"), icons.foreground);
  mkdirSync(join(res, "mipmap-anydpi-v26"), { recursive: true });
  writeFileSync(
    join(res, "mipmap-anydpi-v26", "ic_launcher.xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background" />
  <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`,
  );
  mkdirSync(join(res, "values"), { recursive: true });
  writeFileSync(join(res, "values", "ic_launcher.xml"), `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">${icons.background}</color>\n</resources>\n`);
}

/** デバッグ署名用の apksigner 引数を返す（`~/.liminalia/debug.keystore` が未作成なら keytool で生成する）。 */
function debugSigning(javaHome: string, run: (cmd: string, args: string[]) => Buffer): string[] {
  const ks = join(homedir(), ".liminalia", "debug.keystore");
  if (!existsSync(ks)) {
    mkdirSync(dirname(ks), { recursive: true });
    run(join(javaHome, "bin", "keytool"), ["-genkeypair", "-keystore", ks, "-storepass", "android", "-keypass", "android", "-alias", "liminaliadebug", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=Liminalia Debug,O=Liminalia,C=JP"]);
  }
  return ["--ks", ks, "--ks-pass", "pass:android", "--key-pass", "pass:android", "--ks-key-alias", "liminaliadebug"];
}

/** AAB 署名用の jarsigner 引数を返す（APK と同じ keystore を使用し、パスワードは環境変数から取得する）。 */
function jarSigning(s: AndroidOptions["signing"]): string[] {
  if (!s) return ["-keystore", join(homedir(), ".liminalia", "debug.keystore"), "-storepass", "android", "-keypass", "android"];
  if (!process.env[s.storePasswordEnv]) throw new Error(`署名の鍵のパスワードを環境変数 ${s.storePasswordEnv} に設定してください`);
  return ["-keystore", s.keystore, "-storepass:env", s.storePasswordEnv, "-keypass:env", s.keyPasswordEnv ?? s.storePasswordEnv];
}

function releaseSigning(s: NonNullable<AndroidOptions["signing"]>): string[] {
  if (!process.env[s.storePasswordEnv]) throw new Error(`署名の鍵のパスワードを環境変数 ${s.storePasswordEnv} に設定してください`);
  return ["--ks", s.keystore, "--ks-key-alias", s.alias, "--ks-pass", `env:${s.storePasswordEnv}`, "--key-pass", `env:${s.keyPasswordEnv ?? s.storePasswordEnv}`];
}

/** 既存の ZIP（APK）に無圧縮でファイルを 1 つ追加する（Windows では Compress-Archive が無圧縮格納に非対応のため JDK の jar コマンドを使用）。 */
function zipAdd(zip: string, cwd: string, file: string): void {
  if (process.platform === "win32") execFileSync("jar", ["uf", zip, file], { cwd });
  else execFileSync("zip", ["-q", "-0", zip, file], { cwd });
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/**
 * 課金・実績用のネイティブライブラリ（AAR / JAR）を展開する。AAR から classes.jar・libs/*.jar・AndroidManifest.xml を抽出し、
 * リソース（res/）を含む AAR についてはリソースディレクトリと R.java 生成対象のパッケージ名（manifest の package 属性）も返す。
 */
export function androidLibraries(libraries: string[], dir: string): { jars: string[]; manifests: string[]; res: string[]; packages: string[] } {
  const jars: string[] = [];
  const manifests: string[] = [];
  const res: string[] = [];
  const packages: string[] = [];
  libraries.forEach((lib, i) => {
    if (lib.toLowerCase().endsWith(".jar")) {
      jars.push(lib);
      return;
    }
    if (!lib.toLowerCase().endsWith(".aar")) throw new Error(`アプリ内課金と実績のライブラリは .aar か .jar です: ${lib}`);
    const out = join(dir, `${i}-${basename(lib, ".aar")}`);
    rmSync(out, { recursive: true, force: true });
    updateModule.extractZip(lib, out);
    if (existsSync(join(out, "classes.jar"))) jars.push(join(out, "classes.jar"));
    if (existsSync(join(out, "libs"))) for (const j of readdirSync(join(out, "libs")).filter((f) => f.endsWith(".jar"))) jars.push(join(out, "libs", j));
    const xml = existsSync(join(out, "AndroidManifest.xml")) ? readFileSync(join(out, "AndroidManifest.xml"), "utf8") : null;
    if (xml) manifests.push(xml);
    if (existsSync(join(out, "res")) && walk(join(out, "res")).length > 0) {
      res.push(join(out, "res"));
      const name = xml ? /<manifest\b[^>]*\bpackage="([^"]+)"/.exec(xml)?.[1] : undefined;
      if (name && !packages.includes(name)) packages.push(name);
    }
  });
  return { jars, manifests, res, packages };
}

/** 後方互換用のエイリアス（旧名: billingLibraries）。 */
export const billingLibraries = androidLibraries;

/**
 * ライブラリ側の AndroidManifest.xml 群からアプリ本体へマージする要素を抽出する
 * （`<application>` 外の uses-permission / queries と、内側の activity / service / receiver / provider / meta-data）。
 * `${applicationId}` をアプリのパッケージ名に置換して重複を除去し、billing（既定 true）が有効なら BILLING 権限も追加する。
 */
export function mergeLibraryManifests(manifests: string[], pkg: string, o: { billing?: boolean } = {}): { outside: string[]; inside: string[] } {
  const outside = new Set<string>(o.billing === false ? [] : ['<uses-permission android:name="com.android.vending.BILLING" />']);
  const inside = new Set<string>();
  const elements = (xml: string, names: string[]) => {
    const out: string[] = [];
    const re = new RegExp(`<(${names.join("|")})\\b[^>]*?(?:/>|>[\\s\\S]*?</\\1>)`, "g");
    for (const m of xml.matchAll(re)) out.push(m[0].replace(/\s+/g, " ").replace(/\$\{applicationId\}/g, pkg));
    return out;
  };
  for (const xml of manifests.map((m) => m.replace(/<!--[\s\S]*?-->/g, ""))) {
    const app = /<application\b[^>]*?(?:\/>|>([\s\S]*?)<\/application>)/.exec(xml);
    const head = app ? xml.slice(0, app.index) + xml.slice(app.index + app[0].length) : xml;
    for (const e of elements(head, ["uses-permission", "queries"])) outside.add(e);
    for (const e of elements(app?.[1] ?? "", ["activity", "service", "receiver", "provider", "meta-data"])) inside.add(e);
  }
  return { outside: [...outside], inside: [...inside] };
}

/**
 * Android の自動バックアップおよび端末移行の対象ルール定義。対象をセーブデータ保存先（files/saves/）のみに限定する。
 * 未指定だと WebView のキャッシュ領域（app_webview/）まで含まれて 25 MB 上限を超過し、バックアップ全体がスキップされるのを防ぐ。
 * Android 11 以前は fullBackupContent、Android 12 以降は dataExtractionRules が参照される。
 */
export const BACKUP_RULES = {
  "backup_rules.xml": `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
  <include domain="file" path="saves/" />
</full-backup-content>
`,
  "data_extraction_rules.xml": `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    <include domain="file" path="saves/" />
  </cloud-backup>
  <device-transfer>
    <include domain="file" path="saves/" />
  </device-transfer>
</data-extraction-rules>
`,
} as const;

function writeBackupRules(res: string): void {
  mkdirSync(join(res, "xml"), { recursive: true });
  for (const [name, text] of Object.entries(BACKUP_RULES)) writeFileSync(join(res, "xml", name), text);
}

export function manifest(o: Pick<AndroidOptions, "title" | "icon" | "landscape" | "portraitReader">, pkg: string, merged: { outside: string[]; inside: string[] } | null = null, extra: { playGames?: boolean } = {}): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}">
  <uses-permission android:name="android.permission.VIBRATE" />${merged ? merged.outside.filter((e) => !e.includes('"android.permission.VIBRATE"')).map((e) => `\n  ${e}`).join("") : ""}
  <application
      android:label="${xml(o.title)}"${o.icon ? `\n      android:icon="@mipmap/ic_launcher"` : ""}
      android:appCategory="game"
      android:enableOnBackInvokedCallback="true"
      android:hardwareAccelerated="true"
      android:allowBackup="true"
      android:fullBackupContent="@xml/backup_rules"
      android:dataExtractionRules="@xml/data_extraction_rules"
      android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen">
    <activity
        android:name=".MainActivity"
        android:exported="true"
        android:screenOrientation="${o.landscape ? (o.portraitReader ? "unspecified" : "sensorLandscape") : "sensorPortrait"}"
        android:configChanges="orientation|screenSize|screenLayout|keyboardHidden|keyboard|navigation|uiMode|smallestScreenSize|fontScale|density|locale|layoutDirection">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
    <provider
        android:name=".SharedFiles"
        android:authorities="${pkg}.files"
        android:exported="false"
        android:grantUriPermissions="true" />${
          extra.playGames
            ? `
    <meta-data android:name="com.google.android.gms.games.APP_ID" android:value="@string/game_services_project_id" />`
            : ""
        }${merged ? merged.inside.map((e) => `\n    ${e}`).join("") : ""}
  </application>
</manifest>
`;
}

export function mainActivity(pkg: string, store = false, achievements = false): string {
  return `package ${pkg};

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.DialogInterface;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Liminalia の書き出し（lim build android）が作るアプリ。assets/web/ の Web 版を全画面の WebView で遊ぶ。 */
public class MainActivity extends Activity {
  private static final String HOST = "appassets.androidplatform.net";
  private static final Map<String, String> TYPES = new HashMap<>();
  static {
    TYPES.put("html", "text/html");
    TYPES.put("js", "text/javascript");
    TYPES.put("mjs", "text/javascript");
    TYPES.put("css", "text/css");
    TYPES.put("json", "application/json");
    TYPES.put("webmanifest", "application/manifest+json");
    TYPES.put("lim", "text/plain");
${mediaTypes()}
  }

  private WebView web;
  /** インポートで選ぶファイルを待っている <input type="file">。 */
  private ValueCallback<Uri[]> picking;
  private static final int PICK_FILE = 1;
  /** 裏へ回ったときのオートセーブが書き終わったら数え終わる（onStop で待つ）。 */
  private volatile CountDownLatch leaving;
  /** WebView を入れる枠（画面の切り欠きの分だけ内側に寄せる）。 */
  private FrameLayout root;
  /** 戻るを受ける口（API 33 から。それより前の端末では使わないので Object で持つ）。 */
  private Object backCallback;
  /** 描画のプロセスが落ちた時刻（続けて落ちるなら読み直すのをやめる）。 */
  private final java.util.ArrayList<Long> crashes = new java.util.ArrayList<>();
  /** Activity の作り直し中も、旧 WebView と新 WebView の書き込みを同じロックで直列化する。 */
  private static SaveFiles saves;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    // セーブは鍵ごとのファイルに置く。前の版が SharedPreferences に書いたものは、はじめて使うときに移す（SharedPreferences は消さない）
    if (saves == null) saves = new SaveFiles(getFilesDir());
    boolean ready = saves.migrated() || saves.migrate(getSharedPreferences("liminalia-saves", MODE_PRIVATE).getAll());
    web = createWeb();
    root = new FrameLayout(this);
    root.setBackgroundColor(0xff000000);
    root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    // 画面の切り欠き（カメラの穴）の分は空ける（targetSdk 35 からは窓が切り欠きまで広がるため）
    if (Build.VERSION.SDK_INT >= 28) {
      root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
        @Override
        public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
          android.view.DisplayCutout c = insets.getDisplayCutout();
          if (c != null) v.setPadding(c.getSafeInsetLeft(), c.getSafeInsetTop(), c.getSafeInsetRight(), c.getSafeInsetBottom());
          else v.setPadding(0, 0, 0, 0);
          return insets;
        }
      });
    }
    setContentView(root);
    // 旧データを移せていない状態で新規ゲームを開始し、同じスロットへ書き込まない。
    if (!ready) {
      boolean ja = "ja".equals(Locale.getDefault().getLanguage());
      new AlertDialog.Builder(this)
          .setMessage(ja
              ? "セーブデータを準備できませんでした。端末の空き容量を確認して、もう一度起動してください。"
              : "Could not prepare save data. Check the available storage on your device and restart the game.")
          .setCancelable(false)
          .setPositiveButton(ja ? "閉じる" : "Close", new DialogInterface.OnClickListener() {
            @Override
            public void onClick(DialogInterface dialog, int which) { finish(); }
          })
          .show();
      return;
    }
    hideSystemBars();
    if (Build.VERSION.SDK_INT >= 33) registerBack();
    web.loadUrl("https://" + HOST + "/index.html");
    checkWebView();
  }

  /** ゲームが動く WebView の版の下限（Chrome の版）。 */
  private static final int MIN_WEBVIEW = ${MIN_ANDROID_WEBVIEW};

  /**
   * 端末の Android System WebView が古ければ（ゲームが動かないことがある）、Google Play で更新するよう知らせる。
   * 版は WebView の User-Agent の Chrome/<版> で見る（API 24 から使える）。
   */
  private void checkWebView() {
    int version;
    try {
      Matcher m = Pattern.compile("Chrome/(\\\\d+)").matcher(WebSettings.getDefaultUserAgent(this));
      if (!m.find()) return;
      version = Integer.parseInt(m.group(1));
    } catch (Exception e) {
      return;
    }
    if (version >= MIN_WEBVIEW) return;
    // 更新するアプリ（Android 7〜9 は Chrome が WebView を兼ねることがある）
    String provider = "com.google.android.webview";
    if (Build.VERSION.SDK_INT >= 26) {
      android.content.pm.PackageInfo p = WebView.getCurrentWebViewPackage();
      if (p != null) provider = p.packageName;
    }
    final String store = provider;
    boolean ja = "ja".equals(Locale.getDefault().getLanguage());
    new AlertDialog.Builder(this)
        .setTitle(ja ? "WebView を更新してください" : "Update Android System WebView")
        .setMessage(ja
            ? "この端末の Android System WebView（" + version + "）が古いため、ゲームが正しく動かないことがあります。Google Play で更新してください（" + MIN_WEBVIEW + " 以降で動きます）。"
            : "This device's Android System WebView (" + version + ") is too old, so the game may not work correctly. Update it on Google Play (version " + MIN_WEBVIEW + " or later is needed).")
        .setPositiveButton(ja ? "更新する" : "Update", new DialogInterface.OnClickListener() {
          @Override
          public void onClick(DialogInterface dialog, int which) {
            try {
              startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + store)));
            } catch (android.content.ActivityNotFoundException e) {
              openExternal("https://play.google.com/store/apps/details?id=" + store);
            }
          }
        })
        .setNegativeButton(ja ? "閉じる" : "Close", null)
        .show();
  }

  /**
   * 描画のプロセスが落ちた（裏にいる間にメモリを空けるため止められたなど）。黒い画面のまま残さず、WebView を作り直して読み直し、
   * 裏へ回したときのオートセーブから続ける（?resume=1。packages/web の resumeLeft）。1 分のうちに 3 回落ちたら、読み直すのをやめて閉じる。
   */
  private void restartWeb() {
    long now = System.currentTimeMillis();
    for (int i = crashes.size() - 1; i >= 0; i--) if (now - crashes.get(i) > 60_000) crashes.remove(i);
    crashes.add(now);
    WebView old = web;
    root.removeView(old);
    old.destroy();
    if (crashes.size() >= 3) {
      finish();
      return;
    }
    web = createWeb();
    root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    web.loadUrl("https://" + HOST + "/index.html?resume=1");
  }

  /** ゲームの WebView（素材を assets から返し、アプリの口を置く）。 */
  private WebView createWeb() {
    final WebView web = new WebView(this);
    web.setBackgroundColor(0xff000000);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    // 端末の文字の大きさの設定でゲームの文字が大きくならないように（大きさはゲームの設定で変える）
    s.setTextZoom(100);
    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!HOST.equals(url.getHost())) return null;
        String path = url.getPath();
        if (path == null || path.equals("/")) path = "/index.html";
        String ext = path.contains(".") ? path.substring(path.lastIndexOf('.') + 1).toLowerCase() : "";
        String type = TYPES.containsKey(ext) ? TYPES.get(ext) : "application/octet-stream";
        try {
          String name = "web" + path;
          InputStream in = getAssets().open(name);
          // 範囲の指定（Range）に答える（長い BGM を展開せずに流し読みするため。音と動画の飛ばし読みも）
          String range = null;
          Map<String, String> asked = request.getRequestHeaders();
          if (asked != null) for (Map.Entry<String, String> h : asked.entrySet()) if ("range".equalsIgnoreCase(h.getKey())) range = h.getValue();
          if (range != null) {
            long size = assetLength(name, in);
            long[] span = AssetRanges.parse(range, size);
            if (span != null) {
              Map<String, String> headers = AssetRanges.headers(span, size);
              headers.put("Cache-Control", "no-cache");
              if (span.length == 0) {
                in.close();
                return new WebResourceResponse(type, null, 416, "Range Not Satisfiable", headers, new ByteArrayInputStream(new byte[0]));
              }
              return new WebResourceResponse(type, null, 206, "Partial Content", headers, AssetRanges.slice(in, span));
            }
          }
          WebResourceResponse r = new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") ? "utf-8" : null, in);
          Map<String, String> headers = new HashMap<>();
          headers.put("Cache-Control", "no-cache");
          headers.put("Accept-Ranges", "bytes");
          r.setResponseHeaders(headers);
          return r;
        } catch (IOException e) {
          return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
        }
      }

      /** ゲームの外へ移ろうとしたら（作品の HTML の <a>、window.open）、ゲームの中では開かず端末のブラウザに渡す。 */
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (HOST.equals(url.getHost()) || !request.isForMainFrame()) return false;
        openExternal(url.toString());
        return true;
      }

      @Override
      public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
        if (view == MainActivity.this.web) restartWeb();
        return true;
      }
    });
    // セーブ（アプリ内のファイル）、ファイルを渡す口、<a download>、インポートのファイルを選ぶ画面
    web.addJavascriptInterface(new SavesBridge(), "LiminaliaSaves");
    web.addJavascriptInterface(new FilesBridge(), "LiminaliaFiles");
    // アプリへの頼み（外のブラウザで開く・画面を消さない・振動・アプリを閉じる）
    web.addJavascriptInterface(new AppBridge(), "LiminaliaApp");
    web.setDownloadListener(new DownloadListener() {
      @Override
      public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
        download(url, contentDisposition, mimetype);
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (picking != null) picking.onReceiveValue(null);
        picking = callback;
        try {
          startActivityForResult(params.createIntent(), PICK_FILE);
        } catch (Exception e) {
          picking = null;
          return false;
        }
        return true;
      }
    });
${
    store
      ? `    // アプリ内課金（Google Play Billing）の口をゲームの画面に置く（window.LiminaliaStore）
    web.addJavascriptInterface(new StoreBridge(this, web), "LiminaliaStore");
`
      : ""
  }${
    achievements
      ? `    // 実績（Google Play Games Services v2）の口をゲームの画面に置く（window.LiminaliaAchievements）
    web.addJavascriptInterface(new AchievementsBridge(this), "LiminaliaAchievements");
`
      : ""
  }    return web;
  }

  /** 戻るを受ける（API 33 から。Android 16 では onBackPressed が呼ばれないため）。 */
  private void registerBack() {
    OnBackInvokedCallback callback = new OnBackInvokedCallback() {
      @Override
      public void onBackInvoked() {
        back();
      }
    };
    backCallback = callback;
    getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
  }

  /** 全画面（ステータスバーとナビゲーションバーを隠し、端からなぞったときだけ一時的に出す）。 */
  private void hideSystemBars() {
    if (Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController c = getWindow().getInsetsController();
      if (c != null) {
        c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
      }
    } else {
      getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus) hideSystemBars();
  }

  /** 戻るボタン（API 32 まで。33 からは registerBack の口）。 */
  @Override
  public void onBackPressed() {
    back();
  }

  /**
   * 戻るはゲームに渡す（window.__liminalia.back()。入力の枠を取り消す・開いている画面を閉じる・メニュー・タイトルでは終わるかを尋ねる）。
   * ゲームが扱わなければ（読み込みの途中など）、ホームへ戻るのと同じく裏へ回る。
   */
  private void back() {
    web.evaluateJavascript("(function () { try { var g = window.__liminalia; return !!(g && g.back && g.back()); } catch (e) { return false; } })()", new ValueCallback<String>() {
      @Override
      public void onReceiveValue(String handled) {
        if (!"true".equals(handled)) moveTaskToBack(true);
      }
    });
  }

  /** 裏へ回ったらオートセーブして音を止め、戻ったら鳴らす。書き終わったら LiminaliaSaves.left() で知らせてもらう。 */
  @Override
  protected void onPause() {
    leaving = new CountDownLatch(1);
    web.evaluateJavascript("try { window.__liminalia && window.__liminalia.leave && window.__liminalia.leave(); window.__liminalia && window.__liminalia.host.audio.context.suspend() } finally { window.LiminaliaSaves && window.LiminaliaSaves.left() }", null);
    web.onPause();
    super.onPause();
  }

  /** 裏へ回ったあと、オートセーブを書き終わるまで待つ（ページの JS は別のスレッドで動き、ファイルへ同期で書き込む）。 */
  @Override
  protected void onStop() {
    CountDownLatch l = leaving;
    if (l != null) {
      try {
        l.await(1500, TimeUnit.MILLISECONDS);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    }
    super.onStop();
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request != PICK_FILE || picking == null) return;
    picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
    picking = null;
  }

  /** <a download> の data: はそのまま、blob: はページで読んで LiminaliaFiles へ渡してもらう。 */
  /** 素材の大きさ（バイト）。縮めずに入れたもの（音・画像・動画）は openFd で、縮めたものは開いた流れの残りで知る。 */
  private long assetLength(String name, InputStream in) {
    try {
      android.content.res.AssetFileDescriptor fd = getAssets().openFd(name);
      long n = fd.getLength();
      fd.close();
      if (n >= 0) return n;
    } catch (IOException e) {
      // 縮めて入れたもの
    }
    try {
      return in.available();
    } catch (IOException e) {
      return -1;
    }
  }

  private void download(String url, String contentDisposition, String mimetype) {
    String name = URLUtil.guessFileName(url, contentDisposition, mimetype);
    if (url.startsWith("data:")) {
      int comma = url.indexOf(',');
      if (comma < 0) return;
      String head = url.substring(5, comma);
      String type = head.contains(";") ? head.substring(0, head.indexOf(';')) : head;
      byte[] bytes = head.endsWith(";base64") ? Base64.decode(url.substring(comma + 1), Base64.DEFAULT) : Uri.decode(url.substring(comma + 1)).getBytes();
      share(name, type.isEmpty() ? mimetype : type, bytes);
    } else if (url.startsWith("blob:")) {
      String js = "fetch(" + JSONObject.quote(url) + ").then(function (r) { return r.blob(); }).then(function (b) { var f = new FileReader(); f.onload = function () { var d = String(f.result); window.LiminaliaFiles.save(" + JSONObject.quote(name) + ", b.type || " + JSONObject.quote(mimetype == null ? "" : mimetype) + ", d.slice(d.indexOf(',') + 1)); }; f.readAsDataURL(b); })";
      web.evaluateJavascript(js, null);
    }
  }

  /** 中身をキャッシュの share/ に置き、共有のシートを開く。 */
  private boolean share(String name, String mime, byte[] bytes) {
    String safe = name.replaceAll("[\\\\/:*?\\"<>|]", "_");
    if (safe.isEmpty()) safe = "file";
    File dir = new File(getCacheDir(), "share");
    if (!dir.isDirectory() && !dir.mkdirs()) return false;
    File file = new File(dir, safe);
    try (FileOutputStream out = new FileOutputStream(file)) {
      out.write(bytes);
    } catch (IOException e) {
      return false;
    }
    Uri uri = Uri.parse("content://" + getPackageName() + ".files/" + Uri.encode(safe));
    final Intent send = new Intent(Intent.ACTION_SEND);
    send.setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
    send.putExtra(Intent.EXTRA_STREAM, uri);
    send.putExtra(Intent.EXTRA_TITLE, safe);
    send.setClipData(ClipData.newRawUri(safe, uri));
    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    runOnUiThread(new Runnable() {
      @Override
      public void run() {
        startActivity(Intent.createChooser(send, null));
      }
    });
    return true;
  }

  /** 端末のブラウザ（ほかのアプリ）で開く。http・https・mailto だけ（ほかは開かない）。 */
  private void openExternal(String url) {
    Uri uri = Uri.parse(url);
    String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
    if (!scheme.equals("http") && !scheme.equals("https") && !scheme.equals("mailto")) return;
    final Intent view = new Intent(Intent.ACTION_VIEW, uri);
    runOnUiThread(new Runnable() {
      @Override
      public void run() {
        try {
          startActivity(view);
        } catch (android.content.ActivityNotFoundException e) {
          // 開けるアプリが無い
        }
      }
    });
  }

  /** ゲームの画面からの頼み（window.LiminaliaApp。packages/web の native.ts）。 */
  private class AppBridge {
    /** 外のブラウザで開く（@open-url）。 */
    @JavascriptInterface
    public void openUrl(String url) {
      openExternal(url);
    }

    /** 画面を消さない・戻す（オート中と動画の再生中）。 */
    @JavascriptInterface
    public void keepAwake(final boolean on) {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
          else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
      });
    }

    /** 振動（@vibrate）。振動と休みのミリ秒の並び（JSON の配列）。空なら止める。 */
    @JavascriptInterface
    public void vibrate(String pattern) {
      Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
      if (v == null || !v.hasVibrator()) return;
      long[] wave;
      try {
        JSONArray a = new JSONArray(pattern);
        // Android の並びは休みから始まる
        wave = new long[a.length() + 1];
        for (int i = 0; i < a.length(); i++) wave[i + 1] = Math.max(0, a.getLong(i));
      } catch (Exception e) {
        return;
      }
      if (wave.length <= 1) {
        v.cancel();
        return;
      }
      if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(wave, -1));
      else v.vibrate(wave, -1);
    }

    /** アプリを閉じる（@quit・タイトルとメニューの「終了」。オートセーブはページが書いてから呼ぶ）。 */
    @JavascriptInterface
    public void quit() {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          finishAndRemoveTask();
        }
      });
    }
  }

  /** ページから中身を受け取る口（window.LiminaliaFiles.save(名前, MIME, base64)。packages/web の system/download.ts）。 */
  private class FilesBridge {
    @JavascriptInterface
    public boolean save(String name, String mime, String base64) {
      try {
        return share(name, mime, Base64.decode(base64, Base64.DEFAULT));
      } catch (IllegalArgumentException e) {
        return false;
      }
    }
  }

  /**
   * セーブの置き場所（window.LiminaliaSaves。packages/web の system/storage.ts が localStorage の代わりに使う）。
   * アプリのファイルの saves/ に鍵ごとのファイルで書き切る（SaveFiles。呼ばれるのはページの JS のスレッドで、画面のスレッドを止めない）。
   * 書けなければ set が false を返し、ページは「セーブできませんでした」と知らせる。
   */
  private class SavesBridge {
    @JavascriptInterface
    public String load() {
      return saves.load();
    }

    @JavascriptInterface
    public boolean set(String key, String value) {
      return saves.set(key, value);
    }

    @JavascriptInterface
    public boolean remove(String key) {
      return saves.remove(key);
    }

    @JavascriptInterface
    public boolean replace(String expectedJson, String changesJson) {
      if (expectedJson == null || changesJson == null) return false;
      try {
        return saves.replace(entries(expectedJson), entries(changesJson));
      } catch (org.json.JSONException e) {
        return false;
      }
    }

    private Map<String, String> entries(String json) throws org.json.JSONException {
      JSONObject object = new JSONObject(json);
      Map<String, String> result = new HashMap<>();
      for (java.util.Iterator<String> it = object.keys(); it.hasNext();) {
        String k = it.next();
        Object v = object.get(k);
        if (v != JSONObject.NULL && !(v instanceof String)) throw new org.json.JSONException("Invalid save entry");
        result.put(k, v == JSONObject.NULL ? null : (String) v);
      }
      return result;
    }

    /** 裏へ回ったときのオートセーブを書き終えた。 */
    @JavascriptInterface
    public void left() {
      CountDownLatch l = leaving;
      if (l != null) l.countDown();
    }
  }

  @Override
  protected void onResume() {
    super.onResume();
    web.onResume();
    web.evaluateJavascript("window.__liminalia && window.__liminalia.host.audio.context.resume()", null);
  }
}
`;
}

/**
 * アセット配信時の HTTP Range リクエストを処理する Java クラスを生成する（単体テストを JDK のみで実行できるよう android.jar 非依存の標準 Java で実装）。
 * 単一レンジ指定（`bytes=a-b`, `bytes=a-`, `bytes=-n`）のみをサポートし、マルチレンジや不正な指定は全体返却へフォールバックする（parse が null を返す）。
 */
export function assetRangesJava(pkg: string): string {
  return `package ${pkg};

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 素材の範囲の指定（Range）に答える。 */
public final class AssetRanges {
  private static final Pattern RANGE = Pattern.compile("^bytes=(\\\\d*)-(\\\\d*)$");

  private AssetRanges() {}

  /**
   * 返す範囲 { 頭, 終わり }（終わりも含む）。答えない指定（読めない・いくつも並べた・大きさが分からない）は null、
   * 範囲が素材の外なら長さ 0 の配列（416 で答える）。
   */
  public static long[] parse(String header, long size) {
    if (header == null || size < 0) return null;
    Matcher m = RANGE.matcher(header.trim());
    if (!m.matches()) return null;
    String a = m.group(1);
    String b = m.group(2);
    if (a.isEmpty() && b.isEmpty()) return null;
    long start;
    long end;
    try {
      if (a.isEmpty()) {
        long n = Long.parseLong(b);
        if (n <= 0) return new long[0];
        start = Math.max(0, size - n);
        end = size - 1;
      } else {
        start = Long.parseLong(a);
        end = b.isEmpty() ? size - 1 : Math.min(Long.parseLong(b), size - 1);
      }
    } catch (NumberFormatException e) {
      return null;
    }
    if (start >= size || start > end) return new long[0];
    return new long[] { start, end };
  }

  /** 答えの見出し（206 なら Content-Range・Content-Length、416 なら Content-Range の * の形）。 */
  public static Map<String, String> headers(long[] span, long size) {
    Map<String, String> h = new HashMap<>();
    h.put("Accept-Ranges", "bytes");
    if (span.length == 0) {
      h.put("Content-Range", "bytes */" + size);
    } else {
      h.put("Content-Range", "bytes " + span[0] + "-" + span[1] + "/" + size);
      h.put("Content-Length", String.valueOf(span[1] - span[0] + 1));
    }
    return h;
  }

  /** 流れの、範囲の分だけ（頭を読み飛ばし、終わりで止める）。 */
  public static InputStream slice(InputStream in, long[] span) throws IOException {
    long skip = span[0];
    while (skip > 0) {
      long n = in.skip(skip);
      if (n <= 0) {
        if (in.read() < 0) break;
        n = 1;
      }
      skip -= n;
    }
    return new Limited(in, span[1] - span[0] + 1);
  }

  /** 決まった長さで終わる流れ。 */
  private static final class Limited extends FilterInputStream {
    private long left;

    Limited(InputStream in, long length) {
      super(in);
      left = length;
    }

    @Override
    public int read() throws IOException {
      if (left <= 0) return -1;
      int c = super.read();
      if (c >= 0) left--;
      return c;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
      if (left <= 0) return -1;
      int n = super.read(b, off, (int) Math.min(len, left));
      if (n > 0) left -= n;
      return n;
    }

    @Override
    public long skip(long n) throws IOException {
      long done = super.skip(Math.min(n, left));
      left -= done;
      return done;
    }

    @Override
    public int available() throws IOException {
      return (int) Math.min(super.available(), left);
    }

    @Override
    public boolean markSupported() {
      return false;
    }
  }
}
`;
}

/**
 * セーブデータをキーごとに個別ファイルとして永続化する Java クラス（Android 版 `LiminaliaSaves` バックエンド）を生成する（android.jar 非依存）。
 * - 書き込み時は `saves-tmp/` に一時ファイルを作成してディスク同期（fsync）したのち、`saves/` へアトミックにリネームする（クラッシュ時も直前のデータを保持）
 * - ファイル名はキー文字列を URL エンコードしたものを使用する（`:` 等の記号も安全に扱える）
 * - 旧バージョンからの移行は未移行の鍵だけを取り込み、全件書き終えてから完了印を作る
 * - 一括復元は新しい世代を準備してから切り替える。途中で停止したときは旧世代を先に戻す
 */
export function saveFilesJava(pkg: string): string {
  return `package ${pkg};

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UnsupportedEncodingException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.util.HashMap;
import java.util.Map;

/** セーブを鍵ごとに一つのファイルで置く（Liminalia の書き出しが作る）。 */
public final class SaveFiles {
  // 「!」は鍵のファイル名では必ず %21 になる。管理用ファイルと鍵を混ぜない。
  private static final String MIGRATED = "!preferences-v1";
  private final File dir;
  private final File tmp;
  private final File previous;
  interface Rename { boolean move(File from, File to); }
  private final Rename rename;

  public SaveFiles(File root) {
    this(root, new Rename() {
      @Override public boolean move(File from, File to) { return from.renameTo(to); }
    });
  }

  SaveFiles(File root, Rename rename) {
    dir = new File(root, "saves");
    tmp = new File(root, "saves-tmp");
    previous = new File(tmp, "!previous");
    this.rename = rename;
  }

  /** 世代の切り替え中に停止した場合、空の保存先を作る前に旧世代を戻す。 */
  private boolean recover() {
    if (dir.exists()) return dir.isDirectory();
    return !previous.exists() || (previous.isDirectory() && rename.move(previous, dir));
  }

  public synchronized boolean migrated() {
    return recover() && new File(dir, MIGRATED).isFile();
  }

  /** 移行が中断しても、先に書けた鍵やファイル版で既に更新された鍵は上書きしない。 */
  public synchronized boolean migrate(Map<String, ?> entries) {
    if (migrated()) return true;
    if (!recover() || (!dir.isDirectory() && !dir.mkdirs())) return false;
    for (Map.Entry<String, ?> e : entries.entrySet()) {
      if (!(e.getValue() instanceof String)) continue;
      String k = e.getKey();
      if (!valid(k) || (!new File(dir, name(k)).isFile() && !set(k, (String) e.getValue()))) return false;
    }
    try {
      return new File(dir, MIGRATED).createNewFile();
    } catch (IOException e) {
      return false;
    }
  }

  /** 全部（鍵 → 値の JSON）。 */
  public synchronized String load() {
    StringBuilder out = new StringBuilder("{");
    File[] files = (recover() ? dir : previous).listFiles();
    if (files != null) {
      for (File f : files) {
        if (!f.isFile() || f.getName().equals(MIGRATED)) continue;
        String value;
        try {
          value = read(f);
        } catch (IOException e) {
          continue;
        }
        if (out.length() > 1) out.append(',');
        quote(out, key(f.getName()));
        out.append(':');
        quote(out, value);
      }
    }
    return out.append('}').toString();
  }

  /** 書く（書き切れたか）。 */
  public synchronized boolean set(String key, String value) {
    if (!valid(key) || value == null || !recover()) return false;
    if (!dir.isDirectory() && !dir.mkdirs()) return false;
    if (!tmp.isDirectory() && !tmp.mkdirs()) return false;
    File target = new File(dir, name(key));
    File part = new File(tmp, "!part");
    // 置き換えられない場合も原本を削除して再試行しない。
    if (write(part, value) && rename.move(part, target)) return true;
    part.delete();
    return false;
  }

  public synchronized boolean remove(String key) {
    if (!valid(key) || !recover()) return false;
    File f = new File(dir, name(key));
    return !f.exists() || f.delete();
  }

  /** null は未作成（期待値）または削除（変更）。対象外の作品や移行完了印も次の世代へ引き継ぐ。 */
  public synchronized boolean replace(Map<String, String> expected, Map<String, String> changes) {
    if (!recover() || !expected.keySet().containsAll(changes.keySet())) return false;
    Map<String, String> byName = new HashMap<>();
    for (String k : expected.keySet()) if (!valid(k)) return false;
    // 1 件の比較付き保存なら、他のスロットを複製せず同じロックのまま置き換えられる。
    if (changes.size() <= 1) {
      if (!matches(expected)) return false;
      if (changes.isEmpty()) return true;
      Map.Entry<String, String> e = changes.entrySet().iterator().next();
      return e.getValue() == null ? remove(e.getKey()) : set(e.getKey(), e.getValue());
    }
    for (Map.Entry<String, String> e : changes.entrySet()) byName.put(name(e.getKey()), e.getValue());
    File[] files = dir.listFiles();
    if (files == null) return false;
    File staging = new File(tmp, "!staging");
    clear(staging);
    clear(previous); // 現行世代があるときだけ、前回の切り替え後に残った旧世代を片付ける。
    if (previous.exists() || !staging.mkdirs()) return false;
    try {
      for (File f : files) {
        if (!f.isFile()) return false;
        if (!byName.containsKey(f.getName())) copy(f, new File(staging, f.getName()));
      }
      for (Map.Entry<String, String> e : byName.entrySet()) {
        if (e.getValue() != null && !write(new File(staging, e.getKey()), e.getValue())) return false;
      }
      // 切り替えの直前に、読んだときと内容が同じかを検査する。
      if (!matches(expected) || !rename.move(dir, previous)) return false;
      if (!rename.move(staging, dir)) {
        recover(); // 戻せなければ previous を残して、次の起動・操作の前に再試行する。
        return false;
      }
      clear(previous);
      return true;
    } catch (IOException e) {
      return false;
    } finally {
      clear(staging);
    }
  }

  private boolean matches(Map<String, String> expected) {
    try {
      for (Map.Entry<String, String> e : expected.entrySet()) {
        File f = new File(dir, name(e.getKey()));
        if (e.getValue() == null ? f.exists() : !e.getValue().equals(read(f))) return false;
      }
      return true;
    } catch (IOException e) {
      return false;
    }
  }

  private static boolean valid(String k) {
    return k != null && !k.isEmpty() && !k.equals(".") && !k.equals("..");
  }

  private static void copy(File src, File dest) throws IOException {
    try (InputStream in = new FileInputStream(src); FileOutputStream out = new FileOutputStream(dest)) {
      byte[] buf = new byte[65536];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      out.getFD().sync();
    }
  }

  private static boolean write(File f, String value) {
    try (FileOutputStream out = new FileOutputStream(f)) {
      out.write(value.getBytes("UTF-8"));
      out.getFD().sync();
      return true;
    } catch (IOException e) {
      f.delete();
      return false;
    }
  }

  private static String read(File f) throws IOException {
    try (InputStream in = new FileInputStream(f)) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buf = new byte[65536];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      return new String(out.toByteArray(), "UTF-8");
    }
  }

  private static void clear(File f) {
    File[] children = f.listFiles();
    if (children != null) for (File c : children) clear(c);
    f.delete();
  }

  /** 鍵 → ファイルの名前（URL の形に符号化する）。 */
  static String name(String key) {
    try {
      return URLEncoder.encode(key, "UTF-8").replace("*", "%2A");
    } catch (UnsupportedEncodingException e) {
      throw new IllegalStateException(e);
    }
  }

  static String key(String name) {
    try {
      return URLDecoder.decode(name, "UTF-8");
    } catch (UnsupportedEncodingException e) {
      throw new IllegalStateException(e);
    }
  }

  /** JSON の文字列にする。 */
  private static void quote(StringBuilder out, String s) {
    out.append('"');
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"' || c == '\\\\') out.append('\\\\').append(c);
      else if (c < 0x20 || c == 0x2028 || c == 0x2029) out.append(String.format("\\\\u%04x", (int) c));
      else out.append(c);
    }
    out.append('"');
  }
}
`;
}

/**
 * OS の共有シート経由で他アプリにファイルを公開する読み取り専用 ContentProvider（キャッシュ内の `share/` 限定）。
 * AndroidX の FileProvider に依存せず android.jar のみでビルドできるよう自前で実装する。
 */
export function sharedFilesJava(pkg: string): string {
  return `package ${pkg};

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileNotFoundException;

/** スクリーンショットとセーブデータを、共有のシートからほかのアプリへ渡す（Liminalia の書き出しが作る）。 */
public class SharedFiles extends ContentProvider {
  @Override
  public boolean onCreate() {
    return true;
  }

  /** キャッシュの share/ の中のファイル（外へは出さない）。 */
  private File fileOf(Uri uri) throws FileNotFoundException {
    String name = uri.getLastPathSegment();
    if (name == null || name.contains("/") || name.equals("..")) throw new FileNotFoundException();
    File file = new File(new File(getContext().getCacheDir(), "share"), name);
    if (!file.isFile()) throw new FileNotFoundException();
    return file;
  }

  @Override
  public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    return ParcelFileDescriptor.open(fileOf(uri), ParcelFileDescriptor.MODE_READ_ONLY);
  }

  @Override
  public String getType(Uri uri) {
    String name = uri.getLastPathSegment();
    String ext = name == null || !name.contains(".") ? "" : name.substring(name.lastIndexOf('.') + 1).toLowerCase();
    String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
    return type != null ? type : "application/octet-stream";
  }

  @Override
  public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
    File file;
    try {
      file = fileOf(uri);
    } catch (FileNotFoundException e) {
      return null;
    }
    MatrixCursor c = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
    c.addRow(new Object[] { file.getName(), file.length() });
    return c;
  }

  @Override
  public Uri insert(Uri uri, ContentValues values) {
    return null;
  }

  @Override
  public int delete(Uri uri, String selection, String[] args) {
    return 0;
  }

  @Override
  public int update(Uri uri, ContentValues values, String selection, String[] args) {
    return 0;
  }
}
`;
}

/**
 * Google Play Billing 連携用の Java ブリッジコードを生成する（Play Billing Library 7 / 8 両対応）。
 * WebView 側の `LiminaliaStore.call` から `{"id", "method", "product"}` を受け取り、`window.__liminaliaStoreReply(id, result)` で結果を返す。
 * 購入済みアイテムには承認（acknowledge）を実行し（未承認だと 3 日後に自動返金される）、購入の復元は Google アカウントに紐づく所有済みアイテムの再照会として処理する。
 */
export function storeBridgeJava(pkg: string): string {
  return `package ${pkg};

import android.app.Activity;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.AcknowledgePurchaseResponseListener;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.ProductDetailsResponseListener;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesResponseListener;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** アプリ内課金（Google Play Billing）。Liminalia の書き出し（lim build android）が作る。 */
public class StoreBridge implements PurchasesUpdatedListener {
  private final Activity activity;
  private final WebView web;
  private final BillingClient client;
  /** 買っている頼みの id（買い終えたら onPurchasesUpdated で答える）。 */
  private int buying = -1;

  StoreBridge(Activity activity, WebView web) {
    this.activity = activity;
    this.web = web;
    client = BillingClient.newBuilder(activity).setListener(this).enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()).build();
  }

  @JavascriptInterface
  public void call(String json) {
    final int id;
    final String method;
    final String product;
    try {
      JSONObject o = new JSONObject(json);
      id = o.getInt("id");
      method = o.optString("method");
      product = o.optString("product");
    } catch (Exception e) {
      return;
    }
    final boolean buy = "buy".equals(method);
    connect(id, buy, new Runnable() {
      @Override
      public void run() {
        if (buy) buy(id, product);
        else owned(id);
      }
    });
  }

  /** つないでから行う。つながらなければ失敗を答える（持っているものは null。ゲームの画面は前に確かめたものを使う）。 */
  private void connect(final int id, final boolean buy, final Runnable then) {
    if (client.isReady()) {
      then.run();
      return;
    }
    client.startConnection(new BillingClientStateListener() {
      @Override
      public void onBillingSetupFinished(BillingResult result) {
        if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) then.run();
        else reply(id, buy ? "failed" : null);
      }

      @Override
      public void onBillingServiceDisconnected() {}
    });
  }

  private void owned(final int id) {
    client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(), new PurchasesResponseListener() {
      @Override
      public void onQueryPurchasesResponse(BillingResult result, List<Purchase> purchases) {
        if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
          reply(id, null);
          return;
        }
        JSONArray out = new JSONArray();
        for (Purchase p : purchases) {
          if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
          acknowledge(p);
          for (String product : p.getProducts()) out.put(product);
        }
        reply(id, out);
      }
    });
  }

  private void buy(final int id, String product) {
    QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
        .setProductList(Collections.singletonList(QueryProductDetailsParams.Product.newBuilder().setProductId(product).setProductType(BillingClient.ProductType.INAPP).build()))
        .build();
    // 答えの受け手は Proxy で作る（Play Billing Library 7 は商品の一覧、8 は一覧を持つもの（getProductDetailsList）を渡すため、
    // どちらの形でもコンパイルでき、動くように）
    Object listener = Proxy.newProxyInstance(StoreBridge.class.getClassLoader(), new Class<?>[] { ProductDetailsResponseListener.class }, new InvocationHandler() {
      @Override
      public Object invoke(Object self, Method method, Object[] args) {
        if (!"onProductDetailsResponse".equals(method.getName()) || args == null || args.length < 2) return null;
        onDetails(id, (BillingResult) args[0], args[1]);
        return null;
      }
    });
    client.queryProductDetailsAsync(params, (ProductDetailsResponseListener) listener);
  }

  private void onDetails(final int id, BillingResult result, Object details) {
    List<?> list;
    try {
      list = details instanceof List ? (List<?>) details : details == null ? null : (List<?>) details.getClass().getMethod("getProductDetailsList").invoke(details);
    } catch (Exception e) {
      list = null;
    }
    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK || list == null || list.isEmpty()) {
      reply(id, "failed");
      return;
    }
    final BillingFlowParams flow = BillingFlowParams.newBuilder()
        .setProductDetailsParamsList(Collections.singletonList(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails((ProductDetails) list.get(0)).build()))
        .build();
    activity.runOnUiThread(new Runnable() {
      @Override
      public void run() {
        buying = id;
        BillingResult launched = client.launchBillingFlow(activity, flow);
        int code = launched.getResponseCode();
        if (code != BillingClient.BillingResponseCode.OK) {
          buying = -1;
          reply(id, code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED ? "purchased" : "failed");
        }
      }
    });
  }

  @Override
  public void onPurchasesUpdated(BillingResult result, List<Purchase> purchases) {
    int id = buying;
    buying = -1;
    int code = result.getResponseCode();
    String answer = "failed";
    if (code == BillingClient.BillingResponseCode.OK && purchases != null) {
      for (Purchase p : purchases) {
        if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
          acknowledge(p);
          answer = "purchased";
        } else if (p.getPurchaseState() == Purchase.PurchaseState.PENDING && !"purchased".equals(answer)) answer = "pending";
      }
    } else if (code == BillingClient.BillingResponseCode.USER_CANCELED) answer = "cancelled";
    else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) answer = "purchased";
    // 承認待ちだった購入が済んだときなど、頼まれていないときは確認だけする
    if (id >= 0) reply(id, answer);
  }

  private void acknowledge(Purchase p) {
    if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED || p.isAcknowledged()) return;
    client.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(p.getPurchaseToken()).build(), new AcknowledgePurchaseResponseListener() {
      @Override
      public void onAcknowledgePurchaseResponse(BillingResult r) {}
    });
  }

  private void reply(final int id, Object result) {
    final String json = result == null ? "null" : result instanceof String ? JSONObject.quote((String) result) : result.toString();
    web.post(new Runnable() {
      @Override
      public void run() {
        web.evaluateJavascript("window.__liminaliaStoreReply(" + id + "," + json + ")", null);
      }
    });
  }
}
`;
}

/**
 * アイコン画像を PNG ファイルとして用意する。実体が PNG ならそのまま返し、別形式（拡張子が .png でも中身が ICO 等）の場合は
 * macOS なら `sips` で作業ディレクトリ（work）に PNG へ変換して返す。変換できない場合は null を返す（アイコンなしでビルド）。
 */
export function pngIcon(path: string | null, work: string): string | null {
  if (!path || !existsSync(path)) return null;
  const head = readFileSync(path).subarray(0, 8);
  if (head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return path;
  if (process.platform !== "darwin") {
    console.warn(`  アイコン ${path} は PNG ではないため、スマホ版はアイコンなしで書き出します`);
    return null;
  }
  const out = join(work, "icon.png");
  mkdirSync(work, { recursive: true });
  try {
    execFileSync("sips", ["-s", "format", "png", path, "--out", out], { stdio: "ignore" });
    return out;
  } catch {
    console.warn(`  アイコン ${path} を PNG に変換できないため、スマホ版はアイコンなしで書き出します`);
    return null;
  }
}
