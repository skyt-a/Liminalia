import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { longPath, StartupTimes, startPlayerServer, WEB_ROOT } from "@liminalia/cli/src/web.ts";
import { loadProject } from "@liminalia/project";
import { projectGamePort, projectPort } from "../shared/port.ts";
import { lanSharing } from "./lan.ts";
import { studioBundles } from "./studio-bundle.ts";

/**
 * プロジェクト用の開発サーバーを起動するモジュール（デスクトップ版 Studio からの開発サーバー起動はすべてここを経由する）。
 *
 * CLI の lim studio（packages/cli/src/commands/studio.ts）と同様に startPlayerServer を呼び出し、Studio 画面（STUDIO_PAGE）および
 * Studio API（STUDIO_API）は packages/web/vite.config.ts 側でマウントする。デスクトップ版アプリ内実行向けに以下の設定を追加する:
 * - 127.0.0.1 のプロジェクト固有ポートで待受ける（外部ネットワークからはアクセス不可。使用中なら Vite が空きポートへフォールバック）
 * - パッケージ済みアプリ内部は書き込み不可（書き込むと macOS のコード署名が破損する）のため、Vite の事前バンドルキャッシュをアプリ外の書き込み可能パス（cacheDir）に配置する
 * - パッケージ済みアプリでは @liminalia/* パッケージが node_modules 配下に置かれるため、Vite の依存事前バンドル対象から除外してモノレポ実行時と同様にソース変換で配信する
 * 読み込みに失敗したプラグインは lim studio と同様にスキップして起動を継続する。
 */
export interface DevServer {
  url: string;
  /** ゲーム画面側のオリジン URL（プレビュー、テストプレイ、UI プレビュー用）。 */
  gameUrl: string;
  close(): Promise<void>;
}

export async function startDevServer(projectDir: string, o: { cacheDir: string; sharingChanged?(active: boolean): void }): Promise<DevServer> {
  // 起動に時間がかかった場合にフェーズ別の所要時間を studio.log へ出力できるよう計測する（macOS の書類フォルダ等で TCC アクセス許可待ちが発生する場合がある）
  const times = new StartupTimes();
  // 読み込めないプラグインはスキップしてプロジェクトを開く（lim studio と共通。Studio のヘッダーバーとチェック画面の「プラグイン」カテゴリにエラーを表示）
  const { LIMINALIA_LAN_TLS_CERT: cert, LIMINALIA_LAN_TLS_KEY: key } = process.env;
  const project = loadProject(projectDir, { skipBrokenPlugins: true });
  times.mark("設定の読み込み");
  mkdirSync(o.cacheDir, { recursive: true });
  // Windows 環境で Vite が 8.3 短縮パス（~ を含むパス）を拒否するため、キャッシュディレクトリはロングパスに正規化して渡す（プロジェクトとプレイヤーのパスは startPlayerServer 側で正規化）
  const cacheDir = longPath(o.cacheDir);
  const lan = lanSharing(o.sharingChanged, {
    port: projectGamePort(project.root),
    prepare: async () => {
      const { prepareLanPlayer } = await import("@liminalia/cli/lan-player");
      return prepareLanPlayer(project.root, join(cacheDir, "lan-player"));
    },
  }, { tls: { project: project.root, ...(cert !== undefined ? { cert } : {}), ...(key !== undefined ? { key } : {}) } });
  // AI タスクのデータ保存先（プロジェクト外のアプリキャッシュ領域）と、内蔵 CLI（lim）の起動コマンド（アプリ実行ファイルを Node モードで起動）を環境変数に設定する
  if (!process.env.LIMINALIA_AGENT_STORE) {
    process.env.LIMINALIA_AGENT_STORE = join(o.cacheDir, "agents");
    // 開発サーバーはプロジェクトごとに別プロセスで立つが、エージェントのレート制限クールダウン情報のみアプリ内の全プロジェクト間で共有する
    process.env.LIMINALIA_AGENT_COOLDOWNS = join(o.cacheDir, "..", "agent-cooldowns");
  }
  process.env.LIMINALIA_LIM ??= JSON.stringify({ command: process.execPath, args: [join(import.meta.dirname, "entry.mjs"), "lim"], env: { ELECTRON_RUN_AS_NODE: "1" } });
  const { server, gameUrl } = await startPlayerServer(project, projectPort(project.root), false, {
    // エンジンプロセスのエントリポイントで tsx を登録済みのため、Vite 設定ファイルを再バンドルせずネイティブ読み込み（configLoader: "native"）する
    configFile: join(WEB_ROOT, "vite.config.ts"),
    configLoader: "native",
    cacheDir: join(cacheDir, "vite"),
    clearScreen: false,
    plugins: [lan.plugin, ...studioBundles(project)],
    server: { host: "127.0.0.1", open: false },
    optimizeDeps: { exclude: enginePackages() },
  }, times, projectGamePort(project.root));
  const address = server.httpServer?.address();
  const port = typeof address === "object" && address ? address.port : 0;
  // ゲーム画面（プレビュー、テストプレイ）は Studio とは別ポートで配信してオリジンを分離する（packages/cli の origin-split.ts、ポート算出は shared/port.ts）
  return { url: `http://127.0.0.1:${port}`, gameUrl: new URL(gameUrl).origin, close: async () => { await lan.close(); await server.close(); } };
}

/** 同梱されている全エンジンパッケージ名（@liminalia/*）のリストを取得する。 */
function enginePackages(): string[] {
  // 開発時はモノレポの packages/、パッケージ済みアプリでは node_modules/@liminalia/ を走査する
  const scope = resolve(WEB_ROOT, "..");
  const dirs = existsSync(scope) ? readdirSync(scope).filter((n) => existsSync(join(scope, n, "package.json"))) : [];
  return dirs.map((n) => (JSON.parse(readFileSync(join(scope, n, "package.json"), "utf8")) as { name: string }).name).filter((name) => name.startsWith("@liminalia/"));
}
