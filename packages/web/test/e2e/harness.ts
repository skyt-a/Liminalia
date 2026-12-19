import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, webkit, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../../cli/src/chromium.ts";
import { startPlayerServer } from "../../../cli/src/web.ts";
import { loadProject } from "@liminalia/project";
import { register as registerHooks } from "node:module";
import { register } from "tsx/esm/api";

// 開発サーバー設定（packages/web/vite.config.ts）が TypeScript パッケージを直接読み込むため、CLI と同様に tsx ローダを登録する
// テストプロジェクト内のプラグインから @liminalia/* を解決できるよう CLI と同じモジュール解決フックを登録する
register();
const LIM = new URL("../../../cli/bin/lim.mjs", import.meta.url).href;
registerHooks("../../../cli/bin/hooks.mjs", import.meta.url, { data: { base: LIM } });

/**
 * 実ブラウザ E2E テスト（LIMINALIA_E2E_BROWSER=1 時のみ実行）の共通ハーネス。
 * デフォルトテンプレートのコピーにシナリオとプラグインを配置した一時プロジェクトを作成し、開発サーバーを起動して Chromium / WebKit で検証する。
 * WebKit は Playwright 同梱バイナリまたは環境変数 LIMINALIA_WEBKIT のパスを使用する。
 * WebKit には音声ミュート用の起動フラグがなくローカル実行時にスピーカーからテスト音声が鳴るため（Chromium は --mute-audio で消音）、
 * CI（LIMINALIA_E2E_REQUIRE_WEBKIT=1）または LIMINALIA_E2E_WEBKIT=1 指定時のみ WebKit を実行対象に含める。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../../templates/default");

export const e2e = !!process.env.LIMINALIA_E2E_BROWSER;

export interface TestProject {
  dir: string;
  /** プレイヤー（ゲーム画面側オリジン）のベース URL。 */
  url: string;
  /** Studio 画面側オリジン（Studio UI、立ち絵位置調整、開発サーバー API。ゲーム画面とはオリジン分離されている）のベース URL。 */
  studioUrl: string;
  close(): Promise<void>;
}

/** テスト用等幅フォント（fixtures/make-test-font.py で生成。和文グリフはすべて縦横 1em の正方形）。files に配置して ui.text.fontFile で指定する。 */
export const TEST_FONT = resolve(import.meta.dirname, "fixtures/test-font.ttf");

/**
 * デフォルトテンプレートをベースに、シナリオ（ファイル名 → 本文）や Web プラグインを追加した一時プロジェクトを作成して開発サーバーを起動する。
 * files には「プロジェクト内相対パス → コピー元ファイルパス」を指定し、before フックはサーバー起動前のディレクトリ加工に使用する。
 */
export async function startProject(o: {
  scenario: Record<string, string>;
  plugin?: string;
  config?: Record<string, unknown>;
  files?: Record<string, string>;
  /** 開発サーバー起動前に一時プロジェクトのディレクトリ内容を編集するフック。 */
  before?(dir: string): Promise<void> | void;
}): Promise<TestProject> {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-e2e-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  for (const [to, from] of Object.entries(o.files ?? {})) {
    mkdirSync(dirname(join(dir, to)), { recursive: true });
    cpSync(from, join(dir, to));
  }
  for (const [name, text] of Object.entries(o.scenario)) writeFileSync(join(dir, "scenario", `${name}.lim`), text);
  const cfg = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  if (o.plugin) {
    const plugin = join(dir, "plugins", "t");
    mkdirSync(join(plugin, "src"), { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "t", version: "0.0.0", type: "module", exports: { "./web": "./src/web.ts" } }));
    writeFileSync(join(plugin, "src", "web.ts"), o.plugin);
    cfg.plugins = ["./plugins/t"];
  }
  Object.assign(cfg, o.config ?? {});
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify(cfg));
  await o.before?.(dir);
  const { server, url: studioUrl, gameUrl: url } = await startPlayerServer(loadProject(dir), 0, true);
  return {
    dir,
    url,
    studioUrl,
    close: async () => {
      await server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

/** テスト実行対象のブラウザ一覧を起動して返す（Chromium は必須、WebKit は条件を満たし利用可能な場合のみ）。 */
export async function browsers(chromiumPath?: string): Promise<{ name: "chromium" | "webkit"; browser: Browser }[]> {
  const out: { name: "chromium" | "webkit"; browser: Browser }[] = [];
  const required = !!process.env.LIMINALIA_E2E_REQUIRE_WEBKIT;
  const useWebkit = required || process.env.LIMINALIA_E2E_WEBKIT === "1";
  const exe = useWebkit ? (process.env.LIMINALIA_WEBKIT ?? installedWebkit()) : null;
  if (required && (!exe || !existsSync(exe))) throw new Error("WebKit が必要です（npx playwright-core install webkit）");
  const chrome = await chromium.launch({ executablePath: chromiumPath ?? findChromium()!, args: ["--mute-audio"] });
  out.push({ name: "chromium", browser: chrome });
  if (exe && existsSync(exe)) {
    try {
      out.push({ name: "webkit", browser: await webkit.launch({ executablePath: exe }) });
    } catch (error) {
      await chrome.close();
      throw error;
    }
  }
  return out;
}

/** インストール済みの Playwright WebKit 実行ファイルパスを探す（現在の playwright-core 対応リビジョンがなければキャッシュ内の他リビジョンにフォールバック）。 */
function installedWebkit(): string | null {
  try {
    const want = webkit.executablePath();
    if (existsSync(want)) return want;
  } catch {
    // playwright-core 標準パスの解決に失敗した場合はキャッシュディレクトリの走査へフォールバックする
  }
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache).filter((d) => d.startsWith("webkit-")).sort().reverse();
  for (const d of dirs) {
    for (const exe of [join(cache, d, "pw_run.sh"), join(cache, d, "minibrowser-gtk", "pw_run.sh")]) if (existsSync(exe)) return exe;
  }
  return null;
}

/** プレイヤーを ?autostart=1&start=... で開き、最初の本文文字が描画されフォント読み込みが完了するまで待機する。 */
export async function openPlayer(browser: Browser, url: string, start: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${url}?autostart=1&start=${encodeURIComponent(start)}`);
  await page.waitForSelector(".message .text .ch", { timeout: 60_000 });
  await page.evaluate("document.fonts.ready.then(() => undefined)");
  return page;
}
