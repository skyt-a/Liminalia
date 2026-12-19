import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { createServer, mergeConfig, type InlineConfig, type Plugin, type ViteDevServer } from "vite";
import type { Project } from "@liminalia/project";
import { CLI_ROOT, webDir } from "./engine-paths.ts";
import { originSplit } from "./origin-split.ts";

/**
 * Windows の 8.3 形式短縮パス（C:\Users\RUNNER~1\… など）をロングパスに解決する。Windows 以外や ~ を含まないパスはそのまま返す。
 * Vite は Windows で ~ を含むパスへのアクセスを一律拒否（403 Restricted）するため、開発サーバーに渡すディレクトリパスは事前にこれを通す
 * （ユーザー名が長い環境では TEMP ディレクトリが短縮パスになることがある）。
 */
export function longPath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32" || !path.includes("~")) return path;
  try {
    return realpathSync.native(path);
  } catch {
    // パス解決に失敗した場合は元のパスをそのまま返す
    return path;
  }
}

/** Web プレイヤー（packages/web またはインストール済みの @liminalia/web）のルートディレクトリ。 */
export const WEB_ROOT = longPath(webDir());

/**
 * シンボリックリンク等を解決した実パスを返す（viteCache / ファイル監視の除外パス解決用）。
 * なお viteCache は Vite のキャッシュ（依存の事前バンドルや一時設定ファイル）をエンジン側ではなくプロジェクト配下の .liminalia/vite に配置する。
 * Vite はバンドルした一時設定ファイルを設定ファイルと同じディレクトリに書き出すため、packages/web/vite.config.ts を再エクスポートする薄い設定ファイルを
 * .liminalia/vite に生成してエンジンディレクトリへの書き込みを防いでいる（エンジンが読み取り専用領域にあっても動作するため）。
 */
function realRoot(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // 実パスを解決できない場合は元のパスをそのまま返す
    return path;
  }
}

export function viteCache(project: Project): { configFile: string; cacheDir: string } {
  const dir = join(project.root, ".liminalia", "vite");
  mkdirSync(dir, { recursive: true });
  const configFile = join(dir, "vite.config.mjs");
  const text = `// Liminalia が自動で生成します。削除してもかまいません\nexport { default } from ${JSON.stringify(join(WEB_ROOT, "vite.config.ts"))};\n`;
  // 内容が同一なら書き換えない（不要な書き込みによる開発サーバーの再起動を防ぐ）
  if (!existsSync(configFile) || readFileSync(configFile, "utf8") !== text) writeFileSync(configFile, text);
  return { configFile, cacheDir: join(dir, "cache") };
}

/**
 * node_modules 配下のエンジンパッケージ（@liminalia/*）に対する immutable キャッシュを無効化する Vite プラグイン。
 * Vite は node_modules 内のファイルを「?v=依存ハッシュ」付きの Cache-Control: immutable（1年間キャッシュ）で配信するが、
 * このハッシュは依存構成のみで決まりパッケージ内容を反映しないため、エンジンを更新してもブラウザやデスクトップ版 Studio が古いキャッシュを使い続けてしまう。
 * no-cache に書き換えて毎回 ETag で再検証させる（未変更時は 304 応答となる）。
 */
function engineRevalidate(): Plugin {
  return {
    name: "liminalia:engine-revalidate",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url && /\/node_modules\/(@|%40)liminalia\//.test(req.url)) {
          const set = res.setHeader.bind(res);
          res.setHeader = (name, value) => set(name, name.toLowerCase() === "cache-control" && String(value).includes("immutable") ? "no-cache" : value);
        }
        next();
      });
    },
  };
}

/**
 * OS に空きポートを割り当てさせてポート番号を返す。
 * Vite に port: 0 を渡すと既定の 5173 から順次に探索するため、並列実行中のブラウザテストや他の lim studio プロセスと近接ポートを取り合い、
 * IPv4 / IPv6 のバインド差で別プロセスのサーバーに接続してしまうことがある。
 */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * 指定プロジェクトのプレイヤー開発サーバーを起動する（lim dev / lim studio で共用）。
 * - port: 0 の場合は空きポートを自動取得する。
 * - overrides: Vite 設定の上書き（デスクトップ版 Studio がバインド先アドレスやキャッシュディレクトリを変更する際に使用）。
 * - gamePortWanted: ゲーム画面用ポート番号（省略時は Studio ポートの隣、0 の場合は空きポート）。
 */
export async function startPlayerServer(project: Project, port: number, quiet = false, overrides: InlineConfig = {}, times: StartupTimes = new StartupTimes(), gamePortWanted?: number): Promise<{ server: ViteDevServer; url: string; gameUrl: string }> {
  // vite.config.ts は LIMINALIA_PROJECT からプロジェクトを再読み込みする。短縮パスのままだと Windows の Vite がアセット配信を拒否するためロングパス化する
  process.env.LIMINALIA_PROJECT = longPath(project.root);
  // Studio サーバー（agents.ts）が lim gate / lim mcp を起動するためのコマンド情報（デスクトップ版 Studio は自身の起動設定を事前設定する）
  process.env.LIMINALIA_LIM ??= JSON.stringify({ command: process.execPath, args: [join(CLI_ROOT, "bin", "lim.mjs")] });
  // Studio の「サンプル素材から追加」（@liminalia/studio の samples.ts）が参照するテンプレートディレクトリ
  if (existsSync(join(CLI_ROOT, "templates", "default"))) process.env.LIMINALIA_TEMPLATES ??= join(CLI_ROOT, "templates");
  // 壊れたプラグインを除外して読み込んだプロジェクト（lim studio）では、開発サーバー（vite.config.ts）側でも同様にスキップさせる
  if (project.pluginErrors !== undefined) process.env.LIMINALIA_SKIP_BROKEN_PLUGINS = "1";
  else delete process.env.LIMINALIA_SKIP_BROKEN_PLUGINS;
  // Studio 画面とゲーム画面を別オリジン（別ポート）で配信する（origin-split.ts）
  const split = originSplit();
  const base: InlineConfig = {
    root: WEB_ROOT,
    plugins: [split.plugin, startupMarks(times), engineRevalidate()],
    // 呼び出し側で configFile が指定されていなければ、プロジェクト配下の .liminalia/vite をキャッシュ先にする
    ...(overrides.configFile === undefined ? viteCache(project) : {}),
    server: {
      port: port === 0 ? await freePort() : port,
      strictPort: false,
      // viteCache が起動直前に生成した設定ファイルの変更イベントを Vite 8 が起動後に検知し、サーバー再起動で接続が切れるのを防ぐため監視対象から除外する
      // （Vite のウォッチャーは実パスで判定するため、/var → /private/var のようなシンボリックリンク環境を考慮して両方指定する）
      watch: { ignored: [...new Set([project.root, realRoot(project.root)])].map((root) => join(root, ".liminalia", "vite", "**")) },
    },
    logLevel: quiet ? "error" : "info",
  };
  const server = await createServer(mergeConfig(base, overrides));
  times.mark("Vite のサーバーの作成");
  await server.listen();
  // ゲーム画面のポートは既定で Studio ポート + 1（使用中なら空きポート）。Studio ポートがプロジェクトごとに固定ならゲーム側ポートも安定する
  const studioPort = (server.httpServer?.address() as { port: number } | null)?.port ?? 0;
  const wanted = gamePortWanted ?? (port === 0 || studioPort === 0 ? 0 : studioPort + 1);
  const gamePort = await split.listen(server, wanted);
  if (wanted !== 0 && gamePort !== wanted) server.config.logger.warn(`ゲームのページの番号 ${wanted} がふさがっているので ${gamePort} を使います（テストプレイのセーブの置き場所が変わります）`, { timestamp: true });
  times.mark("依存の下調べと待ち受けの開始");
  // 起動に時間がかかった場合はフェーズ別の所要時間をログ出力する（デスクトップ版 Studio では studio.log に記録）
  const slow = times.report();
  if (slow) server.config.logger.warn(slow, { timestamp: true });
  const url = server.resolvedUrls?.local[0] ?? `http://localhost:${studioPort}/`;
  const gameUrl = new URL(url);
  gameUrl.port = String(gamePort);
  return { server, url, gameUrl: gameUrl.href };
}

/** 開発サーバーの起動時間内訳を警告ログに出力する閾値（ミリ秒。Studio がプロジェクトを開く際の閾値と共通）。 */
export const SLOW_START_MS = 3000;

/**
 * 開発サーバー起動時のフェーズ別所要時間トラッカー。
 * インスタンス生成時から計測を開始し、mark() で各フェーズの経過時間を記録する。
 * report() は合計時間が SLOW_START_MS 以上の場合に内訳文字列を返し、閾値未満なら null を返す。
 */
export class StartupTimes {
  private readonly now: () => number;
  private readonly started: number;
  private last: number;
  private readonly steps: [string, number][] = [];

  // TypeScript の parameter properties（constructor(private …)）は使わない（Node の型ストリップ実行のみで読み込まれるケースに対応するため）
  constructor(now: () => number = Date.now) {
    this.now = now;
    this.started = now();
    this.last = this.started;
  }

  mark(label: string): void {
    const t = this.now();
    this.steps.push([label, t - this.last]);
    this.last = t;
  }

  report(): string | null {
    const total = this.last - this.started;
    if (total < SLOW_START_MS) return null;
    const seconds = (ms: number) => (ms / 1000).toFixed(1);
    return `開発サーバーの起動に ${seconds(total)} 秒かかりました（${this.steps.map(([label, ms]) => `${label} ${seconds(ms)} 秒`).join("、")}）`;
  }
}

/**
 * Vite サーバー初期化中の各フェーズ（設定ファイル読み込み完了、プラグイン解決完了、ビルド開始）の所要時間を StartupTimes に記録するプラグイン。
 * packages/web/vite.config.ts はプロジェクトおよびプラグインの Vite 設定を読み込むため、ここで時間がかかる場合がある。
 */
function startupMarks(times: StartupTimes): Plugin {
  const once = new Set<string>();
  const mark = (label: string) => {
    if (once.has(label)) return;
    once.add(label);
    times.mark(label);
  };
  return {
    name: "liminalia:startup-times",
    enforce: "pre",
    config: () => mark("Vite の設定ファイルの読み込み"),
    configResolved: () => mark("Vite のプラグインの準備"),
    buildStart: () => mark("プラグインの開始"),
  };
}
