import type { VideoRequest } from "../shared/export-api.ts";
import type { NewProjectOptions } from "../shared/welcome-api.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { commandSearchPath } from "../shared/assistants.ts";
import { loginShellPath } from "./assistants.ts";
import { app, powerSaveBlocker, utilityProcess, type UtilityProcess } from "electron";
import type { EngineError, EngineMessage, Imported } from "../shared/engine-protocol.ts";
import { log } from "./log.ts";
import { servePages } from "./pages.ts";
import { paths } from "./paths.ts";
import { tr } from "../shared/i18n.ts";
import { engineEnv } from "../shared/restricted-open.ts";
import { CODE_VERSION_ENV, STUDIO_VERSION_ENV, versionedJob } from "../shared/code-review.ts";
import { approvedRevision, forgetRevision } from "./restricted-store.ts";

/**
 * エンジン側ワーカープロセス（src/engine/）の起動・管理モジュール。
 * Electron の utilityProcess を用いてアプリ内蔵の Node.js 環境で実行するため、ユーザー環境に別途 Node.js のインストールは不要。
 * 開発サーバーはプロジェクトごとに 1 プロセス起動し、停止時は "stop" コマンドを送って応答がなければ強制終了する。
 */

/** 開発サーバーの起動完了（ready メッセージ）を待機するタイムアウト時間（ミリ秒）。 */
export const SERVE_TIMEOUT_MS = 60_000;

/**
 * AI エージェント CLI（claude, codex 等）を検索するための PATH 文字列。
 * Dock 等から起動した GUI アプリの PATH は短いため、アプリ起動時にログインシェルから PATH を事前取得（warmAgentPath）して開発サーバーへ渡す
 * （取得完了前に起動された場合は既知の標準インストールパスを補完した PATH を使用する）。
 */
let agentPath: string | null = null;
let agentPathReady: Promise<void> | null = null;
export function warmAgentPath(): Promise<void> {
  agentPathReady ??= loginShellPath().then((shellPath) => {
    agentPath = commandSearchPath({ env: process.env, home: homedir(), platform: process.platform, shellPath });
  });
  return agentPathReady;
}

/** エンジンワーカープロセスを起動する。restricted: true の場合はプロジェクト内プラグインのコード実行を無効化する（LIMINALIA_RESTRICTED=1、shared/restricted-open.ts）。 */
function spawn(job: string, args: string[], source: string, cwd: string, restricted = false): UtilityProcess {
  mkdirSync(cwd, { recursive: true });
  const root = args[0] ?? "";
  const expected = !restricted && versionedJob(job) ? approvedRevision(root) : null;
  const child = utilityProcess.fork(paths.engineEntry, [job, ...args], {
    stdio: "pipe",
    serviceName: "Liminalia Studio Engine",
    cwd,
    env: {
      ...engineEnv(process.env, { restricted, platform: process.platform }),
      [CODE_VERSION_ENV]: expected ?? "",
      [STUDIO_VERSION_ENV]: app.getVersion(),
      LIMINALIA_AGENT_PATH: agentPath ?? commandSearchPath({ env: process.env, home: homedir(), platform: process.platform }),
      // 制限モードで開いたプロジェクトでは AI エージェント機能も無効化する（未信頼プロジェクトのファイルをエージェントに読み込ませないため）
      ...(restricted ? { LIMINALIA_AGENTS_OFF: "1" } : {}),
    } as NodeJS.ProcessEnv,
  });
  if (expected) child.on("message", (m: EngineMessage) => {
    if (m.type === "approval-expired") forgetRevision(root, expected);
  });
  child.stdout?.on("data", (chunk: Buffer) => log(source, chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => log(source, chunk.toString("utf8")));
  return child;
}

export class EngineFailure extends Error {
  constructor(
    readonly error: EngineError | { code: "timeout" } | { code: "exited"; exitCode: number | null },
  ) {
    super("code" in error && "message" in error ? error.message : error.code);
  }
}

export interface RunningServer {
  url: string;
  restricted?: boolean;
  /** ゲーム画面側のオリジン URL（Studio とは別ポート）。 */
  gameUrl: string;
  /** 開発サーバーを停止し、プロセス終了完了まで待機する。 */
  stop(): Promise<void>;
  /** 明示的な停止要求なしにプロセスが予期せず終了した際のコールバックを登録する。 */
  onUnexpectedExit(listener: (code: number | null) => void): void;
  readonly pid: number | undefined;
}

/** プロジェクトの開発サーバーを起動し、待受け URL 等を含むハンドルを返す。onWarning はプラグイン読み込み失敗時などの非致命的警告を受け取る。 */
export async function startServer(root: string, title: string, onWarning: (e: EngineError) => void, restricted: boolean): Promise<RunningServer> {
  // ログインシェルの PATH 取得完了を最大 6 秒待ってから起動する（起動直後に短い PATH のままサーバーを立てて npx や codex が見つからなくなるのを防ぐ）
  await Promise.race([warmAgentPath(), new Promise((r) => setTimeout(r, 6000))]);
  return startServerNow(root, title, onWarning, restricted);
}

function startServerNow(root: string, title: string, onWarning: (e: EngineError) => void, restricted: boolean): Promise<RunningServer> {
  const cacheDir = paths.cacheFor(root);
  const child = spawn("serve", [root, cacheDir], title, cacheDir, restricted);
  log("アプリ", `開発サーバーを起動します${restricted ? "（制限付き）" : ""}: ${root}`);
  // スクリーンショット撮影やパフォーマンス計測の要求をエンジンプロセスから受け取り、メインプロセス側の非表示ウィンドウで該当開発サーバーのページを開く
  let gameUrl: string | null = null;
  // 撮影・計測対象はゲーム画面側のオリジン（gameUrl）に限定する
  servePages(child, () => gameUrl);
  let stopping = false;
  let exited = false;
  let blocker: number | undefined;
  const keepServing = (active: boolean) => {
    if (active && blocker === undefined) blocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!active && blocker !== undefined) {
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    }
  };
  const exitListeners: ((code: number | null) => void)[] = [];
  const exitPromise = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => {
      exited = true;
      keepServing(false);
      log("アプリ", `開発サーバーが終わりました（${code}）: ${root}`);
      if (!stopping) for (const l of exitListeners) l(code);
      resolve(code);
    }),
  );

  return new Promise<RunningServer>((resolve, reject) => {
    const timer = setTimeout(() => {
      stopping = true;
      child.kill();
      reject(new EngineFailure({ code: "timeout" }));
    }, SERVE_TIMEOUT_MS);
    const earlyExit = (code: number | null) => {
      clearTimeout(timer);
      reject(new EngineFailure({ code: "exited", exitCode: code }));
    };
    exitListeners.push(earlyExit);
    child.on("message", (m: EngineMessage) => {
      if (m.type === "lan-sharing") keepServing(m.active);
      if (m.type === "warning") onWarning(m.error);
      if (m.type === "error") {
        clearTimeout(timer);
        exitListeners.splice(exitListeners.indexOf(earlyExit), 1);
        stopping = true;
        reject(new EngineFailure(m.error));
      }
      if (m.type === "ready") {
        gameUrl = m.gameUrl;
        clearTimeout(timer);
        exitListeners.splice(exitListeners.indexOf(earlyExit), 1);
        resolve({
          url: m.url,
          gameUrl: m.gameUrl,
          restricted: restricted || m.restricted === true,
          pid: child.pid,
          onUnexpectedExit: (l) => exitListeners.push(l),
          stop: async () => {
            if (exited) return;
            stopping = true;
            child.postMessage({ type: "stop" });
            const killer = setTimeout(() => child.kill(), 3000);
            await exitPromise;
            clearTimeout(killer);
          },
        });
      }
    });
  });
}

/** 他エンジンからのインポート新規作成のタイムアウト時間（大容量アセットのコピーを伴い、CoW クローン非対応ファイルシステムでは時間がかかるため 30 分）。 */
export const IMPORT_TIMEOUT_MS = 30 * 60_000;

/** インポート元エンジン種別ごとのログ出力用ラベル。 */
const IMPORT_LABEL = { tyrano: "TyranoScript の作品のインポート", renpy: "Ren'Py の作品のインポート", ink: "Ink の作品のインポート", yarn: "Yarn Spinner の作品のインポート", twine: "Twine の作品のインポート" } as const;

/**
 * テンプレートから新規プロジェクトを作成する（エンジンプロセス側で lim new 相当の処理を実行）。
 * 他エンジンからのインポート指定がある場合は変換結果サマリー（lim new --from-tyrano / --from-renpy 等と同等）を返す。
 */
export function createProject(dest: string, title: string, id: string, options?: Partial<NewProjectOptions>): Promise<Imported | null> {
  const from = options?.importFrom;
  const child = spawn("new", [dest, title, id, ...(options ? [JSON.stringify(options)] : [])], from ? IMPORT_LABEL[from.kind] : "新規プロジェクト", paths.cacheFor(dest));
  return new Promise<Imported | null>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      child.kill();
      reject(new EngineFailure({ code: "timeout" }));
    }, from ? IMPORT_TIMEOUT_MS : SERVE_TIMEOUT_MS);
    child.on("message", (m: EngineMessage) => {
      if (m.type === "created") {
        done = true;
        clearTimeout(timer);
        resolve(m.imported ?? null);
      }
      if (m.type === "error") {
        done = true;
        clearTimeout(timer);
        reject(new EngineFailure(m.error));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (!done) reject(new EngineFailure({ code: "exited", exitCode: code }));
    });
  });
}

/** ゲームエクスポート・パッチ生成・動画書き出しジョブの実行結果。 */
export interface ExportResult {
  ok: boolean;
  outputs: string[];
  message?: string;
}

/**
 * プロジェクトをゲームとしてエクスポートする（エンジンプロセス側で lim build 相当の処理を実行）。進捗出力は 1 行ずつ onLine に渡しログにも記録する。
 * 初回ビルド時は Electron バイナリのダウンロード等を含め長時間かかる場合があるためタイムアウトは設けず、cancel() で中断可能とする。
 */
export function exportGame(root: string, title: string, targets: string[], steam: string | undefined, edition: string | undefined, feedback: boolean, restricted: boolean, onLine: (line: string) => void): { done: Promise<ExportResult>; cancel(): void } {
  return runJob(spawn("build", [root, JSON.stringify(targets), steam ?? "", edition ?? "", feedback ? "feedback" : ""], `${title}（書き出し）`, paths.cacheFor(root), restricted), onLine);
}

/** 過去ビルド（base）との差分からアップデート用パッチを生成する（lim patch 相当。進捗通知と戻り値は exportGame と同一形式）。 */
export function patchGame(root: string, title: string, base: string, force: boolean, restricted: boolean, onLine: (line: string) => void): { done: Promise<ExportResult>; cancel(): void } {
  return runJob(spawn("patch", [root, base, force ? "force" : ""], `${title}（パッチ）`, paths.cacheFor(root), restricted), onLine);
}

/** CLI の動画書き出しと同等の録画ジョブを別プロセスで実行する（キャンセル時は録画済みフレームのファイル書き出し完了を待ってから終了）。 */
export function recordVideo(root: string, title: string, options: VideoRequest, out: string, restricted: boolean, onLine: (line: string) => void): { done: Promise<ExportResult>; cancel(): void } {
  return runJob(spawn("video", [root, JSON.stringify(options), out], `${title}（録画）`, paths.cacheFor(root), restricted), onLine, true);
}

function runJob(child: ReturnType<typeof spawn>, onLine: (line: string) => void, graceful = false): { done: Promise<ExportResult>; cancel(): void } {
  let buffer = "";
  const take = (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const l of lines) onLine(l);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  let result: ExportResult | null = null;
  const done = new Promise<ExportResult>((resolve) => {
    child.on("message", (m: EngineMessage) => {
      if (m.type === "built") result = { ok: m.ok, outputs: m.outputs, ...(m.message ? { message: m.message } : {}) };
    });
    child.once("exit", (code) => {
      if (buffer) onLine(buffer);
      if (!result) log("アプリ", `処理が予期せず終了しました（終了コード ${code ?? "不明"}）`);
      resolve(result ?? { ok: false, outputs: [], message: tr("処理の途中で停止しました。詳しくはログを確認してください。", "Stopped partway through. Check the log for details.") });
    });
  });
  return { done, cancel: () => { if (graceful) child.postMessage({ type: "stop" }); else child.kill(); } };
}
