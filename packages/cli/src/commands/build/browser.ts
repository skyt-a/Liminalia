import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { childPath, containedPath } from "@liminalia/project/contained-path";
import type { Plugin } from "vite";
import { findChromium } from "../../chromium.ts";
import { encryptFolder, encryptionKey, encryptProjectFiles, injectServiceWorkerLoader, injectServiceWorkerRegister, precacheAtInstall, SERVICE_WORKER, serviceWorkerSource, type OfflineCache } from "../../encrypt.ts";
import { BEGIN_SOURCE } from "../../playtest-drive.ts";
import { serveFolder } from "../../serve-folder.ts";
import { WEB_ROOT } from "../../web.ts";
import { zipContents } from "../../zip.ts";
import { folderFiles, writeAssetLists } from "./assets.ts";
import { fail, sizeOf, step, walk, type BuildSession } from "./shared.ts";

/** 開発サーバー専用の HTML ページ一覧（packages/web 直下）。製品ビルドの出力に含まれていた場合はエラーで中断する。 */
export const DEV_PAGES = ["caster.html", "studio.html", "play-data.html", "model-thumbnail.html"];

/** ビルド済みバンドル内の .map ファイルをディレクトリ構造を保ったまま別ディレクトリへ移動する（配布物から分離する build.sourcemap: "separate" 用）。移動した件数を返す。 */
export function moveSourceMaps(webDir: string, to: string): number {
  let n = 0;
  const scan = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) scan(path);
      else if (e.name.endsWith(".map")) {
        const dest = join(to, relative(webDir, path));
        mkdirSync(dirname(dest), { recursive: true });
        renameSync(path, dest);
        n++;
      }
    }
  };
  scan(webDir);
  return n;
}

/**
 * ブラウザ版ビルドの出力ディレクトリ名（<出力先>/browser/ 直下の名前）を返す。
 * エディション指定（--variant）時は "-<名前>"、テスト用ビルド（--feedback）時は "-test" を付与し、通常の本番ビルド（<id>）と分離する。
 */
export function browserBuildName(id: string, variant: string | undefined, feedback: boolean): string {
  return `${id}${variant ? `-${variant}` : ""}${feedback ? "-test" : ""}`;
}

/** ブラウザ版ビルドの出力ディレクトリパス（<出力先>/browser 直下）を返す。パストラバーサル等で直下に収まらない場合は null を返す（既存ディレクトリを削除して再生成する際の安全策）。 */
export function browserBuildDir(out: string, id: string, variant: string | undefined, feedback: boolean): string | null {
  return childPath(join(out, "browser"), browserBuildName(id, variant, feedback));
}

/** 製品ビルドへの混入を禁止する開発専用パッケージのディレクトリマップ（パッケージ名 → 実ディレクトリパス）。 */
export function devToolDirs(): Record<string, string> {
  const pkg = (name: string) => {
    // エントリポイントの実パスから package.json のあるパッケージルートまで遡る（ks-import 等は exports に "./package.json" を公開していないため）
    let dir = dirname(realpathSync(createRequire(import.meta.url).resolve(name)));
    while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
    return dir;
  };
  return {
    "TyranoScript のインポート（@liminalia/ks-import）": pkg("@liminalia/ks-import"),
    "立ち絵の位置調整画面（packages/web/src/caster）": realpathSync(join(WEB_ROOT, "src/caster")),
    "Studio（@liminalia/studio）": pkg("@liminalia/studio/package.json"),
  };
}

/**
 * エンジンバンドル内に開発専用パッケージのモジュールが混入していた場合にビルドを中断する Rollup / Vite プラグイン。
 * 混入元のインポート経路もあわせて出力する（典型例はプラグインの "./commands" エントリからインポート用モジュールを参照しているケースで、"./import" エントリへ分離する必要がある）。
 */
export function devToolsGuard(): Plugin {
  const dirs = Object.entries(devToolDirs());
  return {
    name: "liminalia-dev-tools-guard",
    apply: "build",
    generateBundle(_options, bundle) {
      const toolOf = (id: string) => dirs.find(([, dir]) => id.startsWith(dir + sep))?.[0];
      const included = Object.values(bundle).flatMap((chunk) => (chunk.type === "chunk" ? Object.keys(chunk.modules).filter((id) => toolOf(id)) : []));
      if (included.length === 0) return;
      // 開発専用パッケージの外部から参照しているインポート元を特定する（パッケージ内部同士の import や空エントリの re-export は遡って外部の参照元を辿る）
      const hits = new Set<string>();
      for (const id of this.getModuleIds()) {
        const tool = toolOf(id);
        if (!tool) continue;
        for (const importer of this.getModuleInfo(id)?.importers ?? []) if (!toolOf(importer)) hits.add(`- ${tool}: ${importer} が ${id} を読んでいます`);
      }
      if (hits.size === 0) for (const id of included) hits.add(`- ${toolOf(id)}: ${id}`);
      fail(`書き出すエンジンに開発用ツールのコードが含まれています\n${[...hits].join("\n")}`);
    },
  };
}

/**
 * ブラウザ版ビルドの出力ディレクトリをローカル静的サーバーで配信し、起動演出からタイトル画面（タイトルなし構成なら本編）への遷移、
 * さらに「はじめから」で最初のページ（または選択肢・終了）まで進行できることをヘッドレスブラウザで検証する。
 * エントリシナリオが欠落しているビルドはタイトル画面まで表示できても「はじめから」の遷移時に失敗するため、そこまで確認する。
 */
async function verifyBrowser(dir: string, shot: string, wait = 2500): Promise<void> {
  // スモークテスト実行時のみ動的 import する（デスクトップ版 Studio 内蔵のビルド処理では verify を行わず playwright-core を同梱しないため）
  const { chromium } = await import("playwright-core");
  let browser: import("playwright-core").Browser | undefined;
  const { server, url } = await serveFolder(dir);
  try {
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
    });
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    await page.goto(url);
    await page.waitForFunction(() => !!window.__liminalia, null, { timeout: 30_000 });
    await page.evaluate(() => void window.__liminalia!.system.boot());
    await page.waitForFunction(() => ["title", "game"].includes(window.__liminalia!.screen().mode), null, { timeout: 90_000 });
    // ゲーム側がキャプチャ待機フック（host.holdShot）を保持している場合は解除まで待ち、さらに build.verifyWait ミリ秒待機してからスクリーンショットを撮る
    await page.waitForFunction(() => window.__liminalia!.shotReady?.() !== false, null, { timeout: 60_000 }).catch(() => undefined);
    await page.waitForTimeout(wait);
    await page.screenshot({ path: shot });
    if (errors.length > 0) fail(`ブラウザ版でエラーが出ました\n${errors.join("\n")}`);
    console.log(`  確認: タイトル画面まで進みました（${shot}）`);
    // 「はじめから」を実行し、最初のテキストページ・選択肢・ゲーム終了のいずれかに到達するまで待機する（ユーザー入力待ち画面は自動検証用の進行処理で通過する）
    const begun = (await page.evaluate(BEGIN_SOURCE)) === true;
    // エラーが発生したら即座に待機を打ち切る（エントリシナリオ欠落時は 404 エラーになる）。ビルド成果物の CSP で文字列評価（unsafe-eval）が禁止されているため関数渡しで評価する
    const firstPage = () => {
      const l = window.__liminalia!;
      return l.ended || l.pages() >= 1 || l.system.status?.choosing === true;
    };
    const deadline = Date.now() + 60_000;
    let reached = false;
    while (begun && !reached && errors.length === 0 && Date.now() < deadline) {
      reached = await page.evaluate(firstPage);
      if (!reached) await page.waitForTimeout(200);
    }
    // ネットワーク読み込み失敗などのイベントはページ外への通知がわずかに遅れる場合があるため少し待機して取りこぼしを防ぐ
    if (!reached) await page.waitForTimeout(500);
    if (errors.length > 0) fail(`ブラウザ版の「はじめから」でエラーが出ました\n${errors.join("\n")}`);
    if (reached) console.log("  確認: 「はじめから」の最初のページまで進みました");
    else console.log("  警告: 「はじめから」の最初のページまで進めませんでした（60 秒待っても本文も選択肢も表示されませんでした。通しプレイで確認してください）");
  } finally {
    server.close();
    await browser?.close();
  }
}

interface BrowserTargetOptions {
  browserEncrypt: boolean;
  browserOffline: boolean | "all";
  browserZip: boolean;
}

/** オフラインプレイ用のキャッシュ構成を作成する（エンジン・シナリオ・データ。"all" 指定時はランタイムが付与するコンテンツハッシュ ?v= 付きのアセット URL も含める）。 */
function offlineCache(s: BuildSession, dest: string, mode: true | "all"): OfflineCache {
  const url = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");
  const files = walk(dest).map((f) => relative(dest, f).split(sep).join("/"));
  const precache = ["./", ...files.filter(precacheAtInstall).map(url)];
  if (mode === "all") {
    const read = (name: string) => {
      try {
        return JSON.parse(readFileSync(join(dest, "project", name), "utf8")) as Record<string, string>;
      } catch {
        // マニフェスト JSON が存在しない・読み取れない場合は空マップとして扱う
        return {};
      }
    };
    const hashes = read("assets.json");
    // 圧縮により拡張子等が変わったアセットの逆引きマップ（ランタイムは変更前の論理パスに対応するハッシュで ?v= を付与するため）
    const original = new Map(Object.entries(read("assets-renamed.json")).map(([from, to]) => [to, from]));
    for (const f of files.filter((f) => f.startsWith("assets/"))) {
      const key = f.slice("assets/".length);
      const hash = hashes[original.get(key) ?? key];
      precache.push(`${url(f)}${hash ? `?v=${hash}` : ""}`);
    }
  }
  const prefix = `lm-${s.config.id}-`;
  return { cache: `${prefix}${s.config.version ?? ""}-${Date.now().toString(36)}`, prefix, precache };
}

export async function buildBrowserTarget(s: BuildSession, bo: BrowserTargetOptions): Promise<string[]> {
  const { project, config: cfg, build: b, options: o, out, webDir, feedback, assets, copyAssets, compressedFor, addCsp } = s;
  step("ブラウザ版");
  // 既存の出力ディレクトリを削除して再作成するため、出力先が確実に <out>/browser 直下であることをここでも検証する
  const dest = browserBuildDir(out, cfg.id, o.variant, feedback) ?? fail(`ブラウザ版の書き出し先が ${join(out, "browser")} の直下になりません（プロジェクト ID とエディション名に / や \\ を入れず、. や .. にしないでください）`);
  const parent = dirname(dest);
  if (!containedPath(out, dest) || lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
    fail(`書き出し先がリンクを通っているため使えません: ${dest}`);
  }
  rmSync(dest, { recursive: true, force: true });
  cpSync(webDir, dest, { recursive: true });
  // アセットは元ファイル（圧縮有効時は圧縮済みディレクトリ）から出力先へ直接コピーする
  const small = await compressedFor("browser");
  copyAssets(small ? folderFiles(small.dir) : assets, join(dest, "assets"));
  if (small) writeAssetLists(join(dest, "project"), small);
  if (bo.browserEncrypt) {
    // アセットとプロジェクトデータを暗号化し、復号用 Service Worker を配置して、index.html を Service Worker 経由のロード処理へ差し替える
    step("素材とシナリオを暗号化");
    const key = encryptionKey(project.root, "browser");
    encryptProjectFiles(dest, key);
    encryptFolder(join(dest, "assets"), key);
    writeFileSync(join(dest, SERVICE_WORKER), serviceWorkerSource(key, bo.browserOffline ? offlineCache(s, dest, bo.browserOffline) : null));
    writeFileSync(join(dest, "index.html"), injectServiceWorkerLoader(readFileSync(join(dest, "index.html"), "utf8")));
    console.log("  Web サーバー（https）に公開して遊べます（パソコン内のファイルを直接開くことはできません）");
  } else if (bo.browserOffline) {
    // 初回アクセス後にオフラインでもプレイできるよう Service Worker でキャッシュする（Service Worker 非対応環境でも通常どおり動作する）
    const offline = offlineCache(s, dest, bo.browserOffline);
    writeFileSync(join(dest, SERVICE_WORKER), serviceWorkerSource(null, offline));
    writeFileSync(join(dest, "index.html"), injectServiceWorkerRegister(readFileSync(join(dest, "index.html"), "utf8")));
    if (bo.browserOffline === "all") console.log(`  オフライン再生用: 初回読み込み時に素材を含む ${offline.precache.length} 件をキャッシュし、フォントは使用時にキャッシュします`);
    else console.log(`  オフライン再生用: 初回読み込み時に ${offline.precache.length} 件をキャッシュし、素材とフォントは使用時にキャッシュします`);
  }
  addCsp(join(dest, "index.html"));
  console.log(`  ${relative(project.root, dest)}（${sizeOf(dest)}）`);
  const made = [dest];
  if (bo.browserZip) {
    // itch.io 等のホスティングでは index.html が zip ルート直下にないと動作しないため、フォルダ自体ではなく中身を zip 化する
    const zipPath = `${dest}.zip`;
    rmSync(zipPath, { force: true });
    await zipContents(dest, zipPath);
    console.log(`  ${relative(project.root, zipPath)}（${sizeOf(zipPath)}。index.html が zip の一番上）`);
    made.push(zipPath);
  }
  if (o.verify) await verifyBrowser(dest, join(out, "browser", "verify-title.png"), b.verifyWait ?? 2500);
  return made;
}
