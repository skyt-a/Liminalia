#!/usr/bin/env node
/**
 * npm 配布パッケージ（@liminalia/sdk, @liminalia/cli）をビルド・npm pack し、一時ディレクトリへインストールして動作検証するスクリプト（publish は行わない）。
 * パッケージのステージング・ビルド処理は scripts/npm-pack-public.mjs にあり、本ファイルは動作検証（--verify、--publish-check）とテスト用エントリを担う。
 *
 *   node scripts/npm-pack.mjs [--version 1.2.3] [--out out/npm] [--verify] [--publish-check]
 *
 * リポジトリ内の各 package.json は誤 publish 防止のため private のまま維持し、out/npm/stage/<name>/ に配布構成を生成する:
 * - src/ は TypeScript ソースのまま同梱する（lim CLI は tsx で動作し、ゲームや Studio は Vite が src からバンドルするため開発時と同じ構成で動く）。
 * - types/ に生成した .d.ts を exports の "types" で公開する。プラグインや外部エディタは src ではなく types/ を参照するため、
 *   利用側の tsconfig 設定（allowImportingTsExtensions、DOM、exactOptionalPropertyTypes 等）に左右されず型解決できる。
 * - 環境非依存のコア（lang、runtime、sdk 等）は dist/ に JS も出力し、exports の "node" で公開する（tsx なしの Node.js から直接 import 可能）。
 * - 依存関係: 内部の @liminalia/* は同一バージョンに固定し、devDependencies は除外する。Electron 本体は同梱せず、
 *   ビルド基準バージョンを liminalia.electron に記録して書き出し時に @electron/packager が取得する。
 *   web や studio が CLI 経由でのみ使うパッケージ（vite 等）は optional peerDependencies とする。
 * - デスクトップ書き出し用の Electron 外枠（packages/desktop/*.cjs）とプロジェクトテンプレート（templates/default, default-en, ci）を cli に同梱する。
 * - ルートまたは各パッケージの LICENSE と SPDX license フィールドを引き継ぐ。
 *
 * --version 省略時は現在のエンジンバージョン（scripts/version.mjs で統一管理）を使用する。
 * --verify 指定時は生成した tarball を空の一時ディレクトリへインストールし、以下の 2 シナリオを検証する:
 * - プラグイン開発者シナリオ: @liminalia/sdk 単体でサンプルプラグイン（examples/stamp-plugin）の型チェックを通し、素の Node.js から import できること、
 *   さらに @liminalia/cli を追加して @liminalia/cli/testing でシナリオ検証が動作することを確認する。
 * - ゲーム制作者シナリオ: @liminalia/cli の tarball のみを空ディレクトリにインストールし、lim new --ci、check、test、build browser、dev を実行し、
 *   さらに `lim mcp` の install_plugin で公式プラグインを導入して check と build browser が通ることを確認する
 *   （Chromium が利用可能ならビルド検証と shot --title も実行し、無ければ --no-verify でスキップする）。
 * LIMINALIA_NPM_KEEP=1 指定時は検証用の一時ディレクトリを削除せず残す。
 * --publish-check 指定時は公開前条件（バージョンが 0.0.0 でないこと、LICENSE が存在すること）も検査し、不備があれば終了コード 1 で終了する。
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { buildNpmPackages, ROOT, SCOPE } from "./npm-pack-public.mjs";

export {
  buildNpmPackages,
  itemFiles,
  missingReferences,
  NPM_PACKAGES,
  NPM_PUBLIC,
  packageItems,
  PUBLIC_REPOSITORY,
  publishManifest,
  referenceTarget,
  relativeReferences,
  rewriteDeclarationImports,
} from "./npm-pack-public.mjs";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/**
 * プラグイン開発者と同じ構成でパッケージを検証する。
 * 空ディレクトリに @liminalia/sdk のみをインストールし、エンジン本体なしでサンプルプラグイン（examples/stamp-plugin）の型チェックが通ることを確認する。
 * 続けて @liminalia/cli を追加インストールし、テストヘルパー（@liminalia/cli/testing）経由でプラグインコマンドを読み込んでシナリオ検証が通ることを確認する。
 */
function verifyPlugin(tarballs, version) {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-npm-verify-"));
  try {
    const local = Object.fromEntries(tarballs.map((t) => [t.name, `file:${t.file}`]));
    const typescript = readJson(join(ROOT, "node_modules/typescript/package.json")).version;
    const typesNode = readJson(join(ROOT, "node_modules/@types/node/package.json")).version;
    const sdk = `${SCOPE}sdk`;
    const manifest = (deps) => JSON.stringify({ name: "liminalia-npm-verify", private: true, type: "module", dependencies: deps, devDependencies: { typescript, "@types/node": typesNode } }, null, 2);
    const install = () => {
      const r = spawnSync("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: dir, env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "1" }, encoding: "utf8", shell: process.platform === "win32" });
      if (r.status !== 0) throw new Error(`空のフォルダに入れられません\n${r.stderr}`);
    };
    writeFileSync(join(dir, "package.json"), manifest({ [sdk]: local[sdk] }));
    install();
    const installed = readdirSync(join(dir, "node_modules/@liminalia"));
    if (installed.join(",") !== "sdk") throw new Error(`sdk だけを入れたのに、ほかの部品も入りました: ${installed.join("、")}`);
    cpSync(join(ROOT, "examples/stamp-plugin/src"), join(dir, "src"), { recursive: true });
    // 一般的なプラグイン開発者の tsconfig（モノレポの設定は使わない）。サンプルが ./commands.ts のように .ts 拡張子で import するため allowImportingTsExtensions を有効化する
    const tsconfig = {
      compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", lib: ["ES2023", "DOM", "DOM.Iterable"], strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true, types: ["node"] },
      include: ["src/**/*.ts"],
    };
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
    const tsc = (args) => spawnSync(process.execPath, [join(dir, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json", ...args], { cwd: dir, encoding: "utf8" });
    const check = tsc([]);
    if (check.status !== 0) throw new Error(`プラグインの見本の型の確認が通りません（${dir}）\n${check.stdout}${check.stderr}`);
    // 型チェック時に sdk の生ソース（src/*.ts）が読み込まれていないことを確認する（types/*.d.ts のみが参照されるべき）
    const listed = tsc(["--listFilesOnly"]).stdout.split("\n");
    const engineSources = listed.map((f) => f.replaceAll("\\", "/")).filter((f) => f.includes("/node_modules/@liminalia/") && !f.endsWith(".d.ts"));
    if (engineSources.length > 0) throw new Error(`型の確認が sdk の .ts を読んでいます（types/ を読むはず）:\n  ${engineSources.slice(0, 5).join("\n  ")}`);
    const node = (code) => spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: dir, encoding: "utf8" });
    const plain = node(`const sdk = await import("@liminalia/sdk"); console.log(sdk.PLUGIN_API_VERSION, typeof sdk.defineCommandPlugin, typeof sdk.t.string);`);
    if (plain.status !== 0 || !/^\d+ function function/.test(plain.stdout.trim())) throw new Error(`tsx の無い Node から @liminalia/sdk を読めません\n${plain.stderr}`);
    // プラグインテスト実行時の構成: @liminalia/cli も追加し、@liminalia/cli/testing からサンプルコマンドを読み込んでシナリオを検証する
    writeFileSync(join(dir, "package.json"), manifest({ [sdk]: local[sdk], [`${SCOPE}cli`]: local[`${SCOPE}cli`] }));
    install();
    // 内部エンジンパッケージは cli 内部（src/node_modules/@liminalia/）に同梱されており、トップレベルの node_modules/@liminalia には展開されないことを確認する
    const withCli = readdirSync(join(dir, "node_modules/@liminalia")).sort();
    if (withCli.join(",") !== "cli,sdk") throw new Error(`cli を入れたら、cli と sdk のほかに部品が npm から入りました: ${withCli.join("、")}`);
    const testing = node(
      [
        'const t = await import("@liminalia/cli/testing");',
        'const plugin = (await import("./src/commands.ts")).default;',
        "const { specs } = t.combinePlugins([plugin]);",
        "const registry = t.createRegistry(t.CORE_COMMANDS, specs);",
        'const script = t.parse("@stamp image=a.png x=10\\n", "a");',
        "const errors = t.check(script, { registry }).filter((d) => d.code === \"unknown-command\");",
        'const cast = (await import("@liminalia/sdk/import")).castFromTatieSettings({});',
        "console.log(specs.length, errors.length, typeof cast);",
      ].join("\n"),
    );
    if (testing.status !== 0 || !/^[1-9]\d* 0 object$/.test(testing.stdout.trim())) throw new Error(`@liminalia/cli/testing で見本の命令を読み込めません、または sdk の口が lim の実装につながりません\n${testing.stdout}${testing.stderr}`);
    return { apiVersion: plain.stdout.trim().split(" ")[0], checked: listed.filter((f) => f.endsWith(".d.ts") && f.includes("@liminalia")).length, version };
  } finally {
    if (!process.env.LIMINALIA_NPM_KEEP) rmSync(dir, { recursive: true, force: true });
  }
}

/** スクリーンショット撮影やビルド検証に使用する Chromium が環境に存在するか判定する（@liminalia/studio の findChromium と同じ探索順）。 */
export function chromiumAvailable(env = process.env) {
  if (env.LIMINALIA_CHROMIUM) return existsSync(env.LIMINALIA_CHROMIUM);
  const bases = [env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright"), join(homedir(), "AppData/Local/ms-playwright")];
  for (const base of bases) {
    if (!base || !existsSync(base)) continue;
    for (const dir of readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-"))) {
      for (const sub of readdirSync(join(base, dir))) {
        if (["chrome-headless-shell", "chrome-headless-shell.exe"].some((name) => existsSync(join(base, dir, sub, name)))) return true;
      }
    }
  }
  return false;
}

/** エラー報告用にログ末尾の指定行数を取り出す。 */
const tail = (text, lines = 40) => text.trim().split("\n").slice(-lines).join("\n");

/**
 * 開発サーバー（lim dev）を起動し、出力された URL のプレイヤー画面やエンドポイントが応答すること、
 * および公式プラグイン一覧 API に公開カタログの Live2D が含まれることを確認して停止する。
 */
async function verifyDev(limScript, cwd, env, project) {
  const child = spawn(process.execPath, [limScript, "dev", project, "--port", "0"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  try {
    // ゲームプレイヤー用ポートと Studio API 用ポート（立ち絵位置調整 URL 等。プレイヤー側オリジンは /__liminalia/ を拒否する。packages/cli/src/origin-split.ts 参照）
    const [url, studioBase] = await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`lim dev が 120 秒たっても URL を出しません\n${tail(out)}`)), 120_000);
      const read = (chunk) => {
        out += chunk;
        const game = /プレイヤー: (http\S+)/.exec(out);
        const cast = /立ち絵の位置調整: (http\S+)/.exec(out);
        if (game && cast) {
          clearTimeout(timer);
          done([game[1], new URL("/", cast[1]).href]);
        }
      };
      child.stdout.setEncoding("utf8").on("data", read);
      child.stderr.setEncoding("utf8").on("data", read);
      child.on("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`lim dev が止まりました（終了コード ${code}）\n${tail(out)}`));
      });
    });
    for (const [path, want] of [
      ["", /<div|<script/],
      ["src/main.ts", /import/],
    ]) {
      const res = await fetch(new URL(path, url), { signal: AbortSignal.timeout(120_000) });
      const body = await res.text();
      if (!res.ok || !want.test(body)) throw new Error(`lim dev の ${new URL(path, url).pathname} が返りません（${res.status}）\n${tail(body, 20)}\n${tail(out)}`);
    }
    // Studio クライアント UI（studio/src/client）は npm 版 CLI には同梱しないため、/__liminalia/studio は未同梱の案内ページ（404）を返すことを確認する
    const page = await fetch(new URL("__liminalia/studio", studioBase), { signal: AbortSignal.timeout(60_000) });
    const pageBody = await page.text();
    if (page.status !== 404 || !/制作画面は入っていません|Liminalia Studio isn't included/.test(pageBody)) throw new Error(`lim dev の制作画面のページが「入っていない」の案内を返しません（${page.status}）\n${tail(pageBody, 20)}`);
    const res = await fetch(new URL("__liminalia/studio/api/plugins/catalog", studioBase), { signal: AbortSignal.timeout(60_000) });
    const listed = res.ok ? (await res.json()).filter((p) => !p.unavailable).map((p) => p.id) : [];
    if (!listed.includes("live2d")) throw new Error(`lim dev の制作画面の公式のプラグインに Live2D が並びません（${res.status}、${listed.join("、") || "なし"}）`);
    return url;
  } finally {
    child.kill();
  }
}

/**
 * ゲーム制作者と同じ構成で CLI パッケージを検証する。
 * 空ディレクトリ（lim/）に @liminalia/cli の tarball のみをインストールし、親ディレクトリに node_modules がない別ディレクトリ（work/、グローバル導入相当）で
 * 新規プロジェクト作成、構文チェック、シナリオテスト、ブラウザ版ビルド、開発サーバー起動を一通り実行する。
 * Chromium が利用可能な環境ではビルド出力の動作検証とタイトル画面のスクリーンショット撮影も実行する（Electron 本体のダウンロードは行わない）。
 */
async function verifyLim(tarballs) {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-npm-lim-"));
  try {
    const local = Object.fromEntries(tarballs.map((t) => [t.name, `file:${t.file}`]));
    const cli = `${SCOPE}cli`;
    const tool = join(dir, "lim");
    const work = join(dir, "work");
    for (const d of [tool, work]) mkdirSync(d, { recursive: true });
    writeFileSync(join(tool, "package.json"), JSON.stringify({ name: "liminalia-npm-lim", private: true, dependencies: { [cli]: local[cli] }, overrides: local }, null, 2));
    const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "1", NO_COLOR: "1", FORCE_COLOR: "0" };
    const install = spawnSync("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: tool, env, encoding: "utf8", shell: process.platform === "win32" });
    if (install.status !== 0) throw new Error(`lim（${cli}）を空のフォルダに入れられません\n${tail(install.stderr)}`);
    const lock = JSON.parse(readFileSync(join(tool, "package-lock.json"), "utf8"));
    const unwanted = Object.keys(lock.packages).filter((path) => /(?:^|\/)node_modules\/@anthropic-ai\/claude-agent-sdk(?:-|$)/.test(path));
    if (unwanted.length) throw new Error("CLI のインストール時に Claude SDK が解決されました: " + unwanted.join(", "));
    // npm が配置した .bin/lim から各サブコマンドを実行する。開発サーバーのみ停止制御のため Node.js でスクリプトを直接起動する
    const bin = join(tool, "node_modules/.bin", process.platform === "win32" ? "lim.cmd" : "lim");
    if (!existsSync(bin)) throw new Error(`lim のコマンドが入っていません（${relative(tool, bin)}）`);
    const limScript = realpathSync(join(tool, "node_modules", cli, "bin/lim.mjs"));
    const steps = [];
    const project = "game";
    const lim = (args, what) => {
      const r = spawnSync(bin, args, { cwd: work, env, encoding: "utf8", shell: process.platform === "win32", timeout: 10 * 60_000 });
      if (r.status !== 0) throw new Error(`npm で入れた lim の${what}（lim ${args.join(" ")}）が通りません（${dir}）\n${tail(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`)}`);
      // 実行済みステップのログ用に、一時ディレクトリパスや出力先フラグを除いたコマンド引数を記録する
      steps.push(args.filter((a) => a !== project && a !== "--out" && !a.startsWith(dir)).join(" "));
      return r.stdout;
    };
    lim(["new", project, "--ci"], "新しいプロジェクト");
    for (const f of ["liminalia.json", ".github/workflows/liminalia-check.yml"]) if (!existsSync(join(work, project, f))) throw new Error(`lim new が ${f} を作りません`);
    lim(["check", project], "チェック");
    lim(["test", project], "台本のテスト");
    const chromium = chromiumAvailable(env);
    lim(["build", project, "browser", ...(chromium ? [] : ["--no-verify"])], "ブラウザ版の書き出し");
    // ブラウザ版のビルド出力先は dist/browser/<project-id>/
    const browserOut = join(work, project, "dist/browser");
    if (!existsSync(browserOut) || !readdirSync(browserOut).some((d) => existsSync(join(browserOut, d, "index.html")))) throw new Error("lim build が dist/browser/<id>/index.html を作りません");
    if (chromium) {
      const shot = join(work, "title.png");
      lim(["shot", project, "--title", "--out", shot], "タイトル画面の写真");
      if (!existsSync(shot)) throw new Error("lim shot --title が写真を作りません");
    }
    await verifyDev(limScript, work, env, project);
    steps.push("dev");
    // 公式プラグイン導入の検証: lim mcp の install_plugin ツールで公開リリースから導入し、check とブラウザ版ビルドが通ることを確認する
    const plugin = "live2d";
    const call = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const mcp = spawnSync(bin, ["mcp", "--root", work], {
      cwd: work,
      env,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 5 * 60_000,
      input: `${call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "npm-pack", version: "0" } })}\n${call(2, "tools/call", { name: "install_plugin", arguments: { project, id: plugin } })}\n`,
    });
    const reply = (mcp.stdout ?? "")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
      .find((m) => m.id === 2);
    if (mcp.status !== 0 || !reply?.result || reply.result.isError) throw new Error(`npm で入れた lim の lim mcp で公式のプラグイン ${plugin} を入れられません\n${tail(`${mcp.stdout ?? ""}${mcp.stderr ?? ""}`)}`);
    const config = readJson(join(work, project, "liminalia.json"));
    if (!existsSync(join(work, project, "plugins", plugin, "package.json")) || !(config.plugins ?? []).includes(`./plugins/${plugin}`)) throw new Error(`lim mcp の install_plugin が ${plugin} を作品に入れません`);
    steps.push(`mcp install_plugin ${plugin}`);
    lim(["check", project], "公式のプラグインを入れた作品のチェック");
    lim(["build", project, "browser", "--no-verify"], "公式のプラグインを入れた作品の書き出し");
    return { steps, chromium };
  } finally {
    if (!process.env.LIMINALIA_NPM_KEEP) rmSync(dir, { recursive: true, force: true });
  }
}

/** 公開可能状態かを検査し、不足している条件のエラーメッセージ配列を返す。 */
export function publishProblems(version, hasLicense) {
  const out = [];
  if (version === "0.0.0") out.push("版が 0.0.0 です（--version で配る版を渡します）");
  if (!hasLicense) out.push("リポジトリの直下に LICENSE がありません（各パッケージに写す利用条件の文書）");
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const r = buildNpmPackages({ version: value("--version"), out: value("--out") });
    const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
    console.log(`版 ${r.version}（${relative(process.cwd(), r.out) || "."}/tarballs）`);
    for (const t of r.tarballs) console.log(`  ${t.name}: ${basename(t.file)}（${mb(t.size)}、展開して ${mb(t.unpacked)}、${t.count} ファイル）`);
    if (!r.hasLicense) console.log("注意: リポジトリの直下に LICENSE が無いので、パッケージに利用条件の文書と license を入れていません");
    if (args.includes("--verify")) {
      const v = verifyPlugin(r.tarballs, r.version);
      console.log(`確かめ: 空のフォルダに入れ、プラグインの見本（examples/stamp-plugin）が型の宣言 ${v.checked} 件で型の確認を通り、tsx の無い Node から @liminalia/sdk を読めた（口の版 ${v.apiVersion}）`);
      const l = await verifyLim(r.tarballs);
      console.log(`確かめ: 空のフォルダに入れた lim で ${l.steps.join("、")} が通った${l.chromium ? "" : "（Chromium が無いので、書き出しの確かめと shot --title は飛ばした）"}`);
    }
    if (args.includes("--publish-check")) {
      const problems = publishProblems(r.version, r.hasLicense);
      if (problems.length > 0) {
        for (const p of problems) console.error(`公開できません: ${p}`);
        process.exit(1);
      }
    }
  } catch (e) {
    console.error(`npm のパッケージを作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
