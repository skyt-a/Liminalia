import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { extractAll } from "@electron/asar";
import { buildPack, loadProject } from "@liminalia/project";
import { zipFolder } from "../zip.ts";
import { encryptContent, runBuild } from "./build.ts";
import { decryptAssetFile, hashFile as digestFile, keyFromServiceWorker, SERVICE_WORKER } from "../encrypt.ts";
import { scriptHashSource } from "../csp.ts";

/**
 * lim patch [プロジェクト] --base <旧ビルドのフォルダまたは zip> [--id 名前] [--out フォルダ] [--variant バリアント] [--force] [--allow-test]
 *
 * 過去のビルド成果物（ブラウザ版・デスクトップ版のフォルダまたは zip）と現在のプロジェクトを比較し、変更分のみを含む差分パック（パッチ）を生成する。
 * - 比較対象はシナリオ（.lim）、データ、キャスト（cast.json）、翻訳（lang/*.json）、素材（assets.json のコンテンツハッシュ）。
 *   現在のプロジェクトを一時ディレクトリにブラウザ版としてビルドした上で比較する（通常ビルドと同じ検証・変換処理を通すため）。
 * - エンジン本体（ランタイムコード）や liminalia.json の設定に変更がある場合はパッチで更新できないため中断する（--force でコンテンツ差分のみ出力可）。
 * - 削除されたファイルはパックの仕組み上削除できない（本体側に残る）ため警告のみ表示する。
 * - 旧ビルドがフィードバック用テストビルド（lim build --feedback）の場合は中断する（--allow-test で許可）。
 * - pack.json の requires には旧ビルドのバージョン（project/build.json、存在しない旧形式では JS バンドル内から抽出）、order には生成時刻を設定する（新しいパッチほど優先される）。
 *
 * out（既定は dist/patches）への出力内容:
 * - <id>/: パック本体（lim update-manifest --pack に渡すとデスクトップ版の自動更新で配信可能）
 * - <id>-windows.zip / <id>-linux.zip: ゲームフォルダ直下に展開して上書き配置するアーカイブ（resources/packs/<id>/）
 * - <id>-browser.zip: ブラウザ版の配置先に展開して上書き配置するアーカイブ（packs/<id>/ と更新済み packs/index.json）
 * macOS 版はバンドル内を書き換えるとコード署名が破損するため zip は作成せず、自動更新機能で配布する。
 */
export interface PatchOptions {
  base: string;
  id?: string;
  out?: string;
  variant?: string;
  force?: boolean;
  /** 旧ビルドがテストビルド（lim build --feedback）であってもパッチ生成を許可する。 */
  allowTest?: boolean;
  /** 生成した成果物（パックディレクトリおよび zip の絶対パス）の追記先配列（Studio が「フォルダを開く」処理で使用する）。 */
  results?: string[];
}

/** 差分比較のためにビルド成果物から抽出した情報。 */
interface BuildContent {
  /** ビルド成果物内の web ルートディレクトリパス（project/ とプレイヤー本体のファイルが置かれている場所）。 */
  web: string;
  /** エンジン本体ファイルの相対パス（web 内の project/, assets/, packs/ 以外）からコンテンツハッシュへのマップ。 */
  code: Map<string, string>;
  /** アセットの "種別/パス" からコンテンツハッシュへのマップ。 */
  assets: Record<string, string>;
  version: string | null;
  /** 旧ビルドに既に含まれているパック ID 一覧（ブラウザ版の packs/index.json）。 */
  packs: string[];
  /** 旧ビルドのターゲット種別（生成する上書き用 zip の構成を決めるために使用）。 */
  kind: "browser" | "mac" | "windows" | "linux";
  /** コンテンツ暗号化ビルド（build.encrypt）から取り出した復号・暗号化鍵。パッチも同じ鍵で暗号化する。 */
  key: Buffer | null;
  /** フィードバック有効のテストビルドかどうか（project/build.json の feedback）。 */
  feedback: boolean;
}

export async function runPatch(dir: string, o: PatchOptions): Promise<boolean> {
  const project = loadProject(dir);
  const work = mkdtempSync(join(tmpdir(), "liminalia-patch-"));
  try {
    console.log(`前の書き出しを読み込み: ${o.base}`);
    const before = readBuild(resolve(o.base), join(work, "base"));
    if (before.feedback && !o.allowTest) {
      console.error(`${o.base} はテスト版の書き出しです。製品に適用するパッチは、製品版の書き出しを基準に作成してください`);
      return false;
    }
    console.log("現在のプロジェクトを書き出して比較します");
    const outDir = join(work, "now");
    const built: string[] = [];
    if (!(await runBuild(dir, { targets: ["browser"], import: false, verify: false, outDir, forPatch: before.kind === "browser" ? "browser" : "desktop", results: built, ...(o.variant ? { variant: o.variant } : {}) }))) return false;
    // 一時ビルドしたブラウザ版の出力ディレクトリ（バリアントやテストビルド指定時はフォルダ名が変わる。build.ts の browserBuildName 参照）
    const nowRoot = built.find((p) => !p.endsWith(".zip")) ?? join(outDir, "browser", project.config.id);
    const now = readBuild(nowRoot, null);

    // エンジン本体やプロジェクト設定に変更がある場合はパッチだけでは更新できない
    const codeChanged = [...new Set([...before.code.keys(), ...now.code.keys()])].filter((f) => before.code.get(f) !== now.code.get(f));
    if (codeChanged.length > 0) {
      console.log(`\nゲーム本体またはプロジェクト設定が前の書き出しから変更されています（${codeChanged.length} ファイル）。`);
      console.log("  エンジンの更新や、画面設定、おまけ、アイテムなどの変更はパッチでは反映できないため、ゲーム本体を再配布してください。");
      for (const f of codeChanged.slice(0, 10)) console.log(`  ${f}`);
      if (!o.force) {
        console.log("  シナリオ、データ、素材の差分だけでパッチを作る場合は --force を付けて実行してください（本体や設定の変更は含まれません）。");
        return false;
      }
    }

    // コンテンツファイルの差分抽出
    const src = join(work, "pack");
    const changed: string[] = [];
    const removed: string[] = [];
    const compare = (rel: string, into: string) => {
      const a = join(before.web, rel);
      const b = join(now.web, rel);
      if (!existsSync(b)) {
        if (existsSync(a)) removed.push(rel);
        return;
      }
      if (existsSync(a) && hashFile(a) === hashFile(b)) return;
      changed.push(rel);
      mkdirSync(dirname(join(src, into)), { recursive: true });
      cpSync(b, join(src, into));
    };
    const filesUnder = (root: string, sub: string) => (existsSync(join(root, sub)) ? walk(join(root, sub)).map((f) => relative(root, f).split(sep).join("/")) : []);
    for (const rel of new Set([...filesUnder(before.web, "project/scenario"), ...filesUnder(now.web, "project/scenario")])) compare(rel, rel.replace(/^project\//, ""));
    for (const rel of new Set([...filesUnder(before.web, "project/data"), ...filesUnder(now.web, "project/data")])) compare(rel, rel.replace(/^project\//, ""));
    for (const rel of new Set([...filesUnder(before.web, "project/lang"), ...filesUnder(now.web, "project/lang")])) compare(rel, rel.replace(/^project\//, ""));
    compare("project/cast.json", "cast.json");
    for (const key of new Set([...Object.keys(before.assets), ...Object.keys(now.assets)])) {
      if (!(key in now.assets)) {
        removed.push(`assets/${key}`);
        continue;
      }
      if (before.assets[key] === now.assets[key]) continue;
      changed.push(`assets/${key}`);
      mkdirSync(dirname(join(src, "assets", key)), { recursive: true });
      cpSync(join(nowRoot, "assets", key), join(src, "assets", key));
    }
    if (changed.length === 0) {
      console.log("\n前の書き出しから変わったものはありません（パッチは作りません）。");
      for (const r of removed) console.log(`  消えたもの（パッチでは消せません）: ${r}`);
      return true;
    }

    const id = o.id ?? `patch-${(project.config.version ?? "").replace(/[^A-Za-z0-9_-]/g, "_") || new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`パッチ名「${id}」には英数字、_、- のみ使用できます`);
    const requires = before.version ?? undefined;
    writeFileSync(join(src, "pack.json"), JSON.stringify({ id, title: project.config.title, ...(project.config.version ? { version: project.config.version } : {}), ...(requires ? { requires } : {}), order: Math.floor(Date.now() / 1000) }, null, 2));
    const out = resolve(o.out ?? join(project.paths.out, "patches"));
    const dest = join(out, id);
    rmSync(dest, { recursive: true, force: true });
    const r = await buildPack(project, src, dest);
    for (const p of r.problems) console.error(`  ${p}`);
    if (r.problems.length > 0) return false;
    // 旧ビルドがコンテンツ暗号化されていた場合は、パッチも同じ鍵で暗号化する（pack.json は平文のまま）
    if (before.key) encryptContent(dest, before.key, true);

    // 配布先にそのまま展開して上書き適用できるディレクトリ構成の zip を作成する（Windows / Linux は resources/packs/、ブラウザ版は packs/ と index.json）
    const zips: string[] = [];
    const layout = (name: string, top: string, place: (root: string) => void) => {
      const root = join(work, `zip-${name}`);
      place(root);
      const file = join(out, `${id}-${name}.zip`);
      rmSync(file, { force: true });
      zips.push(file);
      return zipFolder(root, top, file);
    };
    // 旧ビルドの対象プラットフォームに対応する zip のみ作成する（macOS 版はアプリバンドル書き換えで署名が壊れるため自動更新経由で配布する）
    if (before.kind === "windows" || before.kind === "linux") await layout(before.kind, "resources", (root) => cpSync(dest, join(root, "resources", "packs", id), { recursive: true }));
    if (before.kind === "browser")
      await layout("browser", "packs", (root) => {
        cpSync(dest, join(root, "packs", id), { recursive: true });
        writeFileSync(join(root, "packs", "index.json"), JSON.stringify([...before.packs.filter((p) => p !== id), id]));
      });

    o.results?.push(dest, ...zips);
    console.log(`\nパッチ ${id}（${requires ? `バージョン ${requires} の本体向け` : "以前の書き出しバージョンが分からないため、すべてのバージョンに適用可能"}${before.key ? "。前の書き出しと同じ鍵で暗号化" : ""}）:`);
    console.log(`  シナリオ ${r.manifest.files!.scenario.length}、データ ${r.manifest.files!.data.length}、素材 ${r.manifest.files!.assets.length}${r.manifest.files!.cast ? "、キャラクター" : ""}${r.manifest.files!.lang?.length ? `、翻訳 ${r.manifest.files!.lang.join("、")}` : ""}`);
    for (const c of changed) console.log(`  変わったもの: ${c}`);
    for (const x of removed) console.log(`  消えたもの（パッチでは消せず、本体に残ります）: ${x}`);
    console.log(`\n- ${relative(project.root, dest)}/（アップデート配信用のパッチフォルダ）`);
    for (const z of zips) console.log(`- ${relative(project.root, z)}`);
    console.log(before.kind === "mac" ? "  Mac 版はアプリの中を書き換えられないため、アップデート機能で配信してください。" : `  zip を${before.kind === "browser" ? "ブラウザ版の公開フォルダ" : "ゲームのフォルダ"}に展開して上書きしてください。`);
    if (requires && project.config.version === requires) console.log(`  プロジェクトのバージョンが前の書き出しと同じ ${requires} です。パッチを配布する場合はバージョンを上げておくと、適用状況を見分けられます。`);
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * index.html から Service Worker 登録・ローダー用の注入スクリプト（encrypt.ts の injectServiceWorkerRegister / injectServiceWorkerLoader）を除去して正規化する。
 * 旧ビルドにはオフライン対応（build.browser.offline、既定で有効）や暗号化のためのスクリプトが注入されている一方、比較用の一時ビルドには注入されないため、比較前に元の <script type="module"> 形式へ戻す。
 * あわせて CSP（csp.ts の injectCsp）の script-src に追加された該当インラインスクリプトのハッシュ値も除去する。
 */
export function withoutServiceWorker(html: string): string {
  const removed = new Set<string>();
  const out = html.replace(/<script>(\n[\s\S]*?)<\/script>(\n?)/g, (all, body: string, nl: string) => {
    if (!body.includes("serviceWorker")) return all;
    removed.add(scriptHashSource(body));
    const src = /var src = ("[^"]+");/.exec(body);
    return src ? `<script type="module" crossorigin src=${src[1]}></script>${nl}` : "";
  });
  if (removed.size === 0) return out;
  return out.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)"/i, (_all, head: string, policy: string) => {
    const kept = policy.split(";").map((d) => d.trim().split(/\s+/).filter((s) => !removed.has(s)).join(" "));
    return `${head}${kept.join("; ")}"`;
  });
}

/** ビルド成果物（ディレクトリまたは zip）から web コンテンツを探索して読み込む。デスクトップ版は app.asar を作業ディレクトリ（extract）に展開して読み込む。 */
function readBuild(path: string, extract: string | null): BuildContent {
  let root = path;
  if (statSync(path).isFile()) {
    if (!/\.zip$/i.test(path)) throw new Error(`${path} には書き出し済みのフォルダまたは zip ファイルを指定してください`);
    if (!extract) throw new Error("zip を展開する場所がありません");
    root = join(extract, "unzipped");
    mkdirSync(root, { recursive: true });
    if (process.platform === "win32") execFileSync("tar", ["-xf", path, "-C", root]);
    else execFileSync("unzip", ["-q", path, "-d", root]);
  }
  const found = findWeb(root, 0);
  if (!found) throw new Error(`${path} の中に書き出し済みのゲームデータが見つかりません`);
  let web = found;
  if (found.endsWith(".asar")) {
    if (!extract) throw new Error("アプリデータを展開する作業場所がありません");
    const to = join(extract, "app");
    extractAll(found, to);
    web = join(to, "web");
  }
  // デスクトップ版の設定ファイル（web の隣にある game.json）。暗号化ビルドの場合は鍵が含まれるため復号してから比較する
  const game = readJson<{ encrypt?: string }>(join(dirname(web), "game.json"));
  // ブラウザ版の暗号化ビルド（build.browser.encrypt）では Service Worker スクリプト内に鍵が埋め込まれている
  const key = game?.encrypt ? Buffer.from(game.encrypt, "base64") : keyFromServiceWorker(web);
  if (key) {
    if (!extract) throw new Error("暗号を戻す場所がありません");
    if (!web.startsWith(extract)) {
      cpSync(web, join(extract, "web"), { recursive: true });
      web = join(extract, "web");
    }
    for (const f of [...walk(join(web, "project")), ...walk(join(web, "packs"))]) decryptAssetFile(f, key);
  }
  const where = `${path}${sep}${relative(root, found)}`;
  const kind: BuildContent["kind"] = !game ? "browser" : /\.app([\\/]|$)/.test(where) ? "mac" : hasExe(root) ? "windows" : "linux";
  const code = new Map<string, string>();
  for (const f of walk(web)) {
    const rel = relative(web, f).split(sep).join("/");
    if (/^(project|assets|packs)\//.test(rel)) continue;
    // Service Worker（オフライン対応・暗号化時に生成）はビルドごとに内容が変化し、比較用の一時ビルドには含まれないため比較対象から除外する
    if (rel === SERVICE_WORKER) continue;
    code.set(rel, rel === "index.html" ? hashText(withoutServiceWorker(readFileSync(f, "utf8"))) : hashFile(f));
  }
  const assets = readJson<Record<string, string>>(join(web, "project/assets.json")) ?? {};
  const build = readJson<{ version?: string; feedback?: boolean }>(join(web, "project/build.json"));
  const packs = readJson<string[]>(join(web, "packs/index.json")) ?? [];
  return { web, code, assets, version: build?.version ?? versionFromCode(web), packs, kind, key, feedback: build?.feedback === true };
}

/** Windows 版ビルドのディレクトリ（直下または 1 階層下に .exe を含む）かどうか判定する。 */
function hasExe(dir: string): boolean {
  try {
    return readdirSync(dir).some((f) => f.toLowerCase().endsWith(".exe")) || readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && readdirSync(join(dir, e.name)).some((f) => f.toLowerCase().endsWith(".exe")));
  } catch {
    // 読み取れないディレクトリは Windows 版ビルドではないとみなす
    return false;
  }
}

/** project/assets.json を含む web ディレクトリ（ブラウザ版または展開済みデスクトップ版）、または app.asar を再帰的に探索する。 */
function findWeb(dir: string, depth: number): string | null {
  if (existsSync(join(dir, "project", "assets.json"))) return dir;
  if (depth > 6) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isFile() && e.name === "app.asar") return p;
    if (e.isDirectory() && !e.name.endsWith(".asar")) {
      const hit = findWeb(p, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** project/build.json が存在しない旧形式のビルドから、JS バンドル内に埋め込まれたプロジェクトの version を抽出する。 */
function versionFromCode(web: string): string | null {
  for (const f of walk(web)) {
    if (!f.endsWith(".js") || /[\\/](project|assets|packs)[\\/]/.test(f)) continue;
    const m = /"version":"([^"]*)","entry"/.exec(readFileSync(f, "utf8"));
    if (m?.[1]) return m[1];
  }
  return null;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    // ファイルが存在しない、または JSON パースに失敗した場合は null を返す（必要に応じて呼び出し側でエラーにする）
    return null;
  }
}

function hashFile(file: string): string {
  return digestFile(file, "sha1").toString("hex");
}

function hashText(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name.startsWith(".") ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
